/**
 * src/components/audio/usePlaybackSelector.ts
 *
 * Fine-grained subscription hooks for `sanskritAudioEngine` so 60fps audio ticks
 * (`syllableProgress`, `verseProgress`, `currentSyllableIndex`) ONLY re-render
 * the bottom `AudioPlayerBar` and the single actively playing `VerseBlock` —
 * never `App`, `Header`, `SidebarFilter`, `DharaniReader`, or idle `VerseBlock`s.
 */
import { useEffect, useRef, useState } from 'react';
import {
  sanskritAudioEngine,
  type PlaybackState,
} from '../../services/audio/sanskritAudioEngine';

export const DEFAULT_IDLE_PLAYBACK_STATE: PlaybackState = {
  isPlaying: false,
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
};

let latestSnapshot: PlaybackState = DEFAULT_IDLE_PLAYBACK_STATE;
let engineSubscribed = false;
const subscribers = new Set<(state: PlaybackState) => void>();

function ensureEngineSubscription(): void {
  if (engineSubscribed || typeof window === 'undefined') return;
  engineSubscribed = true;
  sanskritAudioEngine.subscribe((next) => {
    latestSnapshot = next;
    subscribers.forEach((fn) => fn(next));
  });
}

export function getLatestPlaybackSnapshot(): PlaybackState {
  ensureEngineSubscription();
  return latestSnapshot;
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
 * Subscribe to a derived slice of `PlaybackState`.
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
    selector(enabled && typeof window !== 'undefined' ? getLatestPlaybackSnapshot() : DEFAULT_IDLE_PLAYBACK_STATE)
  );
  const sliceRef = useRef<T>(slice);
  sliceRef.current = slice;

  useEffect(() => {
    if (!enabled) return;
    ensureEngineSubscription();
    const sync = (nextState: PlaybackState) => {
      const nextSlice = selectorRef.current(nextState);
      if (!isEqualRef.current(sliceRef.current, nextSlice)) {
        sliceRef.current = nextSlice;
        setSlice(nextSlice);
      }
    };
    sync(latestSnapshot);
    subscribers.add(sync);
    return () => {
      subscribers.delete(sync);
    };
  }, [enabled]);

  return slice;
}
