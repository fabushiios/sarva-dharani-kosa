import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, Compass, Play, Search, Sparkles, X } from 'lucide-react';
import {
  collectAllSutraMantras,
  findMantraIndexForVerse,
  findSubSectionIndexForVerse,
  isMantraDrivenChapterList,
  stripRedundantChapterOrdinalPrefix,
  type SutraChapter,
  type SutraChapterMantra,
} from '../../core/theater/sutraChapters';

export interface TheaterChaptersPanelProps {
  chapters: readonly SutraChapter[];
  activeChapterIdx: number;
  activeVerseIdx: number;
  totalVerses: number;
  isPlaying: boolean;
  sutraTitle: string;
  onSelectChapter: (chapterIdx: number, targetVerseIdx?: number) => void;
  onSelectMantra?: (
    chapterIdx: number,
    targetVerseIdx: number,
    mantra: SutraChapterMantra
  ) => void;
  onOpenChapterInScroll: (chapterIdx: number, subSectionIdx?: number) => void;
}

interface ChapterRangeGroup {
  id: string;
  label: string;
  startIdx: number;
  endIdx: number;
}

function buildChapterRangeGroups(total: number): ChapterRangeGroup[] {
  if (total <= 16) return [];
  const step = total <= 50 ? 10 : total <= 120 ? 20 : 40;
  const groups: ChapterRangeGroup[] = [
    { id: 'all', label: `全部 (${total})`, startIdx: 0, endIdx: total - 1 },
  ];
  for (let start = 0; start < total; start += step) {
    const end = Math.min(total - 1, start + step - 1);
    groups.push({
      id: `r-${start}-${end}`,
      label: `${start + 1}–${end + 1}`,
      startIdx: start,
      endIdx: end,
    });
  }
  return groups;
}

function isExcerptRedundantWithTitle(title: string, excerpt: string): boolean {
  const norm = (s: string) =>
    s
      .replace(/[（(][^）)]{0,32}[)）]/g, '')
      .replace(/^(?:陀羅尼|真言|咒语)\s*[·•]\s*/, '')
      .replace(/[\s…·•「」『』.,。，！？；：]/g, '')
      .toLowerCase();
  const a = norm(title);
  const b = norm(excerpt);
  if (!a || !b) return true;
  return b.startsWith(a.slice(0, Math.min(a.length, 10))) && b.length <= a.length + 6;
}

/**
 * Douyin-inspired Chapters & Embedded Mantras Outline Directory (`章节目录` / `咒语目录`).
 * Renders cleanly both inside the Desktop side drawer and the Mobile slide-up bottom sheet:
 *  - Multi-chapter sutras display every embedded mantra/dhāraṇī as a collapsible level-2
 *    heading (`二级标题`) indented right beneath its parent chapter, with 1-click switching
 *  - Chapterless multi-mantra sutras (both Chinese & Sanskrit) promote mantras to top-level
 *    switchable entries just like chapters
 *  - Instant search across chapter titles, fascicles (卷次), level-2 mantra names, and excerpts
 *  - Quick "含咒章节" filter when a multi-chapter sutra has mantras in select chapters
 *  - One-click jump to stage playback OR direct reading in the untruncated `全卷` tab
 */
