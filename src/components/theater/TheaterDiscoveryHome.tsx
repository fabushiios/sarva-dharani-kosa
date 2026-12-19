import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Heart,
  Play,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import {
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../../core/databases/databaseCatalog';
import { getCatalogStubHint } from '../../core/corpus/catalogIndexTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import { resolveTheaterVerseDisplay } from '../../core/theater/theaterFeed';

export type DiscoveryCategoryId =
  | 'all'
  | 'classics'
  | 'db1_fangshan'
  | 'gretil_canon'
  | 'cbeta_taisho'
  | 'db15_shingon_visiblemantra'
  | 'db7_cudl_hidas'
  | 'db11_idp_dunhuang'
  | 'db3_dsbc_gretil'
  | 'db4_84000'
  | 'db12_muktabodha_ochs'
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
  { id: 'classics', labelZh: '经典名咒' },
  { id: 'db1_fangshan', labelZh: '房山石经' },
  { id: 'gretil_canon', labelZh: '梵文原典' },
  { id: 'cbeta_taisho', labelZh: '大正藏密教' },
  { id: 'db15_shingon_visiblemantra', labelZh: '真言宗悉昙' },
  { id: 'db7_cudl_hidas', labelZh: '剑桥贝叶经' },
  { id: 'db11_idp_dunhuang', labelZh: '敦煌遗书' },
  { id: 'db3_dsbc_gretil', labelZh: '尼泊尔写本' },
  { id: 'db4_84000', labelZh: '84000 藏译' },
  { id: 'db12_muktabodha_ochs', labelZh: '悉昙种子字' },
  { id: 'merit_protect', labelZh: '息灾护身' },
  { id: 'merit_purify', labelZh: '消业灭罪' },
  { id: 'merit_wisdom', labelZh: '开智增慧' },
  { id: 'merit_pureland', labelZh: '往生净土' },
] as const;

const MERIT_KEYWORD_MATCHERS: Record<string, RegExp> = {
  merit_protect: /护|伞盖|楞严|孔雀|降魔|息灾|除障|金刚|不动|摩利支|护国|救护/,
  merit_purify: /灭罪|尊胜|大悲|忏|净业|宝箧|随求|百字|消业|拔济|灭恶趣/,
  merit_wisdom: /心经|般若|文殊|虚空藏|智慧|辨才|妙音|大智|总持/,
  merit_pureland: /往生|阿弥陀|无量寿|药师|观音|观自在|极乐|净土|莲华|六字/,
};

function hashCardPalette(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 6;
}

function deriveCardHashtags(entry: DharaniEntry): string[] {
  const text = `${entry.titleZh} ${entry.meritsAndSummaryZh || ''} ${entry.deityZh || ''} ${entry.sutraSourceZh || ''}`;
  const tags: string[] = [];
  if (MERIT_KEYWORD_MATCHERS.merit_protect.test(text)) tags.push('息灾护身');
  if (MERIT_KEYWORD_MATCHERS.merit_purify.test(text)) tags.push('消业灭罪');
  if (MERIT_KEYWORD_MATCHERS.merit_wisdom.test(text)) tags.push('开智证悟');
  if (MERIT_KEYWORD_MATCHERS.merit_pureland.test(text)) tags.push('净土安乐');
  if (tags.length === 0) {
    const db = getDatabaseMeta(resolveEntryDatabaseId(entry));
    tags.push(db.shortLabelZh.replace(/^DB\d+\s*/i, '') || '权威梵本');
  }
  return tags.slice(0, 2);
}

export function filterDiscoveryEntries(params: {
  entries: DharaniEntry[];
  category: DiscoveryCategoryId;
  classicIds: ReadonlySet<string>;
}): DharaniEntry[] {
  const { entries, category, classicIds } = params;
  if (category === 'all') return entries;
  if (category === 'classics') {
    const matched = entries.filter((e) => classicIds.has(e.id));
    return matched.length > 0 ? matched : entries.slice(0, 24);
  }
  if (category.startsWith('merit_')) {
    const re = MERIT_KEYWORD_MATCHERS[category];
    if (!re) return entries;
    return entries.filter((e) =>
      re.test(`${e.titleZh} ${e.meritsAndSummaryZh || ''} ${e.deityZh || ''} ${e.sutraSourceZh || ''}`)
    );
  }
  const dbId = category as DatabaseGroupId;
  return entries.filter((e) => resolveEntryDatabaseId(e) === dbId);
}

