import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  THEATER_CHANNELS,
  accumulateWheelMantraDelta,
  buildTheaterFeedPlaylist,
  resolveTheaterVerseDisplay,
  type WheelAccumulatorState,
} from '../../src/core/theater/theaterFeed';
import { registerCatalogStubHint } from '../../src/core/corpus/catalogIndexTypes';
import {
  loadExperienceMode,
  loadTheme,
} from '../../src/services/storage/storageService';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import {
  TheaterLiveFocalVerse,
  buildScholarlySyllableCallout,
} from '../../src/components/theater/TheaterLiveFocalVerse';
import {
  THEATER_RAINBOW_PALETTE_SIZE,
  buildSemanticStageWindow,
  buildSemanticTheaterVerseSegments,
  buildTheaterInterlinearPlan,
  buildTheaterLayerFullCopyText,
  buildTheaterParallelColumnsLayout,
  getTheaterRainbowColorIndex,
  resolveGhostVerseLines,
  resolveParallelWindowLayerPresence,
  type TheaterScriptLayerId,
  type TheaterStageLayerFlags,
} from '../../src/core/theater/theaterInterlinear';
import { resolveEntryScriptLayerPresence } from '../../src/core/provenance/fieldProvenanceCore';
import { DharaniReader } from '../../src/components/reader/DharaniReader';
import { VerseBlock } from '../../src/components/reader/VerseBlock';
import {
  TheaterMeritsShowcase,
  TheaterStageMeritOverlay,
  buildTheaterMeritSources,
} from '../../src/components/theater/TheaterMeritsShowcase';
import { analyzeSanskritProsody } from '../../src/core/sanskrit/prosody';
import {
  alignDevanagariAksharasToSyllables,
  alignMeaningToSyllables,
} from '../../src/core/sanskrit/translitPlaybackAlign';
import {
  DISCOVERY_CATEGORIES,
  TheaterDiscoveryHome,
  filterDiscoveryCategories,
  filterDiscoveryEntries,
} from '../../src/components/theater/TheaterDiscoveryHome';
import {
  filterDiscoveryEntriesBySmartFacet,
  getEntryClickableSmartTags,
  resolveSmartTagRecallForQuery,
  resolveSutraCollectionForEntry,
  resolveTheaterCategorySmartFacets,
} from '../../src/core/theater/theaterSmartFacets';
import {
  MantraWheelSvg,
  TheaterBackdropMantraWheel,
  TheaterCornerMantraWheelButton,
  TheaterStageMantraWheel,
  buildFullMantraWheelModel,
  buildMantraWheelData,
  computeCenterSeedDrawPlacement,
  measureSiddhamSeedOpticalBox,
  resolveAvailableMantraScripts,
  resolveEntryOriginalScriptMode,
} from '../../src/components/theater/MantraWheelSvg';
import { renderChantingVideoFrame } from '../../src/services/chanting/chantingVideoRecorder';
import { ChantingVisualTimelineRecorder } from '../../src/services/chanting/chantingVideoCompactor';
import { MantraWheelZoomModal } from '../../src/components/theater/MantraWheelZoomModal';
import {
  Theater3DMantraRings,
  build3DRingLayers,
  buildFullConicalPagodaModel,
  computePagodaArchitecturalFrame,
} from '../../src/components/theater/Theater3DMantraRings';
import { encodeAnimatedGifSync } from '../../src/core/share/gifEncoder';
import { buildMantraGifFileName } from '../../src/services/share/mantraGifExporter';
import { Header } from '../../src/components/layout/Header';
import {
  THEATER_SEARCH_PRIMARY_TABS,
  buildDatabaseShelfGroups,
  buildFlagshipShelfModel,
  buildHighlightSegments,
  filterAndSortTheaterSearchHits,
  formatCompactCharCount,
  formatHitDurationPill,
} from '../../src/core/theater/theaterSearch';
import { TheaterSearchResultsView } from '../../src/components/theater/TheaterSearchResultsView';
import {
  CHANT_RATE_PRESETS,
  CHANT_RATE_MIN,
  CHANT_RATE_MAX,
  formatChantRateLabel,
} from '../../src/core/audio/chantRatePresets';
import {
  MAX_DIRECT_RAINBOW_SLOTS,
  SAMPLED_RAINBOW_SLOTS,
  buildRainbowRailSlots,
  buildRainbowScrubberSegments,
  buildRainbowSpectrumLinearGradient,
  buildRainbowVerseTooltipPreview,
  estimateVerseDurationWeight,
  findActiveRainbowSlotIndex,
  resolveActiveSlotProgressSpan,
  resolveRainbowSegmentIndexFromRatio,
  resolveRainbowSlotByRatio,
  resolveRainbowSlotColor,
  resolveRainbowSlotIndexFromRatio,
  resolveRainbowSlotRatio,
} from '../../src/core/theater/theaterRainbowRail';
import { sanskritAudioEngine, type PlaybackState } from '../../src/services/audio/sanskritAudioEngine';
import { searchAllByDatabase } from '../../src/core/search/searchEngine';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import type { DharaniEntry, ScriptVisibilityConfig } from '../../src/types/kosaTypes';
import type { DatabaseGroupId } from '../../src/core/databases/databaseCatalog';
import type { ScriptureMeritProfile } from '../../src/services/corpus/meritsService';
import type { MeritWikiLink } from '../../src/core/links/meritWikiLinkEngine';

const ROOT = path.resolve(__dirname, '../..');

const DEFAULT_SCRIPTS: ScriptVisibilityConfig = {
  showFullCombinedSummary: true,
  showSiddham: true,
  showDevanagari: false,
  showIast: true,
  showIpa: false,
  showProsodyMeter: false,
  showClassicalZh: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showMeaningZh: false,
  showMeaningEn: false,
  showWordGloss: false,
};

const IDLE_PLAYBACK: PlaybackState = {
  isPlaying: false,
  isLoadingAudio: false,
  autoplayBlocked: false,
  error: null,
  currentVerseIndex: null,
  currentSyllableIndex: null,
  currentSyllableInfo: null,
  currentSyllableClassicalZh: '',
  currentSyllableModernZh: '',
  syllableProgress: 0,
  verseProgress: 0,
  rate: 1.0,
  loopVerse: false,
  autoScroll: true,
  mode: 'neural-vits-48k',
  voice: 'male',
  omDroneActive: false,
  backendOnline: true,
  spriteCount: 612,
  onnxStatus: 'idle',
};

