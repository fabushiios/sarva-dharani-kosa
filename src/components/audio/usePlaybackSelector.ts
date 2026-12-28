/**
 * src/components/audio/usePlaybackSelector.ts
 *
 * Fine-grained React 19 `useSyncExternalStore` subscription hooks and zero-re-render
 * progress bar binding for `sanskritAudioEngine`:
 * - `usePlaybackMeta()` / `usePlaybackSelector()` subscribe ONLY to discrete metadata
 *   changes (`isPlaying`, `isLoadingAudio`, `currentVerseIndex`, `currentSyllableIndex`,
 *   `voice`, `mode`, `rate`, `loopVerse`, `autoScroll`, `omDroneActive`, `error`),
 *   completely eliminating 20Hz/60Hz full-tree React re-renders during playback!
 * - `usePlaybackProgressBar()` subscribes directly to `subscribePlaybackProgress` and
 *   mutates a leaf DOM element's `transform: scaleX(...)` on the GPU compositor with
 *   0 React commits and 0 main-thread layout thrashing.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  sanskritAudioEngine,
  type PlaybackState,
} from '../../services/audio/sanskritAudioEngine';

export interface PlaybackProgressSnapshot {
  verseProgress: number;
  syllableProgress: number;
  currentVerseIndex: number | null;
  currentEntryId: string | null;
}

type AudioEngineWithSplitChannels = typeof sanskritAudioEngine & {
  subscribePlaybackMeta?: (listener: () => void) => () => void;
  getPlaybackMetaSnapshot?: () => PlaybackState;
  subscribePlaybackCoarseMeta?: (listener: () => void) => () => void;
  getPlaybackCoarseMetaSnapshot?: () => PlaybackState;
  subscribePlaybackProgress?: (
    listener: (p: PlaybackProgressSnapshot) => void
  ) => () => void;
  getPlaybackProgress?: () => PlaybackProgressSnapshot;
};

export const DEFAULT_IDLE_PLAYBACK_STATE: PlaybackState = {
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
  mode: 'programmatic-sanskrit-48k',
  voice: 'male',
  omDroneActive: false,
  backendOnline: true,
  spriteCount: 612,
  onnxStatus: 'idle',
  onnxProgress: {
    voice: 'male',
    status: 'idle',
    phase: 'idle',
    loadedBytes: 0,
    totalBytes: 0,
    percent: 0,
  },
  activePlaybackSource: null,
  articulationPreset: 'classical-siksha',
};

const DEFAULT_PROGRESS_SNAPSHOT: PlaybackProgressSnapshot = {
  verseProgress: 0,
  syllableProgress: 0,
  currentVerseIndex: null,
  currentEntryId: null,
};

const engineExt = sanskritAudioEngine as AudioEngineWithSplitChannels;

// Fallback adapter if a test mock or legacy engine lacks split meta/progress channels
let fallbackMetaSnapshot: PlaybackState = DEFAULT_IDLE_PLAYBACK_STATE;
let fallbackCoarseMetaSnapshot: PlaybackState = DEFAULT_IDLE_PLAYBACK_STATE;
let fallbackProgressSnapshot: PlaybackProgressSnapshot = DEFAULT_PROGRESS_SNAPSHOT;
let fallbackSubscribed = false;
const fallbackMetaListeners = new Set<() => void>();
const fallbackCoarseMetaListeners = new Set<() => void>();
const fallbackProgressListeners = new Set<(p: PlaybackProgressSnapshot) => void>();

function isPlaybackCoarseMetaEqual(a: PlaybackState, b: PlaybackState): boolean {
  return (
    a.isPlaying === b.isPlaying &&
    a.isLoadingAudio === b.isLoadingAudio &&
    a.autoplayBlocked === b.autoplayBlocked &&
    a.error === b.error &&
    a.currentEntryId === b.currentEntryId &&
    a.currentVerseIndex === b.currentVerseIndex &&
    a.rate === b.rate &&
    a.loopVerse === b.loopVerse &&
    a.autoScroll === b.autoScroll &&
    a.mode === b.mode &&
    a.voice === b.voice &&
    a.omDroneActive === b.omDroneActive &&
    a.backendOnline === b.backendOnline &&
    a.spriteCount === b.spriteCount &&
    a.activeModel === b.activeModel &&
    a.onnxStatus === b.onnxStatus &&
    a.activePlaybackSource === b.activePlaybackSource &&
    a.onnxProgress?.percent === b.onnxProgress?.percent &&
    a.onnxProgress?.phase === b.onnxProgress?.phase &&
    a.onnxProgress?.status === b.onnxProgress?.status &&
    a.onnxProgress?.loadedBytes === b.onnxProgress?.loadedBytes &&
    a.onnxProgress?.totalBytes === b.onnxProgress?.totalBytes &&
    a.articulationPreset === b.articulationPreset &&
    a.articulation === b.articulation
  );
}

function isPlaybackMetaEqual(a: PlaybackState, b: PlaybackState): boolean {
  return (
    isPlaybackCoarseMetaEqual(a, b) &&
    a.currentSyllableIndex === b.currentSyllableIndex &&
    a.currentSyllableInfo === b.currentSyllableInfo &&
    a.currentSyllableClassicalZh === b.currentSyllableClassicalZh &&
    a.currentSyllableModernZh === b.currentSyllableModernZh
  );
}

function ensureFallbackSubscription(): void {
  if (fallbackSubscribed || typeof window === 'undefined') return;
  fallbackSubscribed = true;
  sanskritAudioEngine.subscribe((next) => {
    const nextProgress: PlaybackProgressSnapshot = {
      verseProgress: next.verseProgress,
      syllableProgress: next.syllableProgress,
      currentVerseIndex: next.currentVerseIndex,
      currentEntryId: null,
    };
    const progressChanged =
      nextProgress.verseProgress !== fallbackProgressSnapshot.verseProgress ||
      nextProgress.syllableProgress !== fallbackProgressSnapshot.syllableProgress ||
      nextProgress.currentVerseIndex !== fallbackProgressSnapshot.currentVerseIndex;
    fallbackProgressSnapshot = nextProgress;
    if (progressChanged) {
      fallbackProgressListeners.forEach((fn) => fn(nextProgress));
    }

    if (!isPlaybackCoarseMetaEqual(fallbackCoarseMetaSnapshot, next)) {
      fallbackCoarseMetaSnapshot = next;
      fallbackCoarseMetaListeners.forEach((fn) => fn());
    }

    if (!isPlaybackMetaEqual(fallbackMetaSnapshot, next)) {
      fallbackMetaSnapshot = next;
      fallbackMetaListeners.forEach((fn) => fn());
    }
  });
}

function subscribeMetaChannel(listener: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  if (typeof engineExt.subscribePlaybackMeta === 'function') {
    return engineExt.subscribePlaybackMeta(listener);
  }
  ensureFallbackSubscription();
  fallbackMetaListeners.add(listener);
  return () => {
    fallbackMetaListeners.delete(listener);
  };
}

function subscribeCoarseMetaChannel(listener: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  if (typeof engineExt.subscribePlaybackCoarseMeta === 'function') {
    return engineExt.subscribePlaybackCoarseMeta(listener);
  }
  ensureFallbackSubscription();
  fallbackCoarseMetaListeners.add(listener);
  return () => {
    fallbackCoarseMetaListeners.delete(listener);
  };
}

export function getPlaybackMetaSnapshotSafe(): PlaybackState {
  if (typeof window === 'undefined') {
    return DEFAULT_IDLE_PLAYBACK_STATE;
  }
  if (typeof engineExt.getPlaybackMetaSnapshot === 'function') {
    return engineExt.getPlaybackMetaSnapshot();
  }
  ensureFallbackSubscription();
  return fallbackMetaSnapshot;
}

export function getPlaybackCoarseMetaSnapshotSafe(): PlaybackState {
  if (typeof window === 'undefined') {
    return DEFAULT_IDLE_PLAYBACK_STATE;
  }
  if (typeof engineExt.getPlaybackCoarseMetaSnapshot === 'function') {
    return engineExt.getPlaybackCoarseMetaSnapshot();
  }
  ensureFallbackSubscription();
  return fallbackCoarseMetaSnapshot;
}

export function getPlaybackProgressSafe(): PlaybackProgressSnapshot {
  if (typeof window === 'undefined') {
    return DEFAULT_PROGRESS_SNAPSHOT;
  }
  if (typeof engineExt.getPlaybackProgress === 'function') {
    return engineExt.getPlaybackProgress();
  }
  ensureFallbackSubscription();
  return fallbackProgressSnapshot;
}

export function subscribePlaybackProgressSafe(
  listener: (p: PlaybackProgressSnapshot) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  if (typeof engineExt.subscribePlaybackProgress === 'function') {
    return engineExt.subscribePlaybackProgress(listener);
  }
  ensureFallbackSubscription();
  fallbackProgressListeners.add(listener);
  return () => {
    fallbackProgressListeners.delete(listener);
  };
}

/**
 * Subscribe to discrete playback metadata via `useSyncExternalStore`.
 * Never triggers React re-renders on 50ms `verseProgress` / `syllableProgress` ticks!
 */
