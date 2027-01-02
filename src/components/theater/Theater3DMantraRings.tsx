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
import {
  computeCenterSeedDrawPlacement,
  measureSiddhamSeedOpticalBox,
} from './MantraWheelSvg';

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

  // If an ultra-long multi-script epic exceeds the readability font floor across a lane's tiers,
  // distribute density proportionally across ALL tiers in the lane instead of crowding the last ring.
  let totalLaneCap = 0;
  for (let s = 0; s < slots.length; s++) {
    totalLaneCap += slots[s].capacityUnits;
  }
  if (totalLaneCap > 0 && totalStreamEm > totalLaneCap * 0.98) {
    const spreadFactor = (totalStreamEm * 1.015) / totalLaneCap;
    for (let s = 0; s < slots.length; s++) {
      slots[s].capacityUnits *= spreadFactor;
      slots[s].fontSize = Number(
        Math.max(2.6, slots[s].fontSize / Math.sqrt(spreadFactor)).toFixed(2)
      );
    }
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
      if ((batchW + next.width) * slot.fontSize > slot.radius * 0.24) break;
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

  // Architectural conical stūpa proportions in 600×600 virtual space:
  // Balanced golden-section silhouette with subtle entasis (卷杀微曲收分) and tapered spire crown
  // so the uppermost text ring converges seamlessly into the crowning seed-syllable finial.
  const Y_TOP = -168;
  const Y_BOTTOM = 176;
  const Y_SPAN = Y_BOTTOM - Y_TOP; // 344px vertical frustum span
  const R_BOTTOM = 202;

  const minBands = scriptCount === 1 ? 6 : scriptCount === 2 ? 4 : 3;
  const maxTiers = scriptCount === 1 ? 26 : scriptCount === 2 ? 28 : 30;
  const maxBands = Math.max(minBands, Math.floor(maxTiers / scriptCount));

  const maxScriptEm = Math.max(...streamsByScript.map((s) => s.totalEm));

  const resolveTopRadius = (totalT: number): number =>
    totalT <= 8 ? 36 : totalT <= 14 ? 30 : 25;

  const calcLaneCapacity = (nBands: number, fs: number): number => {
    const totalT = nBands * scriptCount;
    const rTop = resolveTopRadius(totalT);
    const spacing = Math.max(0.14, fs * 0.05);
    let minLaneCap = Infinity;
    for (let lane = 0; lane < scriptCount; lane++) {
      let laneCap = 0;
      for (let b = 0; b < nBands; b++) {
        const idx = b * scriptCount + lane;
        const t = totalT <= 1 ? 0.5 : idx / (totalT - 1);
        const easedT = t * 0.84 + t * t * 0.16;
        const r = rTop + (R_BOTTOM - rTop) * easedT;
        const tierFs = fs * (0.94 + t * 0.12);
        laneCap += (2 * Math.PI * r * 0.96) / (tierFs + spacing);
      }
      if (laneCap < minLaneCap) minLaneCap = laneCap;
    }
    return minLaneCap;
  };

  const approxAreaEm = (maxBands * Math.PI * (28 + R_BOTTOM)) / scriptCount;
  let fontSize = Math.min(26, Math.max(6.4, Math.sqrt((approxAreaEm * 14) / Math.max(8, maxScriptEm))));
  let bandCount = Math.max(
    minBands,
    Math.min(maxBands, Math.floor(Y_SPAN / (scriptCount * fontSize * 1.46)))
  );

  const minFontSize = scriptCount >= 3 ? 3.5 : 4.2;
  for (let iter = 0; iter < 24; iter++) {
    const laneCap = calcLaneCapacity(bandCount, fontSize);
    if (laneCap >= maxScriptEm * 1.06) break;
    if (bandCount < maxBands) {
      bandCount = Math.min(maxBands, bandCount + 1);
      const totalT = bandCount * scriptCount;
      fontSize = Math.max(minFontSize, Math.min(fontSize, Y_SPAN / totalT / 1.26));
    } else {
      fontSize = Math.max(minFontSize, fontSize * Math.sqrt(laneCap / (maxScriptEm * 1.08)));
    }
  }

  const totalTiers = bandCount * scriptCount;
  const verticalPitch = Y_SPAN / Math.max(1, totalTiers - 1);
  fontSize = Number(Math.min(fontSize, Math.max(minFontSize, verticalPitch * 0.78)).toFixed(2));
  const rTop = resolveTopRadius(totalTiers);
  const charPad = Math.max(0.14, fontSize * 0.05);

  const slots: InternalPagodaTierSlot[] = [];
  for (let k = 0; k < totalTiers; k++) {
    const t = totalTiers <= 1 ? 0.5 : k / (totalTiers - 1);
    const easedT = t * 0.84 + t * t * 0.16;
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
  /** Subtle seed-syllable micro-float offset in virtual px (default 0 for architectural seating) */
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

export interface PagodaArchitecturalFrame {
  cx: number;
  cy: number;
  fitScale: number;
  /** Guaranteed safe projected bounding box in 600×600 virtual space */
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  /** Crowning seed-syllable finial (塔刹宝珠种子字) 3D & projected metrics */
  finial: {
    y3: number;
    ringR: number;
    crownY3: number;
    crownR: number;
    sx: number;
    sy: number;
    screenRingR: number;
    pinnacleTopSy: number;
  };
  /** Base architectural plinth ring (须弥塔基环) 3D metrics */
  plinth: {
    y3: number;
    radius: number;
  };
  /** Projected top edge of Tier 0 front-most characters (for flush-fit verification) */
  topTierFrontTopSy: number;
  /** Projected bottom edge of the bottom-most tier & plinth */
  bottomExtentSy: number;
}

const PAGODA_VIRTUAL_DIM = 600;
const PAGODA_FOV = 940;
const PAGODA_FRAME_PAD_X = 28;
const PAGODA_FRAME_PAD_TOP = 30;
const PAGODA_FRAME_PAD_BOTTOM = 28;

/**
 * Computes the exact architectural 3D framing, flush-seated seed-syllable finial geometry,
 * and auto-fit camera transform so the ENTIRE conical pagoda (blazing flame pinnacle, every tier's
 * front/back/side glyphs, and base plinth) always sits cleanly centered inside 600×600
 * with balanced museum margins and ZERO boundary clipping at any tilt angle (-8°..+34°).
 */
export function computePagodaArchitecturalFrame(
  model: FullConicalPagodaModel,
  tiltDeg = 16,
  finialBobPx = 0
): PagodaArchitecturalFrame {
  const tiltRad = (tiltDeg * Math.PI) / 180;
  const cosTilt = Math.cos(tiltRad);
  const sinTilt = Math.sin(tiltRad);
  const TWO_PI = Math.PI * 2;

  const topTier = model.tiers[0];
  const botTier = model.tiers[model.tiers.length - 1];
  const topTierY = topTier ? topTier.y : -168;
  const topTierR = topTier ? topTier.radius : 25;
  const topTierFs = topTier ? topTier.fontSize : 10;
  const botTierY = botTier ? botTier.y : 176;
  const botTierR = botTier ? botTier.radius : 202;
  const botTierFs = botTier ? botTier.fontSize : 10;

  // 1. Crown collar & seed-syllable finial sized in continuous conical proportion with Tier 0
  const crownY3 = topTierY - topTierFs * 0.56;
  const crownR = Math.max(14, topTierR * 0.88);
  const finialRingR = Math.max(17, Math.min(23.5, topTierR * 0.78));
  // Subtle upward lift ONLY at very low/upward tilt (< 4°) so the front rim never clips the glyph,
  // while keeping exact architectural flush seating across both 26-tier epics and 6-tier short mantras!
  const lowTiltClearance = tiltDeg < 4 ? (4 - tiltDeg) * 0.35 : 0;
  const finialRestY3 = topTierY - topTierFs * 0.56 - finialRingR * 0.88 - lowTiltClearance;
  const finialY3 = finialRestY3 + finialBobPx;

  const plinthY3 = botTierY + botTierFs * 0.56;
  const plinthR = botTierR * 1.025;

  const projectRaw = (x3: number, y3: number, z3: number) => {
    const yRot = y3 * cosTilt + z3 * sinTilt;
    const zRot = z3 * cosTilt - y3 * sinTilt;
    const persp = PAGODA_FOV / (PAGODA_FOV - zRot);
    return { px: x3 * persp, py: yRot * persp, zRot, persp };
  };

  // Compute rock-steady camera bounds using finialRestY3 (independent of subtle breathing bob)
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const expand = (x0: number, x1: number, y0: number, y1: number) => {
    if (x0 < minX) minX = x0;
    if (x1 > maxX) maxX = x1;
    if (y0 < minY) minY = y0;
    if (y1 > maxY) maxY = y1;
  };

  // Finial bezel + blazing sacred lighthouse flame crown + upper halo breathing room
  const restFinialProj = projectRaw(0, finialRestY3, 0);
  const pinnacleExtra = Math.max(20, finialRingR * 1.08);
  expand(
    restFinialProj.px - (finialRingR + 10) * restFinialProj.persp,
    restFinialProj.px + (finialRingR + 10) * restFinialProj.persp,
    restFinialProj.py - (finialRingR + pinnacleExtra) * restFinialProj.persp,
    restFinialProj.py + finialRingR * restFinialProj.persp
  );

  // Every conical tier's full 360° glyph & orbital track envelope
  const ANGLE_SAMPLES = 24;
  for (let tIdx = 0; tIdx < model.tiers.length; tIdx++) {
    const tier = model.tiers[tIdx];
    const halfH = tier.fontSize * 0.62;
    const halfW = tier.fontSize * 0.6;
    const yTrack = tier.y + tier.fontSize * 0.48;
    for (let s = 0; s < ANGLE_SAMPLES; s++) {
      const a = (s / ANGLE_SAMPLES) * TWO_PI;
      const x3 = tier.radius * Math.sin(a);
      const z3 = tier.radius * Math.cos(a);
      const gp = projectRaw(x3, tier.y, z3);
      const tp = projectRaw(x3, yTrack, z3);
      expand(
        gp.px - halfW * gp.persp,
        gp.px + halfW * gp.persp,
        gp.py - halfH * gp.persp,
        Math.max(gp.py + halfH * gp.persp, tp.py + 2 * tp.persp)
      );
    }
  }

  // Base architectural plinth double ring envelope
  for (let s = 0; s < ANGLE_SAMPLES; s++) {
    const a = (s / ANGLE_SAMPLES) * TWO_PI;
    const x3 = plinthR * Math.sin(a);
    const z3 = plinthR * Math.cos(a);
    const pp = projectRaw(x3, plinthY3, z3);
    expand(
      pp.px - 4 * pp.persp,
      pp.px + 4 * pp.persp,
      pp.py - 3 * pp.persp,
      pp.py + 6 * pp.persp
    );
  }

  if (!Number.isFinite(minX)) {
    minX = -200;
    maxX = 200;
    minY = -220;
    maxY = 220;
  }

  const rawW = Math.max(1, maxX - minX);
  const rawH = Math.max(1, maxY - minY);
  const usableW = PAGODA_VIRTUAL_DIM - PAGODA_FRAME_PAD_X * 2;
  const usableH = PAGODA_VIRTUAL_DIM - PAGODA_FRAME_PAD_TOP - PAGODA_FRAME_PAD_BOTTOM;
  const fitScale = Math.min(usableW / rawW, usableH / rawH);

  const cx = PAGODA_VIRTUAL_DIM * 0.5 - (minX + maxX) * 0.5 * fitScale;
  const cy =
    PAGODA_FRAME_PAD_TOP + (usableH - rawH * fitScale) * 0.5 - minY * fitScale;

  const finialProj = projectRaw(0, finialY3, 0);
  const finialSx = cx + finialProj.px * fitScale;
  const finialSy = cy + finialProj.py * fitScale;
  const screenRingR = finialRingR * finialProj.persp * fitScale;
  const pinnacleTopSy = finialSy - (finialRingR + pinnacleExtra) * finialProj.persp * fitScale;

  const topFrontProj = projectRaw(0, topTierY, topTierR);
  const topTierFrontTopSy =
    cy + (topFrontProj.py - topTierFs * 0.5 * topFrontProj.persp) * fitScale;

  const fittedBounds = {
    minX: cx + minX * fitScale,
    maxX: cx + maxX * fitScale,
    minY: cy + minY * fitScale,
    maxY: cy + maxY * fitScale,
  };

  return {
    cx,
    cy,
    fitScale,
    bounds: fittedBounds,
    finial: {
      y3: finialY3,
      ringR: finialRingR,
      crownY3,
      crownR,
      sx: finialSx,
      sy: finialSy,
      screenRingR,
      pinnacleTopSy,
    },
    plinth: {
      y3: plinthY3,
      radius: plinthR,
    },
    topTierFrontTopSy,
    bottomExtentSy: fittedBounds.maxY,
  };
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
 * Uses architectural auto-fit framing (guaranteed zero overflow at every tilt angle) and direct
 * `setTransform` (no per-glyph save/restore or Gaussian shadowBlur) for silky 60fps & HD GIF export!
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

  const scale = pixelSize / PAGODA_VIRTUAL_DIM;
  const frame = computePagodaArchitecturalFrame(model, tiltDeg, finialBobPx);
  const { cx, cy, fitScale, bounds, finial, plinth } = frame;
  const tiltRad = (tiltDeg * Math.PI) / 180;
  const cosTilt = Math.cos(tiltRad);
  const sinTilt = Math.sin(tiltRad);
  const TWO_PI = Math.PI * 2;

  const project = (x3: number, y3: number, z3: number) => {
    const yRot = y3 * cosTilt + z3 * sinTilt;
    const zRot = z3 * cosTilt - y3 * sinTilt;
    const persp = PAGODA_FOV / (PAGODA_FOV - zRot);
    return {
      sx: cx + x3 * persp * fitScale,
      sy: cy + yRot * persp * fitScale,
      zRot,
      persp: persp * fitScale,
    };
  };

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const finialPxX = finial.sx * scale;
  const finialPxY = finial.sy * scale;

  if (paintBackdrop) {
    // Non-black beacon-illuminated sacred atmosphere centered directly on the burning tower spire!
    // The spire radiates golden fire & warmth outward, visibly lighting up the entire surrounding space.
    const bgGrad = ctx.createRadialGradient(
      finialPxX,
      finialPxY,
      pixelSize * 0.015,
      finialPxX,
      finialPxY,
      pixelSize * 1.08
    );
    if (themeMode === 'light') {
      bgGrad.addColorStop(0, '#fffef2');
      bgGrad.addColorStop(0.14, '#fff1be');
      bgGrad.addColorStop(0.32, '#f9dda0');
      bgGrad.addColorStop(0.62, '#ebcc92');
      bgGrad.addColorStop(1, '#d5af72');
    } else {
      // Sacred Imperial Vermilion-Amber Temple Glow (朱砂佛光金霞 — rich warm crimson-gold, NEVER black!)
      bgGrad.addColorStop(0, '#fff4bf');
      bgGrad.addColorStop(0.09, '#f8b94d');
      bgGrad.addColorStop(0.22, '#d86a27');
      bgGrad.addColorStop(0.42, '#a12e1d');
      bgGrad.addColorStop(0.72, '#761b16');
      bgGrad.addColorStop(1, '#581313');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, pixelSize, pixelSize);
  } else {
    ctx.clearRect(0, 0, pixelSize, pixelSize);
  }

  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  // 1. Wide Lighthouse Beacon Illumination Wash & Volumetric Corona Rays (灯塔光明照耀周围 + 光晕)
  const finialSx = finial.sx;
  const finialSy = finial.sy;
  const ringR = finial.screenRingR;
  const flamePulse = 0.94 + 0.06 * Math.sin(rotationRad * 2);

  // 1a. Broad atmospheric firelight illumination radiating outward from the burning tower pinnacle
  const wideBloomR = Math.min(340, Math.max(255, ringR * 12.5));
  const wideBloom = ctx.createRadialGradient(
    finialSx,
    finialSy,
    ringR * 0.5,
    finialSx,
    finialSy,
    wideBloomR
  );
  if (themeMode === 'light') {
    wideBloom.addColorStop(0, 'rgba(255, 244, 186, 0.72)');
    wideBloom.addColorStop(0.2, 'rgba(255, 198, 72, 0.44)');
    wideBloom.addColorStop(0.45, 'rgba(244, 134, 42, 0.2)');
    wideBloom.addColorStop(0.74, 'rgba(218, 86, 30, 0.07)');
    wideBloom.addColorStop(1, 'rgba(218, 86, 30, 0)');
  } else {
    wideBloom.addColorStop(0, 'rgba(255, 246, 194, 0.78)');
    wideBloom.addColorStop(0.18, 'rgba(255, 194, 70, 0.48)');
    wideBloom.addColorStop(0.42, 'rgba(242, 114, 34, 0.24)');
    wideBloom.addColorStop(0.72, 'rgba(208, 62, 24, 0.09)');
    wideBloom.addColorStop(1, 'rgba(160, 38, 22, 0)');
  }
  ctx.fillStyle = wideBloom;
  ctx.beginPath();
  ctx.arc(finialSx, finialSy, wideBloomR, 0, TWO_PI);
  ctx.fill();

  // 1b. Soft Feathered Volumetric Lighthouse God-Rays (灯塔柔光万丈射线 — 8-fold seamless infinite loop!)
  const RAY_PAIRS = 8;
  const rayCount = RAY_PAIRS * 2;
  const rayRotation = rotationRad / RAY_PAIRS; // advances 1 pair per 2π -> 100% seamless loop!
  ctx.save();
  ctx.translate(finialSx, finialSy);
  for (let rIdx = 0; rIdx < rayCount; rIdx++) {
    const isMajor = (rIdx & 1) === 0;
    const baseAngle = (rIdx / rayCount) * TWO_PI + rayRotation;
    const shimmer = 0.82 + 0.18 * Math.sin(rotationRad * 2 + rIdx * 1.15);
    const rayLen = ringR * (isMajor ? 7.2 : 4.6) * (0.94 + 0.06 * shimmer);
    const coreSpread = isMajor ? 0.055 : 0.036;
    // Two-pass feathered softness (wide ambient beam + focused luminous core) -> photographic god-rays!
    for (const pass of [
      { spreadMul: 1.95, alphaMul: 0.42 },
      { spreadMul: 1.0, alphaMul: 0.78 },
    ]) {
      const halfSpread = coreSpread * pass.spreadMul;
      const aMul = shimmer * pass.alphaMul;
      const rayGrad = ctx.createRadialGradient(0, 0, ringR * 0.68, 0, 0, rayLen);
      if (themeMode === 'light') {
        rayGrad.addColorStop(0, `rgba(255, 224, 108, ${(isMajor ? 0.42 : 0.25) * aMul})`);
        rayGrad.addColorStop(0.36, `rgba(250, 148, 42, ${(isMajor ? 0.19 : 0.1) * aMul})`);
        rayGrad.addColorStop(0.75, `rgba(232, 92, 28, ${(isMajor ? 0.05 : 0.025) * aMul})`);
        rayGrad.addColorStop(1, 'rgba(232, 92, 28, 0)');
      } else {
        rayGrad.addColorStop(0, `rgba(255, 244, 184, ${(isMajor ? 0.44 : 0.26) * aMul})`);
        rayGrad.addColorStop(0.34, `rgba(255, 178, 56, ${(isMajor ? 0.22 : 0.12) * aMul})`);
        rayGrad.addColorStop(0.74, `rgba(236, 94, 28, ${(isMajor ? 0.07 : 0.035) * aMul})`);
        rayGrad.addColorStop(1, 'rgba(236, 94, 28, 0)');
      }
      ctx.fillStyle = rayGrad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, rayLen, baseAngle - halfSpread, baseAngle + halfSpread);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Twin soft feathered horizontal lighthouse searchlight beams illuminating left & right surroundings
  for (const side of [-1, 1]) {
    const beamLen = ringR * 10.2;
    const beamAngle = side > 0 ? 0.08 : Math.PI - 0.08;
    for (const pass of [
      { spread: 0.28, alphaMul: 0.34 },
      { spread: 0.16, alphaMul: 0.56 },
      { spread: 0.075, alphaMul: 0.78 },
    ]) {
      const beamGrad = ctx.createRadialGradient(0, 0, ringR * 0.78, 0, 0, beamLen);
      if (themeMode === 'light') {
        beamGrad.addColorStop(0, `rgba(255, 232, 134, ${(0.34 * pass.alphaMul).toFixed(3)})`);
        beamGrad.addColorStop(0.4, `rgba(248, 158, 48, ${(0.15 * pass.alphaMul).toFixed(3)})`);
        beamGrad.addColorStop(1, 'rgba(248, 158, 48, 0)');
      } else {
        beamGrad.addColorStop(0, `rgba(255, 244, 184, ${(0.4 * pass.alphaMul).toFixed(3)})`);
        beamGrad.addColorStop(0.38, `rgba(255, 168, 52, ${(0.19 * pass.alphaMul).toFixed(3)})`);
        beamGrad.addColorStop(1, 'rgba(240, 96, 28, 0)');
      }
      ctx.fillStyle = beamGrad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, beamLen, beamAngle - pass.spread, beamAngle + pass.spread);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Concentric ethereal lighthouse optical halo rings (重重光晕环)
  for (const hSpec of [
    { rMul: 1.72, lw: 1.6, aLight: 0.34, aDark: 0.38 },
    { rMul: 2.55, lw: 1.15, aLight: 0.22, aDark: 0.24 },
    { rMul: 3.65, lw: 0.85, aLight: 0.13, aDark: 0.14 },
  ]) {
    const hr = ringR * hSpec.rMul;
    const haloRingGrad = ctx.createRadialGradient(0, 0, hr * 0.84, 0, 0, hr * 1.16);
    const peakA = (themeMode === 'light' ? hSpec.aLight : hSpec.aDark) * flamePulse;
    haloRingGrad.addColorStop(0, 'rgba(255, 214, 102, 0)');
    haloRingGrad.addColorStop(
      0.5,
      themeMode === 'light'
        ? `rgba(244, 154, 42, ${peakA.toFixed(3)})`
        : `rgba(255, 224, 124, ${peakA.toFixed(3)})`
    );
    haloRingGrad.addColorStop(1, 'rgba(255, 160, 48, 0)');
    ctx.fillStyle = haloRingGrad;
    ctx.beginPath();
    ctx.arc(0, 0, hr * 1.16, 0, TWO_PI);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, hr, 0, TWO_PI);
    ctx.strokeStyle =
      themeMode === 'light'
        ? `rgba(232, 136, 36, ${(peakA * 0.82).toFixed(3)})`
        : `rgba(255, 232, 152, ${(peakA * 0.85).toFixed(3)})`;
    ctx.lineWidth = hSpec.lw;
    ctx.stroke();
  }
  ctx.restore();

  // 1c. Sacred Conical Stūpa Body Warm Spill Aura (warm firelight descending onto the pagoda)
  const auraCy = (bounds.minY + bounds.maxY) * 0.48;
  const auraR = Math.min(272, Math.max(216, (bounds.maxY - bounds.minY) * 0.52));
  const auraGrad = ctx.createRadialGradient(cx, auraCy, 18, cx, auraCy, auraR);
  if (themeMode === 'light') {
    auraGrad.addColorStop(0, 'rgba(240, 174, 62, 0.18)');
    auraGrad.addColorStop(0.5, 'rgba(216, 102, 36, 0.08)');
    auraGrad.addColorStop(1, 'rgba(176, 46, 36, 0)');
  } else {
    auraGrad.addColorStop(0, 'rgba(255, 206, 102, 0.24)');
    auraGrad.addColorStop(0.48, 'rgba(232, 104, 34, 0.12)');
    auraGrad.addColorStop(1, 'rgba(140, 32, 20, 0)');
  }
  ctx.fillStyle = auraGrad;
  ctx.beginPath();
  ctx.arc(cx, auraCy, auraR, 0, TWO_PI);
  ctx.fill();

  // Subtle internal axis light pillar (confined gently inside the body — never a visible stick!)
  const plinthCenterProj = project(0, plinth.y3, 0);
  const topAxisProj = project(0, finial.crownY3 + 12, 0);
  const axisTopSy = topAxisProj.sy;
  const axisBotSy = plinthCenterProj.sy;
  const axisGrad = ctx.createLinearGradient(cx, axisTopSy, cx, axisBotSy);
  if (themeMode === 'light') {
    axisGrad.addColorStop(0, 'rgba(196, 136, 44, 0)');
    axisGrad.addColorStop(0.22, 'rgba(196, 136, 44, 0.06)');
    axisGrad.addColorStop(0.84, 'rgba(196, 136, 44, 0.04)');
    axisGrad.addColorStop(1, 'rgba(180, 44, 34, 0)');
  } else {
    axisGrad.addColorStop(0, 'rgba(255, 224, 130, 0)');
    axisGrad.addColorStop(0.2, 'rgba(255, 224, 130, 0.12)');
    axisGrad.addColorStop(0.84, 'rgba(244, 180, 72, 0.06)');
    axisGrad.addColorStop(1, 'rgba(244, 180, 72, 0)');
  }
  ctx.strokeStyle = axisGrad;
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(cx, axisTopSy);
  ctx.lineTo(cx, axisBotSy);
  ctx.stroke();

  // Grounded elliptical base aura beneath plinth (bounded cleanly inside canvas)
  const baseHalfW = Math.min(266, plinth.radius * plinthCenterProj.persp * 1.04);
  const maxBaseRy = Math.max(10, Math.min(54, PAGODA_VIRTUAL_DIM - 10 - plinthCenterProj.sy));
  const baseEllipseRy = Math.min(maxBaseRy, Math.max(12, Math.abs(baseHalfW * sinTilt * 0.88)));
  const baseHalo = ctx.createRadialGradient(0, 0, 8, 0, 0, baseHalfW);
  if (themeMode === 'light') {
    baseHalo.addColorStop(0, 'rgba(218, 146, 44, 0.18)');
    baseHalo.addColorStop(0.68, 'rgba(188, 64, 34, 0.06)');
    baseHalo.addColorStop(1, 'rgba(176, 52, 36, 0)');
  } else {
    baseHalo.addColorStop(0, 'rgba(255, 212, 112, 0.26)');
    baseHalo.addColorStop(0.66, 'rgba(214, 78, 32, 0.1)');
    baseHalo.addColorStop(1, 'rgba(120, 24, 18, 0)');
  }
  ctx.save();
  ctx.translate(cx, plinthCenterProj.sy);
  ctx.scale(1, baseEllipseRy / Math.max(1, baseHalfW));
  ctx.fillStyle = baseHalo;
  ctx.beginPath();
  ctx.arc(0, 0, baseHalfW, 0, TWO_PI);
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

  // Generic 3D-projected ring half helper (used for tier tracks, spire crown collar, and base plinth)
  const drawProjectedRingHalf = (
    radius: number,
    y3: number,
    isFront: boolean,
    strokeStyle: string,
    lineWidth: number,
    alpha: number,
    segments = 28
  ) => {
    const startA = isFront ? -Math.PI * 0.5 : Math.PI * 0.5;
    const endA = isFront ? Math.PI * 0.5 : Math.PI * 1.5;
    ctx.beginPath();
    for (let s = 0; s <= segments; s++) {
      const a = startA + ((endA - startA) * s) / segments;
      const p = project(radius * Math.sin(a), y3, radius * Math.cos(a));
      if (s === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.globalAlpha = alpha;
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  const drawOrbitHalf = (tier: ConicalPagodaTier, isFront: boolean, hasActiveVerse: boolean) => {
    const pal = getPalette(tier.scriptId);
    const yTrack = tier.y + tier.fontSize * 0.48;
    drawProjectedRingHalf(
      tier.radius,
      yTrack,
      isFront,
      hasActiveVerse && isFront ? pal.orbitHighlight : pal.orbit,
      hasActiveVerse && isFront ? 1.45 : isFront ? 0.85 : 0.55,
      isFront ? (hasActiveVerse ? 0.92 : 0.62) : 0.28,
      24
    );
  };

  const crownStroke =
    themeMode === 'light' ? 'rgba(196, 114, 22, 0.82)' : 'rgba(255, 232, 148, 0.88)';
  const crownInnerStroke =
    themeMode === 'light' ? 'rgba(176, 44, 26, 0.52)' : 'rgba(255, 248, 206, 0.62)';
  const plinthStroke =
    themeMode === 'light' ? 'rgba(176, 110, 28, 0.58)' : 'rgba(255, 218, 124, 0.62)';
  const plinthSubStroke =
    themeMode === 'light' ? 'rgba(162, 42, 32, 0.36)' : 'rgba(248, 192, 92, 0.38)';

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
      const proj = project(tier.radius * sinA, tier.y, tier.radius * cosA);
      const isSpoken =
        activeVerseIdx !== null &&
        activeVerseIdx >= 0 &&
        !chunk.isDivider &&
        chunk.verseIdx === activeVerseIdx;

      const item: ProjectedGlyphItem = {
        tier,
        chunk,
        sx: proj.sx,
        sy: proj.sy,
        zRot: proj.zRot,
        persp: proj.persp,
        facing: cosA,
        isSpoken,
      };
      if (cosA < 0) backGlyphs.push(item);
      else frontGlyphs.push(item);
    }
  }

  backGlyphs.sort((a, b) => a.zRot - b.zRot);
  frontGlyphs.sort((a, b) => a.zRot - b.zRot);

  // 2. Rear halves of architectural plinth, crown lotus collar, and orbital tier tracks
  drawProjectedRingHalf(plinth.radius, plinth.y3, false, plinthStroke, 1.05, 0.36, 32);
  drawProjectedRingHalf(plinth.radius * 0.96, plinth.y3 + 2.4, false, plinthSubStroke, 0.75, 0.24, 32);
  drawProjectedRingHalf(finial.crownR, finial.crownY3, false, crownStroke, 1.2, 0.54, 24);
  for (let tIdx = 0; tIdx < model.tiers.length; tIdx++) {
    const tier = model.tiers[tIdx];
    drawOrbitHalf(tier, false, activeTierSet.has(tier.index));
  }

  // 3. Back-hemisphere translucent glyphs using fast direct setTransform
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let lastFontKey = '';
  const isDenseTower = model.tiers.length >= 16;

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
        alpha = 0.48 + 0.52 * Math.pow(absFacing, 0.62);
        if (chunk.isDivider) alpha *= 0.55;
        if (isSpoken) alpha = 1;
      } else {
        const backBase = isDenseTower ? (themeMode === 'light' ? 0.06 : 0.075) : 0.1;
        const backSlope = isDenseTower ? (themeMode === 'light' ? 0.095 : 0.115) : 0.14;
        alpha = (backBase + backSlope * absFacing) * (chunk.isDivider ? 0.5 : 1);
        if (isSpoken) alpha = Math.min(0.45, alpha * 2.2);
      }

      ctx.setTransform(scaleX * scale, 0, 0, scaleY * scale, sx * scale, sy * scale);
      ctx.globalAlpha = alpha;

      if (isFront) {
        // Crisp warm relief shadow on larger tiers AND beacon-lit upper tiers so golden letters pop inside the blaze
        const inBeaconGlow = themeMode === 'dark' && tier.index <= 7;
        if (tier.fontSize * persp >= 8.2 || inBeaconGlow) {
          const dx = Math.min(0.7, Math.max(0.45, tier.fontSize * 0.055));
          const dy = Math.min(1.0, Math.max(0.72, tier.fontSize * 0.085));
          ctx.fillStyle = inBeaconGlow && paintBackdrop ? '#7c210e' : pal.depth;
          ctx.fillText(chunk.text, dx, dy);
        }

        if (isSpoken) {
          // Fast zero-blur golden halo glow
          ctx.lineWidth = Math.max(1.4, tier.fontSize * 0.16);
          ctx.strokeStyle = isChanting ? 'rgba(255, 224, 102, 0.82)' : 'rgba(255, 210, 90, 0.58)';
          ctx.strokeText(chunk.text, 0, 0);
          ctx.fillStyle = themeMode === 'light' ? '#d91e1a' : '#ffffff';
          ctx.fillText(chunk.text, 0, 0);
        } else {
          // Upper 3 tiers catch warm luminous firelight from the blazing lighthouse spire directly above!
          const nearBeacon = !isMixed && tier.index <= 2;
          ctx.fillStyle = nearBeacon
            ? themeMode === 'light'
              ? '#b42214'
              : '#fff9dc'
            : pal.face;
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

  // 4. Blazing Sacred Lighthouse Seed-Syllable Finial (塔顶灯塔燃灯火焰 · 摩尼宝珠种子字 · 重重光晕)
  ctx.save();

  // 4a. Intense fiery mid-corona radiating heat & golden-orange firelight around the apex jewel
  const midCoronaR = ringR * 3.1;
  const midCorona = ctx.createRadialGradient(
    finialSx,
    finialSy - ringR * 0.12,
    ringR * 0.35,
    finialSx,
    finialSy,
    midCoronaR
  );
  if (themeMode === 'light') {
    midCorona.addColorStop(0, `rgba(255, 250, 214, ${(0.88 * flamePulse).toFixed(3)})`);
    midCorona.addColorStop(0.32, `rgba(255, 198, 64, ${(0.58 * flamePulse).toFixed(3)})`);
    midCorona.addColorStop(0.62, `rgba(242, 108, 28, ${(0.24 * flamePulse).toFixed(3)})`);
    midCorona.addColorStop(1, 'rgba(220, 62, 20, 0)');
  } else {
    midCorona.addColorStop(0, `rgba(255, 252, 224, ${(0.92 * flamePulse).toFixed(3)})`);
    midCorona.addColorStop(0.3, `rgba(255, 206, 78, ${(0.64 * flamePulse).toFixed(3)})`);
    midCorona.addColorStop(0.6, `rgba(246, 110, 26, ${(0.3 * flamePulse).toFixed(3)})`);
    midCorona.addColorStop(1, 'rgba(218, 54, 18, 0)');
  }
  ctx.fillStyle = midCorona;
  ctx.beginPath();
  ctx.arc(finialSx, finialSy, midCoronaR, 0, TWO_PI);
  ctx.fill();

  // Continuous living fiery sheath wrapping the upper arc of the jewel bezel (unites flames into one roaring fire!)
  const sheathGrad = ctx.createRadialGradient(
    finialSx,
    finialSy - ringR * 0.28,
    ringR * 0.72,
    finialSx,
    finialSy - ringR * 0.22,
    ringR * 1.48
  );
  sheathGrad.addColorStop(0, 'rgba(255, 250, 204, 0.92)');
  sheathGrad.addColorStop(0.45, 'rgba(255, 168, 42, 0.68)');
  sheathGrad.addColorStop(0.78, 'rgba(232, 74, 20, 0.32)');
  sheathGrad.addColorStop(1, 'rgba(220, 52, 16, 0)');
  ctx.fillStyle = sheathGrad;
  ctx.beginPath();
  ctx.arc(finialSx, finialSy - ringR * 0.16, ringR * 1.48, 0, TWO_PI);
  ctx.fill();

  // 4b. Living Sacred Cintāmaṇi Flame Crown (摩尼燃烧火焰) rising seamlessly around the upper jewel bezel
  // Uses organic S-curved cubic Beziers + 2π-periodic harmonics so fire dances seamlessly in exported GIFs!
  const drawFlameTongue = (
    baseAngleRad: number,
    baseHalfAngle: number,
    flameLen: number,
    swayRad: number,
    innerColor: string,
    midColor: string,
    outerColor: string
  ) => {
    const aL = baseAngleRad - baseHalfAngle;
    const aR = baseAngleRad + baseHalfAngle;
    const startR = ringR * 0.88;
    const xL = finialSx + Math.cos(aL) * startR;
    const yL = finialSy + Math.sin(aL) * startR;
    const xR = finialSx + Math.cos(aR) * startR;
    const yR = finialSy + Math.sin(aR) * startR;

    const tipAngle = baseAngleRad + swayRad;
    const tipX = finialSx + Math.cos(tipAngle) * (ringR + flameLen) + Math.sin(swayRad) * 3.0;
    const tipY = finialSy + Math.sin(tipAngle) * (ringR + flameLen) - flameLen * 0.28;

    // Organic S-curve control points for natural flickering fire wave
    const midR1 = ringR + flameLen * 0.36;
    const midR2 = ringR + flameLen * 0.72;
    const curl = Math.sin(swayRad * 1.8) * 3.4;

    const l1X = finialSx + Math.cos(baseAngleRad - baseHalfAngle * 0.72) * midR1 - curl * 0.4;
    const l1Y = finialSy + Math.sin(baseAngleRad - baseHalfAngle * 0.72) * midR1 - flameLen * 0.08;
    const l2X = finialSx + Math.cos(tipAngle - baseHalfAngle * 0.22) * midR2 + curl * 0.7;
    const l2Y = finialSy + Math.sin(tipAngle - baseHalfAngle * 0.22) * midR2 - flameLen * 0.2;

    const r1X = finialSx + Math.cos(baseAngleRad + baseHalfAngle * 0.72) * midR1 - curl * 0.4;
    const r1Y = finialSy + Math.sin(baseAngleRad + baseHalfAngle * 0.72) * midR1 - flameLen * 0.08;
    const r2X = finialSx + Math.cos(tipAngle + baseHalfAngle * 0.22) * midR2 + curl * 0.7;
    const r2Y = finialSy + Math.sin(tipAngle + baseHalfAngle * 0.22) * midR2 - flameLen * 0.2;

    const fGrad = ctx.createLinearGradient(
      finialSx + Math.cos(baseAngleRad) * startR,
      finialSy + Math.sin(baseAngleRad) * startR,
      tipX,
      tipY
    );
    fGrad.addColorStop(0, innerColor);
    fGrad.addColorStop(0.42, midColor);
    fGrad.addColorStop(0.84, outerColor);
    fGrad.addColorStop(1, 'rgba(255, 110, 24, 0)');

    ctx.fillStyle = fGrad;
    ctx.beginPath();
    ctx.moveTo(xL, yL);
    ctx.bezierCurveTo(l1X, l1Y, l2X, l2Y, tipX, tipY);
    ctx.bezierCurveTo(r2X, r2Y, r1X, r1Y, xR, yR);
    ctx.closePath();
    ctx.fill();
  };

  // Overlapping fiery tongues wrapping upper & shoulder rim (base remains 100% flush onto Tier 0!)
  const flameSpecs = [
    { deg: -90, spread: 0.36, lenMul: 0.98, phase: 0.0, freq: 2 }, // tall central beacon crown flame
    { deg: -116, spread: 0.28, lenMul: 0.72, phase: 1.1, freq: 2 },
    { deg: -64, spread: 0.28, lenMul: 0.72, phase: 2.3, freq: 2 },
    { deg: -140, spread: 0.25, lenMul: 0.54, phase: 0.7, freq: 3 },
    { deg: -40, spread: 0.25, lenMul: 0.54, phase: 3.1, freq: 3 },
    { deg: -164, spread: 0.21, lenMul: 0.38, phase: 1.9, freq: 2 },
    { deg: -16, spread: 0.21, lenMul: 0.38, phase: 4.2, freq: 2 },
  ];

  for (const fs of flameSpecs) {
    const rad = (fs.deg * Math.PI) / 180;
    const breath = 0.88 + 0.12 * Math.sin(rotationRad * fs.freq + fs.phase);
    const sway = 0.085 * Math.sin(rotationRad * 2 + fs.phase * 1.4);
    const len = ringR * fs.lenMul * breath;
    // Outer fiery orange-crimson tongue
    drawFlameTongue(
      rad,
      fs.spread,
      len,
      sway,
      'rgba(255, 224, 108, 0.94)',
      'rgba(255, 134, 28, 0.84)',
      'rgba(226, 52, 18, 0.54)'
    );
    // Inner incandescent solar-gold tongue
    drawFlameTongue(
      rad,
      fs.spread * 0.62,
      len * 0.72,
      sway * 0.75,
      'rgba(255, 255, 238, 0.96)',
      'rgba(255, 234, 128, 0.9)',
      'rgba(255, 168, 42, 0.52)'
    );
  }

  // Rising glowing firelight embers / luminous sparks orbiting gently above the burning spire (100% seamless loop)
  for (let eIdx = 0; eIdx < 8; eIdx++) {
    const tEmber = (rotationRad / TWO_PI + eIdx / 8) % 1;
    const angleSpread = ((eIdx % 2 === 0 ? 1 : -1) * (0.28 + ((eIdx * 37) % 10) * 0.11));
    const ex =
      finialSx +
      Math.sin(angleSpread) * ringR * (0.9 + tEmber * 1.15) +
      Math.sin(tEmber * TWO_PI + eIdx) * 3.2;
    const ey = finialSy - ringR * (0.72 + tEmber * 1.38);
    const emberAlpha = Math.sin(tEmber * Math.PI) * 0.86;
    const emberR = (1.1 + (eIdx % 3) * 0.42) * (1 - tEmber * 0.35);
    ctx.beginPath();
    ctx.arc(ex, ey, emberR, 0, TWO_PI);
    ctx.fillStyle =
      themeMode === 'light'
        ? `rgba(236, 102, 22, ${emberAlpha.toFixed(3)})`
        : `rgba(255, 240, 166, ${emberAlpha.toFixed(3)})`;
    ctx.fill();
  }

  // 4c. Incandescent inner jewel aureole & luminous core disc
  const coreDiscGrad = ctx.createRadialGradient(
    finialSx,
    finialSy - ringR * 0.16,
    1.2,
    finialSx,
    finialSy,
    ringR
  );
  if (themeMode === 'light') {
    coreDiscGrad.addColorStop(0, 'rgba(255, 255, 246, 0.98)');
    coreDiscGrad.addColorStop(0.68, 'rgba(255, 240, 194, 0.9)');
    coreDiscGrad.addColorStop(1, 'rgba(246, 178, 66, 0.62)');
  } else {
    coreDiscGrad.addColorStop(0, 'rgba(255, 244, 190, 0.46)');
    coreDiscGrad.addColorStop(0.55, 'rgba(148, 48, 20, 0.78)');
    coreDiscGrad.addColorStop(1, 'rgba(255, 198, 72, 0.48)');
  }
  ctx.fillStyle = coreDiscGrad;
  ctx.beginPath();
  ctx.arc(finialSx, finialSy, ringR, 0, TWO_PI);
  ctx.fill();

  // 4d. Concentric double burning-gold bezel (燃灯宝珠双金轮)
  ctx.beginPath();
  ctx.arc(finialSx, finialSy, ringR, 0, TWO_PI);
  ctx.strokeStyle = themeMode === 'light' ? 'rgba(206, 68, 22, 0.78)' : 'rgba(255, 240, 168, 0.92)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(finialSx, finialSy, ringR * 0.87, 0, TWO_PI);
  ctx.strokeStyle = themeMode === 'light' ? 'rgba(234, 148, 32, 0.58)' : 'rgba(255, 250, 212, 0.52)';
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // 4e. Crisp Siddhaṃ Seed Syllable (种子字) optically dead-centered inside the blazing jewel medallion
  if (model.centerBijaSiddham) {
    const bijaFontFamily = '"Noto Sans Siddham", "Noto Serif SC", serif';
    const bijaFontWeight = 700;
    const defaultBijaPx = Math.max(20, Math.min(34, ringR * 1.44));
    const maxInkRadius = ringR * 0.72;
    const opticalBox = measureSiddhamSeedOpticalBox(
      model.centerBijaSiddham,
      bijaFontFamily,
      bijaFontWeight,
      ctx
    );

    if (opticalBox) {
      const placement = computeCenterSeedDrawPlacement(opticalBox, {
        defaultFontPx: defaultBijaPx,
        maxRadius: maxInkRadius,
        maxBoxWidth: maxInkRadius * 1.9,
        maxBoxHeight: maxInkRadius * 1.9,
        minFontPx: 13,
      });
      ctx.save();
      ctx.translate(finialSx, finialSy);
      ctx.scale(placement.scale, placement.scale);
      ctx.font = `${bijaFontWeight} ${opticalBox.refFontPx}px ${bijaFontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      if (themeMode === 'dark') {
        ctx.fillStyle = 'rgba(138, 38, 12, 0.78)';
        ctx.fillText(
          model.centerBijaSiddham,
          placement.offsetX + 0.6 / placement.scale,
          placement.offsetY + 1.0 / placement.scale
        );
      }
      ctx.fillStyle = themeMode === 'light' ? '#a41c1a' : '#fffdf0';
      ctx.fillText(model.centerBijaSiddham, placement.offsetX, placement.offsetY);
      ctx.restore();
    } else {
      ctx.font = `${bijaFontWeight} ${defaultBijaPx.toFixed(1)}px ${bijaFontFamily}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      const fallbackY = finialSy + defaultBijaPx * 0.24;
      if (themeMode === 'dark') {
        ctx.fillStyle = 'rgba(138, 38, 12, 0.78)';
        ctx.fillText(model.centerBijaSiddham, finialSx + 0.6, fallbackY + 1.0);
      }
      ctx.fillStyle = themeMode === 'light' ? '#a41c1a' : '#fffdf0';
      ctx.fillText(model.centerBijaSiddham, finialSx, fallbackY);
    }
  } else {
    const omPaths = getPagodaOmPaths();
    if (omPaths) {
      const omScale = (ringR * 1.44) / 100;
      const halfSpan = 50 * omScale;
      ctx.translate(finialSx - halfSpan, finialSy - halfSpan);
      ctx.scale(omScale, omScale);
      ctx.fillStyle = themeMode === 'light' ? '#a41c1a' : '#fffdf0';
      ctx.fill(omPaths.base);
      ctx.fill(omPaths.mark);
    }
  }
  ctx.restore();

  // 5. Front half of crowning lotus collar (cradles the base of the blazing seed-syllable jewel flush onto Tier 0)
  drawProjectedRingHalf(finial.crownR, finial.crownY3, true, crownStroke, 1.4, 0.88, 24);
  drawProjectedRingHalf(finial.crownR * 0.92, finial.crownY3 - 1.4, true, crownInnerStroke, 0.8, 0.68, 24);

  // 6. Front halves of orbital tier tracks & architectural base plinth
  for (let tIdx = 0; tIdx < model.tiers.length; tIdx++) {
    const tier = model.tiers[tIdx];
    drawOrbitHalf(tier, true, activeTierSet.has(tier.index));
  }
  drawProjectedRingHalf(plinth.radius, plinth.y3, true, plinthStroke, 1.35, 0.82, 32);
  drawProjectedRingHalf(plinth.radius * 0.96, plinth.y3 + 2.6, true, plinthSubStroke, 0.85, 0.58, 32);

  // 7. Front-hemisphere crisp 3D glyphs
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
      const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
      return Math.min(1200, Math.round(640 * dpr));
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

          renderConicalPagodaFrame(ctx, st.model, {
            pixelSize,
            rotationRad: totalAngle,
            tiltDeg: st.tiltDeg,
            finialBobPx: 0,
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
    case 'tibetan': {
      const raw = (display.tibetan || '').trim();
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
