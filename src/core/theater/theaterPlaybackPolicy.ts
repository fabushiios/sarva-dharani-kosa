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
