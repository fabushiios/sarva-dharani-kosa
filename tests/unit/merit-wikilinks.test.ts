import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUILTIN_DHARANI_CORPUS } from '../../src/data';
import { DharaniReader } from '../../src/components/reader/DharaniReader';
import {
  findMeritWikiLinksForEntry,
  lookupOwnMeritProfile,
  normalizeMeritCoreStem,
  resolveMeritWikiLinksOnDemand,
} from '../../src/core/links/meritWikiLinkEngine';
import {
  resetMeritsServiceState,
  type MeritsIndexPayload,
} from '../../src/services/corpus/meritsService';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import type { DharaniEntry, ScriptVisibilityConfig } from '../../src/types/kosaTypes';

const ROOT = process.cwd();
const MERITS_V2_PATH = path.join(ROOT, 'public/corpus/merits-index-v2.json.gz');
const TMI_PATH = path.join(ROOT, 'public/data/baseline/taisho_mikkyo_index.json');

const REAL_MERIT_INDEX: MeritsIndexPayload = JSON.parse(
  zlib.gunzipSync(fs.readFileSync(MERITS_V2_PATH)).toString('utf8')
);

const TMI_RAW: Array<{ xmlId: string; vol?: string; volume?: string; title: string; byline?: string }> =
  JSON.parse(fs.readFileSync(TMI_PATH, 'utf8'));

const CANON_CATALOG: CanonCatalogItem[] = [
  ...TMI_RAW.map((r) => ({
    id: r.xmlId,
    collection: (r.xmlId.match(/^[A-Z]+/) || ['T'])[0],
    vol: r.vol || r.volume || '',
    title: r.title,
    byline: r.byline || '',
    chars: 10000,
    dharani: 1,
  })),
  { id: 'T09n0262', collection: 'T', vol: 'T09', title: '妙法蓮華經', byline: '姚秦 鳩摩羅什譯', chars: 69000, dharani: 6 },
  { id: 'T08n0250', collection: 'T', vol: 'T08', title: '摩訶般若波羅蜜大明呪經', byline: '姚秦 鳩摩羅什譯', chars: 300, dharani: 1 },
  { id: 'T08n0251', collection: 'T', vol: 'T08', title: '般若波羅蜜多心經', byline: '唐 玄奘譯', chars: 260, dharani: 1 },
  { id: 'T14n0450', collection: 'T', vol: 'T14', title: '藥師琉璃光如來本願功德經', byline: '唐 玄奘譯', chars: 8000, dharani: 0 },
  { id: 'T14n0451', collection: 'T', vol: 'T14', title: '藥師琉璃光七佛本願功德經', byline: '唐 義淨譯', chars: 16000, dharani: 7 },
  { id: 'T15n0586', collection: 'T', vol: 'T15', title: '思益梵天所問經', byline: '姚秦 鳩摩羅什譯', chars: 32000, dharani: 1 },
  { id: 'T16n0665', collection: 'T', vol: 'T16', title: '金光明最勝王經', byline: '唐 義淨譯', chars: 65000, dharani: 12 },
];

const DEFAULT_SCRIPT_CFG: ScriptVisibilityConfig = {
  showFullCombinedSummary: true,
  showDevanagari: true,
  showSiddham: true,
  showIast: true,
  showIpa: false,
  showProsodyMeter: false,
  showClassicalZh: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showMeaningZh: true,
  showMeaningEn: false,
  showWordGloss: false,
  hideDerivedReference: false,
};

const IDLE_PLAYBACK = {
  isPlaying: false,
  isLoadingAudio: false,
  currentVerseIndex: null,
  currentSyllableIndex: null,
  currentSyllableInfo: null,
  currentSyllableClassicalZh: '',
  currentSyllableModernZh: '',
  syllableProgress: 0,
  verseProgress: 0,
  rate: 1,
  loopVerse: false,
  autoScroll: false,
  mode: 'neural-vits-48k' as const,
  voice: 'male' as const,
  omDroneActive: false,
  backendOnline: true,
  spriteCount: 612,
};