describe('Douyin Immersive Mantra Theater', () => {
  it('keeps SSR storage defaults non-breaking (scriptorium & light in Node)', () => {
    expect(loadExperienceMode()).toBe('scriptorium');
    expect(loadTheme()).toBe('light');
  });

  it('builds deduplicated swipeable playlists across all 4 channels including unhydrated cloud stubs', () => {
    const sample = FIRST_SCREEN_CORPUS[0];
    expect(sample).toBeTruthy();

    const syntheticStub: DharaniEntry = {
      ...sample,
      id: 'stub-db3-test-mantra',
      titleZh: '云端测试陀罗尼',
      provenance: {
        ...sample.provenance,
        databaseId: 'db3_dsbc_gretil',
      },
      verses: [],
    };
    registerCatalogStubHint(syntheticStub, {
      verseCount: 12,
      hasSanskrit: true,
    });

    const combined = [...FIRST_SCREEN_CORPUS, syntheticStub];
    const recommend = buildTheaterFeedPlaylist({
      channel: 'recommend',
      allEntries: combined,
      activeDatabaseId: 'db1_fangshan',
      bookmarkedIds: new Set([sample.id]),
      pinnedEntry: sample,
    });
    expect(recommend.length).toBeGreaterThanOrEqual(2);
    expect(recommend[0].id).toBe(sample.id);
    expect(new Set(recommend.map((e) => e.id)).size).toBe(recommend.length);
    expect(recommend.some((e) => e.id === syntheticStub.id)).toBe(true);

    const dbOnly = buildTheaterFeedPlaylist({
      channel: 'database',
      allEntries: combined,
      activeDatabaseId: 'db3_dsbc_gretil',
      bookmarkedIds: new Set(),
    });
    expect(dbOnly.some((e) => e.id === syntheticStub.id)).toBe(true);
    expect(
      dbOnly.every((e) => e.provenance.databaseId === 'db3_dsbc_gretil' || e.id.startsWith('db3'))
    ).toBe(true);

    const bookmarks = buildTheaterFeedPlaylist({
      channel: 'bookmarks',
      allEntries: combined,
      activeDatabaseId: 'all',
      bookmarkedIds: new Set([sample.id]),
    });
    expect(bookmarks.map((e) => e.id)).toEqual([sample.id]);

    expect(THEATER_CHANNELS.map((c) => c.id)).toEqual([
      'recommend',
      'database',
      'bookmarks',
    ]);
    expect(THEATER_CHANNELS.some((c) => c.labelZh.includes('经典名咒'))).toBe(false);
  });

  it('accumulates macOS trackpad micro-deltas and mouse wheel ticks with inertia lockout', () => {
    const state: WheelAccumulatorState = { accumY: 0, lastEventTs: 0, lastTriggerTs: 0 };

    // Small macOS trackpad deltas accumulate cleanly to trigger 'next'
    expect(accumulateWheelMantraDelta(state, { deltaX: 0, deltaY: 10, now: 1000 })).toBeNull();
    expect(accumulateWheelMantraDelta(state, { deltaX: 0, deltaY: 12, now: 1020 })).toBeNull();
    expect(accumulateWheelMantraDelta(state, { deltaX: 0, deltaY: 14, now: 1040 })).toBe('next');

    // Inertia tail inside 520ms cooldown is absorbed without double-skip
    expect(accumulateWheelMantraDelta(state, { deltaX: 0, deltaY: 45, now: 1200 })).toBeNull();

    // After cooldown, upward scroll cleanly triggers 'prev'
    expect(accumulateWheelMantraDelta(state, { deltaX: 0, deltaY: -18, now: 1650 })).toBeNull();
    expect(accumulateWheelMantraDelta(state, { deltaX: 0, deltaY: -18, now: 1670 })).toBe('prev');

    // Dominant horizontal swipe is ignored
    expect(accumulateWheelMantraDelta(state, { deltaX: 90, deltaY: 40, now: 2400 })).toBeNull();

    // Line-mode mouse wheel triggers immediately after cooldown
    expect(
      accumulateWheelMantraDelta(state, { deltaX: 0, deltaY: 1, deltaMode: 1, now: 2450 })
    ).toBe('next');
  });

  it('resolves clean multi-script verse display fields and inline karaoke spotlight with scholarly callout', () => {
    const firstVerse = FIRST_SCREEN_CORPUS[0].verses[1] || FIRST_SCREEN_CORPUS[0].verses[0];
    const display = resolveTheaterVerseDisplay(firstVerse, false);
    expect(display.iast.length).toBeGreaterThan(0);
    expect(display.siddham.length).toBeGreaterThan(0);
    expect(display.modernPhoneticZh.length).toBeGreaterThan(0);

    const prosody = analyzeSanskritProsody(firstVerse.iast);
    expect(prosody.length).toBeGreaterThanOrEqual(2);
    const callout = buildScholarlySyllableCallout(prosody[1]);
    expect(callout.iast).toBe(prosody[1].iast);
    expect(['—', '⏑']).toContain(callout.meterSymbol);

    const liveHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: firstVerse,
        display,
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: true,
        overrideActiveSylIndex: prosody[1].index,
        onPlaySingleSyllable: () => {},
      })
    );
    expect(liveHtml).toContain('is-live-karaoke');
    expect(liveHtml).toContain('data-siddham-iast-ruby="true"');
    expect(liveHtml).toContain('theater-karaoke-flow is-siddham-flow');
    expect(liveHtml).toContain('theater-k-tok is-siddham is-spoken');
    expect(liveHtml).toContain('theater-k-tok is-phonetic is-spoken');
    expect(liveHtml).toContain('<ruby class="siddham-iast-ruby">');
    expect(liveHtml).toContain('<rt class="siddham-iast-rt">');
    expect(liveHtml).toContain('theater-syl-callout');
    expect(liveHtml).toContain(callout.meterLabelZh);

    // When Siddhaṃ is toggled off, IAST seamlessly expands into its own karaoke row
    const standaloneIastLiveHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: firstVerse,
        display,
        layers: {
          showSiddham: false,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: true,
        overrideActiveSylIndex: prosody[1].index,
        onPlaySingleSyllable: () => {},
      })
    );
    expect(standaloneIastLiveHtml).toContain('theater-k-tok is-iast is-spoken');
  });

  it('highlights Siddham characters 1-to-1 per akshara (never grouping whole multi-syllable words) on Heart Sutra & db-original verses', () => {
    const heart = FIRST_SCREEN_CORPUS.find(
      (e) => e.id === 'canonical-gretil-prajnaparamita-hrdaya'
    )!;
    expect(heart).toBeDefined();
    const verse8 = heart.verses[7] || heart.verses.find((v) => v.iast.includes('samudaya'))!;
    expect(verse8).toBeDefined();
    const display8 = resolveTheaterVerseDisplay(verse8, false);
    const syls8 = analyzeSanskritProsody(verse8.iast);
    const muSyl = syls8.find((s) => s.iast === 'mu')!;
    expect(muSyl).toBeDefined();

    const heartHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: verse8,
        display: display8,
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: false,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: true,
        overrideActiveSylIndex: muSyl.index,
        onPlaySingleSyllable: () => {},
      })
    );

    // Exactly ONE Siddham akshara (`𑖦𑖲` for `mu`) is highlighted — NOT the entire 4-character word `𑖭𑖦𑖲𑖟𑖧`!
    const siddhamCellMatches = Array.from(
      heartHtml.matchAll(/class="[^"]*siddham-glyph theater-focal-siddham(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/div>/g)
    );
    expect(siddhamCellMatches.length).toBeGreaterThanOrEqual(8);
    const siddhamBlock = siddhamCellMatches.map((m) => m[1]).join('');
    expect(siddhamBlock.match(/theater-k-tok is-siddham is-spoken/g)).toHaveLength(1);
    expect(siddhamBlock).toContain('theater-syl-callout');
    expect(siddhamBlock).toMatch(
      /class="theater-k-tok is-siddham is-spoken[^"]*"[^>]*><span class="theater-syl-callout"[\s\S]*?<\/span><\/span><ruby class="siddham-iast-ruby"><span class="siddham-ruby-base">𑖦𑖲<\/span><rt class="siddham-iast-rt">mu<\/rt><\/ruby><\/span>/
    );
    expect(siddhamBlock).not.toContain('𑖭𑖦𑖲𑖟𑖧');
    // Conjunct ligatures (`𑖨𑖿𑖐𑖯` for `mār-gā`, `𑖢𑖿𑖝𑖰𑖨𑖿` for `prāp-tir`) stay intact on v7;
    // `𑖝𑖿𑖝𑖿𑖪𑖺` (`sat-tvo` in `bodhisattvo`) moved to split v8 (`Tasmāc Chāriputra...`).
    expect(siddhamBlock).toContain('>𑖨𑖿𑖐𑖯<');
    expect(siddhamBlock).toContain('>𑖢𑖿𑖝𑖰𑖨𑖿<');
    expect(siddhamBlock).toContain('class="theater-k-siddham-word"');
    const verse9 = heart.verses.find((v) => v.iast.includes('bodhisattvo'))!;
    const display9 = resolveTheaterVerseDisplay(verse9, false);
    const syls9 = analyzeSanskritProsody(verse9.iast);
    const tvoSyl = syls9.find((s) => s.iast === 'tvo')!;
    const heartV9Html = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: verse9,
        display: display9,
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: false,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: true,
        overrideActiveSylIndex: tvoSyl.index,
        onPlaySingleSyllable: () => {},
      })
    );
    expect(heartV9Html).toContain('>𑖝𑖿𑖝𑖿𑖪𑖺<');

    // db-original Siddham (preserving authentic `#SD-*` alternate-U `𑗜`) also highlights one akshara at a time!
    const dbOrigVerse = FIRST_SCREEN_CORPUS[0].verses[0];
    expect(dbOrigVerse.siddhamOriginal).toBeTruthy();
    const dbOrigDisplay = resolveTheaterVerseDisplay(dbOrigVerse, false);
    const dbOrigSyls = analyzeSanskritProsody(dbOrigVerse.iast);
    const dhiSyl = dbOrigSyls.find((s) => s.iast === 'dhi')!;
    expect(dhiSyl).toBeDefined();

    const dbOrigHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: dbOrigVerse,
        display: dbOrigDisplay,
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: true,
        overrideActiveSylIndex: dhiSyl.index,
        onPlaySingleSyllable: () => {},
      })
    );
    // Preserves authentic alternate-U glyph `𑖤𑗜` while highlighting ONLY `𑖠𑖰` (`dhi`), not the 5-akshara word `𑖤𑖺𑖠𑖰𑖭𑖝𑖿𑖝𑖿𑖪𑖸𑖥𑖿𑖧𑖾`
    expect(dbOrigHtml).toContain('>𑖤𑗜<');
    expect(dbOrigHtml).toMatch(
      /class="theater-k-tok is-siddham is-spoken[^"]*"[^>]*>[\s\S]*?<ruby class="siddham-iast-ruby"><span class="siddham-ruby-base">𑖠𑖰<\/span><rt class="siddham-iast-rt">dhi<\/rt><\/ruby><\/span>/
    );
    expect(dbOrigHtml).not.toContain('𑖤𑖺𑖠𑖰𑖭𑖝𑖿𑖝𑖿𑖪𑖸𑖥𑖿𑖧𑖾');
  });

  it('ranks dedicated linked merits cleanly and renders structured Douyin merits showcase + stage overlay', () => {
    const active = FIRST_SCREEN_CORPUS[0];
    const thinOwn: ScriptureMeritProfile = {
      hasMerits: true,
      summaryZh: '诸佛心陀罗尼集总述。',
      tags: ['增长福慧'],
      bulletPointsZh: ['总持诸佛心髓'],
      evidenceQuotes: [{ quote: '此陀罗尼名为诸佛心。', targetObject: 'DHARANI' }],
      provenance: 'llm-grounded',
    };
    const richLinked: MeritWikiLink = {
      targetKey: 'canon:T19n0945',
      targetCanonId: 'T19n0945',
      targetTitleZh: '大佛顶首楞严经',
      targetCodeId: 'T19n0945',
      targetDbLabel: 'CBETA 藏经',
      fullProfile: thinOwn,
      scope: 'dharani-subentity',
      matchedSubEntityNames: ['大白伞盖陀罗尼'],
      scopedSummaryZh: '持诵大佛顶大白伞盖神咒，能息一切灾厄障难、成就无上菩提。',
      scopedBulletPointsZh: ['消伏一切魔障灾厄', '成就无上正等菩提'],
      practiceConditionZh: '至诚清净受持读诵或书写佩带。',
      tags: ['息灾护身', '降魔护持'],
      scopedQuotes: [
        { quote: '十方如来因此咒心，得成无上正遍知觉。', targetObject: 'DHARANI', targetNameZh: '楞严咒心' },
        { quote: '一切众生若能受持，诸魔恶鬼悉不能侵。', targetObject: 'DHARANI', targetNameZh: '大白伞盖' },
      ],
      totalTargetQuotesCount: 12,
      matchReason: '专咒原典双链',
      score: 100,
    };

    const ranked = buildTheaterMeritSources({
      entry: active,
      ownMeritProfile: thinOwn,
      linkedMerits: [richLinked],
    });
    expect(ranked.length).toBe(2);
    expect(ranked[0].sourceCodeId).toBe('T19n0945');

    const drawerHtml = renderToStaticMarkup(
      React.createElement(TheaterMeritsShowcase, {
        entry: active,
        ownMeritProfile: thinOwn,
        linkedMerits: [richLinked],
        loadingMerits: false,
        hasReadableSource: true,
        onOpenOriginalTab: () => {},
        onOpenAiTab: () => {},
        onOpenScriptorium: () => {},
      })
    );
    expect(drawerHtml).toContain('id="theater-merits-showcase"');
    expect(drawerHtml).not.toContain('id="btn-toggle-stage-merit-card"');
    expect(drawerHtml).not.toContain('tm-hero-summary');
    expect(drawerHtml).not.toContain('tm-bullet-list');
    expect(drawerHtml).not.toContain('核心利益要点');
    expect(drawerHtml).toContain('受持仪轨与要领');
    expect(drawerHtml).toContain('原典核验引文（2 句）');
    expect(drawerHtml).toContain('十方如来因此咒心');

    const stageCardHtml = renderToStaticMarkup(
      React.createElement(TheaterStageMeritOverlay, {
        entry: active,
        ownMeritProfile: thinOwn,
        linkedMerits: [richLinked],
        onOpenFullMerits: () => {},
        onDismiss: () => {},
      })
    );
    expect(stageCardHtml).toContain('id="theater-stage-merit-card"');
    expect(stageCardHtml).toContain('核心功德');
    expect(stageCardHtml).toContain('详览');
  });

  it('packs 100% of ALL database original verses into compact-center Mantra Wheel SVGs with live verse highlight spans', () => {
    const hydrated = FIRST_SCREEN_CORPUS[0]; // DB1 Fangshan 487-verse mantra
    const model = buildFullMantraWheelModel(hydrated);
    expect(model.totalVersesIncluded).toBe(hydrated.verses.length);
    expect(model.fullRings.length).toBeGreaterThanOrEqual(12);
    expect(model.verseSpanMap.has(0)).toBe(true);
    expect(model.verseSpanMap.has(hydrated.verses.length - 1)).toBe(true);

    const data = buildMantraWheelData(hydrated);
    expect(data.outerRing.length).toBeGreaterThan(8);
    expect(data.middleRing.length).toBeGreaterThan(8);
    expect(data.innerRing.length).toBeGreaterThan(8);
    expect(data.coreRing.length).toBeGreaterThan(8);

    const cardSvg = renderToStaticMarkup(
      React.createElement(MantraWheelSvg, { entry: hydrated, variant: 'card' })
    );
    expect(cardSvg).toContain('mantra-wheel-svg is-variant-card');
    expect(cardSvg).toContain('viewBox="0 0 400 400"');
    expect(cardSvg).toContain('r="42"'); // compact 21% core radius
    expect(cardSvg).toContain('<textPath');
    expect(cardSvg).toContain('mantra-wheel-rings');
    expect(cardSvg).toContain('mantra-wheel-center');

    // Stage variant highlights the exact recited verse with glowing arc + tspan + live beacon
    const stageSvg = renderToStaticMarkup(
      React.createElement(MantraWheelSvg, {
        entry: hydrated,
        variant: 'stage',
        activeVerseIdx: 261,
        activeVerseProgress: 0.5,
        isChanting: true,
      })
    );
    expect(stageSvg).toContain('mantra-wheel-active-arcs');
    expect(stageSvg).toContain('mw-active-verse-tspan');
    expect(stageSvg).toContain('mantra-wheel-live-beacon');

    const avatarSvg = renderToStaticMarkup(
      React.createElement(MantraWheelSvg, { entry: hydrated, variant: 'avatar' })
    );
    expect(avatarSvg).toContain('mantra-wheel-svg is-variant-avatar');
    expect(avatarSvg).toContain('<textPath');

    const stubEntry: DharaniEntry = {
      ...hydrated,
      id: 'stub-wheel-test',
      titleZh: '佛顶尊胜陀罗尼经',
      titleSanskritIast: 'uṣṇīṣavijayā dhāraṇī',
      bijaIast: 'bhrūṃ',
      verses: [],
    };
    const stubData = buildMantraWheelData(stubEntry);
    expect(stubData.outerRing).toContain('佛顶尊胜陀罗尼经');
    expect(stubData.centerBijaSiddham).toBeTruthy();
  });

  it('keeps wheels 100% pure single-script per database (pure Han for Chinese-only DB1, pure Siddham for Sanskrit IAST DBs) and provides clickable zoom affordance on stage wheel', () => {
    const siddhamRange = /[\u{11580}-\u{115FF}]/u;
    const hanRange = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{2FA1F}]/u;

    // 1. DB1 Fangshan F28n1071 (Chinese-only stele with mixed/derived Siddham reference) -> 100% pure Han!
    const fangshan = FIRST_SCREEN_CORPUS[0];
    expect(resolveEntryOriginalScriptMode(fangshan)).toBe('classical');
    const fangshanModel = buildFullMantraWheelModel(fangshan);
    expect(fangshanModel.originalScriptMode).toBe('classical');
    expect(fangshanModel.originalScriptLabel).toBe('原典古汉');
    expect(fangshanModel.totalVersesIncluded).toBe(fangshan.verses.length);
    const allFangshanText = fangshanModel.fullRings.map((r) => r.text).join('');
    expect(hanRange.test(allFangshanText)).toBe(true);
    expect(siddhamRange.test(allFangshanText)).toBe(false);

    // 2. GRETIL authentic Sanskrit IAST database -> 100% pure lossless Siddhaṃ (zero Han mixed in!)
    const gretil = FIRST_SCREEN_CORPUS.find(
      (e) => e.id.startsWith('canonical-gretil-') && e.verses.length > 0
    );
    expect(gretil).toBeTruthy();
    expect(resolveEntryOriginalScriptMode(gretil!)).toBe('iast-siddham');
    const gretilModel = buildFullMantraWheelModel(gretil!);
    expect(gretilModel.originalScriptMode).toBe('iast-siddham');
    expect(gretilModel.originalScriptLabel).toBe('梵本悉昙');
    expect(gretilModel.totalVersesIncluded).toBe(gretil!.verses.length);
    const allGretilText = gretilModel.fullRings.map((r) => r.text).join('');
    expect(siddhamRange.test(allGretilText)).toBe(true);
    expect(hanRange.test(allGretilText)).toBe(false);

    // 3. Discovery Card SVG (SSR) renders ALL concentric rings (100% full content, pure Han rings!)
    const cardHtml = renderToStaticMarkup(
      React.createElement(MantraWheelSvg, { entry: fangshan, variant: 'card' })
    );
    expect(cardHtml).toContain('is-variant-card');
    const cardRingMatches = [...cardHtml.matchAll(/<textPath[^>]*>([\s\S]*?)<\/textPath>/g)];
    expect(cardRingMatches.length).toBe(fangshanModel.fullRings.length);
    const cardRingText = cardRingMatches.map((m) => m[1]).join('');
    expect(hanRange.test(cardRingText)).toBe(true);
    expect(siddhamRange.test(cardRingText)).toBe(false);

    // 4. Left-wing TheaterStageMantraWheel renders clickable zoom affordance
    const stagePanelHtml = renderToStaticMarkup(
      React.createElement(TheaterStageMantraWheel, {
        entry: fangshan,
        activeVerseIdx: 0,
        isPlaying: false,
        rate: 1,
      })
    );
    expect(stagePanelHtml).toContain('theater-stage-wheel-frame is-zoomable');
    expect(stagePanelHtml).toContain('点击放大查看全本咒轮');
    expect(stagePanelHtml).toContain('点击放大细读');
  });

  it('keeps DB2 Taisho cards stable across hydration (never evicted or swapping), blocks Latin diacritic leaks on Han stubs, and enlarges short mantras (e.g. DB13 Vairocana) into full harmonious concentric rings', () => {
    const hanRange = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{2FA1F}]/u;
    const latinDiacriticRange = /[a-zA-Z\u00C0-\u024F\u1E00-\u1EFF]/;

    // 1. DB2 Taishō Classical Han stub carrying derived IAST rawSnippet ('namo ratnatrayāya')
    //    must NEVER leak single diacritic 'ā' — must stay 100% pure Han before & after hydration!
    const db2Base = FIRST_SCREEN_CORPUS.find((e) => e.provenance?.databaseId === 'db2_taisho_ext')!;
    expect(db2Base).toBeTruthy();
    const db2Stub: DharaniEntry = {
      ...db2Base,
      id: 'db2-taisho-T21n1336_087',
      titleZh: '【DB2·大正古译】觀世音說治五舌塞喉陀羅尼（陀羅尼雜集）',
      provenance: { ...db2Base.provenance, rawSnippet: 'namo ratnatrayāya' },
      verses: [],
    };
    registerCatalogStubHint(db2Stub, { verseCount: 11, hasSanskrit: true });
    const stubModel = buildFullMantraWheelModel(db2Stub);
    const stubText = stubModel.fullRings.map((r) => r.text).join('');
    expect(hanRange.test(stubText)).toBe(true);
    expect(latinDiacriticRange.test(stubText)).toBe(false);

    // 2. Hydrating a DB2 entry (derived-reference IAST, db-original classicalTranslitZh)
    //    must keep its exact playlist membership & position unchanged (zero card-swapping loop!)
    const db2Hydrated: DharaniEntry = {
      ...db2Stub,
      verses: db2Base.verses,
    };
    registerCatalogStubHint(db2Hydrated, { verseCount: 11, hasSanskrit: true });

    const beforeFeed = buildTheaterFeedPlaylist({
      channel: 'recommend',
      allEntries: [...FIRST_SCREEN_CORPUS, db2Stub],
      activeDatabaseId: 'all',
      bookmarkedIds: new Set(),
      pinnedEntry: FIRST_SCREEN_CORPUS[0],
    });
    const afterFeed = buildTheaterFeedPlaylist({
      channel: 'recommend',
      allEntries: [...FIRST_SCREEN_CORPUS, db2Hydrated],
      activeDatabaseId: 'all',
      bookmarkedIds: new Set(),
      pinnedEntry: FIRST_SCREEN_CORPUS[0],
    });
    expect(beforeFeed.some((e) => e.id === 'canon-scripture-T21n1336')).toBe(true);
    expect(afterFeed.some((e) => e.id === 'canon-scripture-T21n1336')).toBe(true);
    expect(beforeFeed.some((e) => e.id === db2Stub.id)).toBe(false);
    expect(afterFeed.some((e) => e.id === db2Hydrated.id)).toBe(false);
    expect(afterFeed.map((e) => e.id)).toEqual(beforeFeed.map((e) => e.id));

    // 3. DB13 Vairocana (3-syllable short mantra '𑖀 𑖤𑖾 𑖭𑖾') enlarges font boldly (>=30px)
    //    and fills ALL concentric rings from outer rim right down to the crimson core!
    const vairocana = FIRST_SCREEN_CORPUS.find((e) => e.id === 'db13-taisho-sd-T18n0849_tt_1')!;
    expect(vairocana).toBeTruthy();
    const vModel = buildFullMantraWheelModel(vairocana);
    expect(vModel.originalScriptMode).toBe('siddham');
    expect(vModel.fullRings.length).toBeGreaterThanOrEqual(3);
    expect(vModel.fullRings[0].fontSize).toBeGreaterThanOrEqual(30);
    // Innermost ring hugs close to the core (r <= 85) -> zero empty red void!
    expect(vModel.fullRings[vModel.fullRings.length - 1].radius).toBeLessThanOrEqual(85);
    // Every single ring is well-populated (never sparse or truncated!)
    for (const r of vModel.fullRings) {
      expect(r.text.trim().length).toBeGreaterThanOrEqual(12);
    }
  });

  it('maps each visible script row 1-to-1 to a 3D volumetric rotating ring', () => {
    const active = FIRST_SCREEN_CORPUS[0];
    const disp = resolveTheaterVerseDisplay(active.verses[0], false);

    const fourLayers = build3DRingLayers(disp, {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: true,
      showDevanagari: false,
      showMeaningZh: false,
    });
    expect(fourLayers.map((r) => r.id)).toEqual(['siddham', 'phonetic', 'iast', 'classical']);
    // Upright conical pagoda (圆锥塔): top spire (idx=0) has smallest radius & highest elevation,
    // widening monotonically down to the broad base (idx=3) at lowest elevation.
    expect(fourLayers[3].radiusPx).toBeGreaterThan(fourLayers[0].radiusPx);
    expect(fourLayers[0].yOffsetPx).toBeLessThan(fourLayers[3].yOffsetPx);

    const fiveLayers = build3DRingLayers(disp, {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: true,
      showDevanagari: true,
      showMeaningZh: false,
    });
    expect(fiveLayers.map((r) => r.id)).toEqual([
      'siddham',
      'phonetic',
      'iast',
      'classical',
      'devanagari',
    ]);

    const ringsHtml = renderToStaticMarkup(
      React.createElement(Theater3DMantraRings, {
        entry: active,
        display: disp,
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: true,
        rate: 1.25,
      })
    );
    expect(ringsHtml).toContain('id="theater-3d-mantra-rings"');
    expect(ringsHtml).toContain('data-ring-layer="siddham"');
    expect(ringsHtml).toContain('data-ring-layer="phonetic"');
    expect(ringsHtml).toContain('data-ring-layer="iast"');
    expect(ringsHtml).toContain('data-ring-layer="classical"');
    expect(ringsHtml).toContain('th3d-glyph-depth');
    expect(ringsHtml).toContain('4 圈 · 1.25x 顺旋');
  });

  it('filters Douyin Jingxuan Discovery Home categories without 经典名咒 and renders Mantra Wheel thumbnails & avatars', () => {
    const active = FIRST_SCREEN_CORPUS[0];
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);

    expect(DISCOVERY_CATEGORIES.length).toBeGreaterThanOrEqual(12);
    expect(DISCOVERY_CATEGORIES[0]).toEqual({ id: 'all', labelZh: '全部' });
    expect(DISCOVERY_CATEGORIES.some((c) => c.labelZh.includes('经典名咒'))).toBe(false);

    const classicIds = new Set([active.id]);
    const allFiltered = filterDiscoveryEntries({
      entries: FIRST_SCREEN_CORPUS,
      allEntries: FIRST_SCREEN_CORPUS,
      category: 'all',
      classicIds,
    });
    expect(allFiltered.length).toBe(FIRST_SCREEN_CORPUS.length);

    // Hard regression invariant: EVERY single Discovery category (including DB2 Taishō,
    // Shingon, Dunhuang, Nepal, 84000, CUDL, Muktabodha & all 4 merit categories) MUST
    // resolve non-empty results against allEntries even when basePlaylist is truncated!
    for (const cat of DISCOVERY_CATEGORIES) {
      const matched = filterDiscoveryEntries({
        entries: [FIRST_SCREEN_CORPUS[0]],
        allEntries: FIRST_SCREEN_CORPUS,
        category: cat.id,
        classicIds,
      });
      expect(matched.length, `Category "${cat.id}" (${cat.labelZh}) must not be empty`).toBeGreaterThanOrEqual(1);
    }

    const homeHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: active,
        allEntries: FIRST_SCREEN_CORPUS,
        canonCatalog: [],
        dbCounts,
        activeDatabaseId: 'db1_fangshan',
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
        onSelectSearchSuggestion: () => {},
        onSubmitFullSearch: () => {},
        onSwitchToScriptorium: () => {},
        onAskBuddhistAiFull: () => {},
        theme: 'dark',
        onToggleTheme: () => {},
      })
    );

    expect(homeHtml).toContain('data-theme-mode="dark"');
    expect(homeHtml).toContain('data-theater-view="home"');
    expect(homeHtml).toContain('id="theater-discovery-home"');
    expect(homeHtml).toContain('id="theater-discovery-grid"');
    expect(homeHtml).toContain('th-home-card');
    expect(homeHtml).toContain('th-card-wheel-svg');
    expect(homeHtml).toContain('th-card-author-avatar');
    expect(homeHtml).toContain('mantra-wheel-svg is-variant-card');
    expect(homeHtml).toContain('mantra-wheel-svg is-variant-mini-avatar');
    expect(homeHtml).toContain('id="theater-nav-home-jingxuan"');
    expect(homeHtml).toContain('id="theater-nav-enter-fullscreen"');
    expect(homeHtml).toContain('id="btn-enter-fullscreen-feed"');
    expect(homeHtml).toContain('id="btn-switch-to-scriptorium"');
    expect(homeHtml).toContain('id="btn-switch-to-scriptorium-mobile"');
    expect(homeHtml).toContain('id="theater-theme-toggle-btn"');
    expect(homeHtml).toContain('id="theater-mobile-search-btn"');
    expect(homeHtml).not.toContain('经典名咒');
    expect(homeHtml).not.toContain('>名咒<');
    for (const cat of DISCOVERY_CATEGORIES.slice(0, 6)) {
      expect(homeHtml).toContain(cat.labelZh);
    }
    expect(homeHtml).not.toContain('id="theater-video-stage"');
  });

  it('renders Fullscreen Cinema 3-zone stage (stationary switches, left Mantra Wheel, center lyrics, right 3D rings & mobile pane switcher)', () => {
    const active = FIRST_SCREEN_CORPUS[0];
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);

    const renderMode = (theme: 'dark' | 'light', isPlaying = false) =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: active,
          allEntries: FIRST_SCREEN_CORPUS,
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: 'db1_fangshan',
          onSelectDatabaseId: () => {},
          onSelectEntry: () => {},
          bookmarkedIds: new Set<string>(),
          onToggleBookmark: () => {},
          scriptConfig: DEFAULT_SCRIPTS,
          onScriptConfigChange: () => {},
          playbackState: { ...IDLE_PLAYBACK, isPlaying, currentVerseIndex: isPlaying ? 1 : null },
          onStopPlayback: () => {},
          onPlaySingleSyllable: () => {},
          onRequestShare: () => {},
          onSelectSearchSuggestion: () => {},
          onSubmitFullSearch: () => {},
          onSwitchToScriptorium: () => {},
          onAskBuddhistAiFull: () => {},
          theme,
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
        })
      );

    const darkHtml = renderMode('dark', false);
    expect(darkHtml).toContain('data-theme-mode="dark"');
    expect(darkHtml).toContain('data-theater-view="fullscreen"');
    expect(darkHtml).toContain('id="theater-video-stage"');
    expect(darkHtml).toContain('id="theater-exit-fullscreen-btn"');
    expect(darkHtml).toContain('id="theater-fullscreen-search-input"');
    expect(darkHtml).toContain('id="theater-mv-lyrics-viewport"');
    expect(darkHtml).toContain('is-mv-draggable');
    expect(darkHtml).toContain('id="theater-mobile-mv-drag-toggle"');
    expect(darkHtml).toContain('id="theater-video-scrubber"');
    expect(darkHtml).toContain('id="theater-cinema-dock"');
    expect(darkHtml).toContain('id="theater-dock-play-btn"');
    expect(darkHtml).toContain('id="theater-dock-autoadvance"');
    expect(darkHtml).toContain('id="theater-dock-cleanscreen"');
    expect(darkHtml).toContain('id="btn-switch-to-scriptorium"');
    expect(darkHtml).toContain('id="theater-theme-toggle-btn"');
    expect(darkHtml).toContain('id="theater-mobile-search-btn"');

    // Stationary left-edge script layer toggle rail (zero vertical bounce!)
    expect(darkHtml).toContain('id="theater-layer-switches-rail"');
    expect(darkHtml).toContain('id="theater-layer-toggle-siddham"');
    expect(darkHtml).toContain('id="theater-layer-toggle-phonetic"');
    expect(darkHtml).toContain('id="theater-layer-toggle-iast"');
    expect(darkHtml).toContain('id="theater-layer-toggle-classical"');
    expect(darkHtml).toContain('id="theater-layer-toggle-devanagari"');
    expect(darkHtml).toContain('id="theater-layer-toggle-meaning"');

    // Left/right wing triptych panes & old music turntable disc are replaced by the clean centered lyrics stage
    // and the bottom-right rotating Mantra Wheel & 3D Conical Pagoda launcher (`#theater-action-mantra-wheel`).
    expect(darkHtml).not.toContain('id="theater-stage-mantra-wheel"');
    expect(darkHtml).not.toContain('id="theater-3d-mantra-rings"');
    expect(darkHtml).not.toContain('id="theater-pane-switcher"');
    expect(darkHtml).not.toContain('id="theater-action-disc"');
    expect(darkHtml).toContain('theater-stage-center-viewport');
    expect(darkHtml).toContain('id="theater-action-mantra-wheel"');
    expect(darkHtml).toContain('咒轮·塔');
    expect(darkHtml).toContain('id="theater-dock-acoustic-btn"');

    // Mantra Wheel avatar & bottom-right launcher on the right rail
    expect(darkHtml).toContain('theater-avatar-seal is-wheel-avatar');
    expect(darkHtml).toContain('mantra-wheel-svg is-variant-avatar');

    // Removed title merits strip, stage floating card, dock merit card, and duplicate subtitle button
    expect(darkHtml).not.toContain('id="theater-caption-merit-bar"');
    expect(darkHtml).not.toContain('id="theater-dock-merit-card-btn"');
    expect(darkHtml).not.toContain('舞台浮卡');
    expect(darkHtml).not.toContain('功德浮卡');
    expect(darkHtml).not.toContain('>字幕<');

    for (const actionId of [
      'theater-action-library',
      'theater-action-bookmark',
      'theater-action-scroll',
      'theater-action-merits',
      'theater-action-ai',
      'theater-action-share',
      'theater-action-mantra-wheel',
    ]) {
      expect(darkHtml).toContain(`id="${actionId}"`);
    }
    expect(darkHtml).not.toContain('audio-onnx-ready-dot');
    expect(darkHtml).not.toContain('theater-left-rail');

    // During active chanting, detached top halo disappears and inline karaoke + callout take over
    const playingHtml = renderMode('dark', true);
    expect(playingHtml).not.toContain('theater-live-halo');
    expect(playingHtml).toContain('is-live-karaoke');
    expect(playingHtml).toContain('theater-syl-callout');

    const lightHtml = renderMode('light', false);
    expect(lightHtml).toContain('data-theme-mode="light"');
  });

  it('renders quick-return Douyin Theater button in Header while preserving SEO/AI links & popover', () => {
    const html = renderToStaticMarkup(
      React.createElement(Header, {
        searchQuery: '',
        onSearchChange: () => {},
        allEntries: FIRST_SCREEN_CORPUS,
        canonCatalogCount: 0,
        onSelectSuggestion: () => {},
        activeTab: 'canon-reader',
        onTabChange: () => {},
        theme: 'dark',
        onToggleTheme: () => {},
        onEnterTheaterMode: () => {},
      })
    );
    expect(html).toContain('id="header-theater-mode-btn"');
    expect(html).toContain('梵音剧场');
    expect(html).not.toContain('抖音');
    expect(html).toContain('id="header-buddhist-ai-shortcut"');
    expect(html).toContain('id="header-seo-encyclopedia-link"');
    expect(html).toContain('header-tools-popover');
  });

  it('code-splits lightweight theater-home.css in main.tsx, lazy-loads full theater.css & scriptorium.css, and includes dark-default pre-paint boot script', () => {
    const mainTsx = fs.readFileSync(path.join(ROOT, 'src/main.tsx'), 'utf8');
    expect(mainTsx).toContain('./styles/theater-home.css');
    expect(mainTsx).not.toContain('./styles/scriptorium.css');
    expect(mainTsx).not.toContain('./styles/theater.css');

    const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
    expect(appTsx).toContain('./styles/scriptorium.css');
    const theaterTsx = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    expect(theaterTsx).toContain('../../styles/theater.css');

    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toContain('sarva_dharani_theme_v1');
    expect(indexHtml).toContain("document.documentElement.setAttribute('data-theme', mode)");
  });

  it('guarantees no two vertically adjacent lines share the same script type across wrapped interlinear bands and ghost boundaries', () => {
    const heartSutra = FIRST_SCREEN_CORPUS.find(
      (e) => e.id === 'canonical-gretil-prajnaparamita-hrdaya'
    );
    expect(heartSutra).toBeTruthy();
    const v7 = heartSutra!.verses[6];
    const v8 = heartSutra!.verses[7];
    const v9 = heartSutra!.verses[8];
    expect(v8).toBeTruthy();

    const d7 = resolveTheaterVerseDisplay(v7, false);
    const d8 = resolveTheaterVerseDisplay(v8, false);
    const d9 = resolveTheaterVerseDisplay(v9, false);

    const assertNoAdjacentSameLayer = (seq: TheaterScriptLayerId[], label: string) => {
      for (let i = 1; i < seq.length; i++) {
        expect(seq[i], `${label} had duplicate adjacent layer "${seq[i]}" at line ${i}`).not.toBe(
          seq[i - 1]
        );
      }
    };

    const combos: Array<{ name: string; layers: TheaterStageLayerFlags }> = [
      {
        name: 'siddham + phonetic',
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: false,
          showClassicalZh: false,
          showDevanagari: false,
          showMeaningZh: false,
        },
      },
      {
        name: 'siddham + phonetic + iast',
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
      },
      {
        name: 'phonetic + iast (siddham toggled off)',
        layers: {
          showSiddham: false,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: false,
          showDevanagari: false,
          showMeaningZh: false,
        },
      },
      {
        name: 'siddham + meaningZh (long gloss interleaved)',
        layers: {
          showSiddham: true,
          showModernPhoneticZh: false,
          showIast: false,
          showClassicalZh: false,
          showDevanagari: false,
          showMeaningZh: true,
        },
      },
      {
        name: 'all layers enabled including devanagari & meaningZh',
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: true,
          showDevanagari: true,
          showMeaningZh: true,
        },
      },
    ];

    for (const combo of combos) {
      const plan = buildTheaterInterlinearPlan(v8, d8, combo.layers);
      const stack: TheaterScriptLayerId[] = [
        ...plan.activeAlignedLayers,
        ...(plan.interleaveMeaningInUnits ? (['meaning'] as const) : []),
      ];
      expect(stack.length, combo.name).toBeGreaterThanOrEqual(2);
      expect(plan.units.length, combo.name).toBeGreaterThanOrEqual(8);

      // Every single interlinear column stays compact (<= 6 syllables) so no layer wraps internally
      for (const u of plan.units) {
        expect(u.syllables.length, `${combo.name} unit ${u.id}`).toBeLessThanOrEqual(6);
      }

      // Lossless syllable preservation across all units
      const flattenedSylIndices = plan.units.flatMap((u) => u.syllables.map((s) => s.index));
      expect(flattenedSylIndices).toEqual(plan.enrichedSyllables.map((s) => s.index));

      // Verify full vertical sequence: Ghost -2 -> Ghost -1 -> 3 wrapped Focal bands -> Ghost +1 -> Ghost +2
      const gPrev = resolveGhostVerseLines(d7, combo.layers).map((l) => l.layerId);
      const gNext = resolveGhostVerseLines(d9, combo.layers).map((l) => l.layerId);
      expect(gPrev.length, combo.name).toBe(2);
      expect(gNext.length, combo.name).toBe(2);

      const fullVerticalSequence: TheaterScriptLayerId[] = [
        ...gPrev,
        ...gPrev,
        ...stack,
        ...stack,
        ...stack,
        ...gNext,
        ...gNext,
      ];
      assertNoAdjacentSameLayer(fullVerticalSequence, combo.name);

      const html = renderToStaticMarkup(
        React.createElement(TheaterLiveFocalVerse, {
          verse: v8,
          display: d8,
          layers: combo.layers,
          isPlaying: false,
          onPlaySingleSyllable: () => {},
        })
      );
      expect(html).toContain('theater-interlinear-flow');
      expect(html).toContain('theater-il-col');
      expect(html).toContain(`data-interlinear-stack="${stack.join(',')}"`);
    }

    // Verify oversized unhyphenated Sanskrit compounds (10+ syllables) split cleanly into <= 5 syl columns
    const bhaisajya = FIRST_SCREEN_CORPUS.find((e) => e.id === 'canonical-gretil-bhaisajyaguru');
    expect(bhaisajya).toBeTruthy();
    const longCompoundVerse = bhaisajya!.verses[2];
    const longCompoundDisplay = resolveTheaterVerseDisplay(longCompoundVerse, false);
    const longPlan = buildTheaterInterlinearPlan(longCompoundVerse, longCompoundDisplay, {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: false,
      showDevanagari: false,
      showMeaningZh: false,
    });
    expect(longPlan.units.every((u) => u.syllables.length <= 5)).toBe(true);
    expect(longPlan.units.flatMap((u) => u.syllables.map((s) => s.index))).toEqual(
      longPlan.enrichedSyllables.map((s) => s.index)
    );

    // Verify 100% lossless Classical Chinese alignment across interlinear columns on Fangshan entry
    const fangshan = FIRST_SCREEN_CORPUS[0];
    const fangshanVerse =
      fangshan.verses.find((v) => (v.classicalTranslitZh || '').length >= 8) || fangshan.verses[0];
    const fangshanDisplay = resolveTheaterVerseDisplay(fangshanVerse, false);
    const fangshanPlan = buildTheaterInterlinearPlan(fangshanVerse, fangshanDisplay, {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: true,
      showDevanagari: false,
      showMeaningZh: false,
    });
    const joinedClassical = fangshanPlan.units
      .flatMap((u) => (u.classicalTokens || []).map((t) => t.text))
      .join('')
      .replace(/\s+/g, '');
    expect(joinedClassical).toBe(fangshanDisplay.classicalZh.replace(/\s+/g, ''));

    // Verify 1-to-1 meaningZh gloss alignment on Heart Sutra v8 without breaking parenthetical notes
    const meaningPlan = buildTheaterInterlinearPlan(v8, d8, {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: false,
      showDevanagari: false,
      showMeaningZh: true,
    });
    expect(meaningPlan.interleaveMeaningInUnits).toBe(true);
    expect(meaningPlan.units.length).toBe(20);
    expect(meaningPlan.units[11].iastJoined).toBe('duḥkha');
    expect(meaningPlan.units[11].meaningClause).toContain('苦');
    expect(meaningPlan.units[13].iastJoined).toBe('nirodha');
    expect(meaningPlan.units[13].meaningClause).toContain('灭谛');
    expect(meaningPlan.units[14].iastJoined).toBe('mārgā');
    expect(meaningPlan.units[14].meaningClause).toContain('圣道');
  });

  it('switches both Mantra Wheel and Full-Content 3D Conical Pagoda across 纯悉昙, 纯汉字, 纯IAST, and 混合 modes with 100% verse coverage', () => {
    const siddhamRange = /[\u{11580}-\u{115FF}]/u;
    const hanRange = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
    const latinRange = /[a-zA-Zāīūṛṝḷṃḥṅñṭḍṇśṣ]/;

    // 1. DB1 Fangshan 487-verse mantra has Siddhaṃ + Classical Han + IAST available
    const fangshan = FIRST_SCREEN_CORPUS[0];
    const available = resolveAvailableMantraScripts(fangshan);
    expect(available.map((o) => o.id)).toEqual(['siddham', 'han', 'iast']);

    // Pure Siddhaṃ Wheel & Pagoda (zero Han!)
    const sidWheel = buildFullMantraWheelModel(fangshan, { mode: 'siddham' });
    const sidWheelText = sidWheel.fullRings.map((r) => r.text).join('');
    expect(sidWheel.totalVersesIncluded).toBe(fangshan.verses.length);
    expect(siddhamRange.test(sidWheelText)).toBe(true);
    expect(hanRange.test(sidWheelText)).toBe(false);

    const sidPagoda = buildFullConicalPagodaModel(fangshan, { mode: 'siddham' });
    const sidPagodaText = sidPagoda.tiers.map((t) => t.text).join('');
    expect(sidPagoda.totalVersesIncluded).toBe(fangshan.verses.length);
    expect(sidPagoda.tiers.length).toBeGreaterThanOrEqual(16);
    expect(siddhamRange.test(sidPagodaText)).toBe(true);
    expect(hanRange.test(sidPagodaText)).toBe(false);
    // Upright conical pagoda geometry: narrow spire at top -> monotonically widening broad base at bottom
    expect(sidPagoda.tiers[0].radius).toBeLessThan(sidPagoda.tiers[sidPagoda.tiers.length - 1].radius);
    expect(sidPagoda.tiers[0].y).toBeLessThan(sidPagoda.tiers[sidPagoda.tiers.length - 1].y);
    expect(sidPagoda.verseTierMap.has(0)).toBe(true);
    expect(sidPagoda.verseTierMap.has(fangshan.verses.length - 1)).toBe(true);

    // Pure Han Wheel & Pagoda (zero Siddhaṃ & zero Latin!)
    const hanWheel = buildFullMantraWheelModel(fangshan, { mode: 'han' });
    const hanWheelText = hanWheel.fullRings.map((r) => r.text).join('');
    expect(hanWheel.totalVersesIncluded).toBe(fangshan.verses.length);
    expect(hanRange.test(hanWheelText)).toBe(true);
    expect(siddhamRange.test(hanWheelText)).toBe(false);

    const hanPagoda = buildFullConicalPagodaModel(fangshan, { mode: 'han' });
    const hanPagodaText = hanPagoda.tiers.map((t) => t.text).join('');
    expect(hanPagoda.totalVersesIncluded).toBe(fangshan.verses.length);
    expect(hanRange.test(hanPagodaText)).toBe(true);
    expect(siddhamRange.test(hanPagodaText)).toBe(false);

    // Pure IAST Wheel & Pagoda (zero Han & zero Siddhaṃ!)
    const iastWheel = buildFullMantraWheelModel(fangshan, { mode: 'iast' });
    const iastWheelText = iastWheel.fullRings.map((r) => r.text).join('');
    expect(iastWheel.totalVersesIncluded).toBe(fangshan.verses.length);
    expect(latinRange.test(iastWheelText)).toBe(true);
    expect(hanRange.test(iastWheelText)).toBe(false);
    expect(siddhamRange.test(iastWheelText)).toBe(false);

    const iastPagoda = buildFullConicalPagodaModel(fangshan, { mode: 'iast' });
    const iastPagodaText = iastPagoda.tiers.map((t) => t.text).join('');
    expect(iastPagoda.totalVersesIncluded).toBe(fangshan.verses.length);
    expect(latinRange.test(iastPagodaText)).toBe(true);
    expect(hanRange.test(iastPagodaText)).toBe(false);

    // Mixed Mode (Siddhaṃ + Han + IAST): packs ALL 487 verses across harmonic alternating rings/tiers!
    const mixedWheel = buildFullMantraWheelModel(fangshan, { mode: 'mixed' });
    const mixedWheelText = mixedWheel.fullRings.map((r) => r.text).join('');
    expect(mixedWheel.contentPlan.isMixed).toBe(true);
    expect(mixedWheel.totalVersesIncluded).toBe(fangshan.verses.length);
    expect(siddhamRange.test(mixedWheelText)).toBe(true);
    expect(hanRange.test(mixedWheelText)).toBe(true);
    expect(latinRange.test(mixedWheelText)).toBe(true);
    expect(new Set(mixedWheel.fullRings.map((r) => r.scriptId))).toEqual(
      new Set(['siddham', 'han', 'iast'])
    );

    const mixedPagoda = buildFullConicalPagodaModel(fangshan, { mode: 'mixed' });
    const mixedPagodaText = mixedPagoda.tiers.map((t) => t.text).join('');
    expect(mixedPagoda.contentPlan.isMixed).toBe(true);
    expect(mixedPagoda.totalVersesIncluded).toBe(fangshan.verses.length);
    expect(siddhamRange.test(mixedPagodaText)).toBe(true);
    expect(hanRange.test(mixedPagodaText)).toBe(true);
    expect(latinRange.test(mixedPagodaText)).toBe(true);

    // Custom 2-script mixed subset (悉昙 + 汉字, excluding IAST)
    const twoScriptPagoda = buildFullConicalPagodaModel(fangshan, {
      mode: 'mixed',
      mixedScripts: ['siddham', 'han'],
    });
    expect(new Set(twoScriptPagoda.tiers.map((t) => t.scriptId))).toEqual(
      new Set(['siddham', 'han'])
    );

    // Short 3-syllable Vairocana mantra still fills stately 6+ conical tiers cleanly
    const vairocana = FIRST_SCREEN_CORPUS.find((e) => e.id === 'db13-taisho-sd-T18n0849_tt_1')!;
    const shortPagoda = buildFullConicalPagodaModel(vairocana);
    expect(shortPagoda.tiers.length).toBeGreaterThanOrEqual(6);
    expect(shortPagoda.tiers[0].fontSize).toBeGreaterThanOrEqual(18);
  });

  it('renders enlarged Wheel/Pagoda modal with form toggle, script switcher, GIF export, and corner wheel button', () => {
    const fangshan = FIRST_SCREEN_CORPUS[0];

    const cornerBtnHtml = renderToStaticMarkup(
      React.createElement(TheaterCornerMantraWheelButton, {
        entry: fangshan,
        isPlaying: true,
        rate: 1.0,
        isModalOpen: false,
        onOpen: () => {},
      })
    );
    expect(cornerBtnHtml).toContain('id="theater-action-mantra-wheel"');
    expect(cornerBtnHtml).toContain('咒轮·塔');
    expect(cornerBtnHtml).toContain('mantra-wheel-svg is-variant-avatar');

    // Enlarged modal in Flat Wheel mode
    const wheelModalHtml = renderToStaticMarkup(
      React.createElement(MantraWheelZoomModal, {
        entry: fangshan,
        activeVerseIdx: 12,
        isPlaying: false,
        rate: 1.0,
        initialForm: 'wheel',
        contentSelection: null,
        onContentSelectionChange: () => {},
        onClose: () => {},
      })
    );
    expect(wheelModalHtml).toContain('id="mantra-wheel-zoom-modal"');
    expect(wheelModalHtml).toContain('data-visual-form="wheel"');
    expect(wheelModalHtml).toContain('id="mw-zoom-form-switcher"');
    expect(wheelModalHtml).toContain('id="mw-form-btn-wheel"');
    expect(wheelModalHtml).toContain('id="mw-form-btn-pagoda"');
    expect(wheelModalHtml).toContain('平面咒轮');
    expect(wheelModalHtml).toContain('3D圆锥塔');
    expect(wheelModalHtml).toContain('id="mw-zoom-script-bar"');
    expect(wheelModalHtml).toContain('id="mw-script-btn-siddham"');
    expect(wheelModalHtml).toContain('id="mw-script-btn-han"');
    expect(wheelModalHtml).toContain('id="mw-script-btn-iast"');
    expect(wheelModalHtml).toContain('id="mw-script-btn-mixed"');
    expect(wheelModalHtml).toContain('id="mw-zoom-toggle-form-btn"');
    expect(wheelModalHtml).toContain('切换圆锥塔');
    expect(wheelModalHtml).toContain('id="mw-zoom-export-gif-btn"');
    expect(wheelModalHtml).toContain('导出 GIF');

    // Enlarged modal switched to Full-Content 3D Conical Pagoda in Mixed mode
    const pagodaModalHtml = renderToStaticMarkup(
      React.createElement(MantraWheelZoomModal, {
        entry: fangshan,
        activeVerseIdx: 12,
        isPlaying: true,
        rate: 1.0,
        initialForm: 'pagoda',
        contentSelection: { mode: 'mixed', mixedScripts: ['siddham', 'han', 'iast'] },
        onContentSelectionChange: () => {},
        onClose: () => {},
      })
    );
    expect(pagodaModalHtml).toContain('data-visual-form="pagoda"');
    expect(pagodaModalHtml).toContain('data-content-mode="mixed"');
    expect(pagodaModalHtml).toContain('id="theater-full-conical-pagoda"');
    expect(pagodaModalHtml).toContain(`data-pagoda-verses="${fangshan.verses.length}"`);
    expect(pagodaModalHtml).toContain('id="mw-mixed-sub-siddham"');
    expect(pagodaModalHtml).toContain('id="mw-mixed-sub-han"');
    expect(pagodaModalHtml).toContain('id="mw-mixed-sub-iast"');
    expect(pagodaModalHtml).toContain('切换咒轮');
  });

  it('encodes valid infinite-loop GIF89a binaries and builds cross-OS filenames for wheel and pagoda exports', () => {
    const W = 32;
    const H = 32;
    const frames = [0, 1, 2, 3].map((f) => {
      const rgba = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          rgba[i] = (x * 7 + f * 40) & 255;
          rgba[i + 1] = (y * 6 + 60) & 255;
          rgba[i + 2] = 40;
          rgba[i + 3] = 255;
        }
      }
      return { rgba, delayCs: 7 };
    });

    const gif = encodeAnimatedGifSync(frames, { width: W, height: H, delayCs: 7, repeat: 0 });
    // Magic header "GIF89a"
    expect(Buffer.from(gif.subarray(0, 6)).toString('ascii')).toBe('GIF89a');
    // Logical Screen Dimensions (little-endian)
    expect(gif[6] | (gif[7] << 8)).toBe(W);
    expect(gif[8] | (gif[9] << 8)).toBe(H);
    // NETSCAPE2.0 infinite-loop Application Extension present
    expect(Buffer.from(gif).includes(Buffer.from('NETSCAPE2.0', 'ascii'))).toBe(true);
    // GIF Trailer 0x3B at final byte
    expect(gif[gif.length - 1]).toBe(0x3b);

    const fangshan = FIRST_SCREEN_CORPUS[0];
    const wheelGifName = buildMantraGifFileName(fangshan, 'wheel', { mode: 'siddham' });
    const pagodaGifName = buildMantraGifFileName(fangshan, 'pagoda', { mode: 'mixed' });
    expect(wheelGifName).toMatch(/咒轮_纯悉昙\.gif$/);
    expect(pagodaGifName).toMatch(/圆锥塔_混合.*\.gif$/);
    expect(wheelGifName).not.toMatch(/[\\/:*?"<>|]/);
    expect(pagodaGifName).not.toMatch(/[\\/:*?"<>|]/);
  });

  it('seats the conical pagoda seed-syllable finial flush atop Tier 0 with zero canvas/GIF overflow across all tilts and encodes compact HD delta GIFs', () => {
    const fangshan = FIRST_SCREEN_CORPUS[0];
    const vairocana = FIRST_SCREEN_CORPUS.find((e) => e.id === 'db13-taisho-sd-T18n0849_tt_1')!;
    const models = [
      buildFullConicalPagodaModel(fangshan, { mode: 'siddham' }),
      buildFullConicalPagodaModel(fangshan, { mode: 'han' }),
      buildFullConicalPagodaModel(fangshan, { mode: 'iast' }),
      buildFullConicalPagodaModel(fangshan, { mode: 'mixed' }),
      buildFullConicalPagodaModel(vairocana),
    ];

    for (const model of models) {
      // 1. Guaranteed ZERO boundary overflow inside 600×600 across the entire interactive tilt range (-8°..+34°)
      for (const tilt of [-8, 0, 16, 26, 34]) {
        const frame = computePagodaArchitecturalFrame(model, tilt, 0);
        expect(frame.bounds.minX).toBeGreaterThanOrEqual(24);
        expect(frame.bounds.maxX).toBeLessThanOrEqual(576);
        expect(frame.bounds.minY).toBeGreaterThanOrEqual(22);
        expect(frame.bounds.maxY).toBeLessThanOrEqual(576);
        expect(frame.finial.pinnacleTopSy).toBeGreaterThanOrEqual(22);
        expect(frame.bottomExtentSy).toBeLessThanOrEqual(576);
      }

      // 2. Flush architectural seating at standard 16° viewing & GIF tilt (eliminates old 26-36px empty chasm!)
      const stdFrame = computePagodaArchitecturalFrame(model, 16, 0);
      const finialBottomSy = stdFrame.finial.sy + stdFrame.finial.screenRingR;
      const gapPx = stdFrame.topTierFrontTopSy - finialBottomSy;
      expect(gapPx).toBeGreaterThanOrEqual(-3);
      expect(gapPx).toBeLessThanOrEqual(6);
      // Continuous conical taper: finial medallion radius stays harmoniously narrower than Tier 0 radius
      expect(stdFrame.finial.ringR).toBeLessThan(model.tiers[0].radius);
    }

    // 3. Mixed 3-script 487-verse epic distributes evenly across tiers without crowding the final bottom ring
    const mixedModel = models[3];
    const hanTiers = mixedModel.tiers.filter((t) => t.scriptId === 'han');
    const lastHanTier = hanTiers[hanTiers.length - 1];
    const prevHanTier = hanTiers[hanTiers.length - 2];
    expect(lastHanTier.capacityUnits / Math.max(1, prevHanTier.capacityUnits)).toBeLessThan(1.45);

    // 4. HD GIF89a encoder delta-transparency optimization shrinks static-backdrop multi-frame animations cleanly
    const W = 64;
    const H = 64;
    const animFrames = [0, 1, 2, 3, 4].map((f) => {
      const rgba = new Uint8ClampedArray(W * H * 4);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const idx = (y * W + x) * 4;
          const inCore = x >= 20 && x <= 44 && y >= 20 && y <= 44;
          // Static smooth cream backdrop outside core, rotating pattern inside core
          rgba[idx] = inCore ? (160 + ((x + f * 17) & 63)) : 246 - Math.floor(y * 0.25);
          rgba[idx + 1] = inCore ? (40 + ((y + f * 13) & 63)) : 236 - Math.floor(y * 0.25);
          rgba[idx + 2] = inCore ? 36 : 216 - Math.floor(y * 0.3);
          rgba[idx + 3] = 255;
        }
      }
      return { rgba, delayCs: 7 };
    });
    const fullGif = encodeAnimatedGifSync(animFrames, {
      width: W,
      height: H,
      delayCs: 7,
      dither: true,
      deltaOptimize: false,
    });
    const deltaGif = encodeAnimatedGifSync(animFrames, {
      width: W,
      height: H,
      delayCs: 7,
      dither: true,
      deltaOptimize: true,
    });
    expect(Buffer.from(deltaGif.subarray(0, 6)).toString('ascii')).toBe('GIF89a');
    expect(deltaGif[deltaGif.length - 1]).toBe(0x3b);
    expect(deltaGif.byteLength).toBeLessThan(fullGif.byteLength);

    // 5. Modal & exporter default to 800px HD output with non-black radiant backdrops & burning lighthouse beacon
    const modalSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/MantraWheelZoomModal.tsx'),
      'utf8'
    );
    expect(modalSrc).toContain('size: 800');

    const exporterSrc = fs.readFileSync(
      path.join(ROOT, 'src/services/share/mantraGifExporter.ts'),
      'utf8'
    );
    expect(exporterSrc).not.toContain('#080a12');
    expect(exporterSrc).not.toContain('#11131e');

    const ringsSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/Theater3DMantraRings.tsx'),
      'utf8'
    );
    expect(ringsSrc).not.toContain('#070910');
    expect(ringsSrc).not.toContain('#10121d');
    expect(ringsSrc).toContain('drawFlameTongue');
    expect(ringsSrc).toContain('wideBloom');
  });

  it('renders wide desktop multi-column parallel display (single top switch row directly above aligned columns) while preserving mobile left-edge stacked layout', () => {
    const active = FIRST_SCREEN_CORPUS[0];
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);
    const v0 = active.verses[0];
    const v1 = active.verses[1];
    const v2 = active.verses[2];
    const d0 = resolveTheaterVerseDisplay(v0, false);
    const d1 = resolveTheaterVerseDisplay(v1, false);
    const d2 = resolveTheaterVerseDisplay(v2, false);

    // 1. Track layout calculation: active columns expand to weighted fr tracks, OFF/unavailable take 0px (zero blank tracks)
    const presence = resolveParallelWindowLayerPresence([d0, d1, d2]);
    expect(presence.siddham).toBe(true);
    expect(presence.phonetic).toBe(true);
    expect(presence.iast).toBe(true);
    expect(presence.classical).toBe(true);
    expect(presence.devanagari).toBe(true);

    const defaultLayout = buildTheaterParallelColumnsLayout(
      {
        showSiddham: true,
        showModernPhoneticZh: true,
        showIast: true,
        showClassicalZh: true,
        showDevanagari: false,
        showMeaningZh: false,
      },
      presence
    );
    expect(defaultLayout.columns.map((c) => c.id)).toEqual([
      'siddham',
      'phonetic',
      'iast',
      'classical',
      'devanagari',
      'meaning',
    ]);
    expect(defaultLayout.expandedColumns.map((c) => c.id)).toEqual([
      'siddham',
      'phonetic',
      'classical',
    ]);
    expect(defaultLayout.rubyMergedColumn?.id).toBe('iast');
    expect(defaultLayout.collapsedColumns.map((c) => c.id)).toEqual([
      'devanagari',
      'meaning',
    ]);
    expect(defaultLayout.activeCount).toBe(4);
    expect(defaultLayout.expandedCount).toBe(3);
    expect(defaultLayout.columns[0].trackCss).toMatch(/^minmax\(0, [\d.]+fr\)$/);
    expect(defaultLayout.columns[4].trackCss).toBe('0px');
    expect(defaultLayout.columns[5].trackCss).toBe('0px');
    expect(defaultLayout.gridTemplateColumns.split('minmax').length - 1).toBe(3);
    expect(defaultLayout.gridTemplateColumns).not.toContain('76px');
    expect(defaultLayout.gridTemplateColumns).not.toContain('0px');

    const allOffLayout = buildTheaterParallelColumnsLayout(
      {
        showSiddham: false,
        showModernPhoneticZh: false,
        showIast: false,
        showClassicalZh: false,
        showDevanagari: false,
        showMeaningZh: false,
      },
      presence
    );
    expect(allOffLayout.activeCount).toBe(0);
    expect(allOffLayout.expandedCount).toBe(0);
    expect(allOffLayout.expandedColumns).toHaveLength(0);
    expect(allOffLayout.collapsedColumns).toHaveLength(6);

    // 2. Parallel TheaterLiveFocalVerse with live karaoke highlights all active columns in sync + 1 callout, omitting collapsed columns
    const syls0 = analyzeSanskritProsody(v0.iast);
    const dhiSyl = syls0.find((s) => s.iast === 'dhi')!;
    expect(dhiSyl).toBeDefined();

    const parallelFocalHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: v0,
        display: d0,
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: true,
        overrideActiveSylIndex: dhiSyl.index,
        layoutMode: 'parallel',
        parallelColumns: defaultLayout.columns,
        onPlaySingleSyllable: () => {},
      })
    );
    expect(parallelFocalHtml).toContain('data-layout-mode="parallel"');
    expect(parallelFocalHtml).toContain('data-expanded-cols="3"');
    expect(parallelFocalHtml).toContain('is-cols-3');
    expect(parallelFocalHtml).toContain('data-siddham-iast-ruby="true"');
    expect(parallelFocalHtml).toContain('<ruby class="siddham-iast-ruby">');
    expect(parallelFocalHtml).toContain('<rt class="siddham-iast-rt">dhi</rt>');
    expect(parallelFocalHtml).toContain('theater-parallel-focal-grid');
    expect(parallelFocalHtml).toContain('theater-k-tok is-siddham is-spoken');
    expect(parallelFocalHtml).toContain('theater-k-tok is-phonetic is-spoken');
    expect(parallelFocalHtml).toContain('theater-k-tok is-classical is-spoken');
    expect(parallelFocalHtml).not.toContain('is-layer-devanagari');
    expect(parallelFocalHtml).not.toContain('is-layer-meaning');
    expect(parallelFocalHtml).toContain('>𑖤𑗜<');
    expect(parallelFocalHtml.match(/theater-syl-callout/g)).toHaveLength(1);
    // First expanded column (siddham) has is-first-expanded (no left divider); subsequent expanded columns get has-left-divider
    expect(parallelFocalHtml).toContain(
      'theater-parallel-focal-cell is-layer-siddham is-on is-expanded is-first-expanded  siddham-glyph'
    );
    expect(parallelFocalHtml).not.toContain(
      'theater-parallel-focal-cell is-layer-siddham is-on is-expanded is-first-expanded has-left-divider'
    );
    expect(parallelFocalHtml).toContain(
      'theater-parallel-focal-cell is-layer-phonetic is-on is-expanded  has-left-divider'
    );

    // 3. Fullscreen DouyinMantraTheater in Wide Desktop Parallel Mode vs Mobile Stacked Mode
    const renderFullscreen = (mode: 'parallel' | 'stacked') =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: active,
          allEntries: FIRST_SCREEN_CORPUS,
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: 'db1_fangshan',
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
          onSelectSearchSuggestion: () => {},
          onSubmitFullSearch: () => {},
          onSwitchToScriptorium: () => {},
          onAskBuddhistAiFull: () => {},
          theme: 'light',
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
          overrideStageLayoutMode: mode,
        })
      );

    const desktopHtml = renderFullscreen('parallel');
    expect(desktopHtml).toContain('data-stage-layout="parallel"');
    expect(desktopHtml).toContain('theater-parallel-header-shell');
    expect(desktopHtml).toContain('theater-layer-switches-rail is-parallel-top-row');
    expect(desktopHtml).toContain('theater-parallel-off-tray');
    expect(desktopHtml).toContain('theater-parallel-active-switches-grid');
    expect(desktopHtml.match(/id="theater-layer-switches-rail"/g)).toHaveLength(1);
    for (const id of ['siddham', 'phonetic', 'iast', 'classical', 'devanagari', 'meaning']) {
      expect(desktopHtml).toContain(`id="theater-layer-toggle-${id}"`);
    }
    expect(desktopHtml).toContain('data-ghost-layout="parallel"');
    expect(desktopHtml).toContain('theater-parallel-ghost-cell is-layer-siddham');
    expect(desktopHtml).toContain('theater-parallel-ghost-cell is-layer-phonetic');
    expect(desktopHtml).not.toContain('theater-parallel-ghost-cell is-layer-classical');
    expect(desktopHtml).not.toContain('theater-parallel-ghost-cell is-layer-devanagari');
    expect(desktopHtml).toContain('theater-parallel-focal-grid');

    const mobileHtml = renderFullscreen('stacked');
    expect(mobileHtml).toContain('data-stage-layout="stacked"');
    expect(mobileHtml).not.toContain('theater-parallel-header-shell');
    expect(mobileHtml).not.toContain('is-parallel-top-row');
    expect(mobileHtml).not.toContain('theater-parallel-off-tray');
    expect(mobileHtml.match(/id="theater-layer-switches-rail"/g)).toHaveLength(1);
    expect(mobileHtml).toContain('data-layout-mode="stacked"');
    expect(mobileHtml).toContain('theater-interlinear-flow');

    // 4. Lazy Full Scroll (全卷) Scriptorium parity: reader CSS bundles with lazy reader components
    const repoRoot = path.resolve(__dirname, '../..');
    const summarySrc = fs.readFileSync(
      path.join(repoRoot, 'src/components/reader/FullDharaniSummaryCard.tsx'),
      'utf8'
    );
    const verseBlockSrc = fs.readFileSync(
      path.join(repoRoot, 'src/components/reader/VerseBlock.tsx'),
      'utf8'
    );
    const theaterSrc = fs.readFileSync(
      path.join(repoRoot, 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    for (const src of [summarySrc, verseBlockSrc]) {
      expect(src).toContain("import '../../styles/reader.css'");
      expect(src).toContain("import '../../styles/components.css'");
      expect(src).toContain("import '../../styles/scriptorium.css'");
    }
    expect(theaterSrc).toContain('id="theater-scroll-scriptorium-shell"');
    expect(theaterSrc).toContain('reader-unified-window');
  });

  it('implements Douyin-style native in-theater search helpers, flagship shelf deduplication, multi/single-column UI, and zero Scriptorium jumps', () => {
    expect(THEATER_SEARCH_PRIMARY_TABS.map((t) => t.labelZh)).toEqual([
      '综合',
      '经咒',
      '经库',
      '大藏经',
    ]);

    // 1. Keyword highlight tokenizer (direct, Trad/Simp fold, and canonical expanded terms)
    const directSegs = buildHighlightSegments('大悲咒心陀罗尼', '大悲');
    expect(directSegs).toEqual([
      { text: '大悲', hit: true },
      { text: '咒心陀罗尼', hit: false },
    ]);

    const tradSegs = buildHighlightSegments('《大寶積經》卷第一', '大宝');
    expect(tradSegs.some((s) => s.hit && s.text === '大寶')).toBe(true);

    const expandedSegs = buildHighlightSegments('佛頂首楞嚴神咒', '楞严咒', ['首楞嚴']);
    expect(expandedSegs.some((s) => s.hit && s.text === '首楞嚴')).toBe(true);

    expect(formatCompactCharCount(185230)).toBe('18.5万字');
    expect(formatCompactCharCount(4320)).toBe('4,320字');

    // 2. Search across corpus + synthetic CBETA canon items (like 《大寶積經》 T11n0310)
    const sample = FIRST_SCREEN_CORPUS[0];
    const syntheticEntries: DharaniEntry[] = [
      ...FIRST_SCREEN_CORPUS,
      ...Array.from({ length: 5 }, (_, idx) => ({
        ...sample,
        id: `test-dabao-fangshan-${idx + 1}`,
        titleZh: `大宝广博楼阁善住秘密陀罗尼第${idx + 1}译`,
        taishoNo: `F28n10${70 + idx}`,
        provenance: {
          ...sample.provenance,
          databaseId: 'db1_fangshan' as const,
        },
      })),
      {
        ...sample,
        id: 'test-dabao-gretil-1',
        titleZh: '大宝楼阁根本心咒（梵文校勘本）',
        taishoNo: 'GRETIL-MV-01',
        provenance: {
          ...sample.provenance,
          databaseId: 'gretil_canon' as const,
        },
      },
      {
        ...sample,
        id: 'test-dabao-taisho-1',
        titleZh: '大宝广博楼阁陀罗尼（大正藏古译）',
        taishoNo: 'T19n1005A',
        provenance: {
          ...sample.provenance,
          databaseId: 'db2_taisho_ext' as const,
        },
      },
    ];

    const syntheticCanon: CanonCatalogItem[] = [
      {
        id: 'T11n0310',
        collection: 'T',
        vol: 'T11',
        title: '大寶積經',
        byline: '唐 菩提流志奉詔譯',
        chars: 1125430,
        dharani: 4,
      },
      {
        id: 'T19n1006',
        collection: 'T',
        vol: 'T19',
        title: '廣大寶樓閣善住秘密陀羅尼經',
        byline: '唐 菩提流志譯',
        chars: 28600,
        dharani: 3,
      },
    ];

    const grouped = searchAllByDatabase(syntheticEntries, syntheticCanon, '大宝', 100);
    expect(grouped.allHits.length).toBeGreaterThanOrEqual(8);
    expect(grouped.byDatabase.get('cbeta_canon')?.some((h) => h.codeId === 'T11n0310')).toBe(true);

    // Tab & content filtering
    const allFiltered = filterAndSortTheaterSearchHits({
      grouped,
      primaryTab: 'all',
      selectedDb: 'all',
      contentFilter: 'all',
      sortOrder: 'relevance',
      bookmarkedIds: new Set(['test-dabao-gretil-1']),
    });
    const mantrasOnly = filterAndSortTheaterSearchHits({
      grouped,
      primaryTab: 'mantras',
      selectedDb: 'all',
      contentFilter: 'all',
      sortOrder: 'relevance',
      bookmarkedIds: new Set(),
    });
    const canonOnly = filterAndSortTheaterSearchHits({
      grouped,
      primaryTab: 'canon',
      selectedDb: 'all',
      contentFilter: 'all',
      sortOrder: 'relevance',
      bookmarkedIds: new Set(),
    });
    const bookmarkedOnly = filterAndSortTheaterSearchHits({
      grouped,
      primaryTab: 'all',
      selectedDb: 'all',
      contentFilter: 'bookmarked',
      sortOrder: 'relevance',
      bookmarkedIds: new Set(['test-dabao-gretil-1']),
    });

    expect(mantrasOnly.every((h) => h.kind === 'entry')).toBe(true);
    expect(canonOnly.every((h) => h.kind === 'canon-scripture')).toBe(true);
    expect(canonOnly.some((h) => h.codeId === 'T11n0310')).toBe(true);
    expect(bookmarkedOnly.map((h) => h.entry?.id)).toEqual(['test-dabao-gretil-1']);

    const canonHit = canonOnly.find((h) => h.codeId === 'T11n0310')!;
    expect(formatHitDurationPill(canonHit)).toContain('万字');

    // Flagship shelf selects top DB and guarantees 0 duplicate keys between carousel & remaining grid
    const flagship = buildFlagshipShelfModel({
      grouped,
      filteredHits: allFiltered,
      primaryTab: 'all',
      selectedDb: 'all',
      layoutMode: 'grid',
    });
    expect(flagship).not.toBeNull();
    expect(flagship!.carouselHits.length).toBeGreaterThanOrEqual(3);
    expect(flagship!.remainingHits.length).toBeGreaterThan(0);
    const carouselKeys = new Set(flagship!.carouselHits.map((h) => h.key));
    for (const rem of flagship!.remainingHits) {
      expect(carouselKeys.has(rem.key)).toBe(false);
    }
    expect(flagship!.carouselHits.length + flagship!.remainingHits.length).toBe(allFiltered.length);

    const dbGroups = buildDatabaseShelfGroups(grouped, allFiltered);
    expect(dbGroups.length).toBeGreaterThanOrEqual(3);

    // 3. SSR verification of Douyin-style TheaterSearchResultsView in Multi-Column (`多列`), Single-Column (`单列`), & Databases (`经库`) modes
    const gridHtml = renderToStaticMarkup(
      React.createElement(TheaterSearchResultsView, {
        query: '大宝',
        allEntries: syntheticEntries,
        canonCatalog: syntheticCanon,
        bookmarkedIds: new Set(['test-dabao-gretil-1']),
        onToggleBookmark: () => {},
        onQueryChange: () => {},
        onOpenEntryFullscreen: () => {},
        onOpenCanonScripture: () => {},
        onExitSearch: () => {},
        initialLayoutMode: 'grid',
      })
    );
    expect(gridHtml).toContain('id="theater-search-results-view"');
    expect(gridHtml).toContain('id="th-search-tab-all"');
    expect(gridHtml).toContain('id="th-search-tab-mantras"');
    expect(gridHtml).toContain('id="th-search-tab-databases"');
    expect(gridHtml).toContain('id="th-search-tab-canon"');
    expect(gridHtml).toContain('id="th-search-layout-grid"');
    expect(gridHtml).toContain('id="th-search-layout-list"');
    expect(gridHtml).toContain('多列');
    expect(gridHtml).toContain('单列');
    expect(gridHtml).toContain('筛选');
    expect(gridHtml).toContain('id="theater-search-flagship-shelf"');
    expect(gridHtml).toContain('id="theater-search-grid"');
    expect(gridHtml).toContain('th-search-hit-mark');
    expect(gridHtml).toContain('大寶積經');

    const listHtml = renderToStaticMarkup(
      React.createElement(TheaterSearchResultsView, {
        query: '大宝',
        allEntries: syntheticEntries,
        canonCatalog: syntheticCanon,
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        onQueryChange: () => {},
        onOpenEntryFullscreen: () => {},
        onOpenCanonScripture: () => {},
        onExitSearch: () => {},
        initialLayoutMode: 'list',
      })
    );
    expect(listHtml).toContain('id="theater-search-list"');
    expect(listHtml).toContain('th-search-list-card');
    expect(listHtml).toContain('沉浸持诵播放');
    expect(listHtml).toContain('在剧场内阅读原典');

    const dbTabHtml = renderToStaticMarkup(
      React.createElement(TheaterSearchResultsView, {
        query: '大宝',
        allEntries: syntheticEntries,
        canonCatalog: syntheticCanon,
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        onQueryChange: () => {},
        onOpenEntryFullscreen: () => {},
        onOpenCanonScripture: () => {},
        onExitSearch: () => {},
        initialPrimaryTab: 'databases',
      })
    );
    expect(dbTabHtml).toContain('id="theater-search-databases-list"');
    expect(dbTabHtml).toContain('权威经库');

    // 4. Architecture invariant: DouyinMantraTheater search never redirects to Scriptorium (精读模式)
    const theaterSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    const runSearchMatch = theaterSrc.match(/const handleRunSearch = useCallback\([\s\S]*?\n\s*\);/);
    expect(runSearchMatch).not.toBeNull();
    expect(runSearchMatch![0]).toContain("setViewMode('search')");
    expect(runSearchMatch![0]).not.toContain('onSwitchToScriptorium');
    expect(runSearchMatch![0]).not.toContain('onSubmitFullSearch');

    const pickSuggestionMatch = theaterSrc.match(/const handlePickSuggestion = \(item: SearchSuggestionItem\) => \{[\s\S]*?\n  \};/);
    expect(pickSuggestionMatch).not.toBeNull();
    expect(pickSuggestionMatch![0]).toContain('handleOpenCanonScriptureInTheater');
    expect(pickSuggestionMatch![0]).not.toContain('onSwitchToScriptorium');
    expect(theaterSrc).not.toContain('在藏经阁中查看');
    expect(theaterSrc).toContain('TheaterCanonReaderModal');
  });

  it('assigns synchronized 16-color rainbow correspondence 1-to-1 across Siddhaṃ, 拼读, IAST, 古汉, and 天城 and renders per-switch copy-all buttons', () => {
    // 1. 16 distinct rainbow colors for 16 consecutive syllables (zero repeats on a visual line)
    expect(THEATER_RAINBOW_PALETTE_SIZE).toBe(16);
    const first16 = Array.from({ length: 16 }, (_, i) => getTheaterRainbowColorIndex(i + 1));
    expect(new Set(first16).size).toBe(16);
    expect(getTheaterRainbowColorIndex(17)).toBe(getTheaterRainbowColorIndex(1));

    // 2. Verify Aparimitāyuḥ v2 (ekasmin samaye bhagavān śrāvastyāṃ...) in IDLE parallel mode
    const aparimita = FIRST_SCREEN_CORPUS.find(
      (e) => e.id === 'canonical-gretil-aparimitayuh-sutra'
    )!;
    expect(aparimita).toBeTruthy();
    const v2 = aparimita.verses[1];
    const d2 = resolveTheaterVerseDisplay(v2, false);
    const allFiveLayers: TheaterStageLayerFlags = {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: false,
      showDevanagari: true,
      showMeaningZh: false,
    };
    const plan2 = buildTheaterInterlinearPlan(v2, d2, allFiveLayers);
    expect(plan2.enrichedSyllables.length).toBeGreaterThanOrEqual(40);
    // Devanāgarī akṣaras align 1-to-1 with syllables without breaking conjuncts
    const devaTokens = plan2.units.flatMap((u) => u.devanagariAksharaTokens || []);
    expect(devaTokens.length).toBe(plan2.enrichedSyllables.length);
    expect(devaTokens.map((t) => t.sylIndex)).toEqual(plan2.enrichedSyllables.map((s) => s.index));

    const parallelIdleHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: v2,
        display: d2,
        layers: allFiveLayers,
        isPlaying: false,
        layoutMode: 'parallel',
        onPlaySingleSyllable: () => {},
      })
    );
    expect(parallelIdleHtml).toContain('data-rainbow-correspondence="true"');

    // Extract per-layer token color maps and verify Siddhaṃ, 拼读, IAST, 天城 share exact color per sylIndex
    const extractLayerTokens = (html: string, layerClass: string) => {
      const re = new RegExp(
        `class="theater-rb-tok is-${layerClass} is-rb-(\\d+)"[^>]*data-syl-index="(\\d+)"[^>]*data-rb-color="(\\d+)"`,
        'g'
      );
      const map = new Map<number, number>();
      let m: RegExpExecArray | null;
      while ((m = re.exec(html)) !== null) {
        const clsColor = Number(m[1]);
        const sylIdx = Number(m[2]);
        const attrColor = Number(m[3]);
        expect(clsColor).toBe(attrColor);
        map.set(sylIdx, attrColor);
      }
      return map;
    };

    const sidMap = extractLayerTokens(parallelIdleHtml, 'siddham');
    const phMap = extractLayerTokens(parallelIdleHtml, 'phonetic');
    const devMap = extractLayerTokens(parallelIdleHtml, 'devanagari');

    expect(parallelIdleHtml).toContain('data-siddham-iast-ruby="true"');
    expect(parallelIdleHtml).toContain('<ruby class="siddham-iast-ruby">');
    expect(parallelIdleHtml).toContain('<rt class="siddham-iast-rt">');
    expect(sidMap.size).toBe(plan2.enrichedSyllables.length);
    expect(phMap.size).toBe(plan2.enrichedSyllables.length);
    expect(devMap.size).toBe(plan2.enrichedSyllables.length);

    // When Siddhaṃ is turned off, standalone IAST expands with 1-to-1 rainbow correspondence
    const parallelNoSiddhamHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: v2,
        display: d2,
        layers: {
          showSiddham: false,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: false,
          showDevanagari: true,
          showMeaningZh: true,
        },
        isPlaying: false,
        layoutMode: 'parallel',
        onPlaySingleSyllable: () => {},
      })
    );
    const iastMap = extractLayerTokens(parallelNoSiddhamHtml, 'iast');
    expect(iastMap.size).toBe(plan2.enrichedSyllables.length);

    for (const syl of plan2.enrichedSyllables) {
      const expected = getTheaterRainbowColorIndex(syl.index);
      expect(sidMap.get(syl.index)).toBe(expected);
      expect(phMap.get(syl.index)).toBe(expected);
      expect(iastMap.get(syl.index)).toBe(expected);
      expect(devMap.get(syl.index)).toBe(expected);
    }

    // Also verify Fangshan verbatim Siddhaṃ + Classical Chinese rainbow alignment in BOTH stacked & parallel modes
    const fangshan = FIRST_SCREEN_CORPUS[0];
    const fv0 = fangshan.verses[0];
    const fd0 = resolveTheaterVerseDisplay(fv0, false);
    const stackedHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: fv0,
        display: fd0,
        layers: {
          showSiddham: true,
          showModernPhoneticZh: true,
          showIast: true,
          showClassicalZh: true,
          showDevanagari: true,
          showMeaningZh: false,
        },
        isPlaying: false,
        layoutMode: 'stacked',
        onPlaySingleSyllable: () => {},
      })
    );
    expect(stackedHtml).toContain('data-rainbow-correspondence="true"');
    expect(stackedHtml).toContain('data-siddham-iast-ruby="true"');
    expect(stackedHtml).toContain('theater-rb-tok is-siddham is-rb-0');
    expect(stackedHtml).toContain('theater-rb-tok is-phonetic is-rb-0');
    expect(stackedHtml).toContain('<rt class="siddham-iast-rt">');
    expect(stackedHtml).toContain('theater-rb-tok is-classical is-rb-0');
    expect(stackedHtml).toContain('theater-rb-tok is-devanagari is-rb-0');

    // 3. Verify full-entry copy builder returns complete multi-verse text per layer
    const copySid = buildTheaterLayerFullCopyText(aparimita, 'siddham');
    const copyPh = buildTheaterLayerFullCopyText(aparimita, 'phonetic');
    const copyIast = buildTheaterLayerFullCopyText(aparimita, 'iast');
    const copyDev = buildTheaterLayerFullCopyText(aparimita, 'devanagari');
    const copyMean = buildTheaterLayerFullCopyText(aparimita, 'meaning');
    const copyFangshanCl = buildTheaterLayerFullCopyText(fangshan, 'classical');

    expect(copySid.verseCount).toBe(aparimita.verses.length);
    expect(copyPh.verseCount).toBe(aparimita.verses.length);
    expect(copyIast.verseCount).toBe(aparimita.verses.length);
    expect(copyDev.verseCount).toBe(aparimita.verses.length);
    expect(copyMean.verseCount).toBeGreaterThan(0);
    expect(copySid.text.split('\n')).toHaveLength(aparimita.verses.length);
    expect(copyIast.text).toContain('ekasmin samaye bhagavān');
    expect(copyPh.text).toContain('诶嘎');
    expect(copyFangshanCl.verseCount).toBeGreaterThan(0);
    expect(copyFangshanCl.text.length).toBeGreaterThan(20);

    // 4. Verify copy buttons render beside switches in BOTH desktop parallel and mobile stacked layouts
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);
    const renderFull = (mode: 'parallel' | 'stacked') =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: fangshan,
          allEntries: FIRST_SCREEN_CORPUS,
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: 'db1_fangshan',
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
          onSelectSearchSuggestion: () => {},
          onSubmitFullSearch: () => {},
          onSwitchToScriptorium: () => {},
          onAskBuddhistAiFull: () => {},
          theme: 'light',
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
          overrideStageLayoutMode: mode,
        })
      );

    const desktopHtml = renderFull('parallel');
    expect(desktopHtml).toContain('theater-switch-with-copy is-header-pair');
    for (const id of ['siddham', 'phonetic', 'iast', 'classical', 'devanagari']) {
      expect(desktopHtml).toContain(`id="theater-layer-copy-${id}"`);
    }

    const mobileHtml = renderFull('stacked');
    expect(mobileHtml).toContain('theater-switch-with-copy is-mobile-rail-pair');
    for (const id of ['siddham', 'phonetic', 'iast', 'classical', 'devanagari']) {
      expect(mobileHtml).toContain(`id="theater-layer-copy-${id}"`);
    }
  });

  it('provides an interactive recitation speed selector (0.5x–2.0x) in both Theater and Audio Engine', () => {
    // 1. Canonical speed preset range & formatting
    expect(CHANT_RATE_MIN).toBe(0.5);
    expect(CHANT_RATE_MAX).toBe(2.0);
    expect(CHANT_RATE_PRESETS.map((p) => p.value)).toEqual([
      0.5, 0.65, 0.75, 0.85, 1, 1.25, 1.5, 1.75, 2,
    ]);
    expect(formatChantRateLabel(0.5)).toBe('0.5x');
    expect(formatChantRateLabel(0.65)).toBe('0.65x');
    expect(formatChantRateLabel(1)).toBe('1.0x');
    expect(formatChantRateLabel(2)).toBe('2.0x');

    // 2. Audio engine setRate honors the full 0.5x–2.0x range cleanly
    const prevRate = sanskritAudioEngine.getState().rate;
    try {
      sanskritAudioEngine.setRate(0.5);
      expect(sanskritAudioEngine.getState().rate).toBe(0.5);
      sanskritAudioEngine.setRate(1.75);
      expect(sanskritAudioEngine.getState().rate).toBe(1.75);
      sanskritAudioEngine.setRate(2.0);
      expect(sanskritAudioEngine.getState().rate).toBe(2.0);
      sanskritAudioEngine.setRate(3.0);
      expect(sanskritAudioEngine.getState().rate).toBe(2.0);
      sanskritAudioEngine.setRate(0.2);
      expect(sanskritAudioEngine.getState().rate).toBe(0.5);
    } finally {
      sanskritAudioEngine.setRate(prevRate);
    }

    // 3. Clicking either speed trigger renders #theater-rate-popover with all 9 speeds
    const active = FIRST_SCREEN_CORPUS[0];
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);
    const renderWithRateMenu = (anchor: 'dock' | 'caption') =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: active,
          allEntries: FIRST_SCREEN_CORPUS,
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: 'db1_fangshan',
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
          theme: 'light',
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
          overrideStageLayoutMode: 'parallel',
          initialRateMenuAnchor: anchor,
        })
      );

    const dockHtml = renderWithRateMenu('dock');
    expect(dockHtml).toContain('id="theater-dock-rate-btn"');
    expect(dockHtml).toContain('id="theater-quick-rate-chip"');
    expect(dockHtml).toContain('id="theater-rate-popover"');
    expect(dockHtml).toContain('is-anchor-dock');
    expect(dockHtml).toContain('念诵速度');
    for (const preset of CHANT_RATE_PRESETS) {
      expect(dockHtml).toContain(preset.shortLabel);
      expect(dockHtml).toContain(preset.nameZh);
    }
    expect(dockHtml).toContain('aria-checked="true"');

    const captionHtml = renderWithRateMenu('caption');
    expect(captionHtml).toContain('id="theater-rate-popover"');
    expect(captionHtml).toContain('is-anchor-caption');
  });

  it('renders left-edge floating rainbow horizontal blocks with hover sentence+content preview and click-to-jump targets', () => {
    // 1. Direct 1-to-1 slots for 1..96 verses (including 87-verse mantras)
    const plan87 = buildRainbowRailSlots(87, 14);
    expect(plan87.isSampled).toBe(false);
    expect(plan87.density).toBe('compact');
    expect(plan87.slots).toHaveLength(87);
    expect(plan87.slots[0].verseNumber).toBe(1);
    expect(plan87.slots[86].verseNumber).toBe(87);
    expect(plan87.slots.filter((s) => s.isActive).map((s) => s.verseIdx)).toEqual([14]);

    // 2. Sampled 72-bar minimap for ultra-long entries (>96 verses, e.g. 554-verse Shurangama)
    const plan554 = buildRainbowRailSlots(554, 277);
    expect(plan554.isSampled).toBe(true);
    expect(plan554.slots).toHaveLength(SAMPLED_RAINBOW_SLOTS);
    expect(plan554.slots[0].verseIdx).toBe(0);
    expect(plan554.slots[plan554.slots.length - 1].verseIdx).toBe(553);
    const activeSlot554 = plan554.slots.find((s) => s.isActive);
    expect(activeSlot554).toBeDefined();
    expect(activeSlot554!.verseIdx).toBe(277);
    expect(MAX_DIRECT_RAINBOW_SLOTS).toBe(96);

    // 3. Smooth 7-stop rainbow spectrum spans distinct colors in both light & dark themes
    for (const theme of ['light', 'dark'] as const) {
      const top = resolveRainbowSlotColor(0, 21, theme);
      const mid = resolveRainbowSlotColor(10, 21, theme);
      const bot = resolveRainbowSlotColor(20, 21, theme);
      expect(top.fill).not.toBe(mid.fill);
      expect(mid.fill).not.toBe(bot.fill);
      expect(top.fill).not.toBe(bot.fill);
    }

    // 4. Tooltip preview respects active stage layers and falls back gracefully when all layers are OFF
    const active = FIRST_SCREEN_CORPUS[0];
    const activePlan = buildRainbowRailSlots(active.verses.length, 0);
    const targetSlotIdx = Math.min(2, activePlan.slots.length - 1);
    const slotTarget = activePlan.slots[targetSlotIdx];
    const previewOn = buildRainbowVerseTooltipPreview(
      active.verses[slotTarget.verseIdx],
      slotTarget,
      active.verses.length,
      {
        showSiddham: true,
        showModernPhoneticZh: true,
        showIast: true,
        showClassicalZh: true,
        showDevanagari: false,
        showMeaningZh: false,
      }
    );
    expect(previewOn.verseNumber).toBe(slotTarget.verseNumber);
    expect(previewOn.totalVerses).toBe(active.verses.length);
    expect(previewOn.lines.length).toBeGreaterThanOrEqual(1);
    expect(previewOn.lines.length).toBeLessThanOrEqual(3);

    const previewFallback = buildRainbowVerseTooltipPreview(
      active.verses[slotTarget.verseIdx],
      slotTarget,
      active.verses.length,
      {
        showSiddham: false,
        showModernPhoneticZh: false,
        showIast: false,
        showClassicalZh: false,
        showDevanagari: false,
        showMeaningZh: false,
      }
    );
    expect(previewFallback.lines.length).toBe(1);

    // 5. Fullscreen DouyinMantraTheater renders #theater-rainbow-verse-rail & hover tooltip with 第几句 + content
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);
    const hoveredHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: active,
        allEntries: FIRST_SCREEN_CORPUS,
        canonCatalog: [],
        dbCounts,
        activeDatabaseId: 'db1_fangshan',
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
        theme: 'light',
        onToggleTheme: () => {},
        initialViewMode: 'fullscreen',
        overrideStageLayoutMode: 'parallel',
        overrideRainbowHoveredSlotIndex: targetSlotIdx,
      })
    );
    expect(hoveredHtml).toContain('id="theater-rainbow-verse-rail"');
    expect(hoveredHtml).toContain(`data-verse-idx="${slotTarget.verseIdx}"`);
    expect(hoveredHtml).toContain('id="theater-rainbow-verse-tooltip"');
    expect(hoveredHtml).toContain(`第 ${slotTarget.verseNumber} / ${active.verses.length} 句`);
    expect(hoveredHtml).toContain('点击跳至');
    expect(hoveredHtml).toContain('theater-rainbow-tip-lines');
  });

  it('omits switches and copy buttons for unavailable script layers (e.g. 古汉 on Sanskrit-only mantras, or Sanskrit scripts on pure Classical Chinese mantras) across desktop parallel, mobile stacked, and reader toolbars', () => {
    const baseEntry = FIRST_SCREEN_CORPUS[0];
    const dbCounts = new Map<DatabaseGroupId, number>([['db13_jp_mikkyo_siddham', 1]]);

    // 1. Sanskrit-only entry (like DB13 / GRETIL) with NO classical Chinese transliteration (古汉)
    const sanskritOnlyEntry: DharaniEntry = {
      ...baseEntry,
      id: 'db13-no-classical-test',
      titleZh: '千眼千臂觀世音菩薩陀羅尼神咒經・悉曇真言第1段',
      provenance: {
        ...baseEntry.provenance,
        databaseId: 'db13_jp_mikkyo_siddham',
      },
      verses: baseEntry.verses.slice(0, 3).map((v, idx) => ({
        ...v,
        id: `db13-no-classical-v${idx + 1}`,
        classicalTranslitZh: '',
        fieldSources: {
          ...v.fieldSources,
          iast: 'db-original',
          siddham: 'db-original',
          classicalTranslitZh: 'derived-reference',
        },
      })),
    };

    const sanskritOnlyPresence = resolveEntryScriptLayerPresence(sanskritOnlyEntry.verses);
    expect(sanskritOnlyPresence).toEqual({
      siddham: true,
      phonetic: true,
      iast: true,
      classical: false,
      devanagari: true,
      meaning: true,
    });

    // Layout: even when showClassicalZh is true globally, classical is excluded from expandedColumns, collapsedColumns, and availableColumns
    const allSixOnLayout = buildTheaterParallelColumnsLayout(
      {
        showSiddham: true,
        showModernPhoneticZh: true,
        showIast: true,
        showClassicalZh: true,
        showDevanagari: true,
        showMeaningZh: true,
      },
      sanskritOnlyPresence
    );
    expect(allSixOnLayout.expandedColumns.map((c) => c.id)).toEqual([
      'siddham',
      'phonetic',
      'devanagari',
      'meaning',
    ]);
    expect(allSixOnLayout.rubyMergedColumn?.id).toBe('iast');
    expect(allSixOnLayout.collapsedColumns).toEqual([]);
    expect(allSixOnLayout.availableColumns.map((c) => c.id)).toEqual([
      'siddham',
      'phonetic',
      'iast',
      'devanagari',
      'meaning',
    ]);

    // Turning devanagari OFF puts only devanagari into collapsedColumns (still never classical)
    const devOffLayout = buildTheaterParallelColumnsLayout(
      {
        showSiddham: true,
        showModernPhoneticZh: true,
        showIast: true,
        showClassicalZh: true,
        showDevanagari: false,
        showMeaningZh: true,
      },
      sanskritOnlyPresence
    );
    expect(devOffLayout.collapsedColumns.map((c) => c.id)).toEqual(['devanagari']);

    // Turning ALL 5 available layers OFF while showClassicalZh remains true shows the all-off hint cleanly
    const allAvailableOffLayout = buildTheaterParallelColumnsLayout(
      {
        showSiddham: false,
        showModernPhoneticZh: false,
        showIast: false,
        showClassicalZh: true,
        showDevanagari: false,
        showMeaningZh: false,
      },
      sanskritOnlyPresence
    );
    expect(allAvailableOffLayout.expandedColumns).toEqual([]);
    expect(allAvailableOffLayout.collapsedColumns.map((c) => c.id)).toEqual([
      'siddham',
      'phonetic',
      'iast',
      'devanagari',
      'meaning',
    ]);
    const allAvailableOffHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: sanskritOnlyEntry.verses[0],
        display: resolveTheaterVerseDisplay(sanskritOnlyEntry.verses[0], false),
        layers: {
          showSiddham: false,
          showModernPhoneticZh: false,
          showIast: false,
          showClassicalZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: false,
        layoutMode: 'parallel',
        parallelColumns: allAvailableOffLayout.columns,
        onPlaySingleSyllable: () => {},
      })
    );
    expect(allAvailableOffHtml).toContain('已关闭全部文字层');

    // Desktop Parallel & Mobile Stacked Theater renders omit theater-layer-toggle-classical & theater-layer-copy-classical completely
    const renderEntryFullscreen = (entry: DharaniEntry, mode: 'parallel' | 'stacked') =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: entry,
          allEntries: [entry],
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: entry.provenance.databaseId || 'db13_jp_mikkyo_siddham',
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
          onSelectSearchSuggestion: () => {},
          onSubmitFullSearch: () => {},
          onSwitchToScriptorium: () => {},
          onAskBuddhistAiFull: () => {},
          theme: 'light',
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
          overrideStageLayoutMode: mode,
        })
      );

    const desktopSanskritOnlyHtml = renderEntryFullscreen(sanskritOnlyEntry, 'parallel');
    expect(desktopSanskritOnlyHtml).not.toContain('id="theater-layer-toggle-classical"');
    expect(desktopSanskritOnlyHtml).not.toContain('id="theater-layer-copy-classical"');
    for (const id of ['siddham', 'phonetic', 'iast', 'devanagari', 'meaning']) {
      expect(desktopSanskritOnlyHtml).toContain(`id="theater-layer-toggle-${id}"`);
    }

    const mobileSanskritOnlyHtml = renderEntryFullscreen(sanskritOnlyEntry, 'stacked');
    expect(mobileSanskritOnlyHtml).not.toContain('id="theater-layer-toggle-classical"');
    expect(mobileSanskritOnlyHtml).not.toContain('id="theater-layer-copy-classical"');
    for (const id of ['siddham', 'phonetic', 'iast', 'devanagari', 'meaning']) {
      expect(mobileSanskritOnlyHtml).toContain(`id="theater-layer-toggle-${id}"`);
    }

    // 2. Pure Classical Chinese entry (no IAST / Siddhaṃ / Devanāgarī / Phonetic) omits all Sanskrit layer switches
    const classicalOnlyEntry: DharaniEntry = {
      ...baseEntry,
      id: 'db2-classical-only-test',
      titleZh: '大正藏纯古汉陀罗尼测试',
      provenance: {
        ...baseEntry.provenance,
        databaseId: 'db2_taisho_ext',
      },
      verses: [
        {
          id: 'db2-classical-only-v1',
          index: 1,
          iast: '',
          siddhamOriginal: '',
          devanagariOriginal: '',
          modernPhoneticZh: '',
          classicalTranslitZh: '南無喝囉怛那哆囉夜耶',
          meaningZh: '皈命三宝',
          meaningEn: 'Homage to the Three Jewels',
          fieldSources: {
            iast: 'derived-reference',
            siddham: 'derived-reference',
            devanagari: 'derived-reference',
            modernPhoneticZh: 'derived-reference',
            classicalTranslitZh: 'db-original',
            meaningZh: 'db-original',
          },
        },
      ],
    };

    const classicalOnlyPresence = resolveEntryScriptLayerPresence(classicalOnlyEntry.verses);
    expect(classicalOnlyPresence).toEqual({
      siddham: false,
      phonetic: false,
      iast: false,
      classical: true,
      devanagari: false,
      meaning: true,
    });

    const desktopClassicalHtml = renderEntryFullscreen(classicalOnlyEntry, 'parallel');
    expect(desktopClassicalHtml).toContain('id="theater-layer-toggle-classical"');
    expect(desktopClassicalHtml).toContain('id="theater-layer-toggle-meaning"');
    for (const missingId of ['siddham', 'phonetic', 'iast', 'devanagari']) {
      expect(desktopClassicalHtml).not.toContain(`id="theater-layer-toggle-${missingId}"`);
      expect(desktopClassicalHtml).not.toContain(`id="theater-layer-copy-${missingId}"`);
    }

    const mobileClassicalHtml = renderEntryFullscreen(classicalOnlyEntry, 'stacked');
    expect(mobileClassicalHtml).toContain('id="theater-layer-toggle-classical"');
    expect(mobileClassicalHtml).toContain('id="theater-layer-toggle-meaning"');
    for (const missingId of ['siddham', 'phonetic', 'iast', 'devanagari']) {
      expect(mobileClassicalHtml).not.toContain(`id="theater-layer-toggle-${missingId}"`);
      expect(mobileClassicalHtml).not.toContain(`id="theater-layer-copy-${missingId}"`);
    }

    // 3. Scriptorium DharaniReader quick script chips also omit missing 古汉 chip
    const readerHtml = renderToStaticMarkup(
      React.createElement(DharaniReader, {
        entry: sanskritOnlyEntry,
        allEntries: [sanskritOnlyEntry],
        canonCatalog: [],
        scriptConfig: DEFAULT_SCRIPTS,
        onScriptConfigChange: () => {},
        playbackState: IDLE_PLAYBACK,
        isBookmarked: false,
        onToggleBookmark: () => {},
        onPlayAll: () => {},
        onPlayVerse: () => {},
        onStopPlayback: () => {},
        onToggleLoop: () => {},
        onToggleAutoScroll: () => {},
        onChangeRate: () => {},
        onChangeMode: () => {},
        onPlaySingleSyllable: () => {},
        onOpenWordDetail: () => {},
        onAskBuddhistAi: () => {},
        onOpenWikiLinkEntry: () => {},
        onNavigateTab: () => {},
        onOpenCanonItem: () => {},
        onRequestShare: () => {},
      })
    );
    expect(readerHtml).toContain('id="quick-script-toggle-showSiddham"');
    expect(readerHtml).toContain('id="quick-script-toggle-showIast"');
    expect(readerHtml).not.toContain('id="quick-script-toggle-showClassicalZh"');
  });

  it('synchronizes recitation-grade hover highlight + callout across all 6 script/meaning layers (paused & playing, parallel & stacked) and Reader VerseBlock', () => {
    // 1. Verbatim Devanāgarī akṣara alignment preserves sandhi avagraha stacks losslessly
    const avagrahaSyls = analyzeSanskritProsody("śūnyat'aiva");
    const avagrahaDeva = alignDevanagariAksharasToSyllables('शून्यत्ऽऐव', avagrahaSyls);
    const avagrahaTokens = avagrahaDeva.filter((t) => t.kind === 'token');
    expect(avagrahaDeva.map((t) => t.text).join('')).toBe('शून्यत्ऽऐव');
    expect(avagrahaTokens.map((t) => t.text)).toContain('त्ऽऐ');

    // 2. Meaning gloss alignment supports explicit iast(gloss) (e.g. 悉昙字门总持), homage formulas,
    //    exact comma-separated word glosses, and gracefully returns [] on unaligned narrative prose
    const db13Iast = 'ṣṭa sarva sa tva pa ri mo ca na ya ta dya thā';
    const db13Syls = analyzeSanskritProsody(db13Iast);
    const db13Meaning =
      '悉昙字门总持：ṣṭa(六度满行清净)、sarva(一切、普皆遍满)、satva(有情众生)、parimocanaya(普令解脱)、tadyathā(即说咒曰)';
    const db13Aligned = alignMeaningToSyllables(db13Meaning, db13Syls);
    expect(db13Aligned.map((t) => t.text).join('')).toBe(db13Meaning);
    const db13MeaningTokens = db13Aligned.filter((t) => t.kind === 'token');
    expect(db13MeaningTokens.length).toBe(5);
    const sarvaGloss = db13MeaningTokens.find((t) => t.text.startsWith('sarva('));
    expect(sarvaGloss).toBeDefined();
    expect(sarvaGloss!.firstSylIndex).toBe(2);
    expect(sarvaGloss!.lastSylIndex).toBe(3);

    const homageSyls = analyzeSanskritProsody('oṃ namo bhagavatyai prajñāpāramitāyai');
    const homageMeaning = '嗡！归命顶礼世尊·般若波罗蜜多！';
    const homageAligned = alignMeaningToSyllables(homageMeaning, homageSyls);
    expect(homageAligned.map((t) => t.text).join('')).toBe(homageMeaning);
    expect(homageAligned.filter((t) => t.kind === 'token').length).toBeGreaterThanOrEqual(3);

    const proseSyls = analyzeSanskritProsody('gate gate pāragate pārasaṃgate bodhi svāhā');
    expect(
      alignMeaningToSyllables('这是一段不按词序一一对应的自由意译说明文字，用于确认不会误切分。', proseSyls)
    ).toEqual([]);

    // 3. TheaterLiveFocalVerse: paused parallel hover across all 6 layers (including 释义)
    const baseEntry = FIRST_SCREEN_CORPUS[0];
    const syntheticVerse: DharaniEntry['verses'][number] = {
      ...baseEntry.verses[0],
      id: 'hover-sync-db13-v13',
      index: 13,
      iast: db13Iast,
      siddhamOriginal: '',
      devanagariOriginal: '',
      modernPhoneticZh: '',
      classicalTranslitZh: '瑟吒 萨嚩 萨埵 钵哩 谟左 拿呀 怛你也他',
      meaningZh: db13Meaning,
      fieldSources: {
        iast: 'db-original',
        siddham: 'derived-reference',
        devanagari: 'derived-reference',
        modernPhoneticZh: 'derived-reference',
        classicalTranslitZh: 'db-original',
        meaningZh: 'db-original',
      },
    };
    const syntheticDisplay = resolveTheaterVerseDisplay(syntheticVerse, false);
    const allSixLayers: TheaterStageLayerFlags = {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: true,
      showDevanagari: true,
      showMeaningZh: true,
    };

    const plan = buildTheaterInterlinearPlan(syntheticVerse, syntheticDisplay, allSixLayers);
    expect(plan.meaningTokens.filter((t) => t.kind === 'token').length).toBe(5);
    const unitForSyl2 = plan.units.find((u) => u.firstSylIndex <= 2 && u.lastSylIndex >= 2)!;
    expect(unitForSyl2).toBeDefined();

    // Paused & hovered on syllable #2 (`sar` inside `sarva`) — should light up ALL 6 layers + 1 callout
    const pausedParallelHoverHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: syntheticVerse,
        display: syntheticDisplay,
        layers: allSixLayers,
        isPlaying: false,
        layoutMode: 'parallel',
        overrideHoveredRange: {
          firstSylIndex: 2,
          lastSylIndex: 2,
          sourceLayer: 'iast',
          tokenKey: `${unitForSyl2.id}-piast-2`,
        },
        onPlaySingleSyllable: () => {},
      })
    );

    expect(pausedParallelHoverHtml).toContain('data-siddham-iast-ruby="true"');
    expect(pausedParallelHoverHtml).toContain('<ruby class="siddham-iast-ruby">');
    expect(pausedParallelHoverHtml).toContain('is-siddham is-rb-1 is-rb-linked is-hover-sync');
    expect(pausedParallelHoverHtml).toContain('is-phonetic is-rb-1 is-rb-linked is-hover-sync');
    expect(pausedParallelHoverHtml).toContain('is-classical is-rb-1 is-rb-linked is-hover-sync');
    expect(pausedParallelHoverHtml).toContain('is-devanagari is-rb-1 is-rb-linked is-hover-sync');
    expect(pausedParallelHoverHtml).toContain('is-meaning is-rb-1 is-rb-linked is-hover-sync');
    expect(pausedParallelHoverHtml.match(/class="theater-syl-callout"/g)).toHaveLength(1);
    expect(pausedParallelHoverHtml).not.toContain('is-past');
    expect(pausedParallelHoverHtml).toContain('class="theater-k-devanagari-word"');

    // When Siddhaṃ is off, standalone IAST column also receives synchronized hover + origin highlight
    const pausedParallelStandaloneIastHoverHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: syntheticVerse,
        display: syntheticDisplay,
        layers: { ...allSixLayers, showSiddham: false },
        isPlaying: false,
        layoutMode: 'parallel',
        overrideHoveredRange: {
          firstSylIndex: 2,
          lastSylIndex: 2,
          sourceLayer: 'iast',
          tokenKey: `${unitForSyl2.id}-piast-2`,
        },
        onPlaySingleSyllable: () => {},
      })
    );
    expect(pausedParallelStandaloneIastHoverHtml).toContain(
      'is-iast is-rb-1 is-rb-linked is-hover-sync is-hover-origin'
    );

    // Hovering a 释义 gloss anchors the single callout on column 1 (Siddhaṃ), never inside wrapped prose
    const meaningHoverHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: syntheticVerse,
        display: syntheticDisplay,
        layers: allSixLayers,
        isPlaying: false,
        layoutMode: 'parallel',
        overrideHoveredRange: {
          firstSylIndex: 2,
          lastSylIndex: 3,
          sourceLayer: 'meaning',
          tokenKey: `${syntheticVerse.id}-pmean-tok-3`,
        },
        onPlaySingleSyllable: () => {},
      })
    );
    expect(meaningHoverHtml.match(/class="theater-syl-callout"/g)).toHaveLength(1);
    expect(meaningHoverHtml).toMatch(
      /class="theater-rb-tok is-siddham is-rb-1 is-rb-linked is-hover-sync"[^>]*><span class="theater-syl-callout"/
    );

    // During live playback, hovering an already-past syllable (#2 while active is #6) must NOT dim it with is-past
    const playingPastHoverHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: syntheticVerse,
        display: syntheticDisplay,
        layers: allSixLayers,
        isPlaying: true,
        layoutMode: 'parallel',
        overrideActiveSylIndex: 6,
        overrideHoveredRange: {
          firstSylIndex: 2,
          lastSylIndex: 2,
          sourceLayer: 'devanagari',
        },
        onPlaySingleSyllable: () => {},
      })
    );
    expect(playingPastHoverHtml).toContain(
      'theater-k-tok is-siddham theater-rb-tok is-rb-1 is-rb-linked is-hover-sync'
    );
    expect(playingPastHoverHtml).not.toContain('is-past theater-rb-tok is-rb-1 is-rb-linked');
    expect(playingPastHoverHtml.match(/class="theater-syl-callout"/g)).toHaveLength(1);

    // 4. Stacked interlinear mode: paused hover highlights active column + all aligned layers + 1 callout
    const stackedHoverHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: syntheticVerse,
        display: syntheticDisplay,
        layers: allSixLayers,
        isPlaying: false,
        layoutMode: 'stacked',
        overrideHoveredRange: {
          firstSylIndex: 2,
          lastSylIndex: 2,
          sourceLayer: 'iast',
        },
        onPlaySingleSyllable: () => {},
      })
    );
    expect(stackedHoverHtml).toContain('theater-il-col is-col-active');
    expect(stackedHoverHtml).toContain('data-siddham-iast-ruby="true"');
    expect(stackedHoverHtml).toContain('is-siddham is-rb-1 is-rb-linked is-hover-sync');
    expect(stackedHoverHtml).toContain('is-phonetic is-rb-1 is-rb-linked is-hover-sync');
    expect(stackedHoverHtml).toContain('is-devanagari is-rb-1 is-rb-linked is-hover-sync');
    expect(stackedHoverHtml.match(/class="theater-syl-callout"/g)).toHaveLength(1);

    // 5. Reader VerseBlock: paused hover adds hover-synced across script layers & prosody syllable pills
    const verseBlockHoverHtml = renderToStaticMarkup(
      React.createElement(VerseBlock, {
        verse: baseEntry.verses[0],
        config: {
          ...DEFAULT_SCRIPTS,
          showSiddham: true,
          showDevanagari: true,
          showIast: true,
          showModernPhoneticZh: true,
          showClassicalTranslitZh: true,
          showProsodyMeter: true,
        },
        isVersePlaying: false,
        overrideHoveredRange: { firstSylIndex: 1, lastSylIndex: 1 },
        autoScroll: false,
        onPlayVerse: () => {},
        onPlaySyllable: () => {},
        onOpenWordDetail: () => {},
      })
    );
    expect((verseBlockHoverHtml.match(/hover-synced/g) || []).length).toBeGreaterThanOrEqual(5);

    // 6. CSS parity checks: theater.css unifies hover highlight with spoken highlight + right-edge safety
    const theaterCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/theater.css'),
      'utf8'
    );
    expect(theaterCss).toContain('.theater-root .theater-rb-tok.is-rb-linked,\n.theater-root .theater-rb-tok.is-hover-sync,\n.theater-root .theater-k-tok.theater-rb-tok.is-spoken');
    expect(theaterCss).toContain('.theater-parallel-focal-cell:last-child:not(.is-first-expanded) .theater-syl-callout');
    expect(theaterCss).toContain('.theater-k-devanagari-word');
    expect(theaterCss).toContain('.theater-rb-tok.is-meaning');

    const readerCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/reader.css'),
      'utf8'
    );
    expect(readerCss).toContain('.inline-syl-token.active-spoken,\n.inline-syl-token.hover-synced');
    expect(readerCss).toContain('.syllable-pill.active-spoken,\n.syllable-pill.hover-synced');
    expect(readerCss).toContain('.inline-syl-token.hover-synced {\n  text-shadow: none;\n  box-shadow: none;\n}');

    const scriptoriumCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/scriptorium.css'),
      'utf8'
    );
    expect(scriptoriumCss).toContain(".reader-unified-window[data-view-layout='cards'] .inline-syl-strip .inline-syl-token");
    expect(scriptoriumCss).toContain('padding: 0;\n  border: 0;');

    const theaterSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    expect(theaterSrc).toContain("setDrawerTab((cur) => (cur === 'scroll' ? null : 'scroll'));");
  });

  it('semantically segments long prose sūtra sentences into fixed single-line chanting phrases (<= 9 syls, space/layer-invariant, lossless, strict 1-line UI)', () => {
    const layers3: TheaterStageLayerFlags = {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: false,
      showDevanagari: false,
      showMeaningZh: false,
    };
    const layers1: TheaterStageLayerFlags = {
      showSiddham: true,
      showModernPhoneticZh: false,
      showIast: false,
      showClassicalZh: false,
      showDevanagari: false,
      showMeaningZh: false,
    };
    const layersAll: TheaterStageLayerFlags = {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: true,
      showDevanagari: true,
      showMeaningZh: true,
    };

    // 1. Short verses (<= 9 syllables, e.g. `oṃ namaḥ sarvajñāya`) stay intact as 1 single-line segment
    // (full-title v0 `Bhaiṣajyaguruvaidūryaprabharājasūtram` is 13 syllables and splits into 2 segments)
    const bhaisajya = FIRST_SCREEN_CORPUS.find((e) => e.id === 'canonical-gretil-bhaisajyaguru')!;
    expect(bhaisajya).toBeTruthy();
    const bhV1Segs = buildSemanticTheaterVerseSegments({
      verse: bhaisajya.verses[1],
      verseIdx: 1,
      display: resolveTheaterVerseDisplay(bhaisajya.verses[1], false),
      layers: layers3,
    });
    expect(bhV1Segs).toHaveLength(1);
    expect(bhV1Segs[0].segmentCount).toBe(1);

    // 2. Monster compound Bhaiṣajyaguru v2 splits cleanly at real Buddhist Sanskrit stem boundaries
    const bhV2Segs = buildSemanticTheaterVerseSegments({
      verse: bhaisajya.verses[2],
      verseIdx: 2,
      display: resolveTheaterVerseDisplay(bhaisajya.verses[2], false),
      layers: layersAll,
    });
    expect(bhV2Segs.map((s) => s.display.iast)).toEqual([
      'namo bhagavate',
      'bhaiṣajyaguru',
      'vaidūryaprabharājāya',
      'tathāgatāya',
    ]);

    // 3. Heart Sutra v5 splits cleanly along traditional Buddhist clauses (不生不灭 / 不垢不净 / 不增不减 / 是故舍利子)
    const heart = FIRST_SCREEN_CORPUS.find((e) => e.id === 'canonical-gretil-prajnaparamita-hrdaya')!;
    expect(heart).toBeTruthy();
    const hsV5Segs = buildSemanticTheaterVerseSegments({
      verse: heart.verses[4],
      verseIdx: 4,
      display: resolveTheaterVerseDisplay(heart.verses[4], false),
      layers: layersAll,
    });
    expect(hsV5Segs.map((s) => s.display.iast)).toEqual([
      'iha śāriputra',
      'sarva-dharmāḥ śūnyatā-',
      'lakṣaṇā anutpannā',
      'aniruddhā amalā',
      'avimalā anūnā',
      'aparipūrṇāḥ',
    ]);

    // 4. GRETIL Aparimitāyuḥ v2 (64 syls): semantic phrases are strictly <= 9 syls, 100% lossless,
    //    and 100% INVARIANT across different layer toggles (never re-splits by column count!)
    const aparimita = FIRST_SCREEN_CORPUS.find(
      (e) => e.id === 'canonical-gretil-aparimitayuh-sutra'
    )!;
    expect(aparimita).toBeTruthy();
    const v2 = aparimita.verses[1];
    const v2Disp = resolveTheaterVerseDisplay(v2, false);
    const fullPlanV2 = buildTheaterInterlinearPlan(v2, v2Disp, layers3);

    const segs3 = buildSemanticTheaterVerseSegments({
      verse: v2,
      verseIdx: 1,
      display: v2Disp,
      layers: layers3,
    });
    const segs1 = buildSemanticTheaterVerseSegments({
      verse: v2,
      verseIdx: 1,
      display: v2Disp,
      layers: layers1,
    });
    const segsAll = buildSemanticTheaterVerseSegments({
      verse: v2,
      verseIdx: 1,
      display: v2Disp,
      layers: layersAll,
    });

    expect(segs3.length).toBeGreaterThanOrEqual(8);
    expect(segs3[0].display.iast).toBe('ekasmin samaye');
    expect(segs3[1].display.iast).toBe('bhagavān śrāvastyāṃ');

    // Space / column-toggle invariance: exact same syllable ranges regardless of toggled layers!
    const toRanges = (segs: typeof segs3) => segs.map((s) => `${s.firstSylIndex}-${s.lastSylIndex}`);
    expect(toRanges(segs1)).toEqual(toRanges(segs3));
    expect(toRanges(segsAll)).toEqual(toRanges(segs3));

    // Every single phrase fits strictly <= 9 syls (guaranteed single line & zero rainbow repeats!)
    for (const segs of [segs1, segs3, segsAll]) {
      const flattened = segs.flatMap((s) => s.plan.enrichedSyllables.map((x) => x.index));
      expect(flattened).toEqual(fullPlanV2.enrichedSyllables.map((x) => x.index));
      expect(segs[0].firstSylIndex).toBe(1);
      expect(segs[segs.length - 1].lastSylIndex).toBe(fullPlanV2.enrichedSyllables.length);
      for (let i = 0; i < segs.length; i++) {
        expect(segs[i].syllableCount).toBeLessThanOrEqual(9);
        expect(segs[i].segmentIdx).toBe(i);
        expect(segs[i].segmentCount).toBe(segs.length);
        if (i > 0) {
          expect(segs[i].firstSylIndex).toBe(segs[i - 1].lastSylIndex + 1);
        }
      }
    }

    // 5. Semantic stage window stitches adjacent phrases & honors -1 backward sentinel
    const winStart = buildSemanticStageWindow({
      verses: aparimita.verses,
      focusVerseIdx: 1,
      focusSegmentIdx: 0,
      layers: layers3,
      prevCount: 2,
      nextCount: 3,
    });
    expect(winStart.clampedSegmentIdx).toBe(0);
    expect(winStart.focalSegments.length).toBe(segs3.length);
    expect(winStart.items.find((it) => it.distance === 0)!.segment.display.iast).toBe(
      'ekasmin samaye'
    );
    expect(winStart.items.find((it) => it.distance === 1)!.segment.display.iast).toBe(
      'bhagavān śrāvastyāṃ'
    );
    expect(winStart.items.find((it) => it.distance === -1)!.segment.verseIdx).toBe(0);

    const winBack = buildSemanticStageWindow({
      verses: aparimita.verses,
      focusVerseIdx: 1,
      focusSegmentIdx: -1,
      layers: layers3,
    });
    expect(winBack.clampedSegmentIdx).toBe(segs3.length - 1);

    // 6. Focal verse on segment 2 starts fresh on rainbow index is-rb-0 across ALL layers while
    //    keeping true verse-wide data-syl-index, data-single-line="true", and aligned hover sync!
    const seg2 = segsAll[1];
    const parallelCols = buildTheaterParallelColumnsLayout(layersAll, {
      siddham: true,
      phonetic: true,
      iast: true,
      classical: false,
      devanagari: true,
      meaning: true,
    }).columns;
    const seg2Html = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: v2,
        display: seg2.display,
        segment: seg2,
        layers: layersAll,
        isPlaying: false,
        layoutMode: 'parallel',
        parallelColumns: parallelCols,
        onPlaySingleSyllable: () => {},
      })
    );
    expect(seg2Html).toContain('is-single-line-phrase');
    expect(seg2Html).toContain('data-single-line="true"');
    expect(seg2Html).toContain('data-siddham-iast-ruby="true"');
    expect(seg2Html).toContain('<ruby class="siddham-iast-ruby">');
    expect(seg2Html).toContain('<rt class="siddham-iast-rt">');
    expect(seg2Html).toContain(`data-segment-idx="1"`);
    expect(seg2Html).toContain(`data-segment-count="${segsAll.length}"`);
    expect(seg2Html).toContain(
      `class="theater-rb-tok is-siddham is-rb-0" data-syl-index="${seg2.firstSylIndex}" data-rb-color="0"`
    );
    expect(seg2Html).toContain(
      `class="theater-rb-tok is-phonetic is-rb-0" data-syl-index="${seg2.firstSylIndex}" data-rb-color="0"`
    );
    // Turning Siddhaṃ off expands IAST into its own rainbow-synced parallel column
    const seg2NoSiddhamCols = buildTheaterParallelColumnsLayout(
      { ...layersAll, showSiddham: false },
      { siddham: true, phonetic: true, iast: true, classical: false, devanagari: true, meaning: true }
    ).columns;
    const seg2StandaloneIastHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: v2,
        display: seg2.display,
        segment: seg2,
        layers: { ...layersAll, showSiddham: false },
        isPlaying: false,
        layoutMode: 'parallel',
        parallelColumns: seg2NoSiddhamCols,
        onPlaySingleSyllable: () => {},
      })
    );
    expect(seg2StandaloneIastHtml).toContain(
      `class="theater-rb-tok is-iast is-rb-0" data-syl-index="${seg2.firstSylIndex}" data-rb-color="0"`
    );

    // 7. Full DouyinMantraTheater renders identical semantic segment count in BOTH desktop parallel
    //    and mobile stacked layouts (completely independent of viewport layout!) + strict 1-line CSS
    const longEntry = {
      ...aparimita,
      id: 'test-semantic-single-line-entry',
      verses: [v2, aparimita.verses[2]],
    };
    const dbCounts = new Map<DatabaseGroupId, number>([['db2_gretil', 1]]);
    const renderMode = (mode: 'parallel' | 'stacked') =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: longEntry,
          allEntries: [longEntry],
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: 'db2_gretil',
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
          onSelectSearchSuggestion: () => {},
          onSubmitFullSearch: () => {},
          onSwitchToScriptorium: () => {},
          onAskBuddhistAiFull: () => {},
          theme: 'light',
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
          overrideStageLayoutMode: mode,
        })
      );

    const parallelHtml = renderMode('parallel');
    const stackedHtml = renderMode('stacked');
    const extractSegCount = (html: string) => {
      const m = html.match(/data-segment-count="(\d+)"/);
      return m ? Number(m[1]) : 0;
    };
    expect(extractSegCount(parallelHtml)).toBe(segs3.length);
    expect(extractSegCount(stackedHtml)).toBe(segs3.length);
    expect(parallelHtml).toContain('data-single-line="true"');
    expect(parallelHtml).toContain('data-segment-indicator="true"');
    expect(parallelHtml).toContain(`1/${segs3.length}段`);
    expect(parallelHtml).toContain('is-same-verse-seg');

    const theaterCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/theater.css'),
      'utf8'
    );
    expect(theaterCss).toContain('.theater-verse-focal.is-single-line-phrase');
    expect(theaterCss).toContain('flex-wrap: nowrap;\n  white-space: nowrap;');
  });

  it('renders duration-weighted multi-colored horizontal bars in the bottom scrubber and syncs hover onto the left dot-to-bar rainbow rail', () => {
    // 1. Ratio <-> slot index mapping preserves exact 1-to-1 round-trip identity on direct & sampled plans
    const plan487 = buildRainbowRailSlots(487, 0);
    expect(plan487.isSampled).toBe(true);
    expect(plan487.slots).toHaveLength(SAMPLED_RAINBOW_SLOTS);
    expect(findActiveRainbowSlotIndex(plan487)).toBe(0);
    for (let s = 0; s < plan487.slots.length; s++) {
      const ratio = resolveRainbowSlotRatio(s, plan487.slots.length);
      expect(resolveRainbowSlotIndexFromRatio(ratio, plan487.slots.length)).toBe(s);
      const matched = resolveRainbowSlotByRatio(plan487, ratio);
      expect(matched?.slotIndex).toBe(s);
      const reBuilt = buildRainbowRailSlots(487, matched!.verseIdx);
      expect(findActiveRainbowSlotIndex(reBuilt)).toBe(s);
    }

    // 2. Prosody-aware duration weighting gives longer verses proportionally wider horizontal bars
    const active = FIRST_SCREEN_CORPUS.find((e) => e.verses.length >= 6) || FIRST_SCREEN_CORPUS[0];
    const shortVerse = { ...active.verses[0], iast: 'oṃ hūṃ' };
    const longVerse = {
      ...active.verses[0],
      iast: 'namo bhagavate uṣṇīṣāya sarva tathāgatoṣṇīṣa sitātapatre aparājite',
    };
    expect(estimateVerseDurationWeight(longVerse)).toBeGreaterThan(
      estimateVerseDurationWeight(shortVerse) * 2
    );

    const plan = buildRainbowRailSlots(active.verses.length, 0);
    const segments = buildRainbowScrubberSegments(plan, active.verses);
    expect(segments).toHaveLength(plan.slots.length);
    expect(segments[0].startRatio).toBe(0);
    expect(segments[segments.length - 1].endRatio).toBe(1);
    for (let i = 0; i < segments.length; i++) {
      const midRatio = (segments[i].startRatio + segments[i].endRatio) / 2;
      expect(resolveRainbowSegmentIndexFromRatio(segments, midRatio)).toBe(i);
      expect(segments[i].weight).toBeGreaterThan(0);
    }

    // Intra-slot progress span covers [0, 1] on 1-to-1 slots and sums cleanly on sampled ranges
    const singleSpan = resolveActiveSlotProgressSpan(plan.slots[0], 0, active.verses);
    expect(singleSpan.baseFraction).toBe(0);
    expect(singleSpan.verseSpanFraction).toBeGreaterThan(0);
    expect(singleSpan.verseSpanFraction).toBeLessThanOrEqual(1);

    // 7-stop spectrum linear gradient & translucent trackBg tokens for both light & dark themes
    expect(buildRainbowSpectrumLinearGradient('light')).toContain('rgb(214, 62, 68) 0%');
    expect(buildRainbowSpectrumLinearGradient('dark')).toContain('rgb(194, 130, 252) 100%');
    expect(resolveRainbowSlotColor(0, 12, 'light').trackBg).toContain('rgba(');
    expect(resolveRainbowSlotColor(0, 12, 'dark').trackBg).toContain('rgba(');

    // 3. Fullscreen theater renders duration-weighted horizontal bars in #theater-video-scrubber
    //    and syncs hover selection + preview tooltip onto the left dot-to-bar rainbow rail
    const slotA = Math.min(2, plan.slots.length - 1);
    const slotB = Math.min(5, plan.slots.length - 1);
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);

    const renderWithScrubberHover = (hoverSlot: number | null) =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: active,
          allEntries: FIRST_SCREEN_CORPUS,
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: 'db1_fangshan',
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
          theme: 'light',
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
          overrideStageLayoutMode: 'parallel',
          overrideScrubberHoveredSlotIndex: hoverSlot,
        })
      );

    const htmlA = renderWithScrubberHover(slotA);
    // Bottom scrubber uses horizontal rainbow segments matching exact slot count of left rail
    expect(htmlA).toContain('id="theater-video-scrubber"');
    expect(htmlA).toContain('is-segmented-bars');
    expect(htmlA).toContain('theater-scrubber-segments-track');
    expect(htmlA).toContain('theater-scrubber-segment-bar');
    expect(htmlA).toContain('theater-scrubber-segment-fill');
    const segMatches = htmlA.match(/class="theater-scrubber-segment /g) || [];
    expect(segMatches.length).toBe(plan.slots.length);
    // Duration weight & active/hovered attributes present
    expect(htmlA).toContain('data-active-slot="0"');
    expect(htmlA).toContain(`data-duration-weight="${segments[0].weight}"`);
    expect(htmlA).toContain(`data-hovered-slot="${slotA}"`);
    expect(htmlA).toContain(
      `data-slot-index="${slotA}" data-verse-idx="${plan.slots[slotA].verseIdx}" data-duration-weight="${segments[slotA].weight}" data-hovered="true"`
    );
    // Preview is displayed on the LEFT dot-to-bar rainbow rail (never duplicated at the bottom)
    expect(htmlA).not.toContain('theater-scrubber-tooltip');
    expect(htmlA).toContain('id="theater-rainbow-verse-rail"');
    expect(htmlA).toContain('is-dot-rail');
    expect(htmlA).toContain('data-rail-shape="dot-to-bar"');
    expect(htmlA).toContain('is-synced-hover');
    expect(htmlA).toContain('data-hover-source="scrubber"');
    expect(htmlA).toContain('id="theater-rainbow-verse-tooltip"');
    expect(htmlA).toContain(`第 ${plan.slots[slotA].verseNumber} / ${active.verses.length} 句`);
    expect(htmlA).toContain('theater-rainbow-tip-lines');

    // 4. Switching hovered horizontal bar from slotA -> slotB updates BOTH bottom bar & left rail
    if (slotB !== slotA) {
      const htmlB = renderWithScrubberHover(slotB);
      expect(htmlB).toContain(`data-hovered-slot="${slotB}"`);
      expect(htmlB).toContain(
        `data-slot-index="${slotB}" data-verse-idx="${plan.slots[slotB].verseIdx}" data-duration-weight="${segments[slotB].weight}" data-hovered="true"`
      );
      expect(htmlB).toContain(`第 ${plan.slots[slotB].verseNumber} / ${active.verses.length} 句`);
      expect(htmlB).not.toContain(`data-hovered-slot="${slotA}"`);
    }

    // 5. Clearing hover hides the left tooltip and returns left dots cleanly to resting state
    const htmlNone = renderWithScrubberHover(null);
    expect(htmlNone).not.toContain('id="theater-rainbow-verse-tooltip"');
    expect(htmlNone).not.toContain('is-synced-hover');
  });

  it('renders the preview Mantra Wheel as a rotating fullscreen stage background and chanting video backdrop', () => {
    const entry = FIRST_SCREEN_CORPUS.find((e) => e.verses.length >= 4) || FIRST_SCREEN_CORPUS[0];
    expect(entry).toBeTruthy();

    // 1. Standalone TheaterBackdropMantraWheel renders variant="backdrop" with running & paused states
    const runningHtml = renderToStaticMarkup(
      React.createElement(TheaterBackdropMantraWheel, {
        entry,
        isPlaying: true,
        rate: 1.0,
        paused: false,
      })
    );
    expect(runningHtml).toContain('id="theater-backdrop-mantra-wheel"');
    expect(runningHtml).toContain('theater-backdrop-wheel-layer is-chanting');
    expect(runningHtml).toContain('data-wheel-rotating="running"');
    expect(runningHtml).toContain('theater-backdrop-wheel-aura');
    expect(runningHtml).toContain('theater-backdrop-wheel-rotor');
    expect(runningHtml).toContain('mantra-wheel-svg is-variant-backdrop');
    expect(runningHtml).toContain('mantra-wheel-rings');

    const pausedHtml = renderToStaticMarkup(
      React.createElement(TheaterBackdropMantraWheel, {
        entry,
        isPlaying: false,
        rate: 1.0,
        paused: true,
      })
    );
    expect(pausedHtml).toContain('data-wheel-rotating="paused"');
    expect(pausedHtml).toContain('is-paused');

    // 2. Fullscreen DouyinMantraTheater stage mounts rotating Mantra Wheel backdrop instead of static hexagram watermark
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);
    const renderStage = (opts?: { chanting?: boolean; recitation?: boolean; theme?: 'dark' | 'light' }) =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: entry,
          allEntries: FIRST_SCREEN_CORPUS,
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: 'db1_fangshan',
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
          theme: opts?.theme ?? 'dark',
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
          initialChantingMode: opts?.chanting ?? false,
          initialRecitationMode: opts?.recitation ?? false,
        })
      );

    const normalDarkHtml = renderStage({ theme: 'dark' });
    expect(normalDarkHtml).toContain('id="theater-backdrop-mantra-wheel"');
    expect(normalDarkHtml).toContain('mantra-wheel-svg is-variant-backdrop');
    expect(normalDarkHtml).not.toContain('class="theater-mandala-watermark"');

    const chantingLightHtml = renderStage({ chanting: true, theme: 'light' });
    expect(chantingLightHtml).toContain('id="theater-backdrop-mantra-wheel"');
    expect(chantingLightHtml).toContain('data-theme-mode="light"');

    const recitationHtml = renderStage({ recitation: true, theme: 'dark' });
    expect(recitationHtml).toContain('id="theater-backdrop-mantra-wheel"');

    // 3. CSS defines full-stage centering, dark/light/clean-screen opacity, mobile sizing & reduced-motion fallback
    const theaterCss = fs.readFileSync(path.join(ROOT, 'src/styles/theater.css'), 'utf8');
    expect(theaterCss).toContain('.theater-backdrop-wheel-layer');
    expect(theaterCss).toContain('.theater-backdrop-wheel-rotor');
    expect(theaterCss).toContain('@keyframes theater-backdrop-wheel-spin');
    expect(theaterCss).toContain(".theater-root[data-theme-mode='light'] .theater-backdrop-wheel-rotor");
    expect(theaterCss).toContain('.theater-root.is-clean-screen .theater-backdrop-wheel-rotor');

    // 4. Chanting video renderer & compactor preserve and rotate the Mantra Wheel canvas background
    const fakeWheelCanvas = { width: 512, height: 512 } as HTMLCanvasElement;
    const rotatedAngles: number[] = [];
    const drawImageCalls: unknown[][] = [];
    const mockGrad = { addColorStop: () => {} };
    const mockCtx = {
      createLinearGradient: () => mockGrad,
      createRadialGradient: () => mockGrad,
      fillRect: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: (rad: number) => rotatedAngles.push(rad),
      drawImage: (...args: unknown[]) => drawImageCalls.push(args),
      beginPath: () => {},
      arc: () => {},
      arcTo: () => {},
      moveTo: () => {},
      lineTo: () => {},
      closePath: () => {},
      fill: () => {},
      stroke: () => {},
      setLineDash: () => {},
      fillText: () => {},
      measureText: (t: string) => ({ width: t.length * 14 }),
      rect: () => {},
      clip: () => {},
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'middle',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
    } as unknown as CanvasRenderingContext2D;

    const baseSnap = {
      dharaniTitle: entry.titleZh,
      sourceBadge: '@房山石经',
      theme: 'dark' as const,
      colorTheme: 'saffron-gold' as const,
      activeLayers: ['siddham', 'phonetic'] as const,
      verseNumber: 1,
      totalVerses: 4,
      segmentIdx: 0,
      segmentCount: 1,
      lineTarget: null,
      completedCount: 0,
      prevLinesByLayer: {},
      nextLinesByLayer: {},
      recognizedSnippet: '',
      meterLevel: 0.2,
      waveformBars: [0.2, 0.3],
      elapsedSec: 17,
      mantraWheelCanvas: fakeWheelCanvas,
    };

    renderChantingVideoFrame(mockCtx, 1280, 720, baseSnap, '16:9');
    expect(drawImageCalls.length).toBe(1);
    expect(drawImageCalls[0][0]).toBe(fakeWheelCanvas);
    expect(rotatedAngles.length).toBe(1);
    expect(rotatedAngles[0]).toBeCloseTo(Math.PI / 2, 4);

    const recorder = new ChantingVisualTimelineRecorder();
    recorder.record(1000, baseSnap);
    const resolved = recorder.resolveSnapshotAt(1000, 1000, new Float32Array(16000), 16000, false);
    expect(resolved?.mantraWheelCanvas).toBe(fakeWheelCanvas);
  });

  it('optically dead-centers asymmetric Siddham center seed syllables and automatically rotates preview card Mantra Wheels clockwise', () => {
    // 1. Asymmetric Siddhaṃ syllable (high ascent above baseline, slight right overhang like hrīḥ / hūṃ)
    const mockCtx = {
      save: () => {},
      restore: () => {},
      font: '',
      textAlign: 'center',
      textBaseline: 'alphabetic',
      measureText: () => ({
        width: 44,
        actualBoundingBoxLeft: 18,
        actualBoundingBoxRight: 28,
        actualBoundingBoxAscent: 58,
        actualBoundingBoxDescent: 4,
      }),
    } as unknown as CanvasRenderingContext2D;

    const asymBox = measureSiddhamSeedOpticalBox(
      '𑖮𑖿𑖨𑖱𑖾',
      '"Noto Sans Siddham", serif',
      600,
      mockCtx
    );
    expect(asymBox).not.toBeNull();
    // inkLeft = -18, inkRight = +28 => centerX = +5; inkTop = -58, inkBottom = +4 => centerY = -27
    expect(asymBox!.inkCenterX).toBeCloseTo(5, 4);
    expect(asymBox!.inkCenterY).toBeCloseTo(-27, 4);

    const normalPlacement = computeCenterSeedDrawPlacement(asymBox!, {
      defaultFontPx: 50,
      maxRadius: 31.5,
      maxBoxWidth: 56,
      maxBoxHeight: 58,
    });
    // Anchor offset exactly negates optical ink center so rendered glyph centers dead-on (200, 200)
    expect(normalPlacement.offsetX + asymBox!.inkCenterX).toBeCloseTo(0, 6);
    expect(normalPlacement.offsetY + asymBox!.inkCenterY).toBeCloseTo(0, 6);
    expect(normalPlacement.drawnMaxRadius).toBeLessThanOrEqual(31.5 + 1e-6);
    expect(normalPlacement.drawnWidth).toBeLessThanOrEqual(56 + 1e-6);
    expect(normalPlacement.drawnHeight).toBeLessThanOrEqual(58 + 1e-6);

    // 2. Oversized tall conjunct or 2-cluster seed (e.g. bhrūṃ / svāhā) scales down cleanly inside core halo
    const wideBox = {
      inkLeft: -56,
      inkRight: 64,
      inkTop: -62,
      inkBottom: 24,
      inkWidth: 120,
      inkHeight: 86,
      inkCenterX: 4,
      inkCenterY: -19,
      maxInkRadius: 72,
      refFontPx: 64,
    };
    const fitted = computeCenterSeedDrawPlacement(wideBox, {
      defaultFontPx: 50,
      maxRadius: 31.5,
      maxBoxWidth: 56,
      maxBoxHeight: 58,
    });
    expect(fitted.scale).toBeLessThan(50 / 64);
    expect(fitted.drawnMaxRadius).toBeLessThanOrEqual(31.5 + 1e-6);
    expect(fitted.drawnWidth).toBeLessThanOrEqual(56 + 1e-6);
    expect(fitted.drawnHeight).toBeLessThanOrEqual(58 + 1e-6);
    expect(fitted.offsetX).toBeCloseTo(-4, 6);
    expect(fitted.offsetY).toBeCloseTo(19, 6);

    // 3. Discovery Home preview cards wrap MantraWheelSvg inside non-rotating .th-card-wheel-frame
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);
    const homeHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: FIRST_SCREEN_CORPUS[0],
        allEntries: FIRST_SCREEN_CORPUS,
        canonCatalog: [],
        dbCounts,
        activeDatabaseId: 'db1_fangshan',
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
        theme: 'light',
        onToggleTheme: () => {},
        initialViewMode: 'home',
      })
    );
    expect(homeHtml).toContain('th-card-wheel-frame');
    expect(homeHtml).toContain('th-card-wheel-svg');

    // 4. Both theater-home.css and theater.css rotate preview wheels clockwise with reduced-motion & offscreen pause
    const homeCss = fs.readFileSync(path.join(ROOT, 'src/styles/theater-home.css'), 'utf8');
    const theaterCss = fs.readFileSync(path.join(ROOT, 'src/styles/theater.css'), 'utf8');
    for (const css of [homeCss, theaterCss]) {
      expect(css).toContain('.th-card-wheel-frame');
      expect(css).toContain('animation: theater-card-wheel-spin 36s linear infinite');
      expect(css).toContain('@keyframes theater-card-wheel-spin');
      expect(css).toContain('transform: rotate(360deg)');
      expect(css).toContain(".th-card-wheel-svg[data-wheel-in-view='false']");
      expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    }
    expect(theaterCss).toContain('.th-search-wheel-frame');
    expect(theaterCss).toContain(".th-search-wheel-svg[data-wheel-in-view='false']");
  });

  it('supports Douyin Level-2 smart sutra/family filters, clickable smart tags (no merit tags), Fullscreen sutra collections (合集), and Screenshot-5 floating search filter popover', async () => {
    // 1. Legacy merit categories are removed from DISCOVERY_CATEGORIES while all 32 DBs + 3 media modes remain
    const catLabels = DISCOVERY_CATEGORIES.map((c) => c.labelZh);
    expect(catLabels).not.toContain('息灾护身');
    expect(catLabels).not.toContain('消业灭罪');
    expect(catLabels).not.toContain('开智增慧');
    expect(catLabels).not.toContain('往生净土');
    expect(DISCOVERY_CATEGORIES.some((c) => c.id === 'db1_fangshan')).toBe(true);
    expect(DISCOVERY_CATEGORIES.some((c) => c.id === 'cbeta_canon')).toBe(true);

    // 2. Build a multi-mantra Fangshan corpus with multiple spells sharing the same sutra (`T20n1092` 不空羂索神变真言经)
    const template = FIRST_SCREEN_CORPUS[0];
    const makeFangshanSpell = (
      id: string,
      titleZh: string,
      taishoNo: string,
      sutraSourceZh: string,
      verseCount: number
    ): DharaniEntry => ({
      ...template,
      id,
      titleZh,
      taishoNo,
      sutraSourceZh,
      translatorZh: '唐·菩提流志译',
      provenance: {
        ...template.provenance,
        databaseId: 'db1_fangshan',
        cbetaId: taishoNo,
      },
      verses: Array.from({ length: verseCount }, (_, idx) => ({
        ...template.verses[0],
        id: `${id}-v${idx + 1}`,
        index: idx + 1,
      })),
    });

    const amogha1 = makeFangshanSpell(
      'db1-fangshan-amogha-1',
      '不空羂索毗卢遮那佛大灌顶光真言',
      'T20n1092',
      '不空羂索神变真言经',
      23
    );
    const amogha2 = makeFangshanSpell(
      'db1-fangshan-amogha-2',
      '不空羂索神变真言经心真言',
      'T20n1092',
      '不空羂索神变真言经',
      8
    );
    const amogha3 = makeFangshanSpell(
      'db1-fangshan-amogha-3',
      '不空羂索神变真言经莲华顶灌顶咒',
      'T20n1092',
      '不空羂索神变真言经',
      75
    );
    const dabeizhou1 = makeFangshanSpell(
      'db1-fangshan-dabei-1',
      '千手千眼观世音菩萨大悲心陀罗尼',
      'T20n1060',
      '千手千眼观世音菩萨广大圆满无碍大悲心陀罗尼经',
      84
    );
    const dabeizhou2 = makeFangshanSpell(
      'db1-fangshan-dabei-2',
      '千手千眼大悲心随心陀罗尼',
      'T20n1060',
      '千手千眼观世音菩萨广大圆满无碍大悲心陀罗尼经',
      12
    );
    const singletonSpell = makeFangshanSpell(
      'db1-fangshan-singleton-1',
      '佛说奇特独本测试咒',
      'T21n1400',
      '独本测试经',
      4
    );

    const syntheticFangshan: DharaniEntry[] = [
      amogha1,
      amogha2,
      amogha3,
      dabeizhou1,
      dabeizhou2,
      singletonSpell,
    ];

    // 3. Level-2 Smart Facets under db1_fangshan classify sutras & families and filter accurately
    const catFacets = resolveTheaterCategorySmartFacets({
      category: 'db1_fangshan',
      categoryEntries: syntheticFangshan,
      allEntries: syntheticFangshan,
    });
    const amoghaTag = catFacets.facets.tags.find(
      (t) => t.kind === 'sutra' && t.labelZh.includes('不空羂索')
    );
    expect(amoghaTag).toBeTruthy();
    expect(amoghaTag!.count).toBe(3);

    const filteredAmogha = filterDiscoveryEntriesBySmartFacet({
      entries: syntheticFangshan,
      category: 'db1_fangshan',
      facets: catFacets.facets,
      activeSmartTagId: amoghaTag!.id,
    });
    expect(filteredAmogha.map((e) => e.id)).toEqual([
      'db1-fangshan-amogha-1',
      'db1-fangshan-amogha-2',
      'db1-fangshan-amogha-3',
    ]);

    // 4. Discovery Home renders Level-2 bar under db1_fangshan with clickable smart tags (zero legacy merit tags)
    const smartFacetsMod = await import('../../src/core/theater/theaterSmartFacets');
    const discoveryHtml = renderToStaticMarkup(
      React.createElement(TheaterDiscoveryHome, {
        basePlaylist: syntheticFangshan,
        allEntries: syntheticFangshan,
        classicIds: new Set([amogha1.id]),
        category: 'db1_fangshan',
        activeSmartTagId: amoghaTag!.id,
        onCategoryChange: () => {},
        onClickSmartTag: () => {},
        smartFacetsMod,
        bookmarkedIds: new Set<string>(),
        onToggleBookmark: () => {},
        onOpenCardFullscreen: () => {},
      })
    );
    expect(discoveryHtml).toContain('id="theater-subcat-bar"');
    expect(discoveryHtml).toContain('id="th-subcat-pill-all"');
    expect(discoveryHtml).toContain('id="th-subcat-play-filtered-btn"');
    expect(discoveryHtml).toContain('th-card-inline-tag is-clickable');
    expect(discoveryHtml).toContain('data-smart-tag-id=');
    expect(discoveryHtml).not.toContain('#消业灭罪');
    expect(discoveryHtml).not.toContain('#息灾护身');
    expect(discoveryHtml).not.toContain('#开智证悟');
    expect(discoveryHtml).not.toContain('#净土安乐');

    // 5. Entry clickable smart tags match smart facet tags (never legacy merit words)
    const clickableTags = getEntryClickableSmartTags({
      entry: amogha1,
      allEntries: syntheticFangshan,
      maxTags: 2,
    });
    expect(clickableTags.length).toBeGreaterThanOrEqual(1);
    expect(clickableTags[0].labelZh).toContain('不空羂索');
    expect(clickableTags.every((t) => !/消业灭罪|息灾护身|开智|净土安乐/.test(t.labelZh))).toBe(true);

    // 6. Fullscreen Sutra Collection (合集): multi-mantra scripture resolves collection; singleton returns null
    const collection = resolveSutraCollectionForEntry({
      entry: amogha1,
      allEntries: syntheticFangshan,
    });
    expect(collection).not.toBeNull();
    expect(collection!.totalCount).toBe(3);
    expect(collection!.currentIndex).toBe(0);
    expect(collection!.episodes.map((e) => e.id)).toEqual([
      'db1-fangshan-amogha-1',
      'db1-fangshan-amogha-2',
      'db1-fangshan-amogha-3',
    ]);

    const noCollection = resolveSutraCollectionForEntry({
      entry: singletonSpell,
      allEntries: syntheticFangshan,
    });
    expect(noCollection).toBeNull();

    // 7. Fullscreen Cinema SSR renders Screenshot-2 Collection Pill & Screenshot-3 Collection Drawer tab
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', syntheticFangshan.length]]);
    const fsWithCollectionHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: amogha1,
        allEntries: syntheticFangshan,
        canonCatalog: [],
        dbCounts,
        activeDatabaseId: 'db1_fangshan',
        onSelectDatabaseId: () => {},
        onSelectEntry: () => {},
        bookmarkedIds: new Set<string>([amogha2.id]),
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
        initialDrawerTab: 'collection',
        initialFeedIds: filteredAmogha.map((e) => e.id),
      })
    );
    expect(fsWithCollectionHtml).toContain('id="theater-sutra-collection-pill"');
    expect(fsWithCollectionHtml).toContain('合集：');
    expect(fsWithCollectionHtml).toContain('共 3 集');
    expect(fsWithCollectionHtml).toContain('id="theater-drawer-tab-collection"');
    expect(fsWithCollectionHtml).toContain('id="theater-collection-drawer"');
    expect(fsWithCollectionHtml).toContain('第 1 集：');
    expect(fsWithCollectionHtml).toContain('播放中');
    expect(fsWithCollectionHtml).toContain('id="theater-collection-binge-btn"');
    expect(fsWithCollectionHtml).toContain('连播中');
    expect(fsWithCollectionHtml).toContain('data-smart-tag-id=');

    // 8. Smart-Tag Search Recall & Screenshot-5 Floating Search Filter Popover
    const recall = resolveSmartTagRecallForQuery({
      query: amoghaTag!.labelZh,
      allEntries: syntheticFangshan,
      canonCatalog: [],
    });
    expect(recall.matchedTag).not.toBeNull();
    expect(recall.entries.length).toBe(3);

    const groupedAmogha = searchAllByDatabase(syntheticFangshan, [], '不空羂索', 50);
    const shortOnly = filterAndSortTheaterSearchHits({
      grouped: groupedAmogha,
      primaryTab: 'all',
      selectedDb: 'all',
      contentFilter: 'all',
      sortOrder: 'relevance',
      bookmarkedIds: new Set(),
      lengthFilter: 'short',
    });
    const longOnly = filterAndSortTheaterSearchHits({
      grouped: groupedAmogha,
      primaryTab: 'all',
      selectedDb: 'all',
      contentFilter: 'all',
      sortOrder: 'relevance',
      bookmarkedIds: new Set(),
      lengthFilter: 'long',
    });
    expect(shortOnly.map((h) => h.entry?.id)).toEqual(['db1-fangshan-amogha-2']);
    expect(longOnly.map((h) => h.entry?.id)).toEqual(['db1-fangshan-amogha-3']);

    const searchPopoverHtml = renderToStaticMarkup(
      React.createElement(TheaterSearchResultsView, {
        query: amoghaTag!.labelZh,
        allEntries: syntheticFangshan,
        canonCatalog: [],
        bookmarkedIds: new Set<string>(),
        onToggleBookmark: () => {},
        onQueryChange: () => {},
        onOpenEntryFullscreen: () => {},
        onOpenCanonScripture: () => {},
        onExitSearch: () => {},
        initialFilterPanelOpen: true,
      })
    );
    expect(searchPopoverHtml).toContain('th-search-filter-popover');
    expect(searchPopoverHtml).toContain('排序依据');
    expect(searchPopoverHtml).toContain('咒句篇幅');
    expect(searchPopoverHtml).toContain('搜索范围');
    expect(searchPopoverHtml).toContain('内容形式');
    expect(searchPopoverHtml).toContain('10句以下');
    expect(searchPopoverHtml).toContain('60句以上');
    expect(searchPopoverHtml).toContain('th-card-inline-tag is-clickable');
    expect(searchPopoverHtml).not.toContain('#消业灭罪');
  });

  it('supports expanding Level-1 categories next to 全部 to view and search all 36 categories on mobile and desktop', () => {
    // 1. Collapsed default state: renders #th-cat-expand-toggle right alongside #th-cat-all
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(TheaterDiscoveryHome, {
        basePlaylist: FIRST_SCREEN_CORPUS,
        allEntries: FIRST_SCREEN_CORPUS,
        classicIds: new Set([FIRST_SCREEN_CORPUS[0].id]),
        category: 'all',
        onCategoryChange: () => {},
        bookmarkedIds: new Set<string>(),
        onToggleBookmark: () => {},
        onOpenCardFullscreen: () => {},
      })
    );
    expect(collapsedHtml).toContain('id="theater-cat-bar"');
    expect(collapsedHtml).toContain('id="th-cat-all"');
    expect(collapsedHtml).toContain('id="th-cat-expand-toggle"');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain('class="th-cat-expand-label">展开<');
    expect(collapsedHtml).not.toContain('id="th-cat-search-input"');

    // 2. When a deep category (e.g. #36 吐鲁番残片) is selected, collapsed bar pins it right next to 全部
    const deepSelectedHtml = renderToStaticMarkup(
      React.createElement(TheaterDiscoveryHome, {
        basePlaylist: FIRST_SCREEN_CORPUS,
        allEntries: FIRST_SCREEN_CORPUS,
        classicIds: new Set([FIRST_SCREEN_CORPUS[0].id]),
        category: 'db29_turfan_silkroad',
        onCategoryChange: () => {},
        bookmarkedIds: new Set<string>(),
        onToggleBookmark: () => {},
        onOpenCardFullscreen: () => {},
      })
    );
    const idxAll = deepSelectedHtml.indexOf('id="th-cat-all"');
    const idxTurfan = deepSelectedHtml.indexOf('id="th-cat-db29_turfan_silkroad"');
    const idxHanSutra = deepSelectedHtml.indexOf('id="th-cat-kind_han_sutra"');
    expect(idxAll).toBeGreaterThan(-1);
    expect(idxTurfan).toBeGreaterThan(idxAll);
    expect(idxHanSutra).toBeGreaterThan(idxTurfan);

    // 3. Expanded state: shows multi-line grid/wrap with all 36 categories, quick search input, and 收起 button
    const expandedHtml = renderToStaticMarkup(
      React.createElement(TheaterDiscoveryHome, {
        basePlaylist: FIRST_SCREEN_CORPUS,
        allEntries: FIRST_SCREEN_CORPUS,
        classicIds: new Set([FIRST_SCREEN_CORPUS[0].id]),
        category: 'all',
        onCategoryChange: () => {},
        bookmarkedIds: new Set<string>(),
        onToggleBookmark: () => {},
        onOpenCardFullscreen: () => {},
        initialCatExpanded: true,
      })
    );
    expect(expandedHtml).toContain('class="th-cat-bar is-expanded"');
    expect(expandedHtml).toContain('class="th-cat-strip is-multiline"');
    expect(expandedHtml).toContain('id="th-cat-search-input"');
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('>全部分类<');
    expect(expandedHtml).toContain('>收起<');
    for (const cat of DISCOVERY_CATEGORIES) {
      expect(expandedHtml).toContain(`id="th-cat-${cat.id}"`);
      expect(expandedHtml).toContain(cat.labelZh);
    }

    // 4. Category quick-filter matches Chinese labels, DB metadata, and aliases
    expect(filterDiscoveryCategories(DISCOVERY_CATEGORIES, '').length).toBe(DISCOVERY_CATEGORIES.length);
    expect(filterDiscoveryCategories(DISCOVERY_CATEGORIES, '房山').some((c) => c.id === 'db1_fangshan')).toBe(true);
    expect(filterDiscoveryCategories(DISCOVERY_CATEGORIES, '哥廷根').some((c) => c.id === 'gretil_canon')).toBe(true);
    expect(filterDiscoveryCategories(DISCOVERY_CATEGORIES, '贝叶').map((c) => c.id)).toEqual(
      expect.arrayContaining(['kind_image_folio', 'db14_utokyo_skt', 'db7_cudl_hidas'])
    );
    expect(filterDiscoveryCategories(DISCOVERY_CATEGORIES, '__nonexistent_db__')).toEqual([]);

    // 5. CSS parity across First-Paint theater-home.css and Full-Runtime theater.css
    const homeCss = fs.readFileSync(path.resolve(__dirname, '../../src/styles/theater-home.css'), 'utf8');
    const fullCss = fs.readFileSync(path.resolve(__dirname, '../../src/styles/theater.css'), 'utf8');
    for (const css of [homeCss, fullCss]) {
      expect(css).toContain('.th-cat-bar.is-expanded');
      expect(css).toContain('.th-cat-strip.is-multiline');
      expect(css).toContain('.th-cat-expand-btn');
      expect(css).toContain('mask-image: none');
    }
  });
});
