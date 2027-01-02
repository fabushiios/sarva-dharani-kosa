import '../../styles/reader.css';
import '../../styles/components.css';
import '../../styles/scriptorium.css';
import React, { Suspense, useMemo, useEffect, useRef, useState } from 'react';
import { Volume2, Sparkles, Share2 } from 'lucide-react';
import type { DharaniVerse, ScriptVisibilityConfig } from '../../types/kosaTypes';
import { lazyWithRetry } from '../../core/network/chunkLoadRecovery';

const HanMantraReconstructionStudio = lazyWithRetry(() =>
  import('../sanskrit/HanMantraReconstructionStudio').then((m) => ({
    default: m.HanMantraReconstructionStudio,
  }))
);
import { iastToDevanagari, iastToSiddham } from '../../core/sanskrit/transliterator';
import { analyzeSanskritProsody } from '../../core/sanskrit/prosody';
import {
  coalesceSubscriptRuns,
  enrichSyllablesWithPhonetics,
  formatModernPhoneticWithIastOption,
  generateVerseChinesePhonetics,
  mapAksharaIastSequenceToPhonetics,
  type AksharaPhoneticInput,
} from '../../core/sanskrit/phoneticMapper';
import {
  alignClassicalTranslitToSyllables,
  alignSiddhamAksharasToSyllables,
  alignWhitespaceTokensToSyllables,
  buildSiddhamSyllableTokens,
  classifySiddhamUpperTier,
  groupAlignedSiddhamTokensByWord,
  groupSiddhamSyllableTokensBySubword,
  resolveSiddhamAksharaIastRuby,
} from '../../core/sanskrit/translitPlaybackAlign';
import {
  isCbetaSiddhamRomanizedIast,
  isClassicalChineseOnlyVerse,
  isFangshanReconstructedChantableVerse,
  resolveEffectiveVerseFields,
  resolveEffectiveWordGlosses,
  resolveVerseMixedSegments,
  resolveVersePlaybackTokenOrigins,
  type EntryFieldOriginState,
  type ProvenanceTextSegment,
} from '../../core/provenance/fieldProvenance';
import { sanskritAudioEngine } from '../../services/audio/sanskritAudioEngine';
import {
  getReadingViewportBounds,
  scrollActiveViewportByDeltaY,
} from '../../core/dom/scrollUtils';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import { PhoneticText } from '../common/PhoneticText';
import { SiddhamAksharaRuby, SiddhamStringRuby } from '../common/SiddhamIastRubyText';
import { RainbowLineGuide } from '../common/RainbowLineGuide';
import {
  usePlaybackProgressBar,
  usePlaybackSelector,
} from '../audio/usePlaybackSelector';

const selectCurrentSyllableIndex = (s: { currentSyllableIndex: number | null }) =>
  s.currentSyllableIndex;

interface VerseBlockProps {
  verse: DharaniVerse;
  config: ScriptVisibilityConfig;
  isVersePlaying: boolean;
  isLoadingAudio?: boolean;
  activeSyllableIndex?: number | null;
  overrideHoveredRange?: { firstSylIndex: number; lastSylIndex: number } | null;
  verseProgress?: number;
  autoScroll: boolean;
  /** Optional inline mantra annotation when this verse belongs to an embedded mantra inside a sutra chapter */
  mantraAnnotation?: {
    ordinalLabel: string;
    title: string;
    shortTitle: string;
    isStart: boolean;
  } | null;
  /** Optional sutra metadata for 6-Layer Sanskrit Phonetic Reconstruction Studio */
  sutraContext?: {
    sutraId?: string;
    sutraTitleZh?: string;
    translatorZh?: string;
    sutraMantras?: ReadonlyArray<{
      id: string;
      ordinalLabel: string;
      title: string;
      zhText: string;
      surroundingProseZh?: string;
    }>;
    activeMantraId?: string;
  };
  /** Optional override (e.g. Theater dark drawer) to delegate opening the Reconstruction Studio */
  onOpenReconstruction?: () => void;
  onPlayVerse: () => void;
  onPlaySyllable: (iastSyl: string) => void;
  onShareVerse?: () => void;
}

const VerseLiveProgressBar: React.FC<{
  verseIndex: number;
  fallbackProgress: number;
}> = React.memo(({ verseIndex, fallbackProgress }) => {
  const fillRef = useRef<HTMLDivElement | null>(null);
  usePlaybackProgressBar(fillRef, {
    active: true,
    verseIndex,
    minFraction: 0.04,
    fallbackFraction: fallbackProgress,
  });

  const initialScale = Math.min(1, Math.max(0.04, fallbackProgress || 0.04));

  return (
    <div
      style={{
        height: '4px',
        width: '100%',
        background: 'var(--bg-subtle)',
        borderRadius: '999px',
        overflow: 'hidden',
      }}
    >
      <div
        ref={fillRef}
        className="verse-live-progress-fill"
        style={{
          height: '100%',
          width: '100%',
          background: 'linear-gradient(90deg, #b91c1c 0%, #d97706 100%)',
          transformOrigin: 'left center',
          transform: `scaleX(${initialScale})`,
          willChange: 'transform',
        }}
      />
    </div>
  );
});

