/**
 * src/core/theater/theaterSearch.ts
 *
 * Pure data helpers for the Douyin-style In-Theater Search Experience:
 * - Keyword highlighting segments (literal, canonical expanded terms, Trad/Simp variant folded)
 * - Primary tab filtering (综合 / 经咒 / 经库 / 大藏经) + content & database filters + sorting
 * - Flagship top-database horizontal carousel selection (mirrors Douyin's top official shelf)
 * - Compact verse / character count formatting for Douyin-style corner duration pills
 */
import type { DharaniEntry } from '../../types/kosaTypes';
import {
  getDatabaseMeta,
  type DatabaseCatalogMeta,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';
import { getEffectiveEntryVerseCount } from '../corpus/catalogIndexTypes';
import {
  normalizeLiteralSearchText,
  type DatabaseGroupedSearchResult,
  type UnifiedDatabaseSearchHit,
} from '../search/searchEngine';
import { resolveTheaterCardKind, type TheaterCardKind } from './theaterCardKind';

export type TheaterSearchPrimaryTab = 'all' | 'mantras' | 'databases' | 'canon';
export type TheaterSearchLayoutMode = 'grid' | 'list';
export type TheaterSearchSortOrder = 'relevance' | 'verses' | 'code';
export type TheaterSearchContentFilter = 'all' | 'sanskrit' | 'playable' | 'bookmarked';
export type TheaterSearchLengthFilter = 'all' | 'short' | 'medium' | 'long';
export type TheaterSearchMediaKindFilter = 'all' | TheaterCardKind;

export interface TheaterSearchTabDef {
  id: TheaterSearchPrimaryTab;
  labelZh: string;
}

export const THEATER_SEARCH_PRIMARY_TABS: readonly TheaterSearchTabDef[] = [
  { id: 'all', labelZh: '综合' },
  { id: 'mantras', labelZh: '经咒' },
  { id: 'databases', labelZh: '经库' },
  { id: 'canon', labelZh: '大藏经' },
] as const;

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

export function getHitVerseCount(hit: UnifiedDatabaseSearchHit): number {
  if (hit.kind === 'canon-scripture') {
    return hit.canonItem?.dharani ?? 0;
  }
  return getEffectiveEntryVerseCount(hit.entry);
}

export function isHitPlayableMantra(hit: UnifiedDatabaseSearchHit): boolean {
  if (hit.kind !== 'entry' || !hit.entry) return false;
  return getHitVerseCount(hit) > 0;
}

export function formatCompactCharCount(chars: number): string {
  if (!Number.isFinite(chars) || chars <= 0) return '原典';
  if (chars >= 100_000) return `${(chars / 10_000).toFixed(1)}万字`;
  if (chars >= 10_000) return `${(chars / 10_000).toFixed(1).replace(/\.0$/, '')}万字`;
  return `${chars.toLocaleString()}字`;
}

export function formatHitDurationPill(hit: UnifiedDatabaseSearchHit): string {
  if (hit.kind === 'canon-scripture' && hit.canonItem) {
    if (hit.embeddedMantra) {
      return `第 ${hit.embeddedMantra.mantraOrdinal} 咒`;
    }
    return formatCompactCharCount(hit.canonItem.chars);
  }
  const verses = getHitVerseCount(hit);
  if (verses <= 0) return '经卷';
  if (verses >= 10_000) {
    return `${(verses / 10_000).toFixed(1).replace(/\.0$/, '')}万句`;
  }
  return `${verses} 句`;
}

/**
 * Pure tokenizer returning contiguous highlight spans for titles & snippets.
 * Handles direct literal hits, canonical expanded terms, and Trad/Simp variant folds.
 */
export function buildHighlightSegments(
  text: string,
  query: string,
  extraHighlightTerms?: readonly string[]
): HighlightSegment[] {
  const q = query.trim();
  if (!text) return [];
  if (!q) return [{ text, hit: false }];

  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const directRe = new RegExp(`(${escaped})`, 'gi');
  if (directRe.test(text)) {
    const parts = text.split(directRe).filter((p) => p.length > 0);
    const lowerQ = q.toLowerCase();
    return parts.map((part) => ({
      text: part,
      hit: part.toLowerCase() === lowerQ,
    }));
  }

  if (extraHighlightTerms && extraHighlightTerms.length > 0) {
    const normText = normalizeLiteralSearchText(text);
    const matchedPhrases: string[] = [];
    for (const term of extraHighlightTerms) {
      const t = term.trim();
      if (t.length < 2) continue;
      const tEsc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(tEsc, 'i').test(text)) {
        matchedPhrases.push(t);
      } else {
        const foldedTerm = normalizeLiteralSearchText(t);
        if (foldedTerm && normText.includes(foldedTerm)) {
          const chars = Array.from(text);
          const foldedChars = chars.map((ch) => normalizeLiteralSearchText(ch));
          const termLen = Array.from(foldedTerm).length;
          if (termLen >= 2) {
            for (let i = 0; i + termLen <= foldedChars.length; i++) {
              if (foldedChars.slice(i, i + termLen).join('') === foldedTerm) {
                matchedPhrases.push(chars.slice(i, i + termLen).join(''));
                break;
              }
            }
          }
        }
      }
    }
    if (matchedPhrases.length > 0) {
      matchedPhrases.sort((a, b) => b.length - a.length);
      const uniqueEsc = Array.from(new Set(matchedPhrases)).map((p) =>
        p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      );
      const phraseRe = new RegExp(`(${uniqueEsc.join('|')})`, 'gi');
      const parts = text.split(phraseRe).filter((p) => p.length > 0);
      if (parts.length > 1) {
        const lowerSet = new Set(matchedPhrases.map((p) => p.toLowerCase()));
        return parts.map((part) => ({
          text: part,
          hit: lowerSet.has(part.toLowerCase()),
        }));
      }
    }
  }

  const normTokens = normalizeLiteralSearchText(q)
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const chars = Array.from(text);
  if (normTokens.length > 0) {
    const foldedChars = chars.map((ch) => normalizeLiteralSearchText(ch));
    const normJoinedParts: string[] = [];
    const normToOrigIdx: number[] = [];
    for (let i = 0; i < foldedChars.length; i++) {
      const f = foldedChars[i];
      for (const fc of Array.from(f)) {
        normJoinedParts.push(fc);
        normToOrigIdx.push(i);
      }
    }
    const normJoined = normJoinedParts.join('');
    const mask = new Uint8Array(chars.length);
    let anyMarked = false;
    for (const tok of normTokens) {
      let from = 0;
      while (from < normJoined.length) {
        const hitAt = normJoined.indexOf(tok, from);
        if (hitAt === -1) break;
        const origStart = normToOrigIdx[hitAt];
        const origEnd = normToOrigIdx[hitAt + tok.length - 1];
        for (let k = origStart; k <= origEnd; k++) mask[k] = 1;
        anyMarked = true;
        from = hitAt + tok.length;
      }
    }
    if (anyMarked) {
      return compactMaskToSegments(chars, mask);
    }
  }

  const qHanChars = Array.from(normalizeLiteralSearchText(q)).filter((c) =>
    /\p{Script=Han}/u.test(c)
  );
  if (qHanChars.length === 0) return [{ text, hit: false }];
  const qSet = new Set(qHanChars);
  const mask = new Uint8Array(chars.length);
  let anyHan = false;
  for (let i = 0; i < chars.length; i++) {
    const folded = normalizeLiteralSearchText(chars[i]);
    if (folded.length > 0 && qSet.has(folded)) {
      mask[i] = 1;
      anyHan = true;
    }
  }
  return anyHan ? compactMaskToSegments(chars, mask) : [{ text, hit: false }];
}

