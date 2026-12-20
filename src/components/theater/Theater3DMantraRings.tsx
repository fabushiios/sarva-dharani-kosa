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
  buildVerseStreamForScript,
  detectScriptClassForOption,
  estimateClusterEmWidth,
  extractCenterBija,
  getRingSeparatorForScriptOption,
  measureClustersEmWidth,
  resolveMantraContentPlan,
  splitScriptGraphemes,
  type MantraContentSelection,
  type MantraRingScriptClass,
  type MantraScriptOptionId,
  type ResolvedMantraContentPlan,
  type VerseClusterStreamItem,
} from '../../core/theater/mantraVisualContent';
import { SIDDHAM_OM_BASE_PATH, SIDDHAM_OM_MARK_PATH } from '../common/BrandSealIcon';
import { usePlaybackSyllable } from '../audio/usePlaybackSelector';

// ==========================================================================
// 1. Full-Content 3D Conical Mantra Pagoda (全本 3D 圆锥咒塔) Model & Engine
// ==========================================================================

export interface ConicalPagodaGlyphChunk {
  text: string;
  /** Clockwise angular fraction [0..1) around this conical tier */
  midFrac: number;
  /** Original verse index (0-based), or null for separators / repeat-fill copies */
  verseIdx: number | null;
  isDivider: boolean;
}

export interface ConicalPagodaTier {
  index: number;
  scriptId: MantraScriptOptionId;
  scriptClass: MantraRingScriptClass;
  /** Conical radius in 600×600 virtual space (increases monotonically top -> bottom) */
  radius: number;
  /** Vertical elevation in 600×600 virtual space (negative = upper spire, positive = lower base) */
  y: number;
  fontSize: number;
  capacityUnits: number;
  text: string;
  /** Pre-grouped tangent glyph tokens for zero-allocation 60fps 3D Canvas projection */
  chunks: ConicalPagodaGlyphChunk[];
  /** Distinct verse indices contained in this tier */
  verseIndices: number[];
}

export interface FullConicalPagodaModel {
  centerBijaSiddham: string | null;
  contentPlan: ResolvedMantraContentPlan;
  totalVersesIncluded: number;
  tiers: ConicalPagodaTier[];
  /** Maps verseIdx -> array of tier indices where that verse appears */
  verseTierMap: ReadonlyMap<number, number[]>;
}

const PAGODA_MODEL_CACHE = new Map<string, FullConicalPagodaModel>();

function resolvePagodaCanvasFontFamily(scriptClass: MantraRingScriptClass): string {
  switch (scriptClass) {
    case 'mw-ring-han':
      return '"Sarva Rare Han", "Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif';
    case 'mw-ring-iast':
      return '"Gentium Plus", "Noto Serif", "Times New Roman", Georgia, serif';
    case 'mw-ring-deva':
      return '"Noto Sans Devanagari", "Kohinoor Devanagari", "Devanagari Sangam MN", serif';
    case 'mw-ring-tibetan':
      return '"Noto Serif Tibetan", "Kailasa", "Microsoft Himalaya", "Gentium Plus", serif';
    case 'mw-ring-mixed':
      return '"Noto Sans Siddham", "Sarva Rare Han", "Noto Serif SC", serif';
    case 'mw-ring-siddham':
    default:
      return '"Noto Sans Siddham", "Noto Serif SC", serif';
  }
}

interface PagodaScriptPalette {
  face: string;
  depth: string;
  glow: string;
  orbit: string;
  orbitHighlight: string;
}

function resolvePagodaPalette(
  scriptId: MantraScriptOptionId,
  isMixed: boolean,
  themeMode: 'dark' | 'light'
): PagodaScriptPalette {
  if (themeMode === 'light') {
    if (!isMixed) {
      return {
        face: '#a11f1d',
        depth: '#5c100f',
        glow: 'rgba(214, 152, 46, 0.42)',
        orbit: 'rgba(164, 58, 36, 0.24)',
        orbitHighlight: 'rgba(216, 156, 42, 0.65)',
      };
    }
    switch (scriptId) {
      case 'siddham':
        return {
          face: '#a42220',
          depth: '#59100e',
          glow: 'rgba(196, 56, 42, 0.34)',
          orbit: 'rgba(164, 34, 32, 0.26)',
          orbitHighlight: 'rgba(218, 150, 44, 0.6)',
        };
      case 'han':
        return {
          face: '#1b5b44',
          depth: '#0c3325',
          glow: 'rgba(27, 91, 68, 0.3)',
          orbit: 'rgba(27, 91, 68, 0.22)',
          orbitHighlight: 'rgba(46, 140, 102, 0.56)',
        };
      case 'iast':
        return {
          face: '#1e4b6d',
          depth: '#0f283d',
          glow: 'rgba(30, 75, 109, 0.28)',
          orbit: 'rgba(30, 75, 109, 0.22)',
          orbitHighlight: 'rgba(54, 118, 168, 0.56)',
        };
      case 'devanagari':
        return {
          face: '#8c5a10',
          depth: '#4a2d05',
          glow: 'rgba(140, 90, 16, 0.3)',
          orbit: 'rgba(140, 90, 16, 0.24)',
          orbitHighlight: 'rgba(196, 138, 34, 0.58)',
        };
      case 'diplomatic':
      default:
        return {
          face: '#5a321a',
          depth: '#2b160a',
          glow: 'rgba(110, 62, 32, 0.3)',
          orbit: 'rgba(110, 62, 32, 0.22)',
          orbitHighlight: 'rgba(176, 112, 56, 0.55)',
        };
    }
  }

  // Dark / Sacred Cinema Lightbox Theme (luminous golden / celestial carved relief)
  if (!isMixed) {
    return {
      face: '#ffe999',
      depth: '#874814',
      glow: 'rgba(252, 212, 104, 0.78)',
      orbit: 'rgba(248, 206, 118, 0.24)',
      orbitHighlight: 'rgba(255, 232, 148, 0.62)',
    };
  }
  switch (scriptId) {
    case 'siddham':
      return {
        face: '#fff2be',
        depth: '#8b4e14',
        glow: 'rgba(252, 214, 112, 0.84)',
        orbit: 'rgba(246, 208, 120, 0.28)',
        orbitHighlight: 'rgba(255, 228, 138, 0.65)',
      };
    case 'han':
      return {
        face: '#d6ffed',
        depth: '#195e47',
        glow: 'rgba(118, 234, 188, 0.78)',
        orbit: 'rgba(130, 224, 188, 0.24)',
        orbitHighlight: 'rgba(156, 245, 208, 0.6)',
      };
    case 'iast':
      return {
        face: '#d9eeff',
        depth: '#1c4972',
        glow: 'rgba(134, 198, 252, 0.78)',
        orbit: 'rgba(148, 200, 244, 0.24)',
        orbitHighlight: 'rgba(172, 220, 255, 0.6)',
      };
    case 'devanagari':
      return {
        face: '#ffe2ad',
        depth: '#75440f',
        glow: 'rgba(244, 190, 96, 0.78)',
        orbit: 'rgba(244, 190, 96, 0.24)',
        orbitHighlight: 'rgba(255, 214, 132, 0.6)',
      };
    case 'diplomatic':
    default:
      return {
        face: '#fff2e4',
        depth: '#7c4e36',
        glow: 'rgba(248, 196, 162, 0.75)',
        orbit: 'rgba(244, 194, 162, 0.24)',
        orbitHighlight: 'rgba(255, 216, 188, 0.58)',
      };
  }
}