export function usePlaybackMeta(): PlaybackState {
  return useSyncExternalStore(
    subscribeMetaChannel,
    getPlaybackMetaSnapshotSafe,
    () => DEFAULT_IDLE_PLAYBACK_STATE
  );
}

/**
 * Subscribe ONLY to coarse playback metadata (`isPlaying`, `isLoadingAudio`, `currentVerseIndex`,
 * `rate`, `voice`, `mode`, `onnxStatus`, etc.) — NEVER re-renders on per-syllable ticks (5-10Hz)!
 * Leaf components (`AudioPlayerBar` live readout and the single playing `VerseBlock`) subscribe
 * directly to syllable updates via `usePlaybackSyllable` / `usePlaybackSelector`.
 */
export function usePlaybackCoarseMeta(): PlaybackState {
  return useSyncExternalStore(
    subscribeCoarseMetaChannel,
    getPlaybackCoarseMetaSnapshotSafe,
    () => DEFAULT_IDLE_PLAYBACK_STATE
  );
}

export interface PlaybackSyllableSlice {
  currentSyllableIndex: PlaybackState['currentSyllableIndex'];
  currentSyllableInfo: PlaybackState['currentSyllableInfo'];
  currentSyllableClassicalZh: string;
  currentSyllableModernZh: string;
}

