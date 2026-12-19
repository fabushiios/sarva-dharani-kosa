import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import {
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';
import {
  canChantDharaniEntry,
  resolveEffectiveVerseFields,
} from '../provenance/fieldProvenance';
import { resolveCuratedClassicPicks } from '../reader/readingPresentation';
import { getCatalogStubHint } from '../corpus/catalogIndexTypes';

export type TheaterFeedChannel = 'recommend' | 'classics' | 'database' | 'bookmarks';

export interface TheaterChannelMeta {
  id: TheaterFeedChannel;
  labelZh: string;
  shortLabelZh: string;
}

export const THEATER_CHANNELS: readonly TheaterChannelMeta[] = [
  { id: 'recommend', labelZh: '推荐剧场', shortLabelZh: '推荐' },
  { id: 'classics', labelZh: '经典名咒', shortLabelZh: '名咒' },
  { id: 'database', labelZh: '当前经库', shortLabelZh: '本库' },
  { id: 'bookmarks', labelZh: '我的收藏', shortLabelZh: '收藏' },
] as const;

export interface TheaterVerseDisplay {
  siddham: string;
  devanagari: string;
  iast: string;
  modernPhoneticZh: string;
  classicalZh: string;
  meaningZh: string;
}

export function resolveTheaterVerseDisplay(
  verse: DharaniVerse,
  showBracketIast = false
): TheaterVerseDisplay {
  const eff = resolveEffectiveVerseFields(verse, showBracketIast);
  return {
    siddham: eff.siddhamText.trim(),
    devanagari: eff.devanagariText.trim(),
    iast: eff.iastText.trim(),
    modernPhoneticZh: eff.modernPhoneticZh.trim(),
    classicalZh:
      eff.classicalTranslitOrigin !== 'derived-reference'
        ? eff.classicalTranslitZh.trim()
        : '',
    meaningZh: (verse.meaningZh || '').trim(),
  };
}

/**
 * Builds an ordered, deduplicated swipeable playlist of mantras for the
 * Douyin-style Immersive Mantra Theater.
 * Guarantees instant zero-jank startup even when only FIRST_SCREEN_CORPUS is loaded,
 * and seamlessly scales to all 14,522 entries as cloud shards hydrate.
 */
export function buildTheaterFeedPlaylist(params: {
  channel: TheaterFeedChannel;
  allEntries: DharaniEntry[];
  activeDatabaseId: DatabaseGroupId | 'all';
  bookmarkedIds: ReadonlySet<string>;
  pinnedEntry?: DharaniEntry | null;
}): DharaniEntry[] {
  const { channel, allEntries, activeDatabaseId, bookmarkedIds, pinnedEntry } = params;
  const out: DharaniEntry[] = [];
  const seen = new Set<string>();

  const pushUnique = (e: DharaniEntry | undefined | null) => {
    if (!e || seen.has(e.id)) return;
    seen.add(e.id);
    out.push(e);
  };

  const estimatedVerseCount = (e: DharaniEntry) =>
    e.verses.length > 0 ? e.verses.length : (getCatalogStubHint(e)?.verseCount ?? 0);

  const isPlayable = (e: DharaniEntry) => {
    if (e.verses.length > 0) return canChantDharaniEntry(e);
    const stubHint = getCatalogStubHint(e);
    return Boolean(stubHint && stubHint.verseCount > 0 && stubHint.hasSanskrit);
  };

  if (channel === 'bookmarks') {
    for (const e of allEntries) {
      if (bookmarkedIds.has(e.id)) pushUnique(e);
    }
    if (pinnedEntry && bookmarkedIds.has(pinnedEntry.id)) {
      pushUnique(pinnedEntry);
    }
    return out;
  }

  if (channel === 'classics') {
    const picks = resolveCuratedClassicPicks(allEntries);
    for (const p of picks) pushUnique(p.entry);
    // Append substantive GRETIL / Sanskrit classics after curated picks
    for (const e of allEntries) {
      if (out.length >= 80) break;
      if (!isPlayable(e)) continue;
      const db = resolveEntryDatabaseId(e);
      if (db === 'gretil_canon' || db === 'db15_shingon_visiblemantra' || db === 'db1_fangshan') {
        if (estimatedVerseCount(e) >= 2) pushUnique(e);
      }
    }
    return out;
  }

  if (channel === 'database') {
    for (const e of allEntries) {
      if (!isPlayable(e)) continue;
      if (activeDatabaseId === 'all' || resolveEntryDatabaseId(e) === activeDatabaseId) {
        pushUnique(e);
      }
    }
    if (pinnedEntry && !seen.has(pinnedEntry.id)) {
      if (
        activeDatabaseId === 'all' ||
        resolveEntryDatabaseId(pinnedEntry) === activeDatabaseId
      ) {
        out.unshift(pinnedEntry);
      }
    }
    return out;
  }

  // Default: 'recommend' — Curated classics first (with flagship pinned at index 0 if selected),
  // followed by rich chantable entries from active DB and across all databases.
  if (pinnedEntry && isPlayable(pinnedEntry)) {
    pushUnique(pinnedEntry);
  }
  const picks = resolveCuratedClassicPicks(allEntries);
  for (const p of picks) {
    if (isPlayable(p.entry)) pushUnique(p.entry);
  }
  for (const e of allEntries) {
    if (out.length >= 300) break;
    if (!isPlayable(e)) continue;
    if (resolveEntryDatabaseId(e) === activeDatabaseId && estimatedVerseCount(e) >= 2) {
      pushUnique(e);
    }
  }
  for (const e of allEntries) {
    if (out.length >= 500) break;
    if (!isPlayable(e)) continue;
    if (estimatedVerseCount(e) >= 2) {
      pushUnique(e);
    }
  }
  if (out.length === 0 && pinnedEntry) {
    pushUnique(pinnedEntry);
  }
  return out;
}
