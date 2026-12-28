import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import {
  buildRecitationFlashcards,
  createInitialRecitationSession,
  createScrambledTiles,
  evaluateRecitationAnswer,
  extractRecitationTokensForVerse,
  findCardIndexForTokenOffset,
  isActiveFlashcardContentVisible,
  recitationSessionReducer,
  resolveAvailableRecitationScripts,
  resolveDefaultRecitationScript,
  tokenizeFallbackPhoneticText,
} from '../../src/core/recitation/recitationEngine';
import {
  buildMultiColumnRecitationCard,
  buildRecitationStageWindow,
  extractRecitationTokensFromSegment,
} from '../../src/core/recitation/recitationStageWindow';
import {
  createInitialMultiColumnRecitationState,
  isMultiColumnContentVisible,
  isMultiColumnRecallBoardVisible,
  multiColumnRecitationReducer,
  shouldMaskMultiColumnFocalContent,
} from '../../src/core/recitation/multiColumnRecitation';
import { RecitationFlashcardStage } from '../../src/components/recitation/RecitationFlashcardStage';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import { DharaniReader } from '../../src/components/reader/DharaniReader';
import { DEFAULT_SCRIPT_CONFIG } from '../../src/services/storage/storageService';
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

function makeSyntheticEntry(): DharaniEntry {
  const base = FIRST_SCREEN_CORPUS[0];
  return {
    ...base,
    id: 'test-recitation-mantra',
    titleZh: '测试真言背诵条目',
    verses: [
      {
        ...base.verses[0],
        id: 'v-1',
        index: 1,
        iast: 'gate gate pāragate',
        modernPhoneticZh: '嘎叠 · 嘎叠 · 巴啦嘎叠',
        classicalTranslitZh: '揭谛揭谛波罗揭谛',
        siddhamOriginal: '',
        devanagariOriginal: '',
        fieldSources: {
          iast: 'db-original',
          siddham: 'derived-reference',
          devanagari: 'derived-reference',
          modernPhoneticZh: 'derived-reference',
          classicalTranslitZh: 'db-original',
        },
      },
      {
        ...base.verses[0],
        id: 'v-2',
        index: 2,
        iast: 'pārasaṃgate bodhi svāhā',
        modernPhoneticZh: '巴啦桑嘎叠 · 博地 · 娑瓦哈',
        classicalTranslitZh: '波罗僧揭谛菩提萨婆诃',
        siddhamOriginal: '',
        devanagariOriginal: '',
        fieldSources: {
          iast: 'db-original',
          siddham: 'derived-reference',
          devanagari: 'derived-reference',
          modernPhoneticZh: 'derived-reference',
          classicalTranslitZh: 'db-original',
        },
      },
    ],
  };
}

