import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  buildTheaterInterlinearPlan,
  type TheaterStageLayerFlags,
} from '../../src/core/theater/theaterInterlinear';
import {
  buildUnifiedGlyphLineModel,
  resolveUnifiedLayerHierarchy,
  shouldParenthesizePhoneticSub,
} from '../../src/core/theater/unifiedGlyphBlocks';
import { resolveTheaterVerseDisplay } from '../../src/core/theater/theaterFeed';
import { TheaterLiveFocalVerse } from '../../src/components/theater/TheaterLiveFocalVerse';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import {
  buildMultiColumnRecitationCard,
  buildRecitationStageWindow,
} from '../../src/core/recitation/recitationStageWindow';
import {
  createInitialMultiColumnRecitationState,
  getRequiredRecallLayers,
  multiColumnRecitationReducer,
} from '../../src/core/recitation/multiColumnRecitation';
import {
  RecitationBottomTileBankZone,
  RecitationDragGhost,
  RecitationFocalDropZones,
} from '../../src/components/recitation/MultiColumnRecitationZones';
import {
  DEFAULT_SCRIPT_CONFIG,
  loadTheaterParallelColumns,
} from '../../src/services/storage/storageService';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';

const IDLE_PLAYBACK: PlaybackState = {
  isPlaying: false,
  isLoadingAudio: false,
  currentVerseIndex: null,
  currentSyllableIndex: null,
  currentSyllableIast: null,
  currentSyllableModernZh: null,
  progress: 0,
  rate: 1,
  voice: 'male',
  mode: 'neural-vits-48k',
  omDroneActive: false,
  loopVerse: false,
  autoScroll: true,
  activeEngineLabel: '48kHz 神经梵音',
  onnxStatus: 'idle',
  autoplayBlocked: false,
};