function makeSyntheticEntry(overrides: Partial<DharaniEntry>): DharaniEntry {
  return {
    id: 'synthetic-test-entry',
    categoryId: 'db1-fangshan',
    titleZh: '測試陀羅尼',
    titleSanskritIast: '',
    taishoNo: 'TEST-001',
    sutraSourceZh: '測試庫',
    translatorZh: '測試',
    deityZh: '',
    meritsAndSummaryZh: '測試提要',
    recitationTipsZh: '',
    verses: [
      {
        id: 'v1',
        index: 0,
        iast: 'oṃ maṇi padme hūṃ',
        devanagari: '',
        siddham: '',
        classicalTranslitZh: '唵 嘛呢 叭咪 吽',
        modernPhoneticZh: '',
        ipa: '',
        meaningZh: '',
        meaningEn: '',
        wordGlosses: [],
      },
    ],
    provenance: {
      databaseId: 'db1_fangshan',
      editionCitation: 'Test',
    },
    ...overrides,
  } as DharaniEntry;
}

describe('Intelligent Cross-Database Merit Wiki-Link Engine & Blue UI Display', () => {
  it('1. Normalizes Fangshan stone variants and Buddhist dhāraṇī stems cleanly', () => {
    expect(normalizeMeritCoreStem('【DB1·房山石经】菩提塲莊嚴・心陁羅尼')).toBe('菩提场庄严');
    expect(normalizeMeritCoreStem('【DB1·房山石经】毗俱𦙘菩薩心陁羅𡰱')).toBe('毗俱胝菩萨');
    expect(normalizeMeritCoreStem('【DB1·房山石经】勇施菩薩陁羅尼')).toBe('勇施菩萨');
    expect(normalizeMeritCoreStem('【DB1·房山石经】甘露軍茶利明王使者陁羅尼')).toContain('甘露军吒利');
  });

  it('2. DB1 Fangshan #19 (大佛頂大白傘蓋陀羅尼) smart-links directly to DHARANI-scoped merits in T19n0947 / T19n0945 / T19n0977 / T19n0976 with ZERO SUTRA bleed', () => {
    const fs19 = BUILTIN_DHARANI_CORPUS.find((e) => e.id.includes('F28n1071_pF28p0006a1401'))!;
    expect(fs19).toBeDefined();
    expect(lookupOwnMeritProfile(REAL_MERIT_INDEX, fs19)).toBeNull();

    const links = findMeritWikiLinksForEntry({
      entry: fs19,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
      allEntries: BUILTIN_DHARANI_CORPUS,
      limit: 6,
    });

    expect(links.length).toBeGreaterThanOrEqual(4);
    const linkedIds = links.map((l) => l.targetCanonId);
    expect(linkedIds).toContain('T19n0947');
    expect(linkedIds).toContain('T19n0945');
    expect(linkedIds).toContain('T19n0977');
    expect(linkedIds).toContain('T19n0976');

    // Inspect T19n0945 (首楞严经): Qwen4 v4.0 has 95 verified quotes (23 DHARANI + 50 SUTRA + 19 PRACTICE + 3 GENERAL)
    // Our engine MUST isolate ONLY the DHARANI quotes and DHARANI summary!
    const t945Link = links.find((l) => l.targetCanonId === 'T19n0945')!;
    expect(t945Link).toBeDefined();
    expect(t945Link.scope).toBe('dharani-object');
    expect(t945Link.targetObjectFilter).toBe('DHARANI');
    expect(t945Link.scopedQuotes.length).toBeGreaterThanOrEqual(18);
    expect(t945Link.totalTargetQuotesCount).toBeGreaterThanOrEqual(49);
    expect(t945Link.scopedQuotes.every((q) => q.targetObject === 'DHARANI')).toBe(true);
    expect(t945Link.scopedSummaryZh).toMatch(/佛[顶頂].*神[咒呪]/);
    // Must NOT include mixed whole-sutra bullets from SUTRA/BUDDHA_NAME!
    expect(t945Link.scopedBulletPointsZh).toHaveLength(0);
  });

  it('3. Multi-dhāraṇī sūtra sub-entity precision: 勇施菩薩陁羅尼 links ONLY to 勇施菩萨陀罗尼 quotes inside T09n0262 法华经 (0 SUTRA quotes!)', () => {
    const yongshi = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.provenance.databaseId === 'db1_fangshan' && e.titleZh.includes('勇施菩薩')
    )!;
    expect(yongshi).toBeDefined();

    const links = findMeritWikiLinksForEntry({
      entry: yongshi,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
      allEntries: BUILTIN_DHARANI_CORPUS,
      limit: 4,
    });

    expect(links.length).toBeGreaterThan(0);
    const lotusLink = links.find((l) => l.targetCanonId === 'T09n0262')!;
    expect(lotusLink).toBeDefined();
    expect(lotusLink.scope).toBe('dharani-subentity');
    expect(lotusLink.targetObjectFilter).toBe('DHARANI');
    expect(lotusLink.matchedSubEntityNames.some((n) => n.includes('勇施'))).toBe(true);
    expect(lotusLink.scopedQuotes.length).toBeGreaterThan(0);
    expect(lotusLink.scopedQuotes.length).toBeLessThan(8);
    expect(lotusLink.scopedQuotes.every((q) => q.targetObject === 'DHARANI')).toBe(true);
    expect(lotusLink.scopedQuotes.every((q) => (q.targetNameZh || '').includes('勇施'))).toBe(true);
  });

  it('4. DB1 Fangshan Buddha-crown & anthology sub-entity precision (光聚佛頂, 毗俱胝, 菩提場莊嚴, 寶篋印, 尊勝)', () => {
    // (a) 光聚佛頂王陁羅尼 -> T19n0952 / T19n0950 / T19n0951 sub-entity
    const guangju = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.provenance.databaseId === 'db1_fangshan' && e.titleZh.includes('光聚佛頂王')
    )!;
    const gjLinks = findMeritWikiLinksForEntry({
      entry: guangju,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(gjLinks.length).toBeGreaterThan(0);
    expect(['T19n0950', 'T19n0951', 'T19n0952']).toContain(gjLinks[0].targetCanonId);
    expect(gjLinks[0].scope).toBe('dharani-subentity');
    expect(gjLinks[0].scopedQuotes.every((q) => (q.targetNameZh || '').includes('光聚'))).toBe(true);

    // (b) 毗俱𦙘菩薩心陁羅𡰱 -> T18n0901 sub-entity ONLY (never blind anthology dump!)
    const bhrkuti = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.provenance.databaseId === 'db1_fangshan' && e.titleZh.includes('毗俱𦙘菩薩心')
    )!;
    const bhLinks = findMeritWikiLinksForEntry({
      entry: bhrkuti,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(bhLinks.length).toBeGreaterThan(0);
    expect(bhLinks[0].targetCanonId).toBe('T18n0901');
    expect(bhLinks[0].scope).toBe('dharani-subentity');
    expect(bhLinks[0].scopedQuotes.every((q) => (q.targetNameZh || '').includes('毗俱'))).toBe(true);
    expect(bhLinks[0].scopedQuotes.length).toBeLessThan(20);

    // (c) 菩提塲莊嚴陁羅尼 -> T19n1008
    const bodhimanda = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.provenance.databaseId === 'db1_fangshan' && e.titleZh.includes('菩提塲莊嚴陁羅尼')
    )!;
    const bmLinks = findMeritWikiLinksForEntry({
      entry: bodhimanda,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(bmLinks[0]?.targetCanonId).toBe('T19n1008');

    // (d) 大佛頂心陁羅尼 -> primary T19 canon beats X commentaries
    const heartSurangama = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.provenance.databaseId === 'db1_fangshan' && e.titleZh.includes('大佛頂心陁羅尼')
    )!;
    const hsLinks = findMeritWikiLinksForEntry({
      entry: heartSurangama,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(hsLinks.length).toBeGreaterThan(0);
    expect(hsLinks.every((l) => !l.targetCanonId?.startsWith('X'))).toBe(true);
    expect(['T19n0947', 'T19n0945', 'T19n0977', 'T19n0976', 'T19n0975']).toContain(
      hsLinks[0].targetCanonId
    );
  });

  it('5. Cross-database Sanskrit, Tibetan, Japanese & Pure-Mantra CBETA entries link cleanly with DHARANI scoping', () => {
    // (a) GRETIL 十一面观音: in Qwen4 v4.0 it now carries its own 33 verified Sanskrit merit quotes
    // AND still cross-links to Chinese canonical T20n1070 strictly scoped to DHARANI!
    const ekadasa = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'canonical-gretil-ekadasamukha')!;
    expect(ekadasa).toBeDefined();
    const ownEkadasa = lookupOwnMeritProfile(REAL_MERIT_INDEX, ekadasa);
    expect(ownEkadasa?.hasMerits).toBe(true);
    expect(ownEkadasa?.evidenceQuotes.length).toBeGreaterThanOrEqual(20);
    const ekLinks = findMeritWikiLinksForEntry({
      entry: ekadasa,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(ekLinks[0]?.targetCanonId).toBe('T20n1070');
    expect(['dharani-object', 'dharani-subentity']).toContain(ekLinks[0]?.scope);
    expect(ekLinks[0]?.scopedQuotes.length).toBeGreaterThanOrEqual(4);
    expect(ekLinks[0]?.scopedQuotes.every((q) => q.targetObject === 'DHARANI')).toBe(true);

    // (b) DB13 Taishō Siddhaṃ T18n0849 -> canon:T18n0849 scoped strictly to DHARANI
    const db13 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db13-taisho-sd-T18n0849_tt_1');
    if (db13) {
      const db13Links = findMeritWikiLinksForEntry({
        entry: db13,
        meritIndex: REAL_MERIT_INDEX,
        canonCatalog: CANON_CATALOG,
      });
      expect(db13Links[0]?.targetCanonId).toBe('T18n0849');
      expect(db13Links[0]?.scope).toBe('dharani-object');
      expect(db13Links[0]?.scopedQuotes.length).toBeGreaterThanOrEqual(5);
      expect(db13Links[0]?.scopedQuotes.every((q) => q.targetObject === 'DHARANI')).toBe(true);
    }

    // (c) DB9 rKTs Tibetan/Sanskrit Aparimitāyurjñāna -> T19n0937 (DHARANI) ahead of T19n0936
    const db9Aparimita = makeSyntheticEntry({
      id: 'db9-rkts-1D_100_003',
      titleZh: '【DB9·维也纳rKTs】德格版《陀罗尼集》D849：ārya-aparimitāyurjñāna-nāma-mahāyāna-sūtra',
      titleSanskritIast: 'ārya-aparimitāyurjñāna-nāma-mahāyāna-sūtra',
      provenance: { databaseId: 'db9_rkts', editionCitation: 'rKTs D849' },
    });
    const apLinks = findMeritWikiLinksForEntry({
      entry: db9Aparimita,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(apLinks[0]?.targetCanonId).toBe('T19n0937');
    expect(apLinks[0]?.scope).toBe('dharani-object');

    // (d) Pure-mantra CBETA sutra T19n0944A (no own merits) -> links to T19n0947 / T19n0945
    const t944a = makeSyntheticEntry({
      id: 'canon-scripture-T19n0944A',
      titleZh: '大佛頂如來放光悉怛多鉢怛囉陀羅尼',
      taishoNo: 'T19n0944A',
      provenance: { databaseId: 'cbeta_canon', cbetaId: 'T19n0944A', editionCitation: 'CBETA T19n0944A' },
    });
    expect(lookupOwnMeritProfile(REAL_MERIT_INDEX, t944a)).toBeNull();
    const t944aLinks = findMeritWikiLinksForEntry({
      entry: t944a,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(t944aLinks.length).toBeGreaterThan(0);
    expect(t944aLinks.some((l) => l.targetCanonId === 'T19n0945')).toBe(true);
    expect(t944aLinks.every((l) => l.targetCanonId !== 'T19n0944A')).toBe(true);
  });

  it('6. Strict zero-false-positive guards: rejects dictionary headwords, short-stem collisions ("anuttara" != "tara"), generic non-merit vinaya, and unknown stubs', () => {
    // Dictionary headword
    const lex = makeSyntheticEntry({
      id: 'db20-mw-sitatapatra',
      titleZh: 'sitatapatra (Monier-Williams Sanskrit Dictionary)',
      titleSanskritIast: 'sitātapatrā',
      provenance: { databaseId: 'db20_sanskrit_lexicons', editionCitation: 'Cologne MW' },
    });
    expect(findMeritWikiLinksForEntry({ entry: lex, meritIndex: REAL_MERIT_INDEX })).toEqual([]);

    // Short Latin stem word-boundary guard: "anuttara" MUST NOT match "tara"!
    const anuttara = makeSyntheticEntry({
      id: 'db16-anuttara-test',
      titleZh: 'Anuttarayogatantra Fragment',
      titleSanskritIast: 'Anuttarayogatantra',
      provenance: { databaseId: 'db16_sanskrit_tantra_ext', editionCitation: 'Test' },
    });
    expect(
      findMeritWikiLinksForEntry({ entry: anuttara, meritIndex: REAL_MERIT_INDEX })
    ).toEqual([]);

    // Non-mantra CBETA vinaya / catalog (verses: [], title has no dharani)
    const vinaya = makeSyntheticEntry({
      id: 'canon-scripture-T22n1421',
      titleZh: '彌沙塞部和醯五分律',
      verses: [],
      provenance: { databaseId: 'cbeta_canon', cbetaId: 'T22n1421', editionCitation: 'CBETA' },
    });
    expect(findMeritWikiLinksForEntry({ entry: vinaya, meritIndex: REAL_MERIT_INDEX })).toEqual([]);

    // Anthology F28n1071 with an unknown generic title MUST NOT blind-link to F28n1071 or T18n0901
    const unknownFs = makeSyntheticEntry({
      id: 'db1-fangshan-unknown-test',
      titleZh: '【DB1·房山石经】某残缺无名心陀罗尼',
      taishoNo: 'F28n1071',
      verses: [],
      provenance: { databaseId: 'db1_fangshan', cbetaId: 'F28n1071', editionCitation: 'F28n1071' },
    });
    expect(
      findMeritWikiLinksForEntry({ entry: unknownFs, meritIndex: REAL_MERIT_INDEX })
    ).toEqual([]);
  });

  it('7. DharaniReader SSR renders wiki-link blue merit UI directly on DB1 #19 while preserving native merit rendering on T19n0945', () => {
    const fs19 = BUILTIN_DHARANI_CORPUS.find((e) => e.id.includes('F28n1071_pF28p0006a1401'))!;
    const linkedHtml = renderToStaticMarkup(
      React.createElement(DharaniReader, {
        entry: fs19,
        allEntries: BUILTIN_DHARANI_CORPUS,
        canonCatalog: CANON_CATALOG,
        scriptConfig: DEFAULT_SCRIPT_CFG,
        onScriptConfigChange: () => {},
        isBookmarked: false,
        onToggleBookmark: () => {},
        playbackState: IDLE_PLAYBACK,
        onPlayAllVerses: () => {},
        onStopPlayback: () => {},
        onPlaySingleVerse: () => {},
        onPlaySingleSyllable: () => {},
        initialMeritIndex: REAL_MERIT_INDEX,
        initialParallelTab: 'merits',
      })
    );

    // Direct display in wiki-link blue across header strip, tab badge, hero card, and verified quotes!
    expect(linkedHtml).toContain('reader-header-merit-strip is-wikilinked');
    expect(linkedHtml).toContain('parallel-tab-badge is-wikilinked');
    expect(linkedHtml).toContain('reader-merit-hero-card is-wikilinked');
    expect(linkedHtml).toContain('merit-quotes-agg-card is-wikilinked');
    expect(linkedHtml).toContain('merit-quote-agg-item is-wikilinked');
    expect(linkedHtml).toContain('merit-wikilink-chip');
    expect(linkedHtml).toContain('智能双链功德利益');
    expect(linkedHtml).toContain('双链定位原经高亮');
    expect(linkedHtml).toContain('T19n0945');

    // Native CBETA sutra T19n0945 MUST render native merits (NOT is-wikilinked!)
    const nativeT945 = makeSyntheticEntry({
      id: 'canon-scripture-T19n0945',
      titleZh: '大佛頂如來密因修證了義諸菩薩萬行首楞嚴經',
      taishoNo: 'T19n0945',
      verses: [],
      provenance: { databaseId: 'cbeta_canon', cbetaId: 'T19n0945', editionCitation: 'CBETA T19n0945' },
    });
    const nativeHtml = renderToStaticMarkup(
      React.createElement(DharaniReader, {
        entry: nativeT945,
        allEntries: BUILTIN_DHARANI_CORPUS,
        canonCatalog: CANON_CATALOG,
        scriptConfig: DEFAULT_SCRIPT_CFG,
        onScriptConfigChange: () => {},
        isBookmarked: false,
        onToggleBookmark: () => {},
        playbackState: IDLE_PLAYBACK,
        onPlayAllVerses: () => {},
        onStopPlayback: () => {},
        onPlaySingleVerse: () => {},
        onPlaySingleSyllable: () => {},
        initialMeritIndex: REAL_MERIT_INDEX,
        initialParallelTab: 'merits',
      })
    );

    expect(nativeHtml).toContain('经咒核心功德利益');
    expect(nativeHtml).not.toContain('reader-merit-hero-card is-wikilinked');
    expect(nativeHtml).not.toContain('智能双链功德利益');
  });

  it('8. Regression precision suite: DB1 #1 -> T19n0951, K0021 -> T08n0250, 21 Taras -> T20n1108B, Suramgamasamadhi -> T15n0642, and zero false positives on Abhidhānôttara-tantra / Ekākṣarakośa / 緣起初勝法門經', () => {
    // (a) DB1 #1 輪王佛頂一字陁羅尼 -> T19n0951 一字佛頂輪王經 #1 with dharani-subentity scope
    const db1First = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.provenance.databaseId === 'db1_fangshan' && e.titleZh.includes('輪王佛頂一字')
    );
    if (db1First) {
      const links = findMeritWikiLinksForEntry({
        entry: db1First,
        meritIndex: REAL_MERIT_INDEX,
        canonCatalog: CANON_CATALOG,
      });
      expect(links[0]?.targetCanonId).toBe('T19n0951');
      expect(links[0]?.scope).toBe('dharani-subentity');
    }

    // (b) K0021 / T08n0250 摩訶般若波羅蜜大明呪經 -> T08n0250 ranks strictly #1 above T19n0988
    const k0021 = makeSyntheticEntry({
      id: 'db25-K0021',
      titleZh: '摩訶般若波羅蜜大明呪經（高丽大藏经 K0021）',
      taishoNo: 'T08n0250',
      provenance: { databaseId: 'db25_koryo_tripitaka', cbetaId: 'T08n0250', editionCitation: 'K0021' },
    });
    const k21Links = findMeritWikiLinksForEntry({
      entry: k0021,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(k21Links[0]?.targetCanonId).toBe('T08n0250');

    // (c) 聖救度佛母二十一種禮讚經 -> T20n1108B ranks strictly #1 (not overtaken by T20n1103a)
    const tara21 = makeSyntheticEntry({
      id: 'db8-polyglotta-vid-1134',
      titleZh: '【DB8·奥斯陆多语对勘】《聖救度佛母二十一種禮讚經》梵藏漢對勘 (vid=1134)',
      titleSanskritIast: 'Tārānamaskāraikaviṃśatistotra (Twenty-One Praises of Tārā)',
      provenance: { databaseId: 'db8_polyglotta', editionCitation: 'Thesaurus Literaturae Buddhicae' },
    });
    const tara21Links = findMeritWikiLinksForEntry({
      entry: tara21,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(tara21Links[0]?.targetCanonId).toBe('T20n1108B');

    // (d) Śūraṃgamasamādhisūtra -> T15n0642 首楞嚴三昧經, NEVER T19n0945/T19n0947 首楞嚴咒
    const suramgamaSamadhi = makeSyntheticEntry({
      id: 'db11-idp-Or_15001_1',
      titleZh: '【DB11·IDP西域写卷】Or.15001/1《Śūraṃgamasamādhisūtra》',
      titleSanskritIast: 'Śūraṃgamasamādhisūtra',
      verses: [],
      provenance: { databaseId: 'db11_idp_dunhuang', editionCitation: 'IDP Or.15001/1' },
    });
    const ssLinks = findMeritWikiLinksForEntry({
      entry: suramgamaSamadhi,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: CANON_CATALOG,
    });
    expect(ssLinks[0]?.targetCanonId).toBe('T15n0642');
    expect(ssLinks.some((l) => l.targetCanonId === 'T19n0947' || l.targetCanonId === 'T19n0945')).toBe(false);

    // (e) Abhidhānôttara-tantra (circumflex ô + -taratantra) MUST NOT false-link to Tārā
    const abhidhanottara = makeSyntheticEntry({
      id: 'db14-utokyo-ms-0010',
      titleZh: '【DB14·东大梵本】Abhidhānôttara-tantra（Matsunami 10）',
      titleSanskritIast: 'Abhidhānôttara-tantra',
      verses: [],
      provenance: { databaseId: 'db14_utokyo_ms', editionCitation: 'Matsunami 10' },
    });
    expect(
      findMeritWikiLinksForEntry({ entry: abhidhanottara, meritIndex: REAL_MERIT_INDEX })
    ).toEqual([]);

    // (f) Ekākṣarakośa (single-syllable lexicon) MUST NOT false-link to T19n0951 一字佛頂輪王經
    const ekaksarakosa = makeSyntheticEntry({
      id: 'db12-ochs-ekaksarakosa',
      titleZh: '【DB12·牛津OCHS辞典】《Ekākṣarakośa (Oxford OCHS #46)》',
      titleSanskritIast: 'Ekākṣarakośa',
      verses: [],
      provenance: { databaseId: 'db12_ochs_sanskrit', editionCitation: 'OCHS #46' },
    });
    expect(
      findMeritWikiLinksForEntry({ entry: ekaksarakosa, meritIndex: REAL_MERIT_INDEX })
    ).toEqual([]);

    // (g) 《緣起初勝法門經》 (Pratītyasamutpāda sūtra, not Ye Dharmā gāthā) MUST NOT false-link to T16n0698 浴佛功德經
    const pratityaSutra = makeSyntheticEntry({
      id: 'db29-sc-sf238',
      titleZh: '《緣起初勝法門經》梵本',
      titleSanskritIast: 'Pratītyasamutpādādivibhaṅganirdeśasūtra',
      verses: [],
      provenance: { databaseId: 'db29_suttacentral_sanskrit', editionCitation: 'SuttaCentral sf238' },
    });
    expect(
      findMeritWikiLinksForEntry({ entry: pratityaSutra, meritIndex: REAL_MERIT_INDEX })
    ).toEqual([]);

    // (h) Fallback title guard: linking directly to T13n0407 without canonCatalog never displays generic "大乘经"
    const t407Entry = makeSyntheticEntry({
      id: 'synthetic-t407',
      titleZh: '虛空藏菩薩神呪經陀羅尼',
      taishoNo: 'T13n0407',
      provenance: { databaseId: 'db1_fangshan', cbetaId: 'T13n0407', editionCitation: 'T13n0407' },
    });
    const t407Links = findMeritWikiLinksForEntry({
      entry: t407Entry,
      meritIndex: REAL_MERIT_INDEX,
      canonCatalog: [],
    });
    expect(t407Links[0]?.targetCanonId).toBe('T13n0407');
    expect(t407Links[0]?.targetTitleZh).not.toBe('大乘经');
    expect(t407Links[0]?.targetTitleZh).toContain('虚空藏');
  });

  it('9. On-demand resolveMeritWikiLinksOnDemand (merits-meta-v2 + 64-way buckets, 0 monolith fetches) achieves 100% parity with full merits-index-v2', async () => {
    const fetchedUrls: string[] = [];
    resetMeritsServiceState();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const u = String(url);
        fetchedUrls.push(u);
        if (u.includes('merits-index-v2.json.gz') || u.includes('merits-index-v1.json.gz')) {
          throw new Error(`Monolith must NEVER be fetched during on-demand wiki-link resolution: ${u}`);
        }
        const m = u.match(/\/corpus\/(merits-meta-v2\.json\.gz|merits-buckets\/bucket-[0-9a-f]{2}\.json\.gz)$/);
        if (m) {
          const diskPath = path.join(ROOT, 'public/corpus', m[1]);
          const buf = fs.readFileSync(diskPath);
          return new Response(buf, {
            status: 200,
            headers: { 'content-type': 'application/gzip' },
          });
        }
        return new Response('not found', { status: 404 });
      })
    );

    try {
      const testEntries = [
        BUILTIN_DHARANI_CORPUS.find((e) => e.id.includes('F28n1071_pF28p0006a1401')),
        BUILTIN_DHARANI_CORPUS.find(
          (e) => e.provenance.databaseId === 'db1_fangshan' && e.titleZh.includes('光聚佛頂王')
        ),
        BUILTIN_DHARANI_CORPUS.find(
          (e) => e.provenance.databaseId === 'db1_fangshan' && e.titleZh.includes('毗俱胝')
        ),
        BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'canonical-gretil-ekadasamukha'),
        BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db13-taisho-sd-T18n0849_tt_1'),
      ].filter((x): x is DharaniEntry => Boolean(x));

      expect(testEntries.length).toBeGreaterThanOrEqual(4);

      for (const entry of testEntries) {
        const expected = findMeritWikiLinksForEntry({
          entry,
          meritIndex: REAL_MERIT_INDEX,
          canonCatalog: CANON_CATALOG,
          allEntries: BUILTIN_DHARANI_CORPUS,
          limit: 6,
        });
        const actual = await resolveMeritWikiLinksOnDemand({
          entry,
          canonCatalog: CANON_CATALOG,
          allEntries: BUILTIN_DHARANI_CORPUS,
          limit: 6,
        });

        const shape = (arr: typeof expected) =>
          arr.map((l) => ({
            targetKey: l.targetKey,
            targetCanonId: l.targetCanonId,
            scope: l.scope,
            targetObjectFilter: l.targetObjectFilter,
            scopedQuotesLen: l.scopedQuotes.length,
            totalTargetQuotesCount: l.totalTargetQuotesCount,
            scopedSummaryZh: l.scopedSummaryZh,
            matchScore: l.matchScore,
          }));

        expect(shape(actual)).toEqual(shape(expected));
      }

      expect(fetchedUrls.some((u) => u.includes('merits-meta-v2.json.gz'))).toBe(true);
      expect(fetchedUrls.some((u) => u.includes('merits-buckets/bucket-'))).toBe(true);
      expect(fetchedUrls.some((u) => u.includes('merits-index-v2.json.gz'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      resetMeritsServiceState();
    }
  });
});
