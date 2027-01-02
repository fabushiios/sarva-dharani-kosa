/**
 * src/core/theater/theaterRainbowRail.ts
 *
 * Pure layout, mineral-pigment rainbow spectrum, and hover preview builders for
 * the Left-Edge Floating Rainbow Verse Rail in the Douyin Immersive Mantra Theater.
 */

import type { DharaniVerse } from '../../types/kosaTypes';
import { resolveTheaterVerseDisplay } from './theaterFeed';
import type { TheaterScriptLayerId, TheaterStageLayerFlags } from './theaterInterlinear';
import { findChapterIndexForVerse, type SutraChapter } from './sutraChapters';

export type RainbowRailDensity = 'spacious' | 'comfortable' | 'compact';

export interface RainbowRailSlot {
  /** Index of this horizontal block within the rendered rail (0..slots.length-1) */
  readonly slotIndex: number;
  /** Exact 0-based verse index jumped to when this block is clicked */
  readonly verseIdx: number;
  /** 1-based human sentence number (`第 N 句`) */
  readonly verseNumber: number;
  /** Inclusive 0-based verse range represented by this slot (equal to verseIdx in 1-to-1 mode) */
  readonly rangeStartIdx: number;
  readonly rangeEndIdx: number;
  /** Whether this slot corresponds to the currently focused/playing verse */
  readonly isActive: boolean;
  /** Optional chapter metadata when rendered in canonical Chapter Mode */
  readonly chapterIndex?: number;
  readonly chapterEndIndex?: number;
  readonly chapterKind?: SutraChapter['kind'];
  readonly chapterOrdinalLabel?: string;
  readonly chapterTitle?: string;
  readonly chapterShortTitle?: string;
  readonly chapterJuanLabel?: string;
  readonly chapterExcerpt?: string;
  /** Count of level-2 mantras embedded inside this chapter slot */
  readonly chapterMantraCount?: number;
  /** Compact preview of embedded mantra names inside this chapter slot */
  readonly chapterMantraSummary?: string;
  /** Normalized 0..1 relative positions of embedded mantras inside this chapter segment bar */
  readonly chapterMantraMarkers?: readonly number[];
  /** Fast precomputed character weight for O(1) chapter scrubber layout */
  readonly chapterCharCount?: number;
}

export interface RainbowRailPlan {
  readonly slots: readonly RainbowRailSlot[];
  readonly totalVerses: number;
  readonly isSampled: boolean;
  readonly density: RainbowRailDensity;
  /** True when slots represent canonical scripture chapters (品/卷/章/分) */
  readonly isChapterMode?: boolean;
  readonly totalChapters?: number;
}

export interface RainbowSlotColor {
  readonly fill: string;
  readonly trackBg: string;
  readonly glow: string;
  readonly badgeBg: string;
  readonly rgb: readonly [number, number, number];
}

export interface RainbowScrubberSegment {
  readonly slot: RainbowRailSlot;
  /** Estimated chanting duration weight representing this verse or verse range */
  readonly weight: number;
  /** Normalized start offset along the horizontal scrubber (0..1) */
  readonly startRatio: number;
  /** Normalized end offset along the horizontal scrubber (0..1) */
  readonly endRatio: number;
  /** Normalized width fraction of this segment (endRatio - startRatio) */
  readonly widthRatio: number;
}

export interface ActiveSlotProgressSpan {
  /** Fraction of the active segment already completed by earlier verses in the same slot (0..1) */
  readonly baseFraction: number;
  /** Fraction of the active segment belonging to the currently playing verse (0..1) */
  readonly verseSpanFraction: number;
}

export interface RainbowTooltipLine {
  readonly layerId: TheaterScriptLayerId;
  readonly label: string;
  readonly text: string;
}

export interface RainbowVerseTooltipPreview {
  readonly verseIdx: number;
  readonly verseNumber: number;
  readonly totalVerses: number;
  readonly isActive: boolean;
  readonly rangeLabelZh: string | null;
  readonly lines: readonly RainbowTooltipLine[];
  readonly chapterIndex?: number;
  readonly totalChapters?: number;
  readonly chapterKind?: SutraChapter['kind'];
  readonly chapterOrdinalLabel?: string;
  readonly chapterTitle?: string;
  readonly chapterJuanLabel?: string;
  readonly chapterVerseCount?: number;
  readonly chapterExcerpt?: string;
  readonly chapterMantraCount?: number;
  readonly chapterMantraSummary?: string;
}

