/**
 * src/core/corpus/catalogIndexTypes.ts
 *
 * Shared schema for the ultra-compact startup catalog index (`public/corpus/catalog-index-v1.json.gz`)
 * covering all 14,789 entries with string-table interning, precomputed smart facets, search summaries,
 * and exact on-demand shard pointers.
 */

export type CompactCollectionTagTuple = [
  id: string,
  labelZh: string,
  shortLabelZh: string,
  priority: number,
  searchHaystack: string,
  subLabel?: string,
];

export type CompactNativeWorkTuple = [
  key: string,
  labelZh: string,
  shortLabelZh: string,
  searchHaystack: string,
  subLabel?: string,
];

export interface CompactCatalogEntryFacet {
  /** Precomputed Stage 1 & 2 canonical sutra rule IDs */
  s?: string[];
  /** Precomputed deity/dharma family rule IDs */
  f?: string[];
  /** Precomputed sub-collection tags (inline tuples OR interned indices when decoded from catalog) */
  c?: CompactCollectionTagTuple[];
  /** Precomputed native source work candidate */
  w?: CompactNativeWorkTuple;
  /** Precomputed normalized core stem */
  k?: string;
}

/** Interned facet format stored inside `catalog-index-v1.json.gz` (tiny integer indices!) */
export interface InternedCatalogEntryFacet {
  /** Indices into tables.sutraRuleIds */
  s?: number[];
  /** Indices into tables.familyRuleIds */
  f?: number[];
  /** Indices into tables.collectionTags */
  c?: number[];
  /** Index into tables.nativeWorks */
  w?: number;
  /** Core stem string */
  k?: string;
}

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
   * [sourceTypeIdx, dbIdIdx, badgeIdx, cbetaId?, gretilFile?, hasTt?]
   * (Full URLs, citations & interlinear tokens hydrate on demand from the entry's shard.)
   */
  p: [number, number, number, string?, string?, number?];
  /** Total authentic verse count in the full shard */
  vc: number;
  /** Precomputed DharaniEntryKind: 0 = dharani-sanskrit, 1 = dharani-phonetic, 2 = sutra-only */
  ek: 0 | 1 | 2;
  /** Precomputed substantive content char count (for search ranking) */
  cc: number;
  /** Index into tables.shardFiles (exact mobile .json.gz sub-shard or shard .json.gz) */
  sh: number;
  /** Authentic first-verse / source preview snippet (<= 96 chars) */
  sn?: string;
  /** Compact pre-normalized verse literal text excerpt for instant search (<= 160 chars) */
  lv?: string;
  /** Precomputed interned smart directory facet classification */
  fc?: InternedCatalogEntryFacet;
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
    sutraRuleIds: string[];
    familyRuleIds: string[];
    collectionTags: CompactCollectionTagTuple[];
    nativeWorks: CompactNativeWorkTuple[];
  };
  entries: CompactCatalogEntryRow[];
}
