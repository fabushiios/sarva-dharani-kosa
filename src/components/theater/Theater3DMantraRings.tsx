import React, { useEffect, useMemo, useRef } from 'react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { TheaterVerseDisplay } from '../../core/theater/theaterFeed';
import { analyzeSanskritProsody } from '../../core/sanskrit/prosody';
import {
  THEATER_SCRIPT_LAYER_DEFS,
  type TheaterScriptLayerDef,
  type TheaterStageLayerFlags,
} from './TheaterLiveFocalVerse';
import {
  extractCenterBija,
  splitScriptGraphemes,
} from './MantraWheelSvg';
import { SIDDHAM_OM_BASE_PATH, SIDDHAM_OM_MARK_PATH } from '../common/BrandSealIcon';
import { usePlaybackSyllable } from '../audio/usePlaybackSelector';

export interface Ring3DToken {
  text: string;
  /** Index in the original unrepeated sequence for live recitation highlighting */
  sourceIdx: number;
  /** True for decorative separator dots between repetitions */
  isDivider?: boolean;
}

export interface Ring3DLayerSpec {
  id: TheaterScriptLayerDef['id'];
  label: string;
  radiusPx: number;
  yOffsetPx: number;
  fontSizePx: number;
  sourceTokenCount: number;
  tokens: Ring3DToken[];
}

function tokenizeLayerFor3DRing(
  layerId: TheaterScriptLayerDef['id'],
  display: TheaterVerseDisplay
): string[] {
  switch (layerId) {
    case 'siddham': {
      const raw = display.siddham.trim();
      if (!raw) return [];
      return splitScriptGraphemes(raw).filter((g) => g.trim().length > 0);
    }
    case 'phonetic': {
      const clean = display.modernPhoneticZh
        .replace(/\([^)]*\)/g, '')
        .replace(/（[^）]*）/g, '')
        .replace(/\s+/g, '')
        .trim();
      return clean ? Array.from(clean) : [];
    }
    case 'iast': {
      const raw = display.iast.trim();
      if (!raw) return [];
      const prosody = analyzeSanskritProsody(raw);
      if (prosody.length > 0) {
        return prosody.map((s) => s.iast).filter(Boolean);
      }
      return raw.split(/\s+/).filter(Boolean);
    }
    case 'classical': {
      const clean = display.classicalZh.replace(/\s+/g, '').trim();
      return clean ? Array.from(clean) : [];
    }
    case 'devanagari': {
      const raw = display.devanagari.trim();
      if (!raw) return [];
      return splitScriptGraphemes(raw).filter((g) => g.trim().length > 0);
    }
    case 'meaning': {
      const clean = display.meaningZh
        .replace(/[()（）\s，、。；：]/g, '')
        .trim();
      return clean ? Array.from(clean) : [];
    }
  }
}

function buildRingTokens(
  rawTokens: string[],
  targetCount: number,
  divider: string
): Ring3DToken[] {
  if (rawTokens.length === 0) return [];

  // Cap overly long single-verse layers cleanly so glyphs never crowd in 3D space
  if (rawTokens.length >= targetCount) {
    const cap = Math.min(rawTokens.length, Math.max(targetCount + 6, 32));
    if (rawTokens.length <= cap) {
      return rawTokens.map((t, idx) => ({ text: t, sourceIdx: idx }));
    }
    // Evenly sample preserving full progression around the circle
    const out: Ring3DToken[] = [];
    for (let i = 0; i < cap; i++) {
      const srcIdx = Math.min(rawTokens.length - 1, Math.floor((i * rawTokens.length) / cap));
      out.push({ text: rawTokens[srcIdx], sourceIdx: srcIdx });
    }
    return out;
  }

  // Repeat the verse cleanly with a subtle divider so short verses form a complete unbroken 360° 3D circle
  const out: Ring3DToken[] = [];
  let pass = 0;
  while (out.length < targetCount && pass < 8) {
    if (pass > 0 && out.length < targetCount) {
      out.push({ text: divider, sourceIdx: -1, isDivider: true });
    }
    for (let i = 0; i < rawTokens.length && out.length < targetCount; i++) {
      out.push({ text: rawTokens[i], sourceIdx: i });
    }
    pass++;
  }
  return out;
}