function compactMaskToSegments(chars: string[], mask: Uint8Array): HighlightSegment[] {
  const out: HighlightSegment[] = [];
  let buf = '';
  let inMark = false;
  for (let i = 0; i < chars.length; i++) {
    const hit = mask[i] === 1;
    if (hit !== inMark) {
      if (buf) {
        out.push({ text: buf, hit: inMark });
        buf = '';
      }
      inMark = hit;
    }
    buf += chars[i];
  }
  if (buf) out.push({ text: buf, hit: inMark });
  return out;
}

export interface FilterTheaterSearchHitsParams {
  grouped: DatabaseGroupedSearchResult;
  primaryTab: TheaterSearchPrimaryTab;
  selectedDb: DatabaseGroupId | 'all';
  contentFilter: TheaterSearchContentFilter;
  sortOrder: TheaterSearchSortOrder;
  bookmarkedIds: ReadonlySet<string>;
  lengthFilter?: TheaterSearchLengthFilter;
  mediaKindFilter?: TheaterSearchMediaKindFilter;
  smartFacetIds?: ReadonlySet<string> | null;
}

export function resolveHitMediaKind(hit: UnifiedDatabaseSearchHit): TheaterCardKind {
  if (hit.kind === 'canon-scripture') return 'han-sutra';
  if (hit.entry) return resolveTheaterCardKind(hit.entry);
  return 'source-text';
}

