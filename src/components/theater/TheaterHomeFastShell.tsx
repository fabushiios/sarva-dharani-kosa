/**
 * src/components/theater/TheaterHomeFastShell.tsx
 *
 * Ultra-Thin First-Paint Douyin Discovery Home Shell:
 * Renders the pixel-identical Discovery Home (Desktop left rail + top search bar +
 * mobile channel bar + 32-database category ribbon + 3-column Discovery card grid)
 * with ZERO static imports of DouyinMantraTheater, audio engines, ONNX runtimes,
 * fullscreen lyrics stage, chanting/recitation controllers, core-sanskrit, or
 * 370 KB full verse payloads.
 *
 * Any fullscreen/search/chanting/recitation action seamlessly hands off to
 * `TheaterFullRuntime` (already preloaded on idle right after First Paint).
 */

import React, { useMemo, useState } from 'react';
import {
  BookMarked,
  BookOpen,
  Code2,
  Compass,
  Database,
  Globe,
  GraduationCap,
  Heart,
  LayoutGrid,
  Library,
  Mic,
  Moon,
  Play,
  Search,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type { ActiveWorkspaceTab, DharaniEntry } from '../../types/kosaTypes';
import type { DatabaseGroupId } from '../../core/databases/databaseCatalog';
import {
  THEATER_CHANNELS,
  buildTheaterFeedPlaylist,
  type TheaterFeedChannel,
} from '../../core/theater/theaterFeedPlaylist';
import { resolveCuratedClassicPicks } from '../../core/reader/readingPresentation';
import { BrandSealIcon } from '../common/BrandSealIcon';
import {
  TheaterDiscoveryHome,
  type DiscoveryCategoryId,
  type TheaterOpenCardOptions,
} from './TheaterDiscoveryHome';

export interface FastHomeHandoffRequest {
  viewMode: 'fullscreen' | 'search';
  entry?: DharaniEntry;
  feedIds?: string[];
  searchQuery?: string;
  chantingMode?: boolean;
  recitationMode?: boolean;
  channel?: TheaterFeedChannel;
  category?: DiscoveryCategoryId;
  smartTagId?: string | null;
  preferFolioStage?: boolean;
}

export interface TheaterHomeFastShellProps {
  allEntries: DharaniEntry[];
  activeDatabaseId: DatabaseGroupId | 'all';
  activeEntryId: string;
  bookmarkedIds: ReadonlySet<string>;
  onToggleBookmark: (id: string) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onHandoffToFullTheater: (req: FastHomeHandoffRequest) => void;
  onSwitchToScriptorium: (targetTab?: ActiveWorkspaceTab) => void;
}

export const TheaterHomeFastShell: React.FC<TheaterHomeFastShellProps> = ({
  allEntries,
  activeDatabaseId,
  activeEntryId,
  bookmarkedIds,
  onToggleBookmark,
  theme,
  onToggleTheme,
  onHandoffToFullTheater,
  onSwitchToScriptorium,
}) => {
  const [channel, setChannel] = useState<TheaterFeedChannel>('recommend');
  const [discoveryCategory, setDiscoveryCategory] = useState<DiscoveryCategoryId>('all');
  const [discoverySmartTagId, setDiscoverySmartTagId] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState<string>('');
  const filteredFeedRef = React.useRef<DharaniEntry[]>([]);
  const searchPrefetchedRef = React.useRef<boolean>(false);

  // Zero-cost until user focuses/types in Search: prefetches all search chunks + CBETA catalog
  // in parallel so submitting a query transitions directly into streaming results with 0ms waterfall.
  const prefetchSearchRuntime = React.useCallback(() => {
    if (searchPrefetchedRef.current || typeof window === 'undefined') return;
    searchPrefetchedRef.current = true;
    void import('../../TheaterFullRuntime').catch(() => {});
    void import('./TheaterSearchResultsView').catch(() => {});
    void import('../../core/search/searchEngine').catch(() => {});
    void import('../../services/canon/canonCatalogSearchService')
      .then((m) => m.loadCanonCatalog())
      .catch(() => {});
  }, []);

  const classicIdSet = useMemo(() => {
    const picks = resolveCuratedClassicPicks(allEntries);
    return new Set(picks.map((p) => p.entry.id));
  }, [allEntries]);

  const activeEntry = useMemo(
    () => allEntries.find((e) => e.id === activeEntryId) || allEntries[0],
    [allEntries, activeEntryId]
  );

  const channelPlaylist = useMemo(
    () =>
      buildTheaterFeedPlaylist({
        channel,
        allEntries,
        activeDatabaseId,
        bookmarkedIds,
        pinnedEntry: activeEntry,
      }),
    [channel, allEntries, activeDatabaseId, bookmarkedIds, activeEntry]
  );

  const primaryEntry = channelPlaylist[0] || activeEntry;

  const handleOpenFullscreen = (
    entry?: DharaniEntry,
    feed?: DharaniEntry[],
    options?: TheaterOpenCardOptions
  ) => {
    const effectiveFeed =
      feed && feed.length > 0
        ? feed
        : filteredFeedRef.current.length > 0
          ? filteredFeedRef.current
          : channelPlaylist;
    onHandoffToFullTheater({
      viewMode: 'fullscreen',
      entry: entry || effectiveFeed[0] || primaryEntry,
      feedIds: effectiveFeed.length > 0 ? effectiveFeed.map((e) => e.id) : undefined,
      channel,
      category: discoveryCategory,
      smartTagId: discoverySmartTagId,
      preferFolioStage: Boolean(options?.preferFolioStage),
    });
  };

  const handleRunSearch = (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    prefetchSearchRuntime();
    onHandoffToFullTheater({
      viewMode: 'search',
      searchQuery: trimmed,
      channel,
      category: discoveryCategory,
      smartTagId: discoverySmartTagId,
    });
  };

  const handlePickChannel = (nextCh: TheaterFeedChannel) => {
    setChannel(nextCh);
    if (nextCh !== 'recommend') {
      setDiscoveryCategory('all');
      setDiscoverySmartTagId(null);
    }
  };

  return (
    <div
      id="douyin-mantra-theater"
      className="theater-root is-view-home"
      data-theme-mode={theme}
      data-theater-view="home"
      data-recitation-mode="false"
      data-chanting-mode="false"
    >
      {/* 1. Desktop Douyin-Jingxuan Left Navigation Rail */}
      <aside className="theater-left-rail" aria-label="梵音精选主导航">
        <button
          type="button"
          className="theater-brand-btn"
          onClick={() => handlePickChannel('recommend')}
          title="梵音精选 · 权威梵文陀罗尼剧场"
        >
          <span className="brand-seal theater-brand-seal" aria-hidden="true">
            <BrandSealIcon />
          </span>
          <span className="theater-brand-text">
            <strong>梵音精选</strong>
            <span>Sarva-Dhāraṇī</span>
          </span>
        </button>

        <nav className="theater-rail-nav" aria-label="精选与推荐">
          <button
            id="theater-nav-home-jingxuan"
            type="button"
            className={`theater-rail-item ${channel === 'recommend' ? 'active' : ''}`}
            onClick={() => handlePickChannel('recommend')}
          >
            <LayoutGrid size={18} aria-hidden="true" />
            <span>精选</span>
          </button>

          <button
            id="theater-nav-enter-fullscreen"
            type="button"
            className="theater-rail-item"
            onClick={() => handleOpenFullscreen(primaryEntry)}
          >
            <Compass size={18} aria-hidden="true" />
            <span>推荐刷咒</span>
          </button>

          <button
            type="button"
            className="theater-rail-item"
            onClick={() => onSwitchToScriptorium('buddhist-ai')}
          >
            <Sparkles size={18} aria-hidden="true" />
            <span>AI 伴读</span>
          </button>
        </nav>

        <div className="theater-rail-divider" role="separator" />

        <nav className="theater-rail-nav" aria-label="我的经库频道">
          {THEATER_CHANNELS.filter((ch) => ch.id !== 'recommend').map((ch) => {
            const active = channel === ch.id;
            const Icon = ch.id === 'database' ? Database : Heart;
            return (
              <button
                key={ch.id}
                id={`theater-channel-desktop-${ch.id}`}
                type="button"
                className={`theater-rail-item ${active ? 'active' : ''}`}
                onClick={() => handlePickChannel(ch.id)}
              >
                <Icon size={17} aria-hidden="true" />
                <span>{ch.labelZh}</span>
                {ch.id === 'bookmarks' && bookmarkedIds.size > 0 && (
                  <span className="theater-rail-count">{bookmarkedIds.size}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="theater-rail-divider" role="separator" />

        <nav className="theater-rail-nav is-secondary" aria-label="藏经阁深度工作台">
          <button
            type="button"
            className="theater-rail-item"
            onClick={() => onSwitchToScriptorium('canon-reader')}
          >
            <BookOpen size={17} aria-hidden="true" />
            <span>藏经阁精读</span>
          </button>
          <button
            type="button"
            className="theater-rail-item"
            onClick={() => onSwitchToScriptorium('canon-library')}
          >
            <Library size={17} aria-hidden="true" />
            <span>CBETA 大藏经</span>
          </button>
          <button
            type="button"
            className="theater-rail-item"
            onClick={() => onSwitchToScriptorium('hub')}
          >
            <Globe size={17} aria-hidden="true" />
            <span>30 大佛典库</span>
          </button>
          <button
            type="button"
            className="theater-rail-item"
            onClick={() => onSwitchToScriptorium('phonetics-academy')}
          >
            <GraduationCap size={17} aria-hidden="true" />
            <span>悉昙种子字</span>
          </button>
          <button
            type="button"
            className="theater-rail-item"
            onClick={() => onSwitchToScriptorium('custom-compiler')}
          >
            <Code2 size={17} aria-hidden="true" />
            <span>梵音编译台</span>
          </button>
          <a href="/topic" className="theater-rail-item">
            <BookMarked size={17} aria-hidden="true" />
            <span>佛学百科</span>
          </a>
        </nav>
      </aside>

      {/* 2. Main Theater Column (Discovery Home Grid) */}
      <div className="theater-workspace">
        <header className="theater-desktop-topbar is-home-topbar">
          <button
            type="button"
            className="th-mobile-home-brand"
            onClick={() => handlePickChannel('recommend')}
            aria-label="梵音精选首页"
          >
            <span className="brand-seal th-mobile-seal" aria-hidden="true">
              <BrandSealIcon />
            </span>
            <strong>梵音精选</strong>
          </button>

          <div className="theater-desktop-search">
            <Search size={15} className="theater-search-icon" aria-hidden="true" />
            <input
              id="theater-search-input"
              type="search"
              className="theater-search-field"
              placeholder="搜索你感兴趣的经咒、心经、楞严咒、大宝积经、梵文 IAST 或经号…"
              value={searchDraft}
              onFocus={prefetchSearchRuntime}
              onChange={(e) => {
                const val = e.target.value;
                setSearchDraft(val);
                if (val.trim()) prefetchSearchRuntime();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchDraft.trim()) {
                  e.preventDefault();
                  handleRunSearch(searchDraft);
                }
              }}
            />
            {searchDraft && (
              <button
                type="button"
                className="theater-search-clear"
                onClick={() => setSearchDraft('')}
                aria-label="清空搜索"
              >
                <X size={14} />
              </button>
            )}
            <span className="theater-search-divider" aria-hidden="true" />
            <button
              id="theater-search-submit-btn"
              type="button"
              className="theater-search-submit"
              onMouseEnter={prefetchSearchRuntime}
              onClick={() => {
                if (searchDraft.trim()) {
                  handleRunSearch(searchDraft);
                } else {
                  prefetchSearchRuntime();
                  document.getElementById('theater-search-input')?.focus();
                }
              }}
            >
              <Search size={13} aria-hidden="true" />
              <span>搜索</span>
            </button>
          </div>

          <div className="theater-topbar-actions">
            <button
              id="theater-mobile-search-btn"
              type="button"
              className="theater-mobile-icon-btn th-home-mobile-search"
              onPointerDown={prefetchSearchRuntime}
              onClick={() => {
                prefetchSearchRuntime();
                onHandoffToFullTheater({
                  viewMode: 'search',
                  searchQuery: searchDraft.trim() || '大悲咒',
                  channel,
                  category: discoveryCategory,
                });
              }}
              aria-label="搜索经咒"
            >
              <Search size={16} />
            </button>

            <button
              id="btn-switch-to-scriptorium"
              type="button"
              className="theater-mode-switch-btn"
              onClick={() => onSwitchToScriptorium('canon-reader')}
              title="切换至藏经阁传统三栏精读与校勘视图"
            >
              <BookOpen size={14} />
              <span>藏经阁精读</span>
            </button>

            <button
              id="btn-switch-to-scriptorium-mobile"
              type="button"
              className="theater-mobile-scriptorium-pill th-home-mobile-only"
              onClick={() => onSwitchToScriptorium('canon-reader')}
            >
              精读
            </button>

            <button
              id="theater-theme-toggle-btn"
              type="button"
              className="theater-icon-pill-btn"
              onClick={onToggleTheme}
              title={theme === 'dark' ? '切换宣纸朱砂浅色剧场' : '切换绀纸泥金暗黑剧场'}
              aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>

            <div className="theater-home-practice-group" role="group" aria-label="练习模式入口">
              <button
                id="theater-home-chant-btn"
                type="button"
                role="switch"
                aria-checked={false}
                className="theater-chant-top-switch theater-home-practice-btn"
                onClick={() =>
                  onHandoffToFullTheater({
                    viewMode: 'fullscreen',
                    entry: primaryEntry,
                    chantingMode: true,
                    channel,
                    category: discoveryCategory,
                  })
                }
                title="开启语音识别念诵模式：念到哪字高亮哪字、自动切句并导出视频/音频"
              >
                <Mic size={13} aria-hidden="true" />
                <span>念诵</span>
              </button>

              <span className="theater-home-practice-sep" aria-hidden="true" />

              <button
                id="theater-home-recite-btn"
                type="button"
                role="switch"
                aria-checked={false}
                className="theater-recite-top-switch theater-home-practice-btn"
                onClick={() =>
                  onHandoffToFullTheater({
                    viewMode: 'fullscreen',
                    entry: primaryEntry,
                    recitationMode: true,
                    channel,
                    category: discoveryCategory,
                  })
                }
                title="开启闪卡背诵模式：逐行倒计时记忆与拖字拼背"
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>背诵</span>
              </button>
            </div>

            <button
              id="btn-enter-fullscreen-feed"
              type="button"
              className="th-home-cta-pill"
              onClick={() => handleOpenFullscreen(primaryEntry)}
              title="直接进入梵音全屏沉浸刷咒播放"
            >
              <Play size={13} fill="currentColor" aria-hidden="true" />
              <span>沉浸刷咒</span>
            </button>
          </div>
        </header>

        {/* Mobile Channel Tabs Strip inside Home Mode (Douyin Mobile Style) */}
        <div className="th-mobile-home-channels" role="tablist" aria-label="移动端首页频道">
          <div className="th-mhc-tabs-group">
            <button
              type="button"
              role="tab"
              aria-selected={channel === 'recommend'}
              className={`th-mhc-tab ${channel === 'recommend' ? 'active' : ''}`}
              onClick={() => handlePickChannel('recommend')}
            >
              精选
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={false}
              className="th-mhc-tab"
              onClick={() => handleOpenFullscreen(primaryEntry)}
            >
              刷咒
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={channel === 'bookmarks'}
              className={`th-mhc-tab ${channel === 'bookmarks' ? 'active' : ''}`}
              onClick={() => handlePickChannel('bookmarks')}
            >
              收藏
            </button>
          </div>

          <div className="th-mhc-quick-modes">
            <button
              id="theater-mobile-home-chant-btn"
              type="button"
              className="th-mhc-mode-pill is-chant"
              onClick={() =>
                onHandoffToFullTheater({
                  viewMode: 'fullscreen',
                  entry: primaryEntry,
                  chantingMode: true,
                  channel,
                  category: discoveryCategory,
                })
              }
              title="开启语音识别念诵模式"
            >
              <Mic size={12} aria-hidden="true" />
              <span>念诵</span>
            </button>
            <button
              id="theater-mobile-home-recite-btn"
              type="button"
              className="th-mhc-mode-pill is-recite"
              onClick={() =>
                onHandoffToFullTheater({
                  viewMode: 'fullscreen',
                  entry: primaryEntry,
                  recitationMode: true,
                  channel,
                  category: discoveryCategory,
                })
              }
              title="开启闪卡背诵模式"
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>背诵</span>
            </button>
          </div>
        </div>

        {/* 3-Column Douyin Jingxuan Discovery Card Grid */}
        <TheaterDiscoveryHome
          basePlaylist={channelPlaylist}
          allEntries={allEntries}
          canonCatalog={[]}
          classicIds={classicIdSet}
          category={discoveryCategory}
          onCategoryChange={(cat) => {
            setDiscoveryCategory(cat);
            setDiscoverySmartTagId(null);
            if (channel !== 'recommend') {
              setChannel('recommend');
            }
          }}
          activeSmartTagId={discoverySmartTagId}
          onSmartTagChange={setDiscoverySmartTagId}
          onClickSmartTag={(tag) => handleRunSearch(tag.searchQuery)}
          onFilteredFeedChange={(feed) => {
            filteredFeedRef.current = feed;
          }}
          bookmarkedIds={bookmarkedIds}
          onToggleBookmark={onToggleBookmark}
          onOpenCardFullscreen={(entry, feed, options) => handleOpenFullscreen(entry, feed, options)}
          activeEntryId={primaryEntry?.id || activeEntryId}
          emptyKind={channel === 'bookmarks' ? 'bookmarks' : 'default'}
          onResetToAll={() => {
            setChannel('recommend');
            setDiscoveryCategory('all');
            setDiscoverySmartTagId(null);
          }}
        />
      </div>
    </div>
  );
};
