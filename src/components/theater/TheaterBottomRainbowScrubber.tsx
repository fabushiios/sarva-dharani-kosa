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
import {
  getHanProgressSafe,
  subscribeHanProgressSafe,
} from '../audio/useHanPlaybackSelector';

export type TheaterBottomScrubberPracticeMode = 'listen' | 'chant' | 'recite';

export interface TheaterBottomRainbowScrubberProps {
  verses: readonly DharaniVerse[];
  totalVerses: number;
  focusVerseIdx: number;
  isPlaying: boolean;
  /** Audio progress stream source ('sanskrit' default, or 'han' for 48kHz Matcha-Vocos Chinese cards) */
  progressSource?: 'sanskrit' | 'han';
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
  /** Optional chapter-specific selection callback when clicking/dragging chapter segments */
  onSelectChapter?: (chapterIndex: number, targetVerseIdx: number) => void;
}

/**
 * Duration-weighted multi-colored horizontal rainbow progress scrubber.
 * - Rendered across all Theater practice modes (持诵 / 念诵 / 背诵) so mobile & desktop
 *   always have a responsive bottom progress bar.
 * - For multi-chapter sutras (e.g.《华严经》40章,《法华经》30章,《楞严经》11章), switches into
 *   Douyin-style Chapter Mode (`is-chapter-scrubber`) where every horizontal segment bar IS
 *   one canonical chapter, with floating hover/touch-scrub chapter preview and instant switching.
 * - For short/medium mantras, each colored horizontal bar segment represents the chanting
 *   duration and content of its corresponding sentence, matched 1-to-1 with the left rainbow rail.
 * - While playing audio, the active segment smoothly fills left-to-right on the GPU compositor
 *   with zero React re-renders.
 */
