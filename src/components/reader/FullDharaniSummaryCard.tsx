import '../../styles/reader.css';
import '../../styles/components.css';
import '../../styles/scriptorium.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Check, Layers, Sparkles, Link2, ArrowUpRight } from 'lucide-react';
import type { DharaniEntry, DharaniVerse, ScriptVisibilityConfig } from '../../types/kosaTypes';
import {
  isCbetaSiddhamRomanizedIast,
  isClassicalChineseOnlyEntry,
  isFangshanReconstructedChantableEntry,
  resolveEffectiveVerseFields,
  resolveVerseFieldOrigin,
  resolveVerseMixedSegments,
  summarizeEntryFieldProvenance,
  type EntryFieldOriginState,
  type MixedSegmentableField,
  type ProvenanceTextSegment,
} from '../../core/provenance/fieldProvenance';
import type { MantraWikiLink } from '../../core/links/mantraWikiLinkEngine';
import type { SutraChapterMantra } from '../../core/theater/sutraChapters';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import { PhoneticText } from '../common/PhoneticText';
import { SiddhamStringRuby } from '../common/SiddhamIastRubyText';
import { RainbowLineGuide } from '../common/RainbowLineGuide';
import { StreamSentinel } from '../common/StreamSentinel';
import {
  flattenMixedSiddhamSegments,
  resolveVerseUnderLayerAnnotations,
} from './siddhamUnderAlign';

const SUMMARY_CLIENT_INITIAL_VERSES = 48;
const SUMMARY_CLIENT_STREAM_BATCH = 64;

export type SummaryColumnId =
  | 'combined'
  | 'siddham'
  | 'phonetic'
  | 'iast'
  | 'classical'
  | 'devanagari'
  | 'meaning'
  | 'ipa';

export interface SummaryScriptLayerControl {
  key: keyof ScriptVisibilityConfig;
  id: string;
  label: string;
  /** Optional explicit DOM id (e.g. `quick-script-toggle-showSiddham` for Scriptorium parity) */
  elementId?: string;
}

interface FullDharaniSummaryCardProps {
  entry: DharaniEntry;
  config: ScriptVisibilityConfig;
  activeVerseIndex?: number | null;
  /** Optional 0-based global offset when rendering a single chapter slice of an ultra-long sutra */
  verseArrayIndexOffset?: number;
  /** Optional heading override when displaying a canonical chapter slice inside 全卷 */
  summaryTitleOverride?: string;
  /** Optional embedded mantras inside the displayed sutra/chapter for inline annotation badges */
  embeddedMantras?: readonly SutraChapterMantra[];
  /** Optional initial active column tab (defaults to `'combined'` = 全咒汇总) */
  initialActiveColumn?: SummaryColumnId;
  /** Optional inline 文字层 toggles rendered exclusively inside the 全咒汇总 tab */
  scriptLayerControls?: readonly SummaryScriptLayerControl[];
  onToggleScriptLayer?: (key: keyof ScriptVisibilityConfig) => void;
  onPlayVerse?: (verseArrayIdx: number) => void;
  onPlaySyllable?: (iast: string) => void;
  onOpenInterlinearTab?: () => void;
  onToggleBracketIast: () => void;
  onToggleHideDerivedReference?: () => void;
  onToggleRainbowLineGuide?: () => void;
  sanskritLinks?: MantraWikiLink[];
  onOpenWikiLinkEntry?: (targetEntry: DharaniEntry) => void;
}

interface SummaryVerseItem {
  verseId: string;
  verseIndex: number;
  verseArrayIdx: number;
  text: string;
}

interface StrictStoneSiddhamItem extends SummaryVerseItem {
  tokenCount: number;
}

function originCopyTag(state: EntryFieldOriginState): string {
  if (state === 'db-original') return '库藏原文';
  if (state === 'mixed') return '原载+补全参考';
  return '处理参考';
}

function rowOriginClass(state: EntryFieldOriginState): string {
  if (state === 'db-original') return 'is-original-row';
  if (state === 'mixed') return 'is-mixed-row';
  return 'is-reference-row';
}

function formatNumberedPlainSummary(items: Array<{ verseIndex: number; text: string }>): string {
  return items
    .map((it) => {
      const cleaned = it.text.trim();
      return cleaned ? `${cleaned} ${it.verseIndex}` : '';
    })
    .filter(Boolean)
    .join('  ');
}

function trimMixedSegments(segments: ProvenanceTextSegment[]): ProvenanceTextSegment[] {
  if (segments.length === 0) return [];
  const copied = segments.map((s) => ({ ...s }));
  while (copied.length > 0) {
    copied[0].text = copied[0].text.trimStart();
    if (!copied[0].text) copied.shift();
    else break;
  }
  while (copied.length > 0) {
    const lastIdx = copied.length - 1;
    copied[lastIdx].text = copied[lastIdx].text.trimEnd();
    if (!copied[lastIdx].text) copied.pop();
    else break;
  }
  return copied;
}