interface InternalPagodaTierSlot {
  index: number;
  scriptId: MantraScriptOptionId;
  radius: number;
  y: number;
  fontSize: number;
  capacityUnits: number;
  clusters: Array<{ text: string; width: number; verseIdx: number | null; isDivider: boolean }>;
  usedUnits: number;
  verseSet: Set<number>;
}

/**
 * Packs a single script's FULL verse stream (100% of all verses) across a designated list of
 * conical tier slots (top spire -> broad base), smoothly repeat-filling remaining space on short
 * mantras and normalizing 360° spacing so every tier forms an unbroken luminous circle!
 */
function packScriptStreamIntoPagodaSlots(
  items: VerseClusterStreamItem[],
  slots: InternalPagodaTierSlot[],
  separator: string
): void {
  if (slots.length === 0 || items.length === 0) return;

  const sepClusters = splitScriptGraphemes(separator);
  const sepWidth = measureClustersEmWidth(sepClusters);
  let totalStreamEm = 0;
  for (let i = 0; i < items.length; i++) {
    totalStreamEm += items[i].emWidth;
    if (i > 0) totalStreamEm += sepWidth;
  }

  let slotCursor = 0;

  const appendClusters = (
    clusters: string[],
    verseIdx: number | null,
    isDivider: boolean,
    allowFinalOverflow: boolean
  ): boolean => {
    for (let i = 0; i < clusters.length; i++) {
      const cl = clusters[i];
      const w = estimateClusterEmWidth(cl);
      let slot = slots[slotCursor];

      if (slot.usedUnits + w > slot.capacityUnits && slotCursor < slots.length - 1) {
        slotCursor++;
        slot = slots[slotCursor];
      }
      if (slot.usedUnits + w > slot.capacityUnits && !allowFinalOverflow) {
        return false;
      }
      slot.clusters.push({ text: cl, width: w, verseIdx, isDivider });
      slot.usedUnits += w;
      if (verseIdx !== null) {
        slot.verseSet.add(verseIdx);
      }
    }
    return true;
  };

  // Primary pass: 100% of ALL verses (NEVER truncates!)
  for (let i = 0; i < items.length; i++) {
    if (i > 0) {
      appendClusters(sepClusters, null, true, true);
    }
    appendClusters(items[i].clusters, items[i].verseIdx, false, true);
  }

  // Secondary fill pass for short/medium mantras so every tier forms a complete 360° ring
  let didRepeat = false;
  const cycleEm = totalStreamEm + sepWidth;
  const topSlotCap = slots[0].capacityUnits;

  if (cycleEm <= topSlotCap * 0.92) {
    didRepeat = true;
    for (let s = slotCursor; s < slots.length; s++) {
      slotCursor = s;
      const slot = slots[s];
      let safety = 0;
      while (safety < 120) {
        const need = slot.usedUnits > 0 ? sepWidth + totalStreamEm : totalStreamEm;
        if (slot.usedUnits > 0 && slot.usedUnits + need + sepWidth > slot.capacityUnits * 1.02) {
          break;
        }
        if (slot.usedUnits > 0) {
          appendClusters(sepClusters, null, true, true);
        }
        for (let i = 0; i < items.length; i++) {
          if (i > 0) appendClusters(sepClusters, null, true, true);
          appendClusters(items[i].clusters, items[i].verseIdx, false, true);
        }
        safety++;
        if (slot.usedUnits + cycleEm + sepWidth > slot.capacityUnits * 1.02) break;
      }
      if (slot.usedUnits > 0) {
        for (let k = 0; k < sepClusters.length; k++) {
          const cl = sepClusters[k];
          slot.clusters.push({
            text: cl,
            width: estimateClusterEmWidth(cl),
            verseIdx: null,
            isDivider: true,
          });
          slot.usedUnits += estimateClusterEmWidth(cl);
        }
      }
    }
  } else {
    let safety = 0;
    while (slotCursor < slots.length && safety < 400) {
      const last = slots[slots.length - 1];
      if (last.usedUnits >= last.capacityUnits * 0.88) break;
      let fittedAny = false;
      for (let i = 0; i < items.length; i++) {
        if (!appendClusters(sepClusters, null, true, false)) break;
        if (!appendClusters(items[i].clusters, items[i].verseIdx, false, false)) break;
        fittedAny = true;
        didRepeat = true;
      }
      if (!fittedAny) break;
      safety++;
    }
  }

  // Normalize angular distribution around full 360° for cleanly filled tiers
  for (let s = 0; s < slots.length; s++) {
    const slot = slots[s];
    if (slot.usedUnits > slot.capacityUnits) {
      slot.capacityUnits = slot.usedUnits;
    } else if (
      didRepeat &&
      slot.usedUnits > 0 &&
      slot.usedUnits >= slot.capacityUnits * 0.42
    ) {
      slot.capacityUnits = slot.usedUnits;
    }
  }
}

