/**
 * src/core/theater/theaterRainbowRail.ts
 *
 * Pure layout, mineral-pigment rainbow spectrum, and hover preview builders for
 * the Left-Edge Floating Rainbow Verse Rail in the Douyin Immersive Mantra Theater.
 */

import type { DharaniVerse } from '../../types/kosaTypes';
import { resolveTheaterVerseDisplay } from './theaterFeed';
import type { TheaterScriptLayerId, TheaterStageLayerFlags } from './theaterInterlinear';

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
}

export interface RainbowRailPlan {
  readonly slots: readonly RainbowRailSlot[];
  readonly totalVerses: number;
  readonly isSampled: boolean;
  readonly density: RainbowRailDensity;
}

export interface RainbowSlotColor {
  readonly fill: string;
  readonly glow: string;
  readonly badgeBg: string;
  readonly rgb: readonly [number, number, number];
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
    glow: `rgba(${r}, ${g}, ${b}, ${theme === 'dark' ? 0.56 : 0.42})`,
    badgeBg: `rgba(${r}, ${g}, ${b}, ${theme === 'dark' ? 0.22 : 0.14})`,
  };
}

/**
 * Builds the exact 7-stop horizontal mineral-pigment rainbow linear-gradient CSS value
 * matching RAINBOW_RAIL_SPECTRUM_STOPS so the bottom progress fill aligns pixel-for-pixel
 * with the rainbow progress dots and the left rainbow rail.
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
 * Maps a normalized 0..1 horizontal pointer ratio on the bottom playback scrubber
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
  stageLayers: TheaterStageLayerFlags
): RainbowVerseTooltipPreview {
  const safeTotal = Math.max(1, totalVerses);
  const rangeLabelZh =
    slot.rangeEndIdx > slot.rangeStartIdx
      ? `第 ${slot.rangeStartIdx + 1}–${slot.rangeEndIdx + 1} 句段`
      : null;

  if (!verse) {
    return {
      verseIdx: slot.verseIdx,
      verseNumber: slot.verseNumber,
      totalVerses: safeTotal,
      isActive: slot.isActive,
      rangeLabelZh,
      lines: [],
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
  };
}
