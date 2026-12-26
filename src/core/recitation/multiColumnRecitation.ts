/**
 * src/core/recitation/multiColumnRecitation.ts
 *
 * Pure multi-column recitation state machine synchronized 1-to-1 with the user's
 * active Theater script layer switches (`悉昙` / `拼读` / `IAST` / `古汉` / `天城` / `释义`).
 *
 * Design invariants:
 * 1. Whichever script switches the user keeps ON are the EXACT columns recited.
 *    Turning a layer switch OFF immediately skips that column without losing progress
 *    in the other active columns.
 * 2. Tapping the screen starts/stops memorization: stopping during countdown hides
 *    all focal columns immediately (anti-peek) and freezes `remainingMs`; resuming
 *    re-shows all active columns and continues from the exact remaining time.
 * 3. When countdown reaches 0, every active non-empty column transitions into
 *    `recalling` with its own target drop slots (in `.theater-mv-focal-zone`) and
 *    scrambled candidate tiles (in `.is-next-zone` directly underneath each column).
 * 4. Completing every active non-empty column correctly transitions to `correct`,
 *    then seamlessly advances to the next line in the exact same manner as chanting.
 */

import type { TheaterScriptLayerId } from '../theater/theaterInterlinear';
import {
  clampRecitationSeconds,
  createScrambledTiles,
  evaluateRecitationAnswer,
  type RecitationBankTile,
  type RecitationPhase,
  type RecitationToken,
} from './recitationEngine';
import type { MultiColumnRecitationCard } from './recitationStageWindow';

export type RecitationColumnKey = TheaterScriptLayerId | 'unified';

export interface ColumnRecallState {
  layerId: RecitationColumnKey;
  slots: Array<RecitationBankTile | null>;
  bankTiles: RecitationBankTile[];
  isComplete: boolean;
  isCorrect: boolean;
  wrongIndices: number[];
  lastCheckHadError: boolean;
}

export interface MultiColumnRecitationState {
  phase: RecitationPhase;
  pausedFrom: 'memorizing' | 'recalling' | null;
  remainingMs: number;
  totalDurationMs: number;
  columns: Partial<Record<RecitationColumnKey, ColumnRecallState>>;
  wrongAttemptCount: number;
  completedLineCount: number;
}

export type MultiColumnRecitationAction =
  | { type: 'START_OR_RESUME' }
  | { type: 'STOP_PAUSE' }
  | {
      type: 'TICK';
      deltaMs: number;
      card: MultiColumnRecitationCard | null;
      rng?: () => number;
    }
  | {
      type: 'SYNC_ACTIVE_LAYERS';
      card: MultiColumnRecitationCard | null;
      rng?: () => number;
    }
  | {
      type: 'PLACE_TILE_IN_SLOT';
      layerId: RecitationColumnKey;
      tileId: string;
      slotIndex: number;
      card: MultiColumnRecitationCard | null;
    }
  | {
      type: 'PLACE_TILE_IN_NEXT_EMPTY';
      layerId: RecitationColumnKey;
      tileId: string;
      card: MultiColumnRecitationCard | null;
    }
  | {
      type: 'REMOVE_FROM_SLOT';
      layerId: RecitationColumnKey;
      slotIndex: number;
    }
  | {
      type: 'CLEAR_SLOTS';
      layerId?: RecitationColumnKey;
    }
  | { type: 'REMEMORIZE_LINE' }
  | { type: 'SET_DURATION'; countdownSeconds: number }
  | { type: 'RESET_FOR_LINE'; autoStart?: boolean }
  | { type: 'MARK_COMPLETED' }
  | { type: 'RESTART_ALL'; autoStart?: boolean };

export function createInitialMultiColumnRecitationState(
  countdownSeconds: number
): MultiColumnRecitationState {
  const durationMs = clampRecitationSeconds(countdownSeconds) * 1000;
  return {
    phase: 'idle',
    pausedFrom: null,
    remainingMs: durationMs,
    totalDurationMs: durationMs,
    columns: {},
    wrongAttemptCount: 0,
    completedLineCount: 0,
  };
}

export function isMultiColumnContentVisible(state: MultiColumnRecitationState): boolean {
  return state.phase === 'idle' || state.phase === 'memorizing' || state.phase === 'correct';
}

/**
 * Only hide the focal memorization content when the user pauses BEFORE the countdown finishes
 * (anti-peek). Pausing AFTER the countdown ends (`pausedFrom === 'recalling'`) never hides the
 * drop boxes or candidate tiles.
 */
