import '../../styles/mobileProgressBar.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DharaniVerse } from '../../types/kosaTypes';
import {
  buildRainbowRailSlots,
  buildRainbowScrubberSegments,
  findActiveRainbowSlotIndex,
  resolveActiveSlotProgressSpan,
  resolveRainbowSegmentIndexFromRatio,
  resolveRainbowSlotColor,
  type RainbowRailPlan,
} from '../../core/theater/theaterRainbowRail';
import {
  getPlaybackProgressSafe,
  subscribePlaybackProgressSafe,
} from '../audio/usePlaybackSelector';

export type TheaterBottomScrubberPracticeMode = 'listen' | 'chant' | 'recite';

export interface TheaterBottomRainbowScrubberProps {
  verses: readonly DharaniVerse[];
  totalVerses: number;
  focusVerseIdx: number;
  isPlaying: boolean;
  theme: 'light' | 'dark';
  /** Active practice mode ('listen' = 持诵, 'chant' = 念诵, 'recite' = 背诵) */
  practiceMode?: TheaterBottomScrubberPracticeMode;
  /**
   * Optional normalized intra-verse completion fraction (0..1) used when audio playback
   * is not driving the active segment fill (e.g. Chanting syllable/sub-line progress,
   * Recitation memorization/recall progress, or multi-segment paused reading).
   */
  intraVerseProgress?: number | null;
  /** Shared rainbow slot plan (exact 1-to-1 parity with TheaterLeftRainbowVerseRail) */
  rainbowPlan?: RainbowRailPlan;
  /** Optional external hovered slot index (e.g. from hovering TheaterLeftRainbowVerseRail) */
  externalHoveredSlotIndex?: number | null;
  /** Optional deterministic hovered slot index override for SSR / unit tests */
  overrideHoveredSlotIndex?: number | null;
  /** Notifies parent when the user hovers/drags over a rainbow segment (or leaves -> null) */
  onHoverSlotChange?: (slotIndex: number | null) => void;
  /** Notifies parent when pointer drag begins / ends */
  onDragStateChange?: (isDragging: boolean) => void;
  /** Live stage content switch while dragging across rainbow bars (or null when drag ends) */
  onScrubPreview?: (verseIdx: number | null) => void;
  /** Commits switching to the corresponding verse on click / drag release / keyboard seek */
  onSeekVerse: (verseIdx: number) => void;
}

/**
 * Duration-weighted multi-colored horizontal rainbow progress scrubber.
 * - Rendered across all Theater practice modes (持诵 / 念诵 / 背诵) so mobile & desktop
 *   always have a responsive bottom progress bar.
 * - Each colored horizontal bar segment represents the chanting duration and content of its
 *   corresponding sentence (or sampled sentence range), matched 1-to-1 with the left rainbow rail.
 * - While playing audio, the active segment smoothly fills left-to-right on the GPU compositor
 *   with zero React re-renders; during 念诵 / 背诵, it smoothly tracks intra-verse syllable &
 *   sub-line progress.
 * - Clicking or dragging across segments switches stage content and seeks on release.
 */
