import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DharaniVerse } from '../../types/kosaTypes';
import type { TheaterStageLayerFlags } from './TheaterLiveFocalVerse';
import {
  buildRainbowRailSlots,
  buildRainbowVerseTooltipPreview,
  findActiveRainbowSlotIndex,
  resolveRainbowSlotColor,
  type RainbowRailPlan,
} from '../../core/theater/theaterRainbowRail';
import { PhoneticText } from '../common/PhoneticText';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface TheaterLeftRainbowVerseRailProps {
  verses: readonly DharaniVerse[];
  activeVerseIdx: number;
  stageLayers: TheaterStageLayerFlags;
  theme: 'light' | 'dark';
  isParallelDesktop: boolean;
  onSeekVerse: (verseIdx: number) => void;
  /** Optional shared rainbow slot plan (reused with TheaterBottomRainbowScrubber) */
  rainbowPlan?: RainbowRailPlan;
  /** Optional external hovered slot index synced from the bottom rainbow playback scrubber */
  externalHoveredSlotIndex?: number | null;
  /** Whether the external bottom scrubber is actively being dragged */
  externalHoverDragging?: boolean;
  /** Notifies parent when the user hovers/unhovers directly on the left rainbow rail */
  onHoverSlotChange?: (slotIndex: number | null) => void;
  /** Optional deterministic hovered slot index override for SSR / unit tests */
  overrideHoveredSlotIndex?: number | null;
  /** Optional anti-peek threshold (recitation mode): hides tooltip preview text for verses >= this index */
  hidePreviewFromVerseIdx?: number | null;
}

