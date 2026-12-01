import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ExternalLink,
  Loader2,
  Crosshair,
  AlertTriangle,
  Search,
  X,
  Copy,
  Check,
  Maximize2,
  Link2,
  ArrowUpRight,
  Sparkles,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CbetaFullParagraph } from '../../services/cbeta/cbetaLiveService';
import {
  collectEntrySources,
  type EntrySourceRef,
} from '../../core/sources/entrySources';
import {
  HAN_GRAM,
  LATIN_GRAM,
  entryHanQuery,
  entryLatinQuery,
  hanUnits,
  latinUnits,
  locateSpan,
  stripShortHanAnnotations,
  type SpanMatch,
} from '../../core/sources/textAlignment';
import { normalizeLiteralSearchText } from '../../core/search/searchEngine';
import {
  loadUniversalOriginalSource,
  type UniversalLoadedSource,
} from '../../services/sources/universalSourceService';
import {
  findSanskritLinksForEntry,
  findSanskritLinksForParagraph,
  type MantraWikiLink,
} from '../../core/links/mantraWikiLinkEngine';
import { hasEntryCompleteOriginalSanskrit } from '../../core/provenance/fieldProvenance';
import {
  loadMeritsFullIndex,
  lookupFullMerit,
  type MeritsIndexPayload,
  type ScriptureMeritProfile,
} from '../../services/corpus/meritsService';
import {
  findMeritMatchesInParagraphs,
  type MeritHighlightSpan,
  type MeritJumpTarget,
} from '../../core/merits/meritHighlighter';

export interface InlineOriginalTextPanelProps {
  entry: DharaniEntry;
  mode?: 'inline' | 'modal';
  onOpenModal?: () => void;
  onJumpToDharaniSection?: () => void;
  /** Full corpus pool used for Obsidian-style smart [[梵文陀罗尼双链]] inside Chinese sutras */
  allEntries?: DharaniEntry[];
  onOpenWikiLinkEntry?: (targetEntry: DharaniEntry) => void;
  /** Optional pre-resolved merit profile; if omitted, lazy-loaded automatically */
  meritProfile?: ScriptureMeritProfile | null;
  /** Exact sentence target to jump to and focus-highlight inside the original scripture text */
  meritJumpTarget?: MeritJumpTarget | null;
}

const INITIAL_PARA_LIMIT = 240;

interface LocatedSectionInfo {
  match: SpanMatch | null;
  ranges: Map<number, [number, number]>;
  firstPara: number;
  sectionStart: number;
  sectionEnd: number;
  matchedTitle?: string;
}

function extractCoreEntryTitle(titleZh: string): string {
  return titleZh
    .replace(/^【[^】]+】\s*/g, '')
    .replace(/^[A-Z]{1,2}\d{2,3}n[0-9A-Za-z]+\s*/g, '')
    .replace(/^《[^》]+》\s*[·・]?\s*/g, '')
    .replace(/[《》「」『』]/g, '')
    .replace(/\s*[(（][^）)]*[)）]\s*$/g, '')
    .trim();
}

function extractCompactHanMantraKey(entry: DharaniEntry): string {
  const raw =
    entry.provenance.rawSnippet ||
    entry.verses.map((v) => v.classicalTranslitZh || '').join('');
  return normalizeLiteralSearchText(stripShortHanAnnotations(raw)).replace(/[^a-z\p{Script=Han}]/gu, '');
}