/** Up to 96 verses render 1-to-1 (covers 98.8% of corpus including 87-verse & 84-verse dhāraṇīs). */
export const MAX_DIRECT_RAINBOW_SLOTS = 96;
/** For ultra-long sutras (> 96 verses, up to 1,479), render 72 smooth rainbow minimap bars. */
export const SAMPLED_RAINBOW_SLOTS = 72;

type RgbTuple = readonly [number, number, number];

/** 7-stop mineral-pigment rainbow spectrum: 朱红 -> 琥珀橙 -> 鎏金黄 -> 翡翠绿 -> 天青 -> 靛蓝 -> 紫罗兰 */
export const RAINBOW_RAIL_SPECTRUM_STOPS: Readonly<{
  light: readonly RgbTuple[];
  dark: readonly RgbTuple[];
}> = {
  light: [
    [214, 62, 68],
    [226, 118, 34],
    [202, 152, 24],
    [38, 152, 92],
    [26, 144, 178],
    [64, 96, 206],
    [142, 68, 198],
  ],
  dark: [
    [255, 102, 116],
    [255, 156, 72],
    [246, 210, 74],
    [74, 218, 138],
    [56, 198, 242],
    [126, 148, 255],
    [194, 130, 252],
  ],
};

export function resolveRainbowSlotColor(
  slotIndex: number,
  totalSlots: number,
  theme: 'light' | 'dark'
): RainbowSlotColor {
  const stops = theme === 'dark' ? RAINBOW_RAIL_SPECTRUM_STOPS.dark : RAINBOW_RAIL_SPECTRUM_STOPS.light;
  const safeTotal = Math.max(1, totalSlots);
  const clampedIdx = Math.max(0, Math.min(safeTotal - 1, slotIndex));
  const t = safeTotal <= 1 ? 0 : clampedIdx / (safeTotal - 1);
  const scaled = t * (stops.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(stops.length - 1, lo + 1);
  const frac = scaled - lo;

  const r = Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * frac);
  const g = Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * frac);
  const b = Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * frac);

  return {
    rgb: [r, g, b],
    fill: `rgb(${r}, ${g}, ${b})`,
    trackBg: `rgba(${r}, ${g}, ${b}, ${theme === 'dark' ? 0.46 : 0.44})`,
    glow: `rgba(${r}, ${g}, ${b}, ${theme === 'dark' ? 0.56 : 0.42})`,
    badgeBg: `rgba(${r}, ${g}, ${b}, ${theme === 'dark' ? 0.22 : 0.14})`,
  };
}

/**
 * Builds the exact 7-stop horizontal mineral-pigment rainbow linear-gradient CSS value
 * matching RAINBOW_RAIL_SPECTRUM_STOPS.
 */
export function buildRainbowSpectrumLinearGradient(theme: 'light' | 'dark'): string {
  const stops =
    theme === 'dark' ? RAINBOW_RAIL_SPECTRUM_STOPS.dark : RAINBOW_RAIL_SPECTRUM_STOPS.light;
  const last = Math.max(1, stops.length - 1);
  const parts = stops.map(([r, g, b], idx) => {
    const pct = Math.round((idx / last) * 1000) / 10;
    return `rgb(${r}, ${g}, ${b}) ${pct}%`;
  });
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}

/**
 * Returns the 0-based active slot index in a RainbowRailPlan (or -1 if empty).
 */
export function findActiveRainbowSlotIndex(plan: RainbowRailPlan): number {
  if (plan.slots.length === 0) return -1;
  const idx = plan.slots.findIndex((s) => s.isActive);
  return idx >= 0 ? idx : 0;
}

/**
 * Normalized 0..1 position of a rainbow slot along a 1D rail / horizontal progress scrubber.
 * Single-slot plans anchor at 0; multi-slot plans span 0..1 inclusively.
 */
export function resolveRainbowSlotRatio(slotIndex: number, totalSlots: number): number {
  const safeTotal = Math.max(0, Math.floor(totalSlots));
  if (safeTotal <= 1) return 0;
  const clamped = Math.max(0, Math.min(safeTotal - 1, Math.floor(slotIndex)));
  return clamped / (safeTotal - 1);
}