const TheaterBottomRainbowScrubberInner: React.FC<TheaterBottomRainbowScrubberProps> = ({
  verses,
  totalVerses,
  focusVerseIdx,
  isPlaying,
  theme,
  practiceMode,
  intraVerseProgress,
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
  const activeFillRef = useRef<HTMLSpanElement | null>(null);
  const draggingSlotRef = useRef<number | null>(null);

  const [draggingSlotIdx, setDraggingSlotIdx] = useState<number | null>(null);
  const [localHoveredSlotIdx, setLocalHoveredSlotIdx] = useState<number | null>(null);

  const safeTotal = Math.max(1, totalVerses);

  const plan = useMemo(
    () => rainbowPlan ?? buildRainbowRailSlots(totalVerses, focusVerseIdx),
    [rainbowPlan, totalVerses, focusVerseIdx]
  );

  const segments = useMemo(
    () => buildRainbowScrubberSegments(plan, verses),
    [plan, verses]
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

  const activeSpan = useMemo(
    () => resolveActiveSlotProgressSpan(activeSlot, focusVerseIdx, verses),
    [activeSlot, focusVerseIdx, verses]
  );

  const liveProgressActive = isPlaying && draggingSlotIdx === null;

  const staticIntraFraction = useMemo<number | null>(() => {
    if (
      draggingSlotIdx !== null ||
      intraVerseProgress === null ||
      intraVerseProgress === undefined ||
      !Number.isFinite(intraVerseProgress)
    ) {
      return null;
    }
    const vp = Math.min(1, Math.max(0, intraVerseProgress));
    const intraFill = vp >= 0.999 ? 1 : 0.14 + 0.86 * vp;
    return Math.min(
      1,
      Math.max(0.14, activeSpan.baseFraction + activeSpan.verseSpanFraction * intraFill)
    );
  }, [draggingSlotIdx, intraVerseProgress, activeSpan.baseFraction, activeSpan.verseSpanFraction]);

  // Bind GPU compositor scaleX animation directly to the active horizontal bar during playback
  useEffect(() => {
    const el = activeFillRef.current;
    if (!el) return;

    if (!liveProgressActive) {
      el.style.transform =
        staticIntraFraction !== null
          ? `scaleX(${staticIntraFraction.toFixed(4)})`
          : 'scaleX(1)';
      return;
    }

    const applyProgress = (rawVerseProgress: number) => {
      const node = activeFillRef.current;
      if (!node) return;
      const vp = Math.min(1, Math.max(0, Number.isFinite(rawVerseProgress) ? rawVerseProgress : 0));
      const fraction = Math.min(
        1,
        Math.max(0.06, activeSpan.baseFraction + activeSpan.verseSpanFraction * vp)
      );
      node.style.transform = `scaleX(${fraction.toFixed(4)})`;
    };

    const current = getPlaybackProgressSafe();
    applyProgress(current.verseProgress);

    return subscribePlaybackProgressSafe((snap) => {
      applyProgress(snap.verseProgress);
    });
  }, [
    liveProgressActive,
    effectiveActiveSlotIdx,
    activeSpan.baseFraction,
    activeSpan.verseSpanFraction,
    staticIntraFraction,
  ]);

  const computeSlotIdxFromEvent = useCallback(
    (clientX: number, target?: EventTarget | null): number => {
      if (segments.length <= 1) return 0;

      // 1. Direct pointer hit on a segment element while not pointer-captured
      if (draggingSlotRef.current === null && target instanceof Element) {
        const segEl = target.closest('[data-slot-index]');
        const attr = segEl?.getAttribute('data-slot-index');
        if (attr !== null && attr !== undefined) {
          const parsed = Number(attr);
          if (Number.isInteger(parsed) && parsed >= 0 && parsed < segments.length) {
            return parsed;
          }
        }
      }

      // 2. Pixel-exact geometry match against rendered duration-weighted segment bars
      const trackEl = trackRef.current;
      if (trackEl) {
        const trackRect = trackEl.getBoundingClientRect();
        if (trackRect.width > 0) {
          const localX = clientX - trackRect.left;
          if (localX <= 0) return 0;
          if (localX >= trackRect.width) return segments.length - 1;

          const children = trackEl.children;
          if (children.length === segments.length) {
            let nearestIdx = 0;
            let nearestDist = Number.POSITIVE_INFINITY;
            for (let i = 0; i < children.length; i++) {
              const child = children[i] as HTMLElement;
              const left = child.offsetLeft;
              const width = child.offsetWidth;
              if (width > 0) {
                const right = left + width;
                if (localX >= left && localX <= right) {
                  return i;
                }
                const center = left + width / 2;
                const dist = Math.abs(localX - center);
                if (dist < nearestDist) {
                  nearestDist = dist;
                  nearestIdx = i;
                }
              }
            }
            if (nearestDist < Number.POSITIVE_INFINITY) {
              return nearestIdx;
            }
          }

          return resolveRainbowSegmentIndexFromRatio(segments, localX / trackRect.width);
        }
      }

      return Math.max(0, activeSlotIdx);
    },
    [segments, activeSlotIdx]
  );

  const handlePointerEnter = (e: React.PointerEvent<HTMLDivElement>) => {
    if (segments.length === 0 || e.pointerType === 'touch') return;
    if (draggingSlotRef.current !== null) return;
    const slotIdx = computeSlotIdxFromEvent(e.clientX, e.target);
    setLocalHoveredSlotIdx(slotIdx);
    onHoverSlotChange?.(slotIdx);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    if (segments.length === 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const slotIdx = computeSlotIdxFromEvent(e.clientX, e.target);
    const seg = segments[slotIdx];
    if (!seg) return;
    draggingSlotRef.current = slotIdx;
    setDraggingSlotIdx(slotIdx);
    setLocalHoveredSlotIdx(slotIdx);
    onDragStateChange?.(true);
    onHoverSlotChange?.(slotIdx);
    onScrubPreview?.(seg.slot.verseIdx);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (segments.length === 0) return;
    if (draggingSlotRef.current !== null) {
      e.stopPropagation();
      const slotIdx = computeSlotIdxFromEvent(e.clientX, e.target);
      const seg = segments[slotIdx];
      if (!seg) return;
      if (draggingSlotRef.current !== slotIdx) {
        draggingSlotRef.current = slotIdx;
        setDraggingSlotIdx(slotIdx);
        setLocalHoveredSlotIdx(slotIdx);
        onHoverSlotChange?.(slotIdx);
        onScrubPreview?.(seg.slot.verseIdx);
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
    const finalSeg = segments[finalSlotIdx];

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

    if (finalSeg) {
      onSeekVerse(finalSeg.slot.verseIdx);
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
    if (segments.length <= 1) return;
    let nextSlotIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      nextSlotIdx = Math.min(segments.length - 1, effectiveActiveSlotIdx + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      nextSlotIdx = Math.max(0, effectiveActiveSlotIdx - 1);
    } else if (e.key === 'Home') {
      nextSlotIdx = 0;
    } else if (e.key === 'End') {
      nextSlotIdx = segments.length - 1;
    }
    if (nextSlotIdx === null) return;
    e.preventDefault();
    e.stopPropagation();
    const targetSeg = segments[nextSlotIdx];
    if (targetSeg) {
      onSeekVerse(targetSeg.slot.verseIdx);
    }
  };

  return (
    <div
      ref={wrapRef}
      id="theater-video-scrubber"
      className={`theater-scrubber-wrap is-rainbow-scrubber is-segmented-bars is-density-${plan.density} ${practiceMode ? `is-mode-${practiceMode}` : ''} ${draggingSlotIdx !== null ? 'is-dragging' : ''} ${effectiveHoveredSlotIdx !== null ? 'has-hover' : ''} ${liveProgressActive ? 'is-playing' : ''}`}
      role="slider"
      aria-label="咒句彩虹分段进度条（每段横条对应单句时长与内容，悬停左侧展开预览，点击或拖动切换）"
      aria-valuemin={1}
      aria-valuemax={safeTotal}
      aria-valuenow={effectiveVerseIdx + 1}
      data-practice-mode={practiceMode}
      data-total-verses={totalVerses}
      data-slot-count={segments.length}
      data-sampled={plan.isSampled ? 'true' : 'false'}
      data-active-slot={segments.length > 0 ? effectiveActiveSlotIdx : undefined}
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
      <div ref={trackRef} className="theater-scrubber-segments-track" aria-hidden="true">
        {segments.map((seg) => {
          const { slot } = seg;
          const color = resolveRainbowSlotColor(slot.slotIndex, segments.length, theme);
          const isActive = slot.slotIndex === effectiveActiveSlotIdx;
          const isPassed = slot.slotIndex < effectiveActiveSlotIdx;
          const isHovered = effectiveHoveredSlotIdx === slot.slotIndex;
          const isNeighbor =
            effectiveHoveredSlotIdx !== null &&
            Math.abs(effectiveHoveredSlotIdx - slot.slotIndex) === 1;
          const showStaticIntraFill =
            isActive && !liveProgressActive && !isHovered && staticIntraFraction !== null;

          return (
            <span
              key={`scrubber-seg-${slot.slotIndex}`}
              className={`theater-scrubber-segment ${isActive ? 'is-active' : ''} ${isPassed ? 'is-passed' : ''} ${isHovered ? 'is-hovered' : ''} ${isNeighbor ? 'is-neighbor' : ''}`}
              data-slot-index={slot.slotIndex}
              data-verse-idx={slot.verseIdx}
              data-duration-weight={seg.weight}
              data-active={isActive ? 'true' : undefined}
              data-hovered={isHovered ? 'true' : undefined}
              style={
                {
                  flexGrow: seg.weight,
                  '--rb-color': color.fill,
                  '--rb-track-bg': color.trackBg,
                  '--rb-glow': color.glow,
                } as React.CSSProperties
              }
            >
              <span className="theater-scrubber-segment-bar">
                <span
                  ref={isActive ? activeFillRef : undefined}
                  className={`theater-scrubber-segment-fill ${isActive && liveProgressActive ? 'is-live-fill' : ''}`}
                  data-intra-fill={
                    showStaticIntraFill ? staticIntraFraction.toFixed(3) : undefined
                  }
                  style={
                    showStaticIntraFill
                      ? { transform: `scaleX(${staticIntraFraction.toFixed(4)})` }
                      : undefined
                  }
                />
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
};

export const TheaterBottomRainbowScrubber = React.memo(TheaterBottomRainbowScrubberInner);
