import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DharaniVerse } from '../../types/kosaTypes';
import {
  buildRainbowRailSlots,
  buildRainbowSpectrumLinearGradient,
  findActiveRainbowSlotIndex,
  resolveRainbowSlotColor,
  resolveRainbowSlotIndexFromRatio,
  resolveRainbowSlotRatio,
  type RainbowRailPlan,
} from '../../core/theater/theaterRainbowRail';
import { usePlaybackProgressBar } from '../audio/usePlaybackSelector';

export interface TheaterBottomRainbowScrubberProps {
  verses: readonly DharaniVerse[];
  totalVerses: number;
  focusVerseIdx: number;
  isPlaying: boolean;
  theme: 'light' | 'dark';
  /** Shared rainbow slot plan (exact 1-to-1 parity with TheaterLeftRainbowVerseRail) */
  rainbowPlan?: RainbowRailPlan;
  /** Optional external hovered slot index (e.g. from hovering TheaterLeftRainbowVerseRail) */
  externalHoveredSlotIndex?: number | null;
  /** Optional deterministic hovered slot index override for SSR / unit tests */
  overrideHoveredSlotIndex?: number | null;
  /** Notifies parent when the user hovers/drags over a rainbow dot (or leaves -> null) */
  onHoverSlotChange?: (slotIndex: number | null) => void;
  /** Notifies parent when pointer drag begins / ends */
  onDragStateChange?: (isDragging: boolean) => void;
  /** Live stage content switch while dragging across rainbow dots (or null when drag ends) */
  onScrubPreview?: (verseIdx: number | null) => void;
  /** Commits switching to the corresponding verse on click / drag release / keyboard seek */
  onSeekVerse: (verseIdx: number) => void;
}

/**
 * Video-grade bottom playback progress bar embedded with 1-to-1 rainbow progress dots.
 * - Hovering any rainbow dot (or sliding along the bar) selects the matching horizontal bar
 *   on TheaterLeftRainbowVerseRail and displays the sentence preview card there (zero duplicate
 *   bottom tooltip).
 * - Clicking or dragging across rainbow dots live-switches the stage content and commits the
 *   selected verse on release.
 */
