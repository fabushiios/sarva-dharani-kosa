/**
 * src/components/audio/useHanPlaybackSelector.ts
 *
 * Fine-grained React 19 `useSyncExternalStore` subscription hooks for `hanSutraAudioEngine`
 * (mirrors `usePlaybackSelector.ts` for Classical Sanskrit):
 * - `useHanPlaybackCoarseMeta()` subscribes ONLY to coarse metadata changes (`isPlaying`,
 *   `isLoadingClause`, `activeClauseIndex`, `activeParaIndex`, `mode`, `rate`, `articulation`,
 *   `modelProgress`, `error`) — NEVER triggers React re-renders on per-character or progress ticks!
 * - `useHanActiveChar()` is a leaf-only hook subscribed strictly inside the focal text component
 *   (`TheaterLiveFocalVerse` or `HanSutraRecitationBar` live readout) so only the tiny leaf node
 *   updates when the spoken Han character advances.
 * - `subscribeHanProgressSafe()` / `getHanProgressSafe()` drive 60fps GPU `scaleX` progress bars
 *   with zero React commits.
 */

import { useSyncExternalStore } from 'react';
import {
  hanSutraAudioEngine,
  type HanActiveCharSnapshot,
  type HanProgressSnapshot,
  type HanSutraPlaybackState,
} from '../../services/audio/hanSutraAudioEngine';
import { DEFAULT_HAN_ARTICULATION } from '../../core/chinese/hanPhoneticBlueprint';

const DEFAULT_HAN_COARSE_STATE: HanSutraPlaybackState = {
  scriptureId: null,
  scriptureTitle: '',
  isPlaying: false,
  isLoadingClause: false,
  mode: 'programmatic-han-48k',
  voice: 'matcha-studio',
  articulationPreset: 'broadcast-pure',
  articulation: DEFAULT_HAN_ARTICULATION,
  rate: 1.0,
  autoScroll: true,
  loopParagraph: false,
  activeParaIndex: null,
  activeClauseIndex: null,
  totalClauses: 0,
  activeClauseText: '',
  activeCharIndex: null,
  progressFraction: 0,
  activeG2p: null,
  modelProgress: {
    status: 'idle',
    loadedBytes: 0,
    totalBytes: 36_460_000,
    percent: 0,
    backend: 'wasm',
    modelLabel: 'Matcha-Vocos 播音女声 (34.8MB)',
  },
  error: null,
};

const DEFAULT_HAN_CHAR_SNAPSHOT: HanActiveCharSnapshot = {
  scriptureId: null,
  activeClauseIndex: null,
  activeParaIndex: null,
  activeCharIndex: null,
  isPlaying: false,
};

const DEFAULT_HAN_PROGRESS_SNAPSHOT: HanProgressSnapshot = {
  scriptureId: null,
  activeClauseIndex: null,
  progressFraction: 0,
  isPlaying: false,
};

function subscribeCoarseSafe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  return hanSutraAudioEngine.subscribeCoarseMeta(listener);
}

function getCoarseSnapshotSafe(): HanSutraPlaybackState {
  if (typeof window === 'undefined') return DEFAULT_HAN_COARSE_STATE;
  return hanSutraAudioEngine.getCoarseMetaSnapshot();
}

function subscribeCharSafe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  return hanSutraAudioEngine.subscribeCharMeta(listener);
}

function getCharSnapshotSafe(): HanActiveCharSnapshot {
  if (typeof window === 'undefined') return DEFAULT_HAN_CHAR_SNAPSHOT;
  return hanSutraAudioEngine.getCharMetaSnapshot();
}

const NOOP_SUBSCRIBE = () => () => {};
const GET_IDLE_CHAR = () => DEFAULT_HAN_CHAR_SNAPSHOT;

/**
 * Subscribe ONLY to coarse Han recitation metadata.
 * Parent views (like 10k-line `DouyinMantraTheater`) incur ZERO re-renders during a clause!
 */
export function useHanPlaybackCoarseMeta(): HanSutraPlaybackState {
  return useSyncExternalStore(
    subscribeCoarseSafe,
    getCoarseSnapshotSafe,
    () => DEFAULT_HAN_COARSE_STATE
  );
}

/**
 * Leaf-only hook returning the active 0-based token index inside `g2p.tokens` for the
 * currently playing Han clause. Active ONLY when `enabled` is true.
 */
export function useHanActiveChar(
  enabled: boolean,
  scriptureId?: string | null,
  clauseIndex?: number | null
): number | null {
  const snap = useSyncExternalStore(
    enabled ? subscribeCharSafe : NOOP_SUBSCRIBE,
    enabled ? getCharSnapshotSafe : GET_IDLE_CHAR,
    GET_IDLE_CHAR
  );
  if (!enabled || !snap.isPlaying) return null;
  if (scriptureId !== undefined && scriptureId !== null && snap.scriptureId !== scriptureId) {
    return null;
  }
  if (clauseIndex !== undefined && clauseIndex !== null && snap.activeClauseIndex !== clauseIndex) {
    return null;
  }
  return snap.activeCharIndex;
}

export function getHanProgressSafe(): HanProgressSnapshot {
  if (typeof window === 'undefined') return DEFAULT_HAN_PROGRESS_SNAPSHOT;
  return hanSutraAudioEngine.getProgressSnapshot();
}

export function subscribeHanProgressSafe(
  listener: (snap: HanProgressSnapshot) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  return hanSutraAudioEngine.subscribeProgress(listener);
}
