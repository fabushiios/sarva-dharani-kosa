import React, { useId, useMemo } from 'react';
import type { MantraWheelModel } from './MantraWheelSvg';
import {
  getPlaybackProgressSafe,
  usePlaybackSyllable,
} from '../audio/usePlaybackSelector';

function polarToCartesian400(r: number, frac: number): { x: number; y: number } {
  const rad = ((-90 + frac * 360) * Math.PI) / 180;
  return {
    x: Number((200 + r * Math.cos(rad)).toFixed(2)),
    y: Number((200 + r * Math.sin(rad)).toFixed(2)),
  };
}

function buildClockwiseArcPath400(r: number, startFrac: number, endFrac: number): string {
  const clampedSpan = Math.min(0.99, Math.max(0.012, endFrac - startFrac));
  const start = polarToCartesian400(r, startFrac);
  const end = polarToCartesian400(r, startFrac + clampedSpan);
  const largeArcFlag = clampedSpan > 0.5 ? 1 : 0;
  return `M ${start.x},${start.y} A ${r},${r} 0 ${largeArcFlag},1 ${end.x},${end.y}`;
}

/**
 * Leaf-only live verse arc + moving golden beacon overlay for the Fullscreen Stage / Zoom Wheel.
 * Kept in its own lazy module so `MantraWheelSvg` on Discovery Home cards never pulls in
 * `sanskritAudioEngine` / `browserOnnxTtsEngine` (~470 KB) on First Paint.
 */
export const StageWheelLiveOverlay: React.FC<{
  model: MantraWheelModel;
  activeVerseIdx: number | null;
  isChanting: boolean;
  explicitProgress?: number;
}> = React.memo(({ model, activeVerseIdx, isChanting, explicitProgress }) => {
  const live = usePlaybackSyllable(isChanting && explicitProgress === undefined);

  const activeSpans = useMemo(
    () =>
      activeVerseIdx !== null && activeVerseIdx >= 0
        ? model.verseSpanMap.get(activeVerseIdx) || []
        : [],
    [model.verseSpanMap, activeVerseIdx]
  );

  const progress = useMemo(() => {
    if (explicitProgress !== undefined) return explicitProgress;
    if (!isChanting) return 0.5;
    const snap = getPlaybackProgressSafe();
    if (snap.verseProgress > 0) return Math.min(1, Math.max(0, snap.verseProgress));
    const idx = live.currentSyllableIndex;
    if (idx !== null && idx > 0) {
      return Math.min(0.95, Math.max(0.05, (idx - 0.5) / 14));
    }
    return 0.15;
  }, [explicitProgress, isChanting, live.currentSyllableIndex]);

  const liveBeacon = useMemo(() => {
    if (!isChanting || activeSpans.length === 0) return null;
    const totalSpanFrac = activeSpans.reduce(
      (acc, s) => acc + Math.max(0.008, s.endFrac - s.startFrac),
      0
    );
    const target = Math.min(1, Math.max(0, progress)) * totalSpanFrac;
    let acc = 0;
    let chosen = activeSpans[0];
    let localFrac = chosen.startFrac;
    for (const s of activeSpans) {
      const len = Math.max(0.008, s.endFrac - s.startFrac);
      if (acc + len >= target) {
        chosen = s;
        localFrac = s.startFrac + (target - acc);
        break;
      }
      acc += len;
      chosen = s;
      localFrac = s.endFrac;
    }
    const ring = model.fullRings[chosen.ringIdx];
    if (!ring) return null;
    const pt = polarToCartesian400(ring.radius, localFrac);
    return { x: pt.x, y: pt.y, radius: Math.max(3.2, ring.fontSize * 0.62) };
  }, [isChanting, activeSpans, progress, model.fullRings]);

  const clipUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const discClipId = `mw-disc-clip-${clipUid}`;

  if (activeSpans.length === 0) return null;

  return (
    <svg
      className="mantra-wheel-stage-overlay"
      viewBox="0 0 400 400"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id={discClipId}>
          <circle cx="200" cy="200" r="195" />
        </clipPath>
      </defs>
      <g className="mantra-wheel-active-arcs" clipPath={`url(#${discClipId})`}>
        {activeSpans.map((sp, idx) => {
          const ring = model.fullRings[sp.ringIdx];
          if (!ring) return null;
          const arcD = buildClockwiseArcPath400(ring.radius, sp.startFrac, sp.endFrac);
          const coreW = Math.max(5.5, Math.min(44, ring.fontSize * 1.28));
          const haloW = Math.min(62, coreW * 1.65);
          return (
            <React.Fragment key={`hl-arc-${sp.ringIdx}-${idx}`}>
              <path
                d={arcD}
                fill="none"
                stroke={isChanting ? '#fff9d2' : '#ffe680'}
                strokeOpacity={isChanting ? 0.28 : 0.18}
                strokeWidth={haloW}
                strokeLinecap="round"
              />
              <path
                d={arcD}
                fill="none"
                stroke={isChanting ? '#fff9d2' : '#ffe680'}
                strokeOpacity={isChanting ? 0.52 : 0.36}
                strokeWidth={coreW}
                strokeLinecap="round"
                className="mw-active-arc-path"
              />
            </React.Fragment>
          );
        })}
      </g>

      {liveBeacon && (
        <g className="mantra-wheel-live-beacon" pointerEvents="none">
          <circle
            cx={liveBeacon.x}
            cy={liveBeacon.y}
            r={liveBeacon.radius * 2.1}
            fill="#fff7c2"
            fillOpacity="0.52"
          />
          <circle
            cx={liveBeacon.x}
            cy={liveBeacon.y}
            r={liveBeacon.radius * 0.9}
            fill="#ffffff"
            stroke="#d92b1d"
            strokeWidth="1.2"
          />
        </g>
      )}
    </svg>
  );
});

StageWheelLiveOverlay.displayName = 'StageWheelLiveOverlay';