export const TheaterChaptersPanel: React.FC<TheaterChaptersPanelProps> = ({
  chapters,
  activeChapterIdx,
  activeVerseIdx,
  totalVerses,
  isPlaying,
  sutraTitle,
  onSelectChapter,
  onSelectMantra,
  onOpenChapterInScroll,
}) => {
  const [query, setQuery] = useState('');
  const [activeRangeId, setActiveRangeId] = useState<string>('all');
  const [filterMode, setFilterMode] = useState<'all' | 'mantras-only'>('all');
  const [expandedSubChapterIdx, setExpandedSubChapterIdx] = useState<number | null>(
    activeChapterIdx
  );
  const [mantraExpandOverrides, setMantraExpandOverrides] = useState<Record<number, boolean>>({});
  const activeCardRef = useRef<HTMLDivElement | null>(null);
  const didInitialScrollRef = useRef(false);

  const rangeGroups = useMemo(() => buildChapterRangeGroups(chapters.length), [chapters.length]);
  const allMantras = useMemo(() => collectAllSutraMantras(chapters), [chapters]);
  const isMantraOnly = useMemo(() => isMantraDrivenChapterList(chapters), [chapters]);
  const chaptersWithLevel2Mantras = useMemo(
    () => chapters.filter((ch) => Boolean(ch.mantras && ch.mantras.length > 0)).length,
    [chapters]
  );
  const hasLevel2Mantras = chaptersWithLevel2Mantras > 0;
  const autoExpandAllCompact = hasLevel2Mantras && chapters.length <= 6 && allMantras.length <= 24;

  useEffect(() => {
    setQuery('');
    setActiveRangeId('all');
    setFilterMode('all');
    setExpandedSubChapterIdx(activeChapterIdx);
    setMantraExpandOverrides({});
    didInitialScrollRef.current = false;
  }, [sutraTitle, chapters.length]);

  // Auto-scroll active chapter card cleanly into view when panel mounts (skip chapter 0 so top stays flush)
  useEffect(() => {
    if (didInitialScrollRef.current) return;
    didInitialScrollRef.current = true;
    if (activeChapterIdx <= 0) return;
    const node = activeCardRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
  }, [activeChapterIdx]);

  const trimmedQuery = query.trim().toLowerCase();

  const filteredChapters = useMemo(() => {
    let base = chapters;
    if (filterMode === 'mantras-only' && hasLevel2Mantras) {
      base = chapters.filter((ch) => Boolean(ch.mantras && ch.mantras.length > 0));
    }
    if (trimmedQuery) {
      return base.filter((ch) => {
        if (ch.title.toLowerCase().includes(trimmedQuery)) return true;
        if (ch.ordinalLabel.toLowerCase().includes(trimmedQuery)) return true;
        if (ch.juanRangeLabel?.toLowerCase().includes(trimmedQuery)) return true;
        if (ch.excerpt.toLowerCase().includes(trimmedQuery)) return true;
        if (
          ch.subSections?.some(
            (s) =>
              s.label.toLowerCase().includes(trimmedQuery) ||
              s.shortLabel.toLowerCase().includes(trimmedQuery)
          )
        ) {
          return true;
        }
        if (
          ch.mantras?.some(
            (m) =>
              m.title.toLowerCase().includes(trimmedQuery) ||
              m.ordinalLabel.toLowerCase().includes(trimmedQuery) ||
              m.excerpt.toLowerCase().includes(trimmedQuery)
          )
        ) {
          return true;
        }
        return false;
      });
    }
    if (filterMode === 'all' && activeRangeId !== 'all' && rangeGroups.length > 0) {
      const grp = rangeGroups.find((g) => g.id === activeRangeId);
      if (grp) {
        return base.slice(grp.startIdx, grp.endIdx + 1);
      }
    }
    return base;
  }, [chapters, filterMode, hasLevel2Mantras, trimmedQuery, activeRangeId, rangeGroups]);

  const handleLocateCurrent = () => {
    setQuery('');
    setActiveRangeId('all');
    setFilterMode('all');
    setExpandedSubChapterIdx(activeChapterIdx);
    setMantraExpandOverrides((prev) => ({ ...prev, [activeChapterIdx]: true }));
    window.requestAnimationFrame(() => {
      activeCardRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  };

  const toggleChapterMantras = (chapterIdx: number, currentlyExpanded: boolean) => {
    setMantraExpandOverrides((prev) => ({
      ...prev,
      [chapterIdx]: !currentlyExpanded,
    }));
  };

  const headingLabel = isMantraOnly ? '咒语目录' : '章节目录';
  const summaryMetaText = isMantraOnly
    ? `共 ${allMantras.length} 咒 · ${totalVerses.toLocaleString()} 句 · 全经完整`
    : hasLevel2Mantras
      ? `共 ${chapters.length} 章 · 含 ${allMantras.length} 咒 · ${totalVerses.toLocaleString()} 句 · 全经完整`
      : `共 ${chapters.length} 章 · ${totalVerses.toLocaleString()} 句 · 全经完整`;

  return (
    <div
      id="theater-chapters-panel"
      className={`theater-chapters-panel ${isMantraOnly ? 'is-mantra-directory' : ''} ${hasLevel2Mantras ? 'has-level2-mantras' : ''}`}
      role="region"
      aria-label={`${sutraTitle}${headingLabel}（${summaryMetaText}）`}
    >
      <div className="theater-chapters-sticky-head">
        <div className="theater-chapters-summary-row">
          <div className="theater-chapters-summary-text">
            <strong>{headingLabel}</strong>
            <span>{summaryMetaText}</span>
          </div>
          <button
            type="button"
            className="theater-chapters-locate-btn"
            onClick={handleLocateCurrent}
            title={isMantraOnly ? '滚动定位到当前正在诵读的咒语' : '滚动定位到当前正在诵读的章节'}
          >
            <Compass size={13} aria-hidden="true" />
            <span>定位当前</span>
          </button>
        </div>

        {hasLevel2Mantras && chapters.length > chaptersWithLevel2Mantras && (
          <div
            className="theater-chapters-filter-strip"
            role="tablist"
            aria-label="章节与含咒章节筛选"
          >
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === 'all'}
              className={`theater-chapters-filter-pill ${filterMode === 'all' ? 'is-active' : ''}`}
              onClick={() => setFilterMode('all')}
            >
              全部章节 ({chapters.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === 'mantras-only'}
              className={`theater-chapters-filter-pill is-mantra-filter ${filterMode === 'mantras-only' ? 'is-active' : ''}`}
              onClick={() => {
                setFilterMode('mantras-only');
                setActiveRangeId('all');
              }}
            >
              <Sparkles size={11} aria-hidden="true" />
              <span>
                含咒章节 ({chaptersWithLevel2Mantras}章·{allMantras.length}咒)
              </span>
            </button>
          </div>
        )}

        {(chapters.length >= 6 || allMantras.length >= 4) && (
          <div className="theater-chapters-search-box">
            <Search size={13} className="theater-chapters-search-icon" aria-hidden="true" />
            <input
              id="theater-chapters-search"
              type="text"
              role="searchbox"
              inputMode="search"
              autoComplete="off"
              className="theater-chapters-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                hasLevel2Mantras || isMantraOnly
                  ? '搜索品名、卷次、咒语、经句…'
                  : '搜索品名、卷次、经句…'
              }
              aria-label={isMantraOnly ? '搜索咒语' : '搜索章节与咒语'}
            />
            {query && (
              <button
                type="button"
                className="theater-chapters-search-clear"
                onClick={() => setQuery('')}
                aria-label="清空搜索"
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {!trimmedQuery && filterMode === 'all' && rangeGroups.length > 0 && (
          <div className="theater-chapters-range-strip" role="tablist" aria-label="章节分段快速定位">
            {rangeGroups.map((grp) => {
              const containsActive =
                grp.id !== 'all' &&
                activeChapterIdx >= grp.startIdx &&
                activeChapterIdx <= grp.endIdx;
              const isSelected = activeRangeId === grp.id;
              return (
                <button
                  key={grp.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`theater-chapters-range-chip ${isSelected ? 'is-active' : ''} ${containsActive ? 'has-current' : ''}`}
                  onClick={() => setActiveRangeId(grp.id)}
                >
                  {grp.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="theater-chapters-list" role="list">
        {filteredChapters.length === 0 ? (
          <div className="theater-chapters-empty">
            未找到匹配「{query}」的{isMantraOnly ? '咒语' : '章节或咒语'}，请尝试更换关键词
          </div>
        ) : (
          filteredChapters.map((ch) => {
            const isCurrent = ch.index === activeChapterIdx;
            const isMantraCard = ch.kind === 'mantra';
            const hasSubs = Boolean(ch.subSections && ch.subSections.length > 1);
            const hasMantras = Boolean(ch.mantras && ch.mantras.length > 0);
            const activeSubIdx = isCurrent
              ? findSubSectionIndexForVerse(ch, activeVerseIdx)
              : -1;
            const activeMantraIdx = isCurrent
              ? findMantraIndexForVerse(ch, activeVerseIdx)
              : -1;
            const subsExpanded =
              hasSubs &&
              (expandedSubChapterIdx === ch.index || isCurrent || Boolean(trimmedQuery));

            const defaultMantrasOpen =
              isCurrent ||
              autoExpandAllCompact ||
              filterMode === 'mantras-only' ||
              Boolean(trimmedQuery);
            const mantrasExpanded =
              hasMantras &&
              (trimmedQuery
                ? true
                : Object.prototype.hasOwnProperty.call(mantraExpandOverrides, ch.index)
                  ? Boolean(mantraExpandOverrides[ch.index])
                  : defaultMantrasOpen);

            const visibleMantras =
              hasMantras && trimmedQuery
                ? (() => {
                    const matched = ch.mantras!.filter(
                      (m) =>
                        m.title.toLowerCase().includes(trimmedQuery) ||
                        m.ordinalLabel.toLowerCase().includes(trimmedQuery) ||
                        m.excerpt.toLowerCase().includes(trimmedQuery)
                    );
                    return matched.length > 0 ? matched : ch.mantras!;
                  })()
                : ch.mantras || [];

            const displayEndIdx =
              isMantraCard && typeof ch.mantraEndVerseIdx === 'number'
                ? ch.mantraEndVerseIdx
                : ch.endVerseIdx;
            const rangeText =
              displayEndIdx === ch.startVerseIdx
                ? `第 ${ch.startVerseIdx + 1} 句`
                : `第 ${ch.startVerseIdx + 1}–${displayEndIdx + 1} 句`;

            return (
              <div
                key={ch.id}
                ref={isCurrent ? activeCardRef : undefined}
                role="listitem"
                data-chapter-card-idx={ch.index}
                data-chapter-kind={ch.kind}
                data-chapter-mantra-count={hasMantras ? ch.mantras!.length : undefined}
                className={`theater-chapter-card ${isCurrent ? 'is-active' : ''} ${isCurrent && isPlaying ? 'is-playing' : ''} ${isMantraCard ? 'is-mantra-card' : ''} ${hasMantras ? 'has-mantras' : ''}`}
              >
                <div className="theater-chapter-card-main">
                  <button
                    type="button"
                    className="theater-chapter-card-trigger"
                    onClick={() => onSelectChapter(ch.index, ch.startVerseIdx)}
                    aria-current={isCurrent ? 'true' : undefined}
                  >
                    <div className="theater-chapter-card-meta">
                      <span className="theater-chapter-play-badge" aria-hidden="true">
                        <Play size={10} fill="currentColor" />
                      </span>
                      <span
                        className={`theater-chapter-ord ${isMantraCard ? 'is-mantra-ord' : ''}`}
                      >
                        {ch.ordinalLabel}
                      </span>
                      {ch.juanRangeLabel && (
                        <span className="theater-chapter-juan-pill">{ch.juanRangeLabel}</span>
                      )}
                      {hasMantras && (
                        <span className="theater-chapter-mantra-count-pill">
                          含 {ch.mantras!.length} 咒
                        </span>
                      )}
                      <span className="theater-chapter-range">{rangeText}</span>
                      {isCurrent && (
                        <span className="theater-chapter-current-tag">
                          {isPlaying
                            ? '诵读中'
                            : isMantraCard
                              ? '当前咒'
                              : activeMantraIdx >= 0
                                ? `当前·${ch.mantras![activeMantraIdx].ordinalLabel}`
                                : '当前章'}
                        </span>
                      )}
                    </div>
                    <div className="theater-chapter-card-title">
                      {stripRedundantChapterOrdinalPrefix(ch.title, ch.ordinalLabel)}
                    </div>
                    {ch.excerpt && !isExcerptRedundantWithTitle(ch.title, ch.excerpt) && (
                      <div className="theater-chapter-card-excerpt">{ch.excerpt}</div>
                    )}
                  </button>

                  <div className="theater-chapter-card-actions">
                    <button
                      type="button"
                      className="theater-chapter-read-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenChapterInScroll(
                          ch.index,
                          isCurrent && activeSubIdx >= 0 ? activeSubIdx : 0
                        );
                      }}
                      title={`在全卷中阅读「${ch.title}」完整原文（共 ${ch.verseCount} 句）`}
                    >
                      <BookOpen size={12} aria-hidden="true" />
                      <span>读全卷</span>
                    </button>
                    {hasMantras && !trimmedQuery && (
                      <button
                        type="button"
                        className={`theater-chapter-mantras-toggle ${mantrasExpanded ? 'is-open' : ''}`}
                        aria-expanded={mantrasExpanded}
                        aria-controls={`chapter-mantras-${ch.index}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleChapterMantras(ch.index, mantrasExpanded);
                        }}
                        title={
                          mantrasExpanded
                            ? `收起「${ch.title}」中的 ${ch.mantras!.length} 段咒语`
                            : `展开查看「${ch.title}」中的 ${ch.mantras!.length} 段咒语`
                        }
                      >
                        <span>
                          {mantrasExpanded ? '收起咒语' : `${ch.mantras!.length} 咒`}
                        </span>
                        <ChevronDown
                          size={11}
                          className="theater-chapter-mantras-caret"
                          aria-hidden="true"
                        />
                      </button>
                    )}
                    {hasSubs && !isCurrent && !trimmedQuery && (
                      <button
                        type="button"
                        className="theater-chapter-subs-toggle"
                        aria-expanded={subsExpanded}
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedSubChapterIdx((cur) => (cur === ch.index ? null : ch.index));
                        }}
                      >
                        {ch.subSections!.length}分卷 {subsExpanded ? '▴' : '▾'}
                      </button>
                    )}
                  </div>
                </div>

                {hasSubs && subsExpanded && (
                  <div
                    className="theater-chapter-subs-row"
                    role="group"
                    aria-label={`${ch.title}分卷快速跳转`}
                  >
                    {ch.subSections!.map((sub) => {
                      const isSubActive = isCurrent && sub.index === activeSubIdx;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          className={`theater-chapter-sub-chip ${isSubActive ? 'is-active' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectChapter(ch.index, sub.startVerseIdx);
                          }}
                          title={`${sub.label}（第 ${sub.startVerseIdx + 1}–${sub.endVerseIdx + 1} 句）`}
                        >
                          {sub.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                )}

                {hasMantras && mantrasExpanded && (
                  <div
                    id={`chapter-mantras-${ch.index}`}
                    className="theater-chapter-mantras-tree"
                    role="group"
                    aria-label={`${ch.title}内嵌咒语二级目录（共 ${visibleMantras.length} 咒）`}
                  >
                    {visibleMantras.map((m) => {
                      const isMantraActive = isCurrent && m.index === activeMantraIdx;
                      const mRange =
                        m.endVerseIdx === m.startVerseIdx
                          ? `第 ${m.startVerseIdx + 1} 句`
                          : `第 ${m.startVerseIdx + 1}–${m.endVerseIdx + 1} 句`;
                      const showExcerpt =
                        Boolean(m.excerpt) && !isExcerptRedundantWithTitle(m.title, m.excerpt);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          data-chapter-mantra-id={m.id}
                          data-mantra-start-verse={m.startVerseIdx}
                          className={`theater-chapter-mantra-item ${isMantraActive ? 'is-active' : ''} ${isMantraActive && isPlaying ? 'is-playing' : ''}`}
                          aria-current={isMantraActive ? 'true' : undefined}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (onSelectMantra) {
                              onSelectMantra(ch.index, m.startVerseIdx, m);
                            } else {
                              onSelectChapter(ch.index, m.startVerseIdx);
                            }
                          }}
                          title={`跳至 ${m.ordinalLabel} · ${m.title}（${mRange}，共 ${m.verseCount} 句）`}
                        >
                          <span className="theater-chapter-mantra-branch" aria-hidden="true" />
                          <span className="theater-chapter-mantra-body">
                            <span className="theater-chapter-mantra-top">
                              <span className="theater-chapter-mantra-ord">{m.ordinalLabel}</span>
                              <span className="theater-chapter-mantra-title">{m.title}</span>
                              <span className="theater-chapter-mantra-range">{mRange}</span>
                              {isMantraActive && (
                                <span className="theater-chapter-mantra-active-tag">
                                  {isPlaying ? '持诵中' : '当前咒'}
                                </span>
                              )}
                            </span>
                            {showExcerpt && (
                              <span className="theater-chapter-mantra-excerpt">{m.excerpt}</span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
