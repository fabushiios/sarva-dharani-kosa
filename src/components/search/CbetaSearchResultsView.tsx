/**
 * src/components/search/CbetaSearchResultsView.tsx
 *
 * Google-Style Database-Grouped Full Search Results Workspace:
 * - Clean horizontal database tabs with live hit counts:
 *     `全部结果` | `GRETIL 梵本` | `CBETA 藏经` | `DB1 房山石经` | `DB2 大正古译` | `DB3 DSBC` | ...
 * - Left sidebar strictly lists matched DATABASES (no empty 21-category clutter!)
 * - Clean Google-style result cards with database breadcrumb, highlighted title & authentic
 *   database-original snippet, paginated rendering (30 per page) for 0ms lag
 */
import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Database, ExternalLink, Loader2, Sparkles, X } from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import { getRelatedQuerySuggestions } from '../../core/canon/cbetaBulei';
import {
  DATABASE_CATALOG_LIST,
  getDatabaseMeta,
  type DatabaseGroupId,
} from '../../core/databases/databaseCatalog';
import {
  normalizeLiteralSearchText,
  type UnifiedDatabaseSearchHit,
} from '../../core/search/searchEngine';
import { useStreamingSearch } from '../../core/search/useStreamingSearch';
import {
  loadMeritsCatalogPatch,
  lookupCatalogMerit,
  type MeritCatalogPatchItem,
} from '../../services/corpus/meritsService';

export interface CbetaSearchResultsViewProps {
  query: string;
  allEntries: DharaniEntry[];
  canonCatalog: CanonCatalogItem[];
  isLoadingCanonCatalog?: boolean;
  isLoadingCorpusCatalog?: boolean;
  onQueryChange: (nextQuery: string) => void;
  onCloseSearchView: () => void;
  onOpenEntry: (
    entry: DharaniEntry,
    opts?: { openOriginalTab?: boolean; verseArrayIndex?: number }
  ) => void;
  onOpenCanonItem: (
    item: CanonCatalogItem,
    embeddedMantra?: UnifiedDatabaseSearchHit['embeddedMantra']
  ) => void;
  onAskAi: (query: string) => void;
}

const PAGE_SIZE = 30;

const CbetaSearchSkeletonList: React.FC<{ count?: number }> = React.memo(({ count = 5 }) => (
  <div className="cbeta-results-list cbeta-search-skel-list" aria-busy="true" aria-label="正在流式检索全库结果">
    {Array.from({ length: count }).map((_, idx) => (
      <div key={idx} className="cbeta-result-item google-result-card cbeta-search-skel-card">
        <div className="cbeta-skel-row-meta">
          <span className="th-skel-shimmer cbeta-skel-pill" />
          <span className="th-skel-shimmer cbeta-skel-code" />
        </div>
        <div className="th-skel-shimmer cbeta-skel-title" />
        <div className="th-skel-shimmer cbeta-skel-snippet" />
        <div className="th-skel-shimmer cbeta-skel-snippet short" />
      </div>
    ))}
  </div>
));

