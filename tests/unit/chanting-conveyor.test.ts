import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import { buildChantingLineTarget } from '../../src/core/chanting/chantingAlignmentEngine';
import {
  buildChantedHistoryStrip,
  buildConveyorRowModel,
  computeActiveChantIndices,
  pickPrimaryHistoryLayer,
  resolveNextConveyorAnchor,
} from '../../src/core/chanting/chantingConveyorModel';
import {
  buildSemanticTheaterVerseSegments,
  type TheaterStageLayerFlags,
} from '../../src/core/theater/theaterInterlinear';
import { resolveTheaterVerseDisplay } from '../../src/core/theater/theaterFeed';
import { ChantingConveyorStage } from '../../src/components/chanting/ChantingConveyorStage';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import { DEFAULT_SCRIPT_CONFIG } from '../../src/services/storage/storageService';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';

const ALL_LAYERS: TheaterStageLayerFlags = {
  showSiddham: true,
  showModernPhoneticZh: true,
  showIast: true,
  showClassicalZh: true,
  showDevanagari: false,
  showMeaningZh: false,
};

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

function makeFourLineEntry(): DharaniEntry {
  const base = FIRST_SCREEN_CORPUS[0];
  return {
    ...base,
    id: 'test-conveyor-entry',
    titleZh: '流水线双行循环念诵测试咒',
    verses: [
      {
        ...base.verses[0],
        id: 'cv-v1',
        index: 1,
        iast: 'samyaksambuddha',
        modernPhoneticZh: '萨姆呀克桑布达',
        classicalTranslitZh: '三藐三没驮',
        siddhamOriginal: '',
        devanagariOriginal: '',
      },
      {
        ...base.verses[0],
        id: 'cv-v2',
        index: 2,
        iast: 'namaḥ saptānāṃ',
        modernPhoneticZh: '拿玛₍赫₎ 萨₍普₎达南',
        classicalTranslitZh: '曩莫飒哆南',
        siddhamOriginal: '',
        devanagariOriginal: '',
      },
      {
        ...base.verses[0],
        id: 'cv-v3',
        index: 3,
        iast: 'gate gate pāragate',
        modernPhoneticZh: '嘎叠 · 嘎叠 · 巴啦嘎叠',
        classicalTranslitZh: '揭谛揭谛波罗揭谛',
        siddhamOriginal: '',
        devanagariOriginal: '',
      },
      {
        ...base.verses[0],
        id: 'cv-v4',
        index: 4,
        iast: 'bodhi svāhā',
        modernPhoneticZh: '波提 斯哇哈',
        classicalTranslitZh: '菩提萨婆诃',
        siddhamOriginal: '',
        devanagariOriginal: '',
      },
    ],
  };
}

