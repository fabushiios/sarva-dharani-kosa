import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import {
  resolveNextPingPongAnchor,
  resolvePingPongRows,
  type ChantingPingPongAnchor,
} from '../../src/core/chanting/chantingPingPongSlots';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import { DEFAULT_SCRIPT_CONFIG } from '../../src/services/storage/storageService';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';
import type { TheaterStageLayerFlags } from '../../src/core/theater/theaterInterlinear';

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

function makeFiveLineEntry(): DharaniEntry {
  const base = FIRST_SCREEN_CORPUS[0];
  const pairs: Array<[string, string, string]> = [
    ['namo ratna trayāya', '拿摩 啦₍特₎拿 ₍特₎啦呀呀', '南无喝啰怛那哆啰夜耶'],
    ['nama āryāvalokiteśvarāya', '拿玛 阿啦呀哇洛吉叠施哇啦呀', '南无阿唎耶婆卢羯帝烁钵啰耶'],
    ['bodhisattvāya', '波提萨₍特₎哇呀', '菩提萨埵婆耶'],
    ['mahāsattvāya', '玛哈萨₍特₎哇呀', '摩诃萨埵婆耶'],
    ['svāhā', '斯哇哈', '莎婆诃'],
  ];
  return {
    ...base,
    id: 'test-pingpong-entry',
    titleZh: '双行交替预载测试咒',
    verses: pairs.map(([iast, phonetic, classical], idx) => ({
      ...base.verses[0],
      id: `pp-v${idx}`,
      index: idx + 1,
      iast,
      modernPhoneticZh: phonetic,
      classicalTranslitZh: classical,
      siddhamOriginal: '',
      devanagariOriginal: '',
    })),
  };
}