function highlightQueryMatches(
  text: string,
  query: string,
  extraHighlightTerms?: string[]
): React.ReactNode {
  const q = query.trim();
  if (!q || !text) return text;

  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const directRe = new RegExp(`(${escaped})`, 'gi');
  if (directRe.test(text)) {
    const parts = text.split(directRe);
    return parts.map((part, idx) =>
      part.toLowerCase() === q.toLowerCase() ? (
        <mark key={idx} className="cbeta-hit-mark">
          {part}
        </mark>
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      )
    );
  }

  // Next, try clean phrase highlighting for expanded canonical terms (e.g. 楞严咒 -> 首楞嚴 / 大白傘蓋 / Sitātapatrā)
  if (extraHighlightTerms && extraHighlightTerms.length > 0) {
    const normText = normalizeLiteralSearchText(text);
    const matchedPhrases: string[] = [];
    for (const term of extraHighlightTerms) {
      const t = term.trim();
      if (t.length < 2) continue;
      const tEsc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(tEsc, 'i').test(text)) {
        matchedPhrases.push(t);
      } else if (normText.includes(normalizeLiteralSearchText(t))) {
        // Traditional/Simplified variant match in text: find exact contiguous span via folded chars
        const foldedTerm = normalizeLiteralSearchText(t);
        const chars = Array.from(text);
        const foldedChars = chars.map((ch) => normalizeLiteralSearchText(ch));
        const termLen = Array.from(foldedTerm).length;
        if (termLen >= 2) {
          for (let i = 0; i + termLen <= foldedChars.length; i++) {
            if (foldedChars.slice(i, i + termLen).join('') === foldedTerm) {
              matchedPhrases.push(chars.slice(i, i + termLen).join(''));
              break;
            }
          }
        }
      }
    }
    if (matchedPhrases.length > 0) {
      matchedPhrases.sort((a, b) => b.length - a.length);
      const uniqueEsc = Array.from(new Set(matchedPhrases)).map((p) =>
        p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      );
      const phraseRe = new RegExp(`(${uniqueEsc.join('|')})`, 'gi');
      const parts = text.split(phraseRe);
      if (parts.length > 1) {
        const lowerSet = new Set(matchedPhrases.map((p) => p.toLowerCase()));
        return parts.map((part, idx) =>
          lowerSet.has(part.toLowerCase()) ? (
            <mark key={idx} className="cbeta-hit-mark">
              {part}
            </mark>
          ) : (
            <React.Fragment key={idx}>{part}</React.Fragment>
          )
        );
      }
    }
  }

  // Fallback: highlight contiguous normalized token matches (or Han-only character hits;
  // never scatter-highlight isolated Latin letters across unrelated words).
  const normTokens = normalizeLiteralSearchText(q)
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const chars = Array.from(text);
  if (normTokens.length > 0) {
    const foldedChars = chars.map((ch) => normalizeLiteralSearchText(ch));
    const normJoinedParts: string[] = [];
    const normToOrigIdx: number[] = [];
    for (let i = 0; i < foldedChars.length; i++) {
      const f = foldedChars[i];
      for (const fc of Array.from(f)) {
        normJoinedParts.push(fc);
        normToOrigIdx.push(i);
      }
    }
    const normJoined = normJoinedParts.join('');
    const mask = new Uint8Array(chars.length);
    let anyMarked = false;
    for (const tok of normTokens) {
      let from = 0;
      while (from < normJoined.length) {
        const hitAt = normJoined.indexOf(tok, from);
        if (hitAt === -1) break;
        const origStart = normToOrigIdx[hitAt];
        const origEnd = normToOrigIdx[hitAt + tok.length - 1];
        for (let k = origStart; k <= origEnd; k++) mask[k] = 1;
        anyMarked = true;
        from = hitAt + tok.length;
      }
    }
    if (anyMarked) {
      const out: React.ReactNode[] = [];
      let buf = '';
      let inMark = false;
      chars.forEach((ch, idx) => {
        const hit = mask[idx] === 1;
        if (hit !== inMark) {
          if (buf) {
            out.push(
              inMark ? (
                <mark key={`m-${idx}`} className="cbeta-hit-mark">
                  {buf}
                </mark>
              ) : (
                <React.Fragment key={`t-${idx}`}>{buf}</React.Fragment>
              )
            );
            buf = '';
          }
          inMark = hit;
        }
        buf += ch;
      });
      if (buf) {
        out.push(
          inMark ? (
            <mark key="m-end" className="cbeta-hit-mark">
              {buf}
            </mark>
          ) : (
            <React.Fragment key="t-end">{buf}</React.Fragment>
          )
        );
      }
      return out;
    }
  }

  // Final fallback for pure Han multi-character variant matches (never single Latin letters)
  const qHanChars = Array.from(normalizeLiteralSearchText(q)).filter((c) => /\p{Script=Han}/u.test(c));
  if (qHanChars.length === 0) return text;
  const qSet = new Set(qHanChars);
  const out: React.ReactNode[] = [];
  let buf = '';
  let inMark = false;

  chars.forEach((ch, idx) => {
    const folded = normalizeLiteralSearchText(ch);
    const hit = folded.length > 0 && qSet.has(folded);
    if (hit !== inMark) {
      if (buf) {
        out.push(
          inMark ? (
            <mark key={`m-${idx}`} className="cbeta-hit-mark">
              {buf}
            </mark>
          ) : (
            <React.Fragment key={`t-${idx}`}>{buf}</React.Fragment>
          )
        );
        buf = '';
      }
      inMark = hit;
    }
    buf += ch;
  });

  if (buf) {
    out.push(
      inMark ? (
        <mark key="m-end" className="cbeta-hit-mark">
          {buf}
        </mark>
      ) : (
        <React.Fragment key="t-end">{buf}</React.Fragment>
      )
    );
  }
  return out;
}