/**
 * Maps a normalized 0..1 horizontal pointer ratio on a uniform scrubber
 * to the exact nearest 0-based rainbow slot index (0..totalSlots-1).
 */
export function resolveRainbowSlotIndexFromRatio(ratio: number, totalSlots: number): number {
  const safeTotal = Math.max(0, Math.floor(totalSlots));
  if (safeTotal <= 1) return 0;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return Math.min(safeTotal - 1, Math.max(0, Math.round(clamped * (safeTotal - 1))));
}

/**
 * Maps a normalized 0..1 horizontal ratio directly to its matching RainbowRailSlot in `plan`.
 */
export function resolveRainbowSlotByRatio(
  plan: RainbowRailPlan,
  ratio: number
): RainbowRailSlot | null {
  if (plan.slots.length === 0) return null;
  const idx = resolveRainbowSlotIndexFromRatio(ratio, plan.slots.length);
  return plan.slots[idx] ?? null;
}

const IAST_VOWEL_TOKEN_RE = /(?:ai|au|[āīūṝḹeo]|[aiuṛḷ])/gi;
const LONG_VOWEL_RE = /^(?:ai|au|[āīūṝḹeo])$/i;
const COMPACT_CHAR_RE = /[\p{L}\p{N}\u3400-\u9FFF\u{11580}-\u{115FF}]/gu;

/**
 * Fast, prosody-aware relative chanting duration estimate for a single verse.
 * Long Sanskrit vowels / diphthongs weigh ~1.7 morae, short vowels ~1.0 mora, plus a base
 * breathing pause so even 1-syllable seed mantras stay clearly visible & hoverable.
 */
export function estimateVerseDurationWeight(verse: DharaniVerse | undefined): number {
  if (!verse) return 4;
  const iast = (verse.iast || verse.tibetanTtsIast || '').trim();
  if (iast) {
    const matches = iast.match(IAST_VOWEL_TOKEN_RE);
    if (matches && matches.length > 0) {
      let morae = 0;
      for (let i = 0; i < matches.length; i++) {
        morae += LONG_VOWEL_RE.test(matches[i]) ? 1.65 : 1.0;
      }
      return Math.min(36, Math.max(3, 1.8 + morae));
    }
  }
  const fallbackText = (
    verse.classicalTranslitZh ||
    verse.modernPhoneticZh ||
    verse.siddhamOriginal ||
    ''
  ).trim();
  if (fallbackText) {
    const chars = fallbackText.match(COMPACT_CHAR_RE);
    if (chars && chars.length > 0) {
      return Math.min(36, Math.max(3, 1.8 + chars.length * 1.15));
    }
  }
  return 4;
}

/**
 * Builds duration-weighted horizontal rainbow segments matching `plan.slots` 1-to-1 so each
 * colored bar on the bottom progress bar visually reflects that sentence's or chapter's
 * relative chanting duration and content length.
 */
export function buildRainbowScrubberSegments(
  plan: RainbowRailPlan,
  verses: readonly DharaniVerse[]
): readonly RainbowScrubberSegment[] {
  if (plan.slots.length === 0) return [];

  const rawWeights: number[] = [];
  let totalWeight = 0;
  const isChapterMode = Boolean(plan.isChapterMode);

  for (let i = 0; i < plan.slots.length; i++) {
    const slot = plan.slots[i];
    let w = 0;
    const start = Math.max(0, slot.rangeStartIdx);
    const end = Math.max(start, Math.min(Math.max(0, verses.length - 1), slot.rangeEndIdx));

    if (isChapterMode && typeof slot.chapterCharCount === 'number' && slot.chapterCharCount > 0) {
      // Gentle perceptual power compression (`charCount^0.45`) keeps long chapters visually wider
      // while ensuring short chapters remain clearly visible and comfortably clickable/tappable.
      w = Math.min(48, Math.max(4, Math.pow(slot.chapterCharCount, 0.45)));
    } else if (verses.length === 0) {
      w = 4;
    } else if (end - start > 120) {
      // Fast O(1) estimate for huge sampled ranges (> 120 verses) so 76k-206k sutras stay 60fps
      w = Math.max(4, (end - start + 1) * 8);
    } else {
      for (let v = start; v <= end; v++) {
        w += estimateVerseDurationWeight(verses[v]);
      }
    }
    const safeWeight = Math.max(2, Math.round(w * 10) / 10);
    rawWeights.push(safeWeight);
    totalWeight += safeWeight;
  }

  const safeTotalWeight = totalWeight > 0 ? totalWeight : plan.slots.length;
  const segments: RainbowScrubberSegment[] = [];
  let cursor = 0;
  for (let i = 0; i < plan.slots.length; i++) {
    const weight = rawWeights[i];
    const startRatio = cursor;
    const endRatio = i === plan.slots.length - 1 ? 1 : Math.min(1, cursor + weight / safeTotalWeight);
    const widthRatio = Math.max(0, endRatio - startRatio);
    segments.push({
      slot: plan.slots[i],
      weight,
      startRatio,
      endRatio,
      widthRatio,
    });
    cursor = endRatio;
  }

  return segments;
}