/**
 * Groups sequential clusters along a conical tier into smooth tangent chunks (1 glyph per chunk
 * at readable sizes, up to 2–3 glyphs per chunk only on ultra-dense 487-verse tiers) so 3D
 * projection remains curved AND silky 60fps even on epic dhāraṇīs!
 */
function buildTierRenderChunks(
  slot: InternalPagodaTierSlot,
  totalClustersAcrossModel: number
): ConicalPagodaGlyphChunk[] {
  const out: ConicalPagodaGlyphChunk[] = [];
  const cap = Math.max(1, slot.capacityUnits);
  // Keep total 3D projected chunks around ~420-600 even for 30-tier 487-verse mixed epics
  // so every single character is drawn with zero truncation at silky 60fps!
  let maxBatch = slot.fontSize >= 12 ? 1 : slot.fontSize >= 8.2 ? 2 : 3;
  if (totalClustersAcrossModel > 5000) {
    maxBatch = Math.max(maxBatch, 7);
  } else if (totalClustersAcrossModel > 2600) {
    maxBatch = Math.max(maxBatch, 5);
  } else if (totalClustersAcrossModel > 1400) {
    maxBatch = Math.max(maxBatch, 4);
  }

  let usedUnits = 0;
  let i = 0;
  while (i < slot.clusters.length) {
    const first = slot.clusters[i];
    if (/^\s+$/.test(first.text)) {
      usedUnits += first.width;
      i++;
      continue;
    }

    let batchText = first.text;
    let batchW = first.width;
    const verseIdx = first.verseIdx;
    const isDivider = first.isDivider;
    i++;
    let count = 1;

    while (i < slot.clusters.length && count < maxBatch && !isDivider) {
      const next = slot.clusters[i];
      if (next.isDivider || next.verseIdx !== verseIdx || /^\s+$/.test(next.text)) break;
      if ((batchW + next.width) * slot.fontSize > slot.radius * 0.28) break;
      batchText += next.text;
      batchW += next.width;
      i++;
      count++;
    }

    const midFrac = (usedUnits + batchW * 0.5) / cap;
    if (midFrac < 0.999) {
      out.push({
        text: batchText,
        midFrac,
        verseIdx,
        isDivider,
      });
    }
    usedUnits += batchW;
  }

  return out;
}

/**
 * Builds and caches a **Full-Content 3D Conical Pagoda** model for ANY `DharaniEntry` and
 * chosen `MantraContentSelection` (`纯悉昙` / `纯汉字` / `纯IAST` / `混合`):
 * - Packs 100% of ALL verses (NEVER just the currently recited verse!) from narrow top spire
 *   down to broad grounded base.
 * - Supports both Pure Single-Script and Harmonic Multi-Script Mixed modes.
 */
