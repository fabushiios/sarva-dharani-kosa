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
  mode: 'neural-vits-48k',
  voice: 'male',
  omDroneActive: false,
  backendOnline: true,
  spriteCount: 612,
  onnxStatus: 'idle',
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
let fallbackProgressSnapshot: PlaybackProgressSnapshot = DEFAULT_PROGRESS_SNAPSHOT;
let fallbackSubscribed = false;
const fallbackMetaListeners = new Set<() => void>();
const fallbackProgressListeners = new Set<(p: PlaybackProgressSnapshot) => void>();

function isPlaybackMetaEqual(a: PlaybackState, b: PlaybackState): boolean {
  return (
    a.isPlaying === b.isPlaying &&
    a.isLoadingAudio === b.isLoadingAudio &&
    a.autoplayBlocked === b.autoplayBlocked &&
    a.error === b.error &&
    a.currentVerseIndex === b.currentVerseIndex &&
    a.currentSyllableIndex === b.currentSyllableIndex &&
    a.currentSyllableInfo === b.currentSyllableInfo &&
    a.currentSyllableClassicalZh === b.currentSyllableClassicalZh &&
    a.currentSyllableModernZh === b.currentSyllableModernZh &&
    a.rate === b.rate &&
    a.loopVerse === b.loopVerse &&
    a.autoScroll === b.autoScroll &&
    a.mode === b.mode &&
    a.voice === b.voice &&
    a.omDroneActive === b.omDroneActive &&
    a.backendOnline === b.backendOnline &&
    a.spriteCount === b.spriteCount &&
    a.activeModel === b.activeModel &&
    a.onnxStatus === b.onnxStatus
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
