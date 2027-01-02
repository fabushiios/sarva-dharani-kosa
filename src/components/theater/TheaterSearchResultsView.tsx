/**
 * src/components/theater/TheaterSearchResultsView.tsx
 *
 * Douyin-Style Native In-Theater Search Results View:
 * - Mirrors douyin.com/search/<query>?type=general layout & interaction craft:
 *   1. Primary tabs row (综合 / 经咒 / 经库 / 大藏经) + right segmented [多列 | 单列] toggle + [筛选 ⌄]
 *   2. Scrollable sub-filter pill strip (全部 + matched authoritative databases + related queries) with < > arrows
 *   3. Hero Flagship Database Collection Box (avatar + verified badge + stats + crimson CTA + 5-card horizontal carousel)
 *   4. Multi-column portrait card grid (多列) OR rich single-column feed (单列) with keyword highlights
 *   5. Matched Databases collection tab (经库) & full-text CBETA Canon search tab (大藏经)
 * - Clicking any mantra card launches Douyin Fullscreen Cinema Player with the search feed queued (never jumps to 精读模式!)
 * - Clicking any CBETA canon scripture opens the in-theater Canon Reader Modal (never jumps to 精读模式!)
 */
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignJustify,
  BadgeCheck,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  Heart,
  LayoutGrid,
  Loader2,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import { getRelatedQuerySuggestions } from '../../core/canon/cbetaBulei';
import {
  DATABASE_CATALOG_LIST,
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../../core/databases/databaseCatalog';
import { getCatalogStubHint } from '../../core/corpus/catalogIndexTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import {
  type DatabaseGroupedSearchResult,
  type UnifiedDatabaseSearchHit,
} from '../../core/search/searchEngine';
import { useStreamingSearch } from '../../core/search/useStreamingSearch';
import { ensureEntriesHydrated } from '../../services/corpus/cloudCorpusService';
import {
  loadMeritsCatalogPatch,
  lookupCatalogMerit,
  type MeritCatalogPatchItem,
} from '../../services/corpus/meritsService';
import {
  THEATER_SEARCH_PRIMARY_TABS,
  buildDatabaseShelfGroups,
  buildFlagshipShelfModel,
  buildHighlightSegments,
  extractPlayableFeedFromHits,
  filterAndSortTheaterSearchHits,
  formatHitDurationPill,
  getHitVerseCount,
  isHitPlayableMantra,
  type TheaterDatabaseShelfGroup,
  type TheaterFlagshipShelfModel,
  type TheaterSearchContentFilter,
  type TheaterSearchLayoutMode,
  type TheaterSearchLengthFilter,
  type TheaterSearchMediaKindFilter,
  type TheaterSearchPrimaryTab,
  type TheaterSearchSortOrder,
} from '../../core/theater/theaterSearch';
import {
  extractSearchResultSmartFacets,
  getCanonItemClickableSmartTags,
  getEntryClickableSmartTags,
  type TheaterClickableSmartTag,
} from '../../core/theater/theaterSmartFacets';
import {
  buildCanonBodySearchJumpTarget,
  extractEmbeddedMantraMatchesForEntry,
  isConsolidatedSutraMantraFragment,
  type SutraMantraJumpTarget,
} from '../../core/theater/sutraMantraConsolidation';
import {
  isStrictClassicalChineseOnlyEntry,
  isStrictClassicalChineseOnlyStub,
} from '../../core/provenance/chantabilityCheck';
import { BrandSealIcon } from '../common/BrandSealIcon';
import { MantraWheelSvg } from './MantraWheelSvg';

import type { TheaterOpenCardOptions } from './TheaterDiscoveryHome';
import { hasAssociatedImageFolios } from '../../core/theater/theaterCardKind';

export interface TheaterSearchResultsViewProps {
  query: string;
  allEntries: DharaniEntry[];
  canonCatalog: CanonCatalogItem[];
  isLoadingCanonCatalog?: boolean;
  isLoadingCorpusCatalog?: boolean;
  bookmarkedIds: ReadonlySet<string>;
  activeEntryId?: string;
  onToggleBookmark: (entryId: string) => void;
  onQueryChange: (nextQuery: string) => void;
  onOpenEntryFullscreen: (
    entry: DharaniEntry,
    playlist: DharaniEntry[],
    initialVerseIdx?: number,
    jumpTarget?: SutraMantraJumpTarget | null,
    options?: TheaterOpenCardOptions
  ) => void;
  onOpenCanonScripture: (
    item: CanonCatalogItem,
    jumpTarget?: SutraMantraJumpTarget | null
  ) => void;
  onExitSearch: () => void;
  /** Optional initial layout override for SSR/unit tests */
  initialLayoutMode?: TheaterSearchLayoutMode;
  /** Optional initial primary tab override for SSR/unit tests */
  initialPrimaryTab?: TheaterSearchPrimaryTab;
  /** Optional initial filter popover open state for deterministic SSR/unit tests */
  initialFilterPanelOpen?: boolean;
}

const GRID_PAGE_SIZE = 24;
const LIST_PAGE_SIZE = 15;

const FALLBACK_HOT_QUERIES = [
  '大悲咒',
  '大白伞盖',
  '心经',
  '楞严咒',
  '大宝积经',
  '药师咒',
  '佛顶尊胜',
  '金刚经',
] as const;

const COLLECTION_SEAL_ZH: Record<string, string> = {
  T: '大正藏',
  X: '卍续藏',
  J: '嘉兴藏',
  F: '房山石经',
  K: '高丽藏',
  B: '大藏经补编',
  C: '中华大藏经',
  D: '国图善本',
  G: '佛教大藏经',
  GA: '中国佛寺史志',
  GB: '中国佛寺志汇刊',
  I: '北朝佛教石刻',
  L: '乾隆大藏经',
  LC: '吕澂佛学',
  M: '卍正藏',
  N: '南传大藏经',
  P: '永乐北藏',
  S: '宋藏遗珍',
  U: '洪武南藏',
  Y: '印顺法师佛学',
  ZS: '正史佛教资料',
  ZW: '藏外佛教文献',
};

function hashCardPalette(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 6;
}

function getHitBookmarkId(hit: UnifiedDatabaseSearchHit): string {
  if (hit.entry) return hit.entry.id;
  if (hit.canonItem) return `canon-scripture-${hit.canonItem.id}`;
  return hit.key;
}

function getHitCleanShortTitle(hit: UnifiedDatabaseSearchHit): string {
  if (hit.entry) {
    return extractReaderDisplayTitle(hit.entry.titleZh).shortTitle;
  }
  return hit.titleText.replace(/^《|》$/g, '') || hit.titleText;
}