function extractStrictOriginalSiddhamForVerse(
  v: DharaniVerse
): { text: string; tokenCount: number } | null {
  if (resolveVerseFieldOrigin(v, 'siddham') === 'db-original' && v.siddhamOriginal?.trim()) {
    const cleaned = v.siddhamOriginal.trim();
    const ttCountMatch = (v.tangNoteZh || '').match(/\((\d+)\s*组\s*<cb:tt>\)/);
    const tokenCount = ttCountMatch
      ? Number(ttCountMatch[1])
      : cleaned.split(/\s+/).filter(Boolean).length;
    return { text: cleaned, tokenCount: Math.max(1, tokenCount) };
  }
  if (v.originalSiddhamTokens && v.originalSiddhamTokens.length > 0) {
    const glyphs = v.originalSiddhamTokens.map((t) => t.trim()).filter(Boolean);
    if (glyphs.length > 0) {
      return { text: glyphs.join(' '), tokenCount: glyphs.length };
    }
  }
  const ttLineMatch = (v.tangNoteZh || '').match(/石经原刻悉昙对音(?:（[^）]+）)?：([^｜]+)/);
  if (ttLineMatch) {
    const glyphs: string[] = [];
    for (const part of ttLineMatch[1].split(/\s+·\s+/)) {
      const m = part.trim().match(/^([^\s(]+)\(/);
      if (m && m[1].trim()) glyphs.push(m[1].trim());
    }
    if (glyphs.length > 0) {
      return { text: glyphs.join(' '), tokenCount: glyphs.length };
    }
  }
  return null;
}

interface FullDharaniSummaryBodyProps extends FullDharaniSummaryCardProps {
  activeColumn: SummaryColumnId;
  onSelectColumn: (col: SummaryColumnId) => void;
  sectionRef?: React.RefObject<HTMLElement | null>;
}

const FullDharaniSummaryBodyInner: React.FC<FullDharaniSummaryBodyProps> = ({
  entry,
  config,
  activeVerseIndex = null,
  verseArrayIndexOffset = 0,
  summaryTitleOverride,
  embeddedMantras,
  scriptLayerControls,
  onToggleScriptLayer,
  activeColumn,
  onSelectColumn,
  onPlayVerse,
  onPlaySyllable,
  onOpenInterlinearTab,
  onToggleBracketIast,
  onToggleHideDerivedReference,
  onToggleRainbowLineGuide,
  sanskritLinks = [],
  onOpenWikiLinkEntry,
  sectionRef,
}) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showAllStoneTokens, setShowAllStoneTokens] = useState(false);
  const [xmlDetailsOpen, setXmlDetailsOpen] = useState(false);
  const isBrowserClient = typeof window !== 'undefined';
  const [streamVerseLimit, setStreamVerseLimit] = useState<number>(SUMMARY_CLIENT_INITIAL_VERSES);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setShowAllStoneTokens(false);
    setXmlDetailsOpen(false);
    setStreamVerseLimit(SUMMARY_CLIENT_INITIAL_VERSES);
  }, [entry.id, verseArrayIndexOffset]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  // Automatically expand the streamed verse window to include the actively playing/focused verse
  const activeRelVerseIdx = useMemo(() => {
    if (activeVerseIndex === null || activeVerseIndex === undefined) return -1;
    for (let i = 0; i < entry.verses.length; i++) {
      if (entry.verses[i].index === activeVerseIndex) return i;
    }
    return -1;
  }, [entry.verses, activeVerseIndex]);

  const effectiveStreamLimit = useMemo(() => {
    if (!isBrowserClient) return entry.verses.length;
    const minForActive = activeRelVerseIdx >= 0 ? activeRelVerseIdx + 24 : 0;
    return Math.min(entry.verses.length, Math.max(streamVerseLimit, minForActive));
  }, [isBrowserClient, entry.verses.length, streamVerseLimit, activeRelVerseIdx]);

  const streamedVerses = useMemo(
    () =>
      effectiveStreamLimit >= entry.verses.length
        ? entry.verses
        : entry.verses.slice(0, effectiveStreamLimit),
    [entry.verses, effectiveStreamLimit]
  );

  const chineseOnlyEntry = useMemo(() => isClassicalChineseOnlyEntry(entry), [entry]);
  const isFangshanReconstructed = useMemo(
    () => isFangshanReconstructedChantableEntry(entry),
    [entry]
  );
  // For DB1 Fangshan entries, show the full dual-color view (● 原典实刻 + ◇ 林氏法拟构补全) by default
  // so every syllable is continuous and playable; toggling `hideDerivedReference` switches to strict-original mode.
  const showStrictChineseOnlyView =
    chineseOnlyEntry && (!isFangshanReconstructed || Boolean(config.hideDerivedReference));
  const rainbowEnabled = config.showRainbowLineGuide !== false;
  const provSummary = useMemo(() => summarizeEntryFieldProvenance(entry), [entry]);

  // Precompute embedded mantra start markers and member verse sets (0-based global indices)
  // so mantras inside full-sutra chapter prose receive clear inline badges without hiding prose.
  const { mantraStartByGlobalIdx, mantraGlobalSet } = useMemo(() => {
    const startMap = new Map<number, SutraChapterMantra>();
    const memberSet = new Set<number>();
    if (embeddedMantras && embeddedMantras.length > 0) {
      for (const m of embeddedMantras) {
        if (!startMap.has(m.startVerseIdx)) {
          startMap.set(m.startVerseIdx, m);
        }
        for (let idx = m.startVerseIdx; idx <= m.endVerseIdx; idx++) {
          memberSet.add(idx);
        }
      }
    }
    return { mantraStartByGlobalIdx: startMap, mantraGlobalSet: memberSet };
  }, [embeddedMantras]);

  const combined = useMemo(() => {
    if (!config.showFullCombinedSummary) {
      return {
        siddhamItems: [] as SummaryVerseItem[],
        modernPhoneticItems: [] as SummaryVerseItem[],
        devanagariItems: [] as SummaryVerseItem[],
        iastItems: [] as SummaryVerseItem[],
        classicalZhItems: [] as SummaryVerseItem[],
        ipaItems: [] as SummaryVerseItem[],
        meaningZhItems: [] as SummaryVerseItem[],
        meaningEnItems: [] as SummaryVerseItem[],
        strictStoneSiddhamItems: [] as StrictStoneSiddhamItem[],
        strictStoneMatchedTokenCount: 0,
        siddhamFull: '',
        modernPhoneticFull: '',
        devanagariFull: '',
        iastFull: '',
        classicalZhFull: '',
        ipaFull: '',
        meaningZhFull: '',
        meaningEnFull: '',
      };
    }

    if (showStrictChineseOnlyView) {
      const classicalZhItems: SummaryVerseItem[] = [];
      const strictStoneSiddhamItems: StrictStoneSiddhamItem[] = [];
      let strictStoneMatchedTokenCount = 0;

      streamedVerses.forEach((v, idx) => {
        const globalIdx = verseArrayIndexOffset + idx;
        const t = v.classicalTranslitZh?.trim() || '';
        if (t) {
          classicalZhItems.push({ verseId: v.id, verseIndex: v.index, verseArrayIdx: globalIdx, text: t });
        }
        const stonePiece = extractStrictOriginalSiddhamForVerse(v);
        if (stonePiece) {
          strictStoneSiddhamItems.push({
            verseId: v.id,
            verseIndex: v.index,
            verseArrayIdx: globalIdx,
            text: stonePiece.text,
            tokenCount: stonePiece.tokenCount,
          });
          strictStoneMatchedTokenCount += stonePiece.tokenCount;
        }
      });

      return {
        siddhamItems: [] as SummaryVerseItem[],
        modernPhoneticItems: [] as SummaryVerseItem[],
        devanagariItems: [] as SummaryVerseItem[],
        iastItems: [] as SummaryVerseItem[],
        classicalZhItems,
        ipaItems: [] as SummaryVerseItem[],
        meaningZhItems: [] as SummaryVerseItem[],
        meaningEnItems: [] as SummaryVerseItem[],
        strictStoneSiddhamItems,
        strictStoneMatchedTokenCount,
        siddhamFull: '',
        modernPhoneticFull: '',
        devanagariFull: '',
        iastFull: '',
        classicalZhFull: formatNumberedPlainSummary(classicalZhItems),
        ipaFull: '',
        meaningZhFull: '',
        meaningEnFull: '',
      };
    }

    const siddhamItems: SummaryVerseItem[] = [];
    const modernPhoneticItems: SummaryVerseItem[] = [];
    const devanagariItems: SummaryVerseItem[] = [];
    const iastItems: SummaryVerseItem[] = [];
    const classicalZhItems: SummaryVerseItem[] = [];
    const ipaItems: SummaryVerseItem[] = [];
    const meaningZhItems: SummaryVerseItem[] = [];
    const meaningEnItems: SummaryVerseItem[] = [];

    streamedVerses.forEach((v, idx) => {
      const globalIdx = verseArrayIndexOffset + idx;
      const eff = resolveEffectiveVerseFields(v, config.showPhoneticIastBracket);
      const pushIfNonEmpty = (arr: SummaryVerseItem[], raw: string) => {
        const cleaned = raw.trim();
        if (cleaned) {
          arr.push({
            verseId: v.id,
            verseIndex: v.index,
            verseArrayIdx: globalIdx,
            text: cleaned,
          });
        }
      };

      pushIfNonEmpty(siddhamItems, eff.siddhamText);
      pushIfNonEmpty(modernPhoneticItems, eff.modernPhoneticZh);
      pushIfNonEmpty(devanagariItems, eff.devanagariText);
      pushIfNonEmpty(iastItems, eff.iastText);
      if (eff.classicalTranslitOrigin !== 'derived-reference' && eff.classicalTranslitZh.trim()) {
        pushIfNonEmpty(classicalZhItems, eff.classicalTranslitZh);
      }
      pushIfNonEmpty(ipaItems, eff.ipaText);
      pushIfNonEmpty(meaningZhItems, eff.meaningZh);
      pushIfNonEmpty(meaningEnItems, eff.meaningEn);
    });

    const ipaNumbered = formatNumberedPlainSummary(ipaItems);

    return {
      siddhamItems,
      modernPhoneticItems,
      devanagariItems,
      iastItems,
      classicalZhItems,
      ipaItems,
      meaningZhItems,
      meaningEnItems,
      strictStoneSiddhamItems: [] as StrictStoneSiddhamItem[],
      strictStoneMatchedTokenCount: 0,
      siddhamFull: formatNumberedPlainSummary(siddhamItems),
      modernPhoneticFull: formatNumberedPlainSummary(modernPhoneticItems),
      devanagariFull: formatNumberedPlainSummary(devanagariItems),
      iastFull: formatNumberedPlainSummary(iastItems),
      classicalZhFull: formatNumberedPlainSummary(classicalZhItems),
      ipaFull: ipaNumbered ? `/${ipaNumbered}/` : '',
      meaningZhFull: formatNumberedPlainSummary(meaningZhItems),
      meaningEnFull: formatNumberedPlainSummary(meaningEnItems),
    };
  }, [
    streamedVerses,
    verseArrayIndexOffset,
    showStrictChineseOnlyView,
    config.showFullCombinedSummary,
    config.showPhoneticIastBracket,
  ]);

  const canOfferColumn = (state: EntryFieldOriginState): boolean =>
    !(config.hideDerivedReference && state === 'derived-reference');

  const isFullSutraMode = Boolean(
    summaryTitleOverride || (embeddedMantras && embeddedMantras.length > 0)
  );

  const columnTabs = useMemo(() => {
    const tabs: Array<{ id: SummaryColumnId; label: string }> = [
      { id: 'combined', label: isFullSutraMode ? '全经正文' : '全咒汇总' },
    ];
    if (combined.siddhamItems.length > 0 && canOfferColumn(provSummary.byField.siddham)) {
      tabs.push({ id: 'siddham', label: '悉昙' });
    }
    if (
      combined.modernPhoneticItems.length > 0 &&
      canOfferColumn(provSummary.byField.modernPhoneticZh)
    ) {
      tabs.push({ id: 'phonetic', label: '拼读' });
    }
    if (combined.iastItems.length > 0 && canOfferColumn(provSummary.byField.iast)) {
      tabs.push({ id: 'iast', label: 'IAST' });
    }
    if (
      combined.classicalZhItems.length > 0 &&
      provSummary.byField.classicalTranslitZh !== 'derived-reference' &&
      canOfferColumn(provSummary.byField.classicalTranslitZh)
    ) {
      tabs.push({ id: 'classical', label: '古汉' });
    }
    if (combined.devanagariItems.length > 0 && canOfferColumn(provSummary.byField.devanagari)) {
      tabs.push({ id: 'devanagari', label: '天城' });
    }
    if (
      (combined.meaningZhItems.length > 0 && canOfferColumn(provSummary.byField.meaningZh)) ||
      (combined.meaningEnItems.length > 0 && canOfferColumn(provSummary.byField.meaningEn))
    ) {
      tabs.push({ id: 'meaning', label: '释义' });
    }
    if (config.showIpa && combined.ipaItems.length > 0 && canOfferColumn(provSummary.byField.ipa)) {
      tabs.push({ id: 'ipa', label: '音标' });
    }
    return tabs;
  }, [
    combined.siddhamItems.length,
    combined.modernPhoneticItems.length,
    combined.iastItems.length,
    combined.classicalZhItems.length,
    combined.devanagariItems.length,
    combined.meaningZhItems.length,
    combined.meaningEnItems.length,
    combined.ipaItems.length,
    provSummary.byField,
    config.hideDerivedReference,
    config.showIpa,
    isFullSutraMode,
  ]);

  const resolvedColumn: SummaryColumnId = columnTabs.some((t) => t.id === activeColumn)
    ? activeColumn
    : 'combined';
  const summaryMeasureKey = `${entry.id}|${resolvedColumn}|${verseArrayIndexOffset}|${effectiveStreamLimit}|${entry.verses.length}|${config.showPhoneticIastBracket ? 1 : 0}|${config.hideDerivedReference ? 1 : 0}|${showAllStoneTokens ? 1 : 0}`;

  // Precompute ONLY visible mixed-origin field rows once per entry/config/column so audio ticks never re-run regex alignment
  const mixedSummaryByField = useMemo(() => {
    const out: Partial<
      Record<
        MixedSegmentableField,
        Array<{ verse: DharaniEntry['verses'][number]; idx: number; segments: ProvenanceTextSegment[] }>
      >
    > = {};
    if (showStrictChineseOnlyView || !config.showFullCombinedSummary) return out;

    const siddhamPrimaryInCombined =
      resolvedColumn === 'combined' &&
      Boolean(config.showSiddham) &&
      canOfferColumn(provSummary.byField.siddham) &&
      combined.siddhamItems.length > 0;

    const fieldNeeded: Array<[MixedSegmentableField, boolean]> = [
      ['siddham', resolvedColumn === 'siddham' || (resolvedColumn === 'combined' && Boolean(config.showSiddham))],
      ['devanagari', resolvedColumn === 'devanagari' || (resolvedColumn === 'combined' && Boolean(config.showDevanagari) && !siddhamPrimaryInCombined)],
      ['iast', resolvedColumn === 'iast' || (resolvedColumn === 'combined' && Boolean(config.showIast) && !siddhamPrimaryInCombined)],
      ['modernPhoneticZh', resolvedColumn === 'phonetic' || (resolvedColumn === 'combined' && Boolean(config.showModernPhoneticZh) && !siddhamPrimaryInCombined)],
      ['classicalTranslitZh', resolvedColumn === 'classical' || (resolvedColumn === 'combined' && Boolean(config.showClassicalZh) && !siddhamPrimaryInCombined)],
    ];
    for (const [field, needed] of fieldNeeded) {
      if (!needed || provSummary.byField[field] !== 'mixed') continue;
      out[field] = streamedVerses
        .map((v, idx) => ({
          verse: v,
          idx: verseArrayIndexOffset + idx,
          segments: trimMixedSegments(
            resolveVerseMixedSegments(v, field, config.showPhoneticIastBracket)
          ),
        }))
        .filter((item) => item.segments.length > 0);
    }
    return out;
  }, [
    streamedVerses,
    verseArrayIndexOffset,
    showStrictChineseOnlyView,
    resolvedColumn,
    combined.siddhamItems.length,
    config.showFullCombinedSummary,
    config.showSiddham,
    config.showDevanagari,
    config.showIast,
    config.showModernPhoneticZh,
    config.showClassicalZh,
    config.showPhoneticIastBracket,
    config.hideDerivedReference,
    provSummary.byField,
  ]);

  const handleCopy = async (key: string, text: string) => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok && typeof document !== 'undefined') {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopiedKey(key);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedKey(null);
      }, 1800);
    }
  };

  const handleDelegatedVerseClick = (e: React.MouseEvent<HTMLElement>) => {
    if (!onPlayVerse) return;
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-play-verse-idx]');
    if (!target) return;
    const raw = target.getAttribute('data-play-verse-idx');
    if (raw === null) return;
    const idx = Number(raw);
    if (Number.isInteger(idx) && idx >= 0) {
      onPlayVerse(idx);
    }
  };

  const handleDelegatedVerseKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!onPlayVerse || (e.key !== 'Enter' && e.key !== ' ')) return;
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-play-verse-idx]');
    if (!target) return;
    const raw = target.getAttribute('data-play-verse-idx');
    if (raw === null) return;
    const idx = Number(raw);
    if (Number.isInteger(idx) && idx >= 0) {
      e.preventDefault();
      onPlayVerse(idx);
    }
  };

  const renderVerseNumberMarker = (
    verseIndex: number,
    verseArrayIdx: number,
    isPlayingThis: boolean,
    isLast: boolean
  ) => (
    <>
      <span className={`summary-verse-num-wrap${isLast ? ' is-last' : ''}`}>
        {'\u00A0'}
        <span
          role={onPlayVerse ? 'button' : undefined}
          tabIndex={onPlayVerse ? 0 : undefined}
          className={`summary-verse-num${isPlayingThis ? ' is-active' : ''}${
            onPlayVerse ? ' is-playable' : ''
          }`}
          data-verse-index={verseIndex}
          data-play-verse-idx={onPlayVerse ? verseArrayIdx : undefined}
          title={onPlayVerse ? `第 ${verseIndex} 句（点击跟诵本句）` : `第 ${verseIndex} 句`}
        >
          {verseIndex}
        </span>
      </span>
      {!isLast ? ' ' : null}
    </>
  );

  const renderInlineMantraBadge = (globalVerseIdx: number, isFirstItem = false) => {
    const mantraStart = mantraStartByGlobalIdx.get(globalVerseIdx);
    if (!mantraStart) return null;
    const labelText =
      mantraStart.shortTitle && mantraStart.shortTitle !== mantraStart.ordinalLabel
        ? `${mantraStart.ordinalLabel} · ${mantraStart.shortTitle}`
        : mantraStart.ordinalLabel;
    return (
      <span
        role={onPlayVerse ? 'button' : undefined}
        tabIndex={onPlayVerse ? 0 : undefined}
        className={`summary-inline-mantra-badge${isFirstItem ? ' is-leading' : ''}`}
        data-inline-mantra-id={mantraStart.id}
        data-play-verse-idx={onPlayVerse ? globalVerseIdx : undefined}
        title={
          onPlayVerse
            ? `${mantraStart.ordinalLabel} · ${mantraStart.title}（点击从本咒起诵）`
            : `${mantraStart.ordinalLabel} · ${mantraStart.title}`
        }
      >
        <span className="summary-inline-mantra-pill">✦ {labelText}</span>
        <span className="summary-inline-mantra-rule" aria-hidden="true" />
      </span>
    );
  };

  interface SiddhamRubyRenderOpts {
    stackLayersBelow?: boolean;
    iastRuby?: boolean;
    phoneticSub?: boolean;
    classicalSub?: boolean;
    devanagariSub?: boolean;
    ipaSub?: boolean;
    meaningZhSub?: boolean;
    meaningEnSub?: boolean;
  }

  const renderItemSegmentedRow = (
    items: SummaryVerseItem[],
    isPhoneticZh = false,
    siddhamOpts?: SiddhamRubyRenderOpts
  ) => {
    const useUnderStack = Boolean(siddhamOpts?.stackLayersBelow);
    const useIast = Boolean(siddhamOpts?.iastRuby);
    const usePhonetic = Boolean(siddhamOpts?.phoneticSub);
    const useClassical = Boolean(siddhamOpts?.classicalSub);
    const useDevanagari = Boolean(siddhamOpts?.devanagariSub);
    const useIpa = Boolean(siddhamOpts?.ipaSub);
    const useMeaningZh = Boolean(siddhamOpts?.meaningZhSub);
    const useMeaningEn = Boolean(siddhamOpts?.meaningEnSub);
    const hasAnySiddhamLayer =
      useIast ||
      usePhonetic ||
      useClassical ||
      useDevanagari ||
      useIpa ||
      useMeaningZh ||
      useMeaningEn;

    return items.map((item, listPos) => {
      const isPlayingThis = activeVerseIndex !== null && item.verseIndex === activeVerseIndex;
      const isLast = listPos === items.length - 1;
      const isInMantra = mantraGlobalSet.has(item.verseArrayIdx);
      const localVerseIdx = item.verseArrayIdx - verseArrayIndexOffset;
      const sourceVerse =
        hasAnySiddhamLayer && (useClassical || useMeaningZh || useMeaningEn)
          ? entry.verses[localVerseIdx]
          : undefined;
      const underAnn = sourceVerse
        ? resolveVerseUnderLayerAnnotations(sourceVerse, item.text, {
            needClassical: useClassical,
            needMeaningZh: useMeaningZh,
            needMeaningEn: useMeaningEn,
          })
        : undefined;

      return (
        <React.Fragment key={item.verseId}>
          {renderInlineMantraBadge(item.verseArrayIdx, listPos === 0)}
          <span
            role={onPlayVerse ? 'button' : undefined}
            tabIndex={onPlayVerse ? 0 : undefined}
            data-summary-verse={item.verseIndex}
            data-play-verse-idx={onPlayVerse ? item.verseArrayIdx : undefined}
            className={`summary-verse-text${isPlayingThis ? ' inline-syl-token active-spoken' : ''}${
              isInMantra ? ' is-inline-mantra-verse' : ''
            }${onPlayVerse ? ' is-playable' : ''}`}
            style={
              isPlayingThis
                ? {
                    borderRadius: '4px',
                    boxShadow: '0 0 0 2px var(--accent-vermilion-soft)',
                    display: 'inline',
                  }
                : undefined
            }
          >
            {isPhoneticZh ? (
              <PhoneticText text={item.text} />
            ) : hasAnySiddhamLayer ? (
              <>
                <SiddhamStringRuby
                  text={item.text}
                  enabled={useIast}
                  stackLayersBelow={useUnderStack}
                  showPhoneticSub={usePhonetic}
                  showDevanagariSub={useDevanagari}
                  showIpaSub={useIpa}
                  aksharaClassicalSubs={underAnn?.aksharaClassical}
                  wordMeaningsZh={underAnn?.wordMeaningsZh}
                  wordMeaningsEn={underAnn?.wordMeaningsEn}
                />
                {(underAnn?.fallbackMeaningZh || underAnn?.fallbackMeaningEn) && (
                  <span className="siddham-verse-meaning-fallback">
                    {[underAnn.fallbackMeaningZh, underAnn.fallbackMeaningEn]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </>
            ) : (
              item.text
            )}
          </span>
          {renderVerseNumberMarker(item.verseIndex, item.verseArrayIdx, isPlayingThis, isLast)}
        </React.Fragment>
      );
    });
  };

  if (!config.showFullCombinedSummary) {
    return null;
  }

  const isStreamTruncated = isBrowserClient && effectiveStreamLimit < entry.verses.length;
  const handleStreamMoreVerses = () => {
    setStreamVerseLimit((prev) =>
      Math.min(entry.verses.length, Math.max(prev, effectiveStreamLimit) + SUMMARY_CLIENT_STREAM_BATCH)
    );
  };
  const handleStreamAllVerses = () => {
    setStreamVerseLimit(entry.verses.length);
  };

  const buildFullFieldCopyText = (
    field:
      | 'siddham'
      | 'modernPhonetic'
      | 'devanagari'
      | 'iast'
      | 'classical'
      | 'ipa'
      | 'meaningZh'
      | 'meaningEn'
  ): string => {
    if (!isStreamTruncated) {
      switch (field) {
        case 'siddham':
          return combined.siddhamFull;
        case 'modernPhonetic':
          return combined.modernPhoneticFull;
        case 'devanagari':
          return combined.devanagariFull;
        case 'iast':
          return combined.iastFull;
        case 'classical':
          return combined.classicalZhFull;
        case 'ipa':
          return combined.ipaFull;
        case 'meaningZh':
          return combined.meaningZhFull;
        case 'meaningEn':
          return combined.meaningEnFull;
      }
    }
    if (showStrictChineseOnlyView && field === 'classical') {
      return formatNumberedPlainSummary(
        entry.verses
          .map((v) => ({ verseIndex: v.index, text: v.classicalTranslitZh?.trim() || '' }))
          .filter((item) => Boolean(item.text))
      );
    }
    const items: Array<{ verseIndex: number; text: string }> = [];
    for (const v of entry.verses) {
      const eff = resolveEffectiveVerseFields(v, config.showPhoneticIastBracket);
      let raw = '';
      if (field === 'siddham') raw = eff.siddhamText;
      else if (field === 'modernPhonetic') raw = eff.modernPhoneticZh;
      else if (field === 'devanagari') raw = eff.devanagariText;
      else if (field === 'iast') raw = eff.iastText;
      else if (field === 'classical') {
        raw = eff.classicalTranslitOrigin === 'derived-reference' ? '' : eff.classicalTranslitZh;
      } else if (field === 'ipa') raw = eff.ipaText;
      else if (field === 'meaningZh') raw = eff.meaningZh;
      else if (field === 'meaningEn') raw = eff.meaningEn;
      const cleaned = raw.trim();
      if (cleaned) items.push({ verseIndex: v.index, text: cleaned });
    }
    const joined = formatNumberedPlainSummary(items);
    return field === 'ipa' ? (joined ? `/${joined}/` : '') : joined;
  };

  if (showStrictChineseOnlyView) {
    const stoneTokens = entry.provenance.cbetaInterlinearTokens || [];
    const hasStoneTokens = stoneTokens.length > 0;
    const displayLimit = showAllStoneTokens ? stoneTokens.length : 120;
    const visibleStoneTokens = stoneTokens.slice(0, displayLimit);
    const siddhamOnlyLine = visibleStoneTokens
      .map((t) => t.siddham)
      .filter(Boolean)
      .join(' ');
    const iastTokensWithAudio = visibleStoneTokens.filter((t) => Boolean(t.iast));
    const streamedRatio = entry.verses.length > 0 ? streamedVerses.length / entry.verses.length : 1;
    const expectedStoneThreshold = Math.max(1, Math.ceil(stoneTokens.length * streamedRatio * 0.5));
    const useNumberedStoneSiddham =
      hasStoneTokens &&
      combined.strictStoneSiddhamItems.length > 0 &&
      combined.strictStoneMatchedTokenCount >= expectedStoneThreshold;

    const visibleStrictStoneItems: StrictStoneSiddhamItem[] = [];
    let visibleStrictStoneTokenCount = 0;
    if (useNumberedStoneSiddham) {
      for (const item of combined.strictStoneSiddhamItems) {
        if (!showAllStoneTokens && visibleStrictStoneTokenCount >= displayLimit) {
          break;
        }
        visibleStrictStoneItems.push(item);
        visibleStrictStoneTokenCount += item.tokenCount;
      }
    }

    return (
      <section
        ref={sectionRef}
        id="full-dharani-combined-summary"
        className="verse-card is-chinese-phonetic-summary"
        aria-label={hasStoneTokens ? '原典古汉语音译与原载悉昙汇总' : '原典古汉语音译全文'}
        onClick={onPlayVerse ? handleDelegatedVerseClick : undefined}
        onKeyDown={onPlayVerse ? handleDelegatedVerseKeyDown : undefined}
      >
        <div className="verse-card-header" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
          <div className="verse-index-badge" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <Layers size={15} color="var(--accent-vermilion)" />
            <span style={{ fontSize: '0.92rem', fontWeight: 700, color: 'var(--text-primary)' }}>
              {summaryTitleOverride
                ? summaryTitleOverride
                : hasStoneTokens
                  ? `仅看原典实载（共 ${entry.verses.length} 句 · 实刻 ${stoneTokens.length} 组悉昙/IAST）`
                  : `原库古汉语陀罗尼全文（共 ${entry.verses.length} 句）`}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            {isFangshanReconstructed && onToggleHideDerivedReference && (
              <button
                id="summary-toggle-fangshan-mode-btn"
                type="button"
                className="btn-scholarly primary"
                onClick={onToggleHideDerivedReference}
              >
                <Sparkles size={13} />
                <span>切换至完整跟诵（原刻＋林氏法拟构）</span>
              </button>
            )}
            {hasStoneTokens && onOpenInterlinearTab && (
              <button
                type="button"
                className="btn-scholarly gold"
                onClick={onOpenInterlinearTab}
              >
                <Sparkles size={13} />
                <span>悉昙逐字对音矩阵 ({stoneTokens.length}字)</span>
              </button>
            )}
            {onToggleRainbowLineGuide && (
              <button
                id="summary-toggle-rainbow-lines-btn"
                type="button"
                className={`btn-scholarly rainbow-guide-toggle-btn ${rainbowEnabled ? 'is-active' : ''}`}
                aria-pressed={rainbowEnabled}
                onClick={onToggleRainbowLineGuide}
                title="每行自动显示不同彩虹色底纹（6色循环），防止长咒念诵时串行找错下一行"
              >
                <span className="rainbow-swatch-icon" aria-hidden="true" />
                <span>彩虹防串行：{rainbowEnabled ? '开' : '关'}</span>
              </button>
            )}
            <button
              id="copy-all-six-summary-btn"
              type="button"
              className="btn-scholarly"
              onClick={() => handleCopy('classical-only', buildFullFieldCopyText('classical'))}
            >
              {copiedKey === 'classical-only' ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedKey === 'classical-only' ? '已复制全文' : '复制古汉原文'}</span>
            </button>
          </div>
        </div>

        {/* Always-visible authentic CBETA XML <cb:tt> Siddhaṃ & <charDecl> #SD-* IAST (100% real, ZERO reverse-reconstruction) */}
        {hasStoneTokens && (
          <>
            {(useNumberedStoneSiddham || siddhamOnlyLine) && (
              <div className="script-row is-original-row" style={{ alignItems: 'flex-start' }}>
                <span className="script-label">
                  <span>原载悉昙</span>
                  <ProvenanceBadge
                    state="db-original"
                    field="siddham"
                    compact
                    customLabel={`● 原典 ${stoneTokens.length}字`}
                    customTooltip={`【库藏原文】本条 CBETA XML-P5 原典共实载 ${stoneTokens.length} 组 <cb:tt> #SD-* 石刻悉昙梵字；未刻悉昙处不作臆造补全。`}
                  />
                </span>
                <RainbowLineGuide
                  enabled={rainbowEnabled}
                  className="script-content-siddham"
                  style={{ lineHeight: 1.85 }}
                  measureKey={`strict-sid|${summaryMeasureKey}`}
                >
                  {useNumberedStoneSiddham
                    ? renderItemSegmentedRow(visibleStrictStoneItems)
                    : siddhamOnlyLine}
                  {((useNumberedStoneSiddham &&
                    !showAllStoneTokens &&
                    visibleStrictStoneItems.length < combined.strictStoneSiddhamItems.length) ||
                    (!useNumberedStoneSiddham && stoneTokens.length > displayLimit)) && (
                    <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginLeft: '0.45rem' }}>
                      …（已显示前{' '}
                      {useNumberedStoneSiddham
                        ? Math.min(visibleStrictStoneTokenCount, stoneTokens.length)
                        : displayLimit}
                      /{stoneTokens.length} 字）
                    </span>
                  )}
                </RainbowLineGuide>
              </div>
            )}

            {iastTokensWithAudio.length > 0 && (
              <div className="script-row is-reference-row" style={{ alignItems: 'flex-start' }}>
                <span className="script-label">
                  <span>字表 IAST</span>
                  <ProvenanceBadge
                    state="derived-reference"
                    field="iast"
                    compact
                    customLabel="◇ 悉昙字表转写"
                    customTooltip="【悉昙字表转写】仅呈现本条 CBETA XML <charDecl> 中与实存 #SD-* 悉昙字一一对应的官方罗马转写（IAST），其余纯古汉处绝不反推臆造。点击音节可发声。"
                  />
                </span>
                <div className="partial-siddham-iast-wrap">
                  <div className="partial-siddham-iast-chips">
                    {iastTokensWithAudio.map((tok, i) => (
                      <button
                        key={`p-iast-${i}`}
                        type="button"
                        className="partial-siddham-iast-chip"
                        onClick={() => tok.iast && onPlaySyllable?.(tok.iast)}
                        title={`${tok.siddham || ''} · ${tok.zh} · ${tok.sdRefs?.join(', ') || '#SD-*'}（点击听发音）`}
                      >
                        {tok.siddham && (
                          <span className="siddham-glyph partial-chip-sid">{tok.siddham}</span>
                        )}
                        <span className="partial-chip-iast">{tok.iast}</span>
                        {tok.zh && <span className="partial-chip-zh">{tok.zh}</span>}
                      </button>
                    ))}
                  </div>
                  <div className="partial-siddham-note-row">
                    <span>
                      以上仅列原典实存之 {stoneTokens.length} 组 &lt;cb:tt&gt; 悉昙字及 CBETA &lt;charDecl&gt; 官方转写（其余古汉音译处原典无悉昙，系统不作反推；如需完整梵文底本请点击下方双链）。
                    </span>
                    {stoneTokens.length > 120 && (
                      <button
                        type="button"
                        className="orig-link-btn"
                        onClick={() => setShowAllStoneTokens((prev) => !prev)}
                      >
                        {showAllStoneTokens ? '收起至前 120 字 ↑' : `展开全部 ${stoneTokens.length} 字 ↓`}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        <div className="script-row is-original-row" style={{ alignItems: 'flex-start' }}>
          <span className="script-label" style={{ color: 'var(--accent-vermilion)' }}>
            <span>古汉语音译</span>
            <ProvenanceBadge state="db-original" field="classicalTranslitZh" compact />
          </span>
          <RainbowLineGuide
            enabled={rainbowEnabled}
            className="script-content-classical-zh"
            style={{ lineHeight: 1.9, fontSize: '1.14rem', fontWeight: 500 }}
            measureKey={`strict-cls|${summaryMeasureKey}`}
          >
            {renderItemSegmentedRow(combined.classicalZhItems)}
          </RainbowLineGuide>
        </div>

        {isStreamTruncated && (
          <StreamSentinel
            hasMore={isStreamTruncated}
            loadedCount={effectiveStreamLimit}
            totalCount={entry.verses.length}
            unitLabel="句"
            batchSize={SUMMARY_CLIENT_STREAM_BATCH}
            onLoadMore={handleStreamMoreVerses}
            onLoadAll={handleStreamAllVerses}
          />
        )}

        {/* Obsidian-style smart wiki-links to authentic Sanskrit dhāraṇīs in other databases */}
        {sanskritLinks.length > 0 && onOpenWikiLinkEntry && (
          <div className="obsidian-wikilink-bar" role="region" aria-label="关联梵文陀罗尼双链">
            <div className="obsidian-wikilink-head">
              <Link2 size={13} />
              <span>关联完整梵文陀罗尼双链（他库具 100% 完整梵文底本与整咒跟诵）：</span>
            </div>
            <div className="obsidian-wikilink-chips">
              {sanskritLinks.map((lnk) => (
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

        {/* Collapsible raw #SD-* XML code reference (lazy-mounted on expand) */}
        {hasStoneTokens && (
          <details
            className="cbeta-sd-xml-details"
            open={xmlDetailsOpen}
            onToggle={(e) => setXmlDetailsOpen((e.currentTarget as HTMLDetailsElement).open)}
          >
            <summary>
              查看 CBETA XML-P5 原始外字编码表（&lt;cb:tt&gt; #SD-* · 共 {stoneTokens.length} 字）
            </summary>
            {xmlDetailsOpen && (
              <div className="cbeta-sd-xml-body">
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                  {visibleStoneTokens.map((tok, i) => (
                    <span
                      key={i}
                      className="authentic-stone-token-pill"
                      title={`CBETA XML-P5 ${tok.sdRefs?.join(', ') || '#SD-*'}`}
                    >
                      {tok.siddham && (
                        <span className="siddham-glyph" style={{ fontSize: '1.05rem', color: 'var(--accent-vermilion)' }}>
                          {tok.siddham}
                        </span>
                      )}
                      {tok.iast && (
                        <span className="iast-text" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                          ({tok.iast})
                        </span>
                      )}
                      <strong style={{ fontSize: '0.84rem' }}>＝ {tok.zh}</strong>
                      {tok.sdRefs?.[0] && (
                        <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                          {tok.sdRefs[0]}
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </details>
        )}
      </section>
    );
  }

  const handleCopyAllSix = () => {
    const resolvedAll = entry.verses.map((v) => ({
      verseIndex: v.index,
      eff: resolveEffectiveVerseFields(v, config.showPhoneticIastBracket),
    }));
    const siddhamFull =
      (!isStreamTruncated && combined.siddhamFull) ||
      formatNumberedPlainSummary(
        resolvedAll.map((r) => ({ verseIndex: r.verseIndex, text: r.eff.siddhamText }))
      );
    const devanagariFull =
      (!isStreamTruncated && combined.devanagariFull) ||
      formatNumberedPlainSummary(
        resolvedAll.map((r) => ({ verseIndex: r.verseIndex, text: r.eff.devanagariText }))
      );
    const iastFull =
      (!isStreamTruncated && combined.iastFull) ||
      formatNumberedPlainSummary(
        resolvedAll.map((r) => ({ verseIndex: r.verseIndex, text: r.eff.iastText }))
      );
    const fallbackIpa = formatNumberedPlainSummary(
      resolvedAll.map((r) => ({ verseIndex: r.verseIndex, text: r.eff.ipaText }))
    );
    const ipaFull = (!isStreamTruncated && combined.ipaFull) || (fallbackIpa ? `/${fallbackIpa}/` : '');
    const modernFull =
      (!isStreamTruncated && combined.modernPhoneticFull) ||
      formatNumberedPlainSummary(
        resolvedAll.map((r) => ({ verseIndex: r.verseIndex, text: r.eff.modernPhoneticZh }))
      );
    const classicalFull =
      provSummary.byField.classicalTranslitZh === 'derived-reference'
        ? ''
        : (!isStreamTruncated && combined.classicalZhFull) ||
          formatNumberedPlainSummary(
            resolvedAll
              .filter((r) => r.eff.classicalTranslitOrigin !== 'derived-reference')
              .map((r) => ({ verseIndex: r.verseIndex, text: r.eff.classicalTranslitZh }))
          );
    const meaningZhFull =
      (!isStreamTruncated && combined.meaningZhFull) ||
      formatNumberedPlainSummary(
        resolvedAll.map((r) => ({ verseIndex: r.verseIndex, text: r.eff.meaningZh }))
      );
    const meaningEnFull =
      (!isStreamTruncated && combined.meaningEnFull) ||
      formatNumberedPlainSummary(
        resolvedAll.map((r) => ({ verseIndex: r.verseIndex, text: r.eff.meaningEn }))
      );

    const allText = [
      `《${entry.titleZh}》(${entry.taishoNo}) 全咒汇总（共 ${entry.verses.length} 句）`,
      `【悉昙梵字 · ${originCopyTag(provSummary.byField.siddham)}】\n${siddhamFull}`,
      `【梵音拼读 · ${originCopyTag(provSummary.byField.modernPhoneticZh)}】\n${modernFull}`,
      `【天城梵文 · ${originCopyTag(provSummary.byField.devanagari)}】\n${devanagariFull}`,
      `【梵文 IAST · ${
        isCbetaSiddhamRomanizedIast(provSummary.byField.siddham, provSummary.byField.iast)
          ? 'CBETA悉昙字表转写'
          : originCopyTag(provSummary.byField.iast)
      }】\n${iastFull}`,
      ...(classicalFull
        ? [`【古汉语音译 · ${originCopyTag(provSummary.byField.classicalTranslitZh)}】\n${classicalFull}`]
        : []),
      `【国际音标 IPA · ${originCopyTag(provSummary.byField.ipa)}】\n${ipaFull}`,
      ...(meaningZhFull ? [`【汉文义译】\n${meaningZhFull}`] : []),
      ...(meaningEnFull ? [`【English】\n${meaningEnFull}`] : []),
    ].join('\n\n');
    handleCopy('all-six', allText);
  };

  const canShowSummaryRow = (toggleOn: boolean, state: EntryFieldOriginState): boolean => {
    if (!toggleOn) return false;
    if (config.hideDerivedReference && state === 'derived-reference') return false;
    return true;
  };

  const renderMixedSummaryRow = (
    field: MixedSegmentableField,
    siddhamOpts?: SiddhamRubyRenderOpts
  ) => {
    const isPhoneticZh = field === 'modernPhoneticZh';
    const isSiddham = field === 'siddham';
    const useUnderStack = isSiddham && Boolean(siddhamOpts?.stackLayersBelow);
    const useIast = isSiddham && Boolean(siddhamOpts?.iastRuby);
    const usePhonetic = isSiddham && Boolean(siddhamOpts?.phoneticSub);
    const useClassical = isSiddham && Boolean(siddhamOpts?.classicalSub);
    const useDevanagari = isSiddham && Boolean(siddhamOpts?.devanagariSub);
    const useIpa = isSiddham && Boolean(siddhamOpts?.ipaSub);
    const useMeaningZh = isSiddham && Boolean(siddhamOpts?.meaningZhSub);
    const useMeaningEn = isSiddham && Boolean(siddhamOpts?.meaningEnSub);
    const hasAnySiddhamLayer =
      useIast ||
      usePhonetic ||
      useClassical ||
      useDevanagari ||
      useIpa ||
      useMeaningZh ||
      useMeaningEn;
    const nonEmptyEntries = mixedSummaryByField[field] ?? [];

    return nonEmptyEntries.map(({ verse: v, idx, segments }, listPos) => {
      const isPlayingThis = activeVerseIndex !== null && v.index === activeVerseIndex;
      const isLast = listPos === nonEmptyEntries.length - 1;
      const isInMantra = mantraGlobalSet.has(idx);
      const flattened = hasAnySiddhamLayer ? flattenMixedSiddhamSegments(segments) : null;
      const underAnn =
        flattened && (useClassical || useMeaningZh || useMeaningEn)
          ? resolveVerseUnderLayerAnnotations(v, flattened.fullText, {
              needClassical: useClassical,
              needMeaningZh: useMeaningZh,
              needMeaningEn: useMeaningEn,
            })
          : undefined;

      return (
        <React.Fragment key={`${v.id}-${field}`}>
          {renderInlineMantraBadge(idx, listPos === 0)}
          <span
            role={onPlayVerse ? 'button' : undefined}
            tabIndex={onPlayVerse ? 0 : undefined}
            data-summary-verse={v.index}
            data-play-verse-idx={onPlayVerse ? idx : undefined}
            className={`summary-verse-text${isPlayingThis ? ' inline-syl-token active-spoken' : ''}${
              isInMantra ? ' is-inline-mantra-verse' : ''
            }${onPlayVerse ? ' is-playable' : ''}`}
            style={
              isPlayingThis
                ? {
                    borderRadius: '4px',
                    boxShadow: '0 0 0 2px var(--accent-vermilion-soft)',
                    display: 'inline',
                  }
                : undefined
            }
          >
            {flattened ? (
              <>
                <SiddhamStringRuby
                  text={flattened.fullText}
                  enabled={useIast}
                  stackLayersBelow={useUnderStack}
                  showPhoneticSub={usePhonetic}
                  showDevanagariSub={useDevanagari}
                  showIpaSub={useIpa}
                  aksharaClassicalSubs={underAnn?.aksharaClassical}
                  wordMeaningsZh={underAnn?.wordMeaningsZh}
                  wordMeaningsEn={underAnn?.wordMeaningsEn}
                  aksharaOrigins={flattened.aksharaOrigins}
                />
                {(underAnn?.fallbackMeaningZh || underAnn?.fallbackMeaningEn) && (
                  <span className="siddham-verse-meaning-fallback">
                    {[underAnn.fallbackMeaningZh, underAnn.fallbackMeaningEn]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </>
            ) : (
              segments.map((seg, sIdx) => (
                <span
                  key={`${v.id}-${field}-seg-${sIdx}`}
                  className={seg.origin === 'db-original' ? 'prov-seg-orig' : 'prov-seg-ref'}
                >
                  {isPhoneticZh ? <PhoneticText text={seg.text} /> : seg.text}
                </span>
              ))
            )}
          </span>
          {renderVerseNumberMarker(v.index, idx, isPlayingThis, isLast)}
        </React.Fragment>
      );
    });
  };

  const renderSummaryFieldContent = (
    field: MixedSegmentableField,
    state: EntryFieldOriginState,
    plainItems: SummaryVerseItem[],
    siddhamOpts?: SiddhamRubyRenderOpts
  ) => {
    const isPhoneticZh = field === 'modernPhoneticZh';
    if (state === 'mixed') return renderMixedSummaryRow(field, siddhamOpts);
    return renderItemSegmentedRow(plainItems, isPhoneticZh, field === 'siddham' ? siddhamOpts : undefined);
  };

  const fullViewStoneCount = entry.provenance.cbetaInterlinearTokens?.length || 0;

  const renderIastProvenanceBadge = () =>
    isCbetaSiddhamRomanizedIast(provSummary.byField.siddham, provSummary.byField.iast) ? (
      <ProvenanceBadge
        state={provSummary.byField.iast}
        field="iast"
        compact
        customLabel="◇ 悉昙字表转写"
        customTooltip="【悉昙字表转写】房山石经/原典原刻为悉昙梵字，本行拉丁 IAST 取自 CBETA XML <charDecl> #SD-* 官方悉昙字表罗马转写，非石经原刻拉丁字母。"
      />
    ) : isFangshanReconstructed ? (
      <ProvenanceBadge
        state={provSummary.byField.iast}
        field="iast"
        compact
        customLabel={
          fullViewStoneCount > 0 ? '◇ 原刻字表+林氏法拟构' : '◇ 林氏法拟构参考'
        }
        customTooltip="【原刻字表 + 林氏法拟构】原碑实刻 <cb:tt> 处取自 CBETA <charDecl> 官方悉昙罗马转写，其余衔接处依林光明六步法（原碑8,297字锚点+房山21通则+3.5万词梵文词典）拟构补全。"
      />
    ) : (
      <ProvenanceBadge state={provSummary.byField.iast} field="iast" compact />
    );

  const showCombinedSiddham =
    canShowSummaryRow(config.showSiddham, provSummary.byField.siddham) &&
    combined.siddhamItems.length > 0;
  const showCombinedIastUnder =
    showCombinedSiddham && canShowSummaryRow(config.showIast, provSummary.byField.iast);
  const showCombinedPhoneticUnder =
    showCombinedSiddham &&
    canShowSummaryRow(config.showModernPhoneticZh, provSummary.byField.modernPhoneticZh);
  const showCombinedClassicalUnder =
    showCombinedSiddham &&
    canShowSummaryRow(config.showClassicalZh, provSummary.byField.classicalTranslitZh) &&
    provSummary.byField.classicalTranslitZh !== 'derived-reference' &&
    combined.classicalZhItems.length > 0;
  const showCombinedDevanagariUnder =
    showCombinedSiddham &&
    canShowSummaryRow(config.showDevanagari, provSummary.byField.devanagari) &&
    combined.devanagariItems.length > 0;
  const showCombinedIpaUnder =
    showCombinedSiddham &&
    canShowSummaryRow(config.showIpa, provSummary.byField.ipa) &&
    combined.ipaItems.length > 0;
  const showCombinedMeaningZhUnder =
    showCombinedSiddham &&
    canShowSummaryRow(config.showMeaningZh, provSummary.byField.meaningZh) &&
    combined.meaningZhItems.length > 0;
  const showCombinedMeaningEnUnder =
    showCombinedSiddham &&
    canShowSummaryRow(config.showMeaningEn, provSummary.byField.meaningEn) &&
    combined.meaningEnItems.length > 0;

  // Standalone rows in 全咒汇总 only render when 悉昙 is turned OFF; when 悉昙 is ON,
  // every enabled layer stacks directly below Siddhaṃ so zero extra blocks are appended.
  const showCombinedStandalonePhonetic =
    !showCombinedSiddham &&
    canShowSummaryRow(config.showModernPhoneticZh, provSummary.byField.modernPhoneticZh) &&
    combined.modernPhoneticItems.length > 0;
  const showCombinedStandaloneIast =
    !showCombinedSiddham &&
    canShowSummaryRow(config.showIast, provSummary.byField.iast) &&
    combined.iastItems.length > 0;
  const showCombinedDevanagari =
    !showCombinedSiddham &&
    canShowSummaryRow(config.showDevanagari, provSummary.byField.devanagari) &&
    combined.devanagariItems.length > 0;
  const showCombinedClassical =
    !showCombinedSiddham &&
    canShowSummaryRow(config.showClassicalZh, provSummary.byField.classicalTranslitZh) &&
    provSummary.byField.classicalTranslitZh !== 'derived-reference' &&
    combined.classicalZhItems.length > 0;
  const showCombinedIpa =
    !showCombinedSiddham &&
    canShowSummaryRow(config.showIpa, provSummary.byField.ipa) &&
    combined.ipaItems.length > 0;
  const showCombinedMeaningZh =
    !showCombinedSiddham &&
    canShowSummaryRow(config.showMeaningZh, provSummary.byField.meaningZh) &&
    combined.meaningZhItems.length > 0;
  const showCombinedMeaningEn =
    !showCombinedSiddham &&
    canShowSummaryRow(config.showMeaningEn, provSummary.byField.meaningEn) &&
    combined.meaningEnItems.length > 0;

  const hasAnyCombinedVisibleRow =
    showCombinedSiddham ||
    showCombinedStandalonePhonetic ||
    showCombinedStandaloneIast ||
    showCombinedDevanagari ||
    showCombinedClassical ||
    showCombinedIpa ||
    showCombinedMeaningZh ||
    showCombinedMeaningEn;

  const copyActionSpec = (() => {
    if (resolvedColumn === 'siddham') {
      return {
        key: 'col-siddham',
        idleLabel: '复制悉昙',
        doneLabel: '已复制悉昙',
        onCopy: () => handleCopy('col-siddham', buildFullFieldCopyText('siddham')),
      };
    }
    if (resolvedColumn === 'phonetic') {
      return {
        key: 'col-phonetic',
        idleLabel: '复制拼读',
        doneLabel: '已复制拼读',
        onCopy: () => handleCopy('col-phonetic', buildFullFieldCopyText('modernPhonetic')),
      };
    }
    if (resolvedColumn === 'iast') {
      return {
        key: 'col-iast',
        idleLabel: '复制IAST',
        doneLabel: '已复制IAST',
        onCopy: () => handleCopy('col-iast', buildFullFieldCopyText('iast')),
      };
    }
    if (resolvedColumn === 'classical') {
      return {
        key: 'col-classical',
        idleLabel: '复制古汉',
        doneLabel: '已复制古汉',
        onCopy: () => handleCopy('col-classical', buildFullFieldCopyText('classical')),
      };
    }
    if (resolvedColumn === 'devanagari') {
      return {
        key: 'col-devanagari',
        idleLabel: '复制天城',
        doneLabel: '已复制天城',
        onCopy: () => handleCopy('col-devanagari', buildFullFieldCopyText('devanagari')),
      };
    }
    if (resolvedColumn === 'meaning') {
      return {
        key: 'col-meaning',
        idleLabel: '复制释义',
        doneLabel: '已复制释义',
        onCopy: () => {
          const meaningFull = [
            buildFullFieldCopyText('meaningZh'),
            buildFullFieldCopyText('meaningEn'),
          ]
            .filter(Boolean)
            .join('\n\n');
          handleCopy('col-meaning', meaningFull);
        },
      };
    }
    if (resolvedColumn === 'ipa') {
      return {
        key: 'col-ipa',
        idleLabel: '复制音标',
        doneLabel: '已复制音标',
        onCopy: () => handleCopy('col-ipa', buildFullFieldCopyText('ipa')),
      };
    }
    return {
      key: 'all-six',
      idleLabel: isFullSutraMode ? '复制全经' : '复制全咒',
      doneLabel: '已复制全文',
      onCopy: handleCopyAllSix,
    };
  })();

  const showParallelColumnTabs = columnTabs.length > 1;
  const showInlineScriptLayerBar =
    resolvedColumn === 'combined' &&
    Boolean(scriptLayerControls && scriptLayerControls.length > 0 && onToggleScriptLayer);

  const visibleScriptRowCount =
    resolvedColumn === 'combined'
      ? [
          showCombinedSiddham,
          showCombinedStandalonePhonetic,
          showCombinedDevanagari,
          showCombinedStandaloneIast,
          showCombinedClassical,
          showCombinedIpa,
          showCombinedMeaningZh,
          showCombinedMeaningEn,
        ].filter(Boolean).length
      : resolvedColumn === 'meaning'
        ? [
            combined.meaningZhItems.length > 0 && canOfferColumn(provSummary.byField.meaningZh),
            combined.meaningEnItems.length > 0 && canOfferColumn(provSummary.byField.meaningEn),
          ].filter(Boolean).length
        : 1;
  const isSingleVisibleRow = visibleScriptRowCount === 1;

  const metaHeadingText = summaryTitleOverride
    ? summaryTitleOverride
    : showParallelColumnTabs
      ? resolvedColumn !== 'combined'
        ? `共 ${entry.verses.length} 句`
        : isFangshanReconstructed
          ? fullViewStoneCount > 0
            ? `共 ${entry.verses.length} 句 · 原刻悉昙 ${fullViewStoneCount} 字＋林氏法拟构补全`
            : `共 ${entry.verses.length} 句 · 林氏法拟构补全参考`
          : `共 ${entry.verses.length} 句`
      : isFangshanReconstructed
        ? fullViewStoneCount > 0
          ? `全咒汇总（共 ${entry.verses.length} 句 · 原刻悉昙 ${fullViewStoneCount} 字＋林氏法拟构补全）`
          : `全咒汇总（共 ${entry.verses.length} 句 · 林氏法拟构补全参考）`
        : `${isFullSutraMode ? '全经正文' : '全咒汇总'}（共 ${entry.verses.length} 句）`;

  const metaHeadingSuffixMatch = metaHeadingText.match(/^(.+?)(（[^（）]+）)$/);
  const metaHeadingPrimary = metaHeadingSuffixMatch ? metaHeadingSuffixMatch[1] : metaHeadingText;
  const metaHeadingSuffix = metaHeadingSuffixMatch ? metaHeadingSuffixMatch[2] : '';

  const renderSiddhamRow = (opts: { pureOnly: boolean }) => {
    const useIastRuby = !opts.pureOnly && showCombinedIastUnder;
    const usePhoneticSub = !opts.pureOnly && showCombinedPhoneticUnder;
    const useClassicalSub = !opts.pureOnly && showCombinedClassicalUnder;
    const useDevanagariSub = !opts.pureOnly && showCombinedDevanagariUnder;
    const useIpaSub = !opts.pureOnly && showCombinedIpaUnder;
    const useMeaningZhSub = !opts.pureOnly && showCombinedMeaningZhUnder;
    const useMeaningEnSub = !opts.pureOnly && showCombinedMeaningEnUnder;
    const hasUnderStack =
      !opts.pureOnly &&
      (useIastRuby ||
        usePhoneticSub ||
        useClassicalSub ||
        useDevanagariSub ||
        useIpaSub ||
        useMeaningZhSub ||
        useMeaningEnSub);

    const baseIastLineHeight = config.showIast ? 2.58 : rainbowEnabled ? 1.94 : 1.85;
    const siddhamLineHeight = opts.pureOnly
      ? rainbowEnabled
        ? 1.94
        : 1.85
      : hasUnderStack
        ? 1.32
        : baseIastLineHeight;

    return (
      <div
        className={`script-row ${rowOriginClass(provSummary.byField.siddham)}`}
        style={{ alignItems: 'flex-start' }}
      >
        <span className="script-label">
          <span>悉昙梵字</span>
          <ProvenanceBadge
            state={provSummary.byField.siddham}
            field="siddham"
            compact
            customLabel={
              isFangshanReconstructed && provSummary.byField.siddham === 'mixed'
                ? `◐ 原刻(${fullViewStoneCount}字)+林氏法拟构`
                : isFangshanReconstructed
                ? '◇ 林氏法拟构参考'
                : undefined
            }
          />
          {useIastRuby && renderIastProvenanceBadge()}
        </span>
        <RainbowLineGuide
          enabled={rainbowEnabled}
          className={`script-content-siddham ${useIastRuby ? 'has-iast-ruby' : ''} ${
            usePhoneticSub ? 'has-phonetic-sub' : ''
          } ${hasUnderStack ? 'has-under-stack' : ''} ${
            useMeaningZhSub || useMeaningEnSub ? 'has-meaning-sub' : ''
          }`.trim()}
          style={{ lineHeight: siddhamLineHeight }}
          measureKey={`${opts.pureOnly ? 'pure-sid' : 'sid'}|${summaryMeasureKey}|${
            useIastRuby ? 1 : 0
          }${usePhoneticSub ? 1 : 0}${useClassicalSub ? 1 : 0}${useDevanagariSub ? 1 : 0}${
            useIpaSub ? 1 : 0
          }${useMeaningZhSub ? 1 : 0}${useMeaningEnSub ? 1 : 0}`}
        >
          {renderSummaryFieldContent('siddham', provSummary.byField.siddham, combined.siddhamItems, {
            stackLayersBelow: hasUnderStack,
            iastRuby: useIastRuby,
            phoneticSub: usePhoneticSub,
            classicalSub: useClassicalSub,
            devanagariSub: useDevanagariSub,
            ipaSub: useIpaSub,
            meaningZhSub: useMeaningZhSub,
            meaningEnSub: useMeaningEnSub,
          })}
        </RainbowLineGuide>
      </div>
    );
  };

  const renderPhoneticRow = () => (
    <div
      className={`script-row ${rowOriginClass(provSummary.byField.modernPhoneticZh)}`}
      style={{ alignItems: 'flex-start' }}
    >
      <span className="script-label" style={{ color: 'var(--accent-jade)' }}>
        <span>梵音拼读</span>
        <ProvenanceBadge
          state={provSummary.byField.modernPhoneticZh}
          field="modernPhoneticZh"
          compact
        />
      </span>
      <RainbowLineGuide
        enabled={rainbowEnabled}
        className="script-content-phonetic-zh"
        style={{ lineHeight: rainbowEnabled ? 1.9 : 1.75 }}
        measureKey={`mod|${summaryMeasureKey}`}
      >
        {renderSummaryFieldContent(
          'modernPhoneticZh',
          provSummary.byField.modernPhoneticZh,
          combined.modernPhoneticItems
        )}
      </RainbowLineGuide>
    </div>
  );

  const renderDevanagariRow = () => (
    <div
      className={`script-row ${rowOriginClass(provSummary.byField.devanagari)}`}
      style={{ alignItems: 'flex-start' }}
    >
      <span className="script-label">
        <span>天城梵文</span>
        <ProvenanceBadge state={provSummary.byField.devanagari} field="devanagari" compact />
      </span>
      <RainbowLineGuide
        enabled={rainbowEnabled}
        className="script-content-devanagari"
        style={{ lineHeight: rainbowEnabled ? 1.88 : 1.75 }}
        measureKey={`deva|${summaryMeasureKey}`}
      >
        {renderSummaryFieldContent(
          'devanagari',
          provSummary.byField.devanagari,
          combined.devanagariItems
        )}
      </RainbowLineGuide>
    </div>
  );

  const renderIastRow = () => (
    <div
      className={`script-row ${rowOriginClass(provSummary.byField.iast)}`}
      style={{ alignItems: 'flex-start' }}
    >
      <span className="script-label">
        <span>梵文 IAST</span>
        {renderIastProvenanceBadge()}
      </span>
      <RainbowLineGuide
        enabled={rainbowEnabled}
        className="script-content-iast"
        style={{ lineHeight: rainbowEnabled ? 1.8 : 1.65 }}
        measureKey={`iast|${summaryMeasureKey}`}
      >
        {renderSummaryFieldContent('iast', provSummary.byField.iast, combined.iastItems)}
      </RainbowLineGuide>
    </div>
  );

  const renderClassicalRow = () => (
    <div
      className={`script-row ${rowOriginClass(provSummary.byField.classicalTranslitZh)}`}
      style={{ alignItems: 'flex-start' }}
    >
      <span className="script-label" style={{ color: 'var(--accent-vermilion)' }}>
        <span>古汉语音译</span>
        <ProvenanceBadge
          state={provSummary.byField.classicalTranslitZh}
          field="classicalTranslitZh"
          compact
        />
      </span>
      <RainbowLineGuide
        enabled={rainbowEnabled}
        className="script-content-classical-zh"
        style={{ lineHeight: rainbowEnabled ? 1.88 : 1.75 }}
        measureKey={`cls|${summaryMeasureKey}`}
      >
        {renderSummaryFieldContent(
          'classicalTranslitZh',
          provSummary.byField.classicalTranslitZh,
          combined.classicalZhItems
        )}
      </RainbowLineGuide>
    </div>
  );

  const renderIpaRow = () => (
    <div
      className={`script-row ${rowOriginClass(provSummary.byField.ipa)}`}
      style={{ alignItems: 'flex-start' }}
    >
      <span className="script-label">
        <span>国际音标</span>
        <ProvenanceBadge state={provSummary.byField.ipa} field="ipa" compact />
      </span>
      <RainbowLineGuide
        enabled={rainbowEnabled}
        className="script-content-ipa"
        style={{ lineHeight: rainbowEnabled ? 1.82 : 1.7 }}
        measureKey={`ipa|${summaryMeasureKey}`}
      >
        <span>/</span>
        {renderItemSegmentedRow(combined.ipaItems)}
        <span>/</span>
      </RainbowLineGuide>
    </div>
  );

  const renderMeaningZhRow = () => (
    <div
      className={`script-row ${rowOriginClass(provSummary.byField.meaningZh)}`}
      style={{ alignItems: 'flex-start' }}
    >
      <span className="script-label" style={{ color: 'var(--accent-gold)' }}>
        <span>汉文释义</span>
        <ProvenanceBadge state={provSummary.byField.meaningZh} field="meaningZh" compact />
      </span>
      <RainbowLineGuide
        enabled={rainbowEnabled}
        className="summary-meaning-content"
        style={{
          fontSize: '0.88rem',
          color: 'var(--text-primary)',
          lineHeight: rainbowEnabled ? 1.85 : 1.75,
        }}
        measureKey={`mzh|${summaryMeasureKey}`}
      >
        {renderItemSegmentedRow(combined.meaningZhItems)}
      </RainbowLineGuide>
    </div>
  );

  const renderMeaningEnRow = () => (
    <div
      className={`script-row ${rowOriginClass(provSummary.byField.meaningEn)}`}
      style={{ alignItems: 'flex-start' }}
    >
      <span className="script-label">
        <span>英文释义</span>
        <ProvenanceBadge state={provSummary.byField.meaningEn} field="meaningEn" compact />
      </span>
      <RainbowLineGuide
        enabled={rainbowEnabled}
        className="summary-meaning-content"
        style={{
          fontSize: '0.84rem',
          color: 'var(--text-secondary)',
          lineHeight: rainbowEnabled ? 1.8 : 1.7,
        }}
        measureKey={`men|${summaryMeasureKey}`}
      >
        {renderItemSegmentedRow(combined.meaningEnItems)}
      </RainbowLineGuide>
    </div>
  );

  return (
    <section
      ref={sectionRef}
      id="full-dharani-combined-summary"
      className={`verse-card is-summary-col-${resolvedColumn}`}
      data-summary-column={resolvedColumn}
      data-single-row={isSingleVisibleRow ? 'true' : undefined}
      style={{ border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)' }}
      aria-label="全咒多体汇总"
      onClick={onPlayVerse ? handleDelegatedVerseClick : undefined}
      onKeyDown={onPlayVerse ? handleDelegatedVerseKeyDown : undefined}
    >
      {showParallelColumnTabs && (
        <div className="summary-column-tabs-bar">
          <div className="summary-column-tabs" role="tablist" aria-label="全咒分列切换">
            {columnTabs.map((tab) => {
              const isSelected = tab.id === resolvedColumn;
              return (
                <button
                  key={tab.id}
                  id={`summary-col-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`summary-column-tab${isSelected ? ' is-active' : ''}${
                    tab.id === 'combined' ? ' is-primary-tab' : ''
                  }`}
                  onClick={() => onSelectColumn(tab.id)}
                >
                  {tab.id === 'combined' && <Layers size={13} aria-hidden="true" />}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="verse-card-header summary-meta-header">
        <div className="verse-index-badge">
          {!showParallelColumnTabs && <Layers size={15} color="var(--accent-vermilion)" />}
          <span
            className="summary-meta-title-text"
            title={metaHeadingText}
            style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--text-primary)' }}
          >
            {metaHeadingPrimary}
          </span>
          {metaHeadingSuffix && (
            <span
              className="summary-meta-count-text"
              title={metaHeadingText}
              style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-muted)' }}
            >
              {metaHeadingSuffix}
            </span>
          )}
        </div>

        <div className="summary-card-actions">
          {isFangshanReconstructed && onToggleHideDerivedReference && (
            <button
              id="summary-toggle-fangshan-mode-btn"
              type="button"
              className="btn-scholarly"
              onClick={onToggleHideDerivedReference}
              title="切换为仅显示 CBETA 石经原典实刻悉昙与古汉语，隐藏所有拟构补全"
            >
              <span>仅看原典实载</span>
            </button>
          )}
          {isFangshanReconstructed && fullViewStoneCount > 0 && onOpenInterlinearTab && (
            <button
              id="summary-open-interlinear-btn"
              type="button"
              className="btn-scholarly gold"
              onClick={onOpenInterlinearTab}
            >
              <Sparkles size={13} />
              <span>悉昙逐字对音矩阵 ({fullViewStoneCount}字)</span>
            </button>
          )}
          {onToggleRainbowLineGuide && (
            <button
              id="summary-toggle-rainbow-lines-btn"
              type="button"
              className={`btn-scholarly rainbow-guide-toggle-btn ${rainbowEnabled ? 'is-active' : ''}`}
              aria-pressed={rainbowEnabled}
              onClick={onToggleRainbowLineGuide}
              title="每行自动显示不同彩虹色底纹（6色循环），防止长咒念诵时串行找错下一行"
            >
              <span className="rainbow-swatch-icon" aria-hidden="true" />
              <span>彩虹防串行：{rainbowEnabled ? '开' : '关'}</span>
            </button>
          )}
          {(resolvedColumn === 'phonetic' ||
            (resolvedColumn === 'combined' && !showCombinedSiddham)) && (
            <button
              id="summary-toggle-bracket-iast-btn"
              type="button"
              className={`btn-scholarly ${config.showPhoneticIastBracket ? 'gold' : ''}`}
              onClick={onToggleBracketIast}
            >
              <Sparkles size={13} />
              <span>拼读附括号(IAST)：{config.showPhoneticIastBracket ? '开' : '关'}</span>
            </button>
          )}

          <button
            id="copy-all-six-summary-btn"
            type="button"
            className="btn-scholarly"
            onClick={copyActionSpec.onCopy}
          >
            {copiedKey === copyActionSpec.key ? <Check size={13} /> : <Copy size={13} />}
            <span>
              {copiedKey === copyActionSpec.key
                ? copyActionSpec.doneLabel
                : copyActionSpec.idleLabel}
            </span>
          </button>
        </div>
      </div>

      {showInlineScriptLayerBar && (
        <div
          className="reader-script-chips-row summary-inline-layer-chips"
          role="group"
          aria-label="全咒汇总文字层切换"
        >
          <span className="reader-script-chips-label">文字层</span>
          {scriptLayerControls!.map((layer) => {
            const isOn = Boolean(config[layer.key]);
            return (
              <button
                key={layer.key}
                id={layer.elementId}
                type="button"
                aria-pressed={isOn}
                className={`reader-script-mini-pill ${isOn ? 'is-on' : ''}`}
                onClick={() => onToggleScriptLayer!(layer.key)}
                title={isOn ? `隐藏「${layer.label}」层` : `显示「${layer.label}」层`}
              >
                <span className="reader-script-mini-dot" aria-hidden="true" />
                <span>{layer.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {isFangshanReconstructed && (
        <div className="fangshan-dual-legend" role="note">
          {fullViewStoneCount > 0 && (
            <>
              <span>
                <strong className="prov-seg-orig">● 实色深字</strong> = CBETA 房山石经原碑实刻 &lt;cb:tt&gt; 悉昙（{fullViewStoneCount}字）
              </span>
              <span aria-hidden="true">·</span>
            </>
          )}
          <span>
            <span className="prov-seg-ref">◇ 浅色字</span> = 依林光明六步法（8,297原碑锚点＋《房山二十一点通则》＋3.5万词梵汉词典）拟构补全，支持整咒 48kHz 跟诵
          </span>
        </div>
      )}

      {resolvedColumn === 'combined' && (
        <>
          {showCombinedSiddham && renderSiddhamRow({ pureOnly: false })}
          {showCombinedStandalonePhonetic && renderPhoneticRow()}
          {showCombinedDevanagari && renderDevanagariRow()}
          {showCombinedStandaloneIast && renderIastRow()}
          {showCombinedClassical && renderClassicalRow()}
          {showCombinedIpa && renderIpaRow()}
          {showCombinedMeaningZh && renderMeaningZhRow()}
          {showCombinedMeaningEn && renderMeaningEnRow()}
          {!hasAnyCombinedVisibleRow && (
            <div className="summary-empty-layers-hint" role="status">
              已关闭全部文字层，点击上方「文字层」按钮即可重新显示
            </div>
          )}
        </>
      )}

      {resolvedColumn === 'siddham' &&
        combined.siddhamItems.length > 0 &&
        renderSiddhamRow({ pureOnly: true })}

      {resolvedColumn === 'phonetic' &&
        combined.modernPhoneticItems.length > 0 &&
        renderPhoneticRow()}

      {resolvedColumn === 'iast' && combined.iastItems.length > 0 && renderIastRow()}

      {resolvedColumn === 'classical' &&
        combined.classicalZhItems.length > 0 &&
        renderClassicalRow()}

      {resolvedColumn === 'devanagari' &&
        combined.devanagariItems.length > 0 &&
        renderDevanagariRow()}

      {resolvedColumn === 'meaning' && (
        <>
          {combined.meaningZhItems.length > 0 &&
            canOfferColumn(provSummary.byField.meaningZh) &&
            renderMeaningZhRow()}
          {combined.meaningEnItems.length > 0 &&
            canOfferColumn(provSummary.byField.meaningEn) &&
            renderMeaningEnRow()}
        </>
      )}

      {resolvedColumn === 'ipa' && combined.ipaItems.length > 0 && renderIpaRow()}

      {isStreamTruncated && (
        <StreamSentinel
          hasMore={isStreamTruncated}
          loadedCount={effectiveStreamLimit}
          totalCount={entry.verses.length}
          unitLabel="句"
          batchSize={SUMMARY_CLIENT_STREAM_BATCH}
          onLoadMore={handleStreamMoreVerses}
          onLoadAll={handleStreamAllVerses}
        />
      )}

      {/* Obsidian-style smart wiki-links to authentic 100%-complete Sanskrit manuscripts in other databases */}
      {isFangshanReconstructed && sanskritLinks.length > 0 && onOpenWikiLinkEntry && (
        <div className="obsidian-wikilink-bar" role="region" aria-label="关联权威完整梵本双链">
          <div className="obsidian-wikilink-head">
            <Link2 size={13} />
            <span>对勘权威完整梵本双链（他库传世原典梵本）：</span>
          </div>
          <div className="obsidian-wikilink-chips">
            {sanskritLinks.map((lnk) => (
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
    </section>
  );
};

function areScriptLayerControlsEqual(
  a?: readonly SummaryScriptLayerControl[],
  b?: readonly SummaryScriptLayerControl[]
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].key !== b[i].key || a[i].label !== b[i].label || a[i].elementId !== b[i].elementId) {
      return false;
    }
  }
  return true;
}

const FullDharaniSummaryBody = React.memo(
  FullDharaniSummaryBodyInner,
  (prev, next) =>
    prev.entry === next.entry &&
    prev.config === next.config &&
    prev.activeColumn === next.activeColumn &&
    prev.activeVerseIndex === next.activeVerseIndex &&
    prev.verseArrayIndexOffset === next.verseArrayIndexOffset &&
    prev.summaryTitleOverride === next.summaryTitleOverride &&
    prev.embeddedMantras === next.embeddedMantras &&
    areScriptLayerControlsEqual(prev.scriptLayerControls, next.scriptLayerControls) &&
    prev.onToggleScriptLayer === next.onToggleScriptLayer &&
    prev.sanskritLinks === next.sanskritLinks &&
    prev.onOpenWikiLinkEntry === next.onOpenWikiLinkEntry &&
    Boolean(prev.onPlayVerse) === Boolean(next.onPlayVerse) &&
    Boolean(prev.onOpenInterlinearTab) === Boolean(next.onOpenInterlinearTab) &&
    Boolean(prev.onToggleHideDerivedReference) === Boolean(next.onToggleHideDerivedReference) &&
    Boolean(prev.onToggleRainbowLineGuide) === Boolean(next.onToggleRainbowLineGuide)
);

const FullDharaniSummaryCardWrapper: React.FC<FullDharaniSummaryCardProps> = (props) => {
  const { activeVerseIndex = null, entry, config, initialActiveColumn = 'combined' } = props;
  const [activeColumn, setActiveColumn] = useState<SummaryColumnId>(initialActiveColumn);
  const sectionRef = useRef<HTMLElement | null>(null);
  const domIndexRef = useRef<Map<number, { texts: HTMLElement[]; nums: HTMLElement[] }> | null>(
    null
  );
  const prevActiveRef = useRef<number | null>(null);

  useEffect(() => {
    setActiveColumn(initialActiveColumn);
  }, [initialActiveColumn]);

  // Invalidate cached DOM node lookup whenever summary rows structurally re-render
  useEffect(() => {
    domIndexRef.current = null;
    prevActiveRef.current = null;
  }, [entry, config, activeColumn]);

  // O(1) imperative active-verse highlight on browser playback: avoids reconciling 12,000+ spans!
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const prevIdx = prevActiveRef.current;
    if (prevIdx === activeVerseIndex) return;
    if (prevIdx === null && activeVerseIndex === null) return;

    const root = sectionRef.current;
    if (!root) {
      prevActiveRef.current = activeVerseIndex;
      return;
    }

    let map = domIndexRef.current;
    if (!map) {
      map = new Map<number, { texts: HTMLElement[]; nums: HTMLElement[] }>();
      const textEls = root.querySelectorAll<HTMLElement>('[data-summary-verse]');
      for (let i = 0; i < textEls.length; i++) {
        const el = textEls[i];
        const vIdx = Number(el.dataset.summaryVerse);
        if (!Number.isFinite(vIdx)) continue;
        let bucket = map.get(vIdx);
        if (!bucket) {
          bucket = { texts: [], nums: [] };
          map.set(vIdx, bucket);
        }
        bucket.texts.push(el);
      }
      const numEls = root.querySelectorAll<HTMLElement>('.summary-verse-num[data-verse-index]');
      for (let i = 0; i < numEls.length; i++) {
        const el = numEls[i];
        const vIdx = Number(el.dataset.verseIndex);
        if (!Number.isFinite(vIdx)) continue;
        let bucket = map.get(vIdx);
        if (!bucket) {
          bucket = { texts: [], nums: [] };
          map.set(vIdx, bucket);
        }
        bucket.nums.push(el);
      }
      domIndexRef.current = map;
    }

    if (prevIdx !== null) {
      const prevBucket = map.get(prevIdx);
      if (prevBucket) {
        for (let i = 0; i < prevBucket.texts.length; i++) {
          prevBucket.texts[i].classList.remove('inline-syl-token', 'active-spoken');
        }
        for (let i = 0; i < prevBucket.nums.length; i++) {
          prevBucket.nums[i].classList.remove('is-active');
        }
      }
    }

    if (activeVerseIndex !== null) {
      const nextBucket = map.get(activeVerseIndex);
      if (nextBucket) {
        for (let i = 0; i < nextBucket.texts.length; i++) {
          nextBucket.texts[i].classList.add('inline-syl-token', 'active-spoken');
        }
        for (let i = 0; i < nextBucket.nums.length; i++) {
          nextBucket.nums[i].classList.add('is-active');
        }
      }
    }

    prevActiveRef.current = activeVerseIndex;
  }, [activeVerseIndex, entry, config, activeColumn]);

  // Preserve identical SSR static markup (`renderToStaticMarkup` tests) while keeping browser body static across verse changes
  const bodyActiveVerseIndex = typeof window === 'undefined' ? activeVerseIndex : null;

  const isPureTibetanSummary =
    entry.verses.length > 0 &&
    entry.verses.slice(0, 8).every(
      (v) =>
        !(v.iast && v.iast.trim()) &&
        Boolean(v.diplomaticOriginal && /[\u0F00-\u0FFF]/.test(v.diplomaticOriginal))
    );

  if (isPureTibetanSummary) {
    const showTib = Boolean(config.showSiddham || !config.showModernPhoneticZh);
    const showRom = Boolean(config.showIast);
    const showZh = Boolean(config.showModernPhoneticZh);
    const showWy = Boolean(config.showDevanagari);
    return (
      <section
        ref={sectionRef}
        id="full-dharani-combined-summary"
        className="verse-card is-tibetan-summary-card"
        data-summary-column="tibetan"
        style={{ border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)', padding: '0.95rem 1.05rem' }}
        aria-label="藏文原典全卷汇总"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '0.7rem',
            paddingBottom: '0.45rem',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <strong style={{ fontSize: '0.9rem', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
            <Layers size={14} aria-hidden="true" />
            <span>{props.summaryTitleOverride || '藏文全卷总览'}</span>
          </strong>
          <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
            共 {entry.verses.length} 句
          </span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.62rem' }}>
          {entry.verses.map((v, idx) => {
            const globalIdx = (props.verseArrayIndexOffset ?? 0) + idx;
            const isActive = activeVerseIndex !== null && activeVerseIndex === v.index;
            return (
              <div
                key={v.id}
                data-summary-verse-index={v.index}
                role={props.onPlayVerse ? 'button' : undefined}
                tabIndex={props.onPlayVerse ? 0 : undefined}
                onClick={() => props.onPlayVerse?.(globalIdx)}
                onKeyDown={(e) => {
                  if (props.onPlayVerse && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    props.onPlayVerse(globalIdx);
                  }
                }}
                style={{
                  cursor: props.onPlayVerse ? 'pointer' : undefined,
                  padding: '0.48rem 0.65rem',
                  borderRadius: 'var(--radius-xs)',
                  background: isActive ? 'var(--accent-gold-soft)' : 'transparent',
                  borderLeft: isActive ? '3px solid var(--accent-gold)' : '3px solid transparent',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.45rem' }}>
                  <span className="summary-verse-num" style={{ fontSize: '0.74rem', fontWeight: 700, flexShrink: 0 }}>
                    {v.index}
                  </span>
                  {showTib && (
                    <span className="tibetan-glyph" style={{ fontSize: '1.28rem', lineHeight: 1.9 }}>
                      {v.diplomaticOriginal}
                    </span>
                  )}
                </div>
                {(showRom || showZh || showWy) && (
                  <div style={{ paddingLeft: '1.35rem', marginTop: '0.18rem', display: 'flex', flexDirection: 'column', gap: '0.14rem' }}>
                    {showRom && v.tibetanPhoneticLatin && (
                      <div style={{ fontFamily: 'var(--font-iast)', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                        {v.tibetanPhoneticLatin}
                      </div>
                    )}
                    {showZh && v.modernPhoneticZh && (
                      <div style={{ fontFamily: 'var(--font-zh-sans)', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                        {v.modernPhoneticZh}
                      </div>
                    )}
                    {showWy && v.tibetanWylie && (
                      <div style={{ fontFamily: 'var(--font-mono), monospace', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                        {v.tibetanWylie}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <FullDharaniSummaryBody
      {...props}
      activeColumn={activeColumn}
      onSelectColumn={setActiveColumn}
      activeVerseIndex={bodyActiveVerseIndex}
      sectionRef={sectionRef}
    />
  );
};

export const FullDharaniSummaryCard = React.memo(
  FullDharaniSummaryCardWrapper,
  (prev, next) =>
    prev.entry === next.entry &&
    prev.config === next.config &&
    prev.activeVerseIndex === next.activeVerseIndex &&
    prev.verseArrayIndexOffset === next.verseArrayIndexOffset &&
    prev.summaryTitleOverride === next.summaryTitleOverride &&
    prev.embeddedMantras === next.embeddedMantras &&
    prev.initialActiveColumn === next.initialActiveColumn &&
    areScriptLayerControlsEqual(prev.scriptLayerControls, next.scriptLayerControls) &&
    prev.onToggleScriptLayer === next.onToggleScriptLayer &&
    prev.sanskritLinks === next.sanskritLinks &&
    prev.onOpenWikiLinkEntry === next.onOpenWikiLinkEntry &&
    Boolean(prev.onPlayVerse) === Boolean(next.onPlayVerse) &&
    Boolean(prev.onOpenInterlinearTab) === Boolean(next.onOpenInterlinearTab) &&
    Boolean(prev.onToggleHideDerivedReference) === Boolean(next.onToggleHideDerivedReference) &&
    Boolean(prev.onToggleRainbowLineGuide) === Boolean(next.onToggleRainbowLineGuide)
);