/**
 * Maps a normalized 0..1 horizontal pointer ratio on the duration-weighted bottom scrubber
 * to the exact containing segment index (0..segments.length-1).
 */
export function resolveRainbowSegmentIndexFromRatio(
  segments: readonly RainbowScrubberSegment[],
  ratio: number
): number {
  if (segments.length <= 1) return 0;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  if (clamped <= 0) return 0;
  if (clamped >= 1) return segments.length - 1;
  for (let i = 0; i < segments.length; i++) {
    if (clamped <= segments[i].endRatio) {
      return i;
    }
  }
  return segments.length - 1;
}

/**
 * Computes the sub-segment progress span `[baseFraction, baseFraction + verseSpanFraction]`
 * for `activeVerseIdx` inside `slot`, so the active horizontal rainbow bar fills smoothly
 * left-to-right across single-verse slots, sampled ranges, and canonical chapter bars.
 */
export function resolveActiveSlotProgressSpan(
  slot: RainbowRailSlot | null | undefined,
  activeVerseIdx: number,
  verses: readonly DharaniVerse[]
): ActiveSlotProgressSpan {
  if (!slot || slot.rangeEndIdx <= slot.rangeStartIdx || verses.length === 0) {
    return { baseFraction: 0, verseSpanFraction: 1 };
  }
  const start = Math.max(0, slot.rangeStartIdx);
  const end = Math.max(start, Math.min(verses.length - 1, slot.rangeEndIdx));
  const clampedVerse = Math.max(start, Math.min(end, activeVerseIdx));
  const spanCount = end - start + 1;
  if (spanCount > 120) {
    const before = clampedVerse - start;
    return {
      baseFraction: Math.max(0, Math.min(1, before / spanCount)),
      verseSpanFraction: Math.max(0.015, Math.min(1, 1 / spanCount)),
    };
  }
  let total = 0;
  let before = 0;
  let current = 0;
  for (let v = start; v <= end; v++) {
    const w = estimateVerseDurationWeight(verses[v]);
    if (v < clampedVerse) before += w;
    else if (v === clampedVerse) current = w;
    total += w;
  }
  if (total <= 0) return { baseFraction: 0, verseSpanFraction: 1 };
  return {
    baseFraction: Math.max(0, Math.min(1, before / total)),
    verseSpanFraction: Math.max(0.05, Math.min(1, current / total)),
  };
}

/**
 * Builds a chapter-aligned `RainbowRailPlan` where each horizontal bar segment represents
 * one canonical scripture chapter (品/卷/章/分) — matching Douyin's segmented chapter progress bar.
 * For colossal 100+ chapter canons (e.g. 200-fascicle Mahāprajñāpāramitā), groups contiguous
 * chapters cleanly into <= `maxDirectSlots` chapter-aligned buckets without ever splitting mid-chapter.
 */
function buildChapterMantraSlotMeta(
  chapters: readonly SutraChapter[],
  rangeStartIdx: number,
  rangeEndIdx: number
): {
  chapterMantraCount?: number;
  chapterMantraSummary?: string;
  chapterMantraMarkers?: readonly number[];
} {
  const allTitles: string[] = [];
  const rawPositions: number[] = [];
  const span = Math.max(1, rangeEndIdx - rangeStartIdx + 1);
  for (const ch of chapters) {
    if (!ch.mantras || ch.mantras.length === 0) continue;
    for (const m of ch.mantras) {
      if (allTitles.length < 3) allTitles.push(m.shortTitle);
      const ratio = Math.min(0.96, Math.max(0.04, (m.startVerseIdx - rangeStartIdx) / span));
      rawPositions.push(Math.round(ratio * 1000) / 1000);
    }
  }
  const totalCount = rawPositions.length;
  if (totalCount === 0) return {};

  // Cap rendered pinpoint ticks at 16 evenly spaced markers so ultra-dense chapters stay sleek
  let markers = rawPositions;
  if (rawPositions.length > 16) {
    markers = [];
    for (let k = 0; k < 16; k++) {
      markers.push(rawPositions[Math.floor((k * rawPositions.length) / 16)]);
    }
  }
  const summary =
    totalCount > allTitles.length
      ? `${allTitles.join('、')} 等 ${totalCount} 咒`
      : allTitles.join('、');

  return {
    chapterMantraCount: totalCount,
    chapterMantraSummary: summary,
    chapterMantraMarkers: markers,
  };
}