describe('Recitation Flashcard Engine & Interactive Stage (背诵闪卡模式)', () => {
  it('tokenizes phonetic subscripts, classical Han, IAST, Siddham, and Devanagari cleanly without splitting ligatures or ₍...₎', () => {
    const fangshan = FIRST_SCREEN_CORPUS[0];
    const phoneticTokens = extractRecitationTokensForVerse(fangshan.verses[0], 0, 'phonetic');
    expect(phoneticTokens.length).toBeGreaterThan(4);
    for (const tok of phoneticTokens) {
      // Never leak bare subscript brackets or parentheses as standalone tokens
      expect(tok.text).not.toMatch(/^[₍₎()]+$/);
      expect(tok.text).not.toContain('(');
      expect(tok.text).not.toContain(')');
    }

    const fallbackSubscript = tokenizeFallbackPhoneticText('拿玛₍赫₎(namaḥ) · ₍普₎啦(pra)');
    expect(fallbackSubscript).toEqual(['拿', '玛₍赫₎', '₍普₎啦']);

    const classicalTokens = extractRecitationTokensForVerse(fangshan.verses[0], 0, 'classical');
    expect(classicalTokens.length).toBeGreaterThan(4);
    expect(classicalTokens[0].text).toBe('曩');
    expect(classicalTokens[1].text).toBe('莫');

    const iastTokens = extractRecitationTokensForVerse(fangshan.verses[0], 0, 'iast');
    expect(iastTokens.length).toBeGreaterThan(4);

    const siddhamTokens = extractRecitationTokensForVerse(fangshan.verses[0], 0, 'siddham');
    expect(siddhamTokens.length).toBeGreaterThan(4);

    const devaTokens = extractRecitationTokensForVerse(fangshan.verses[0], 0, 'devanagari');
    expect(devaTokens.length).toBeGreaterThan(4);

    // GRETIL Sanskrit-only entry without 古汉 only exposes available scripts
    const gretil = FIRST_SCREEN_CORPUS[1];
    const gretilScripts = resolveAvailableRecitationScripts(gretil);
    expect(gretilScripts).toContain('phonetic');
    expect(gretilScripts).not.toContain('classical');
    expect(resolveDefaultRecitationScript(gretil)).toBe('phonetic');
  });

  it('dynamically chunks lines according to unitsPerLine and supports original-verse mode', () => {
    const entry = makeSyntheticEntry(); // 18 classical Han chars: 揭谛揭谛波罗揭谛 (8) + 波罗僧揭谛菩提萨婆诃 (10)

    const cardsBy4 = buildRecitationFlashcards(entry, 'classical', { unitsPerLine: 4 });
    expect(cardsBy4.length).toBe(5);
    expect(cardsBy4[0].tokens.map((t) => t.text).join('')).toBe('揭谛揭谛');
    expect(cardsBy4[1].tokens.map((t) => t.text).join('')).toBe('波罗揭谛');
    expect(cardsBy4[4].tokens.map((t) => t.text).join('')).toBe('婆诃');

    const cardsBy9 = buildRecitationFlashcards(entry, 'classical', { unitsPerLine: 9 });
    expect(cardsBy9.length).toBe(2);
    expect(cardsBy9[0].tokens.length).toBe(9);
    expect(cardsBy9[1].tokens.length).toBe(9);

    const cardsOriginal = buildRecitationFlashcards(entry, 'classical', {
      unitsPerLine: 8,
      useOriginalVerses: true,
    });
    expect(cardsOriginal.length).toBe(2);
    expect(cardsOriginal[0].tokens.length).toBe(8);
    expect(cardsOriginal[1].tokens.length).toBe(10);

    // Token offset mapping preserves user reading position when resizing unitsPerLine
    expect(findCardIndexForTokenOffset(cardsBy4, 9)).toBe(2);
  });

  it('guarantees scrambled tiles never match original order and handles duplicate characters by text equality', () => {
    const entry = makeSyntheticEntry();
    const cards = buildRecitationFlashcards(entry, 'classical', { unitsPerLine: 4 });
    const card0 = cards[0]; // 揭 谛 揭 谛 (has duplicates!)

    // Even with a degenerate constant RNG, scrambled sequence must differ from original
    const scrambled = createScrambledTiles(card0.tokens, () => 0.999);
    expect(scrambled.length).toBe(4);
    expect(scrambled.map((t) => t.matchKey)).not.toEqual(card0.tokens.map((t) => t.matchKey));

    // Place the SECOND '揭' into slot 0 and FIRST '揭' into slot 2 (swapped identical glyphs)
    const jieTiles = scrambled.filter((t) => t.text === '揭');
    const diTiles = scrambled.filter((t) => t.text === '谛');
    expect(jieTiles.length).toBe(2);
    expect(diTiles.length).toBe(2);

    const evalSwappedDupes = evaluateRecitationAnswer(
      [jieTiles[1], diTiles[1], jieTiles[0], diTiles[0]],
      card0.tokens
    );
    expect(evalSwappedDupes.isComplete).toBe(true);
    expect(evalSwappedDupes.isAllCorrect).toBe(true);
    expect(evalSwappedDupes.wrongIndices).toEqual([]);
  });

  it('enforces exact countdown, anti-peek stop/pause hiding, resume continuation, drag validation, and auto-advance to next line', () => {
    const entry = makeSyntheticEntry();
    const cards = buildRecitationFlashcards(entry, 'classical', { unitsPerLine: 4 });

    // 1. Initial idle state
    let state = createInitialRecitationSession(5, 0);
    expect(state.phase).toBe('idle');
    expect(isActiveFlashcardContentVisible(state)).toBe(true);
    expect(state.remainingMs).toBe(5000);

    // 2. Click Start -> memorizing countdown begins, content visible
    state = recitationSessionReducer(state, { type: 'START_OR_RESUME', totalLines: cards.length });
    expect(state.phase).toBe('memorizing');
    expect(isActiveFlashcardContentVisible(state)).toBe(true);
    expect(state.remainingMs).toBe(5000);

    // 3. Countdown ticks 1.8s -> 3.2s remaining
    state = recitationSessionReducer(state, {
      type: 'TICK',
      deltaMs: 1800,
      activeCard: cards[0],
    });
    expect(state.phase).toBe('memorizing');
    expect(state.remainingMs).toBe(3200);

    // 4. User clicks Stop -> content DISAPPEARS immediately and countdown STOPS frozen at 3200ms!
    state = recitationSessionReducer(state, { type: 'STOP_PAUSE' });
    expect(state.phase).toBe('paused');
    expect(state.pausedFrom).toBe('memorizing');
    expect(isActiveFlashcardContentVisible(state)).toBe(false);
    expect(state.remainingMs).toBe(3200);

    // 5. Further ticks while stopped do NOT decrement remainingMs
    state = recitationSessionReducer(state, {
      type: 'TICK',
      deltaMs: 4000,
      activeCard: cards[0],
    });
    expect(state.phase).toBe('paused');
    expect(state.remainingMs).toBe(3200);
    expect(isActiveFlashcardContentVisible(state)).toBe(false);

    // 6. User clicks Start again -> content REAPPEARS and continues counting down from 3200ms!
    state = recitationSessionReducer(state, { type: 'START_OR_RESUME', totalLines: cards.length });
    expect(state.phase).toBe('memorizing');
    expect(isActiveFlashcardContentVisible(state)).toBe(true);
    expect(state.remainingMs).toBe(3200);

    // 7. Remaining 3200ms elapses -> content disappears, recall boxes + scrambled tiles appear
    state = recitationSessionReducer(state, {
      type: 'TICK',
      deltaMs: 3200,
      activeCard: cards[0],
      rng: () => 0.42,
    });
    expect(state.phase).toBe('recalling');
    expect(isActiveFlashcardContentVisible(state)).toBe(false);
    expect(state.slots).toEqual([null, null, null, null]);
    expect(state.bankTiles.length).toBe(4);

    // 8. User drags tiles into WRONG order -> stays in recalling with error feedback
    const wrongOrderTiles = [...state.bankTiles];
    // Ensure wrong order relative to card 0 ('揭','谛','揭','谛')
    const di0 = wrongOrderTiles.find((t) => t.text === '谛')!;
    const di1 = wrongOrderTiles.filter((t) => t.text === '谛')[1]!;
    const jie0 = wrongOrderTiles.find((t) => t.text === '揭')!;
    const jie1 = wrongOrderTiles.filter((t) => t.text === '揭')[1]!;
    const wrongSeq = [di0, di1, jie0, jie1];

    for (let i = 0; i < wrongSeq.length; i++) {
      state = recitationSessionReducer(state, {
        type: 'PLACE_TILE_IN_SLOT',
        tileId: wrongSeq[i].tileId,
        slotIndex: i,
        activeCard: cards[0],
      });
    }
    expect(state.phase).toBe('recalling');
    expect(state.lastCheckHadError).toBe(true);
    expect(state.wrongAttemptCount).toBe(1);

    // 9. User swaps tiles into CORRECT order ('揭','谛','揭','谛') -> phase becomes 'correct'
    state = recitationSessionReducer(state, {
      type: 'PLACE_TILE_IN_SLOT',
      tileId: jie0.tileId,
      slotIndex: 0,
      activeCard: cards[0],
    });
    expect(state.phase).toBe('recalling'); // [jie0, di1, di0, jie1] -> still 2 wrong
    state = recitationSessionReducer(state, {
      type: 'PLACE_TILE_IN_SLOT',
      tileId: jie1.tileId,
      slotIndex: 2,
      activeCard: cards[0],
    });
    // Now slots are [jie0, di1, jie1, di0] == '揭谛揭谛'!
    expect(state.phase).toBe('correct');
    expect(state.completedLines).toContain(0);

    // 10. Auto-advance transitions cleanly to line 1 in memorizing state with full countdown!
    state = recitationSessionReducer(state, {
      type: 'ADVANCE_AFTER_CORRECT',
      totalLines: cards.length,
    });
    expect(state.activeLineIndex).toBe(1);
    expect(state.phase).toBe('memorizing');
    expect(state.remainingMs).toBe(5000);
    expect(isActiveFlashcardContentVisible(state)).toBe(true);

    // 11. Adjusting countdown speed scales remaining duration proportionally
    state = recitationSessionReducer(state, {
      type: 'TICK',
      deltaMs: 2500,
      activeCard: cards[1],
    });
    expect(state.remainingMs).toBe(2500); // 50% remaining of 5s
    state = recitationSessionReducer(state, {
      type: 'SET_DURATION',
      countdownSeconds: 10,
    });
    expect(state.totalDurationMs).toBe(10000);
    expect(state.remainingMs).toBe(5000); // 50% remaining of 10s
  });

  it('builds O(1) in-place recitation stage windows with zero future lines, visible preceding lines above, and custom unitsPerLine slicing/grouping', () => {
    const entry = makeSyntheticEntry();
    const layers = {
      siddham: true,
      devanagari: false,
      iast: true,
      phonetic: true,
      classical: true,
      meaning: false,
    };

    // Custom unitsPerLine = 4 slices verse 0 (8 syllables) into 2 aligned rows; at segment 1, segment 0 appears ABOVE in prevItems and ZERO future lines appear
    const winSplit = buildRecitationStageWindow({
      verses: entry.verses,
      focusVerseIdx: 0,
      focusSegmentIdx: 1,
      layers,
      unitsPerLine: 4,
      useOriginalVerses: false,
      prevCount: 2,
    });
    expect(winSplit.focalItem).not.toBeNull();
    expect(winSplit.prevItems.length).toBe(1);
    expect(winSplit.items.every((it) => it.distance <= 0)).toBe(true);
    expect(winSplit.prevCursor).toEqual({ verseIdx: 0, segmentIdx: 0 });
    expect(winSplit.nextCursor).toEqual({ verseIdx: 1, segmentIdx: 0 });

    const focalTokensClassical = extractRecitationTokensFromSegment(
      winSplit.focalItem!.segment,
      'classical'
    );
    const focalTokensPhonetic = extractRecitationTokensFromSegment(
      winSplit.focalItem!.segment,
      'phonetic'
    );
    const focalTokensIast = extractRecitationTokensFromSegment(winSplit.focalItem!.segment, 'iast');
    expect(focalTokensClassical.length).toBeGreaterThanOrEqual(2);
    expect(focalTokensPhonetic.length).toBeGreaterThanOrEqual(2);
    expect(focalTokensIast.length).toBeGreaterThanOrEqual(2);

    // Custom unitsPerLine = 20 merges both short verses (8 + 10 = 18 <= 20) into a single aligned focal row
    const winMerged = buildRecitationStageWindow({
      verses: entry.verses,
      focusVerseIdx: 0,
      focusSegmentIdx: 0,
      layers,
      unitsPerLine: 20,
      useOriginalVerses: false,
      prevCount: 2,
    });
    expect(winMerged.focalItem).not.toBeNull();
    expect(winMerged.nextCursor).toBeNull();
    expect(winMerged.totalLineCount).toBe(1);

    // Original-verse mode (`原句`): focusing verse 1 displays verse 0 above in prevItems and strictly zero lines after verse 1
    const winOrig = buildRecitationStageWindow({
      verses: entry.verses,
      focusVerseIdx: 1,
      focusSegmentIdx: 0,
      layers,
      unitsPerLine: 8,
      useOriginalVerses: true,
      prevCount: 2,
    });
    expect(winOrig.prevItems.length).toBe(1);
    expect(winOrig.prevItems[0].segment.verseIdx).toBe(0);
    expect(winOrig.focalItem?.segment.verseIdx).toBe(1);
    expect(winOrig.items.every((it) => it.distance <= 0)).toBe(true);
    expect(winOrig.nextCursor).toBeNull();
  });

  it('synchronizes multi-column recitation strictly with active script switches, supports live layer toggling without losing progress, and advances only when all active columns match', () => {
    const entry = makeSyntheticEntry();
    const layers = {
      siddham: true,
      devanagari: false,
      iast: true,
      phonetic: true,
      classical: true,
      meaning: false,
    };
    const win = buildRecitationStageWindow({
      verses: entry.verses,
      focusVerseIdx: 0,
      focusSegmentIdx: 0,
      layers,
      unitsPerLine: 4,
      useOriginalVerses: false,
    });
    const seg = win.focalItem!.segment;
    const card2Cols = buildMultiColumnRecitationCard(seg, ['phonetic', 'classical'], 0);
    expect(card2Cols.tokensByLayer.phonetic!.length).toBeGreaterThanOrEqual(2);
    expect(card2Cols.tokensByLayer.classical!.length).toBeGreaterThanOrEqual(2);

    // Start -> tick -> Stop BEFORE countdown finishes (anti-peek hides content & freezes timer) -> Resume -> hits 0 -> recalling across ALL active columns
    let st = createInitialMultiColumnRecitationState(5);
    st = multiColumnRecitationReducer(st, { type: 'START_OR_RESUME' });
    expect(st.phase).toBe('memorizing');
    expect(isMultiColumnContentVisible(st)).toBe(true);
    expect(shouldMaskMultiColumnFocalContent(st)).toBe(false);

    st = multiColumnRecitationReducer(st, { type: 'TICK', deltaMs: 2000, card: card2Cols });
    expect(st.remainingMs).toBe(3000);

    st = multiColumnRecitationReducer(st, { type: 'STOP_PAUSE' });
    expect(st.phase).toBe('paused');
    expect(st.pausedFrom).toBe('memorizing');
    expect(isMultiColumnContentVisible(st)).toBe(false);
    expect(shouldMaskMultiColumnFocalContent(st)).toBe(true);
    expect(isMultiColumnRecallBoardVisible(st)).toBe(false);
    expect(st.remainingMs).toBe(3000);

    st = multiColumnRecitationReducer(st, { type: 'START_OR_RESUME' });
    expect(st.phase).toBe('memorizing');
    expect(isMultiColumnContentVisible(st)).toBe(true);
    expect(st.remainingMs).toBe(3000);

    st = multiColumnRecitationReducer(st, {
      type: 'TICK',
      deltaMs: 3000,
      card: card2Cols,
      rng: () => 0.42,
    });
    expect(st.phase).toBe('recalling');
    expect(isMultiColumnContentVisible(st)).toBe(false);
    expect(isMultiColumnRecallBoardVisible(st)).toBe(true);
    expect(st.columns.phonetic?.bankTiles.length).toBe(card2Cols.tokensByLayer.phonetic!.length);
    expect(st.columns.classical?.bankTiles.length).toBe(card2Cols.tokensByLayer.classical!.length);

    // Stop/Pause AFTER countdown ended -> does NOT mask or hide drop boxes / candidate tiles!
    st = multiColumnRecitationReducer(st, { type: 'STOP_PAUSE' });
    expect(st.phase).toBe('paused');
    expect(st.pausedFrom).toBe('recalling');
    expect(shouldMaskMultiColumnFocalContent(st)).toBe(false);
    expect(isMultiColumnRecallBoardVisible(st)).toBe(true);

    // Dragging/placing a tile directly while paused after countdown immediately auto-resumes 'recalling' and commits!
    const classicalExpected = card2Cols.tokensByLayer.classical!;
    const usedClassicalIds = new Set<string>();
    for (let i = 0; i < classicalExpected.length; i++) {
      const tile = st.columns.classical!.bankTiles.find(
        (t) => t.matchKey === classicalExpected[i].matchKey && !usedClassicalIds.has(t.tileId)
      )!;
      usedClassicalIds.add(tile.tileId);
      st = multiColumnRecitationReducer(st, {
        type: 'PLACE_TILE_IN_SLOT',
        layerId: 'classical',
        tileId: tile.tileId,
        slotIndex: i,
        card: card2Cols,
      });
    }
    expect(st.columns.classical?.isCorrect).toBe(true);
    expect(st.phase).toBe('recalling'); // auto-resumed from post-countdown pause, still waiting on phonetic!

    // User toggles OFF 'phonetic' switch via top script switches -> skips phonetic and IMMEDIATELY recognizes completion!
    const card1ColOnly = buildMultiColumnRecitationCard(seg, ['classical'], 0);
    st = multiColumnRecitationReducer(st, {
      type: 'SYNC_ACTIVE_LAYERS',
      card: card1ColOnly,
    });
    expect(st.phase).toBe('correct');
    expect(st.completedLineCount).toBe(1);
  });

  it('enforces strict 1-to-1 syllable-block correspondence across phonetic, classical Han, IAST, Siddham, and Devanagari (e.g. sattvebhyaḥ -> 3 blocks in every column)', () => {
    const fangshan = FIRST_SCREEN_CORPUS[0];
    const allLayers = {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: true,
      showDevanagari: true,
      showMeaningZh: false,
    };

    // Real DB1 Fangshan verse 0 segment 1 (`sattvebhyaḥ` / `薩怛吠毗藥`) MUST have 3 aligned blocks in EVERY column!
    const winSattve = buildRecitationStageWindow({
      verses: fangshan.verses,
      focusVerseIdx: 0,
      focusSegmentIdx: 1,
      layers: allLayers,
      unitsPerLine: 8,
      useOriginalVerses: false,
    });
    const sattveCard = buildMultiColumnRecitationCard(
      winSattve.focalItem!.segment,
      ['siddham', 'phonetic', 'iast', 'classical', 'devanagari'],
      1
    );
    expect(sattveCard.tokensByLayer.phonetic!.map((t) => t.text)).toEqual(['萨', '₍特₎威', '₍比₎呀₍赫₎']);
    expect(sattveCard.tokensByLayer.classical!.map((t) => t.text)).toEqual(['薩', '怛吠', '毗藥']);
    expect(sattveCard.tokensByLayer.iast!.map((t) => t.text)).toEqual(['sa', 'ttve', 'bhyaḥ']);
    expect(sattveCard.tokensByLayer.siddham!.length).toBe(3);
    expect(sattveCard.tokensByLayer.devanagari!.length).toBe(3);

    // When both Siddhaṃ and Devanāgarī are OFF, IAST stays prosodic-aligned (`sat / tve / bhyaḥ`)
    const sattveProsodicCard = buildMultiColumnRecitationCard(
      winSattve.focalItem!.segment,
      ['phonetic', 'iast', 'classical'],
      1
    );
    expect(sattveProsodicCard.tokensByLayer.iast!.map((t) => t.text)).toEqual(['sat', 'tve', 'bhyaḥ']);

    // Corpus-wide invariant across ALL entries in FIRST_SCREEN_CORPUS (including rare multi-syllable spans / gaps):
    // Every active non-empty aligned layer on a segment MUST have identical block count!
    const alignedIds = ['siddham', 'phonetic', 'iast', 'classical', 'devanagari'] as const;
    for (const entry of FIRST_SCREEN_CORPUS) {
      for (let v = 0; v < Math.min(entry.verses.length, 40); v++) {
        const win = buildRecitationStageWindow({
          verses: entry.verses,
          focusVerseIdx: v,
          focusSegmentIdx: 0,
          layers: allLayers,
          unitsPerLine: 8,
          useOriginalVerses: true,
        });
        for (const seg of win.focalSegments) {
          if (seg.plan.enrichedSyllables.length === 0) continue;
          const card = buildMultiColumnRecitationCard(seg, alignedIds, 0);
          const counts = alignedIds
            .map((id) => card.tokensByLayer[id]?.length ?? 0)
            .filter((len) => len > 0);
          if (counts.length >= 2) {
            expect(new Set(counts).size).toBe(1);
          }
        }
      }
    }
  });

  it('keeps native Theater UI in-place (zero screen switch), renders N columns matching open script switches with drop-slots in focal band and scrambled tiles in lower .is-next-zone', () => {
    const base = makeSyntheticEntry();
    const threeVerseEntry: DharaniEntry = {
      ...base,
      verses: [
        ...base.verses,
        {
          ...base.verses[0],
          id: 'v-3',
          index: 3,
          iast: 'oṃ maṇi padme hūṃ',
          modernPhoneticZh: '嗡 · 玛尼 · 巴美 · 吽',
          classicalTranslitZh: '唵嘛呢叭咪吽',
        },
      ],
    };

    const baseProps = {
      activeEntry: threeVerseEntry,
      allEntries: [threeVerseEntry],
      canonCatalog: [],
      dbCounts: new Map(),
      activeDatabaseId: 'all' as const,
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
      onSwitchToScriptorium: () => {},
      onAskBuddhistAiFull: () => {},
      theme: 'light' as const,
      onToggleTheme: () => {},
      initialViewMode: 'fullscreen' as const,
      overrideStageLayoutMode: 'parallel' as const,
    };

    // 1. Theater fullscreen (recitation OFF): exposes top switch #theater-recite-toggle-btn & shows upcoming ghost rows
    const theaterOffHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialRecitationMode: false,
        initialFocusVerseIdx: 1,
      })
    );
    expect(theaterOffHtml).toContain('id="theater-recite-toggle-btn"');
    expect(theaterOffHtml).toContain('aria-checked="false"');
    expect(theaterOffHtml).not.toContain('id="recite-focal-stage-band"');
    const offNextZone = theaterOffHtml.slice(
      theaterOffHtml.indexOf('theater-mv-ghost-zone is-next-zone'),
      theaterOffHtml.indexOf('theater-desktop-nav-arrows')
    );
    expect(offNextZone).toContain('theater-verse-ghost');
    expect(offNextZone).toContain('嗡 · 玛尼 · 巴美 · 吽');

    // 2. Theater fullscreen (recitation ON, idle at verse 2 of 3):
    //    - Native Theater chrome stays mounted (NO screen switch, NO bulky flashcard wrapper, NO separate script dropdown!)
    //    - Preceding verse 1 IS shown ABOVE in .is-prev-zone
    //    - Upcoming verse 3 AFTER current focal line is STRICTLY HIDDEN (.is-next-zone has 0 ghosts!)
    //    - Bottom dock (#theater-cinema-dock) hosts #recite-bottom-dock with units & speed settings
    const theaterOnHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialRecitationMode: true,
        initialFocusVerseIdx: 1,
        initialRecitationSettings: { useOriginalVerses: true, unitsPerLine: 8, countdownSeconds: 5 },
      })
    );
    expect(theaterOnHtml).toContain('id="theater-recite-toggle-btn"');
    expect(theaterOnHtml).toContain('aria-checked="true"');
    expect(theaterOnHtml).not.toContain('id="recitation-flashcard-stage"');
    expect(theaterOnHtml).not.toContain('id="recite-script-select"');
    expect(theaterOnHtml).toContain('id="theater-rainbow-verse-rail"');
    expect(theaterOnHtml).toContain('class="theater-parallel-header-shell"');
    expect(theaterOnHtml).toContain('id="recite-focal-stage-band"');
    expect(theaterOnHtml).toContain('id="theater-cinema-dock"');
    expect(theaterOnHtml).toContain('id="recite-bottom-dock"');
    expect(theaterOnHtml).toContain('id="recite-start-stop-btn"');
    expect(theaterOnHtml).toContain('id="recite-setting-units"');
    expect(theaterOnHtml).toContain('id="recite-setting-speed"');
    expect(theaterOnHtml).toContain('轻触屏幕开始背诵');

    const onPrevZone = theaterOnHtml.slice(
      theaterOnHtml.indexOf('theater-mv-ghost-zone is-prev-zone'),
      theaterOnHtml.indexOf('id="recite-focal-stage-band"')
    );
    expect(onPrevZone).toContain('theater-verse-ghost');
    expect(onPrevZone).toContain('嘎叠 · 嘎叠 · 巴啦嘎叠');
    expect(onPrevZone).toContain('gate gate pāragate');

    const onNextZone = theaterOnHtml.slice(
      theaterOnHtml.indexOf('theater-mv-ghost-zone is-next-zone'),
      theaterOnHtml.indexOf('theater-desktop-nav-arrows')
    );
    expect(onNextZone).not.toContain('theater-verse-ghost');
    expect(onNextZone).not.toContain('嗡 · 玛尼 · 巴美 · 吽');

    // 3. Anti-peek Paused state: focal verse text is strictly removed from #recite-focal-stage-band
    const theaterPausedHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialRecitationMode: true,
        initialRecitationPhase: 'paused',
        initialFocusVerseIdx: 1,
        initialRecitationSettings: { useOriginalVerses: true, unitsPerLine: 8, countdownSeconds: 5 },
      })
    );
    expect(theaterPausedHtml).toContain('id="recite-paused-mask"');
    expect(theaterPausedHtml).toContain('倒计时已停止 · 本行内容已隐藏');
    const pausedFocalSlice = theaterPausedHtml.slice(
      theaterPausedHtml.indexOf('id="recite-focal-stage-band"'),
      theaterPausedHtml.indexOf('theater-mv-ghost-zone is-next-zone')
    );
    expect(pausedFocalSlice).not.toContain('菩提');
    expect(pausedFocalSlice).not.toContain('萨婆诃');

    // 4. Multi-Column Recalling state (3 switches ON by default: siddham, phonetic, iast; classical OFF by default):
    //    - Focal band (#recite-focal-stage-band) renders 3 aligned drop-slot columns (#recite-focal-slots-grid)
    //    - Lower .is-next-zone (.is-recite-bank-zone) renders 3 aligned scrambled tile columns (#recite-tile-bank-zone)
    const theaterRecalling3ColsHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialRecitationMode: true,
        initialRecitationPhase: 'recalling',
        initialFocusVerseIdx: 0,
        initialRecitationSettings: { useOriginalVerses: false, unitsPerLine: 4, countdownSeconds: 3 },
      })
    );
    expect(theaterRecalling3ColsHtml).toContain('id="recite-focal-slots-grid"');
    expect(theaterRecalling3ColsHtml).toContain('data-active-layers="siddham,phonetic,iast"');
    expect(theaterRecalling3ColsHtml).toContain('id="recite-slot-siddham-0"');
    expect(theaterRecalling3ColsHtml).toContain('id="recite-slot-phonetic-0"');
    expect(theaterRecalling3ColsHtml).toContain('id="recite-slot-iast-0"');
    expect(theaterRecalling3ColsHtml).not.toContain('id="recite-slot-classical-0"');
    const recallingNextZone = theaterRecalling3ColsHtml.slice(
      theaterRecalling3ColsHtml.indexOf('theater-mv-ghost-zone is-next-zone'),
      theaterRecalling3ColsHtml.indexOf('theater-desktop-nav-arrows')
    );
    expect(recallingNextZone).toContain('is-recite-bank-zone');
    expect(recallingNextZone).toContain('id="recite-tile-bank-zone"');
    expect(recallingNextZone).toContain('data-bank-col-layer="siddham"');
    expect(recallingNextZone).toContain('data-bank-col-layer="phonetic"');
    expect(recallingNextZone).toContain('data-bank-col-layer="iast"');
    expect(recallingNextZone).not.toContain('data-bank-col-layer="classical"');
    expect(theaterRecalling3ColsHtml).toContain('较快 3s');

    // 5. Closing script switches reduces both focal drop-slot columns AND lower tile-bank columns 1-to-1!
    const theaterRecalling2ColsHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialStageLayers: {
          showSiddham: false,
          showIast: false,
          showDevanagari: false,
          showMeaningZh: false,
          showModernPhoneticZh: true,
          showClassicalZh: true,
        },
        initialRecitationMode: true,
        initialRecitationPhase: 'recalling',
        initialFocusVerseIdx: 0,
        initialRecitationSettings: { useOriginalVerses: false, unitsPerLine: 4, countdownSeconds: 3 },
      })
    );
    expect(theaterRecalling2ColsHtml).toContain('data-active-layers="phonetic,classical"');
    expect(theaterRecalling2ColsHtml).not.toContain('data-bank-col-layer="siddham"');
    expect(theaterRecalling2ColsHtml).not.toContain('data-bank-col-layer="iast"');
    expect(theaterRecalling2ColsHtml).toContain('data-bank-col-layer="phonetic"');
    expect(theaterRecalling2ColsHtml).toContain('data-bank-col-layer="classical"');

    // 6. Bottom rainbow scrubber is mounted in Recitation Mode & hovering future verse masks preview text (anti-peek!)
    expect(theaterOnHtml).toContain('id="theater-video-scrubber"');
    expect(theaterOnHtml).toContain('data-practice-mode="recite"');
    const theaterHoverFutureHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialRecitationMode: true,
        initialFocusVerseIdx: 0,
        overrideRainbowHoveredSlotIndex: 2,
      })
    );
    expect(theaterHoverFutureHtml).toContain('背诵模式已隐藏后续句内容');
    expect(theaterHoverFutureHtml).not.toContain('唵嘛呢叭咪吽');

    const theaterScrubberHoverFutureHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialRecitationMode: true,
        initialFocusVerseIdx: 0,
        overrideScrubberHoveredSlotIndex: 2,
      })
    );
    expect(theaterScrubberHoverFutureHtml).toContain('id="theater-video-scrubber"');
    expect(theaterScrubberHoverFutureHtml).toContain('背诵模式已隐藏后续句内容');
    expect(theaterScrubberHoverFutureHtml).not.toContain('唵嘛呢叭咪吽');

    // 7. Scriptorium DharaniReader (藏经阁精读) also hides cards after current active line while showing preceding cards above
    const readerPausedHtml = renderToStaticMarkup(
      React.createElement(RecitationFlashcardStage, {
        entry: threeVerseEntry,
        theme: 'dark',
        initialPhaseOverride: 'paused',
        initialScriptOverride: 'classical',
        initialSettingsOverride: { unitsPerLine: 4, countdownSeconds: 5 },
      })
    );
    expect(readerPausedHtml).toContain('id="recite-paused-mask"');
    expect(readerPausedHtml).toContain('id="recite-card-0"');
    expect(readerPausedHtml).not.toContain('id="recite-card-1"');
    const readerCard0Slice = readerPausedHtml.slice(
      readerPausedHtml.indexOf('id="recite-card-0"'),
      readerPausedHtml.indexOf('id="recite-bottom-dock"')
    );
    expect(readerCard0Slice).not.toContain('揭');
    expect(readerCard0Slice).not.toContain('谛');

    const readerHtml = renderToStaticMarkup(
      React.createElement(DharaniReader, {
        entry: threeVerseEntry,
        scriptConfig: DEFAULT_SCRIPT_CONFIG,
        onScriptConfigChange: () => {},
        isBookmarked: false,
        onToggleBookmark: () => {},
        playbackState: IDLE_PLAYBACK,
        onPlayAllVerses: () => {},
        onStopPlayback: () => {},
        onPlaySingleVerse: () => {},
        onPlaySingleSyllable: () => {},
        initialParallelTab: 'dharani',
        initialRecitationMode: true,
        theme: 'light',
      })
    );
    expect(readerHtml).toContain('id="reader-recite-toggle-btn"');
    expect(readerHtml).toContain('aria-checked="true"');
    expect(readerHtml).toContain('id="recitation-flashcard-stage"');
    expect(readerHtml).toContain('id="recite-dock-progress-bar"');
  });
});
