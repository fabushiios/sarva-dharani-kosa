export const RAINBOW_CYCLE_LENGTH = 6;

export interface RawRectBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface VisualLineBand {
  /** 0-based rendered visual line index */
  lineIndex: number;
  /** 0..RAINBOW_CYCLE_LENGTH-1 palette index */
  colorIndex: number;
  /** Pixel offset from container top */
  top: number;
  /** Pixel height of the band */
  height: number;
}

export interface ComputeVisualLineBandsOptions {
  /** Minimum number of visual lines required before emitting rainbow bands (default: 2) */
  minLines?: number;
  /** Subtle vertical separation gap between consecutive rounded line bands in px (default: 1.5) */
  bandGapPx?: number;
  /** Number of distinct rainbow hues in the cycle (default: RAINBOW_CYCLE_LENGTH = 6) */
  cycleLength?: number;
}

interface NormalizedRect {
  top: number;
  bottom: number;
  height: number;
  width: number;
  midY: number;
}

interface LineCluster {
  top: number;
  bottom: number;
  weightedMidSum: number;
  weightSum: number;
}

function roundHalfPx(val: number): number {
  return Math.round(val * 2) / 2;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Pure geometry engine that clusters raw text-fragment DOMRects into exact
 * visual lines and computes crisp, non-overlapping rainbow line bands.
 *
 * Guarantees:
 * - Zero drift over arbitrarily many lines (even 200+ lines with mixed Siddhaṃ,
 *   Devanagari, CJK, `.phon-sub` subscripts, and `.summary-verse-num` numbers).
 * - Every consecutive triplet of lines (and any window of `cycleLength` lines)
 *   receives pairwise distinct `colorIndex` values.
 * - Single-line blocks (`clusters.length < minLines`) emit `[]` to stay clean.
 */
export function computeVisualLineBands(
  rects: readonly RawRectBox[],
  containerTop: number,
  containerHeight: number,
  fontSizePx: number,
  lineHeightPx: number,
  options: ComputeVisualLineBandsOptions = {}
): VisualLineBand[] {
  const minLines = options.minLines ?? 2;
  const bandGapPx = Math.max(0, options.bandGapPx ?? 1.5);
  const cycleLength = Math.max(3, options.cycleLength ?? RAINBOW_CYCLE_LENGTH);

  if (rects.length === 0 || containerHeight <= 0) {
    return [];
  }

  const safeFontSize = fontSizePx > 0 && Number.isFinite(fontSizePx) ? fontSizePx : 16;
  const safeLineHeight =
    lineHeightPx > 0 && Number.isFinite(lineHeightPx) ? lineHeightPx : safeFontSize * 1.65;
  const maxRectHeight = Math.max(safeLineHeight * 3.4, safeFontSize * 7.5);

  const normalized: NormalizedRect[] = [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (r.width < 0.5 || r.height < 0.5 || r.height > maxRectHeight) continue;
    const top = r.top - containerTop;
    const bottom = r.bottom - containerTop;
    if (bottom <= -4 || top >= containerHeight + 4) continue;
    normalized.push({
      top,
      bottom,
      height: r.height,
      width: r.width,
      midY: (top + bottom) / 2,
    });
  }

  if (normalized.length === 0) {
    return [];
  }

  normalized.sort((a, b) => a.midY - b.midY || a.top - b.top);

  const sameLineMidThreshold = Math.max(safeLineHeight * 0.42, safeFontSize * 0.52);
  const clusters: LineCluster[] = [];

  for (let i = 0; i < normalized.length; i++) {
    const r = normalized[i];
    const weight = Math.max(1, r.height * Math.min(r.width, 40));
    const prev = clusters[clusters.length - 1];

    if (!prev) {
      clusters.push({
        top: r.top,
        bottom: r.bottom,
        weightedMidSum: r.midY * weight,
        weightSum: weight,
      });
      continue;
    }

    const prevMid = prev.weightedMidSum / prev.weightSum;
    const overlap = Math.min(prev.bottom, r.bottom) - Math.max(prev.top, r.top);
    const minH = Math.min(prev.bottom - prev.top, r.height);
    const isSameLine =
      (minH > 0 && overlap > minH * 0.35) || Math.abs(r.midY - prevMid) < sameLineMidThreshold;

    if (isSameLine) {
      prev.top = Math.min(prev.top, r.top);
      prev.bottom = Math.max(prev.bottom, r.bottom);
      prev.weightedMidSum += r.midY * weight;
      prev.weightSum += weight;
    } else {
      clusters.push({
        top: r.top,
        bottom: r.bottom,
        weightedMidSum: r.midY * weight,
        weightSum: weight,
      });
    }
  }

  if (clusters.length < minLines) {
    return [];
  }

  const boundaries: number[] = [];
  const halfLeads: number[] = [];

  for (let i = 0; i < clusters.length - 1; i++) {
    const cur = clusters[i];
    const next = clusters[i + 1];
    const curMid = cur.weightedMidSum / cur.weightSum;
    const nextMid = next.weightedMidSum / next.weightSum;
    const rawSplit = (cur.bottom + next.top) / 2;
    const clampedSplit = Math.min(nextMid - 1, Math.max(curMid + 1, rawSplit));
    boundaries.push(clampedSplit);
    halfLeads.push(Math.max(0, clampedSplit - cur.bottom));
  }

  const maxEdgePad = Math.max(4, safeLineHeight * 0.32);
  const edgePad = Math.min(maxEdgePad, Math.max(2, median(halfLeads)));

  const firstTop = Math.max(0, clusters[0].top - edgePad);
  const lastBottom = Math.min(containerHeight, clusters[clusters.length - 1].bottom + edgePad);
  const halfGap = bandGapPx / 2;

  const bands: VisualLineBand[] = [];
  for (let i = 0; i < clusters.length; i++) {
    const rawTop = i === 0 ? firstTop : boundaries[i - 1] + halfGap;
    const rawBottom = i === clusters.length - 1 ? lastBottom : boundaries[i] - halfGap;
    const top = roundHalfPx(Math.max(0, rawTop));
    const bottom = roundHalfPx(Math.min(containerHeight, Math.max(top + 4, rawBottom)));
    bands.push({
      lineIndex: i,
      colorIndex: i % cycleLength,
      top,
      height: roundHalfPx(Math.max(4, bottom - top)),
    });
  }

  return bands;
}

export function areVisualLineBandsEqual(
  prev: readonly VisualLineBand[],
  next: readonly VisualLineBand[]
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (
      a.colorIndex !== b.colorIndex ||
      Math.abs(a.top - b.top) > 0.5 ||
      Math.abs(a.height - b.height) > 0.5
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Extracts individual rendered line-box DOMRects for all non-whitespace text
 * nodes inside `contentEl`, avoiding outer wrapper boxes and active-highlight
 * padding distortion.
 */
function hasNonWhitespaceChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 32 && code !== 160 && code !== 0x200b && code !== 0xfeff) {
      return true;
    }
  }
  return false;
}