export function buildChapterRainbowRailPlan(
  chapters: readonly SutraChapter[],
  totalVerses: number,
  activeVerseIdx: number,
  maxDirectSlots = MAX_DIRECT_RAINBOW_SLOTS
): RainbowRailPlan {
  if (chapters.length < 2 || totalVerses <= 0) {
    return buildRainbowRailSlots(totalVerses, activeVerseIdx, maxDirectSlots);
  }

  const safeTotal = Math.max(1, Math.floor(totalVerses));
  const clampedActive = Math.max(0, Math.min(safeTotal - 1, Math.floor(activeVerseIdx || 0)));
  const activeChapterIdx = Math.max(0, findChapterIndexForVerse(chapters, clampedActive));

  if (chapters.length <= maxDirectSlots) {
    const density: RainbowRailDensity =
      chapters.length <= 16 ? 'spacious' : chapters.length <= 42 ? 'comfortable' : 'compact';
    const slots: RainbowRailSlot[] = chapters.map((ch, idx) => {
      const isActive = idx === activeChapterIdx;
      const verseIdx = isActive ? clampedActive : ch.startVerseIdx;
      const mantraMeta = buildChapterMantraSlotMeta([ch], ch.startVerseIdx, ch.endVerseIdx);
      return {
        slotIndex: idx,
        verseIdx,
        verseNumber: verseIdx + 1,
        rangeStartIdx: ch.startVerseIdx,
        rangeEndIdx: ch.endVerseIdx,
        isActive,
        chapterIndex: idx,
        chapterEndIndex: idx,
        chapterKind: ch.kind,
        chapterOrdinalLabel: ch.ordinalLabel,
        chapterTitle: ch.title,
        chapterShortTitle: ch.shortTitle,
        chapterJuanLabel: ch.juanRangeLabel,
        chapterExcerpt: ch.excerpt,
        chapterCharCount: ch.charCount,
        ...mantraMeta,
      };
    });
    return {
      slots,
      totalVerses: safeTotal,
      isSampled: false,
      density,
      isChapterMode: true,
      totalChapters: chapters.length,
    };
  }

  // Group contiguous chapters cleanly into <= SAMPLED_RAINBOW_SLOTS chapter-aligned slots
  const count = Math.min(chapters.length, Math.max(32, SAMPLED_RAINBOW_SLOTS));
  const slots: RainbowRailSlot[] = [];
  for (let s = 0; s < count; s++) {
    const chStart = Math.floor((s * chapters.length) / count);
    const chEnd = Math.max(
      chStart,
      Math.min(chapters.length - 1, Math.floor(((s + 1) * chapters.length) / count) - 1)
    );
    const firstCh = chapters[chStart];
    const lastCh = chapters[chEnd];
    const isActive = activeChapterIdx >= chStart && activeChapterIdx <= chEnd;
    const focusCh = isActive ? chapters[activeChapterIdx] : firstCh;
    const verseIdx = isActive ? clampedActive : firstCh.startVerseIdx;
    let charSum = 0;
    for (let c = chStart; c <= chEnd; c++) charSum += chapters[c].charCount;
    const mantraMeta = buildChapterMantraSlotMeta(
      chapters.slice(chStart, chEnd + 1),
      firstCh.startVerseIdx,
      lastCh.endVerseIdx
    );

    const groupTitle =
      chEnd > chStart
        ? `${focusCh.title}（含 ${chEnd - chStart + 1} ${focusCh.kind === 'mantra' ? '咒' : '章'}）`
        : focusCh.title;

    slots.push({
      slotIndex: s,
      verseIdx,
      verseNumber: verseIdx + 1,
      rangeStartIdx: firstCh.startVerseIdx,
      rangeEndIdx: lastCh.endVerseIdx,
      isActive,
      chapterIndex: isActive ? activeChapterIdx : chStart,
      chapterEndIndex: chEnd,
      chapterKind: focusCh.kind,
      chapterOrdinalLabel:
        chEnd > chStart && !isActive
          ? `${firstCh.ordinalLabel}–${lastCh.ordinalLabel}`
          : focusCh.ordinalLabel,
      chapterTitle: groupTitle,
      chapterShortTitle: focusCh.shortTitle,
      chapterJuanLabel: focusCh.juanRangeLabel,
      chapterExcerpt: focusCh.excerpt,
      chapterCharCount: charSum,
      ...mantraMeta,
    });
  }

  return {
    slots,
    totalVerses: safeTotal,
    isSampled: true,
    density: 'compact',
    isChapterMode: true,
    totalChapters: chapters.length,
  };
}