describe('Chanting 2-Slot Alternating Ping-Pong Buffer (双行交替预载)', () => {
  it('alternates slots strictly for i = 0 -> 1 -> 2 -> 3 -> 4 with immediate in-place preload and rock-solid active row', () => {
    const lines = ['L0', 'L1', 'L2', 'L3', 'L4'];
    let anchor: ChantingPingPongAnchor | null = null;

    const step = (i: number) => {
      const cur = lines[i];
      const nxt = i + 1 < lines.length ? lines[i + 1] : null;
      anchor = resolveNextPingPongAnchor(anchor, {
        activeSegKey: cur,
        nextSegKey: nxt,
      });
      return resolvePingPongRows({
        activeItem: cur,
        nextItem: nxt,
        activeSlot: anchor.activeSlot,
        row0SwapTick: anchor.row0SwapTick,
        row1SwapTick: anchor.row1SwapTick,
      });
    };

    // i = 0 (even): Row 0 = L0 (active), Row 1 = L1 (waiting/preloaded)
    const [r0_0, r1_0] = step(0);
    expect(r0_0).toMatchObject({ slotIndex: 0, item: 'L0', role: 'active', justSwapped: false });
    expect(r1_0).toMatchObject({ slotIndex: 1, item: 'L1', role: 'waiting', justSwapped: false });

    // i = 1 (odd): Row 1 stays L1 (now active, NOT swapped!), Row 0 IMMEDIATELY swaps to L2 (waiting)
    const [r0_1, r1_1] = step(1);
    expect(r0_1).toMatchObject({ slotIndex: 0, item: 'L2', role: 'waiting', justSwapped: true });
    expect(r1_1).toMatchObject({ slotIndex: 1, item: 'L1', role: 'active', justSwapped: false });

    // i = 2 (even): Row 0 stays L2 (now active, zero wait!), Row 1 IMMEDIATELY swaps to L3 (waiting)
    const [r0_2, r1_2] = step(2);
    expect(r0_2).toMatchObject({ slotIndex: 0, item: 'L2', role: 'active', justSwapped: false });
    expect(r1_2).toMatchObject({ slotIndex: 1, item: 'L3', role: 'waiting', justSwapped: true });

    // i = 3 (odd): Row 1 stays L3 (now active!), Row 0 IMMEDIATELY swaps to L4 (waiting)
    const [r0_3, r1_3] = step(3);
    expect(r0_3).toMatchObject({ slotIndex: 0, item: 'L4', role: 'waiting', justSwapped: true });
    expect(r1_3).toMatchObject({ slotIndex: 1, item: 'L3', role: 'active', justSwapped: false });

    // i = 4 (even, last line of odd-length mantra): Row 0 = L4 (active), Row 1 = empty
    const [r0_4, r1_4] = step(4);
    expect(r0_4).toMatchObject({ slotIndex: 0, item: 'L4', role: 'active', justSwapped: false });
    expect(r1_4).toMatchObject({ slotIndex: 1, item: null, role: 'empty', justSwapped: false });
  });

  it('handles even-length end-of-text (Row 0 empty, Row 1 active on final odd line) and non-sequential seek', () => {
    const a0 = resolveNextPingPongAnchor(null, { activeSegKey: 'L0', nextSegKey: 'L1' });
    const a1 = resolveNextPingPongAnchor(a0, { activeSegKey: 'L1', nextSegKey: 'L2' });
    const a2 = resolveNextPingPongAnchor(a1, { activeSegKey: 'L2', nextSegKey: 'L3' });
    // Final line i = 3 (odd) with nextSegKey = null
    const a3 = resolveNextPingPongAnchor(a2, { activeSegKey: 'L3', nextSegKey: null });
    expect(a3.activeSlot).toBe(1);
    const [r0, r1] = resolvePingPongRows({
      activeItem: 'L3',
      nextItem: null,
      activeSlot: a3.activeSlot,
      row0SwapTick: a3.row0SwapTick,
      row1SwapTick: a3.row1SwapTick,
    });
    expect(r0).toMatchObject({ item: null, role: 'empty', justSwapped: false });
    expect(r1).toMatchObject({ item: 'L3', role: 'active', justSwapped: false });

    // Non-sequential jump resets cleanly to Row 0 active, Row 1 preloaded when no preferredSlot is remembered
    const aSeek = resolveNextPingPongAnchor(a3, { activeSegKey: 'L10', nextSegKey: 'L11' });
    expect(aSeek.activeSlot).toBe(0);
    expect(aSeek.activeSegKey).toBe('L10');
    expect(aSeek.nextSegKey).toBe('L11');
  });

  it('preserves exact original row positions on backward stepping and remembered-slot jumps (e.g. #130 on Row 1)', () => {
    // Advance sequentially L0 (Row 0) -> L1 (Row 1) -> L2 (Row 0) -> L3 (Row 1)
    let a = resolveNextPingPongAnchor(null, { activeSegKey: 'L0', nextSegKey: 'L1' });
    a = resolveNextPingPongAnchor(a, { activeSegKey: 'L1', nextSegKey: 'L2' });
    a = resolveNextPingPongAnchor(a, { activeSegKey: 'L2', nextSegKey: 'L3' });
    a = resolveNextPingPongAnchor(a, { activeSegKey: 'L3', nextSegKey: 'L4' });
    expect(a.activeSlot).toBe(1); // L3 sits on Row 1 (2nd row)

    // Step backward L3 -> L2: L3 stays rock-solid on Row 1 (waiting, no swap!), L2 restores on Row 0 (active)
    const backToL2 = resolveNextPingPongAnchor(a, { activeSegKey: 'L2', nextSegKey: 'L3' });
    expect(backToL2.activeSlot).toBe(0);
    expect(backToL2.row1SwapTick).toBe(a.row1SwapTick);
    const [r0_2, r1_2] = resolvePingPongRows({
      activeItem: 'L2',
      nextItem: 'L3',
      activeSlot: backToL2.activeSlot,
      row0SwapTick: backToL2.row0SwapTick,
      row1SwapTick: backToL2.row1SwapTick,
      lastSwappedSlot: backToL2.lastSwappedSlot,
    });
    expect(r0_2).toMatchObject({ slotIndex: 0, item: 'L2', role: 'active', justSwapped: false });
    expect(r1_2).toMatchObject({ slotIndex: 1, item: 'L3', role: 'waiting', justSwapped: false });

    // Step backward L2 -> L1: L2 stays rock-solid on Row 0 (waiting), L1 restores on its original Row 1 (active)!
    const backToL1 = resolveNextPingPongAnchor(backToL2, { activeSegKey: 'L1', nextSegKey: 'L2' });
    expect(backToL1.activeSlot).toBe(1);
    expect(backToL1.row0SwapTick).toBe(backToL2.row0SwapTick);
    const [r0_1, r1_1] = resolvePingPongRows({
      activeItem: 'L1',
      nextItem: 'L2',
      activeSlot: backToL1.activeSlot,
      row0SwapTick: backToL1.row0SwapTick,
      row1SwapTick: backToL1.row1SwapTick,
      lastSwappedSlot: backToL1.lastSwappedSlot,
    });
    expect(r0_1).toMatchObject({ slotIndex: 0, item: 'L2', role: 'waiting', justSwapped: false });
    expect(r1_1).toMatchObject({ slotIndex: 1, item: 'L1', role: 'active', justSwapped: false });

    // Direct non-adjacent jump back to L3 with preferredSlot=1 restores L3 on Row 1 (not Row 0)!
    const jumpToL3 = resolveNextPingPongAnchor(backToL1, {
      activeSegKey: 'L3',
      nextSegKey: 'L4',
      preferredSlot: 1,
    });
    expect(jumpToL3.activeSlot).toBe(1);
  });

  it('keeps anchor stable when activeSegKey is unchanged', () => {
    const a0 = resolveNextPingPongAnchor(null, { activeSegKey: 'L0', nextSegKey: 'L1' });
    const a0Same = resolveNextPingPongAnchor(a0, { activeSegKey: 'L0', nextSegKey: 'L1' });
    expect(a0Same).toBe(a0);
  });

  it('renders 2-slot ping-pong stage in DouyinMantraTheater SSR without whole-card wheel rolling or conveyor animations', () => {
    const entry = makeFiveLineEntry();
    const html = renderToStaticMarkup(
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
        initialChantingCompletedCount: 1,
        initialChantingColorTheme: 'vermilion-indigo',
        initialStageLayers: ALL_LAYERS,
      })
    );

    expect(html).toContain('chant-pingpong-stack');
    expect(html).toContain('data-active-slot="0"');
    expect(html).toContain('data-pingpong-slot="0"');
    expect(html).toContain('data-pingpong-slot="1"');
    expect(html).toContain('data-slot-role="active"');
    expect(html).toContain('data-slot-role="waiting"');
    // Line 0 and Line 1 both visible upfront in Row 0 and Row 1
    expect(html).toContain('南无喝啰怛那哆啰夜耶');
    expect(html).toContain('南无阿唎耶婆卢羯帝烁钵啰耶');
    // Per-slot active badge, directional waiting badge, one-time hint & directional divider
    expect(html).toContain('id="chant-focal-anchor-badge"');
    expect(html).toContain('chant-slot-next-badge');
    expect(html).toContain('data-relay-direction="down"');
    expect(html).toContain('下一句');
    expect(html).toContain('念完本行自动接力');
    expect(html).toContain('chant-pair-divider-chevron');
    expect(html).toContain('▾');
    // No whole-card wheel roll or conveyor artifacts
    expect(html).not.toContain('is-chant-wheel-rolling');
    expect(html).not.toContain('chant-conveyor-stage');
    expect(html).not.toContain('is-chant-conveyor');
  });

  it('activates relay-ready sight-reading cues when <= 2 syllables remain on the active line', () => {
    const entry = makeFiveLineEntry();
    // Line 0 has 10 syllables (na mo ra tna tra yā ya ...); completedCount = 8 leaves 2 units -> relay ready!
    const html = renderToStaticMarkup(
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
        theme: 'light',
        onToggleTheme: () => {},
        initialViewMode: 'fullscreen',
        overrideStageLayoutMode: 'parallel',
        initialChantingMode: true,
        initialChantingCompletedCount: 8,
        initialChantingColorTheme: 'vermilion-indigo',
        initialStageLayers: ALL_LAYERS,
      })
    );

    expect(html).toContain('data-relay-ready="true"');
    expect(html).toContain('chant-slot-relay-cue');
    expect(html).toContain('↓ 接下一行');
    expect(html).toContain('chant-pair-divider is-relay-ready');
  });

  it('locks every line to its exact canonical row across forward, backward, arbitrary jumps, and re-entry (even with multi-segment verses)', async () => {
    const {
      buildSemanticTheaterVerseSegments,
      resolveGlobalSemanticSegmentIndex,
    } = await import('../../src/core/theater/theaterInterlinear');
    const { resolveTheaterVerseDisplay } = await import('../../src/core/theater/theaterFeed');

    const base = FIRST_SCREEN_CORPUS[0].verses[0];
    const makeHanVerse = (idx: number, text: string) => ({
      ...base,
      id: `canon-v${idx}`,
      index: idx + 1,
      iast: '',
      siddhamOriginal: '',
      devanagariOriginal: '',
      modernPhoneticZh: '',
      classicalTranslitZh: text,
      meaningZh: '',
      meaningEn: '',
      words: [],
      hanClauseKind: 'text' as const,
    });

    const verses = [
      makeHanVerse(0, '如是我聞，'),
      makeHanVerse(1, '一時佛在摩竭提國，'),
      makeHanVerse(2, '阿蘭若法菩提場中，始成正覺，其地堅固金剛所成，'), // multi-segment verse
      makeHanVerse(3, '廣大天面阿脩羅眼鳩槃茶王……。'), // 12 Han + trailing ellipses -> 1 segment
      makeHanVerse(4, '如是等而為上首，'),
      makeHanVerse(5, '其數無量，'),
    ];

    const hanLayers: TheaterStageLayerFlags = {
      showSiddham: false,
      showModernPhoneticZh: false,
      showIast: false,
      showClassicalZh: true,
      showDevanagari: false,
      showMeaningZh: false,
    };

    // Flatten exact semantic segments just like buildSemanticStageWindow does
    const flatSegments = verses.flatMap((v, vIdx) =>
      buildSemanticTheaterVerseSegments({
        verse: v,
        verseIdx: vIdx,
        display: resolveTheaterVerseDisplay(v, false),
        layers: hanLayers,
      })
    );
    expect(flatSegments.length).toBeGreaterThanOrEqual(7);

    // 1. Verify resolveGlobalSemanticSegmentIndex matches exact 0..M-1 positions
    const canonicalSlotByKey = new Map<string, 0 | 1>();
    flatSegments.forEach((seg, flatIdx) => {
      const globalIdx = resolveGlobalSemanticSegmentIndex(verses, seg.verseIdx, seg.segmentIdx);
      expect(globalIdx).toBe(flatIdx);
      canonicalSlotByKey.set(seg.key, (globalIdx & 1) as 0 | 1);
    });

    // 2. Walk forward 0 -> M-1, then backward M-1 -> 0, then arbitrary jumps (scrubber/rail/chapter)
    let anchor: ChantingPingPongAnchor | null = null;
    const visit = (flatIdx: number, resetAnchor = false) => {
      const cur = flatSegments[flatIdx];
      const nxt = flatIdx + 1 < flatSegments.length ? flatSegments[flatIdx + 1] : null;
      const canonicalSlot = (resolveGlobalSemanticSegmentIndex(
        verses,
        cur.verseIdx,
        cur.segmentIdx
      ) & 1) as 0 | 1;
      anchor = resolveNextPingPongAnchor(resetAnchor ? null : anchor, {
        activeSegKey: cur.key,
        nextSegKey: nxt?.key ?? null,
        preferredSlot: canonicalSlot,
      });
      const [row0, row1] = resolvePingPongRows({
        activeItem: cur.key,
        nextItem: nxt?.key ?? null,
        activeSlot: anchor.activeSlot,
        row0SwapTick: anchor.row0SwapTick,
        row1SwapTick: anchor.row1SwapTick,
        lastSwappedSlot: anchor.lastSwappedSlot,
      });
      // Active segment MUST ALWAYS sit on its exact original canonical row (0 = top, 1 = bottom)
      expect(anchor.activeSlot).toBe(canonicalSlotByKey.get(cur.key));
      if (canonicalSlot === 0) {
        expect(row0).toMatchObject({ slotIndex: 0, item: cur.key, role: 'active' });
        if (nxt) expect(row1).toMatchObject({ slotIndex: 1, item: nxt.key, role: 'waiting' });
      } else {
        expect(row1).toMatchObject({ slotIndex: 1, item: cur.key, role: 'active' });
        if (nxt) expect(row0).toMatchObject({ slotIndex: 0, item: nxt.key, role: 'waiting' });
      }
    };

    // Forward walk
    for (let i = 0; i < flatSegments.length; i++) visit(i);
    // Backward walk 1-by-1
    for (let i = flatSegments.length - 2; i >= 0; i--) visit(i);
    // Arbitrary non-sequential jumps (e.g. scrubber, left rainbow rail, chapter seek)
    for (const jumpIdx of [flatSegments.length - 1, 1, 5, 3, 0, 4, 2, 1]) {
      if (jumpIdx < flatSegments.length) visit(jumpIdx);
    }
    // Re-entering chanting mode (`prev = null`) directly on a Row-1 (odd) line keeps it on Row 1!
    visit(1, true);
    expect(anchor!.activeSlot).toBe(1);
    visit(3, true);
    expect(anchor!.activeSlot).toBe(1);

    // Self-heals even if a previous anchor somehow had drifted parity on sequential step
    const driftedPrev: ChantingPingPongAnchor = {
      activeSlot: 1, // wrong parity for index 0
      activeSegKey: flatSegments[0].key,
      nextSegKey: flatSegments[1].key,
      row0SwapTick: 0,
      row1SwapTick: 0,
      lastSwappedSlot: null,
    };
    const healed = resolveNextPingPongAnchor(driftedPrev, {
      activeSegKey: flatSegments[1].key,
      nextSegKey: flatSegments[2].key,
      preferredSlot: 1, // canonical slot for index 1
    });
    expect(healed.activeSlot).toBe(1);
  });
});

