import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Compass, Play, Search, X } from 'lucide-react';
import {
  findSubSectionIndexForVerse,
  type SutraChapter,
} from '../../core/theater/sutraChapters';

export interface TheaterChaptersPanelProps {
  chapters: readonly SutraChapter[];
  activeChapterIdx: number;
  activeVerseIdx: number;
  totalVerses: number;
  isPlaying: boolean;
  sutraTitle: string;
  onSelectChapter: (chapterIdx: number, targetVerseIdx?: number) => void;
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

/**
 * Douyin-inspired Chapters Outline Directory (`章节目录`) for long scriptures.
 * Renders cleanly both inside the Desktop side drawer and the Mobile slide-up bottom sheet:
 *  - Instant search across chapter titles, fascicles (卷次), and authentic opening excerpts
 *  - Quick range tabs (1–10, 11–20, …) for 40+ chapter sutras so mobile users jump in 1 tap
 *  - Multi-fascicle inline sub-section chips (e.g. `卷六十·之一` .. `卷八十·之二十一`)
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
  onOpenChapterInScroll,
}) => {
  const [query, setQuery] = useState('');
  const [activeRangeId, setActiveRangeId] = useState<string>('all');
  const [expandedSubChapterIdx, setExpandedSubChapterIdx] = useState<number | null>(
    activeChapterIdx
  );
  const activeCardRef = useRef<HTMLDivElement | null>(null);
  const didInitialScrollRef = useRef(false);

  const rangeGroups = useMemo(() => buildChapterRangeGroups(chapters.length), [chapters.length]);

  useEffect(() => {
    setQuery('');
    setActiveRangeId('all');
    setExpandedSubChapterIdx(activeChapterIdx);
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
    if (trimmedQuery) {
      return chapters.filter((ch) => {
        if (ch.title.toLowerCase().includes(trimmedQuery)) return true;
        if (ch.ordinalLabel.toLowerCase().includes(trimmedQuery)) return true;
        if (ch.juanRangeLabel?.toLowerCase().includes(trimmedQuery)) return true;
        if (ch.excerpt.toLowerCase().includes(trimmedQuery)) return true;
        if (ch.subSections?.some((s) => s.label.toLowerCase().includes(trimmedQuery) || s.shortLabel.toLowerCase().includes(trimmedQuery))) {
          return true;
        }
        return false;
      });
    }
    if (activeRangeId !== 'all' && rangeGroups.length > 0) {
      const grp = rangeGroups.find((g) => g.id === activeRangeId);
      if (grp) {
        return chapters.slice(grp.startIdx, grp.endIdx + 1);
      }
    }
    return chapters;
  }, [chapters, trimmedQuery, activeRangeId, rangeGroups]);

  const handleLocateCurrent = () => {
    setQuery('');
    setActiveRangeId('all');
    setExpandedSubChapterIdx(activeChapterIdx);
    window.requestAnimationFrame(() => {
      activeCardRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  };

  return (
    <div
      id="theater-chapters-panel"
      className="theater-chapters-panel"
      role="region"
      aria-label={`${sutraTitle}章节目录（共 ${chapters.length} 章）`}
    >
      <div className="theater-chapters-sticky-head">
        <div className="theater-chapters-summary-row">
          <div className="theater-chapters-summary-text">
            <strong>章节目录</strong>
            <span>
              共 {chapters.length} 章 · {totalVerses.toLocaleString()} 句 · 全经完整
            </span>
          </div>
          <button
            type="button"
            className="theater-chapters-locate-btn"
            onClick={handleLocateCurrent}
            title="滚动定位到当前正在诵读的章节"
          >
            <Compass size={13} aria-hidden="true" />
            <span>定位当前</span>
          </button>
        </div>

        {chapters.length >= 6 && (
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
              placeholder="搜索品名、卷次、经句…"
              aria-label="搜索章节"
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

        {!trimmedQuery && rangeGroups.length > 0 && (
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
            未找到匹配「{query}」的章节，请尝试搜索品名或卷次
          </div>
        ) : (
          filteredChapters.map((ch) => {
            const isCurrent = ch.index === activeChapterIdx;
            const hasSubs = Boolean(ch.subSections && ch.subSections.length > 1);
            const activeSubIdx = isCurrent
              ? findSubSectionIndexForVerse(ch, activeVerseIdx)
              : -1;
            const subsExpanded =
              hasSubs &&
              (expandedSubChapterIdx === ch.index ||
                isCurrent ||
                Boolean(trimmedQuery));

            return (
              <div
                key={ch.id}
                ref={isCurrent ? activeCardRef : undefined}
                role="listitem"
                data-chapter-card-idx={ch.index}
                className={`theater-chapter-card ${isCurrent ? 'is-active' : ''} ${isCurrent && isPlaying ? 'is-playing' : ''}`}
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
                      <span className="theater-chapter-ord">{ch.ordinalLabel}</span>
                      {ch.juanRangeLabel && (
                        <span className="theater-chapter-juan-pill">{ch.juanRangeLabel}</span>
                      )}
                      <span className="theater-chapter-range">
                        第 {ch.startVerseIdx + 1}–{ch.endVerseIdx + 1} 句
                      </span>
                      {isCurrent && (
                        <span className="theater-chapter-current-tag">
                          {isPlaying ? '诵读中' : '当前章'}
                        </span>
                      )}
                    </div>
                    <div className="theater-chapter-card-title">{ch.title}</div>
                    {ch.excerpt && (
                      <div className="theater-chapter-card-excerpt">{ch.excerpt}</div>
                    )}
                  </button>

                  <div className="theater-chapter-card-actions">
                    <button
                      type="button"
                      className="theater-chapter-read-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenChapterInScroll(ch.index, isCurrent && activeSubIdx >= 0 ? activeSubIdx : 0);
                      }}
                      title={`在全卷中阅读「${ch.title}」完整原文（共 ${ch.verseCount} 句）`}
                    >
                      <BookOpen size={12} aria-hidden="true" />
                      <span>读全卷</span>
                    </button>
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
                  <div className="theater-chapter-subs-row" role="group" aria-label={`${ch.title}分卷快速跳转`}>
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
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