function locateEntrySectionInParagraphs(
  entry: DharaniEntry,
  ref: EntrySourceRef,
  paragraphs: CbetaFullParagraph[]
): LocatedSectionInfo {
  if (
    paragraphs.length === 0 ||
    ref.kind === 'db1-fangshan-record' ||
    entry.id.startsWith('canon-scripture-')
  ) {
    return { match: null, ranges: new Map(), firstPara: -1, sectionStart: 0, sectionEnd: paragraphs.length };
  }

  const isHanSource =
    ref.kind === 'cbeta' || ref.kind === 'canon-gz' || ref.kind === 'bkkbooks-yaml';

  if (entry.verses.length > 0 && isHanSource) {
    const coreTitle = extractCoreEntryTitle(entry.titleZh);
    const normCoreTitle = normalizeLiteralSearchText(coreTitle).replace(/\s+/g, '');
    const mantraKey = extractCompactHanMantraKey(entry);
    const mantraPrefix = Array.from(mantraKey).slice(0, 8).join('');

    if (normCoreTitle.length >= 2) {
      let bestHeadIdx = -1;
      let bestDharaniIdx = -1;
      let bestScore = -1;

      for (let i = 0; i < paragraphs.length; i++) {
        const p = paragraphs[i];
        const normP = normalizeLiteralSearchText(p.text).replace(/\s+/g, '');
        if (!normP) continue;
        const isHeadOrShort = p.kind === 'head' || p.text.trim().length <= 42;
        if (!isHeadOrShort || !normP.includes(normCoreTitle)) continue;

        let score = p.kind === 'head' ? 50 : 20;
        if (normP === normCoreTitle) score += 60;
        else if (normP.endsWith(normCoreTitle)) score += 35;

        let matchedDharaniPara = -1;
        const lookaheadEnd = Math.min(paragraphs.length, i + 12);
        for (let j = i; j < lookaheadEnd; j++) {
          if (j > i && paragraphs[j].kind === 'head') break;
          const candKey = normalizeLiteralSearchText(
            stripShortHanAnnotations(paragraphs[j].text)
          ).replace(/[^a-z\p{Script=Han}]/gu, '');
          if (mantraPrefix.length >= 4 && candKey.includes(mantraPrefix)) {
            score += 120;
            matchedDharaniPara = j;
            break;
          }
          if (paragraphs[j].kind === 'dharani' && matchedDharaniPara < 0) {
            matchedDharaniPara = j;
            score += 25;
          }
        }

        if (score > bestScore) {
          bestScore = score;
          bestHeadIdx = i;
          bestDharaniIdx = matchedDharaniPara >= 0 ? matchedDharaniPara : i;
        }
      }

      if (bestHeadIdx >= 0 && bestScore >= 65) {
        let secEnd = bestDharaniIdx + 1;
        while (secEnd < paragraphs.length && secEnd < bestHeadIdx + 16) {
          if (paragraphs[secEnd].kind === 'head') break;
          secEnd++;
        }
        const ranges = new Map<number, [number, number]>();
        const targetP = paragraphs[bestDharaniIdx];
        if (targetP) ranges.set(bestDharaniIdx, [0, targetP.text.length]);
        return {
          match: { start: 0, end: targetP?.text.length || 1, coverage: 1 },
          ranges,
          firstPara: bestDharaniIdx,
          sectionStart: Math.max(0, bestHeadIdx),
          sectionEnd: Math.min(paragraphs.length, Math.max(secEnd, bestDharaniIdx + 2)),
          matchedTitle: paragraphs[bestHeadIdx].text.trim(),
        };
      }
    }
  }

  if (entry.verses.length === 0) {
    return { match: null, ranges: new Map(), firstPara: -1, sectionStart: 0, sectionEnd: paragraphs.length };
  }

  const joined = paragraphs.map((p) => p.text).join('\n');
  const match = isHanSource
    ? locateSpan(entryHanQuery(entry.verses), hanUnits(stripShortHanAnnotations(joined)), HAN_GRAM)
    : locateSpan(entryLatinQuery(entry.verses), latinUnits(joined), LATIN_GRAM);

  const ranges = new Map<number, [number, number]>();
  let firstPara = -1;
  let lastPara = -1;
  if (match && match.end > match.start) {
    let offset = 0;
    paragraphs.forEach((p, i) => {
      const s = Math.max(match.start, offset);
      const e = Math.min(match.end, offset + p.text.length);
      if (s < e) {
        ranges.set(i, [s - offset, e - offset]);
        if (firstPara < 0) firstPara = i;
        lastPara = i;
      }
      offset += p.text.length + 1;
    });
  }

  if (firstPara >= 0) {
    let secStart = Math.max(0, firstPara - 3);
    for (let k = firstPara; k >= Math.max(0, firstPara - 10); k--) {
      if (paragraphs[k].kind === 'head') {
        secStart = k;
        break;
      }
    }
    let secEnd = Math.min(paragraphs.length, Math.max(lastPara, firstPara) + 5);
    for (let k = Math.max(lastPara, firstPara) + 1; k < Math.min(paragraphs.length, firstPara + 20); k++) {
      if (paragraphs[k].kind === 'head') {
        secEnd = k;
        break;
      }
    }
    return {
      match,
      ranges,
      firstPara,
      sectionStart: secStart,
      sectionEnd: secEnd,
      matchedTitle: paragraphs[secStart]?.kind === 'head' ? paragraphs[secStart].text.trim() : undefined,
    };
  }

  return { match: null, ranges: new Map(), firstPara: -1, sectionStart: 0, sectionEnd: paragraphs.length };
}