const HighlightedText: React.FC<{
  text: string;
  query: string;
  highlightTerms?: readonly string[];
}> = React.memo(({ text, query, highlightTerms }) => {
  const segments = useMemo(
    () => buildHighlightSegments(text, query, highlightTerms),
    [text, query, highlightTerms]
  );
  return (
    <>
      {segments.map((seg, i) =>
        seg.hit ? (
          <mark key={i} className="th-search-hit-mark">
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
});

const CanonSutraVisualCover: React.FC<{ item: CanonCatalogItem }> = React.memo(({ item }) => {
  const seal = COLLECTION_SEAL_ZH[item.collection] || item.collection || '大藏经';
  const shortTitle = item.title.length > 18 ? `${item.title.slice(0, 18)}…` : item.title;
  return (
    <div className="th-sutra-cover-art" aria-hidden="true">
      <div className="th-sutra-cover-frame">
        <span className="th-sutra-cover-seal">{seal}</span>
        <span className="th-sutra-cover-title">{shortTitle}</span>
        <span className="th-sutra-cover-code">{item.id}</span>
      </div>
    </div>
  );
});

/** Douyin Portrait Search Result Card (Used inside both the Flagship 5-Card Carousel & Multi-Column Grid) */
const TheaterSearchPortraitCard: React.FC<{
  hit: UnifiedDatabaseSearchHit;
  smartTags: readonly TheaterClickableSmartTag[];
  query: string;
  highlightTerms?: readonly string[];
  isBookmarked: boolean;
  isActive: boolean;
  compact?: boolean;
  onToggleBookmark: (id: string) => void;
  onOpenHit: (hit: UnifiedDatabaseSearchHit) => void;
  onClickSmartTag: (tag: TheaterClickableSmartTag) => void;
}> = React.memo(
  ({
    hit,
    smartTags,
    query,
    highlightTerms,
    isBookmarked,
    isActive,
    compact = false,
    onToggleBookmark,
    onOpenHit,
    onClickSmartTag,
  }) => {
    const dbMeta = useMemo(() => getDatabaseMeta(hit.dbId), [hit.dbId]);
    const paletteIdx = useMemo(() => hashCardPalette(hit.key), [hit.key]);
    const shortTitle = useMemo(() => getHitCleanShortTitle(hit), [hit]);
    const durationLabel = useMemo(() => formatHitDurationPill(hit), [hit]);
    const bookmarkId = getHitBookmarkId(hit);
    const isPlayable = isHitPlayableMantra(hit);
    const snippet = hit.snippets[0] || '';

    const handleOpen = () => onOpenHit(hit);

    return (
      <article
        className={`th-search-card ${compact ? 'is-carousel-card' : ''} ${isActive ? 'is-active' : ''}`}
        data-hit-key={hit.key}
        data-hit-kind={hit.kind}
      >
        <div
          role="button"
          tabIndex={0}
          className={`th-search-thumb is-palette-${paletteIdx}`}
          onClick={handleOpen}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleOpen();
            }
          }}
          aria-label={
            hit.kind === 'canon-scripture'
              ? `在剧场内阅读原典《${shortTitle}》`
              : `进入全屏沉浸持诵《${shortTitle}》`
          }
        >
          {/* Top-left DB badge + Top-right hit locator badge */}
          <div className="th-search-thumb-top">
            <span className="th-card-badge">{dbMeta.shortLabelZh}</span>
            {hit.key.startsWith('sutra-mantra-') && hit.matchedVerseIndex !== undefined ? (
              <span className="th-search-match-pill">全经定位 · 第 {hit.matchedVerseIndex + 1} 句</span>
            ) : isConsolidatedSutraMantraFragment(hit.entry) ? (
              <span className="th-search-match-pill">全经咒语定位</span>
            ) : hit.matchedVerseIndex !== undefined ? (
              <span className="th-search-match-pill">第 {hit.matchedVerseIndex + 1} 句</span>
            ) : hit.hitCount > 1 ? (
              <span className="th-search-match-pill">命中 {hit.hitCount} 处</span>
            ) : hit.hasCompleteSanskrit ? (
              <span className="th-search-match-pill is-skt">梵本</span>
            ) : hit.canonItem && hit.canonItem.dharani > 0 ? (
              <span className="th-search-match-pill is-skt">含 {hit.canonItem.dharani} 咒</span>
            ) : null}
          </div>

          {/* Center Artwork: Mantra Wheel for mantras, Gilded Sutra Plaque for CBETA scriptures */}
          <div className="th-search-visual-stage">
            {hit.entry ? (
              <div className="th-search-wheel-frame">
                <MantraWheelSvg
                  entry={hit.entry}
                  variant="card"
                  className="th-search-wheel-svg"
                />
              </div>
            ) : hit.canonItem ? (
              <CanonSutraVisualCover item={hit.canonItem} />
            ) : null}
          </div>

          {/* Hover Play / Read Pill */}
          <div className="th-card-hover-play" aria-hidden="true">
            {isPlayable ? <Play size={22} fill="currentColor" /> : <BookOpen size={20} />}
          </div>

          {/* Bottom Overlay Bar (exact Douyin search card footer: heart left + duration/verses pill right) */}
          <div className="th-card-thumb-footer">
            <button
              type="button"
              className={`th-card-like-pill ${isBookmarked ? 'is-liked' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleBookmark(bookmarkId);
              }}
              aria-label={isBookmarked ? '取消收藏' : '收藏'}
            >
              <Heart size={12} fill={isBookmarked ? 'currentColor' : 'none'} />
              <span>{isBookmarked ? '已收藏' : isPlayable ? '48kHz' : '原典'}</span>
            </button>

            <span className="th-card-duration-pill">
              {isPlayable ? (
                <Volume2 size={11} aria-hidden="true" />
              ) : (
                <BookOpen size={11} aria-hidden="true" />
              )}
              <span>{durationLabel}</span>
            </span>
          </div>
        </div>

        {/* Douyin-style Metadata Below Cover */}
        <div className="th-search-card-meta" onClick={handleOpen}>
          <h3 className="th-search-card-title" title={hit.titleText}>
            <HighlightedText text={shortTitle} query={query} highlightTerms={highlightTerms} />
            {smartTags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                className="th-card-inline-tag is-clickable"
                data-smart-tag-id={tag.id}
                title={`点击搜索「${tag.labelZh}」相关内容`}
                onClick={(e) => {
                  e.stopPropagation();
                  onClickSmartTag(tag);
                }}
              >
                #{tag.shortLabelZh}
              </button>
            ))}
          </h3>

          {!compact && snippet && (
            <p className="th-search-card-snippet">
              <HighlightedText text={snippet} query={query} highlightTerms={highlightTerms} />
            </p>
          )}

          <div className="th-card-author-line">
            <span className="th-card-author-avatar" aria-hidden="true">
              {hit.entry ? (
                <MantraWheelSvg entry={hit.entry} variant="mini-avatar" />
              ) : (
                <BrandSealIcon />
              )}
            </span>
            <span className="th-card-author">
              @{dbMeta.shortLabelZh} · {hit.codeId}
            </span>
            {!compact && hit.bylineText && (
              <span className="th-card-translator">{hit.bylineText}</span>
            )}
          </div>
        </div>
      </article>
    );
  }
);

/** Douyin Single-Column Detailed Result Card (`单列` mode) */
const TheaterSearchSingleRowCard: React.FC<{
  hit: UnifiedDatabaseSearchHit;
  smartTags: readonly TheaterClickableSmartTag[];
  merit?: MeritCatalogPatchItem | null;
  query: string;
  highlightTerms?: readonly string[];
  isBookmarked: boolean;
  isActive: boolean;
  onToggleBookmark: (id: string) => void;
  onFilterDb: (dbId: DatabaseGroupId) => void;
  onOpenHit: (hit: UnifiedDatabaseSearchHit) => void;
  onClickSmartTag: (tag: TheaterClickableSmartTag) => void;
}> = React.memo(
  ({
    hit,
    smartTags,
    merit,
    query,
    highlightTerms,
    isBookmarked,
    isActive,
    onToggleBookmark,
    onFilterDb,
    onOpenHit,
    onClickSmartTag,
  }) => {
    const dbMeta = useMemo(() => getDatabaseMeta(hit.dbId), [hit.dbId]);
    const paletteIdx = useMemo(() => hashCardPalette(hit.key), [hit.key]);
    const shortTitle = useMemo(() => getHitCleanShortTitle(hit), [hit]);
    const durationLabel = useMemo(() => formatHitDurationPill(hit), [hit]);
    const bookmarkId = getHitBookmarkId(hit);
    const isPlayable = isHitPlayableMantra(hit);

    return (
      <article
        className={`th-search-list-card ${isActive ? 'is-active' : ''}`}
        data-hit-key={hit.key}
        data-hit-kind={hit.kind}
      >
        <div
          role="button"
          tabIndex={0}
          className={`th-search-list-cover is-palette-${paletteIdx}`}
          onClick={() => onOpenHit(hit)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenHit(hit);
            }
          }}
          aria-label={`打开《${shortTitle}》`}
        >
          <div className="th-search-visual-stage">
            {hit.entry ? (
              <div className="th-search-wheel-frame">
                <MantraWheelSvg
                  entry={hit.entry}
                  variant="card"
                  className="th-search-wheel-svg"
                />
              </div>
            ) : hit.canonItem ? (
              <CanonSutraVisualCover item={hit.canonItem} />
            ) : null}
          </div>

          <div className="th-card-hover-play" aria-hidden="true">
            {isPlayable ? <Play size={22} fill="currentColor" /> : <BookOpen size={20} />}
          </div>

          <div className="th-card-thumb-footer">
            <span className="th-card-duration-pill">
              {isPlayable ? <Volume2 size={11} /> : <BookOpen size={11} />}
              <span>{durationLabel}</span>
            </span>
          </div>
        </div>

        <div className="th-search-list-body">
          <div className="th-search-list-source-row">
            <span className="th-card-author-avatar" aria-hidden="true">
              {hit.entry ? (
                <MantraWheelSvg entry={hit.entry} variant="mini-avatar" />
              ) : (
                <BrandSealIcon />
              )}
            </span>
            <button
              type="button"
              className="th-search-source-chip"
              onClick={() => onFilterDb(hit.dbId)}
              title={`仅筛选 ${dbMeta.labelZh}`}
            >
              @{dbMeta.labelZh}
            </button>
            <span className="th-search-list-code">{hit.codeId}</span>
            {hit.bylineText && <span className="th-search-list-byline">· {hit.bylineText}</span>}
            {hit.key.startsWith('sutra-mantra-') && hit.matchedVerseIndex !== undefined ? (
              <span className="th-search-match-pill is-inline">
                全经定位 · 第 {hit.matchedVerseIndex + 1} 句
              </span>
            ) : isConsolidatedSutraMantraFragment(hit.entry) ? (
              <span className="th-search-match-pill is-inline">全经咒语定位</span>
            ) : hit.hitCount > 1 ? (
              <span className="th-search-match-pill is-inline">命中 {hit.hitCount} 处</span>
            ) : null}
          </div>

          <h3 className="th-search-list-title">
            <button
              type="button"
              className="th-search-list-title-btn"
              onClick={() => onOpenHit(hit)}
            >
              <HighlightedText text={shortTitle} query={query} highlightTerms={highlightTerms} />
            </button>
            {smartTags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                className="th-card-inline-tag is-clickable"
                data-smart-tag-id={tag.id}
                title={`点击搜索「${tag.labelZh}」相关内容`}
                onClick={(e) => {
                  e.stopPropagation();
                  onClickSmartTag(tag);
                }}
              >
                #{tag.shortLabelZh}
              </button>
            ))}
            {hit.hasCompleteSanskrit && <span className="th-search-skt-tag">完整梵本</span>}
          </h3>

          {merit?.s && merit.p !== 'none' && merit.p !== 'rule-non-merit-genre' && (
            <div className="th-search-list-merit">
              <span className="th-search-merit-label">
                <Sparkles size={12} aria-hidden="true" />
                原典功德
              </span>
              <span className="th-search-merit-summary">
                <HighlightedText text={merit.s} query={query} highlightTerms={highlightTerms} />
              </span>
            </div>
          )}

          {hit.snippets.length > 0 && (
            <div className="th-search-list-snippets">
              {hit.snippets.slice(0, 2).map((snip, sIdx) => (
                <p key={sIdx} className="th-search-list-snippet-line">
                  <HighlightedText text={snip} query={query} highlightTerms={highlightTerms} />
                </p>
              ))}
            </div>
          )}

          <div className="th-search-list-actions">
            <button
              type="button"
              className="th-search-primary-cta"
              onClick={() => onOpenHit(hit)}
            >
              {isPlayable ? <Play size={13} fill="currentColor" /> : <BookOpen size={13} />}
              <span>
                {isPlayable
                  ? hit.matchedVerseIndex !== undefined
                    ? `从第 ${hit.matchedVerseIndex + 1} 句沉浸持诵`
                    : '沉浸持诵播放'
                  : '在剧场内阅读原典'}
              </span>
            </button>

            <button
              type="button"
              className={`th-search-ghost-btn ${isBookmarked ? 'is-liked' : ''}`}
              onClick={() => onToggleBookmark(bookmarkId)}
            >
              <Heart size={13} fill={isBookmarked ? 'currentColor' : 'none'} />
              <span>{isBookmarked ? '已收藏' : '收藏'}</span>
            </button>
          </div>
        </div>
      </article>
    );
  }
);

/** Douyin-Style Hero / Database Collection Horizontal 5-Card Carousel Box */
const DatabaseCarouselShelf: React.FC<{
  id?: string;
  group: TheaterFlagshipShelfModel | TheaterDatabaseShelfGroup;
  getSmartTagsForHit: (hit: UnifiedDatabaseSearchHit) => readonly TheaterClickableSmartTag[];
  query: string;
  highlightTerms?: readonly string[];
  bookmarkedIds: ReadonlySet<string>;
  activeEntryId?: string;
  onToggleBookmark: (id: string) => void;
  onOpenHit: (hit: UnifiedDatabaseSearchHit) => void;
  onPlayGroup?: (hits: UnifiedDatabaseSearchHit[]) => void;
  onFilterDb: (dbId: DatabaseGroupId) => void;
  onClickSmartTag: (tag: TheaterClickableSmartTag) => void;
}> = React.memo(
  ({
    id,
    group,
    getSmartTagsForHit,
    query,
    highlightTerms,
    bookmarkedIds,
    activeEntryId,
    onToggleBookmark,
    onOpenHit,
    onPlayGroup,
    onFilterDb,
    onClickSmartTag,
  }) => {
    const stripRef = useRef<HTMLDivElement | null>(null);
    const [canScrollLeft, setCanScrollLeft] = useState(false);
    const [canScrollRight, setCanScrollRight] = useState(true);

    const hits = 'carouselHits' in group ? group.carouselHits : group.hits.slice(0, 10);
    const totalCount = 'totalDbCount' in group ? group.totalDbCount : group.totalCount;
    const leadEntry = hits.find((h) => h.entry)?.entry || null;

    const updateScrollState = useCallback(() => {
      const el = stripRef.current;
      if (!el) return;
      setCanScrollLeft(el.scrollLeft > 8);
      setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
    }, []);

    useEffect(() => {
      updateScrollState();
    }, [hits.length, updateScrollState]);

    const scrollStrip = (delta: number) => {
      stripRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
    };

    return (
      <section
        id={id}
        className="th-search-flagship-box"
        aria-label={`${group.dbMeta.labelZh} 精选搜索结果`}
      >
        {/* Exact Douyin Flagship Account / Collection Header */}
        <div className="th-search-flagship-head">
          <div
            className="th-search-flagship-profile"
            role="button"
            tabIndex={0}
            onClick={() => onFilterDb(group.dbId)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onFilterDb(group.dbId);
              }
            }}
          >
            <span className="th-search-flagship-avatar" aria-hidden="true">
              {leadEntry ? (
                <MantraWheelSvg entry={leadEntry} variant="avatar" />
              ) : (
                <span className="brand-seal th-search-flagship-seal">
                  <BrandSealIcon />
                </span>
              )}
              <span className="th-search-verified-dot">
                <BadgeCheck size={14} fill="currentColor" />
              </span>
            </span>

            <div className="th-search-flagship-info">
              <div className="th-search-flagship-title-row">
                <strong className="th-search-flagship-name">{group.dbMeta.labelZh}</strong>
                <span className="th-search-flagship-tag">权威经库</span>
              </div>
              <div className="th-search-flagship-stats">
                <span>命中 {totalCount} 部</span>
                {group.sanskritCount > 0 && (
                  <>
                    <span className="th-stat-sep">|</span>
                    <span>{group.sanskritCount} 部完整梵本</span>
                  </>
                )}
                {group.playableCount > 0 && (
                  <>
                    <span className="th-stat-sep">|</span>
                    <span>{group.playableCount} 部 48kHz 可诵</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="th-search-flagship-actions">
            {group.playableCount > 0 && onPlayGroup ? (
              <button
                type="button"
                className="th-search-flagship-cta"
                onClick={() => onPlayGroup(hits)}
              >
                <Play size={13} fill="currentColor" aria-hidden="true" />
                <span>一键连播</span>
              </button>
            ) : (
              <button
                type="button"
                className="th-search-flagship-cta"
                onClick={() => onFilterDb(group.dbId)}
              >
                <span>查看全部 ({totalCount})</span>
              </button>
            )}
          </div>
        </div>

        {/* Horizontal 5-Card Portrait Carousel with Floating Circular Edge Arrows */}
        <div className="th-search-carousel-wrap">
          <div
            ref={stripRef}
            className="th-search-carousel-track"
            onScroll={updateScrollState}
          >
            {hits.map((hit) => {
              const bmId = getHitBookmarkId(hit);
              return (
                <TheaterSearchPortraitCard
                  key={hit.key}
                  hit={hit}
                  smartTags={getSmartTagsForHit(hit)}
                  query={query}
                  highlightTerms={highlightTerms}
                  isBookmarked={bookmarkedIds.has(bmId)}
                  isActive={Boolean(hit.entry && hit.entry.id === activeEntryId)}
                  compact
                  onToggleBookmark={onToggleBookmark}
                  onOpenHit={onOpenHit}
                  onClickSmartTag={onClickSmartTag}
                />
              );
            })}
          </div>

          {canScrollLeft && (
            <button
              type="button"
              className="th-search-carousel-arrow is-left"
              onClick={() => scrollStrip(-560)}
              aria-label="向左查看更多"
            >
              <ChevronLeft size={18} />
            </button>
          )}
          {canScrollRight && hits.length > 3 && (
            <button
              type="button"
              className="th-search-carousel-arrow is-right"
              onClick={() => scrollStrip(560)}
              aria-label="向右查看更多"
            >
              <ChevronRight size={18} />
            </button>
          )}
        </div>
      </section>
    );
  }
);

const TheaterSearchSkeletonGrid: React.FC<{
  layoutMode: TheaterSearchLayoutMode;
  statusLabel?: string;
  count?: number;
}> = React.memo(({ layoutMode, statusLabel, count }) => {
  const n = count ?? (layoutMode === 'list' ? 5 : 8);
  const slots = Array.from({ length: n }, (_, i) => i);
  if (layoutMode === 'list') {
    return (
      <div className="th-search-skeleton-wrap" role="status" aria-live="polite" aria-label={statusLabel || '正在流式加载搜索结果'}>
        <div className="th-search-list">
          {slots.map((i) => (
            <div key={i} className="th-search-list-card th-search-skel-card" aria-hidden="true">
              <div className="th-search-list-cover th-skel-shimmer" />
              <div className="th-search-list-body">
                <div className="th-skel-line is-sm th-skel-shimmer" />
                <div className="th-skel-line is-lg th-skel-shimmer" />
                <div className="th-skel-line is-md th-skel-shimmer" />
                <div className="th-skel-line is-sm th-skel-shimmer" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="th-search-skeleton-wrap" role="status" aria-live="polite" aria-label={statusLabel || '正在流式加载搜索结果'}>
      <div className="th-search-grid">
        {slots.map((i) => (
          <div key={i} className="th-search-card th-search-skel-card" aria-hidden="true">
            <div className="th-search-thumb th-skel-shimmer" />
            <div className="th-search-card-meta">
              <div className="th-skel-line is-lg th-skel-shimmer" />
              <div className="th-skel-line is-md th-skel-shimmer" />
              <div className="th-skel-line is-sm th-skel-shimmer" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});

const TheaterSearchResultsViewInner: React.FC<TheaterSearchResultsViewProps> = ({
  query,
  allEntries,
  canonCatalog,
  isLoadingCanonCatalog = false,
  isLoadingCorpusCatalog = false,
  bookmarkedIds,
  activeEntryId,
  onToggleBookmark,
  onQueryChange,
  onOpenEntryFullscreen,
  onOpenCanonScripture,
  onExitSearch,
  initialLayoutMode = 'grid',
  initialPrimaryTab = 'all',
  initialFilterPanelOpen = false,
}) => {
  const deferredQuery = useDeferredValue(query);
  const [primaryTab, setPrimaryTab] = useState<TheaterSearchPrimaryTab>(initialPrimaryTab);
  const [layoutMode, setLayoutMode] = useState<TheaterSearchLayoutMode>(initialLayoutMode);
  const [selectedDb, setSelectedDb] = useState<DatabaseGroupId | 'all'>('all');
  const [selectedSmartFacetId, setSelectedSmartFacetId] = useState<string | null>(null);
  const [sortOrder, setSortOrder] = useState<TheaterSearchSortOrder>('relevance');
  const [contentFilter, setContentFilter] = useState<TheaterSearchContentFilter>('all');
  const [lengthFilter, setLengthFilter] = useState<TheaterSearchLengthFilter>('all');
  const [mediaKindFilter, setMediaKindFilter] = useState<TheaterSearchMediaKindFilter>('all');
  const [filterPanelOpen, setFilterPanelOpen] = useState<boolean>(initialFilterPanelOpen);
  const [visibleCount, setVisibleCount] = useState<number>(GRID_PAGE_SIZE);
  const [meritsPatch, setMeritsPatch] = useState<Record<string, MeritCatalogPatchItem>>({});

  const subChipStripRef = useRef<HTMLDivElement | null>(null);
  const filterAnchorRef = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadMeritsCatalogPatch()
      .then((patch) => {
        if (!cancelled) setMeritsPatch(patch);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Close floating filter popover on outside click or Escape (exact Screenshot 5 UX)
  useEffect(() => {
    if (!filterPanelOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (filterAnchorRef.current && !filterAnchorRef.current.contains(ev.target as Node)) {
        setFilterPanelOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setFilterPanelOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [filterPanelOpen]);

  // Reset sub-filters & pagination when query changes
  useEffect(() => {
    setSelectedDb('all');
    setSelectedSmartFacetId(null);
    setVisibleCount(layoutMode === 'grid' ? GRID_PAGE_SIZE : LIST_PAGE_SIZE);
  }, [query, layoutMode]);

  useEffect(() => {
    setVisibleCount(layoutMode === 'grid' ? GRID_PAGE_SIZE : LIST_PAGE_SIZE);
  }, [
    primaryTab,
    selectedDb,
    selectedSmartFacetId,
    sortOrder,
    contentFilter,
    lengthFilter,
    mediaKindFilter,
    layoutMode,
  ]);

  // True frame-budgeted streaming search across all 32 databases + CBETA catalog + CBETA full text + Smart Tags
  const {
    baseGrouped,
    sutraBodyHits,
    smartTagRecall,
    isStreamingCore,
    isStreamingAny,
    progressPercent,
    statusLabelZh,
  } = useStreamingSearch({
    query: deferredQuery,
    allEntries,
    canonCatalog,
    limitPerDb: 250,
    enableSmartTagRecall: true,
    enableCanonBodySearch: true,
    isLoadingCanonCatalog,
    isLoadingCorpusCatalog,
  });

  // Merge async CBETA full-text body hits, exact smart-tag recall, and embedded chapter mantras
  // inside matched multi-mantra full sutras into unified grouped results
  const mergedResult = useMemo<DatabaseGroupedSearchResult>(() => {
    const hasTagRecall =
      Boolean(smartTagRecall.matchedTag) &&
      (smartTagRecall.entries.length > 0 || smartTagRecall.canonItems.length > 0);
    const trimmedQ = deferredQuery.trim();

    // Check whether any top matched multi-mantra full sutra contains specific matching embedded mantras
    const embeddedMantraAdditions: Array<{ dbId: DatabaseGroupId; hit: UnifiedDatabaseSearchHit }> = [];
    if (trimmedQ.length >= 2) {
      const scannedSutraIds = new Set<string>();
      for (let i = 0; i < Math.min(baseGrouped.allHits.length, 24); i++) {
        const h = baseGrouped.allHits[i];
        const entry = h.entry;
        if (
          !entry ||
          entry.verses.length < 24 ||
          scannedSutraIds.has(entry.id) ||
          isConsolidatedSutraMantraFragment(entry)
        ) {
          continue;
        }
        scannedSutraIds.add(entry.id);
        const matches = extractEmbeddedMantraMatchesForEntry(entry, trimmedQ, 4);
        if (matches.length === 0) continue;
        const shortSutraTitle = extractReaderDisplayTitle(entry.titleZh).shortTitle;
        const dbMeta = getDatabaseMeta(h.dbId);
        for (let mIdx = 0; mIdx < matches.length; mIdx++) {
          const match = matches[mIdx];
          const m = match.mantra;
          const locLabel = match.chapterOrdinal
            ? `${match.chapterOrdinal}${match.chapterTitle ? ` · ${match.chapterTitle}` : ''}`
            : `第 ${m.startVerseIdx + 1} 句`;
          embeddedMantraAdditions.push({
            dbId: h.dbId,
            hit: {
              key: `sutra-mantra-${entry.id}-${m.id}`,
              dbId: h.dbId,
              dbLabelZh: dbMeta.labelZh,
              codeId: h.codeId,
              titleText: `${shortSutraTitle} · ${m.ordinalLabel}（${m.shortTitle}）`,
              bylineText: `${locLabel} · 点击直达全经咒语进度`,
              snippets: [match.snippet].filter(Boolean),
              hitCount: 1,
              score: Math.max(h.score - 2, match.score),
              kind: 'entry',
              entry,
              matchedVerseIndex: m.startVerseIdx,
              hasCompleteSanskrit: h.hasCompleteSanskrit,
            },
          });
        }
      }
    }

    if (sutraBodyHits.length === 0 && !hasTagRecall && embeddedMantraAdditions.length === 0) {
      return baseGrouped;
    }

    const byDatabase = new Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>();
    for (const [k, v] of baseGrouped.byDatabase.entries()) {
      byDatabase.set(k, v.slice());
    }
    const baseCountByDb = new Map<DatabaseGroupId, number>(
      baseGrouped.databaseCounts.map((c) => [c.dbId, c.count])
    );

    // 1) Merge Smart-Tag exact entries across all databases
    if (hasTagRecall && smartTagRecall.matchedTag) {
      const tagLabel = smartTagRecall.matchedTag.labelZh;
      const existingEntryHitById = new Map<string, UnifiedDatabaseSearchHit>();
      for (const list of byDatabase.values()) {
        for (let i = 0; i < list.length; i++) {
          if (list[i].entry) existingEntryHitById.set(list[i].entry!.id, list[i]);
        }
      }

      for (let i = 0; i < smartTagRecall.entries.length; i++) {
        const entry = smartTagRecall.entries[i];
        const prev = existingEntryHitById.get(entry.id);
        if (prev) {
          prev.score = Math.max(prev.score + 30, 150);
          continue;
        }
        const dbId = resolveEntryDatabaseId(entry);
        const dbMeta = getDatabaseMeta(dbId);
        const stubHint = getCatalogStubHint(entry);
        const strictChinese =
          isStrictClassicalChineseOnlyEntry(entry) || isStrictClassicalChineseOnlyStub(entry);
        const hasSkt =
          !strictChinese &&
          (Boolean(stubHint?.hasSanskrit) ||
            entry.verses.some((v) => Boolean(v.iast && v.iast.trim().length > 0)));
        const hit: UnifiedDatabaseSearchHit = {
          key: `entry-${entry.id}`,
          dbId,
          dbLabelZh: dbMeta.labelZh,
          codeId: entry.taishoNo || entry.provenance?.cbetaId || entry.id,
          titleText: entry.titleZh,
          bylineText: entry.translatorZh || entry.sutraSourceZh || dbMeta.shortLabelZh,
          snippets: [
            entry.sutraSourceZh ||
              entry.meritsAndSummaryZh ||
              `智能标签归类：#${tagLabel}`,
          ].filter(Boolean),
          hitCount: 1,
          score: 145,
          kind: 'entry',
          entry,
          hasCompleteSanskrit: hasSkt,
        };
        let list = byDatabase.get(dbId);
        if (!list) {
          list = [];
          byDatabase.set(dbId, list);
        }
        list.push(hit);
        existingEntryHitById.set(entry.id, hit);
        baseCountByDb.set(dbId, Math.max(baseCountByDb.get(dbId) ?? 0, list.length));
      }

      if (smartTagRecall.canonItems.length > 0) {
        const cbetaMeta = getDatabaseMeta('cbeta_canon');
        const cbetaList = byDatabase.get('cbeta_canon') || [];
        const existingCanonIds = new Set(
          cbetaList.map((h) => h.canonItem?.id).filter((id): id is string => Boolean(id))
        );
        for (let i = 0; i < smartTagRecall.canonItems.length; i++) {
          const item = smartTagRecall.canonItems[i];
          if (existingCanonIds.has(item.id)) continue;
          existingCanonIds.add(item.id);
          cbetaList.push({
            key: `canon-${item.id}`,
            dbId: 'cbeta_canon',
            dbLabelZh: cbetaMeta.labelZh,
            codeId: item.id,
            titleText: `《${item.title}》`,
            bylineText: `${item.byline || 'CBETA 藏经原典'} · 全文 ${(item.chars || 0).toLocaleString()} 字`,
            snippets: [`智能标签归类：#${tagLabel}`],
            hitCount: 1,
            score: 130,
            kind: 'canon-scripture',
            canonItem: item,
            hasCompleteSanskrit: false,
          });
        }
        byDatabase.set('cbeta_canon', cbetaList);
        baseCountByDb.set('cbeta_canon', Math.max(baseCountByDb.get('cbeta_canon') ?? 0, cbetaList.length));
      }
    }

    // 2) Merge async CBETA full-text body hits into `cbeta_canon`
    if (sutraBodyHits.length > 0) {
      const existingCbeta = byDatabase.get('cbeta_canon') || [];
      const seenCanonIds = new Set<string>();
      const cbetaMerged: UnifiedDatabaseSearchHit[] = [];

      const titleHitMap = new Map<string, UnifiedDatabaseSearchHit>();
      const embeddedByCanonId = new Map<string, UnifiedDatabaseSearchHit[]>();
      for (const h of existingCbeta) {
        if (!h.canonItem) continue;
        if (h.embeddedMantra) {
          const arr = embeddedByCanonId.get(h.canonItem.id);
          if (arr) arr.push(h);
          else embeddedByCanonId.set(h.canonItem.id, [h]);
        } else if (!titleHitMap.has(h.canonItem.id)) {
          titleHitMap.set(h.canonItem.id, h);
        }
      }

      const cbetaMeta = getDatabaseMeta('cbeta_canon');
      let newlyAddedCbetaBodyHits = 0;
      for (const bh of sutraBodyHits) {
        const existingEmbedded = embeddedByCanonId.get(bh.item.id);
        if (existingEmbedded && existingEmbedded.length > 0) {
          // Keep richer embedded mantra direct-jump cards intact instead of downgrading to a generic body card
          if (!seenCanonIds.has(bh.item.id)) {
            seenCanonIds.add(bh.item.id);
            for (const eh of existingEmbedded) cbetaMerged.push(eh);
          }
          continue;
        }
        seenCanonIds.add(bh.item.id);
        const prevTitleHit = titleHitMap.get(bh.item.id);
        if (!prevTitleHit) newlyAddedCbetaBodyHits += 1;
        cbetaMerged.push({
          key: bh.embeddedMantra
            ? `canon-mantra-${bh.item.id}-m${bh.embeddedMantra.mantraOrdinal}`
            : `canon-${bh.item.id}`,
          dbId: 'cbeta_canon',
          dbLabelZh: cbetaMeta.labelZh,
          codeId: bh.item.id,
          titleText: bh.embeddedMantra
            ? `${bh.embeddedMantra.mantraLabelZh}（《${bh.item.title}》）`
            : `《${bh.item.title}》`,
          bylineText: bh.embeddedMantra
            ? `${bh.item.byline || 'CBETA 藏经原典'} · 第 ${bh.embeddedMantra.mantraOrdinal} 咒 · 点击直达全经咒语位置`
            : `${bh.item.byline || 'CBETA 藏经原典'} · 全文 ${(bh.item.chars || 0).toLocaleString()} 字`,
          snippets: [bh.snippet],
          hitCount: bh.hitCount ?? 1,
          score: prevTitleHit ? prevTitleHit.score + 20 : bh.isLiteral ? 62 : 36,
          kind: 'canon-scripture',
          canonItem: bh.item,
          ...(bh.embeddedMantra ? { embeddedMantra: bh.embeddedMantra } : {}),
          hasCompleteSanskrit: false,
        });
      }

      for (const h of existingCbeta) {
        if (h.canonItem && !seenCanonIds.has(h.canonItem.id)) {
          cbetaMerged.push(h);
        }
      }

      byDatabase.set('cbeta_canon', cbetaMerged);
      const baseCbetaCount = baseCountByDb.get('cbeta_canon') ?? existingCbeta.length;
      baseCountByDb.set(
        'cbeta_canon',
        Math.max(cbetaMerged.length, baseCbetaCount + newlyAddedCbetaBodyHits)
      );
    }

    // 3) Merge searchable embedded mantra jump hits from matched multi-mantra full sutras
    if (embeddedMantraAdditions.length > 0) {
      const seenKeys = new Set<string>();
      for (const list of byDatabase.values()) {
        for (let i = 0; i < list.length; i++) seenKeys.add(list[i].key);
      }
      for (let i = 0; i < embeddedMantraAdditions.length; i++) {
        const { dbId, hit } = embeddedMantraAdditions[i];
        if (seenKeys.has(hit.key)) continue;
        seenKeys.add(hit.key);
        let list = byDatabase.get(dbId);
        if (!list) {
          list = [];
          byDatabase.set(dbId, list);
        }
        list.push(hit);
        baseCountByDb.set(dbId, Math.max(baseCountByDb.get(dbId) ?? 0, list.length));
      }
    }

    const databaseCounts: DatabaseGroupedSearchResult['databaseCounts'] = [];
    const allHits: UnifiedDatabaseSearchHit[] = [];
    for (const dbMeta of DATABASE_CATALOG_LIST) {
      const list = byDatabase.get(dbMeta.id);
      if (!list || list.length === 0) continue;
      list.sort((a, b) => b.score - a.score || a.codeId.localeCompare(b.codeId));
      databaseCounts.push({
        dbId: dbMeta.id,
        labelZh: dbMeta.labelZh,
        shortLabelZh: dbMeta.shortLabelZh,
        count: Math.max(list.length, baseCountByDb.get(dbMeta.id) ?? list.length),
      });
      for (let i = 0; i < list.length; i++) {
        allHits.push(list[i]);
      }
    }
    allHits.sort((a, b) => b.score - a.score || a.codeId.localeCompare(b.codeId));

    return {
      allHits,
      byDatabase,
      databaseCounts,
      totalCount: databaseCounts.reduce((acc, x) => acc + x.count, 0),
      mode: baseGrouped.mode,
      expandedTerms: baseGrouped.expandedTerms,
      highlightTerms: baseGrouped.highlightTerms,
    };
  }, [baseGrouped, sutraBodyHits, smartTagRecall, deferredQuery]);

  const tabCounts = useMemo(() => {
    let mantras = 0;
    let canon = 0;
    for (let i = 0; i < mergedResult.databaseCounts.length; i++) {
      const d = mergedResult.databaseCounts[i];
      if (d.dbId === 'cbeta_canon') canon += d.count;
      else mantras += d.count;
    }
    const cbetaHits = mergedResult.byDatabase.get('cbeta_canon') || [];
    for (let i = 0; i < cbetaHits.length; i++) {
      if (cbetaHits[i].embeddedMantra) mantras += 1;
    }
    return {
      all: mergedResult.totalCount,
      mantras,
      databases: mergedResult.databaseCounts.length,
      canon,
    };
  }, [mergedResult.byDatabase, mergedResult.databaseCounts, mergedResult.totalCount]);

  // Smart facet sub-chips extracted from the current search hits (Screenshot 4 row 2!)
  const isBrowserRuntime = typeof window !== 'undefined';
  const resultSmartFacets = useMemo(
    () =>
      extractSearchResultSmartFacets({
        hits: mergedResult.allHits,
        allEntries,
        canonCatalog,
        maxChips: 8,
        fastIfCold: isBrowserRuntime,
      }),
    [mergedResult.allHits, allEntries, canonCatalog, isBrowserRuntime]
  );

  const activeSmartFacetIds = useMemo(() => {
    if (!selectedSmartFacetId) return null;
    const found = resultSmartFacets.find((c) => c.tag.id === selectedSmartFacetId);
    return found ? found.matchedEntryIds : null;
  }, [selectedSmartFacetId, resultSmartFacets]);

  const filteredHits = useMemo(
    () =>
      filterAndSortTheaterSearchHits({
        grouped: mergedResult,
        primaryTab,
        selectedDb,
        contentFilter,
        sortOrder,
        bookmarkedIds,
        lengthFilter,
        mediaKindFilter,
        smartFacetIds: activeSmartFacetIds,
      }),
    [
      mergedResult,
      primaryTab,
      selectedDb,
      contentFilter,
      sortOrder,
      bookmarkedIds,
      lengthFilter,
      mediaKindFilter,
      activeSmartFacetIds,
    ]
  );

  const flagshipShelf = useMemo(
    () =>
      buildFlagshipShelfModel({
        grouped: mergedResult,
        filteredHits,
        primaryTab,
        selectedDb,
        layoutMode,
      }),
    [mergedResult, filteredHits, primaryTab, selectedDb, layoutMode]
  );

  const databaseShelfGroups = useMemo(
    () =>
      primaryTab === 'databases' ? buildDatabaseShelfGroups(mergedResult, filteredHits) : [],
    [primaryTab, mergedResult, filteredHits]
  );

  const gridOrListHits = useMemo(
    () => (flagshipShelf ? flagshipShelf.remainingHits : filteredHits),
    [flagshipShelf, filteredHits]
  );

  const visibleHits = useMemo(
    () => gridOrListHits.slice(0, visibleCount),
    [gridOrListHits, visibleCount]
  );

  // Build full playable swipe feed from current search results so clicking any card lets user swipe through results
  const playableFeedRef = useRef<DharaniEntry[]>([]);
  playableFeedRef.current = useMemo(() => extractPlayableFeedFromHits(filteredHits), [filteredHits]);

  // Helper returning clickable smart tags for any hit (O(1) single-item lookup on cold browser boot, zero 600ms stall!)
  const getSmartTagsForHit = useCallback(
    (hit: UnifiedDatabaseSearchHit): TheaterClickableSmartTag[] => {
      if (hit.entry) {
        return getEntryClickableSmartTags({
          entry: hit.entry,
          allEntries,
          canonCatalog,
          maxTags: 2,
          fastIfCold: isBrowserRuntime,
        });
      }
      if (hit.canonItem) {
        return getCanonItemClickableSmartTags({
          item: hit.canonItem,
          canonCatalog,
          maxTags: 2,
          fastIfCold: isBrowserRuntime,
        });
      }
      return [];
    },
    [allEntries, canonCatalog, isBrowserRuntime]
  );

  const handleClickSmartTag = useCallback(
    (tag: TheaterClickableSmartTag) => {
      onQueryChange(tag.searchQuery);
    },
    [onQueryChange]
  );

  // Related query chips (Douyin sub-ribbon enrichment)
  const relatedTerms = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>([query.trim().toLowerCase()]);
    const add = (t: string) => {
      const clean = t.trim();
      if (!clean || clean.length > 18) return;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) return;
      seen.add(lower);
      out.push(clean);
    };
    for (const s of getRelatedQuerySuggestions(query)) add(s);
    for (const e of mergedResult.expandedTerms || []) add(e);
    return out.slice(0, 6);
  }, [query, mergedResult.expandedTerms]);

  // Database pills for current primary tab
  const subDbPills = useMemo(() => {
    if (primaryTab === 'canon') return [];
    if (primaryTab === 'mantras') {
      return mergedResult.databaseCounts.filter((d) => d.dbId !== 'cbeta_canon');
    }
    return mergedResult.databaseCounts;
  }, [mergedResult.databaseCounts, primaryTab]);

  // Progressive Worker hydration for visible stub cards (0ms main-thread stall)
  const visibleStubKey = useMemo(() => {
    const targets: string[] = [];
    const seenShards = new Set<string>();
    const pool: UnifiedDatabaseSearchHit[] = flagshipShelf
      ? [...flagshipShelf.carouselHits, ...visibleHits]
      : visibleHits;
    for (let i = 0; i < pool.length; i++) {
      const e = pool[i].entry;
      if (!e || e.id.startsWith('canon-scripture-')) continue;
      const hint = getCatalogStubHint(e);
      if (!hint || hint.verseCount <= 0 || e.verses.length >= hint.verseCount) continue;
      const shardKey = hint.shardFile || `id:${e.id}`;
      if (!seenShards.has(shardKey) && seenShards.size >= 4) continue;
      seenShards.add(shardKey);
      targets.push(e.id);
      if (targets.length >= 16) break;
    }
    return targets.join(',');
  }, [flagshipShelf, visibleHits]);

  useEffect(() => {
    if (!visibleStubKey || typeof window === 'undefined') return;
    const ids = visibleStubKey.split(',').filter(Boolean);
    if (ids.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) void ensureEntriesHydrated(ids).catch(() => {});
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [visibleStubKey]);

  // Smooth auto-load more on scroll near bottom
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const el = loadMoreRef.current;
    if (!el || visibleCount >= gridOrListHits.length) return;
    const step = layoutMode === 'grid' ? GRID_PAGE_SIZE : LIST_PAGE_SIZE;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((it) => it.isIntersecting)) {
          setVisibleCount((n) => Math.min(gridOrListHits.length, n + step));
        }
      },
      { rootMargin: '280px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [visibleCount, gridOrListHits.length, layoutMode]);

  const handleOpenHit = useCallback(
    (hit: UnifiedDatabaseSearchHit) => {
      if (hit.kind === 'canon-scripture' && hit.canonItem) {
        const jumpTarget: SutraMantraJumpTarget | null = hit.embeddedMantra
          ? {
              parentEntryId: `canon-scripture-${hit.canonItem.id}`,
              mantraOrdinal: hit.embeddedMantra.mantraOrdinal,
              mantraLabelZh: hit.embeddedMantra.mantraLabelZh,
              snippetTexts: hit.embeddedMantra.snippetTexts,
              preferMantraOnly: true,
            }
          : buildCanonBodySearchJumpTarget({
              canonItem: hit.canonItem,
              query,
              snippets: hit.snippets,
            });
        onOpenCanonScripture(hit.canonItem, jumpTarget);
        return;
      }
      if (hit.entry) {
        const feed = playableFeedRef.current;
        const embeddedJump: SutraMantraJumpTarget | null =
          hit.key.startsWith('sutra-mantra-') && typeof hit.matchedVerseIndex === 'number'
            ? {
                parentEntryId: hit.entry.id,
                mantraLabelZh: getHitCleanShortTitle(hit),
                snippetTexts: hit.snippets,
                directVerseIdx: hit.matchedVerseIndex,
                preferMantraOnly: true,
              }
            : null;
        const preferFolioStage =
          mediaKindFilter === 'image-folio' && hasAssociatedImageFolios(hit.entry);
        onOpenEntryFullscreen(
          hit.entry,
          feed.length > 0 ? feed : [hit.entry],
          hit.matchedVerseIndex,
          embeddedJump,
          preferFolioStage ? { preferFolioStage: true } : undefined
        );
      }
    },
    [onOpenCanonScripture, onOpenEntryFullscreen, query, mediaKindFilter]
  );

  const handlePlayGroup = useCallback(
    (hits: UnifiedDatabaseSearchHit[]) => {
      const feed = extractPlayableFeedFromHits(hits);
      if (feed.length === 0) return;
      const firstPlayable = hits.find((h) => h.entry && getHitVerseCount(h) > 0);
      const lead = firstPlayable?.entry || feed[0];
      const preferFolioStage =
        mediaKindFilter === 'image-folio' && hasAssociatedImageFolios(lead);
      onOpenEntryFullscreen(
        lead,
        feed,
        firstPlayable?.matchedVerseIndex,
        null,
        preferFolioStage ? { preferFolioStage: true } : undefined
      );
    },
    [onOpenEntryFullscreen, mediaKindFilter]
  );

  const handleFilterToDatabase = useCallback((dbId: DatabaseGroupId) => {
    if (dbId === 'cbeta_canon') {
      setPrimaryTab('canon');
      setSelectedDb('all');
    } else {
      setPrimaryTab((prev) => (prev === 'databases' || prev === 'canon' ? 'all' : prev));
      setSelectedDb(dbId);
    }
  }, []);

  const hasNonDefaultFilters =
    sortOrder !== 'relevance' ||
    contentFilter !== 'all' ||
    lengthFilter !== 'all' ||
    mediaKindFilter !== 'all' ||
    selectedDb !== 'all' ||
    Boolean(selectedSmartFacetId);

  const resetAllFilters = () => {
    setSelectedDb('all');
    setSelectedSmartFacetId(null);
    setSortOrder('relevance');
    setContentFilter('all');
    setLengthFilter('all');
    setMediaKindFilter('all');
  };

  const isAwaitingFirstHits =
    filteredHits.length === 0 &&
    (isStreamingCore ||
      isLoadingCorpusCatalog ||
      (isLoadingCanonCatalog && (primaryTab === 'canon' || mergedResult.totalCount === 0))) &&
    !(mergedResult.totalCount > 0 && hasNonDefaultFilters);

  return (
    <div
      id="theater-search-results-view"
      className={`th-search-shell ${isStreamingAny ? 'is-streaming' : ''}`}
      data-search-streaming={isStreamingAny ? 'true' : 'false'}
      aria-label="梵音站内搜索结果"
    >
      {/* Slim Live Streaming Progress Bar (zero layout shift) */}
      <div
        className={`th-search-stream-bar ${isStreamingAny ? 'is-active' : ''}`}
        aria-hidden={!isStreamingAny}
      >
        <div
          className="th-search-stream-bar-fill"
          style={{ width: `${isStreamingAny ? progressPercent : 100}%` }}
        />
      </div>

      {/* Row 1: Douyin Primary Tabs (综合 / 经咒 / 经库 / 大藏经) + Right [多列 | 单列] & [筛选 ⌄] Popover Anchor */}
      <div className="th-search-tabs-bar">
        <div className="th-search-primary-tabs" role="tablist" aria-label="搜索结果分类">
          {THEATER_SEARCH_PRIMARY_TABS.map((tab) => {
            const count = tabCounts[tab.id];
            const isActive = primaryTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`th-search-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`th-search-primary-tab ${isActive ? 'active' : ''}`}
                onClick={() => {
                  setPrimaryTab(tab.id);
                  if (tab.id === 'canon' || tab.id === 'databases') {
                    setSelectedDb('all');
                  }
                }}
              >
                <span>{tab.labelZh}</span>
                {count > 0 && <span className="th-search-tab-badge">{count}</span>}
              </button>
            );
          })}
        </div>

        <div className="th-search-toolbar-right">
          {primaryTab !== 'databases' && (
            <div className="th-search-layout-toggle" role="group" aria-label="结果排版切换">
              <button
                id="th-search-layout-grid"
                type="button"
                aria-pressed={layoutMode === 'grid'}
                className={`th-layout-toggle-btn ${layoutMode === 'grid' ? 'active' : ''}`}
                onClick={() => setLayoutMode('grid')}
              >
                <LayoutGrid size={13} aria-hidden="true" />
                <span>多列</span>
              </button>
              <button
                id="th-search-layout-list"
                type="button"
                aria-pressed={layoutMode === 'list'}
                className={`th-layout-toggle-btn ${layoutMode === 'list' ? 'active' : ''}`}
                onClick={() => setLayoutMode('list')}
              >
                <AlignJustify size={13} aria-hidden="true" />
                <span>单列</span>
              </button>
            </div>
          )}

          {/* Screenshot 5: Top-right Floating Filter Popover Anchor */}
          <div className="th-search-filter-anchor" ref={filterAnchorRef}>
            <button
              id="th-search-filter-toggle"
              type="button"
              className={`th-search-filter-btn ${filterPanelOpen || hasNonDefaultFilters ? 'is-active' : ''}`}
              aria-expanded={filterPanelOpen}
              aria-haspopup="dialog"
              onClick={() => setFilterPanelOpen((v) => !v)}
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>筛选</span>
              {hasNonDefaultFilters && <span className="th-filter-active-dot" aria-hidden="true" />}
              <ChevronDown
                size={14}
                className={`th-filter-chevron ${filterPanelOpen ? 'is-open' : ''}`}
                aria-hidden="true"
              />
            </button>

            {filterPanelOpen && (
              <div
                id="th-search-filter-panel"
                className="th-search-filter-panel th-search-filter-popover"
                role="dialog"
                aria-label="搜索结果高级筛选"
              >
                <div className="th-filter-pop-group">
                  <div className="th-filter-group-label">排序依据</div>
                  <div className="th-filter-group-chips">
                    {(
                      [
                        { id: 'relevance', label: '综合排序' },
                        { id: 'verses', label: '句数最多' },
                        { id: 'code', label: '经号顺序' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`th-filter-chip ${sortOrder === opt.id ? 'active' : ''}`}
                        onClick={() => setSortOrder(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="th-filter-pop-group">
                  <div className="th-filter-group-label">咒句篇幅</div>
                  <div className="th-filter-group-chips">
                    {(
                      [
                        { id: 'all', label: '不限' },
                        { id: 'short', label: '10句以下' },
                        { id: 'medium', label: '11–60句' },
                        { id: 'long', label: '60句以上' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`th-filter-chip ${lengthFilter === opt.id ? 'active' : ''}`}
                        onClick={() => setLengthFilter(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="th-filter-pop-group">
                  <div className="th-filter-group-label">搜索范围</div>
                  <div className="th-filter-group-chips">
                    {(
                      [
                        { id: 'all', label: '不限' },
                        { id: 'sanskrit', label: '完整梵本' },
                        { id: 'playable', label: '含咒可诵' },
                        { id: 'bookmarked', label: '仅已收藏' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`th-filter-chip ${contentFilter === opt.id ? 'active' : ''}`}
                        onClick={() => setContentFilter(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="th-filter-pop-group">
                  <div className="th-filter-group-label">内容形式</div>
                  <div className="th-filter-group-chips">
                    {(
                      [
                        { id: 'all', label: '不限' },
                        { id: 'mantra', label: '梵音持诵' },
                        { id: 'han-sutra', label: '古汉经典' },
                        { id: 'image-folio', label: '高清图卷' },
                        { id: 'source-text', label: '多语原典' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`th-filter-chip ${mediaKindFilter === opt.id ? 'active' : ''}`}
                        onClick={() => setMediaKindFilter(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {subDbPills.length > 1 && (
                  <div className="th-filter-pop-group">
                    <div className="th-filter-group-label">经库来源</div>
                    <div className="th-filter-group-chips">
                      <button
                        type="button"
                        className={`th-filter-chip ${selectedDb === 'all' ? 'active' : ''}`}
                        onClick={() => setSelectedDb('all')}
                      >
                        不限
                      </button>
                      {subDbPills.slice(0, 7).map((db) => (
                        <button
                          key={db.dbId}
                          type="button"
                          className={`th-filter-chip ${selectedDb === db.dbId ? 'active' : ''}`}
                          onClick={() => setSelectedDb(db.dbId)}
                        >
                          {db.shortLabelZh}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {hasNonDefaultFilters && (
                  <div className="th-filter-pop-footer">
                    <button
                      type="button"
                      className="th-filter-reset-btn"
                      onClick={resetAllFilters}
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      <span>重置全部筛选</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Row 2: Horizontal Sub-Filter Pills (全部 + Smart Result Facets + Matched Databases + Related Terms) */}
      {(resultSmartFacets.length > 0 || subDbPills.length > 0 || relatedTerms.length > 0) &&
        primaryTab !== 'databases' && (
          <div className="th-search-subchips-bar">
            <div
              ref={subChipStripRef}
              className="th-search-subchips-strip"
              role="tablist"
              aria-label="智能标签、经库与相关词快捷筛选"
            >
              <button
                type="button"
                role="tab"
                aria-selected={selectedDb === 'all' && !selectedSmartFacetId}
                className={`th-subchip-pill ${selectedDb === 'all' && !selectedSmartFacetId ? 'active' : ''}`}
                onClick={() => {
                  setSelectedDb('all');
                  setSelectedSmartFacetId(null);
                }}
              >
                全部
              </button>

              {resultSmartFacets.map(({ tag, hitCount }) => {
                const isFacetActive = selectedSmartFacetId === tag.id;
                return (
                  <button
                    key={tag.id}
                    id={`th-search-facet-chip-${tag.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`}
                    type="button"
                    role="tab"
                    aria-selected={isFacetActive}
                    className={`th-subchip-pill ${isFacetActive ? 'active' : ''}`}
                    onClick={() =>
                      setSelectedSmartFacetId((prev) => (prev === tag.id ? null : tag.id))
                    }
                    title={`按智能标签筛选：${tag.labelZh}（${hitCount} 条）`}
                  >
                    <span>{tag.shortLabelZh}</span>
                    <span className="th-subchip-count">{hitCount}</span>
                  </button>
                );
              })}

              {subDbPills.map((db) => (
                <button
                  key={db.dbId}
                  id={`th-search-db-chip-${db.dbId}`}
                  type="button"
                  role="tab"
                  aria-selected={selectedDb === db.dbId}
                  className={`th-subchip-pill ${selectedDb === db.dbId ? 'active' : ''}`}
                  onClick={() => setSelectedDb((prev) => (prev === db.dbId ? 'all' : db.dbId))}
                >
                  <span>{db.shortLabelZh}</span>
                  <span className="th-subchip-count">{db.count}</span>
                </button>
              ))}

              {relatedTerms.map((term) => (
                <button
                  key={`rel-${term}`}
                  type="button"
                  className="th-subchip-pill is-related-term"
                  onClick={() => onQueryChange(term)}
                  title={`搜索相关词：${term}`}
                >
                  <Search size={11} aria-hidden="true" />
                  <span>{term}</span>
                </button>
              ))}
            </div>

            <div className="th-cat-scroll-arrows">
              <button
                type="button"
                className="th-cat-arrow-btn"
                onClick={() => subChipStripRef.current?.scrollBy({ left: -260, behavior: 'smooth' })}
                aria-label="向左滚动筛选标签"
              >
                <ChevronLeft size={15} />
              </button>
              <button
                type="button"
                className="th-cat-arrow-btn"
                onClick={() => subChipStripRef.current?.scrollBy({ left: 260, behavior: 'smooth' })}
                aria-label="向右滚动筛选标签"
              >
                <ChevronRight size={15} />
              </button>
            </div>
          </div>
        )}

      {/* Compact Live Search Status Bar */}
      <div className="th-search-meta-bar">
        <span className="th-search-meta-text">
          {isAwaitingFirstHits ? (
            <>
              正在流式检索「<strong>{query}</strong>」…
            </>
          ) : (
            <>
              「<strong>{query}</strong>」{isStreamingAny ? '已找到' : '找到'}{' '}
              <strong>{filteredHits.length}</strong> 条相关内容
              {smartTagRecall.matchedTag
                ? ` · 智能标签「${smartTagRecall.matchedTag.labelZh}」全库聚合`
                : mergedResult.totalCount > filteredHits.length &&
                    selectedDb === 'all' &&
                    primaryTab === 'all'
                  ? `（全库共命中约 ${mergedResult.totalCount} 条）`
                  : ''}
              {mergedResult.mode === 'phonetic'
                ? ' · 已启用古今异体与近音匹配'
                : mergedResult.expandedTerms && mergedResult.expandedTerms.length > 0
                  ? ` · 已关联：${mergedResult.expandedTerms.slice(0, 3).join(' / ')}`
                  : ''}
            </>
          )}
        </span>

        {isStreamingAny && statusLabelZh && (
          <span className="th-search-loading-pill" role="status" aria-live="polite">
            <Loader2 size={12} className="spin-icon" aria-hidden="true" />
            <span>{statusLabelZh}</span>
          </span>
        )}
      </div>

      {/* Main Scrollable Search Results Canvas */}
      <div className="th-search-scroll-area">
        {primaryTab === 'databases' ? (
          databaseShelfGroups.length === 0 ? (
            isAwaitingFirstHits ? (
              <TheaterSearchSkeletonGrid layoutMode="grid" statusLabel={statusLabelZh} count={8} />
            ) : (
              <div className="th-home-empty">
                <Database size={30} opacity={0.5} />
                <h3>暂无匹配的权威经库</h3>
                <p>可尝试更换关键词或清空筛选条件重新搜索</p>
                <button
                  type="button"
                  className="btn-scholarly primary is-pill-cta"
                  onClick={onExitSearch}
                >
                  返回梵音精选首页
                </button>
              </div>
            )
          ) : (
            <div id="theater-search-databases-list" className="th-search-db-shelves">
              {databaseShelfGroups.map((group) => (
                <DatabaseCarouselShelf
                  key={group.dbId}
                  group={group}
                  getSmartTagsForHit={getSmartTagsForHit}
                  query={deferredQuery}
                  highlightTerms={mergedResult.highlightTerms}
                  bookmarkedIds={bookmarkedIds}
                  activeEntryId={activeEntryId}
                  onToggleBookmark={onToggleBookmark}
                  onOpenHit={handleOpenHit}
                  onPlayGroup={handlePlayGroup}
                  onFilterDb={handleFilterToDatabase}
                  onClickSmartTag={handleClickSmartTag}
                />
              ))}
              {isStreamingCore && (
                <div className="th-search-stream-tail" role="status">
                  <Loader2 size={14} className="spin-icon" aria-hidden="true" />
                  <span>正在继续流式加载其余经库匹配…</span>
                </div>
              )}
            </div>
          )
        ) : filteredHits.length === 0 ? (
          isAwaitingFirstHits ? (
            <TheaterSearchSkeletonGrid layoutMode={layoutMode} statusLabel={statusLabelZh} />
          ) : (
            <div className="th-home-empty th-search-empty">
              <Search size={30} opacity={0.48} />
              <h3>未找到与「{query}」匹配的经咒或经卷</h3>
              <p>
                {hasNonDefaultFilters || primaryTab !== 'all'
                  ? '当前筛选条件较严，可一键重置查看全部匹配结果，或试试下方热门词：'
                  : '支持简体/繁体、古汉音译、梵文 IAST（如 om mani / sitatapatra）及大正藏经号（如 T08n0251）'}
              </p>
              <div className="th-search-empty-actions">
                {(hasNonDefaultFilters || primaryTab !== 'all') && (
                  <button
                    type="button"
                    className="th-search-primary-cta"
                    onClick={() => {
                      setPrimaryTab('all');
                      resetAllFilters();
                    }}
                  >
                    查看全部匹配结果 ({mergedResult.totalCount})
                  </button>
                )}
                <button
                  type="button"
                  className="th-search-ghost-btn"
                  onClick={onExitSearch}
                >
                  返回精选首页
                </button>
              </div>
              <div className="th-search-empty-chips">
                {FALLBACK_HOT_QUERIES.map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    className="th-subchip-pill"
                    onClick={() => onQueryChange(kw)}
                  >
                    {kw}
                  </button>
                ))}
              </div>
            </div>
          )
        ) : (
          <>
            {/* Douyin Hero Flagship Official Database Shelf (5-Card Horizontal Carousel) */}
            {flagshipShelf && (
              <DatabaseCarouselShelf
                id="theater-search-flagship-shelf"
                group={flagshipShelf}
                getSmartTagsForHit={getSmartTagsForHit}
                query={deferredQuery}
                highlightTerms={mergedResult.highlightTerms}
                bookmarkedIds={bookmarkedIds}
                activeEntryId={activeEntryId}
                onToggleBookmark={onToggleBookmark}
                onOpenHit={handleOpenHit}
                onPlayGroup={handlePlayGroup}
                onFilterDb={handleFilterToDatabase}
                onClickSmartTag={handleClickSmartTag}
              />
            )}

            {/* Multi-Column Portrait Grid (`多列`) OR Single-Column Detailed Feed (`单列`) */}
            {layoutMode === 'grid' ? (
              <div id="theater-search-grid" className="th-search-grid">
                {visibleHits.map((hit) => {
                  const bmId = getHitBookmarkId(hit);
                  return (
                    <TheaterSearchPortraitCard
                      key={hit.key}
                      hit={hit}
                      smartTags={getSmartTagsForHit(hit)}
                      query={deferredQuery}
                      highlightTerms={mergedResult.highlightTerms}
                      isBookmarked={bookmarkedIds.has(bmId)}
                      isActive={Boolean(hit.entry && hit.entry.id === activeEntryId)}
                      onToggleBookmark={onToggleBookmark}
                      onOpenHit={handleOpenHit}
                      onClickSmartTag={handleClickSmartTag}
                    />
                  );
                })}
              </div>
            ) : (
              <div id="theater-search-list" className="th-search-list">
                {visibleHits.map((hit) => {
                  const merit = lookupCatalogMerit(
                    meritsPatch,
                    hit.entry?.id ?? hit.canonItem?.id ?? hit.codeId,
                    hit.entry?.provenance?.cbetaId ?? hit.canonItem?.id
                  );
                  const bmId = getHitBookmarkId(hit);
                  return (
                    <TheaterSearchSingleRowCard
                      key={hit.key}
                      hit={hit}
                      smartTags={getSmartTagsForHit(hit)}
                      merit={merit}
                      query={deferredQuery}
                      highlightTerms={mergedResult.highlightTerms}
                      isBookmarked={bookmarkedIds.has(bmId)}
                      isActive={Boolean(hit.entry && hit.entry.id === activeEntryId)}
                      onToggleBookmark={onToggleBookmark}
                      onFilterDb={handleFilterToDatabase}
                      onOpenHit={handleOpenHit}
                      onClickSmartTag={handleClickSmartTag}
                    />
                  );
                })}
              </div>
            )}

            {/* Live Streaming Tail Indicator while discovering remaining databases */}
            {isStreamingCore && (
              <div className="th-search-stream-tail" role="status" aria-live="polite">
                <Loader2 size={14} className="spin-icon" aria-hidden="true" />
                <span>{statusLabelZh || '正在继续流式加载其余经库匹配…'}</span>
              </div>
            )}

            {/* Load More Sentinel */}
            {visibleCount < gridOrListHits.length && (
              <div ref={loadMoreRef} className="th-home-load-more">
                <button
                  type="button"
                  className="th-load-more-btn"
                  onClick={() =>
                    setVisibleCount((n) =>
                      Math.min(
                        gridOrListHits.length,
                        n + (layoutMode === 'grid' ? GRID_PAGE_SIZE : LIST_PAGE_SIZE)
                      )
                    )
                  }
                >
                  加载更多结果（已显示 {visibleCount} / {gridOrListHits.length}）
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export const TheaterSearchResultsView: React.FC<TheaterSearchResultsViewProps> = React.memo(
  TheaterSearchResultsViewInner
);
export default TheaterSearchResultsView;
