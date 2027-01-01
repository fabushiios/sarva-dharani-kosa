/**
 * src/core/corpus/catalogIndexTypes.ts
 *
 * Shared schema for the compact startup catalog index (`public/corpus/catalog-index-v1.json.gz`)
 * covering all 14,522 entries with string-table interning and exact on-demand shard pointers.
 */

import type { DharaniEntry } from '../../types/kosaTypes';

export interface CompactCatalogEntryRow {
  /** entry.id */
  i: string;
  /** titleZh */
  t: string;
  /** titleSanskritIast */
  s?: string;
  /** titleEnglish */
  e?: string;
  /** index into tables.categories */
  cat: number;
  /** taishoNo */
  no?: string;
  /** index into tables.translators (-1 if empty) */
  tr: number;
  /** index into tables.sutraSources (-1 if empty) */
  src: number;
  /** index into tables.deities (-1 if empty) */
  de: number;
  /** bijaIast */
  bj?: string;
  /**
   * Minimal provenance tuple:
   * [sourceTypeIdx, dbIdIdx, badgeIdx, cbetaId?, gretilFile?]
   */
  p: [number, number, number, string?, string?];
  /** Total authentic inline verse count in the static shard (used to verify shard hydration) */
  vc: number;
  /** Full canonical clause count in upstream source when progressively hydratable (> vc) */
  tc?: number;
  /** 1 if entry has at least one chantable non-empty Sanskrit IAST verse */
  ch: 0 | 1;
  /** Index into tables.shardFiles (exact mobile .json.gz sub-shard or shard .json.gz) */
  sh: number;
  /** Compact authentic preview snippet (<= 96 chars) */
  sn?: string;
  /** Direct IIIF cover / thumbnail image URL for instant Discovery Home & Douyin photo stage preview */
  im?: string;
  /** IIIF manifest URL preserved on catalog stubs so image-folio cards resolve without full shard hydration */
  mf?: string;
  /** Total known folio / plate count for instant Douyin multi-photo badges */
  ic?: number;
}

export interface CatalogIndexV1Payload {
  version: string;
  generatedAt: string;
  totalEntries: number;
  tables: {
    categories: string[];
    sourceTypes: string[];
    dbIds: string[];
    badges: string[];
    translators: string[];
    sutraSources: string[];
    deities: string[];
    shardFiles: string[];
  };
  entries: CompactCatalogEntryRow[];
}

export interface CatalogStubHint {
  /** Inline verse count present in the entry's static corpus shard */
  verseCount: number;
  /** Full source clause count when progressively hydratable (e.g. ultra-long GRETIL scriptures) */
  totalVerseCount?: number;
  hasSanskrit: boolean;
  shardFile?: string;
  coverImageUrl?: string;
  manifestUrl?: string;
  folioCount?: number;
}

const CATALOG_STUB_HINTS = new WeakMap<object, CatalogStubHint>();

export function registerCatalogStubHint(entry: object, hint: CatalogStubHint): void {
  CATALOG_STUB_HINTS.set(entry, hint);
}

export function getCatalogStubHint(entry: object): CatalogStubHint | undefined {
  return CATALOG_STUB_HINTS.get(entry);
}

/**
 * Canonical full verse/clause count for UI badges, search length filters, and sorting.
 * Accounts for progressively hydratable ultra-long GRETIL scriptures (`gretilTotalClauses` /
 * catalog `tc`) whose static shard preloads the opening 60 clauses for fast boot while
 * streaming the full scripture on open.
 */
export function getEffectiveEntryVerseCount(entry: DharaniEntry | null | undefined): number {
  if (!entry) return 0;
  const hint = getCatalogStubHint(entry);
  return Math.max(
    entry.verses.length,
    entry.provenance?.gretilTotalClauses ?? 0,
    hint?.totalVerseCount ?? 0,
    hint?.verseCount ?? 0
  );
}

/**
 * Expected total clauses in upstream source when an entry supports progressive full-text
 * hydration (`gretilTotalClauses > verses.length`), or `verses.length` otherwise.
 */
export function getEntryExpectedTotalVerses(entry: DharaniEntry | null | undefined): number {
  if (!entry) return 0;
  const hint = getCatalogStubHint(entry);
  return Math.max(
    entry.verses.length,
    entry.provenance?.gretilTotalClauses ?? 0,
    hint?.totalVerseCount ?? 0
  );
}
