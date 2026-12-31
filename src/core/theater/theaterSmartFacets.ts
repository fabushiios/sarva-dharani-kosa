/**
 * src/core/theater/theaterSmartFacets.ts
 *
 * Bridges the Intensive Reading (精读) Smart Directory Facets Engine (`smartDirectoryFacets.ts`)
 * into ALL Douyin Mantra Theater surfaces:
 *   1. Discovery Home Level-2 Smart Filter Bar (e.g., clicking 房山石经 -> 62 sutras & 9 families,
 *      with multi-row expansion, kind switching, and CBETA collection pills)
 *   2. Clickable Smart Tags on every Discovery card, Search card, and Fullscreen caption
 *      (replacing legacy hardcoded merit labels like 息灾护身 / 消业灭罪)
 *   3. Fullscreen Sutra Collection (合集) resolution for multi-mantra scriptures (同一部经的多个咒语)
 *   4. Smart-tag-aware Search recall & related facet sub-chips for TheaterSearchResultsView
 */
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import {
  DATABASE_CATALOG_LIST,
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';
import {
  buildCanonCatalogSmartFacets,
  buildDirectorySmartFacets,
  filterSmartFacetTags,
  foldFacetZh,
  getFastSingleCanonItemSmartTags,
  getFastSingleEntrySmartTags,
  warmCanonItemClassificationsAsync,
  warmEntryBaseClassificationsAsync,
  type DirectorySmartFacetsResult,
  type SmartFacetKind,
  type SmartFacetTag,
} from '../catalog/smartDirectoryFacets';
import {
  CBETA_THEATER_STARTER_ITEMS,
  buildLightweightCanonCardEntry,
} from './theaterCardKind';
import { buildCanonTheaterEntries } from './theaterFeedPlaylist';

export type CbetaCollectionCode = 'all' | 'T' | 'X' | 'F' | 'J';

export const CBETA_THEATER_COLLECTION_PILLS: ReadonlyArray<{
  id: CbetaCollectionCode;
  labelZh: string;
}> = [
  { id: 'all', labelZh: '全藏' },
  { id: 'T', labelZh: '大正藏 T' },
  { id: 'X', labelZh: '续藏 X' },
  { id: 'F', labelZh: '房山 F' },
  { id: 'J', labelZh: '嘉兴 J' },
] as const;

export const THEATER_FACET_KIND_LABELS: Record<SmartFacetKind, string> = {
  sutra: '经典',
  family: '法系',
  collection: '子集',
};

export interface TheaterClickableSmartTag {
  id: string;
  labelZh: string;
  shortLabelZh: string;
  kind: SmartFacetKind;
  searchQuery: string;
  subLabel?: string;
  count?: number;
}

export interface TheaterSutraCollection {
  tag: SmartFacetTag;
  dbId: DatabaseGroupId;
  dbLabelZh: string;
  episodes: DharaniEntry[];
  currentIndex: number;
  totalCount: number;
}

const KNOWN_DATABASE_ID_SET: ReadonlySet<string> = new Set(
  DATABASE_CATALOG_LIST.map((db) => db.id)
);

export function isDatabaseCategoryId(category: string): category is DatabaseGroupId {
  return KNOWN_DATABASE_ID_SET.has(category);
}

export function resolveSmartTagSearchQuery(
  tag: Pick<SmartFacetTag, 'labelZh' | 'shortLabelZh'>
): string {
  return (tag.labelZh || tag.shortLabelZh || '').trim();
}

export function formatSmartFacetPillLabel(tag: Pick<SmartFacetTag, 'labelZh' | 'shortLabelZh'>): string {
  const fullChars = Array.from(tag.labelZh);
  return fullChars.length <= 10 ? tag.labelZh : tag.shortLabelZh;
}

// ============================================================================
// WeakMap-cached Per-Database Buckets & Facets (O(1) warm lookup per card)
// ============================================================================

interface PoolFacetIndex {
  dbBuckets: Map<DatabaseGroupId, DharaniEntry[]>;
  dbFacets: Map<DatabaseGroupId, DirectorySmartFacetsResult>;
  globalFacets: DirectorySmartFacetsResult | null;
}

const POOL_FACET_INDEX_CACHE = new WeakMap<DharaniEntry[], PoolFacetIndex>();
const NON_CANON_POOL_CACHE = new WeakMap<DharaniEntry[], DharaniEntry[]>();

function getOrCreatePoolFacetIndex(allEntries: DharaniEntry[]): PoolFacetIndex {
  const cached = POOL_FACET_INDEX_CACHE.get(allEntries);
  if (cached) return cached;

  const dbBuckets = new Map<DatabaseGroupId, DharaniEntry[]>();
  for (let i = 0; i < allEntries.length; i++) {
    const e = allEntries[i];
    if (!e || e.id.startsWith('canon-scripture-')) continue;
    const dbId = resolveEntryDatabaseId(e);
    let bucket = dbBuckets.get(dbId);
    if (!bucket) {
      bucket = [];
      dbBuckets.set(dbId, bucket);
    }
    bucket.push(e);
  }

  const index: PoolFacetIndex = {
    dbBuckets,
    dbFacets: new Map(),
    globalFacets: null,
  };
  POOL_FACET_INDEX_CACHE.set(allEntries, index);
  return index;
}

function getNonCanonEntries(allEntries: DharaniEntry[]): DharaniEntry[] {
  const hit = NON_CANON_POOL_CACHE.get(allEntries);
  if (hit) return hit;
  const out = allEntries.filter((e) => e && !e.id.startsWith('canon-scripture-'));
  NON_CANON_POOL_CACHE.set(allEntries, out);
  return out;
}

export function getDbScopedSmartFacets(
  allEntries: DharaniEntry[],
  dbId: DatabaseGroupId
): { entries: DharaniEntry[]; facets: DirectorySmartFacetsResult } {
  const index = getOrCreatePoolFacetIndex(allEntries);
  const bucket = index.dbBuckets.get(dbId) || [];
  let facets = index.dbFacets.get(dbId);
  if (!facets) {
    facets = buildDirectorySmartFacets({
      entries: bucket,
      activeDatabaseId: dbId,
    });
    index.dbFacets.set(dbId, facets);
  }
  return { entries: bucket, facets };
}

export function getGlobalSmartFacets(allEntries: DharaniEntry[]): DirectorySmartFacetsResult {
  const index = getOrCreatePoolFacetIndex(allEntries);
  if (!index.globalFacets) {
    index.globalFacets = buildDirectorySmartFacets({
      entries: getNonCanonEntries(allEntries),
      activeDatabaseId: 'all',
    });
  }
  return index.globalFacets;
}

const CANON_FILTERED_COL_CACHE = new WeakMap<
  readonly CanonCatalogItem[],
  Map<CbetaCollectionCode, CanonCatalogItem[]>
>();

function getEffectiveCanonCatalogItems(
  canonCatalog?: readonly CanonCatalogItem[],
  cbetaCollection: CbetaCollectionCode = 'all'
): CanonCatalogItem[] {
  const base: readonly CanonCatalogItem[] =
    canonCatalog && canonCatalog.length > 0 ? canonCatalog : CBETA_THEATER_STARTER_ITEMS;
  let byCol = CANON_FILTERED_COL_CACHE.get(base);
  if (!byCol) {
    byCol = new Map();
    CANON_FILTERED_COL_CACHE.set(base, byCol);
  }
  const hit = byCol.get(cbetaCollection);
  if (hit) return hit;
  const filtered =
    cbetaCollection === 'all'
      ? Array.from(base)
      : base.filter((item) => {
          const col = (item.collection || '').toUpperCase();
          if (col === cbetaCollection) return true;
          return item.id.toUpperCase().startsWith(cbetaCollection);
        });
  byCol.set(cbetaCollection, filtered);
  return filtered;
}

export function getCanonSmartFacets(
  canonCatalog?: readonly CanonCatalogItem[],
  cbetaCollection: CbetaCollectionCode = 'all'
): DirectorySmartFacetsResult {
  const items = getEffectiveCanonCatalogItems(canonCatalog, cbetaCollection);
  return buildCanonCatalogSmartFacets(items);
}

// ============================================================================
// 1. Discovery Home Level-2 Smart Facets Resolution & Filtering
// ============================================================================

export interface TheaterCategorySmartFacetsResult {
  facets: DirectorySmartFacetsResult;
  availableKinds: SmartFacetKind[];
  defaultKind: SmartFacetKind;
}

const EMPTY_FACETS: DirectorySmartFacetsResult = {
  tags: [],
  tagById: new Map(),
  entryIdsByTag: new Map(),
  primaryTagByEntryId: new Map(),
  tagsByEntryId: new Map(),
  kindCounts: { sutra: 0, family: 0, collection: 0 },
};

export function resolveTheaterCategorySmartFacets(params: {
  category: string;
  categoryEntries: DharaniEntry[];
  allEntries: DharaniEntry[];
  canonCatalog?: readonly CanonCatalogItem[];
  cbetaCollection?: CbetaCollectionCode;
}): TheaterCategorySmartFacetsResult {
  const {
    category,
    categoryEntries,
    allEntries,
    canonCatalog,
    cbetaCollection = 'all',
  } = params;

  if (category === 'all') {
    return {
      facets: EMPTY_FACETS,
      availableKinds: [],
      defaultKind: 'sutra',
    };
  }

  let facets: DirectorySmartFacetsResult;
  if (category === 'cbeta_canon') {
    facets = getCanonSmartFacets(canonCatalog, cbetaCollection);
  } else if (isDatabaseCategoryId(category)) {
    if (category === 'db2_taisho_ext' && categoryEntries.length > 0) {
      facets = buildDirectorySmartFacets({
        entries: categoryEntries,
        activeDatabaseId: category,
      });
    } else {
      facets = getDbScopedSmartFacets(allEntries, category).facets;
    }
  } else {
    // Media kind tabs (kind_han_sutra / kind_image_folio / kind_source_text)
    const nonCanon = categoryEntries.filter((e) => !e.id.startsWith('canon-scripture-'));
    if (category === 'kind_han_sutra' && nonCanon.length < 6) {
      facets = getCanonSmartFacets(canonCatalog, 'all');
    } else {
      facets = buildDirectorySmartFacets({
        entries: nonCanon.length > 0 ? nonCanon : categoryEntries,
        activeDatabaseId: 'all',
      });
    }
  }

  const order: SmartFacetKind[] =
    category === 'cbeta_canon'
      ? ['sutra', 'family', 'collection']
      : ['sutra', 'family', 'collection'];
  const availableKinds = order.filter((k) => facets.kindCounts[k] > 0);
  const defaultKind: SmartFacetKind = availableKinds[0] ?? 'sutra';

  return {
    facets,
    availableKinds,
    defaultKind,
  };
}

export function filterDiscoveryEntriesBySmartFacet(params: {
  entries: DharaniEntry[];
  category: string;
  facets: DirectorySmartFacetsResult;
  activeSmartTagId: string | null;
  cbetaCollection?: CbetaCollectionCode;
}): DharaniEntry[] {
  const { entries, category, facets, activeSmartTagId, cbetaCollection = 'all' } = params;
  let result = entries;

  if (category === 'cbeta_canon' && cbetaCollection !== 'all') {
    const prefix = `canon-scripture-${cbetaCollection}`;
    result = result.filter((e) => {
      if (e.id.toUpperCase().startsWith(prefix.toUpperCase())) return true;
      const code = (e.taishoNo || e.provenance?.cbetaId || '').toUpperCase();
      return code.startsWith(cbetaCollection);
    });
  }

  if (activeSmartTagId) {
    const matchedIds = facets.entryIdsByTag.get(activeSmartTagId);
    if (matchedIds && matchedIds.size > 0) {
      result = result.filter((e) => matchedIds.has(e.id));
    }
  }

  return result;
}

// ============================================================================
// 2. Clickable Smart Tags for Cards & Fullscreen Caption (Zero Merit Tags!)
// ============================================================================

function toClickableSmartTag(tag: SmartFacetTag): TheaterClickableSmartTag {
  return {
    id: tag.id,
    labelZh: tag.labelZh,
    shortLabelZh: tag.shortLabelZh,
    kind: tag.kind,
    searchQuery: resolveSmartTagSearchQuery(tag),
    subLabel: tag.subLabel,
    count: tag.count,
  };
}

export function getEntryClickableSmartTags(params: {
  entry: DharaniEntry;
  allEntries: DharaniEntry[];
  canonCatalog?: readonly CanonCatalogItem[];
  maxTags?: number;
  /**
   * When true and full corpus facets have not warmed yet, classifies ONLY this single entry
   * in O(1) (~0.03ms) instead of blocking 600ms scanning all 14,531 entries!
   */
  fastIfCold?: boolean;
}): TheaterClickableSmartTag[] {
  const { entry, allEntries, canonCatalog, maxTags = 2, fastIfCold = false } = params;
  const out: TheaterClickableSmartTag[] = [];
  const seenLabels = new Set<string>();

  const pushTag = (tag: TheaterClickableSmartTag) => {
    const key = foldFacetZh(tag.shortLabelZh || tag.labelZh).toLowerCase();
    if (!key || seenLabels.has(key)) return;
    seenLabels.add(key);
    out.push(tag);
  };

  if (entry.id.startsWith('canon-scripture-')) {
    if (fastIfCold) {
      const targetId = entry.id.slice('canon-scripture-'.length);
      const found = canonCatalog?.find((c) => c.id === targetId);
      if (found) {
        const fastTags = getFastSingleCanonItemSmartTags(found, maxTags);
        for (let i = 0; i < fastTags.length && out.length < maxTags; i++) {
          pushTag(toClickableSmartTag(fastTags[i]));
        }
      }
    } else {
      const canonFacets = getCanonSmartFacets(canonCatalog, 'all');
      const tags = canonFacets.tagsByEntryId.get(entry.id) || [];
      for (let i = 0; i < tags.length && out.length < maxTags; i++) {
        pushTag(toClickableSmartTag(tags[i]));
      }
    }
  } else if (fastIfCold) {
    const cachedPool = POOL_FACET_INDEX_CACHE.get(allEntries);
    const dbId = resolveEntryDatabaseId(entry);
    const warmDbFacets = cachedPool?.dbFacets.get(dbId);
    if (warmDbFacets) {
      const dbTags = warmDbFacets.tagsByEntryId.get(entry.id) || [];
      for (let i = 0; i < dbTags.length && out.length < maxTags; i++) {
        pushTag(toClickableSmartTag(dbTags[i]));
      }
    }
    if (out.length < maxTags && cachedPool?.globalFacets) {
      const gTags = cachedPool.globalFacets.tagsByEntryId.get(entry.id) || [];
      for (let i = 0; i < gTags.length && out.length < maxTags; i++) {
        pushTag(toClickableSmartTag(gTags[i]));
      }
    }
    if (out.length < maxTags) {
      const fastTags = getFastSingleEntrySmartTags(entry, maxTags);
      for (let i = 0; i < fastTags.length && out.length < maxTags; i++) {
        pushTag(toClickableSmartTag(fastTags[i]));
      }
    }
  } else {
    const dbId = resolveEntryDatabaseId(entry);
    const { facets: dbFacets } = getDbScopedSmartFacets(allEntries, dbId);
    const dbTags = dbFacets.tagsByEntryId.get(entry.id) || [];
    for (let i = 0; i < dbTags.length && out.length < maxTags; i++) {
      pushTag(toClickableSmartTag(dbTags[i]));
    }

    if (out.length < maxTags) {
      const globalFacets = getGlobalSmartFacets(allEntries);
      const gTags = globalFacets.tagsByEntryId.get(entry.id) || [];
      for (let i = 0; i < gTags.length && out.length < maxTags; i++) {
        pushTag(toClickableSmartTag(gTags[i]));
      }
    }
  }

  // Clean fallback: authoritative database label (never hardcoded merit words!)
  if (out.length === 0) {
    const dbId = resolveEntryDatabaseId(entry);
    const dbMeta = getDatabaseMeta(dbId);
    const cleanDbLabel = dbMeta.shortLabelZh.replace(/^DB\d+\s*[·・]?\s*/i, '').trim() || dbMeta.shortLabelZh;
    pushTag({
      id: `collection:db-${dbId}`,
      labelZh: cleanDbLabel,
      shortLabelZh: cleanDbLabel,
      kind: 'collection',
      searchQuery: cleanDbLabel,
    });
  }

  return out.slice(0, maxTags);
}

export function getCanonItemClickableSmartTags(params: {
  item: CanonCatalogItem;
  canonCatalog: readonly CanonCatalogItem[];
  maxTags?: number;
  fastIfCold?: boolean;
}): TheaterClickableSmartTag[] {
  const { item, canonCatalog, maxTags = 2, fastIfCold = false } = params;
  const out: TheaterClickableSmartTag[] = [];
  const seen = new Set<string>();

  const tags = fastIfCold
    ? getFastSingleCanonItemSmartTags(item, maxTags)
    : getCanonSmartFacets(canonCatalog, 'all').tagsByEntryId.get(`canon-scripture-${item.id}`) || [];

  for (let i = 0; i < tags.length && out.length < maxTags; i++) {
    const c = toClickableSmartTag(tags[i]);
    const key = foldFacetZh(c.shortLabelZh).toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(c);
    }
  }
  if (out.length === 0) {
    out.push({
      id: 'collection:cbeta-canon',
      labelZh: 'CBETA大藏经',
      shortLabelZh: 'CBETA原典',
      kind: 'collection',
      searchQuery: item.title.replace(/^《|》$/g, '') || 'CBETA',
    });
  }
  return out;
}

