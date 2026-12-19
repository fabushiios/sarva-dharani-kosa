import React, { useMemo } from 'react';
import type { DharaniVerse } from '../../types/kosaTypes';
import {
  analyzeSanskritProsody,
  type SyllableAnalysis,
} from '../../core/sanskrit/prosody';
import {
  enrichSyllablesWithPhonetics,
  formatModernPhoneticWithIastOption,
  generateVerseChinesePhonetics,
} from '../../core/sanskrit/phoneticMapper';
import {
  alignClassicalTranslitToSyllables,
  alignWhitespaceTokensToSyllables,
} from '../../core/sanskrit/translitPlaybackAlign';
import {
  iastToDevanagari,
  iastToSiddham,
} from '../../core/sanskrit/transliterator';
import type { TheaterVerseDisplay } from '../../core/theater/theaterFeed';
import { usePlaybackSyllable } from '../audio/usePlaybackSelector';
import { PhoneticText } from '../common/PhoneticText';

export interface TheaterStageLayerFlags {
  showSiddham: boolean;
  showModernPhoneticZh: boolean;
  showIast: boolean;
  showClassicalZh: boolean;
  showDevanagari: boolean;
  showMeaningZh: boolean;
}

export interface TheaterScriptLayerDef {
  key: keyof TheaterStageLayerFlags;
  id: 'siddham' | 'phonetic' | 'iast' | 'classical' | 'devanagari' | 'meaning';
  label: string;
}

export const THEATER_SCRIPT_LAYER_DEFS: readonly TheaterScriptLayerDef[] = [
  { key: 'showSiddham', id: 'siddham', label: '悉昙' },
  { key: 'showModernPhoneticZh', id: 'phonetic', label: '拼读' },
  { key: 'showIast', id: 'iast', label: 'IAST' },
  { key: 'showClassicalZh', id: 'classical', label: '古汉' },
  { key: 'showDevanagari', id: 'devanagari', label: '天城' },
  { key: 'showMeaningZh', id: 'meaning', label: '释义' },
] as const;