export function buildRainbowRailSlots(
  totalVerses: number,
  activeVerseIdx: number,
  maxDirectSlots = MAX_DIRECT_RAINBOW_SLOTS
): RainbowRailPlan {
  const safeTotal = Math.max(0, Math.floor(totalVerses));
  if (safeTotal === 0) {
    return {
      slots: [],
      totalVerses: 0,
      isSampled: false,
      density: 'spacious',
    };
  }

  const clampedActive = Math.max(0, Math.min(safeTotal - 1, Math.floor(activeVerseIdx || 0)));

  if (safeTotal <= maxDirectSlots) {
    const density: RainbowRailDensity =
      safeTotal <= 24 ? 'spacious' : safeTotal <= 50 ? 'comfortable' : 'compact';
    const slots: RainbowRailSlot[] = [];
    for (let i = 0; i < safeTotal; i++) {
      slots.push({
        slotIndex: i,
        verseIdx: i,
        verseNumber: i + 1,
        rangeStartIdx: i,
        rangeEndIdx: i,
        isActive: i === clampedActive,
      });
    }
    return {
      slots,
      totalVerses: safeTotal,
      isSampled: false,
      density,
    };
  }

  // Sampled minimap for ultra-long entries (> maxDirectSlots verses):
  // spans exact start (0) to exact end (safeTotal - 1) and pins the active slot to clampedActive.
  const count = Math.min(safeTotal, Math.max(24, SAMPLED_RAINBOW_SLOTS));
  const activeSlotIdx = Math.min(
    count - 1,
    Math.max(0, Math.round((clampedActive / (safeTotal - 1)) * (count - 1)))
  );

  const slots: RainbowRailSlot[] = [];
  for (let s = 0; s < count; s++) {
    const rangeStartIdx = Math.floor((s * safeTotal) / count);
    const rangeEndIdx = Math.max(
      rangeStartIdx,
      Math.min(safeTotal - 1, Math.floor(((s + 1) * safeTotal) / count) - 1)
    );
    let verseIdx: number;
    if (s === 0) {
      verseIdx = 0;
    } else if (s === count - 1) {
      verseIdx = safeTotal - 1;
    } else if (s === activeSlotIdx) {
      verseIdx = clampedActive;
    } else {
      verseIdx = Math.min(
        safeTotal - 1,
        Math.max(0, Math.round((s / (count - 1)) * (safeTotal - 1)))
      );
    }

    slots.push({
      slotIndex: s,
      verseIdx,
      verseNumber: verseIdx + 1,
      rangeStartIdx: s === activeSlotIdx ? Math.min(rangeStartIdx, clampedActive) : rangeStartIdx,
      rangeEndIdx: s === activeSlotIdx ? Math.max(rangeEndIdx, clampedActive) : rangeEndIdx,
      isActive: s === activeSlotIdx,
    });
  }

  return {
    slots,
    totalVerses: safeTotal,
    isSampled: true,
    density: 'compact',
  };
}

/** Astral-safe truncation so Siddhaṃ (U+11580–U+115FF) surrogate pairs are never split mid-glyph. */
function truncateCodePoints(raw: string, maxCodePoints: number): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  const chars = Array.from(normalized);
  if (chars.length <= maxCodePoints) return normalized;
  return `${chars.slice(0, maxCodePoints).join('').trimEnd()}…`;
}

