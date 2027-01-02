/**
 * src/components/catalog/CanonLibrary.tsx
 *
 * 全部藏经全文库：
 * - 支持检索与阅读全部 26 个 CBETA 藏经部类中的所有经典（包含无陀罗尼纯经文与含陀罗尼经典）
 * - 支持繁简异体/同音归一化检索与经文内文语句检索（searchCanonFullText）
 * - 支持在弹窗内直读全文，或一键切入主阅读器（含陀罗尼经典自动呈现「原文+陀罗尼」，无陀罗尼经典呈现纯净原文）
 */
import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Library,
  Search,
  Loader2,
  ExternalLink,
  X,
  AlertTriangle,
  BookOpen,
  Sparkles,
  RotateCcw,
  Copy,
  Check,
  Volume2,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem, CanonTextFile } from '../../core/canon/canonLibraryTypes';
import {
  CBETA_COLLECTION_ZH,
  filterCatalog,
  loadCanonCatalog,
  loadCanonText,
  searchCanonFullText,
  type CanonFullTextHit,
} from '../../services/canon/canonLibraryService';
import {
  MERIT_TAGS,
  formatMeritProvenanceLabel,
  loadMeritsCatalogPatch,
  loadMeritsEntry,
  lookupCatalogMerit,
  lookupFullMerit,
  type MeritCatalogPatchItem,
  type MeritsIndexPayload,
  type ScriptureMeritProfile,
} from '../../services/corpus/meritsService';
import {
  findMeritMatchesInParagraphs,
  type ExtractedMeritSentence,
  type MeritHighlightSpan,
} from '../../core/merits/meritHighlighter';
import { recognizeLiveScriptureMerits } from '../../core/merits/programmaticMeritEngine';
import { normalizeLiteralSearchText } from '../../core/search/searchEngine';
import {
  alignScriptureParagraphs,
  convertTradToSimp,
  getScriptureLanguageMeta,
  getScriptureLanguageMetaOrDefault,
  isStaticDbScriptureLangCode,
  isValidScriptureLangCode,
  mapUtf16SpanAcrossConvertedText,
  type ScriptureLangCode,
} from '../../core/translations/languageCatalog';
import {
  buildDisplayedScriptureCopyText,
  detectDharaniHtmlLang,
  ensureScriptFontLoaded,
  formatDatasetVersionBadge,
  formatDharaniPhoneticLabel,
  formatSanskritIastLabel,
  getAvailableLanguagesForScripture,
  getDharaniPhoneticEntry,
  getDharaniPhoneticSearchText,
  hasRenderableDharaniPhonetics,
  loadScriptureTranslation,
  loadTranslationManifest,
  shouldShowSeparateSanskritIast,
  type ScriptureTranslationFile,
  type ScriptureTranslationLoadResult,
  type TranslationManifest,
} from '../../services/translations/scriptureTranslationService';
import {
  SCRIPTURE_BILINGUAL_KEY,
  SCRIPTURE_LANG_KEY,
  SCRIPTURE_PREFS_CHANGE_EVENT,
  loadScriptureBilingual,
  loadScriptureLang,
  saveScriptureBilingual,
  saveScriptureLang,
  type ScripturePrefsChangeDetail,
} from '../../services/storage/storageService';
import { ScriptureLanguageSwitcher } from '../reader/ScriptureLanguageSwitcher';
import {
  HanRubyParagraphText,
  HanSutraRecitationBar,
  HanSutraRecitationToolbarTrigger,
  useHanSutraRecitation,
} from '../reader/HanSutraRecitationBar';
import {
  countCbetaLacunaStats,
  type LacunaDisplayMode,
} from '../../core/chinese/cbetaOriginalDisplay';
import {
  OriginalLacunaNoticeBanner,
  renderLacunaDecoratedSegment,
} from '../reader/OriginalLacunaText';

interface CanonLibraryProps {
  allEntries: DharaniEntry[];
  onOpenEntry?: (entry: DharaniEntry) => void;
  /** Opens any CanonCatalogItem (with or without dhāraṇīs) directly inside the main adaptive reader */
  onOpenCanonInReader?: (item: CanonCatalogItem) => void;
  initialTextId?: string | null;
  initialQuery?: string;
}

const PAGE = 120;
import { StreamSentinel } from '../common/StreamSentinel';

const CANON_INITIAL_PARA_LIMIT = 80;
const CANON_STREAM_BATCH = 120;

function truncateCodePoints(str: string, maxCp: number, addEllipsis = true): string {
  const cps = Array.from(str);
  if (cps.length <= maxCp) return str;
  return `${cps.slice(0, maxCp).join('')}${addEllipsis ? '…' : ''}`;
}

export function entriesFromText(all: DharaniEntry[], id: string): DharaniEntry[] {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactRe = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i');
  const upper = id.toUpperCase();
  return all.filter(
    (e) =>
      (e.provenance?.cbetaId || '').toUpperCase() === upper ||
      exactRe.test(e.taishoNo || '')
  );
}