const TheaterBottomRainbowScrubberInner: React.FC<TheaterBottomRainbowScrubberProps> = ({
  verses,
  totalVerses,
  focusVerseIdx,
  isPlaying,
  progressSource = 'sanskrit',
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
  onSelectChapter,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const activeFillRef = useRef<HTMLSpanElement | null>(null);
  const draggingSlotRef = useRef<number | null>(null);
  const dragInitialSlotRef = useRef<number | null>(null);
  const dragStartClientXRef = useRef<number | null>(null);
  const dragDidCrossSegmentsRef = useRef<boolean>(false);

  const [draggingSlotIdx, setDraggingSlotIdx] = useState<number | null>(null);
  const [localHoveredSlotIdx, setLocalHoveredSlotIdx] = useState<number | null>(null);
  const [intraScrubVerseIdx, setIntraScrubVerseIdx] = useState<number | null>(null);

  const safeTotal = Math.max(1, totalVerses);

  const plan = useMemo(
    () => rainbowPlan ?? buildRainbowRailSlots(totalVerses, focusVerseIdx),
    [rainbowPlan, totalVerses, focusVerseIdx]
  );

  const isChapterMode = Boolean(plan.isChapterMode);

  const segments = useMemo(
    () => buildRainbowScrubberSegments(plan, verses),
    [plan, verses]
  );

  const onDragStateChangeRef = useRef(onDragStateChange);
  const onHoverSlotChangeRef = useRef(onHoverSlotChange);
  onDragStateChangeRef.current = onDragStateChange;
  onHoverSlotChangeRef.current = onHoverSlotChange;

  // Cleanly reset transient hover/drag state ONLY when switching to a different mantra
  useEffect(() => {
    draggingSlotRef.current = null;
    dragInitialSlotRef.current = null;
    dragStartClientXRef.current = null;
    dragDidCrossSegmentsRef.current = false;
    setDraggingSlotIdx(null);
    setLocalHoveredSlotIdx(null);
    setIntraScrubVerseIdx(null);
    onDragStateChangeRef.current?.(false);
    onHoverSlotChangeRef.current?.(null);
  }, [verses]);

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
    if (draggingSlotIdx !== null) return null;
    if (
      intraVerseProgress !== null &&
      intraVerseProgress !== undefined &&
      Number.isFinite(intraVerseProgress)
    ) {
      const vp = Math.min(1, Math.max(0, intraVerseProgress));
      const intraFill = vp >= 0.999 ? 1 : 0.14 + 0.86 * vp;
      return Math.min(
        1,
        Math.max(0.14, activeSpan.baseFraction + activeSpan.verseSpanFraction * intraFill)
      );
    }
    // In paused Chapter Mode, visibly show how far into the active chapter we currently are
    if (isChapterMode && activeSlot && activeSlot.rangeEndIdx > activeSlot.rangeStartIdx) {
      return Math.min(1, Math.max(0.08, activeSpan.baseFraction + activeSpan.verseSpanFraction));
    }
    return null;
  }, [
    draggingSlotIdx,
    intraVerseProgress,
    activeSpan.baseFraction,
    activeSpan.verseSpanFraction,
    isChapterMode,
    activeSlot,
  ]);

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

    if (progressSource === 'han') {
      const current = getHanProgressSafe();
      applyProgress(current.progressFraction);
      return subscribeHanProgressSafe((snap) => {
        applyProgress(snap.progressFraction);
      });
    }

    const current = getPlaybackProgressSafe();
    applyProgress(current.verseProgress);

    return subscribePlaybackProgressSafe((snap) => {
      applyProgress(snap.verseProgress);
    });
  }, [
    liveProgressActive,
    progressSource,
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

  const computeIntraChapterVerse = useCallback(
    (slotIdx: number, clientX: number): number | null => {
      const seg = segments[slotIdx];
      if (!seg || seg.slot.rangeEndIdx <= seg.slot.rangeStartIdx) return null;
      const trackEl = trackRef.current;
      if (!trackEl) return null;
      const trackRect = trackEl.getBoundingClientRect();
      if (trackRect.width <= 0) return null;
      const child = trackEl.children[slotIdx] as HTMLElement | undefined;
      let segLeft = trackRect.left + seg.startRatio * trackRect.width;
      let segWidth = Math.max(1, seg.widthRatio * trackRect.width);
      if (child && child.offsetWidth > 0) {
        segLeft = trackRect.left + child.offsetLeft;
        segWidth = child.offsetWidth;
      }
      if (segWidth < 18) return null;
      const localRatio = Math.max(0, Math.min(1, (clientX - segLeft) / segWidth));
      const span = seg.slot.rangeEndIdx - seg.slot.rangeStartIdx;
      return seg.slot.rangeStartIdx + Math.round(localRatio * span);
    },
    [segments]
  );

  const resolveChapterTargetVerse = useCallback(
    (slotIdx: number, clientX: number, allowIntraActiveChapter: boolean): number => {
      const seg = segments[slotIdx];
      if (!seg) return focusVerseIdx;
      if (!isChapterMode) return seg.slot.verseIdx;
      // Clicking/selecting a different chapter always starts cleanly at the chapter beginning.
      // Dragging horizontally inside the already-active wide chapter allows precise intra-chapter scrub.
      if (allowIntraActiveChapter && slotIdx === activeSlotIdx) {
        const intra = computeIntraChapterVerse(slotIdx, clientX);
        if (intra !== null) return intra;
      }
      return seg.slot.rangeStartIdx;
    },
    [segments, focusVerseIdx, isChapterMode, activeSlotIdx, computeIntraChapterVerse]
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
    dragInitialSlotRef.current = slotIdx;
    dragStartClientXRef.current = e.clientX;
    dragDidCrossSegmentsRef.current = false;
    setDraggingSlotIdx(slotIdx);
    setLocalHoveredSlotIdx(slotIdx);
    onDragStateChange?.(true);
    onHoverSlotChange?.(slotIdx);
    const previewVerse = isChapterMode ? seg.slot.rangeStartIdx : seg.slot.verseIdx;
    setIntraScrubVerseIdx(isChapterMode ? previewVerse : null);
    onScrubPreview?.(previewVerse);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (segments.length === 0) return;
    if (draggingSlotRef.current !== null) {
      e.stopPropagation();
      const slotIdx = computeSlotIdxFromEvent(e.clientX, e.target);
      const seg = segments[slotIdx];
      if (!seg) return;
      const movedPx =
        dragStartClientXRef.current !== null ? Math.abs(e.clientX - dragStartClientXRef.current) : 0;
      if (draggingSlotRef.current !== slotIdx) {
        dragDidCrossSegmentsRef.current = true;
        draggingSlotRef.current = slotIdx;
        setDraggingSlotIdx(slotIdx);
        setLocalHoveredSlotIdx(slotIdx);
        onHoverSlotChange?.(slotIdx);
        const previewVerse = isChapterMode ? seg.slot.rangeStartIdx : seg.slot.verseIdx;
        setIntraScrubVerseIdx(isChapterMode ? previewVerse : null);
        onScrubPreview?.(previewVerse);
      } else if (
        isChapterMode &&
        !dragDidCrossSegmentsRef.current &&
        slotIdx === activeSlotIdx &&
        movedPx >= 10
      ) {
        const intra = computeIntraChapterVerse(slotIdx, e.clientX);
        if (intra !== null && intra !== intraScrubVerseIdx) {
          setIntraScrubVerseIdx(intra);
          onScrubPreview?.(intra);
        }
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
    const movedPx =
      dragStartClientXRef.current !== null ? Math.abs(e.clientX - dragStartClientXRef.current) : 0;
    const allowIntra =
      isChapterMode &&
      !dragDidCrossSegmentsRef.current &&
      finalSlotIdx === activeSlotIdx &&
      movedPx >= 10;
    const targetVerseIdx = resolveChapterTargetVerse(finalSlotIdx, e.clientX, allowIntra);

    draggingSlotRef.current = null;
    dragInitialSlotRef.current = null;
    dragStartClientXRef.current = null;
    dragDidCrossSegmentsRef.current = false;
    setDraggingSlotIdx(null);
    setIntraScrubVerseIdx(null);
    onDragStateChange?.(false);
    onScrubPreview?.(null);

    // Keep preview active after release only if mouse pointer remains over the scrubber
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
      if (isChapterMode && typeof finalSeg.slot.chapterIndex === 'number' && onSelectChapter) {
        onSelectChapter(finalSeg.slot.chapterIndex, targetVerseIdx);
      } else {
        onSeekVerse(targetVerseIdx);
      }
    }
  };

  const handlePointerCancel = () => {
    draggingSlotRef.current = null;
    dragInitialSlotRef.current = null;
    dragStartClientXRef.current = null;
    dragDidCrossSegmentsRef.current = false;
    setDraggingSlotIdx(null);
    setLocalHoveredSlotIdx(null);
    setIntraScrubVerseIdx(null);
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
      const targetVerse = isChapterMode ? targetSeg.slot.rangeStartIdx : targetSeg.slot.verseIdx;
      if (isChapterMode && typeof targetSeg.slot.chapterIndex === 'number' && onSelectChapter) {
        onSelectChapter(targetSeg.slot.chapterIndex, targetVerse);
      } else {
        onSeekVerse(targetVerse);
      }
    }
  };

  // Floating chapter preview card shown above hovered/dragged chapter bar (Chapter Mode only!).
  // Only triggered by direct hover/drag on the bottom horizontal bar (or test override),
  // so hovering the left vertical rail displays ONLY the left rail's own chapter card (no duplicate!).
  const directScrubberHoverIdx =
    overrideHoveredSlotIndex !== undefined
      ? overrideHoveredSlotIndex
      : draggingSlotIdx !== null
        ? draggingSlotIdx
        : localHoveredSlotIdx;

  const hoveredChapterSeg =
    isChapterMode &&
    directScrubberHoverIdx !== null &&
    directScrubberHoverIdx >= 0 &&
    directScrubberHoverIdx < segments.length
      ? segments[directScrubberHoverIdx]
      : null;

  const hoveredChapterColor = useMemo(() => {
    if (!hoveredChapterSeg) return null;
    return resolveRainbowSlotColor(hoveredChapterSeg.slot.slotIndex, segments.length, theme);
  }, [hoveredChapterSeg, segments.length, theme]);

  const hoveredChapterCenterPct = hoveredChapterSeg
    ? Math.max(4, Math.min(96, ((hoveredChapterSeg.startRatio + hoveredChapterSeg.endRatio) / 2) * 100))
    : 50;
  const hoveredChapterAlignClass =
    hoveredChapterCenterPct < 22
      ? 'is-align-left'
      : hoveredChapterCenterPct > 78
        ? 'is-align-right'
        : 'is-align-center';

  return (
    <div
      ref={wrapRef}
      id="theater-video-scrubber"
      className={`theater-scrubber-wrap is-rainbow-scrubber is-segmented-bars ${isChapterMode ? 'is-chapter-scrubber' : ''} is-density-${plan.density} ${practiceMode ? `is-mode-${practiceMode}` : ''} ${draggingSlotIdx !== null ? 'is-dragging' : ''} ${effectiveHoveredSlotIdx !== null ? 'has-hover' : ''} ${liveProgressActive ? 'is-playing' : ''}`}
      role="slider"
      aria-label={
        isChapterMode
          ? `经文章节分段进度条（共 ${plan.totalChapters ?? segments.length} 章，每段横条对应一章，悬停或拖动预览章节，点击即可切换）`
          : '咒句彩虹分段进度条（每段横条对应单句时长与内容，悬停左侧展开预览，点击或拖动切换）'
      }
      aria-valuemin={1}
      aria-valuemax={safeTotal}
      aria-valuenow={effectiveVerseIdx + 1}
      data-practice-mode={practiceMode}
      data-chapter-mode={isChapterMode ? 'true' : undefined}
      data-chapter-count={isChapterMode ? plan.totalChapters ?? segments.length : undefined}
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
      onLostPointerCapture={() => {
        if (draggingSlotRef.current !== null) {
          handlePointerCancel();
        }
      }}
      onPointerLeave={handlePointerLeave}
      onKeyDown={handleKeyDown}
    >
      {hoveredChapterSeg && hoveredChapterColor && hoveredChapterSeg.slot.chapterTitle && (
        <div
          id="theater-chapter-hover-card"
          className={`theater-chapter-hover-card ${hoveredChapterAlignClass} ${draggingSlotIdx !== null ? 'is-scrub-dragging' : ''}`}
          role="tooltip"
          style={
            {
              left: `${hoveredChapterCenterPct.toFixed(2)}%`,
              '--ch-accent': hoveredChapterColor.fill,
              '--ch-glow': hoveredChapterColor.glow,
              '--ch-badge-bg': hoveredChapterColor.badgeBg,
            } as React.CSSProperties
          }
        >
          <div className="theater-chapter-hover-top">
            <span className="theater-chapter-hover-dot" aria-hidden="true" />
            <span className="theater-chapter-hover-ord">
              {hoveredChapterSeg.slot.chapterOrdinalLabel || `第 ${(hoveredChapterSeg.slot.chapterIndex ?? 0) + 1} 章`}
            </span>
            {hoveredChapterSeg.slot.chapterJuanLabel && (
              <span className="theater-chapter-hover-juan">
                {hoveredChapterSeg.slot.chapterJuanLabel}
              </span>
            )}
            {Boolean(hoveredChapterSeg.slot.chapterMantraCount) && (
              <span className="theater-chapter-hover-mantra-badge">
                含 {hoveredChapterSeg.slot.chapterMantraCount} 咒
              </span>
            )}
            <span className="theater-chapter-hover-progress">
              {(hoveredChapterSeg.slot.chapterIndex ?? hoveredChapterSeg.slot.slotIndex) + 1} /{' '}
              {plan.totalChapters ?? segments.length}
            </span>
          </div>
          <div className="theater-chapter-hover-title">
            {hoveredChapterSeg.slot.chapterTitle}
          </div>
          {hoveredChapterSeg.slot.chapterMantraSummary && (
            <div className="theater-chapter-hover-mantras">
              含咒：{hoveredChapterSeg.slot.chapterMantraSummary}
            </div>
          )}
          {hoveredChapterSeg.slot.chapterExcerpt && (
            <div className="theater-chapter-hover-excerpt">
              {hoveredChapterSeg.slot.chapterExcerpt}
            </div>
          )}
          <div className="theater-chapter-hover-foot">
            <span>
              {intraScrubVerseIdx !== null && draggingSlotIdx === activeSlotIdx
                ? `定位至第 ${intraScrubVerseIdx + 1} / ${safeTotal} 句`
                : `第 ${hoveredChapterSeg.slot.rangeStartIdx + 1}–${hoveredChapterSeg.slot.rangeEndIdx + 1} 句 · 共 ${hoveredChapterSeg.slot.rangeEndIdx - hoveredChapterSeg.slot.rangeStartIdx + 1} 句`}
            </span>
            <span className="theater-chapter-hover-action">
              {hoveredChapterSeg.slot.chapterKind === 'mantra'
                ? draggingSlotIdx !== null
                  ? '松手切至本咒'
                  : '点击切至本咒'
                : draggingSlotIdx !== null
                  ? '松手切至本章'
                  : '点击切至本章'}
            </span>
          </div>
        </div>
      )}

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
              className={`theater-scrubber-segment ${isActive ? 'is-active' : ''} ${isPassed ? 'is-passed' : ''} ${isHovered ? 'is-hovered' : ''} ${isNeighbor ? 'is-neighbor' : ''} ${slot.chapterKind === 'mantra' ? 'is-mantra-segment' : ''}`}
              data-slot-index={slot.slotIndex}
              data-verse-idx={slot.verseIdx}
              data-duration-weight={seg.weight}
              data-active={isActive ? 'true' : undefined}
              data-hovered={isHovered ? 'true' : undefined}
              data-chapter-index={isChapterMode ? slot.chapterIndex : undefined}
              data-chapter-title={isChapterMode ? slot.chapterTitle : undefined}
              data-chapter-mantra-count={isChapterMode && slot.chapterMantraCount ? slot.chapterMantraCount : undefined}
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
                {isChapterMode &&
                  slot.chapterMantraMarkers &&
                  slot.chapterMantraMarkers.map((pos, mIdx) => (
                    <span
                      key={`mtick-${slot.slotIndex}-${mIdx}`}
                      className="theater-scrubber-mantra-tick"
                      style={{ left: `${(pos * 100).toFixed(2)}%` }}
                    />
                  ))}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
};

export const TheaterBottomRainbowScrubber = React.memo(TheaterBottomRainbowScrubberInner);