const selectSyllableSlice = (s: PlaybackState): PlaybackSyllableSlice => ({
  currentSyllableIndex: s.currentSyllableIndex,
  currentSyllableInfo: s.currentSyllableInfo,
  currentSyllableClassicalZh: s.currentSyllableClassicalZh,
  currentSyllableModernZh: s.currentSyllableModernZh,
});

const areSyllableSlicesEqual = (a: PlaybackSyllableSlice, b: PlaybackSyllableSlice): boolean =>
  a.currentSyllableIndex === b.currentSyllableIndex &&
  a.currentSyllableInfo === b.currentSyllableInfo &&
  a.currentSyllableClassicalZh === b.currentSyllableClassicalZh &&
  a.currentSyllableModernZh === b.currentSyllableModernZh;

/**
 * Leaf-only subscription to high-frequency per-syllable playback updates.
 * Active ONLY when `enabled` is true (e.g., while chanting is playing).
 */
export function usePlaybackSyllable(enabled: boolean): PlaybackSyllableSlice {
  return usePlaybackSelector(selectSyllableSlice, areSyllableSlicesEqual, enabled);
}

export function shallowEqualObj<T extends Record<string, unknown>>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

/**
 * Subscribe to a derived slice of discrete `PlaybackState` metadata.
 * Only triggers a React state update when `isEqual(prevSlice, nextSlice)` is false.
 */
export function usePlaybackSelector<T>(
  selector: (state: PlaybackState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
  enabled = true
): T {
  const selectorRef = useRef(selector);
  const isEqualRef = useRef(isEqual);
  selectorRef.current = selector;
  isEqualRef.current = isEqual;

  const [slice, setSlice] = useState<T>(() =>
    selector(
      enabled && typeof window !== 'undefined'
        ? getPlaybackMetaSnapshotSafe()
        : DEFAULT_IDLE_PLAYBACK_STATE
    )
  );
  const sliceRef = useRef<T>(slice);
  sliceRef.current = slice;

  useEffect(() => {
    if (!enabled) return;
    const sync = () => {
      const nextSlice = selectorRef.current(getPlaybackMetaSnapshotSafe());
      if (!isEqualRef.current(sliceRef.current, nextSlice)) {
        sliceRef.current = nextSlice;
        setSlice(nextSlice);
      }
    };
    sync();
    return subscribeMetaChannel(sync);
  }, [enabled]);

  return slice;
}

/**
 * Zero-re-render GPU progress bar hook: binds a progress fill element directly
 * to `sanskritAudioEngine.subscribePlaybackProgress` and animates via
 * `transform: scaleX(...)` without triggering React commits or layout reflow.
 */
export function usePlaybackProgressBar(
  barRef: React.RefObject<HTMLDivElement | null>,
  options: {
    active: boolean;
    verseIndex?: number | null;
    minFraction?: number;
    fallbackFraction?: number;
  }
): void {
  const { active, verseIndex = null, minFraction = 0.04, fallbackFraction = 0 } = options;

  useEffect(() => {
    const applyScale = (rawProgress: number) => {
      const el = barRef.current;
      if (!el) return;
      const clamped = Math.min(1, Math.max(minFraction, rawProgress));
      el.style.transform = `scaleX(${clamped.toFixed(4)})`;
    };

    if (!active) {
      const el = barRef.current;
      if (el) {
        const clamped = Math.min(1, Math.max(0, fallbackFraction));
        el.style.transform = `scaleX(${clamped.toFixed(4)})`;
      }
      return;
    }

    const current = getPlaybackProgressSafe();
    if (verseIndex === null || current.currentVerseIndex === verseIndex) {
      applyScale(current.verseProgress || fallbackFraction);
    } else {
      applyScale(fallbackFraction);
    }

    return subscribePlaybackProgressSafe((p) => {
      if (verseIndex !== null && p.currentVerseIndex !== verseIndex) return;
      applyScale(p.verseProgress);
    });
  }, [barRef, active, verseIndex, minFraction, fallbackFraction]);
}