export function filterAndSortTheaterSearchHits(
  params: FilterTheaterSearchHitsParams
): UnifiedDatabaseSearchHit[] {
  const {
    grouped,
    primaryTab,
    selectedDb,
    contentFilter,
    sortOrder,
    bookmarkedIds,
    lengthFilter = 'all',
    mediaKindFilter = 'all',
    smartFacetIds = null,
  } = params;

  let base: UnifiedDatabaseSearchHit[];
  if (primaryTab === 'canon') {
    base = grouped.byDatabase.get('cbeta_canon') || [];
  } else if (selectedDb !== 'all') {
    base = grouped.byDatabase.get(selectedDb) || [];
  } else {
    base = grouped.allHits;
  }

  const filtered = base.filter((hit) => {
    if (primaryTab === 'mantras' && hit.kind !== 'entry' && !hit.embeddedMantra) return false;
    if (primaryTab === 'canon' && hit.kind !== 'canon-scripture') return false;
    if (contentFilter === 'sanskrit' && !hit.hasCompleteSanskrit) return false;
    if (contentFilter === 'playable' && !isHitPlayableMantra(hit)) return false;
    if (contentFilter === 'bookmarked') {
      const id = hit.entry?.id ?? (hit.canonItem ? `canon-scripture-${hit.canonItem.id}` : '');
      if (!id || !bookmarkedIds.has(id)) return false;
    }
    if (mediaKindFilter !== 'all' && resolveHitMediaKind(hit) !== mediaKindFilter) {
      return false;
    }
    if (lengthFilter !== 'all') {
      const verses = getHitVerseCount(hit);
      if (lengthFilter === 'short' && !(verses > 0 && verses <= 10)) return false;
      if (lengthFilter === 'medium' && !(verses >= 11 && verses <= 60)) return false;
      if (lengthFilter === 'long' && !(verses > 60)) return false;
    }
    if (smartFacetIds && smartFacetIds.size > 0) {
      const id = hit.entry?.id ?? (hit.canonItem ? `canon-scripture-${hit.canonItem.id}` : '');
      if (!id || !smartFacetIds.has(id)) return false;
    }
    return true;
  });

  if (sortOrder === 'code') {
    return [...filtered].sort((a, b) => a.codeId.localeCompare(b.codeId));
  }
  if (sortOrder === 'verses') {
    return [...filtered].sort((a, b) => {
      const diff = getHitVerseCount(b) - getHitVerseCount(a);
      if (diff !== 0) return diff;
      return b.score - a.score || a.codeId.localeCompare(b.codeId);
    });
  }
  return filtered;
}

export interface TheaterFlagshipShelfModel {
  dbId: DatabaseGroupId;
  dbMeta: DatabaseCatalogMeta;
  totalDbCount: number;
  sanskritCount: number;
  playableCount: number;
  carouselHits: UnifiedDatabaseSearchHit[];
  remainingHits: UnifiedDatabaseSearchHit[];
}

/**
 * Selects the top matched authoritative database to showcase in the Douyin-style
 * hero horizontal shelf (flagship account banner + 5-card scrollable carousel),
 * ensuring 0 duplicate cards between the shelf and the multi-column grid below.
 */
