import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FileText,
  Heart,
  Image as ImageIcon,
  Play,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import {
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../../core/databases/databaseCatalog';
import { getCatalogStubHint } from '../../core/corpus/catalogIndexTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import {
  extractCardOriginalExcerpt,
  hasAssociatedImageFolios,
  resolveTheaterCardKind,
  resolveTheaterCardMeta,
} from '../../core/theater/theaterCardKind';
import { buildCanonTheaterEntries } from '../../core/theater/theaterFeedPlaylist';
import {
  getCachedCardFolioPreview,
  resolveCardFolioPreview,
  type CardFolioPreview,
} from '../../core/theater/theaterCardPreviewLoader';
import { MantraWheelSvg } from './MantraWheelSvg';

export type DiscoveryCategoryId =
  | 'all'
  | 'kind_han_sutra'
  | 'kind_image_folio'
  | 'kind_source_text'
  | DatabaseGroupId
  | 'merit_protect'
  | 'merit_purify'
  | 'merit_wisdom'
  | 'merit_pureland';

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
  { id: 'merit_protect', labelZh: '息灾护身' },
  { id: 'merit_purify', labelZh: '消业灭罪' },
  { id: 'merit_wisdom', labelZh: '开智增慧' },
  { id: 'merit_pureland', labelZh: '往生净土' },
] as const;

const MERIT_KEYWORD_MATCHERS: Record<string, RegExp> = {
  merit_protect:
    /护|護|伞盖|傘蓋|楞严|楞嚴|孔雀|降魔|息灾|息災|除障|金刚|金剛|不动|不動|摩利支|护国|護國|救护|救護|tārā|rakṣā|vajra|sitātapatr/i,
  merit_purify:
    /灭罪|滅罪|尊胜|尊勝|大悲|忏|懺|净业|淨業|宝箧|寶篋|随求|隨求|百字|消业|消業|拔济|拔濟|灭恶趣|滅惡趣|uṣṇīṣa|vijaya|pratisarā|avalokiteśvara/i,
  merit_wisdom:
    /心经|心經|般若|文殊|虚空藏|虛空藏|智慧|辨才|妙音|大智|总持|總持|prajñā|mañjuśrī|sarasvatī|dhāraṇī/i,
  merit_pureland:
    /往生|阿弥陀|阿彌陀|无量寿|無量壽|药师|藥師|观音|觀音|观自在|觀自在|极乐|極樂|净土|淨土|莲华|蓮華|六字|amitābha|amitāyus|bhaiṣajya|sukhāvatī|padma/i,
};

function hashCardPalette(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 6;
}

function matchesRegexAcrossEntryFields(re: RegExp, entry: DharaniEntry): boolean {
  return (
    re.test(entry.titleZh) ||
    (Boolean(entry.meritsAndSummaryZh) && re.test(entry.meritsAndSummaryZh)) ||
    (Boolean(entry.deityZh) && re.test(entry.deityZh)) ||
    (Boolean(entry.sutraSourceZh) && re.test(entry.sutraSourceZh)) ||
    (Boolean(entry.titleSanskritIast) && re.test(entry.titleSanskritIast)) ||
    (Boolean(entry.provenance?.rawSnippet) && re.test(entry.provenance!.rawSnippet!))
  );
}

const CARD_HASHTAGS_CACHE = new WeakMap<DharaniEntry, string[]>();