const TheaterLeftRainbowVerseRailInner: React.FC<TheaterLeftRainbowVerseRailProps> = ({
  verses,
  activeVerseIdx,
  stageLayers,
  theme,
  isParallelDesktop,
  onSeekVerse,
  rainbowPlan,
  externalHoveredSlotIndex = null,
  externalHoverDragging = false,
  onHoverSlotChange,
  overrideHoveredSlotIndex,
  hidePreviewFromVerseIdx = null,
}) => {
  const railRef = useRef<HTMLElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const slotBtnRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  const [hoveredSlotIdx, setHoveredSlotIdx] = useState<number | null>(null);
  const [tooltipTopPx, setTooltipTopPx] = useState<number | null>(null);

  const plan = useMemo(
    () => rainbowPlan ?? buildRainbowRailSlots(verses.length, activeVerseIdx),
    [rainbowPlan, verses.length, activeVerseIdx]
  );

  const onHoverSlotChangeRef = useRef(onHoverSlotChange);
  onHoverSlotChangeRef.current = onHoverSlotChange;

  // Clear hover state cleanly ONLY when switching to another mantra
  useEffect(() => {
    setHoveredSlotIdx(null);
    setTooltipTopPx(null);
    onHoverSlotChangeRef.current?.(null);
  }, [verses]);

  const activeSlotIdx = useMemo(() => findActiveRainbowSlotIndex(plan), [plan]);

  // Gently keep active rainbow block inside viewport if the track overflows on shorter screens
  useEffect(() => {
    if (activeSlotIdx < 0) return;
    const btn = slotBtnRefs.current.get(activeSlotIdx);
    const track = trackRef.current;
    if (!btn || !track || track.scrollHeight <= track.clientHeight + 4) return;
    if (typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ block: 'nearest' });
    }
  }, [activeSlotIdx, activeVerseIdx, plan.slots.length]);

  const isExternalHover =
    overrideHoveredSlotIndex === undefined &&
    hoveredSlotIdx === null &&
    externalHoveredSlotIndex !== null &&
    externalHoveredSlotIndex !== undefined;

  const effectiveHoveredSlotIdx =
    overrideHoveredSlotIndex !== undefined
      ? overrideHoveredSlotIndex
      : hoveredSlotIdx !== null
        ? hoveredSlotIdx
        : externalHoveredSlotIndex ?? null;

  const hoverSource: 'override' | 'rail' | 'scrubber' | null =
    effectiveHoveredSlotIdx === null
      ? null
      : overrideHoveredSlotIndex !== undefined
        ? 'override'
        : hoveredSlotIdx !== null
          ? 'rail'
          : 'scrubber';

  const updateTooltipAnchor = useCallback((btnEl: HTMLButtonElement | null) => {
    const railEl = railRef.current;
    if (!btnEl || !railEl) return;
    const railRect = railEl.getBoundingClientRect();
    const btnRect = btnEl.getBoundingClientRect();
    if (railRect.height <= 0) return;
    const rawCenter = btnRect.top + btnRect.height / 2 - railRect.top;
    const edgePad = Math.min(32, railRect.height / 2);
    const clamped = Math.max(edgePad, Math.min(railRect.height - edgePad, rawCenter));
    setTooltipTopPx(clamped);
  }, []);

  // Keep tooltip anchored to whichever bar is hovered (directly on rail OR externally via bottom scrubber)
  useIsomorphicLayoutEffect(() => {
    if (effectiveHoveredSlotIdx === null) {
      setTooltipTopPx(null);
      return;
    }
    const btnEl = slotBtnRefs.current.get(effectiveHoveredSlotIdx) ?? null;
    if (!btnEl) return;
    const track = trackRef.current;
    if (track && isExternalHover && track.scrollHeight > track.clientHeight + 4) {
      const trackRect = track.getBoundingClientRect();
      const btnRect = btnEl.getBoundingClientRect();
      if (btnRect.top < trackRect.top + 8) {
        track.scrollTop -= trackRect.top + 8 - btnRect.top;
      } else if (btnRect.bottom > trackRect.bottom - 8) {
        track.scrollTop += btnRect.bottom - (trackRect.bottom - 8);
      }
    }
    updateTooltipAnchor(btnEl);
  }, [effectiveHoveredSlotIdx, isExternalHover, plan.slots.length, updateTooltipAnchor]);

  const hoveredSlot =
    effectiveHoveredSlotIdx !== null &&
    effectiveHoveredSlotIdx >= 0 &&
    effectiveHoveredSlotIdx < plan.slots.length
      ? plan.slots[effectiveHoveredSlotIdx]
      : null;

  const hoveredColor = useMemo(() => {
    if (!hoveredSlot) return null;
    return resolveRainbowSlotColor(hoveredSlot.slotIndex, plan.slots.length, theme);
  }, [hoveredSlot, plan.slots.length, theme]);

  const hoveredPreview = useMemo(() => {
    if (!hoveredSlot) return null;
    return buildRainbowVerseTooltipPreview(
      verses[hoveredSlot.verseIdx],
      hoveredSlot,
      verses.length,
      stageLayers,
      plan.totalChapters
    );
  }, [hoveredSlot, verses, stageLayers, plan.totalChapters]);

  if (plan.slots.length === 0) {
    return null;
  }

  const isChapterRail = Boolean(plan.isChapterMode);

  return (
    <nav
      ref={railRef}
      id="theater-rainbow-verse-rail"
      className={`theater-rainbow-verse-rail is-dot-rail is-density-${plan.density} ${isChapterRail ? 'is-chapter-rail' : ''} ${isParallelDesktop ? 'is-parallel-desktop' : 'is-stacked-mode'} ${hoveredSlot ? 'has-hover' : ''} ${isExternalHover && hoveredSlot ? 'is-synced-hover' : ''}`}
      aria-label={
        isChapterRail
          ? `经文章节导览（共 ${plan.totalChapters ?? plan.slots.length} 章 · ${verses.length} 句，悬停预览章节、点击直达）`
          : `经咒彩虹句段导览（共 ${verses.length} 句，悬停圆点展开横条预览、点击直达）`
      }
      data-total-verses={verses.length}
      data-slot-count={plan.slots.length}
      data-sampled={plan.isSampled ? 'true' : 'false'}
      data-chapter-mode={isChapterRail ? 'true' : undefined}
      data-rail-shape="dot-to-bar"
      data-hover-source={hoverSource ?? undefined}
      data-hovered-slot={hoveredSlot ? hoveredSlot.slotIndex : undefined}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseLeave={() => {
        setHoveredSlotIdx(null);
        setTooltipTopPx(null);
        onHoverSlotChange?.(null);
      }}
    >
      <div ref={trackRef} className="theater-rainbow-verse-track" role="list">
        {plan.slots.map((slot) => {
          const color = resolveRainbowSlotColor(slot.slotIndex, plan.slots.length, theme);
          const isHovered = effectiveHoveredSlotIdx === slot.slotIndex;
          const isNeighbor =
            effectiveHoveredSlotIdx !== null &&
            Math.abs(effectiveHoveredSlotIdx - slot.slotIndex) === 1;

          return (
            <button
              key={`rb-${slot.slotIndex}`}
              ref={(el) => {
                if (el) {
                  slotBtnRefs.current.set(slot.slotIndex, el);
                } else {
                  slotBtnRefs.current.delete(slot.slotIndex);
                }
              }}
              type="button"
              role="listitem"
              className={`theater-rainbow-block-btn ${slot.isActive ? 'is-active' : ''} ${isHovered ? 'is-hovered' : ''} ${isNeighbor ? 'is-neighbor' : ''}`}
              data-slot-index={slot.slotIndex}
              data-verse-idx={slot.verseIdx}
              data-hovered={isHovered ? 'true' : undefined}
              aria-current={slot.isActive ? 'true' : undefined}
              aria-label={
                slot.chapterTitle
                  ? `跳至 ${slot.chapterOrdinalLabel || ''} ${slot.chapterTitle}`.trim()
                  : `跳至第 ${slot.verseNumber} / ${verses.length} 句`
              }
              style={
                {
                  '--rb-color': color.fill,
                  '--rb-glow': color.glow,
                } as React.CSSProperties
              }
              onMouseEnter={(e) => {
                setHoveredSlotIdx(slot.slotIndex);
                onHoverSlotChange?.(slot.slotIndex);
                updateTooltipAnchor(e.currentTarget);
              }}
              onFocus={(e) => {
                setHoveredSlotIdx(slot.slotIndex);
                onHoverSlotChange?.(slot.slotIndex);
                updateTooltipAnchor(e.currentTarget);
              }}
              onBlur={() => {
                if (hoveredSlotIdx === slot.slotIndex) {
                  setHoveredSlotIdx(null);
                  onHoverSlotChange?.(null);
                }
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSeekVerse(isChapterRail && !slot.isActive ? slot.rangeStartIdx : slot.verseIdx);
              }}
            >
              <span className="theater-rainbow-block-bar" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {hoveredPreview && hoveredColor && !(isChapterRail && hoverSource === 'scrubber') && (
        <div
          id="theater-rainbow-verse-tooltip"
          className={`theater-rainbow-verse-tooltip ${isExternalHover ? 'is-from-scrubber' : ''} ${hoveredPreview.chapterTitle ? 'is-chapter-tooltip' : ''}`}
          role="tooltip"
          data-hover-source={hoverSource ?? undefined}
          style={
            {
              '--rb-tip-accent': hoveredColor.fill,
              '--rb-tip-badge-bg': hoveredColor.badgeBg,
              '--rb-tip-glow': hoveredColor.glow,
              top: tooltipTopPx !== null ? `${tooltipTopPx}px` : '50%',
            } as React.CSSProperties
          }
        >
          <div className="theater-rainbow-tip-head">
            <span className="theater-rainbow-tip-dot" aria-hidden="true" />
            <strong className="theater-rainbow-tip-num">
              {hoveredPreview.chapterTitle
                ? `${hoveredPreview.chapterOrdinalLabel || `第 ${(hoveredPreview.chapterIndex ?? 0) + 1} 章`}${hoveredPreview.chapterJuanLabel ? ` · ${hoveredPreview.chapterJuanLabel}` : ''}`
                : `第 ${hoveredPreview.verseNumber} / ${hoveredPreview.totalVerses} 句`}
            </strong>
            {hoveredPreview.chapterMantraCount && hoveredPreview.chapterMantraCount > 0 ? (
              <span className="theater-chapter-hover-mantra-badge">
                含 {hoveredPreview.chapterMantraCount} 咒
              </span>
            ) : null}
            {hoveredPreview.isActive && (
              <span className="theater-rainbow-tip-current">当前</span>
            )}
            <span className="theater-rainbow-tip-hint">
              {isExternalHover && externalHoverDragging ? '松手定位' : '点击跳至'}
            </span>
          </div>

          {hoveredPreview.chapterTitle && (
            <div className="theater-rainbow-tip-chapter-title">{hoveredPreview.chapterTitle}</div>
          )}

          {hoveredPreview.chapterMantraSummary && (
            <div className="theater-chapter-hover-mantras">
              咒：{hoveredPreview.chapterMantraSummary}
            </div>
          )}

          {hoveredPreview.rangeLabelZh && (
            <div className="theater-rainbow-tip-range">
              {hoveredPreview.rangeLabelZh}
              {hoveredPreview.chapterVerseCount
                ? ` · 共 ${hoveredPreview.chapterVerseCount} 句`
                : ''}
            </div>
          )}

          {hidePreviewFromVerseIdx !== null &&
          hoveredSlot &&
          hoveredSlot.verseIdx >= hidePreviewFromVerseIdx ? (
            <div className="theater-rainbow-tip-range">背诵模式已隐藏后续句内容</div>
          ) : hoveredPreview.chapterExcerpt ? (
            <div className="theater-rainbow-tip-lines">
              <div className="theater-rainbow-tip-line is-layer-classical">
                {hoveredPreview.chapterExcerpt}
              </div>
            </div>
          ) : (
            hoveredPreview.lines.length > 0 && (
              <div className="theater-rainbow-tip-lines">
                {hoveredPreview.lines.map((line) => (
                  <div
                    key={line.layerId}
                    className={`theater-rainbow-tip-line is-layer-${line.layerId} ${line.layerId === 'siddham' ? 'siddham-glyph' : ''}`}
                    data-tip-layer={line.layerId}
                  >
                    {line.layerId === 'phonetic' ? (
                      <PhoneticText text={line.text} />
                    ) : (
                      line.text
                    )}
                  </div>
                ))}
              </div>
            )
          )}
        </div>
      )}
    </nav>
  );
};

export const TheaterLeftRainbowVerseRail = React.memo(TheaterLeftRainbowVerseRailInner);
