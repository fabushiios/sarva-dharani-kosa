/**
 * src/core/recitation/recitationEngine.ts
 *
 * Pure, deterministic flashcard recitation engine for Sarva-Dhāraṇī-Kośa.
 *
 * Supports:
 * 1. Linguistically accurate tokenization across all 5 mantra script layers
 *    (梵音拼读 / 古汉音译 / 梵文 IAST / 悉昙梵字 / 天城梵文), keeping phonetic
 *    subscripts `₍...₎` and Brahmic akṣara conjuncts intact as single draggable units.
 * 2. Dynamic line chunking (`unitsPerLine` 2..24 or original verse boundaries)
 *    so users can adjust how much content each flashcard line holds in real time.
 * 3. Deterministic anti-peek countdown & pause/resume state machine:
 *    - Start → show current line & count down
 *    - Stop/Pause during countdown → immediately hide content & freeze timer
 *    - Start/Resume → reveal content & continue countdown from remaining time
 *    - Countdown hits 0 → hide content, present target boxes & scrambled tiles
 *    - Drag/place all tiles correctly (duplicate-safe by text key) → celebrate &
 *      automatically advance to the next line's countdown memorization.
 */

import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import { analyzeSanskritProsody } from '../sanskrit/prosody';
import {
  enrichSyllablesWithPhonetics,
  parsePhoneticRichSegments,
} from '../sanskrit/phoneticMapperCore';
import {
  alignDevanagariAksharasToSyllables,
  alignSiddhamAksharasToSyllables,
  buildDevanagariSyllableTokens,
  buildSiddhamSyllableTokens,
} from '../sanskrit/translitPlaybackAlign';
import { resolveTheaterVerseDisplay } from '../theater/theaterFeed';
import type { TheaterStageLayerFlags } from '../theater/theaterInterlinear';

export type RecitationScriptId =
  | 'phonetic'
  | 'classical'
  | 'iast'
  | 'siddham'
  | 'devanagari';

export interface RecitationScriptDef {
  id: RecitationScriptId;
  labelZh: string;
  shortLabelZh: string;
  stageLayerKey: keyof TheaterStageLayerFlags;
}

export const RECITATION_SCRIPT_DEFS: readonly RecitationScriptDef[] = [
  { id: 'phonetic', labelZh: '梵音拼读', shortLabelZh: '拼读', stageLayerKey: 'showModernPhoneticZh' },
  { id: 'classical', labelZh: '古汉音译', shortLabelZh: '古汉', stageLayerKey: 'showClassicalZh' },
  { id: 'iast', labelZh: '梵文 IAST', shortLabelZh: 'IAST', stageLayerKey: 'showIast' },
  { id: 'siddham', labelZh: '悉昙梵字', shortLabelZh: '悉昙', stageLayerKey: 'showSiddham' },
  { id: 'devanagari', labelZh: '天城梵文', shortLabelZh: '天城', stageLayerKey: 'showDevanagari' },
] as const;

export const RECITATION_MIN_UNITS = 2;
export const RECITATION_MAX_UNITS = 24;
export const DEFAULT_RECITATION_UNITS_PER_LINE = 8;
export const RECITATION_UNITS_PRESETS = [4, 6, 8, 12, 16] as const;

export const RECITATION_MIN_SECONDS = 1;
export const RECITATION_MAX_SECONDS = 30;
export const DEFAULT_RECITATION_SECONDS = 5;

export interface RecitationSpeedPreset {
  id: string;
  labelZh: string;
  seconds: number;
  speedTag: string;
}

export const RECITATION_SPEED_PRESETS: readonly RecitationSpeedPreset[] = [
  { id: 'very-slow', labelZh: '慢速', seconds: 10, speedTag: '0.5x' },
  { id: 'slow', labelZh: '较慢', seconds: 7, speedTag: '0.7x' },
  { id: 'normal', labelZh: '标准', seconds: 5, speedTag: '1.0x' },
  { id: 'fast', labelZh: '较快', seconds: 3, speedTag: '1.6x' },
  { id: 'rapid', labelZh: '极快', seconds: 2, speedTag: '2.5x' },
] as const;

export const RECITATION_AUTO_ADVANCE_DELAY_MS = 700;

export interface RecitationSettings {
  unitsPerLine: number;
  useOriginalVerses: boolean;
  countdownSeconds: number;
}

export const DEFAULT_RECITATION_SETTINGS: RecitationSettings = {
  unitsPerLine: DEFAULT_RECITATION_UNITS_PER_LINE,
  useOriginalVerses: false,
  countdownSeconds: DEFAULT_RECITATION_SECONDS,
};