const PREVIEW_LAYER_ORDER: ReadonlyArray<{
  id: TheaterScriptLayerId;
  key: keyof TheaterStageLayerFlags;
  label: string;
  maxCodePoints: number;
}> = [
  { id: 'siddham', key: 'showSiddham', label: '悉昙', maxCodePoints: 40 },
  { id: 'tibetan', key: 'showTibetan', label: '藏文', maxCodePoints: 40 },
  { id: 'phonetic', key: 'showModernPhoneticZh', label: '拼读', maxCodePoints: 48 },
  { id: 'classical', key: 'showClassicalZh', label: '古汉', maxCodePoints: 44 },
  { id: 'iast', key: 'showIast', label: 'IAST', maxCodePoints: 62 },
  { id: 'devanagari', key: 'showDevanagari', label: '天城', maxCodePoints: 44 },
  { id: 'meaning', key: 'showMeaningZh', label: '释义', maxCodePoints: 52 },
];

function extractDisplayForLayer(
  display: ReturnType<typeof resolveTheaterVerseDisplay>,
  id: TheaterScriptLayerId
): string {
  switch (id) {
    case 'siddham':
      return display.siddham;
    case 'tibetan':
      return display.tibetan || '';
    case 'phonetic':
      return display.modernPhoneticZh;
    case 'iast':
      return display.iast;
    case 'classical':
      return display.classicalZh;
    case 'devanagari':
      return display.devanagari;
    case 'meaning':
      return display.meaningZh;
  }
}

export function buildRainbowVerseTooltipPreview(
  verse: DharaniVerse | undefined,
  slot: RainbowRailSlot,
  totalVerses: number,
  stageLayers: TheaterStageLayerFlags,
  totalChapters?: number
): RainbowVerseTooltipPreview {
  const safeTotal = Math.max(1, totalVerses);
  const rangeLabelZh =
    slot.rangeEndIdx > slot.rangeStartIdx
      ? `第 ${slot.rangeStartIdx + 1}–${slot.rangeEndIdx + 1} 句`
      : null;

  const chapterMeta =
    slot.chapterTitle !== undefined
      ? {
          chapterIndex: slot.chapterIndex,
          totalChapters,
          chapterKind: slot.chapterKind,
          chapterOrdinalLabel: slot.chapterOrdinalLabel,
          chapterTitle: slot.chapterTitle,
          chapterJuanLabel: slot.chapterJuanLabel,
          chapterVerseCount: Math.max(1, slot.rangeEndIdx - slot.rangeStartIdx + 1),
          chapterExcerpt: slot.chapterExcerpt,
          chapterMantraCount: slot.chapterMantraCount,
          chapterMantraSummary: slot.chapterMantraSummary,
        }
      : {};

  if (!verse) {
    return {
      verseIdx: slot.verseIdx,
      verseNumber: slot.verseNumber,
      totalVerses: safeTotal,
      isActive: slot.isActive,
      rangeLabelZh,
      lines: [],
      ...chapterMeta,
    };
  }

  const display = resolveTheaterVerseDisplay(verse, false);
  const lines: RainbowTooltipLine[] = [];

  for (const spec of PREVIEW_LAYER_ORDER) {
    if (!stageLayers[spec.key]) continue;
    const raw = extractDisplayForLayer(display, spec.id);
    const text = truncateCodePoints(raw, spec.maxCodePoints);
    if (!text) continue;
    lines.push({
      layerId: spec.id,
      label: spec.label,
      text,
    });
    if (lines.length >= 3) break;
  }

  // Fallback: if currently toggled layers are empty on this verse, pick the clearest available line
  if (lines.length === 0) {
    const fallbackOrder: TheaterScriptLayerId[] = [
      'phonetic',
      'classical',
      'iast',
      'siddham',
      'devanagari',
      'meaning',
    ];
    for (const id of fallbackOrder) {
      const spec = PREVIEW_LAYER_ORDER.find((s) => s.id === id)!;
      const text = truncateCodePoints(extractDisplayForLayer(display, id), spec.maxCodePoints);
      if (text) {
        lines.push({ layerId: id, label: spec.label, text });
        break;
      }
    }
  }

  return {
    verseIdx: slot.verseIdx,
    verseNumber: slot.verseNumber,
    totalVerses: safeTotal,
    isActive: slot.isActive,
    rangeLabelZh,
    lines,
    ...chapterMeta,
  };
}