export interface TheaterLiveFocalVerseProps {
  verse: DharaniVerse;
  display: TheaterVerseDisplay;
  layers: TheaterStageLayerFlags;
  isPlaying: boolean;
  onPlaySingleSyllable: (iastSyl: string) => void;
  /** Toggle individual script/font layers directly from the left edge of each horizontal text row */
  onToggleLayer?: (key: keyof TheaterStageLayerFlags) => void;
  /** Optional deterministic override for tests / static inspection */
  overrideActiveSylIndex?: number | null;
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
 * Subscribes ONLY to active syllable ticks during chanting (0 parent re-renders),
 * highlights the exact active syllable/character inline across ALL visible script
 * layers, and anchors a scholarly prosody/IPA/articulation callout directly above
 * the active highlighted token.
 */
const TheaterLiveFocalVerseInner: React.FC<TheaterLiveFocalVerseProps> = ({
  verse,
  display,
  layers,
  isPlaying,
  onPlaySingleSyllable,
  onToggleLayer,
  overrideActiveSylIndex,
}) => {
  const live = usePlaybackSyllable(isPlaying && overrideActiveSylIndex === undefined);

  const hasLiveSpotlight = isPlaying || (overrideActiveSylIndex !== undefined && overrideActiveSylIndex !== null);

  const syllables = useMemo(
    () => (hasLiveSpotlight && verse.iast ? analyzeSanskritProsody(verse.iast) : []),
    [verse.iast, hasLiveSpotlight]
  );

  const enrichedSyllables = useMemo(
    () => (syllables.length > 0 ? enrichSyllablesWithPhonetics(syllables) : []),
    [syllables]
  );

  // Group syllables into conjunct-safe subwords for Siddhaṃ & Devanāgarī ligature fidelity
  const enrichedSubwords = useMemo(() => {
    if (enrichedSyllables.length === 0) return [];
    const groups: Array<{
      key: number;
      iast: string;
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
        last.lastSylIndex = syl.index;
        if (syl.dandaAfter) last.dandaAfter = syl.dandaAfter;
      } else {
        groups.push({
          key: swKey,
          iast: syl.iast,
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
  }, [enrichedSyllables]);

  const canUseInlineModernSyllables = useMemo(() => {
    if (!hasLiveSpotlight || !verse.iast) return false;
    const concrete = (verse.modernPhoneticZh || '').trim();
    if (!concrete) return true;
    const normalizedConcrete = formatModernPhoneticWithIastOption(concrete, verse.iast, false)
      .replace(/\s+/g, ' ')
      .trim();
    const autoPlain = generateVerseChinesePhonetics(verse.iast, false)
      .modernPhoneticZh.replace(/\s+/g, ' ')
      .trim();
    return normalizedConcrete === autoPlain;
  }, [verse.iast, verse.modernPhoneticZh, hasLiveSpotlight]);

  const alignedFallbackModernTokens = useMemo(
    () =>
      hasLiveSpotlight && !canUseInlineModernSyllables && display.modernPhoneticZh && syllables.length > 0
        ? alignWhitespaceTokensToSyllables(display.modernPhoneticZh, syllables)
        : [],
    [hasLiveSpotlight, canUseInlineModernSyllables, display.modernPhoneticZh, syllables]
  );

  const alignedClassicalTokens = useMemo(
    () =>
      hasLiveSpotlight && display.classicalZh && syllables.length > 0
        ? alignClassicalTranslitToSyllables(display.classicalZh, syllables)
        : [],
    [hasLiveSpotlight, display.classicalZh, syllables]
  );

  const rawActiveIdx =
    overrideActiveSylIndex !== undefined ? overrideActiveSylIndex : live.currentSyllableIndex;
  const activeSylIndex =
    hasLiveSpotlight && enrichedSyllables.length > 0
      ? (rawActiveIdx ?? enrichedSyllables[0]?.index ?? 1)
      : null;

  const activeSyl = useMemo(() => {
    if (activeSylIndex === null || enrichedSyllables.length === 0) return null;
    return (
      enrichedSyllables.find((s) => s.index === activeSylIndex) ||
      enrichedSyllables[0] ||
      null
    );
  }, [activeSylIndex, enrichedSyllables]);

  const callout = useMemo(() => {
    if (!activeSyl) return null;
    return buildScholarlySyllableCallout(activeSyl, live.currentSyllableModernZh);
  }, [activeSyl, live.currentSyllableModernZh]);

  // Anchor the scholarly callout ONLY on the topmost visible active layer so it never
  // overlaps another script row above it while always pointing right at the active token.
  const calloutAnchorLayer: 'siddham' | 'phonetic' | 'iast' | 'classical' | 'devanagari' | null =
    !callout
      ? null
      : layers.showSiddham && display.siddham && enrichedSubwords.length > 0
        ? 'siddham'
        : layers.showModernPhoneticZh && display.modernPhoneticZh && enrichedSyllables.length > 0
          ? 'phonetic'
          : layers.showIast && display.iast && enrichedSyllables.length > 0
            ? 'iast'
            : layers.showClassicalZh && display.classicalZh && alignedClassicalTokens.length > 0
              ? 'classical'
              : layers.showDevanagari && display.devanagari && enrichedSubwords.length > 0
                ? 'devanagari'
                : null;

  const renderCalloutBadge = () => {
    if (!callout) return null;
    return (
      <span
        className="theater-syl-callout"
        role="status"
        aria-live="off"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="theater-callout-meter" data-weight={callout.meterSymbol === '—' ? 'guru' : 'laghu'}>
          {callout.meterSymbol} {callout.meterLabelZh}
        </span>
        <span className="theater-callout-sep" aria-hidden="true">·</span>
        <span className="theater-callout-iast">{callout.iast}</span>
        {callout.ipa && (
          <>
            <span className="theater-callout-sep" aria-hidden="true">·</span>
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

  const renderLayerRow = (
    def: TheaterScriptLayerDef,
    hasContent: boolean,
    renderContent: () => React.ReactNode
  ) => {
    if (!hasContent) return null;
    const isOn = layers[def.key];

    if (!onToggleLayer) {
      return isOn ? renderContent() : null;
    }

    return (
      <div
        key={def.id}
        className={`theater-focal-layer-row is-layer-${def.id} ${isOn ? 'is-layer-on' : 'is-layer-off'}`}
      >
        <button
          id={`theater-layer-toggle-${def.id}`}
          type="button"
          role="switch"
          aria-checked={isOn}
          aria-label={`${isOn ? '关闭' : '开启'}${def.label}文字层`}
          title={`点击${isOn ? '隐藏' : '显示'}${def.label}`}
          className={`theater-layer-edge-toggle is-layer-${def.id} ${isOn ? 'is-on' : 'is-off'}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onToggleLayer(def.key);
          }}
        >
          <span className="theater-layer-switch-track" aria-hidden="true">
            <span className="theater-layer-switch-knob" />
          </span>
          <span className="theater-layer-switch-label">{def.label}</span>
        </button>

        {isOn ? (
          <div className="theater-focal-layer-main">{renderContent()}</div>
        ) : (
          <div className="theater-focal-layer-off-slot" aria-hidden="true" />
        )}
      </div>
    );
  };

  const layerContentFlags: Record<keyof TheaterStageLayerFlags, boolean> = {
    showSiddham: Boolean(display.siddham),
    showModernPhoneticZh: Boolean(display.modernPhoneticZh),
    showIast: Boolean(display.iast),
    showClassicalZh: Boolean(display.classicalZh),
    showDevanagari: Boolean(display.devanagari),
    showMeaningZh: Boolean(display.meaningZh),
  };

  const anyAvailableLayerOn = THEATER_SCRIPT_LAYER_DEFS.some(
    (def) => layerContentFlags[def.key] && layers[def.key]
  );

  return (
    <div
      className={`theater-verse-focal ${hasLiveSpotlight ? 'is-live-karaoke' : ''} ${onToggleLayer ? 'has-edge-layer-toggles' : ''}`}
      key={`focal-${verse.id}`}
    >
      {/* 1. 悉昙梵字 (Siddhaṃ) */}
      {renderLayerRow(THEATER_SCRIPT_LAYER_DEFS[0], layerContentFlags.showSiddham, () => (
        <div className="siddham-glyph theater-focal-siddham">
          {hasLiveSpotlight && enrichedSubwords.length > 0 ? (
            <span className="theater-karaoke-flow">
              {enrichedSubwords.map((sw, idx) => {
                const isSpoken =
                  activeSylIndex !== null &&
                  activeSylIndex >= sw.firstSylIndex &&
                  activeSylIndex <= sw.lastSylIndex;
                const isPast = activeSylIndex !== null && sw.lastSylIndex < activeSylIndex;
                return (
                  <React.Fragment key={`${verse.id}-sid-${sw.key}-${idx}`}>
                    {sw.dandaBefore && (
                      <span className="theater-karaoke-danda">
                        {sw.dandaBefore === '||' ? '𑗃' : '𑗂'}
                      </span>
                    )}
                    <span
                      role="button"
                      tabIndex={-1}
                      className={`theater-k-tok is-siddham ${isSpoken ? 'is-spoken' : isPast ? 'is-past' : ''}`}
                      onClick={(e) => handleTokenAudition(e, sw.iast)}
                      title={`点击试听：${sw.iast}`}
                    >
                      {isSpoken && calloutAnchorLayer === 'siddham' && renderCalloutBadge()}
                      {sw.siddham}
                    </span>
                    {sw.dandaAfter && idx < enrichedSubwords.length - 1 && (
                      <span className="theater-karaoke-danda">
                        {sw.dandaAfter === '||' ? '𑗃' : '𑗂'}
                      </span>
                    )}
                  </React.Fragment>
                );
              })}
            </span>
          ) : (
            display.siddham
          )}
        </div>
      ))}

      {/* 2. 现代汉音拼读 (Modern Phonetic Zh) */}
      {renderLayerRow(THEATER_SCRIPT_LAYER_DEFS[1], layerContentFlags.showModernPhoneticZh, () => (
        <div className="theater-focal-phonetic">
          {hasLiveSpotlight && canUseInlineModernSyllables && enrichedSyllables.length > 0 ? (
            <span className="theater-karaoke-flow is-tight">
              {enrichedSyllables.map((syl, sIdx) => {
                const isSpoken = activeSylIndex === syl.index;
                const isPast = activeSylIndex !== null && syl.index < activeSylIndex;
                const prevWord = sIdx > 0 ? enrichedSyllables[sIdx - 1].wordIndex : syl.wordIndex;
                const needsWordGap = sIdx > 0 && syl.wordIndex !== prevWord;
                return (
                  <React.Fragment key={`${verse.id}-ph-${syl.index}`}>
                    {needsWordGap && <span className="theater-k-wordgap" aria-hidden="true"> </span>}
                    {syl.hyphenBefore && <span className="theater-k-hyphen">-</span>}
                    <span
                      role="button"
                      tabIndex={-1}
                      className={`theater-k-tok is-phonetic ${isSpoken ? 'is-spoken' : isPast ? 'is-past' : ''}`}
                      onClick={(e) => handleTokenAudition(e, syl.iast)}
                      title={`${syl.iast} · ${syl.weight === 'guru' ? '重2拍' : '轻1拍'}`}
                    >
                      {isSpoken && calloutAnchorLayer === 'phonetic' && renderCalloutBadge()}
                      <PhoneticText text={syl.modernZh} />
                    </span>
                  </React.Fragment>
                );
              })}
            </span>
          ) : hasLiveSpotlight && alignedFallbackModernTokens.length > 0 ? (
            <span className="theater-karaoke-flow is-tight">
              {alignedFallbackModernTokens.map((tok, tIdx) => {
                if (tok.kind === 'separator') {
                  return <span key={`${verse.id}-ph-sep-${tIdx}`}>{tok.text}</span>;
                }
                const isSpoken =
                  activeSylIndex !== null &&
                  activeSylIndex >= tok.firstSylIndex &&
                  activeSylIndex <= tok.lastSylIndex;
                const isPast = activeSylIndex !== null && tok.lastSylIndex < activeSylIndex;
                return (
                  <span
                    key={`${verse.id}-ph-tok-${tIdx}`}
                    role="button"
                    tabIndex={-1}
                    className={`theater-k-tok is-phonetic ${isSpoken ? 'is-spoken' : isPast ? 'is-past' : ''}`}
                    onClick={(e) => handleTokenAudition(e, tok.iastToSpeak)}
                  >
                    {isSpoken && calloutAnchorLayer === 'phonetic' && renderCalloutBadge()}
                    <PhoneticText text={tok.text} />
                  </span>
                );
              })}
            </span>
          ) : (
            <PhoneticText text={display.modernPhoneticZh} />
          )}
        </div>
      ))}

      {/* 3. 梵文 IAST */}
      {renderLayerRow(THEATER_SCRIPT_LAYER_DEFS[2], layerContentFlags.showIast, () => (
        <div className="theater-focal-iast">
          {hasLiveSpotlight && enrichedSyllables.length > 0 ? (
            <span className="theater-karaoke-flow is-tight">
              {enrichedSyllables.map((syl, sIdx) => {
                const isSpoken = activeSylIndex === syl.index;
                const isPast = activeSylIndex !== null && syl.index < activeSylIndex;
                const prevWord = sIdx > 0 ? enrichedSyllables[sIdx - 1].wordIndex : syl.wordIndex;
                const needsWordGap = sIdx > 0 && syl.wordIndex !== prevWord;
                return (
                  <React.Fragment key={`${verse.id}-iast-${syl.index}`}>
                    {needsWordGap && <span className="theater-k-wordgap" aria-hidden="true"> </span>}
                    {syl.hyphenBefore && <span className="theater-k-hyphen">-</span>}
                    <span
                      role="button"
                      tabIndex={-1}
                      className={`theater-k-tok is-iast ${isSpoken ? 'is-spoken' : isPast ? 'is-past' : ''}`}
                      onClick={(e) => handleTokenAudition(e, syl.iast)}
                      title={`${syl.iast} · ${syl.weight === 'guru' ? 'Guru 2拍' : 'Laghu 1拍'}`}
                    >
                      {isSpoken && calloutAnchorLayer === 'iast' && renderCalloutBadge()}
                      {syl.iast}
                    </span>
                  </React.Fragment>
                );
              })}
            </span>
          ) : (
            display.iast
          )}
        </div>
      ))}

      {/* 4. 古汉音译 (Classical Han) */}
      {renderLayerRow(THEATER_SCRIPT_LAYER_DEFS[3], layerContentFlags.showClassicalZh, () => (
        <div className="theater-focal-classical">
          {hasLiveSpotlight && alignedClassicalTokens.length > 0 ? (
            <span className="theater-karaoke-flow is-han">
              {alignedClassicalTokens.map((tok, tIdx) => {
                if (tok.kind === 'separator') {
                  return <span key={`${verse.id}-cl-sep-${tIdx}`}>{tok.text}</span>;
                }
                const isSpoken =
                  activeSylIndex !== null &&
                  activeSylIndex >= tok.firstSylIndex &&
                  activeSylIndex <= tok.lastSylIndex;
                const isPast = activeSylIndex !== null && tok.lastSylIndex < activeSylIndex;
                return (
                  <span
                    key={`${verse.id}-cl-tok-${tIdx}`}
                    role="button"
                    tabIndex={-1}
                    className={`theater-k-tok is-classical ${isSpoken ? 'is-spoken' : isPast ? 'is-past' : ''}`}
                    onClick={(e) => handleTokenAudition(e, tok.iastToSpeak)}
                  >
                    {isSpoken && calloutAnchorLayer === 'classical' && renderCalloutBadge()}
                    {tok.text}
                  </span>
                );
              })}
            </span>
          ) : (
            display.classicalZh
          )}
        </div>
      ))}

      {/* 5. 天城梵文 (Devanāgarī) */}
      {renderLayerRow(THEATER_SCRIPT_LAYER_DEFS[4], layerContentFlags.showDevanagari, () => (
        <div className="theater-focal-devanagari">
          {hasLiveSpotlight && enrichedSubwords.length > 0 ? (
            <span className="theater-karaoke-flow">
              {enrichedSubwords.map((sw, idx) => {
                const isSpoken =
                  activeSylIndex !== null &&
                  activeSylIndex >= sw.firstSylIndex &&
                  activeSylIndex <= sw.lastSylIndex;
                const isPast = activeSylIndex !== null && sw.lastSylIndex < activeSylIndex;
                return (
                  <span
                    key={`${verse.id}-deva-${sw.key}-${idx}`}
                    role="button"
                    tabIndex={-1}
                    className={`theater-k-tok is-devanagari ${isSpoken ? 'is-spoken' : isPast ? 'is-past' : ''}`}
                    onClick={(e) => handleTokenAudition(e, sw.iast)}
                  >
                    {isSpoken && calloutAnchorLayer === 'devanagari' && renderCalloutBadge()}
                    {sw.devanagari}
                  </span>
                );
              })}
            </span>
          ) : (
            display.devanagari
          )}
        </div>
      ))}

      {/* 6. 咒句释义 */}
      {renderLayerRow(THEATER_SCRIPT_LAYER_DEFS[5], layerContentFlags.showMeaningZh, () => (
        <div className="theater-focal-meaning">{display.meaningZh}</div>
      ))}

      {onToggleLayer && !anyAvailableLayerOn && (
        <div className="theater-focal-all-off-hint">
          已关闭全部文字层 · 点击左侧边缘开关即可重新开启
        </div>
      )}
    </div>
  );
};

export const TheaterLiveFocalVerse = React.memo(TheaterLiveFocalVerseInner);