describe('Chanting Conveyor Belt (流水线双行循环念诵)', () => {
  it('cycles Row 0 <-> Row 1 endlessly with zero remounting and remembers prior refilled count on handoff', () => {
    // Start at S0: Row 0 active (S0), Row 1 waiting (S1), Row 0 refilling from S2
    const a0 = resolveNextConveyorAnchor(null, {
      activeSegKey: 'S0',
      waitingSegKey: 'S1',
      refillSegKey: 'S2',
      prevActivePastCount: 0,
    });
    expect(a0.activeRowIndex).toBe(0);
    expect(a0.waitingSegKey).toBe('S1');
    expect(a0.refillSegKey).toBe('S2');

    // Finish S0 (4 leading units of S2 already filled Row 0) -> advance to S1 (Row 1 becomes active!)
    const a1 = resolveNextConveyorAnchor(a0, {
      activeSegKey: 'S1',
      waitingSegKey: 'S2',
      refillSegKey: 'S3',
      prevActivePastCount: 4,
    });
    expect(a1.activeRowIndex).toBe(1);
    expect(a1.justCompletedRowIndex).toBe(0);
    expect(a1.justCompletedSegKey).toBe('S2');
    expect(a1.justCompletedPriorRefillCount).toBe(4);

    // Finish S1 (both rows chanted!) -> advance to S2 -> Row 0 becomes active AGAIN at exact original position!
    const a2 = resolveNextConveyorAnchor(a1, {
      activeSegKey: 'S2',
      waitingSegKey: 'S3',
      refillSegKey: 'S4',
      prevActivePastCount: 5,
    });
    expect(a2.activeRowIndex).toBe(0);
    expect(a2.justCompletedRowIndex).toBe(1);
    expect(a2.justCompletedSegKey).toBe('S3');
    expect(a2.justCompletedPriorRefillCount).toBe(5);

    // Rapid 2-line lookahead jump S2 -> S4 stays in Row 0 where S4 was already refilling!
    const aJump2 = resolveNextConveyorAnchor(a2, {
      activeSegKey: 'S4',
      waitingSegKey: 'S5',
      refillSegKey: 'S6',
      prevActivePastCount: 2,
    });
    expect(aJump2.activeRowIndex).toBe(0);

    // Arbitrary manual seek to S20 resets cleanly to Row 0
    const aSeek = resolveNextConveyorAnchor(aJump2, {
      activeSegKey: 'S20',
      waitingSegKey: 'S21',
      refillSegKey: 'S22',
      prevActivePastCount: 1,
    });
    expect(aSeek.activeRowIndex).toBe(0);
    expect(aSeek.justCompletedRowIndex).toBeNull();
  });

  it('replaces already-chanted slots with upcoming unshown units (S_{k+2}) gliding from the side, moves chanted units to top strip, and completes tail from the right on handoff', () => {
    const entry = makeFourLineEntry();
    const segs = entry.verses.map(
      (v, idx) =>
        buildSemanticTheaterVerseSegments({
          verse: v,
          verseIdx: idx,
          display: resolveTheaterVerseDisplay(v, false),
          layers: ALL_LAYERS,
        })[0]
    );
    const targets = segs.map((s) => buildChantingLineTarget(s));
    const [t0, t1, t2, t3] = targets;

    // 1. Mid-line on S0 (completedCount = 3 of 5): units 0 & 1 are ALREADY CHANTED -> replaced by S2[0], S2[1]!
    const indices = computeActiveChantIndices({
      totalUnits: t0.units.length,
      completedCount: 3,
      lineCompleteFlash: false,
    });
    expect(indices).toEqual({ pastCount: 2, currentOrdinal: 2 });

    const activeRow = buildConveyorRowModel({
      role: 'active',
      primaryTarget: t0,
      refillTarget: t2,
      completedCount: 3,
      lineCompleteFlash: false,
    });

    expect(activeRow.refilledCount).toBe(2);
    expect(activeRow.seamBeforeSlotIndex).toBe(2);
    expect(activeRow.slots[0].kind).toBe('incoming-refill');
    expect(activeRow.slots[0].unit?.iastRaw).toBe(t2.units[0].iastRaw);
    expect(activeRow.slots[0].departedUnit?.iastRaw).toBe(t0.units[0].iastRaw);
    expect(activeRow.slots[0].entryDirection).toBe('left');
    expect(activeRow.slots[0].slotKey).toBe(`${t2.segmentKey}#u0`);

    expect(activeRow.slots[1].kind).toBe('incoming-refill');
    expect(activeRow.slots[1].unit?.iastRaw).toBe(t2.units[1].iastRaw);
    expect(activeRow.slots[1].departedUnit?.iastRaw).toBe(t0.units[1].iastRaw);

    expect(activeRow.slots[2].kind).toBe('current');
    expect(activeRow.slots[2].unit?.iastRaw).toBe(t0.units[2].iastRaw);

    expect(activeRow.slots[3].kind).toBe('pending');
    expect(activeRow.slots[4].kind).toBe('pending');

    // 2. Top compact "已念" strip contains exactly S0[0] and S0[1]
    const history = buildChantedHistoryStrip({
      prevTarget: null,
      activeTarget: t0,
      completedCount: 3,
      lineCompleteFlash: false,
    });
    expect(history.map((h) => h.unit.iastRaw)).toEqual([
      t0.units[0].iastRaw,
      t0.units[1].iastRaw,
    ]);

    // 3. After S0 completes and S1 becomes active, Row 0 now waits with complete S2:
    //    leading 4 units keep exact same slotKeys (entryDirection='none'), remaining tail units glide in from right!
    const waitingAfterHandoff = buildConveyorRowModel({
      role: 'waiting',
      primaryTarget: t2,
      priorRefilledCount: 4,
    });
    expect(waitingAfterHandoff.slots[0].slotKey).toBe(`${t2.segmentKey}#u0`);
    expect(waitingAfterHandoff.slots[0].entryDirection).toBe('none');
    expect(waitingAfterHandoff.slots[3].entryDirection).toBe('none');
    expect(waitingAfterHandoff.slots[4].entryDirection).toBe('right');
    expect(waitingAfterHandoff.slots[4].entryDelayMs).toBe(0);
    if (waitingAfterHandoff.slots.length > 5) {
      expect(waitingAfterHandoff.slots[5].entryDirection).toBe('right');
      expect(waitingAfterHandoff.slots[5].entryDelayMs).toBeGreaterThan(0);
    }

    // 4. When refill line is shorter than active line (e.g. t3 has fewer units than t2), extra slots vacate cleanly
    const activeWithShortRefill = buildConveyorRowModel({
      role: 'active',
      primaryTarget: t2,
      refillTarget: t3,
      completedCount: t2.units.length,
      lineCompleteFlash: true,
    });
    expect(activeWithShortRefill.refilledCount).toBe(t3.units.length);
    const vacatedCount = activeWithShortRefill.slots.filter((s) => s.kind === 'vacated').length;
    expect(vacatedCount).toBe(t2.units.length - t3.units.length);

    expect(pickPrimaryHistoryLayer(['siddham', 'phonetic', 'classical'], t1)).toBe('phonetic');
  });

  it('renders compact top chanted history strip, upward departing ghosts, side-entering refill tokens, and cyclic rows in both parallel and stacked modes', () => {
    const entry = makeFourLineEntry();
    const segs = entry.verses.map(
      (v, idx) =>
        buildSemanticTheaterVerseSegments({
          verse: v,
          verseIdx: idx,
          display: resolveTheaterVerseDisplay(v, false),
          layers: ALL_LAYERS,
        })[0]
    );
    const [t0, t1, t2] = segs.map((s) => buildChantingLineTarget(s));

    // Parallel desktop SSR
    const parallelHtml = renderToStaticMarkup(
      React.createElement(ChantingConveyorStage, {
        layoutMode: 'parallel',
        layers: ALL_LAYERS,
        colorTheme: 'vermilion-indigo',
        activeRowIndex: 0,
        activeTarget: t0,
        activeSegment: segs[0],
        waitingTarget: t1,
        waitingSegment: segs[1],
        refillTarget: t2,
        refillSegment: segs[2],
        prevTarget: null,
        completedCount: 3,
        lineCompleteFlash: false,
        activeSyllableFill: 0.72,
        priorRefilledCountOnWaiting: 0,
        onSelectActiveUnit: () => {},
        onSeekSegment: () => {},
      })
    );

    expect(parallelHtml).toContain('id="chant-conveyor-stage"');
    expect(parallelHtml).toContain('id="chant-completed-history-strip"');
    expect(parallelHtml).toContain('data-history-count="2"');
    expect(parallelHtml).toContain('chant-history-tok');
    expect(parallelHtml).toContain('chant-conveyor-departing');
    expect(parallelHtml).toContain('chant-conveyor-incoming');
    expect(parallelHtml).toContain('is-entering-from-left');
    expect(parallelHtml).toContain('chant-conveyor-seam');
    expect(parallelHtml).toContain('data-conveyor-row="0"');
    expect(parallelHtml).toContain('data-conveyor-row="1"');
    expect(parallelHtml).toContain('is-chant-done');
    expect(parallelHtml).toContain('is-chant-current');
    expect(parallelHtml).toContain('is-chant-pending');
    // Refill glyphs from Line 3 ("揭谛" / "嘎叠") are already loaded into Row 0's vacated slots!
    expect(parallelHtml).toContain('揭');
    expect(parallelHtml).toContain('谛');

    // Stacked mobile SSR with Row 1 active (after finishing Row 0!)
    const stackedRow1Html = renderToStaticMarkup(
      React.createElement(ChantingConveyorStage, {
        layoutMode: 'stacked',
        layers: ALL_LAYERS,
        colorTheme: 'jade-slate',
        activeRowIndex: 1,
        activeTarget: t1,
        activeSegment: segs[1],
        waitingTarget: t2,
        waitingSegment: segs[2],
        refillTarget: null,
        refillSegment: null,
        prevTarget: t0,
        completedCount: 2,
        lineCompleteFlash: false,
        activeSyllableFill: 0.5,
        priorRefilledCountOnWaiting: 4,
        onSelectActiveUnit: () => {},
        onSeekSegment: () => {},
      })
    );

    expect(stackedRow1Html).toContain('data-active-row="1"');
    expect(stackedRow1Html).toContain('is-stacked-history');
    expect(stackedRow1Html).toContain('is-entering-from-right');

    // Full DouyinMantraTheater integration in chanting mode
    const theaterHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: entry,
        allEntries: [entry],
        canonCatalog: [],
        dbCounts: new Map(),
        activeDatabaseId: 'db1_fangshan',
        onSelectDatabaseId: () => {},
        onSelectEntry: () => {},
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        scriptConfig: DEFAULT_SCRIPT_CONFIG,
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
        overrideStageLayoutMode: 'parallel',
        initialChantingMode: true,
        initialChantingCompletedCount: 3,
        initialChantingColorTheme: 'vermilion-indigo',
        initialStageLayers: ALL_LAYERS,
      })
    );

    expect(theaterHtml).toContain('id="chant-conveyor-stage"');
    expect(theaterHtml).toContain('id="chant-completed-history-strip"');
    expect(theaterHtml).toContain('is-chant-conveyor');
    expect(theaterHtml).toContain('chant-conveyor-incoming');
  });
});