export function shouldMaskMultiColumnFocalContent(state: MultiColumnRecitationState): boolean {
  return state.phase === 'paused' && state.pausedFrom === 'memorizing';
}

export function isMultiColumnRecallBoardVisible(state: MultiColumnRecitationState): boolean {
  return (
    state.phase === 'recalling' ||
    (state.phase === 'paused' && state.pausedFrom === 'recalling')
  );
}

export function getExpectedTokensForColumnKey(
  card: MultiColumnRecitationCard | null,
  colKey: RecitationColumnKey
): RecitationToken[] {
  if (!card) return [];
  if (colKey === 'unified') {
    return card.unifiedExpectedTokens ?? [];
  }
  return card.tokensByLayer[colKey] ?? [];
}

export function getRequiredRecallLayers(
  card: MultiColumnRecitationCard | null
): RecitationColumnKey[] {
  if (!card) return [];
  if (card.layoutMode === 'unified') {
    return (card.unifiedExpectedTokens?.length ?? 0) > 0 ? ['unified'] : [];
  }
  return card.activeLayers.filter((layerId) => (card.tokensByLayer[layerId]?.length ?? 0) > 0);
}

export function createColumnRecallState(
  layerId: RecitationColumnKey,
  tokens: readonly RecitationToken[],
  rng: () => number = Math.random
): ColumnRecallState {
  return {
    layerId,
    slots: new Array<RecitationBankTile | null>(tokens.length).fill(null),
    bankTiles: createScrambledTiles(tokens, rng),
    isComplete: false,
    isCorrect: false,
    wrongIndices: [],
    lastCheckHadError: false,
  };
}

export function buildAllColumnsRecallState(
  card: MultiColumnRecitationCard | null,
  rng: () => number = Math.random
): Partial<Record<RecitationColumnKey, ColumnRecallState>> {
  const columns: Partial<Record<RecitationColumnKey, ColumnRecallState>> = {};
  if (!card) return columns;
  const required = getRequiredRecallLayers(card);
  for (const colKey of required) {
    const tokens = getExpectedTokensForColumnKey(card, colKey);
    if (tokens.length > 0) {
      columns[colKey] = createColumnRecallState(colKey, tokens, rng);
    }
  }
  return columns;
}

export function areAllActiveColumnsCorrect(
  columns: Partial<Record<RecitationColumnKey, ColumnRecallState>>,
  card: MultiColumnRecitationCard | null
): boolean {
  const required = getRequiredRecallLayers(card);
  if (required.length === 0) return false;
  return required.every((layerId) => Boolean(columns[layerId]?.isCorrect));
}

function evaluateAndCommitColumnSlots(
  state: MultiColumnRecitationState,
  layerId: RecitationColumnKey,
  nextSlots: Array<RecitationBankTile | null>,
  card: MultiColumnRecitationCard | null
): MultiColumnRecitationState {
  const col = state.columns[layerId];
  const expectedTokens = getExpectedTokensForColumnKey(card, layerId);
  if (!col || expectedTokens.length === 0) return state;

  const evalRes = evaluateRecitationAnswer(nextSlots, expectedTokens);
  const hadError = evalRes.isComplete && !evalRes.isAllCorrect;

  const updatedCol: ColumnRecallState = {
    ...col,
    slots: nextSlots,
    isComplete: evalRes.isComplete,
    isCorrect: evalRes.isComplete && evalRes.isAllCorrect,
    wrongIndices: evalRes.isComplete ? evalRes.wrongIndices : [],
    lastCheckHadError: hadError,
  };

  const nextColumns: Partial<Record<RecitationColumnKey, ColumnRecallState>> = {
    ...state.columns,
    [layerId]: updatedCol,
  };

  if (areAllActiveColumnsCorrect(nextColumns, card)) {
    return {
      ...state,
      phase: 'correct',
      pausedFrom: null,
      columns: nextColumns,
      completedLineCount: state.completedLineCount + 1,
    };
  }

  return {
    ...state,
    columns: nextColumns,
    wrongAttemptCount: hadError ? state.wrongAttemptCount + 1 : state.wrongAttemptCount,
  };
}