export function buildFullConicalPagodaModel(
  entry: DharaniEntry,
  contentSelection?: MantraContentSelection | null
): FullConicalPagodaModel {
  const plan = resolveMantraContentPlan(entry, contentSelection);
  const cacheKey = `pagoda:${entry.id}:${entry.verses.length}:${entry.titleZh.length}:${entry.bijaIast || ''}:${plan.cacheKey}`;
  const hit = PAGODA_MODEL_CACHE.get(cacheKey);
  if (hit) return hit;

  const activeScripts = plan.activeScripts;
  const scriptCount = activeScripts.length;

  const streamsByScript = activeScripts.map((scriptId) => {
    const items = buildVerseStreamForScript(entry, scriptId, plan.originalScriptMode);
    const sample = items[0]?.text || '';
    const sep = getRingSeparatorForScriptOption(scriptId, sample);
    const sepW = measureClustersEmWidth(splitScriptGraphemes(sep));
    let totalEm = 0;
    for (let i = 0; i < items.length; i++) {
      totalEm += items[i].emWidth;
      if (i > 0) totalEm += sepW;
    }
    return { scriptId, items, sep, totalEm: Math.max(1, totalEm) };
  });

  // Conical frustum dimensions in 600×600 virtual space
  const Y_TOP = -164;
  const Y_BOTTOM = 192;
  const Y_SPAN = Y_BOTTOM - Y_TOP; // 356px vertical height
  const R_BOTTOM = 226;

  const minBands = scriptCount === 1 ? 6 : scriptCount === 2 ? 4 : 3;
  const maxTiers = scriptCount === 1 ? 26 : scriptCount === 2 ? 28 : 30;
  const maxBands = Math.max(minBands, Math.floor(maxTiers / scriptCount));

  const maxScriptEm = Math.max(...streamsByScript.map((s) => s.totalEm));

  const calcLaneCapacity = (nBands: number, fs: number): number => {
    const totalT = nBands * scriptCount;
    const rTop = totalT <= 8 ? 58 : totalT <= 14 ? 48 : 40;
    const spacing = Math.max(0.14, fs * 0.05);
    let minLaneCap = Infinity;
    for (let lane = 0; lane < scriptCount; lane++) {
      let laneCap = 0;
      for (let b = 0; b < nBands; b++) {
        const idx = b * scriptCount + lane;
        const t = totalT <= 1 ? 0.5 : idx / (totalT - 1);
        const r = rTop + (R_BOTTOM - rTop) * t;
        laneCap += (2 * Math.PI * r * 0.96) / (fs + spacing);
      }
      if (laneCap < minLaneCap) minLaneCap = laneCap;
    }
    return minLaneCap;
  };

  const approxAreaEm = (maxBands * Math.PI * (44 + R_BOTTOM)) / scriptCount;
  let fontSize = Math.min(26, Math.max(6.4, Math.sqrt((approxAreaEm * 14) / Math.max(8, maxScriptEm))));
  let bandCount = Math.max(
    minBands,
    Math.min(maxBands, Math.floor(Y_SPAN / (scriptCount * fontSize * 1.48)))
  );

  for (let iter = 0; iter < 20; iter++) {
    const laneCap = calcLaneCapacity(bandCount, fontSize);
    if (laneCap >= maxScriptEm * 1.03) break;
    if (bandCount < maxBands) {
      bandCount = Math.min(maxBands, bandCount + 1);
      const totalT = bandCount * scriptCount;
      fontSize = Math.max(5.2, Math.min(fontSize, Y_SPAN / totalT / 1.28));
    } else {
      fontSize = Math.max(4.4, fontSize * Math.sqrt(laneCap / (maxScriptEm * 1.05)));
    }
  }

  const totalTiers = bandCount * scriptCount;
  const verticalPitch = Y_SPAN / Math.max(1, totalTiers - 1);
  fontSize = Number(Math.min(fontSize, Math.max(4.6, verticalPitch * 0.78)).toFixed(2));
  const rTop = totalTiers <= 8 ? 58 : totalTiers <= 14 ? 48 : 40;
  const charPad = Math.max(0.14, fontSize * 0.05);

  const slots: InternalPagodaTierSlot[] = [];
  for (let k = 0; k < totalTiers; k++) {
    const t = totalTiers <= 1 ? 0.5 : k / (totalTiers - 1);
    const easedT = t * 0.88 + t * t * 0.12;
    const radius = Number((rTop + (R_BOTTOM - rTop) * easedT).toFixed(2));
    const y = Number((Y_TOP + Y_SPAN * t).toFixed(2));
    const scriptId = activeScripts[k % scriptCount];
    const tierFont = Number((fontSize * (0.94 + t * 0.12)).toFixed(2));
    const capacityUnits = (2 * Math.PI * radius * 0.96) / (tierFont + charPad);
    slots.push({
      index: k,
      scriptId,
      radius,
      y,
      fontSize: tierFont,
      capacityUnits,
      clusters: [],
      usedUnits: 0,
      verseSet: new Set<number>(),
    });
  }

  for (let lane = 0; lane < scriptCount; lane++) {
    const stream = streamsByScript[lane];
    const laneSlots = slots.filter((_, idx) => idx % scriptCount === lane);
    packScriptStreamIntoPagodaSlots(stream.items, laneSlots, stream.sep);
  }

  const totalClustersAcrossModel = slots.reduce((sum, s) => sum + s.clusters.length, 0);
  const verseTierMap = new Map<number, number[]>();
  const coveredVerses = new Set<number>();

  const tiers: ConicalPagodaTier[] = slots
    .filter((s) => s.clusters.length > 0)
    .map((s) => {
      const text = s.clusters.map((c) => c.text).join('');
      const verseIndices = Array.from(s.verseSet).sort((a, b) => a - b);
      for (const vi of verseIndices) {
        coveredVerses.add(vi);
        const list = verseTierMap.get(vi);
        if (list) list.push(s.index);
        else verseTierMap.set(vi, [s.index]);
      }
      return {
        index: s.index,
        scriptId: s.scriptId,
        scriptClass: detectScriptClassForOption(text, s.scriptId),
        radius: s.radius,
        y: s.y,
        fontSize: s.fontSize,
        capacityUnits: s.capacityUnits,
        text,
        chunks: buildTierRenderChunks(s, totalClustersAcrossModel),
        verseIndices,
      };
    });

  const model: FullConicalPagodaModel = {
    centerBijaSiddham: extractCenterBija(entry),
    contentPlan: plan,
    totalVersesIncluded: entry.verses.length > 0 ? coveredVerses.size : 0,
    tiers,
    verseTierMap,
  };

  if (PAGODA_MODEL_CACHE.size > 64) {
    PAGODA_MODEL_CACHE.clear();
  }
  PAGODA_MODEL_CACHE.set(cacheKey, model);
  return model;
}

// ==========================================================================
// 2. Canvas2D 3D Perspective Conical Pagoda Frame Renderer (Live + GIF Export!)
// ==========================================================================

