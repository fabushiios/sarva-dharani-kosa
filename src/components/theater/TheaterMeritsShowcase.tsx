import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  EyeOff,
  Flame,
  Loader2,
  Quote,
  Sparkles,
  X,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type {
  MeritEvidenceQuote,
  ScriptureMeritProfile,
} from '../../services/corpus/meritsService';
import type { MeritWikiLink } from '../../core/links/meritWikiLinkEngine';

export interface UnifiedTheaterMeritSource {
  id: string;
  tabLabelZh: string;
  sourceTitleZh: string;
  sourceCodeId: string;
  scopeBadgeZh: string;
  tags: string[];
  summaryZh: string;
  bulletPointsZh: string[];
  practiceConditionZh: string;
  quotes: MeritEvidenceQuote[];
  totalQuotesCount: number;
  isLinked: boolean;
}

function cleanMeritSentence(raw: string): string {
  return (raw || '')
    .replace(/^\s*[-•·*]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatObjectBadge(targetObject?: string): string {
  switch (targetObject) {
    case 'DHARANI':
      return '持咒功德';
    case 'SUTRA':
      return '持经功德';
    case 'BUDDHA_NAME':
      return '称名功德';
    case 'OFFERING':
      return '供养功德';
    case 'RELIC_IMAGE':
      return '造像礼塔';
    default:
      return '原典引文';
  }
}

function truncateShort(str: string, maxLen: number): string {
  const chars = Array.from(str.trim());
  if (chars.length <= maxLen) return str.trim();
  return `${chars.slice(0, maxLen).join('')}…`;
}

/**
 * Unifies and ranks direct + cross-sutra linked merit sources into a clean,
 * deduplicated list optimized for Douyin-native browsing.
 */
export function buildTheaterMeritSources(params: {
  entry: DharaniEntry;
  ownMeritProfile: ScriptureMeritProfile | null;
  linkedMerits: MeritWikiLink[];
}): UnifiedTheaterMeritSource[] {
  const { entry, ownMeritProfile, linkedMerits } = params;
  const sources: UnifiedTheaterMeritSource[] = [];
  const seenKeys = new Set<string>();

  const ownSummary = cleanMeritSentence(
    ownMeritProfile?.summaryZh || ownMeritProfile?.shortSummaryZh || ''
  );
  const ownQuotes = (ownMeritProfile?.evidenceQuotes || []).filter(
    (q) => q && typeof q.quote === 'string' && q.quote.trim().length >= 4
  );
  const ownTotalQuotes = Math.max(ownQuotes.length, ownMeritProfile?.quoteCount || 0);
  const ownItem: UnifiedTheaterMeritSource | null =
    ownMeritProfile?.hasMerits && ownSummary
      ? {
          id: `own:${entry.id}`,
          tabLabelZh: '本经功德',
          sourceTitleZh: entry.titleZh,
          sourceCodeId: entry.provenance.cbetaId || entry.taishoNo || '',
          scopeBadgeZh: ownTotalQuotes > 0 ? `原典核验 · ${ownTotalQuotes} 句` : '原典核验',
          tags: (ownMeritProfile.tags || []).slice(0, 5),
          summaryZh: ownSummary,
          bulletPointsZh: (ownMeritProfile.bulletPointsZh || [])
            .map(cleanMeritSentence)
            .filter(Boolean)
            .slice(0, 8),
          practiceConditionZh: cleanMeritSentence(ownMeritProfile.practiceConditionZh || ''),
          quotes: ownQuotes,
          totalQuotesCount: ownTotalQuotes,
          isLinked: false,
        }
      : null;

  const linkedItems: UnifiedTheaterMeritSource[] = [];
  for (const lm of linkedMerits || []) {
    const key = lm.targetCodeId || lm.targetKey;
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    const summary = cleanMeritSentence(
      lm.scopedSummaryZh || lm.fullProfile?.summaryZh || lm.fullProfile?.shortSummaryZh || ''
    );
    if (!summary) continue;
    const quotes = (lm.scopedQuotes || lm.fullProfile?.evidenceQuotes || []).filter(
      (q) => q && typeof q.quote === 'string' && q.quote.trim().length >= 4
    );
    const bullets = (
      lm.scopedBulletPointsZh?.length
        ? lm.scopedBulletPointsZh
        : lm.fullProfile?.bulletPointsZh || []
    )
      .map(cleanMeritSentence)
      .filter(Boolean)
      .slice(0, 8);
    linkedItems.push({
      id: `link:${lm.targetKey}`,
      tabLabelZh: `《${truncateShort(lm.targetTitleZh, 8)}》`,
      sourceTitleZh: lm.targetTitleZh,
      sourceCodeId: lm.targetCodeId,
      scopeBadgeZh:
        lm.scope === 'dharani-subentity'
          ? `专咒原典 · ${quotes.length} 句`
          : lm.scope === 'dharani-object'
            ? `陀罗尼功德 · ${quotes.length} 句`
            : `同源经文 · ${quotes.length} 句`,
      tags: (lm.tags || lm.fullProfile?.tags || []).slice(0, 5),
      summaryZh: summary,
      bulletPointsZh: bullets,
      practiceConditionZh: cleanMeritSentence(
        lm.practiceConditionZh || lm.fullProfile?.practiceConditionZh || ''
      ),
      quotes,
      totalQuotesCount: Math.max(quotes.length, lm.totalTargetQuotesCount || 0),
      isLinked: true,
    });
  }

  // If own entry is an anthology stub with <=1 quote while a dedicated dharani-subentity linked
  // scripture has rich verified quotes, surface the dedicated scripture first for instant clarity.
  const hasRichDedicatedLinked =
    linkedItems.length > 0 &&
    linkedItems[0].quotes.length >= 2 &&
    ownItem !== null &&
    ownItem.quotes.length <= 1;

  if (hasRichDedicatedLinked) {
    sources.push(...linkedItems);
    if (ownItem) sources.push(ownItem);
  } else {
    if (ownItem) sources.push(ownItem);
    sources.push(...linkedItems);
  }

  return sources;
}

export interface TheaterMeritsShowcaseProps {
  entry: DharaniEntry;
  ownMeritProfile: ScriptureMeritProfile | null;
  linkedMerits: MeritWikiLink[];
  loadingMerits: boolean;
  hasReadableSource: boolean;
  stageMeritPinned?: boolean;
  onToggleStageMeritPinned?: () => void;
  onOpenOriginalTab: () => void;
  onOpenAiTab: () => void;
  onOpenScriptorium: () => void;
}

/**
 * Clean, Douyin-native structured Merits & Benefits panel rendered directly inside
 * the Douyin side drawer / mobile bottom sheet (zero clutter, zero code jargon).
 */
export const TheaterMeritsShowcase: React.FC<TheaterMeritsShowcaseProps> = React.memo(
  ({
    entry,
    ownMeritProfile,
    linkedMerits,
    loadingMerits,
    hasReadableSource,
    stageMeritPinned = false,
    onToggleStageMeritPinned,
    onOpenOriginalTab,
    onOpenAiTab,
    onOpenScriptorium,
  }) => {
    const sources = useMemo(
      () => buildTheaterMeritSources({ entry, ownMeritProfile, linkedMerits }),
      [entry, ownMeritProfile, linkedMerits]
    );

    const [selectedIdx, setSelectedIdx] = useState(0);
    const [quotesExpanded, setQuotesExpanded] = useState(false);

    useEffect(() => {
      setSelectedIdx(0);
      setQuotesExpanded(false);
    }, [entry.id, sources.length]);

    const activeSource = sources[selectedIdx] || sources[0] || null;

    if (loadingMerits && !activeSource) {
      return (
        <div className="tm-loading">
          <Loader2 size={16} className="spin-icon" />
          <span>正在整理本咒原典功德与出处…</span>
        </div>
      );
    }

    if (!activeSource) {
      return (
        <div className="tm-shell">
          <div className="tm-hero-card">
            <div className="tm-hero-eyebrow">
              <Sparkles size={14} />
              <span>典籍提要</span>
            </div>
            <p className="tm-hero-summary">
              {entry.meritsAndSummaryZh ||
                '本条写本暂无独立功德摘要，可直接在「AI」页签向佛学助手解析本咒缘起与功德。'}
            </p>
            <div className="tm-empty-actions">
              <button type="button" className="tm-pill-action is-primary" onClick={onOpenAiTab}>
                <Sparkles size={13} />
                <span>让 AI 解析功德</span>
              </button>
              {hasReadableSource && (
                <button type="button" className="tm-pill-action" onClick={onOpenOriginalTab}>
                  <BookOpen size={13} />
                  <span>读原典正文</span>
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }

    const visibleQuotes = quotesExpanded
      ? activeSource.quotes
      : activeSource.quotes.slice(0, 3);
    const hiddenQuotesCount = Math.max(0, activeSource.quotes.length - visibleQuotes.length);

    return (
      <div className="tm-shell" id="theater-merits-showcase">
        {/* Top toolbar: Verification scope badge (and optional stage pin when enabled) */}
        <div className="tm-topbar">
          {onToggleStageMeritPinned && (
            <button
              id="btn-toggle-stage-merit-card"
              type="button"
              className={`tm-stage-pin-btn ${stageMeritPinned ? 'is-pinned' : ''}`}
              aria-pressed={stageMeritPinned}
              onClick={onToggleStageMeritPinned}
              title="在抖音刷咒舞台直接悬浮显示本咒核心功德卡片"
            >
              {stageMeritPinned ? <Eye size={13} /> : <EyeOff size={13} />}
              <span>{stageMeritPinned ? '已在舞台展示功德' : '在舞台悬浮展示'}</span>
            </button>
          )}

          <span className="tm-scope-pill">{activeSource.scopeBadgeZh}</span>
        </div>

        {sources.length > 1 && (
          <div className="tm-source-tabs" role="tablist" aria-label="切换功德原典出处">
            {sources.map((src, idx) => (
              <button
                key={src.id}
                type="button"
                role="tab"
                aria-selected={idx === selectedIdx}
                className={`tm-source-tab ${idx === selectedIdx ? 'active' : ''}`}
                onClick={() => {
                  setSelectedIdx(idx);
                  setQuotesExpanded(false);
                }}
                title={`${src.sourceTitleZh} (${src.sourceCodeId})`}
              >
                <span>{src.tabLabelZh}</span>
                {src.quotes.length > 0 && (
                  <span className="tm-source-count">{src.quotes.length}</span>
                )}
              </button>
            ))}
          </div>
        )}

        {/* 1. Hero Core Summary Card */}
        <section className="tm-hero-card">
          {activeSource.tags.length > 0 && (
            <div className="tm-tag-row">
              {activeSource.tags.map((tg) => (
                <span key={tg} className="tm-tag-chip">
                  #{tg}
                </span>
              ))}
            </div>
          )}

          <p className="tm-hero-summary">{activeSource.summaryZh}</p>

          <div className="tm-source-footnote">
            <span>出处：《{truncateShort(activeSource.sourceTitleZh, 22)}》</span>
            {activeSource.sourceCodeId && (
              <span className="tm-source-code">{activeSource.sourceCodeId}</span>
            )}
          </div>
        </section>

        {/* 2. Structured Numbered Benefits */}
        {activeSource.bulletPointsZh.length > 0 && (
          <section className="tm-section">
            <div className="tm-section-title">
              <Sparkles size={13} />
              <span>核心利益要点</span>
            </div>
            <ol className="tm-bullet-list">
              {activeSource.bulletPointsZh.map((bp, idx) => (
                <li key={idx} className="tm-bullet-item">
                  <span className="tm-bullet-num">{String(idx + 1).padStart(2, '0')}</span>
                  <span className="tm-bullet-text">{bp}</span>
                </li>
              ))}
            </ol>
          </section>
        )}

        {/* 3. Practice & Ritual Essentials */}
        {activeSource.practiceConditionZh && (
          <section className="tm-practice-card">
            <div className="tm-practice-head">
              <Flame size={13} />
              <span>受持仪轨与要领</span>
            </div>
            <p className="tm-practice-text">{activeSource.practiceConditionZh}</p>
          </section>
        )}

        {/* 4. Verified Canonical Quotes (Progressive Disclosure) */}
        {visibleQuotes.length > 0 && (
          <section className="tm-section">
            <div className="tm-section-title">
              <Quote size={13} />
              <span>原典核验引文（{activeSource.quotes.length} 句）</span>
            </div>
            <div className="tm-quotes-list">
              {visibleQuotes.map((q, idx) => (
                <blockquote key={idx} className="tm-quote-card">
                  <div className="tm-quote-meta">
                    <span className="tm-quote-obj-pill">
                      {formatObjectBadge(q.targetObject)}
                    </span>
                    {q.targetNameZh && (
                      <span className="tm-quote-name">{truncateShort(q.targetNameZh, 14)}</span>
                    )}
                  </div>
                  <p className="tm-quote-body">「{q.quote.trim()}」</p>
                </blockquote>
              ))}
            </div>

            {activeSource.quotes.length > 3 && (
              <button
                type="button"
                className="tm-expand-quotes-btn"
                onClick={() => setQuotesExpanded((v) => !v)}
              >
                {quotesExpanded ? (
                  <>
                    <ChevronUp size={14} />
                    <span>收起部分引文</span>
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} />
                    <span>展开其余 {hiddenQuotesCount} 句原典引文</span>
                  </>
                )}
              </button>
            )}
          </section>
        )}

        {/* Quiet Footer Actions — Keep User Inside Douyin Theater First */}
        <div className="tm-footer-actions">
          {hasReadableSource && (
            <button type="button" className="tm-pill-action is-primary" onClick={onOpenOriginalTab}>
              <BookOpen size={13} />
              <span>就地阅读原典正文</span>
            </button>
          )}
          <button type="button" className="tm-pill-action" onClick={onOpenScriptorium}>
            <span>藏经阁全卷考据 →</span>
          </button>
        </div>
      </div>
    );
  }
);

export interface TheaterStageMeritOverlayProps {
  entry: DharaniEntry;
  ownMeritProfile: ScriptureMeritProfile | null;
  linkedMerits: MeritWikiLink[];
  onOpenFullMerits: () => void;
  onDismiss: () => void;
}

/**
 * Compact, translucent Douyin-native Merit Card that floats cleanly right on the
 * chanting stage so users can read core benefits & verified quotes while listening.
 */
export const TheaterStageMeritOverlay: React.FC<TheaterStageMeritOverlayProps> = React.memo(
  ({ entry, ownMeritProfile, linkedMerits, onOpenFullMerits, onDismiss }) => {
    const sources = useMemo(
      () => buildTheaterMeritSources({ entry, ownMeritProfile, linkedMerits }),
      [entry, ownMeritProfile, linkedMerits]
    );
    const primary = sources[0] || null;

    // Build swipeable/steppable slides directly on stage: Summary -> Key bullets -> Top verified quotes
    const slides = useMemo(() => {
      if (!primary) return [];
      const list: Array<{ label: string; text: string }> = [
        { label: '核心功德', text: primary.summaryZh },
      ];
      for (let i = 0; i < Math.min(4, primary.bulletPointsZh.length); i++) {
        list.push({
          label: `利益 ${String(i + 1).padStart(2, '0')}`,
          text: primary.bulletPointsZh[i],
        });
      }
      if (primary.practiceConditionZh) {
        list.push({ label: '受持要领', text: primary.practiceConditionZh });
      }
      for (let i = 0; i < Math.min(2, primary.quotes.length); i++) {
        list.push({
          label: '原典引文',
          text: `「${primary.quotes[i].quote.trim()}」`,
        });
      }
      return list;
    }, [primary]);

    const [slideIdx, setSlideIdx] = useState(0);
    useEffect(() => {
      setSlideIdx(0);
    }, [entry.id]);

    if (!primary || slides.length === 0) return null;
    const current = slides[Math.min(slideIdx, slides.length - 1)];

    return (
      <aside
        id="theater-stage-merit-card"
        className="theater-stage-merit-card"
        onClick={(e) => e.stopPropagation()}
        aria-label="舞台功德利益速览卡"
      >
        <div className="tsm-head">
          <span className="tsm-badge">
            <Sparkles size={11} />
            <span>{current.label}</span>
          </span>

          <div className="tsm-controls">
            {slides.length > 1 && (
              <div className="tsm-stepper">
                <button
                  type="button"
                  onClick={() => setSlideIdx((i) => (i - 1 + slides.length) % slides.length)}
                  aria-label="上一条功德"
                >
                  <ChevronLeft size={13} />
                </button>
                <span>
                  {slideIdx + 1}/{slides.length}
                </span>
                <button
                  type="button"
                  onClick={() => setSlideIdx((i) => (i + 1) % slides.length)}
                  aria-label="下一条功德"
                >
                  <ChevronRight size={13} />
                </button>
              </div>
            )}

            <button
              type="button"
              className="tsm-detail-btn"
              onClick={onOpenFullMerits}
              title="展开完整功德与原典引文"
            >
              详览 ›
            </button>

            <button
              type="button"
              className="tsm-close-btn"
              onClick={onDismiss}
              aria-label="收起舞台功德卡"
            >
              <X size={13} />
            </button>
          </div>
        </div>

        <p className="tsm-text">{current.text}</p>
      </aside>
    );
  }
);