export interface RecitationToken {
  id: string;
  text: string;
  matchKey: string;
  verseIdx: number;
  verseNumber: number;
  iastToSpeak?: string;
}

export interface RecitationLineCard {
  lineIndex: number;
  tokens: RecitationToken[];
  verseNumbers: number[];
  verseIdx: number;
  startTokenOffset: number;
}

export interface RecitationBankTile {
  tileId: string;
  text: string;
  matchKey: string;
  originIndex: number;
}

export type RecitationPhase =
  | 'idle'
  | 'memorizing'
  | 'paused'
  | 'recalling'
  | 'correct'
  | 'completed';

export interface RecitationAnswerEvaluation {
  filledCount: number;
  totalCount: number;
  isComplete: boolean;
  isAllCorrect: boolean;
  correctCount: number;
  rightIndices: number[];
  wrongIndices: number[];
}

export interface RecitationSessionState {
  phase: RecitationPhase;
  pausedFrom: 'memorizing' | 'recalling' | null;
  activeLineIndex: number;
  totalDurationMs: number;
  remainingMs: number;
  bankTiles: RecitationBankTile[];
  slots: Array<RecitationBankTile | null>;
  completedLines: number[];
  wrongAttemptCount: number;
  lastCheckHadError: boolean;
}

export type RecitationSessionAction =
  | { type: 'START_OR_RESUME'; totalLines: number }
  | { type: 'STOP_PAUSE' }
  | { type: 'TICK'; deltaMs: number; activeCard: RecitationLineCard | null; rng?: () => number }
  | { type: 'PLACE_TILE_IN_SLOT'; tileId: string; slotIndex: number; activeCard: RecitationLineCard | null }
  | { type: 'PLACE_TILE_IN_NEXT_EMPTY'; tileId: string; activeCard: RecitationLineCard | null }
  | { type: 'REMOVE_FROM_SLOT'; slotIndex: number }
  | { type: 'CLEAR_SLOTS' }
  | { type: 'ADVANCE_AFTER_CORRECT'; totalLines: number }
  | { type: 'REMEMORIZE_LINE' }
  | { type: 'SELECT_LINE'; lineIndex: number; totalLines: number; autoStart?: boolean }
  | { type: 'SET_DURATION'; countdownSeconds: number }
  | { type: 'RESET_FOR_NEW_CARDS'; nextActiveLineIndex?: number; totalLines: number }
  | { type: 'RESTART_ALL'; totalLines: number; autoStart?: boolean };

const PURE_PUNCT_OR_SPACE_RE =
  /^[\s·•・\-—–_.,;:!?'"()（）\[\]【】{}<>《》〈〉「」『』、。，；：！？｜|/\\।॥𑗂𑗃𑗁\u200B-\u200D\uFEFF]+$/;

const SIDDHAM_AKSHARA_RE =
  /[\u{11580}-\u{115B5}](?:\u{115BF}[\u{1158E}-\u{115B5}])*[\u{115B8}-\u{115C0}]*/gu;

const DEVANAGARI_AKSHARA_RE =
  /[\u0904-\u0939\u0958-\u0961](?:\u094D[\u0915-\u0939\u0958-\u095F])*[\u093A-\u094F\u0951-\u0957\u0901-\u0903]*/g;

export function clampRecitationUnits(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_RECITATION_UNITS_PER_LINE;
  return Math.max(RECITATION_MIN_UNITS, Math.min(RECITATION_MAX_UNITS, Math.round(value)));
}

export function clampRecitationSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_RECITATION_SECONDS;
  return Math.max(RECITATION_MIN_SECONDS, Math.min(RECITATION_MAX_SECONDS, Math.round(value)));
}

export function normalizeRecitationMatchKey(text: string): string {
  return (text || '').normalize('NFC').trim().toLowerCase();
}

export function formatRecitationCountdown(remainingMs: number): string {
  const safe = Math.max(0, remainingMs);
  if (safe >= 10_000) {
    return `${Math.ceil(safe / 1000)}s`;
  }
  return `${(safe / 1000).toFixed(1)}s`;
}

export function resolveSpeedPresetForSeconds(seconds: number): RecitationSpeedPreset | null {
  const rounded = clampRecitationSeconds(seconds);
  return RECITATION_SPEED_PRESETS.find((p) => p.seconds === rounded) ?? null;
}