const VerseBlockInner: React.FC<VerseBlockProps> = ({
  verse,
  config,
  isVersePlaying,
  isLoadingAudio = false,
  activeSyllableIndex,
  overrideHoveredRange,
  verseProgress = 0,
  autoScroll,
  mantraAnnotation = null,
  sutraContext,
  onOpenReconstruction,
  onPlayVerse,
  onPlaySyllable,
  onShareVerse,
}) => {
  const isChineseOnly = useMemo(() => isClassicalChineseOnlyVerse(verse), [verse]);
  const isFangshanReconstructed = useMemo(
    () => isFangshanReconstructedChantableVerse(verse),
    [verse]
  );
  // For DB1 Fangshan verses, show full playable dual-color view by default;
  // toggling `hideDerivedReference` switches cleanly to strict stone-only view.
  const showStrictChineseOnly =
    isChineseOnly && (!isFangshanReconstructed || Boolean(config.hideDerivedReference));
  const rainbowEnabled = config.showRainbowLineGuide !== false;

  const effective = useMemo(
    () =>
      showStrictChineseOnly
        ? null
        : resolveEffectiveVerseFields(verse, config.showPhoneticIastBracket),
    [verse, showStrictChineseOnly, config.showPhoneticIastBracket]
  );

  const [isCardHovered, setIsCardHovered] = useState(false);
  const [reconstructOpen, setReconstructOpen] = useState(false);
  const [hoveredRange, setHoveredRange] = useState<{
    firstSylIndex: number;
    lastSylIndex: number;
    tokenKey: string;
  } | null>(null);

  useEffect(() => {
    setIsCardHovered(false);
    setHoveredRange(null);
  }, [verse.id]);

  const effectiveHoveredRange =
    overrideHoveredRange !== undefined ? overrideHoveredRange : hoveredRange;

  // Lazily activate inline syllable tokens when playing OR while pointer hovers this verse card
  // so 487-verse chapters stay lightweight at rest yet light up across every script on mouse hover.
  const enableInteractiveTokens =
    isVersePlaying || isCardHovered || Boolean(effectiveHoveredRange);

  // Only run prosody + syllable enrichment when playing, hovered, OR when prosody meter pills are visible
  const needsSyllableAnalysis =
    !showStrictChineseOnly && (enableInteractiveTokens || config.showProsodyMeter);

  const syllables = useMemo(
    () => (needsSyllableAnalysis ? analyzeSanskritProsody(verse.iast) : []),
    [verse.iast, needsSyllableAnalysis]
  );

  // Only needed during active playback/hover to choose inline syllable-by-syllable vs token highlight
  const canUseInlineModernSyllables = useMemo(() => {
    if (showStrictChineseOnly || !enableInteractiveTokens) return false;
    const concrete = (verse.modernPhoneticZh || '').trim();
    if (!concrete) return true;
    // Strip stored `(iast)` brackets & ` · ` separators before comparing so DB1 Fangshan & GRETIL
    // verses always receive exact syllable-by-syllable highlighting during audio playback.
    const normalizedConcrete = formatModernPhoneticWithIastOption(concrete, verse.iast, false)
      .replace(/\s+/g, ' ')
      .trim();
    const autoPlain = generateVerseChinesePhonetics(verse.iast, false)
      .modernPhoneticZh.replace(/\s+/g, ' ')
      .trim();
    return normalizedConcrete === autoPlain;
  }, [verse.iast, verse.modernPhoneticZh, showStrictChineseOnly, enableInteractiveTokens]);

  const rowClassForOrigin = (origin: EntryFieldOriginState): string =>
    origin === 'db-original' ? 'is-original-row' : origin === 'mixed' ? 'is-mixed-row' : 'is-reference-row';

  const wordsResult = useMemo(() => {
    if (showStrictChineseOnly || !config.showWordGloss) {
      return { words: [], sectionState: 'derived-reference' as EntryFieldOriginState };
    }
    const res = resolveEffectiveWordGlosses(verse);
    if (config.hideDerivedReference) {
      return {
        words: res.words.filter((w) => w.origin === 'db-original'),
        sectionState: 'db-original' as EntryFieldOriginState,
      };
    }
    return res;
  }, [showStrictChineseOnly, config.showWordGloss, config.hideDerivedReference, verse]);

  const shouldShowLayer = (enabled: boolean, origin: EntryFieldOriginState): boolean =>
    enabled && (!config.hideDerivedReference || origin !== 'derived-reference');

  const enrichedSyllables = useMemo(
    () => (needsSyllableAnalysis ? enrichSyllablesWithPhonetics(syllables) : []),
    [syllables, needsSyllableAnalysis]
  );

  // Only needed during active playback/hover for inline Siddhaṃ & Devanāgarī subword highlighting
  const enrichedSubwords = useMemo(() => {
    if (showStrictChineseOnly || !enableInteractiveTokens) return [];
    const groups: Array<{
      key: number;
      iast: string;
      modernZh: string;
      siddham: string;
      devanagari: string;
      firstSylIndex: number;
      lastSylIndex: number;
      dandaBefore?: '|' | '||';
      dandaAfter?: '|' | '||';
    }> = [];
    for (const syl of enrichedSyllables) {
      const swKey = syl.subwordIndex ?? syl.wordIndex ?? syl.index;
      const last = groups[groups.length - 1];
      if (last && last.key === swKey) {
        last.iast += syl.iast;
        last.modernZh += syl.modernZh;
        last.lastSylIndex = syl.index;
        if (syl.dandaAfter) last.dandaAfter = syl.dandaAfter;
      } else {
        groups.push({
          key: swKey,
          iast: syl.iast,
          modernZh: syl.modernZh,
          siddham: '',
          devanagari: '',
          firstSylIndex: syl.index,
          lastSylIndex: syl.index,
          dandaBefore: syl.dandaBefore,
          dandaAfter: syl.dandaAfter,
        });
      }
    }
    for (const g of groups) {
      g.siddham = iastToSiddham(g.iast);
      g.devanagari = iastToDevanagari(g.iast);
    }
    return groups;
  }, [enrichedSyllables, showStrictChineseOnly, enableInteractiveTokens]);

  const alignedClassicalTokens = useMemo(
    () =>
      !showStrictChineseOnly &&
      enableInteractiveTokens &&
      effective &&
      effective.classicalTranslitOrigin !== 'derived-reference' &&
      effective.classicalTranslitZh.trim().length > 0 &&
      syllables.length > 0
        ? alignClassicalTranslitToSyllables(effective.classicalTranslitZh, syllables)
        : [],
    [showStrictChineseOnly, enableInteractiveTokens, effective, syllables]
  );

  const alignedFallbackModernTokens = useMemo(
    () =>
      !showStrictChineseOnly &&
      enableInteractiveTokens &&
      !canUseInlineModernSyllables &&
      effective &&
      effective.modernPhoneticZh.trim().length > 0 &&
      syllables.length > 0
        ? alignWhitespaceTokensToSyllables(effective.modernPhoneticZh, syllables)
        : [],
    [showStrictChineseOnly, enableInteractiveTokens, canUseInlineModernSyllables, effective, syllables]
  );

  const siddhamSyllableTokens = useMemo(
    () =>
      !showStrictChineseOnly &&
      enableInteractiveTokens &&
      effective &&
      (effective.siddhamOrigin === 'derived-reference' || effective.siddhamOrigin === 'mixed') &&
      enrichedSyllables.length > 0
        ? buildSiddhamSyllableTokens(
            enrichedSyllables,
            effective.siddhamOrigin === 'mixed' ? verse.siddhamOriginal : undefined
          )
        : [],
    [showStrictChineseOnly, enableInteractiveTokens, effective, enrichedSyllables, verse.siddhamOriginal]
  );

  const siddhamWordGroups = useMemo(
    () => groupSiddhamSyllableTokensBySubword(siddhamSyllableTokens),
    [siddhamSyllableTokens]
  );

  const alignedOriginalSiddhamTokens = useMemo(
    () =>
      !showStrictChineseOnly &&
      enableInteractiveTokens &&
      effective &&
      effective.siddhamOrigin === 'db-original' &&
      effective.siddhamText.trim().length > 0 &&
      syllables.length > 0
        ? alignSiddhamAksharasToSyllables(effective.siddhamText, syllables)
        : [],
    [showStrictChineseOnly, enableInteractiveTokens, effective, syllables]
  );

  const groupedOriginalSiddhamChunks = useMemo(
    () => groupAlignedSiddhamTokensByWord(alignedOriginalSiddhamTokens),
    [alignedOriginalSiddhamTokens]
  );

  // When Siddhaṃ is enabled in Reader mode, align interactive IAST/Phonetic tokens and the live
  // reading spotlight to the exact orthographic Siddhaṃ akṣara boundaries (`tyu/₍蒂₎尤`, `tpa/₍特₎巴`).
  const siddhamAlignedMap = useMemo(() => {
    if (
      showStrictChineseOnly ||
      !enableInteractiveTokens ||
      !effective ||
      !shouldShowLayer(config.showSiddham, effective.siddhamOrigin) ||
      enrichedSyllables.length === 0
    ) {
      return null;
    }
    const sylByIndex = new Map<number, (typeof enrichedSyllables)[number]>();
    for (const s of enrichedSyllables) sylByIndex.set(s.index, s);

    type AnchorItem = {
      firstSylIndex: number;
      lastSylIndex: number;
      siddham: string;
      iast: string;
    };
    const anchors: AnchorItem[] = [];
    if (siddhamSyllableTokens.length > 0) {
      for (const t of siddhamSyllableTokens) {
        const akIast = (t.aksharaIast || resolveSiddhamAksharaIastRuby(t.siddham, t.iast) || t.iast).trim();
        anchors.push({
          firstSylIndex: t.sylIndex,
          lastSylIndex: t.lastSylIndex,
          siddham: t.siddham,
          iast: akIast,
        });
      }
    } else if (alignedOriginalSiddhamTokens.length > 0) {
      for (const t of alignedOriginalSiddhamTokens) {
        if (t.kind !== 'token') continue;
        const akIast = (
          t.aksharaIast ||
          resolveSiddhamAksharaIastRuby(t.text, t.iastToSpeak) ||
          t.iastToSpeak
        ).trim();
        anchors.push({
          firstSylIndex: t.firstSylIndex,
          lastSylIndex: t.lastSylIndex,
          siddham: t.text,
          iast: akIast,
        });
      }
    }
    if (anchors.length === 0) return null;

    const inputs: AksharaPhoneticInput[] = anchors.map((a, idx) => {
      const firstSyl = sylByIndex.get(a.firstSylIndex);
      const lastSyl = sylByIndex.get(a.lastSylIndex) ?? firstSyl;
      const nextA = idx + 1 < anchors.length ? anchors[idx + 1] : undefined;
      const nextFirstSyl = nextA ? sylByIndex.get(nextA.firstSylIndex) : undefined;
      const prevA = idx > 0 ? anchors[idx - 1] : undefined;
      const prevLastSyl = prevA ? sylByIndex.get(prevA.lastSylIndex) : undefined;
      const sameSubwordNext = Boolean(
        nextFirstSyl &&
          lastSyl &&
          lastSyl.subwordIndex !== undefined &&
          lastSyl.subwordIndex === nextFirstSyl.subwordIndex
      );
      const sameSubwordPrev = Boolean(
        prevLastSyl &&
          firstSyl &&
          firstSyl.subwordIndex !== undefined &&
          firstSyl.subwordIndex === prevLastSyl.subwordIndex
      );
      return {
        iast: a.iast,
        isWordStart: !sameSubwordPrev && Boolean(firstSyl?.isWordStart),
        isWordEnd: !sameSubwordNext && Boolean(lastSyl?.isWordEnd),
        sameSubwordNext,
        acrossPauseNext: Boolean(lastSyl?.dandaAfter || nextFirstSyl?.dandaBefore),
      };
    });

    const mapped = mapAksharaIastSequenceToPhonetics(inputs);
    const out = new Map<number, { iast: string; modernZh: string; siddham: string }>();
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      const existing = out.get(a.firstSylIndex);
      const nextIast = existing ? `${existing.iast}${a.iast}` : a.iast;
      const nextMod = coalesceSubscriptRuns(
        existing ? `${existing.modernZh}${mapped[i]?.modernZh || ''}` : mapped[i]?.modernZh || ''
      );
      const nextSid = existing ? `${existing.siddham}${a.siddham}` : a.siddham;
      out.set(a.firstSylIndex, { iast: nextIast, modernZh: nextMod, siddham: nextSid });
    }
    return out;
  }, [
    showStrictChineseOnly,
    enableInteractiveTokens,
    effective,
    config.showSiddham,
    config.hideDerivedReference,
    enrichedSyllables,
    siddhamSyllableTokens,
    alignedOriginalSiddhamTokens,
  ]);

  const alignedOriginalDevanagariTokens = useMemo(
    () =>
      !showStrictChineseOnly &&
      enableInteractiveTokens &&
      effective &&
      effective.devanagariOrigin === 'db-original' &&
      effective.devanagariText.trim().length > 0 &&
      syllables.length > 0
        ? alignWhitespaceTokensToSyllables(effective.devanagariText, syllables)
        : [],
    [showStrictChineseOnly, enableInteractiveTokens, effective, syllables]
  );

  const mixedSiddhamSegments = useMemo(
    () =>
      !showStrictChineseOnly && effective?.siddhamOrigin === 'mixed'
        ? resolveVerseMixedSegments(verse, 'siddham', config.showPhoneticIastBracket)
        : null,
    [showStrictChineseOnly, verse, effective?.siddhamOrigin, config.showPhoneticIastBracket]
  );

  const mixedDevanagariSegments = useMemo(
    () =>
      !showStrictChineseOnly && effective?.devanagariOrigin === 'mixed'
        ? resolveVerseMixedSegments(verse, 'devanagari', config.showPhoneticIastBracket)
        : null,
    [showStrictChineseOnly, verse, effective?.devanagariOrigin, config.showPhoneticIastBracket]
  );

  const mixedIastSegments = useMemo(
    () =>
      !showStrictChineseOnly && effective?.iastOrigin === 'mixed'
        ? resolveVerseMixedSegments(verse, 'iast', config.showPhoneticIastBracket)
        : null,
    [showStrictChineseOnly, verse, effective?.iastOrigin, config.showPhoneticIastBracket]
  );

  const hasAnyMixedPlaybackLayer = Boolean(
    effective &&
      (effective.siddhamOrigin === 'mixed' ||
        effective.devanagariOrigin === 'mixed' ||
        effective.iastOrigin === 'mixed')
  );

  const playbackTokenOrigins = useMemo(
    () =>
      !showStrictChineseOnly && enableInteractiveTokens && hasAnyMixedPlaybackLayer
        ? resolveVersePlaybackTokenOrigins(
            verse,
            enrichedSubwords.map((sw) => sw.iast),
            enrichedSyllables.map((s) => s.iast)
          )
        : null,
    [showStrictChineseOnly, enableInteractiveTokens, hasAnyMixedPlaybackLayer, verse, enrichedSubwords, enrichedSyllables]
  );

  const renderMixedSegments = (segments: ProvenanceTextSegment[], keyPrefix: string) =>
    segments.map((seg, idx) => (
      <span
        key={`${keyPrefix}-${idx}`}
        className={seg.origin === 'db-original' ? 'prov-seg-orig' : 'prov-seg-ref'}
      >
        {seg.text}
      </span>
    ));

  const shouldSubscribeLiveSyllable = isVersePlaying && activeSyllableIndex === undefined;
  const liveSyllableIndex = usePlaybackSelector(
    selectCurrentSyllableIndex,
    Object.is,
    shouldSubscribeLiveSyllable
  );
  const resolvedActiveSylIndex =
    activeSyllableIndex !== undefined ? activeSyllableIndex : liveSyllableIndex;

  const effectiveActiveSylIndex = isVersePlaying
    ? (resolvedActiveSylIndex ?? enrichedSyllables[0]?.index ?? 1)
    : null;

  const activeSyl = useMemo(
    () =>
      effectiveActiveSylIndex !== null
        ? enrichedSyllables.find((s) => s.index === effectiveActiveSylIndex) ||
          enrichedSyllables[0] ||
          null
        : null,
    [enrichedSyllables, effectiveActiveSylIndex]
  );

  const activeClassicalSegmentText = useMemo(() => {
    if (effectiveActiveSylIndex === null || alignedClassicalTokens.length === 0) return '';
    const hit = alignedClassicalTokens.find(
      (t) =>
        t.kind === 'token' &&
        effectiveActiveSylIndex >= t.firstSylIndex &&
        effectiveActiveSylIndex <= t.lastSylIndex
    );
    return hit ? hit.text : '';
  }, [alignedClassicalTokens, effectiveActiveSylIndex]);

  const isHoverMatched = (firstSylIndex: number, lastSylIndex: number): boolean => {
    if (!effectiveHoveredRange) return false;
    return (
      firstSylIndex <= effectiveHoveredRange.lastSylIndex &&
      effectiveHoveredRange.firstSylIndex <= lastSylIndex
    );
  };

  const makeTokenHoverProps = (firstSylIndex: number, lastSylIndex: number, tokenKey: string) => ({
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType === 'touch') return;
      setHoveredRange((cur) =>
        cur &&
        cur.firstSylIndex === firstSylIndex &&
        cur.lastSylIndex === lastSylIndex &&
        cur.tokenKey === tokenKey
          ? cur
          : { firstSylIndex, lastSylIndex, tokenKey }
      );
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType === 'touch') return;
      setHoveredRange((cur) => (cur?.tokenKey === tokenKey ? null : cur));
    },
  });

  const activePillRef = useRef<HTMLButtonElement | null>(null);
  const activeInlineIastRef = useRef<HTMLSpanElement | null>(null);
  const activeInlinePhoneticRef = useRef<HTMLSpanElement | null>(null);
  const activeInlineClassicalRef = useRef<HTMLSpanElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const lastScrollTimeRef = useRef<number>(0);
  const lastMeasureTimeRef = useRef<number>(0);
  const cardFitsViewportRef = useRef<boolean>(false);
  const wasPlayingRef = useRef<boolean>(false);

  useEffect(() => {
    if (!isVersePlaying) {
      wasPlayingRef.current = false;
      cardFitsViewportRef.current = false;
      return;
    }
    if (!autoScroll || typeof window === 'undefined') return;

    const justStartedVerse = !wasPlayingRef.current;
    wasPlayingRef.current = true;

    // For short/normal verse cards that already fit comfortably in the viewport after the
    // initial verse-start scroll, skip per-syllable getBoundingClientRect() forced reflows completely!
    if (!justStartedVerse && cardFitsViewportRef.current) {
      return;
    }

    const nowCheck = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!justStartedVerse && nowCheck - lastMeasureTimeRef.current < 260) {
      return;
    }

    let rafHandle: number | null = null;

    const alignViewportToActiveVerse = () => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      lastMeasureTimeRef.current = now;
      const bounds = getReadingViewportBounds();

      if (justStartedVerse && cardRef.current) {
        const cardRect = cardRef.current.getBoundingClientRect();
        // Keep the entire newly active verse card comfortably framed in the upper-middle reading zone
        const isTallCard = cardRect.height > bounds.height * 0.56;
        cardFitsViewportRef.current = cardRect.height <= bounds.height * 0.68;
        const desiredTop = isTallCard
          ? bounds.top + Math.min(84, Math.round(bounds.height * 0.14))
          : bounds.centerY - Math.min(170, Math.round(cardRect.height * 0.44));
        const deltaY = cardRect.top - desiredTop;
        if (Math.abs(deltaY) > 18) {
          lastScrollTimeRef.current = now;
          scrollActiveViewportByDeltaY(deltaY, 'smooth');
        }
        return;
      }

      const targetEl =
        activeInlinePhoneticRef.current ||
        activeInlineClassicalRef.current ||
        activeInlineIastRef.current ||
        activePillRef.current ||
        cardRef.current;
      if (!targetEl) return;

      const rect = targetEl.getBoundingClientRect();
      const elCenterY = rect.top + rect.height / 2;
      const comfortTop = bounds.top + bounds.height * 0.16;
      const comfortBottom = bounds.bottom - bounds.height * 0.22;

      if (
        (elCenterY < comfortTop || elCenterY > comfortBottom) &&
        now - lastScrollTimeRef.current > 240
      ) {
        const deltaY = elCenterY - bounds.centerY;
        lastScrollTimeRef.current = now;
        scrollActiveViewportByDeltaY(deltaY, 'smooth', { durationMs: 170 });
      }
    };

    // Always measure inside rAF (never synchronously inside useEffect right after React DOM writes)
    if (typeof requestAnimationFrame === 'function') {
      rafHandle = requestAnimationFrame(alignViewportToActiveVerse);
    } else {
      alignViewportToActiveVerse();
    }

    return () => {
      if (rafHandle !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafHandle);
      }
    };
  }, [isVersePlaying, effectiveActiveSylIndex, autoScroll]);

  if (showStrictChineseOnly) {
    // Extract ONLY authentic stone-carved <cb:tt> Siddhaṃ + CBETA <charDecl> IAST tokens
    // actually present on this verse (zero reverse-reconstructed Sanskrit for unmarked syllables!)
    const authenticStoneTokens: Array<{ siddham: string; iast: string; zh: string }> = [];
    const ttLineMatch = (verse.tangNoteZh || '').match(/石经原刻悉昙对音(?:（[^）]+）)?：([^｜]+)/);
    if (ttLineMatch) {
      for (const part of ttLineMatch[1].split(/\s+·\s+/)) {
        const cleaned = part.trim();
        const m = cleaned.match(/^([^\s(]+)\(([^=)]+)=([^)]+)\)$/);
        if (m) {
          authenticStoneTokens.push({
            siddham: m[1].trim(),
            iast: m[2].trim(),
            zh: m[3].trim(),
          });
        }
      }
    } else if (verse.originalSiddhamTokens && verse.originalSiddhamTokens.length > 0) {
      for (let i = 0; i < verse.originalSiddhamTokens.length; i++) {
        const sid = verse.originalSiddhamTokens[i]?.trim();
        if (!sid) continue;
        authenticStoneTokens.push({
          siddham: sid,
          iast: verse.originalIastTokens?.[i]?.trim() || '',
          zh: '',
        });
      }
    } else if (verse.originalIastTokens && verse.originalIastTokens.length > 0) {
      for (const tokIast of verse.originalIastTokens) {
        const cleanIast = tokIast.trim();
        if (!cleanIast) continue;
        authenticStoneTokens.push({
          siddham: iastToSiddham(cleanIast),
          iast: cleanIast,
          zh: '',
        });
      }
    }

    return (
      <article
        ref={cardRef}
        id={`verse-card-${verse.id}`}
        className={`verse-card is-chinese-phonetic-verse${mantraAnnotation ? ' is-inline-mantra-card' : ''}`}
      >
        <div className="verse-card-header">
          <div className="verse-index-badge">
            <span>第 {String(verse.index).padStart(2, '0')} 句</span>
            {mantraAnnotation && (
              <span
                className="verse-mantra-inline-pill"
                title={`本章标注咒语：${mantraAnnotation.ordinalLabel} · ${mantraAnnotation.title}`}
              >
                <Sparkles size={10} aria-hidden="true" />
                <span>
                  {mantraAnnotation.isStart
                    ? `${mantraAnnotation.ordinalLabel} · ${mantraAnnotation.shortTitle}`
                    : `${mantraAnnotation.ordinalLabel} · 咒语`}
                </span>
              </span>
            )}
            {verse.tangNoteZh && (
              <span className="tang-note-tag" title="原典夹注">
                <Sparkles size={11} style={{ marginRight: '3px', verticalAlign: '-1px' }} />
                {verse.tangNoteZh}
              </span>
            )}
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
            {verse.hanClauseKind !== 'head' &&
              verse.hanClauseKind !== 'text' &&
              Boolean(verse.classicalTranslitZh?.trim()) && (
                <button
                  id={`reconstruct-verse-btn-${verse.id}`}
                  type="button"
                  className="btn-scholarly gold"
                  onClick={() => {
                    if (onOpenReconstruction) {
                      onOpenReconstruction();
                    } else {
                      setReconstructOpen(true);
                    }
                  }}
                  title="本句无传世梵本 · 打开六层学术拟音校勘与 48kHz 梵音试听（参考拟音）"
                >
                  <Sparkles size={13} />
                  <span>六层拟音</span>
                </button>
              )}
            {onShareVerse && (
              <button
                id={`share-verse-btn-${verse.id}`}
                type="button"
                className="btn-scholarly"
                onClick={onShareVerse}
              >
                <Share2 size={13} />
                <span>分享</span>
              </button>
            )}
          </div>
        </div>

        <div className="script-row is-original-row">
          <span className="script-label" style={{ color: 'var(--accent-vermilion)' }}>
            <span>原典古汉音</span>
            <ProvenanceBadge state="db-original" field="classicalTranslitZh" compact />
          </span>
          <RainbowLineGuide
            enabled={rainbowEnabled && verse.classicalTranslitZh.length >= 32}
            className="script-content-classical-zh"
            style={{ fontSize: '1.08rem', lineHeight: 1.85 }}
            measureKey={`vb-strict-cls|${verse.id}|${verse.classicalTranslitZh.length}`}
          >
            {verse.classicalTranslitZh}
          </RainbowLineGuide>
        </div>

        {authenticStoneTokens.length > 0 && (
          <div className="script-row is-reference-row" style={{ alignItems: 'flex-start' }}>
            <span className="script-label">
              <span>原载悉昙/IAST</span>
              <ProvenanceBadge
                state="derived-reference"
                field="iast"
                compact
                customLabel="◇ 悉昙字表转写"
                customTooltip="【原载悉昙 + 字表转写】仅展示本句 CBETA XML <cb:tt> 实刻之悉昙梵字与 <charDecl> #SD-* 官方罗马转写，点击可听发音。"
              />
            </span>
            <div className="partial-siddham-iast-chips">
              {authenticStoneTokens.map((tok, tIdx) => (
                <button
                  key={`${verse.id}-st-${tIdx}`}
                  type="button"
                  className="partial-siddham-iast-chip"
                  onClick={() => tok.iast && onPlaySyllable(tok.iast)}
                  title={`点击听取 ${tok.iast} 发音`}
                >
                  {tok.siddham && (
                    <span className="siddham-glyph partial-chip-sid">{tok.siddham}</span>
                  )}
                  <span className="partial-chip-iast">{tok.iast}</span>
                  {tok.zh && <span className="partial-chip-zh">{tok.zh}</span>}
                </button>
              ))}
            </div>
          </div>
        )}

        {reconstructOpen && verse.classicalTranslitZh && (
          <Suspense fallback={null}>
            <HanMantraReconstructionStudio
              open={true}
              onClose={() => setReconstructOpen(false)}
              zhText={verse.classicalTranslitZh}
              sutraId={sutraContext?.sutraId}
              sutraTitleZh={sutraContext?.sutraTitleZh}
              translatorZh={sutraContext?.translatorZh}
              sutraMantras={sutraContext?.sutraMantras}
              activeMantraId={sutraContext?.activeMantraId}
              mantraTitle={mantraAnnotation?.title || verse.tangNoteZh}
              theme="auto"
            />
          </Suspense>
        )}
      </article>
    );
  }

  if (!effective) return null;

  return (
    <article
      ref={cardRef}
      id={`verse-card-${verse.id}`}
      className={`verse-card ${isVersePlaying ? 'playing' : ''}${mantraAnnotation ? ' is-inline-mantra-card' : ''}`}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') setIsCardHovered(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'touch') {
          setIsCardHovered(false);
          setHoveredRange(null);
        }
      }}
    >
      <div className="verse-card-header">
        <div className="verse-index-badge">
          <span>第 {String(verse.index).padStart(2, '0')} 句</span>
          {mantraAnnotation && (
            <span
              className="verse-mantra-inline-pill"
              title={`本章标注咒语：${mantraAnnotation.ordinalLabel} · ${mantraAnnotation.title}`}
            >
              <Sparkles size={10} aria-hidden="true" />
              <span>
                {mantraAnnotation.isStart
                  ? `${mantraAnnotation.ordinalLabel} · ${mantraAnnotation.shortTitle}`
                  : `${mantraAnnotation.ordinalLabel} · 咒语`}
              </span>
            </span>
          )}
          {verse.tangNoteZh && (
            <span className="tang-note-tag" title="唐代原典夹注 / 写本出注">
              <Sparkles size={11} style={{ marginRight: '3px', verticalAlign: '-1px' }} />
              {verse.tangNoteZh}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
          {onShareVerse && (
            <button
              id={`share-verse-btn-${verse.id}`}
              type="button"
              className="btn-scholarly"
              onClick={onShareVerse}
            >
              <Share2 size={13} />
              <span>分享</span>
            </button>
          )}
          <button
            id={`play-verse-btn-${verse.id}`}
            type="button"
            className={`btn-scholarly ${isVersePlaying ? 'primary' : ''}`}
            onMouseEnter={() => sanskritAudioEngine.prewarmSingleVerse(verse)}
            onFocus={() => sanskritAudioEngine.prewarmSingleVerse(verse)}
            onClick={onPlayVerse}
          >
            <Volume2 size={14} />
            <span>{isVersePlaying ? (isLoadingAudio ? '合成中...' : '跟诵中...') : '本句跟诵'}</span>
          </button>
        </div>
      </div>

      {isVersePlaying && (
        <>
          <VerseLiveProgressBar verseIndex={verse.index} fallbackProgress={verseProgress} />

          {activeSyl && (() => {
            const spotAk = siddhamAlignedMap?.get(activeSyl.index);
            const spotIast = spotAk?.iast || activeSyl.iast;
            const spotModern = spotAk?.modernZh || activeSyl.modernZh;
            const spotSiddham = spotAk?.siddham || activeSyl.siddham;
            return (
              <div className="live-reading-spotlight" role="status" aria-live="polite">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
                  <span className="spotlight-badge-now">
                    ● {isLoadingAudio ? '准备发音' : `正在跟读 (${activeSyl.index}/${enrichedSyllables.length})`}
                  </span>
                  <div className="spotlight-syllable-focus">
                    <span className="spotlight-token-chip">
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>梵音</span>
                      <strong style={{ fontFamily: 'var(--font-iast)', fontSize: '1.1rem', color: 'var(--accent-vermilion)' }}>
                        {spotIast}
                      </strong>
                    </span>
                    <span className="spotlight-token-chip">
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>拼读</span>
                      <strong style={{ fontSize: '1.02rem', color: 'var(--accent-jade)' }}>
                        <PhoneticText text={spotModern} />
                      </strong>
                    </span>
                    {activeClassicalSegmentText && (
                      <span className="spotlight-token-chip">
                        <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>古汉</span>
                        <strong style={{ fontSize: '1.04rem', color: 'var(--accent-vermilion)' }}>
                          {activeClassicalSegmentText}
                        </strong>
                      </span>
                    )}
                    <span className="spotlight-token-chip">
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>悉昙</span>
                      <strong style={{ fontFamily: 'var(--font-siddham)', fontSize: '1.15rem', color: 'var(--accent-vermilion)' }}>
                        {spotSiddham}
                      </strong>
                    </span>
                  </div>
                </div>
                <span style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--accent-gold)' }}>
                  {activeSyl.weight === 'guru' ? '— Guru 重音' : '⏑ Laghu 轻音'}
                </span>
              </div>
            );
          })()}
        </>
      )}

      {verse.diplomaticOriginal && (() => {
        const isTibDip = /[\u0F00-\u0FFF]/.test(verse.diplomaticOriginal);
        const isPureTibVerse = isTibDip && !(verse.iast && verse.iast.trim());
        return (
          <>
            <div className="script-row is-original-row">
              <span className="script-label" style={{ color: 'var(--accent-lapis)' }}>
                <span>{isTibDip ? '藏文原典' : '写本原貌'}</span>
                <ProvenanceBadge state="db-original" compact />
              </span>
              <div
                className={isTibDip ? 'tibetan-glyph' : 'script-content-iast'}
                style={{
                  padding: isTibDip ? '0.4rem 0.72rem' : '0.28rem 0.62rem',
                  fontSize: isTibDip ? '1.35rem' : undefined,
                  background: 'var(--accent-lapis-soft)',
                  borderRadius: 'var(--radius-xs)',
                  borderLeft: '3px solid var(--accent-lapis)',
                }}
              >
                {verse.diplomaticOriginal}
              </div>
            </div>
            {isPureTibVerse && verse.tibetanPhoneticLatin && (
              <div className="script-row is-reference-row">
                <span className="script-label">
                  <span>藏音罗马音</span>
                  <ProvenanceBadge state="derived-reference" compact />
                </span>
                <div className="script-content-iast">{verse.tibetanPhoneticLatin}</div>
              </div>
            )}
            {isPureTibVerse && verse.modernPhoneticZh && (
              <div className="script-row is-reference-row">
                <span className="script-label">
                  <span>藏音拼读</span>
                  <ProvenanceBadge state="derived-reference" compact />
                </span>
                <div className="script-content-phonetic">{verse.modernPhoneticZh}</div>
              </div>
            )}
            {isPureTibVerse && verse.tibetanWylie && (
              <div className="script-row is-reference-row">
                <span className="script-label">
                  <span>威利转写</span>
                  <ProvenanceBadge state="derived-reference" compact />
                </span>
                <div
                  className="script-content-iast"
                  style={{ fontFamily: 'var(--font-mono), var(--font-iast), monospace', fontSize: '0.88rem' }}
                >
                  {verse.tibetanWylie}
                </div>
              </div>
            )}
          </>
        );
      })()}

      {shouldShowLayer(config.showSiddham, effective.siddhamOrigin) && (
        <div className={`script-row ${rowClassForOrigin(effective.siddhamOrigin)}`}>
          <span className="script-label">
            <span>悉昙梵字</span>
            <ProvenanceBadge state={effective.siddhamOrigin} field="siddham" compact />
          </span>
          {enableInteractiveTokens &&
          siddhamWordGroups.length > 0 &&
          (effective.siddhamOrigin === 'derived-reference' || effective.siddhamOrigin === 'mixed') ? (
            <div
              className={`script-content-siddham inline-syl-strip ${config.showIast ? 'has-iast-ruby' : ''}`}
              data-siddham-iast-ruby={config.showIast ? 'true' : undefined}
              data-siddham-upper-tier={
                config.showIast
                  ? (() => {
                      const t = classifySiddhamUpperTier(effective.siddhamText);
                      return t !== 'normal' ? t : undefined;
                    })()
                  : undefined
              }
            >
              {siddhamWordGroups.map((group, gIdx) => {
                const isLastGroup = gIdx === siddhamWordGroups.length - 1;
                return (
                  <React.Fragment key={`${verse.id}-sid-w-${group.key}`}>
                    {group.dandaBefore && (
                      <span style={{ opacity: 0.65, padding: '0 0.18rem' }}>
                        {group.dandaBefore === '||' ? '\u{115C3}' : '\u{115C2}'}
                      </span>
                    )}
                    <span className="inline-siddham-word">
                      {group.items.map(({ tok, flatIdx }) => {
                        const tokKey = `${verse.id}-sid-ak-${tok.sylIndex}-${flatIdx}`;
                        const isSpoken =
                          effectiveActiveSylIndex !== null &&
                          effectiveActiveSylIndex >= tok.sylIndex &&
                          effectiveActiveSylIndex <= tok.lastSylIndex;
                        const isPast =
                          effectiveActiveSylIndex !== null && tok.lastSylIndex < effectiveActiveSylIndex;
                        const isHoverMatch = isHoverMatched(tok.sylIndex, tok.lastSylIndex);
                        const mixedTokClass =
                          effective.siddhamOrigin === 'mixed' && playbackTokenOrigins
                            ? (playbackTokenOrigins.siddhamAksharaOrigins[tok.arrayIdx] ??
                                playbackTokenOrigins.syllableOrigins[tok.arrayIdx]) === 'db-original'
                              ? 'prov-token-orig'
                              : 'prov-token-ref'
                            : '';
                        const akIast = tok.aksharaIast || tok.iast;
                        return (
                          <span
                            key={tokKey}
                            role="button"
                            tabIndex={0}
                            className={`inline-syl-token ${mixedTokClass} ${isSpoken ? 'active-spoken' : isPast ? 'past-spoken' : ''}${isHoverMatch ? ' hover-synced' : ''}`}
                            onClick={() => onPlaySyllable(akIast)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onPlaySyllable(akIast);
                              }
                            }}
                            {...makeTokenHoverProps(tok.sylIndex, tok.lastSylIndex, tokKey)}
                          >
                            <SiddhamAksharaRuby
                              glyph={tok.siddham}
                              fallbackIast={akIast}
                              enabled={Boolean(config.showIast)}
                            />
                          </span>
                        );
                      })}
                    </span>
                    {group.dandaAfter && !isLastGroup && (
                      <span style={{ opacity: 0.65, padding: '0 0.18rem' }}>
                        {group.dandaAfter === '||' ? '\u{115C3}' : '\u{115C2}'}
                      </span>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          ) : enableInteractiveTokens && groupedOriginalSiddhamChunks.length > 0 ? (
            <div
              className={`script-content-siddham inline-syl-strip ${config.showIast ? 'has-iast-ruby' : ''}`}
              data-siddham-iast-ruby={config.showIast ? 'true' : undefined}
              data-siddham-upper-tier={
                config.showIast
                  ? (() => {
                      const t = classifySiddhamUpperTier(effective.siddhamText);
                      return t !== 'normal' ? t : undefined;
                    })()
                  : undefined
              }
            >
              {groupedOriginalSiddhamChunks.map((chunk) => {
                if (chunk.kind === 'separator') {
                  return (
                    <span key={`${verse.id}-sid-orig-${chunk.key}`} style={{ opacity: 0.65, padding: '0 0.14rem' }}>
                      {chunk.text}
                    </span>
                  );
                }
                return (
                  <span key={`${verse.id}-sid-orig-${chunk.key}`} className="inline-siddham-word">
                    {chunk.items.map(({ tok, flatIdx }) => {
                      const tokKey = `${verse.id}-sid-orig-tok-${flatIdx}`;
                      const isSpoken =
                        effectiveActiveSylIndex !== null &&
                        effectiveActiveSylIndex >= tok.firstSylIndex &&
                        effectiveActiveSylIndex <= tok.lastSylIndex;
                      const isPast =
                        effectiveActiveSylIndex !== null && tok.lastSylIndex < effectiveActiveSylIndex;
                      const isHoverMatch = isHoverMatched(tok.firstSylIndex, tok.lastSylIndex);
                      const akIast = tok.aksharaIast || tok.iastToSpeak;
                      return (
                        <span
                          key={tokKey}
                          role="button"
                          tabIndex={0}
                          className={`inline-syl-token ${isSpoken ? 'active-spoken' : isPast ? 'past-spoken' : ''}${isHoverMatch ? ' hover-synced' : ''}`}
                          onClick={() => onPlaySyllable(akIast)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onPlaySyllable(akIast);
                            }
                          }}
                          {...makeTokenHoverProps(tok.firstSylIndex, tok.lastSylIndex, tokKey)}
                        >
                          <SiddhamAksharaRuby
                            glyph={tok.text}
                            fallbackIast={akIast}
                            enabled={Boolean(config.showIast)}
                          />
                        </span>
                      );
                    })}
                  </span>
                );
              })}
            </div>
          ) : (
            <RainbowLineGuide
              enabled={rainbowEnabled && effective.siddhamText.length >= 32}
              className={`script-content-siddham ${config.showIast ? 'has-iast-ruby' : ''}`}
              measureKey={`vb-sid|${verse.id}|${effective.siddhamText.length}|${config.showIast ? 1 : 0}`}
            >
              {mixedSiddhamSegments ? (
                mixedSiddhamSegments.map((seg, idx) => (
                  <span
                    key={`${verse.id}-sid-mix-${idx}`}
                    className={seg.origin === 'db-original' ? 'prov-seg-orig' : 'prov-seg-ref'}
                  >
                    <SiddhamStringRuby
                      text={seg.text}
                      enabled={Boolean(config.showIast)}
                      upperTier={classifySiddhamUpperTier(effective.siddhamText)}
                    />
                  </span>
                ))
              ) : (
                <SiddhamStringRuby
                  text={effective.siddhamText}
                  enabled={Boolean(config.showIast)}
                />
              )}
            </RainbowLineGuide>
          )}
        </div>
      )}

      {shouldShowLayer(config.showDevanagari, effective.devanagariOrigin) && (
        <div className={`script-row ${rowClassForOrigin(effective.devanagariOrigin)}`}>
          <span className="script-label">
            <span>天城梵文</span>
            <ProvenanceBadge state={effective.devanagariOrigin} field="devanagari" compact />
          </span>
          {enableInteractiveTokens &&
          enrichedSubwords.length > 0 &&
          (effective.devanagariOrigin === 'derived-reference' || effective.devanagariOrigin === 'mixed') ? (
            <div className="script-content-devanagari inline-syl-strip">
              {enrichedSubwords.map((sw, swIdx) => {
                const tokKey = `${verse.id}-deva-sw-${sw.key}`;
                const isSpoken =
                  effectiveActiveSylIndex !== null &&
                  effectiveActiveSylIndex >= sw.firstSylIndex &&
                  effectiveActiveSylIndex <= sw.lastSylIndex;
                const isPast =
                  effectiveActiveSylIndex !== null && sw.lastSylIndex < effectiveActiveSylIndex;
                const isHoverMatch = isHoverMatched(sw.firstSylIndex, sw.lastSylIndex);
                const isLastSw = swIdx === enrichedSubwords.length - 1;
                const swDevSegs =
                  effective.devanagariOrigin === 'mixed'
                    ? playbackTokenOrigins?.subwordDevanagariSegments?.[swIdx]
                    : undefined;
                const isMultiSegDev = Boolean(swDevSegs && swDevSegs.length > 1);
                const mixedTokClass =
                  effective.devanagariOrigin === 'mixed' && !isMultiSegDev && playbackTokenOrigins
                    ? (swDevSegs?.[0]?.origin ?? playbackTokenOrigins.subwordOrigins[swIdx]) === 'db-original'
                      ? 'prov-token-orig'
                      : 'prov-token-ref'
                    : '';
                return (
                  <React.Fragment key={tokKey}>
                    {sw.dandaBefore && (
                      <span style={{ opacity: 0.65, padding: '0 0.16rem' }}>
                        {sw.dandaBefore === '||' ? '॥' : '।'}
                      </span>
                    )}
                    <span
                      role="button"
                      tabIndex={0}
                      className={`inline-syl-token ${mixedTokClass} ${isSpoken ? 'active-spoken' : isPast ? 'past-spoken' : ''}${isHoverMatch ? ' hover-synced' : ''}`}
                      onClick={() => onPlaySyllable(sw.iast)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onPlaySyllable(sw.iast);
                        }
                      }}
                      {...makeTokenHoverProps(sw.firstSylIndex, sw.lastSylIndex, tokKey)}
                    >
                      {isMultiSegDev && swDevSegs
                        ? renderMixedSegments(swDevSegs, `${verse.id}-deva-sw-${sw.key}`)
                        : sw.devanagari}
                    </span>
                    {sw.dandaAfter && !isLastSw && (
                      <span style={{ opacity: 0.65, padding: '0 0.16rem' }}>
                        {sw.dandaAfter === '||' ? '॥' : '।'}
                      </span>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          ) : enableInteractiveTokens && alignedOriginalDevanagariTokens.length > 0 ? (
            <div className="script-content-devanagari inline-syl-strip">
              {alignedOriginalDevanagariTokens.map((tok, tIdx) => {
                if (tok.kind === 'separator') {
                  const visibleSep = tok.text.trim();
                  if (!visibleSep) return null;
                  return (
                    <span key={`${verse.id}-deva-orig-sep-${tIdx}`} style={{ opacity: 0.65, padding: '0 0.14rem' }}>
                      {visibleSep}
                    </span>
                  );
                }
                const tokKey = `${verse.id}-deva-orig-tok-${tIdx}`;
                const isSpoken =
                  effectiveActiveSylIndex !== null &&
                  effectiveActiveSylIndex >= tok.firstSylIndex &&
                  effectiveActiveSylIndex <= tok.lastSylIndex;
                const isPast =
                  effectiveActiveSylIndex !== null && tok.lastSylIndex < effectiveActiveSylIndex;
                const isHoverMatch = isHoverMatched(tok.firstSylIndex, tok.lastSylIndex);
                return (
                  <span
                    key={tokKey}
                    role="button"
                    tabIndex={0}
                    className={`inline-syl-token ${isSpoken ? 'active-spoken' : isPast ? 'past-spoken' : ''}${isHoverMatch ? ' hover-synced' : ''}`}
                    onClick={() => onPlaySyllable(tok.iastToSpeak)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onPlaySyllable(tok.iastToSpeak);
                      }
                    }}
                    {...makeTokenHoverProps(tok.firstSylIndex, tok.lastSylIndex, tokKey)}
                  >
                    {tok.text}
                  </span>
                );
              })}
            </div>
          ) : (
            <RainbowLineGuide
              enabled={rainbowEnabled && effective.devanagariText.length >= 32}
              className="script-content-devanagari"
              measureKey={`vb-deva|${verse.id}|${effective.devanagariText.length}`}
            >
              {mixedDevanagariSegments ? renderMixedSegments(mixedDevanagariSegments, `${verse.id}-deva-mix`) : effective.devanagariText}
            </RainbowLineGuide>
          )}
        </div>
      )}

      {shouldShowLayer(config.showIast, effective.iastOrigin) && (
        <div className={`script-row ${rowClassForOrigin(effective.iastOrigin)}`}>
          <span className="script-label">
            <span>梵文 IAST</span>
            {isCbetaSiddhamRomanizedIast(effective.siddhamOrigin, effective.iastOrigin) ? (
              <ProvenanceBadge
                state={effective.iastOrigin}
                field="iast"
                compact
                customLabel="◇ 悉昙字表转写"
                customTooltip="【悉昙字表转写】原典石刻/写本所载为悉昙梵字，本行拉丁 IAST 取自 CBETA XML <charDecl> #SD-* 官方悉昙字表罗马转写，非原刻拉丁字母。"
              />
            ) : isFangshanReconstructed ? (
              <ProvenanceBadge
                state={effective.iastOrigin}
                field="iast"
                compact
                customLabel={
                  effective.siddhamOrigin === 'mixed'
                    ? '◇ 原刻字表+林氏法拟构'
                    : '◇ 林氏法拟构参考'
                }
                customTooltip="【原刻字表 + 林氏法拟构】本句石刻 <cb:tt> 悉昙处采用 CBETA <charDecl> 官方转写，其余衔接处依林光明六步法与 3.5 万词梵汉词典拟构补全，可整句跟诵。"
              />
            ) : (
              <ProvenanceBadge state={effective.iastOrigin} field="iast" compact />
            )}
          </span>
          {enableInteractiveTokens && enrichedSyllables.length > 0 ? (
            <div className="script-content-iast inline-syl-strip">
              {enrichedSyllables.map((syl, sIdx) => {
                const tokKey = `${verse.id}-iast-${syl.index}`;
                const isSpoken = effectiveActiveSylIndex === syl.index;
                const isPast = effectiveActiveSylIndex !== null && syl.index < effectiveActiveSylIndex;
                const isHoverMatch = isHoverMatched(syl.index, syl.index);
                const mixedTokClass =
                  effective.iastOrigin === 'mixed' && playbackTokenOrigins
                    ? playbackTokenOrigins.syllableOrigins[sIdx] === 'db-original'
                      ? 'prov-token-orig'
                      : 'prov-token-ref'
                    : '';
                const ak = siddhamAlignedMap?.get(syl.index);
                const dispIast = ak?.iast || syl.iast;
                return (
                  <span
                    key={tokKey}
                    ref={isSpoken ? activeInlineIastRef : null}
                    role="button"
                    tabIndex={0}
                    className={`inline-syl-token ${mixedTokClass} ${isSpoken ? 'active-spoken' : isPast ? 'past-spoken' : ''}${isHoverMatch ? ' hover-synced' : ''}`}
                    onClick={() => onPlaySyllable(dispIast)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onPlaySyllable(dispIast);
                      }
                    }}
                    {...makeTokenHoverProps(syl.index, syl.index, tokKey)}
                  >
                    {dispIast}
                  </span>
                );
              })}
            </div>
          ) : (
            <RainbowLineGuide
              enabled={rainbowEnabled && effective.iastText.length >= 58}
              className="script-content-iast"
              measureKey={`vb-iast|${verse.id}|${effective.iastText.length}`}
            >
              {mixedIastSegments ? renderMixedSegments(mixedIastSegments, `${verse.id}-iast-mix`) : effective.iastText}
            </RainbowLineGuide>
          )}
        </div>
      )}

      {shouldShowLayer(config.showModernPhoneticZh, effective.modernPhoneticOrigin) && (
        <div className={`script-row ${rowClassForOrigin(effective.modernPhoneticOrigin)}`}>
          <span className="script-label" style={{ color: 'var(--accent-jade)' }}>
            <span>梵音拼读</span>
            <ProvenanceBadge state={effective.modernPhoneticOrigin} field="modernPhoneticZh" compact />
          </span>
          {enableInteractiveTokens && enrichedSyllables.length > 0 && canUseInlineModernSyllables ? (
            <div className="script-content-phonetic-zh inline-syl-strip">
              {enrichedSyllables.map((syl, sIdx) => {
                const tokKey = `${verse.id}-mod-${syl.index}`;
                const isSpoken = effectiveActiveSylIndex === syl.index;
                const isPast = effectiveActiveSylIndex !== null && syl.index < effectiveActiveSylIndex;
                const isHoverMatch = isHoverMatched(syl.index, syl.index);
                const isLastSyl = sIdx === enrichedSyllables.length - 1;
                const ak = siddhamAlignedMap?.get(syl.index);
                const dispIast = ak?.iast || syl.iast;
                const dispModern = ak?.modernZh || syl.modernZh;
                return (
                  <React.Fragment key={tokKey}>
                    <span
                      ref={isSpoken ? activeInlinePhoneticRef : null}
                      role="button"
                      tabIndex={0}
                      className={`inline-syl-token ${isSpoken ? 'active-spoken' : isPast ? 'past-spoken' : ''}${isHoverMatch ? ' hover-synced' : ''}`}
                      onClick={() => onPlaySyllable(dispIast)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onPlaySyllable(dispIast);
                        }
                      }}
                      {...makeTokenHoverProps(syl.index, syl.index, tokKey)}
                    >
                      <PhoneticText
                        text={config.showPhoneticIastBracket ? `${dispModern}(${dispIast})` : dispModern}
                      />
                    </span>
                    {syl.dandaAfter && !isLastSyl && (
                      <span style={{ opacity: 0.55, padding: '0 0.15rem' }}>{syl.dandaAfter}</span>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          ) : enableInteractiveTokens && alignedFallbackModernTokens.length > 0 ? (
            <div className="script-content-phonetic-zh inline-syl-strip">
              {alignedFallbackModernTokens.map((tok, tIdx) => {
                if (tok.kind === 'separator') {
                  const visibleSep = tok.text.trim();
                  if (!visibleSep) return null;
                  return (
                    <span key={`${verse.id}-mod-fb-sep-${tIdx}`} style={{ opacity: 0.58, padding: '0 0.12rem' }}>
                      {visibleSep}
                    </span>
                  );
                }
                const tokKey = `${verse.id}-mod-fb-tok-${tIdx}`;
                const isSpoken =
                  effectiveActiveSylIndex !== null &&
                  effectiveActiveSylIndex >= tok.firstSylIndex &&
                  effectiveActiveSylIndex <= tok.lastSylIndex;
                const isPast =
                  effectiveActiveSylIndex !== null && tok.lastSylIndex < effectiveActiveSylIndex;
                const isHoverMatch = isHoverMatched(tok.firstSylIndex, tok.lastSylIndex);
                return (
                  <span
                    key={tokKey}
                    ref={isSpoken ? activeInlinePhoneticRef : null}
                    role="button"
                    tabIndex={0}
                    className={`inline-syl-token ${isSpoken ? 'active-spoken' : isPast ? 'past-spoken' : ''}${isHoverMatch ? ' hover-synced' : ''}`}
                    onClick={() => onPlaySyllable(tok.iastToSpeak)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onPlaySyllable(tok.iastToSpeak);
                      }
                    }}
                    {...makeTokenHoverProps(tok.firstSylIndex, tok.lastSylIndex, tokKey)}
                  >
                    <PhoneticText text={tok.text} />
                  </span>
                );
              })}
            </div>
          ) : (
            <RainbowLineGuide
              enabled={rainbowEnabled && effective.modernPhoneticZh.length >= 32}
              className="script-content-phonetic-zh"
              measureKey={`vb-mod|${verse.id}|${effective.modernPhoneticZh.length}|${config.showPhoneticIastBracket ? 1 : 0}`}
            >
              <PhoneticText text={effective.modernPhoneticZh} />
            </RainbowLineGuide>
          )}
        </div>
      )}

      {shouldShowLayer(config.showClassicalZh, effective.classicalTranslitOrigin) &&
        effective.classicalTranslitOrigin !== 'derived-reference' &&
        effective.classicalTranslitZh.trim().length > 0 && (
        <div className={`script-row ${rowClassForOrigin(effective.classicalTranslitOrigin)}`}>
          <span className="script-label" style={{ color: 'var(--accent-vermilion)' }}>
            <span>古汉语音译</span>
            <ProvenanceBadge state={effective.classicalTranslitOrigin} field="classicalTranslitZh" compact />
          </span>
          {enableInteractiveTokens && alignedClassicalTokens.length > 0 ? (
            <div className="script-content-classical-zh inline-syl-strip classical-inline-strip">
              {alignedClassicalTokens.map((tok, tIdx) => {
                if (tok.kind === 'separator') {
                  const visibleSep = tok.text.trim();
                  if (!visibleSep) return null;
                  return (
                    <span key={`${verse.id}-cls-sep-${tIdx}`} style={{ opacity: 0.65, padding: '0 0.08rem' }}>
                      {visibleSep}
                    </span>
                  );
                }
                const tokKey = `${verse.id}-cls-tok-${tIdx}`;
                const isSpoken =
                  effectiveActiveSylIndex !== null &&
                  effectiveActiveSylIndex >= tok.firstSylIndex &&
                  effectiveActiveSylIndex <= tok.lastSylIndex;
                const isPast =
                  effectiveActiveSylIndex !== null && tok.lastSylIndex < effectiveActiveSylIndex;
                const isHoverMatch = isHoverMatched(tok.firstSylIndex, tok.lastSylIndex);
                return (
                  <span
                    key={tokKey}
                    ref={isSpoken ? activeInlineClassicalRef : null}
                    role="button"
                    tabIndex={0}
                    className={`inline-syl-token ${isSpoken ? 'active-spoken' : isPast ? 'past-spoken' : ''}${isHoverMatch ? ' hover-synced' : ''}`}
                    onClick={() => onPlaySyllable(tok.iastToSpeak)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onPlaySyllable(tok.iastToSpeak);
                      }
                    }}
                    {...makeTokenHoverProps(tok.firstSylIndex, tok.lastSylIndex, tokKey)}
                  >
                    {tok.text}
                  </span>
                );
              })}
            </div>
          ) : (
            <RainbowLineGuide
              enabled={rainbowEnabled && effective.classicalTranslitZh.length >= 32}
              className="script-content-classical-zh"
              measureKey={`vb-cls|${verse.id}|${effective.classicalTranslitZh.length}`}
            >
              {effective.classicalTranslitZh}
            </RainbowLineGuide>
          )}
        </div>
      )}

      {shouldShowLayer(config.showIpa, effective.ipaOrigin) && effective.ipaText.trim().length > 0 && (
        <div className="script-row is-reference-row">
          <span className="script-label">
            <span>国际音标</span>
            <ProvenanceBadge state={effective.ipaOrigin} field="ipa" compact />
          </span>
          <RainbowLineGuide
            enabled={rainbowEnabled && effective.ipaText.length >= 58}
            className="script-content-ipa"
            measureKey={`vb-ipa|${verse.id}|${effective.ipaText.length}`}
          >
            /{effective.ipaText}/
          </RainbowLineGuide>
        </div>
      )}

      {shouldShowLayer(config.showProsodyMeter, effective.prosodyOrigin) && enrichedSyllables.length > 0 && (
        <div className="prosody-syllables-strip">
          {enrichedSyllables.map((syl) => {
            const tokKey = `${verse.id}-syl-${syl.index}`;
            const isSpoken = isVersePlaying && effectiveActiveSylIndex === syl.index;
            const isPast = isVersePlaying && effectiveActiveSylIndex !== null && syl.index < effectiveActiveSylIndex;
            const isHoverMatch = isHoverMatched(syl.index, syl.index);
            return (
              <button
                key={tokKey}
                ref={isSpoken ? activePillRef : null}
                type="button"
                className={`syllable-pill ${syl.weight} ${isSpoken ? 'active-spoken' : isPast ? 'past-spoken' : ''}${isHoverMatch ? ' hover-synced' : ''}`}
                onClick={() => onPlaySyllable(syl.iast)}
                {...makeTokenHoverProps(syl.index, syl.index, tokKey)}
              >
                <span className="syl-meter">{syl.weight === 'guru' ? '—' : '⏑'}</span>
                <span className="syl-iast">{syl.iast}</span>
                <span className="syl-modern-zh"><PhoneticText text={syl.modernZh} /></span>
                <span className="syl-ipa">[{syl.ipa}]</span>
              </button>
            );
          })}
        </div>
      )}

      {(shouldShowLayer(config.showMeaningZh, effective.meaningZhOrigin) ||
        shouldShowLayer(config.showMeaningEn, effective.meaningEnOrigin)) && (
        <div className="translit-meaning-grid">
          {shouldShowLayer(config.showMeaningZh, effective.meaningZhOrigin) && (
            <div className={`translit-box meaning-zh ${effective.meaningZhOrigin === 'db-original' ? 'is-original-box' : 'is-reference-box'}`}>
              <div className="box-mini-label">
                <span>汉文释义</span>
                <ProvenanceBadge state={effective.meaningZhOrigin} field="meaningZh" compact />
              </div>
              <div className="box-text-zh">{effective.meaningZh}</div>
            </div>
          )}

          {shouldShowLayer(config.showMeaningEn, effective.meaningEnOrigin) && (
            <div className={`translit-box meaning-en ${effective.meaningEnOrigin === 'db-original' ? 'is-original-box' : 'is-reference-box'}`}>
              <div className="box-mini-label">
                <span>English</span>
                <ProvenanceBadge state={effective.meaningEnOrigin} field="meaningEn" compact />
              </div>
              <div className="box-text-en">{effective.meaningEn}</div>
            </div>
          )}
        </div>
      )}

      {config.showWordGloss && wordsResult.words.length > 0 && (
        <div className="word-gloss-grid">
          {wordsResult.words.map((w, idx) => (
            <div
              key={`${verse.id}-w-${idx}`}
              role="button"
              tabIndex={0}
              className={`word-gloss-card ${w.origin === 'db-original' ? 'is-original-card' : 'is-reference-card'}`}
              onClick={() => onPlaySyllable(w.iast)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onPlaySyllable(w.iast);
                }
              }}
              style={{ cursor: 'pointer' }}
            >
              <div className="wg-top">
                <span className="wg-iast">{w.iast}</span>
                {w.grammar && <span className="wg-grammar">{w.grammar}</span>}
              </div>
              <div className="wg-translit">
                {w.origin === 'db-original' ? '古音：' : '拼读：'}
                <PhoneticText text={w.transliterationZh} />
              </div>
              <div className="wg-meaning">{w.meaningZh}</div>
            </div>
          ))}
        </div>
      )}
    </article>
  );
};

export const VerseBlock: React.FC<VerseBlockProps> = React.memo(
  VerseBlockInner,
  (prev, next) =>
    prev.verse === next.verse &&
    prev.config === next.config &&
    prev.isVersePlaying === next.isVersePlaying &&
    prev.autoScroll === next.autoScroll &&
    prev.overrideHoveredRange === next.overrideHoveredRange &&
    prev.mantraAnnotation === next.mantraAnnotation &&
    Boolean(prev.onShareVerse) === Boolean(next.onShareVerse) &&
    (!next.isVersePlaying ||
      (prev.isLoadingAudio === next.isLoadingAudio &&
        prev.activeSyllableIndex === next.activeSyllableIndex))
);
