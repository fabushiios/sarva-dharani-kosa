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
  // followed by diverse round-robin interleaved chantable entries across ALL loaded databases.
  if (pinnedEntry && isPlayable(pinnedEntry)) {
    pushUnique(pinnedEntry);
  }
  const picks = resolveCuratedClassicPicks(allEntries);
  for (const p of picks) {
    if (isPlayable(p.entry)) pushUnique(p.entry);
  }

  // Group remaining playable entries by database so the Jingxuan Home feed showcases
  // Fangshan, GRETIL, Taisho, Shingon, Dunhuang, Nepal, 84000, etc. side-by-side.
  const buckets = new Map<DatabaseGroupId, DharaniEntry[]>();
  const preferredOrder: DatabaseGroupId[] = [
    ...(activeDatabaseId !== 'all' ? [activeDatabaseId] : []),
    'gretil_canon',
    'db1_fangshan',
    'db2_taisho_ext',
    'db15_shingon_visiblemantra',
    'db13_jp_mikkyo_siddham',
    'db3_dsbc_gretil',
    'db4_84000',
    'db16_sanskrit_tantra_ext',
    'db7_cudl_hidas',
    'db11_idp_dunhuang',
    'db12_muktabodha_ochs',
  ];
  for (const e of allEntries) {
    if (seen.has(e.id) || !isPlayable(e)) continue;
    const db = resolveEntryDatabaseId(e);
    let list = buckets.get(db);
    if (!list) {
      list = [];
      buckets.set(db, list);
    }
    if (list.length < 60) {
      list.push(e);
    }
  }
  // Prefer already-hydrated multi-verse entries at the front of each bucket
  for (const list of buckets.values()) {
    list.sort((a, b) => {
      const aHydrated = a.verses.length > 0 ? 1 : 0;
      const bHydrated = b.verses.length > 0 ? 1 : 0;
      if (aHydrated !== bHydrated) return bHydrated - aHydrated;
      return estimatedVerseCount(b) - estimatedVerseCount(a);
    });
  }
  const orderedDbs: DatabaseGroupId[] = [
    ...preferredOrder.filter((id, i) => preferredOrder.indexOf(id) === i && buckets.has(id)),
    ...Array.from(buckets.keys()).filter((id) => !preferredOrder.includes(id)),
  ];
  const cursors = new Map<DatabaseGroupId, number>();
  let progressed = true;
  while (out.length < 500 && progressed) {
    progressed = false;
    for (const db of orderedDbs) {
      if (out.length >= 500) break;
      const list = buckets.get(db);
      const idx = cursors.get(db) ?? 0;
      if (list && idx < list.length) {
        pushUnique(list[idx]);
        cursors.set(db, idx + 1);
        progressed = true;
      }
    }
  }
  if (out.length === 0 && pinnedEntry) {
    pushUnique(pinnedEntry);
  }
  return out;
}

export interface WheelAccumulatorState {
  accumY: number;
  lastEventTs: number;
  lastTriggerTs: number;
}

/**
 * Normalizes mouse-wheel and macOS trackpad wheel events into crisp single-mantra
 * next/prev transitions:
 * - Handles small macOS trackpad pixel deltas (2..15px) via cumulative summation.
 * - Handles classic mouse wheel ticks (line mode or ±100px) immediately.
 * - Enforces a cooldown window after each trigger to absorb macOS momentum inertia.
 */
export function accumulateWheelMantraDelta(
  state: WheelAccumulatorState,
  event: { deltaX: number; deltaY: number; deltaMode?: number; now: number },
  opts?: { thresholdPx?: number; cooldownMs?: number; idleResetMs?: number }
): 'next' | 'prev' | null {
  const thresholdPx = opts?.thresholdPx ?? 32;
  const cooldownMs = opts?.cooldownMs ?? 520;
  const idleResetMs = opts?.idleResetMs ?? 180;

  let dy = event.deltaY;
  if (event.deltaMode === 1) dy *= 32;
  else if (event.deltaMode === 2) dy *= 400;

  if (!Number.isFinite(dy) || dy === 0) return null;
  if (Math.abs(event.deltaX) > Math.abs(dy) * 1.4) return null;

  const { now } = event;
  if (now - state.lastTriggerTs < cooldownMs) {
    state.lastEventTs = now;
    state.accumY = 0;
    return null;
  }

  if (now - state.lastEventTs > idleResetMs || (state.accumY !== 0 && Math.sign(state.accumY) !== Math.sign(dy))) {
    state.accumY = 0;
  }

  state.lastEventTs = now;
  state.accumY += dy;

  if (Math.abs(state.accumY) >= thresholdPx) {
    const dir: 'next' | 'prev' = state.accumY > 0 ? 'next' : 'prev';
    state.accumY = 0;
    state.lastTriggerTs = now;
    return dir;
  }

  return null;
}
