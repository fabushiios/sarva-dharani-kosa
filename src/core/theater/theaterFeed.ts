import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import {
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';
import {
  resolveLightVerseDisplayFields,
} from '../provenance/fieldProvenanceCore';
import { resolveCuratedClassicPicks } from '../reader/readingPresentation';
import { getCatalogStubHint } from '../corpus/catalogIndexTypes';
import {
  ALL_32_DATABASE_IDS,
  CBETA_THEATER_STARTER_ITEMS,
  buildLightweightCanonCardEntry,
} from './theaterCardKind';

export type TheaterFeedChannel = 'recommend' | 'database' | 'bookmarks';

export interface TheaterChannelMeta {
  id: TheaterFeedChannel;
  labelZh: string;
  shortLabelZh: string;
}

export const THEATER_CHANNELS: readonly TheaterChannelMeta[] = [
  { id: 'recommend', labelZh: '推荐剧场', shortLabelZh: '推荐' },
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
  const eff = resolveLightVerseDisplayFields(verse, showBracketIast);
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

const CANON_ENTRIES_CACHE = new WeakMap<readonly CanonCatalogItem[], DharaniEntry[]>();
let cachedStarterCanonEntries: DharaniEntry[] | null = null;

/**
 * Converts curated flagship CBETA scriptures + hydrated full CBETA catalog (5,043 scriptures)
 * into lightweight Douyin Video Card entries (`canon-scripture-*`), cached per catalog reference.
 */
export function buildCanonTheaterEntries(
  canonCatalog?: readonly CanonCatalogItem[]
): DharaniEntry[] {
  if (!canonCatalog || canonCatalog.length === 0) {
    if (!cachedStarterCanonEntries) {
      cachedStarterCanonEntries = CBETA_THEATER_STARTER_ITEMS.map(buildLightweightCanonCardEntry);
    }
    return cachedStarterCanonEntries;
  }

  const hit = CANON_ENTRIES_CACHE.get(canonCatalog);
  if (hit) return hit;

  const out: DharaniEntry[] = [];
  const seen = new Set<string>();
  const catalogById = new Map<string, CanonCatalogItem>();
  for (let i = 0; i < canonCatalog.length; i++) {
    catalogById.set(canonCatalog[i].id, canonCatalog[i]);
  }

  // Flagship well-known sutras always appear first (using full catalog metadata if present)
  for (let i = 0; i < CBETA_THEATER_STARTER_ITEMS.length; i++) {
    const starter = CBETA_THEATER_STARTER_ITEMS[i];
    const merged: CanonCatalogItem = catalogById.get(starter.id) ?? starter;
    seen.add(merged.id);
    out.push(buildLightweightCanonCardEntry(merged));
  }

  for (let i = 0; i < canonCatalog.length; i++) {
    const item = canonCatalog[i];
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(buildLightweightCanonCardEntry(item));
  }

  CANON_ENTRIES_CACHE.set(canonCatalog, out);
  return out;
}

/**
 * Builds an ordered, deduplicated swipeable playlist of Douyin Video Cards across
 * ALL 32 databases — spanning Sanskrit mantras, Classical Chinese Buddhist sutras
 * (CBETA / Koryo / Fangshan / Taisho), IIIF manuscript & iconography image galleries
 * (SAT Zuzoubu / Kokusho / Kyoto RMDA / UTokyo / CUDL / IDP / OTDO), and multilingual
 * primary sources (Tibetan / Pali / Gandhari / Lexicons).
 */
export function buildTheaterFeedPlaylist(params: {
  channel: TheaterFeedChannel;
  allEntries: DharaniEntry[];
  activeDatabaseId: DatabaseGroupId | 'all';
  bookmarkedIds: ReadonlySet<string>;
  pinnedEntry?: DharaniEntry | null;
  canonCatalog?: readonly CanonCatalogItem[];
}): DharaniEntry[] {
  const { channel, allEntries, activeDatabaseId, bookmarkedIds, pinnedEntry, canonCatalog } =
    params;
  const out: DharaniEntry[] = [];
  const seen = new Set<string>();

  const pushUnique = (e: DharaniEntry | undefined | null) => {
    if (!e || seen.has(e.id)) return;
    seen.add(e.id);
    out.push(e);
  };

  const estimatedVerseCount = (e: DharaniEntry) => {
    const stubCount = getCatalogStubHint(e)?.verseCount ?? 0;
    return Math.max(e.verses.length, stubCount);
  };

  // Universal hydration-invariant displayability predicate:
  // EVERY valid record across ALL 32 databases can now be presented as a Douyin Video Card —
  // whether Sanskrit mantra, Classical Chinese sutra original text, IIIF manuscript/iconography
  // image gallery, or Tibetan/Pali/Gandhari/Lexicon original text.
  const isPlayable = (e: DharaniEntry): boolean => {
    if (!e || !e.id) return false;
    return Boolean(
      (e.titleZh && e.titleZh.trim()) ||
        (e.titleSanskritIast && e.titleSanskritIast.trim()) ||
        e.verses.length > 0
    );
  };

  const canonEntries = buildCanonTheaterEntries(canonCatalog);

  if (channel === 'bookmarks') {
    for (const e of allEntries) {
      if (bookmarkedIds.has(e.id)) pushUnique(e);
    }
    for (const ce of canonEntries) {
      if (bookmarkedIds.has(ce.id)) pushUnique(ce);
    }
    if (pinnedEntry && bookmarkedIds.has(pinnedEntry.id)) {
      pushUnique(pinnedEntry);
    }
    return out;
  }

  if (channel === 'database') {
    if (activeDatabaseId === 'cbeta_canon') {
      if (pinnedEntry && resolveEntryDatabaseId(pinnedEntry) === 'cbeta_canon') {
        pushUnique(pinnedEntry);
      }
      for (const ce of canonEntries) {
        pushUnique(ce);
      }
      return out;
    }

    for (const e of allEntries) {
      if (!isPlayable(e)) continue;
      if (activeDatabaseId === 'all' || resolveEntryDatabaseId(e) === activeDatabaseId) {
        pushUnique(e);
      }
    }
    if (activeDatabaseId === 'all') {
      for (let i = 0; i < Math.min(canonEntries.length, 48); i++) {
        pushUnique(canonEntries[i]);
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
  // followed by diverse round-robin interleaved entries across ALL 32 databases (mantras,
  // Classical Chinese CBETA/Koryo sutras, SAT/Kokusho/UTokyo/CUDL image folios, and multi-script texts).
  if (pinnedEntry && isPlayable(pinnedEntry)) {
    pushUnique(pinnedEntry);
  }
  const picks = resolveCuratedClassicPicks(allEntries);
  for (const p of picks) {
    if (isPlayable(p.entry)) pushUnique(p.entry);
  }

  const buckets = new Map<DatabaseGroupId, DharaniEntry[]>();
  const preferredOrder: DatabaseGroupId[] = [
    ...(activeDatabaseId !== 'all' ? [activeDatabaseId] : []),
    ...ALL_32_DATABASE_IDS,
  ];

  // Seed CBETA Classical Chinese scriptures bucket so ancient Chinese classics appear right in Recommend
  const cbetaBucket: DharaniEntry[] = [];
  for (let i = 0; i < Math.min(canonEntries.length, 48); i++) {
    if (!seen.has(canonEntries[i].id)) {
      cbetaBucket.push(canonEntries[i]);
    }
  }
  if (cbetaBucket.length > 0) {
    buckets.set('cbeta_canon', cbetaBucket);
  }

  for (const e of allEntries) {
    if (seen.has(e.id) || !isPlayable(e)) continue;
    const db = resolveEntryDatabaseId(e);
    let list = buckets.get(db);
    if (!list) {
      list = [];
      buckets.set(db, list);
    }
    if (list.length < 48) {
      list.push(e);
    }
  }

  // Deterministic hydration-invariant sort: hydrating a visible card NEVER jumps or swaps
  // cards in the Discovery grid!
  for (const [db, list] of buckets.entries()) {
    if (db === 'cbeta_canon') continue; // Preserve flagship sutra ordering (Heart/Diamond/Amitabha/Lotus...)
    list.sort((a, b) => {
      const diff = estimatedVerseCount(b) - estimatedVerseCount(a);
      if (diff !== 0) return diff;
      return a.id.localeCompare(b.id);
    });
  }

  const orderedDbs: DatabaseGroupId[] = [
    ...preferredOrder.filter((id, i) => preferredOrder.indexOf(id) === i && buckets.has(id)),
    ...Array.from(buckets.keys()).filter((id) => !preferredOrder.includes(id)),
  ];

  const cursors = new Map<DatabaseGroupId, number>();
  let progressed = true;
  while (out.length < 640 && progressed) {
    progressed = false;
    for (const db of orderedDbs) {
      if (out.length >= 640) break;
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
