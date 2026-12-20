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

  it('renders top Recitation toggle switch and flashcard stage with bottom settings across Theater and Reader', () => {
    const entry = makeSyntheticEntry();

    // 1. Theater fullscreen (recitation OFF) exposes top switch #theater-recite-toggle-btn
    const theaterOffHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: entry,
        allEntries: [entry],
        canonCatalog: [],
        dbCounts: new Map(),
        activeDatabaseId: 'all',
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
        initialRecitationMode: false,
      })
    );
    expect(theaterOffHtml).toContain('id="theater-recite-toggle-btn"');
    expect(theaterOffHtml).toContain('aria-checked="false"');
    expect(theaterOffHtml).not.toContain('id="recitation-flashcard-stage"');

    // 2. Theater fullscreen (recitation ON) turns every line into a flashcard + renders bottom settings
    const theaterOnHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: entry,
        allEntries: [entry],
        canonCatalog: [],
        dbCounts: new Map(),
        activeDatabaseId: 'all',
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
        initialRecitationMode: true,
      })
    );
    expect(theaterOnHtml).toContain('id="theater-recite-toggle-btn"');
    expect(theaterOnHtml).toContain('aria-checked="true"');
    expect(theaterOnHtml).toContain('id="recitation-flashcard-stage"');
    expect(theaterOnHtml).toContain('id="recite-bottom-dock"');
    expect(theaterOnHtml).toContain('id="recite-setting-units"');
    expect(theaterOnHtml).toContain('id="recite-setting-speed"');
    expect(theaterOnHtml).toContain('id="recite-card-0"');
    expect(theaterOnHtml).toContain('开始背诵');

    // 3. Paused state strictly removes active line text from DOM (anti-peek!)
    const pausedHtml = renderToStaticMarkup(
      React.createElement(RecitationFlashcardStage, {
        entry,
        theme: 'dark',
        initialPhaseOverride: 'paused',
        initialScriptOverride: 'classical',
        initialSettingsOverride: { unitsPerLine: 4, countdownSeconds: 5 },
      })
    );
    expect(pausedHtml).toContain('id="recite-paused-mask"');
    expect(pausedHtml).toContain('倒计时已停止 · 本行内容已隐藏');
    // Line 0 ('揭谛揭谛') MUST NOT leak inside card 0 while paused
    const card0Html = pausedHtml.slice(
      pausedHtml.indexOf('id="recite-card-0"'),
      pausedHtml.indexOf('id="recite-card-1"')
    );
    expect(card0Html).not.toContain('揭');
    expect(card0Html).not.toContain('谛');

    // 4. Recalling state renders target boxes & scrambled tile bank
    const recallingHtml = renderToStaticMarkup(
      React.createElement(RecitationFlashcardStage, {
        entry,
        theme: 'light',
        initialPhaseOverride: 'recalling',
        initialScriptOverride: 'classical',
        initialSettingsOverride: { unitsPerLine: 4, countdownSeconds: 3 },
      })
    );
    expect(recallingHtml).toContain('id="recite-recall-board"');
    expect(recallingHtml).toContain('id="recite-slot-0"');
    expect(recallingHtml).toContain('id="recite-slot-3"');
    expect(recallingHtml).toContain('id="recite-tile-bank"');
    expect(recallingHtml).toContain('较快 3s');

    // 5. DharaniReader (藏经阁精读) also exposes #reader-recite-toggle-btn and flashcard stage
    const readerHtml = renderToStaticMarkup(
      React.createElement(DharaniReader, {
        entry,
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
  });
});
