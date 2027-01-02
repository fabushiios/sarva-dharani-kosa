import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DharaniVerse } from '../../types/kosaTypes';
import { analyzeSanskritProsody, type SyllableAnalysis } from '../../core/sanskrit/prosody';
import { iastToIpa, iastToSiddham } from '../../core/sanskrit/transliterator';
import type { TheaterVerseDisplay } from '../../core/theater/theaterFeed';
import {
  THEATER_SCRIPT_LAYER_DEFS,
  buildTheaterInterlinearPlan,
  buildTheaterParallelColumnsLayout,
  getTheaterRainbowColorIndex,
  isIastRubyOverSiddhamActive,
  resolveParallelWindowLayerPresence,
  type TheaterAlignedLayerId,
  type TheaterInterlinearUnit,
  type TheaterParallelColumnSpec,
  type TheaterScriptLayerDef,
  type TheaterScriptLayerId,
  type TheaterStageLayerFlags,
  type TheaterStageLayoutMode,
  type TheaterVerseSegment,
} from '../../core/theater/theaterInterlinear';
import {
  buildUnifiedGlyphLineModel,
  groupUnifiedAtomsByWordMeaning,
  mapHanCharIndexToUnifiedSyllableIndex,
  resolvePlanAksharaPhoneticMap,
  resolveUnifiedLayerHierarchy,
  type UnifiedGlyphAtom,
} from '../../core/theater/unifiedGlyphBlocks';
import { usePlaybackSyllable } from '../audio/usePlaybackSelector';
import { useHanActiveChar } from '../audio/useHanPlaybackSelector';
import { PhoneticText } from '../common/PhoneticText';
import { SiddhamAksharaRuby, SiddhamStringRuby } from '../common/SiddhamIastRubyText';
import { classifySiddhamUpperTier } from '../../core/sanskrit/translitPlaybackAlign';
import {
  analyzeBuddhistChineseG2p,
  type HanSyllableToken,
} from '../../core/chinese/buddhistG2p';
import {
  analyzeTibetanSyllables,
  type TibetanSyllableAnalysis,
} from '../../core/tibetan/tibetanPhonology';
import { isTibetanDominantText } from '../../core/tibetan/tibetanTextCleaner';

const HAN_CHAR_LOCAL_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const RARE_HAN_CHAR_RE = /[\u3400-\u4DBF\u{20000}-\u{323AF}]/u;

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export {
  THEATER_SCRIPT_LAYER_DEFS,
  type TheaterParallelColumnSpec,
  type TheaterScriptLayerDef,
  type TheaterStageLayerFlags,
  type TheaterStageLayoutMode,
};

import type { ChantingColorThemeId } from '../../core/chanting/chantingAlignmentEngine';

export interface TheaterHoverRange {
  firstSylIndex: number;
  lastSylIndex: number;
  sourceLayer?: TheaterScriptLayerId;
  tokenKey?: string;
}

export interface ChantingSyllableFeedback {
  status: 'good' | 'fair' | 'poor' | 'missed';
  score: number;
  messageZh: string;
}

export interface ChantingFocalProgress {
  /** Highest 1-based syllable index already chanted on this focal line (0 = none yet) */
  chantedUpToSylIndex: number;
  /** Currently active/highlighted 1-based syllable index (null before first syllable or during completion flash) */
  activeSylIndex: number | null;
  /** For non-IAST pure Chinese/Tibetan lines: highest 1-based char index already chanted */
  chantedUpToCharIndex?: number;
  /** For non-IAST lines: currently active 1-based char index */
  activeCharIndex?: number | null;
  /** Selected dual-color font theme for chanted vs unchanted glyphs */
  colorTheme?: ChantingColorThemeId;
  /** Smooth karaoke left-to-right sweep progress [0, 1] on the currently active syllable */
  activeSyllableFill?: number;
  /** Per-syllable pronunciation evaluation keyed by 1-based sylIndex */
  syllableFeedback?: Readonly<Record<number, ChantingSyllableFeedback>>;
  /** Optional click handler to manually sync chanting cursor to a clicked syllable */
  onSelectSyllable?: (sylIndex: number) => void;
  /** Optional click handler to manually sync cursor on a non-IAST char */
  onSelectChar?: (charIndex: number) => void;
}

export interface TheaterLiveFocalVerseProps {
  verse: DharaniVerse;
  display: TheaterVerseDisplay;
  layers: TheaterStageLayerFlags;
  isPlaying: boolean;
  onPlaySingleSyllable: (iastSyl: string) => void;
  /** Toggle individual script/font layers (rendered externally in stationary rail inside DouyinMantraTheater) */
  onToggleLayer?: (key: keyof TheaterStageLayerFlags) => void;
  /** Optional deterministic override for tests / static inspection */
  overrideActiveSylIndex?: number | null;
  /** Optional deterministic hover range override for tests / static inspection */
  overrideHoveredRange?: TheaterHoverRange | null;
  /** 'stacked' (default, mobile/narrow single-column interlinear) or 'parallel' (wide desktop multi-column) */
  layoutMode?: TheaterStageLayoutMode;
  /** Optional synchronized parallel column specs from parent stage */
  parallelColumns?: readonly TheaterParallelColumnSpec[];
  /** Optional semantic single-line verse segment for crisp 1-line stage display */
  segment?: TheaterVerseSegment | null;
  /** Optional live voice-tracked chanting mode dual-color progress (done vs current vs pending) */
  chantingProgress?: ChantingFocalProgress | null;
  /** Live 0-based token index highlighted during Classical Chinese recitation (optional explicit override) */
  hanActiveCharIndex?: number | null;
  /** Scripture ID for zero-jank leaf-only Han character subscription via `useHanActiveChar` */
  hanScriptureId?: string | null;
  /** Active clause/verse index for zero-jank leaf-only Han character subscription */
  hanClauseIndex?: number | null;
  /** Optional Buddhist审音 Ruby mode for pure Classical Chinese sutra cards (controlled in 声学 sheet) */
  hanRubyMode?: 'off' | 'overrides' | 'all';
  /** Recompute token ruby once the 44,692-char Unihan table finishes lazy loading */
  hanUnihanReady?: boolean;
  /** Optional full parent clause Classical Han text for segment-relative live highlighting */
  hanFullClauseText?: string | null;
  /** Optional 0-based Han ordinal offset of this segment within its parent clause */
  hanSegmentHanOffset?: number;
  /** Optional user-defined drag-reordered script layer priority (first enabled non-meaning layer is primary hero) */
  layerOrder?: readonly TheaterScriptLayerId[];
}

export interface ScholarlyCalloutSummary {
  iast: string;
  modernZh: string;
  meterSymbol: '—' | '⏑';
  meterLabelZh: string;
  ipa: string;
  featureLabelZh: string;
}

/**
 * Builds the concise Indological & phonetic annotation displayed directly above
 * the active highlighted syllable during live 48kHz recitation or hover inspection.
 */
export function buildScholarlySyllableCallout(
  syl: SyllableAnalysis & { modernZh?: string },
  liveModernZh?: string
): ScholarlyCalloutSummary {
  const isGuru = syl.weight === 'guru';
  const topFeature = syl.features?.[0]?.labelZh || '';
  const cleanIpa = (syl.ipa || '').trim();
  return {
    iast: syl.iast,
    modernZh: (liveModernZh || syl.modernZh || '').replace(/[()（）]/g, '').trim(),
    meterSymbol: isGuru ? '—' : '⏑',
    meterLabelZh: isGuru ? '重2拍' : '轻1拍',
    ipa: cleanIpa ? `/${cleanIpa.replace(/^\/|\/$/g, '')}/` : '',
    featureLabelZh: topFeature,
  };
}

/**
 * Leaf-only live focal verse renderer for the Douyin Immersive Mantra Theater.
 *
 * Combines:
 * 1. 1-to-1 per-akṣara/syllable 16-color rainbow correspondence across every aligned script
 *    layer (悉昙 / 拼读 / IAST / 古汉 / 天城) plus structurally aligned 释义 glosses, with
 *    recitation-grade cross-column hover highlighting and floating scholarly callout.
 * 2. Semantic single-line phrase presentation so every displayed line fits strictly on ONE
 *    horizontal line without multi-line wrapping or horizontal overflow.
 * 3. 1-to-1 per-akṣara Siddhaṃ & Devanāgarī karaoke highlighting with a floating scholarly
 *    prosody/IPA/articulation callout anchored directly above the active spoken or hovered token.
 */