function renderTextWithQueryHighlight(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  if (parts.length <= 1) return text;
  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={idx} className="orig-query-mark">
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

function renderTextWithMeritHighlights(
  paraIdx: number,
  text: string,
  query: string,
  meritSpans: MeritHighlightSpan[] | undefined,
  showMeritMarks: boolean,
  meritSummaryTooltip?: string,
  focusedTarget?: { paraIndex: number; start?: number; end?: number } | null
): React.ReactNode {
  if (query.trim() || !showMeritMarks) {
    return renderTextWithQueryHighlight(text, query);
  }
  let effectiveSpans = meritSpans ? [...meritSpans] : [];
  // Ensure explicitly jumped-to span is always highlighted even if not in heuristic set
  if (
    focusedTarget &&
    focusedTarget.paraIndex === paraIdx &&
    typeof focusedTarget.start === 'number' &&
    typeof focusedTarget.end === 'number' &&
    focusedTarget.end > focusedTarget.start
  ) {
    const alreadyCovered = effectiveSpans.some(
      (s) => s.start <= focusedTarget.start! && s.end >= focusedTarget.end!
    );
    if (!alreadyCovered) {
      effectiveSpans.push({
        start: focusedTarget.start,
        end: focusedTarget.end,
        kind: 'verified',
      });
      effectiveSpans.sort((a, b) => a.start - b.start);
    }
  }
  if (effectiveSpans.length === 0) {
    return renderTextWithQueryHighlight(text, query);
  }
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  effectiveSpans.forEach((sp, i) => {
    const s = Math.max(cursor, Math.min(text.length, sp.start));
    const e = Math.max(s, Math.min(text.length, sp.end));
    if (s > cursor) {
      nodes.push(<React.Fragment key={`t-${i}`}>{text.slice(cursor, s)}</React.Fragment>);
    }
    if (e > s) {
      const isVerified = sp.kind === 'verified';
      const isFocused = Boolean(
        focusedTarget &&
          focusedTarget.paraIndex === paraIdx &&
          (focusedTarget.start === undefined ||
            (s <= focusedTarget.start + 4 && e >= (focusedTarget.end ?? focusedTarget.start) - 4))
      );
      nodes.push(
        <mark
          key={`m-${i}`}
          data-merit-span={`${paraIdx}-${s}`}
          className={`orig-merit-mark ${isVerified ? 'is-verified' : ''} ${isFocused ? 'is-focused' : ''}`}
          title={
            isVerified
              ? `原典核验核心功德句${meritSummaryTooltip ? ` · 精要：${meritSummaryTooltip}` : ''}`
              : '经文功德利益原句'
          }
        >
          {(isVerified || isFocused) && (
            <span className="orig-merit-badge-inline">{isFocused ? '当前定位' : '功德'}</span>
          )}
          {text.slice(s, e)}
        </mark>
      );
    }
    cursor = e;
  });
  if (cursor < text.length) {
    nodes.push(<React.Fragment key="t-end">{text.slice(cursor)}</React.Fragment>);
  }
  return nodes;
}

export const InlineOriginalTextPanel: React.FC<InlineOriginalTextPanelProps> = ({
  entry,
  mode = 'inline',
  onOpenModal,
  allEntries = [],
  onOpenWikiLinkEntry,
  meritProfile: externalMeritProfile,
  meritJumpTarget,
}) => {
  const sources = useMemo(() => collectEntrySources(entry), [entry]);
  const firstReadable = useMemo(() => {
    const idx = sources.findIndex((s) => s.exists);
    return idx >= 0 ? idx : 0;
  }, [sources]);

  const [selected, setSelected] = useState<number>(firstReadable);
  const [loaded, setLoaded] = useState<UniversalLoadedSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [scopeMode, setScopeMode] = useState<'section' | 'full'>('section');
  const [inTextQuery, setInTextQuery] = useState<string>('');
  const [fontScale, setFontScale] = useState<'sm' | 'md' | 'lg'>('md');
  const [paraLimit, setParaLimit] = useState<number>(
    entry.verses.length === 0 ? 360 : INITIAL_PARA_LIMIT
  );
  const [copied, setCopied] = useState<boolean>(false);
  const [localMeritIndex, setLocalMeritIndex] = useState<MeritsIndexPayload | null>(null);
  const [showMeritMarks, setShowMeritMarks] = useState<boolean>(true);
  const [meritCursor, setMeritCursor] = useState<number>(0);
  const [focusedMeritTarget, setFocusedMeritTarget] = useState<{
    paraIndex: number;
    start?: number;
    end?: number;
  } | null>(null);
  const [pendingMeritScroll, setPendingMeritScroll] = useState<{
    paraIndex: number;
    start?: number;
    nonce: number;
  } | null>(null);

  const bodyContainerRef = useRef<HTMLDivElement | null>(null);
  const markRef = useRef<HTMLElement | null>(null);
  const lastJumpMeritNonceRef = useRef<number>(0);

  useEffect(() => {
    if (externalMeritProfile !== undefined) return;
    loadMeritsFullIndex()
      .then(setLocalMeritIndex)
      .catch(() => {});
  }, [externalMeritProfile]);

  const resolvedMeritProfile = useMemo(
    () =>
      externalMeritProfile !== undefined
        ? externalMeritProfile
        : lookupFullMerit(localMeritIndex, entry.id, entry.provenance.cbetaId),
    [externalMeritProfile, localMeritIndex, entry.id, entry.provenance.cbetaId]
  );

  useEffect(() => {
    setSelected(firstReadable);
    setScopeMode('section');
    setInTextQuery('');
    setParaLimit(entry.verses.length === 0 ? 360 : INITIAL_PARA_LIMIT);
    setMeritCursor(0);
    setFocusedMeritTarget(null);
    setPendingMeritScroll(null);
  }, [entry.id, firstReadable, entry.verses.length]);

  const ref = sources[selected] || sources[0];
  const hasDharani = entry.verses.length > 0;
  const isCanonSutra = entry.id.startsWith('canon-scripture-');
  const entryHasOwnSanskrit = useMemo(() => hasEntryCompleteOriginalSanskrit(entry), [entry]);

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    setError(null);
    if (!ref || !ref.exists) return;
    setLoading(true);
    loadUniversalOriginalSource(ref, entry)
      .then((res) => {
        if (!cancelled) setLoaded(res);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ref, entry]);

  const located = useMemo(
    () => (loaded && ref ? locateEntrySectionInParagraphs(entry, ref, loaded.paragraphs) : null),
    [loaded, ref, entry]
  );

  const meritMatches = useMemo(
    () =>
      loaded && resolvedMeritProfile?.hasMerits
        ? findMeritMatchesInParagraphs(loaded.paragraphs, resolvedMeritProfile)
        : null,
    [loaded, resolvedMeritProfile]
  );

  const canUseSectionSlice = Boolean(
    loaded &&
      hasDharani &&
      !isCanonSutra &&
      ref?.kind !== 'db1-fangshan-record' &&
      located &&
      located.firstPara >= 0 &&
      loaded.paragraphs.length > 30 &&
      located.sectionEnd - located.sectionStart < loaded.paragraphs.length
  );

  const effectiveScope = canUseSectionSlice && !inTextQuery.trim() ? scopeMode : 'full';

  useEffect(() => {
    if (effectiveScope === 'full' && located && located.firstPara >= paraLimit) {
      setParaLimit(located.firstPara + 80);
    }
  }, [effectiveScope, located, paraLimit]);

  const scrollToMatch = () => {
    if (effectiveScope === 'full' && located && located.firstPara >= paraLimit) {
      setParaLimit(located.firstPara + 80);
    }
    window.setTimeout(() => {
      markRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 35);
  };

  const jumpToMeritSentence = (
    targetParaIdx: number,
    nextCursor: number,
    start?: number,
    end?: number
  ) => {
    setShowMeritMarks(true);
    setMeritCursor(nextCursor);
    setFocusedMeritTarget({ paraIndex: targetParaIdx, start, end });
    setScopeMode('full');
    setInTextQuery('');
    setParaLimit((prev) => (targetParaIdx >= prev ? targetParaIdx + 80 : prev));
    setPendingMeritScroll({ paraIndex: targetParaIdx, start, nonce: Date.now() });
  };

  const handleStepMerit = (delta: 1 | -1) => {
    if (!meritMatches || meritMatches.orderedParaIndices.length === 0) return;
    const len = meritMatches.orderedParaIndices.length;
    const nextCursor = (meritCursor + delta + len) % len;
    const pIdx = meritMatches.orderedParaIndices[nextCursor];
    const firstSpan = meritMatches.spansByPara.get(pIdx)?.[0];
    jumpToMeritSentence(pIdx, nextCursor, firstSpan?.start, firstSpan?.end);
  };

  useEffect(() => {
    if (
      !meritJumpTarget ||
      !loaded ||
      meritJumpTarget.nonce === lastJumpMeritNonceRef.current
    ) {
      return;
    }
    lastJumpMeritNonceRef.current = meritJumpTarget.nonce;
    let targetPara = meritJumpTarget.paraIndex;
    let targetStart = meritJumpTarget.start;
    let targetEnd = meritJumpTarget.end;

    if (targetPara < 0 && meritMatches) {
      targetPara =
        meritMatches.verifiedParaIndex ??
        meritMatches.orderedParaIndices[0] ??
        0;
      const sp = meritMatches.spansByPara.get(targetPara)?.[0];
      targetStart = sp?.start;
      targetEnd = sp?.end;
    }
    if (targetPara >= 0 && targetPara < loaded.paragraphs.length) {
      const idxInList = meritMatches
        ? Math.max(0, meritMatches.orderedParaIndices.indexOf(targetPara))
        : 0;
      jumpToMeritSentence(targetPara, idxInList, targetStart, targetEnd);
    }
  }, [meritJumpTarget, loaded, meritMatches]);

  const filteredIndexedParagraphs = useMemo(() => {
    if (!loaded) return [];
    const q = inTextQuery.trim().toLowerCase();
    const qLit = q ? normalizeLiteralSearchText(q) : '';
    const out: Array<{ p: CbetaFullParagraph; idx: number }> = [];

    const startIdx = effectiveScope === 'section' && located ? located.sectionStart : 0;
    const endIdx = effectiveScope === 'section' && located ? located.sectionEnd : loaded.paragraphs.length;

    for (let idx = startIdx; idx < endIdx; idx++) {
      const p = loaded.paragraphs[idx];
      if (!p) continue;
      if (q) {
        const hay = `${p.text} ${p.siddhamLine || ''} ${p.cbetaIastLine || ''}`;
        if (!hay.toLowerCase().includes(q) && (!qLit || !normalizeLiteralSearchText(hay).includes(qLit))) {
          continue;
        }
      }
      out.push({ p, idx });
    }
    return out;
  }, [loaded, located, effectiveScope, inTextQuery]);

  // Obsidian-style smart [[梵文陀罗尼双链]] for Chinese sutras & Chinese-only texts without Sanskrit
  const shouldEnableSanskritWikiLinks = Boolean(
    onOpenWikiLinkEntry &&
      allEntries.length > 0 &&
      loaded &&
      loaded.lang === 'zh-Hant' &&
      (isCanonSutra || !entryHasOwnSanskrit)
  );

  const entryLevelSanskritLinks = useMemo<MantraWikiLink[]>(() => {
    if (!shouldEnableSanskritWikiLinks) return [];
    return findSanskritLinksForEntry(entry, allEntries, 4);
  }, [shouldEnableSanskritWikiLinks, entry, allEntries]);

  const displayedParagraphs = useMemo(
    () => filteredIndexedParagraphs.slice(0, paraLimit),
    [filteredIndexedParagraphs, paraLimit]
  );

  useEffect(() => {
    if (!pendingMeritScroll || !loaded) return;
    const isRendered = displayedParagraphs.some((x) => x.idx === pendingMeritScroll.paraIndex);
    if (!isRendered) return;
    const target = pendingMeritScroll;
    setPendingMeritScroll(null);
    const timer = window.setTimeout(() => {
      const container = bodyContainerRef.current;
      if (!container) return;
      const spanEl =
        typeof target.start === 'number'
          ? container.querySelector(`[data-merit-span="${target.paraIndex}-${target.start}"]`)
          : null;
      const focusMark = container.querySelector(
        `[data-orig-para="${target.paraIndex}"] mark.orig-merit-mark.is-focused`
      );
      const paraEl = container.querySelector(`[data-orig-para="${target.paraIndex}"]`);
      (spanEl || focusMark || paraEl)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [pendingMeritScroll, displayedParagraphs, loaded]);

  const paragraphWikiLinksMap = useMemo(() => {
    const map = new Map<number, MantraWikiLink[]>();
    if (!shouldEnableSanskritWikiLinks || !loaded) return map;

    const totalDharaniParas = loaded.paragraphs.reduce(
      (acc, p) => acc + (p.kind === 'dharani' ? 1 : 0),
      0
    );
    const sourceCbetaId = entry.provenance.cbetaId;
    let lastHeadText = '';
    const headByIdx = new Map<number, string>();
    for (let i = 0; i < loaded.paragraphs.length; i++) {
      const p = loaded.paragraphs[i];
      if (p.kind === 'head') lastHeadText = p.text;
      else if (p.kind === 'dharani') headByIdx.set(i, lastHeadText);
    }

    for (const { p, idx } of displayedParagraphs) {
      if (p.kind !== 'dharani') continue;
      const links = findSanskritLinksForParagraph({
        paragraphText: p.text,
        headingAbove: headByIdx.get(idx) || '',
        sourceCbetaId,
        sourceTitle: entry.titleZh,
        sutraDharaniBlockCount: totalDharaniParas,
        excludeEntryId: entry.id,
        allEntries,
        limit: 2,
      });
      if (links.length > 0) {
        map.set(idx, links);
      }
    }
    return map;
  }, [shouldEnableSanskritWikiLinks, loaded, displayedParagraphs, entry, allEntries]);

  const handleCopyDisplayedText = () => {
    if (!loaded) return;
    const targetList = filteredIndexedParagraphs
      .map(({ p }) => {
        const parts = [p.text];
        if (p.siddhamLine) parts.push(`【CBETA <cb:tt> 悉昙原文】${p.siddhamLine}`);
        if (p.cbetaIastLine) parts.push(`【CBETA <charDecl> 字表转写】${p.cbetaIastLine}`);
        return parts.join('\n');
      })
      .join('\n\n');
    navigator.clipboard?.writeText(targetList);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section
      id={mode === 'inline' ? 'reader-original-fulltext-section' : undefined}
      className={mode === 'inline' ? 'inline-original-card is-clean-tab-panel' : ''}
      aria-label="数据库原文阅读区"
    >
      {sources.filter((s) => s.exists).length > 1 && (
        <div className="fulltext-source-tabs" role="tablist" aria-label="多源原文切换">
          {sources.map((s, i) =>
            s.exists ? (
              <button
                key={`${s.kind}-${s.id}-${i}`}
                type="button"
                role="tab"
                aria-selected={i === selected}
                className={`btn-scholarly ${i === selected ? 'primary' : ''}`}
                onClick={() => setSelected(i)}
                title={s.label}
              >
                <span>{s.sourceBadgeZh || s.label}</span>
              </button>
            ) : null
          )}
        </div>
      )}

      {ref && !ref.exists && (
        <div className="meta-box">
          <AlertTriangle size={14} style={{ verticalAlign: '-2px', marginRight: '4px' }} />
          所标经号 <strong>{ref.id}</strong> 未检出对应原典文件。
        </div>
      )}

      {ref && ref.exists && (
        <div className="inline-original-toolbar">
          <div className="inline-original-toolbar-left">
            {canUseSectionSlice && (
              <div className="orig-scope-segmented" role="group" aria-label="原文范围切换">
                <button
                  type="button"
                  className={`orig-scope-pill ${effectiveScope === 'section' ? 'active' : ''}`}
                  onClick={() => setScopeMode('section')}
                >
                  本篇对应段落
                </button>
                <button
                  type="button"
                  className={`orig-scope-pill ${effectiveScope === 'full' ? 'active' : ''}`}
                  onClick={() => {
                    setScopeMode('full');
                    scrollToMatch();
                  }}
                >
                  整卷全文 ({loaded?.paragraphs.length.toLocaleString()}段)
                </button>
              </div>
            )}

            <div className="inline-original-search-input-wrap">
              <Search
                size={13}
                style={{
                  position: 'absolute',
                  left: '0.55rem',
                  color: 'var(--text-muted)',
                  pointerEvents: 'none',
                }}
              />
              <input
                type="search"
                className="inline-original-search-input"
                placeholder="检索本篇原文…"
                value={inTextQuery}
                onChange={(e) => setInTextQuery(e.target.value)}
              />
              {inTextQuery && (
                <button
                  type="button"
                  onClick={() => setInTextQuery('')}
                  style={{
                    position: 'absolute',
                    right: '0.4rem',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    color: 'var(--text-muted)',
                    display: 'inline-flex',
                  }}
                  title="清空检索"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>

          <div className="inline-original-controls">
            {meritMatches && meritMatches.orderedParaIndices.length > 0 && (
              <div className="orig-merit-toolbar-group" role="group" aria-label="经文功德原句标亮与跳转">
                <button
                  type="button"
                  className={`btn-scholarly ${showMeritMarks ? 'gold' : ''}`}
                  style={{ padding: '0.24rem 0.55rem', fontSize: '0.75rem' }}
                  onClick={() => setShowMeritMarks((v) => !v)}
                  title="切换经文内功德利益原句高亮标记"
                >
                  <Sparkles size={13} />
                  <span>
                    功德原句 ({meritMatches.orderedParaIndices.length}处)
                  </span>
                </button>
                <button
                  type="button"
                  className="btn-scholarly"
                  style={{ padding: '0.24rem 0.35rem', fontSize: '0.75rem' }}
                  onClick={() => handleStepMerit(-1)}
                  title="跳至上一处功德原句"
                  aria-label="上一处功德原句"
                >
                  <ChevronLeft size={13} />
                </button>
                <button
                  type="button"
                  className="btn-scholarly"
                  style={{ padding: '0.24rem 0.35rem', fontSize: '0.75rem' }}
                  onClick={() => handleStepMerit(1)}
                  title="跳至下一处功德原句"
                  aria-label="下一处功德原句"
                >
                  <ChevronRight size={13} />
                </button>
              </div>
            )}

            {effectiveScope === 'full' && hasDharani && located && located.firstPara >= 0 && (
              <button
                type="button"
                className="btn-scholarly"
                style={{ padding: '0.24rem 0.55rem', fontSize: '0.75rem' }}
                onClick={scrollToMatch}
              >
                <Crosshair size={13} />
                <span>定位本咒</span>
              </button>
            )}

            <div className="orig-font-segmented" role="group" aria-label="字号">
              {(
                [
                  { id: 'sm', label: '小' },
                  { id: 'md', label: '中' },
                  { id: 'lg', label: '大' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={fontScale === f.id ? 'active' : ''}
                  onClick={() => setFontScale(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {loaded && (
              <button
                type="button"
                className="btn-scholarly"
                style={{ padding: '0.24rem 0.55rem', fontSize: '0.75rem' }}
                onClick={handleCopyDisplayedText}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            )}

            {mode === 'inline' && onOpenModal && (
              <button
                type="button"
                className="btn-scholarly"
                style={{ padding: '0.24rem 0.55rem', fontSize: '0.75rem' }}
                onClick={onOpenModal}
                title="全屏阅读"
              >
                <Maximize2 size={13} />
                <span>全屏</span>
              </button>
            )}

            {ref.onlineUrl && (
              <a
                href={ref.onlineUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-scholarly"
                style={{ padding: '0.24rem 0.55rem', fontSize: '0.75rem' }}
              >
                <ExternalLink size={13} />
                <span>源库页</span>
              </a>
            )}
          </div>
        </div>
      )}

      {/* Top Obsidian-style wiki-links summary banner on Chinese sutras that have Sanskrit parallels in other DBs */}
      {shouldEnableSanskritWikiLinks && entryLevelSanskritLinks.length > 0 && onOpenWikiLinkEntry && (
        <div className="obsidian-wikilink-bar" role="region" aria-label="本经智能双链至他库梵文陀罗尼">
          <div className="obsidian-wikilink-head">
            <Link2 size={13} />
            <span>本经原典仅含古汉咒语 · 已智能双链至他库梵文陀罗尼（点击跳转）：</span>
          </div>
          <div className="obsidian-wikilink-chips">
            {entryLevelSanskritLinks.map((lnk) => (
              <button
                key={lnk.targetEntry.id}
                type="button"
                className="obsidian-wikilink-chip"
                onClick={() => onOpenWikiLinkEntry(lnk.targetEntry)}
                title={`${lnk.matchReason} · ${lnk.iastPreview}`}
              >
                <span className="obsidian-bracket">[[</span>
                <span className="obsidian-link-title">
                  {lnk.targetEntry.titleZh.replace(/^【[^】]+】\s*/, '')}
                </span>
                <span className="obsidian-link-db">{lnk.targetDbLabel}</span>
                <span className="obsidian-bracket">]]</span>
                <ArrowUpRight size={12} />
              </button>
            ))}
          </div>
        </div>
      )}

      {loading && (
        <div className="meta-box" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Loader2 size={16} className="spin-icon" />
          <span>正在加载数据库原文…</span>
        </div>
      )}

      {error && <div className="meta-box">原文加载提示：{error}</div>}

      {loaded?.folios && loaded.folios.length > 0 && (
        <div className="inline-folio-strip" aria-label="馆藏贝叶经高清图版预览">
          {loaded.folios.map((f, idx) => (
            <a
              key={idx}
              href={f.viewerUrl || f.imageUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-folio-thumb"
            >
              <img src={f.imageUrl} alt={f.label} loading="lazy" />
              <span>{f.label} · 查看高清叶面</span>
            </a>
          ))}
        </div>
      )}

      {loaded && (
        <div
          ref={bodyContainerRef}
          className={`inline-original-body is-font-${fontScale}`}
          lang={loaded.lang === 'sa-Latn' ? 'sa-Latn' : 'zh-Hant'}
        >
          {effectiveScope === 'section' && located && (
            <div className="orig-section-context-note">
              <span>
                当前显示对应段落（第 {located.sectionStart + 1}–{located.sectionEnd} 段 / 全卷共{' '}
                {loaded.paragraphs.length.toLocaleString()} 段）
              </span>
              <button
                type="button"
                className="orig-link-btn"
                onClick={() => setScopeMode('full')}
              >
                展开整卷全文 →
              </button>
            </div>
          )}

          {filteredIndexedParagraphs.length === 0 ? (
            <div className="meta-box">未在原文中找到匹配「{inTextQuery}」的段落。</div>
          ) : (
            displayedParagraphs.map(({ p, idx }) => {
              const range = located?.ranges.get(idx);
              const paraLinks = paragraphWikiLinksMap.get(idx);
              const meritSpans = meritMatches?.spansByPara.get(idx);
              const isFlashedMerit = focusedMeritTarget?.paraIndex === idx;

              if (p.kind === 'head') {
                return (
                  <h3 key={idx} data-orig-para={idx} className="inline-orig-h">
                    {renderTextWithQueryHighlight(p.text, inTextQuery)}
                  </h3>
                );
              }
              const cls = [
                'inline-orig-p',
                p.kind === 'dharani' ? 'inline-orig-dharani' : '',
                range ? 'inline-orig-located' : '',
                isFlashedMerit ? 'orig-merit-para-focus' : '',
                loaded.lang === 'sa-Latn' ? 'is-latin-para' : '',
              ]
                .filter(Boolean)
                .join(' ');

              const inlineLinkStrip =
                paraLinks && paraLinks.length > 0 && onOpenWikiLinkEntry ? (
                  <div className="inline-mantra-wikilinks" role="group" aria-label="咒语梵文双链">
                    <span className="inline-mantra-wikilink-label">
                      <Link2 size={11} />
                      <span>梵文双链</span>
                    </span>
                    {paraLinks.map((lnk) => (
                      <button
                        key={lnk.targetEntry.id}
                        type="button"
                        className="obsidian-wikilink-chip is-inline-compact"
                        onClick={() => onOpenWikiLinkEntry(lnk.targetEntry)}
                        title={`${lnk.matchReason} · ${lnk.iastPreview}`}
                      >
                        <span className="obsidian-bracket">[[</span>
                        <span className="obsidian-link-title">
                          {lnk.targetEntry.titleZh.replace(/^【[^】]+】\s*/, '')}
                        </span>
                        <span className="obsidian-link-db">{lnk.targetDbLabel}</span>
                        <span className="obsidian-bracket">]]</span>
                        <ArrowUpRight size={11} />
                      </button>
                    ))}
                  </div>
                ) : null;

              const isLongParaWithTt = Boolean(
                p.text.length > 180 && (p.siddhamLine || p.cbetaIastLine || (p.ttTokens && p.ttTokens.length > 0))
              );
              const siddhamPreview =
                p.ttTokens && p.ttTokens.length > 90
                  ? `${p.ttTokens
                      .slice(0, 90)
                      .map((t) => t.siddhamUnicode)
                      .filter(Boolean)
                      .join(' ')} …（共 ${p.ttTokens.length} 字，下方可展开全表）`
                  : p.siddhamLine;
              const iastPreview =
                p.ttTokens && p.ttTokens.length > 90 && !inTextQuery.trim()
                  ? `${p.ttTokens
                      .slice(0, 90)
                      .map((t) => t.cbetaIast)
                      .filter(Boolean)
                      .join(' ')} …（共 ${p.ttTokens.length} 字）`
                  : p.cbetaIastLine;

              const cbetaTtBlock =
                p.siddhamLine || p.cbetaIastLine || (p.ttTokens && p.ttTokens.length > 0) ? (
                  <div className="orig-cbeta-tt-box" aria-label="CBETA XML 原载悉昙与字表转写">
                    <div className="orig-cbeta-tt-header">
                      <span className="orig-cbeta-tt-badge">
                        CBETA XML &lt;cb:tt&gt; 原载悉昙
                        {p.ttTokens ? `（${p.ttTokens.length} 组 #SD-*）` : ''}
                      </span>
                    </div>
                    {siddhamPreview && (
                      <div className="orig-cbeta-tt-row">
                        <span className="orig-cbeta-tt-label">悉昙原刻</span>
                        <span className="siddham-glyph orig-cbeta-tt-siddham">
                          {siddhamPreview}
                        </span>
                      </div>
                    )}
                    {iastPreview && (
                      <div className="orig-cbeta-tt-row">
                        <span className="orig-cbeta-tt-label">字表转写</span>
                        <span className="orig-cbeta-tt-iast">
                          {renderTextWithQueryHighlight(iastPreview, inTextQuery)}
                        </span>
                      </div>
                    )}
                    {p.ttTokens && p.ttTokens.length > 0 && (
                      <details className="orig-cbeta-tt-details">
                        <summary>
                          展开 {p.ttTokens.length} 组 CBETA &lt;charDecl&gt; #SD-* 逐字对音
                        </summary>
                        <div className="orig-cbeta-tt-tokens">
                          {p.ttTokens.map((tok, tIdx) => (
                            <span
                              key={`${idx}-tt-${tIdx}`}
                              className="orig-cbeta-tt-chip"
                              title={tok.siddhamRef || undefined}
                            >
                              {tok.siddhamUnicode && (
                                <span className="siddham-glyph orig-tt-chip-sid">
                                  {tok.siddhamUnicode}
                                </span>
                              )}
                              {tok.zh && <span className="orig-tt-chip-zh">{tok.zh}</span>}
                              {tok.phoneticTags && tok.phoneticTags.length > 0 && (
                                <span className="orig-tt-chip-tag">
                                  ({tok.phoneticTags.join('、')})
                                </span>
                              )}
                              {tok.cbetaIast && (
                                <span className="orig-tt-chip-iast">{tok.cbetaIast}</span>
                              )}
                              {tok.siddhamRef && (
                                <code className="orig-tt-chip-ref">{tok.siddhamRef}</code>
                              )}
                            </span>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                ) : null;

              if (!range || inTextQuery.trim()) {
                return (
                  <div key={idx} data-orig-para={idx} className={p.kind === 'dharani' ? 'inline-orig-dharani-wrap' : undefined}>
                    {isLongParaWithTt && cbetaTtBlock}
                    <p className={cls}>
                      {renderTextWithMeritHighlights(
                        idx,
                        p.text,
                        inTextQuery,
                        meritSpans,
                        showMeritMarks,
                        resolvedMeritProfile?.shortSummaryZh,
                        focusedMeritTarget
                      )}
                    </p>
                    {!isLongParaWithTt && cbetaTtBlock}
                    {inlineLinkStrip}
                  </div>
                );
              }

              return (
                <div key={idx} data-orig-para={idx} className={p.kind === 'dharani' ? 'inline-orig-dharani-wrap' : undefined}>
                  {isLongParaWithTt && cbetaTtBlock}
                  <p className={cls}>
                    {p.text.slice(0, range[0])}
                    <mark
                      className="orig-mantra-mark"
                      ref={
                        idx === located?.firstPara
                          ? (el) => {
                              markRef.current = el;
                            }
                          : undefined
                      }
                    >
                      {p.text.slice(range[0], range[1])}
                    </mark>
                    {p.text.slice(range[1])}
                  </p>
                  {!isLongParaWithTt && cbetaTtBlock}
                  {inlineLinkStrip}
                </div>
              );
            })
          )}

          {filteredIndexedParagraphs.length > paraLimit && (
            <div style={{ display: 'flex', gap: '0.5rem', paddingTop: '0.5rem' }}>
              <button
                type="button"
                className="btn-scholarly"
                onClick={() => setParaLimit((n) => n + 240)}
              >
                继续展开 240 段（剩余 {filteredIndexedParagraphs.length - paraLimit} 段）
              </button>
              <button
                type="button"
                className="btn-scholarly"
                onClick={() => setParaLimit(filteredIndexedParagraphs.length)}
              >
                展开全部 ({filteredIndexedParagraphs.length} 段)
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