const SearchResultCard: React.FC<{
  hit: UnifiedDatabaseSearchHit;
  merit: MeritCatalogPatchItem | null | undefined;
  query: string;
  highlightTerms?: string[];
  onFilterDb: (dbId: DatabaseGroupId) => void;
  onOpenHit: (hit: UnifiedDatabaseSearchHit) => void;
}> = React.memo(({ hit, merit, query, highlightTerms, onFilterDb, onOpenHit }) => {
  const highlightedTitle = useMemo(
    () => highlightQueryMatches(hit.titleText, query, highlightTerms),
    [hit.titleText, query, highlightTerms]
  );
  const highlightedMerit = useMemo(
    () => (merit?.s ? highlightQueryMatches(merit.s, query, highlightTerms) : null),
    [merit?.s, query, highlightTerms]
  );
  const highlightedSnippets = useMemo(
    () => hit.snippets.map((snip) => highlightQueryMatches(snip, query, highlightTerms)),
    [hit.snippets, query, highlightTerms]
  );

  return (
    <article className="cbeta-result-item google-result-card">
      <div className="google-result-breadcrumb">
        <button
          type="button"
          className="google-result-db-badge"
          onClick={() => onFilterDb(hit.dbId)}
          title={`仅查看 ${hit.dbLabelZh} 中的结果`}
        >
          {hit.dbLabelZh}
        </button>
        <span className="google-breadcrumb-sep">›</span>
        <span className="google-result-code">{hit.codeId}</span>
        {hit.bylineText && (
          <>
            <span className="google-breadcrumb-sep">·</span>
            <span className="cbeta-result-byline">{hit.bylineText}</span>
          </>
        )}
      </div>

      <div className="cbeta-result-title-line">
        <button
          type="button"
          className="cbeta-result-title-btn google-result-title-btn"
          onClick={() => onOpenHit(hit)}
        >
          {highlightedTitle}
        </button>
        {hit.hitCount > 1 && (
          <span className="cbeta-result-hit-count">命中 {hit.hitCount} 处</span>
        )}
      </div>

      {merit?.s && merit.p !== 'none' && merit.p !== 'rule-non-merit-genre' && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '0.3rem',
            margin: '0.25rem 0 0.35rem',
            fontSize: '0.79rem',
            color: 'var(--text-primary)',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.2rem', fontWeight: 700, color: 'var(--accent-vermilion, #9a4418)' }}>
            <Sparkles size={12} /> 功德利益：
          </span>
          {(merit.t || []).slice(0, 2).map((tg) => (
            <span key={tg} className="canon-merit-tag">{tg}</span>
          ))}
          <span>{highlightedMerit}</span>
        </div>
      )}

      <div className="cbeta-result-snippets">
        {highlightedSnippets.map((renderedSnip, sIdx) => (
          <div key={sIdx} className="cbeta-result-snippet-row">
            <div className="cbeta-snippet-text">{renderedSnip}</div>
            <button
              type="button"
              className="cbeta-open-icon-btn"
              onClick={() => onOpenHit(hit)}
              title="打开并自动定位到该数据库目录"
              aria-label={`打开并定位到 ${hit.titleText}`}
            >
              <ExternalLink size={14} />
            </button>
          </div>
        ))}
      </div>
    </article>
  );
});