/**
 * Maps each currently enabled & non-empty script layer row 1-to-1 to a tiered
 * upright 3D conical pagoda / stupa tower (圆锥塔):
 * - Top spire tier (`idx = 0`, e.g. Siddhaṃ): narrowest radius at highest elevation (`y < 0`)
 * - Stepping gracefully wider downward to bottom base tier (`idx = count - 1`): widest radius at lowest elevation (`y > 0`).
 */
export function build3DRingLayers(
  display: TheaterVerseDisplay | null,
  layers: TheaterStageLayerFlags
): Ring3DLayerSpec[] {
  if (!display) return [];

  const activeDefs: Array<{ def: TheaterScriptLayerDef; rawTokens: string[] }> = [];
  for (const def of THEATER_SCRIPT_LAYER_DEFS) {
    if (!layers[def.key]) continue;
    const rawTokens = tokenizeLayerFor3DRing(def.id, display);
    if (rawTokens.length > 0) {
      activeDefs.push({ def, rawTokens });
    }
  }

  const count = activeDefs.length;
  if (count === 0) return [];

  // Upright conical pagoda geometry: narrow spire at top -> wide grounded base at bottom
  const topSpireRadius = count >= 5 ? 46 : count === 4 ? 52 : count === 3 ? 62 : count === 2 ? 78 : 112;
  const bottomBaseRadius = count >= 5 ? 150 : count === 4 ? 148 : count === 3 ? 144 : count === 2 ? 136 : 112;
  const maxYOffset =
    count >= 6 ? 94 : count === 5 ? 86 : count === 4 ? 76 : count === 3 ? 60 : count === 2 ? 38 : 0;

  return activeDefs.map(({ def, rawTokens }, idx) => {
    const t = count === 1 ? 0.5 : idx / (count - 1);
    const radiusPx = Math.round(topSpireRadius + (bottomBaseRadius - topSpireRadius) * t);
    const yOffsetPx = count === 1 ? 0 : Math.round(-maxYOffset + maxYOffset * 2 * t);

    const isIast = def.id === 'iast';
    const isSiddham = def.id === 'siddham';
    const baseTarget = Math.max(
      8,
      Math.min(isIast ? 16 : 22, Math.round((2 * Math.PI * radiusPx) / (isIast ? 40 : 32)))
    );
    // Spire letters slightly more compact so narrow top ring breathes; wider lower tiers bold & stately
    const fontSizePx = isSiddham
      ? Math.max(14, Math.min(20, Math.round(14 + t * 5)))
      : isIast
        ? Math.max(11, Math.min(14, Math.round(11 + t * 3)))
        : Math.max(12, Math.min(17, Math.round(12 + t * 5)));

    const divider = isSiddham ? '𑗂' : '·';
    const tokens = buildRingTokens(rawTokens, baseTarget, divider);

    return {
      id: def.id,
      label: def.label,
      radiusPx,
      yOffsetPx,
      fontSizePx,
      sourceTokenCount: rawTokens.length,
      tokens,
    };
  });
}

export interface Theater3DMantraRingsProps {
  entry: DharaniEntry;
  display: TheaterVerseDisplay | null;
  layers: TheaterStageLayerFlags;
  isPlaying: boolean;
  rate: number;
}

/**
 * Right-Wing 3D Volumetric Multi-Layer Rotating Mantra Rings (类似金刚萨埵百字明 3D 观想咒轮):
 * - Maps EVERY enabled script layer row 1-to-1 to a concentric 3D ring of standing extruded glyphs.
 * - Rotates smoothly clockwise around the central 3D vertical axis at exact `rate` speed via
 *   GPU-composited Web Animations API (`anim.playbackRate = rate`: 0 JS rAF callbacks per frame!).
 * - Highlights the currently recited syllable across every visible 3D ring simultaneously.
 */