export function formatCountdownSpeedLabel(seconds: number): string {
  const clamped = clampRecitationSeconds(seconds);
  const preset = resolveSpeedPresetForSeconds(clamped);
  return preset ? `${preset.labelZh} ${clamped}s` : `${clamped}s`;
}

function isMeaningfulTokenText(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;
  return !PURE_PUNCT_OR_SPACE_RE.test(trimmed);
}

/**
 * Splits a plain `modernPhoneticZh` string (when IAST prosody is unavailable)
 * into atomic syllable units while preserving `₍...₎` consonant subscripts
 * attached to their host Chinese syllable character.
 */
export function tokenizeFallbackPhoneticText(raw: string): string[] {
  const cleaned = (raw || '').replace(/\([^)]*\)/g, '').trim();
  if (!cleaned) return [];

  const segments = parsePhoneticRichSegments(cleaned);
  const tokens: string[] = [];
  let pendingLeadingSub = '';

  for (const seg of segments) {
    if (seg.kind === 'iast') continue;
    if (seg.kind === 'sub') {
      const subText = seg.text.trim();
      if (!subText) continue;
      const wrapped = `₍${subText}₎`;
      // Leading sub at start of word attaches to next character; trailing attaches to previous
      if (tokens.length > 0 && pendingLeadingSub === '' && !tokens[tokens.length - 1].endsWith(' ')) {
        // Decide based on whether previous character came directly before without a separator
        tokens[tokens.length - 1] += wrapped;
      } else {
        pendingLeadingSub += wrapped;
      }
      continue;
    }

    for (const ch of Array.from(seg.text)) {
      if (!isMeaningfulTokenText(ch)) {
        // Separator breaks trailing-sub attachment
        if (tokens.length > 0 && !tokens[tokens.length - 1].endsWith(' ')) {
          tokens[tokens.length - 1] += ' ';
        }
        continue;
      }
      if (tokens.length > 0 && tokens[tokens.length - 1].endsWith(' ')) {
        tokens[tokens.length - 1] = tokens[tokens.length - 1].trimEnd();
      }
      tokens.push(`${pendingLeadingSub}${ch}`);
      pendingLeadingSub = '';
    }
  }

  if (pendingLeadingSub) {
    if (tokens.length > 0) {
      tokens[tokens.length - 1] = `${tokens[tokens.length - 1].trimEnd()}${pendingLeadingSub}`;
    } else {
      tokens.push(pendingLeadingSub);
    }
  }

  return tokens
    .map((t) => t.trim())
    .filter(isMeaningfulTokenText);
}

/**
 * Extracts memorizable atomic units ("字" / syllable / akṣara) from a single verse
 * for the requested script layer.
 */
