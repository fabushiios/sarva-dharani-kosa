/**
 * src/core/theater/theaterPlaybackPolicy.ts
 *
 * Pure playback-preservation rules for manual line dragging, progress scrubbing,
 * verse stepping, and mantra/entry switching in DouyinMantraTheater.
 *
 * Core UX contract:
 * 1. If the user has paused playback (or playback is currently idle), manually dragging
 *    to change lines or switch content MUST NOT auto-start playback on release; playback
 *    only resumes when the user explicitly clicks/taps play.
 * 2. If playback is actively playing (or actively loading/pending playback without a
 *    manual pause), dragging lines or switching content seamlessly continues auto-play.
 * 3. Natural end-of-entry auto-advance ("连播") uses `autoplayMode: 'force'` so it
 *    continues seamlessly even though the just-finished track's `isPlaying` flipped false.
 */

export type TheaterEntryAutoplayMode = 'preserve' | 'force' | 'none';

export interface TheaterPlaybackActivitySnapshot {
  isManuallyPaused: boolean;
  isActivelyPlaying: boolean;
  isLoadingPlayback: boolean;
  hasPendingAutoplayForEntry: boolean;
}

export function isTheaterPlaybackActive(snapshot: TheaterPlaybackActivitySnapshot): boolean {
  if (snapshot.isManuallyPaused) return false;
  return Boolean(
    snapshot.isActivelyPlaying ||
      snapshot.isLoadingPlayback ||
      snapshot.hasPendingAutoplayForEntry
  );
}

export function shouldAutoplayAfterLineSeek(
  params: TheaterPlaybackActivitySnapshot & {
    recitationMode: boolean;
    chantingMode: boolean;
    wasPlayingWhenDragStarted?: boolean;
  }
): boolean {
  if (params.recitationMode || params.chantingMode) return false;
  if (params.isManuallyPaused) return false;
  return Boolean(isTheaterPlaybackActive(params) || params.wasPlayingWhenDragStarted);
}

export function shouldAutoplayAfterEntryTransition(
  params: TheaterPlaybackActivitySnapshot & {
    autoplayMode?: TheaterEntryAutoplayMode;
    audioUnlocked: boolean;
  }
): boolean {
  const mode = params.autoplayMode ?? 'preserve';
  if (mode === 'none') return false;
  if (params.isManuallyPaused) return false;
  if (mode === 'force') {
    return Boolean(params.audioUnlocked);
  }
  return isTheaterPlaybackActive(params);
}

export interface EntryScopedFocusState {
  entryId: string;
  verseIdx: number;
  segmentIdx: number;
}

export interface PendingInitialVerseTarget {
  entryId: string;
  verseIdx: number;
}

/**
 * Synchronously resolves the active `(verseIdx, segmentIdx)` for `currentEntryId` during render.
 *
 * Guarantees that the previous entry's verse/segment index NEVER leaks onto the first render of
 * a newly selected entry (for example, switching from a 12-verse mantra at verse 12 to a 10-verse
 * mantra in continuous chanting "连播" mode must immediately target verse 0, segment 0 instead of
 * clamping the stale index 11 to verse 9).
 */
export function resolveEntryScopedFocus(params: {
  focusState: EntryScopedFocusState;
  currentEntryId: string;
  stageVersesCount: number;
  pendingInitialVerse?: PendingInitialVerseTarget | null;
}): { verseIdx: number; segmentIdx: number; isStaleEntry: boolean } {
  const { focusState, currentEntryId, stageVersesCount, pendingInitialVerse } = params;
  if (focusState.entryId === currentEntryId) {
    return {
      verseIdx: focusState.verseIdx,
      segmentIdx: focusState.segmentIdx,
      isStaleEntry: false,
    };
  }
  if (pendingInitialVerse && pendingInitialVerse.entryId === currentEntryId) {
    const clamped =
      stageVersesCount > 0
        ? Math.max(0, Math.min(stageVersesCount - 1, pendingInitialVerse.verseIdx))
        : Math.max(0, pendingInitialVerse.verseIdx);
    return { verseIdx: clamped, segmentIdx: 0, isStaleEntry: true };
  }
  return { verseIdx: 0, segmentIdx: 0, isStaleEntry: true };
}

/**
 * Safely clamps an entry-scoped focus position if hydrated verses arrive shorter than the
 * user's current verse index on the SAME entry. Strictly no-ops whenever `focusState.entryId`
 * or `stageEntryId` does not match `currentEntryId`, so card switches can never be overwritten
 * with `stageVersesCount - 1`.
 */
export function clampEntryScopedFocus(
  focusState: EntryScopedFocusState,
  currentEntryId: string,
  stageEntryId: string,
  stageVersesCount: number
): EntryScopedFocusState {
  if (
    focusState.entryId !== currentEntryId ||
    stageEntryId !== currentEntryId ||
    stageVersesCount <= 0
  ) {
    return focusState;
  }
  if (focusState.verseIdx >= stageVersesCount) {
    return { ...focusState, verseIdx: stageVersesCount - 1 };
  }
  if (focusState.verseIdx < 0) {
    return { ...focusState, verseIdx: 0 };
  }
  return focusState;
}

