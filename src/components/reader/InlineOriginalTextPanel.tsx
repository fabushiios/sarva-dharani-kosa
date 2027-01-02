import '../../styles/components.css';
import '../../styles/originalReader.css';
import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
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
  RotateCcw,
  Images,
  ZoomIn,
  ZoomOut,
  Volume2,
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
  loadMeritsEntry,
  lookupFullMerit,
  type MeritsIndexPayload,
  type ScriptureMeritProfile,
} from '../../services/corpus/meritsService';
import {
  findMeritMatchesInParagraphs,
  type ExtractedMeritSentence,
  type MeritHighlightSpan,
  type MeritJumpTarget,
} from '../../core/merits/meritHighlighter';
import {
  SHARED_COMPENDIUM_CIDS,
  extractBareCbetaId,
  recognizeLiveScriptureMerits,
} from '../../core/merits/programmaticMeritEngine';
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
  parseCanonicalScriptureId,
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
import { ScriptureLanguageSwitcher } from './ScriptureLanguageSwitcher';
import {
  HanRubyParagraphText,
  HanSutraRecitationBar,
  HanSutraRecitationToolbarTrigger,
  useHanSutraRecitation,
} from './HanSutraRecitationBar';
import {
  countCbetaLacunaStats,
  type LacunaDisplayMode,
} from '../../core/chinese/cbetaOriginalDisplay';
import {
  OriginalLacunaNoticeBanner,
  renderLacunaDecoratedSegment,
} from './OriginalLacunaText';

export interface InlineOriginalHeaderMeta {
  title: string;
  lang: string;
  dir: 'ltr' | 'rtl';
}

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
  /** Optional pre-loaded merits index for matching linked CBETA editions across source tabs */
  meritIndex?: MeritsIndexPayload | null;
  /** Exact sentence target to jump to and focus-highlight inside the original scripture text */
  meritJumpTarget?: MeritJumpTarget | null;
  /** Optional callback invoked when active scripture title/lang/dir changes (used by modal header) */
  onHeaderMetaChange?: (meta: InlineOriginalHeaderMeta) => void;
  /** Optional preloaded state for deterministic SSR / unit testing */
  initialLoadedSource?: UniversalLoadedSource | null;
  initialLanguage?: ScriptureLangCode;
  initialBilingual?: boolean;
  initialManifest?: TranslationManifest | null;
  initialTranslationResult?: ScriptureTranslationLoadResult | null;
}

import { StreamSentinel } from '../common/StreamSentinel';

const INITIAL_PARA_LIMIT = 80;
const STREAM_PARA_BATCH = 120;
const URL_TEST_RE = /https?:\/\/[^\s)）\]】》」"']+/i;
const URL_SPLIT_RE = /(https?:\/\/[^\s)）\]】》」"']+)/gi;