function deriveCardHashtags(entry: DharaniEntry): string[] {
  const cached = CARD_HASHTAGS_CACHE.get(entry);
  if (cached) return cached;
  const tags: string[] = [];
  const kindMeta = resolveTheaterCardMeta(entry);
  if (kindMeta.kind === 'han-sutra') {
    tags.push('古汉正音');
  } else if (kindMeta.kind === 'image-folio') {
    tags.push('高清图卷');
  } else if (kindMeta.kind === 'source-text') {
    tags.push(kindMeta.shortTagZh);
  }
  if (tags.length < 2 && matchesRegexAcrossEntryFields(MERIT_KEYWORD_MATCHERS.merit_protect, entry)) {
    tags.push('息灾护身');
  }
  if (tags.length < 2 && matchesRegexAcrossEntryFields(MERIT_KEYWORD_MATCHERS.merit_purify, entry)) {
    tags.push('消业灭罪');
  }
  if (tags.length < 2 && matchesRegexAcrossEntryFields(MERIT_KEYWORD_MATCHERS.merit_wisdom, entry)) {
    tags.push('开智证悟');
  }
  if (tags.length < 2 && matchesRegexAcrossEntryFields(MERIT_KEYWORD_MATCHERS.merit_pureland, entry)) {
    tags.push('净土安乐');
  }
  if (tags.length === 0) {
    const db = getDatabaseMeta(resolveEntryDatabaseId(entry));
    tags.push(db.shortLabelZh.replace(/^DB\d+\s*/i, '') || '权威原典');
  }
  const res = tags.slice(0, 2);
  CARD_HASHTAGS_CACHE.set(entry, res);
  return res;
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
    const verses = Math.max(e.verses.length, stub?.verseCount ?? 0);
    const hasContent = verses > 0 ? 1 : 0;
    const isChant = (stub?.hasSanskrit && verses > 0) || e.verses.length > 0 ? 1 : 0;
    const hasRichSnippet =
      (e.provenance?.rawSnippet && e.provenance.rawSnippet.length > 24) ||
      (e.meritsAndSummaryZh && e.meritsAndSummaryZh.length > 24)
        ? 1
        : 0;
    const isImageFolio = hasAssociatedImageFolios(e) ? 1 : 0;
    const score =
      isClassic * 1_000_000_000 +
      hasContent * 100_000_000 +
      isChant * 10_000_000 +
      isImageFolio * 5_000_000 +
      hasRichSnippet * 1_000_000 +
      Math.min(999_999, verses);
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
  if (category === 'all') return entries;

  const fullPool = allEntries && allEntries.length > 0 ? allEntries : entries;
  const cache = getOrCreatePoolCache(fullPool, classicIds, canonCatalog);
  const cachedHit = cache.rankedByCategory.get(category);
  if (cachedHit) return cachedHit;

  if (category === 'cbeta_canon') {
    const canonCards = buildCanonTheaterEntries(canonCatalog);
    cache.rankedByCategory.set(category, canonCards);
    return canonCards;
  }

  if (category === 'kind_han_sutra') {
    const canonCards = buildCanonTheaterEntries(canonCatalog);
    const seen = new Set<string>(canonCards.map((c) => c.id));
    const corpusHan: DharaniEntry[] = [];
    for (let i = 0; i < fullPool.length; i++) {
      const e = fullPool[i];
      if (!seen.has(e.id) && resolveTheaterCardKind(e) === 'han-sutra') {
        seen.add(e.id);
        corpusHan.push(e);
      }
    }
    const combined = [...canonCards, ...rankDiscoveryEntries(corpusHan, classicIds)];
    cache.rankedByCategory.set(category, combined);
    return combined;
  }

  if (category === 'kind_image_folio') {
    const imageCards: DharaniEntry[] = [];
    for (let i = 0; i < fullPool.length; i++) {
      const e = fullPool[i];
      if (resolveTheaterCardKind(e) === 'image-folio' || hasAssociatedImageFolios(e)) {
        imageCards.push(e);
      }
    }
    // Prefer pure image-folio databases (DB23 SAT Zuzoubu, DB24 JP IIIF, DB7 CUDL, DB27 OTDO) first
    const pureImages = imageCards.filter((e) => resolveTheaterCardKind(e) === 'image-folio');
    const hybridImages = imageCards.filter((e) => resolveTheaterCardKind(e) !== 'image-folio');
    const combined = [
      ...rankDiscoveryEntries(pureImages, classicIds),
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

  if (category.startsWith('merit_')) {
    const re = MERIT_KEYWORD_MATCHERS[category];
    if (!re) return entries;
    const matched: DharaniEntry[] = [];
    for (let i = 0; i < fullPool.length; i++) {
      const e = fullPool[i];
      if (matchesRegexAcrossEntryFields(re, e)) {
        matched.push(e);
      }
    }
    // Also surface matching flagship CBETA scriptures in merit categories
    const canonCards = buildCanonTheaterEntries(canonCatalog);
    for (let i = 0; i < Math.min(canonCards.length, 60); i++) {
      if (matchesRegexAcrossEntryFields(re, canonCards[i])) {
        matched.push(canonCards[i]);
      }
    }
    const ranked = rankDiscoveryEntries(matched, classicIds);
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
  const ranked = rankDiscoveryEntries(bucket, classicIds);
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
  bookmarkedIds: ReadonlySet<string>;
  onToggleBookmark: (entryId: string) => void;
  onOpenCardFullscreen: (entry: DharaniEntry, categoryFeed: DharaniEntry[]) => void;
  activeEntryId?: string;
  emptyKind?: 'bookmarks' | 'default';
  onResetToAll?: () => void;
}

const PAGE_SIZE = 16;

const DiscoveryMantraCard: React.FC<{
  entry: DharaniEntry;
  isBookmarked: boolean;
  isActive: boolean;
  preferImageCover?: boolean;
  onToggleBookmark: (id: string) => void;
  onOpenEntry: (entry: DharaniEntry) => void;
}> = React.memo(({ entry, isBookmarked, isActive, preferImageCover = false, onToggleBookmark, onOpenEntry }) => {
  const dbMeta = useMemo(() => getDatabaseMeta(resolveEntryDatabaseId(entry)), [entry]);
  const titleInfo = useMemo(() => extractReaderDisplayTitle(entry.titleZh), [entry.titleZh]);
  const paletteIdx = useMemo(() => hashCardPalette(entry.id), [entry.id]);
  const tags = useMemo(() => deriveCardHashtags(entry), [entry]);
  const cardMeta = useMemo(() => resolveTheaterCardMeta(entry), [entry]);
  const excerpt = useMemo(() => extractCardOriginalExcerpt(entry, 76), [entry]);

  const effectiveVisualKind =
    preferImageCover && cardMeta.hasImageFolios ? 'image-folio' : cardMeta.kind;

  const cardRef = useRef<HTMLElement | null>(null);
  const [folioPreview, setFolioPreview] = useState<CardFolioPreview | null>(() =>
    effectiveVisualKind === 'image-folio' ? (getCachedCardFolioPreview(entry.id) ?? null) : null
  );
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgErrored, setImgErrored] = useState(false);

  // Lazily resolve real IIIF cover photo ONLY when an image-folio card enters the viewport
  useEffect(() => {
    if (effectiveVisualKind !== 'image-folio' || typeof window === 'undefined') return;
    const cached = getCachedCardFolioPreview(entry.id);
    if (cached !== undefined) {
      setFolioPreview(cached);
      return;
    }
    let cancelled = false;
    const loadNow = () => {
      void resolveCardFolioPreview(entry).then((res) => {
        if (!cancelled && res) {
          setFolioPreview(res);
          setImgErrored(false);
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
      { rootMargin: '220px' }
    );
    obs.observe(el);
    return () => {
      cancelled = true;
      obs.disconnect();
    };
  }, [effectiveVisualKind, entry]);

  const verseCount =
    entry.verses.length > 0 ? entry.verses.length : (getCatalogStubHint(entry)?.verseCount ?? 0);

  const handleOpen = () => onOpenEntry(entry);

  const footerRightLabel =
    effectiveVisualKind === 'image-folio'
      ? folioPreview && folioPreview.folioCount > 1
        ? `${folioPreview.folioCount} 幅图卷`
        : '高清图卷'
      : effectiveVisualKind === 'han-sutra'
        ? entry.provenance?.manuscriptNotesZh?.match(/[\d,]+\s*字/)?.[0] || '古汉原典'
        : effectiveVisualKind === 'source-text'
          ? cardMeta.shortTagZh
          : verseCount > 0
            ? `${verseCount} 句`
            : '经卷';

  const footerLeftLabel = isBookmarked
    ? '已收藏'
    : effectiveVisualKind === 'han-sutra'
      ? '48kHz正音'
      : effectiveVisualKind === 'image-folio'
        ? 'IIIF图卷'
        : effectiveVisualKind === 'source-text'
          ? '原典放映'
          : '48kHz';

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
        className={`th-card-thumb is-palette-${paletteIdx} is-kind-${effectiveVisualKind}`}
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

        {/* Center Visual Stage: Tailored per database content type! */}
        {effectiveVisualKind === 'mantra' ? (
          <div className="th-card-wheel-stage">
            <div className="th-card-wheel-frame">
              <MantraWheelSvg entry={entry} variant="card" className="th-card-wheel-svg" />
            </div>
          </div>
        ) : effectiveVisualKind === 'image-folio' ? (
          <div className="th-card-folio-stage">
            {folioPreview?.imageUrl && !imgErrored && (
              <img
                src={folioPreview.imageUrl}
                alt={folioPreview.label || titleInfo.shortTitle}
                loading="lazy"
                decoding="async"
                className={`th-card-folio-img ${imgLoaded ? 'is-loaded' : ''}`}
                onLoad={() => setImgLoaded(true)}
                onError={() => setImgErrored(true)}
              />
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

        {/* Hover play pill */}
        <div className="th-card-hover-play" aria-hidden="true">
          <Play size={22} fill="currentColor" />
        </div>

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
          {tags.map((t) => (
            <span key={t} className="th-card-inline-tag">
              #{t}
            </span>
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
    bookmarkedIds,
    onToggleBookmark,
    onOpenCardFullscreen,
    activeEntryId,
    emptyKind = 'default',
    onResetToAll,
  }) => {
    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
    const catStripRef = useRef<HTMLDivElement | null>(null);
    const loadMoreRef = useRef<HTMLDivElement | null>(null);

    const filteredEntries = useMemo(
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

    const filteredEntriesRef = useRef(filteredEntries);
    filteredEntriesRef.current = filteredEntries;

    const handleOpenCardStable = React.useCallback(
      (entry: DharaniEntry) => {
        onOpenCardFullscreen(entry, filteredEntriesRef.current);
      },
      [onOpenCardFullscreen]
    );

    useEffect(() => {
      setVisibleCount(PAGE_SIZE);
    }, [category, basePlaylist.length, allEntries.length, canonCatalog?.length]);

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

    const preferImageCover =
      category === 'kind_image_folio' ||
      category === 'db23_sat_iconography_hbg' ||
      category === 'db24_jp_iiif_manuscripts' ||
      category === 'db14_utokyo_skt' ||
      category === 'db7_cudl_hidas' ||
      category === 'db27_otdo_dunhuang';

    return (
      <div id="theater-discovery-home" className="th-home-shell">
        {/* Horizontal Douyin-Jingxuan Category Ribbon (All 32 Databases + Media Modes + Merits) */}
        <div className="th-cat-bar">
          <div
            ref={catStripRef}
            className="th-cat-strip"
            role="tablist"
            aria-label="全库 32 大佛典与形态精选筛选"
          >
            {DISCOVERY_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                id={`th-cat-${cat.id}`}
                type="button"
                role="tab"
                aria-selected={category === cat.id}
                className={`th-cat-pill ${category === cat.id ? 'active' : ''}`}
                onClick={() => onCategoryChange(cat.id)}
              >
                {cat.labelZh}
              </button>
            ))}
          </div>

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
        </div>

        {/* 3-Column Douyin Jingxuan Card Grid */}
        <div className="th-home-scroll-area">
          {visibleEntries.length === 0 ? (
            <div className="th-home-empty">
              <Sparkles size={30} opacity={0.5} />
              <h3>
                {emptyKind === 'bookmarks'
                  ? '还没有收藏的经典或图卷'
                  : '当前分类暂无已加载的内容'}
              </h3>
              <p>
                {emptyKind === 'bookmarks'
                  ? '点击任意卡片左下角 ❤️ 或进入全屏双击画面即可收藏常诵经咒、古汉原典与图卷'
                  : '可切换「全部」或其它权威经库分类浏览全集'}
              </p>
              {onResetToAll && (
                <button
                  type="button"
                  className="btn-scholarly primary is-pill-cta"
                  onClick={onResetToAll}
                >
                  查看全部精选内容
                </button>
              )}
            </div>
          ) : (
            <>
              <div id="theater-discovery-grid" className="th-home-grid">
                {visibleEntries.map((entry) => (
                  <DiscoveryMantraCard
                    key={entry.id}
                    entry={entry}
                    isBookmarked={bookmarkedIds.has(entry.id)}
                    isActive={entry.id === activeEntryId}
                    preferImageCover={preferImageCover}
                    onToggleBookmark={onToggleBookmark}
                    onOpenEntry={handleOpenCardStable}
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