export const Theater3DMantraRings: React.FC<Theater3DMantraRingsProps> = React.memo(
  ({ entry, display, layers, isPlaying, rate }) => {
    const live = usePlaybackSyllable(isPlaying);
    const centerBijaSiddham = useMemo(() => extractCenterBija(entry), [entry]);
    const rings = useMemo(() => build3DRingLayers(display, layers), [display, layers]);

    const rotorElsRef = useRef<Array<HTMLDivElement | null>>([]);
    const animsRef = useRef<Animation[]>([]);
    const rateRef = useRef<number>(rate);
    rateRef.current = rate;

    const ringLayoutSignature = useMemo(
      () => rings.map((r, i) => `${r.id}:${r.yOffsetPx}:${i}`).join('|'),
      [rings]
    );

    useEffect(() => {
      if (typeof document === 'undefined') return;
      const created: Animation[] = [];
      // 360deg / 11 deg/sec ≈ 32727ms per clockwise revolution at 1.0x
      const DURATION_MS = 32727;
      const clampedRate = Math.max(0.25, rateRef.current);

      for (let i = 0; i < rings.length; i++) {
        const el = rotorElsRef.current[i];
        if (!el || typeof el.animate !== 'function') continue;
        const yOff = rings[i].yOffsetPx;
        const phase = -(i * 14);
        const anim = el.animate(
          [
            { transform: `translateY(${yOff}px) rotateY(${phase}deg)` },
            { transform: `translateY(${yOff}px) rotateY(${phase - 360}deg)` },
          ],
          { duration: DURATION_MS, iterations: Infinity, easing: 'linear' }
        );
        anim.playbackRate = clampedRate;
        if (document.hidden) anim.pause();
        created.push(anim);
      }

      animsRef.current = created;

      const onVisibility = () => {
        for (const a of created) {
          if (document.hidden) a.pause();
          else a.play();
        }
      };
      document.addEventListener('visibilitychange', onVisibility);

      return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        for (const a of created) a.cancel();
        animsRef.current = [];
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ringLayoutSignature]);

    useEffect(() => {
      const clampedRate = Math.max(0.25, rate);
      for (const a of animsRef.current) {
        a.playbackRate = clampedRate;
      }
    }, [rate]);

    const verseSyllableCount = useMemo(() => {
      if (!display?.iast) return 0;
      return analyzeSanskritProsody(display.iast).length;
    }, [display?.iast]);

    const liveSyllableRatio = useMemo(() => {
      if (!isPlaying || live.currentSyllableIndex === null) return -1;
      const denom = Math.max(1, verseSyllableCount);
      return Math.max(0, Math.min(0.999, (live.currentSyllableIndex - 1) / denom));
    }, [isPlaying, live.currentSyllableIndex, verseSyllableCount]);

    const rateLabel = `${Number.isInteger(rate) ? rate.toFixed(1) : Number(rate).toFixed(2).replace(/0$/, '')}x`;
    const spireFinialY = rings.length > 0 ? rings[0].yOffsetPx - 36 : -28;

    return (
      <div
        id="theater-3d-mantra-rings"
        className={`th3d-panel ${isPlaying ? 'is-chanting' : ''}`}
        aria-label="多体 3D 圆锥塔顺时针旋转咒圈"
      >
        <div className="th3d-scene">
          {/* Cosmic / Luminous Conical Pagoda Aura */}
          <div className="th3d-aura-glow" aria-hidden="true" />

          <div className="th3d-stage">
            {/* Central 3D Floating Seed Syllable Finial (塔刹种子字) crowning the conical pagoda apex */}
            <div
              className="th3d-center-bija"
              style={{ top: `${spireFinialY}px` }}
              aria-hidden="true"
            >
              {centerBijaSiddham ? (
                <span className="siddham-glyph th3d-bija-text">
                  {centerBijaSiddham}
                </span>
              ) : (
                <svg className="th3d-bija-svg" viewBox="0 0 100 100" fill="currentColor">
                  <path d={SIDDHAM_OM_BASE_PATH} />
                  <path d={SIDDHAM_OM_MARK_PATH} />
                </svg>
              )}
            </div>

            {rings.length === 0 ? (
              <div className="th3d-empty-hint">开启左侧文字层以显现 3D 咒圈</div>
            ) : (
              rings.map((ring, rIdx) => {
                const stepDeg = 360 / Math.max(1, ring.tokens.length);
                const activeSourceIdx =
                  isPlaying && liveSyllableRatio >= 0 && ring.sourceTokenCount > 0
                    ? Math.min(
                        ring.sourceTokenCount - 1,
                        Math.floor(liveSyllableRatio * ring.sourceTokenCount)
                      )
                    : -1;

                return (
                  <React.Fragment key={ring.id}>
                    {/* Flat Luminous 3D Orbital Circle Track connecting the standing 3D glyphs */}
                    <div
                      className={`th3d-orbit-ring is-layer-${ring.id}`}
                      style={{
                        width: `${ring.radiusPx * 2}px`,
                        height: `${ring.radiusPx * 2}px`,
                        transform: `translate(-50%, -50%) translateY(${ring.yOffsetPx + 10}px) rotateX(90deg)`,
                      }}
                      aria-hidden="true"
                    />

                    {/* Rotating 3D Cylinder of Standing Extruded 3D Glyphs */}
                    <div
                      ref={(el) => {
                        rotorElsRef.current[rIdx] = el;
                      }}
                      className={`th3d-ring-rotor is-layer-${ring.id}`}
                      data-ring-layer={ring.id}
                      style={{
                        transform: `translateY(${ring.yOffsetPx}px) rotateY(${-(rIdx * 14)}deg)`,
                      }}
                    >
                      {ring.tokens.map((tok, tIdx) => {
                        const theta = tIdx * stepDeg;
                        const isSpoken =
                          !tok.isDivider && activeSourceIdx >= 0 && tok.sourceIdx === activeSourceIdx;
                        const fontClass =
                          ring.id === 'siddham'
                            ? 'siddham-glyph'
                            : ring.id === 'iast'
                              ? 'is-font-iast'
                              : ring.id === 'classical' || ring.id === 'meaning'
                                ? 'is-font-serif'
                                : ring.id === 'devanagari'
                                  ? 'is-font-deva'
                                  : 'is-font-sans';

                        return (
                          <span
                            key={`${ring.id}-${tIdx}`}
                            className={`th3d-glyph is-layer-${ring.id} ${fontClass} ${tok.isDivider ? 'is-divider' : ''} ${isSpoken ? 'is-spoken' : ''}`}
                            style={{
                              fontSize: `${ring.fontSizePx}px`,
                              transform: `translate(-50%, -50%) rotateY(${theta.toFixed(2)}deg) translateZ(${ring.radiusPx}px)`,
                            }}
                          >
                            <span className="th3d-glyph-depth" aria-hidden="true">
                              {tok.text}
                            </span>
                            <span className="th3d-glyph-face">{tok.text}</span>
                          </span>
                        );
                      })}
                    </div>
                  </React.Fragment>
                );
              })
            )}
          </div>
        </div>

        {/* Clean Legend Strip Below 3D Rings */}
        <div className="th3d-caption">
          <div className="th3d-legend-dots">
            {rings.map((ring) => (
              <span key={ring.id} className={`th3d-legend-chip is-layer-${ring.id}`}>
                <i className="th3d-legend-dot" aria-hidden="true" />
                <span>{ring.label}</span>
              </span>
            ))}
          </div>
          <span className="th3d-rate">{rings.length} 圈 · {rateLabel} 顺旋</span>
        </div>
      </div>
    );
  }
);