export interface TheaterDiscoveryHomeProps {
  basePlaylist: DharaniEntry[];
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

const PAGE_SIZE = 24;

const DiscoveryMantraCard: React.FC<{
  entry: DharaniEntry;
  isBookmarked: boolean;
  isClassic: boolean;
  isActive: boolean;
  onToggleBookmark: (id: string) => void;
  onOpen: () => void;
}> = React.memo(({ entry, isBookmarked, isClassic, isActive, onToggleBookmark, onOpen }) => {
  const dbMeta = useMemo(() => getDatabaseMeta(resolveEntryDatabaseId(entry)), [entry]);
  const titleInfo = useMemo(() => extractReaderDisplayTitle(entry.titleZh), [entry.titleZh]);
  const paletteIdx = useMemo(() => hashCardPalette(entry.id), [entry.id]);
  const tags = useMemo(() => deriveCardHashtags(entry), [entry]);

  const firstVerseDisplay = useMemo(() => {
    const v0 = entry.verses[0];
    if (!v0) return null;
    return resolveTheaterVerseDisplay(v0, false);
  }, [entry.verses]);

  const verseCount =
    entry.verses.length > 0 ? entry.verses.length : (getCatalogStubHint(entry)?.verseCount ?? 0);

  const siddhamPreview = useMemo(() => {
    const raw = firstVerseDisplay?.siddham || '';
    if (!raw) return '';
    const chars = Array.from(raw);
    return chars.length > 26 ? `${chars.slice(0, 26).join('')}…` : raw;
  }, [firstVerseDisplay]);

  const subPreview = useMemo(() => {
    const raw =
      firstVerseDisplay?.modernPhoneticZh ||
      firstVerseDisplay?.iast ||
      firstVerseDisplay?.classicalZh ||
      entry.titleSanskritIast ||
      '';
    const clean = raw.replace(/\([^)]*\)/g, '').trim();
    const chars = Array.from(clean);
    return chars.length > 30 ? `${chars.slice(0, 30).join('')}…` : clean;
  }, [firstVerseDisplay, entry.titleSanskritIast]);

  return (
    <article
      className={`th-home-card ${isActive ? 'is-active' : ''}`}
      data-entry-id={entry.id}
    >
      <div
        role="button"
        tabIndex={0}
        className={`th-card-thumb is-palette-${paletteIdx}`}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen();
          }
        }}
        aria-label={`进入全屏播放《${titleInfo.shortTitle}》`}
      >
        {/* Subtle decorative mandala ring */}
        <svg className="th-card-mandala" viewBox="0 0 200 200" fill="none" aria-hidden="true">
          <circle cx="100" cy="100" r="78" stroke="currentColor" strokeWidth="0.7" strokeDasharray="3 5" />
          <circle cx="100" cy="100" r="52" stroke="currentColor" strokeWidth="0.6" />
          <polygon points="100,24 166,138 34,138" stroke="currentColor" strokeWidth="0.55" />
        </svg>

        {/* Top-left badge (e.g. 经典名咒 / 48kHz 梵音) */}
        <div className="th-card-top-badges">
          {isClassic ? (
            <span className="th-card-badge is-classic">
              <Sparkles size={10} /> 经典名咒
            </span>
          ) : (
            <span className="th-card-badge">{dbMeta.shortLabelZh}</span>
          )}
        </div>

        {/* Center Calligraphic Preview Artwork */}
        <div className="th-card-art">
          {siddhamPreview ? (
            <div className="siddham-glyph th-card-siddham">{siddhamPreview}</div>
          ) : (
            <div className="th-card-fallback-title">{titleInfo.shortTitle}</div>
          )}
          {subPreview && <div className="th-card-sub">{subPreview}</div>}
        </div>

        {/* Hover play pill */}
        <div className="th-card-hover-play" aria-hidden="true">
          <Play size={22} fill="currentColor" />
        </div>

        {/* Bottom overlay bar (exact Douyin Jingxuan card footer: heart/audio left + verse count right) */}
        <div className="th-card-thumb-footer">
          <button
            type="button"
            className={`th-card-like-pill ${isBookmarked ? 'is-liked' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleBookmark(entry.id);
            }}
            aria-label={isBookmarked ? '取消收藏' : '收藏本咒'}
          >
            <Heart size={12} fill={isBookmarked ? 'currentColor' : 'none'} />
            <span>{isBookmarked ? '已收藏' : '48kHz'}</span>
          </button>

          <span className="th-card-duration-pill">
            <Volume2 size={11} aria-hidden="true" />
            <span>{verseCount > 0 ? `${verseCount} 句` : '经卷'}</span>
          </span>
        </div>
      </div>

      {/* Text metadata below the 16:9 thumbnail (exact Douyin Jingxuan typography) */}
      <div className="th-card-meta" onClick={onOpen}>
        <h3 className="th-card-title" title={titleInfo.fullClassicalTitle || titleInfo.shortTitle}>
          <span>{titleInfo.shortTitle}</span>
          {tags.map((t) => (
            <span key={t} className="th-card-inline-tag">
              #{t}
            </span>
          ))}
        </h3>
        <div className="th-card-author-line">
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
      () => filterDiscoveryEntries({ entries: basePlaylist, category, classicIds }),
      [basePlaylist, category, classicIds]
    );

    useEffect(() => {
      setVisibleCount(PAGE_SIZE);
    }, [category, basePlaylist.length]);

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

    const scrollCategoryStrip = (delta: number) => {
      catStripRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
    };

    return (
      <div id="theater-discovery-home" className="th-home-shell">
        {/* Horizontal Douyin-Jingxuan Category Ribbon */}
        <div className="th-cat-bar">
          <div
            ref={catStripRef}
            className="th-cat-strip"
            role="tablist"
            aria-label="精选分类筛选"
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
                  ? '还没有收藏的经咒'
                  : '当前分类暂无已加载的经咒'}
              </h3>
              <p>
                {emptyKind === 'bookmarks'
                  ? '点击任意卡片左下角 ❤️ 或进入全屏双击画面即可收藏常诵经咒'
                  : '可切换「全部」或其它权威经库分类浏览全集'}
              </p>
              {onResetToAll && (
                <button
                  type="button"
                  className="btn-scholarly primary is-pill-cta"
                  onClick={onResetToAll}
                >
                  查看全部精选经咒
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
                    isClassic={classicIds.has(entry.id)}
                    isActive={entry.id === activeEntryId}
                    onToggleBookmark={onToggleBookmark}
                    onOpen={() => onOpenCardFullscreen(entry, filteredEntries)}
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
                    加载更多经咒（已显示 {visibleCount} / {filteredEntries.length}）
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