// ============================================================================
// 3. Fullscreen Sutra Collection (合集) for Same-Scripture Multiple Mantras
// ============================================================================

export function resolveSutraCollectionForEntry(params: {
  entry: DharaniEntry;
  allEntries: DharaniEntry[];
  canonCatalog?: readonly CanonCatalogItem[];
}): TheaterSutraCollection | null {
  const { entry, allEntries, canonCatalog } = params;
  if (!entry || !entry.id) return null;

  if (entry.id.startsWith('canon-scripture-')) {
    const canonFacets = getCanonSmartFacets(canonCatalog, 'all');
    const tags = canonFacets.tagsByEntryId.get(entry.id) || [];
    const sutraTag = tags.find((t) => t.kind === 'sutra' && t.count >= 2);
    if (!sutraTag) return null;
    const idSet = canonFacets.entryIdsByTag.get(sutraTag.id);
    if (!idSet || idSet.size < 2) return null;

    const canonCards = buildCanonTheaterEntries(canonCatalog);
    const episodes = canonCards.filter((c) => idSet.has(c.id));
    const currentIndex = episodes.findIndex((c) => c.id === entry.id);
    if (episodes.length < 2 || currentIndex < 0) return null;

    return {
      tag: sutraTag,
      dbId: 'cbeta_canon',
      dbLabelZh: getDatabaseMeta('cbeta_canon').shortLabelZh,
      episodes,
      currentIndex,
      totalCount: episodes.length,
    };
  }

  const dbId = resolveEntryDatabaseId(entry);
  const { entries: dbEntries, facets: dbFacets } = getDbScopedSmartFacets(allEntries, dbId);
  const entryTags = dbFacets.tagsByEntryId.get(entry.id) || [];

  // Prefer same-scripture (`sutra`) tag with >= 2 mantras inside the same database
  const sutraTag = entryTags.find((t) => t.kind === 'sutra' && t.count >= 2);
  if (!sutraTag) return null;

  const idSet = dbFacets.entryIdsByTag.get(sutraTag.id);
  if (!idSet || idSet.size < 2) return null;

  const episodes: DharaniEntry[] = [];
  for (let i = 0; i < dbEntries.length; i++) {
    if (idSet.has(dbEntries[i].id)) {
      episodes.push(dbEntries[i]);
    }
  }

  const currentIndex = episodes.findIndex((e) => e.id === entry.id);
  if (episodes.length < 2 || currentIndex < 0) return null;

  return {
    tag: sutraTag,
    dbId,
    dbLabelZh: getDatabaseMeta(dbId).shortLabelZh,
    episodes,
    currentIndex,
    totalCount: episodes.length,
  };
}

