import React, { useMemo, useState } from 'react';
import type { DharaniVerse } from '../../types/kosaTypes';
import type { SyllableAnalysis } from '../../core/sanskrit/prosody';
import type { TheaterVerseDisplay } from '../../core/theater/theaterFeed';
import {
  THEATER_SCRIPT_LAYER_DEFS,
  buildTheaterInterlinearPlan,
  buildTheaterParallelColumnsLayout,
  getTheaterRainbowColorIndex,
  resolveParallelWindowLayerPresence,
  type TheaterAlignedLayerId,
  type TheaterInterlinearUnit,
  type TheaterParallelColumnSpec,
  type TheaterScriptLayerDef,
  type TheaterScriptLayerId,
  type TheaterStageLayerFlags,
  type TheaterStageLayoutMode,
} from '../../core/theater/theaterInterlinear';
import { usePlaybackSyllable } from '../audio/usePlaybackSelector';
import { PhoneticText } from '../common/PhoneticText';

export {
  THEATER_SCRIPT_LAYER_DEFS,
  type TheaterParallelColumnSpec,
  type TheaterScriptLayerDef,
  type TheaterStageLayerFlags,
  type TheaterStageLayoutMode,
};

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
  /** 'stacked' (default, mobile/narrow single-column interlinear) or 'parallel' (wide desktop multi-column) */
  layoutMode?: TheaterStageLayoutMode;
  /** Optional synchronized parallel column specs from parent stage */
  parallelColumns?: readonly TheaterParallelColumnSpec[];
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
 * the active highlighted syllable during live 48kHz recitation.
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
 *    layer (悉昙 / 拼读 / IAST / 古汉 / 天城), with instant cross-column hover highlighting so
 *    readers can immediately locate matching characters across columns by color.
 * 2. Word/subword-aligned interlinear bands (`flex-wrap: wrap`) for mobile/narrow stages so
 *    NO two vertically adjacent lines ever display the same script type.
 * 3. 1-to-1 per-akṣara Siddhaṃ & Devanāgarī karaoke highlighting with a floating scholarly
 *    prosody/IPA/articulation callout anchored directly above the active spoken token.
 */