const TheaterBottomRainbowScrubberInner: React.FC<TheaterBottomRainbowScrubberProps> = ({
  verses,
  totalVerses,
  focusVerseIdx,
  isPlaying,
  theme,
  rainbowPlan,
  externalHoveredSlotIndex = null,
  overrideHoveredSlotIndex,
  onHoverSlotChange,
  onDragStateChange,
  onScrubPreview,
  onSeekVerse,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const intraFillRef = useRef<HTMLDivElement | null>(null);
  const draggingSlotRef = useRef<number | null>(null);

  const [draggingSlotIdx, setDraggingSlotIdx] = useState<number | null>(null);
  const [localHoveredSlotIdx, setLocalHoveredSlotIdx] = useState<number | null>(null);

  usePlaybackProgressBar(intraFillRef, {
    active: isPlaying,
    minFraction: 0.02,
    fallbackFraction: 0,
  });

  const safeTotal = Math.max(1, totalVerses);

  const plan = useMemo(
    () => rainbowPlan ?? buildRainbowRailSlots(totalVerses, focusVerseIdx),
    [rainbowPlan, totalVerses, focusVerseIdx]
  );

  // Cleanly reset transient hover/drag state when switching to a different mantra
  useEffect(() => {
    draggingSlotRef.current = null;
    setDraggingSlotIdx(null);
    setLocalHoveredSlotIdx(null);
    onDragStateChange?.(false);
    onHoverSlotChange?.(null);
  }, [verses, onDragStateChange, onHoverSlotChange]);

  const activeSlotIdx = useMemo(() => findActiveRainbowSlotIndex(plan), [plan]);
  const effectiveActiveSlotIdx =
    draggingSlotIdx !== null ? draggingSlotIdx : Math.max(0, activeSlotIdx);

  const effectiveHoveredSlotIdx =
    overrideHoveredSlotIndex !== undefined
      ? overrideHoveredSlotIndex
      : draggingSlotIdx !== null
        ? draggingSlotIdx
        : localHoveredSlotIdx !== null
          ? localHoveredSlotIdx
          : externalHoveredSlotIndex;

  const activeSlot = plan.slots[effectiveActiveSlotIdx] ?? null;
  const effectiveVerseIdx = activeSlot ? activeSlot.verseIdx : focusVerseIdx;

  const macroRatio =
    plan.slots.length <= 1
      ? isPlaying
        ? 1
        : 0
      : resolveRainbowSlotRatio(effectiveActiveSlotIdx, plan.slots.length);

  const hoverRatio =
    effectiveHoveredSlotIdx !== null && plan.slots.length > 1
      ? resolveRainbowSlotRatio(effectiveHoveredSlotIdx, plan.slots.length)
      : null;

  const spectrumGradient = useMemo(() => buildRainbowSpectrumLinearGradient(theme), [theme]);

  const computeSlotIdxFromEvent = useCallback(
    (clientX: number, target?: EventTarget | null): number => {
      if (plan.slots.length <= 1) return 0;
      const rect = trackRef.current?.getBoundingClientRect();
      if (rect && rect.width > 0) {
        const ratio = (clientX - rect.left) / rect.width;
        return resolveRainbowSlotIndexFromRatio(ratio, plan.slots.length);
      }
      // Fallback for synthetic events without layout metrics (e.g. unit tests)
      const el = target instanceof Element ? target.closest('[data-slot-index]') : null;
      const attr = el?.getAttribute('data-slot-index');
      if (attr !== null && attr !== undefined) {
        const parsed = Number(attr);
        if (Number.isInteger(parsed) && parsed >= 0 && parsed < plan.slots.length) {
          return parsed;
        }
      }
      return Math.max(0, activeSlotIdx);
    },
    [plan.slots.length, activeSlotIdx]
  );

  const handlePointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
    if (plan.slots.length === 0 || e.pointerType === 'touch') return;
    if (draggingSlotRef.current !== null) return;
    const slotIdx = computeSlotIdxFromEvent(e.clientX, e.target);
    setLocalHoveredSlotIdx(slotIdx);
    onHoverSlotChange?.(slotIdx);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    if (plan.slots.length === 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const slotIdx = computeSlotIdxFromEvent(e.clientX, e.target);
    const slot = plan.slots[slotIdx];
    if (!slot) return;
    draggingSlotRef.current = slotIdx;
    setDraggingSlotIdx(slotIdx);
    setLocalHoveredSlotIdx(slotIdx);
    onDragStateChange?.(true);
    onHoverSlotChange?.(slotIdx);
    onScrubPreview?.(slot.verseIdx);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (plan.slots.length === 0) return;
    if (draggingSlotRef.current !== null) {
      e.stopPropagation();
      const slotIdx = computeSlotIdxFromEvent(e.clientX, e.target);
      const slot = plan.slots[slotIdx];
      if (!slot) return;
      if (draggingSlotRef.current !== slotIdx) {
        draggingSlotRef.current = slotIdx;
        setDraggingSlotIdx(slotIdx);
        setLocalHoveredSlotIdx(slotIdx);
        onHoverSlotChange?.(slotIdx);
        onScrubPreview?.(slot.verseIdx);
      }
      return;
    }

    if (e.pointerType === 'touch') return;
    const slotIdx = computeSlotIdxFromEvent(e.clientX, e.target);
    if (localHoveredSlotIdx !== slotIdx) {
      setLocalHoveredSlotIdx(slotIdx);
      onHoverSlotChange?.(slotIdx);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingSlotRef.current === null) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
    const finalSlotIdx = computeSlotIdxFromEvent(e.clientX, e.target);
    const finalSlot = plan.slots[finalSlotIdx];

    draggingSlotRef.current = null;
    setDraggingSlotIdx(null);
    onDragStateChange?.(false);
    onScrubPreview?.(null);

    // Keep left-rail preview active after release only if mouse pointer remains over the scrubber
    let pointerStillInside = false;
    if (e.pointerType === 'mouse' && wrapRef.current) {
      const rect = wrapRef.current.getBoundingClientRect();
      pointerStillInside =
        rect.width > 0 &&
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
    }

    if (pointerStillInside) {
      setLocalHoveredSlotIdx(finalSlotIdx);
      onHoverSlotChange?.(finalSlotIdx);
    } else {
      setLocalHoveredSlotIdx(null);
      onHoverSlotChange?.(null);
    }

    if (finalSlot) {
      onSeekVerse(finalSlot.verseIdx);
    }
  };

  const handlePointerCancel = () => {
    draggingSlotRef.current = null;
    setDraggingSlotIdx(null);
    setLocalHoveredSlotIdx(null);
    onDragStateChange?.(false);
    onScrubPreview?.(null);
    onHoverSlotChange?.(null);
  };

  const handlePointerLeave = () => {
    if (draggingSlotRef.current !== null) return;
    setLocalHoveredSlotIdx(null);
    onHoverSlotChange?.(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (plan.slots.length <= 1) return;
    let nextSlotIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      nextSlotIdx = Math.min(plan.slots.length - 1, effectiveActiveSlotIdx + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      nextSlotIdx = Math.max(0, effectiveActiveSlotIdx - 1);
    } else if (e.key === 'Home') {
      nextSlotIdx = 0;
    } else if (e.key === 'End') {
      nextSlotIdx = plan.slots.length - 1;
    }
    if (nextSlotIdx === null) return;
    e.preventDefault();
    e.stopPropagation();
    const targetSlot = plan.slots[nextSlotIdx];
    if (targetSlot) {
      onSeekVerse(targetSlot.verseIdx);
    }
  };

  return (
    <div
      ref={wrapRef}
      id="theater-video-scrubber"
      className={`theater-scrubber-wrap is-rainbow-scrubber is-density-${plan.density} ${draggingSlotIdx !== null ? 'is-dragging' : ''} ${effectiveHoveredSlotIdx !== null ? 'has-hover' : ''}`}
      role="slider"
      aria-label="咒句彩虹进度条（悬停左侧同步预览，点击或拖动彩虹点切换句段）"
      aria-valuemin={1}
      aria-valuemax={safeTotal}
      aria-valuenow={effectiveVerseIdx + 1}
      data-total-verses={totalVerses}
      data-slot-count={plan.slots.length}
      data-sampled={plan.isSampled ? 'true' : 'false'}
      data-active-slot={plan.slots.length > 0 ? effectiveActiveSlotIdx : undefined}
      data-hovered-slot={effectiveHoveredSlotIdx !== null ? effectiveHoveredSlotIdx : undefined}
      tabIndex={0}
      onClick={(e) => e.stopPropagation()}
      onPointerEnter={handlePointerEnter}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={handlePointerLeave}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={trackRef}
        className="theater-scrubber-track"
        style={
          {
            '--scrubber-rainbow-gradient': spectrumGradient,
          } as React.CSSProperties
        }
      >
        {plan.slots.length > 1 ? (
          <>
            {hoverRatio !== null && hoverRatio > macroRatio && (
              <div
                className="theater-scrubber-hover-fill"
                aria-hidden="true"
                style={
                  {
                    '--scrubber-hover-pct': `${hoverRatio * 100}%`,
                  } as React.CSSProperties
                }
              />
            )}
            <div
              className="theater-scrubber-fill is-rainbow-fill"
              aria-hidden="true"
              style={
                {
                  '--scrubber-progress-pct': `${macroRatio * 100}%`,
                } as React.CSSProperties
              }
            />
          </>
        ) : (
          <div
            ref={intraFillRef}
            className="theater-scrubber-fill is-gpu is-rainbow-fill"
            aria-hidden="true"
            style={{ transform: 'scaleX(0)' }}
          />
        )}

        {plan.slots.length > 0 && (
          <div className="theater-scrubber-dots-layer" aria-hidden="true">
            {plan.slots.map((slot) => {
              const color = resolveRainbowSlotColor(slot.slotIndex, plan.slots.length, theme);
              const ratio = resolveRainbowSlotRatio(slot.slotIndex, plan.slots.length);
              const isActive = slot.slotIndex === effectiveActiveSlotIdx;
              const isPassed = slot.slotIndex < effectiveActiveSlotIdx;
              const isHovered = effectiveHoveredSlotIdx === slot.slotIndex;
              const isNeighbor =
                effectiveHoveredSlotIdx !== null &&
                Math.abs(effectiveHoveredSlotIdx - slot.slotIndex) === 1;

              return (
                <span
                  key={`scrubber-rb-${slot.slotIndex}`}
                  className={`theater-scrubber-rainbow-dot ${isActive ? 'is-active' : ''} ${isPassed ? 'is-passed' : ''} ${isHovered ? 'is-hovered' : ''} ${isNeighbor ? 'is-neighbor' : ''}`}
                  data-slot-index={slot.slotIndex}
                  data-verse-idx={slot.verseIdx}
                  data-active={isActive ? 'true' : undefined}
                  data-hovered={isHovered ? 'true' : undefined}
                  style={
                    {
                      left: `${ratio * 100}%`,
                      '--rb-color': color.fill,
                      '--rb-glow': color.glow,
                    } as React.CSSProperties
                  }
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export const TheaterBottomRainbowScrubber = React.memo(TheaterBottomRainbowScrubberInner);