// ============================================================================
// 4. Smart-Tag Search Recall & Search-Result Facet Sub-Chips (图 4 & 图 5)
// ============================================================================

export interface SmartTagSearchRecallResult {
  matchedTag: SmartFacetTag | null;
  entries: DharaniEntry[];
  canonItems: CanonCatalogItem[];
}

export function resolveSmartTagRecallForQuery(params: {
  query: string;
  allEntries: DharaniEntry[];
  canonCatalog: readonly CanonCatalogItem[];
}): SmartTagSearchRecallResult {
  const raw = params.query.trim();
  if (!raw || raw.length < 2) {
    return { matchedTag: null, entries: [], canonItems: [] };
  }

  const normQ = foldFacetZh(raw).replace(/\s+/g, '').toLowerCase();
  const matchesTagExactly = (t: SmartFacetTag): boolean => {
    const l = foldFacetZh(t.labelZh).replace(/\s+/g, '').toLowerCase();
    const s = foldFacetZh(t.shortLabelZh).replace(/\s+/g, '').toLowerCase();
    return l === normQ || s === normQ;
  };

  let matchedTag: SmartFacetTag | null = null;
  const entryIdSet = new Set<string>();
  const matchedEntries: DharaniEntry[] = [];
  const canonIdSet = new Set<string>();
  const matchedCanon: CanonCatalogItem[] = [];

  // 1) Check global facets across all non-canon entries
  const globalFacets = getGlobalSmartFacets(params.allEntries);
  const nonCanon = getNonCanonEntries(params.allEntries);
  const entryById = new Map<string, DharaniEntry>();
  for (let i = 0; i < nonCanon.length; i++) {
    entryById.set(nonCanon[i].id, nonCanon[i]);
  }

  for (let i = 0; i < globalFacets.tags.length; i++) {
    const tag = globalFacets.tags[i];
    if (matchesTagExactly(tag)) {
      if (!matchedTag) matchedTag = tag;
      const ids = globalFacets.entryIdsByTag.get(tag.id);
      if (ids) {
        for (const id of ids) {
          if (!entryIdSet.has(id)) {
            const e = entryById.get(id);
            if (e) {
              entryIdSet.add(id);
              matchedEntries.push(e);
            }
          }
        }
      }
    }
  }

  // 2) Also check DB-scoped facets (captures native-work sutra tags that only emerge within a DB, e.g. DB1/DB2)
  const index = getOrCreatePoolFacetIndex(params.allEntries);
  for (const [dbId, bucket] of index.dbBuckets.entries()) {
    if (bucket.length < 2) continue;
    const { facets: dbFacets } = getDbScopedSmartFacets(params.allEntries, dbId);
    for (let i = 0; i < dbFacets.tags.length; i++) {
      const tag = dbFacets.tags[i];
      if (matchesTagExactly(tag)) {
        if (!matchedTag) matchedTag = tag;
        const ids = dbFacets.entryIdsByTag.get(tag.id);
        if (ids) {
          for (const id of ids) {
            if (!entryIdSet.has(id)) {
              const e = entryById.get(id);
              if (e) {
                entryIdSet.add(id);
                matchedEntries.push(e);
              }
            }
          }
        }
      }
    }
  }

  // 3) Check CBETA canon facets
  if (params.canonCatalog.length > 0) {
    const canonFacets = getCanonSmartFacets(params.canonCatalog, 'all');
    const canonBySynthId = new Map<string, CanonCatalogItem>();
    for (let i = 0; i < params.canonCatalog.length; i++) {
      canonBySynthId.set(`canon-scripture-${params.canonCatalog[i].id}`, params.canonCatalog[i]);
    }
    for (let i = 0; i < canonFacets.tags.length; i++) {
      const tag = canonFacets.tags[i];
      if (matchesTagExactly(tag)) {
        if (!matchedTag) matchedTag = tag;
        const ids = canonFacets.entryIdsByTag.get(tag.id);
        if (ids) {
          for (const synthId of ids) {
            const c = canonBySynthId.get(synthId);
            if (c && !canonIdSet.has(c.id)) {
              canonIdSet.add(c.id);
              matchedCanon.push(c);
            }
          }
        }
      }
    }
  }

  return {
    matchedTag,
    entries: matchedEntries,
    canonItems: matchedCanon,
  };
}

