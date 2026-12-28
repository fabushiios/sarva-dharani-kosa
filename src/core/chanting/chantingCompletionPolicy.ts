/**
 * src/core/chanting/chantingCompletionPolicy.ts
 *
 * Pure completion rules when the user finishes reciting the final line of a mantra/sutra
 * in Chanting Mode ("念诵模式"):
 *
 * 1. Finishing recitation NEVER auto-opens the export modal or auto-starts video encoding;
 *    export only opens and encodes when the user explicitly triggers Export.
 * 2. When auto-advance ("连播") is enabled AND the current entry belongs to a multi-entry
 *    sutra collection ("合集") with a remaining chantable episode, automatically switch to
 *    the next episode in that collection and continue reciting seamlessly.
 * 3. Otherwise (auto-advance off, standalone entry outside any collection, or final episode
 *    of the collection), stop capture cleanly without opening the export modal.
 */

import type { DharaniEntry } from '../../types/kosaTypes';
import { resolveTheaterCardKind } from '../theater/theaterCardKind';
import type { TheaterSutraCollection } from '../theater/theaterSmartFacets';

export interface ChantingCompletionContext {
  /** Whether the theater's "连播" (auto-advance) switch is enabled */
  autoAdvance: boolean;
  /** Resolved same-sutra collection (合集) for the current entry, if any */
  currentSutraCollection: TheaterSutraCollection | null;
  /** Currently active entry ID */
  currentEntryId: string;
}

export type ChantingCompletionAction =
  | {
      kind: 'advance-collection';
      nextEpisode: DharaniEntry;
      nextEpisodeIndex: number;
      collectionEpisodes: DharaniEntry[];
      collectionTitleZh: string;
      totalCount: number;
    }
  | {
      kind: 'complete-without-export';
    };

/**
 * Resolves the next chantable episode in the current sutra collection (合集), if any.
 * Returns null if the entry is not in a collection or is already on the final episode.
 */
export function findNextChantableCollectionEpisode(
  collection: TheaterSutraCollection | null,
  currentEntryId: string
): { episode: DharaniEntry; index: number } | null {
  if (!collection || collection.episodes.length < 2) return null;
  const locatedIdx = collection.episodes.findIndex((e) => e.id === currentEntryId);
  const startIdx = locatedIdx >= 0 ? locatedIdx : collection.currentIndex;
  if (startIdx < 0) return null;

  for (let i = startIdx + 1; i < collection.episodes.length; i++) {
    const candidate = collection.episodes[i];
    if (!candidate || candidate.id === currentEntryId) continue;
    if (resolveTheaterCardKind(candidate) === 'image-folio') continue;
    return { episode: candidate, index: i };
  }
  return null;
}

/**
 * Decides what happens when the user finishes reciting the final segment of the current entry.
 * Never returns an automatic export action — video/audio export is strictly manual.
 */
export function resolveChantingCompletionAction(
  ctx: ChantingCompletionContext
): ChantingCompletionAction {
  if (!ctx.autoAdvance || !ctx.currentSutraCollection) {
    return { kind: 'complete-without-export' };
  }
  const next = findNextChantableCollectionEpisode(
    ctx.currentSutraCollection,
    ctx.currentEntryId
  );
  if (!next) {
    return { kind: 'complete-without-export' };
  }
  return {
    kind: 'advance-collection',
    nextEpisode: next.episode,
    nextEpisodeIndex: next.index,
    collectionEpisodes: ctx.currentSutraCollection.episodes,
    collectionTitleZh:
      ctx.currentSutraCollection.tag.shortLabelZh || ctx.currentSutraCollection.tag.labelZh,
    totalCount: ctx.currentSutraCollection.totalCount,
  };
}

/**
 * Guards continuous-chanting ("连播") collection handoff so the newly arrived episode is only
 * bound into `LiveChantingController` once hydration has settled AND the stage focus & active
 * chanting target are strictly aligned at the opening sentence (`verseIdx === 0, segmentIdx === 0`).
 */
export function isCollectionEpisodeChantingTargetReady(params: {
  targetEntryId: string;
  currentEntryId: string;
  stageEntryId: string;
  isHydratingFullText: boolean;
  isWaitingCloudMantraHydration?: boolean;
  focusVerseIdx: number;
  focusSegmentIdx: number;
  activeTarget: { verseIdx: number; segmentIdx: number } | null;
}): boolean {
  if (params.targetEntryId !== params.currentEntryId) return false;
  if (params.stageEntryId !== params.currentEntryId) return false;
  if (params.isHydratingFullText || params.isWaitingCloudMantraHydration) return false;
  if (params.focusVerseIdx !== 0 || params.focusSegmentIdx !== 0) return false;
  if (!params.activeTarget) return false;
  return params.activeTarget.verseIdx === 0 && params.activeTarget.segmentIdx === 0;
}