const TheaterLiveFocalVerseInner: React.FC<TheaterLiveFocalVerseProps> = ({
  verse,
  display: rawDisplay,
  layers,
  isPlaying,
  onPlaySingleSyllable,
  overrideActiveSylIndex,
  overrideHoveredRange,
  layoutMode = 'stacked',
  parallelColumns,
  segment,
  chantingProgress = null,
  hanActiveCharIndex,
  hanScriptureId = null,
  hanClauseIndex = null,
  hanRubyMode = 'off',
  hanUnihanReady = false,
  hanFullClauseText = null,
  hanSegmentHanOffset,
  layerOrder,
}) => {
  const isChantingFollow = Boolean(chantingProgress);
  const live = usePlaybackSyllable(
    !isChantingFollow && isPlaying && overrideActiveSylIndex === undefined && !hanScriptureId
  );
  const liveHanCharIndex = useHanActiveChar(
    !isChantingFollow &&
      isPlaying &&
      hanActiveCharIndex === undefined &&
      Boolean(hanScriptureId),
    hanScriptureId,
    hanClauseIndex
  );
  const resolvedHanActiveCharIndex =
    hanActiveCharIndex !== undefined ? hanActiveCharIndex : liveHanCharIndex;
  const [hoveredTarget, setHoveredTarget] = useState<TheaterHoverRange | null>(null);
  const lastPointerDownRef = useRef<{ x: number; y: number; type: string } | null>(null);
  const parallelGridRef = useRef<HTMLDivElement | null>(null);
  const stackedFlowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setHoveredTarget(null);
  }, [verse.id, segment?.key]);

  const hasLiveSpotlight =
    isChantingFollow ||
    isPlaying ||
    (overrideActiveSylIndex !== undefined && overrideActiveSylIndex !== null);

  const display = segment ? segment.display : rawDisplay;
  const isSingleLinePhrase = Boolean(segment);
  const showIastRubyOnSiddham = isIastRubyOverSiddhamActive(layers, Boolean(display.siddham.trim()));
  const siddhamUpperTier = showIastRubyOnSiddham ? classifySiddhamUpperTier(display.siddham) : 'normal';
  const siddhamUpperTierAttr = siddhamUpperTier !== 'normal' ? siddhamUpperTier : undefined;

  const plan = useMemo(
    () => (segment ? segment.plan : buildTheaterInterlinearPlan(verse, rawDisplay, layers)),
    [segment, verse, rawDisplay, layers]
  );

  const unifiedModel = useMemo(
    () => buildUnifiedGlyphLineModel({ verse, display, plan, layers, preferredOrder: layerOrder }),
    [verse, display, plan, layers, layerOrder]
  );

  // Whenever Siddhaṃ or Devanāgarī is enabled, derive per-syllable orthographic akṣara IAST
  // and Modern Mandarin phonetics so callouts, parallel columns, and legacy interlinear rows
  // agree 1-to-1 with the displayed akṣara boundaries (`tyu/₍蒂₎尤`, `tpa/₍特₎巴`, `nne/₍恩₎内`).
  const akAnchorLayer: 'siddham' | 'devanagari' | null =
    layers.showSiddham && display.siddham.trim()
      ? 'siddham'
      : layers.showDevanagari && display.devanagari.trim()
        ? 'devanagari'
        : null;
  const akPhoneticMap = useMemo(
    () => (akAnchorLayer ? resolvePlanAksharaPhoneticMap(plan, akAnchorLayer) : null),
    [plan, akAnchorLayer]
  );

  // For pure Classical Chinese clauses (no Sanskrit IAST), compute per-character Buddhist G2P
  // tokens once so they render with the exact native focal typography, 16-color rainbow palette,
  // live per-character karaoke glow during Matcha-Vocos playback, and optional Buddhist审音 Ruby.
  const hanClassicalTokens = useMemo<HanSyllableToken[] | null>(() => {
    void hanUnihanReady;
    if (plan.enrichedSyllables.length > 0) return null;
    const text = (display.classicalZh || '').trim();
    if (!text || !HAN_CHAR_LOCAL_RE.test(text)) return null;
    return analyzeBuddhistChineseG2p(
      text,
      verse.hanClauseKind === 'dharani' ? { isMantraContext: true } : undefined
    ).tokens;
  }, [plan.enrichedSyllables.length, display.classicalZh, verse.hanClauseKind, hanUnihanReady]);

  // For pure Tibetan clauses (no Sanskrit iast), compute 1-to-1 Tibetan syllable analysis so
  // they render with full Sanskrit parity: Noto Serif Tibetan + top romanization Ruby +
  // bottom 藏音拼读 + 16-color rainbow correspondence + live karaoke glow + click-to-audition.
  const tibetanRawText = (
    display.tibetan ||
    (!(verse.iast && verse.iast.trim()) && verse.diplomaticOriginal && isTibetanDominantText(verse.diplomaticOriginal)
      ? verse.diplomaticOriginal
      : '')
  ).trim();
  const tibetanSyllables = useMemo<TibetanSyllableAnalysis[] | null>(() => {
    if (plan.enrichedSyllables.length > 0 || !tibetanRawText) return null;
    const syls = analyzeTibetanSyllables(tibetanRawText);
    return syls.length > 0 ? syls : null;
  }, [plan.enrichedSyllables.length, tibetanRawText]);

  // If a pure-Han verse was split into multiple display segments, compute the token offset of
  // this segment inside the full verse's `g2p.tokens` so segment 2+ still highlights accurately.
  const hanSegmentTokenOffset = useMemo<number>(() => {
    if (!hanClassicalTokens || !segment || segment.segmentCount <= 1 || segment.segmentIdx <= 0) {
      return 0;
    }
    const fullText = (verse.classicalTranslitZh || '').trim();
    const segText = (display.classicalZh || '').trim();
    if (!fullText || !segText || fullText === segText) return 0;
    const fullTokens = analyzeBuddhistChineseG2p(
      fullText,
      verse.hanClauseKind === 'dharani' ? { isMantraContext: true } : undefined
    ).tokens;
    const segFirstChars = hanClassicalTokens
      .slice(0, Math.min(4, hanClassicalTokens.length))
      .map((t) => t.char)
      .join('');
    if (!segFirstChars) return 0;
    for (let i = 0; i <= fullTokens.length - Math.min(4, hanClassicalTokens.length); i++) {
      let match = true;
      for (let k = 0; k < Math.min(4, hanClassicalTokens.length); k++) {
        if (fullTokens[i + k].char !== hanClassicalTokens[k].char) {
          match = false;
          break;
        }
      }
      if (match) return i;
    }
    return 0;
  }, [hanClassicalTokens, segment, verse.classicalTranslitZh, verse.hanClauseKind, display.classicalZh]);

  // Start every semantic single-line phrase cleanly at rainbow index 0 (Crimson Red) across all
  // columns while keeping true verse-wide 1-based data-syl-index for karaoke & hover sync.
  const rainbowOffset =
    segment && segment.segmentCount > 1 && segment.firstSylIndex > 1
      ? segment.firstSylIndex - 1
      : 0;
  const resolveRainbowColorIndex = (sylIndex: number): number =>
    getTheaterRainbowColorIndex(sylIndex - rainbowOffset);

  const hasAlignedSyllables = plan.enrichedSyllables.length > 0 && plan.units.length > 0;

  const effectiveHoverRange =
    overrideHoveredRange !== undefined ? overrideHoveredRange : hoveredTarget;
  const hasTibetanSyllables = Boolean(tibetanSyllables && tibetanSyllables.length > 0);
  const hasHoverSpotlight =
    effectiveHoverRange !== null &&
    (plan.enrichedSyllables.length > 0 || hasTibetanSyllables) &&
    effectiveHoverRange.firstSylIndex > 0;

  const hanMappedActiveSylIndex = useMemo<number | null>(() => {
    if (
      isChantingFollow ||
      overrideActiveSylIndex !== undefined ||
      (!hanScriptureId && hanActiveCharIndex === undefined) ||
      plan.enrichedSyllables.length === 0 ||
      resolvedHanActiveCharIndex === null
    ) {
      return null;
    }
    const fullClassicalText = (
      hanFullClauseText ||
      verse.classicalTranslitZh ||
      display.classicalZh ||
      ''
    ).trim();
    if (!fullClassicalText) return null;
    return mapHanCharIndexToUnifiedSyllableIndex({
      fullClassicalText,
      hanActiveCharIndex: resolvedHanActiveCharIndex,
      atoms: unifiedModel.atoms,
      segmentHanOffset: hanSegmentHanOffset,
      segmentClassicalText: display.classicalZh,
      segmentIdx: segment?.segmentIdx,
      segmentCount: segment?.segmentCount,
      isMantraContext: verse.hanClauseKind === 'dharani' || Boolean(verse.iast?.trim()),
    });
  }, [
    isChantingFollow,
    overrideActiveSylIndex,
    hanScriptureId,
    hanActiveCharIndex,
    plan.enrichedSyllables.length,
    resolvedHanActiveCharIndex,
    hanFullClauseText,
    verse.classicalTranslitZh,
    verse.hanClauseKind,
    verse.iast,
    display.classicalZh,
    unifiedModel.atoms,
    hanSegmentHanOffset,
    segment?.segmentIdx,
    segment?.segmentCount,
  ]);

  const rawActiveIdx = isChantingFollow
    ? (chantingProgress?.activeSylIndex ?? null)
    : overrideActiveSylIndex !== undefined
      ? overrideActiveSylIndex
      : hanMappedActiveSylIndex !== null
        ? hanMappedActiveSylIndex
        : live.currentSyllableIndex;
  const activeSylIndex = isChantingFollow
    ? rawActiveIdx
    : hasLiveSpotlight && (plan.enrichedSyllables.length > 0 || hasTibetanSyllables)
      ? (rawActiveIdx ?? plan.enrichedSyllables[0]?.index ?? tibetanSyllables?.[0]?.index ?? 1)
      : null;

  const chantingAllDoneFlash =
    isChantingFollow &&
    chantingProgress !== null &&
    chantingProgress.activeSylIndex === null &&
    chantingProgress.chantedUpToSylIndex > 0;

  const chantingFillPct = `${Math.round(
    Math.max(0.18, Math.min(1, chantingProgress?.activeSyllableFill ?? 1)) * 100
  )}%`;

  // During Chanting Mode, suppress the auto-floating phonetic badge so the K-song stage stays
  // completely clean and unobstructed (still appears when user intentionally hovers with mouse).
  const calloutSylIndex = hasHoverSpotlight
    ? effectiveHoverRange!.firstSylIndex
    : isChantingFollow
      ? null
      : activeSylIndex;

  const calloutSyl = useMemo(() => {
    if (calloutSylIndex === null || plan.enrichedSyllables.length === 0) return null;
    const exact = plan.enrichedSyllables.find((s) => s.index === calloutSylIndex);
    if (exact) return exact;
    if (
      segment &&
      segment.segmentCount > 1 &&
      (hasHoverSpotlight || (rawActiveIdx !== null && rawActiveIdx !== undefined))
    ) {
      return null;
    }
    return plan.enrichedSyllables[0] || null;
  }, [calloutSylIndex, plan.enrichedSyllables, segment, hasHoverSpotlight, rawActiveIdx]);

  const callout = useMemo(() => {
    if (!calloutSyl) return null;
    const ak = akPhoneticMap?.get(calloutSyl.index);
    if (ak) {
      if (ak.iast && ak.iast !== calloutSyl.iast) {
        const akAnalyzed = analyzeSanskritProsody(ak.iast)[0];
        return buildScholarlySyllableCallout({
          ...calloutSyl,
          iast: ak.iast,
          modernZh: ak.modernZh,
          ipa: akAnalyzed?.ipa || iastToIpa(ak.iast),
          features: akAnalyzed?.features ?? calloutSyl.features,
        });
      }
      return buildScholarlySyllableCallout({
        ...calloutSyl,
        iast: ak.iast,
        modernZh: ak.modernZh,
      });
    }
    const useLiveModernZh =
      !hasHoverSpotlight && activeSylIndex !== null && calloutSyl.index === activeSylIndex;
    return buildScholarlySyllableCallout(
      calloutSyl,
      useLiveModernZh ? live.currentSyllableModernZh : undefined
    );
  }, [calloutSyl, akPhoneticMap, hasHoverSpotlight, activeSylIndex, live.currentSyllableModernZh]);

  const hoveredMeaningInfo = useMemo(() => {
    if (!hasHoverSpotlight || !layers.showMeaningZh || !effectiveHoverRange) return null;
    if (unifiedModel.hasSyllableAlignment && unifiedModel.atoms.length > 0) {
      const matchedAtom = unifiedModel.atoms.find(
        (a) =>
          effectiveHoverRange.firstSylIndex <= a.lastSylIndex &&
          effectiveHoverRange.lastSylIndex >= a.firstSylIndex
      );
      if (matchedAtom?.meaningGloss) {
        return {
          gloss: matchedAtom.meaningGloss,
          wordIast: matchedAtom.meaningWordIast,
          grammar: matchedAtom.meaningGrammar,
          range: matchedAtom.meaningRange,
        };
      }
    }
    const fallback = (display.meaningZh || '').trim();
    return fallback ? { gloss: fallback } : null;
  }, [hasHoverSpotlight, layers.showMeaningZh, effectiveHoverRange, unifiedModel, display.meaningZh]);

  const firstCalloutUnifiedAtomIdx = useMemo(() => {
    if (!callout || calloutSylIndex === null || !unifiedModel.hasSyllableAlignment) return -1;
    const exact = unifiedModel.atoms.findIndex(
      (a) => calloutSylIndex >= a.firstSylIndex && calloutSylIndex <= a.lastSylIndex
    );
    return exact;
  }, [callout, calloutSylIndex, unifiedModel]);

  // In wide parallel mode, anchor hover callout directly on the hovered non-meaning token so
  // eyes never jump across columns; otherwise anchor on the topmost/leftmost visible aligned layer.
  const hoveredDirectTokenKey =
    layoutMode === 'parallel' &&
    hasHoverSpotlight &&
    effectiveHoverRange?.tokenKey &&
    effectiveHoverRange.sourceLayer &&
    effectiveHoverRange.sourceLayer !== 'meaning' &&
    plan.activeAlignedLayers.includes(effectiveHoverRange.sourceLayer)
      ? effectiveHoverRange.tokenKey
      : null;

  const calloutAnchorLayer: TheaterAlignedLayerId | null =
    !callout || plan.enrichedSyllables.length === 0 || plan.activeAlignedLayers.length === 0
      ? null
      : plan.activeAlignedLayers[0];

  // Guarantee the callout badge appears on strictly ONE Siddhaṃ akṣara across all units
  const firstCalloutSiddhamTarget = useMemo(() => {
    if (
      calloutSylIndex === null ||
      hoveredDirectTokenKey !== null ||
      calloutAnchorLayer !== 'siddham'
    ) {
      return null;
    }
    for (let uIdx = 0; uIdx < plan.units.length; uIdx++) {
      const u = plan.units[uIdx];
      if (u.originalSiddhamTokens && u.originalSiddhamTokens.length > 0) {
        const tIdx = u.originalSiddhamTokens.findIndex(
          (t) =>
            t.kind === 'token' &&
            calloutSylIndex >= t.firstSylIndex &&
            calloutSylIndex <= t.lastSylIndex
        );
        if (tIdx >= 0) return { unitIdx: uIdx, tokenIdx: tIdx };
      } else if (u.siddhamAksharaTokens && u.siddhamAksharaTokens.length > 0) {
        const tIdx = u.siddhamAksharaTokens.findIndex(
          (t) => calloutSylIndex >= t.sylIndex && calloutSylIndex <= t.lastSylIndex
        );
        if (tIdx >= 0) return { unitIdx: uIdx, tokenIdx: tIdx };
      } else if (
        u.syllables.length > 0 &&
        calloutSylIndex >= u.firstSylIndex &&
        calloutSylIndex <= u.lastSylIndex
      ) {
        return { unitIdx: uIdx, tokenIdx: 0 };
      }
    }
    return null;
  }, [calloutSylIndex, hoveredDirectTokenKey, calloutAnchorLayer, plan.units]);

  // Guarantee the callout badge appears on strictly ONE Devanāgarī akṣara when Devanāgarī is topmost
  const firstCalloutDevanagariTarget = useMemo(() => {
    if (
      calloutSylIndex === null ||
      hoveredDirectTokenKey !== null ||
      calloutAnchorLayer !== 'devanagari'
    ) {
      return null;
    }
    for (let uIdx = 0; uIdx < plan.units.length; uIdx++) {
      const u = plan.units[uIdx];
      if (u.devanagariAksharaTokens && u.devanagariAksharaTokens.length > 0) {
        const tIdx = u.devanagariAksharaTokens.findIndex(
          (t) => calloutSylIndex >= t.sylIndex && calloutSylIndex <= t.lastSylIndex
        );
        if (tIdx >= 0) return { unitIdx: uIdx, tokenIdx: tIdx };
      } else if (
        u.syllables.length > 0 &&
        calloutSylIndex >= u.firstSylIndex &&
        calloutSylIndex <= u.lastSylIndex
      ) {
        return { unitIdx: uIdx, tokenIdx: 0 };
      }
    }
    return null;
  }, [calloutSylIndex, hoveredDirectTokenKey, calloutAnchorLayer, plan.units]);

  // Guarantee strictly ONE callout badge when fallback phonetic tokens anchor the callout
  const firstCalloutPhoneticFallbackTarget = useMemo(() => {
    if (
      calloutSylIndex === null ||
      hoveredDirectTokenKey !== null ||
      calloutAnchorLayer !== 'phonetic' ||
      plan.canUseInlineModernSyllables
    ) {
      return null;
    }
    for (let uIdx = 0; uIdx < plan.units.length; uIdx++) {
      const u = plan.units[uIdx];
      if (u.fallbackModernTokens && u.fallbackModernTokens.length > 0) {
        const tIdx = u.fallbackModernTokens.findIndex(
          (t) =>
            t.kind === 'token' &&
            calloutSylIndex >= t.firstSylIndex &&
            calloutSylIndex <= t.lastSylIndex
        );
        if (tIdx >= 0) return { unitIdx: uIdx, tokenIdx: tIdx };
      }
    }
    return null;
  }, [
    calloutSylIndex,
    hoveredDirectTokenKey,
    calloutAnchorLayer,
    plan.canUseInlineModernSyllables,
    plan.units,
  ]);

  // Guarantee strictly ONE callout badge when Classical Chinese anchors the callout
  const firstCalloutClassicalTarget = useMemo(() => {
    if (
      calloutSylIndex === null ||
      hoveredDirectTokenKey !== null ||
      calloutAnchorLayer !== 'classical'
    ) {
      return null;
    }
    for (let uIdx = 0; uIdx < plan.units.length; uIdx++) {
      const u = plan.units[uIdx];
      if (u.classicalTokens && u.classicalTokens.length > 0) {
        const tIdx = u.classicalTokens.findIndex(
          (t) =>
            t.kind === 'token' &&
            calloutSylIndex >= t.firstSylIndex &&
            calloutSylIndex <= t.lastSylIndex
        );
        if (tIdx >= 0) return { unitIdx: uIdx, tokenIdx: tIdx };
      }
    }
    return null;
  }, [calloutSylIndex, hoveredDirectTokenKey, calloutAnchorLayer, plan.units]);

  const isSylRangeHovered = (first: number, last: number): boolean =>
    hasHoverSpotlight &&
    effectiveHoverRange !== null &&
    first <= effectiveHoverRange.lastSylIndex &&
    last >= effectiveHoverRange.firstSylIndex;

  const isHoverOrigin = (tokenKey: string): boolean =>
    hasHoverSpotlight && Boolean(effectiveHoverRange?.tokenKey && effectiveHoverRange.tokenKey === tokenKey);

  const resolveRangeEval = (
    firstSylIndex: number,
    lastSylIndex: number
  ): ChantingSyllableFeedback | null => {
    const map = chantingProgress?.syllableFeedback;
    if (!map) return null;
    const rank: Record<ChantingSyllableFeedback['status'], number> = {
      good: 0,
      fair: 1,
      poor: 2,
      missed: 3,
    };
    let worst: ChantingSyllableFeedback | null = null;
    for (let idx = firstSylIndex; idx <= lastSylIndex; idx++) {
      const fb = map[idx];
      if (!fb) continue;
      if (!worst || rank[fb.status] > rank[worst.status]) worst = fb;
    }
    return worst;
  };

  const bindHoverTarget = (
    firstSylIndex: number,
    lastSylIndex: number,
    sourceLayer: TheaterScriptLayerId,
    tokenKey: string
  ) => {
    const evalFb = isChantingFollow ? resolveRangeEval(firstSylIndex, lastSylIndex) : null;
    return {
      ...(evalFb ? { 'data-chant-eval': evalFb.status } : {}),
      onPointerEnter: (e: React.PointerEvent) => {
        if (e.pointerType === 'touch') return;
        setHoveredTarget({ firstSylIndex, lastSylIndex, sourceLayer, tokenKey });
      },
      onPointerLeave: (e: React.PointerEvent) => {
        if (e.pointerType === 'touch') return;
        setHoveredTarget((cur) => (cur && cur.tokenKey === tokenKey ? null : cur));
      },
    };
  };

  const handleFocalPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    lastPointerDownRef.current = { x: e.clientX, y: e.clientY, type: e.pointerType };
  };

  const handleFocalPointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch') {
      setHoveredTarget(null);
    }
  };

  const buildTokenClass = (
    layer: TheaterScriptLayerId,
    rbIdx: number,
    isSpoken: boolean,
    isPast: boolean,
    isLinked: boolean,
    isOrigin: boolean
  ): string => {
    if (isChantingFollow) {
      const chantStateClass = isSpoken
        ? 'is-chant-current'
        : isPast || chantingAllDoneFlash
          ? 'is-chant-done'
          : 'is-chant-pending';
      return [
        'theater-k-tok',
        'theater-chant-tok',
        `is-${layer}`,
        chantStateClass,
        isLinked ? 'is-hover-sync' : '',
        isOrigin ? 'is-hover-origin' : '',
      ]
        .filter(Boolean)
        .join(' ');
    }
    if (hasLiveSpotlight) {
      return [
        'theater-k-tok',
        `is-${layer}`,
        isSpoken ? 'is-spoken' : isPast && !isLinked ? 'is-past' : '',
        'theater-rb-tok',
        `is-rb-${rbIdx}`,
        isLinked ? 'is-rb-linked is-hover-sync' : '',
        isOrigin ? 'is-hover-origin' : '',
      ]
        .filter(Boolean)
        .join(' ');
    }
    return [
      'theater-rb-tok',
      `is-${layer}`,
      `is-rb-${rbIdx}`,
      isLinked ? 'is-rb-linked is-hover-sync' : '',
      isOrigin ? 'is-hover-origin' : '',
    ]
      .filter(Boolean)
      .join(' ');
  };

  const renderChantingPlainChars = (text: string, layer: TheaterScriptLayerId) => {
    const clean = (text || '').replace(/[₍₎]/g, '');
    const chars = Array.from(clean);
    const doneUpTo = chantingProgress?.chantedUpToCharIndex ?? 0;
    const activeChar = chantingProgress?.activeCharIndex ?? null;
    const allDoneFlash = activeChar === null && doneUpTo > 0;
    let charCounter = 0;

    return chars.map((ch, idx) => {
      if (/^[\s\p{P}⋯⋮─═~～|`^°○●◎■□◆◇★☆※▲△▼▽\u200B-\u200D\uFEFF]+$/u.test(ch)) {
        return <span key={`ch-sep-${layer}-${idx}`}>{ch}</span>;
      }
      charCounter += 1;
      const myIdx = charCounter;
      const isCur = activeChar !== null && myIdx === activeChar;
      const isDone = !isCur && ((activeChar !== null && myIdx < activeChar) || (allDoneFlash && myIdx <= doneUpTo));
      const stateClass = isCur ? 'is-chant-current' : isDone ? 'is-chant-done' : 'is-chant-pending';
      return (
        <span
          key={`ch-tok-${layer}-${myIdx}`}
          role="button"
          tabIndex={-1}
          data-char-index={myIdx}
          data-chant-state={isCur ? 'current' : isDone ? 'done' : 'pending'}
          className={`theater-k-tok theater-chant-tok is-${layer} ${stateClass}`}
          onClick={(e) => {
            e.stopPropagation();
            chantingProgress?.onSelectChar?.(myIdx);
          }}
          title={`点击同步念诵进度至第 ${myIdx} 字`}
        >
          {ch}
        </span>
      );
    });
  };

  const renderCalloutBadge = () => {
    if (!callout) return null;
    const evalFb =
      isChantingFollow && calloutSyl
        ? (chantingProgress?.syllableFeedback?.[calloutSyl.index] ?? null)
        : null;
    const showHoverMeaning = Boolean(hoveredMeaningInfo?.gloss);
    return (
      <span
        className="theater-syl-callout"
        data-meaning-hover={showHoverMeaning ? 'true' : undefined}
        role="status"
        aria-live="off"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="theater-callout-phonetics-row">
          <span
            className="theater-callout-meter"
            data-weight={callout.meterSymbol === '—' ? 'guru' : 'laghu'}
          >
            {callout.meterSymbol} {callout.meterLabelZh}
          </span>
          <span className="theater-callout-sep" aria-hidden="true">
            ·
          </span>
          <span className="theater-callout-iast">{callout.iast}</span>
          {callout.ipa && (
            <>
              <span className="theater-callout-sep" aria-hidden="true">
                ·
              </span>
              <span className="theater-callout-ipa">{callout.ipa}</span>
            </>
          )}
          {callout.featureLabelZh && (
            <span className="theater-callout-feat">{callout.featureLabelZh}</span>
          )}
          {evalFb && (
            <span className={`chant-callout-eval is-${evalFb.status}`}>
              {Math.round(evalFb.score)}分 · {evalFb.messageZh}
            </span>
          )}
        </span>
        {showHoverMeaning && hoveredMeaningInfo && (
          <span className="theater-callout-meaning-row" data-meaning-gloss="true">
            <span className="theater-callout-meaning-tag">释义</span>
            {hoveredMeaningInfo.wordIast && (
              <span className="theater-callout-meaning-word">{hoveredMeaningInfo.wordIast}</span>
            )}
            <span className="theater-callout-meaning-text">{hoveredMeaningInfo.gloss}</span>
            {hoveredMeaningInfo.grammar && (
              <span className="theater-callout-meaning-grammar">{hoveredMeaningInfo.grammar}</span>
            )}
          </span>
        )}
      </span>
    );
  };

  const handleTokenAudition = (e: React.MouseEvent, iast: string) => {
    const down = lastPointerDownRef.current;
    if (down) {
      const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      // Guard vertical MV lyrics drag so releasing a swipe never triggers stray audio
      if (dist > 8) return;
      // On mobile touch (outside Chanting follow-along), always let tap bubble to native Douyin
      // single-tap Play/Pause & double-tap ❤️ Bookmark instead of interrupting with single-syllable audio!
      if (down.type === 'touch' && !isChantingFollow) return;
    }
    e.stopPropagation();
    if (isChantingFollow) {
      const rawSyl = (e.currentTarget as HTMLElement | null)?.getAttribute('data-syl-index');
      const parsed = rawSyl ? Number.parseInt(rawSyl, 10) : NaN;
      if (Number.isFinite(parsed) && parsed > 0 && chantingProgress?.onSelectSyllable) {
        chantingProgress.onSelectSyllable(parsed);
      }
      return;
    }
    if (iast.trim()) onPlaySingleSyllable(iast);
  };

  const renderAlignedMeaningTokens = (prefix: string) =>
    plan.meaningTokens.map((tok, tIdx) => {
      if (tok.kind === 'separator') {
        return <span key={`${prefix}-sep-${tIdx}`}>{tok.text}</span>;
      }
      const rbIdx = resolveRainbowColorIndex(tok.firstSylIndex);
      const isSpoken =
        hasLiveSpotlight &&
        activeSylIndex !== null &&
        activeSylIndex >= tok.firstSylIndex &&
        activeSylIndex <= tok.lastSylIndex;
      const isPast =
        hasLiveSpotlight && activeSylIndex !== null && tok.lastSylIndex < activeSylIndex;
      const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
      const tokKey = `${prefix}-tok-${tIdx}`;
      const isOrigin = isHoverOrigin(tokKey);
      return (
        <span
          key={tokKey}
          role={hasLiveSpotlight ? 'button' : undefined}
          tabIndex={hasLiveSpotlight ? -1 : undefined}
          className={buildTokenClass('meaning', rbIdx, isSpoken, isPast, isLinked, isOrigin)}
          data-syl-index={tok.firstSylIndex}
          data-rb-color={rbIdx}
          {...bindHoverTarget(tok.firstSylIndex, tok.lastSylIndex, 'meaning', tokKey)}
          onClick={(e) => handleTokenAudition(e, tok.iastToSpeak)}
          title={tok.iastToSpeak ? `点击试听：${tok.iastToSpeak}` : undefined}
        >
          {tok.text}
        </span>
      );
    });

  const anyAvailableLayerOn = plan.activeAllLayers.length > 0;

  const stackLayers: TheaterScriptLayerId[] = useMemo(() => {
    const out: TheaterScriptLayerId[] = [...plan.activeAlignedLayers];
    if (plan.interleaveMeaningInUnits) {
      out.push('meaning');
    }
    return out;
  }, [plan.activeAlignedLayers, plan.interleaveMeaningInUnits]);

  const hasHanKaraokeSpotlight = Boolean(
    hanClassicalTokens &&
      isPlaying &&
      resolvedHanActiveCharIndex !== null &&
      resolvedHanActiveCharIndex >= 0
  );

  const renderPureHanTokens = (
    tokens: readonly HanSyllableToken[],
    keyPrefix: string,
    tokenIndexOffset = hanSegmentTokenOffset
  ) => {
    let hanOrdinal = 0;
    return (
      <span
        className={`theater-parallel-flow is-rainbow-flow ${hasHanKaraokeSpotlight ? 'theater-karaoke-flow ' : ''}is-han is-han-pure ${hanRubyMode !== 'off' ? 'has-han-ruby' : ''}`}
      >
        {tokens.map((tok, i) => {
          const globalTokIdx = tokenIndexOffset + i;
          if (tok.isGloss) {
            const gKind = tok.glossKind || 'editorial';
            return (
              <span
                key={`${keyPrefix}-g-${i}`}
                className={`theater-han-gloss is-gloss-${gKind}`}
                data-gloss-kind={gKind}
                title={tok.glossTipZh}
              >
                {tok.glossLabel || tok.char}
              </span>
            );
          }
          if (!tok.isHan) {
            return (
              <span key={`${keyPrefix}-p-${i}`} className="theater-han-punct">
                {tok.char}
              </span>
            );
          }
          const rbIdx = getTheaterRainbowColorIndex(++hanOrdinal);
          const isSpoken = hasHanKaraokeSpotlight && resolvedHanActiveCharIndex === globalTokIdx;
          const isPast =
            hasHanKaraokeSpotlight &&
            resolvedHanActiveCharIndex !== null &&
            globalTokIdx < resolvedHanActiveCharIndex;
          const showRuby =
            hanRubyMode !== 'off' &&
            Boolean(tok.pinyinMarked) &&
            (hanRubyMode === 'all' || tok.isBuddhistOverride || RARE_HAN_CHAR_RE.test(tok.char));
          const prosodyHint = tok.isElongated
            ? '唐密长音（引）'
            : tok.conjunctRole === 'lead'
              ? '唐密复辅音首字'
              : '';
          const titleParts = [
            tok.overrideNote
              ? `${tok.overrideNote} (${tok.pinyinMarked})`
              : tok.pinyinMarked || '',
            prosodyHint,
          ].filter(Boolean);
          return (
            <span
              key={`${keyPrefix}-h-${i}`}
              className={`${buildTokenClass('classical', rbIdx, isSpoken, isPast, false, false)}${showRuby ? ' has-han-char-ruby' : ''}`}
              data-rb-color={rbIdx}
              data-han-char-idx={globalTokIdx}
              data-prosody={
                tok.isElongated
                  ? 'elongate'
                  : tok.conjunctRole === 'lead'
                    ? 'conjunct-lead'
                    : undefined
              }
              title={titleParts.length > 0 ? titleParts.join(' · ') : undefined}
            >
              {showRuby ? (
                <ruby className={`theater-han-ruby ${tok.isBuddhistOverride ? 'is-override' : ''}`}>
                  <span className="theater-han-base">{tok.char}</span>
                  <rt>{tok.pinyinMarked}</rt>
                </ruby>
              ) : (
                <span className="theater-han-base">{tok.char}</span>
              )}
            </span>
          );
        })}
      </span>
    );
  };

  const renderChantingHanTokens = (tokens: readonly HanSyllableToken[], keyPrefix: string) => {
    const doneUpTo = chantingProgress?.chantedUpToCharIndex ?? 0;
    const activeChar = chantingProgress?.activeCharIndex ?? null;
    const allDoneFlash = activeChar === null && doneUpTo > 0;
    const feedbackMap = chantingProgress?.syllableFeedback;
    const chantPunctRe = /^[\s\p{P}⋯⋮─═~～|`^°○●◎■□◆◇★☆※▲△▼▽\u200B-\u200D\uFEFF]+$/u;
    let charCounter = 0;

    return (
      <span
        className={`theater-parallel-flow is-han is-han-pure is-chanting-han-flow ${hanRubyMode !== 'off' ? 'has-han-ruby' : ''}`}
      >
        {tokens.map((tok, i) => {
          if (tok.isGloss) {
            const gKind = tok.glossKind || 'editorial';
            return (
              <span
                key={`${keyPrefix}-cg-${i}`}
                className={`theater-han-gloss is-gloss-${gKind}`}
                data-gloss-kind={gKind}
                title={tok.glossTipZh}
              >
                {tok.glossLabel || tok.char}
              </span>
            );
          }

          if (!tok.isHan) {
            const cleanCh = (tok.char || '').replace(/[₍₎]/g, '');
            if (!cleanCh) return null;
            if (chantPunctRe.test(cleanCh)) {
              return (
                <span key={`${keyPrefix}-cp-${i}`} className="theater-han-punct">
                  {cleanCh}
                </span>
              );
            }
            charCounter += 1;
            const myIdx = charCounter;
            const isCur = activeChar !== null && myIdx === activeChar;
            const isDone =
              !isCur &&
              ((activeChar !== null && myIdx < activeChar) || (allDoneFlash && myIdx <= doneUpTo));
            const stateClass = isCur
              ? 'is-chant-current'
              : isDone
                ? 'is-chant-done'
                : 'is-chant-pending';
            const evalFb = feedbackMap?.[myIdx] ?? null;
            return (
              <span
                key={`${keyPrefix}-cn-${myIdx}`}
                role="button"
                tabIndex={-1}
                data-char-index={myIdx}
                data-chant-state={isCur ? 'current' : isDone ? 'done' : 'pending'}
                data-chant-eval={evalFb?.status}
                className={`theater-k-tok theater-chant-tok is-classical ${stateClass}`}
                onClick={(e) => {
                  e.stopPropagation();
                  chantingProgress?.onSelectChar?.(myIdx);
                }}
                title={`点击同步念诵进度至第 ${myIdx} 字`}
              >
                <span className="theater-han-base">{cleanCh}</span>
              </span>
            );
          }

          charCounter += 1;
          const myIdx = charCounter;
          const isCur = activeChar !== null && myIdx === activeChar;
          const isDone =
            !isCur &&
            ((activeChar !== null && myIdx < activeChar) || (allDoneFlash && myIdx <= doneUpTo));
          const stateClass = isCur
            ? 'is-chant-current'
            : isDone
              ? 'is-chant-done'
              : 'is-chant-pending';
          const evalFb = feedbackMap?.[myIdx] ?? null;
          const showRuby =
            hanRubyMode !== 'off' &&
            Boolean(tok.pinyinMarked) &&
            (hanRubyMode === 'all' || tok.isBuddhistOverride || RARE_HAN_CHAR_RE.test(tok.char));
          const titleParts = [
            tok.overrideNote
              ? `${tok.overrideNote} (${tok.pinyinMarked})`
              : tok.pinyinMarked || '',
            `点击同步念诵进度至第 ${myIdx} 字`,
          ].filter(Boolean);

          return (
            <span
              key={`${keyPrefix}-ch-${myIdx}`}
              role="button"
              tabIndex={-1}
              data-char-index={myIdx}
              data-chant-state={isCur ? 'current' : isDone ? 'done' : 'pending'}
              data-chant-eval={evalFb?.status}
              data-prosody={
                tok.isElongated
                  ? 'elongate'
                  : tok.conjunctRole === 'lead'
                    ? 'conjunct-lead'
                    : undefined
              }
              className={`theater-k-tok theater-chant-tok is-classical ${stateClass}${showRuby ? ' has-han-char-ruby' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                chantingProgress?.onSelectChar?.(myIdx);
              }}
              title={titleParts.join(' · ')}
            >
              {showRuby ? (
                <ruby
                  className={`theater-han-ruby is-chanting-ruby ${tok.isBuddhistOverride ? 'is-override' : ''}`}
                >
                  <span className="theater-han-base">{tok.char}</span>
                  <rt>{tok.pinyinMarked}</rt>
                </ruby>
              ) : (
                <span className="theater-han-base">{tok.char}</span>
              )}
            </span>
          );
        })}
      </span>
    );
  };

  const renderUnitCell = (
    unit: TheaterInterlinearUnit,
    unitIdx: number,
    layerId: TheaterScriptLayerId
  ) => {
    const unitHasSyls = unit.syllables.length > 0;
    const isUnitSpoken =
      hasLiveSpotlight &&
      unitHasSyls &&
      activeSylIndex !== null &&
      activeSylIndex >= unit.firstSylIndex &&
      activeSylIndex <= unit.lastSylIndex;
    const isUnitPast =
      hasLiveSpotlight &&
      unitHasSyls &&
      activeSylIndex !== null &&
      unit.lastSylIndex < activeSylIndex;

    if (layerId === 'siddham') {
      const showTrailingDanda = unit.dandaAfter && unitIdx < plan.units.length - 1;
      const hasOrigTokens = Boolean(
        unit.originalSiddhamTokens && unit.originalSiddhamTokens.length > 0
      );
      const hasAksharaTokens = Boolean(
        unit.siddhamAksharaTokens && unit.siddhamAksharaTokens.length > 0
      );

      return (
        <div
          key="siddham"
          className={`theater-il-cell is-siddham siddham-glyph theater-focal-siddham ${showIastRubyOnSiddham ? 'has-iast-ruby' : ''}`}
          data-layer="siddham"
          data-siddham-iast-ruby={showIastRubyOnSiddham ? 'true' : undefined}
          data-siddham-upper-tier={siddhamUpperTierAttr}
        >
          <span
            className={`theater-il-cell-inner ${hasOrigTokens || hasAksharaTokens ? 'is-rainbow-flow' : ''} ${hasLiveSpotlight && (hasOrigTokens || hasAksharaTokens) ? 'theater-karaoke-flow is-siddham-flow' : ''} ${showIastRubyOnSiddham ? 'has-iast-ruby' : ''}`}
          >
            {hasOrigTokens ? (
              <span className="theater-k-siddham-word">
                {unit.originalSiddhamTokens!.map((tok, tIdx) => {
                  if (tok.kind === 'separator') {
                    return <span key={`${unit.id}-osid-sep-${tIdx}`}>{tok.text}</span>;
                  }
                  const rbIdx = resolveRainbowColorIndex(tok.firstSylIndex);
                  const isSpoken =
                    hasLiveSpotlight &&
                    activeSylIndex !== null &&
                    activeSylIndex >= tok.firstSylIndex &&
                    activeSylIndex <= tok.lastSylIndex;
                  const isPast =
                    hasLiveSpotlight &&
                    activeSylIndex !== null &&
                    tok.lastSylIndex < activeSylIndex;
                  const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
                  const tokKey = `${unit.id}-osid-tok-${tIdx}`;
                  const isOrigin = isHoverOrigin(tokKey);
                  const showCallout =
                    Boolean(callout) &&
                    (hoveredDirectTokenKey !== null
                      ? hoveredDirectTokenKey === tokKey
                      : firstCalloutSiddhamTarget?.unitIdx === unitIdx &&
                        firstCalloutSiddhamTarget?.tokenIdx === tIdx);
                  return (
                    <span
                      key={tokKey}
                      role={hasLiveSpotlight ? 'button' : undefined}
                      tabIndex={hasLiveSpotlight ? -1 : undefined}
                      className={buildTokenClass(
                        'siddham',
                        rbIdx,
                        isSpoken,
                        isPast,
                        isLinked,
                        isOrigin
                      )}
                      data-syl-index={tok.firstSylIndex}
                      data-rb-color={rbIdx}
                      {...bindHoverTarget(tok.firstSylIndex, tok.lastSylIndex, 'siddham', tokKey)}
                      onClick={(e) => handleTokenAudition(e, tok.aksharaIast || tok.iastToSpeak)}
                      title={(tok.aksharaIast || tok.iastToSpeak) ? `点击试听：${tok.aksharaIast || tok.iastToSpeak}` : undefined}
                    >
                      {showCallout && renderCalloutBadge()}
                      <SiddhamAksharaRuby
                        glyph={tok.text}
                        fallbackIast={tok.aksharaIast || tok.iastToSpeak}
                        enabled={showIastRubyOnSiddham}
                      />
                    </span>
                  );
                })}
              </span>
            ) : hasAksharaTokens ? (
              <>
                {unit.dandaBefore && (
                  <span className="theater-karaoke-danda">
                    {unit.dandaBefore === '||' ? '𑗃' : '𑗂'}
                  </span>
                )}
                <span className="theater-k-siddham-word">
                  {unit.siddhamAksharaTokens!.map((tok, tIdx) => {
                    const rbIdx = resolveRainbowColorIndex(tok.sylIndex);
                    const isSpoken =
                      hasLiveSpotlight &&
                      activeSylIndex !== null &&
                      activeSylIndex >= tok.sylIndex &&
                      activeSylIndex <= tok.lastSylIndex;
                    const isPast =
                      hasLiveSpotlight &&
                      activeSylIndex !== null &&
                      tok.lastSylIndex < activeSylIndex;
                    const isLinked = isSylRangeHovered(tok.sylIndex, tok.lastSylIndex);
                    const tokKey = `${unit.id}-sid-${tok.sylIndex}-${tIdx}`;
                    const isOrigin = isHoverOrigin(tokKey);
                    const showCallout =
                      Boolean(callout) &&
                      (hoveredDirectTokenKey !== null
                        ? hoveredDirectTokenKey === tokKey
                        : firstCalloutSiddhamTarget?.unitIdx === unitIdx &&
                          firstCalloutSiddhamTarget?.tokenIdx === tIdx);
                    const akIast = tok.aksharaIast || tok.iast;
                    return (
                      <React.Fragment key={tokKey}>
                        {tIdx > 0 && tok.needsWordGap && (
                          <span className="theater-k-wordgap" aria-hidden="true">
                            {' '}
                          </span>
                        )}
                        <span
                          role={hasLiveSpotlight ? 'button' : undefined}
                          tabIndex={hasLiveSpotlight ? -1 : undefined}
                          className={buildTokenClass(
                            'siddham',
                            rbIdx,
                            isSpoken,
                            isPast,
                            isLinked,
                            isOrigin
                          )}
                          data-syl-index={tok.sylIndex}
                          data-rb-color={rbIdx}
                          {...bindHoverTarget(tok.sylIndex, tok.lastSylIndex, 'siddham', tokKey)}
                          onClick={(e) => handleTokenAudition(e, akIast)}
                          title={akIast ? `点击试听：${akIast}` : undefined}
                        >
                          {showCallout && renderCalloutBadge()}
                          <SiddhamAksharaRuby
                            glyph={tok.siddham}
                            fallbackIast={akIast}
                            enabled={showIastRubyOnSiddham}
                          />
                        </span>
                      </React.Fragment>
                    );
                  })}
                </span>
                {showTrailingDanda && (
                  <span className="theater-karaoke-danda">
                    {unit.dandaAfter === '||' ? '𑗃' : '𑗂'}
                  </span>
                )}
              </>
            ) : (
              <>
                {unit.dandaBefore && (
                  <span className="theater-karaoke-danda">
                    {unit.dandaBefore === '||' ? '𑗃' : '𑗂'}
                  </span>
                )}
                {unitHasSyls ? (
                  (() => {
                    const rbIdx = resolveRainbowColorIndex(unit.firstSylIndex);
                    const isLinked = isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex);
                    const tokKey = `${unit.id}-sid-unit`;
                    const isOrigin = isHoverOrigin(tokKey);
                    const showCallout =
                      Boolean(callout) &&
                      (hoveredDirectTokenKey !== null
                        ? hoveredDirectTokenKey === tokKey
                        : firstCalloutSiddhamTarget?.unitIdx === unitIdx);
                    return (
                      <span
                        role={hasLiveSpotlight ? 'button' : undefined}
                        tabIndex={hasLiveSpotlight ? -1 : undefined}
                        className={buildTokenClass(
                          'siddham',
                          rbIdx,
                          isUnitSpoken,
                          isUnitPast,
                          isLinked,
                          isOrigin
                        )}
                        data-syl-index={unit.firstSylIndex}
                        data-rb-color={rbIdx}
                        {...bindHoverTarget(unit.firstSylIndex, unit.lastSylIndex, 'siddham', tokKey)}
                        onClick={(e) => handleTokenAudition(e, unit.iastJoined)}
                        title={unit.iastJoined ? `点击试听：${unit.iastJoined}` : undefined}
                      >
                        {showCallout && renderCalloutBadge()}
                        {unit.siddham ? (
                          <SiddhamStringRuby text={unit.siddham} enabled={showIastRubyOnSiddham} />
                        ) : (
                          '\u00A0'
                        )}
                      </span>
                    );
                  })()
                ) : unit.siddham ? (
                  <SiddhamStringRuby text={unit.siddham} enabled={showIastRubyOnSiddham} />
                ) : (
                  '\u00A0'
                )}
                {showTrailingDanda && (
                  <span className="theater-karaoke-danda">
                    {unit.dandaAfter === '||' ? '𑗃' : '𑗂'}
                  </span>
                )}
              </>
            )}
          </span>
        </div>
      );
    }

    if (layerId === 'phonetic') {
      return (
        <div
          key="phonetic"
          className="theater-il-cell is-phonetic theater-focal-phonetic"
          data-layer="phonetic"
        >
          <span className="theater-il-cell-inner">
            {plan.canUseInlineModernSyllables && unitHasSyls ? (
              <>
                {unit.syllables.map((syl, sIdx) => {
                  const prevSyl = sIdx > 0 ? unit.syllables[sIdx - 1] : null;
                  const needsWordGap = Boolean(prevSyl && syl.wordIndex !== prevSyl.wordIndex);
                  const needsInlineHyphen = Boolean(prevSyl && syl.hyphenBefore);
                  const rbIdx = resolveRainbowColorIndex(syl.index);
                  const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
                  const isPast =
                    hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
                  const isLinked = isSylRangeHovered(syl.index, syl.index);
                  const tokKey = `${unit.id}-ph-${syl.index}`;
                  const isOrigin = isHoverOrigin(tokKey);
                  const showCallout =
                    Boolean(callout) &&
                    (hoveredDirectTokenKey !== null
                      ? hoveredDirectTokenKey === tokKey
                      : calloutAnchorLayer === 'phonetic' && calloutSylIndex === syl.index);
                  const ak = akPhoneticMap?.get(syl.index);
                  const dispIast = ak?.iast || syl.iast;
                  const dispModern = ak?.modernZh || syl.modernZh;

                  return (
                    <React.Fragment key={tokKey}>
                      {needsWordGap && (
                        <span className="theater-k-wordgap" aria-hidden="true">
                          {' '}
                        </span>
                      )}
                      {needsInlineHyphen && <span className="theater-k-hyphen">-</span>}
                      <span
                        role={hasLiveSpotlight ? 'button' : undefined}
                        tabIndex={hasLiveSpotlight ? -1 : undefined}
                        className={buildTokenClass(
                          'phonetic',
                          rbIdx,
                          isSpoken,
                          isPast,
                          isLinked,
                          isOrigin
                        )}
                        data-syl-index={syl.index}
                        data-rb-color={rbIdx}
                        {...bindHoverTarget(syl.index, syl.index, 'phonetic', tokKey)}
                        onClick={(e) => handleTokenAudition(e, dispIast)}
                        title={`${dispIast} · ${syl.weight === 'guru' ? '重2拍' : '轻1拍'}`}
                      >
                        {showCallout && renderCalloutBadge()}
                        <PhoneticText text={dispModern} />
                      </span>
                    </React.Fragment>
                  );
                })}
                {unit.hyphenAfter && <span className="theater-k-hyphen">-</span>}
              </>
            ) : unit.fallbackModernTokens && unit.fallbackModernTokens.length > 0 ? (
              unit.fallbackModernTokens.map((tok, tIdx) => {
                if (tok.kind === 'separator') {
                  return <span key={`${unit.id}-ph-sep-${tIdx}`}>{tok.text}</span>;
                }
                const rbIdx = resolveRainbowColorIndex(tok.firstSylIndex);
                const isSpoken =
                  hasLiveSpotlight &&
                  activeSylIndex !== null &&
                  activeSylIndex >= tok.firstSylIndex &&
                  activeSylIndex <= tok.lastSylIndex;
                const isPast =
                  hasLiveSpotlight && activeSylIndex !== null && tok.lastSylIndex < activeSylIndex;
                const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
                const tokKey = `${unit.id}-ph-tok-${tIdx}`;
                const isOrigin = isHoverOrigin(tokKey);
                const showCallout =
                  Boolean(callout) &&
                  (hoveredDirectTokenKey !== null
                    ? hoveredDirectTokenKey === tokKey
                    : firstCalloutPhoneticFallbackTarget?.unitIdx === unitIdx &&
                      firstCalloutPhoneticFallbackTarget?.tokenIdx === tIdx);
                return (
                  <span
                    key={tokKey}
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass(
                      'phonetic',
                      rbIdx,
                      isSpoken,
                      isPast,
                      isLinked,
                      isOrigin
                    )}
                    data-syl-index={tok.firstSylIndex}
                    data-rb-color={rbIdx}
                    {...bindHoverTarget(tok.firstSylIndex, tok.lastSylIndex, 'phonetic', tokKey)}
                    onClick={(e) => handleTokenAudition(e, tok.iastToSpeak)}
                    title={tok.iastToSpeak ? `点击试听：${tok.iastToSpeak}` : undefined}
                  >
                    {showCallout && renderCalloutBadge()}
                    <PhoneticText text={tok.text} />
                  </span>
                );
              })
            ) : unit.plainPhonetic ? (
              isChantingFollow && !hasAlignedSyllables ? (
                renderChantingPlainChars(unit.plainPhonetic, 'phonetic')
              ) : (
                <PhoneticText text={unit.plainPhonetic} />
              )
            ) : (
              '\u00A0'
            )}
          </span>
        </div>
      );
    }

    if (layerId === 'iast') {
      return (
        <div
          key="iast"
          className="theater-il-cell is-iast theater-focal-iast"
          data-layer="iast"
        >
          <span className="theater-il-cell-inner">
            {unitHasSyls ? (
              <>
                {unit.syllables.map((syl, sIdx) => {
                  const prevSyl = sIdx > 0 ? unit.syllables[sIdx - 1] : null;
                  const needsWordGap = Boolean(prevSyl && syl.wordIndex !== prevSyl.wordIndex);
                  const needsInlineHyphen = Boolean(prevSyl && syl.hyphenBefore);
                  const rbIdx = resolveRainbowColorIndex(syl.index);
                  const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
                  const isPast =
                    hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
                  const isLinked = isSylRangeHovered(syl.index, syl.index);
                  const tokKey = `${unit.id}-iast-${syl.index}`;
                  const isOrigin = isHoverOrigin(tokKey);
                  const showCallout =
                    Boolean(callout) &&
                    (hoveredDirectTokenKey !== null
                      ? hoveredDirectTokenKey === tokKey
                      : calloutAnchorLayer === 'iast' && calloutSylIndex === syl.index);
                  const ak = akPhoneticMap?.get(syl.index);
                  const dispIast = ak?.iast || syl.iast;

                  return (
                    <React.Fragment key={tokKey}>
                      {needsWordGap && (
                        <span className="theater-k-wordgap" aria-hidden="true">
                          {' '}
                        </span>
                      )}
                      {needsInlineHyphen && <span className="theater-k-hyphen">-</span>}
                      <span
                        role={hasLiveSpotlight ? 'button' : undefined}
                        tabIndex={hasLiveSpotlight ? -1 : undefined}
                        className={buildTokenClass(
                          'iast',
                          rbIdx,
                          isSpoken,
                          isPast,
                          isLinked,
                          isOrigin
                        )}
                        data-syl-index={syl.index}
                        data-rb-color={rbIdx}
                        {...bindHoverTarget(syl.index, syl.index, 'iast', tokKey)}
                        onClick={(e) => handleTokenAudition(e, dispIast)}
                        title={`${dispIast} · ${syl.weight === 'guru' ? 'Guru 2拍' : 'Laghu 1拍'}`}
                      >
                        {showCallout && renderCalloutBadge()}
                        {dispIast}
                      </span>
                    </React.Fragment>
                  );
                })}
                {unit.hyphenAfter && <span className="theater-k-hyphen">-</span>}
              </>
            ) : (
              unit.plainIast || '\u00A0'
            )}
          </span>
        </div>
      );
    }

    if (layerId === 'classical') {
      return (
        <div
          key="classical"
          className="theater-il-cell is-classical theater-focal-classical"
          data-layer="classical"
        >
          <span className="theater-il-cell-inner">
            {unit.classicalTokens && unit.classicalTokens.length > 0 ? (
              unit.classicalTokens.map((tok, tIdx) => {
                if (tok.kind === 'separator') {
                  return <span key={`${unit.id}-cl-sep-${tIdx}`}>{tok.text}</span>;
                }
                const rbIdx = resolveRainbowColorIndex(tok.firstSylIndex);
                const isSpoken =
                  hasLiveSpotlight &&
                  activeSylIndex !== null &&
                  activeSylIndex >= tok.firstSylIndex &&
                  activeSylIndex <= tok.lastSylIndex;
                const isPast =
                  hasLiveSpotlight && activeSylIndex !== null && tok.lastSylIndex < activeSylIndex;
                const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
                const tokKey = `${unit.id}-cl-tok-${tIdx}`;
                const isOrigin = isHoverOrigin(tokKey);
                const showCallout =
                  Boolean(callout) &&
                  (hoveredDirectTokenKey !== null
                    ? hoveredDirectTokenKey === tokKey
                    : firstCalloutClassicalTarget?.unitIdx === unitIdx &&
                      firstCalloutClassicalTarget?.tokenIdx === tIdx);
                return (
                  <span
                    key={tokKey}
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass(
                      'classical',
                      rbIdx,
                      isSpoken,
                      isPast,
                      isLinked,
                      isOrigin
                    )}
                    data-syl-index={tok.firstSylIndex}
                    data-rb-color={rbIdx}
                    {...bindHoverTarget(tok.firstSylIndex, tok.lastSylIndex, 'classical', tokKey)}
                    onClick={(e) => handleTokenAudition(e, tok.iastToSpeak)}
                    title={tok.iastToSpeak ? `点击试听：${tok.iastToSpeak}` : undefined}
                  >
                    {showCallout && renderCalloutBadge()}
                    {tok.text}
                  </span>
                );
              })
            ) : isChantingFollow && !hasAlignedSyllables && unit.plainClassical ? (
              hanClassicalTokens && plan.units.length === 1 ? (
                renderChantingHanTokens(hanClassicalTokens, `${unit.id}-stchan`)
              ) : HAN_CHAR_LOCAL_RE.test(unit.plainClassical) ? (
                renderChantingHanTokens(
                  analyzeBuddhistChineseG2p(
                    unit.plainClassical,
                    verse.hanClauseKind === 'dharani' ? { isMantraContext: true } : undefined
                  ).tokens,
                  `${unit.id}-stchan`
                )
              ) : (
                renderChantingPlainChars(unit.plainClassical, 'classical')
              )
            ) : hanClassicalTokens && plan.units.length === 1 ? (
              renderPureHanTokens(hanClassicalTokens, `${unit.id}-sthan`)
            ) : unit.plainClassical && HAN_CHAR_LOCAL_RE.test(unit.plainClassical) ? (
              renderPureHanTokens(
                analyzeBuddhistChineseG2p(
                  unit.plainClassical,
                  verse.hanClauseKind === 'dharani' ? { isMantraContext: true } : undefined
                ).tokens,
                `${unit.id}-sthan`
              )
            ) : unit.plainClassical ? (
              unit.plainClassical
            ) : (
              '\u00A0'
            )}
          </span>
        </div>
      );
    }

    if (layerId === 'devanagari') {
      const hasDevaAksharas = Boolean(
        unit.devanagariAksharaTokens && unit.devanagariAksharaTokens.length > 0
      );
      return (
        <div
          key="devanagari"
          className="theater-il-cell is-devanagari theater-focal-devanagari"
          data-layer="devanagari"
        >
          <span className="theater-il-cell-inner">
            {hasDevaAksharas ? (
              <span className="theater-k-devanagari-word">
                {unit.devanagariAksharaTokens!.map((tok, tIdx) => {
                  const rbIdx = resolveRainbowColorIndex(tok.sylIndex);
                  const isSpoken =
                    hasLiveSpotlight &&
                    activeSylIndex !== null &&
                    activeSylIndex >= tok.sylIndex &&
                    activeSylIndex <= tok.lastSylIndex;
                  const isPast =
                    hasLiveSpotlight &&
                    activeSylIndex !== null &&
                    tok.lastSylIndex < activeSylIndex;
                  const isLinked = isSylRangeHovered(tok.sylIndex, tok.lastSylIndex);
                  const tokKey = `${unit.id}-dev-${tok.sylIndex}-${tIdx}`;
                  const isOrigin = isHoverOrigin(tokKey);
                  const showCallout =
                    Boolean(callout) &&
                    (hoveredDirectTokenKey !== null
                      ? hoveredDirectTokenKey === tokKey
                      : firstCalloutDevanagariTarget?.unitIdx === unitIdx &&
                        firstCalloutDevanagariTarget?.tokenIdx === tIdx);
                  const akIast = tok.aksharaIast || tok.iast;
                  return (
                    <React.Fragment key={tokKey}>
                      {tIdx > 0 && tok.needsWordGap && (
                        <span className="theater-k-wordgap" aria-hidden="true">
                          {' '}
                        </span>
                      )}
                      <span
                        role={hasLiveSpotlight ? 'button' : undefined}
                        tabIndex={hasLiveSpotlight ? -1 : undefined}
                        className={buildTokenClass(
                          'devanagari',
                          rbIdx,
                          isSpoken,
                          isPast,
                          isLinked,
                          isOrigin
                        )}
                        data-syl-index={tok.sylIndex}
                        data-rb-color={rbIdx}
                        {...bindHoverTarget(tok.sylIndex, tok.lastSylIndex, 'devanagari', tokKey)}
                        onClick={(e) => handleTokenAudition(e, akIast)}
                        title={akIast ? `点击试听：${akIast}` : undefined}
                      >
                        {showCallout && renderCalloutBadge()}
                        {tok.devanagari}
                      </span>
                    </React.Fragment>
                  );
                })}
              </span>
            ) : unitHasSyls ? (
              (() => {
                const rbIdx = resolveRainbowColorIndex(unit.firstSylIndex);
                const isLinked = isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex);
                const tokKey = `${unit.id}-dev-unit`;
                const isOrigin = isHoverOrigin(tokKey);
                const showCallout =
                  Boolean(callout) &&
                  (hoveredDirectTokenKey !== null
                    ? hoveredDirectTokenKey === tokKey
                    : firstCalloutDevanagariTarget?.unitIdx === unitIdx);
                return (
                  <span
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass(
                      'devanagari',
                      rbIdx,
                      isUnitSpoken,
                      isUnitPast,
                      isLinked,
                      isOrigin
                    )}
                    data-syl-index={unit.firstSylIndex}
                    data-rb-color={rbIdx}
                    {...bindHoverTarget(unit.firstSylIndex, unit.lastSylIndex, 'devanagari', tokKey)}
                    onClick={(e) => handleTokenAudition(e, unit.iastJoined)}
                    title={unit.iastJoined ? `点击试听：${unit.iastJoined}` : undefined}
                  >
                    {showCallout && renderCalloutBadge()}
                    {unit.devanagari || '\u00A0'}
                  </span>
                );
              })()
            ) : (
              unit.devanagari || '\u00A0'
            )}
          </span>
        </div>
      );
    }

    const meaningRbIdx = resolveRainbowColorIndex(unit.firstSylIndex);
    const isMeaningLinked = unitHasSyls && isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex);
    const meaningTokKey = `${unit.id}-mean-unit`;
    const isMeaningOrigin = isHoverOrigin(meaningTokKey);

    return (
      <div
        key="meaning"
        className="theater-il-cell is-meaning theater-focal-meaning"
        data-layer="meaning"
      >
        <span className="theater-il-cell-inner">
          {unit.meaningClause && unitHasSyls ? (
            <span
              role={hasLiveSpotlight ? 'button' : undefined}
              tabIndex={hasLiveSpotlight ? -1 : undefined}
              className={buildTokenClass(
                'meaning',
                meaningRbIdx,
                isUnitSpoken,
                isUnitPast,
                isMeaningLinked,
                isMeaningOrigin
              )}
              data-syl-index={unit.firstSylIndex}
              data-rb-color={meaningRbIdx}
              {...bindHoverTarget(unit.firstSylIndex, unit.lastSylIndex, 'meaning', meaningTokKey)}
              onClick={(e) => handleTokenAudition(e, unit.iastJoined)}
              title={unit.iastJoined ? `点击试听：${unit.iastJoined}` : undefined}
            >
              {unit.meaningClause}
            </span>
          ) : (
            unit.meaningClause || '\u00A0'
          )}
        </span>
      </div>
    );
  };

  // Group consecutive joinedWithPrev units so split/hyphenated Sanskrit compounds stay glued in parallel columns
  const parallelUnitGroups = useMemo(() => {
    const groups: Array<Array<{ unit: TheaterInterlinearUnit; unitIdx: number }>> = [];
    for (let uIdx = 0; uIdx < plan.units.length; uIdx++) {
      const unit = plan.units[uIdx];
      if (uIdx > 0 && unit.joinedWithPrev && groups.length > 0) {
        groups[groups.length - 1].push({ unit, unitIdx: uIdx });
      } else {
        groups.push([{ unit, unitIdx: uIdx }]);
      }
    }
    return groups;
  }, [plan.units]);

  const fallbackParallelLayout = useMemo(() => {
    if (parallelColumns) return null;
    return buildTheaterParallelColumnsLayout(layers, resolveParallelWindowLayerPresence([display]), {
      preferredOrder: layerOrder,
    });
  }, [parallelColumns, layers, display, layerOrder]);

  const resolvedParallelColumns = parallelColumns ?? fallbackParallelLayout!.columns;
  const parallelAvailableSwitchCount = resolvedParallelColumns.reduce(
    (sum, col) => sum + (col.hasContent ? 1 : 0),
    0
  );
  const parallelActiveAvailableCount = resolvedParallelColumns.reduce(
    (sum, col) => sum + (col.isExpanded ? 1 : 0),
    0
  );

  const renderTibetanCalloutBadge = (syl: TibetanSyllableAnalysis) => (
    <span
      className="theater-syl-callout is-tibetan-callout"
      role="status"
      aria-live="off"
      onClick={(e) => e.stopPropagation()}
    >
      <span className="theater-callout-phonetics-row">
        <span
          className="theater-callout-meter"
          data-weight={syl.tone === 'high' ? 'guru' : 'laghu'}
        >
          {syl.tone === 'high' ? '— 高调' : '⏑ 低调'}
        </span>
        <span className="theater-callout-sep" aria-hidden="true">
          ·
        </span>
        <span className="theater-callout-iast">{syl.phoneticLatin}</span>
        {syl.wylie && (
          <>
            <span className="theater-callout-sep" aria-hidden="true">
              ·
            </span>
            <span className="theater-callout-feat">EWTS {syl.wylie}</span>
          </>
        )}
        {syl.ipa && (
          <>
            <span className="theater-callout-sep" aria-hidden="true">
              ·
            </span>
            <span className="theater-callout-ipa">/{syl.ipa}/</span>
          </>
        )}
      </span>
    </span>
  );

  const renderTibetanParallelFlow = (
    layerId: 'tibetan' | 'siddham' | 'phonetic' | 'iast' | 'devanagari'
  ) => {
    if (!tibetanSyllables || tibetanSyllables.length === 0) return null;
    const flowClass =
      layerId === 'tibetan'
        ? 'is-tibetan-flow tibetan-glyph'
        : layerId === 'siddham'
          ? 'is-siddham-flow siddham-glyph'
          : layerId === 'phonetic'
            ? 'is-phonetic-flow'
            : layerId === 'iast'
              ? 'is-iast-flow'
              : 'is-wylie-flow';
    return (
      <span
        className={`theater-parallel-flow is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}${flowClass}`}
      >
        {tibetanSyllables.map((syl, sIdx) => {
          const rbIdx = resolveRainbowColorIndex(syl.index);
          const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
          const isPast =
            hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
          const isLinked = isSylRangeHovered(syl.index, syl.index);
          const tokKey = `${verse.id}-ptib-${layerId}-${syl.index}`;
          const isOrigin = isHoverOrigin(tokKey);
          const showCallout =
            layerId === 'tibetan' &&
            (hoveredDirectTokenKey !== null
              ? hoveredDirectTokenKey === tokKey
              : (hasHoverSpotlight
                  ? effectiveHoverRange?.firstSylIndex === syl.index
                  : activeSylIndex === syl.index));
          const text =
            layerId === 'tibetan'
              ? `${syl.leadingMark}${syl.tibetan}${syl.trailingMark}`
              : layerId === 'siddham'
                ? iastToSiddham(syl.ttsIast)
                : layerId === 'phonetic'
                  ? syl.phoneticZh
                  : layerId === 'iast'
                    ? syl.phoneticLatin
                    : syl.wylie;
          return (
            <React.Fragment key={tokKey}>
              {layerId !== 'tibetan' && layerId !== 'siddham' && sIdx > 0 && (
                <span className="theater-k-wordgap" aria-hidden="true">
                  {' '}
                </span>
              )}
              <span
                role={hasLiveSpotlight ? 'button' : undefined}
                tabIndex={hasLiveSpotlight ? -1 : undefined}
                className={buildTokenClass(
                  layerId,
                  rbIdx,
                  isSpoken,
                  isPast,
                  isLinked,
                  isOrigin
                )}
                data-syl-index={syl.index}
                data-rb-color={rbIdx}
                {...bindHoverTarget(syl.index, syl.index, layerId, tokKey)}
                onClick={(e) => handleTokenAudition(e, syl.ttsIast)}
                title={`${syl.phoneticLatin} · EWTS ${syl.wylie} · /${syl.ipa}/`}
              >
                {showCallout && renderTibetanCalloutBadge(syl)}
                {text}
              </span>
            </React.Fragment>
          );
        })}
      </span>
    );
  };

  const renderParallelLayerContent = (layerId: TheaterScriptLayerId) => {
    if (hasTibetanSyllables) {
      if (
        layerId === 'tibetan' ||
        layerId === 'siddham' ||
        layerId === 'phonetic' ||
        layerId === 'iast' ||
        layerId === 'devanagari'
      ) {
        return renderTibetanParallelFlow(layerId);
      }
      if (layerId === 'meaning') {
        return display.meaningZh ? (
          <span className="theater-parallel-static-text is-meaning-prose">
            {display.meaningZh}
          </span>
        ) : (
          <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>
        );
      }
      return <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>;
    }
    if (layerId === 'tibetan') {
      const tibText = (display.tibetan || '').trim();
      if (!tibText) {
        return <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>;
      }
      const hybridTibSyls = analyzeTibetanSyllables(tibText);
      if (hybridTibSyls.length === 0) {
        return (
          <span className="theater-parallel-static-text tibetan-glyph is-tibetan-flow">
            {tibText}
          </span>
        );
      }
      return (
        <span
          className={`theater-parallel-flow is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}is-tibetan-flow tibetan-glyph`}
        >
          {hybridTibSyls.map((syl) => {
            const rbIdx = resolveRainbowColorIndex(syl.index);
            const tokKey = `${verse.id}-phytib-${syl.index}`;
            const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
            const isPast =
              hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
            const isLinked = isSylRangeHovered(syl.index, syl.index);
            return (
              <span
                key={tokKey}
                role={hasLiveSpotlight ? 'button' : undefined}
                tabIndex={hasLiveSpotlight ? -1 : undefined}
                className={buildTokenClass(
                  'tibetan',
                  rbIdx,
                  isSpoken,
                  isPast,
                  isLinked,
                  isHoverOrigin(tokKey)
                )}
                data-syl-index={syl.index}
                data-rb-color={rbIdx}
                {...bindHoverTarget(syl.index, syl.index, 'tibetan', tokKey)}
                onClick={(e) => handleTokenAudition(e, syl.ttsIast)}
                title={`${syl.phoneticLatin} · EWTS ${syl.wylie}`}
              >
                {`${syl.leadingMark}${syl.tibetan}${syl.trailingMark}`}
              </span>
            );
          })}
        </span>
      );
    }
    if (layerId === 'siddham') {
      if (!display.siddham.trim()) {
        return <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>;
      }
      if (!hasAlignedSyllables) {
        return (
          <span
            className={`theater-parallel-static-text ${showIastRubyOnSiddham ? 'has-iast-ruby' : ''}`}
          >
            <SiddhamStringRuby text={display.siddham} enabled={showIastRubyOnSiddham} />
          </span>
        );
      }
      return (
        <span
          className={`theater-parallel-flow is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}is-siddham-flow ${showIastRubyOnSiddham ? 'has-iast-ruby' : ''}`}
          data-siddham-iast-ruby={showIastRubyOnSiddham ? 'true' : undefined}
        >
          {parallelUnitGroups.map((group, gIdx) => (
            <span key={`${verse.id}-psid-g-${gIdx}`} className="theater-k-siddham-word">
              {group.map(({ unit, unitIdx }) => {
                const showTrailingDanda = unit.dandaAfter && unitIdx < plan.units.length - 1;
                const hasOrigTokens = Boolean(
                  unit.originalSiddhamTokens && unit.originalSiddhamTokens.length > 0
                );
                const hasAksharaTokens = Boolean(
                  unit.siddhamAksharaTokens && unit.siddhamAksharaTokens.length > 0
                );
                const unitHasSyls = unit.syllables.length > 0;
                const isUnitSpoken =
                  hasLiveSpotlight &&
                  unitHasSyls &&
                  activeSylIndex !== null &&
                  activeSylIndex >= unit.firstSylIndex &&
                  activeSylIndex <= unit.lastSylIndex;
                const isUnitPast =
                  hasLiveSpotlight &&
                  unitHasSyls &&
                  activeSylIndex !== null &&
                  unit.lastSylIndex < activeSylIndex;

                if (hasOrigTokens) {
                  return (
                    <React.Fragment key={`${unit.id}-psid-orig`}>
                      {unit.originalSiddhamTokens!.map((tok, tIdx) => {
                        if (tok.kind === 'separator') {
                          return <span key={`${unit.id}-posid-sep-${tIdx}`}>{tok.text}</span>;
                        }
                        const rbIdx = resolveRainbowColorIndex(tok.firstSylIndex);
                        const isSpoken =
                          hasLiveSpotlight &&
                          activeSylIndex !== null &&
                          activeSylIndex >= tok.firstSylIndex &&
                          activeSylIndex <= tok.lastSylIndex;
                        const isPast =
                          hasLiveSpotlight &&
                          activeSylIndex !== null &&
                          tok.lastSylIndex < activeSylIndex;
                        const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
                        const tokKey = `${unit.id}-posid-tok-${tIdx}`;
                        const isOrigin = isHoverOrigin(tokKey);
                        const showCallout =
                          Boolean(callout) &&
                          (hoveredDirectTokenKey !== null
                            ? hoveredDirectTokenKey === tokKey
                            : firstCalloutSiddhamTarget?.unitIdx === unitIdx &&
                              firstCalloutSiddhamTarget?.tokenIdx === tIdx);
                        return (
                          <span
                            key={tokKey}
                            role={hasLiveSpotlight ? 'button' : undefined}
                            tabIndex={hasLiveSpotlight ? -1 : undefined}
                            className={buildTokenClass(
                              'siddham',
                              rbIdx,
                              isSpoken,
                              isPast,
                              isLinked,
                              isOrigin
                            )}
                            data-syl-index={tok.firstSylIndex}
                            data-rb-color={rbIdx}
                            {...bindHoverTarget(
                              tok.firstSylIndex,
                              tok.lastSylIndex,
                              'siddham',
                              tokKey
                            )}
                            onClick={(e) => handleTokenAudition(e, tok.aksharaIast || tok.iastToSpeak)}
                            title={(tok.aksharaIast || tok.iastToSpeak) ? `点击试听：${tok.aksharaIast || tok.iastToSpeak}` : undefined}
                          >
                            {showCallout && renderCalloutBadge()}
                            <SiddhamAksharaRuby
                              glyph={tok.text}
                              fallbackIast={tok.aksharaIast || tok.iastToSpeak}
                              enabled={showIastRubyOnSiddham}
                            />
                          </span>
                        );
                      })}
                    </React.Fragment>
                  );
                }

                if (hasAksharaTokens) {
                  return (
                    <React.Fragment key={`${unit.id}-psid-ak`}>
                      {unit.dandaBefore && (
                        <span className="theater-karaoke-danda">
                          {unit.dandaBefore === '||' ? '𑗃' : '𑗂'}
                        </span>
                      )}
                      {unit.siddhamAksharaTokens!.map((tok, tIdx) => {
                        const rbIdx = resolveRainbowColorIndex(tok.sylIndex);
                        const isSpoken =
                          hasLiveSpotlight &&
                          activeSylIndex !== null &&
                          activeSylIndex >= tok.sylIndex &&
                          activeSylIndex <= tok.lastSylIndex;
                        const isPast =
                          hasLiveSpotlight &&
                          activeSylIndex !== null &&
                          tok.lastSylIndex < activeSylIndex;
                        const isLinked = isSylRangeHovered(tok.sylIndex, tok.lastSylIndex);
                        const tokKey = `${unit.id}-psid-${tok.sylIndex}-${tIdx}`;
                        const isOrigin = isHoverOrigin(tokKey);
                        const showCallout =
                          Boolean(callout) &&
                          (hoveredDirectTokenKey !== null
                            ? hoveredDirectTokenKey === tokKey
                            : firstCalloutSiddhamTarget?.unitIdx === unitIdx &&
                              firstCalloutSiddhamTarget?.tokenIdx === tIdx);
                        const akIast = tok.aksharaIast || tok.iast;
                        return (
                          <React.Fragment key={tokKey}>
                            {tIdx > 0 && tok.needsWordGap && (
                              <span className="theater-k-wordgap" aria-hidden="true">
                                {' '}
                              </span>
                            )}
                            <span
                              role={hasLiveSpotlight ? 'button' : undefined}
                              tabIndex={hasLiveSpotlight ? -1 : undefined}
                              className={buildTokenClass(
                                'siddham',
                                rbIdx,
                                isSpoken,
                                isPast,
                                isLinked,
                                isOrigin
                              )}
                              data-syl-index={tok.sylIndex}
                              data-rb-color={rbIdx}
                              {...bindHoverTarget(tok.sylIndex, tok.lastSylIndex, 'siddham', tokKey)}
                              onClick={(e) => handleTokenAudition(e, akIast)}
                              title={akIast ? `点击试听：${akIast}` : undefined}
                            >
                              {showCallout && renderCalloutBadge()}
                              <SiddhamAksharaRuby
                                glyph={tok.siddham}
                                fallbackIast={akIast}
                                enabled={showIastRubyOnSiddham}
                              />
                            </span>
                          </React.Fragment>
                        );
                      })}
                      {showTrailingDanda && (
                        <span className="theater-karaoke-danda">
                          {unit.dandaAfter === '||' ? '𑗃' : '𑗂'}
                        </span>
                      )}
                    </React.Fragment>
                  );
                }

                const unitRbIdx = resolveRainbowColorIndex(unit.firstSylIndex);
                const unitLinked = isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex);
                const unitTokKey = `${unit.id}-psid-unit`;
                const unitOrigin = isHoverOrigin(unitTokKey);
                const showUnitCallout =
                  Boolean(callout) &&
                  (hoveredDirectTokenKey !== null
                    ? hoveredDirectTokenKey === unitTokKey
                    : firstCalloutSiddhamTarget?.unitIdx === unitIdx);
                return (
                  <React.Fragment key={`${unit.id}-psid-fb`}>
                    {unit.dandaBefore && (
                      <span className="theater-karaoke-danda">
                        {unit.dandaBefore === '||' ? '𑗃' : '𑗂'}
                      </span>
                    )}
                    <span
                      role={hasLiveSpotlight ? 'button' : undefined}
                      tabIndex={hasLiveSpotlight ? -1 : undefined}
                      className={buildTokenClass(
                        'siddham',
                        unitRbIdx,
                        isUnitSpoken,
                        isUnitPast,
                        unitLinked,
                        unitOrigin
                      )}
                      data-syl-index={unit.firstSylIndex}
                      data-rb-color={unitRbIdx}
                      {...bindHoverTarget(
                        unit.firstSylIndex,
                        unit.lastSylIndex,
                        'siddham',
                        unitTokKey
                      )}
                      onClick={(e) => handleTokenAudition(e, unit.iastJoined)}
                      title={unit.iastJoined ? `点击试听：${unit.iastJoined}` : undefined}
                    >
                      {showUnitCallout && renderCalloutBadge()}
                      <SiddhamStringRuby text={unit.siddham} enabled={showIastRubyOnSiddham} />
                    </span>
                    {showTrailingDanda && (
                      <span className="theater-karaoke-danda">
                        {unit.dandaAfter === '||' ? '𑗃' : '𑗂'}
                      </span>
                    )}
                  </React.Fragment>
                );
              })}
            </span>
          ))}
        </span>
      );
    }

    if (layerId === 'phonetic') {
      if (!display.modernPhoneticZh.trim()) {
        return <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>;
      }
      if (!hasAlignedSyllables) {
        return (
          <span className="theater-parallel-static-text">
            <PhoneticText text={display.modernPhoneticZh} />
          </span>
        );
      }
      return (
        <span
          className={`theater-parallel-flow is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}is-phonetic-flow`}
        >
          {parallelUnitGroups.map((group, gIdx) => (
            <span key={`${verse.id}-pph-g-${gIdx}`} className="theater-p-word-group">
              {group.map(({ unit, unitIdx }) => {
                if (plan.canUseInlineModernSyllables && unit.syllables.length > 0) {
                  return (
                    <React.Fragment key={`${unit.id}-pph-inl`}>
                      {unit.syllables.map((syl, sIdx) => {
                        const prevSyl = sIdx > 0 ? unit.syllables[sIdx - 1] : null;
                        const needsWordGap = Boolean(prevSyl && syl.wordIndex !== prevSyl.wordIndex);
                        const needsInlineHyphen = Boolean(prevSyl && syl.hyphenBefore);
                        const rbIdx = resolveRainbowColorIndex(syl.index);
                        const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
                        const isPast =
                          hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
                        const isLinked = isSylRangeHovered(syl.index, syl.index);
                        const tokKey = `${unit.id}-pph-${syl.index}`;
                        const isOrigin = isHoverOrigin(tokKey);
                        const showCallout =
                          Boolean(callout) &&
                          (hoveredDirectTokenKey !== null
                            ? hoveredDirectTokenKey === tokKey
                            : calloutAnchorLayer === 'phonetic' && calloutSylIndex === syl.index);
                        const ak = akPhoneticMap?.get(syl.index);
                        const dispIast = ak?.iast || syl.iast;
                        const dispModern = ak?.modernZh || syl.modernZh;
                        return (
                          <React.Fragment key={tokKey}>
                            {needsWordGap && (
                              <span className="theater-k-wordgap" aria-hidden="true">
                                {' '}
                              </span>
                            )}
                            {needsInlineHyphen && <span className="theater-k-hyphen">-</span>}
                            <span
                              role={hasLiveSpotlight ? 'button' : undefined}
                              tabIndex={hasLiveSpotlight ? -1 : undefined}
                              className={buildTokenClass(
                                'phonetic',
                                rbIdx,
                                isSpoken,
                                isPast,
                                isLinked,
                                isOrigin
                              )}
                              data-syl-index={syl.index}
                              data-rb-color={rbIdx}
                              {...bindHoverTarget(syl.index, syl.index, 'phonetic', tokKey)}
                              onClick={(e) => handleTokenAudition(e, dispIast)}
                              title={`${dispIast} · ${syl.weight === 'guru' ? '重2拍' : '轻1拍'}`}
                            >
                              {showCallout && renderCalloutBadge()}
                              <PhoneticText text={dispModern} />
                            </span>
                          </React.Fragment>
                        );
                      })}
                      {unit.hyphenAfter && <span className="theater-k-hyphen">-</span>}
                    </React.Fragment>
                  );
                }
                if (unit.fallbackModernTokens && unit.fallbackModernTokens.length > 0) {
                  return (
                    <React.Fragment key={`${unit.id}-pph-fb`}>
                      {unit.fallbackModernTokens.map((tok, tIdx) => {
                        if (tok.kind === 'separator') {
                          return <span key={`${unit.id}-pph-sep-${tIdx}`}>{tok.text}</span>;
                        }
                        const rbIdx = resolveRainbowColorIndex(tok.firstSylIndex);
                        const isSpoken =
                          hasLiveSpotlight &&
                          activeSylIndex !== null &&
                          activeSylIndex >= tok.firstSylIndex &&
                          activeSylIndex <= tok.lastSylIndex;
                        const isPast =
                          hasLiveSpotlight &&
                          activeSylIndex !== null &&
                          tok.lastSylIndex < activeSylIndex;
                        const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
                        const tokKey = `${unit.id}-pph-tok-${tIdx}`;
                        const isOrigin = isHoverOrigin(tokKey);
                        const showCallout =
                          Boolean(callout) &&
                          (hoveredDirectTokenKey !== null
                            ? hoveredDirectTokenKey === tokKey
                            : firstCalloutPhoneticFallbackTarget?.unitIdx === unitIdx &&
                              firstCalloutPhoneticFallbackTarget?.tokenIdx === tIdx);
                        return (
                          <span
                            key={tokKey}
                            role={hasLiveSpotlight ? 'button' : undefined}
                            tabIndex={hasLiveSpotlight ? -1 : undefined}
                            className={buildTokenClass(
                              'phonetic',
                              rbIdx,
                              isSpoken,
                              isPast,
                              isLinked,
                              isOrigin
                            )}
                            data-syl-index={tok.firstSylIndex}
                            data-rb-color={rbIdx}
                            {...bindHoverTarget(
                              tok.firstSylIndex,
                              tok.lastSylIndex,
                              'phonetic',
                              tokKey
                            )}
                            onClick={(e) => handleTokenAudition(e, tok.iastToSpeak)}
                            title={tok.iastToSpeak ? `点击试听：${tok.iastToSpeak}` : undefined}
                          >
                            {showCallout && renderCalloutBadge()}
                            <PhoneticText text={tok.text} />
                          </span>
                        );
                      })}
                    </React.Fragment>
                  );
                }
                return unit.plainPhonetic ? (
                  <PhoneticText key={`${unit.id}-pph-pl`} text={unit.plainPhonetic} />
                ) : null;
              })}
            </span>
          ))}
        </span>
      );
    }

    if (layerId === 'iast') {
      if (!display.iast.trim()) {
        return <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>;
      }
      if (!hasAlignedSyllables) {
        return <span className="theater-parallel-static-text">{display.iast}</span>;
      }
      return (
        <span
          className={`theater-parallel-flow is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}is-iast-flow`}
        >
          {parallelUnitGroups.map((group, gIdx) => (
            <span key={`${verse.id}-piast-g-${gIdx}`} className="theater-p-word-group">
              {group.map(({ unit }) => (
                <React.Fragment key={`${unit.id}-piast`}>
                  {unit.syllables.map((syl, sIdx) => {
                    const prevSyl = sIdx > 0 ? unit.syllables[sIdx - 1] : null;
                    const needsWordGap = Boolean(prevSyl && syl.wordIndex !== prevSyl.wordIndex);
                    const needsInlineHyphen = Boolean(prevSyl && syl.hyphenBefore);
                    const rbIdx = resolveRainbowColorIndex(syl.index);
                    const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
                    const isPast =
                      hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
                    const isLinked = isSylRangeHovered(syl.index, syl.index);
                    const tokKey = `${unit.id}-piast-${syl.index}`;
                    const isOrigin = isHoverOrigin(tokKey);
                    const showCallout =
                      Boolean(callout) &&
                      (hoveredDirectTokenKey !== null
                        ? hoveredDirectTokenKey === tokKey
                        : calloutAnchorLayer === 'iast' && calloutSylIndex === syl.index);
                    const ak = akPhoneticMap?.get(syl.index);
                    const dispIast = ak?.iast || syl.iast;
                    return (
                      <React.Fragment key={tokKey}>
                        {needsWordGap && (
                          <span className="theater-k-wordgap" aria-hidden="true">
                            {' '}
                          </span>
                        )}
                        {needsInlineHyphen && <span className="theater-k-hyphen">-</span>}
                        <span
                          role={hasLiveSpotlight ? 'button' : undefined}
                          tabIndex={hasLiveSpotlight ? -1 : undefined}
                          className={buildTokenClass(
                            'iast',
                            rbIdx,
                            isSpoken,
                            isPast,
                            isLinked,
                            isOrigin
                          )}
                          data-syl-index={syl.index}
                          data-rb-color={rbIdx}
                          {...bindHoverTarget(syl.index, syl.index, 'iast', tokKey)}
                          onClick={(e) => handleTokenAudition(e, dispIast)}
                          title={`${dispIast} · ${syl.weight === 'guru' ? 'Guru 2拍' : 'Laghu 1拍'}`}
                        >
                          {showCallout && renderCalloutBadge()}
                          {dispIast}
                        </span>
                      </React.Fragment>
                    );
                  })}
                  {unit.hyphenAfter && <span className="theater-k-hyphen">-</span>}
                </React.Fragment>
              ))}
            </span>
          ))}
        </span>
      );
    }

    if (layerId === 'classical') {
      if (!display.classicalZh.trim()) {
        return <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>;
      }
      const hasAlignedClassical =
        hasAlignedSyllables &&
        plan.units.some((u) => u.classicalTokens && u.classicalTokens.length > 0);
      if (!hasAlignedClassical) {
        if (isChantingFollow) {
          if (hanClassicalTokens) {
            return renderChantingHanTokens(hanClassicalTokens, `${verse.id}-pchan`);
          }
          return (
            <span className="theater-parallel-static-text">
              {renderChantingPlainChars(display.classicalZh, 'classical')}
            </span>
          );
        }
        if (hanClassicalTokens) {
          return renderPureHanTokens(hanClassicalTokens, `${verse.id}-phan`);
        }
        return <span className="theater-parallel-static-text">{display.classicalZh}</span>;
      }
      return (
        <span
          className={`theater-parallel-flow is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}is-han`}
        >
          {plan.units.map((unit, unitIdx) => (
            <React.Fragment key={`${unit.id}-pcl`}>
              {(unit.classicalTokens || []).map((tok, tIdx) => {
                if (tok.kind === 'separator') {
                  return <span key={`${unit.id}-pcl-sep-${tIdx}`}>{tok.text}</span>;
                }
                const rbIdx = resolveRainbowColorIndex(tok.firstSylIndex);
                const isSpoken =
                  hasLiveSpotlight &&
                  activeSylIndex !== null &&
                  activeSylIndex >= tok.firstSylIndex &&
                  activeSylIndex <= tok.lastSylIndex;
                const isPast =
                  hasLiveSpotlight && activeSylIndex !== null && tok.lastSylIndex < activeSylIndex;
                const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
                const tokKey = `${unit.id}-pcl-tok-${tIdx}`;
                const isOrigin = isHoverOrigin(tokKey);
                const showCallout =
                  Boolean(callout) &&
                  (hoveredDirectTokenKey !== null
                    ? hoveredDirectTokenKey === tokKey
                    : firstCalloutClassicalTarget?.unitIdx === unitIdx &&
                      firstCalloutClassicalTarget?.tokenIdx === tIdx);
                return (
                  <span
                    key={tokKey}
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass(
                      'classical',
                      rbIdx,
                      isSpoken,
                      isPast,
                      isLinked,
                      isOrigin
                    )}
                    data-syl-index={tok.firstSylIndex}
                    data-rb-color={rbIdx}
                    {...bindHoverTarget(tok.firstSylIndex, tok.lastSylIndex, 'classical', tokKey)}
                    onClick={(e) => handleTokenAudition(e, tok.iastToSpeak)}
                    title={tok.iastToSpeak ? `点击试听：${tok.iastToSpeak}` : undefined}
                  >
                    {showCallout && renderCalloutBadge()}
                    {tok.text}
                  </span>
                );
              })}
            </React.Fragment>
          ))}
        </span>
      );
    }

    if (layerId === 'devanagari') {
      if (!display.devanagari.trim()) {
        return <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>;
      }
      if (!hasAlignedSyllables) {
        return <span className="theater-parallel-static-text">{display.devanagari}</span>;
      }
      return (
        <span
          className={`theater-parallel-flow is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}is-devanagari-flow`}
        >
          {parallelUnitGroups.map((group, gIdx) => (
            <span key={`${verse.id}-pdev-g-${gIdx}`} className="theater-k-devanagari-word">
              {group.map(({ unit, unitIdx }) => {
                const showTrailingDanda = unit.dandaAfter && unitIdx < plan.units.length - 1;
                const hasDevaAksharas = Boolean(
                  unit.devanagariAksharaTokens && unit.devanagariAksharaTokens.length > 0
                );
                if (hasDevaAksharas) {
                  return (
                    <React.Fragment key={`${unit.id}-pdev-ak`}>
                      {unit.dandaBefore && (
                        <span className="theater-karaoke-danda">
                          {unit.dandaBefore === '||' ? '॥' : '।'}
                        </span>
                      )}
                      {unit.devanagariAksharaTokens!.map((tok, tIdx) => {
                        const rbIdx = resolveRainbowColorIndex(tok.sylIndex);
                        const isSpoken =
                          hasLiveSpotlight &&
                          activeSylIndex !== null &&
                          activeSylIndex >= tok.sylIndex &&
                          activeSylIndex <= tok.lastSylIndex;
                        const isPast =
                          hasLiveSpotlight &&
                          activeSylIndex !== null &&
                          tok.lastSylIndex < activeSylIndex;
                        const isLinked = isSylRangeHovered(tok.sylIndex, tok.lastSylIndex);
                        const tokKey = `${unit.id}-pdev-${tok.sylIndex}-${tIdx}`;
                        const isOrigin = isHoverOrigin(tokKey);
                        const showCallout =
                          Boolean(callout) &&
                          (hoveredDirectTokenKey !== null
                            ? hoveredDirectTokenKey === tokKey
                            : firstCalloutDevanagariTarget?.unitIdx === unitIdx &&
                              firstCalloutDevanagariTarget?.tokenIdx === tIdx);
                        const akIast = tok.aksharaIast || tok.iast;
                        return (
                          <React.Fragment key={tokKey}>
                            {tIdx > 0 && tok.needsWordGap && (
                              <span className="theater-k-wordgap" aria-hidden="true">
                                {' '}
                              </span>
                            )}
                            <span
                              role={hasLiveSpotlight ? 'button' : undefined}
                              tabIndex={hasLiveSpotlight ? -1 : undefined}
                              className={buildTokenClass(
                                'devanagari',
                                rbIdx,
                                isSpoken,
                                isPast,
                                isLinked,
                                isOrigin
                              )}
                              data-syl-index={tok.sylIndex}
                              data-rb-color={rbIdx}
                              {...bindHoverTarget(
                                tok.sylIndex,
                                tok.lastSylIndex,
                                'devanagari',
                                tokKey
                              )}
                              onClick={(e) => handleTokenAudition(e, akIast)}
                              title={akIast ? `点击试听：${akIast}` : undefined}
                            >
                              {showCallout && renderCalloutBadge()}
                              {tok.devanagari}
                            </span>
                          </React.Fragment>
                        );
                      })}
                      {showTrailingDanda && (
                        <span className="theater-karaoke-danda">
                          {unit.dandaAfter === '||' ? '॥' : '।'}
                        </span>
                      )}
                    </React.Fragment>
                  );
                }

                const unitHasSyls = unit.syllables.length > 0;
                const unitRbIdx = resolveRainbowColorIndex(unit.firstSylIndex);
                const isUnitSpoken =
                  hasLiveSpotlight &&
                  unitHasSyls &&
                  activeSylIndex !== null &&
                  activeSylIndex >= unit.firstSylIndex &&
                  activeSylIndex <= unit.lastSylIndex;
                const isUnitPast =
                  hasLiveSpotlight &&
                  unitHasSyls &&
                  activeSylIndex !== null &&
                  unit.lastSylIndex < activeSylIndex;
                const unitLinked = isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex);
                const unitTokKey = `${unit.id}-pdev-unit`;
                const unitOrigin = isHoverOrigin(unitTokKey);
                const showUnitCallout =
                  Boolean(callout) &&
                  (hoveredDirectTokenKey !== null
                    ? hoveredDirectTokenKey === unitTokKey
                    : firstCalloutDevanagariTarget?.unitIdx === unitIdx);
                return (
                  <span
                    key={unitTokKey}
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass(
                      'devanagari',
                      unitRbIdx,
                      isUnitSpoken,
                      isUnitPast,
                      unitLinked,
                      unitOrigin
                    )}
                    data-syl-index={unit.firstSylIndex}
                    data-rb-color={unitRbIdx}
                    {...bindHoverTarget(
                      unit.firstSylIndex,
                      unit.lastSylIndex,
                      'devanagari',
                      unitTokKey
                    )}
                    onClick={(e) => handleTokenAudition(e, unit.iastJoined)}
                    title={unit.iastJoined ? `点击试听：${unit.iastJoined}` : undefined}
                  >
                    {showUnitCallout && renderCalloutBadge()}
                    {unit.devanagari}
                  </span>
                );
              })}
            </span>
          ))}
        </span>
      );
    }

    if (!display.meaningZh.trim()) {
      return <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>;
    }
    if (plan.meaningTokens.length > 0) {
      return (
        <span className="theater-parallel-static-text is-meaning-prose is-meaning-aligned">
          {renderAlignedMeaningTokens(`${verse.id}-pmean`)}
        </span>
      );
    }
    return (
      <span className="theater-parallel-static-text is-meaning-prose">{display.meaningZh}</span>
    );
  };

  const expandedParallelColsCount = useMemo(
    () => resolvedParallelColumns.filter((c) => c.isExpanded).length,
    [resolvedParallelColumns]
  );

  // Strict Single-Line Guarantee: every aligned script column renders on ONE horizontal line
  // with zero wrapping and zero clipping across 1..6 columns, drawer open/closed, and font load.
  const isPureHanStackedCandidate =
    !hasAlignedSyllables &&
    Boolean(hanClassicalTokens && hanClassicalTokens.length > 0) &&
    stackLayers.length === 1 &&
    stackLayers[0] === 'classical';
  const isPureTibetanStackedCandidate = hasTibetanSyllables;

  useIsomorphicLayoutEffect(() => {
    if (!isSingleLinePhrase && !isPureHanStackedCandidate && !isPureTibetanStackedCandidate) return;
    let rafId = 0;
    let disposed = false;

    const fitParallelCells = () => {
      if (disposed) return;
      const grid = parallelGridRef.current;
      if (!grid) return;
      const cells = grid.querySelectorAll<HTMLElement>(
        '.theater-parallel-focal-cell:not(.is-layer-meaning)'
      );
      cells.forEach((cell) => {
        cell.style.fontSize = '';
      });
      cells.forEach((cell) => {
        const inner = cell.firstElementChild as HTMLElement | null;
        if (!inner) return;
        const avail = cell.clientWidth - 10;
        if (avail <= 36) return;
        const needed = inner.scrollWidth;
        if (needed > avail + 1) {
          const basePx = parseFloat(window.getComputedStyle(cell).fontSize);
          if (Number.isFinite(basePx) && basePx > 0) {
            const ratio = Math.max(0.46, (avail / needed) * 0.965);
            cell.style.fontSize = `${(basePx * ratio).toFixed(2)}px`;
          }
        }
      });
    };

    const fitStackedFlow = () => {
      if (disposed) return;
      const flow = stackedFlowRef.current;
      const host = flow?.parentElement;
      if (!flow || !host) return;
      flow.style.removeProperty('--th-stacked-fit');
      if (flow.classList.contains('is-multiwrap-line')) return;
      const avail = host.clientWidth - 12;
      if (avail <= 48) return;
      const firstChild = flow.firstElementChild as HTMLElement | null;
      const childWidth = firstChild
        ? Math.max(firstChild.scrollWidth, firstChild.getBoundingClientRect().width)
        : 0;
      const needed = Math.max(flow.scrollWidth, childWidth);
      if (needed > avail + 1) {
        const minScale =
          flow.classList.contains('is-han-unified-flow') ||
          flow.classList.contains('is-tibetan-unified-flow')
            ? 0.34
            : 0.58;
        const ratio = Math.max(minScale, (avail / needed) * 0.96);
        flow.style.setProperty('--th-stacked-fit', ratio.toFixed(3));
      }
    };

    const runFit = () => {
      if (layoutMode === 'parallel') {
        fitParallelCells();
      } else {
        fitStackedFlow();
      }
    };

    runFit();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      const targetEl = layoutMode === 'parallel' ? parallelGridRef.current : stackedFlowRef.current?.parentElement;
      if (targetEl) {
        ro = new ResizeObserver(() => {
          if (rafId) window.cancelAnimationFrame(rafId);
          rafId = window.requestAnimationFrame(runFit);
        });
        ro.observe(targetEl);
      }
    }

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!disposed) runFit();
      });
    }

    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [
    isSingleLinePhrase,
    isPureHanStackedCandidate,
    isPureTibetanStackedCandidate,
    layoutMode,
    verse.id,
    segment?.key,
    expandedParallelColsCount,
    plan.activeAllLayers.join(','),
    hanRubyMode,
    hanUnihanReady,
    isChantingFollow,
    showIastRubyOnSiddham,
    unifiedModel.atoms.length,
    unifiedModel.hierarchy.bottomLayers.join(','),
    unifiedModel.hierarchy.meaningBelow,
    tibetanSyllables?.length,
    layers.showIast,
    layers.showModernPhoneticZh,
    layers.showTibetan,
    layers.showSiddham,
    layers.showDevanagari,
    (layerOrder ?? []).join(','),
  ]);

  const hasRainbowVisual = hasAlignedSyllables || Boolean(hanClassicalTokens) || hasTibetanSyllables;
  const hasKaraokeVisual = hasLiveSpotlight || hasHanKaraokeSpotlight;

  if (layoutMode === 'parallel') {
    const expandedCols = resolvedParallelColumns.filter((c) => c.isExpanded);
    const parallelSylCount =
      plan.enrichedSyllables.length || Array.from((display.classicalZh || '').trim()).length;
    const isLongVerse = !isSingleLinePhrase && parallelSylCount >= 24;
    return (
      <div
        className={`theater-verse-focal is-parallel-focal ${isSingleLinePhrase ? 'is-single-line-phrase' : ''} ${hasRainbowVisual ? 'is-rainbow-correspondence' : ''} ${hasKaraokeVisual ? 'is-live-karaoke' : ''} ${isChantingFollow ? 'is-chanting-follow' : ''} ${isLongVerse ? 'is-long-verse' : ''} is-cols-${Math.min(6, Math.max(1, expandedCols.length))}`}
        data-verse-id={verse.id}
        data-layout-mode="parallel"
        data-density={plan.density}
        data-active-layers={plan.activeAllLayers.join(',')}
        data-expanded-cols={expandedCols.length}
        data-siddham-iast-ruby={showIastRubyOnSiddham ? 'true' : undefined}
        data-rainbow-correspondence={hasRainbowVisual ? 'true' : 'false'}
        data-chanting-follow={isChantingFollow ? 'true' : undefined}
        data-chant-color={
          isChantingFollow ? (chantingProgress?.colorTheme ?? 'vermilion-indigo') : undefined
        }
        style={
          isChantingFollow
            ? ({ '--chant-fill': chantingFillPct } as React.CSSProperties)
            : undefined
        }
        data-single-line={isSingleLinePhrase ? 'true' : undefined}
        data-segment-idx={segment ? segment.segmentIdx : undefined}
        data-segment-count={segment ? segment.segmentCount : undefined}
        onPointerDown={handleFocalPointerDown}
        onPointerLeave={handleFocalPointerLeave}
      >
        <div className="theater-focal-parallel-body">
          {parallelAvailableSwitchCount > 0 && parallelActiveAvailableCount === 0 ? (
            <div className="theater-focal-all-off-hint">
              已关闭全部文字层 · 点击上方开关即可重新开启
            </div>
          ) : expandedCols.length === 0 || !anyAvailableLayerOn ? (
            <div className="theater-focal-all-off-hint">
              当前咒句暂无已开启文字层的内容 · 可开启上方其他文字层
            </div>
          ) : (
            <div
              ref={parallelGridRef}
              className="theater-parallel-focal-grid"
              style={
                fallbackParallelLayout
                  ? ({ '--th-parallel-cols': fallbackParallelLayout.gridTemplateColumns } as React.CSSProperties)
                  : undefined
              }
            >
              {expandedCols.map((col, idx) => {
                const isFirstExpanded = idx === 0;
                const hasLeftDivider = idx > 0;
                const layerRoleClass =
                  col.id === 'siddham'
                    ? `siddham-glyph theater-focal-siddham${showIastRubyOnSiddham ? ' has-iast-ruby' : ''}`
                    : col.id === 'tibetan'
                      ? 'tibetan-glyph theater-focal-tibetan'
                      : col.id === 'phonetic'
                        ? 'theater-focal-phonetic'
                        : col.id === 'iast'
                          ? 'theater-focal-iast'
                          : col.id === 'classical'
                            ? 'theater-focal-classical'
                            : col.id === 'devanagari'
                              ? 'theater-focal-devanagari'
                              : 'theater-focal-meaning';
                return (
                  <div
                    key={col.id}
                    className={`theater-parallel-focal-cell is-layer-${col.id} is-on is-expanded ${isFirstExpanded ? 'is-first-expanded' : ''} ${hasLeftDivider ? 'has-left-divider' : ''} ${layerRoleClass}`}
                    data-layer={col.id}
                    data-col-expanded="true"
                    data-siddham-iast-ruby={col.id === 'siddham' && showIastRubyOnSiddham ? 'true' : undefined}
                    data-siddham-upper-tier={col.id === 'siddham' ? siddhamUpperTierAttr : undefined}
                  >
                    {renderParallelLayerContent(col.id)}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  const unifiedHierarchy = unifiedModel.hierarchy;
  const useUnifiedAtoms =
    unifiedModel.hasSyllableAlignment &&
    unifiedHierarchy.primaryLayer !== null &&
    !unifiedHierarchy.meaningAsPrimary;
  const unifiedMultiWrap = useUnifiedAtoms && unifiedModel.atoms.length > 9;
  const nonIastStackLayers = unifiedHierarchy.meaningOnHover
    ? stackLayers.filter((l) => l !== 'meaning')
    : stackLayers;
  const unifiedLineBottomLayers = (() => {
    if (unifiedHierarchy.bottomLayers.length === 0) return [];
    const present = unifiedHierarchy.bottomLayers.filter((subLayer) =>
      unifiedModel.atoms.some((a) => Boolean((a.textByLayer[subLayer] || '').trim()))
    );
    return present.length > 0 ? present : [unifiedHierarchy.bottomLayers[0]];
  })();

  const renderUnifiedAtom = (atom: UnifiedGlyphAtom, aIdx: number, suppressWordGap = false) => {
    const primaryLayer = unifiedHierarchy.primaryLayer as TheaterAlignedLayerId;
    const topIsIast = unifiedHierarchy.topLayer === 'iast';
    const rbIdx = resolveRainbowColorIndex(atom.firstSylIndex);
    const isSpoken =
      hasLiveSpotlight &&
      activeSylIndex !== null &&
      activeSylIndex >= atom.firstSylIndex &&
      activeSylIndex <= atom.lastSylIndex;
    const isPast =
      hasLiveSpotlight && activeSylIndex !== null && atom.lastSylIndex < activeSylIndex;
    const isLinked = isSylRangeHovered(atom.firstSylIndex, atom.lastSylIndex);
    const isMeaningWordLinked = Boolean(
      unifiedHierarchy.meaningBelow &&
        hoveredMeaningInfo?.range &&
        atom.firstSylIndex <= hoveredMeaningInfo.range.lastSylIndex &&
        atom.lastSylIndex >= hoveredMeaningInfo.range.firstSylIndex
    );
    const mainTokKey = `${atom.key}-main-${primaryLayer}`;
    const isMainOrigin = isHoverOrigin(mainTokKey);
    const isColActive = isSpoken || isLinked || isMeaningWordLinked;
    const showAtomCallout = Boolean(callout) && firstCalloutUnifiedAtomIdx === aIdx;
    const chantAtomState = isChantingFollow
      ? isSpoken
        ? 'current'
        : isPast || chantingAllDoneFlash
          ? 'done'
          : 'pending'
      : undefined;
    const showTrailingDanda = Boolean(atom.dandaAfter && aIdx < unifiedModel.atoms.length - 1);
    const primaryText = atom.textByLayer[primaryLayer] || '';
    const topIastText = topIsIast ? atom.textByLayer.iast || atom.iastToSpeak : '';

    const colClass = [
      'theater-il-col',
      isColActive ? 'is-col-active' : '',
      'is-unified-atom',
      !suppressWordGap && atom.needsWordGapBefore ? 'has-word-gap-before' : '',
      atom.hyphenBefore ? 'is-tight-before' : '',
      atom.hyphenAfter ? 'is-tight-after' : '',
      isMeaningWordLinked && !isLinked ? 'is-meaning-word-linked' : '',
      chantAtomState ? `is-chant-atom-${chantAtomState}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        key={atom.key}
        className={colClass}
        data-unit-layers={stackLayers.join(',')}
        data-unified-atom-idx={aIdx}
        data-syl-index={atom.firstSylIndex}
        data-chant-atom-state={chantAtomState}
      >
        {/* Top + Main Primary Glyph (Siddhaṃ/Tibetan/Han largest in center, optional IAST small ruby above) */}
        <div
          className={[
            'theater-il-cell',
            'is-unified-main',
            `is-${primaryLayer}`,
            primaryLayer === 'siddham'
              ? 'siddham-glyph theater-focal-siddham'
              : primaryLayer === 'tibetan'
                ? 'tibetan-glyph theater-focal-tibetan'
                : `theater-focal-${primaryLayer}`,
            primaryLayer === 'siddham' && topIsIast ? 'has-iast-ruby' : '',
            primaryLayer !== 'siddham' && topIsIast ? 'has-top-iast' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          data-layer={primaryLayer}
          data-siddham-iast-ruby={primaryLayer === 'siddham' && topIsIast ? 'true' : undefined}
          data-siddham-upper-tier={primaryLayer === 'siddham' ? siddhamUpperTierAttr : undefined}
        >
          {primaryLayer !== 'siddham' && topIsIast && topIastText && (
            <span
              className={`${buildTokenClass('iast', rbIdx, isSpoken, isPast, isLinked, isHoverOrigin(`${atom.key}-top-iast`))} unified-top-iast`}
              data-layer="iast"
              data-syl-index={atom.firstSylIndex}
              data-rb-color={rbIdx}
              {...bindHoverTarget(
                atom.firstSylIndex,
                atom.lastSylIndex,
                'iast',
                `${atom.key}-top-iast`
              )}
              onClick={(e) => handleTokenAudition(e, atom.iastToSpeak)}
            >
              {topIastText}
            </span>
          )}
          <span
            className={`theater-il-cell-inner is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}${primaryLayer === 'siddham' ? 'is-siddham-flow ' : ''}${primaryLayer === 'siddham' && topIsIast ? 'has-iast-ruby' : ''}`}
          >
            {atom.dandaBefore && (primaryLayer === 'siddham' || primaryLayer === 'devanagari') && (
              <span className="theater-karaoke-danda">
                {primaryLayer === 'siddham'
                  ? atom.dandaBefore === '||'
                    ? '𑗃'
                    : '𑗂'
                  : atom.dandaBefore === '||'
                    ? '॥'
                    : '।'}
              </span>
            )}
            {(() => {
              const mainTokenEl = (
                <span
                  role={hasLiveSpotlight ? 'button' : undefined}
                  tabIndex={hasLiveSpotlight ? -1 : undefined}
                  className={buildTokenClass(
                    primaryLayer,
                    rbIdx,
                    isSpoken,
                    isPast,
                    isLinked,
                    isMainOrigin
                  )}
                  data-syl-index={atom.firstSylIndex}
                  data-rb-color={rbIdx}
                  {...bindHoverTarget(atom.firstSylIndex, atom.lastSylIndex, primaryLayer, mainTokKey)}
                  onClick={(e) => handleTokenAudition(e, atom.iastToSpeak)}
                  title={
                    unifiedHierarchy.meaningOnHover && atom.meaningGloss
                      ? `${atom.meaningWordIast || atom.iastToSpeak}：${atom.meaningGloss}`
                      : atom.iastToSpeak
                        ? `点击试听：${atom.iastToSpeak}`
                        : undefined
                  }
                >
                  {showAtomCallout && renderCalloutBadge()}
                  {primaryLayer === 'siddham' ? (
                    primaryText ? (
                      atom.lastSylIndex > atom.firstSylIndex ? (
                        <SiddhamStringRuby
                          text={primaryText}
                          enabled={topIsIast}
                          upperTier={siddhamUpperTier}
                        />
                      ) : (
                        <SiddhamAksharaRuby
                          glyph={primaryText}
                          fallbackIast={topIastText || atom.iastToSpeak}
                          enabled={topIsIast}
                        />
                      )
                    ) : (
                      '\u00A0'
                    )
                  ) : primaryLayer === 'phonetic' ? (
                    primaryText ? (
                      <PhoneticText text={primaryText} />
                    ) : (
                      '\u00A0'
                    )
                  ) : (
                    primaryText || '\u00A0'
                  )}
                </span>
              );
              return primaryLayer === 'siddham' ? (
                <span className="theater-k-siddham-word">{mainTokenEl}</span>
              ) : (
                mainTokenEl
              );
            })()}
            {showTrailingDanda && (primaryLayer === 'siddham' || primaryLayer === 'devanagari') && (
              <span className="theater-karaoke-danda">
                {primaryLayer === 'siddham'
                  ? atom.dandaAfter === '||'
                    ? '𑗃'
                    : '𑗂'
                  : atom.dandaAfter === '||'
                    ? '॥'
                    : '।'}
              </span>
            )}
          </span>
        </div>

        {/* Vertical Stacked Bottom Sub-Annotations matching 全卷 (拼读 -> 古汉 -> 天城) */}
        {unifiedLineBottomLayers.length > 0 && (
          <div
            className={`theater-unified-sub-row is-vertical-stack is-sub-count-${unifiedLineBottomLayers.length}`}
            data-unified-sub-row="true"
            data-unified-sub-stack="vertical"
          >
            {unifiedLineBottomLayers.map((subLayer) => {
              const subText = atom.textByLayer[subLayer] || '';
              const subTokKey = `${atom.key}-sub-${subLayer}`;
              const isSubOrigin = isHoverOrigin(subTokKey);
              return (
                <div
                  key={subLayer}
                  className={`theater-il-cell is-unified-sub is-${subLayer} theater-focal-${subLayer}${subLayer === 'tibetan' ? ' tibetan-glyph' : subLayer === 'siddham' ? ' siddham-glyph' : ''}`}
                  data-layer={subLayer}
                >
                  <span className="theater-il-cell-inner">
                    <span
                      role={hasLiveSpotlight ? 'button' : undefined}
                      tabIndex={hasLiveSpotlight ? -1 : undefined}
                      className={buildTokenClass(
                        subLayer,
                        rbIdx,
                        isSpoken,
                        isPast,
                        isLinked,
                        isSubOrigin
                      )}
                      data-syl-index={atom.firstSylIndex}
                      data-rb-color={rbIdx}
                      {...bindHoverTarget(atom.firstSylIndex, atom.lastSylIndex, subLayer, subTokKey)}
                      onClick={(e) => handleTokenAudition(e, atom.iastToSpeak)}
                      title={
                        unifiedHierarchy.meaningOnHover && atom.meaningGloss
                          ? `${atom.meaningWordIast || atom.iastToSpeak}：${atom.meaningGloss}`
                          : atom.iastToSpeak
                            ? `点击试听：${atom.iastToSpeak}`
                            : undefined
                      }
                    >
                      {subText ? (
                        subLayer === 'phonetic' ? (
                          <PhoneticText text={subText} />
                        ) : (
                          subText
                        )
                      ) : (
                        '\u00A0'
                      )}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const useUnifiedTibetan = !useUnifiedAtoms && hasTibetanSyllables;
  const useUnifiedHan =
    !useUnifiedAtoms &&
    !useUnifiedTibetan &&
    !unifiedHierarchy.meaningAsPrimary &&
    Boolean(hanClassicalTokens && hanClassicalTokens.length > 0) &&
    nonIastStackLayers.length === 1 &&
    nonIastStackLayers[0] === 'classical';
  const isUnifiedVisualStage = useUnifiedAtoms || useUnifiedHan || useUnifiedTibetan;

  const unifiedMeaningGrouping =
    useUnifiedAtoms && unifiedHierarchy.meaningBelow
      ? groupUnifiedAtomsByWordMeaning(unifiedModel.atoms, unifiedModel.fallbackLineMeaning)
      : null;
  const hasUnifiedWordMeaningGroups = Boolean(
    unifiedMeaningGrouping && unifiedMeaningGrouping.groups.length > 0
  );

  const activeTibLayers: TheaterScriptLayerId[] = [];
  if (useUnifiedTibetan) {
    if (layers.showTibetan) activeTibLayers.push('tibetan');
    if (layers.showSiddham) activeTibLayers.push('siddham');
    if (layers.showIast) activeTibLayers.push('iast');
    if (layers.showModernPhoneticZh) activeTibLayers.push('phonetic');
    if (layers.showDevanagari) activeTibLayers.push('devanagari');
  }
  const tibHierarchy = resolveUnifiedLayerHierarchy(activeTibLayers, false, layerOrder);
  const tibPrimaryLayer = tibHierarchy.primaryLayer;

  const renderUnifiedTibetanFlow = () => {
    if (!tibetanSyllables || tibetanSyllables.length === 0) return null;
    const showTopRuby = tibHierarchy.topLayer === 'iast';
    const bottomLayers = tibHierarchy.bottomLayers;
    const activeCount =
      (tibPrimaryLayer ? 1 : 0) + (showTopRuby ? 1 : 0) + bottomLayers.length;

    const getTibLayerText = (syl: TibetanSyllableAnalysis, layerId: TheaterScriptLayerId) => {
      if (layerId === 'tibetan') return `${syl.leadingMark}${syl.tibetan}${syl.trailingMark}`;
      if (layerId === 'siddham') return iastToSiddham(syl.ttsIast);
      if (layerId === 'iast') return syl.phoneticLatin;
      if (layerId === 'phonetic') return syl.phoneticZh;
      if (layerId === 'devanagari') return syl.wylie;
      return '';
    };

    const getTibLayerTitle = (syl: TibetanSyllableAnalysis, layerId: TheaterScriptLayerId) => {
      if (layerId === 'tibetan') return `${syl.phoneticLatin} · EWTS ${syl.wylie} · /${syl.ipa}/ · 点击试听`;
      if (layerId === 'siddham') return `悉昙转写 · ${syl.ttsIast} · 点击试听`;
      if (layerId === 'iast') return `${syl.phoneticLatin} · EWTS ${syl.wylie} · 点击试听`;
      if (layerId === 'phonetic') return `${syl.phoneticZh} (${syl.phoneticLatin}) · 点击试听`;
      if (layerId === 'devanagari') return `EWTS ${syl.wylie} · 点击试听`;
      return '';
    };

    return (
      <div
        ref={stackedFlowRef}
        className={`theater-interlinear-flow is-unified-glyph-flow is-tibetan-unified-flow is-stack-${Math.min(5, Math.max(1, activeCount))} is-unified-subs-${bottomLayers.length}`}
        data-tibetan-unified="true"
        data-unified-primary={tibPrimaryLayer ?? undefined}
        data-stack-depth={activeCount}
      >
        {tibetanSyllables.map((syl, aIdx) => {
          const rbIdx = resolveRainbowColorIndex(syl.index);
          const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
          const isPast =
            hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
          const isLinked = isSylRangeHovered(syl.index, syl.index);
          const mainTokKey = `${verse.id}-utib-main-${tibPrimaryLayer ?? 'none'}-${syl.index}`;
          const topTokKey = `${verse.id}-utib-top-${syl.index}`;
          const isMainOrigin = isHoverOrigin(mainTokKey);
          const isTopOrigin = isHoverOrigin(topTokKey);
          const showCallout =
            !isChantingFollow &&
            (hoveredDirectTokenKey !== null
              ? hoveredDirectTokenKey.startsWith(`${verse.id}-utib-`) &&
                hoveredDirectTokenKey.endsWith(`-${syl.index}`)
              : hasHoverSpotlight
                ? effectiveHoverRange?.firstSylIndex === syl.index
                : activeSylIndex === syl.index);
          const isAfterShad =
            aIdx > 0 && /།/.test(tibetanSyllables[aIdx - 1].trailingMark || '');

          return (
            <div
              key={`${verse.id}-utib-atom-${syl.index}`}
              className={`theater-unified-atom is-tibetan-atom ${isAfterShad ? 'has-word-gap-before' : ''} ${isSpoken ? 'is-atom-active' : ''} ${isLinked ? 'is-atom-hovered' : ''}`}
              data-syl-index={syl.index}
              data-rb-color={rbIdx}
            >
              {showTopRuby && (
                <div className="theater-il-cell is-unified-top is-iast is-tibetan-ruby" data-layer="iast">
                  <span className="theater-il-cell-inner">
                    <span
                      role={hasLiveSpotlight ? 'button' : undefined}
                      tabIndex={hasLiveSpotlight ? -1 : undefined}
                      className={`unified-top-iast is-tibetan-ruby-tok ${buildTokenClass('iast', rbIdx, isSpoken, isPast, isLinked, isTopOrigin)}`}
                      data-syl-index={syl.index}
                      data-rb-color={rbIdx}
                      {...bindHoverTarget(syl.index, syl.index, 'iast', topTokKey)}
                      onClick={(e) => handleTokenAudition(e, syl.ttsIast)}
                      title={getTibLayerTitle(syl, 'iast')}
                    >
                      {!tibPrimaryLayer && showCallout && renderTibetanCalloutBadge(syl)}
                      {syl.phoneticLatin}
                    </span>
                  </span>
                </div>
              )}
              {tibPrimaryLayer && (
                <div
                  className={`theater-il-cell is-unified-main is-${tibPrimaryLayer}${tibPrimaryLayer === 'tibetan' ? ' tibetan-glyph' : tibPrimaryLayer === 'siddham' ? ' siddham-glyph theater-focal-siddham' : ''}`}
                  data-layer={tibPrimaryLayer}
                >
                  <span className="theater-il-cell-inner">
                    <span
                      role={hasLiveSpotlight ? 'button' : undefined}
                      tabIndex={hasLiveSpotlight ? -1 : undefined}
                      className={buildTokenClass(
                        tibPrimaryLayer,
                        rbIdx,
                        isSpoken,
                        isPast,
                        isLinked,
                        isMainOrigin
                      )}
                      data-syl-index={syl.index}
                      data-rb-color={rbIdx}
                      {...bindHoverTarget(syl.index, syl.index, tibPrimaryLayer, mainTokKey)}
                      onClick={(e) => handleTokenAudition(e, syl.ttsIast)}
                      title={getTibLayerTitle(syl, tibPrimaryLayer)}
                    >
                      {showCallout && renderTibetanCalloutBadge(syl)}
                      {getTibLayerText(syl, tibPrimaryLayer)}
                    </span>
                  </span>
                </div>
              )}
              {bottomLayers.length > 0 && (
                <div
                  className={`theater-unified-sub-row is-vertical-stack is-sub-count-${bottomLayers.length}`}
                  data-unified-sub-row="true"
                  data-unified-sub-stack="vertical"
                >
                  {bottomLayers.map((subLayer, subIdx) => {
                    const subTokKey = `${verse.id}-utib-sub-${subLayer}-${syl.index}`;
                    const isSubOrigin = isHoverOrigin(subTokKey);
                    const subClass =
                      subLayer === 'devanagari'
                        ? 'is-wylie'
                        : `is-${subLayer}${subLayer === 'tibetan' ? ' tibetan-glyph' : subLayer === 'siddham' ? ' siddham-glyph' : ''}`;
                    return (
                      <div
                        key={subLayer}
                        className={`theater-il-cell is-unified-sub ${subClass}`}
                        data-layer={subLayer}
                      >
                        <span className="theater-il-cell-inner">
                          <span
                            role={hasLiveSpotlight ? 'button' : undefined}
                            tabIndex={hasLiveSpotlight ? -1 : undefined}
                            className={buildTokenClass(
                              subLayer,
                              rbIdx,
                              isSpoken,
                              isPast,
                              isLinked,
                              isSubOrigin
                            )}
                            data-syl-index={syl.index}
                            data-rb-color={rbIdx}
                            {...bindHoverTarget(syl.index, syl.index, subLayer, subTokKey)}
                            onClick={(e) => handleTokenAudition(e, syl.ttsIast)}
                            title={getTibLayerTitle(syl, subLayer)}
                          >
                            {!tibPrimaryLayer && !showTopRuby && subIdx === 0 && showCallout && renderTibetanCalloutBadge(syl)}
                            {getTibLayerText(syl, subLayer)}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div
      className={`theater-verse-focal ${isSingleLinePhrase ? 'is-single-line-phrase' : ''} ${hasRainbowVisual ? 'is-rainbow-correspondence' : ''} ${hasKaraokeVisual ? 'is-live-karaoke' : ''} ${isChantingFollow ? 'is-chanting-follow' : ''} is-interlinear-focal ${isUnifiedVisualStage ? 'is-unified-stacked-focal' : ''} ${useUnifiedHan ? 'is-han-unified-focal' : ''} ${useUnifiedTibetan ? 'is-tibetan-unified-focal' : ''} ${unifiedHierarchy.meaningBelow ? 'has-inline-meaning-below' : ''} is-density-${plan.density}`}
      data-verse-id={verse.id}
      data-layout-mode="stacked"
      data-unified-mode={isUnifiedVisualStage ? 'true' : undefined}
      data-han-unified={useUnifiedHan ? 'true' : undefined}
      data-tibetan-unified={useUnifiedTibetan ? 'true' : undefined}
      data-unified-primary={
        useUnifiedTibetan
          ? (tibPrimaryLayer ?? 'tibetan')
          : useUnifiedHan
            ? 'classical'
            : (unifiedHierarchy.primaryLayer ?? undefined)
      }
      data-inline-meaning-below={unifiedHierarchy.meaningBelow ? 'true' : undefined}
      data-meaning-on-hover={unifiedHierarchy.meaningOnHover ? 'true' : undefined}
      data-density={plan.density}
      data-active-layers={plan.activeAllLayers.join(',')}
      data-interlinear-stack={stackLayers.join(',')}
      data-rainbow-correspondence={hasRainbowVisual ? 'true' : 'false'}
      data-chanting-follow={isChantingFollow ? 'true' : undefined}
      data-chant-color={
        isChantingFollow ? (chantingProgress?.colorTheme ?? 'vermilion-indigo') : undefined
      }
      style={
        isChantingFollow
          ? ({ '--chant-fill': chantingFillPct } as React.CSSProperties)
          : undefined
      }
      data-single-line={isSingleLinePhrase ? 'true' : undefined}
      data-segment-idx={segment ? segment.segmentIdx : undefined}
      data-segment-count={segment ? segment.segmentCount : undefined}
      onPointerDown={handleFocalPointerDown}
      onPointerLeave={handleFocalPointerLeave}
    >
      <div className="theater-focal-interlinear-body">
        {useUnifiedTibetan ? (
          renderUnifiedTibetanFlow()
        ) : useUnifiedAtoms ? (
          <>
            <div
              ref={stackedFlowRef}
              className={`theater-interlinear-flow is-unified-glyph-flow is-stack-${Math.min(6, stackLayers.length)} is-unified-subs-${unifiedHierarchy.bottomLayers.length} ${hasUnifiedWordMeaningGroups ? 'has-word-meaning-groups' : ''} ${unifiedMultiWrap ? 'is-multiwrap-line' : ''}`}
              data-stack-depth={stackLayers.length}
              data-unified-bottom={unifiedHierarchy.bottomLayers.join(',')}
            >
              {hasUnifiedWordMeaningGroups
                ? unifiedMeaningGrouping!.groups.map((grp) => {
                    const isGroupSpoken =
                      hasLiveSpotlight &&
                      activeSylIndex !== null &&
                      activeSylIndex >= grp.firstSylIndex &&
                      activeSylIndex <= grp.lastSylIndex;
                    const isGroupLinked = isSylRangeHovered(grp.firstSylIndex, grp.lastSylIndex);
                    const grpTokKey = `${verse.id}-${grp.key}-meaning`;
                    return (
                      <div
                        key={grp.key}
                        className={`theater-unified-word-group ${grp.needsWordGapBefore ? 'has-word-gap-before' : ''}`}
                      >
                        <div className="theater-unified-word-atoms">
                          {grp.atoms.map(({ atom, atomIdx }, localIdx) =>
                            renderUnifiedAtom(atom, atomIdx, localIdx === 0)
                          )}
                        </div>
                        {grp.meaningShort && (
                          <span
                            role={hasLiveSpotlight ? 'button' : undefined}
                            tabIndex={hasLiveSpotlight ? -1 : undefined}
                            className={`theater-unified-word-meaning ${isGroupSpoken ? 'is-spoken' : ''} ${isGroupLinked ? 'is-hover-sync' : ''}`}
                            data-layer="meaning"
                            data-inline-meaning="true"
                            title={grp.meaningFull || undefined}
                            {...bindHoverTarget(
                              grp.firstSylIndex,
                              grp.lastSylIndex,
                              'meaning',
                              grpTokKey
                            )}
                            onClick={(e) => handleTokenAudition(e, grp.wordIast)}
                          >
                            {grp.meaningShort}
                          </span>
                        )}
                      </div>
                    );
                  })
                : unifiedModel.atoms.map((atom, aIdx) => renderUnifiedAtom(atom, aIdx))}
            </div>
            {!hasUnifiedWordMeaningGroups && unifiedMeaningGrouping?.lineFallbackMeaning && (
              <div
                className="theater-unified-line-meaning"
                data-layer="meaning"
                data-inline-meaning="true"
              >
                {unifiedMeaningGrouping.lineFallbackMeaning}
              </div>
            )}
          </>
        ) : useUnifiedHan ? (
          <div
            ref={stackedFlowRef}
            className="theater-interlinear-flow is-unified-glyph-flow is-han-unified-flow is-stack-1"
            data-stack-depth={1}
            data-han-unified="true"
          >
            <div
              className="theater-il-cell is-unified-main is-classical is-han-unified-cell theater-focal-classical"
              data-layer="classical"
            >
              <span className="theater-il-cell-inner">
                {isChantingFollow
                  ? renderChantingHanTokens(hanClassicalTokens!, `${verse.id}-uchan`)
                  : renderPureHanTokens(hanClassicalTokens!, `${verse.id}-uhan`)}
              </span>
            </div>
          </div>
        ) : unifiedHierarchy.meaningAsPrimary && display.meaningZh ? (
          <div
            className="theater-focal-meaning is-verse-footnote is-primary-meaning"
            data-layer="meaning"
          >
            {plan.meaningTokens.length > 0
              ? renderAlignedMeaningTokens(`${verse.id}-smean`)
              : display.meaningZh}
          </div>
        ) : (
          nonIastStackLayers.length > 0 &&
          plan.units.length > 0 && (
            <div
              ref={stackedFlowRef}
              className={`theater-interlinear-flow is-stack-${Math.min(6, nonIastStackLayers.length)}`}
              data-stack-depth={nonIastStackLayers.length}
            >
              {plan.units.map((unit, uIdx) => {
                const isColActive =
                  unit.syllables.length > 0 &&
                  ((hasLiveSpotlight &&
                    activeSylIndex !== null &&
                    activeSylIndex >= unit.firstSylIndex &&
                    activeSylIndex <= unit.lastSylIndex) ||
                    isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex));
                const colClass = [
                  'theater-il-col',
                  isColActive ? 'is-col-active' : '',
                  unit.hyphenAfter || unit.splitCompoundAfter ? 'is-tight-after' : '',
                  unit.joinedWithPrev ? 'is-tight-before' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                return (
                  <div
                    key={unit.id}
                    className={colClass}
                    data-unit-layers={nonIastStackLayers.join(',')}
                  >
                    {nonIastStackLayers.map((layerId) => renderUnitCell(unit, uIdx, layerId))}
                  </div>
                );
              })}
            </div>
          )
        )}

        {/* Always-visible line meaning beneath non-unified script stage when showMeaningZh is ON */}
        {!useUnifiedAtoms && unifiedHierarchy.meaningBelow && display.meaningZh && (
          <div
            className="theater-unified-line-meaning"
            data-layer="meaning"
            data-inline-meaning="true"
          >
            {display.meaningZh}
          </div>
        )}

        {!anyAvailableLayerOn && (
          <div className="theater-focal-all-off-hint">
            已关闭全部文字层 · 点击「字层」开关即可重新开启
          </div>
        )}
      </div>
    </div>
  );
};

export const TheaterLiveFocalVerse = React.memo(TheaterLiveFocalVerseInner);