export function extractRecitationTokensForVerse(
  verse: DharaniVerse,
  verseIdx: number,
  scriptId: RecitationScriptId
): RecitationToken[] {
  const display = resolveTheaterVerseDisplay(verse, false);
  const verseNumber = typeof verse.index === 'number' && verse.index > 0 ? verse.index : verseIdx + 1;
  const out: RecitationToken[] = [];

  const pushToken = (rawText: string, iastToSpeak?: string) => {
    const text = (rawText || '').trim();
    if (!isMeaningfulTokenText(text)) return;
    out.push({
      id: `${verse.id || `v${verseIdx}`}-${scriptId}-${out.length}`,
      text,
      matchKey: normalizeRecitationMatchKey(text),
      verseIdx,
      verseNumber,
      iastToSpeak: iastToSpeak?.trim() || undefined,
    });
  };

  if (scriptId === 'classical') {
    if (!display.classicalZh) return out;
    for (const ch of Array.from(display.classicalZh)) {
      if (isMeaningfulTokenText(ch)) {
        pushToken(ch);
      }
    }
    return out;
  }

  const iastText = display.iast;
  const rawSyllables = iastText ? analyzeSanskritProsody(iastText) : [];

  if (scriptId === 'phonetic') {
    if (!display.modernPhoneticZh && rawSyllables.length === 0) return out;
    if (rawSyllables.length > 0) {
      const enriched = enrichSyllablesWithPhonetics(rawSyllables);
      for (const syl of enriched) {
        const cleanedZh = (syl.modernZh || '').replace(/\([^)]*\)/g, '').trim();
        if (isMeaningfulTokenText(cleanedZh)) {
          pushToken(cleanedZh, syl.iast);
        }
      }
      if (out.length > 0) return out;
    }
    for (const tok of tokenizeFallbackPhoneticText(display.modernPhoneticZh)) {
      pushToken(tok);
    }
    return out;
  }

  if (scriptId === 'iast') {
    if (!iastText) return out;
    if (rawSyllables.length > 0) {
      for (const syl of rawSyllables) {
        pushToken(syl.iast, syl.iast);
      }
      if (out.length > 0) return out;
    }
    for (const word of iastText.split(/\s+/)) {
      const cleanWord = word.replace(/^[,.;:!?'"()|]+|[,.;:!?'"()|]+$/g, '');
      if (isMeaningfulTokenText(cleanWord)) {
        pushToken(cleanWord, cleanWord);
      }
    }
    return out;
  }

  if (scriptId === 'siddham') {
    if (!display.siddham) return out;
    if (rawSyllables.length > 0) {
      const aligned = alignSiddhamAksharasToSyllables(display.siddham, rawSyllables);
      for (const tok of aligned) {
        if (tok.kind === 'token' && isMeaningfulTokenText(tok.text)) {
          pushToken(tok.text, tok.iastToSpeak);
        }
      }
      if (out.length > 0) return out;

      const built = buildSiddhamSyllableTokens(rawSyllables);
      for (const tok of built) {
        if (isMeaningfulTokenText(tok.siddham)) {
          pushToken(tok.siddham, tok.iast);
        }
      }
      if (out.length > 0) return out;
    }
    const matched = display.siddham.match(SIDDHAM_AKSHARA_RE);
    if (matched && matched.length > 0) {
      for (const ak of matched) pushToken(ak);
      return out;
    }
    for (const ch of Array.from(display.siddham)) {
      if (isMeaningfulTokenText(ch)) pushToken(ch);
    }
    return out;
  }

  if (scriptId === 'devanagari') {
    if (!display.devanagari) return out;
    if (rawSyllables.length > 0) {
      const aligned = alignDevanagariAksharasToSyllables(display.devanagari, rawSyllables);
      for (const tok of aligned) {
        if (tok.kind === 'token' && isMeaningfulTokenText(tok.text)) {
          pushToken(tok.text, tok.iastToSpeak);
        }
      }
      if (out.length > 0) return out;

      const built = buildDevanagariSyllableTokens(rawSyllables);
      for (const tok of built) {
        if (isMeaningfulTokenText(tok.devanagari)) {
          pushToken(tok.devanagari, tok.iast);
        }
      }
      if (out.length > 0) return out;
    }
    const matched = display.devanagari.match(DEVANAGARI_AKSHARA_RE);
    if (matched && matched.length > 0) {
      for (const ak of matched) pushToken(ak);
      return out;
    }
    for (const ch of Array.from(display.devanagari)) {
      if (isMeaningfulTokenText(ch)) pushToken(ch);
    }
    return out;
  }

  return out;
}

/**
 * Returns the ordered list of script layers that actually have non-empty memorizable
 * content on this entry (so unavailable scripts like missing 古汉 are never shown).
 */
export function resolveAvailableRecitationScripts(entry: DharaniEntry): RecitationScriptId[] {
  if (!entry || !Array.isArray(entry.verses) || entry.verses.length === 0) {
    return [];
  }
  const found: RecitationScriptId[] = [];
  const sampleCount = Math.min(entry.verses.length, 24);
  for (const def of RECITATION_SCRIPT_DEFS) {
    let hasAny = false;
    for (let i = 0; i < sampleCount; i++) {
      const v = entry.verses[i];
      if (!v) continue;
      const d = resolveTheaterVerseDisplay(v, false);
      const val =
        def.id === 'phonetic'
          ? d.modernPhoneticZh
          : def.id === 'classical'
            ? d.classicalZh
            : def.id === 'iast'
              ? d.iast
              : def.id === 'siddham'
                ? d.siddham
                : d.devanagari;
      if (isMeaningfulTokenText(val)) {
        hasAny = true;
        break;
      }
    }
    if (!hasAny && entry.verses.length > sampleCount) {
      for (let i = sampleCount; i < entry.verses.length; i++) {
        const v = entry.verses[i];
        if (!v) continue;
        const d = resolveTheaterVerseDisplay(v, false);
        const val =
          def.id === 'phonetic'
            ? d.modernPhoneticZh
            : def.id === 'classical'
              ? d.classicalZh
              : def.id === 'iast'
                ? d.iast
                : def.id === 'siddham'
                  ? d.siddham
                  : d.devanagari;
        if (isMeaningfulTokenText(val)) {
          hasAny = true;
          break;
        }
      }
    }
    if (hasAny) {
      found.push(def.id);
    }
  }
  return found;
}

/**
 * Selects the most natural default script for recitation:
 * 1. Explicit user preference if available on this entry
 * 2. Active visible stage layer in priority order (`phonetic` -> `classical` -> `iast` -> `siddham` -> `devanagari`)
 * 3. First available script on this entry
 */
export function resolveDefaultRecitationScript(
  entry: DharaniEntry,
  preferred?: RecitationScriptId | null,
  stageLayers?: Partial<TheaterStageLayerFlags>
): RecitationScriptId | null {
  const available = resolveAvailableRecitationScripts(entry);
  if (available.length === 0) return null;
  if (preferred && available.includes(preferred)) return preferred;

  if (stageLayers) {
    for (const def of RECITATION_SCRIPT_DEFS) {
      if (available.includes(def.id) && stageLayers[def.stageLayerKey]) {
        return def.id;
      }
    }
  }
  return available[0];
}

/**
 * Partitions an entry's verses into flashcard rows according to `unitsPerLine`
 * (or original verse boundaries when `useOriginalVerses` is true).
 */
export function buildRecitationFlashcards(
  entry: DharaniEntry,
  scriptId: RecitationScriptId,
  options: { unitsPerLine: number; useOriginalVerses?: boolean }
): RecitationLineCard[] {
  if (!entry || !Array.isArray(entry.verses) || entry.verses.length === 0) {
    return [];
  }

  const safeUnits = clampRecitationUnits(options.unitsPerLine);

  if (options.useOriginalVerses) {
    const cards: RecitationLineCard[] = [];
    let runningOffset = 0;
    for (let vIdx = 0; vIdx < entry.verses.length; vIdx++) {
      const verse = entry.verses[vIdx];
      if (!verse) continue;
      const tokens = extractRecitationTokensForVerse(verse, vIdx, scriptId);
      if (tokens.length === 0) continue;
      cards.push({
        lineIndex: cards.length,
        tokens,
        verseNumbers: [tokens[0].verseNumber],
        verseIdx: vIdx,
        startTokenOffset: runningOffset,
      });
      runningOffset += tokens.length;
    }
    return cards;
  }

  // Flatten all tokens into one continuous stream and partition into exact `unitsPerLine` chunks
  const allTokens: RecitationToken[] = [];
  for (let vIdx = 0; vIdx < entry.verses.length; vIdx++) {
    const verse = entry.verses[vIdx];
    if (!verse) continue;
    const tokens = extractRecitationTokensForVerse(verse, vIdx, scriptId);
    for (let t = 0; t < tokens.length; t++) {
      allTokens.push(tokens[t]);
    }
  }

  if (allTokens.length === 0) return [];

  const cards: RecitationLineCard[] = [];
  for (let offset = 0; offset < allTokens.length; offset += safeUnits) {
    const slice = allTokens.slice(offset, offset + safeUnits);
    const verseNumSet: number[] = [];
    for (const tok of slice) {
      if (!verseNumSet.includes(tok.verseNumber)) {
        verseNumSet.push(tok.verseNumber);
      }
    }
    cards.push({
      lineIndex: cards.length,
      tokens: slice,
      verseNumbers: verseNumSet,
      verseIdx: slice[0].verseIdx,
      startTokenOffset: offset,
    });
  }

  return cards;
}

/**
 * Maps a token offset from an earlier chunking layout to the closest flashcard index
 * in a newly re-chunked card list (e.g. when user adjusts "每行内容多少").
 */
export function findCardIndexForTokenOffset(
  cards: readonly RecitationLineCard[],
  tokenOffset: number
): number {
  if (cards.length === 0) return 0;
  const safeOffset = Math.max(0, tokenOffset);
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    if (safeOffset >= c.startTokenOffset && safeOffset < c.startTokenOffset + c.tokens.length) {
      return i;
    }
  }
  return cards.length - 1;
}

