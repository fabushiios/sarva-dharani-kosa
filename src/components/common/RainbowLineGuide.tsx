import React, { useEffect, useRef, useState } from 'react';
import {
  areVisualLineBandsEqual,
  measureContainerVisualLineBands,
  type VisualLineBand,
} from '../../core/dom/visualLineMeasure';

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

interface GuideRegistration {
  containerEl: HTMLDivElement;
  contentEl: HTMLDivElement;
  minLines: number;
  isNearViewport: boolean;
  hasMeasured: boolean;
  onBands: (next: VisualLineBand[]) => void;
}

/**
 * Shared singleton viewport-aware rAF read/write scheduler for all mounted
 * `RainbowLineGuide` hosts. Eliminates per-instance synchronous `useLayoutEffect`
 * forced layouts, redundant `ResizeObserver` instances, and off-screen measurements.
 */
class RainbowLineScheduler {
  private entriesByContainer = new Map<HTMLElement, GuideRegistration>();
  private entriesByContent = new Map<HTMLElement, GuideRegistration>();
  private dirty = new Set<GuideRegistration>();
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private fontsBound = false;
  private windowResizeBound = false;

  private ensureObservers(): void {
    if (typeof window === 'undefined') return;

    if (!this.resizeObserver && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        let anyDirty = false;
        for (let i = 0; i < entries.length; i++) {
          const target = entries[i].target as HTMLElement;
          const reg =
            this.entriesByContainer.get(target) || this.entriesByContent.get(target);
          if (reg) {
            this.dirty.add(reg);
            anyDirty = true;
          }
        }
        if (anyDirty) {
          this.scheduleFlush();
        }
      });
    } else if (!this.resizeObserver && !this.windowResizeBound) {
      this.windowResizeBound = true;
      window.addEventListener('resize', this.markAllDirty, { passive: true });
    }

    if (!this.intersectionObserver && typeof IntersectionObserver !== 'undefined') {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          let anyBecameVisible = false;
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const reg = this.entriesByContainer.get(entry.target as HTMLElement);
            if (!reg) continue;
            const visible = entry.isIntersecting;
            const changed = reg.isNearViewport !== visible;
            reg.isNearViewport = visible;
            if (visible && (changed || !reg.hasMeasured)) {
              this.dirty.add(reg);
              anyBecameVisible = true;
            }
          }
          if (anyBecameVisible) {
            this.scheduleFlush();
          }
        },
        { rootMargin: '450px 0px' }
      );
    }

    if (!this.fontsBound && typeof document !== 'undefined' && document.fonts) {
      this.fontsBound = true;
      document.fonts.ready.then(this.markAllDirty).catch(() => {});
      document.fonts.addEventListener?.('loadingdone', this.markAllDirty);
    }
  }

  private markAllDirty = (): void => {
    let any = false;
    this.entriesByContainer.forEach((reg) => {
      if (reg.isNearViewport) {
        this.dirty.add(reg);
        any = true;
      } else {
        reg.hasMeasured = false;
      }
    });
    if (any) {
      this.scheduleFlush();
    }
  };

  register(reg: GuideRegistration): void {
    this.ensureObservers();
    // If IntersectionObserver is unsupported, treat as visible immediately.
    if (!this.intersectionObserver) {
      reg.isNearViewport = true;
    }
    this.entriesByContainer.set(reg.containerEl, reg);
    this.entriesByContent.set(reg.contentEl, reg);
    this.resizeObserver?.observe(reg.containerEl);
    this.resizeObserver?.observe(reg.contentEl);
    this.intersectionObserver?.observe(reg.containerEl);
    this.dirty.add(reg);
    this.scheduleFlush();
  }

  markDirty(reg: GuideRegistration): void {
    reg.hasMeasured = false;
    if (reg.isNearViewport || !this.intersectionObserver) {
      this.dirty.add(reg);
      this.scheduleFlush();
    }
  }

  unregister(reg: GuideRegistration): void {
    this.dirty.delete(reg);
    this.entriesByContainer.delete(reg.containerEl);
    this.entriesByContent.delete(reg.contentEl);
    this.resizeObserver?.unobserve(reg.containerEl);
    this.resizeObserver?.unobserve(reg.contentEl);
    this.intersectionObserver?.unobserve(reg.containerEl);
    if (this.entriesByContainer.size === 0 && this.rafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private scheduleFlush(): void {
    if (this.rafId !== null || typeof window === 'undefined') return;
    this.rafId = window.requestAnimationFrame(this.flush);
  }

  private flush = (): void => {
    this.rafId = null;
    if (this.dirty.size === 0) return;

    const batch = Array.from(this.dirty);
    this.dirty.clear();

    // Phase A: Pure DOM geometry reads (zero interleaved DOM mutations -> zero forced reflow cascade)
    const pendingCommits: Array<{ reg: GuideRegistration; bands: VisualLineBand[] }> = [];
    for (let i = 0; i < batch.length; i++) {
      const reg = batch[i];
      if (!reg.containerEl.isConnected || !reg.contentEl.isConnected) continue;
      if (this.intersectionObserver && !reg.isNearViewport) continue;
      const bands = measureContainerVisualLineBands(reg.containerEl, reg.contentEl, {
        minLines: reg.minLines,
      });
      reg.hasMeasured = true;
      pendingCommits.push({ reg, bands });
    }

    // Phase B: Batched React state writes after all layout reads have completed
    for (let i = 0; i < pendingCommits.length; i++) {
      const { reg, bands } = pendingCommits[i];
      reg.onBands(bands);
    }
  };
}

const sharedScheduler = new RainbowLineScheduler();

/**
 * Wraps multi-line chanting text and paints pixel-exact, drift-free rainbow
 * background bands behind every rendered visual line (6-color cycle so any
 * consecutive lines and neighboring triplets always have distinct hues).
 */
const RainbowLineGuideInner: React.FC<RainbowLineGuideProps> = ({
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
  const regRef = useRef<GuideRegistration | null>(null);
  const [bands, setBands] = useState<VisualLineBand[]>([]);

  // Register/unregister DOM container with the shared singleton scheduler when `enabled` changes
  useEffect(() => {
    if (!enabled) {
      setBands((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const containerEl = containerRef.current;
    const contentEl = contentRef.current;
    if (!containerEl || !contentEl) return;

    const reg: GuideRegistration = {
      containerEl,
      contentEl,
      minLines,
      isNearViewport: false,
      hasMeasured: false,
      onBands: (next) => {
        setBands((prev) => (areVisualLineBandsEqual(prev, next) ? prev : next));
      },
    };
    regRef.current = reg;
    sharedScheduler.register(reg);

    return () => {
      sharedScheduler.unregister(reg);
      if (regRef.current === reg) {
        regRef.current = null;
      }
    };
  }, [enabled, minLines]);

  // Mark dirty when `measureKey` changes (never tears down ResizeObserver/IntersectionObserver!)
  useEffect(() => {
    if (!enabled || !regRef.current) return;
    sharedScheduler.markDirty(regRef.current);
  }, [enabled, measureKey]);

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

export const RainbowLineGuide: React.FC<RainbowLineGuideProps> = React.memo(RainbowLineGuideInner);