export function buildFlagshipShelfModel(params: {
  grouped: DatabaseGroupedSearchResult;
  filteredHits: UnifiedDatabaseSearchHit[];
  primaryTab: TheaterSearchPrimaryTab;
  selectedDb: DatabaseGroupId | 'all';
  layoutMode: TheaterSearchLayoutMode;
}): TheaterFlagshipShelfModel | null {
  const { grouped, filteredHits, primaryTab, selectedDb, layoutMode } = params;

  if (primaryTab !== 'all' || selectedDb !== 'all' || layoutMode !== 'grid') {
    return null;
  }
  if (filteredHits.length < 6) {
    return null;
  }

  // Group filteredHits by database preserving relevance order
  const byDb = new Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>();
  for (let i = 0; i < filteredHits.length; i++) {
    const h = filteredHits[i];
    const list = byDb.get(h.dbId);
    if (list) list.push(h);
    else byDb.set(h.dbId, [h]);
  }

  let bestDbId: DatabaseGroupId | null = null;
  let bestScore = -1;

  for (const [dbId, hits] of byDb.entries()) {
    if (hits.length < 3) continue;
    const topScore = hits[0]?.score ?? 0;
    const playableBonus = hits.some(isHitPlayableMantra) ? 28 : 0;
    const countBonus = Math.min(40, hits.length * 4);
    const rankScore = topScore + playableBonus + countBonus;
    if (rankScore > bestScore) {
      bestScore = rankScore;
      bestDbId = dbId;
    }
  }

  if (!bestDbId) return null;
  const dbHits = byDb.get(bestDbId) || [];
  if (dbHits.length < 3) return null;

  // Ensure the grid below stays populated with remaining hits (at least 4 cards if possible)
  const otherDbCount = filteredHits.length - dbHits.length;
  const maxCarousel =
    otherDbCount >= 4
      ? Math.min(10, dbHits.length)
      : Math.min(5, Math.max(3, filteredHits.length - 4));

  const carouselHits = dbHits.slice(0, maxCarousel);
  const carouselKeySet = new Set(carouselHits.map((h) => h.key));
  const remainingHits = filteredHits.filter((h) => !carouselKeySet.has(h.key));

  const dbCountEntry = grouped.databaseCounts.find((d) => d.dbId === bestDbId);
  const sanskritCount = dbHits.filter((h) => h.hasCompleteSanskrit).length;
  const playableCount = dbHits.filter(isHitPlayableMantra).length;

  return {
    dbId: bestDbId,
    dbMeta: getDatabaseMeta(bestDbId),
    totalDbCount: dbCountEntry?.count ?? dbHits.length,
    sanskritCount,
    playableCount,
    carouselHits,
    remainingHits,
  };
}

export interface TheaterDatabaseShelfGroup {
  dbId: DatabaseGroupId;
  dbMeta: DatabaseCatalogMeta;
  totalCount: number;
  sanskritCount: number;
  playableCount: number;
  hits: UnifiedDatabaseSearchHit[];
}

export function buildDatabaseShelfGroups(
  grouped: DatabaseGroupedSearchResult,
  filteredHits: UnifiedDatabaseSearchHit[]
): TheaterDatabaseShelfGroup[] {
  const byDb = new Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>();
  for (let i = 0; i < filteredHits.length; i++) {
    const h = filteredHits[i];
    const list = byDb.get(h.dbId);
    if (list) list.push(h);
    else byDb.set(h.dbId, [h]);
  }

  const countMap = new Map<DatabaseGroupId, number>(
    grouped.databaseCounts.map((d) => [d.dbId, d.count])
  );

  const groups: TheaterDatabaseShelfGroup[] = [];
  for (const [dbId, hits] of byDb.entries()) {
    groups.push({
      dbId,
      dbMeta: getDatabaseMeta(dbId),
      totalCount: Math.max(hits.length, countMap.get(dbId) ?? hits.length),
      sanskritCount: hits.filter((h) => h.hasCompleteSanskrit).length,
      playableCount: hits.filter(isHitPlayableMantra).length,
      hits,
    });
  }

  groups.sort((a, b) => {
    const scoreDiff = (b.hits[0]?.score ?? 0) - (a.hits[0]?.score ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return b.totalCount - a.totalCount;
  });

  return groups;
}

export function extractPlayableFeedFromHits(hits: UnifiedDatabaseSearchHit[]): DharaniEntry[] {
  const out: DharaniEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < hits.length; i++) {
    const entry = hits[i].entry;
    if (entry && !seen.has(entry.id)) {
      seen.add(entry.id);
      out.push(entry);
    }
  }
  return out;
}