function yieldSmartFacetTask(): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        ch.port2.close();
        resolve();
      };
      ch.port2.postMessage(0);
    });
  }
  if (typeof setTimeout !== 'undefined') {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
  return Promise.resolve();
}

/**
 * Time-sliced non-blocking counterpart of `resolveSmartTagRecallForQuery`.
 * Pre-warms base classifications in <=8ms macrotask slices and yields between DB-scoped facet builds
 * so smart-tag aggregation NEVER freezes the browser main thread for 600ms+!
 */
export async function resolveSmartTagRecallForQueryAsync(params: {
  query: string;
  allEntries: DharaniEntry[];
  canonCatalog: readonly CanonCatalogItem[];
  signal?: AbortSignal;
}): Promise<SmartTagSearchRecallResult> {
  const { query, allEntries, canonCatalog, signal } = params;
  const raw = query.trim();
  if (!raw || raw.length < 2 || signal?.aborted) {
    return { matchedTag: null, entries: [], canonItems: [] };
  }

  // Fast path (<1ms): if pool global + per-DB facets are already cached, skip redundant 14k warmup loops
  const existingPool = POOL_FACET_INDEX_CACHE.get(allEntries);
  if (existingPool?.globalFacets) {
    let allDbFacetsReady = true;
    for (const [dbId, bucket] of existingPool.dbBuckets.entries()) {
      if (bucket.length >= 2 && !existingPool.dbFacets.has(dbId)) {
        allDbFacetsReady = false;
        break;
      }
    }
    if (allDbFacetsReady) {
      if (canonCatalog.length > 0) {
        await warmCanonItemClassificationsAsync(canonCatalog, signal, 8);
        if (signal?.aborted) return { matchedTag: null, entries: [], canonItems: [] };
      }
      return resolveSmartTagRecallForQuery({ query, allEntries, canonCatalog });
    }
  }

  // Warm base classifications in <=8ms slices (WeakMap cached per entry, so O(0) on warm calls)
  const okEntries = await warmEntryBaseClassificationsAsync(allEntries, signal, 8);
  if (!okEntries || signal?.aborted) {
    return { matchedTag: null, entries: [], canonItems: [] };
  }

  if (canonCatalog.length > 0) {
    const okCanon = await warmCanonItemClassificationsAsync(canonCatalog, signal, 8);
    if (!okCanon || signal?.aborted) {
      return { matchedTag: null, entries: [], canonItems: [] };
    }
  }

  // Pre-build per-DB facets yielding between databases so no single slice blocks a frame
  const index = getOrCreatePoolFacetIndex(allEntries);
  const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
  let sliceStart = nowFn();
  for (const [dbId, bucket] of index.dbBuckets.entries()) {
    if (bucket.length < 2 || index.dbFacets.has(dbId)) continue;
    getDbScopedSmartFacets(allEntries, dbId);
    if (nowFn() - sliceStart >= 8) {
      await yieldSmartFacetTask();
      if (signal?.aborted) return { matchedTag: null, entries: [], canonItems: [] };
      sliceStart = nowFn();
    }
  }

  if (!index.globalFacets) {
    await yieldSmartFacetTask();
    if (signal?.aborted) return { matchedTag: null, entries: [], canonItems: [] };
    getGlobalSmartFacets(allEntries);
  }

  if (signal?.aborted) return { matchedTag: null, entries: [], canonItems: [] };
  return resolveSmartTagRecallForQuery({ query, allEntries, canonCatalog });
}

