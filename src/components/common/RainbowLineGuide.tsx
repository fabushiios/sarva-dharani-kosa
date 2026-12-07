import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  areVisualLineBandsEqual,
  measureContainerVisualLineBands,
  type VisualLineBand,
} from '../../core/dom/visualLineMeasure';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface RainbowLineGuideProps {
  /** Whether the rainbow anti-line-confusion bands are enabled */
  enabled: boolean;
  /** CSS classes applied to the outer container (e.g. `script-content-phonetic-zh`) */
  className?: string;
  /** Optional CSS classes applied to the inner content wrapper */
  contentClassName?: string;
  /** Inline styles applied to the outer container */
  style?: React.CSSProperties;
  /** Lightweight signature of content/settings that may alter text line wrapping */
  measureKey?: string | number;
  /** Minimum number of wrapped visual lines required to paint rainbow bands (default: 2) */
  minLines?: number;
  children: React.ReactNode;
}

/**
 * Wraps multi-line chanting text and paints pixel-exact, drift-free rainbow
 * background bands behind every rendered visual line (6-color cycle so any
 * consecutive lines and neighboring triplets always have distinct hues).
 */
export const RainbowLineGuide: React.FC<RainbowLineGuideProps> = ({
  enabled,
  className = '',
  contentClassName = '',
  style,
  measureKey,
  minLines = 2,
  children,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const [bands, setBands] = useState<VisualLineBand[]>([]);

  useIsomorphicLayoutEffect(() => {
    if (!enabled) {
      setBands((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const containerEl = containerRef.current;
    const contentEl = contentRef.current;
    if (!containerEl || !contentEl) return;

    let cancelled = false;

    const runMeasure = () => {
      if (cancelled) return;
      const next = measureContainerVisualLineBands(containerEl, contentEl, { minLines });
      setBands((prev) => (areVisualLineBandsEqual(prev, next) ? prev : next));
    };

    const scheduleMeasure = () => {
      if (cancelled) return;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        runMeasure();
      });
    };

    // Initial synchronous layout measurement before first paint
    runMeasure();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(containerEl);
      resizeObserver.observe(contentEl);
    } else {
      window.addEventListener('resize', scheduleMeasure);
    }

    const fontSet = typeof document !== 'undefined' ? document.fonts : undefined;
    if (fontSet) {
      fontSet.ready.then(scheduleMeasure).catch(() => {
        // Ignore font readiness rejections in restricted contexts
      });
      fontSet.addEventListener?.('loadingdone', scheduleMeasure);
    }

    return () => {
      cancelled = true;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
      } else {
        window.removeEventListener('resize', scheduleMeasure);
      }
      fontSet?.removeEventListener?.('loadingdone', scheduleMeasure);
    };
  }, [enabled, measureKey, minLines]);

  const showBands = enabled && bands.length >= minLines;
  const hostClasses = [
    className,
    'rainbow-guide-host',
    enabled ? 'is-rainbow-enabled' : '',
    showBands ? 'has-rainbow-lines' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const innerClasses = ['rainbow-lines-content', contentClassName].filter(Boolean).join(' ');

  return (
    <div
      ref={containerRef}
      className={hostClasses}
      style={style}
      data-rainbow-lines={showBands ? bands.length : undefined}
    >
      {showBands && (
        <div className="rainbow-lines-layer" aria-hidden="true">
          {bands.map((band) => (
            <span
              key={band.lineIndex}
              className={`rainbow-line-band rainbow-band-${band.colorIndex}`}
              style={{ top: `${band.top}px`, height: `${band.height}px` }}
            />
          ))}
        </div>
      )}
      <div ref={contentRef} className={innerClasses}>
        {children}
      </div>
    </div>
  );
};