/**
 * Creates a scrambled bank of draggable tiles for a flashcard line.
 * Guarantees the scrambled sequence differs from the original order whenever
 * at least 2 distinct characters exist in the line.
 */
export function createScrambledTiles(
  tokens: readonly RecitationToken[],
  rng: () => number = Math.random
): RecitationBankTile[] {
  const tiles: RecitationBankTile[] = tokens.map((tok, idx) => ({
    tileId: `tile-${idx}-${tok.id}`,
    text: tok.text,
    matchKey: tok.matchKey,
    originIndex: idx,
  }));

  if (tiles.length < 2) return tiles;

  const hasDistinctValues = tiles.some((t) => t.matchKey !== tiles[0].matchKey);
  const isSameOrder = (arr: readonly RecitationBankTile[]) =>
    arr.every((t, idx) => t.matchKey === tokens[idx].matchKey);

  const shuffleOnce = (arr: RecitationBankTile[]) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.max(0, Math.min(0.9999999, rng())) * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
  };

  for (let attempt = 0; attempt < 12; attempt++) {
    shuffleOnce(tiles);
    if (!hasDistinctValues || !isSameOrder(tiles)) {
      return tiles;
    }
  }

  // Deterministic guarantee when RNG happens to reproduce original order
  if (hasDistinctValues && isSameOrder(tiles)) {
    const swapIdx = tiles.findIndex((t) => t.matchKey !== tiles[0].matchKey);
    if (swapIdx > 0) {
      const tmp = tiles[0];
      tiles[0] = tiles[swapIdx];
      tiles[swapIdx] = tmp;
    }
  }

  return tiles;
}