export interface SearchResultSmartFacetChip {
  tag: SmartFacetTag;
  hitCount: number;
  matchedEntryIds: Set<string>;
}

/**
 * Extracts the top smart facet tags (`sutra` & `family`) represented in the current
 * search result hits, ordered by hit count within the active results.
 * When `fastIfCold` is true (or global facets are not yet built on large corpora), classifies
 * ONLY the current `hits` (~1–2ms) instead of blocking 665ms scanning all 14,531 entries!
 */
export function extractSearchResultSmartFacets(params: {
  hits: ReadonlyArray<{ entry?: DharaniEntry; canonItem?: CanonCatalogItem }>;
  allEntries: DharaniEntry[];
  canonCatalog: readonly CanonCatalogItem[];
  maxChips?: number;
  fastIfCold?: boolean;
}): SearchResultSmartFacetChip[] {
  const { hits, allEntries, canonCatalog, maxChips = 10, fastIfCold = false } = params;
  if (hits.length < 2) return [];

  const cachedPool = POOL_FACET_INDEX_CACHE.get(allEntries);
  const globalFacets = fastIfCold
    ? (cachedPool?.globalFacets ?? null)
    : getGlobalSmartFacets(allEntries);
  const canonFacets =
    !fastIfCold && canonCatalog.length > 0 ? getCanonSmartFacets(canonCatalog, 'all') : null;

  const byTagId = new Map<string, SearchResultSmartFacetChip>();
  const register = (tag: SmartFacetTag, hitId: string) => {
    if (tag.kind === 'collection') return;
    let bucket = byTagId.get(tag.id);
    if (!bucket) {
      bucket = { tag, hitCount: 0, matchedEntryIds: new Set() };
      byTagId.set(tag.id, bucket);
    }
    if (!bucket.matchedEntryIds.has(hitId)) {
      bucket.matchedEntryIds.add(hitId);
      bucket.hitCount += 1;
    }
  };

  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.entry) {
      const id = h.entry.id;
      if (globalFacets) {
        const tags = globalFacets.tagsByEntryId.get(id);
        if (tags && tags.length > 0) {
          for (let t = 0; t < Math.min(tags.length, 2); t++) {
            register(tags[t], id);
          }
          continue;
        }
        if (!fastIfCold) {
          const dbId = resolveEntryDatabaseId(h.entry);
          const { facets: dbFacets } = getDbScopedSmartFacets(allEntries, dbId);
          const dbTags = dbFacets.tagsByEntryId.get(id);
          if (dbTags) {
            for (let t = 0; t < Math.min(dbTags.length, 2); t++) {
              register(dbTags[t], id);
            }
          }
          continue;
        }
      }
      // Ultra-fast O(1) per-hit classification (0ms corpus scan!)
      const fastTags = getFastSingleEntrySmartTags(h.entry, 2);
      for (let t = 0; t < fastTags.length; t++) {
        register(fastTags[t], id);
      }
    } else if (h.canonItem) {
      const synthId = `canon-scripture-${h.canonItem.id}`;
      const tags = canonFacets
        ? canonFacets.tagsByEntryId.get(synthId)
        : getFastSingleCanonItemSmartTags(h.canonItem, 2);
      if (tags) {
        for (let t = 0; t < Math.min(tags.length, 2); t++) {
          register(tags[t], synthId);
        }
      }
    }
  }

  return Array.from(byTagId.values())
    .filter((item) => item.hitCount >= 2 && item.hitCount < hits.length)
    .sort((a, b) => {
      if (b.hitCount !== a.hitCount) return b.hitCount - a.hitCount;
      if (a.tag.kind !== b.tag.kind) return a.tag.kind === 'sutra' ? -1 : 1;
      return b.tag.priority - a.tag.priority;
    })
    .slice(0, maxChips);
}

export { filterSmartFacetTags, buildLightweightCanonCardEntry };