export function collectContentTextRects(contentEl: HTMLElement): RawRectBox[] {
  if (typeof document === 'undefined' || !contentEl) return [];
  const rects: RawRectBox[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT);
  const seenUnits = new Set<Element>();

  let node: Node | null = walker.nextNode();
  while (node) {
    const text = node.nodeValue;
    if (text && text.length > 0 && hasNonWhitespaceChar(text)) {
      const parentEl = node.parentElement;
      if (parentEl?.closest?.('.summary-inline-mantra-badge')) {
        node = walker.nextNode();
        continue;
      }
      const wordStack = parentEl?.closest?.('.siddham-word-stack') ?? null;
      if (wordStack && !wordStack.classList.contains('is-long-compound')) {
        if (!seenUnits.has(wordStack)) {
          seenUnits.add(wordStack);
          const cr = wordStack.getBoundingClientRect();
          if (cr.width >= 0.5 && cr.height >= 0.5) {
            rects.push({
              top: cr.top,
              bottom: cr.bottom,
              left: cr.left,
              right: cr.right,
              width: cr.width,
              height: cr.height,
            });
          }
        }
        node = walker.nextNode();
        continue;
      }
      const rubyCell = parentEl?.closest?.('.siddham-ruby-cell') ?? null;
      if (rubyCell) {
        if (!seenUnits.has(rubyCell)) {
          seenUnits.add(rubyCell);
          const cr = rubyCell.getBoundingClientRect();
          if (cr.width >= 0.5 && cr.height >= 0.5) {
            rects.push({
              top: cr.top,
              bottom: cr.bottom,
              left: cr.left,
              right: cr.right,
              width: cr.width,
              height: cr.height,
            });
          }
        }
        node = walker.nextNode();
        continue;
      }

      range.selectNodeContents(node);
      const clientRects = range.getClientRects();
      for (let i = 0; i < clientRects.length; i++) {
        const cr = clientRects[i];
        if (cr.width >= 0.5 && cr.height >= 0.5) {
          rects.push({
            top: cr.top,
            bottom: cr.bottom,
            left: cr.left,
            right: cr.right,
            width: cr.width,
            height: cr.height,
          });
        }
      }
    }
    node = walker.nextNode();
  }

  return rects;
}

/**
 * Measures all visual lines inside `contentEl` relative to `containerEl` and
 * returns pixel-exact rainbow line bands.
 */
export function measureContainerVisualLineBands(
  containerEl: HTMLElement,
  contentEl: HTMLElement,
  options?: ComputeVisualLineBandsOptions
): VisualLineBand[] {
  if (typeof window === 'undefined') return [];
  const containerRect = containerEl.getBoundingClientRect();
  if (containerRect.width <= 0 || containerRect.height <= 0) {
    return [];
  }

  const computed = window.getComputedStyle(contentEl);
  const fontSizePx = parseFloat(computed.fontSize) || 16;
  const parsedLh = parseFloat(computed.lineHeight);
  const lineHeightPx = Number.isFinite(parsedLh) && parsedLh > 0 ? parsedLh : fontSizePx * 1.65;

  const rects = collectContentTextRects(contentEl);
  return computeVisualLineBands(
    rects,
    containerRect.top,
    containerRect.height,
    fontSizePx,
    lineHeightPx,
    options
  );
}