const CanonLibraryInner: React.FC<CanonLibraryProps> = ({
  allEntries,
  onOpenEntry,
  onOpenCanonInReader,
  initialTextId,
  initialQuery,
}) => {
  const [catalog, setCatalog] = useState<CanonCatalogItem[] | null>(null);
  const [meritsPatch, setMeritsPatch] = useState<Record<string, MeritCatalogPatchItem>>({});
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery ?? '');
  const deferredQuery = useDeferredValue(query);
  const [collection, setCollection] = useState('');
  const [dharaniMode, setDharaniMode] = useState<'all' | 'with-dharani' | 'without-dharani'>('all');
  const [meritTagFilter, setMeritTagFilter] = useState<string>('');
  const [onlyWithMerits, setOnlyWithMerits] = useState<boolean>(false);
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<CanonCatalogItem | null>(null);
  const [rawBodyHits, setRawBodyHits] = useState<CanonFullTextHit[]>([]);

  const openEntries = useMemo(
    () => (open ? entriesFromText(allEntries, open.id) : []),
    [allEntries, open]
  );

  useEffect(() => {
    if (initialQuery !== undefined) {
      setQuery(initialQuery);
    }
  }, [initialQuery]);

  useEffect(() => {
    let cancelled = false;
    loadCanonCatalog()
      .then((c) => {
        if (cancelled) return;
        setCatalog(c);
        if (initialTextId) setOpen(c.find((x) => x.id === initialTextId) ?? null);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e?.message || e));
      });
    loadMeritsCatalogPatch()
      .then((p) => {
        if (!cancelled) setMeritsPatch(p);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initialTextId]);

  const collections = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of catalog ?? []) m.set(c.collection, (m.get(c.collection) ?? 0) + 1);
    return [...m.entries()];
  }, [catalog]);

  const [taishoIndexVersion, setTaishoIndexVersion] = useState<number>(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let alive = true;
    let unsub: (() => void) | null = null;
    void import('../../core/search/searchEngine')
      .then((m) => {
        if (!alive) return;
        setTaishoIndexVersion(m.getTaishoSearchIndexVersion());
        unsub = m.subscribeTaishoSearchIndex(() => {
          if (alive) setTaishoIndexVersion(m.getTaishoSearchIndexVersion());
        });
        if (deferredQuery.trim().length >= 2 && !m.hasLoadedTaishoSearchIndex()) {
          void import('../../services/corpus/cloudCorpusService')
            .then((c) => c.loadTaishoIndexShard())
            .catch(() => []);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (unsub) unsub();
    };
  }, [deferredQuery]);

  const results = useMemo(() => {
    void taishoIndexVersion;
    if (!catalog) return [];
    const base = filterCatalog(catalog, deferredQuery, { collection, dharaniMode });
    const qTrim = deferredQuery.trim().toLowerCase();

    // Also include sutras whose extracted merit summary or tags match the query
    let merged = base;
    if (qTrim.length >= 2 && Object.keys(meritsPatch).length > 0) {
      const existing = new Set(base.map((c) => c.id));
      const meritMatches: CanonCatalogItem[] = [];
      for (const c of catalog) {
        if (existing.has(c.id)) continue;
        if (collection && c.collection !== collection) continue;
        if (dharaniMode === 'with-dharani' && c.dharani <= 0) continue;
        if (dharaniMode === 'without-dharani' && c.dharani > 0) continue;
        const m = lookupCatalogMerit(meritsPatch, c.id);
        if (!m) continue;
        if (m.s.toLowerCase().includes(qTrim) || m.t.some((tg) => tg.toLowerCase().includes(qTrim))) {
          meritMatches.push(c);
        }
      }
      if (meritMatches.length > 0) {
        merged = [...base, ...meritMatches];
      }
    }

    if (!meritTagFilter && !onlyWithMerits) return merged;
    return merged.filter((c) => {
      const m = lookupCatalogMerit(meritsPatch, c.id);
      if (onlyWithMerits && (!m || !m.s)) return false;
      if (meritTagFilter && (!m || !m.t.includes(meritTagFilter))) return false;
      return true;
    });
  }, [
    catalog,
    deferredQuery,
    collection,
    dharaniMode,
    meritsPatch,
    meritTagFilter,
    onlyWithMerits,
    taishoIndexVersion,
  ]);

  useEffect(() => setLimit(PAGE), [deferredQuery, collection, dharaniMode, meritTagFilter, onlyWithMerits]);

  // Debounced body-text search decoupled from merit/collection filters; clears stale hits immediately on query change
  useEffect(() => {
    const trimmed = query.trim();
    setRawBodyHits([]);
    if (!catalog || trimmed.length < 2) {
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      searchCanonFullText(trimmed, catalog, 24)
        .then((hits) => {
          if (alive) setRawBodyHits(hits);
        })
        .catch(() => {
          if (alive) setRawBodyHits([]);
        });
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [catalog, query, taishoIndexVersion]);

  const bodyHits = useMemo(() => {
    if (rawBodyHits.length === 0) return [];
    const topResultIds = new Set(results.slice(0, 30).map((r) => r.id));
    return rawBodyHits
      .filter((h) => {
        if (collection && h.item.collection !== collection) return false;
        if (dharaniMode === 'with-dharani' && h.item.dharani <= 0) return false;
        if (dharaniMode === 'without-dharani' && h.item.dharani > 0) return false;
        if (onlyWithMerits || meritTagFilter) {
          const m = lookupCatalogMerit(meritsPatch, h.item.id);
          if (onlyWithMerits && (!m || !m.s)) return false;
          if (meritTagFilter && (!m || !m.t.includes(meritTagFilter))) return false;
        }
        return !topResultIds.has(h.item.id);
      })
      .slice(0, 12);
  }, [rawBodyHits, collection, dharaniMode, onlyWithMerits, meritTagFilter, meritsPatch, results]);

  const totals = useMemo(() => {
    const total = catalog?.length ?? 0;
    const withDh = catalog?.filter((c) => c.dharani > 0).length ?? 0;
    let withMerits = 0;
    if (catalog && Object.keys(meritsPatch).length > 0) {
      for (const c of catalog) {
        if (lookupCatalogMerit(meritsPatch, c.id)?.s) withMerits++;
      }
    }
    return {
      texts: total,
      withDharani: withDh,
      withoutDharani: total - withDh,
      dharani: catalog?.reduce((s, c) => s + c.dharani, 0) ?? 0,
      withMerits,
    };
  }, [catalog, meritsPatch]);

  return (
    <div className="canon-library">
      <div className="canon-library-head">
        <h2>
          <Library size={20} /> 全部藏经全文检索与阅藏库
        </h2>
        <p className="canon-library-sub">
          收录 CBETA 全部藏经 <strong>{totals.texts.toLocaleString()}</strong> 部完整原文（支持繁简异体与功德关键词搜索）：其中{' '}
          <strong>{totals.withoutDharani.toLocaleString()}</strong> 部为无陀罗尼纯经论原文，
          <strong>{totals.withDharani.toLocaleString()}</strong> 部含陀罗尼（共{' '}
          {totals.dharani.toLocaleString()} 段）
          {totals.withMerits > 0 ? (
            <>
              ，已智能提取 <strong>{totals.withMerits.toLocaleString()}</strong> 部经典功德利益并独立列示。
            </>
          ) : (
            '。'
          )}
        </p>

        <div className="canon-library-controls" style={{ flexWrap: 'wrap', gap: '0.55rem' }}>
          <label className="canon-search">
            <Search size={16} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜经名（如金刚经）、经号（T0967）、译者、功德功效（如延寿、灭罪、治病、超度）…"
            />
          </label>

          <select value={collection} onChange={(e) => setCollection(e.target.value)}>
            <option value="">全部 {collections.length || Object.keys(CBETA_COLLECTION_ZH).length} 部类藏经</option>
            {collections.map(([c, n]) => (
              <option key={c} value={c}>
                {c} {CBETA_COLLECTION_ZH[c] ?? ''}（{n}）
              </option>
            ))}
          </select>

          <div style={{ display: 'inline-flex', gap: '0.35rem', flexWrap: 'wrap' }}>
            {(
              [
                { id: 'all', label: '全部经典' },
                { id: 'with-dharani', label: '含陀罗尼经典 (原文+陀罗尼)' },
                { id: 'without-dharani', label: '无陀罗尼纯经文' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`source-chip-btn ${dharaniMode === opt.id ? 'active' : ''}`}
                onClick={() => setDharaniMode(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {totals.withMerits > 0 && (
          <div className="canon-merit-filter-bar" role="region" aria-label="按功德利益筛选">
            <span className="canon-merit-filter-label">
              <Sparkles size={13} /> 按功德筛选：
            </span>
            <button
              type="button"
              className={`source-chip-btn ${!meritTagFilter && !onlyWithMerits ? 'active' : ''}`}
              onClick={() => {
                setMeritTagFilter('');
                setOnlyWithMerits(false);
              }}
            >
              全部
            </button>
            <button
              type="button"
              className={`source-chip-btn ${onlyWithMerits && !meritTagFilter ? 'active' : ''}`}
              onClick={() => {
                setMeritTagFilter('');
                setOnlyWithMerits((v) => !v);
              }}
            >
              仅看有功德记载
            </button>
            {MERIT_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                className={`source-chip-btn ${meritTagFilter === tag ? 'active' : ''}`}
                onClick={() => setMeritTagFilter((cur) => (cur === tag ? '' : tag))}
              >
                {tag}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="canon-error">
          <AlertTriangle size={16} /> 无法加载藏经目录：{error}
        </div>
      )}
      {!catalog && !error && (
        <div className="canon-loading">
          <Loader2 className="spin" size={16} /> 正在加载全部藏经目录…
        </div>
      )}

      {catalog && (
        <>
          <div className="canon-count">
            匹配目录共 <strong>{results.length.toLocaleString()}</strong> 部
            {bodyHits.length > 0 ? ` · 另检出经文内文命中 ${bodyHits.length} 部` : ''}
          </div>

          {bodyHits.length > 0 && (
            <div style={{ marginBottom: '0.85rem' }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--accent-vermilion)', marginBottom: '0.35rem' }}>
                经文内文语句命中：
              </div>
              <ul className="canon-list">
                {bodyHits.map((bh) => {
                  const merit = lookupCatalogMerit(meritsPatch, bh.item.id);
                  return (
                    <li key={`body-${bh.item.id}`} className="canon-list-row">
                      <button type="button" className="canon-item canon-item-with-merits" style={{ flex: 1 }} onClick={() => setOpen(bh.item)}>
                        <span className="canon-item-id">{bh.item.id}</span>
                        <span className="canon-item-title">
                          {bh.item.title}
                          <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 400 }}>
                            内文摘录：{bh.snippet}
                          </span>
                        </span>
                        <span className="canon-item-merit">
                          {merit?.s ? (
                            <>
                              {merit.t.length > 0 && (
                                <span className="canon-merit-tags">
                                  {merit.t.slice(0, 2).map((tg) => (
                                    <span key={tg} className="canon-merit-tag">{tg}</span>
                                  ))}
                                </span>
                              )}
                              <span className="canon-merit-text">{merit.s}</span>
                            </>
                          ) : (
                            <span className="canon-merit-empty">—</span>
                          )}
                        </span>
                        <span className="canon-item-byline">{bh.item.byline}</span>
                        {bh.item.dharani > 0 ? (
                          <span className="canon-item-badge">原文+陀罗尼 {bh.item.dharani}</span>
                        ) : (
                          <span className="badge-pure-sutra">纯经文原文</span>
                        )}
                      </button>
                      {onOpenCanonInReader && (
                        <button
                          type="button"
                          className="btn-scholarly canon-open-reader-btn"
                          onClick={() => onOpenCanonInReader(bh.item)}
                        >
                          <BookOpen size={13} />
                          <span>阅读器打开</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="canon-table-header" aria-hidden="true">
            <span>经号</span>
            <span>经名</span>
            <span>功德利益</span>
            <span>译者</span>
            <span>类型</span>
          </div>

          <ul className="canon-list">
            {results.slice(0, limit).map((c) => {
              const merit = lookupCatalogMerit(meritsPatch, c.id);
              return (
                <li key={c.id} className="canon-list-row">
                  <button type="button" className="canon-item canon-item-with-merits" style={{ flex: 1 }} onClick={() => setOpen(c)}>
                    <span className="canon-item-id">{c.id}</span>
                    <span className="canon-item-title">{c.title}</span>
                    <span className="canon-item-merit" title={merit?.s || ''}>
                      {merit?.s ? (
                        <>
                          {merit.t.length > 0 && (
                            <span className="canon-merit-tags">
                              {merit.t.slice(0, 2).map((tg) => (
                                <span key={tg} className="canon-merit-tag">{tg}</span>
                              ))}
                            </span>
                          )}
                          <span className="canon-merit-text">{merit.s}</span>
                        </>
                      ) : (
                        <span className="canon-merit-empty">—</span>
                      )}
                    </span>
                    <span className="canon-item-byline">{c.byline}</span>
                    {c.dharani > 0 ? (
                      <span className="canon-item-badge">原文+陀罗尼 {c.dharani}</span>
                    ) : (
                      <span className="badge-pure-sutra">纯经文原文</span>
                    )}
                  </button>
                  {onOpenCanonInReader && (
                    <button
                      type="button"
                      className="btn-scholarly canon-open-reader-btn"
                      onClick={() => onOpenCanonInReader(c)}
                      title={
                        c.dharani > 0
                          ? '在主阅读器中同时查看本经完整原文与陀罗尼发音解析'
                          : '在主阅读器中以纯净原文模式阅读本经（无陀罗尼栏目）'
                      }
                    >
                      <BookOpen size={13} />
                      <span>主阅读器查看</span>
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {results.length > limit && (
            <button type="button" className="canon-more" onClick={() => setLimit((l) => l + PAGE)}>
              显示更多（还有 {(results.length - limit).toLocaleString()} 部）
            </button>
          )}
        </>
      )}

      {open && (
        <CanonTextView
          item={open}
          entries={openEntries}
          onOpenEntry={onOpenEntry}
          onOpenCanonInReader={onOpenCanonInReader}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
};

export const CanonLibrary: React.FC<CanonLibraryProps> = React.memo(CanonLibraryInner);

interface MappedCanonMeritSpan extends MeritHighlightSpan {
  canonicalStart?: number;
}

function renderCanonTextWithQueryHighlight(
  text: string,
  query: string,
  lacunaMode: LacunaDisplayMode = 'compact'
): React.ReactNode {
  const q = query.trim();
  const effectiveLacunaMode: LacunaDisplayMode = q.includes('□') ? 'raw' : lacunaMode;
  if (!q) return renderLacunaDecoratedSegment(text, 'cp', effectiveLacunaMode);
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  if (parts.length <= 1) return renderLacunaDecoratedSegment(text, 'cp', effectiveLacunaMode);
  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={idx} className="orig-query-mark">
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>
        {renderLacunaDecoratedSegment(part, `cp-${idx}`, effectiveLacunaMode)}
      </React.Fragment>
    )
  );
}

function renderCanonParaWithMerits(
  paraIdx: number,
  text: string,
  spans: MappedCanonMeritSpan[] | undefined,
  enabled: boolean,
  summaryTooltip?: string,
  focusedTarget?: { paraIndex: number; start?: number; end?: number; canonicalStart?: number } | null,
  lacunaMode: LacunaDisplayMode = 'compact'
): React.ReactNode {
  if (!enabled || !spans || spans.length === 0) {
    return renderLacunaDecoratedSegment(text, `cm-${paraIdx}`, lacunaMode);
  }
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  spans.forEach((sp, idx) => {
    const s = Math.max(cursor, Math.min(text.length, sp.start));
    const e = Math.max(s, Math.min(text.length, sp.end));
    if (s > cursor) {
      nodes.push(
        <React.Fragment key={`t-${idx}`}>
          {renderLacunaDecoratedSegment(text.slice(cursor, s), `cm-${paraIdx}-t-${idx}`, lacunaMode)}
        </React.Fragment>
      );
    }
    if (e > s) {
      const isVerified = sp.kind === 'verified';
      const isFocused = Boolean(
        focusedTarget &&
          focusedTarget.paraIndex === paraIdx &&
          (focusedTarget.start === undefined ||
            (s <= focusedTarget.start + 4 && e >= (focusedTarget.end ?? focusedTarget.start) - 4))
      );
      const dataSpanStart = sp.canonicalStart ?? s;
      const inlineBadgeText = isFocused
        ? '当前定位'
        : sp.targetObjectShortLabelZh && sp.archetypeLabelZh
          ? `${sp.targetObjectShortLabelZh}·${sp.archetypeLabelZh}`
          : sp.targetObjectShortLabelZh || sp.archetypeLabelZh || '功德';
      const titleParts = ['原典核验功德句'];
      if (sp.targetObjectLabelZh) {
        titleParts.push(
          sp.targetNameZh
            ? `对象：${sp.targetObjectLabelZh}（${sp.targetNameZh}）`
            : `对象：${sp.targetObjectLabelZh}`
        );
      }
      if (sp.archetypeLabelZh) titleParts.push(`类型：${sp.archetypeLabelZh}`);
      if (summaryTooltip) titleParts.push(`精要：${summaryTooltip}`);
      nodes.push(
        <mark
          key={`m-${idx}`}
          data-merit-span={`${paraIdx}-${dataSpanStart}`}
          data-merit-object={sp.targetObject}
          className={`orig-merit-mark ${isVerified ? 'is-verified' : ''} ${isFocused ? 'is-focused' : ''}`}
          title={titleParts.join(' · ')}
        >
          {(isVerified || isFocused) && (
            <span className="orig-merit-badge-inline">{inlineBadgeText}</span>
          )}
          {renderLacunaDecoratedSegment(text.slice(s, e), `cm-${paraIdx}-s-${idx}`, lacunaMode)}
        </mark>
      );
    }
    cursor = e;
  });
  if (cursor < text.length) {
    nodes.push(
      <React.Fragment key="t-end">
        {renderLacunaDecoratedSegment(text.slice(cursor), `cm-${paraIdx}-end`, lacunaMode)}
      </React.Fragment>
    );
  }
  return nodes;
}

type CanonTranslationViewState =
  | { status: 'idle' }
  | { status: 'loading'; lang: ScriptureLangCode; scriptureId: string }
  | { status: 'ready'; data: ScriptureTranslationFile }
  | { status: 'unavailable'; reason: string; lang: ScriptureLangCode; scriptureId: string }
  | { status: 'error'; message: string; lang: ScriptureLangCode; scriptureId: string };

function buildInitialCanonTranslationState(
  initialResult: ScriptureTranslationLoadResult | null | undefined,
  lang: ScriptureLangCode,
  scriptureId: string,
  initialManifest?: TranslationManifest | null
): CanonTranslationViewState {
  if (initialResult) {
    if (initialResult.status === 'ready') {
      return { status: 'ready', data: initialResult.data };
    }
    if (initialResult.status === 'unavailable') {
      return { status: 'unavailable', reason: initialResult.reason, lang, scriptureId };
    }
    return { status: 'error', message: initialResult.message, lang, scriptureId };
  }
  if (
    isStaticDbScriptureLangCode(lang) &&
    initialManifest !== undefined &&
    initialManifest !== null &&
    !getAvailableLanguagesForScripture(initialManifest, scriptureId).includes(lang)
  ) {
    return { status: 'unavailable', reason: 'not-in-manifest', lang, scriptureId };
  }
  return { status: 'idle' };
}

export interface CanonTextViewProps {
  item: CanonCatalogItem;
  entries: DharaniEntry[];
  onOpenEntry?: (entry: DharaniEntry) => void;
  onOpenCanonInReader?: (item: CanonCatalogItem) => void;
  onClose: () => void;
  /** Optional preloaded state for deterministic SSR / unit testing */
  initialText?: CanonTextFile | null;
  initialMeritIndex?: MeritsIndexPayload | null;
  initialLanguage?: ScriptureLangCode;
  initialBilingual?: boolean;
  initialManifest?: TranslationManifest | null;
  initialTranslationResult?: ScriptureTranslationLoadResult | null;
}

export const CanonTextView: React.FC<CanonTextViewProps> = ({
  item,
  entries,
  onOpenEntry,
  onOpenCanonInReader,
  onClose,
  initialText,
  initialMeritIndex,
  initialLanguage,
  initialBilingual,
  initialManifest,
  initialTranslationResult,
}) => {
  const [text, setText] = useState<CanonTextFile | null>(() => initialText ?? null);
  const meritIndex = initialMeritIndex ?? null;
  const [loadedMeritState, setLoadedMeritState] = useState<{
    itemId: string;
    profile: ScriptureMeritProfile | null;
  } | null>(null);
  const [highlightedPara, setHighlightedPara] = useState<number | null>(null);
  const [focusedMeritTarget, setFocusedMeritTarget] = useState<{
    paraIndex: number;
    start?: number;
    end?: number;
  } | null>(null);
  const [showMeritMarks, setShowMeritMarks] = useState<boolean>(true);
  const [meritCursor, setMeritCursor] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [inModalQuery, setInModalQuery] = useState('');
  const [paraLimit, setParaLimit] = useState<number>(CANON_INITIAL_PARA_LIMIT);
  const [copied, setCopied] = useState<boolean>(false);
  const [lacunaDisplayMode, setLacunaDisplayMode] = useState<LacunaDisplayMode>('compact');
  const bodyRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const jumpTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
      if (jumpTimerRef.current !== null) {
        window.clearTimeout(jumpTimerRef.current);
        jumpTimerRef.current = null;
      }
    };
  }, []);

  // ── 30-Mode Static Pre-Built Scripture Language State ───────────────────
  const [selectedLang, setSelectedLang] = useState<ScriptureLangCode>(
    () => initialLanguage ?? loadScriptureLang()
  );
  const [bilingual, setBilingual] = useState<boolean>(
    () => initialBilingual ?? loadScriptureBilingual()
  );
  const [manifest, setManifest] = useState<TranslationManifest | null>(
    () => initialManifest ?? null
  );
  const [manifestSettled, setManifestSettled] = useState<boolean>(
    () => initialManifest !== undefined
  );
  const [manifestLoading, setManifestLoading] = useState<boolean>(false);
  const [translationRetryNonce, setTranslationRetryNonce] = useState<number>(0);
  const [translationState, setTranslationState] = useState<CanonTranslationViewState>(() =>
    buildInitialCanonTranslationState(
      initialTranslationResult,
      initialLanguage ?? loadScriptureLang(),
      item.id,
      initialManifest
    )
  );

  const translationReqIdRef = useRef<number>(0);
  const skipFirstTextLoadRef = useRef<boolean>(initialText !== undefined);
  const skipFirstTranslationLoadRef = useRef<boolean>(Boolean(initialTranslationResult));
  const loadedTranslationKeyRef = useRef<string | null>(
    initialTranslationResult?.status === 'ready'
      ? `${initialTranslationResult.data.id}::${initialTranslationResult.data.lang}`
      : null
  );

  // Lazy-load non-Latin Noto script font stylesheet on demand
  useEffect(() => {
    ensureScriptFontLoaded(selectedLang);
  }, [selectedLang]);

  // Keep language & bilingual toggles synced across simultaneous reader/modal views
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePrefsChange = (event: Event) => {
      const detail = (event as CustomEvent<ScripturePrefsChangeDetail>).detail;
      if (detail?.lang && isValidScriptureLangCode(detail.lang)) {
        setSelectedLang(detail.lang);
        setTranslationRetryNonce(0);
      }
      if (typeof detail?.bilingual === 'boolean') {
        setBilingual(detail.bilingual);
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null) {
        setSelectedLang(loadScriptureLang());
        setBilingual(loadScriptureBilingual());
        setTranslationRetryNonce(0);
      } else if (event.key === SCRIPTURE_LANG_KEY) {
        setSelectedLang(loadScriptureLang());
        setTranslationRetryNonce(0);
      } else if (event.key === SCRIPTURE_BILINGUAL_KEY) {
        setBilingual(loadScriptureBilingual());
      }
    };
    window.addEventListener(SCRIPTURE_PREFS_CHANGE_EVENT, handlePrefsChange);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(SCRIPTURE_PREFS_CHANGE_EVENT, handlePrefsChange);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  // Load canonical CBETA text & merits index with unmount/item-change cancellation
  useEffect(() => {
    if (skipFirstTextLoadRef.current) {
      skipFirstTextLoadRef.current = false;
      return;
    }
    let cancelled = false;
    setText(null);
    setError(null);
    setLacunaDisplayMode('compact');
    setInModalQuery('');
    setParaLimit(CANON_INITIAL_PARA_LIMIT);
    setHighlightedPara(null);
    setFocusedMeritTarget(null);
    setMeritCursor(0);
    loadCanonText(item)
      .then((res) => {
        if (!cancelled) setText(res);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e?.message || e));
      });
    if (initialMeritIndex === undefined) {
      const targetItemId = item.id;
      loadMeritsEntry(targetItemId, targetItemId)
        .then((profile) => {
          if (!cancelled) setLoadedMeritState({ itemId: targetItemId, profile });
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [item, initialMeritIndex]);

  const lacunaStats = useMemo(
    () =>
      text
        ? countCbetaLacunaStats(text.paragraphs.map(([, pText]) => ({ text: pText })))
        : { runCount: 0, charCount: 0, maxRunLength: 0 },
    [text]
  );

  // Load static pre-built translation manifest once (unless preloaded)
  useEffect(() => {
    if (initialManifest !== undefined) {
      setManifestSettled(true);
      return;
    }
    let cancelled = false;
    setManifestLoading(true);
    loadTranslationManifest()
      .then((res) => {
        if (!cancelled) setManifest(res);
      })
      .catch(() => {
        if (!cancelled) setManifest(null);
      })
      .finally(() => {
        if (!cancelled) {
          setManifestLoading(false);
          setManifestSettled(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialManifest]);

  const handleSelectLang = (nextLang: ScriptureLangCode) => {
    setSelectedLang(nextLang);
    saveScriptureLang(nextLang);
    setTranslationRetryNonce(0);
  };

  const handleToggleBilingual = (next: boolean) => {
    setBilingual(next);
    saveScriptureBilingual(next);
  };

  const availableLanguages = useMemo(
    () => getAvailableLanguagesForScripture(manifest, item.id),
    [manifest, item.id]
  );

  // Race-safe static pre-built translation loader (ZERO dynamic inference calls)
  useEffect(() => {
    if (skipFirstTranslationLoadRef.current) {
      skipFirstTranslationLoadRef.current = false;
      return;
    }

    const reqId = ++translationReqIdRef.current;
    let cancelled = false;

    if (!isStaticDbScriptureLangCode(selectedLang)) {
      loadedTranslationKeyRef.current = null;
      setTranslationState({ status: 'idle' });
      return;
    }

    if (!manifestSettled && translationRetryNonce === 0) {
      setTranslationState({
        status: 'loading',
        lang: selectedLang,
        scriptureId: item.id,
      });
      return;
    }

    if (
      manifest !== null &&
      translationRetryNonce === 0 &&
      !getAvailableLanguagesForScripture(manifest, item.id).includes(selectedLang)
    ) {
      loadedTranslationKeyRef.current = null;
      setTranslationState({
        status: 'unavailable',
        reason: 'not-in-manifest',
        lang: selectedLang,
        scriptureId: item.id,
      });
      return;
    }

    const targetKey = `${item.id}::${selectedLang}`;
    if (loadedTranslationKeyRef.current === targetKey && translationRetryNonce === 0) {
      return;
    }

    setTranslationState({
      status: 'loading',
      lang: selectedLang,
      scriptureId: item.id,
    });

    loadScriptureTranslation(item.id, selectedLang)
      .then((res) => {
        if (cancelled || reqId !== translationReqIdRef.current) return;
        if (res.status === 'ready') {
          if (res.data.id === item.id && res.data.lang === selectedLang) {
            loadedTranslationKeyRef.current = targetKey;
            setTranslationState({ status: 'ready', data: res.data });
          } else {
            loadedTranslationKeyRef.current = null;
            setTranslationState({
              status: 'error',
              message: '静态译本元数据与当前经卷不匹配',
              lang: selectedLang,
              scriptureId: item.id,
            });
          }
        } else if (res.status === 'unavailable') {
          loadedTranslationKeyRef.current = null;
          setTranslationState({
            status: 'unavailable',
            reason: res.reason,
            lang: selectedLang,
            scriptureId: item.id,
          });
        } else {
          loadedTranslationKeyRef.current = null;
          setTranslationState({
            status: 'error',
            message: res.message,
            lang: selectedLang,
            scriptureId: item.id,
          });
        }
      })
      .catch((err: unknown) => {
        if (cancelled || reqId !== translationReqIdRef.current) return;
        loadedTranslationKeyRef.current = null;
        setTranslationState({
          status: 'error',
          message: err instanceof Error ? err.message : String(err),
          lang: selectedLang,
          scriptureId: item.id,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [item.id, selectedLang, manifest, manifestSettled, translationRetryNonce]);

  const activeLangMeta = useMemo(
    () => getScriptureLanguageMetaOrDefault(selectedLang),
    [selectedLang]
  );

  const activeTranslation = useMemo(() => {
    if (translationState.status !== 'ready') return null;
    if (translationState.data.lang !== selectedLang || translationState.data.id !== item.id) {
      return null;
    }
    return translationState.data;
  }, [translationState, selectedLang, item.id]);

  const isShowingTranslation = Boolean(!activeLangMeta.isInstant && activeTranslation);
  const isShowingSimplified = selectedLang === 'lzh-Hans';

  const alignedParagraphs = useMemo(() => {
    if (!text || !isShowingTranslation || !activeTranslation) return null;
    return alignScriptureParagraphs(text.paragraphs, activeTranslation.paragraphs);
  }, [text, isShowingTranslation, activeTranslation]);

  const simplifiedParagraphs = useMemo(() => {
    if (!text || !isShowingSimplified) return null;
    return text.paragraphs.map(([, t]) => convertTradToSimp(t));
  }, [text, isShowingSimplified]);

  // Precompute canonical dhāraṇī block indices so search filtering never shifts `data-dharani`
  const dharaniIndexByPara = useMemo(() => {
    const map = new Map<number, number>();
    if (!text) return map;
    let dIdx = 0;
    text.paragraphs.forEach(([kind], i) => {
      if (kind === 'd') {
        map.set(i, dIdx++);
      }
    });
    return map;
  }, [text]);

  const staticMeritProfile = useMemo(
    () =>
      meritIndex
        ? lookupFullMerit(meritIndex, item.id, item.id)
        : loadedMeritState?.itemId === item.id
        ? loadedMeritState.profile
        : null,
    [meritIndex, loadedMeritState, item.id]
  );

  const liveMeritRecognition = useMemo(() => {
    if (!text) return null;
    return recognizeLiveScriptureMerits(text.paragraphs, {
      sourceId: item.id,
      title: item.title,
      collection: item.collection,
      dharaniCount: item.dharani,
      sourceLang: 'lzh',
      staticProfile: staticMeritProfile,
    });
  }, [text, item.id, item.title, item.collection, item.dharani, staticMeritProfile]);

  const meritProfile =
    liveMeritRecognition &&
    (liveMeritRecognition.profile.hasMerits ||
      liveMeritRecognition.profile.provenance === 'rule-non-merit-genre')
      ? liveMeritRecognition.profile
      : staticMeritProfile;
  const meritSummaryZh = meritProfile?.shortSummaryZh || meritProfile?.summaryZh || '';

  const meritMatches = useMemo(() => {
    if (!text) return null;
    if (liveMeritRecognition && liveMeritRecognition.matches.sentences.length > 0) {
      return liveMeritRecognition.matches;
    }
    if (!meritProfile?.hasMerits) return null;
    return findMeritMatchesInParagraphs(
      text.paragraphs.map(([kind, t]) => ({ kind, text: t })),
      meritProfile,
      { sourceId: item.id, sourceLang: 'lzh' }
    );
  }, [text, liveMeritRecognition, meritProfile, item.id]);

  const meritSentencesByPara = useMemo(() => {
    const map = new Map<number, ExtractedMeritSentence[]>();
    if (!meritMatches) return map;
    for (const sent of meritMatches.sentences) {
      const arr = map.get(sent.paraIndex);
      if (arr) arr.push(sent);
      else map.set(sent.paraIndex, [sent]);
    }
    return map;
  }, [meritMatches]);

  const primaryVerifiedSent = meritMatches?.sentences[0] ?? null;

  const jumpToDharani = (k: number) => {
    let targetParaIdx = -1;
    if (text) {
      let dIdx = 0;
      for (let i = 0; i < text.paragraphs.length; i++) {
        if (text.paragraphs[i][0] === 'd') {
          if (dIdx === k) {
            targetParaIdx = i;
            break;
          }
          dIdx++;
        }
      }
    }
    if (targetParaIdx >= paraLimit) {
      setParaLimit(targetParaIdx + 80);
    }
    if (jumpTimerRef.current !== null) {
      window.clearTimeout(jumpTimerRef.current);
    }
    jumpTimerRef.current = window.setTimeout(() => {
      jumpTimerRef.current = null;
      bodyRef.current
        ?.querySelector(`[data-dharani="${k}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, targetParaIdx >= paraLimit ? 40 : 0);
  };

  const jumpToPara = (paraIdx: number, start?: number, end?: number) => {
    setInModalQuery('');
    setShowMeritMarks(true);
    setHighlightedPara(paraIdx);
    setFocusedMeritTarget({ paraIndex: paraIdx, start, end });
    if (paraIdx >= paraLimit) {
      setParaLimit(paraIdx + 80);
    }
    if (jumpTimerRef.current !== null) {
      window.clearTimeout(jumpTimerRef.current);
    }
    jumpTimerRef.current = window.setTimeout(() => {
      jumpTimerRef.current = null;
      const spanEl =
        typeof start === 'number'
          ? bodyRef.current?.querySelector(`[data-merit-span="${paraIdx}-${start}"]`)
          : null;
      const paraEl = bodyRef.current?.querySelector(`[data-para-idx="${paraIdx}"]`);
      (spanEl || paraEl)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 40);
  };

  const stepMeritPara = (delta: 1 | -1) => {
    if (!meritMatches || meritMatches.sentences.length === 0) return;
    const len = meritMatches.sentences.length;
    const next = (meritCursor + delta + len) % len;
    const sent = meritMatches.sentences[next];
    setMeritCursor(next);
    jumpToPara(sent.paraIndex, sent.start, sent.end);
  };

  const qRaw = inModalQuery.trim();
  const qLower = qRaw.toLowerCase();
  const qLit = qRaw ? normalizeLiteralSearchText(qRaw) : '';

  const filteredParagraphIndices = useMemo(() => {
    if (!text) return [];
    const indices: number[] = [];
    for (let i = 0; i < text.paragraphs.length; i++) {
      const [, origText] = text.paragraphs[i];
      if (!qLower) {
        indices.push(i);
        continue;
      }
      let hay: string;
      if (alignedParagraphs) {
        const disp = alignedParagraphs[i]?.displayText ?? origText;
        const phText = getDharaniPhoneticSearchText(
          getDharaniPhoneticEntry(activeTranslation?.dharaniPhonetics, i)
        );
        hay = bilingual ? `${disp} ${origText} ${phText}` : `${disp} ${phText}`;
      } else if (simplifiedParagraphs) {
        hay = `${simplifiedParagraphs[i] ?? origText} ${origText}`;
      } else {
        hay = origText;
      }
      if (
        hay.toLowerCase().includes(qLower) ||
        (qLit && normalizeLiteralSearchText(hay).includes(qLit))
      ) {
        indices.push(i);
      }
    }
    return indices;
  }, [text, qLower, qLit, alignedParagraphs, simplifiedParagraphs, bilingual, activeTranslation]);

  const displayedTitle = isShowingTranslation && activeTranslation
    ? activeTranslation.title
    : isShowingSimplified
      ? convertTradToSimp(item.title)
      : item.title;

  const displayedByline = isShowingTranslation && activeTranslation
    ? activeTranslation.byline || item.byline
    : isShowingSimplified
      ? convertTradToSimp(item.byline)
      : item.byline;

  const bodyLangAttr =
    isShowingTranslation && !bilingual
      ? activeLangMeta.htmlLang
      : isShowingSimplified
        ? 'zh-Hans'
        : 'zh-Hant';
  const bodyDirAttr = isShowingTranslation && !bilingual ? activeLangMeta.dir : 'ltr';
  const datasetVersionBadge = formatDatasetVersionBadge(manifest?.version);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleCopyDisplayedText = async () => {
    if (!text) return;
    const copyText = buildDisplayedScriptureCopyText({
      title: isShowingTranslation && activeTranslation ? activeTranslation.title : undefined,
      byline: isShowingTranslation && activeTranslation ? activeTranslation.byline : undefined,
      langCode: selectedLang,
      langLabelZh: activeLangMeta.zhName,
      bilingual,
      isShowingTranslation,
      dharaniPhonetics: isShowingTranslation ? activeTranslation?.dharaniPhonetics : null,
      paragraphs: filteredParagraphIndices.map((idx) => {
        const [rawKind, origText] = text.paragraphs[idx];
        const kind: 'h' | 't' | 'd' = rawKind === 'h' ? 'h' : rawKind === 'd' ? 'd' : 't';
        const displayText = alignedParagraphs
          ? (alignedParagraphs[idx]?.displayText ?? origText)
          : simplifiedParagraphs
            ? (simplifiedParagraphs[idx] ?? origText)
            : origText;
        return { idx, kind, originalText: origText, displayText };
      }),
    });
    let copiedOk = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(copyText);
        copiedOk = true;
      }
    } catch {
      copiedOk = false;
    }
    if (!copiedOk && typeof document !== 'undefined') {
      try {
        const ta = document.createElement('textarea');
        ta.value = copyText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copiedOk = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copiedOk = false;
      }
    }
    if (!copiedOk) return;
    setCopied(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
    }, 1800);
  };

  const renderDharaniPhoneticsBlock = (paraIdx: number): React.ReactNode => {
    const ph = getDharaniPhoneticEntry(activeTranslation?.dharaniPhonetics, paraIdx);
    if (!hasRenderableDharaniPhonetics(ph)) return null;
    const showSeparateIast = shouldShowSeparateSanskritIast(ph);
    const localLabelText = formatDharaniPhoneticLabel(ph, selectedLang);
    const iastLabelText = formatSanskritIastLabel(ph, selectedLang);
    return (
      <div
        className="scripture-dharani-phonetics"
        data-dharani-phonetics={paraIdx}
        dir="ltr"
      >
        {ph.localScript.trim() && (
          <div className="scripture-dharani-phonetic-row">
            <span className="scripture-dharani-phonetic-label" dir="auto">
              {localLabelText}
            </span>
            <span
              className="scripture-dharani-phonetic-val"
              lang={activeLangMeta.htmlLang}
              dir={activeLangMeta.dir}
            >
              {renderCanonTextWithQueryHighlight(ph.localScript, qRaw)}
            </span>
          </div>
        )}
        {showSeparateIast && (
          <div className="scripture-dharani-phonetic-row is-iast">
            <span className="scripture-dharani-phonetic-label" dir="auto">
              {iastLabelText}
            </span>
            <span className="scripture-dharani-phonetic-val" lang="sa-Latn">
              {renderCanonTextWithQueryHighlight(ph.sanskritIast, qRaw)}
            </span>
          </div>
        )}
        {ph.ipa.trim() && (
          <div className="scripture-dharani-phonetic-row is-ipa">
            <span className="scripture-dharani-phonetic-label">IPA</span>
            <span className="scripture-dharani-phonetic-val">
              {renderCanonTextWithQueryHighlight(ph.ipa, qRaw)}
            </span>
          </div>
        )}
      </div>
    );
  };

  const canReciteChinese = Boolean(
    text &&
      text.paragraphs.length > 0 &&
      (!isShowingTranslation || selectedLang === 'zh-modern' || bilingual)
  );

  const reciteParagraphs = useMemo(() => {
    if (!canReciteChinese || !text) return [];
    const useModernZh = isShowingTranslation && selectedLang === 'zh-modern' && !bilingual;
    return filteredParagraphIndices.map((idx) => {
      const [kind, origText] = text.paragraphs[idx];
      return {
        index: idx,
        kind: (kind === 'h' ? 'head' : kind === 'd' ? 'dharani' : 'text') as
          | 'head'
          | 'text'
          | 'dharani',
        text:
          useModernZh && alignedParagraphs?.[idx]?.displayText
            ? alignedParagraphs[idx].displayText
            : origText,
      };
    });
  }, [
    canReciteChinese,
    text,
    isShowingTranslation,
    selectedLang,
    bilingual,
    filteredParagraphIndices,
    alignedParagraphs,
  ]);

  const hanRecite = useHanSutraRecitation({
    scriptureId: `canon:${item.id}`,
    scriptureTitle: item.title,
    paragraphs: reciteParagraphs,
    enabled: canReciteChinese,
    scrollContainerRef: bodyRef,
    paraAttrName: 'data-para-idx',
  });

  const exportBookMeta = useMemo(
    () =>
      canReciteChinese && reciteParagraphs.length > 0
        ? {
            title: item.title,
            subtitle: [item.byline, `CBETA ${item.id}`].filter(Boolean).join(' · '),
            provenanceBadge: item.id,
            paragraphs: reciteParagraphs,
            qrUrl: `https://sarvakosa.com/?sutra=${encodeURIComponent(item.id)}`,
          }
        : undefined,
    [canReciteChinese, item.title, item.byline, item.id, reciteParagraphs]
  );

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      aria-label={`${item.title} 原文全文`}
      onClick={onClose}
    >
      <div className="modal-content canon-text-modal" onClick={(e) => e.stopPropagation()}>
        <div className="canon-text-head">
          <div>
            <h3
              lang={isShowingTranslation ? activeLangMeta.htmlLang : isShowingSimplified ? 'zh-Hans' : 'zh-Hant'}
              dir={isShowingTranslation ? activeLangMeta.dir : 'ltr'}
            >
              {displayedTitle} <small><bdi dir="ltr">({item.id})</bdi></small>
            </h3>
            {isShowingTranslation && activeTranslation && activeTranslation.title !== item.title && (
              <div className="canon-text-orig-title-sub" dir="ltr">
                原题：{item.title}
              </div>
            )}
            <div className="canon-text-byline" dir="ltr">
              <bdi dir={isShowingTranslation ? activeLangMeta.dir : 'ltr'}>{displayedByline}</bdi> ·{' '}
              {CBETA_COLLECTION_ZH[item.collection] ?? item.collection} ·{' '}
              {item.dharani > 0 ? `含陀罗尼 ${item.dharani} 段` : '无陀罗尼纯经文'}
            </div>
          </div>
          <div
            className="canon-text-actions"
            style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', flexWrap: 'wrap' }}
          >
            {onOpenCanonInReader && (
              <button
                type="button"
                className="btn-scholarly primary"
                onClick={() => {
                  onOpenCanonInReader(item);
                  onClose();
                }}
              >
                <BookOpen size={14} />
                <span>
                  {item.dharani > 0 ? '在主阅读器查看原文+陀罗尼' : '在主阅读器展开全文'}
                </span>
              </button>
            )}
            <a
              href={`https://cbetaonline.dila.edu.tw/zh/${item.id}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              CBETA Online <ExternalLink size={14} />
            </a>
            <button type="button" onClick={onClose} aria-label="关闭">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Unified 30-Mode Scripture Language Switcher & Search Toolbar (above merit card & scroll body) */}
        <div className="canon-text-toolbar" dir="ltr">
          <ScriptureLanguageSwitcher
            selectedLang={selectedLang}
            onSelectLang={handleSelectLang}
            bilingual={bilingual}
            onToggleBilingual={handleToggleBilingual}
            scriptureId={item.id}
            availableLanguages={availableLanguages}
            manifestLoading={manifestLoading}
            manifestUnavailable={manifestSettled && !manifestLoading && manifest === null}
            translationLoading={translationState.status === 'loading'}
            isClassicalChineseSource={true}
            align="left"
          />
          {canReciteChinese && (
            <HanSutraRecitationToolbarTrigger
              isPlaying={hanRecite.isPlayingThis}
              isLoading={hanRecite.isPlayingThis && hanRecite.playback.isLoadingClause}
              rubyMode={hanRecite.rubyMode}
              modelCached={hanRecite.modelCached}
              onTogglePlay={hanRecite.togglePlay}
              onCycleRubyMode={hanRecite.cycleRubyMode}
              exportBookMeta={exportBookMeta}
            />
          )}
          <div className="canon-text-search-wrap">
            <Search size={13} className="canon-text-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="canon-text-search-input"
              aria-label="在本经全文中搜索词句"
              value={inModalQuery}
              onChange={(e) => setInModalQuery(e.target.value)}
              placeholder={
                isShowingTranslation
                  ? `在${activeLangMeta.zhName}译文中搜索词句…`
                  : '在本经全文中搜索词句…'
              }
            />
            {inModalQuery && (
              <button
                type="button"
                className="canon-text-search-clear"
                aria-label="清空搜索"
                onClick={() => setInModalQuery('')}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
          {text && (
            <button
              type="button"
              className="btn-scholarly"
              style={{ padding: '0.28rem 0.58rem', fontSize: '0.76rem', flexShrink: 0 }}
              onClick={handleCopyDisplayedText}
            >
              {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          )}
        </div>

        {canReciteChinese && hanRecite.barVisible && (
          <HanSutraRecitationBar
            playback={hanRecite.playback}
            isThisScriptureActive={hanRecite.isThisScriptureActive}
            onTogglePlay={hanRecite.togglePlay}
            onClose={hanRecite.closeBar}
          />
        )}

        {meritProfile?.hasMerits && meritSummaryZh && (
          <div className="canon-modal-merit-card">
            <div className="canon-modal-merit-head">
              <span className="canon-modal-merit-title">
                <Sparkles size={14} /> 本经功德利益
              </span>
              <span className="canon-merit-tags">
                {meritProfile.tags.map((tg) => (
                  <span key={tg} className="canon-merit-tag">
                    {tg}
                  </span>
                ))}
              </span>
              {meritMatches && meritMatches.sentences.length > 0 && (
                <span className="orig-merit-toolbar-group">
                  <button
                    type="button"
                    className="canon-merit-jump-btn"
                    onClick={() => setShowMeritMarks((v) => !v)}
                  >
                    {showMeritMarks ? '已标亮' : '显示'}原文功德句 ({meritMatches.sentences.length}处)
                  </button>
                  <button
                    type="button"
                    className="canon-merit-jump-btn"
                    onClick={() => stepMeritPara(-1)}
                    title="跳至上一处功德原句"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    className="canon-merit-jump-btn"
                    onClick={() => stepMeritPara(1)}
                    title="跳至下一处功德原句"
                  >
                    ›
                  </button>
                </span>
              )}
              <span className="canon-merit-prov">
                {formatMeritProvenanceLabel(meritProfile.provenance)}
              </span>
            </div>
            <div className="canon-modal-merit-summary">{meritSummaryZh}</div>
            {meritProfile.bulletPointsZh.length > 0 && (
              <ul className="canon-modal-merit-bullets">
                {meritProfile.bulletPointsZh.map((bp, i) => (
                  <li key={i}>{bp}</li>
                ))}
              </ul>
            )}
            {meritProfile.practiceConditionZh && (
              <div className="canon-modal-merit-cond">
                <strong>修持条件：</strong>
                {meritProfile.practiceConditionZh}
              </div>
            )}
            {primaryVerifiedSent && (
              <div className="canon-modal-merit-quote">
                <span>
                  原典依据：
                  {primaryVerifiedSent.targetObject && primaryVerifiedSent.targetObjectLabelZh && (
                    <span
                      className="merit-object-badge"
                      data-merit-object={primaryVerifiedSent.targetObject}
                      style={{ marginRight: '0.35rem' }}
                    >
                      {primaryVerifiedSent.targetObjectLabelZh}
                    </span>
                  )}
                  {primaryVerifiedSent.archetype && primaryVerifiedSent.archetypeLabelZh && (
                    <span
                      className="canon-merit-tag"
                      data-merit-archetype={primaryVerifiedSent.archetype}
                      style={{
                        marginRight: '0.35rem',
                        background: 'var(--accent-lapis-soft, rgba(29, 78, 107, 0.09))',
                        color: 'var(--accent-lapis, #1d4e6b)',
                        borderColor: 'var(--accent-lapis-border, rgba(29, 78, 107, 0.26))',
                      }}
                    >
                      {primaryVerifiedSent.archetypeLabelZh}
                    </span>
                  )}
                  「{primaryVerifiedSent.text}」
                </span>
                <button
                  type="button"
                  className="canon-merit-jump-btn"
                  onClick={() => {
                    setMeritCursor(0);
                    jumpToPara(
                      primaryVerifiedSent.paraIndex,
                      primaryVerifiedSent.start,
                      primaryVerifiedSent.end
                    );
                  }}
                >
                  定位原文高亮该句 →
                </button>
              </div>
            )}
            {meritMatches && meritMatches.sentences.length > 0 ? (
              <details className="canon-modal-merit-sentences">
                <summary>
                  查看本经原典功德原句汇总（共 {meritMatches.sentences.length} 句 · 点击任一句直达原文高亮）
                </summary>
                <ol className="merit-quotes-agg-list">
                  {meritMatches.sentences.map((sent, idx) => (
                    <li key={sent.id}>
                      <button
                        type="button"
                        className="merit-quote-agg-item is-verified"
                        onClick={() => {
                          setMeritCursor(idx);
                          jumpToPara(sent.paraIndex, sent.start, sent.end);
                        }}
                      >
                        <div className="merit-quote-agg-meta">
                          <span className="merit-quote-agg-num">#{idx + 1}</span>
                          {sent.targetObject && sent.targetObjectLabelZh ? (
                            <span
                              className="merit-object-badge"
                              data-merit-object={sent.targetObject}
                            >
                              {sent.targetObjectLabelZh}
                            </span>
                          ) : (
                            <span className="merit-quote-agg-badge">原典核验</span>
                          )}
                          {sent.targetNameZh && (
                            <span className="merit-object-name-chip">{sent.targetNameZh}</span>
                          )}
                          {sent.archetype && sent.archetypeLabelZh && (
                            <span
                              className="canon-merit-tag"
                              data-merit-archetype={sent.archetype}
                              style={{
                                background:
                                  'var(--accent-lapis-soft, rgba(29, 78, 107, 0.09))',
                                color: 'var(--accent-lapis, #1d4e6b)',
                                borderColor:
                                  'var(--accent-lapis-border, rgba(29, 78, 107, 0.26))',
                              }}
                            >
                              {sent.archetypeLabelZh}
                            </span>
                          )}
                          <span className="merit-quote-agg-loc">
                            第 {sent.paraIndex + 1} 段
                            {sent.sectionHeading ? ` · ${truncateCodePoints(sent.sectionHeading, 22, false)}` : ''}
                          </span>
                          <span className="merit-quote-agg-jump">定位高亮 →</span>
                        </div>
                        <div className="merit-quote-agg-text">
                          「{truncateCodePoints(sent.text, 220)}」
                        </div>
                      </button>
                    </li>
                  ))}
                </ol>
              </details>
            ) : (
              text &&
              meritMatches && (
                <div
                  className="merit-quotes-agg-empty"
                  role="status"
                  style={{
                    marginTop: '0.45rem',
                    padding: '0.5rem 0.7rem',
                    borderRadius: '6px',
                    background: 'var(--bg-elevated)',
                    border: '1px dashed var(--border-subtle)',
                    lineHeight: 1.55,
                  }}
                >
                  <span>
                    当前原典版本未逐字匹配到经核验的功德利益原句（已停用模糊推断，仅呈现逐字核验原句）。
                  </span>
                </div>
              )
            )}
          </div>
        )}

        {(entries.length > 0 || (text && text.dharani.length > 0)) && (
          <div className="canon-dharani-index">
            {entries.length > 0 && (
              <div className="canon-entries">
                本经陀罗尼多体精校：
                {entries.map((e) => (
                  <button key={e.id} type="button" onClick={() => onOpenEntry?.(e)}>
                    {e.titleZh}
                  </button>
                ))}
              </div>
            )}
            {text && text.dharani.length > 0 && (
              <div className="canon-dharani-jumps">
                定位原文咒段：
                {text.dharani.map((d, k) => (
                  <button key={k} type="button" onClick={() => jumpToDharani(k)}>
                    {d.title || `第 ${k + 1} 段`}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="canon-text-body" ref={bodyRef}>
          {/* Static Translation Banners (always dir="ltr") */}
          {translationState.status === 'loading' && (
            <div className="scripture-translation-loading" role="status" dir="ltr">
              <Loader2 size={14} className="spin-icon" aria-hidden="true" />
              <span>
                正在加载静态学术译本（{activeLangMeta.zhName} · {activeLangMeta.nativeName}）…
              </span>
            </div>
          )}

          {translationState.status === 'unavailable' && !activeLangMeta.isInstant && (
            <div className="scripture-translation-unavailable" role="status" dir="ltr">
              <div className="scripture-translation-unavailable-text">
                <strong>
                  暂未收录「{activeLangMeta.zhName}（{activeLangMeta.nativeName}）」静态译本：
                </strong>
                《{item.title}》（<code>{item.id}</code>）尚未纳入该语种的离线静态学术译本库，下方仍为您提供原典原文阅读。
                {availableLanguages.length > 0 && (
                  <div className="scripture-translation-quick-langs">
                    <span>本经已收录译本：</span>
                    {availableLanguages.slice(0, 5).map((code) => {
                      const m = getScriptureLanguageMeta(code);
                      if (!m) return null;
                      return (
                        <button
                          key={code}
                          type="button"
                          className="scripture-translation-quick-chip"
                          onClick={() => handleSelectLang(m.code)}
                        >
                          {m.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="scripture-translation-unavailable-actions">
                <button
                  type="button"
                  className="scripture-translation-reset-btn"
                  onClick={() => handleSelectLang('original')}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>返回原典原文</span>
                </button>
              </div>
            </div>
          )}

          {translationState.status === 'error' && !activeLangMeta.isInstant && (
            <div className="scripture-translation-unavailable is-error" role="status" dir="ltr">
              <div className="scripture-translation-unavailable-text">
                <strong>加载「{activeLangMeta.zhName}」静态译本失败：</strong>
                {translationState.message}。下方仍为您提供原典原文阅读。
              </div>
              <div className="scripture-translation-unavailable-actions">
                <button
                  type="button"
                  className="btn-scholarly"
                  onClick={() => setTranslationRetryNonce((n) => n + 1)}
                >
                  重试
                </button>
                <button
                  type="button"
                  className="scripture-translation-reset-btn"
                  onClick={() => handleSelectLang('original')}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>返回原典原文</span>
                </button>
              </div>
            </div>
          )}

          {isShowingTranslation && activeTranslation && (
            <div className="scripture-translation-provenance" role="note" dir="ltr">
              <div className="scripture-translation-prov-main">
                <span className="scripture-translation-prov-chip">
                  {activeLangMeta.zhName} · {activeLangMeta.nativeName}
                </span>
                <span>静态学术译本库</span>
                {datasetVersionBadge && manifest?.version && (
                  <span
                    className="scripture-translation-version-badge"
                    data-dataset-version={manifest.version.trim()}
                  >
                    {datasetVersionBadge}
                  </span>
                )}
                <span>模型：{activeTranslation.model}</span>
                <span>标准：{activeTranslation.standard}</span>
                {typeof activeTranslation.qaScore === 'number' && (
                  <span className="scripture-translation-qa-badge">
                    QA {activeTranslation.qaScore}/100
                  </span>
                )}
              </div>
              <span className="scripture-translation-prov-note">
                段落 1:1 对齐 · 陀罗尼咒语五不翻原典保留
              </span>
            </div>
          )}

          {error && (
            <div className="canon-error" dir="ltr">
              <AlertTriangle size={16} /> 无法加载原文：{error}
            </div>
          )}
          {!text && !error && (
            <div className="canon-loading" dir="ltr">
              <Loader2 className="spin" size={16} /> 正在加载原文…
            </div>
          )}

          {text && (
            <div
              className={isShowingTranslation ? 'scripture-translated-body' : undefined}
              lang={bodyLangAttr}
              dir={bodyDirAttr}
              data-scripture-lang={
                isShowingTranslation
                  ? selectedLang
                  : isShowingSimplified
                    ? 'lzh-Hans'
                    : 'original'
              }
            >
              {lacunaStats.charCount > 0 && (!isShowingTranslation || bilingual) && (
                <OriginalLacunaNoticeBanner
                  stats={lacunaStats}
                  mode={lacunaDisplayMode}
                  onToggleMode={() =>
                    setLacunaDisplayMode((m) => (m === 'compact' ? 'raw' : 'compact'))
                  }
                />
              )}

              {filteredParagraphIndices.length === 0 ? (
                <div className="meta-box" dir="ltr">
                  未在当前{isShowingTranslation ? '译文' : '原文'}中找到匹配「{qRaw}」的段落。
                </div>
              ) : (
                <>
                  {filteredParagraphIndices.slice(0, paraLimit).map((i) => {
                  const [kind, origText] = text.paragraphs[i];
                  const hlClass = highlightedPara === i ? ' orig-merit-para-focus' : '';
                  const mSpans = meritMatches?.spansByPara.get(i);
                  const aligned = alignedParagraphs ? alignedParagraphs[i] : null;
                  const simpText = simplifiedParagraphs ? simplifiedParagraphs[i] : null;
                  const dharaniIdx = dharaniIndexByPara.get(i);

                  // ── Mode C & D: Active Static Translation (Bilingual OR Pure) ──
                  if (isShowingTranslation && aligned) {
                    // Hard Invariant: verbatim `kind === 'd'` dhāraṇī preservation
                    if (kind === 'd') {
                      return (
                        <React.Fragment key={i}>
                          <p
                            data-para-idx={i}
                            data-dharani={dharaniIdx}
                            className={`canon-dharani${hlClass}`}
                            lang={detectDharaniHtmlLang(aligned.displayText, 'zh-Hant')}
                            dir="ltr"
                          >
                            <span className="scripture-dharani-tag">陀罗尼原文 · 五不翻保留</span>
                            {renderCanonTextWithQueryHighlight(
                              aligned.displayText,
                              qRaw,
                              lacunaDisplayMode
                            )}
                          </p>
                          {renderDharaniPhoneticsBlock(i)}
                        </React.Fragment>
                      );
                    }

                    if (kind === 'h') {
                      if (bilingual) {
                        return (
                          <div
                            key={i}
                            data-para-idx={i}
                            className={`scripture-bilingual-pair is-head${hlClass}`}
                            dir="ltr"
                          >
                            <div className="scripture-bilingual-col is-orig" lang="zh-Hant" dir="ltr">
                              <h4>
                                {renderCanonTextWithQueryHighlight(origText, qRaw, lacunaDisplayMode)}
                              </h4>
                            </div>
                            <div
                              className="scripture-bilingual-col is-trans"
                              lang={activeLangMeta.htmlLang}
                              dir={activeLangMeta.dir}
                            >
                              <h4>{renderCanonTextWithQueryHighlight(aligned.displayText, qRaw)}</h4>
                            </div>
                          </div>
                        );
                      }
                      return (
                        <h4 key={i} data-para-idx={i} className={hlClass || undefined}>
                          {renderCanonTextWithQueryHighlight(aligned.displayText, qRaw)}
                        </h4>
                      );
                    }

                    const hasMeritCard = Boolean(
                      showMeritMarks && mSpans && mSpans.length > 0 && !qLower
                    );
                    const phoneticsBlock = renderDharaniPhoneticsBlock(i);

                    // Bilingual Parallel Mode: exact M2 highlights on Original col, clean translation on right
                    if (bilingual) {
                      return (
                        <React.Fragment key={i}>
                          <div
                            data-para-idx={i}
                            data-has-merit={hasMeritCard ? 'true' : undefined}
                            className={[
                              'scripture-bilingual-pair',
                              hasMeritCard ? 'canon-para-merit-card' : '',
                              highlightedPara === i ? 'orig-merit-para-focus' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            dir="ltr"
                          >
                            <div className="scripture-bilingual-col is-orig" lang="zh-Hant" dir="ltr">
                              <p>
                                {qRaw
                                  ? renderCanonTextWithQueryHighlight(
                                      origText,
                                      qRaw,
                                      lacunaDisplayMode
                                    )
                                  : renderCanonParaWithMerits(
                                      i,
                                      origText,
                                      mSpans,
                                      showMeritMarks,
                                      meritSummaryZh,
                                      focusedMeritTarget,
                                      lacunaDisplayMode
                                    )}
                              </p>
                            </div>
                            <div
                              className="scripture-bilingual-col is-trans"
                              lang={activeLangMeta.htmlLang}
                              dir={activeLangMeta.dir}
                            >
                              <p>{renderCanonTextWithQueryHighlight(aligned.displayText, qRaw)}</p>
                            </div>
                          </div>
                          {phoneticsBlock}
                        </React.Fragment>
                      );
                    }

                    // Pure Translation Mode: ZERO char-offset slicing on translated text!
                    const paraMeritSents = meritSentencesByPara.get(i) ?? [];
                    const distinctArchetypes = Array.from(
                      new Set(
                        (mSpans ?? [])
                          .map((s) => s.archetypeLabelZh)
                          .filter((lbl): lbl is string => Boolean(lbl))
                      )
                    );
                    const origQuotesTooltip =
                      paraMeritSents.map((s) => `「${s.text}」`).join(' · ') || meritSummaryZh;

                    if (hasMeritCard) {
                      return (
                        <React.Fragment key={i}>
                          <div
                            data-para-idx={i}
                            data-has-merit="true"
                            className={`canon-para-merit-card${hlClass}`}
                          >
                            <div
                              className="scripture-merit-para-pill"
                              dir="ltr"
                              title={origQuotesTooltip ? `原典核验依据：${origQuotesTooltip}` : undefined}
                            >
                              <Sparkles size={11} aria-hidden="true" />
                              <span>
                                {highlightedPara === i ? '当前定位 · 原典功德句对应段' : '原典功德句对应段'}
                              </span>
                              {distinctArchetypes.map((label) => (
                                <span key={label} className="scripture-merit-archetype-chip">
                                  {label}
                                </span>
                              ))}
                              <button
                                type="button"
                                className="scripture-merit-bilingual-btn"
                                onClick={() => handleToggleBilingual(true)}
                              >
                                对照原文高亮
                              </button>
                            </div>
                            <p>{renderCanonTextWithQueryHighlight(aligned.displayText, qRaw)}</p>
                          </div>
                          {phoneticsBlock}
                        </React.Fragment>
                      );
                    }

                    return (
                      <React.Fragment key={i}>
                        <p data-para-idx={i} className={hlClass || undefined}>
                          {renderCanonTextWithQueryHighlight(aligned.displayText, qRaw)}
                        </p>
                        {phoneticsBlock}
                      </React.Fragment>
                    );
                  }

                  // ── Mode A (`original`) & Mode B (`lzh-Hans`) ──────────────
                  const displayText = simpText !== null ? simpText : origText;
                  const isReciteActive = hanRecite.activeParaIndex === i;
                  const reciteCls = isReciteActive ? ' han-recite-para-active' : '';
                  const combinedCls = `${hlClass}${reciteCls}`.trim() || undefined;
                  const useRuby = canReciteChinese && hanRecite.rubyMode !== 'off' && !qRaw;
                  const paraPlayTrigger =
                    canReciteChinese && hanRecite.barVisible ? (
                      <button
                        type="button"
                        className={`han-para-play-btn ${isReciteActive ? 'is-active' : ''}`}
                        onClick={() => void hanRecite.startReciting(i)}
                        title="从此段开始正音朗读"
                        aria-label={`从第 ${i + 1} 段开始正音朗读`}
                      >
                        <Volume2 size={11} aria-hidden="true" />
                      </button>
                    ) : null;

                  if (kind === 'h') {
                    return (
                      <h4 key={i} data-para-idx={i} className={combinedCls}>
                        {paraPlayTrigger}
                        {useRuby && hanRecite.rubyMode !== 'off' ? (
                          <HanRubyParagraphText
                            text={displayText}
                            mode={hanRecite.rubyMode}
                            unihanReady={hanRecite.unihanReady}
                            lacunaDisplayMode={lacunaDisplayMode}
                          />
                        ) : (
                          renderCanonTextWithQueryHighlight(displayText, qRaw, lacunaDisplayMode)
                        )}
                      </h4>
                    );
                  }
                  if (kind === 'd') {
                    return (
                      <p
                        key={i}
                        data-para-idx={i}
                        className={`canon-dharani${hlClass}${reciteCls}`}
                        data-dharani={dharaniIdx}
                        lang={detectDharaniHtmlLang(
                          displayText,
                          isShowingSimplified ? 'zh-Hans' : 'zh-Hant'
                        )}
                        dir="ltr"
                      >
                        {paraPlayTrigger}
                        {useRuby && hanRecite.rubyMode !== 'off' ? (
                          <HanRubyParagraphText
                            text={displayText}
                            mode={hanRecite.rubyMode}
                            unihanReady={hanRecite.unihanReady}
                            isMantraContext
                            lacunaDisplayMode={lacunaDisplayMode}
                          />
                        ) : (
                          renderCanonTextWithQueryHighlight(displayText, qRaw, lacunaDisplayMode)
                        )}
                      </p>
                    );
                  }

                  const mappedSpans: MappedCanonMeritSpan[] | undefined =
                    simpText !== null && mSpans
                      ? mSpans.map((sp) => {
                          const [ms, me] = mapUtf16SpanAcrossConvertedText(
                            origText,
                            simpText,
                            sp.start,
                            sp.end
                          );
                          return { ...sp, start: ms, end: me, canonicalStart: sp.start };
                        })
                      : mSpans;

                  const mappedFocusedTarget =
                    simpText !== null &&
                    focusedMeritTarget &&
                    focusedMeritTarget.paraIndex === i &&
                    typeof focusedMeritTarget.start === 'number' &&
                    typeof focusedMeritTarget.end === 'number'
                      ? (() => {
                          const [ms, me] = mapUtf16SpanAcrossConvertedText(
                            origText,
                            simpText,
                            focusedMeritTarget.start,
                            focusedMeritTarget.end
                          );
                          return {
                            paraIndex: i,
                            start: ms,
                            end: me,
                            canonicalStart: focusedMeritTarget.start,
                          };
                        })()
                      : focusedMeritTarget;

                  return (
                    <p key={i} data-para-idx={i} className={combinedCls}>
                      {paraPlayTrigger}
                      {useRuby && hanRecite.rubyMode !== 'off' ? (
                        <HanRubyParagraphText
                          text={displayText}
                          mode={hanRecite.rubyMode}
                          unihanReady={hanRecite.unihanReady}
                          lacunaDisplayMode={lacunaDisplayMode}
                        />
                      ) : qRaw ? (
                        renderCanonTextWithQueryHighlight(displayText, qRaw, lacunaDisplayMode)
                      ) : (
                        renderCanonParaWithMerits(
                          i,
                          displayText,
                          mappedSpans,
                          showMeritMarks,
                          meritSummaryZh,
                          mappedFocusedTarget,
                          lacunaDisplayMode
                        )
                      )}
                    </p>
                  );
                })}
                  <StreamSentinel
                    hasMore={filteredParagraphIndices.length > paraLimit}
                    loadedCount={paraLimit}
                    totalCount={filteredParagraphIndices.length}
                    unitLabel="段"
                    batchSize={CANON_STREAM_BATCH}
                    onLoadMore={() =>
                      setParaLimit((n) =>
                        Math.min(filteredParagraphIndices.length, n + CANON_STREAM_BATCH)
                      )
                    }
                    onLoadAll={() => setParaLimit(filteredParagraphIndices.length)}
                    className="canon-para-pagination"
                  />
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CanonLibrary;