/**
 * Evaluates placed tiles against the expected tokens of a flashcard line.
 * Compares by normalized text (`matchKey`), so duplicate characters in the
 * same line are freely interchangeable across matching boxes.
 */
export function evaluateRecitationAnswer(
  slots: ReadonlyArray<RecitationBankTile | null>,
  expectedTokens: readonly RecitationToken[]
): RecitationAnswerEvaluation {
  const totalCount = expectedTokens.length;
  const rightIndices: number[] = [];
  const wrongIndices: number[] = [];
  let filledCount = 0;

  for (let i = 0; i < totalCount; i++) {
    const placed = slots[i] ?? null;
    if (!placed) continue;
    filledCount += 1;
    if (placed.matchKey === expectedTokens[i].matchKey) {
      rightIndices.push(i);
    } else {
      wrongIndices.push(i);
    }
  }

  const isComplete = totalCount > 0 && filledCount === totalCount;
  const isAllCorrect = isComplete && wrongIndices.length === 0;

  return {
    filledCount,
    totalCount,
    isComplete,
    isAllCorrect,
    correctCount: rightIndices.length,
    rightIndices,
    wrongIndices,
  };
}

/**
 * Strictly determines whether the current active flashcard's memorization text
 * may be rendered in the UI.
 *
 * - `idle` / `memorizing` / `correct` / `completed` → `true`
 * - `paused` (user clicked Stop during countdown!) → `false` (content MUST disappear!)
 * - `recalling` (countdown reached 0!) → `false` (content MUST disappear!)
 */
export function isActiveFlashcardContentVisible(state: Pick<RecitationSessionState, 'phase'>): boolean {
  return (
    state.phase === 'idle' ||
    state.phase === 'memorizing' ||
    state.phase === 'correct' ||
    state.phase === 'completed'
  );
}

export function createInitialRecitationSession(
  countdownSeconds = DEFAULT_RECITATION_SECONDS,
  initialLineIndex = 0
): RecitationSessionState {
  const totalDurationMs = clampRecitationSeconds(countdownSeconds) * 1000;
  return {
    phase: 'idle',
    pausedFrom: null,
    activeLineIndex: Math.max(0, initialLineIndex),
    totalDurationMs,
    remainingMs: totalDurationMs,
    bankTiles: [],
    slots: [],
    completedLines: [],
    wrongAttemptCount: 0,
    lastCheckHadError: false,
  };
}

function finalizeSlotsPlacement(
  state: RecitationSessionState,
  nextSlots: Array<RecitationBankTile | null>,
  activeCard: RecitationLineCard | null
): RecitationSessionState {
  if (!activeCard) {
    return { ...state, slots: nextSlots, lastCheckHadError: false };
  }
  const evaluation = evaluateRecitationAnswer(nextSlots, activeCard.tokens);
  if (evaluation.isAllCorrect) {
    const completedLines = state.completedLines.includes(state.activeLineIndex)
      ? state.completedLines
      : [...state.completedLines, state.activeLineIndex].sort((a, b) => a - b);
    return {
      ...state,
      phase: 'correct',
      pausedFrom: null,
      slots: nextSlots,
      completedLines,
      lastCheckHadError: false,
    };
  }
  if (evaluation.isComplete) {
    return {
      ...state,
      slots: nextSlots,
      wrongAttemptCount: state.wrongAttemptCount + 1,
      lastCheckHadError: true,
    };
  }
  return {
    ...state,
    slots: nextSlots,
    lastCheckHadError: false,
  };
}