let cachedPagodaOmPaths: { base: Path2D; mark: Path2D } | null = null;
function getPagodaOmPaths(): { base: Path2D; mark: Path2D } | null {
  if (typeof Path2D === 'undefined') return null;
  if (!cachedPagodaOmPaths) {
    cachedPagodaOmPaths = {
      base: new Path2D(SIDDHAM_OM_BASE_PATH),
      mark: new Path2D(SIDDHAM_OM_MARK_PATH),
    };
  }
  return cachedPagodaOmPaths;
}

export interface RenderConicalPagodaOptions {
  /** Canvas pixel width & height (square) */
  pixelSize: number;
  /** Clockwise rotation angle in radians (0 .. 2π seamless loop) */
  rotationRad: number;
  /** Camera elevation tilt in degrees (positive = looking slightly from above; default 16°) */
  tiltDeg?: number;
  /** Floating seed-syllable vertical bob offset in virtual px (default 0) */
  finialBobPx?: number;
  /** Currently recited verse index for golden halo highlight (null disables) */
  activeVerseIdx?: number | null;
  /** True when live audio recitation is active */
  isChanting?: boolean;
  /** Color theme ('dark' for modal/GIF dark obsidian, 'light' for Xuan paper) */
  themeMode?: 'dark' | 'light';
  /** If true, paints an opaque sacred backdrop (essential for GIF export!) */
  paintBackdrop?: boolean;
}

interface ProjectedGlyphItem {
  tier: ConicalPagodaTier;
  chunk: ConicalPagodaGlyphChunk;
  sx: number;
  sy: number;
  zRot: number;
  persp: number;
  facing: number;
  isSpoken: boolean;
}

/**
 * Renders one crisp, true-3D perspective frame of the Full-Content Conical Pagoda onto a 2D canvas.
 * Uses direct `setTransform` (no per-glyph save/restore or Gaussian shadowBlur) for silky 60fps!
 */
