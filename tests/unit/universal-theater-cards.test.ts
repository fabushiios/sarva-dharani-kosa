import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  DATABASE_CATALOG_LIST,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../../src/core/databases/databaseCatalog';
import {
  CBETA_THEATER_STARTER_ITEMS,
  buildLightweightCanonCardEntry,
  hasAssociatedImageFolios,
  resolveTheaterCardKind,
  resolveTheaterCardMeta,
} from '../../src/core/theater/theaterCardKind';
import {
  buildCanonTheaterEntries,
  buildTheaterFeedPlaylist,
} from '../../src/core/theater/theaterFeed';
import {
  DISCOVERY_CATEGORIES,
  TheaterDiscoveryHome,
  filterDiscoveryEntries,
} from '../../src/components/theater/TheaterDiscoveryHome';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';
import type { ScriptVisibilityConfig } from '../../src/types/kosaTypes';

const DEFAULT_SCRIPTS: ScriptVisibilityConfig = {
  showSiddham: true,
  showDevanagari: false,
  showIast: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showClassicalZh: true,
  showMeaningZh: false,
  showMeaningEn: false,
  showIpa: false,
  showSyllableMeter: false,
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

describe('Universal All-Database Douyin Video Cards (32 Databases: Mantra + Han Sutra + Image Folio + Multilingual Source)', () => {
  it('exposes ALL 32 databases (incl. CBETA Canon, SAT Zuzoubu, JP IIIF, Koryo, Gandhari, BDRC, OTDO) in DISCOVERY_CATEGORIES with non-empty feeds', () => {
    const catIds = new Set(DISCOVERY_CATEGORIES.map((c) => c.id));
    for (const db of DATABASE_CATALOG_LIST) {
      expect(catIds.has(db.id), `Database "${db.id}" (${db.labelZh}) missing from DISCOVERY_CATEGORIES`).toBe(true);
    }
    expect(catIds.has('kind_han_sutra')).toBe(true);
    expect(catIds.has('kind_image_folio')).toBe(true);
    expect(catIds.has('kind_source_text')).toBe(true);

    const classicIds = new Set<string>([FIRST_SCREEN_CORPUS[0].id]);
    for (const cat of DISCOVERY_CATEGORIES) {
      const matched = filterDiscoveryEntries({
        entries: FIRST_SCREEN_CORPUS,
        allEntries: FIRST_SCREEN_CORPUS,
        category: cat.id,
        classicIds,
      });
      expect(matched.length, `Category "${cat.id}" (${cat.labelZh}) must resolve >= 1 card`).toBeGreaterThanOrEqual(1);
    }
  });

  it('classifies Sanskrit mantras, CBETA/Koryo ancient Chinese sutras, SAT/Kokusho IIIF image folios, and Gandhari/Tibetan primary sources accurately', () => {
    const heartCanon = buildLightweightCanonCardEntry(CBETA_THEATER_STARTER_ITEMS[0]);
    expect(resolveTheaterCardKind(heartCanon)).toBe('han-sutra');
    expect(resolveTheaterCardMeta(heartCanon).supportsHanRecitation).toBe(true);

    const koryo = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db25_koryo_tripitaka')!;
    expect(koryo).toBeTruthy();
    expect(resolveTheaterCardKind(koryo)).toBe('han-sutra');

    const satZuzo = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db23_sat_iconography_hbg')!;
    expect(satZuzo).toBeTruthy();
    expect(resolveTheaterCardKind(satZuzo)).toBe('image-folio');
    expect(hasAssociatedImageFolios(satZuzo)).toBe(true);

    const jpIiif = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db24_jp_iiif_manuscripts')!;
    expect(jpIiif).toBeTruthy();
    expect(resolveTheaterCardKind(jpIiif)).toBe('image-folio');

    const utokyo = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db14_utokyo_skt')!;
    expect(utokyo).toBeTruthy();
    expect(resolveTheaterCardKind(utokyo)).toBe('mantra');
    expect(hasAssociatedImageFolios(utokyo)).toBe(true);

    const gandhari = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db21_gandhari')!;
    expect(gandhari).toBeTruthy();
    expect(resolveTheaterCardKind(gandhari)).toBe('source-text');

    const bdrc = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db26_bdrc_openpecha')!;
    expect(bdrc).toBeTruthy();
    expect(resolveTheaterCardKind(bdrc)).toBe('source-text');
  });

  it('includes ALL 32 databases (including zero-verse image/text databases and CBETA) in buildTheaterFeedPlaylist', () => {
    const recommend = buildTheaterFeedPlaylist({
      channel: 'recommend',
      allEntries: FIRST_SCREEN_CORPUS,
      activeDatabaseId: 'all',
      bookmarkedIds: new Set(),
      canonCatalog: CBETA_THEATER_STARTER_ITEMS,
    });
    const representedDbs = new Set(recommend.map((e) => resolveEntryDatabaseId(e)));
    expect(representedDbs.has('cbeta_canon')).toBe(true);
    expect(representedDbs.has('db23_sat_iconography_hbg')).toBe(true);
    expect(representedDbs.has('db24_jp_iiif_manuscripts')).toBe(true);
    expect(representedDbs.has('db25_koryo_tripitaka')).toBe(true);
    expect(representedDbs.has('db21_gandhari')).toBe(true);
    expect(representedDbs.has('db27_otdo_dunhuang')).toBe(true);

    const cbetaFeed = buildTheaterFeedPlaylist({
      channel: 'database',
      allEntries: FIRST_SCREEN_CORPUS,
      activeDatabaseId: 'cbeta_canon',
      bookmarkedIds: new Set(),
      canonCatalog: CBETA_THEATER_STARTER_ITEMS,
    });
    expect(cbetaFeed.length).toBeGreaterThanOrEqual(CBETA_THEATER_STARTER_ITEMS.length);
    expect(cbetaFeed[0].id).toBe('canon-scripture-T08n0251');
  });

  it('renders tailored Douyin Discovery Home covers for Mantra, Han Sutra, Image Folio, and Multilingual Source cards', () => {
    const canonCards = buildCanonTheaterEntries(CBETA_THEATER_STARTER_ITEMS);
    const satZuzo = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db23_sat_iconography_hbg')!;
    const gandhari = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db21_gandhari')!;
    const mixedPlaylist = [FIRST_SCREEN_CORPUS[0], canonCards[0], satZuzo, gandhari];

    const html = renderToStaticMarkup(
      React.createElement(TheaterDiscoveryHome, {
        basePlaylist: mixedPlaylist,
        allEntries: FIRST_SCREEN_CORPUS,
        canonCatalog: CBETA_THEATER_STARTER_ITEMS,
        classicIds: new Set([FIRST_SCREEN_CORPUS[0].id]),
        category: 'all',
        onCategoryChange: () => {},
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        onOpenCardFullscreen: () => {},
      })
    );

    expect(html).toContain('data-card-kind="mantra"');
    expect(html).toContain('data-card-kind="han-sutra"');
    expect(html).toContain('data-card-kind="image-folio"');
    expect(html).toContain('data-card-kind="source-text"');
    expect(html).toContain('th-card-wheel-stage');
    expect(html).toContain('th-card-sutra-stage');
    expect(html).toContain('th-card-folio-stage');
    expect(html).toContain('th-card-source-stage');
    expect(html).toContain('CBETA 大藏经');
    expect(html).toContain('大正图像部');
  });

  it('renders Han Sutra & Source Text inside the UNIFIED NATIVE Douyin stage (hiding single-layer switches) while Image Folio uses the IIIF gallery stage', () => {
    const dbCounts = new Map<DatabaseGroupId, number>(
      DATABASE_CATALOG_LIST.map((d) => [d.id, 10])
    );

    const renderFullscreen = (entry: (typeof FIRST_SCREEN_CORPUS)[number]) =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: entry,
          allEntries: FIRST_SCREEN_CORPUS,
          canonCatalog: [...CBETA_THEATER_STARTER_ITEMS],
          dbCounts,
          activeDatabaseId: resolveEntryDatabaseId(entry),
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
          theme: 'dark',
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
        })
      );

    // 1. Classical Chinese Sutra (Heart Sutra from CBETA) -> UNIFIED NATIVE STAGE, ZERO layer switches!
    const heartCanon = buildLightweightCanonCardEntry(CBETA_THEATER_STARTER_ITEMS[0]);
    const hanHtml = renderFullscreen(heartCanon);
    expect(hanHtml).toContain('theater-lyrics-stage-pane');
    expect(hanHtml).toContain('is-single-layer-card');
    expect(hanHtml).toContain('theater-mv-focal-zone');
    expect(hanHtml).toContain('id="theater-rainbow-verse-rail"');
    expect(hanHtml).toContain('id="theater-dock-play-btn"');
    expect(hanHtml).toContain('data-card-kind="han-sutra"');
    expect(hanHtml).toContain('觀');
    expect(hanHtml).toContain('自在');
    expect(hanHtml).not.toContain('id="theater-universal-media-stage"');
    expect(hanHtml).not.toContain('id="theater-layer-switches-rail"');

    // 2. IIIF Image Folio card (DB23 SAT Zuzoubu) -> dedicated IIIF image gallery stage
    const satZuzo = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db23_sat_iconography_hbg')!;
    const folioHtml = renderFullscreen(satZuzo);
    expect(folioHtml).toContain('id="theater-universal-media-stage"');
    expect(folioHtml).toContain('data-universal-stage-kind="image-folio"');

    // 3. Multilingual Source Text card (DB21 Gandhari) -> UNIFIED NATIVE STAGE, single-layer switches hidden!
    const gandhari = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db21_gandhari')!;
    const sourceHtml = renderFullscreen(gandhari);
    expect(sourceHtml).toContain('theater-lyrics-stage-pane');
    expect(sourceHtml).toContain('is-single-layer-card');
    expect(sourceHtml).toContain('data-card-kind="source-text"');
    expect(sourceHtml).not.toContain('id="theater-universal-media-stage"');
    expect(sourceHtml).not.toContain('id="theater-layer-switches-rail"');

    // 4. Hybrid Mantra + IIIF card (DB14 UTokyo Sanskrit Manuscript) exposes 高清图卷 toggle & multi-layer switches
    const utokyo = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db14_utokyo_skt')!;
    const hybridHtml = renderFullscreen(utokyo);
    expect(hybridHtml).toContain('id="theater-toggle-folio-gallery-btn"');
    expect(hybridHtml).toContain('高清图卷');
    expect(hybridHtml).toContain('id="theater-layer-switches-rail"');
  });

  it('never leaks UI feature copy ("神经模型/神经朗读/48kHz") into starter verses or audio on non-flagship CBETA sutras like T19n1008', async () => {
    const { buildStarterTheaterVerses } = await import(
      '../../src/core/theater/theaterEntryHydrator'
    );
    const t19n1008 = buildLightweightCanonCardEntry({
      id: 'T19n1008',
      collection: 'T',
      vol: 'T19',
      title: '菩提場莊嚴陀羅尼經',
      byline: '唐 不空譯',
      dharani: 2,
      chars: 9820,
    });
    expect(t19n1008.meritsAndSummaryZh).not.toMatch(/神经|模型|48kHz|三态|注音/);
    // Must stay empty until the real CBETA `.json.gz` scripture arrives (never synthesize marketing text into verses!)
    const starterVerses = buildStarterTheaterVerses(t19n1008, 'han-sutra');
    expect(starterVerses).toEqual([]);
  });

  it('strictly excludes imageless text-only DB11 IDP, DB24 catalog/PDF/rights-reserved, and DB27 inscription entries from image-folio galleries', () => {
    const base = FIRST_SCREEN_CORPUS[0];
    const makeStub = (
      id: string,
      databaseId: DatabaseGroupId,
      extraProv: Record<string, unknown> = {}
    ) => ({
      ...base,
      id,
      titleZh: `Test Entry ${id}`,
      taishoNo: id,
      sutraSourceZh: '',
      verses: [],
      provenance: {
        sourceType: 'catalog',
        databaseId,
        editionCitation: id,
        ...extraProv,
      },
    });

    // Imageless text-only records MUST NOT be marked as image-folio!
    const imagelessCases: Array<[string, DatabaseGroupId]> = [
      ['db11-idp-IOL_San_913', 'db11_idp_dunhuang'],
      ['db11-idp-IOL_Tib_J_100', 'db11_idp_dunhuang'],
      ['db24-kokusho-catalog-200012345', 'db24_jp_iiif_manuscripts'],
      ['db24-rmda-cseas-RB00009999', 'db24_jp_iiif_manuscripts'],
      ['db24-tb-taisho-T0001', 'db24_jp_iiif_manuscripts'],
      ['db24-tb-repo-001', 'db24_jp_iiif_manuscripts'],
      ['db24-ryukoku-001', 'db24_jp_iiif_manuscripts'],
      ['db27-otdo-full-catalog-438', 'db27_otdo_dunhuang'],
      ['db27-otdo-insc_0001', 'db27_otdo_dunhuang'],
      ['db27-otdo-Pt_1287_no_manifest', 'db27_otdo_dunhuang'],
    ];
    for (const [id, dbId] of imagelessCases) {
      const entry = makeStub(id, dbId);
      expect(hasAssociatedImageFolios(entry), `${id} should NOT be treated as image-folio`).toBe(false);
    }

    // Verified IIIF manuscript / iconography records MUST be classified as image-folio
    const realFolioCases = [
      makeStub('db23-zuzo-zuzo-01-r3', 'db23_sat_iconography_hbg'),
      makeStub('db13-sat-zuzo-vol-01', 'db13_jp_mikkyo_siddham'),
      makeStub('db7-cudl-ms-add-1464', 'db7_cudl_hidas'),
      makeStub('db24-rmda-RB00000123', 'db24_jp_iiif_manuscripts'),
      makeStub('db24-tb-kanjur-001', 'db24_jp_iiif_manuscripts'),
      makeStub('db24-kokusho-100001406', 'db24_jp_iiif_manuscripts'),
      makeStub('db14-utokyo-ms-0003', 'db14_utokyo_skt'),
      makeStub('db27-otdo-Pt_1287', 'db27_otdo_dunhuang', {
        gretilRawUrl: 'https://gallica.bnf.fr/iiif/ark:/12148/btv1b8300938s/manifest.json',
      }),
    ];
    for (const entry of realFolioCases) {
      expect(hasAssociatedImageFolios(entry), `${entry.id} MUST have associated image folios`).toBe(true);
    }
  });

  it('renders Douyin Photo Mode photo-stack badges on Discovery cards, full-bleed Douyin Photo Carousel fullscreen, and valid /source-proxy/ fallback URLs', async () => {
    const { toFallbackProxiedImageUrl } = await import(
      '../../src/core/theater/theaterCardPreviewLoader'
    );
    const camUrl = 'https://images.lib.cam.ac.uk/iiif/MS-ADD-01464-000-00001.jp2/full/640,/0/default.jpg';
    const kokushoUrl = 'https://kotenseki.nijl.ac.jp/api/iiif/100001406/manifest.json';
    expect(toFallbackProxiedImageUrl(camUrl)).toBe(`/source-proxy/?url=${encodeURIComponent(camUrl)}`);
    expect(toFallbackProxiedImageUrl(kokushoUrl)).toBe(`/source-proxy/?url=${encodeURIComponent(kokushoUrl)}`);
    expect(toFallbackProxiedImageUrl('/source-proxy/?url=already')).toBeNull();

    const satZuzo = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db23_sat_iconography_hbg')!;
    const cardHtml = renderToStaticMarkup(
      React.createElement(TheaterDiscoveryHome, {
        basePlaylist: [satZuzo],
        allEntries: [satZuzo],
        canonCatalog: [],
        classicIds: new Set(),
        category: 'kind_image_folio',
        onCategoryChange: () => {},
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        onOpenCardFullscreen: () => {},
      })
    );
    expect(cardHtml).toContain('th-card-photo-stack-badge');
    expect(cardHtml).toContain('图文');
    expect(cardHtml).toContain('梵音图文');
    expect(cardHtml).not.toContain('抖音');
    expect(cardHtml).not.toContain('th-card-hover-play');

    const dbCounts = new Map<DatabaseGroupId, number>(
      DATABASE_CATALOG_LIST.map((d) => [d.id, 10])
    );
    const stageHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: satZuzo,
        allEntries: FIRST_SCREEN_CORPUS,
        canonCatalog: [...CBETA_THEATER_STARTER_ITEMS],
        dbCounts,
        activeDatabaseId: 'db23_sat_iconography_hbg',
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
        theme: 'dark',
        onToggleTheme: () => {},
        initialViewMode: 'fullscreen',
      })
    );
    expect(stageHtml).toContain('is-douyin-photo-stage-card');
    expect(stageHtml).toContain('is-douyin-photo-mode');
    expect(stageHtml).toContain('data-douyin-photo-carousel="true"');
    expect(stageHtml).toContain('th-dy-photo-viewport');
    expect(stageHtml).toContain('th-dy-top-hud');
    expect(stageHtml).not.toContain('抖音');
  });

  it('opens hybrid DB14 UTokyo 图文 cards directly in the IIIF folio gallery when initialStageMediaViewMode="folios" while preserving 返回梵音 toggle and zero 抖音 copy', async () => {
    const { isImageCoverPreferredCategory } = await import(
      '../../src/components/theater/TheaterDiscoveryHome'
    );
    expect(isImageCoverPreferredCategory('db14_utokyo_skt')).toBe(true);
    expect(isImageCoverPreferredCategory('kind_image_folio')).toBe(true);
    expect(isImageCoverPreferredCategory('all')).toBe(false);

    const utokyo = FIRST_SCREEN_CORPUS.find((e) => resolveEntryDatabaseId(e) === 'db14_utokyo_skt')!;
    expect(utokyo).toBeTruthy();

    // 1. On 东大贝叶经 category grid, hybrid DB14 card displays as 图文 with 梵音图文 (never 抖音图文)
    const db14HomeHtml = renderToStaticMarkup(
      React.createElement(TheaterDiscoveryHome, {
        basePlaylist: [utokyo],
        allEntries: [utokyo],
        canonCatalog: [],
        classicIds: new Set(),
        category: 'db14_utokyo_skt',
        onCategoryChange: () => {},
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        onOpenCardFullscreen: () => {},
      })
    );
    expect(db14HomeHtml).toContain('data-card-kind="image-folio"');
    expect(db14HomeHtml).toContain('梵音图文');
    expect(db14HomeHtml).not.toContain('抖音');

    // 2. Opening that card with initialStageMediaViewMode="folios" renders the IIIF folio gallery stage (not 梵本 lyrics) with a 返回梵音 toggle
    const dbCounts = new Map<DatabaseGroupId, number>(
      DATABASE_CATALOG_LIST.map((d) => [d.id, 10])
    );
    const folioOpenedHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: utokyo,
        allEntries: FIRST_SCREEN_CORPUS,
        canonCatalog: [...CBETA_THEATER_STARTER_ITEMS],
        dbCounts,
        activeDatabaseId: 'db14_utokyo_skt',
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
        theme: 'dark',
        onToggleTheme: () => {},
        initialViewMode: 'fullscreen',
        initialCategory: 'db14_utokyo_skt',
        initialStageMediaViewMode: 'folios',
      })
    );
    expect(folioOpenedHtml).toContain('id="theater-universal-media-stage"');
    expect(folioOpenedHtml).toContain('data-douyin-photo-carousel="true"');
    expect(folioOpenedHtml).toContain('返回梵音');
    expect(folioOpenedHtml).not.toContain('theater-lyrics-stage-pane');
    expect(folioOpenedHtml).not.toContain('抖音');
  });
});