export function multiColumnRecitationReducer(
  state: MultiColumnRecitationState,
  action: MultiColumnRecitationAction
): MultiColumnRecitationState {
  switch (action.type) {
    case 'START_OR_RESUME': {
      if (state.phase === 'idle') {
        return {
          ...state,
          phase: 'memorizing',
          pausedFrom: null,
          remainingMs: state.totalDurationMs,
          columns: {},
        };
      }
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
          remainingMs: state.totalDurationMs,
          columns: {},
          wrongAttemptCount: 0,
          completedLineCount: 0,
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
      if (state.phase !== 'memorizing') return state;
      const delta = Math.max(0, action.deltaMs);
      const nextRem = Math.max(0, state.remainingMs - delta);
      if (nextRem > 0) {
        return {
          ...state,
          remainingMs: nextRem,
        };
      }
      const required = getRequiredRecallLayers(action.card);
      if (required.length === 0) {
        // Guard if every script layer is currently toggled off: hold cleanly in idle
        return {
          ...state,
          phase: 'idle',
          pausedFrom: null,
          remainingMs: state.totalDurationMs,
          columns: {},
        };
      }
      return {
        ...state,
        phase: 'recalling',
        pausedFrom: null,
        remainingMs: 0,
        columns: buildAllColumnsRecallState(action.card, action.rng),
      };
    }

    case 'SYNC_ACTIVE_LAYERS': {
      if (!isMultiColumnRecallBoardVisible(state)) {
        return state;
      }
      if (!action.card) return state;
      const required = getRequiredRecallLayers(action.card);
      if (required.length === 0) return state;

      let changed = false;
      const nextColumns: Partial<Record<RecitationColumnKey, ColumnRecallState>> = {
        ...state.columns,
      };
      for (const colKey of required) {
        const expected = getExpectedTokensForColumnKey(action.card, colKey);
        const existing = nextColumns[colKey];
        if (!existing || existing.slots.length !== expected.length) {
          nextColumns[colKey] = createColumnRecallState(colKey, expected, action.rng);
          changed = true;
        } else if (colKey === 'unified') {
          // Refresh composite matchKey/text live without wiping placed slots when toggling layers mid-recall
          let tileMetadataChanged = false;
          const refreshedBank = existing.bankTiles.map((tile) => {
            const target = expected[tile.originIndex];
            if (!target) return tile;
            if (tile.text !== target.text || tile.matchKey !== target.matchKey) {
              tileMetadataChanged = true;
              return { ...tile, text: target.text, matchKey: target.matchKey };
            }
            return tile;
          });
          if (tileMetadataChanged) {
            const tileById = new Map(refreshedBank.map((t) => [t.tileId, t]));
            const refreshedSlots = existing.slots.map((s) =>
              s ? tileById.get(s.tileId) ?? s : null
            );
            const evalRes = evaluateRecitationAnswer(refreshedSlots, expected);
            nextColumns[colKey] = {
              ...existing,
              bankTiles: refreshedBank,
              slots: refreshedSlots,
              isComplete: evalRes.isComplete,
              isCorrect: evalRes.isComplete && evalRes.isAllCorrect,
              wrongIndices: evalRes.isComplete ? evalRes.wrongIndices : [],
              lastCheckHadError: evalRes.isComplete && !evalRes.isAllCorrect,
            };
            changed = true;
          }
        }
      }

      if (areAllActiveColumnsCorrect(nextColumns, action.card)) {
        return {
          ...state,
          phase: 'correct',
          pausedFrom: null,
          columns: nextColumns,
          completedLineCount: state.completedLineCount + 1,
        };
      }

      return changed ? { ...state, columns: nextColumns } : state;
    }

    case 'PLACE_TILE_IN_SLOT': {
      if (!isMultiColumnRecallBoardVisible(state)) return state;
      const col = state.columns[action.layerId];
      if (!col || action.slotIndex < 0 || action.slotIndex >= col.slots.length) return state;

      const tile = col.bankTiles.find((t) => t.tileId === action.tileId);
      if (!tile) return state;

      const nextSlots = [...col.slots];
      const existingIdx = nextSlots.findIndex((s) => s?.tileId === tile.tileId);
      const displaced = nextSlots[action.slotIndex];

      if (existingIdx === action.slotIndex) return state;
      if (existingIdx !== -1) {
        nextSlots[existingIdx] = displaced;
      }
      nextSlots[action.slotIndex] = tile;

      const activeState: MultiColumnRecitationState =
        state.phase === 'paused' ? { ...state, phase: 'recalling', pausedFrom: null } : state;
      return evaluateAndCommitColumnSlots(activeState, action.layerId, nextSlots, action.card);
    }

    case 'PLACE_TILE_IN_NEXT_EMPTY': {
      if (!isMultiColumnRecallBoardVisible(state)) return state;
      const col = state.columns[action.layerId];
      if (!col) return state;
      if (col.slots.some((s) => s?.tileId === action.tileId)) return state;

      const tile = col.bankTiles.find((t) => t.tileId === action.tileId);
      if (!tile) return state;

      const emptyIdx = col.slots.findIndex((s) => s === null);
      if (emptyIdx === -1) return state;

      const nextSlots = [...col.slots];
      nextSlots[emptyIdx] = tile;

      const activeState: MultiColumnRecitationState =
        state.phase === 'paused' ? { ...state, phase: 'recalling', pausedFrom: null } : state;
      return evaluateAndCommitColumnSlots(activeState, action.layerId, nextSlots, action.card);
    }

    case 'REMOVE_FROM_SLOT': {
      if (!isMultiColumnRecallBoardVisible(state)) return state;
      const col = state.columns[action.layerId];
      if (!col || action.slotIndex < 0 || action.slotIndex >= col.slots.length) return state;
      if (col.slots[action.slotIndex] === null) return state;

      const nextSlots = [...col.slots];
      nextSlots[action.slotIndex] = null;

      return {
        ...state,
        phase: 'recalling',
        pausedFrom: null,
        columns: {
          ...state.columns,
          [action.layerId]: {
            ...col,
            slots: nextSlots,
            isComplete: false,
            isCorrect: false,
            wrongIndices: [],
            lastCheckHadError: false,
          },
        },
      };
    }

    case 'CLEAR_SLOTS': {
      if (!isMultiColumnRecallBoardVisible(state)) return state;
      if (action.layerId) {
        const col = state.columns[action.layerId];
        if (!col) return state;
        return {
          ...state,
          phase: 'recalling',
          pausedFrom: null,
          columns: {
            ...state.columns,
            [action.layerId]: {
              ...col,
              slots: new Array<RecitationBankTile | null>(col.slots.length).fill(null),
              isComplete: false,
              isCorrect: false,
              wrongIndices: [],
              lastCheckHadError: false,
            },
          },
        };
      }
      const cleared: Partial<Record<RecitationColumnKey, ColumnRecallState>> = {};
      for (const [k, col] of Object.entries(state.columns)) {
        if (!col) continue;
        cleared[k as RecitationColumnKey] = {
          ...col,
          slots: new Array<RecitationBankTile | null>(col.slots.length).fill(null),
          isComplete: false,
          isCorrect: false,
          wrongIndices: [],
          lastCheckHadError: false,
        };
      }
      return {
        ...state,
        phase: 'recalling',
        pausedFrom: null,
        columns: cleared,
      };
    }

    case 'REMEMORIZE_LINE': {
      return {
        ...state,
        phase: 'memorizing',
        pausedFrom: null,
        remainingMs: state.totalDurationMs,
        columns: {},
      };
    }

    case 'SET_DURATION': {
      const nextDurationMs = clampRecitationSeconds(action.countdownSeconds) * 1000;
      if (nextDurationMs === state.totalDurationMs) return state;
      if (
        state.phase === 'memorizing' ||
        (state.phase === 'paused' && state.pausedFrom === 'memorizing')
      ) {
        const ratio =
          state.totalDurationMs > 0
            ? Math.max(0, Math.min(1, state.remainingMs / state.totalDurationMs))
            : 1;
        return {
          ...state,
          totalDurationMs: nextDurationMs,
          remainingMs: Math.max(200, Math.round(nextDurationMs * ratio)),
        };
      }
      return {
        ...state,
        totalDurationMs: nextDurationMs,
        remainingMs: state.phase === 'idle' ? nextDurationMs : state.remainingMs,
      };
    }

    case 'RESET_FOR_LINE': {
      return {
        ...state,
        phase: action.autoStart ? 'memorizing' : 'idle',
        pausedFrom: null,
        remainingMs: state.totalDurationMs,
        columns: {},
      };
    }

    case 'MARK_COMPLETED': {
      return {
        ...state,
        phase: 'completed',
        pausedFrom: null,
        remainingMs: 0,
        columns: {},
      };
    }

    case 'RESTART_ALL': {
      return {
        ...state,
        phase: action.autoStart ? 'memorizing' : 'idle',
        pausedFrom: null,
        remainingMs: state.totalDurationMs,
        columns: {},
        wrongAttemptCount: 0,
        completedLineCount: 0,
      };
    }

    default:
      return state;
  }
}