const CbetaSearchResultsViewInner: React.FC<CbetaSearchResultsViewProps> = ({
  query,
  allEntries,
  canonCatalog,
  isLoadingCanonCatalog = false,
  isLoadingCorpusCatalog = false,
  onQueryChange,
  onCloseSearchView,
  onOpenEntry,
  onOpenCanonItem,
  onAskAi,
}) => {
  const deferredQuery = useDeferredValue(query);
  const [selectedDbTab, setSelectedDbTab] = useState<DatabaseGroupId | 'all'>('all');
  const [sortOrder, setSortOrder] = useState<'relevance' | 'id'>('relevance');
  const [visibleLimit, setVisibleLimit] = useState<number>(PAGE_SIZE);
  const [showSynonyms, setShowSynonyms] = useState<boolean>(true);
  const [meritsPatch, setMeritsPatch] = useState<Record<string, MeritCatalogPatchItem>>({});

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

  // Reset pagination & filter when query changes
  useEffect(() => {
    setSelectedDbTab('all');
    setVisibleLimit(PAGE_SIZE);
    setShowSynonyms(true);
  }, [query]);

  // Progressive frame-budgeted streaming search across all 32 databases + CBETA catalog + CBETA full-text body
  const {
    baseGrouped,
    sutraBodyHits,
    isStreamingAny,
    progressPercent,
    statusLabelZh,
  } = useStreamingSearch({
    query: deferredQuery,
    allEntries,
    canonCatalog,
    limitPerDb: 250,
    enableSmartTagRecall: false,
    enableCanonBodySearch: true,
    isLoadingCanonCatalog,
    isLoadingCorpusCatalog,
  });

  // Merge streaming CBETA full-text body hits cleanly into the `cbeta_canon` database bucket
  const mergedResult = useMemo(() => {
    if (sutraBodyHits.length === 0) return baseGrouped;

    const byDatabase = new Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>(baseGrouped.byDatabase);
    const baseCountByDb = new Map<DatabaseGroupId, number>(
      baseGrouped.databaseCounts.map((c) => [c.dbId, c.count])
    );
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

    cbetaMerged.sort((a, b) => b.score - a.score || a.codeId.localeCompare(b.codeId));
    byDatabase.set('cbeta_canon', cbetaMerged);

    const baseCbetaCount = baseCountByDb.get('cbeta_canon') ?? existingCbeta.length;
    const effectiveCbetaCount = Math.max(cbetaMerged.length, baseCbetaCount + newlyAddedCbetaBodyHits);

    const databaseCounts: typeof baseGrouped.databaseCounts = [];
    const allHits: UnifiedDatabaseSearchHit[] = [];
    for (const dbMeta of DATABASE_CATALOG_LIST) {
      const list = byDatabase.get(dbMeta.id);
      if (!list || list.length === 0) continue;
      databaseCounts.push({
        dbId: dbMeta.id,
        labelZh: dbMeta.labelZh,
        shortLabelZh: dbMeta.shortLabelZh,
        count:
          dbMeta.id === 'cbeta_canon'
            ? effectiveCbetaCount
            : (baseCountByDb.get(dbMeta.id) ?? list.length),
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
  }, [baseGrouped, sutraBodyHits]);

  const synonyms = useMemo(() => getRelatedQuerySuggestions(query), [query]);

  const activeHits = useMemo(() => {
    const raw =
      selectedDbTab === 'all'
        ? mergedResult.allHits
        : mergedResult.byDatabase.get(selectedDbTab) || [];
    if (sortOrder === 'id') {
      return [...raw].sort((a, b) => a.codeId.localeCompare(b.codeId));
    }
    return raw;
  }, [mergedResult, selectedDbTab, sortOrder]);

  const displayedHits = useMemo(
    () => activeHits.slice(0, visibleLimit),
    [activeHits, visibleLimit]
  );

  const openHit = useCallback(
    (hit: UnifiedDatabaseSearchHit) => {
      if (hit.kind === 'canon-scripture' && hit.canonItem) {
        onOpenCanonItem(hit.canonItem, hit.embeddedMantra);
        return;
      }
      if (hit.entry) {
        onOpenEntry(hit.entry, {
          openOriginalTab: false,
          verseArrayIndex: hit.matchedVerseIndex,
        });
      }
    },
    [onOpenCanonItem, onOpenEntry]
  );

  const handleFilterDb = useCallback((dbId: DatabaseGroupId) => {
    setSelectedDbTab(dbId);
    setVisibleLimit(PAGE_SIZE);
  }, []);

  return (
    <div className="cbeta-search-page google-search-page" aria-label="全库按数据库分组搜索结果">
      {/* Top sleek streaming progress line */}
      {isStreamingAny && (
        <div
          className="cbeta-search-stream-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPercent}
          aria-label={statusLabelZh}
        >
          <div
            className="cbeta-search-stream-bar-fill"
            style={{ width: `${Math.max(10, progressPercent)}%` }}
          />
        </div>
      )}

      {/* Top Google-Style Database Tabs Bar */}
      <div className="cbeta-search-tabs-row">
        <div className="cbeta-search-tabs" role="tablist" aria-label="按数据库切换搜索结果">
          <button
            type="button"
            role="tab"
            aria-selected={selectedDbTab === 'all'}
            className={`cbeta-search-tab ${selectedDbTab === 'all' ? 'active' : ''}`}
            onClick={() => {
              setSelectedDbTab('all');
              setVisibleLimit(PAGE_SIZE);
            }}
          >
            <span>全部数据库</span>
            <span className="cbeta-tab-count">{mergedResult.totalCount}</span>
          </button>

          {mergedResult.databaseCounts.map((db) => (
            <button
              key={db.dbId}
              id={`search-db-tab-${db.dbId}`}
              type="button"
              role="tab"
              aria-selected={selectedDbTab === db.dbId}
              className={`cbeta-search-tab ${selectedDbTab === db.dbId ? 'active' : ''}`}
              onClick={() => {
                setSelectedDbTab(db.dbId);
                setVisibleLimit(PAGE_SIZE);
              }}
            >
              <span>{db.shortLabelZh}</span>
              <span className="cbeta-tab-count">{db.count}</span>
            </button>
          ))}
        </div>

        <div className="cbeta-search-actions">
          <button
            type="button"
            className="btn-scholarly"
            onClick={() => onAskAi(query)}
          >
            <Sparkles size={14} color="var(--accent-vermilion)" />
            <span>AI 解读</span>
          </button>

          <button
            type="button"
            className="btn-scholarly"
            onClick={onCloseSearchView}
          >
            <ArrowLeft size={14} />
            <span>返回阅读器</span>
          </button>
        </div>
      </div>

      {/* Synonym Suggestions Bar */}
      {showSynonyms && synonyms.length > 0 && (
        <div className="cbeta-synonym-bar">
          <div className="cbeta-synonym-list">
            <span className="cbeta-synonym-label">相关搜索建议：</span>
            {synonyms.map((term, i) => (
              <React.Fragment key={term}>
                <button
                  type="button"
                  className="cbeta-synonym-link"
                  onClick={() => onQueryChange(term)}
                >
                  {term}
                </button>
                {i < synonyms.length - 1 && <span className="cbeta-synonym-dot">·</span>}
              </React.Fragment>
            ))}
          </div>
          <button
            type="button"
            className="cbeta-synonym-close"
            onClick={() => setShowSynonyms(false)}
            aria-label="关闭相关搜索建议"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Two-Column Layout: Left Database Filter List + Right Google-Style Results */}
      <div className="cbeta-search-grid">
        <aside className="cbeta-bulei-facet-card" aria-label="按数据库筛选结果">
          <div className="cbeta-bulei-facet-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.38rem' }}>
              <Database size={14} />
              <span>数据库来源</span>
            </span>
            {selectedDbTab !== 'all' && (
              <button
                type="button"
                className="orig-link-btn"
                onClick={() => {
                  setSelectedDbTab('all');
                  setVisibleLimit(PAGE_SIZE);
                }}
              >
                全部
              </button>
            )}
          </div>

          <div className="cbeta-bulei-facet-list">
            <button
              type="button"
              className={`db-facet-item-btn ${selectedDbTab === 'all' ? 'active' : ''}`}
              onClick={() => {
                setSelectedDbTab('all');
                setVisibleLimit(PAGE_SIZE);
              }}
            >
              <span className="db-facet-item-name">全部数据库</span>
              <span className="cbeta-bulei-count">({mergedResult.totalCount})</span>
            </button>

            {mergedResult.databaseCounts.length === 0 ? (
              <div style={{ padding: '0.75rem', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                {isStreamingAny ? '正在流式检索数据库…' : '暂无匹配数据库'}
              </div>
            ) : (
              mergedResult.databaseCounts.map((db) => (
                <button
                  key={db.dbId}
                  type="button"
                  className={`db-facet-item-btn ${selectedDbTab === db.dbId ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedDbTab(db.dbId);
                    setVisibleLimit(PAGE_SIZE);
                  }}
                >
                  <span className="db-facet-item-name">{db.labelZh}</span>
                  <span className="cbeta-bulei-count">({db.count})</span>
                </button>
              ))
            )}
          </div>
        </aside>

        <section className="cbeta-results-main">
          <div className="cbeta-results-toolbar">
            <div className="cbeta-results-summary">
              <span className="cbeta-blue-square" aria-hidden="true" />
              <span>
                {selectedDbTab === 'all'
                  ? '全库搜索结果'
                  : getDatabaseMeta(selectedDbTab).labelZh}
              </span>
              <span>
                {(() => {
                  const tabTotal =
                    selectedDbTab === 'all'
                      ? mergedResult.totalCount
                      : (mergedResult.databaseCounts.find((d) => d.dbId === selectedDbTab)?.count ??
                        activeHits.length);
                  return tabTotal > activeHits.length ? (
                    <>
                      显示前 <strong>{activeHits.length}</strong> 条（共命中约{' '}
                      <strong>{tabTotal}</strong> 条）
                    </>
                  ) : (
                    <>
                      约 <strong>{activeHits.length}</strong> 条
                    </>
                  );
                })()}
                {mergedResult.mode === 'phonetic'
                  ? '（已自动启用古今异体与近音匹配）'
                  : mergedResult.expandedTerms && mergedResult.expandedTerms.length > 0
                    ? `（已自动关联原典经名：${mergedResult.expandedTerms.slice(0, 4).join(' · ')}）`
                    : ''}
              </span>
              {isStreamingAny && (
                <span className="cbeta-stream-status-pill" role="status" aria-live="polite">
                  <Loader2 size={13} className="spin-icon" />
                  <span>{statusLabelZh}</span>
                </span>
              )}
            </div>

            <select
              className="cbeta-sort-select"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as 'relevance' | 'id')}
              aria-label="搜索结果排序"
            >
              <option value="relevance">按相关度排序</option>
              <option value="id">按卷号 / 编号顺序</option>
            </select>
          </div>

          {displayedHits.length === 0 ? (
            isStreamingAny && (selectedDbTab === 'all' || selectedDbTab === 'cbeta_canon') ? (
              <CbetaSearchSkeletonList count={5} />
            ) : (
              <div className="cbeta-empty-box">
                <div>
                  未在当前数据库中找到包含「<strong>{query}</strong>」的内容。
                </div>
                {selectedDbTab !== 'all' && mergedResult.totalCount > 0 && (
                  <div>
                    <button
                      type="button"
                      className="btn-scholarly"
                      onClick={() => setSelectedDbTab('all')}
                    >
                      查看全部数据库结果 ({mergedResult.totalCount})
                    </button>
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="cbeta-results-list">
              {displayedHits.map((hit) => {
                const merit = lookupCatalogMerit(
                  meritsPatch,
                  hit.entry?.id ?? hit.canonItem?.id ?? hit.codeId,
                  hit.entry?.provenance?.cbetaId ?? hit.canonItem?.id
                );
                return (
                  <SearchResultCard
                    key={hit.key}
                    hit={hit}
                    merit={merit}
                    query={deferredQuery}
                    highlightTerms={mergedResult.highlightTerms}
                    onFilterDb={handleFilterDb}
                    onOpenHit={openHit}
                  />
                );
              })}

              {isStreamingAny && (
                <div className="cbeta-search-stream-tail" role="status" aria-live="polite">
                  <Loader2 size={14} className="spin-icon" />
                  <span>{statusLabelZh}</span>
                </div>
              )}

              {activeHits.length > visibleLimit && (
                <div style={{ paddingTop: '0.85rem', display: 'flex', justifyContent: 'center' }}>
                  <button
                    type="button"
                    className="btn-scholarly"
                    onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                  >
                    加载更多结果（已显示 {displayedHits.length} / {activeHits.length}）
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

export const CbetaSearchResultsView: React.FC<CbetaSearchResultsViewProps> = React.memo(
  CbetaSearchResultsViewInner
);
export default CbetaSearchResultsView;