const TheaterLiveFocalVerseInner: React.FC<TheaterLiveFocalVerseProps> = ({
  verse,
  display,
  layers,
  isPlaying,
  onPlaySingleSyllable,
  overrideActiveSylIndex,
  layoutMode = 'stacked',
  parallelColumns,
}) => {
  const live = usePlaybackSyllable(isPlaying && overrideActiveSylIndex === undefined);
  const [hoveredSylRange, setHoveredSylRange] = useState<{ first: number; last: number } | null>(
    null
  );

  const hasLiveSpotlight =
    isPlaying || (overrideActiveSylIndex !== undefined && overrideActiveSylIndex !== null);

  const plan = useMemo(
    () => buildTheaterInterlinearPlan(verse, display, layers),
    [verse, display, layers]
  );

  const hasAlignedSyllables = plan.enrichedSyllables.length > 0 && plan.units.length > 0;

  const rawActiveIdx =
    overrideActiveSylIndex !== undefined ? overrideActiveSylIndex : live.currentSyllableIndex;
  const activeSylIndex =
    hasLiveSpotlight && plan.enrichedSyllables.length > 0
      ? (rawActiveIdx ?? plan.enrichedSyllables[0]?.index ?? 1)
      : null;

  const activeSyl = useMemo(() => {
    if (activeSylIndex === null || plan.enrichedSyllables.length === 0) return null;
    return (
      plan.enrichedSyllables.find((s) => s.index === activeSylIndex) ||
      plan.enrichedSyllables[0] ||
      null
    );
  }, [activeSylIndex, plan.enrichedSyllables]);

  const callout = useMemo(() => {
    if (!activeSyl) return null;
    return buildScholarlySyllableCallout(activeSyl, live.currentSyllableModernZh);
  }, [activeSyl, live.currentSyllableModernZh]);

  // Anchor the scholarly callout ONLY on the topmost visible aligned script layer
  const calloutAnchorLayer: TheaterAlignedLayerId | null =
    !callout || plan.enrichedSyllables.length === 0 || plan.activeAlignedLayers.length === 0
      ? null
      : plan.activeAlignedLayers[0];

  // Guarantee the callout badge appears on strictly ONE spoken Siddhaṃ akṣara across all units
  const firstSpokenSiddhamTarget = useMemo(() => {
    if (activeSylIndex === null || calloutAnchorLayer !== 'siddham') return null;
    for (let uIdx = 0; uIdx < plan.units.length; uIdx++) {
      const u = plan.units[uIdx];
      if (u.originalSiddhamTokens && u.originalSiddhamTokens.length > 0) {
        const tIdx = u.originalSiddhamTokens.findIndex(
          (t) =>
            t.kind === 'token' &&
            activeSylIndex >= t.firstSylIndex &&
            activeSylIndex <= t.lastSylIndex
        );
        if (tIdx >= 0) return { unitIdx: uIdx, tokenIdx: tIdx };
      } else if (u.siddhamAksharaTokens && u.siddhamAksharaTokens.length > 0) {
        const tIdx = u.siddhamAksharaTokens.findIndex(
          (t) => activeSylIndex >= t.sylIndex && activeSylIndex <= t.lastSylIndex
        );
        if (tIdx >= 0) return { unitIdx: uIdx, tokenIdx: tIdx };
      } else if (
        u.syllables.length > 0 &&
        activeSylIndex >= u.firstSylIndex &&
        activeSylIndex <= u.lastSylIndex
      ) {
        return { unitIdx: uIdx, tokenIdx: 0 };
      }
    }
    return null;
  }, [activeSylIndex, calloutAnchorLayer, plan.units]);

  // Guarantee the callout badge appears on strictly ONE spoken Devanāgarī akṣara when Devanāgarī is topmost
  const firstSpokenDevanagariTarget = useMemo(() => {
    if (activeSylIndex === null || calloutAnchorLayer !== 'devanagari') return null;
    for (let uIdx = 0; uIdx < plan.units.length; uIdx++) {
      const u = plan.units[uIdx];
      if (u.devanagariAksharaTokens && u.devanagariAksharaTokens.length > 0) {
        const tIdx = u.devanagariAksharaTokens.findIndex(
          (t) => activeSylIndex >= t.sylIndex && activeSylIndex <= t.lastSylIndex
        );
        if (tIdx >= 0) return { unitIdx: uIdx, tokenIdx: tIdx };
      } else if (
        u.syllables.length > 0 &&
        activeSylIndex >= u.firstSylIndex &&
        activeSylIndex <= u.lastSylIndex
      ) {
        return { unitIdx: uIdx, tokenIdx: 0 };
      }
    }
    return null;
  }, [activeSylIndex, calloutAnchorLayer, plan.units]);

  const isSylRangeHovered = (first: number, last: number): boolean =>
    hoveredSylRange !== null &&
    first <= hoveredSylRange.last &&
    last >= hoveredSylRange.first;

  const bindHoverRange = (first: number, last: number) => ({
    onMouseEnter: () => setHoveredSylRange({ first, last }),
    onMouseLeave: () =>
      setHoveredSylRange((cur) =>
        cur && cur.first === first && cur.last === last ? null : cur
      ),
  });

  const buildTokenClass = (
    layer: TheaterAlignedLayerId,
    rbIdx: number,
    isSpoken: boolean,
    isPast: boolean,
    isLinked: boolean
  ): string => {
    if (hasLiveSpotlight) {
      return [
        'theater-k-tok',
        `is-${layer}`,
        isSpoken ? 'is-spoken' : isPast ? 'is-past' : '',
        'theater-rb-tok',
        `is-rb-${rbIdx}`,
        isLinked ? 'is-rb-linked' : '',
      ]
        .filter(Boolean)
        .join(' ');
    }
    return [
      'theater-rb-tok',
      `is-${layer}`,
      `is-rb-${rbIdx}`,
      isLinked ? 'is-rb-linked' : '',
    ]
      .filter(Boolean)
      .join(' ');
  };

  const renderCalloutBadge = () => {
    if (!callout) return null;
    return (
      <span
        className="theater-syl-callout"
        role="status"
        aria-live="off"
        onClick={(e) => e.stopPropagation()}
      >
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
      </span>
    );
  };

  const handleTokenAudition = (e: React.MouseEvent, iast: string) => {
    e.stopPropagation();
    if (iast.trim()) onPlaySingleSyllable(iast);
  };

  const anyAvailableLayerOn = plan.activeAllLayers.length > 0;

  const stackLayers: TheaterScriptLayerId[] = useMemo(() => {
    const out: TheaterScriptLayerId[] = [...plan.activeAlignedLayers];
    if (plan.interleaveMeaningInUnits) {
      out.push('meaning');
    }
    return out;
  }, [plan.activeAlignedLayers, plan.interleaveMeaningInUnits]);

  const showStandaloneMeaning =
    layers.showMeaningZh && Boolean(display.meaningZh) && !plan.interleaveMeaningInUnits;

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
          className="theater-il-cell is-siddham siddham-glyph theater-focal-siddham"
          data-layer="siddham"
        >
          <span
            className={`theater-il-cell-inner ${hasOrigTokens || hasAksharaTokens ? 'is-rainbow-flow' : ''} ${hasLiveSpotlight && (hasOrigTokens || hasAksharaTokens) ? 'theater-karaoke-flow is-siddham-flow' : ''}`}
          >
            {hasOrigTokens ? (
              <span className="theater-k-siddham-word">
                {unit.originalSiddhamTokens!.map((tok, tIdx) => {
                  if (tok.kind === 'separator') {
                    return <span key={`${unit.id}-osid-sep-${tIdx}`}>{tok.text}</span>;
                  }
                  const rbIdx = getTheaterRainbowColorIndex(tok.firstSylIndex);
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
                  const showCallout =
                    isSpoken &&
                    firstSpokenSiddhamTarget?.unitIdx === unitIdx &&
                    firstSpokenSiddhamTarget?.tokenIdx === tIdx;
                  return (
                    <span
                      key={`${unit.id}-osid-tok-${tIdx}`}
                      role={hasLiveSpotlight ? 'button' : undefined}
                      tabIndex={hasLiveSpotlight ? -1 : undefined}
                      className={buildTokenClass('siddham', rbIdx, isSpoken, isPast, isLinked)}
                      data-syl-index={tok.firstSylIndex}
                      data-rb-color={rbIdx}
                      {...bindHoverRange(tok.firstSylIndex, tok.lastSylIndex)}
                      onClick={
                        hasLiveSpotlight
                          ? (e) => handleTokenAudition(e, tok.iastToSpeak)
                          : undefined
                      }
                      title={
                        hasLiveSpotlight
                          ? `点击试听：${tok.iastToSpeak}`
                          : tok.iastToSpeak || undefined
                      }
                    >
                      {showCallout && renderCalloutBadge()}
                      {tok.text}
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
                    const rbIdx = getTheaterRainbowColorIndex(tok.sylIndex);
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
                    const showCallout =
                      isSpoken &&
                      firstSpokenSiddhamTarget?.unitIdx === unitIdx &&
                      firstSpokenSiddhamTarget?.tokenIdx === tIdx;
                    return (
                      <React.Fragment key={`${unit.id}-sid-${tok.sylIndex}-${tIdx}`}>
                        {tIdx > 0 && tok.needsWordGap && (
                          <span className="theater-k-wordgap" aria-hidden="true">
                            {' '}
                          </span>
                        )}
                        <span
                          role={hasLiveSpotlight ? 'button' : undefined}
                          tabIndex={hasLiveSpotlight ? -1 : undefined}
                          className={buildTokenClass('siddham', rbIdx, isSpoken, isPast, isLinked)}
                          data-syl-index={tok.sylIndex}
                          data-rb-color={rbIdx}
                          {...bindHoverRange(tok.sylIndex, tok.lastSylIndex)}
                          onClick={
                            hasLiveSpotlight
                              ? (e) => handleTokenAudition(e, tok.iast)
                              : undefined
                          }
                          title={hasLiveSpotlight ? `点击试听：${tok.iast}` : tok.iast || undefined}
                        >
                          {showCallout && renderCalloutBadge()}
                          {tok.siddham}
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
                  <span
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass(
                      'siddham',
                      getTheaterRainbowColorIndex(unit.firstSylIndex),
                      isUnitSpoken,
                      isUnitPast,
                      isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex)
                    )}
                    data-syl-index={unit.firstSylIndex}
                    data-rb-color={getTheaterRainbowColorIndex(unit.firstSylIndex)}
                    {...bindHoverRange(unit.firstSylIndex, unit.lastSylIndex)}
                    onClick={
                      hasLiveSpotlight
                        ? (e) => handleTokenAudition(e, unit.iastJoined)
                        : undefined
                    }
                    title={
                      hasLiveSpotlight
                        ? `点击试听：${unit.iastJoined}`
                        : unit.iastJoined || undefined
                    }
                  >
                    {isUnitSpoken &&
                      firstSpokenSiddhamTarget?.unitIdx === unitIdx &&
                      renderCalloutBadge()}
                    {unit.siddham || '\u00A0'}
                  </span>
                ) : (
                  unit.siddham || '\u00A0'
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
                  const rbIdx = getTheaterRainbowColorIndex(syl.index);
                  const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
                  const isPast =
                    hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
                  const isLinked = isSylRangeHovered(syl.index, syl.index);

                  return (
                    <React.Fragment key={`${unit.id}-ph-${syl.index}`}>
                      {needsWordGap && (
                        <span className="theater-k-wordgap" aria-hidden="true">
                          {' '}
                        </span>
                      )}
                      {needsInlineHyphen && <span className="theater-k-hyphen">-</span>}
                      <span
                        role={hasLiveSpotlight ? 'button' : undefined}
                        tabIndex={hasLiveSpotlight ? -1 : undefined}
                        className={buildTokenClass('phonetic', rbIdx, isSpoken, isPast, isLinked)}
                        data-syl-index={syl.index}
                        data-rb-color={rbIdx}
                        {...bindHoverRange(syl.index, syl.index)}
                        onClick={
                          hasLiveSpotlight ? (e) => handleTokenAudition(e, syl.iast) : undefined
                        }
                        title={`${syl.iast} · ${syl.weight === 'guru' ? '重2拍' : '轻1拍'}`}
                      >
                        {isSpoken && calloutAnchorLayer === 'phonetic' && renderCalloutBadge()}
                        <PhoneticText text={syl.modernZh} />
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
                const rbIdx = getTheaterRainbowColorIndex(tok.firstSylIndex);
                const isSpoken =
                  hasLiveSpotlight &&
                  activeSylIndex !== null &&
                  activeSylIndex >= tok.firstSylIndex &&
                  activeSylIndex <= tok.lastSylIndex;
                const isPast =
                  hasLiveSpotlight && activeSylIndex !== null && tok.lastSylIndex < activeSylIndex;
                const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
                return (
                  <span
                    key={`${unit.id}-ph-tok-${tIdx}`}
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass('phonetic', rbIdx, isSpoken, isPast, isLinked)}
                    data-syl-index={tok.firstSylIndex}
                    data-rb-color={rbIdx}
                    {...bindHoverRange(tok.firstSylIndex, tok.lastSylIndex)}
                    onClick={
                      hasLiveSpotlight
                        ? (e) => handleTokenAudition(e, tok.iastToSpeak)
                        : undefined
                    }
                  >
                    {isSpoken && calloutAnchorLayer === 'phonetic' && renderCalloutBadge()}
                    <PhoneticText text={tok.text} />
                  </span>
                );
              })
            ) : unit.plainPhonetic ? (
              <PhoneticText text={unit.plainPhonetic} />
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
                  const rbIdx = getTheaterRainbowColorIndex(syl.index);
                  const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
                  const isPast =
                    hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
                  const isLinked = isSylRangeHovered(syl.index, syl.index);

                  return (
                    <React.Fragment key={`${unit.id}-iast-${syl.index}`}>
                      {needsWordGap && (
                        <span className="theater-k-wordgap" aria-hidden="true">
                          {' '}
                        </span>
                      )}
                      {needsInlineHyphen && <span className="theater-k-hyphen">-</span>}
                      <span
                        role={hasLiveSpotlight ? 'button' : undefined}
                        tabIndex={hasLiveSpotlight ? -1 : undefined}
                        className={buildTokenClass('iast', rbIdx, isSpoken, isPast, isLinked)}
                        data-syl-index={syl.index}
                        data-rb-color={rbIdx}
                        {...bindHoverRange(syl.index, syl.index)}
                        onClick={
                          hasLiveSpotlight ? (e) => handleTokenAudition(e, syl.iast) : undefined
                        }
                        title={`${syl.iast} · ${syl.weight === 'guru' ? 'Guru 2拍' : 'Laghu 1拍'}`}
                      >
                        {isSpoken && calloutAnchorLayer === 'iast' && renderCalloutBadge()}
                        {syl.iast}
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
                const rbIdx = getTheaterRainbowColorIndex(tok.firstSylIndex);
                const isSpoken =
                  hasLiveSpotlight &&
                  activeSylIndex !== null &&
                  activeSylIndex >= tok.firstSylIndex &&
                  activeSylIndex <= tok.lastSylIndex;
                const isPast =
                  hasLiveSpotlight && activeSylIndex !== null && tok.lastSylIndex < activeSylIndex;
                const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
                return (
                  <span
                    key={`${unit.id}-cl-tok-${tIdx}`}
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass('classical', rbIdx, isSpoken, isPast, isLinked)}
                    data-syl-index={tok.firstSylIndex}
                    data-rb-color={rbIdx}
                    {...bindHoverRange(tok.firstSylIndex, tok.lastSylIndex)}
                    onClick={
                      hasLiveSpotlight
                        ? (e) => handleTokenAudition(e, tok.iastToSpeak)
                        : undefined
                    }
                  >
                    {isSpoken && calloutAnchorLayer === 'classical' && renderCalloutBadge()}
                    {tok.text}
                  </span>
                );
              })
            ) : (
              unit.plainClassical || '\u00A0'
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
              <span className="theater-k-siddham-word">
                {unit.devanagariAksharaTokens!.map((tok, tIdx) => {
                  const rbIdx = getTheaterRainbowColorIndex(tok.sylIndex);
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
                  const showCallout =
                    isSpoken &&
                    firstSpokenDevanagariTarget?.unitIdx === unitIdx &&
                    firstSpokenDevanagariTarget?.tokenIdx === tIdx;
                  return (
                    <React.Fragment key={`${unit.id}-dev-${tok.sylIndex}-${tIdx}`}>
                      {tIdx > 0 && tok.needsWordGap && (
                        <span className="theater-k-wordgap" aria-hidden="true">
                          {' '}
                        </span>
                      )}
                      <span
                        role={hasLiveSpotlight ? 'button' : undefined}
                        tabIndex={hasLiveSpotlight ? -1 : undefined}
                        className={buildTokenClass('devanagari', rbIdx, isSpoken, isPast, isLinked)}
                        data-syl-index={tok.sylIndex}
                        data-rb-color={rbIdx}
                        {...bindHoverRange(tok.sylIndex, tok.lastSylIndex)}
                        onClick={
                          hasLiveSpotlight ? (e) => handleTokenAudition(e, tok.iast) : undefined
                        }
                        title={hasLiveSpotlight ? `点击试听：${tok.iast}` : tok.iast || undefined}
                      >
                        {showCallout && renderCalloutBadge()}
                        {tok.devanagari}
                      </span>
                    </React.Fragment>
                  );
                })}
              </span>
            ) : unitHasSyls ? (
              <span
                role={hasLiveSpotlight ? 'button' : undefined}
                tabIndex={hasLiveSpotlight ? -1 : undefined}
                className={buildTokenClass(
                  'devanagari',
                  getTheaterRainbowColorIndex(unit.firstSylIndex),
                  isUnitSpoken,
                  isUnitPast,
                  isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex)
                )}
                data-syl-index={unit.firstSylIndex}
                data-rb-color={getTheaterRainbowColorIndex(unit.firstSylIndex)}
                {...bindHoverRange(unit.firstSylIndex, unit.lastSylIndex)}
                onClick={
                  hasLiveSpotlight ? (e) => handleTokenAudition(e, unit.iastJoined) : undefined
                }
              >
                {isUnitSpoken && calloutAnchorLayer === 'devanagari' && renderCalloutBadge()}
                {unit.devanagari || '\u00A0'}
              </span>
            ) : (
              unit.devanagari || '\u00A0'
            )}
          </span>
        </div>
      );
    }

    return (
      <div
        key="meaning"
        className="theater-il-cell is-meaning theater-focal-meaning"
        data-layer="meaning"
      >
        <span className="theater-il-cell-inner">{unit.meaningClause || '\u00A0'}</span>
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
    return buildTheaterParallelColumnsLayout(layers, resolveParallelWindowLayerPresence([display]));
  }, [parallelColumns, layers, display]);

  const resolvedParallelColumns = parallelColumns ?? fallbackParallelLayout!.columns;
  const parallelAvailableSwitchCount = resolvedParallelColumns.reduce(
    (sum, col) => sum + (col.hasContent ? 1 : 0),
    0
  );
  const parallelActiveAvailableCount = resolvedParallelColumns.reduce(
    (sum, col) => sum + (col.isExpanded ? 1 : 0),
    0
  );

  const renderParallelLayerContent = (layerId: TheaterScriptLayerId) => {
    if (layerId === 'siddham') {
      if (!display.siddham.trim()) {
        return <span className="theater-parallel-empty-dash" aria-hidden="true">—</span>;
      }
      if (!hasAlignedSyllables) {
        return <span className="theater-parallel-static-text">{display.siddham}</span>;
      }
      return (
        <span
          className={`theater-parallel-flow is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}is-siddham-flow`}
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
                        const rbIdx = getTheaterRainbowColorIndex(tok.firstSylIndex);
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
                        const showCallout =
                          isSpoken &&
                          firstSpokenSiddhamTarget?.unitIdx === unitIdx &&
                          firstSpokenSiddhamTarget?.tokenIdx === tIdx;
                        return (
                          <span
                            key={`${unit.id}-posid-tok-${tIdx}`}
                            role={hasLiveSpotlight ? 'button' : undefined}
                            tabIndex={hasLiveSpotlight ? -1 : undefined}
                            className={buildTokenClass('siddham', rbIdx, isSpoken, isPast, isLinked)}
                            data-syl-index={tok.firstSylIndex}
                            data-rb-color={rbIdx}
                            {...bindHoverRange(tok.firstSylIndex, tok.lastSylIndex)}
                            onClick={
                              hasLiveSpotlight
                                ? (e) => handleTokenAudition(e, tok.iastToSpeak)
                                : undefined
                            }
                            title={
                              hasLiveSpotlight
                                ? `点击试听：${tok.iastToSpeak}`
                                : tok.iastToSpeak || undefined
                            }
                          >
                            {showCallout && renderCalloutBadge()}
                            {tok.text}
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
                        const rbIdx = getTheaterRainbowColorIndex(tok.sylIndex);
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
                        const showCallout =
                          isSpoken &&
                          firstSpokenSiddhamTarget?.unitIdx === unitIdx &&
                          firstSpokenSiddhamTarget?.tokenIdx === tIdx;
                        return (
                          <React.Fragment key={`${unit.id}-psid-${tok.sylIndex}-${tIdx}`}>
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
                                isLinked
                              )}
                              data-syl-index={tok.sylIndex}
                              data-rb-color={rbIdx}
                              {...bindHoverRange(tok.sylIndex, tok.lastSylIndex)}
                              onClick={
                                hasLiveSpotlight
                                  ? (e) => handleTokenAudition(e, tok.iast)
                                  : undefined
                              }
                              title={
                                hasLiveSpotlight ? `点击试听：${tok.iast}` : tok.iast || undefined
                              }
                            >
                              {showCallout && renderCalloutBadge()}
                              {tok.siddham}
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

                const unitRbIdx = getTheaterRainbowColorIndex(unit.firstSylIndex);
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
                        isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex)
                      )}
                      data-syl-index={unit.firstSylIndex}
                      data-rb-color={unitRbIdx}
                      {...bindHoverRange(unit.firstSylIndex, unit.lastSylIndex)}
                      onClick={
                        hasLiveSpotlight
                          ? (e) => handleTokenAudition(e, unit.iastJoined)
                          : undefined
                      }
                      title={
                        hasLiveSpotlight
                          ? `点击试听：${unit.iastJoined}`
                          : unit.iastJoined || undefined
                      }
                    >
                      {isUnitSpoken &&
                        firstSpokenSiddhamTarget?.unitIdx === unitIdx &&
                        renderCalloutBadge()}
                      {unit.siddham}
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
              {group.map(({ unit }) => {
                if (plan.canUseInlineModernSyllables && unit.syllables.length > 0) {
                  return (
                    <React.Fragment key={`${unit.id}-pph-inl`}>
                      {unit.syllables.map((syl, sIdx) => {
                        const prevSyl = sIdx > 0 ? unit.syllables[sIdx - 1] : null;
                        const needsWordGap = Boolean(prevSyl && syl.wordIndex !== prevSyl.wordIndex);
                        const needsInlineHyphen = Boolean(prevSyl && syl.hyphenBefore);
                        const rbIdx = getTheaterRainbowColorIndex(syl.index);
                        const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
                        const isPast =
                          hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
                        const isLinked = isSylRangeHovered(syl.index, syl.index);
                        return (
                          <React.Fragment key={`${unit.id}-pph-${syl.index}`}>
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
                                isLinked
                              )}
                              data-syl-index={syl.index}
                              data-rb-color={rbIdx}
                              {...bindHoverRange(syl.index, syl.index)}
                              onClick={
                                hasLiveSpotlight
                                  ? (e) => handleTokenAudition(e, syl.iast)
                                  : undefined
                              }
                              title={`${syl.iast} · ${syl.weight === 'guru' ? '重2拍' : '轻1拍'}`}
                            >
                              {isSpoken && calloutAnchorLayer === 'phonetic' && renderCalloutBadge()}
                              <PhoneticText text={syl.modernZh} />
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
                        const rbIdx = getTheaterRainbowColorIndex(tok.firstSylIndex);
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
                        return (
                          <span
                            key={`${unit.id}-pph-tok-${tIdx}`}
                            role={hasLiveSpotlight ? 'button' : undefined}
                            tabIndex={hasLiveSpotlight ? -1 : undefined}
                            className={buildTokenClass(
                              'phonetic',
                              rbIdx,
                              isSpoken,
                              isPast,
                              isLinked
                            )}
                            data-syl-index={tok.firstSylIndex}
                            data-rb-color={rbIdx}
                            {...bindHoverRange(tok.firstSylIndex, tok.lastSylIndex)}
                            onClick={
                              hasLiveSpotlight
                                ? (e) => handleTokenAudition(e, tok.iastToSpeak)
                                : undefined
                            }
                          >
                            {isSpoken && calloutAnchorLayer === 'phonetic' && renderCalloutBadge()}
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
                    const rbIdx = getTheaterRainbowColorIndex(syl.index);
                    const isSpoken = hasLiveSpotlight && activeSylIndex === syl.index;
                    const isPast =
                      hasLiveSpotlight && activeSylIndex !== null && syl.index < activeSylIndex;
                    const isLinked = isSylRangeHovered(syl.index, syl.index);
                    return (
                      <React.Fragment key={`${unit.id}-piast-${syl.index}`}>
                        {needsWordGap && (
                          <span className="theater-k-wordgap" aria-hidden="true">
                            {' '}
                          </span>
                        )}
                        {needsInlineHyphen && <span className="theater-k-hyphen">-</span>}
                        <span
                          role={hasLiveSpotlight ? 'button' : undefined}
                          tabIndex={hasLiveSpotlight ? -1 : undefined}
                          className={buildTokenClass('iast', rbIdx, isSpoken, isPast, isLinked)}
                          data-syl-index={syl.index}
                          data-rb-color={rbIdx}
                          {...bindHoverRange(syl.index, syl.index)}
                          onClick={
                            hasLiveSpotlight ? (e) => handleTokenAudition(e, syl.iast) : undefined
                          }
                          title={`${syl.iast} · ${syl.weight === 'guru' ? 'Guru 2拍' : 'Laghu 1拍'}`}
                        >
                          {isSpoken && calloutAnchorLayer === 'iast' && renderCalloutBadge()}
                          {syl.iast}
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
        return <span className="theater-parallel-static-text">{display.classicalZh}</span>;
      }
      return (
        <span
          className={`theater-parallel-flow is-rainbow-flow ${hasLiveSpotlight ? 'theater-karaoke-flow ' : ''}is-han`}
        >
          {plan.units.map((unit) => (
            <React.Fragment key={`${unit.id}-pcl`}>
              {(unit.classicalTokens || []).map((tok, tIdx) => {
                if (tok.kind === 'separator') {
                  return <span key={`${unit.id}-pcl-sep-${tIdx}`}>{tok.text}</span>;
                }
                const rbIdx = getTheaterRainbowColorIndex(tok.firstSylIndex);
                const isSpoken =
                  hasLiveSpotlight &&
                  activeSylIndex !== null &&
                  activeSylIndex >= tok.firstSylIndex &&
                  activeSylIndex <= tok.lastSylIndex;
                const isPast =
                  hasLiveSpotlight && activeSylIndex !== null && tok.lastSylIndex < activeSylIndex;
                const isLinked = isSylRangeHovered(tok.firstSylIndex, tok.lastSylIndex);
                return (
                  <span
                    key={`${unit.id}-pcl-tok-${tIdx}`}
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass('classical', rbIdx, isSpoken, isPast, isLinked)}
                    data-syl-index={tok.firstSylIndex}
                    data-rb-color={rbIdx}
                    {...bindHoverRange(tok.firstSylIndex, tok.lastSylIndex)}
                    onClick={
                      hasLiveSpotlight
                        ? (e) => handleTokenAudition(e, tok.iastToSpeak)
                        : undefined
                    }
                  >
                    {isSpoken && calloutAnchorLayer === 'classical' && renderCalloutBadge()}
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
            <span key={`${verse.id}-pdev-g-${gIdx}`} className="theater-p-word-group">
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
                        const rbIdx = getTheaterRainbowColorIndex(tok.sylIndex);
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
                        const showCallout =
                          isSpoken &&
                          firstSpokenDevanagariTarget?.unitIdx === unitIdx &&
                          firstSpokenDevanagariTarget?.tokenIdx === tIdx;
                        return (
                          <React.Fragment key={`${unit.id}-pdev-${tok.sylIndex}-${tIdx}`}>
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
                                isLinked
                              )}
                              data-syl-index={tok.sylIndex}
                              data-rb-color={rbIdx}
                              {...bindHoverRange(tok.sylIndex, tok.lastSylIndex)}
                              onClick={
                                hasLiveSpotlight
                                  ? (e) => handleTokenAudition(e, tok.iast)
                                  : undefined
                              }
                              title={
                                hasLiveSpotlight ? `点击试听：${tok.iast}` : tok.iast || undefined
                              }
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
                const unitRbIdx = getTheaterRainbowColorIndex(unit.firstSylIndex);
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
                return (
                  <span
                    key={`${unit.id}-pdev`}
                    role={hasLiveSpotlight ? 'button' : undefined}
                    tabIndex={hasLiveSpotlight ? -1 : undefined}
                    className={buildTokenClass(
                      'devanagari',
                      unitRbIdx,
                      isUnitSpoken,
                      isUnitPast,
                      isSylRangeHovered(unit.firstSylIndex, unit.lastSylIndex)
                    )}
                    data-syl-index={unit.firstSylIndex}
                    data-rb-color={unitRbIdx}
                    {...bindHoverRange(unit.firstSylIndex, unit.lastSylIndex)}
                    onClick={
                      hasLiveSpotlight ? (e) => handleTokenAudition(e, unit.iastJoined) : undefined
                    }
                  >
                    {isUnitSpoken && calloutAnchorLayer === 'devanagari' && renderCalloutBadge()}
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
    return (
      <span className="theater-parallel-static-text is-meaning-prose">{display.meaningZh}</span>
    );
  };

  if (layoutMode === 'parallel') {
    const expandedCols = resolvedParallelColumns.filter((c) => c.isExpanded);
    const parallelSylCount =
      plan.enrichedSyllables.length || Array.from((display.classicalZh || '').trim()).length;
    const isLongVerse = parallelSylCount >= 24;
    return (
      <div
        className={`theater-verse-focal is-parallel-focal ${hasAlignedSyllables ? 'is-rainbow-correspondence' : ''} ${hasLiveSpotlight ? 'is-live-karaoke' : ''} ${isLongVerse ? 'is-long-verse' : ''} is-cols-${Math.min(6, Math.max(1, expandedCols.length))}`}
        data-verse-id={verse.id}
        data-layout-mode="parallel"
        data-density={plan.density}
        data-active-layers={plan.activeAllLayers.join(',')}
        data-expanded-cols={expandedCols.length}
        data-rainbow-correspondence={hasAlignedSyllables ? 'true' : 'false'}
        onMouseLeave={() => setHoveredSylRange(null)}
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
                    ? 'siddham-glyph theater-focal-siddham'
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

  return (
    <div
      className={`theater-verse-focal ${hasAlignedSyllables ? 'is-rainbow-correspondence' : ''} ${hasLiveSpotlight ? 'is-live-karaoke' : ''} is-interlinear-focal is-density-${plan.density}`}
      data-verse-id={verse.id}
      data-layout-mode="stacked"
      data-density={plan.density}
      data-active-layers={plan.activeAllLayers.join(',')}
      data-interlinear-stack={stackLayers.join(',')}
      data-rainbow-correspondence={hasAlignedSyllables ? 'true' : 'false'}
      onMouseLeave={() => setHoveredSylRange(null)}
    >
      <div className="theater-focal-interlinear-body">
        {stackLayers.length > 0 && plan.units.length > 0 && (
          <div
            className={`theater-interlinear-flow is-stack-${Math.min(6, stackLayers.length)}`}
            data-stack-depth={stackLayers.length}
          >
            {plan.units.map((unit, uIdx) => {
              const isColActive =
                hasLiveSpotlight &&
                unit.syllables.length > 0 &&
                activeSylIndex !== null &&
                activeSylIndex >= unit.firstSylIndex &&
                activeSylIndex <= unit.lastSylIndex;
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
                  data-unit-layers={stackLayers.join(',')}
                >
                  {stackLayers.map((layerId) => renderUnitCell(unit, uIdx, layerId))}
                </div>
              );
            })}
          </div>
        )}

        {showStandaloneMeaning && (
          <div className="theater-focal-meaning is-verse-footnote" data-layer="meaning">
            {display.meaningZh}
          </div>
        )}

        {!anyAvailableLayerOn && (
          <div className="theater-focal-all-off-hint">
            已关闭全部文字层 · 点击左侧边缘开关即可重新开启
          </div>
        )}
      </div>
    </div>
  );
};

export const TheaterLiveFocalVerse = React.memo(TheaterLiveFocalVerseInner);