export function renderConicalPagodaFrame(
  ctx: CanvasRenderingContext2D,
  model: FullConicalPagodaModel,
  opts: RenderConicalPagodaOptions
): void {
  const {
    pixelSize,
    rotationRad,
    tiltDeg = 16,
    finialBobPx = 0,
    activeVerseIdx = null,
    isChanting = false,
    themeMode = 'dark',
    paintBackdrop = false,
  } = opts;

  const scale = pixelSize / 600;
  const cx = 300;
  const cy = 326;
  const fov = 940;
  const tiltRad = (tiltDeg * Math.PI) / 180;
  const cosTilt = Math.cos(tiltRad);
  const sinTilt = Math.sin(tiltRad);
  const TWO_PI = Math.PI * 2;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (paintBackdrop) {
    const bgGrad = ctx.createRadialGradient(
      pixelSize * 0.5,
      pixelSize * 0.46,
      pixelSize * 0.04,
      pixelSize * 0.5,
      pixelSize * 0.5,
      pixelSize * 0.72
    );
    if (themeMode === 'light') {
      bgGrad.addColorStop(0, '#fffaf0');
      bgGrad.addColorStop(0.55, '#f6ecda');
      bgGrad.addColorStop(1, '#e8d7bc');
    } else {
      bgGrad.addColorStop(0, '#1c1518');
      bgGrad.addColorStop(0.45, '#10121d');
      bgGrad.addColorStop(1, '#070910');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, pixelSize, pixelSize);
  } else {
    ctx.clearRect(0, 0, pixelSize, pixelSize);
  }

  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  // 1. Sacred Conical Stupa Ambient Aura + Central Luminous Axis Beam
  const auraGrad = ctx.createRadialGradient(cx, cy + 12, 16, cx, cy + 12, 265);
  if (themeMode === 'light') {
    auraGrad.addColorStop(0, 'rgba(202, 138, 44, 0.16)');
    auraGrad.addColorStop(0.45, 'rgba(176, 46, 36, 0.08)');
    auraGrad.addColorStop(1, 'rgba(176, 46, 36, 0)');
  } else {
    auraGrad.addColorStop(0, 'rgba(244, 194, 96, 0.18)');
    auraGrad.addColorStop(0.42, 'rgba(182, 52, 34, 0.10)');
    auraGrad.addColorStop(0.75, 'rgba(84, 132, 212, 0.05)');
    auraGrad.addColorStop(1, 'rgba(7, 9, 16, 0)');
  }
  ctx.fillStyle = auraGrad;
  ctx.beginPath();
  ctx.arc(cx, cy + 12, 265, 0, TWO_PI);
  ctx.fill();

  const topTierY = model.tiers.length > 0 ? model.tiers[0].y : -160;
  const botTierY = model.tiers.length > 0 ? model.tiers[model.tiers.length - 1].y : 188;
  const axisGrad = ctx.createLinearGradient(cx, cy + topTierY - 56, cx, cy + botTierY + 42);
  if (themeMode === 'light') {
    axisGrad.addColorStop(0, 'rgba(180, 44, 34, 0)');
    axisGrad.addColorStop(0.18, 'rgba(196, 136, 44, 0.22)');
    axisGrad.addColorStop(0.85, 'rgba(196, 136, 44, 0.14)');
    axisGrad.addColorStop(1, 'rgba(180, 44, 34, 0)');
  } else {
    axisGrad.addColorStop(0, 'rgba(255, 224, 130, 0)');
    axisGrad.addColorStop(0.16, 'rgba(255, 224, 130, 0.26)');
    axisGrad.addColorStop(0.82, 'rgba(244, 180, 72, 0.12)');
    axisGrad.addColorStop(1, 'rgba(244, 180, 72, 0)');
  }
  ctx.strokeStyle = axisGrad;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(cx, cy + topTierY - 56);
  ctx.lineTo(cx, cy + botTierY + 34);
  ctx.stroke();

  const baseRadius = model.tiers.length > 0 ? model.tiers[model.tiers.length - 1].radius : 210;
  const baseYProj = cy + botTierY * cosTilt + 32;
  const baseEllipseRy = Math.max(12, Math.abs(baseRadius * sinTilt * 0.92));
  const baseHalo = ctx.createRadialGradient(cx, baseYProj, 8, cx, baseYProj, baseRadius * 1.04);
  if (themeMode === 'light') {
    baseHalo.addColorStop(0, 'rgba(196, 136, 44, 0.16)');
    baseHalo.addColorStop(0.7, 'rgba(176, 52, 36, 0.06)');
    baseHalo.addColorStop(1, 'rgba(176, 52, 36, 0)');
  } else {
    baseHalo.addColorStop(0, 'rgba(250, 206, 108, 0.22)');
    baseHalo.addColorStop(0.68, 'rgba(188, 48, 32, 0.08)');
    baseHalo.addColorStop(1, 'rgba(7, 9, 16, 0)');
  }
  ctx.save();
  ctx.translate(cx, baseYProj);
  ctx.scale(1, baseEllipseRy / Math.max(1, baseRadius));
  ctx.fillStyle = baseHalo;
  ctx.beginPath();
  ctx.arc(0, 0, baseRadius * 1.04, 0, TWO_PI);
  ctx.fill();
  ctx.restore();

  const isMixed = model.contentPlan.isMixed;
  const paletteCache = new Map<MantraScriptOptionId, PagodaScriptPalette>();
  const getPalette = (id: MantraScriptOptionId) => {
    let p = paletteCache.get(id);
    if (!p) {
      p = resolvePagodaPalette(id, isMixed, themeMode);
      paletteCache.set(id, p);
    }
    return p;
  };

  const drawOrbitHalf = (tier: ConicalPagodaTier, isFront: boolean, hasActiveVerse: boolean) => {
    const pal = getPalette(tier.scriptId);
    const segments = 24;
    const startA = isFront ? -Math.PI * 0.5 : Math.PI * 0.5;
    const endA = isFront ? Math.PI * 0.5 : Math.PI * 1.5;
    const yTrack = tier.y + tier.fontSize * 0.48;

    ctx.beginPath();
    for (let s = 0; s <= segments; s++) {
      const a = startA + ((endA - startA) * s) / segments;
      const x3 = tier.radius * Math.sin(a);
      const z3 = tier.radius * Math.cos(a);
      const yRot = yTrack * cosTilt + z3 * sinTilt;
      const zRot = z3 * cosTilt - yTrack * sinTilt;
      const persp = fov / (fov - zRot);
      const sx = cx + x3 * persp;
      const sy = cy + yRot * persp;
      if (s === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.strokeStyle = hasActiveVerse && isFront ? pal.orbitHighlight : pal.orbit;
    ctx.lineWidth = hasActiveVerse && isFront ? 1.5 : isFront ? 0.95 : 0.65;
    ctx.globalAlpha = isFront ? (hasActiveVerse ? 0.92 : 0.68) : 0.34;
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  const backGlyphs: ProjectedGlyphItem[] = [];
  const frontGlyphs: ProjectedGlyphItem[] = [];
  const activeTierSet = new Set<number>(
    activeVerseIdx !== null && activeVerseIdx >= 0
      ? model.verseTierMap.get(activeVerseIdx) || []
      : []
  );

  for (let tIdx = 0; tIdx < model.tiers.length; tIdx++) {
    const tier = model.tiers[tIdx];
    const phaseOffset = tier.index * 0.11;
    for (let cIdx = 0; cIdx < tier.chunks.length; cIdx++) {
      const chunk = tier.chunks[cIdx];
      const a = chunk.midFrac * TWO_PI - rotationRad + phaseOffset;
      const sinA = Math.sin(a);
      const cosA = Math.cos(a);
      const x3 = tier.radius * sinA;
      const z3 = tier.radius * cosA;
      const yRot = tier.y * cosTilt + z3 * sinTilt;
      const zRot = z3 * cosTilt - tier.y * sinTilt;
      const persp = fov / (fov - zRot);
      const sx = cx + x3 * persp;
      const sy = cy + yRot * persp;
      const isSpoken =
        activeVerseIdx !== null &&
        activeVerseIdx >= 0 &&
        !chunk.isDivider &&
        chunk.verseIdx === activeVerseIdx;

      const item: ProjectedGlyphItem = {
        tier,
        chunk,
        sx,
        sy,
        zRot,
        persp,
        facing: cosA,
        isSpoken,
      };
      if (cosA < 0) backGlyphs.push(item);
      else frontGlyphs.push(item);
    }
  }

  backGlyphs.sort((a, b) => a.zRot - b.zRot);
  frontGlyphs.sort((a, b) => a.zRot - b.zRot);

  // 2. Rear halves of orbital ring tracks
  for (let tIdx = 0; tIdx < model.tiers.length; tIdx++) {
    const tier = model.tiers[tIdx];
    drawOrbitHalf(tier, false, activeTierSet.has(tier.index));
  }

  // 3. Back-hemisphere translucent glyphs using fast direct setTransform
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let lastFontKey = '';

  const drawGlyphPass = (items: ProjectedGlyphItem[], isFront: boolean) => {
    for (let i = 0; i < items.length; i++) {
      const { tier, chunk, sx, sy, persp, facing, isSpoken } = items[i];
      const pal = getPalette(tier.scriptId);
      const weight = tier.fontSize >= 10 ? 700 : 600;
      const fontKey = `${weight}|${tier.fontSize}|${tier.scriptClass}`;
      if (fontKey !== lastFontKey) {
        ctx.font = `${weight} ${tier.fontSize}px ${resolvePagodaCanvasFontFamily(tier.scriptClass)}`;
        lastFontKey = fontKey;
      }

      const absFacing = Math.abs(facing);
      const rawScaleX = Math.max(0.16, absFacing) * persp;
      const scaleX = isFront ? rawScaleX : -rawScaleX;
      const scaleY = persp;

      let alpha: number;
      if (isFront) {
        alpha = 0.46 + 0.54 * Math.pow(absFacing, 0.65);
        if (chunk.isDivider) alpha *= 0.55;
        if (isSpoken) alpha = 1;
      } else {
        alpha = (0.11 + 0.16 * absFacing) * (chunk.isDivider ? 0.5 : 1);
        if (isSpoken) alpha = Math.min(0.45, alpha * 2.1);
      }

      ctx.setTransform(scaleX * scale, 0, 0, scaleY * scale, sx * scale, sy * scale);
      ctx.globalAlpha = alpha;

      if (isFront) {
        // Draw carved depth shadow only on larger readable tiers (keeps dense micro-tiers sharp & 2x faster!)
        if (tier.fontSize >= 8.0) {
          ctx.fillStyle = pal.depth;
          ctx.fillText(chunk.text, 0.85, 1.35);
        }

        if (isSpoken) {
          // Fast zero-blur golden halo glow
          ctx.lineWidth = Math.max(1.4, tier.fontSize * 0.16);
          ctx.strokeStyle = isChanting ? 'rgba(255, 224, 102, 0.78)' : 'rgba(255, 210, 90, 0.55)';
          ctx.strokeText(chunk.text, 0, 0);
          ctx.fillStyle = themeMode === 'light' ? '#d91e1a' : '#ffffff';
          ctx.fillText(chunk.text, 0, 0);
        } else {
          ctx.fillStyle = pal.face;
          ctx.fillText(chunk.text, 0, 0);
        }
      } else {
        ctx.fillStyle = pal.face;
        ctx.fillText(chunk.text, 0, 0);
      }
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  };

  drawGlyphPass(backGlyphs, false);

  // 4. Crowning Sacred Seed-Syllable Finial (塔刹种子字) floating at the pagoda apex
  const finialY3 = topTierY - 46 + finialBobPx;
  const finialYRot = finialY3 * cosTilt;
  const finialZRot = -finialY3 * sinTilt;
  const finialPersp = fov / (fov - finialZRot);
  const finialSx = cx;
  const finialSy = cy + finialYRot * finialPersp;

  ctx.save();
  const finialHalo = ctx.createRadialGradient(finialSx, finialSy, 2, finialSx, finialSy, 36);
  if (themeMode === 'light') {
    finialHalo.addColorStop(0, 'rgba(246, 198, 86, 0.56)');
    finialHalo.addColorStop(0.55, 'rgba(182, 34, 28, 0.14)');
    finialHalo.addColorStop(1, 'rgba(182, 34, 28, 0)');
  } else {
    finialHalo.addColorStop(0, 'rgba(255, 240, 174, 0.58)');
    finialHalo.addColorStop(0.48, 'rgba(242, 180, 68, 0.22)');
    finialHalo.addColorStop(1, 'rgba(242, 180, 68, 0)');
  }
  ctx.fillStyle = finialHalo;
  ctx.beginPath();
  ctx.arc(finialSx, finialSy, 36, 0, TWO_PI);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(finialSx, finialSy, 23, 0, TWO_PI);
  ctx.strokeStyle = themeMode === 'light' ? 'rgba(176, 42, 32, 0.34)' : 'rgba(255, 224, 128, 0.45)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  if (model.centerBijaSiddham) {
    ctx.font = '700 32px "Noto Sans Siddham", "Noto Serif SC", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = themeMode === 'light' ? '#a81e1c' : '#fff7d6';
    ctx.fillText(model.centerBijaSiddham, finialSx, finialSy + 2);
  } else {
    const omPaths = getPagodaOmPaths();
    if (omPaths) {
      ctx.translate(finialSx - 19, finialSy - 19);
      ctx.scale(0.38, 0.38);
      ctx.fillStyle = themeMode === 'light' ? '#a81e1c' : '#fff7d6';
      ctx.fill(omPaths.base);
      ctx.fill(omPaths.mark);
    }
  }
  ctx.restore();

  // 5. Front halves of orbital tracks
  for (let tIdx = 0; tIdx < model.tiers.length; tIdx++) {
    const tier = model.tiers[tIdx];
    drawOrbitHalf(tier, true, activeTierSet.has(tier.index));
  }

  // 6. Front-hemisphere crisp 3D glyphs
  lastFontKey = '';
  drawGlyphPass(frontGlyphs, true);

  ctx.restore();
}

// ==========================================================================
// 3. Interactive Full-Content 3D Conical Pagoda Canvas Component (for Modal)
// ==========================================================================

export interface FullConicalPagodaCanvasProps {
  model: FullConicalPagodaModel;
  activeVerseIdx: number | null;
  isPlaying: boolean;
  rate: number;
  paused: boolean;
  tiltDeg: number;
  manualPhaseRad: number;
  themeMode?: 'dark' | 'light';
  className?: string;
}

export const FullConicalPagodaCanvas: React.FC<FullConicalPagodaCanvasProps> = React.memo(
  ({
    model,
    activeVerseIdx,
    isPlaying,
    rate,
    paused,
    tiltDeg,
    manualPhaseRad,
    themeMode = 'dark',
    className = '',
  }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const phaseRef = useRef<number>(0);
    const lastTsRef = useRef<number>(0);
    const lastPaintTsRef = useRef<number>(0);
    const dirtyRef = useRef<boolean>(true);

    const stateRef = useRef({
      model,
      activeVerseIdx,
      isPlaying,
      rate,
      paused,
      tiltDeg,
      manualPhaseRad,
      themeMode,
    });
    stateRef.current = {
      model,
      activeVerseIdx,
      isPlaying,
      rate,
      paused,
      tiltDeg,
      manualPhaseRad,
      themeMode,
    };
    dirtyRef.current = true;

    const pixelSize = useMemo(() => {
      const dpr = typeof window !== 'undefined' ? Math.min(1.6, window.devicePixelRatio || 1) : 1;
      return Math.min(960, Math.round(640 * dpr));
    }, []);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (canvas.width !== pixelSize || canvas.height !== pixelSize) {
        canvas.width = pixelSize;
        canvas.height = pixelSize;
      }
      const ctx = canvas.getContext('2d', { alpha: true });
      if (!ctx) return;

      let rafId = 0;
      let cancelled = false;
      const startNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
      lastTsRef.current = startNow;
      lastPaintTsRef.current = 0;
      dirtyRef.current = true;

      const drawTick = (now: number) => {
        if (cancelled) return;
        const st = stateRef.current;
        const dtSec = Math.min(0.1, Math.max(0, (now - lastTsRef.current) / 1000));
        lastTsRef.current = now;

        const isMoving = !st.paused && !document.hidden;
        if (isMoving) {
          const omega = ((14 * Math.PI) / 180) * Math.max(0.25, st.rate);
          phaseRef.current = (phaseRef.current + omega * dtSec) % (Math.PI * 2);
        }

        // Frame-budget friendly cadence: ~30fps on dense 20+ tier epics, 60fps on smaller towers;
        // 0 repaints/sec when paused unless user tilts/switches script!
        const minFrameGapMs = st.model.tiers.length >= 20 ? 32 : 16;
        const shouldPaint =
          dirtyRef.current || (isMoving && now - lastPaintTsRef.current >= minFrameGapMs);

        if (shouldPaint) {
          dirtyRef.current = false;
          lastPaintTsRef.current = now;
          const totalAngle = phaseRef.current + st.manualPhaseRad;
          const bob = Math.sin(totalAngle * 2) * 3.2;

          renderConicalPagodaFrame(ctx, st.model, {
            pixelSize,
            rotationRad: totalAngle,
            tiltDeg: st.tiltDeg,
            finialBobPx: bob,
            activeVerseIdx: st.activeVerseIdx,
            isChanting: st.isPlaying,
            themeMode: st.themeMode,
            paintBackdrop: false,
          });
        }

        rafId = window.requestAnimationFrame(drawTick);
      };

      rafId = window.requestAnimationFrame(drawTick);

      return () => {
        cancelled = true;
        if (rafId) window.cancelAnimationFrame(rafId);
      };
    }, [pixelSize]);

    return (
      <div
        id="theater-full-conical-pagoda"
        className={`th3d-full-pagoda-wrap ${isPlaying ? 'is-chanting' : ''} ${className}`.trim()}
        role="img"
        aria-label={`全本 3D 圆锥形咒塔（${model.tiers.length} 层 · ${model.contentPlan.labelZh}）`}
        data-pagoda-tiers={model.tiers.length}
        data-pagoda-verses={model.totalVersesIncluded}
        data-pagoda-mode={model.contentPlan.mode}
      >
        <canvas
          ref={canvasRef}
          width={pixelSize}
          height={pixelSize}
          className="th3d-full-pagoda-canvas"
        />
      </div>
    );
  }
);

// ==========================================================================
// 4. Legacy Single-Verse 3D Ring Exports (Preserved for Backwards Compatibility)
// ==========================================================================

export interface Ring3DToken {
  text: string;
  sourceIdx: number;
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

  if (rawTokens.length >= targetCount) {
    const cap = Math.min(rawTokens.length, Math.max(targetCount + 6, 32));
    if (rawTokens.length <= cap) {
      return rawTokens.map((t, idx) => ({ text: t, sourceIdx: idx }));
    }
    const out: Ring3DToken[] = [];
    for (let i = 0; i < cap; i++) {
      const srcIdx = Math.min(rawTokens.length - 1, Math.floor((i * rawTokens.length) / cap));
      out.push({ text: rawTokens[srcIdx], sourceIdx: srcIdx });
    }
    return out;
  }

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
          <div className="th3d-aura-glow" aria-hidden="true" />

          <div className="th3d-stage">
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
                    <div
                      className={`th3d-orbit-ring is-layer-${ring.id}`}
                      style={{
                        width: `${ring.radiusPx * 2}px`,
                        height: `${ring.radiusPx * 2}px`,
                        transform: `translate(-50%, -50%) translateY(${ring.yOffsetPx + 10}px) rotateX(90deg)`,
                      }}
                      aria-hidden="true"
                    />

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
