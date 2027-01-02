import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileText,
  Heart,
  Image as ImageIcon,
  Play,
  Search,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import {
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../../core/databases/databaseCatalog';
import {
  getCatalogStubHint,
  getEffectiveEntryVerseCount,
} from '../../core/corpus/catalogIndexTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import type { SmartFacetKind } from '../../core/catalog/smartDirectoryFacets';
import {
  extractCardOriginalExcerpt,
  getInstantCoverPreview,
  hasAssociatedImageFolios,
  resolveTheaterCardKind,
  resolveTheaterCardMeta,
} from '../../core/theater/theaterCardKind';
import { buildCanonTheaterEntries } from '../../core/theater/theaterFeedPlaylist';
import { consolidateFeedEntriesToFullSutras } from '../../core/theater/sutraMantraConsolidation';
import type * as TheaterSmartFacetsNS from '../../core/theater/theaterSmartFacets';
import type {
  CbetaCollectionCode,
  TheaterClickableSmartTag,
} from '../../core/theater/theaterSmartFacets';

export type TheaterSmartFacetsModule = typeof TheaterSmartFacetsNS;

let cachedTheaterSmartFacetsMod: TheaterSmartFacetsModule | null = null;
let theaterSmartFacetsPromise: Promise<TheaterSmartFacetsModule> | null = null;

function loadTheaterSmartFacetsModule(): Promise<TheaterSmartFacetsModule> {
  if (cachedTheaterSmartFacetsMod) return Promise.resolve(cachedTheaterSmartFacetsMod);
  if (!theaterSmartFacetsPromise) {
    theaterSmartFacetsPromise = import('../../core/theater/theaterSmartFacets').then((mod) => {
      cachedTheaterSmartFacetsMod = mod;
      return mod;
    });
  }
  return theaterSmartFacetsPromise;
}

const LOCAL_CBETA_COLLECTION_PILLS: ReadonlyArray<{
  id: CbetaCollectionCode;
  labelZh: string;
}> = [
  { id: 'all', labelZh: '全藏' },
  { id: 'T', labelZh: '大正藏 T' },
  { id: 'X', labelZh: '续藏 X' },
  { id: 'F', labelZh: '房山 F' },
  { id: 'J', labelZh: '嘉兴 J' },
] as const;

const LOCAL_FACET_KIND_LABELS: Record<SmartFacetKind, string> = {
  sutra: '经典',
  family: '法系',
  collection: '子集',
};

function formatLocalPillLabel(tag: { labelZh: string; shortLabelZh: string }): string {
  return Array.from(tag.labelZh).length <= 10 ? tag.labelZh : tag.shortLabelZh;
}

function buildFastFallbackSmartTags(entry: DharaniEntry): TheaterClickableSmartTag[] {
  const dbId = resolveEntryDatabaseId(entry);
  const dbMeta = getDatabaseMeta(dbId);
  const cleanDb =
    dbMeta.shortLabelZh.replace(/^DB\d+\s*[·・]?\s*/i, '').trim() || dbMeta.shortLabelZh;
  const sutraRaw = (entry.sutraSourceZh || '')
    .replace(/^[《〈「『]|[\s》〉」』].*$/g, '')
    .trim();
  const out: TheaterClickableSmartTag[] = [];
  if (sutraRaw.length >= 2 && sutraRaw.length <= 18) {
    const shortSutra = Array.from(sutraRaw).length <= 10 ? sutraRaw : `${Array.from(sutraRaw).slice(0, 9).join('')}…`;
    out.push({
      id: `fallback:sutra:${sutraRaw}`,
      labelZh: sutraRaw,
      shortLabelZh: shortSutra,
      kind: 'sutra',
      searchQuery: sutraRaw,
    });
  }
  if (out.length === 0) {
    out.push({
      id: `fallback:db:${dbId}`,
      labelZh: cleanDb,
      shortLabelZh: cleanDb,
      kind: 'collection',
      searchQuery: cleanDb,
    });
  }
  return out;
}
import {
  getCachedCardFolioPreview,
  resolveCardFolioPreview,
  toFallbackProxiedImageUrl,
  type CardFolioPreview,
} from '../../core/theater/theaterCardPreviewLoader';
import { MantraWheelSvg } from './MantraWheelSvg';

export type DiscoveryCategoryId =
  | 'all'
  | 'kind_han_sutra'
  | 'kind_image_folio'
  | 'kind_source_text'
  | DatabaseGroupId;

export interface DiscoveryCategoryItem {
  id: DiscoveryCategoryId;
  labelZh: string;
}

export const DISCOVERY_CATEGORIES: readonly DiscoveryCategoryItem[] = [
  { id: 'all', labelZh: '全部' },
  { id: 'kind_han_sutra', labelZh: '古汉经典' },
  { id: 'kind_image_folio', labelZh: '图卷画册' },
  { id: 'kind_source_text', labelZh: '多语原典' },
  { id: 'cbeta_canon', labelZh: 'CBETA 大藏经' },
  { id: 'db1_fangshan', labelZh: '房山石经' },
  { id: 'gretil_canon', labelZh: '梵文原典' },
  { id: 'db23_sat_iconography_hbg', labelZh: '大正图像部' },
  { id: 'db24_jp_iiif_manuscripts', labelZh: '日本古写本' },
  { id: 'db25_koryo_tripitaka', labelZh: '高丽大藏经' },
  { id: 'db2_taisho_ext', labelZh: '大正藏古译' },
  { id: 'db14_utokyo_skt', labelZh: '东大贝叶经' },
  { id: 'db7_cudl_hidas', labelZh: '剑桥贝叶经' },
  { id: 'db11_idp_dunhuang', labelZh: '敦煌遗书' },
  { id: 'db15_shingon_visiblemantra', labelZh: '真言宗悉昙' },
  { id: 'db13_jp_mikkyo_siddham', labelZh: '日本密教悉昙' },
  { id: 'db16_sanskrit_tantra_ext', labelZh: '梵文密续全集' },
  { id: 'db3_dsbc_gretil', labelZh: '尼泊尔写本' },
  { id: 'db4_84000', labelZh: '84000 藏译' },
  { id: 'db26_bdrc_openpecha', labelZh: '藏文丹珠尔' },
  { id: 'db27_otdo_dunhuang', labelZh: '敦煌古藏文' },
  { id: 'db28_lotsawa_house', labelZh: 'Lotsawa 藏梵英' },
  { id: 'db30_suttacentral_paritta', labelZh: '巴利护卫经' },
  { id: 'db21_gandhari', labelZh: '犍陀罗语' },
  { id: 'db12_muktabodha_ochs', labelZh: '悉昙种子字' },
  { id: 'db5_buddhanexus', labelZh: 'BuddhaNexus' },
  { id: 'db6_sarit', labelZh: 'SARIT 密续' },
  { id: 'db8_polyglotta', labelZh: '奥斯陆四语' },
  { id: 'db9_rkts', labelZh: '维也纳 rKTs' },
  { id: 'db10_all_nibs', labelZh: 'ALL-NIBS 写本' },
  { id: 'db17_sadhanamala', labelZh: '成就法鬘' },
  { id: 'db18_ngmcp', labelZh: 'NGMCP 写本' },
  { id: 'db19_titus_cetom', labelZh: 'TITUS 西域语' },
  { id: 'db20_sanskrit_lexicons', labelZh: '梵文词库' },
  { id: 'db22_sanskritdocuments', labelZh: 'SktDocs 梵本' },
  { id: 'db29_turfan_silkroad', labelZh: '吐鲁番残片' },
] as const;

const NON_DB_CATEGORY_ALIASES: Readonly<Record<string, string>> = {
  all: '全部 全库 总览 all',
  kind_han_sutra: '古汉经典 汉文 佛经 经文 大藏经 sutra han',
  kind_image_folio: '图卷画册 图像 写本 贝叶 曼荼罗 画卷 folio image iiif',
  kind_source_text: '多语原典 梵文 藏文 巴利 犍陀罗 西域 原文 source',
};

export function filterDiscoveryCategories(
  categories: readonly DiscoveryCategoryItem[],
  rawQuery: string
): DiscoveryCategoryItem[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return categories.slice();
  return categories.filter((cat) => {
    if (cat.labelZh.toLowerCase().includes(q) || cat.id.toLowerCase().includes(q)) {
      return true;
    }
    const alias = NON_DB_CATEGORY_ALIASES[cat.id];
    if (alias && alias.toLowerCase().includes(q)) {
      return true;
    }
    if (
      cat.id !== 'all' &&
      cat.id !== 'kind_han_sutra' &&
      cat.id !== 'kind_image_folio' &&
      cat.id !== 'kind_source_text'
    ) {
      const meta = getDatabaseMeta(cat.id);
      const haystack = `${meta.labelZh} ${meta.shortLabelZh} ${meta.descriptionZh} ${meta.primaryLanguage}`.toLowerCase();
      if (haystack.includes(q)) return true;
    }
    return false;
  });
}

function hashCardPalette(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 6;
}

/**
 * Resolves the museum/archive visual collection bucket for interleaving `图卷画册` so
 * the opening viewport showcases diverse Mandalas, Sanskrit palm-leaf manuscripts, Kyoto
 * scrolls, Tibetan Kanjur folios, and Dunhuang scans instead of a single alphabetical prefix.
 */
function resolveImageCollectionBucket(entry: DharaniEntry): string {
  const id = entry.id || '';
  if (id.startsWith('db23-zuzo-')) return 'sat-zuzo';
  if (id.startsWith('db7-cudl-ms-')) return 'cambridge-cudl';
  if (id.startsWith('db24-rmda-')) return 'kyoto-rmda';
  if (id.startsWith('db24-tb-kanjur-')) return 'toyo-kanjur';
  if (id.startsWith('db27-otdo-')) return 'dunhuang-otdo';
  if (id.startsWith('db13-sat-zuzo-')) return 'sat-vol';
  if (id.startsWith('db14-') || id.startsWith('cat5-db14-')) return 'utokyo-skt';
  if (id.startsWith('db23-omeka-')) return 'sat-omeka';
  if (id.startsWith('db24-kokusho-')) return 'jp-kokusho';
  return resolveEntryDatabaseId(entry);
}

function interleaveImageFolioEntries(list: DharaniEntry[]): DharaniEntry[] {
  if (list.length <= 2) return list;
  const preferredOrder = [
    'sat-zuzo',
    'cambridge-cudl',
    'kyoto-rmda',
    'toyo-kanjur',
    'dunhuang-otdo',
    'sat-vol',
    'utokyo-skt',
    'sat-omeka',
    'jp-kokusho',
  ];
  const buckets = new Map<string, DharaniEntry[]>();
  for (const e of list) {
    const key = resolveImageCollectionBucket(e);
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(e);
  }
  // Sort each bucket by open-CORS IIIF reliability first (demoting hotlink-restricted Gallica below open IDP/IIIF),
  // then by richer folio count so flagship multi-plate scrolls surface immediately with 100% live photos.
  for (const arr of buckets.values()) {
    arr.sort((a, b) => {
      const pa = getInstantCoverPreview(a);
      const pb = getInstantCoverPreview(b);
      const openA = pa && !/gallica\.bnf\.fr/i.test(pa.imageUrl) ? 1 : 0;
      const openB = pb && !/gallica\.bnf\.fr/i.test(pb.imageUrl) ? 1 : 0;
      if (openB !== openA) return openB - openA;
      const ca = pa?.folioCount ?? 0;
      const cb = pb?.folioCount ?? 0;
      if (cb !== ca) return cb - ca;
      return a.id.localeCompare(b.id);
    });
  }
  const orderedKeys = [
    ...preferredOrder.filter((k) => buckets.has(k)),
    ...Array.from(buckets.keys()).filter((k) => !preferredOrder.includes(k)),
  ];
  const out: DharaniEntry[] = [];
  let cursor = 0;
  let added = true;
  while (added) {
    added = false;
    for (const k of orderedKeys) {
      const arr = buckets.get(k)!;
      if (cursor < arr.length) {
        out.push(arr[cursor]);
        added = true;
      }
    }
    cursor++;
  }
  return out;
}

/**
 * O(M) Schwartzian score precomputation + O(M log M) numeric sort — avoids calling
 * `getCatalogStubHint` and `classicIds.has` repeatedly inside V8's TimSort comparator.
 */
function rankDiscoveryEntries(list: DharaniEntry[], classicIds: ReadonlySet<string>): DharaniEntry[] {
  const len = list.length;
  if (len <= 1) return list.slice();
  const scored = new Array<{ entry: DharaniEntry; score: number }>(len);
  for (let i = 0; i < len; i++) {
    const e = list[i];
    const isClassic = classicIds.has(e.id) ? 1 : 0;
    const stub = getCatalogStubHint(e);
    const verses = getEffectiveEntryVerseCount(e);
    const hasContent = verses > 0 ? 1 : 0;
    const isChant = (stub?.hasSanskrit && verses > 0) || e.verses.length > 0 ? 1 : 0;
    const hasRichSnippet =
      (e.provenance?.rawSnippet && e.provenance.rawSnippet.length > 24) ||
      (e.meritsAndSummaryZh && e.meritsAndSummaryZh.length > 24)
        ? 1
        : 0;
    const isImageFolio = hasAssociatedImageFolios(e) ? 1 : 0;
    const hasDirectCover = getInstantCoverPreview(e) ? 1 : 0;
    const score =
      isClassic * 1_000_000_000 +
      hasContent * 100_000_000 +
      isChant * 10_000_000 +
      hasDirectCover * 8_000_000 +
      isImageFolio * 5_000_000 +
      hasRichSnippet * 1_000_000 +
      Math.min(999_999, verses + (stub?.folioCount ?? 0));
    scored[i] = { entry: e, score };
  }
  scored.sort((a, b) => {
    const diff = b.score - a.score;
    if (diff !== 0) return diff;
    return a.entry.id.localeCompare(b.entry.id);
  });
  const out = new Array<DharaniEntry>(len);
  for (let i = 0; i < len; i++) {
    out[i] = scored[i].entry;
  }
  return out;
}

interface PoolCategoryCache {
  classicIdsRef: ReadonlySet<string>;
  classicIdsSize: number;
  canonCatalogRef: readonly CanonCatalogItem[] | undefined;
  canonCatalogLen: number;
  dbBuckets: Map<DatabaseGroupId, DharaniEntry[]> | null;
  rankedByCategory: Map<DiscoveryCategoryId, DharaniEntry[]>;
}

const DISCOVERY_POOL_CACHE = new WeakMap<DharaniEntry[], PoolCategoryCache>();

function getOrCreatePoolCache(
  pool: DharaniEntry[],
  classicIds: ReadonlySet<string>,
  canonCatalog?: readonly CanonCatalogItem[]
): PoolCategoryCache {
  const existing = DISCOVERY_POOL_CACHE.get(pool);
  const canonLen = canonCatalog?.length ?? 0;
  if (
    existing &&
    existing.classicIdsRef === classicIds &&
    existing.classicIdsSize === classicIds.size &&
    existing.canonCatalogRef === canonCatalog &&
    existing.canonCatalogLen === canonLen
  ) {
    return existing;
  }
  const fresh: PoolCategoryCache = {
    classicIdsRef: classicIds,
    classicIdsSize: classicIds.size,
    canonCatalogRef: canonCatalog,
    canonCatalogLen: canonLen,
    dbBuckets: existing?.dbBuckets ?? null,
    rankedByCategory: new Map(),
  };
  DISCOVERY_POOL_CACHE.set(pool, fresh);
  return fresh;
}

export function filterDiscoveryEntries(params: {
  entries: DharaniEntry[];
  allEntries?: DharaniEntry[];
  canonCatalog?: readonly CanonCatalogItem[];
  category: DiscoveryCategoryId;
  classicIds: ReadonlySet<string>;
}): DharaniEntry[] {
  const { entries, allEntries, canonCatalog, category, classicIds } = params;
  const canonCardsAll = buildCanonTheaterEntries(canonCatalog);
  const canonByIdMap = new Map<string, DharaniEntry>();
  for (let i = 0; i < canonCardsAll.length; i++) {
    canonByIdMap.set(canonCardsAll[i].id, canonCardsAll[i]);
  }
  if (category === 'all') {
    return consolidateFeedEntriesToFullSutras(entries, canonCatalog, canonByIdMap);
  }

  const fullPool = allEntries && allEntries.length > 0 ? allEntries : entries;
  const cache = getOrCreatePoolCache(fullPool, classicIds, canonCatalog);
  const cachedHit = cache.rankedByCategory.get(category);
  if (cachedHit) return cachedHit;

  if (category === 'cbeta_canon') {
    cache.rankedByCategory.set(category, canonCardsAll);
    return canonCardsAll;
  }

  if (category === 'kind_han_sutra') {
    const seen = new Set<string>(canonCardsAll.map((c) => c.id));
    const corpusHan: DharaniEntry[] = [];
    const consolidatedPool = consolidateFeedEntriesToFullSutras(fullPool, canonCatalog, canonByIdMap);
    for (let i = 0; i < consolidatedPool.length; i++) {
      const e = consolidatedPool[i];
      if (!seen.has(e.id) && resolveTheaterCardKind(e) === 'han-sutra') {
        seen.add(e.id);
        corpusHan.push(e);
      }
    }
    const combined = [...canonCardsAll, ...rankDiscoveryEntries(corpusHan, classicIds)];
    cache.rankedByCategory.set(category, combined);
    return combined;
  }

  if (category === 'kind_image_folio') {
    const directCoverPure: DharaniEntry[] = [];
    const manifestOnlyPure: DharaniEntry[] = [];
    const hybridImages: DharaniEntry[] = [];
    for (let i = 0; i < fullPool.length; i++) {
      const e = fullPool[i];
      const kind = resolveTheaterCardKind(e);
      if (kind !== 'image-folio' && !hasAssociatedImageFolios(e)) continue;
      if (kind === 'image-folio') {
        if (getInstantCoverPreview(e)) directCoverPure.push(e);
        else manifestOnlyPure.push(e);
      } else {
        hybridImages.push(e);
      }
    }
    // Showcase diverse instant-cover collections (SAT Zuzō Mandalas, Cambridge CUDL Palm-Leaf,
    // Kyoto RMDA, Toyo Bunko Kanjur, Dunhuang Gallica) first, then live-manifest & hybrid IIIF cards
    const combined = [
      ...interleaveImageFolioEntries(directCoverPure),
      ...interleaveImageFolioEntries(manifestOnlyPure),
      ...rankDiscoveryEntries(hybridImages, classicIds),
    ];
    cache.rankedByCategory.set(category, combined);
    return combined;
  }

  if (category === 'kind_source_text') {
    const textCards: DharaniEntry[] = [];
    for (let i = 0; i < fullPool.length; i++) {
      const e = fullPool[i];
      if (resolveTheaterCardKind(e) === 'source-text') {
        textCards.push(e);
      }
    }
    const ranked = rankDiscoveryEntries(textCards, classicIds);
    cache.rankedByCategory.set(category, ranked);
    return ranked;
  }

  // Single O(N) pass builds ALL database buckets once per pool hydration -> O(1) category switches!
  if (!cache.dbBuckets) {
    const buckets = new Map<DatabaseGroupId, DharaniEntry[]>();
    for (let i = 0; i < fullPool.length; i++) {
      const e = fullPool[i];
      const db = resolveEntryDatabaseId(e);
      let list = buckets.get(db);
      if (!list) {
        list = [];
        buckets.set(db, list);
      }
      list.push(e);
    }
    cache.dbBuckets = buckets;
  }

  const dbId = category as DatabaseGroupId;
  const bucket = cache.dbBuckets.get(dbId) || [];
  const consolidatedBucket = consolidateFeedEntriesToFullSutras(bucket, canonCatalog, canonByIdMap);
  const ranked = rankDiscoveryEntries(consolidatedBucket, classicIds);
  cache.rankedByCategory.set(category, ranked);
  return ranked;
}

export interface TheaterDiscoveryHomeProps {
  basePlaylist: DharaniEntry[];
  allEntries: DharaniEntry[];
  canonCatalog?: readonly CanonCatalogItem[];
  classicIds: ReadonlySet<string>;
  category: DiscoveryCategoryId;
  onCategoryChange: (cat: DiscoveryCategoryId) => void;
  activeSmartTagId?: string | null;
  onSmartTagChange?: (tagId: string | null) => void;
  onClickSmartTag?: (tag: TheaterClickableSmartTag) => void;
  onFilteredFeedChange?: (feed: DharaniEntry[]) => void;
  /** Optional preloaded theaterSmartFacets module (passed synchronously by DouyinMantraTheater) */
  smartFacetsMod?: TheaterSmartFacetsModule | null;
  bookmarkedIds: ReadonlySet<string>;
  onToggleBookmark: (entryId: string) => void;
  onOpenCardFullscreen: (
    entry: DharaniEntry,
    categoryFeed: DharaniEntry[],
    options?: TheaterOpenCardOptions
  ) => void;
  activeEntryId?: string;
  emptyKind?: 'bookmarks' | 'default';
  onResetToAll?: () => void;
  /** Optional initial Level-1 category drawer expansion state (useful for SSR & tests) */
  initialCatExpanded?: boolean;
}

export interface TheaterOpenCardOptions {
  /** True when the clicked card is presented as a 图文 / IIIF folio cover and should open directly in the folio gallery */
  preferFolioStage?: boolean;
}

export function isImageCoverPreferredCategory(category: DiscoveryCategoryId): boolean {
  return (
    category === 'kind_image_folio' ||
    category === 'db23_sat_iconography_hbg' ||
    category === 'db24_jp_iiif_manuscripts' ||
    category === 'db14_utokyo_skt' ||
    category === 'db7_cudl_hidas' ||
    category === 'db27_otdo_dunhuang'
  );
}

const PAGE_SIZE = 16;
const SUBCAT_EXPANDED_STEP = 60;

const DiscoveryMantraCard: React.FC<{
  entry: DharaniEntry;
  smartTags: readonly TheaterClickableSmartTag[];
  isBookmarked: boolean;
  isActive: boolean;
  preferImageCover?: boolean;
  onToggleBookmark: (id: string) => void;
  onOpenEntry: (entry: DharaniEntry) => void;
  onClickSmartTag?: (tag: TheaterClickableSmartTag) => void;
}> = React.memo(
  ({
    entry,
    smartTags,
    isBookmarked,
    isActive,
    preferImageCover = false,
    onToggleBookmark,
    onOpenEntry,
    onClickSmartTag,
  }) => {
    const dbMeta = useMemo(() => getDatabaseMeta(resolveEntryDatabaseId(entry)), [entry]);
    const titleInfo = useMemo(() => extractReaderDisplayTitle(entry.titleZh), [entry.titleZh]);
    const paletteIdx = useMemo(() => hashCardPalette(entry.id), [entry.id]);
    const cardMeta = useMemo(() => resolveTheaterCardMeta(entry), [entry]);
    const excerpt = useMemo(() => extractCardOriginalExcerpt(entry, 76), [entry]);

  const effectiveVisualKind =
    preferImageCover && cardMeta.hasImageFolios ? 'image-folio' : cardMeta.kind;

  const cardRef = useRef<HTMLElement | null>(null);
  const [folioPreview, setFolioPreview] = useState<CardFolioPreview | null>(() =>
    effectiveVisualKind === 'image-folio'
      ? (getCachedCardFolioPreview(entry.id, entry) ?? null)
      : null
  );
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgErrored, setImgErrored] = useState(false);
  const [useProxyFallback, setUseProxyFallback] = useState(false);

  // Sync instant preview & reset image state whenever card entry changes
  useEffect(() => {
    if (effectiveVisualKind !== 'image-folio') {
      setFolioPreview(null);
      setImgLoaded(false);
      setImgErrored(false);
      setUseProxyFallback(false);
      return;
    }
    const instant = getCachedCardFolioPreview(entry.id, entry);
    setFolioPreview(instant ?? null);
    setImgLoaded(false);
    setImgErrored(false);
    setUseProxyFallback(false);
  }, [effectiveVisualKind, entry]);

  // Lazily resolve real IIIF cover photo when no instant stub cover is present
  useEffect(() => {
    if (effectiveVisualKind !== 'image-folio' || typeof window === 'undefined') return;
    const cached = getCachedCardFolioPreview(entry.id, entry);
    if (cached !== undefined && cached !== null) {
      setFolioPreview(cached);
      return;
    }
    let cancelled = false;
    const loadNow = () => {
      void resolveCardFolioPreview(entry).then((res) => {
        if (!cancelled && res) {
          setFolioPreview(res);
          setImgErrored(false);
          setUseProxyFallback(false);
        }
      });
    };

    const el = cardRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      loadNow();
      return () => {
        cancelled = true;
      };
    }

    const obs = new IntersectionObserver(
      (items) => {
        if (items.some((it) => it.isIntersecting)) {
          obs.disconnect();
          loadNow();
        }
      },
      { rootMargin: '260px' }
    );
    obs.observe(el);
    return () => {
      cancelled = true;
      obs.disconnect();
    };
  }, [effectiveVisualKind, entry]);

  const activeFolioImgSrc = useMemo(() => {
    const raw = folioPreview?.imageUrl;
    if (!raw) return '';
    if (!useProxyFallback) return raw;
    return toFallbackProxiedImageUrl(raw) || raw;
  }, [folioPreview?.imageUrl, useProxyFallback]);

  const verseCount = getEffectiveEntryVerseCount(entry);

  const handleOpen = () => onOpenEntry(entry);

  const knownFolioCount = Math.max(
    folioPreview?.folioCount ?? 0,
    getCatalogStubHint(entry)?.folioCount ?? 0
  );

  const formattedVerseCountLabel =
    verseCount >= 10_000
      ? `${(verseCount / 10_000).toFixed(1).replace(/\.0$/, '')}万句`
      : `${verseCount} 句`;

  const footerRightLabel =
    effectiveVisualKind === 'image-folio'
      ? knownFolioCount > 1
        ? `${knownFolioCount} 张图卷`
        : '高清图卷'
      : effectiveVisualKind === 'han-sutra'
        ? entry.provenance?.manuscriptNotesZh?.match(/[\d,]+\s*字/)?.[0] || '古汉原典'
        : effectiveVisualKind === 'source-text'
          ? cardMeta.shortTagZh
          : verseCount > 0
            ? formattedVerseCountLabel
            : '经卷';

  const footerLeftLabel = isBookmarked
    ? '已收藏'
    : effectiveVisualKind === 'han-sutra'
      ? '48kHz正音'
      : effectiveVisualKind === 'image-folio'
        ? '梵音图文'
        : effectiveVisualKind === 'source-text'
          ? '原典放映'
          : '48kHz';

  const isDecodingRealPhoto = Boolean(activeFolioImgSrc && !imgLoaded && !imgErrored);

  return (
    <article
      ref={cardRef}
      className={`th-home-card is-kind-${effectiveVisualKind} ${isActive ? 'is-active' : ''}`}
      data-entry-id={entry.id}
      data-card-kind={effectiveVisualKind}
    >
      <div
        role="button"
        tabIndex={0}
        className={`th-card-thumb is-palette-${paletteIdx} is-kind-${effectiveVisualKind} ${imgLoaded && !imgErrored ? 'has-real-photo' : ''}`}
        onClick={handleOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleOpen();
          }
        }}
        aria-label={`进入全屏播放《${titleInfo.shortTitle}》`}
      >
        {/* Top-left authoritative database provenance badge + card media type chip */}
        <div className="th-card-top-badges">
          <span className="th-card-badge">{dbMeta.shortLabelZh}</span>
          {effectiveVisualKind !== 'mantra' && (
            <span className={`th-card-kind-pill is-${effectiveVisualKind}`}>
              {cardMeta.shortTagZh}
            </span>
          )}
        </div>

        {/* Douyin-style top-right multi-photo album badge on image-folio cards */}
        {effectiveVisualKind === 'image-folio' && (
          <div className="th-card-photo-stack-badge" aria-hidden="true">
            <ImageIcon size={11} />
            <span>{knownFolioCount > 1 ? `图文 ${knownFolioCount}` : '图文'}</span>
          </div>
        )}

        {/* Center Visual Stage: Tailored per database content type! */}
        {effectiveVisualKind === 'mantra' ? (
          <div className="th-card-wheel-stage">
            <div className="th-card-wheel-frame">
              <MantraWheelSvg entry={entry} variant="card" className="th-card-wheel-svg" />
            </div>
          </div>
        ) : effectiveVisualKind === 'image-folio' ? (
          <div
            className={`th-card-folio-stage ${imgLoaded && !imgErrored ? 'has-loaded-img' : ''} ${isDecodingRealPhoto ? 'is-decoding' : ''}`}
          >
            {activeFolioImgSrc && !imgErrored && (
              <>
                <img
                  src={activeFolioImgSrc}
                  alt=""
                  aria-hidden="true"
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className={`th-card-folio-backdrop ${imgLoaded ? 'is-loaded' : ''}`}
                />
                <img
                  src={activeFolioImgSrc}
                  alt={folioPreview?.label || titleInfo.shortTitle}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className={`th-card-folio-img ${imgLoaded ? 'is-loaded' : ''}`}
                  onLoad={() => setImgLoaded(true)}
                  onError={() => {
                    if (!useProxyFallback && folioPreview?.imageUrl && toFallbackProxiedImageUrl(folioPreview.imageUrl)) {
                      setUseProxyFallback(true);
                    } else {
                      setImgErrored(true);
                    }
                  }}
                />
              </>
            )}
            <div className={`th-card-folio-fallback ${imgLoaded && !imgErrored ? 'is-hidden' : ''}`}>
              <div className="th-card-folio-frame">
                <span className="th-card-folio-icon" aria-hidden="true">
                  <ImageIcon size={24} />
                </span>
                <div className="th-card-folio-title">{titleInfo.shortTitle}</div>
                <p className="th-card-folio-excerpt">{excerpt}</p>
                <span className="th-card-folio-callno">{entry.taishoNo}</span>
              </div>
            </div>
          </div>
        ) : effectiveVisualKind === 'han-sutra' ? (
          <div className="th-card-sutra-stage" lang="zh-Hant">
            <div className="th-card-sutra-folio">
              <div className="th-card-sutra-seal" aria-hidden="true">
                正音
              </div>
              <div className="th-card-sutra-heading">{titleInfo.shortTitle}</div>
              <p className="th-card-sutra-excerpt">{excerpt}</p>
            </div>
          </div>
        ) : (
          <div className="th-card-source-stage">
            <div className="th-card-source-sheet">
              <span className="th-card-source-lang-tag">{cardMeta.badgeZh}</span>
              <div className="th-card-source-heading">{titleInfo.shortTitle}</div>
              <p className="th-card-source-excerpt">{excerpt}</p>
            </div>
          </div>
        )}

        {/* Hover play pill (for video/audio cards; photo cards show crisp image zoom instead of covering the artwork) */}
        {effectiveVisualKind !== 'image-folio' && (
          <div className="th-card-hover-play" aria-hidden="true">
            <Play size={22} fill="currentColor" />
          </div>
        )}

        {/* Bottom overlay bar (exact Douyin Jingxuan card footer) */}
        <div className="th-card-thumb-footer">
          <button
            type="button"
            className={`th-card-like-pill ${isBookmarked ? 'is-liked' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleBookmark(entry.id);
            }}
            aria-label={isBookmarked ? '取消收藏' : '收藏本条'}
          >
            <Heart size={12} fill={isBookmarked ? 'currentColor' : 'none'} />
            <span>{footerLeftLabel}</span>
          </button>

          <span className="th-card-duration-pill">
            {effectiveVisualKind === 'image-folio' ? (
              <ImageIcon size={11} aria-hidden="true" />
            ) : effectiveVisualKind === 'han-sutra' ? (
              <BookOpen size={11} aria-hidden="true" />
            ) : effectiveVisualKind === 'source-text' ? (
              <FileText size={11} aria-hidden="true" />
            ) : (
              <Volume2 size={11} aria-hidden="true" />
            )}
            <span>{footerRightLabel}</span>
          </span>
        </div>
      </div>

      {/* Text metadata below the 16:9 thumbnail (exact Douyin Jingxuan typography) */}
      <div className="th-card-meta" onClick={handleOpen}>
        <h3 className="th-card-title" title={titleInfo.fullClassicalTitle || titleInfo.shortTitle}>
          <span>{titleInfo.shortTitle}</span>
          {smartTags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              className="th-card-inline-tag is-clickable"
              data-smart-tag-id={tag.id}
              title={`点击搜索「${tag.labelZh}」相关内容`}
              onClick={(e) => {
                e.stopPropagation();
                onClickSmartTag?.(tag);
              }}
            >
              #{tag.shortLabelZh}
            </button>
          ))}
        </h3>
        <div className="th-card-author-line">
          <span className="th-card-author-avatar" aria-hidden="true">
            {effectiveVisualKind === 'mantra' ? (
              <MantraWheelSvg entry={entry} variant="mini-avatar" />
            ) : effectiveVisualKind === 'image-folio' ? (
              <span className="th-card-mini-badge is-folio">图</span>
            ) : effectiveVisualKind === 'han-sutra' ? (
              <span className="th-card-mini-badge is-sutra">经</span>
            ) : (
              <span className="th-card-mini-badge is-source">典</span>
            )}
          </span>
          <span className="th-card-author">
            @{dbMeta.shortLabelZh} · {entry.taishoNo}
          </span>
          {entry.translatorZh && (
            <span className="th-card-translator">{entry.translatorZh}</span>
          )}
        </div>
      </div>
    </article>
  );
});

export const TheaterDiscoveryHome: React.FC<TheaterDiscoveryHomeProps> = React.memo(
  ({
    basePlaylist,
    allEntries,
    canonCatalog,
    classicIds,
    category,
    onCategoryChange,
    activeSmartTagId: controlledSmartTagId,
    onSmartTagChange,
    onClickSmartTag,
    onFilteredFeedChange,
    smartFacetsMod: externalSmartFacetsMod = null,
    bookmarkedIds,
    onToggleBookmark,
    onOpenCardFullscreen,
    activeEntryId,
    emptyKind = 'default',
    onResetToAll,
    initialCatExpanded = false,
  }) => {
    const [lazySmartMod, setLazySmartMod] = useState<TheaterSmartFacetsModule | null>(
      () => externalSmartFacetsMod ?? cachedTheaterSmartFacetsMod
    );
    const effectiveSmartMod = externalSmartFacetsMod ?? lazySmartMod;

    // Load smart facets engine lazily after First Paint (or immediately when picking a category)
    useEffect(() => {
      if (effectiveSmartMod || typeof window === 'undefined') return;
      let cancelled = false;
      const triggerLoad = () => {
        void loadTheaterSmartFacetsModule()
          .then((mod) => {
            if (!cancelled) setLazySmartMod(mod);
          })
          .catch(() => {});
      };
      if (category !== 'all') {
        triggerLoad();
        return () => {
          cancelled = true;
        };
      }
      const timer = window.setTimeout(triggerLoad, 180);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }, [effectiveSmartMod, category]);

    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
    const [internalSmartTagId, setInternalSmartTagId] = useState<string | null>(null);
    const [selectedFacetKind, setSelectedFacetKind] = useState<SmartFacetKind | null>(null);
    const [cbetaCollection, setCbetaCollection] = useState<CbetaCollectionCode>('all');
    const [catExpanded, setCatExpanded] = useState<boolean>(initialCatExpanded);
    const [catSearchQuery, setCatSearchQuery] = useState<string>('');
    const deferredCatQuery = useDeferredValue(catSearchQuery);
    const [subcatExpanded, setSubcatExpanded] = useState<boolean>(false);
    const [subcatSearchQuery, setSubcatSearchQuery] = useState<string>('');
    const [expandedTagLimit, setExpandedTagLimit] = useState<number>(SUBCAT_EXPANDED_STEP);
    const deferredSubcatQuery = useDeferredValue(subcatSearchQuery);

    const catStripRef = useRef<HTMLDivElement | null>(null);
    const subcatStripRef = useRef<HTMLDivElement | null>(null);
    const loadMoreRef = useRef<HTMLDivElement | null>(null);

    const resolvedSmartTagId =
      controlledSmartTagId !== undefined ? controlledSmartTagId : internalSmartTagId;

    const setSmartTagId = React.useCallback(
      (nextTagId: string | null) => {
        if (onSmartTagChange) {
          onSmartTagChange(nextTagId);
        } else {
          setInternalSmartTagId(nextTagId);
        }
      },
      [onSmartTagChange]
    );

    // Reset Level-2 sub-filters whenever Level-1 category switches
    const prevCategoryRef = useRef<DiscoveryCategoryId>(category);
    useEffect(() => {
      if (prevCategoryRef.current !== category) {
        prevCategoryRef.current = category;
        setCbetaCollection('all');
        setSelectedFacetKind(null);
        setSubcatExpanded(false);
        setSubcatSearchQuery('');
        setExpandedTagLimit(SUBCAT_EXPANDED_STEP);
        if (onSmartTagChange) onSmartTagChange(null);
        else setInternalSmartTagId(null);
      }
    }, [category, onSmartTagChange]);

    // Step 1: Category-level pool
    const categoryEntries = useMemo(
      () =>
        filterDiscoveryEntries({
          entries: basePlaylist,
          allEntries,
          canonCatalog,
          category,
          classicIds,
        }),
      [basePlaylist, allEntries, canonCatalog, category, classicIds]
    );

    // Step 2: Smart facets for the selected Level-1 category (same engine as Scriptorium 精读!)
    const smartFacetsInfo = useMemo(() => {
      if (!effectiveSmartMod || category === 'all') {
        return {
          facets: {
            tags: [],
            tagById: new Map(),
            entryIdsByTag: new Map(),
            primaryTagByEntryId: new Map(),
            tagsByEntryId: new Map(),
            kindCounts: { sutra: 0, family: 0, collection: 0 },
          },
          availableKinds: [] as SmartFacetKind[],
          defaultKind: 'sutra' as SmartFacetKind,
        };
      }
      return effectiveSmartMod.resolveTheaterCategorySmartFacets({
        category,
        categoryEntries,
        allEntries,
        canonCatalog,
        cbetaCollection,
      });
    }, [effectiveSmartMod, category, categoryEntries, allEntries, canonCatalog, cbetaCollection]);

    const activeFacetKind: SmartFacetKind = useMemo(() => {
      if (selectedFacetKind && smartFacetsInfo.availableKinds.includes(selectedFacetKind)) {
        return selectedFacetKind;
      }
      if (resolvedSmartTagId) {
        const activeTag = smartFacetsInfo.facets.tagById.get(resolvedSmartTagId);
        if (activeTag) return activeTag.kind;
      }
      return smartFacetsInfo.defaultKind;
    }, [selectedFacetKind, smartFacetsInfo, resolvedSmartTagId]);

    const tagsForActiveKind = useMemo(
      () => smartFacetsInfo.facets.tags.filter((t) => t.kind === activeFacetKind),
      [smartFacetsInfo.facets.tags, activeFacetKind]
    );

    const displayedSubcatTags = useMemo(() => {
      const q = deferredSubcatQuery.trim();
      if (q && effectiveSmartMod) {
        return effectiveSmartMod.filterSmartFacetTags(smartFacetsInfo.facets.tags, q);
      }
      return tagsForActiveKind;
    }, [deferredSubcatQuery, effectiveSmartMod, smartFacetsInfo.facets.tags, tagsForActiveKind]);

    const activeSmartTag = useMemo(
      () => (resolvedSmartTagId ? smartFacetsInfo.facets.tagById.get(resolvedSmartTagId) ?? null : null),
      [resolvedSmartTagId, smartFacetsInfo.facets.tagById]
    );

    // Step 3: Final filtered playlist (feeds BOTH card grid AND Fullscreen swipe playback!)
    const filteredEntries = useMemo(() => {
      if (!effectiveSmartMod) {
        if (category === 'cbeta_canon' && cbetaCollection !== 'all') {
          const prefix = `canon-scripture-${cbetaCollection}`.toUpperCase();
          return categoryEntries.filter((e) => e.id.toUpperCase().startsWith(prefix));
        }
        return categoryEntries;
      }
      return effectiveSmartMod.filterDiscoveryEntriesBySmartFacet({
        entries: categoryEntries,
        category,
        facets: smartFacetsInfo.facets,
        activeSmartTagId: activeSmartTag ? activeSmartTag.id : null,
        cbetaCollection,
      });
    }, [effectiveSmartMod, categoryEntries, category, smartFacetsInfo.facets, activeSmartTag, cbetaCollection]);

    const filteredEntriesRef = useRef(filteredEntries);
    filteredEntriesRef.current = filteredEntries;

    useEffect(() => {
      onFilteredFeedChange?.(filteredEntries);
    }, [filteredEntries, onFilteredFeedChange]);

    const preferImageCover = isImageCoverPreferredCategory(category);
    const preferImageCoverRef = useRef(preferImageCover);
    preferImageCoverRef.current = preferImageCover;

    const handleOpenCardStable = React.useCallback(
      (entry: DharaniEntry) => {
        const shouldPreferFolio =
          preferImageCoverRef.current && hasAssociatedImageFolios(entry);
        onOpenCardFullscreen(
          entry,
          filteredEntriesRef.current,
          shouldPreferFolio ? { preferFolioStage: true } : undefined
        );
      },
      [onOpenCardFullscreen]
    );

    useEffect(() => {
      setVisibleCount(PAGE_SIZE);
    }, [
      category,
      resolvedSmartTagId,
      cbetaCollection,
      basePlaylist.length,
      allEntries.length,
      canonCatalog?.length,
    ]);

    useEffect(() => {
      setExpandedTagLimit(SUBCAT_EXPANDED_STEP);
    }, [subcatExpanded, deferredSubcatQuery, activeFacetKind, category]);

    // Smooth auto-load more on scroll near bottom
    useEffect(() => {
      if (typeof IntersectionObserver === 'undefined') return;
      const el = loadMoreRef.current;
      if (!el || visibleCount >= filteredEntries.length) return;
      const obs = new IntersectionObserver(
        (entries) => {
          if (entries.some((it) => it.isIntersecting)) {
            setVisibleCount((n) => Math.min(filteredEntries.length, n + PAGE_SIZE));
          }
        },
        { rootMargin: '260px' }
      );
      obs.observe(el);
      return () => obs.disconnect();
    }, [visibleCount, filteredEntries.length]);

    const visibleEntries = useMemo(
      () => filteredEntries.slice(0, visibleCount),
      [filteredEntries, visibleCount]
    );

    // Precompute clickable smart tags for visible cards (WeakMap-backed O(1) lookup)
    const visibleCardSmartTags = useMemo(() => {
      const map = new Map<string, TheaterClickableSmartTag[]>();
      for (let i = 0; i < visibleEntries.length; i++) {
        const e = visibleEntries[i];
        map.set(
          e.id,
          effectiveSmartMod
            ? effectiveSmartMod.getEntryClickableSmartTags({
                entry: e,
                allEntries,
                canonCatalog,
                maxTags: 2,
              })
            : buildFastFallbackSmartTags(e)
        );
      }
      return map;
    }, [effectiveSmartMod, visibleEntries, allEntries, canonCatalog]);

    // Gently hydrate ONLY visible unhydrated cards so Mantra Wheels & original snippets populate cleanly
    const visibleStubKey = useMemo(() => {
      const seenShards = new Set<string>();
      const targets: string[] = [];
      for (let i = 0; i < visibleEntries.length; i++) {
        const e = visibleEntries[i];
        if (e.id.startsWith('canon-scripture-')) continue;
        const hint = getCatalogStubHint(e);
        if (!hint) continue;
        if (hint.verseCount > 0 && e.verses.length >= hint.verseCount) continue;
        if (hint.verseCount === 0 && e.provenance?.gretilRawUrl) continue;
        const shardKey = hint.shardFile || `id:${e.id}`;
        if (!seenShards.has(shardKey) && seenShards.size >= 4) continue;
        seenShards.add(shardKey);
        targets.push(e.id);
        if (targets.length >= 16) break;
      }
      return targets.join(',');
    }, [visibleEntries]);

    useEffect(() => {
      if (!visibleStubKey || typeof window === 'undefined') return;
      const targetIds = visibleStubKey.split(',').filter(Boolean);
      if (targetIds.length === 0) return;
      let cancelled = false;
      let idleId: number | null = null;
      const runHydration = () => {
        if (cancelled) return;
        void import('../../services/corpus/cloudCorpusService')
          .then((m) => m.ensureEntriesHydrated(targetIds))
          .catch(() => {});
      };
      const timer = window.setTimeout(() => {
        const ric = (
          window as unknown as {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          }
        ).requestIdleCallback;
        if (typeof ric === 'function') {
          idleId = ric(runHydration, { timeout: 650 });
        } else {
          runHydration();
        }
      }, 450);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
        if (idleId !== null) {
          const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void })
            .cancelIdleCallback;
          if (typeof cic === 'function') cic(idleId);
        }
      };
    }, [visibleStubKey]);

    const scrollCategoryStrip = (delta: number) => {
      catStripRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
    };

    const displayedCategories = useMemo(
      () => filterDiscoveryCategories(DISCOVERY_CATEGORIES, deferredCatQuery),
      [deferredCatQuery]
    );

    // Keep active category pinned right next to 「全部」 when collapsed so deep DB selections remain visible
    const collapsedCategories = useMemo(() => {
      if (category === 'all') return DISCOVERY_CATEGORIES;
      const activeIdx = DISCOVERY_CATEGORIES.findIndex((c) => c.id === category);
      if (activeIdx < 3) return DISCOVERY_CATEGORIES;
      const activeItem = DISCOVERY_CATEGORIES[activeIdx];
      return [
        DISCOVERY_CATEGORIES[0],
        activeItem,
        ...DISCOVERY_CATEGORIES.filter((c) => c.id !== 'all' && c.id !== category),
      ];
    }, [category]);

    useEffect(() => {
      if (catExpanded) return;
      if (catStripRef.current) {
        catStripRef.current.scrollTo?.({ left: 0, behavior: 'smooth' });
      }
    }, [category, catExpanded]);

    useEffect(() => {
      if (!catExpanded || typeof window === 'undefined') return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setCatExpanded(false);
          setCatSearchQuery('');
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [catExpanded]);

    const showSubcatBar =
      category !== 'all' &&
      (smartFacetsInfo.facets.tags.length > 0 || category === 'cbeta_canon');
    const canExpandSubcat =
      smartFacetsInfo.facets.tags.length > 6 || smartFacetsInfo.availableKinds.length > 1;
    const hasSubFilterActive = Boolean(activeSmartTag) || cbetaCollection !== 'all';

    // Keep the active tag pinned near the front when collapsed so user always sees selection
    const collapsedSubcatTags = useMemo(() => {
      const base = tagsForActiveKind.slice(0, 18);
      if (activeSmartTag && !base.some((t) => t.id === activeSmartTag.id)) {
        return [activeSmartTag, ...base];
      }
      return base;
    }, [tagsForActiveKind, activeSmartTag]);

    const visibleExpandedTags = useMemo(
      () => displayedSubcatTags.slice(0, expandedTagLimit),
      [displayedSubcatTags, expandedTagLimit]
    );

    return (
      <div id="theater-discovery-home" className="th-home-shell">
        {/* Level-1 Horizontal Douyin-Jingxuan Category Ribbon + Expandable All-Categories Panel */}
        <div
          id="theater-cat-bar"
          className={`th-cat-bar ${catExpanded ? 'is-expanded' : ''}`}
        >
          {catExpanded && (
            <div className="th-cat-expanded-head">
              <div className="th-cat-expanded-title">
                <span>全部分类</span>
                <span className="th-cat-expanded-badge">{DISCOVERY_CATEGORIES.length}</span>
              </div>

              <div className="th-cat-search-box">
                <Search size={12} className="th-cat-search-icon" aria-hidden="true" />
                <input
                  id="th-cat-search-input"
                  type="search"
                  className="th-cat-search-input"
                  placeholder="搜索分类或经库，如「房山」「藏文」「贝叶」…"
                  value={catSearchQuery}
                  onChange={(e) => setCatSearchQuery(e.target.value)}
                />
                {catSearchQuery && (
                  <button
                    type="button"
                    className="th-cat-search-clear"
                    onClick={() => setCatSearchQuery('')}
                    aria-label="清空分类搜索"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              <button
                id="th-cat-expand-toggle"
                type="button"
                className="th-cat-expand-btn is-open"
                aria-expanded={true}
                aria-controls="theater-cat-strip"
                onClick={() => {
                  setCatExpanded(false);
                  setCatSearchQuery('');
                }}
              >
                <span>收起</span>
                <ChevronUp size={13} aria-hidden="true" />
              </button>
            </div>
          )}

          <div className="th-cat-row-main">
            <div
              id="theater-cat-strip"
              ref={catStripRef}
              className={`th-cat-strip ${catExpanded ? 'is-multiline' : ''}`}
              role="tablist"
              aria-label="全库 32 大佛典与形态精选筛选"
            >
              {(catExpanded ? displayedCategories : collapsedCategories).map((cat) => (
                <button
                  key={cat.id}
                  id={`th-cat-${cat.id}`}
                  type="button"
                  role="tab"
                  aria-selected={category === cat.id}
                  className={`th-cat-pill ${category === cat.id ? 'active' : ''}`}
                  onClick={() => {
                    onCategoryChange(cat.id);
                    if (catExpanded) {
                      setCatExpanded(false);
                      setCatSearchQuery('');
                    }
                  }}
                >
                  {cat.labelZh}
                </button>
              ))}

              {catExpanded && displayedCategories.length === 0 && (
                <span className="th-cat-empty-hint">
                  未找到包含「{catSearchQuery.trim()}」的分类或经库
                </span>
              )}
            </div>

            {!catExpanded && (
              <div className="th-cat-right-actions">
                <div className="th-cat-scroll-arrows">
                  <button
                    type="button"
                    className="th-cat-arrow-btn"
                    onClick={() => scrollCategoryStrip(-240)}
                    aria-label="向左滚动分类"
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <button
                    type="button"
                    className="th-cat-arrow-btn"
                    onClick={() => scrollCategoryStrip(240)}
                    aria-label="向右滚动分类"
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>

                <button
                  id="th-cat-expand-toggle"
                  type="button"
                  className="th-cat-expand-btn"
                  aria-expanded={false}
                  aria-controls="theater-cat-strip"
                  onClick={() => setCatExpanded(true)}
                  title={`展开查看全部 ${DISCOVERY_CATEGORIES.length} 个分类与权威经库`}
                >
                  <span className="th-cat-expand-label">展开</span>
                  <span className="th-cat-expand-count">{DISCOVERY_CATEGORIES.length}</span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Level-2 Douyin-Style Smart Sutra/Family Sub-Filter Bar (Single-Row + Multi-Row Expand) */}
        {showSubcatBar && (
          <div
            id="theater-subcat-bar"
            className={`th-subcat-bar ${subcatExpanded ? 'is-expanded' : ''}`}
            role="region"
            aria-label="二级智能经典与法系筛选"
          >
            {/* Optional Expanded Controls Header (Kind Tabs + Inline Search + Collapse) */}
            {subcatExpanded && (
              <div className="th-subcat-expanded-head">
                {smartFacetsInfo.availableKinds.length > 1 && (
                  <div className="th-subcat-kind-tabs" role="tablist" aria-label="筛选维度切换">
                    {smartFacetsInfo.availableKinds.map((kind) => {
                      const isKindActive = activeFacetKind === kind && !deferredSubcatQuery.trim();
                      return (
                        <button
                          key={kind}
                          type="button"
                          role="tab"
                          aria-selected={isKindActive}
                          className={`th-subcat-kind-btn ${isKindActive ? 'active' : ''}`}
                          onClick={() => {
                            setSelectedFacetKind(kind);
                            setSubcatSearchQuery('');
                          }}
                        >
                          <span>{LOCAL_FACET_KIND_LABELS[kind]}</span>
                          <span className="th-subcat-kind-count">
                            {smartFacetsInfo.facets.kindCounts[kind]}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="th-subcat-search-box">
                  <Search size={12} className="th-subcat-search-icon" aria-hidden="true" />
                  <input
                    id="th-subcat-search-input"
                    type="search"
                    className="th-subcat-search-input"
                    placeholder="筛经典、本尊或梵文，如「不空」「大白伞盖」…"
                    value={subcatSearchQuery}
                    onChange={(e) => setSubcatSearchQuery(e.target.value)}
                  />
                  {subcatSearchQuery && (
                    <button
                      type="button"
                      className="th-subcat-search-clear"
                      onClick={() => setSubcatSearchQuery('')}
                      aria-label="清空标签搜索"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                {hasSubFilterActive && filteredEntries.length > 0 && (
                  <button
                    id="th-subcat-play-filtered-btn"
                    type="button"
                    className="th-subcat-play-cta"
                    onClick={() => handleOpenCardStable(filteredEntries[0])}
                    title={`以当前筛选结果（${filteredEntries.length} 条）进入全屏连播`}
                  >
                    <Play size={11} fill="currentColor" aria-hidden="true" />
                    <span>连播 {filteredEntries.length} 条</span>
                  </button>
                )}

                <button
                  id="th-subcat-expand-toggle"
                  type="button"
                  className="th-subcat-expand-btn is-open"
                  aria-expanded={true}
                  onClick={() => {
                    setSubcatExpanded(false);
                    setSubcatSearchQuery('');
                  }}
                >
                  <span>收起</span>
                  <ChevronUp size={13} aria-hidden="true" />
                </button>
              </div>
            )}

            <div className="th-subcat-row-main">
              <div
                ref={subcatStripRef}
                className={`th-subcat-strip ${subcatExpanded ? 'is-multiline' : ''}`}
                role="group"
                aria-label="智能子分类筛选标签"
              >
                {/* CBETA 藏别微切换 (仅在 CBETA 大藏经分类下显示) */}
                {category === 'cbeta_canon' && (
                  <div className="th-subcat-cbeta-group" role="group" aria-label="CBETA 藏别">
                    {LOCAL_CBETA_COLLECTION_PILLS.map((col) => (
                      <button
                        key={col.id}
                        type="button"
                        className={`th-subcat-pill is-cbeta-col ${cbetaCollection === col.id ? 'active' : ''}`}
                        onClick={() => {
                          setCbetaCollection(col.id);
                          setSmartTagId(null);
                        }}
                      >
                        {col.labelZh}
                      </button>
                    ))}
                    <span className="th-subcat-sep" aria-hidden="true" />
                  </div>
                )}

                {/* 全部 reset pill (exact Douyin Screenshot 1 red highlight) */}
                <button
                  id="th-subcat-pill-all"
                  type="button"
                  aria-pressed={!activeSmartTag}
                  className={`th-subcat-pill is-reset ${!activeSmartTag ? 'active' : ''}`}
                  onClick={() => setSmartTagId(null)}
                >
                  <span>全部</span>
                </button>

                {(subcatExpanded ? visibleExpandedTags : collapsedSubcatTags).map((tag) => {
                  const isActive = activeSmartTag?.id === tag.id;
                  return (
                    <button
                      key={tag.id}
                      id={`th-subcat-pill-${tag.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`}
                      type="button"
                      aria-pressed={isActive}
                      className={`th-subcat-pill ${isActive ? 'active' : ''}`}
                      title={
                        tag.subLabel
                          ? `${tag.labelZh}（${tag.subLabel}）· ${tag.count} 条`
                          : `${tag.labelZh} · ${tag.count} 条`
                      }
                      onClick={() => setSmartTagId(isActive ? null : tag.id)}
                    >
                      <span>{formatLocalPillLabel(tag)}</span>
                      <span className="th-subcat-pill-count">{tag.count}</span>
                    </button>
                  );
                })}

                {subcatExpanded && visibleExpandedTags.length < displayedSubcatTags.length && (
                  <button
                    type="button"
                    className="th-subcat-pill is-more"
                    onClick={() => setExpandedTagLimit((n) => n + SUBCAT_EXPANDED_STEP)}
                  >
                    <span>
                      展开更多 ({displayedSubcatTags.length - visibleExpandedTags.length})
                    </span>
                  </button>
                )}

                {subcatExpanded && displayedSubcatTags.length === 0 && (
                  <span className="th-subcat-empty-hint">
                    未找到包含「{subcatSearchQuery.trim()}」的经典或法系
                  </span>
                )}
              </div>

              {!subcatExpanded && (
                <div className="th-subcat-right-actions">
                  {hasSubFilterActive && filteredEntries.length > 0 && (
                    <button
                      id="th-subcat-play-filtered-btn"
                      type="button"
                      className="th-subcat-play-cta"
                      onClick={() => handleOpenCardStable(filteredEntries[0])}
                      title={`以当前筛选结果（${filteredEntries.length} 条）进入全屏连播`}
                    >
                      <Play size={11} fill="currentColor" aria-hidden="true" />
                      <span>连播 {filteredEntries.length}</span>
                    </button>
                  )}

                  {canExpandSubcat && (
                    <button
                      id="th-subcat-expand-toggle"
                      type="button"
                      className="th-subcat-expand-btn"
                      aria-expanded={false}
                      onClick={() => setSubcatExpanded(true)}
                      title="展开多行查看本库全部经典与法系筛选"
                    >
                      <span>展开全部 ({smartFacetsInfo.facets.tags.length})</span>
                      <ChevronDown size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 3-Column Douyin Jingxuan Card Grid */}
        <div className="th-home-scroll-area">
          {visibleEntries.length === 0 ? (
            <div className="th-home-empty">
              <Sparkles size={30} opacity={0.5} />
              <h3>
                {emptyKind === 'bookmarks'
                  ? '还没有收藏的经典或图卷'
                  : '当前筛选条件下暂无已加载的内容'}
              </h3>
              <p>
                {emptyKind === 'bookmarks'
                  ? '点击任意卡片左下角 ❤️ 或进入全屏双击画面即可收藏常诵经咒、古汉原典与图卷'
                  : '可切换「全部」子分类或其它权威经库分类浏览全集'}
              </p>
              {hasSubFilterActive ? (
                <button
                  type="button"
                  className="btn-scholarly primary is-pill-cta"
                  onClick={() => {
                    setSmartTagId(null);
                    setCbetaCollection('all');
                  }}
                >
                  显示本库全部内容
                </button>
              ) : (
                onResetToAll && (
                  <button
                    type="button"
                    className="btn-scholarly primary is-pill-cta"
                    onClick={onResetToAll}
                  >
                    查看全部精选内容
                  </button>
                )
              )}
            </div>
          ) : (
            <>
              <div id="theater-discovery-grid" className="th-home-grid">
                {visibleEntries.map((entry) => (
                  <DiscoveryMantraCard
                    key={entry.id}
                    entry={entry}
                    smartTags={visibleCardSmartTags.get(entry.id) || []}
                    isBookmarked={bookmarkedIds.has(entry.id)}
                    isActive={entry.id === activeEntryId}
                    preferImageCover={preferImageCover}
                    onToggleBookmark={onToggleBookmark}
                    onOpenEntry={handleOpenCardStable}
                    onClickSmartTag={onClickSmartTag}
                  />
                ))}
              </div>

              {visibleCount < filteredEntries.length && (
                <div ref={loadMoreRef} className="th-home-load-more">
                  <button
                    type="button"
                    className="th-load-more-btn"
                    onClick={() =>
                      setVisibleCount((n) => Math.min(filteredEntries.length, n + PAGE_SIZE))
                    }
                  >
                    加载更多内容（已显示 {visibleCount} / {filteredEntries.length}）
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }
);