const LazyCbetaTtDetails: React.FC<{
  paraIdx: number;
  ttTokens: NonNullable<CbetaFullParagraph['ttTokens']>;
}> = React.memo(({ paraIdx, ttTokens }) => {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="orig-cbeta-tt-details"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        展开 {ttTokens.length} 组 CBETA &lt;charDecl&gt; #SD-* 逐字对音
      </summary>
      {open && (
        <div className="orig-cbeta-tt-tokens">
          {ttTokens.map((tok, tIdx) => (
            <span
              key={`${paraIdx}-tt-${tIdx}`}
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
      )}
    </details>
  );
});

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

function buildQueryRegex(query: string): RegExp | null {
  const q = query.trim();
  if (!q) return null;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(${escaped})`, 'gi');
}

function renderTextWithQueryHighlight(
  text: string,
  query: string,
  precompiledQueryRe?: RegExp | null,
  lacunaMode: LacunaDisplayMode = 'compact'
): React.ReactNode {
  const q = query.trim();
  const effectiveLacunaMode: LacunaDisplayMode = q.includes('□') ? 'raw' : lacunaMode;
  const qLower = q ? q.toLowerCase() : '';
  const queryRe = q ? (precompiledQueryRe ?? buildQueryRegex(q)) : null;

  const renderPlain = (seg: string, keyPrefix: string): React.ReactNode => {
    if (!q || !queryRe) {
      return renderLacunaDecoratedSegment(seg, keyPrefix, effectiveLacunaMode);
    }
    const parts = seg.split(queryRe);
    if (parts.length <= 1) {
      return renderLacunaDecoratedSegment(seg, keyPrefix, effectiveLacunaMode);
    }
    return parts.map((part, idx) =>
      part.toLowerCase() === qLower ? (
        <mark key={`${keyPrefix}-${idx}`} className="orig-query-mark">
          {part}
        </mark>
      ) : (
        <React.Fragment key={`${keyPrefix}-${idx}`}>
          {renderLacunaDecoratedSegment(part, `${keyPrefix}-${idx}`, effectiveLacunaMode)}
        </React.Fragment>
      )
    );
  };

  if (!URL_TEST_RE.test(text)) {
    return renderPlain(text, 'p');
  }
  const chunks = text.split(URL_SPLIT_RE);
  return chunks.map((chunk, idx) => {
    if (/^https?:\/\//i.test(chunk)) {
      const display = chunk.length > 64 ? `${chunk.slice(0, 56)}…` : chunk;
      return (
        <a
          key={`u-${idx}`}
          href={chunk}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-orig-ext-link"
          title={chunk}
        >
          {display}
        </a>
      );
    }
    return <React.Fragment key={`t-${idx}`}>{renderPlain(chunk, `t-${idx}`)}</React.Fragment>;
  });
}

interface MappedMeritHighlightSpan extends MeritHighlightSpan {
  canonicalStart?: number;
}

function renderTextWithMeritHighlights(
  paraIdx: number,
  text: string,
  query: string,
  meritSpans: MappedMeritHighlightSpan[] | undefined,
  showMeritMarks: boolean,
  meritSummaryTooltip?: string,
  focusedTarget?: { paraIndex: number; start?: number; end?: number; canonicalStart?: number } | null,
  lacunaMode: LacunaDisplayMode = 'compact'
): React.ReactNode {
  if (query.trim() || !showMeritMarks) {
    return renderTextWithQueryHighlight(text, query, null, lacunaMode);
  }
  const effectiveSpans: MappedMeritHighlightSpan[] = meritSpans ? [...meritSpans] : [];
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
        canonicalStart: focusedTarget.canonicalStart ?? focusedTarget.start,
        kind: 'verified',
      });
      effectiveSpans.sort((a, b) => a.start - b.start);
    }
  }
  if (effectiveSpans.length === 0) {
    return renderTextWithQueryHighlight(text, query, null, lacunaMode);
  }
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  effectiveSpans.forEach((sp, i) => {
    const s = Math.max(cursor, Math.min(text.length, sp.start));
    const e = Math.max(s, Math.min(text.length, sp.end));
    if (s > cursor) {
      nodes.push(
        <React.Fragment key={`t-${i}`}>
          {renderLacunaDecoratedSegment(text.slice(cursor, s), `m-${paraIdx}-t-${i}`, lacunaMode)}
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
      if (meritSummaryTooltip) titleParts.push(`精要：${meritSummaryTooltip}`);
      nodes.push(
        <mark
          key={`m-${i}`}
          data-merit-span={`${paraIdx}-${dataSpanStart}`}
          data-merit-object={sp.targetObject}
          className={`orig-merit-mark ${isVerified ? 'is-verified' : ''} ${isFocused ? 'is-focused' : ''}`}
          title={titleParts.join(' · ')}
        >
          {(isVerified || isFocused) && (
            <span className="orig-merit-badge-inline">{inlineBadgeText}</span>
          )}
          {renderLacunaDecoratedSegment(text.slice(s, e), `m-${paraIdx}-s-${i}`, lacunaMode)}
        </mark>
      );
    }
    cursor = e;
  });
  if (cursor < text.length) {
    nodes.push(
      <React.Fragment key="t-end">
        {renderLacunaDecoratedSegment(text.slice(cursor), `m-${paraIdx}-end`, lacunaMode)}
      </React.Fragment>
    );
  }
  return nodes;
}

function sliceMeritSpansForSubrange(
  meritSpans: MappedMeritHighlightSpan[] | undefined,
  subStart: number,
  subEnd: number
): MappedMeritHighlightSpan[] | undefined {
  if (!meritSpans || meritSpans.length === 0) return undefined;
  const out: MappedMeritHighlightSpan[] = [];
  for (const sp of meritSpans) {
    const s = Math.max(subStart, sp.start);
    const e = Math.min(subEnd, sp.end);
    if (e > s) {
      out.push({
        ...sp,
        start: s - subStart,
        end: e - subStart,
        canonicalStart: sp.canonicalStart ?? sp.start,
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

function sliceFocusedTargetForSubrange(
  focusedTarget:
    | { paraIndex: number; start?: number; end?: number; canonicalStart?: number }
    | null
    | undefined,
  paraIdx: number,
  subStart: number,
  subEnd: number
): { paraIndex: number; start?: number; end?: number; canonicalStart?: number } | null {
  if (!focusedTarget || focusedTarget.paraIndex !== paraIdx) return null;
  if (typeof focusedTarget.start !== 'number' || typeof focusedTarget.end !== 'number') {
    return focusedTarget;
  }
  const s = Math.max(subStart, focusedTarget.start);
  const e = Math.min(subEnd, focusedTarget.end);
  if (e <= s) return null;
  return {
    paraIndex: paraIdx,
    start: s - subStart,
    end: e - subStart,
    canonicalStart: focusedTarget.canonicalStart ?? focusedTarget.start,
  };
}

function renderTextWithMantraRangeAndMerits(
  paraIdx: number,
  text: string,
  range: [number, number],
  meritSpans: MappedMeritHighlightSpan[] | undefined,
  showMeritMarks: boolean,
  meritSummaryTooltip: string | undefined,
  focusedTarget:
    | { paraIndex: number; start?: number; end?: number; canonicalStart?: number }
    | null
    | undefined,
  markRefCallback?: (el: HTMLElement | null) => void,
  lacunaMode: LacunaDisplayMode = 'compact'
): React.ReactNode {
  const rStart = Math.max(0, Math.min(text.length, range[0]));
  const rEnd = Math.max(rStart, Math.min(text.length, range[1]));
  const before = text.slice(0, rStart);
  const middle = text.slice(rStart, rEnd);
  const after = text.slice(rEnd);

  return (
    <>
      {before &&
        renderTextWithMeritHighlights(
          paraIdx,
          before,
          '',
          sliceMeritSpansForSubrange(meritSpans, 0, rStart),
          showMeritMarks,
          meritSummaryTooltip,
          sliceFocusedTargetForSubrange(focusedTarget, paraIdx, 0, rStart),
          lacunaMode
        )}
      <mark className="orig-mantra-mark" ref={markRefCallback}>
        {renderTextWithMeritHighlights(
          paraIdx,
          middle,
          '',
          sliceMeritSpansForSubrange(meritSpans, rStart, rEnd),
          showMeritMarks,
          meritSummaryTooltip,
          sliceFocusedTargetForSubrange(focusedTarget, paraIdx, rStart, rEnd),
          lacunaMode
        )}
      </mark>
      {after &&
        renderTextWithMeritHighlights(
          paraIdx,
          after,
          '',
          sliceMeritSpansForSubrange(meritSpans, rEnd, text.length),
          showMeritMarks,
          meritSummaryTooltip,
          sliceFocusedTargetForSubrange(focusedTarget, paraIdx, rEnd, text.length),
          lacunaMode
        )}
    </>
  );
}

type TranslationViewState =
  | { status: 'idle' }
  | { status: 'loading'; lang: ScriptureLangCode; scriptureId: string }
  | { status: 'ready'; data: ScriptureTranslationFile }
  | { status: 'unavailable'; reason: string; lang: ScriptureLangCode; scriptureId: string | null }
  | { status: 'error'; message: string; lang: ScriptureLangCode; scriptureId: string };

function buildInitialTranslationState(
  initialResult: ScriptureTranslationLoadResult | null | undefined,
  lang: ScriptureLangCode,
  scriptureId: string | null,
  initialManifest?: TranslationManifest | null
): TranslationViewState {
  if (initialResult) {
    if (initialResult.status === 'ready') {
      return { status: 'ready', data: initialResult.data };
    }
    if (initialResult.status === 'unavailable') {
      return { status: 'unavailable', reason: initialResult.reason, lang, scriptureId };
    }
    return {
      status: 'error',
      message: initialResult.message,
      lang,
      scriptureId: scriptureId || '',
    };
  }
  if (isStaticDbScriptureLangCode(lang) && initialManifest !== undefined) {
    if (!scriptureId) {
      return { status: 'unavailable', reason: 'non-cbeta-source', lang, scriptureId: null };
    }
    if (
      initialManifest !== null &&
      !getAvailableLanguagesForScripture(initialManifest, scriptureId).includes(lang)
    ) {
      return { status: 'unavailable', reason: 'not-in-manifest', lang, scriptureId };
    }
  }
  return { status: 'idle' };
}

const InlineOriginalTextPanelInner: React.FC<InlineOriginalTextPanelProps> = ({
  entry,
  mode = 'inline',
  onOpenModal,
  allEntries = [],
  onOpenWikiLinkEntry,
  meritProfile: externalMeritProfile,
  meritIndex: externalMeritIndex,
  meritJumpTarget,
  onHeaderMetaChange,
  initialLoadedSource,
  initialLanguage,
  initialBilingual,
  initialManifest,
  initialTranslationResult,
}) => {
  const sources = useMemo(() => collectEntrySources(entry), [entry]);
  const firstReadable = useMemo(() => {
    const idx = sources.findIndex((s) => s.exists);
    return idx >= 0 ? idx : 0;
  }, [sources]);

  const [selected, setSelected] = useState<number>(firstReadable);
  const [loaded, setLoaded] = useState<UniversalLoadedSource | null>(
    () => initialLoadedSource ?? null
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [scopeMode, setScopeMode] = useState<'section' | 'full'>('full');
  const [inTextQuery, setInTextQuery] = useState<string>('');
  const deferredInTextQuery = useDeferredValue(inTextQuery);
  const compiledQueryRe = useMemo(
    () => buildQueryRegex(deferredInTextQuery),
    [deferredInTextQuery]
  );
  const [fontScale, setFontScale] = useState<'sm' | 'md' | 'lg'>('md');
  const [paraLimit, setParaLimit] = useState<number>(INITIAL_PARA_LIMIT);
  const [copied, setCopied] = useState<boolean>(false);
  const [lacunaDisplayMode, setLacunaDisplayMode] = useState<LacunaDisplayMode>('compact');
  const [localMeritState, setLocalMeritState] = useState<{
    entryId: string;
    profile: ScriptureMeritProfile | null;
  } | null>(null);
  const [localCanonMeritState, setLocalCanonMeritState] = useState<{
    canonId: string;
    profile: ScriptureMeritProfile | null;
  } | null>(null);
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
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [lightboxZoomed, setLightboxZoomed] = useState<boolean>(false);
  const [showAllFolios, setShowAllFolios] = useState<boolean>(false);
  const [failedFolioUrls, setFailedFolioUrls] = useState<Record<string, boolean>>({});
  const [lightboxFailedUrls, setLightboxFailedUrls] = useState<Record<string, boolean>>({});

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

  const ref = sources[selected] || sources[0];
  const parsedActiveCbeta = useMemo(() => {
    if (!ref || !ref.exists) return null;
    if (ref.kind !== 'cbeta' && ref.kind !== 'canon-gz') return null;
    return parseCanonicalScriptureId(ref.id);
  }, [ref]);
  const activeCbetaScriptureId = parsedActiveCbeta?.canonId ?? null;

  const [translationState, setTranslationState] = useState<TranslationViewState>(() =>
    buildInitialTranslationState(
      initialTranslationResult,
      initialLanguage ?? loadScriptureLang(),
      activeCbetaScriptureId,
      initialManifest
    )
  );

  const bodyContainerRef = useRef<HTMLDivElement | null>(null);
  const markRef = useRef<HTMLElement | null>(null);
  const lastJumpMeritNonceRef = useRef<number>(0);
  const meritScrollTimerRef = useRef<number | null>(null);
  const matchScrollTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const translationReqIdRef = useRef<number>(0);
  const skipFirstSourceLoadRef = useRef<boolean>(Boolean(initialLoadedSource));
  const skipFirstTranslationLoadRef = useRef<boolean>(Boolean(initialTranslationResult));
  const loadedTranslationKeyRef = useRef<string | null>(
    initialTranslationResult?.status === 'ready'
      ? `${initialTranslationResult.data.id}::${initialTranslationResult.data.lang}`
      : null
  );

  // Unmount cleanup for ref-held timers
  useEffect(() => {
    return () => {
      if (meritScrollTimerRef.current !== null) {
        window.clearTimeout(meritScrollTimerRef.current);
        meritScrollTimerRef.current = null;
      }
      if (matchScrollTimerRef.current !== null) {
        window.clearTimeout(matchScrollTimerRef.current);
        matchScrollTimerRef.current = null;
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  // Keep selectedLang and bilingual synchronized across simultaneous reader/modal views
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

  // Load static pre-built translation manifest once on mount (unless preloaded)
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

  useEffect(() => {
    if (externalMeritProfile !== undefined || externalMeritIndex !== undefined) return;
    let cancelled = false;
    const targetEntryId = entry.id;
    loadMeritsEntry(targetEntryId, entry.provenance.cbetaId)
      .then((profile) => {
        if (!cancelled) setLocalMeritState({ entryId: targetEntryId, profile });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [externalMeritProfile, externalMeritIndex, entry.id, entry.provenance.cbetaId]);

  const staticResolvedMeritProfile = useMemo(
    () =>
      externalMeritProfile !== undefined
        ? externalMeritProfile
        : externalMeritIndex
        ? lookupFullMerit(externalMeritIndex, entry.id, entry.provenance.cbetaId)
        : localMeritState?.entryId === entry.id
        ? localMeritState.profile
        : null,
    [externalMeritProfile, externalMeritIndex, localMeritState, entry.id, entry.provenance.cbetaId]
  );

  useEffect(() => {
    if (externalMeritIndex || ref?.kind !== 'cbeta' || !staticResolvedMeritProfile?.hasMerits) return;
    const targetCanonId = ref.id;
    if (localCanonMeritState?.canonId === targetCanonId) return;
    let cancelled = false;
    loadMeritsEntry(targetCanonId, targetCanonId)
      .then((profile) => {
        if (!cancelled) setLocalCanonMeritState({ canonId: targetCanonId, profile });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [externalMeritIndex, ref, staticResolvedMeritProfile?.hasMerits, localCanonMeritState?.canonId]);

  useEffect(() => {
    setSelected(firstReadable);
    setScopeMode('full');
    setInTextQuery('');
    setParaLimit(INITIAL_PARA_LIMIT);
    setMeritCursor(0);
    setFocusedMeritTarget(null);
    setPendingMeritScroll(null);
    setLightboxIndex(null);
    setLightboxZoomed(false);
    setShowAllFolios(false);
    setFailedFolioUrls({});
    setLightboxFailedUrls({});
  }, [entry.id, firstReadable, entry.verses.length]);
  const hasDharani = entry.verses.length > 0;
  const isCanonSutra = entry.id.startsWith('canon-scripture-');
  const entryHasOwnSanskrit = useMemo(() => hasEntryCompleteOriginalSanskrit(entry), [entry]);

  const alternateCbetaTabIndex = useMemo(() => {
    if (activeCbetaScriptureId) return -1;
    return sources.findIndex(
      (s) =>
        s.exists &&
        (s.kind === 'cbeta' || s.kind === 'canon-gz') &&
        parseCanonicalScriptureId(s.id) !== null
    );
  }, [activeCbetaScriptureId, sources]);

  useEffect(() => {
    if (skipFirstSourceLoadRef.current) {
      skipFirstSourceLoadRef.current = false;
      return;
    }
    let cancelled = false;
    setLoaded(null);
    setError(null);
    setLacunaDisplayMode('compact');
    setMeritCursor(0);
    setFocusedMeritTarget(null);
    setPendingMeritScroll(null);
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

  const availableLanguages = useMemo(
    () =>
      activeCbetaScriptureId
        ? getAvailableLanguagesForScripture(manifest, activeCbetaScriptureId)
        : [],
    [manifest, activeCbetaScriptureId]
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

    if (!activeCbetaScriptureId) {
      loadedTranslationKeyRef.current = null;
      setTranslationState({
        status: 'unavailable',
        reason: 'non-cbeta-source',
        lang: selectedLang,
        scriptureId: null,
      });
      return;
    }

    // Wait for initial manifest lookup to settle before firing mirror shard fetches
    if (!manifestSettled && translationRetryNonce === 0) {
      setTranslationState({
        status: 'loading',
        lang: selectedLang,
        scriptureId: activeCbetaScriptureId,
      });
      return;
    }

    // If manifest is loaded and confirms absence (and user did not click manual retry),
    // report honest unavailable immediately without issuing noisy 404 fetches.
    if (
      manifest !== null &&
      translationRetryNonce === 0 &&
      !getAvailableLanguagesForScripture(manifest, activeCbetaScriptureId).includes(selectedLang)
    ) {
      loadedTranslationKeyRef.current = null;
      setTranslationState({
        status: 'unavailable',
        reason: 'not-in-manifest',
        lang: selectedLang,
        scriptureId: activeCbetaScriptureId,
      });
      return;
    }

    const targetKey = `${activeCbetaScriptureId}::${selectedLang}`;
    if (loadedTranslationKeyRef.current === targetKey && translationRetryNonce === 0) {
      return;
    }

    setTranslationState({
      status: 'loading',
      lang: selectedLang,
      scriptureId: activeCbetaScriptureId,
    });

    loadScriptureTranslation(activeCbetaScriptureId, selectedLang)
      .then((res) => {
        if (cancelled || reqId !== translationReqIdRef.current) return;
        if (res.status === 'ready') {
          if (res.data.id === activeCbetaScriptureId && res.data.lang === selectedLang) {
            loadedTranslationKeyRef.current = targetKey;
            setTranslationState({ status: 'ready', data: res.data });
          } else {
            loadedTranslationKeyRef.current = null;
            setTranslationState({
              status: 'error',
              message: '静态译本元数据与当前经卷不匹配',
              lang: selectedLang,
              scriptureId: activeCbetaScriptureId,
            });
          }
        } else if (res.status === 'unavailable') {
          loadedTranslationKeyRef.current = null;
          setTranslationState({
            status: 'unavailable',
            reason: res.reason,
            lang: selectedLang,
            scriptureId: activeCbetaScriptureId,
          });
        } else {
          loadedTranslationKeyRef.current = null;
          setTranslationState({
            status: 'error',
            message: res.message,
            lang: selectedLang,
            scriptureId: activeCbetaScriptureId,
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
          scriptureId: activeCbetaScriptureId,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activeCbetaScriptureId, selectedLang, manifest, manifestSettled, translationRetryNonce]);

  const activeLangMeta = useMemo(
    () => getScriptureLanguageMetaOrDefault(selectedLang),
    [selectedLang]
  );

  const activeTranslation = useMemo(() => {
    if (translationState.status !== 'ready') return null;
    if (translationState.data.lang !== selectedLang) return null;
    if (!activeCbetaScriptureId || translationState.data.id !== activeCbetaScriptureId) {
      return null;
    }
    return translationState.data;
  }, [translationState, selectedLang, activeCbetaScriptureId]);

  const isShowingTranslation = Boolean(!activeLangMeta.isInstant && activeTranslation);

  const origHtmlLang =
    loaded?.lang === 'sa-Latn' ? 'sa-Latn' : loaded?.lang === 'bo' ? 'bo' : 'zh-Hant';

  const isClassicalChineseSource = loaded
    ? loaded.lang === 'zh-Hant'
    : Boolean(
        !ref ||
          ref.kind === 'cbeta' ||
          ref.kind === 'canon-gz' ||
          ref.kind === 'bkkbooks-yaml' ||
          ref.langHint === 'zh-Hant'
      );

  const isShowingSimplified = selectedLang === 'lzh-Hans' && isClassicalChineseSource;

  // Lazy-load per-script Noto font stylesheet only when a non-Latin translation language is selected
  useEffect(() => {
    ensureScriptFontLoaded(selectedLang);
  }, [selectedLang]);

  // Notify enclosing OriginalFullTextModal of active title, lang & RTL direction
  useEffect(() => {
    if (!onHeaderMetaChange) return;
    if (isShowingTranslation && activeTranslation) {
      onHeaderMetaChange({
        title: activeTranslation.title || entry.titleZh,
        lang: activeLangMeta.htmlLang,
        dir: activeLangMeta.dir,
      });
    } else if (isShowingSimplified) {
      onHeaderMetaChange({
        title: convertTradToSimp(entry.titleZh),
        lang: 'zh-Hans',
        dir: 'ltr',
      });
    } else {
      onHeaderMetaChange({
        title: entry.titleZh,
        lang: origHtmlLang,
        dir: 'ltr',
      });
    }
  }, [
    onHeaderMetaChange,
    isShowingTranslation,
    activeTranslation,
    isShowingSimplified,
    activeLangMeta,
    entry.titleZh,
    origHtmlLang,
  ]);

  // Keyboard navigation (Escape / ArrowLeft / ArrowRight) for Folio Lightbox
  useEffect(() => {
    if (lightboxIndex === null || !loaded?.folios || loaded.folios.length === 0) return;
    if (typeof window === 'undefined') return;
    const total = loaded.folios.length;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setLightboxIndex(null);
        setLightboxZoomed(false);
      } else if (e.key === 'ArrowLeft' && total > 1) {
        e.preventDefault();
        e.stopPropagation();
        setLightboxIndex((prev) => (prev === null ? null : (prev - 1 + total) % total));
        setLightboxZoomed(false);
      } else if (e.key === 'ArrowRight' && total > 1) {
        e.preventDefault();
        e.stopPropagation();
        setLightboxIndex((prev) => (prev === null ? null : (prev + 1) % total));
        setLightboxZoomed(false);
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [lightboxIndex, loaded?.folios]);

  const alignedParagraphs = useMemo(() => {
    if (!loaded || !isShowingTranslation || !activeTranslation) return null;
    return alignScriptureParagraphs(loaded.paragraphs, activeTranslation.paragraphs);
  }, [loaded, isShowingTranslation, activeTranslation]);

  // Lazy per-paragraph traditional->simplified cache: converts ONLY rendered/searched paragraphs on demand
  const simplifiedCache = useMemo(
    () => (loaded && isShowingSimplified ? new Map<number, string>() : null),
    [loaded, isShowingSimplified]
  );

  const getSimplifiedParaText = (idx: number, rawText: string): string => {
    if (!simplifiedCache) return rawText;
    const hit = simplifiedCache.get(idx);
    if (hit !== undefined) return hit;
    const conv = convertTradToSimp(rawText);
    simplifiedCache.set(idx, conv);
    return conv;
  };

  const located = useMemo(
    () => (loaded && ref ? locateEntrySectionInParagraphs(entry, ref, loaded.paragraphs) : null),
    [loaded, ref, entry]
  );

  const lacunaStats = useMemo(
    () =>
      loaded
        ? countCbetaLacunaStats(loaded.paragraphs)
        : { runCount: 0, charCount: 0, maxRunLength: 0 },
    [loaded]
  );

  const liveOriginalMeritRecognition = useMemo(() => {
    if (!loaded || loaded.paragraphs.length === 0) return null;
    const sourceId = ref?.id ?? entry.provenance.cbetaId ?? entry.id;
    const bareCid = extractBareCbetaId(sourceId);
    const isSharedCompendiumSubEntry =
      !isCanonSutra &&
      !staticResolvedMeritProfile?.hasMerits &&
      Boolean(bareCid && SHARED_COMPENDIUM_CIDS.has(bareCid));
    if (isSharedCompendiumSubEntry) return null;
    const sourceLang = loaded.lang === 'zh-Hant' ? 'lzh' : loaded.lang;
    return recognizeLiveScriptureMerits(loaded.paragraphs, {
      sourceId,
      title: loaded.title || entry.titleZh,
      sourceLang,
      staticProfile: staticResolvedMeritProfile,
    });
  }, [loaded, ref?.id, entry.provenance.cbetaId, entry.id, entry.titleZh, isCanonSutra, staticResolvedMeritProfile]);

  const resolvedMeritProfile =
    liveOriginalMeritRecognition &&
    (liveOriginalMeritRecognition.profile.hasMerits ||
      liveOriginalMeritRecognition.profile.provenance === 'rule-non-merit-genre')
      ? liveOriginalMeritRecognition.profile
      : staticResolvedMeritProfile;

  // HARD INVARIANT (M2 boundary): Keep merit verification strictly anchored to canonical original paragraphs!
  const meritMatches = useMemo(() => {
    if (!loaded) return null;
    if (
      liveOriginalMeritRecognition &&
      liveOriginalMeritRecognition.matches.sentences.length > 0
    ) {
      return liveOriginalMeritRecognition.matches;
    }
    if (!resolvedMeritProfile?.hasMerits) return null;
    const sourceId = ref?.id ?? entry.provenance.cbetaId ?? entry.id;
    const sourceLang = loaded.lang === 'zh-Hant' ? 'lzh' : loaded.lang;
    const direct = findMeritMatchesInParagraphs(loaded.paragraphs, resolvedMeritProfile, {
      sourceId,
      sourceLang,
    });
    if (direct.sentences.length > 0) return direct;
    if (ref?.kind === 'cbeta') {
      const canonProfile = externalMeritIndex
        ? lookupFullMerit(externalMeritIndex, ref.id, ref.id)
        : localCanonMeritState?.canonId === ref.id
        ? localCanonMeritState.profile
        : null;
      if (canonProfile?.hasMerits) {
        const canonMatches = findMeritMatchesInParagraphs(loaded.paragraphs, canonProfile, {
          sourceId: ref.id,
          sourceLang,
        });
        if (canonMatches.sentences.length > 0) return canonMatches;
      }
    }
    return direct;
  }, [
    loaded,
    liveOriginalMeritRecognition,
    resolvedMeritProfile,
    ref,
    entry.provenance.cbetaId,
    entry.id,
    externalMeritIndex,
    localCanonMeritState,
  ]);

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

  const effectiveScope = canUseSectionSlice && !deferredInTextQuery.trim() ? scopeMode : 'full';

  useEffect(() => {
    if (effectiveScope === 'full' && located && located.firstPara >= paraLimit) {
      setParaLimit(located.firstPara + 80);
    }
  }, [effectiveScope, located, paraLimit]);

  const scrollToMatch = () => {
    if (effectiveScope === 'full' && located && located.firstPara >= paraLimit) {
      setParaLimit(located.firstPara + 80);
    }
    if (matchScrollTimerRef.current !== null) {
      window.clearTimeout(matchScrollTimerRef.current);
    }
    matchScrollTimerRef.current = window.setTimeout(() => {
      matchScrollTimerRef.current = null;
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
    if (!meritMatches || meritMatches.sentences.length === 0) return;
    const len = meritMatches.sentences.length;
    const nextCursor = (meritCursor + delta + len) % len;
    const sent = meritMatches.sentences[nextCursor];
    jumpToMeritSentence(sent.paraIndex, nextCursor, sent.start, sent.end);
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
      const firstSent = meritMatches.sentences[0];
      targetPara = firstSent ? firstSent.paraIndex : -1;
      targetStart = firstSent?.start;
      targetEnd = firstSent?.end;
    }
    if (targetPara >= 0 && targetPara < loaded.paragraphs.length) {
      const idxInList = meritMatches
        ? Math.max(
            0,
            meritMatches.sentences.findIndex(
              (s) =>
                s.paraIndex === targetPara &&
                (targetStart === undefined || s.start === targetStart)
            )
          )
        : 0;
      jumpToMeritSentence(targetPara, idxInList, targetStart, targetEnd);
    }
  }, [meritJumpTarget, loaded, meritMatches]);

  const filteredIndexedParagraphs = useMemo(() => {
    if (!loaded) return [];
    const q = deferredInTextQuery.trim().toLowerCase();
    const qLit = q ? normalizeLiteralSearchText(q) : '';
    const out: Array<{ p: CbetaFullParagraph; idx: number }> = [];

    const startIdx = effectiveScope === 'section' && located ? located.sectionStart : 0;
    const endIdx =
      effectiveScope === 'section' && located ? located.sectionEnd : loaded.paragraphs.length;

    for (let idx = startIdx; idx < endIdx; idx++) {
      const p = loaded.paragraphs[idx];
      if (!p) continue;
      if (q) {
        const phText =
          alignedParagraphs && activeTranslation
            ? getDharaniPhoneticSearchText(
                getDharaniPhoneticEntry(activeTranslation.dharaniPhonetics, idx)
              )
            : '';
        const extra = `${p.siddhamLine || ''} ${p.cbetaIastLine || ''} ${phText}`;
        let hay: string;
        if (alignedParagraphs) {
          const transText = alignedParagraphs[idx]?.displayText ?? p.text;
          hay = bilingual ? `${transText} ${p.text} ${extra}` : `${transText} ${extra}`;
        } else if (simplifiedCache) {
          hay = `${getSimplifiedParaText(idx, p.text)} ${p.text} ${extra}`;
        } else {
          hay = `${p.text} ${extra}`;
        }
        if (
          !hay.toLowerCase().includes(q) &&
          (!qLit || !normalizeLiteralSearchText(hay).includes(qLit))
        ) {
          continue;
        }
      }
      out.push({ p, idx });
    }
    return out;
  }, [
    loaded,
    located,
    effectiveScope,
    deferredInTextQuery,
    alignedParagraphs,
    simplifiedCache,
    bilingual,
    activeTranslation,
  ]);

  // Obsidian-style smart [[梵文陀罗尼双链]] for Chinese sutras & non-Sanskrit iconography/manuscript witnesses
  const shouldEnableSanskritWikiLinks = Boolean(
    onOpenWikiLinkEntry &&
      allEntries.length > 0 &&
      loaded &&
      (loaded.lang === 'zh-Hant' || loaded.lang === 'bo' || loaded.lang === 'multi') &&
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

  // Ref-held timer prevents clearing pendingMeritScroll from canceling the scroll timeout
  useEffect(() => {
    if (!pendingMeritScroll || !loaded) return;
    const isRendered = displayedParagraphs.some((x) => x.idx === pendingMeritScroll.paraIndex);
    if (!isRendered) return;
    const target = pendingMeritScroll;
    setPendingMeritScroll(null);
    if (meritScrollTimerRef.current !== null) {
      window.clearTimeout(meritScrollTimerRef.current);
    }
    meritScrollTimerRef.current = window.setTimeout(() => {
      meritScrollTimerRef.current = null;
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

  const datasetVersionBadge = formatDatasetVersionBadge(manifest?.version);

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
              {renderTextWithQueryHighlight(ph.localScript, inTextQuery)}
            </span>
          </div>
        )}
        {showSeparateIast && (
          <div className="scripture-dharani-phonetic-row is-iast">
            <span className="scripture-dharani-phonetic-label" dir="auto">
              {iastLabelText}
            </span>
            <span className="scripture-dharani-phonetic-val" lang="sa-Latn">
              {renderTextWithQueryHighlight(ph.sanskritIast, inTextQuery)}
            </span>
          </div>
        )}
        {ph.ipa.trim() && (
          <div className="scripture-dharani-phonetic-row is-ipa">
            <span className="scripture-dharani-phonetic-label">IPA</span>
            <span className="scripture-dharani-phonetic-val">
              {renderTextWithQueryHighlight(ph.ipa, inTextQuery)}
            </span>
          </div>
        )}
      </div>
    );
  };

  const handleCopyDisplayedText = async () => {
    if (!loaded) return;
    const targetList = buildDisplayedScriptureCopyText({
      title: isShowingTranslation && activeTranslation ? activeTranslation.title : undefined,
      byline: isShowingTranslation && activeTranslation ? activeTranslation.byline : undefined,
      langCode: selectedLang,
      langLabelZh: activeLangMeta.zhName,
      bilingual,
      isShowingTranslation,
      dharaniPhonetics: isShowingTranslation ? activeTranslation?.dharaniPhonetics : null,
      paragraphs: filteredIndexedParagraphs.map(({ p, idx }) => {
        const kind: 'h' | 't' | 'd' =
          p.kind === 'head' ? 'h' : p.kind === 'dharani' ? 'd' : 't';
        const displayText = alignedParagraphs
          ? (alignedParagraphs[idx]?.displayText ?? p.text)
          : simplifiedCache
            ? getSimplifiedParaText(idx, p.text)
            : p.text;
        return {
          idx,
          kind,
          originalText: p.text,
          displayText,
          siddhamLine: p.siddhamLine,
          cbetaIastLine: p.cbetaIastLine,
        };
      }),
    });
    let copiedOk = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(targetList);
        copiedOk = true;
      }
    } catch {
      copiedOk = false;
    }
    if (!copiedOk && typeof document !== 'undefined') {
      try {
        const ta = document.createElement('textarea');
        ta.value = targetList;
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

  const canReciteChinese = Boolean(
    loaded &&
      loaded.paragraphs.length > 0 &&
      (isClassicalChineseSource || (isShowingTranslation && selectedLang === 'zh-modern'))
  );

  const reciteParagraphs = useMemo(() => {
    if (!canReciteChinese || !loaded) return [];
    const useModernZh = isShowingTranslation && selectedLang === 'zh-modern' && !bilingual;
    return filteredIndexedParagraphs.map(({ p, idx }) => ({
      index: idx,
      kind: p.kind,
      text:
        useModernZh && alignedParagraphs?.[idx]?.displayText
          ? alignedParagraphs[idx].displayText
          : p.text,
    }));
  }, [
    canReciteChinese,
    loaded,
    isShowingTranslation,
    selectedLang,
    bilingual,
    filteredIndexedParagraphs,
    alignedParagraphs,
  ]);

  const hanRecite = useHanSutraRecitation({
    scriptureId: `orig:${activeCbetaScriptureId || ref?.id || entry.id}`,
    scriptureTitle: loaded?.title || entry.titleZh,
    paragraphs: reciteParagraphs,
    enabled: canReciteChinese,
    scrollContainerRef: bodyContainerRef,
    paraAttrName: 'data-orig-para',
  });

  const exportBookMeta = useMemo(
    () =>
      canReciteChinese && reciteParagraphs.length > 0
        ? {
            title: loaded?.title || entry.titleZh,
            subtitle: [
              loaded?.byline || entry.translatorZh,
              activeCbetaScriptureId ? `CBETA ${activeCbetaScriptureId}` : entry.taishoNo,
            ]
              .filter(Boolean)
              .join(' · '),
            provenanceBadge: activeCbetaScriptureId || entry.taishoNo || '梵音宝典',
            paragraphs: reciteParagraphs,
          }
        : undefined,
    [
      canReciteChinese,
      loaded?.title,
      loaded?.byline,
      entry.titleZh,
      entry.translatorZh,
      entry.taishoNo,
      activeCbetaScriptureId,
      reciteParagraphs,
    ]
  );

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
                aria-label="检索本篇经文"
                placeholder={
                  isShowingTranslation
                    ? `检索${activeLangMeta.zhName}译文…`
                    : '检索本篇原文…'
                }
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
            <ScriptureLanguageSwitcher
              selectedLang={selectedLang}
              onSelectLang={handleSelectLang}
              bilingual={bilingual}
              onToggleBilingual={handleToggleBilingual}
              scriptureId={activeCbetaScriptureId}
              availableLanguages={availableLanguages}
              manifestLoading={manifestLoading}
              manifestUnavailable={manifestSettled && !manifestLoading && manifest === null}
              translationLoading={translationState.status === 'loading'}
              isClassicalChineseSource={isClassicalChineseSource}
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

            {meritMatches && meritMatches.sentences.length > 0 && (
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
                    功德原句 ({meritMatches.sentences.length}处)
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
        <div className="inline-folio-panel" aria-label="馆藏高清图版与图像标注预览">
          <div className="inline-folio-panel-head">
            <span className="inline-folio-panel-title">
              <Images size={15} />
              <span>馆藏高清图版预览（共 {loaded.folios.length} 幅 · 点击放大精览）</span>
            </span>
            {loaded.folios.length > 12 && (
              <button
                type="button"
                className="btn-scholarly"
                style={{ padding: '0.2rem 0.55rem', fontSize: '0.74rem' }}
                onClick={() => setShowAllFolios((v) => !v)}
              >
                {showAllFolios ? '收起部分图版' : `展开全部 ${loaded.folios.length} 幅图版`}
              </button>
            )}
          </div>
          <div className="inline-folio-strip">
            {(showAllFolios ? loaded.folios : loaded.folios.slice(0, 12)).map((f, idx) => {
              const failed = Boolean(failedFolioUrls[f.imageUrl]);
              return (
                <button
                  key={`${f.imageUrl}-${idx}`}
                  type="button"
                  className="inline-folio-thumb"
                  onClick={() => {
                    if (failed) {
                      const extUrl = f.viewerUrl || f.fullImageUrl || f.imageUrl;
                      if (extUrl && typeof window !== 'undefined') {
                        window.open(extUrl, '_blank', 'noopener,noreferrer');
                      }
                      return;
                    }
                    setLightboxIndex(idx);
                    setLightboxZoomed(false);
                  }}
                  title={f.captionZh ? `${f.label} — ${f.captionZh}` : f.label}
                >
                  <div className="inline-folio-img-wrap">
                    {failed ? (
                      <div className="inline-folio-fallback">
                        <div>原库图版加载受限</div>
                        <div>点击打开高清源图 ↗</div>
                      </div>
                    ) : (
                      <>
                        <img
                          src={f.imageUrl}
                          alt={f.label}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={() =>
                            setFailedFolioUrls((prev) => ({ ...prev, [f.imageUrl]: true }))
                          }
                        />
                        <span className="inline-folio-zoom-pill">
                          <ZoomIn size={11} />
                          <span>放大</span>
                        </span>
                      </>
                    )}
                  </div>
                  <span className="inline-folio-label">{f.label}</span>
                  {f.captionZh && <span className="inline-folio-caption">{f.captionZh}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {lightboxIndex !== null && loaded?.folios && loaded.folios[lightboxIndex] && (() => {
        const activeFolio = loaded.folios[lightboxIndex];
        const totalFolios = loaded.folios.length;
        const zoomUrl = activeFolio.fullImageUrl || activeFolio.imageUrl;
        const lightboxImgFailed = Boolean(lightboxFailedUrls[zoomUrl]);
        return (
          <div
            className="folio-lightbox-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={activeFolio.label}
            onClick={() => {
              setLightboxIndex(null);
              setLightboxZoomed(false);
            }}
          >
            <div className="folio-lightbox-dialog" onClick={(e) => e.stopPropagation()}>
              <div className="folio-lightbox-header">
                <div className="folio-lightbox-title" title={activeFolio.label}>
                  {activeFolio.label}（{lightboxIndex + 1} / {totalFolios}）
                </div>
                <div className="folio-lightbox-actions">
                  {totalFolios > 1 && (
                    <>
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ padding: '0.24rem 0.5rem', fontSize: '0.75rem' }}
                        onClick={() => {
                          setLightboxIndex((lightboxIndex - 1 + totalFolios) % totalFolios);
                          setLightboxZoomed(false);
                        }}
                        aria-label="上一幅图版"
                      >
                        <ChevronLeft size={14} />
                      </button>
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ padding: '0.24rem 0.5rem', fontSize: '0.75rem' }}
                        onClick={() => {
                          setLightboxIndex((lightboxIndex + 1) % totalFolios);
                          setLightboxZoomed(false);
                        }}
                        aria-label="下一幅图版"
                      >
                        <ChevronRight size={14} />
                      </button>
                    </>
                  )}
                  {!lightboxImgFailed && (
                    <button
                      type="button"
                      className="btn-scholarly"
                      style={{ padding: '0.24rem 0.55rem', fontSize: '0.75rem' }}
                      onClick={() => setLightboxZoomed((z) => !z)}
                    >
                      {lightboxZoomed ? <ZoomOut size={13} /> : <ZoomIn size={13} />}
                      <span>{lightboxZoomed ? '适应窗口' : '高清放大'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-scholarly"
                    style={{ padding: '0.24rem 0.5rem', fontSize: '0.75rem' }}
                    onClick={() => {
                      setLightboxIndex(null);
                      setLightboxZoomed(false);
                    }}
                    aria-label="关闭图版预览"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
              <div className="folio-lightbox-stage">
                {lightboxImgFailed ? (
                  <div className="inline-folio-fallback" style={{ padding: '2rem 1.5rem' }}>
                    <div>高清图版加载受限（上游馆藏站点可能存在防盗链或网络超时）</div>
                    <div>请点击下方按钮在新标签页打开高清原图或源库官方浏览器</div>
                  </div>
                ) : (
                  <img
                    src={zoomUrl}
                    alt={activeFolio.label}
                    referrerPolicy="no-referrer"
                    className={`folio-lightbox-img ${lightboxZoomed ? 'is-zoomed' : ''}`}
                    onClick={() => setLightboxZoomed((z) => !z)}
                    onError={() =>
                      setLightboxFailedUrls((prev) => ({ ...prev, [zoomUrl]: true }))
                    }
                  />
                )}
              </div>
              <div className="folio-lightbox-footer">
                <span>{activeFolio.captionZh || '点击图片可切换原尺寸放大精览'}</span>
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <a
                    href={zoomUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-scholarly"
                    style={{ padding: '0.22rem 0.55rem', fontSize: '0.74rem' }}
                  >
                    <ExternalLink size={12} />
                    <span>新标签打开高清原图</span>
                  </a>
                  {activeFolio.viewerUrl && activeFolio.viewerUrl !== zoomUrl && (
                    <a
                      href={activeFolio.viewerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-scholarly primary"
                      style={{ padding: '0.22rem 0.55rem', fontSize: '0.74rem' }}
                    >
                      <ExternalLink size={12} />
                      <span>源库官方浏览器</span>
                    </a>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {canReciteChinese && hanRecite.barVisible && (
        <HanSutraRecitationBar
          playback={hanRecite.playback}
          isThisScriptureActive={hanRecite.isThisScriptureActive}
          onTogglePlay={hanRecite.togglePlay}
          onClose={hanRecite.closeBar}
        />
      )}

      {loaded && (
        <div
          ref={bodyContainerRef}
          className={`inline-original-body is-font-${fontScale} ${
            isShowingTranslation ? 'scripture-translated-body' : ''
          }`}
          lang={
            isShowingTranslation && !bilingual
              ? activeLangMeta.htmlLang
              : isShowingSimplified
                ? 'zh-Hans'
                : origHtmlLang
          }
          dir={isShowingTranslation && !bilingual ? activeLangMeta.dir : 'ltr'}
          data-scripture-lang={
            isShowingTranslation ? selectedLang : isShowingSimplified ? 'lzh-Hans' : 'original'
          }
        >
          {/* Non-Han notice when lzh-Hans is selected */}
          {selectedLang === 'lzh-Hans' && !isClassicalChineseSource && (
            <div className="scripture-translation-unavailable" role="status" dir="ltr">
              <div className="scripture-translation-unavailable-text">
                <strong>「原典简体」仅适用于汉文底本：</strong>
                当前底本为非汉文原典（{ref?.sourceBadgeZh || origHtmlLang}），已为您原样保留原文。
              </div>
              <button
                type="button"
                className="scripture-translation-reset-btn"
                onClick={() => handleSelectLang('original')}
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>返回原典原文</span>
              </button>
            </div>
          )}

          {/* Static Translation Loading Banner */}
          {translationState.status === 'loading' && (
            <div className="scripture-translation-loading" role="status" dir="ltr">
              <Loader2 size={14} className="spin-icon" aria-hidden="true" />
              <span>
                正在从静态学术译本库加载「{activeLangMeta.zhName}（{activeLangMeta.nativeName}）」…
              </span>
            </div>
          )}

          {/* Honest Static-DB Unavailable Banner (ZERO dynamic API calls) */}
          {translationState.status === 'unavailable' && !activeLangMeta.isInstant && (
            <div className="scripture-translation-unavailable" role="status" dir="ltr">
              <div className="scripture-translation-unavailable-text">
                <strong>
                  暂未收录「{activeLangMeta.zhName}（{activeLangMeta.nativeName}）」静态译本：
                </strong>
                {activeCbetaScriptureId ? (
                  <>
                    经卷 <code>{activeCbetaScriptureId}</code> 尚未纳入该语种的离线静态学术译本库，下方仍为您提供原典原文阅读。
                  </>
                ) : (
                  <>
                    当前标签为非 CBETA 汉文底本（{ref?.sourceBadgeZh || ref?.id}），离线静态译本库仅对应 CBETA 汉文大藏经卷目，下方仍保留原典原文。
                  </>
                )}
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
                {!activeCbetaScriptureId && alternateCbetaTabIndex >= 0 && (
                  <button
                    type="button"
                    className="btn-scholarly"
                    onClick={() => setSelected(alternateCbetaTabIndex)}
                  >
                    切换至 CBETA 整卷 ({sources[alternateCbetaTabIndex].id})
                  </button>
                )}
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

          {/* Static Translation Load Error Banner */}
          {translationState.status === 'error' && !activeLangMeta.isInstant && (
            <div className="scripture-translation-unavailable is-error" role="status" dir="ltr">
              <div className="scripture-translation-unavailable-text">
                <strong>
                  加载「{activeLangMeta.zhName}」静态译本失败：
                </strong>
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

          {/* Academic Static Translation Title, Byline & Provenance Banner */}
          {isShowingTranslation && activeTranslation && (
            <>
              <div
                className="orig-trans-header"
                lang={activeLangMeta.htmlLang}
                dir={activeLangMeta.dir}
              >
                <h2 className="orig-trans-title">{activeTranslation.title}</h2>
                {activeTranslation.byline && (
                  <div className="orig-trans-byline">{activeTranslation.byline}</div>
                )}
              </div>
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
                  段落 1:1 对齐 · 咒段保留原音不翻
                </span>
              </div>
            </>
          )}

          {effectiveScope === 'section' && located && (
            <div className="orig-section-context-note" dir="ltr">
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

          {lacunaStats.charCount > 0 && (!isShowingTranslation || bilingual) && (
            <OriginalLacunaNoticeBanner
              stats={lacunaStats}
              mode={lacunaDisplayMode}
              onToggleMode={() =>
                setLacunaDisplayMode((m) => (m === 'compact' ? 'raw' : 'compact'))
              }
            />
          )}

          {filteredIndexedParagraphs.length === 0 ? (
            <div className="meta-box" dir="ltr">
              未在当前{isShowingTranslation ? '译文' : '原文'}中找到匹配「{inTextQuery}」的段落。
            </div>
          ) : (
            displayedParagraphs.map(({ p, idx }) => {
              const range = located?.ranges.get(idx);
              const paraLinks = paragraphWikiLinksMap.get(idx);
              const meritSpans = meritMatches?.spansByPara.get(idx);
              const isFlashedMerit = focusedMeritTarget?.paraIndex === idx;
              const meritSummaryTooltip =
                resolvedMeritProfile?.shortSummaryZh || resolvedMeritProfile?.summaryZh;
              const aligned = alignedParagraphs ? alignedParagraphs[idx] : null;
              const simpText = simplifiedCache ? getSimplifiedParaText(idx, p.text) : null;

              const inlineLinkStrip =
                paraLinks && paraLinks.length > 0 && onOpenWikiLinkEntry ? (
                  <div
                    className="inline-mantra-wikilinks"
                    role="group"
                    aria-label="咒语梵文双链"
                    dir="ltr"
                  >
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
                p.text.length > 180 &&
                  (p.siddhamLine || p.cbetaIastLine || (p.ttTokens && p.ttTokens.length > 0))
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
                p.ttTokens && p.ttTokens.length > 90 && !deferredInTextQuery.trim()
                  ? `${p.ttTokens
                      .slice(0, 90)
                      .map((t) => t.cbetaIast)
                      .filter(Boolean)
                      .join(' ')} …（共 ${p.ttTokens.length} 字）`
                  : p.cbetaIastLine;

              const cbetaTtBlock =
                p.siddhamLine || p.cbetaIastLine || (p.ttTokens && p.ttTokens.length > 0) ? (
                  <div
                    className="orig-cbeta-tt-box"
                    aria-label="CBETA XML 原载悉昙与字表转写"
                    dir="ltr"
                  >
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
                          {renderTextWithQueryHighlight(
                            iastPreview,
                            deferredInTextQuery,
                            compiledQueryRe
                          )}
                        </span>
                      </div>
                    )}
                    {p.ttTokens && p.ttTokens.length > 0 && (
                      <LazyCbetaTtDetails paraIdx={idx} ttTokens={p.ttTokens} />
                    )}
                  </div>
                ) : null;

              const cls = [
                'inline-orig-p',
                p.kind === 'dharani' ? 'inline-orig-dharani' : '',
                range ? 'inline-orig-located' : '',
                isFlashedMerit ? 'orig-merit-para-focus' : '',
                loaded.lang === 'sa-Latn' && !isShowingTranslation ? 'is-latin-para' : '',
                loaded.lang === 'bo' && !isShowingTranslation ? 'is-tibetan-para' : '',
              ]
                .filter(Boolean)
                .join(' ');

              const innerWrappedParaCls = [
                'inline-orig-p',
                p.kind === 'dharani' ? 'inline-orig-dharani' : '',
                range ? 'inline-orig-located' : '',
                loaded.lang === 'sa-Latn' && !isShowingTranslation ? 'is-latin-para' : '',
                loaded.lang === 'bo' && !isShowingTranslation ? 'is-tibetan-para' : '',
              ]
                .filter(Boolean)
                .join(' ');

              // ── Mode C & D: Active Static Translation (Bilingual OR Pure) ──
              if (isShowingTranslation && aligned) {
                // Hard Invariant: verbatim dhāraṇī block (`kind === 'dharani'`) ALWAYS preserved
                if (p.kind === 'dharani') {
                  const dharaniText = aligned.displayText; // Strictly === p.text
                  const dharaniBody =
                    !range || inTextQuery.trim() ? (
                      renderTextWithQueryHighlight(dharaniText, inTextQuery, null, lacunaDisplayMode)
                    ) : (
                      <>
                        {renderLacunaDecoratedSegment(
                          dharaniText.slice(0, range[0]),
                          `dh-${idx}-pre`,
                          lacunaDisplayMode
                        )}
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
                          {renderLacunaDecoratedSegment(
                            dharaniText.slice(range[0], range[1]),
                            `dh-${idx}-mid`,
                            lacunaDisplayMode
                          )}
                        </mark>
                        {renderLacunaDecoratedSegment(
                          dharaniText.slice(range[1]),
                          `dh-${idx}-post`,
                          lacunaDisplayMode
                        )}
                      </>
                    );

                  return (
                    <div
                      key={idx}
                      data-orig-para={idx}
                      className={`inline-orig-dharani-wrap ${
                        bilingual ? 'scripture-bilingual-dharani-full' : ''
                      }`}
                      dir="ltr"
                    >
                      {isLongParaWithTt && cbetaTtBlock}
                      <p
                        className={cls}
                        lang={detectDharaniHtmlLang(dharaniText, origHtmlLang)}
                        dir="ltr"
                      >
                        <span className="scripture-dharani-tag">陀罗尼原文 · 五不翻保留</span>
                        {dharaniBody}
                      </p>
                      {renderDharaniPhoneticsBlock(idx)}
                      {!isLongParaWithTt && cbetaTtBlock}
                      {inlineLinkStrip}
                    </div>
                  );
                }

                // Headings in Bilingual vs Pure Translation
                if (p.kind === 'head') {
                  if (bilingual) {
                    return (
                      <div
                        key={idx}
                        data-orig-para={idx}
                        className="scripture-bilingual-pair is-head"
                        dir="ltr"
                      >
                        <div className="scripture-bilingual-col is-orig" lang={origHtmlLang} dir="ltr">
                          <h3 className="inline-orig-h">
                            {renderTextWithQueryHighlight(p.text, inTextQuery, null, lacunaDisplayMode)}
                          </h3>
                        </div>
                        <div
                          className="scripture-bilingual-col is-trans"
                          lang={activeLangMeta.htmlLang}
                          dir={activeLangMeta.dir}
                        >
                          <h3 className="inline-orig-h">
                            {renderTextWithQueryHighlight(aligned.displayText, inTextQuery)}
                          </h3>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <h3
                      key={idx}
                      data-orig-para={idx}
                      className={`inline-orig-h${loaded.lang === 'bo' && !isShowingTranslation ? ' is-tibetan-para' : ''}`}
                    >
                      {renderTextWithQueryHighlight(aligned.displayText, inTextQuery)}
                    </h3>
                  );
                }

                // Prose paragraph (`kind === 'text'`) — Bilingual Parallel Mode
                const hasMeritCard = Boolean(
                  showMeritMarks && meritSpans && meritSpans.length > 0 && !inTextQuery.trim()
                );
                const phoneticsBlock = renderDharaniPhoneticsBlock(idx);

                if (bilingual) {
                  const origContent =
                    !range || inTextQuery.trim()
                      ? renderTextWithMeritHighlights(
                          idx,
                          p.text,
                          inTextQuery,
                          meritSpans,
                          showMeritMarks,
                          meritSummaryTooltip,
                          focusedMeritTarget,
                          lacunaDisplayMode
                        )
                      : renderTextWithMantraRangeAndMerits(
                          idx,
                          p.text,
                          range,
                          meritSpans,
                          showMeritMarks,
                          meritSummaryTooltip,
                          focusedMeritTarget,
                          idx === located?.firstPara
                            ? (el) => {
                                markRef.current = el;
                              }
                            : undefined,
                          lacunaDisplayMode
                        );

                  return (
                    <React.Fragment key={idx}>
                      <div
                        data-orig-para={idx}
                        data-has-merit={hasMeritCard ? 'true' : undefined}
                        className={[
                          'scripture-bilingual-pair',
                          hasMeritCard ? 'orig-para-merit-card' : '',
                          isFlashedMerit ? 'orig-merit-para-focus' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        dir="ltr"
                      >
                        <div className="scripture-bilingual-col is-orig" lang={origHtmlLang} dir="ltr">
                          <p className={innerWrappedParaCls}>{origContent}</p>
                        </div>
                        <div
                          className="scripture-bilingual-col is-trans"
                          lang={activeLangMeta.htmlLang}
                          dir={activeLangMeta.dir}
                        >
                          <p className="inline-orig-p">
                            {renderTextWithQueryHighlight(aligned.displayText, inTextQuery)}
                          </p>
                        </div>
                      </div>
                      {phoneticsBlock}
                    </React.Fragment>
                  );
                }

                // Prose paragraph (`kind === 'text'`) — Pure Translated Mode
                // NEVER slice translated text with Classical Chinese char offsets!
                const paraMeritSents = meritSentencesByPara.get(idx) ?? [];
                const distinctArchetypes = Array.from(
                  new Set(
                    (meritSpans ?? [])
                      .map((s) => s.archetypeLabelZh)
                      .filter((lbl): lbl is string => Boolean(lbl))
                  )
                );
                const origMeritQuotesTooltip =
                  paraMeritSents.map((s) => `「${s.text}」`).join(' · ') || meritSummaryTooltip;

                return (
                  <React.Fragment key={idx}>
                    <div
                      data-orig-para={idx}
                      data-has-merit={hasMeritCard ? 'true' : undefined}
                      className={[
                        hasMeritCard ? 'orig-para-merit-card' : '',
                        isFlashedMerit ? 'orig-merit-para-focus' : '',
                      ]
                        .filter(Boolean)
                        .join(' ') || undefined}
                    >
                      {hasMeritCard && (
                        <div
                          className="scripture-merit-para-pill"
                          dir="ltr"
                          title={origMeritQuotesTooltip ? `原典核验依据：${origMeritQuotesTooltip}` : undefined}
                        >
                          <Sparkles size={11} aria-hidden="true" />
                          <span>{isFlashedMerit ? '当前定位 · 原典核验功德段' : '原典核验功德段'}</span>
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
                      )}
                      <p
                        className={innerWrappedParaCls}
                        ref={
                          range && idx === located?.firstPara
                            ? (el) => {
                                markRef.current = el;
                              }
                            : undefined
                        }
                      >
                        {renderTextWithQueryHighlight(aligned.displayText, inTextQuery)}
                      </p>
                    </div>
                    {phoneticsBlock}
                  </React.Fragment>
                );
              }

              // ── Mode A (`original`) & Mode B (`lzh-Hans`) ──────────────────
              const displayText = simpText !== null ? simpText : p.text;
              const isReciteActive = hanRecite.activeParaIndex === idx;
              const useRuby =
                canReciteChinese &&
                isClassicalChineseSource &&
                hanRecite.rubyMode !== 'off' &&
                !inTextQuery.trim();
              const paraPlayTrigger =
                canReciteChinese && hanRecite.barVisible ? (
                  <button
                    type="button"
                    className={`han-para-play-btn ${isReciteActive ? 'is-active' : ''}`}
                    onClick={() => void hanRecite.startReciting(idx)}
                    title="从此段开始正音朗读"
                    aria-label={`从第 ${idx + 1} 段开始正音朗读`}
                  >
                    <Volume2 size={11} aria-hidden="true" />
                  </button>
                ) : null;

              if (p.kind === 'head') {
                return (
                  <h3
                    key={idx}
                    data-orig-para={idx}
                    className={`inline-orig-h${isReciteActive ? ' han-recite-para-active' : ''}${loaded.lang === 'bo' ? ' is-tibetan-para' : ''}`}
                  >
                    {paraPlayTrigger}
                    {useRuby && hanRecite.rubyMode !== 'off' ? (
                      <HanRubyParagraphText
                        text={displayText}
                        mode={hanRecite.rubyMode}
                        unihanReady={hanRecite.unihanReady}
                        lacunaDisplayMode={lacunaDisplayMode}
                      />
                    ) : (
                      renderTextWithQueryHighlight(displayText, inTextQuery, null, lacunaDisplayMode)
                    )}
                  </h3>
                );
              }

              const mappedMeritSpans: MappedMeritHighlightSpan[] | undefined =
                simpText !== null && meritSpans
                  ? meritSpans.map((sp) => {
                      const [ms, me] = mapUtf16SpanAcrossConvertedText(
                        p.text,
                        simpText,
                        sp.start,
                        sp.end
                      );
                      return { ...sp, start: ms, end: me, canonicalStart: sp.start };
                    })
                  : meritSpans;

              const mappedFocusedTarget =
                simpText !== null &&
                focusedMeritTarget &&
                focusedMeritTarget.paraIndex === idx &&
                typeof focusedMeritTarget.start === 'number' &&
                typeof focusedMeritTarget.end === 'number'
                  ? (() => {
                      const [ms, me] = mapUtf16SpanAcrossConvertedText(
                        p.text,
                        simpText,
                        focusedMeritTarget.start,
                        focusedMeritTarget.end
                      );
                      return {
                        paraIndex: idx,
                        start: ms,
                        end: me,
                        canonicalStart: focusedMeritTarget.start,
                      };
                    })()
                  : focusedMeritTarget;

              const mappedRange: [number, number] | undefined =
                range && simpText !== null
                  ? mapUtf16SpanAcrossConvertedText(p.text, simpText, range[0], range[1])
                  : range;

              const modeADharaniLang =
                p.kind === 'dharani'
                  ? detectDharaniHtmlLang(displayText, isShowingSimplified ? 'zh-Hans' : origHtmlLang)
                  : undefined;

              const wrapCls = [
                p.kind === 'dharani' ? 'inline-orig-dharani-wrap' : '',
                isReciteActive ? 'han-recite-para-active' : '',
              ]
                .filter(Boolean)
                .join(' ') || undefined;

              const showModeADharaniTag =
                p.kind === 'dharani' &&
                loaded.paragraphs.some((item) => item.kind === 'text');

              if (!mappedRange || inTextQuery.trim()) {
                return (
                  <div
                    key={idx}
                    data-orig-para={idx}
                    className={wrapCls}
                  >
                    {isLongParaWithTt && cbetaTtBlock}
                    {showModeADharaniTag && (
                      <span className="scripture-dharani-tag">咒语 · 陀罗尼</span>
                    )}
                    <p className={cls} lang={modeADharaniLang}>
                      {paraPlayTrigger}
                      {useRuby && hanRecite.rubyMode !== 'off' ? (
                        <HanRubyParagraphText
                          text={displayText}
                          mode={hanRecite.rubyMode}
                          unihanReady={hanRecite.unihanReady}
                          lacunaDisplayMode={lacunaDisplayMode}
                        />
                      ) : (
                        renderTextWithMeritHighlights(
                          idx,
                          displayText,
                          inTextQuery,
                          mappedMeritSpans,
                          showMeritMarks,
                          meritSummaryTooltip,
                          mappedFocusedTarget,
                          lacunaDisplayMode
                        )
                      )}
                    </p>
                    {!isLongParaWithTt && cbetaTtBlock}
                    {inlineLinkStrip}
                  </div>
                );
              }

              return (
                <div
                  key={idx}
                  data-orig-para={idx}
                  className={wrapCls}
                >
                  {isLongParaWithTt && cbetaTtBlock}
                  {showModeADharaniTag && (
                    <span className="scripture-dharani-tag">咒语 · 陀罗尼</span>
                  )}
                  <p className={cls} lang={modeADharaniLang}>
                    {paraPlayTrigger}
                    {useRuby && hanRecite.rubyMode !== 'off' ? (
                      <HanRubyParagraphText
                        text={displayText}
                        mode={hanRecite.rubyMode}
                        unihanReady={hanRecite.unihanReady}
                        lacunaDisplayMode={lacunaDisplayMode}
                      />
                    ) : (
                      renderTextWithMantraRangeAndMerits(
                        idx,
                        displayText,
                        mappedRange,
                        mappedMeritSpans,
                        showMeritMarks,
                        meritSummaryTooltip,
                        mappedFocusedTarget,
                        idx === located?.firstPara
                          ? (el) => {
                              markRef.current = el;
                            }
                          : undefined,
                        lacunaDisplayMode
                      )
                    )}
                  </p>
                  {!isLongParaWithTt && cbetaTtBlock}
                  {inlineLinkStrip}
                </div>
              );
            })
          )}

          <StreamSentinel
            hasMore={filteredIndexedParagraphs.length > paraLimit}
            loadedCount={paraLimit}
            totalCount={filteredIndexedParagraphs.length}
            unitLabel="段"
            batchSize={STREAM_PARA_BATCH}
            onLoadMore={() =>
              setParaLimit((n) => Math.min(filteredIndexedParagraphs.length, n + STREAM_PARA_BATCH))
            }
            onLoadAll={() => setParaLimit(filteredIndexedParagraphs.length)}
          />
        </div>
      )}
    </section>
  );
};

export const InlineOriginalTextPanel: React.FC<InlineOriginalTextPanelProps> = React.memo(
  InlineOriginalTextPanelInner
);
export default InlineOriginalTextPanel;