/**
 * Pure state-machine reducer for the entire flashcard recitation workflow.
 */
export function recitationSessionReducer(
  state: RecitationSessionState,
  action: RecitationSessionAction
): RecitationSessionState {
  switch (action.type) {
    case 'START_OR_RESUME': {
      if (action.totalLines <= 0) return state;
      if (state.phase === 'paused') {
        if (state.pausedFrom === 'recalling') {
          return {
            ...state,
            phase: 'recalling',
            pausedFrom: null,
          };
        }
        return {
          ...state,
          phase: 'memorizing',
          pausedFrom: null,
          remainingMs: state.remainingMs > 0 ? state.remainingMs : state.totalDurationMs,
        };
      }
      if (state.phase === 'completed') {
        return {
          ...state,
          phase: 'memorizing',
          pausedFrom: null,
          activeLineIndex: 0,
          remainingMs: state.totalDurationMs,
          bankTiles: [],
          slots: [],
          completedLines: [],
          wrongAttemptCount: 0,
          lastCheckHadError: false,
        };
      }
      if (state.phase === 'idle') {
        const safeLine = Math.max(0, Math.min(action.totalLines - 1, state.activeLineIndex));
        return {
          ...state,
          phase: 'memorizing',
          pausedFrom: null,
          activeLineIndex: safeLine,
          remainingMs: state.totalDurationMs,
          bankTiles: [],
          slots: [],
          lastCheckHadError: false,
        };
      }
      return state;
    }

    case 'STOP_PAUSE': {
      if (state.phase === 'memorizing') {
        return {
          ...state,
          phase: 'paused',
          pausedFrom: 'memorizing',
        };
      }
      if (state.phase === 'recalling') {
        return {
          ...state,
          phase: 'paused',
          pausedFrom: 'recalling',
        };
      }
      return state;
    }

    case 'TICK': {
      if (state.phase !== 'memorizing' || !action.activeCard) return state;
      const delta = Math.max(0, action.deltaMs);
      const nextRemaining = Math.max(0, state.remainingMs - delta);
      if (nextRemaining > 0) {
        return {
          ...state,
          remainingMs: nextRemaining,
        };
      }
      // Countdown hit 0: hide original text and open scrambled drag-and-drop board!
      const scrambled = createScrambledTiles(action.activeCard.tokens, action.rng);
      return {
        ...state,
        phase: 'recalling',
        pausedFrom: null,
        remainingMs: 0,
        bankTiles: scrambled,
        slots: new Array<RecitationBankTile | null>(action.activeCard.tokens.length).fill(null),
        lastCheckHadError: false,
      };
    }

    case 'PLACE_TILE_IN_SLOT': {
      const canEditRecall =
        state.phase === 'recalling' ||
        (state.phase === 'paused' && state.pausedFrom === 'recalling');
      if (!canEditRecall || !action.activeCard) return state;
      const { tileId, slotIndex } = action;
      if (slotIndex < 0 || slotIndex >= state.slots.length) return state;
      const tile = state.bankTiles.find((t) => t.tileId === tileId);
      if (!tile) return state;

      const nextSlots = [...state.slots];
      const existingSlotIdx = nextSlots.findIndex((s) => s?.tileId === tileId);
      const targetOccupant = nextSlots[slotIndex];

      if (existingSlotIdx === slotIndex) {
        return state;
      }
      if (existingSlotIdx >= 0) {
        // Dragging from one box to another box: clean swap!
        nextSlots[existingSlotIdx] = targetOccupant;
        nextSlots[slotIndex] = tile;
      } else {
        // Dragging from bank into target box (any displaced tile automatically returns to bank)
        nextSlots[slotIndex] = tile;
      }
      const activeState: RecitationSessionState =
        state.phase === 'paused' ? { ...state, phase: 'recalling', pausedFrom: null } : state;
      return finalizeSlotsPlacement(activeState, nextSlots, action.activeCard);
    }

    case 'PLACE_TILE_IN_NEXT_EMPTY': {
      const canEditRecall =
        state.phase === 'recalling' ||
        (state.phase === 'paused' && state.pausedFrom === 'recalling');
      if (!canEditRecall || !action.activeCard) return state;
      const tile = state.bankTiles.find((t) => t.tileId === action.tileId);
      if (!tile) return state;
      if (state.slots.some((s) => s?.tileId === action.tileId)) return state;
      const emptyIdx = state.slots.findIndex((s) => s === null);
      if (emptyIdx < 0) return state;
      const nextSlots = [...state.slots];
      nextSlots[emptyIdx] = tile;
      const activeState: RecitationSessionState =
        state.phase === 'paused' ? { ...state, phase: 'recalling', pausedFrom: null } : state;
      return finalizeSlotsPlacement(activeState, nextSlots, action.activeCard);
    }

    case 'REMOVE_FROM_SLOT': {
      const canEditRecall =
        state.phase === 'recalling' ||
        (state.phase === 'paused' && state.pausedFrom === 'recalling');
      if (!canEditRecall) return state;
      if (action.slotIndex < 0 || action.slotIndex >= state.slots.length) return state;
      if (state.slots[action.slotIndex] === null) return state;
      const nextSlots = [...state.slots];
      nextSlots[action.slotIndex] = null;
      return {
        ...state,
        phase: 'recalling',
        pausedFrom: null,
        slots: nextSlots,
        lastCheckHadError: false,
      };
    }

    case 'CLEAR_SLOTS': {
      const canEditRecall =
        state.phase === 'recalling' ||
        (state.phase === 'paused' && state.pausedFrom === 'recalling');
      if (!canEditRecall) return state;
      return {
        ...state,
        phase: 'recalling',
        pausedFrom: null,
        slots: new Array<RecitationBankTile | null>(state.slots.length).fill(null),
        lastCheckHadError: false,
      };
    }

    case 'ADVANCE_AFTER_CORRECT': {
      if (state.phase !== 'correct') return state;
      const nextLine = state.activeLineIndex + 1;
      if (nextLine >= action.totalLines) {
        return {
          ...state,
          phase: 'completed',
          pausedFrom: null,
          remainingMs: 0,
          bankTiles: [],
          slots: [],
          lastCheckHadError: false,
        };
      }
      return {
        ...state,
        phase: 'memorizing',
        pausedFrom: null,
        activeLineIndex: nextLine,
        remainingMs: state.totalDurationMs,
        bankTiles: [],
        slots: [],
        lastCheckHadError: false,
      };
    }

    case 'REMEMORIZE_LINE': {
      return {
        ...state,
        phase: 'memorizing',
        pausedFrom: null,
        remainingMs: state.totalDurationMs,
        bankTiles: [],
        slots: [],
        lastCheckHadError: false,
      };
    }

    case 'SELECT_LINE': {
      if (action.totalLines <= 0) return state;
      const safeLine = Math.max(0, Math.min(action.totalLines - 1, action.lineIndex));
      return {
        ...state,
        phase: action.autoStart ? 'memorizing' : 'idle',
        pausedFrom: null,
        activeLineIndex: safeLine,
        remainingMs: state.totalDurationMs,
        bankTiles: [],
        slots: [],
        lastCheckHadError: false,
      };
    }

    case 'SET_DURATION': {
      const nextTotalMs = clampRecitationSeconds(action.countdownSeconds) * 1000;
      if (nextTotalMs === state.totalDurationMs) return state;
      const isCounting =
        state.phase === 'memorizing' ||
        (state.phase === 'paused' && state.pausedFrom === 'memorizing');
      const nextRemainingMs = isCounting
        ? Math.max(
            200,
            Math.min(
              nextTotalMs,
              Math.round((state.remainingMs / Math.max(1, state.totalDurationMs)) * nextTotalMs)
            )
          )
        : nextTotalMs;
      return {
        ...state,
        totalDurationMs: nextTotalMs,
        remainingMs: nextRemainingMs,
      };
    }

    case 'RESET_FOR_NEW_CARDS': {
      const maxIdx = Math.max(0, action.totalLines - 1);
      const nextIdx = Math.max(0, Math.min(maxIdx, action.nextActiveLineIndex ?? 0));
      return {
        ...state,
        phase: 'idle',
        pausedFrom: null,
        activeLineIndex: nextIdx,
        remainingMs: state.totalDurationMs,
        bankTiles: [],
        slots: [],
        completedLines: [],
        wrongAttemptCount: 0,
        lastCheckHadError: false,
      };
    }

    case 'RESTART_ALL': {
      if (action.totalLines <= 0) return state;
      return {
        ...state,
        phase: action.autoStart ? 'memorizing' : 'idle',
        pausedFrom: null,
        activeLineIndex: 0,
        remainingMs: state.totalDurationMs,
        bankTiles: [],
        slots: [],
        completedLines: [],
        wrongAttemptCount: 0,
        lastCheckHadError: false,
      };
    }

    default:
      return state;
  }
}