describe('Unified Per-Syllable Display, Hover Meaning, Desktop Multi-Column Toggle & Composite Recitation', () => {
  const sampleEntry = FIRST_SCREEN_CORPUS[0];
  const sampleVerse = sampleEntry.verses[0];
  const sampleDisplay = resolveTheaterVerseDisplay(sampleVerse, false);

  it('resolves unified hierarchy: Siddhaṃ main, IAST top, Classical/Phonetic/Devanāgarī bottom, and Meaning on hover', () => {
    const hAll = resolveUnifiedLayerHierarchy(
      ['siddham', 'iast', 'classical', 'phonetic', 'devanagari', 'meaning'],
      true
    );
    expect(hAll.primaryLayer).toBe('siddham');
    expect(hAll.topLayer).toBe('iast');
    expect(hAll.bottomLayers).toEqual(['classical', 'phonetic', 'devanagari']);
    expect(hAll.meaningBelow).toBe(true);
    expect(hAll.meaningOnHover).toBe(true);
    expect(hAll.meaningAsPrimary).toBe(false);

    // Graceful primary fallback when Siddhaṃ is OFF
    const hNoSid = resolveUnifiedLayerHierarchy(['iast', 'classical', 'phonetic', 'meaning'], true);
    expect(hNoSid.primaryLayer).toBe('classical');
    expect(hNoSid.topLayer).toBe('iast');
    expect(hNoSid.bottomLayers).toEqual(['phonetic']);
    expect(hNoSid.meaningBelow).toBe(true);
    expect(hNoSid.meaningOnHover).toBe(true);
    expect(hNoSid.meaningAsPrimary).toBe(false);

    // Meaning as sole active layer renders inline
    const hMeaningOnly = resolveUnifiedLayerHierarchy(['meaning'], true);
    expect(hMeaningOnly.primaryLayer).toBe('meaning');
    expect(hMeaningOnly.topLayer).toBeNull();
    expect(hMeaningOnly.bottomLayers).toEqual([]);
    expect(hMeaningOnly.meaningBelow).toBe(false);
    expect(hMeaningOnly.meaningOnHover).toBe(false);
    expect(hMeaningOnly.meaningAsPrimary).toBe(true);
  });

  it('builds 1-to-1 per-syllable unified atoms with Siddhaṃ main, IAST top, and compact Classical/Phonetic below', () => {
    const layers: TheaterStageLayerFlags = {
      showSiddham: true,
      showIast: true,
      showClassicalZh: true,
      showModernPhoneticZh: true,
      showDevanagari: false,
      showMeaningZh: true,
    };
    const plan = buildTheaterInterlinearPlan(sampleVerse, sampleDisplay, layers);
    const model = buildUnifiedGlyphLineModel({
      verse: sampleVerse,
      display: sampleDisplay,
      plan,
      layers,
    });

    expect(model.hierarchy.primaryLayer).toBe('siddham');
    expect(model.hierarchy.topLayer).toBe('iast');
    expect(model.hierarchy.bottomLayers).toEqual(['classical', 'phonetic']);
    expect(model.atoms.length).toBeGreaterThanOrEqual(4);
    expect(model.atoms.every((a) => Boolean(a.textByLayer.siddham))).toBe(true);
    expect(model.atoms.every((a) => Boolean(a.textByLayer.iast))).toBe(true);
    expect(model.atoms.some((a) => Boolean(a.textByLayer.classical))).toBe(true);
    expect(model.atoms.some((a) => Boolean(a.textByLayer.phonetic))).toBe(true);
  });

  it('shows Chinese meaning directly beneath each word on playback stage without requiring hover when showMeaningZh is ON alongside scripts', () => {
    const layersWithMeaning: TheaterStageLayerFlags = {
      showSiddham: true,
      showIast: true,
      showClassicalZh: true,
      showModernPhoneticZh: false,
      showDevanagari: false,
      showMeaningZh: true,
    };

    // Idle (not hovered): aligned per-word meaning pills are ALWAYS visible directly beneath words
    const idleHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: sampleVerse,
        display: sampleDisplay,
        layers: layersWithMeaning,
        isPlaying: false,
        layoutMode: 'stacked',
      })
    );
    expect(idleHtml).toContain('data-unified-mode="true"');
    expect(idleHtml).toContain('data-inline-meaning-below="true"');
    expect(idleHtml).toContain('data-siddham-iast-ruby="true"');
    expect(idleHtml).toContain('data-unified-sub-row="true"');
    expect(idleHtml).toContain('is-unified-sub is-classical');
    expect(idleHtml).toContain('theater-unified-word-group');
    expect(idleHtml).toContain('theater-unified-word-meaning');
    expect(idleHtml).toContain('data-inline-meaning="true"');
    expect(idleHtml).not.toContain('theater-focal-meaning is-verse-footnote');

    // Hovered syllable: floating callout ALSO enriches with full dictionary gloss
    const hoveredHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: sampleVerse,
        display: sampleDisplay,
        layers: layersWithMeaning,
        isPlaying: false,
        layoutMode: 'stacked',
        overrideHoveredRange: { firstSylIndex: 1, lastSylIndex: 1 },
      })
    );
    expect(hoveredHtml).toContain('class="theater-syl-callout"');
    expect(hoveredHtml).toContain('data-meaning-hover="true"');
    expect(hoveredHtml).toContain('theater-callout-meaning-text');

    // Sole meaning layer: renders inline so stage is never blank
    const meaningOnlyHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: sampleVerse,
        display: sampleDisplay,
        layers: {
          showSiddham: false,
          showIast: false,
          showClassicalZh: false,
          showModernPhoneticZh: false,
          showDevanagari: false,
          showMeaningZh: true,
        },
        isPlaying: false,
        layoutMode: 'stacked',
      })
    );
    expect(meaningOnlyHtml).toContain('is-primary-meaning');
    expect(meaningOnlyHtml).not.toContain('data-inline-meaning-below="true"');
  });

  it('defaults both desktop and mobile to unified multi-line display and exposes an explicit desktop multi-column switch (OFF by default)', () => {
    expect(loadTheaterParallelColumns()).toBe(false);

    const dbCounts = {
      db1_fangshan: FIRST_SCREEN_CORPUS.length,
      db2_taisho_original: 0,
      db3_mantra_pedia: 0,
      db4_sutra_fulltext: 0,
      db5_cbeta_catalog: 0,
    };

    const baseProps = {
      activeEntry: sampleEntry,
      allEntries: FIRST_SCREEN_CORPUS,
      canonCatalog: [],
      dbCounts,
      activeDatabaseId: 'db1_fangshan' as const,
      onSelectDatabaseId: () => {},
      onSelectEntry: () => {},
      bookmarkedIds: new Set<string>(),
      onToggleBookmark: () => {},
      scriptConfig: DEFAULT_SCRIPT_CONFIG,
      onScriptConfigChange: () => {},
      playbackState: IDLE_PLAYBACK,
      onStopPlayback: () => {},
      onPlaySingleSyllable: () => {},
      onRequestShare: () => {},
      onSelectSearchSuggestion: () => {},
      onSubmitFullSearch: () => {},
      onSwitchToScriptorium: () => {},
      onAskBuddhistAiFull: () => {},
      theme: 'dark' as const,
      onToggleTheme: () => {},
      initialViewMode: 'fullscreen' as const,
    };

    const defaultHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, baseProps)
    );
    expect(defaultHtml).toContain('data-stage-layout="stacked"');
    expect(defaultHtml).toContain('id="theater-parallel-toggle-btn"');
    expect(defaultHtml).toContain('aria-checked="false"');
    expect(defaultHtml).toContain('多列');
    expect(defaultHtml).toContain('data-unified-mode="true"');
    expect(defaultHtml).not.toContain('theater-parallel-header-shell');
    expect(defaultHtml).not.toContain('theater-parallel-top-switch');

    // Verify switch lives inside #theater-layer-switches-rail, NOT inside .theater-fs-top-right
    const topRightIdx = defaultHtml.indexOf('class="theater-fs-top-right"');
    const layerRailIdx = defaultHtml.indexOf('id="theater-layer-switches-rail"');
    const parallelBtnIdx = defaultHtml.indexOf('id="theater-parallel-toggle-btn"');
    expect(topRightIdx).toBeGreaterThan(-1);
    expect(layerRailIdx).toBeGreaterThan(topRightIdx);
    expect(parallelBtnIdx).toBeGreaterThan(layerRailIdx);

    // Parallel multi-column mode still renders cleanly when explicitly enabled, keeping the toggle inside the layer bar
    const parallelHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        overrideStageLayoutMode: 'parallel',
      })
    );
    expect(parallelHtml).toContain('data-stage-layout="parallel"');
    expect(parallelHtml).toContain('theater-parallel-header-shell');
    const parallelRailIdx = parallelHtml.indexOf('id="theater-layer-switches-rail"');
    const parallelTrayIdx = parallelHtml.indexOf('class="theater-parallel-off-tray"');
    const parallelOnBtnIdx = parallelHtml.indexOf('id="theater-parallel-toggle-btn"');
    expect(parallelRailIdx).toBeGreaterThan(-1);
    expect(parallelTrayIdx).toBeGreaterThan(parallelRailIdx);
    expect(parallelOnBtnIdx).toBeGreaterThan(parallelTrayIdx);
    expect(parallelHtml).toMatch(/id="theater-parallel-toggle-btn"[^>]*aria-checked="true"/);
  });

  it('unifies recitation slots, scrambled candidate tiles, and floating drag ghost into ONE composite per-syllable unit', () => {
    const stageWindow = buildRecitationStageWindow({
      verses: sampleEntry.verses,
      focusVerseIdx: 0,
      focusSegmentIdx: 0,
      layers: {
        siddham: true,
        iast: true,
        classical: true,
        phonetic: true,
        devanagari: false,
        meaning: false,
      },
      unitsPerLine: 6,
      useOriginalVerses: false,
    });
    const seg = stageWindow.focalItem!.segment;
    const activeLayers = ['siddham', 'iast', 'classical', 'phonetic'] as const;
    const card = buildMultiColumnRecitationCard(seg, activeLayers, 0, {
      layoutMode: 'unified',
    });

    expect(card.layoutMode).toBe('unified');
    expect(card.unifiedPrimaryLayer).toBe('siddham');
    expect(card.unifiedTiles && card.unifiedTiles.length).toBeGreaterThanOrEqual(4);
    expect(card.unifiedExpectedTokens?.length).toBe(card.unifiedTiles?.length);
    expect(getRequiredRecallLayers(card)).toEqual(['unified']);

    // Every composite tile combines Siddhaṃ main + top IAST + bottom classical/phonetic
    const firstTileSpec = card.unifiedTiles![0];
    expect(firstTileSpec.primaryLayer).toBe('siddham');
    expect(firstTileSpec.primaryText.length).toBeGreaterThan(0);
    expect(firstTileSpec.topIast).toBeTruthy();
    expect(firstTileSpec.bottomLayers.map((b) => b.layerId)).toEqual(['classical', 'phonetic']);

    // Enter recalling phase
    let state = createInitialMultiColumnRecitationState(3);
    state = multiColumnRecitationReducer(state, { type: 'START_OR_RESUME' });
    state = multiColumnRecitationReducer(state, {
      type: 'TICK',
      deltaMs: 3100,
      card,
      rng: () => 0.25,
    });

    expect(state.phase).toBe('recalling');
    expect(Object.keys(state.columns)).toEqual(['unified']);
    const unifiedCol = state.columns.unified!;
    expect(unifiedCol.slots.length).toBe(card.unifiedExpectedTokens!.length);
    expect(unifiedCol.bankTiles.length).toBe(card.unifiedExpectedTokens!.length);

    // Render unified drop slots & unified candidate tile bank
    const noop = () => {};
    const slotsHtml = renderToStaticMarkup(
      React.createElement(RecitationFocalDropZones, {
        theme: 'dark',
        isParallelDesktop: false,
        expandedColumns: [],
        activeLayers: [...activeLayers],
        card,
        session: state,
        dragVisual: null,
        registerSlotEl: noop,
        startTilePointerDrag: noop,
        dispatch: noop,
      })
    );
    expect(slotsHtml).toContain('data-recite-unified="true"');
    expect(slotsHtml).toContain('id="recite-slot-unified-0"');
    expect(slotsHtml).not.toContain('recite-mc-stacked-slot-row');

    const bankHtml = renderToStaticMarkup(
      React.createElement(RecitationBottomTileBankZone, {
        theme: 'dark',
        isParallelDesktop: false,
        expandedColumns: [],
        activeLayers: [...activeLayers],
        card,
        session: state,
        dragVisual: null,
        startTilePointerDrag: noop,
        dispatch: noop,
      })
    );
    expect(bankHtml).toContain('data-recite-unified="true"');
    expect(bankHtml).toContain('data-bank-layer="unified"');
    expect(bankHtml).toContain('recite-unified-tile-face');
    expect(bankHtml).toContain('recite-unified-top-iast');
    expect(bankHtml).toContain('recite-unified-main');
    expect(bankHtml).toContain('recite-unified-bottom-stack');
    expect(bankHtml).not.toContain('recite-mc-stacked-bank-row');

    // Drag ghost carries ALL enabled layers together as a single unified tile!
    const dragTile = unifiedCol.bankTiles[0];
    const ghostHtml = renderToStaticMarkup(
      React.createElement(RecitationDragGhost, {
        theme: 'dark',
        card,
        dragVisual: {
          layerId: 'unified',
          tile: dragTile,
          source: { kind: 'bank' },
          startX: 100,
          startY: 500,
          currentX: 140,
          currentY: 260,
          hasMoved: true,
          hoverSlotIndex: 0,
        },
      })
    );
    expect(ghostHtml).toContain('data-recite-unified-ghost="true"');
    expect(ghostHtml).toContain('recite-unified-tile-face');
    expect(ghostHtml).toContain('recite-unified-top-iast');
    expect(ghostHtml).toContain('recite-unified-bottom-stack');

    // Placing tile #0 preserves progress even when user toggles a script layer mid-recall
    const tileForSlot0 = unifiedCol.bankTiles.find((t) => t.originIndex === 0)!;
    state = multiColumnRecitationReducer(state, {
      type: 'PLACE_TILE_IN_SLOT',
      layerId: 'unified',
      tileId: tileForSlot0.tileId,
      slotIndex: 0,
      card,
    });
    expect(state.columns.unified!.slots[0]?.tileId).toBe(tileForSlot0.tileId);

    // Toggle Phonetic OFF mid-recall -> placed slot 0 stays intact!
    const updatedCard = buildMultiColumnRecitationCard(
      seg,
      ['siddham', 'iast', 'classical'],
      0,
      { layoutMode: 'unified' }
    );
    state = multiColumnRecitationReducer(state, {
      type: 'SYNC_ACTIVE_LAYERS',
      card: updatedCard,
    });
    expect(state.columns.unified!.slots[0]?.tileId).toBe(tileForSlot0.tileId);

    // Place all remaining tiles in correct slots -> completes immediately as `'correct'`
    for (let i = 1; i < updatedCard.unifiedExpectedTokens!.length; i++) {
      const t = state.columns.unified!.bankTiles.find((bt) => bt.originIndex === i)!;
      state = multiColumnRecitationReducer(state, {
        type: 'PLACE_TILE_IN_SLOT',
        layerId: 'unified',
        tileId: t.tileId,
        slotIndex: i,
        card: updatedCard,
      });
    }
    expect(state.phase).toBe('correct');
    expect(state.columns.unified!.isCorrect).toBe(true);
  });

  it('renders unified per-syllable chanting atoms with cohesive done/current/pending states', () => {
    const chantingHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: sampleVerse,
        display: sampleDisplay,
        layers: {
          showSiddham: true,
          showIast: true,
          showClassicalZh: true,
          showModernPhoneticZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: false,
        layoutMode: 'stacked',
        chantingProgress: {
          enabled: true,
          activeSylIndex: 2,
          activeSylFraction: 0.65,
          charProgress: 0.5,
          colorTheme: 'vermilion-indigo',
        },
      })
    );

    expect(chantingHtml).toContain('data-unified-mode="true"');
    expect(chantingHtml).toContain('data-chanting-follow="true"');
    expect(chantingHtml).toContain('data-chant-atom-state="done"');
    expect(chantingHtml).toContain('data-chant-atom-state="current"');
    expect(chantingHtml).toContain('data-chant-atom-state="pending"');
    expect(chantingHtml).toContain('is-chant-atom-current');
    expect(chantingHtml).toContain('data-phonetic-parens="true"');
  });

  it('wraps modern phonetic reference in parentheses ONLY when classical Chinese coexists (Theater, Chanting, Ghost & Recitation)', () => {
    // Helper truth table
    expect(
      shouldParenthesizePhoneticSub({
        primaryLayer: 'siddham',
        bottomLayers: ['classical', 'phonetic'],
      })
    ).toBe(true);
    expect(
      shouldParenthesizePhoneticSub({
        primaryLayer: 'classical',
        bottomLayers: ['phonetic'],
      })
    ).toBe(true);
    expect(
      shouldParenthesizePhoneticSub({
        primaryLayer: 'siddham',
        bottomLayers: ['phonetic'],
      })
    ).toBe(false);
    expect(
      shouldParenthesizePhoneticSub({
        primaryLayer: 'siddham',
        bottomLayers: ['phonetic', 'devanagari'],
      })
    ).toBe(false);

    // Theater focal: Classical + Phonetic ON -> parenthesized phonetic, NO middot between them
    const bothHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: sampleVerse,
        display: sampleDisplay,
        layers: {
          showSiddham: true,
          showIast: true,
          showClassicalZh: true,
          showModernPhoneticZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: false,
        layoutMode: 'stacked',
      })
    );
    expect(bothHtml).toContain('data-phonetic-parens="true"');
    expect(bothHtml).toContain('theater-unified-sub-paren is-open');
    expect(bothHtml).toContain('theater-unified-sub-paren is-close');
    expect(bothHtml).not.toContain('theater-unified-sub-sep');

    // Theater focal: Classical + Phonetic + Devanāgarī ON -> phonetic parenthesized AND dot before Devanāgarī
    const allThreeHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: sampleVerse,
        display: sampleDisplay,
        layers: {
          showSiddham: true,
          showIast: true,
          showClassicalZh: true,
          showModernPhoneticZh: true,
          showDevanagari: true,
          showMeaningZh: false,
        },
        isPlaying: false,
        layoutMode: 'stacked',
      })
    );
    expect(allThreeHtml).toContain('data-phonetic-parens="true"');
    expect(allThreeHtml).toContain('theater-unified-sub-sep');

    // Theater focal: Classical OFF, Phonetic ON -> NO parentheses
    const phoneticOnlyHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: sampleVerse,
        display: sampleDisplay,
        layers: {
          showSiddham: true,
          showIast: true,
          showClassicalZh: false,
          showModernPhoneticZh: true,
          showDevanagari: false,
          showMeaningZh: false,
        },
        isPlaying: false,
        layoutMode: 'stacked',
      })
    );
    expect(phoneticOnlyHtml).toContain('is-unified-sub is-phonetic');
    expect(phoneticOnlyHtml).not.toContain('data-phonetic-parens="true"');
    expect(phoneticOnlyHtml).not.toContain('theater-unified-sub-paren');

    // Recitation composite tiles: Classical + Phonetic ON -> parens without middot; Classical OFF -> no parens
    const stageWindow = buildRecitationStageWindow({
      verses: sampleEntry.verses,
      focusVerseIdx: 0,
      focusSegmentIdx: 0,
      layers: {
        siddham: true,
        iast: true,
        classical: true,
        phonetic: true,
        devanagari: false,
        meaning: false,
      },
      unitsPerLine: 6,
      useOriginalVerses: false,
    });
    const seg = stageWindow.focalItem!.segment;
    const noop = () => {};

    const cardBoth = buildMultiColumnRecitationCard(
      seg,
      ['siddham', 'iast', 'classical', 'phonetic'],
      0,
      { layoutMode: 'unified' }
    );
    let stateBoth = createInitialMultiColumnRecitationState(3);
    stateBoth = multiColumnRecitationReducer(stateBoth, { type: 'START_OR_RESUME' });
    stateBoth = multiColumnRecitationReducer(stateBoth, {
      type: 'TICK',
      deltaMs: 3100,
      card: cardBoth,
      rng: () => 0.25,
    });
    const bankBothHtml = renderToStaticMarkup(
      React.createElement(RecitationBottomTileBankZone, {
        theme: 'dark',
        isParallelDesktop: false,
        expandedColumns: [],
        activeLayers: ['siddham', 'iast', 'classical', 'phonetic'],
        card: cardBoth,
        session: stateBoth,
        dragVisual: null,
        startTilePointerDrag: noop,
        dispatch: noop,
      })
    );
    expect(bankBothHtml).toContain('data-phonetic-parens="true"');
    expect(bankBothHtml).toContain('recite-unified-sub-paren is-open');
    expect(bankBothHtml).toContain('recite-unified-sub-paren is-close');
    expect(bankBothHtml).not.toContain('recite-unified-sub-sep');

    const cardPhoneticOnly = buildMultiColumnRecitationCard(
      seg,
      ['siddham', 'iast', 'phonetic'],
      0,
      { layoutMode: 'unified' }
    );
    let statePhoneticOnly = createInitialMultiColumnRecitationState(3);
    statePhoneticOnly = multiColumnRecitationReducer(statePhoneticOnly, {
      type: 'START_OR_RESUME',
    });
    statePhoneticOnly = multiColumnRecitationReducer(statePhoneticOnly, {
      type: 'TICK',
      deltaMs: 3100,
      card: cardPhoneticOnly,
      rng: () => 0.25,
    });
    const bankPhoneticOnlyHtml = renderToStaticMarkup(
      React.createElement(RecitationBottomTileBankZone, {
        theme: 'dark',
        isParallelDesktop: false,
        expandedColumns: [],
        activeLayers: ['siddham', 'iast', 'phonetic'],
        card: cardPhoneticOnly,
        session: statePhoneticOnly,
        dragVisual: null,
        startTilePointerDrag: noop,
        dispatch: noop,
      })
    );
    expect(bankPhoneticOnlyHtml).toContain('is-sub-phonetic');
    expect(bankPhoneticOnlyHtml).not.toContain('data-phonetic-parens="true"');
    expect(bankPhoneticOnlyHtml).not.toContain('recite-unified-sub-paren');
  });

  it('renders pure Classical Chinese scriptures (e.g. Diamond Sutra) in 1 intact unit with Sanskrit-scale unified focal typography, level ruby bases, and 1:1 unified ghost lines', () => {
    const diamondVerse = {
      verseIndex: 1,
      iast: '',
      classicalTranslitZh: '爾時，世尊食時，著衣持鉢，',
      modernPhoneticZh: '',
      meaningZh: '',
      syllables: [],
    };
    const diamondDisplay = resolveTheaterVerseDisplay(diamondVerse, false);
    const hanLayers: TheaterStageLayerFlags = {
      showSiddham: false,
      showIast: false,
      showClassicalZh: true,
      showModernPhoneticZh: false,
      showDevanagari: false,
      showMeaningZh: false,
    };

    // 1. Interlinear plan MUST NOT chop single-layer Classical Chinese mid-word ("食 | 時")
    const plan = buildTheaterInterlinearPlan(diamondVerse, diamondDisplay, hanLayers);
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0].plainClassical).toBe('爾時，世尊食時，著衣持鉢，');

    // 2. Focal verse renders with unified Classical Chinese styling + baseline-locked .theater-han-base + Buddhist ruby on 著
    const focalHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse: diamondVerse,
        display: diamondDisplay,
        layers: hanLayers,
        isPlaying: false,
        layoutMode: 'stacked',
        showRainbowLineGuide: true,
        hanRubyMode: 'overrides',
      })
    );
    expect(focalHtml).toContain('data-unified-mode="true"');
    expect(focalHtml).toContain('data-han-unified="true"');
    expect(focalHtml).toContain('is-han-unified-focal');
    expect(focalHtml).toContain('is-han-unified-cell');
    expect(focalHtml).toContain('theater-han-base');
    expect(focalHtml).toContain('theater-han-ruby');
    expect(focalHtml).toContain('<rt>zhuó</rt>');

    // 3. Fullscreen Classical Chinese sutra renders 1:1 unified ghost lines (prev & next) matching focal scale
    const diamondEntry = {
      ...FIRST_SCREEN_CORPUS[0],
      id: 'canon-scripture-T08n0235',
      titleZh: '金剛般若波羅蜜經',
      taishoNo: 'T08n0235',
      verses: [
        {
          verseIndex: 0,
          iast: '',
          classicalTranslitZh: '與大比丘眾千二百五十人俱。',
          modernPhoneticZh: '',
          meaningZh: '',
          syllables: [],
        },
        diamondVerse,
        {
          verseIndex: 2,
          iast: '',
          classicalTranslitZh: '入舍衛大城乞食。',
          modernPhoneticZh: '',
          meaningZh: '',
          syllables: [],
        },
      ],
    };
    const stageHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: diamondEntry,
        allEntries: [diamondEntry],
        canonCatalog: [],
        dbCounts: { cbeta_canon: 1 },
        activeDatabaseId: 'cbeta_canon',
        onSelectDatabaseId: () => {},
        onSelectEntry: () => {},
        bookmarkedIds: new Set<string>(),
        onToggleBookmark: () => {},
        scriptConfig: DEFAULT_SCRIPT_CONFIG,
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
        initialViewMode: 'fullscreen',
      })
    );
    expect(stageHtml).toContain('data-han-unified="true"');
    expect(stageHtml).toContain('data-han-unified-ghost="true"');
    expect(stageHtml).toContain('is-han-unified-ghost');
  });
});

