import React, { Suspense, lazy, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ZoomIn } from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import {
  buildFallbackStubStreamItemForScript,
  buildVerseStreamForScript,
  detectScriptClassForOption,
  estimateClusterEmWidth,
  extractCenterBija,
  extractVerseTextForScriptOption,
  getRingSeparatorForScriptOption,
  measureClustersEmWidth,
  resolveAvailableMantraScripts,
  resolveEntryOriginalScriptMode,
  resolveMantraContentPlan,
  splitScriptGraphemes,
  type AvailableMantraScriptOption,
  type MantraContentMode,
  type MantraContentSelection,
  type MantraRingScriptClass,
  type MantraScriptOptionId,
  type ResolvedMantraContentPlan,
  type VerseClusterStreamItem,
  type WheelOriginalScriptMode,
} from '../../core/theater/mantraVisualContent';
import { SIDDHAM_OM_BASE_PATH, SIDDHAM_OM_MARK_PATH } from '../common/BrandSealIcon';
import {
  getPlaybackProgressSafe,
  usePlaybackSyllable,
} from '../audio/usePlaybackSelector';

const LazyMantraWheelZoomModal = lazy(() =>
  import('./MantraWheelZoomModal').then((m) => ({ default: m.MantraWheelZoomModal }))
);

export {
  extractCenterBija,
  resolveAvailableMantraScripts,
  resolveEntryOriginalScriptMode,
  resolveMantraContentPlan,
  splitScriptGraphemes,
  type AvailableMantraScriptOption,
  type MantraContentMode,
  type MantraContentSelection,
  type MantraScriptOptionId,
  type ResolvedMantraContentPlan,
  type WheelOriginalScriptMode,
};

export type MantraWheelVariant = 'card' | 'stage' | 'zoom' | 'avatar' | 'mini-avatar';

export type MantraWheelRingScriptClass = MantraRingScriptClass;

export interface WheelVerseSpan {
  verseIdx: number;
  ringIdx: number;
  /** Exact character slice inside `ring.text` for `<tspan>` live highlighting */
  charStart: number;
  charEnd: number;
  /** Angular fraction [0..1] clockwise starting from 12 o'clock along this ring */
  startFrac: number;
  endFrac: number;
}

export interface MantraWheelRingLayout {
  index: number;
  radius: number;
  fontSize: number;
  letterSpacing: number;
  /** Script option id rendered on this concentric ring */
  scriptId: MantraScriptOptionId;
  /** Script class used to choose primary font stack for the ring */
  scriptClass: MantraWheelRingScriptClass;
  text: string;
  /** Total capacity in em-units of this circle at `fontSize` */
  capacityUnits: number;
  spans: WheelVerseSpan[];
}

export interface MantraWheelModel {
  /** Center sacred Siddhaṃ Bīja (seed syllable); null renders optically centered vector Oṃ */
  centerBijaSiddham: string | null;
  /** Primary authentic original script detected strictly from the source database */
  originalScriptMode: WheelOriginalScriptMode;
  /** Human-readable Chinese label describing the active script/content mode */
  originalScriptLabel: string;
  /** Full resolved content plan (pure default, explicit pure script, or multi-script mixed) */
  contentPlan: ResolvedMantraContentPlan;
  /** Total verses covered from the database original content */
  totalVersesIncluded: number;
  /** Full-content concentric rings (100% of all database original verses packed from outer to inner) */
  fullRings: MantraWheelRingLayout[];
  /** Quick lookup: verseIdx -> all spans (handles verses wrapping across two adjacent rings) */
  verseSpanMap: ReadonlyMap<number, WheelVerseSpan[]>;
  /** Compact high-contrast rings for 46px avatar */
  avatarRings: MantraWheelRingLayout[];
  /** Single bold ring for 20px mini-avatar */
  miniRing: MantraWheelRingLayout;
}

/**
 * Packs an ordered stream of ALL verse segments into concentric rings inside
 * `[R_INNER, R_OUTER]` (in `viewBox="0 0 400 400"`), automatically solving for
 * font-size and ring count so 100% of every verse's content fits with zero truncation
 * and records exact angular & character spans per verse!
 */
function packStreamIntoConcentricRings(
  items: VerseClusterStreamItem[],
  opts: {
    rOuter: number;
    rInner: number;
    minRings: number;
    maxRings: number;
    maxFontSize: number;
    minFontSize: number;
    allowRepeatToFill: boolean;
    separator: string;
    scriptId: MantraScriptOptionId;
  }
): { rings: MantraWheelRingLayout[]; verseSpanMap: Map<number, WheelVerseSpan[]> } {
  const {
    rOuter,
    rInner,
    minRings,
    maxRings,
    maxFontSize,
    minFontSize,
    allowRepeatToFill,
    separator,
    scriptId,
  } = opts;
  const sepClusters = splitScriptGraphemes(separator);
  const sepWidth = measureClustersEmWidth(sepClusters);

  let rawTotalEm = 0;
  for (let i = 0; i < items.length; i++) {
    rawTotalEm += items[i].emWidth;
    if (i > 0) rawTotalEm += sepWidth;
  }
  const totalEmWidth = Math.max(1, rawTotalEm);

  const radialSpan = Math.max(20, rOuter - rInner);
  const annulusArea = Math.PI * (rOuter * rOuter - rInner * rInner);
  const linePitchRatio = 1.18;

  let fontSize = Math.sqrt((0.88 * annulusArea) / (linePitchRatio * totalEmWidth));
  fontSize = Math.max(minFontSize, Math.min(maxFontSize, fontSize));

  let ringCount = Math.max(
    minRings,
    Math.min(maxRings, Math.floor(radialSpan / (fontSize * linePitchRatio)))
  );

  const calcTotalCapacity = (nRings: number, fs: number): number => {
    const ls = Math.max(0.12, fs * 0.032);
    const pitch = radialSpan / nRings;
    let cap = 0;
    for (let k = 0; k < nRings; k++) {
      const r = rOuter - pitch * (k + 0.5);
      cap += (2 * Math.PI * r * 0.992) / (fs + ls * 0.85);
    }
    return cap;
  };

  for (let iter = 0; iter < 16; iter++) {
    const cap = calcTotalCapacity(ringCount, fontSize);
    if (cap >= totalEmWidth * 1.01) break;
    if (ringCount < maxRings) {
      ringCount = Math.min(maxRings, ringCount + (ringCount < 10 ? 1 : 2));
      fontSize = Math.max(minFontSize, radialSpan / ringCount / linePitchRatio);
    } else {
      fontSize = Math.max(1.8, fontSize * Math.sqrt(cap / (totalEmWidth * 1.02)));
    }
  }

  const pitch = radialSpan / ringCount;
  fontSize = Math.min(fontSize, pitch / (fontSize >= 22 ? 1.2 : 1.08));
  const letterSpacing = Math.max(0.08, Number((fontSize * 0.032).toFixed(2)));

  const ringDefs: Array<{
    index: number;
    radius: number;
    capacityUnits: number;
    chunks: string[];
    charLen: number;
    usedUnits: number;
    spans: WheelVerseSpan[];
  }> = [];

  for (let k = 0; k < ringCount; k++) {
    const radius = Number((rOuter - pitch * (k + 0.5)).toFixed(2));
    const capacityUnits = (2 * Math.PI * radius * 0.992) / (fontSize + letterSpacing * 0.85);
    ringDefs.push({
      index: k,
      radius,
      capacityUnits,
      chunks: [],
      charLen: 0,
      usedUnits: 0,
      spans: [],
    });
  }

  const verseSpanMap = new Map<number, WheelVerseSpan[]>();
  const pushSpan = (span: WheelVerseSpan) => {
    ringDefs[span.ringIdx].spans.push(span);
    const list = verseSpanMap.get(span.verseIdx);
    if (list) list.push(span);
    else verseSpanMap.set(span.verseIdx, [span]);
  };

  let curRing = 0;
  const appendClusterStream = (
    clusters: string[],
    verseIdx: number | null,
    isFinalRingAllowedOverflow: boolean
  ) => {
    let segStartChar = -1;
    let segStartUnits = 0;
    let segRingIdx = curRing;

    const flushSpan = () => {
      if (verseIdx === null || segStartChar < 0) return;
      const rd = ringDefs[segRingIdx];
      if (rd.charLen > segStartChar) {
        const startFrac = Math.min(0.995, Math.max(0, segStartUnits / rd.capacityUnits));
        const endFrac = Math.min(0.998, Math.max(startFrac + 0.008, rd.usedUnits / rd.capacityUnits));
        pushSpan({
          verseIdx,
          ringIdx: segRingIdx,
          charStart: segStartChar,
          charEnd: rd.charLen,
          startFrac,
          endFrac,
        });
      }
      segStartChar = -1;
    };

    for (let i = 0; i < clusters.length; i++) {
      const cl = clusters[i];
      const w = estimateClusterEmWidth(cl);
      let rd = ringDefs[curRing];

      if (rd.usedUnits + w > rd.capacityUnits && curRing < ringDefs.length - 1) {
        flushSpan();
        curRing++;
        rd = ringDefs[curRing];
        segRingIdx = curRing;
      }

      if (rd.usedUnits + w > rd.capacityUnits && !isFinalRingAllowedOverflow) {
        flushSpan();
        return false;
      }

      if (verseIdx !== null && segStartChar < 0) {
        segRingIdx = curRing;
        segStartChar = rd.charLen;
        segStartUnits = rd.usedUnits;
      }

      rd.chunks.push(cl);
      rd.charLen += cl.length;
      rd.usedUnits += w;
    }

    flushSpan();
    return true;
  };

  for (let i = 0; i < items.length; i++) {
    if (i > 0) {
      appendClusterStream(sepClusters, null, true);
    }
    appendClusterStream(items[i].clusters, items[i].verseIdx, true);
  }

  let didRepeatFill = false;
  if (allowRepeatToFill && items.length > 0) {
    const cycleEm = totalEmWidth + sepWidth;
    const innermostCap = ringDefs[ringDefs.length - 1]?.capacityUnits || 0;
    const useWholeCyclePerRing = cycleEm <= innermostCap * 0.92;

    if (useWholeCyclePerRing) {
      didRepeatFill = true;
      for (let r = curRing; r < ringDefs.length; r++) {
        curRing = r;
        const rd = ringDefs[r];
        let safety = 0;
        while (safety < 200) {
          const needUnits = rd.usedUnits > 0 ? sepWidth + totalEmWidth : totalEmWidth;
          if (rd.usedUnits > 0 && rd.usedUnits + needUnits + sepWidth > rd.capacityUnits * 1.02) {
            break;
          }
          if (rd.usedUnits > 0) {
            appendClusterStream(sepClusters, null, true);
          }
          for (let i = 0; i < items.length; i++) {
            if (i > 0) appendClusterStream(sepClusters, null, true);
            appendClusterStream(items[i].clusters, null, true);
          }
          safety++;
          if (rd.usedUnits + cycleEm + sepWidth > rd.capacityUnits * 1.02) break;
        }
        if (rd.usedUnits > 0) {
          for (let s = 0; s < sepClusters.length; s++) {
            const cl = sepClusters[s];
            rd.chunks.push(cl);
            rd.charLen += cl.length;
            rd.usedUnits += estimateClusterEmWidth(cl);
          }
        }
      }
    } else {
      let safety = 0;
      while (curRing < ringDefs.length && safety < 600) {
        const lastRd = ringDefs[ringDefs.length - 1];
        if (lastRd.usedUnits >= lastRd.capacityUnits * 0.9) break;
        let fittedAny = false;
        for (let i = 0; i < items.length; i++) {
          if (!appendClusterStream(sepClusters, null, false)) break;
          if (!appendClusterStream(items[i].clusters, null, false)) break;
          fittedAny = true;
          didRepeatFill = true;
        }
        if (!fittedAny) break;
        safety++;
      }
    }
  }

  if (didRepeatFill) {
    for (let r = 0; r < ringDefs.length; r++) {
      const rd = ringDefs[r];
      if (rd.usedUnits > 0 && rd.usedUnits < rd.capacityUnits && rd.usedUnits >= rd.capacityUnits * 0.42) {
        const oldCap = rd.capacityUnits;
        const scaleRatio = oldCap / rd.usedUnits;
        rd.capacityUnits = rd.usedUnits;
        for (let s = 0; s < rd.spans.length; s++) {
          const sp = rd.spans[s];
          sp.startFrac = Math.min(0.995, Number((sp.startFrac * scaleRatio).toFixed(4)));
          sp.endFrac = Math.min(0.998, Math.max(sp.startFrac + 0.008, Number((sp.endFrac * scaleRatio).toFixed(4))));
        }
      }
    }
  }

  const rings: MantraWheelRingLayout[] = ringDefs
    .filter((rd) => rd.chunks.length > 0)
    .map((rd) => {
      const text = rd.chunks.join('');
      return {
        index: rd.index,
        radius: rd.radius,
        fontSize: Number(fontSize.toFixed(2)),
        letterSpacing,
        scriptId,
        scriptClass: detectScriptClassForOption(text, scriptId),
        text,
        capacityUnits: rd.capacityUnits,
        spans: rd.spans,
      };
    });

  return { rings, verseSpanMap };
}

/**
 * Packs 2+ scripts (e.g. 悉昙 + 汉字 + IAST) into harmonic alternating concentric rings
 * inside `[rInner, rOuter]` so EVERY active script renders in its own pure calligraphic font
 * while packing 100% of ALL verses across the wheel with zero truncation!
 */
function packMixedStreamsIntoConcentricRings(
  scriptStreams: Array<{
    scriptId: MantraScriptOptionId;
    items: VerseClusterStreamItem[];
    separator: string;
  }>,
  opts: {
    rOuter: number;
    rInner: number;
    maxRings: number;
    maxFontSize: number;
    minFontSize: number;
    allowRepeatToFill: boolean;
  }
): { rings: MantraWheelRingLayout[]; verseSpanMap: Map<number, WheelVerseSpan[]> } {
  const { rOuter, rInner, maxRings, maxFontSize, minFontSize, allowRepeatToFill } = opts;
  const scriptCount = scriptStreams.length;
  const radialSpan = Math.max(20, rOuter - rInner);
  const annulusArea = Math.PI * (rOuter * rOuter - rInner * rInner);
  const linePitchRatio = 1.18;

  const prepared = scriptStreams.map((st) => {
    const sepClusters = splitScriptGraphemes(st.separator);
    const sepWidth = measureClustersEmWidth(sepClusters);
    let totalEm = 0;
    for (let i = 0; i < st.items.length; i++) {
      totalEm += st.items[i].emWidth;
      if (i > 0) totalEm += sepWidth;
    }
    return {
      ...st,
      sepClusters,
      sepWidth,
      totalEm: Math.max(1, totalEm),
    };
  });

  const combinedTotalEm = prepared.reduce((acc, p) => acc + p.totalEm, 0);
  const maxLaneEm = Math.max(...prepared.map((p) => p.totalEm));
  const minBands = scriptCount === 2 ? 2 : 1;
  const maxBands = Math.max(minBands, Math.floor(maxRings / scriptCount));

  let fontSize = Math.sqrt((0.86 * annulusArea) / (linePitchRatio * combinedTotalEm));
  fontSize = Math.max(minFontSize, Math.min(maxFontSize, fontSize));

  let bandCount = Math.max(
    minBands,
    Math.min(maxBands, Math.floor(radialSpan / (scriptCount * fontSize * linePitchRatio)))
  );

  // Innermost lane (lane = scriptCount - 1) has the smallest sum of radii -> check its capacity!
  const calcMinLaneCapacity = (nBands: number, fs: number): number => {
    const nRings = nBands * scriptCount;
    const ls = Math.max(0.1, fs * 0.032);
    const pitch = radialSpan / nRings;
    let minCap = Infinity;
    for (let lane = 0; lane < scriptCount; lane++) {
      let cap = 0;
      for (let b = 0; b < nBands; b++) {
        const k = b * scriptCount + lane;
        const r = rOuter - pitch * (k + 0.5);
        cap += (2 * Math.PI * r * 0.992) / (fs + ls * 0.85);
      }
      if (cap < minCap) minCap = cap;
    }
    return minCap;
  };

  for (let iter = 0; iter < 18; iter++) {
    const laneCap = calcMinLaneCapacity(bandCount, fontSize);
    if (laneCap >= maxLaneEm * 1.02) break;
    if (bandCount < maxBands) {
      bandCount = Math.min(maxBands, bandCount + 1);
      const nRings = bandCount * scriptCount;
      fontSize = Math.max(minFontSize, radialSpan / nRings / linePitchRatio);
    } else {
      fontSize = Math.max(1.5, fontSize * Math.sqrt(laneCap / (maxLaneEm * 1.03)));
    }
  }

  const ringCount = bandCount * scriptCount;
  const pitch = radialSpan / ringCount;
  fontSize = Math.min(fontSize, pitch / (fontSize >= 22 ? 1.2 : 1.08));
  const letterSpacing = Math.max(0.06, Number((fontSize * 0.032).toFixed(2)));

  type InternalRingDef = {
    index: number;
    scriptId: MantraScriptOptionId;
    radius: number;
    capacityUnits: number;
    chunks: string[];
    charLen: number;
    usedUnits: number;
    spans: WheelVerseSpan[];
  };

  const ringDefs: InternalRingDef[] = [];
  for (let k = 0; k < ringCount; k++) {
    const radius = Number((rOuter - pitch * (k + 0.5)).toFixed(2));
    const capacityUnits = (2 * Math.PI * radius * 0.992) / (fontSize + letterSpacing * 0.85);
    ringDefs.push({
      index: k,
      scriptId: prepared[k % scriptCount].scriptId,
      radius,
      capacityUnits,
      chunks: [],
      charLen: 0,
      usedUnits: 0,
      spans: [],
    });
  }

  const verseSpanMap = new Map<number, WheelVerseSpan[]>();
  const pushSpan = (span: WheelVerseSpan) => {
    ringDefs[span.ringIdx].spans.push(span);
    const list = verseSpanMap.get(span.verseIdx);
    if (list) list.push(span);
    else verseSpanMap.set(span.verseIdx, [span]);
  };

  // Pack each script stream into its own assigned parallel ring slots `[lane, lane + S, ...]`
  for (let lane = 0; lane < scriptCount; lane++) {
    const stream = prepared[lane];
    const laneSlots = ringDefs.filter((_, idx) => idx % scriptCount === lane);
    let slotIdx = 0;

    const appendToLane = (
      clusters: string[],
      verseIdx: number | null,
      allowFinalOverflow: boolean
    ): boolean => {
      let segStartChar = -1;
      let segStartUnits = 0;
      let segSlot = slotIdx;

      const flushSpan = () => {
        if (verseIdx === null || segStartChar < 0) return;
        const rd = laneSlots[segSlot];
        if (rd.charLen > segStartChar) {
          const startFrac = Math.min(0.995, Math.max(0, segStartUnits / rd.capacityUnits));
          const endFrac = Math.min(0.998, Math.max(startFrac + 0.008, rd.usedUnits / rd.capacityUnits));
          pushSpan({
            verseIdx,
            ringIdx: rd.index,
            charStart: segStartChar,
            charEnd: rd.charLen,
            startFrac,
            endFrac,
          });
        }
        segStartChar = -1;
      };

      for (let i = 0; i < clusters.length; i++) {
        const cl = clusters[i];
        const w = estimateClusterEmWidth(cl);
        let rd = laneSlots[slotIdx];

        if (rd.usedUnits + w > rd.capacityUnits && slotIdx < laneSlots.length - 1) {
          flushSpan();
          slotIdx++;
          rd = laneSlots[slotIdx];
          segSlot = slotIdx;
        }

        if (rd.usedUnits + w > rd.capacityUnits && !allowFinalOverflow) {
          flushSpan();
          return false;
        }

        if (verseIdx !== null && segStartChar < 0) {
          segSlot = slotIdx;
          segStartChar = rd.charLen;
          segStartUnits = rd.usedUnits;
        }

        rd.chunks.push(cl);
        rd.charLen += cl.length;
        rd.usedUnits += w;
      }

      flushSpan();
      return true;
    };

    for (let i = 0; i < stream.items.length; i++) {
      if (i > 0) appendToLane(stream.sepClusters, null, true);
      appendToLane(stream.items[i].clusters, stream.items[i].verseIdx, true);
    }

    let didRepeat = false;
    if (allowRepeatToFill && stream.items.length > 0) {
      const cycleEm = stream.totalEm + stream.sepWidth;
      const innermostCap = laneSlots[laneSlots.length - 1]?.capacityUnits || 0;
      if (cycleEm <= innermostCap * 0.92) {
        didRepeat = true;
        for (let s = slotIdx; s < laneSlots.length; s++) {
          slotIdx = s;
          const rd = laneSlots[s];
          let safety = 0;
          while (safety < 150) {
            const need = rd.usedUnits > 0 ? stream.sepWidth + stream.totalEm : stream.totalEm;
            if (rd.usedUnits > 0 && rd.usedUnits + need + stream.sepWidth > rd.capacityUnits * 1.02) {
              break;
            }
            if (rd.usedUnits > 0) appendToLane(stream.sepClusters, null, true);
            for (let i = 0; i < stream.items.length; i++) {
              if (i > 0) appendToLane(stream.sepClusters, null, true);
              appendToLane(stream.items[i].clusters, null, true);
            }
            safety++;
            if (rd.usedUnits + cycleEm + stream.sepWidth > rd.capacityUnits * 1.02) break;
          }
          if (rd.usedUnits > 0) {
            for (let c = 0; c < stream.sepClusters.length; c++) {
              const cl = stream.sepClusters[c];
              rd.chunks.push(cl);
              rd.charLen += cl.length;
              rd.usedUnits += estimateClusterEmWidth(cl);
            }
          }
        }
      } else {
        let safety = 0;
        while (slotIdx < laneSlots.length && safety < 400) {
          const lastRd = laneSlots[laneSlots.length - 1];
          if (lastRd.usedUnits >= lastRd.capacityUnits * 0.88) break;
          let fittedAny = false;
          for (let i = 0; i < stream.items.length; i++) {
            if (!appendToLane(stream.sepClusters, null, false)) break;
            if (!appendToLane(stream.items[i].clusters, null, false)) break;
            fittedAny = true;
            didRepeat = true;
          }
          if (!fittedAny) break;
          safety++;
        }
      }
    }

    if (didRepeat) {
      for (let s = 0; s < laneSlots.length; s++) {
        const rd = laneSlots[s];
        if (rd.usedUnits > 0 && rd.usedUnits < rd.capacityUnits && rd.usedUnits >= rd.capacityUnits * 0.42) {
          const oldCap = rd.capacityUnits;
          const scaleRatio = oldCap / rd.usedUnits;
          rd.capacityUnits = rd.usedUnits;
          for (let spIdx = 0; spIdx < rd.spans.length; spIdx++) {
            const sp = rd.spans[spIdx];
            sp.startFrac = Math.min(0.995, Number((sp.startFrac * scaleRatio).toFixed(4)));
            sp.endFrac = Math.min(0.998, Math.max(sp.startFrac + 0.008, Number((sp.endFrac * scaleRatio).toFixed(4))));
          }
        }
      }
    }
  }

  const rings: MantraWheelRingLayout[] = ringDefs
    .filter((rd) => rd.chunks.length > 0)
    .map((rd) => {
      const text = rd.chunks.join('');
      return {
        index: rd.index,
        radius: rd.radius,
        fontSize: Number(fontSize.toFixed(2)),
        letterSpacing,
        scriptId: rd.scriptId,
        scriptClass: detectScriptClassForOption(text, rd.scriptId),
        text,
        capacityUnits: rd.capacityUnits,
        spans: rd.spans,
      };
    });

  return { rings, verseSpanMap };
}

const WHEEL_MODEL_CACHE = new Map<string, MantraWheelModel>();
const AVATAR_WHEEL_MODEL_CACHE = new Map<
  string,
  { centerBijaSiddham: string | null; rings: MantraWheelRingLayout[]; isMixed: boolean }
>();

/**
 * Compact 3-ring wheel model strictly for tiny circular avatars (respects contentSelection when provided).
 */
function buildAvatarMantraWheelModel(
  entry: DharaniEntry,
  contentSelection?: MantraContentSelection | null
): { centerBijaSiddham: string | null; rings: MantraWheelRingLayout[]; isMixed: boolean } {
  const plan = resolveMantraContentPlan(entry, contentSelection);
  const cacheKey = `avatar:${entry.id}:${entry.verses.length}:${entry.titleZh.length}:${entry.bijaIast || ''}:${plan.cacheKey}`;
  const cached = AVATAR_WHEEL_MODEL_CACHE.get(cacheKey);
  if (cached) return cached;

  const sampleItemsForScript = (scriptId: MantraScriptOptionId): VerseClusterStreamItem[] => {
    const items: VerseClusterStreamItem[] = [];
    const totalV = entry.verses.length;
    const maxSampleVerses = 3;
    if (totalV > 0) {
      const pickedIndices: number[] = [];
      if (totalV <= maxSampleVerses) {
        for (let i = 0; i < totalV; i++) pickedIndices.push(i);
      } else {
        for (let k = 0; k < maxSampleVerses; k++) {
          const idx = Math.min(totalV - 1, Math.floor((k * (totalV - 1)) / (maxSampleVerses - 1)));
          if (pickedIndices[pickedIndices.length - 1] !== idx) pickedIndices.push(idx);
        }
      }
      let accChars = 0;
      const charBudget = 90;
      for (const idx of pickedIndices) {
        const v = entry.verses[idx];
        if (!v) continue;
        const raw = extractVerseTextForScriptOption(v, scriptId, plan.originalScriptMode);
        if (!raw) continue;
        const clusters = splitScriptGraphemes(raw);
        if (clusters.length === 0) continue;
        const remaining = charBudget - accChars;
        const clipped = clusters.length > remaining ? clusters.slice(0, Math.max(8, remaining)) : clusters;
        items.push({
          verseIdx: idx,
          text: clipped.join(''),
          clusters: clipped,
          emWidth: measureClustersEmWidth(clipped),
        });
        accChars += clipped.length;
        if (accChars >= charBudget) break;
      }
    }
    if (items.length === 0) {
      items.push(buildFallbackStubStreamItemForScript(entry, scriptId, plan.originalScriptMode));
    }
    return items;
  };

  let rings: MantraWheelRingLayout[];
  if (plan.isMixed && plan.activeScripts.length >= 2) {
    const streams = plan.activeScripts.slice(0, 3).map((scriptId) => {
      const items = sampleItemsForScript(scriptId);
      return {
        scriptId,
        items,
        separator: getRingSeparatorForScriptOption(scriptId, items[0]?.text || ''),
      };
    });
    rings = packMixedStreamsIntoConcentricRings(streams, {
      rOuter: 189,
      rInner: 56,
      maxRings: streams.length === 2 ? 4 : 3,
      maxFontSize: 27,
      minFontSize: 20,
      allowRepeatToFill: true,
    }).rings;
  } else {
    const primaryScript = plan.activeScripts[0];
    const items = sampleItemsForScript(primaryScript);
    rings = packStreamIntoConcentricRings(items, {
      rOuter: 189,
      rInner: 56,
      minRings: 3,
      maxRings: 3,
      maxFontSize: 27,
      minFontSize: 22,
      allowRepeatToFill: true,
      separator: getRingSeparatorForScriptOption(primaryScript, items[0]?.text || ''),
      scriptId: primaryScript,
    }).rings;
  }

  const out = {
    centerBijaSiddham: extractCenterBija(entry),
    rings,
    isMixed: plan.isMixed,
  };
  if (AVATAR_WHEEL_MODEL_CACHE.size > 160) {
    AVATAR_WHEEL_MODEL_CACHE.clear();
  }
  AVATAR_WHEEL_MODEL_CACHE.set(cacheKey, out);
  return out;
}

/**
 * Builds and caches the complete Mantra Wheel model for any `DharaniEntry`:
 * - Default (`contentSelection` omitted): 100% pure database-original single script.
 * - Explicit pure script (`siddham` / `han` / `iast` / `devanagari` / `diplomatic`): 100% pure selected script.
 * - Mixed (`mode: 'mixed'`): harmonic alternating concentric rings across all selected scripts (100% full content!).
 */
export function buildFullMantraWheelModel(
  entry: DharaniEntry,
  contentSelection?: MantraContentSelection | null
): MantraWheelModel {
  const plan = resolveMantraContentPlan(entry, contentSelection);
  const cacheKey = `${entry.id}:${entry.verses.length}:${entry.titleZh.length}:${entry.bijaIast || ''}:${plan.cacheKey}`;
  const cached = WHEEL_MODEL_CACHE.get(cacheKey);
  if (cached) return cached;

  const centerBijaSiddham = extractCenterBija(entry);
  let fullPacked: { rings: MantraWheelRingLayout[]; verseSpanMap: Map<number, WheelVerseSpan[]> };
  let avatarPacked: { rings: MantraWheelRingLayout[]; verseSpanMap: Map<number, WheelVerseSpan[]> };
  let miniPacked: { rings: MantraWheelRingLayout[]; verseSpanMap: Map<number, WheelVerseSpan[]> };
  let totalVersesIncluded = 0;

  if (plan.isMixed && plan.activeScripts.length >= 2) {
    const streams = plan.activeScripts.map((scriptId) => {
      const items = buildVerseStreamForScript(entry, scriptId, plan.originalScriptMode);
      return {
        scriptId,
        items,
        separator: getRingSeparatorForScriptOption(scriptId, items[0]?.text || ''),
      };
    });
    const coveredVerses = new Set<number>();
    for (const s of streams) {
      for (const it of s.items) coveredVerses.add(it.verseIdx);
    }
    totalVersesIncluded = entry.verses.length > 0 ? coveredVerses.size : 0;

    fullPacked = packMixedStreamsIntoConcentricRings(streams, {
      rOuter: 191,
      rInner: 47,
      maxRings: 30,
      maxFontSize: 34,
      minFontSize: 3.0,
      allowRepeatToFill: true,
    });

    const avatarStreams = streams.slice(0, 3).map((s) => ({
      ...s,
      items: s.items.slice(0, 8),
    }));
    avatarPacked = packMixedStreamsIntoConcentricRings(avatarStreams, {
      rOuter: 189,
      rInner: 54,
      maxRings: avatarStreams.length === 2 ? 4 : 3,
      maxFontSize: 25,
      minFontSize: 20,
      allowRepeatToFill: true,
    });

    const primary = streams[0];
    miniPacked = packStreamIntoConcentricRings(primary.items.slice(0, 4), {
      rOuter: 186,
      rInner: 90,
      minRings: 1,
      maxRings: 1,
      maxFontSize: 36,
      minFontSize: 32,
      allowRepeatToFill: true,
      separator: primary.separator,
      scriptId: primary.scriptId,
    });
  } else {
    const primaryScript = plan.activeScripts[0];
    const items = buildVerseStreamForScript(entry, primaryScript, plan.originalScriptMode);
    const sampleText = items[0]?.text || '';
    const separator = getRingSeparatorForScriptOption(primaryScript, sampleText);
    totalVersesIncluded = entry.verses.length > 0 ? items.length : 0;

    fullPacked = packStreamIntoConcentricRings(items, {
      rOuter: 191,
      rInner: 47,
      minRings: 3,
      maxRings: 30,
      maxFontSize: 38,
      minFontSize: 3.4,
      allowRepeatToFill: true,
      separator,
      scriptId: primaryScript,
    });

    avatarPacked = packStreamIntoConcentricRings(items.slice(0, 12), {
      rOuter: 189,
      rInner: 54,
      minRings: 4,
      maxRings: 4,
      maxFontSize: 25,
      minFontSize: 22,
      allowRepeatToFill: true,
      separator,
      scriptId: primaryScript,
    });

    miniPacked = packStreamIntoConcentricRings(items.slice(0, 4), {
      rOuter: 186,
      rInner: 90,
      minRings: 1,
      maxRings: 1,
      maxFontSize: 36,
      minFontSize: 32,
      allowRepeatToFill: true,
      separator,
      scriptId: primaryScript,
    });
  }

  const model: MantraWheelModel = {
    centerBijaSiddham,
    originalScriptMode: plan.originalScriptMode,
    originalScriptLabel: plan.labelZh,
    contentPlan: plan,
    totalVersesIncluded,
    fullRings: fullPacked.rings,
    verseSpanMap: fullPacked.verseSpanMap,
    avatarRings: avatarPacked.rings,
    miniRing: miniPacked.rings[0] || fullPacked.rings[0],
  };

  if (WHEEL_MODEL_CACHE.size > 96) {
    WHEEL_MODEL_CACHE.clear();
  }
  WHEEL_MODEL_CACHE.set(cacheKey, model);
  return model;
}

/** Backwards-compatible summary export used by unit tests */
export function buildMantraWheelData(
  entry: DharaniEntry,
  contentSelection?: MantraContentSelection | null
) {
  const model = buildFullMantraWheelModel(entry, contentSelection);
  return {
    centerBijaSiddham: model.centerBijaSiddham,
    totalVersesIncluded: model.totalVersesIncluded,
    ringCount: model.fullRings.length,
    outerRing: model.fullRings[0]?.text || '',
    middleRing: model.fullRings[1]?.text || model.fullRings[0]?.text || '',
    innerRing: model.fullRings[2]?.text || model.fullRings[0]?.text || '',
    coreRing: model.fullRings[model.fullRings.length - 1]?.text || '',
  };
}

/**
 * Clockwise circle path in `viewBox="0 0 400 400"` starting at 12 o'clock `(200, 200 - r)`.
 * Fraction `t ∈ [0, 1]` maps linearly to clockwise angle `θ = -90° + t * 360°`.
 */
function buildTopStartClockwiseCirclePath(r: number): string {
  const topY = 200 - r;
  const botY = 200 + r;
  return `M 200,${topY} A ${r},${r} 0 1,1 200,${botY} A ${r},${r} 0 1,1 200,${topY}`;
}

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

// ==========================================================================
// GPU-Cached Progressive Canvas2D Mantra Wheel Rasterizer (Zero Long Tasks!)
// ==========================================================================
const BASE_DISC_TEMPLATES = new Map<string, HTMLCanvasElement>();
const CANVAS_WHEEL_BITMAP_CACHE = new Map<string, ImageBitmap | HTMLCanvasElement>();
const MAX_CACHED_WHEEL_BITMAPS = 64;
let cachedOmPaths: { base: Path2D; mark: Path2D } | null = null;
let wheelFontsLoaded = false;
let wheelFontsPromise: Promise<void> | null = null;

export function ensureWheelFontsLoaded(): Promise<void> {
  if (wheelFontsLoaded || typeof document === 'undefined' || !('fonts' in document)) {
    wheelFontsLoaded = true;
    return Promise.resolve();
  }
  try {
    if (
      document.fonts.check('400 16px "Noto Sans Siddham"') &&
      document.fonts.check('400 16px "Gentium Plus"') &&
      document.fonts.check('400 16px "Sarva Rare Han"')
    ) {
      wheelFontsLoaded = true;
      return Promise.resolve();
    }
  } catch {
    // ignore
  }
  if (!wheelFontsPromise) {
    wheelFontsPromise = Promise.race([
      Promise.all([
        document.fonts.load('400 16px "Noto Sans Siddham"').catch(() => []),
        document.fonts.load('400 16px "Gentium Plus"').catch(() => []),
        document.fonts.load('400 16px "Sarva Rare Han"').catch(() => []),
      ]),
      new Promise((resolve) => setTimeout(resolve, 600)),
    ]).then(() => {
      wheelFontsLoaded = true;
    });
  }
  return wheelFontsPromise;
}

function getOmPath2D(): { base: Path2D; mark: Path2D } | null {
  if (typeof Path2D === 'undefined') return null;
  if (!cachedOmPaths) {
    cachedOmPaths = {
      base: new Path2D(SIDDHAM_OM_BASE_PATH),
      mark: new Path2D(SIDDHAM_OM_MARK_PATH),
    };
  }
  return cachedOmPaths;
}

function resolveCanvasFontFamily(scriptClass: MantraWheelRingLayout['scriptClass']): string {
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

function resolveRingGoldFillStyle(ring: MantraWheelRingLayout, isMixed: boolean): string {
  if (!isMixed) {
    return ring.index % 2 === 0 ? 'rgba(255, 229, 110, 0.98)' : 'rgba(255, 229, 110, 0.91)';
  }
  switch (ring.scriptId) {
    case 'siddham':
      return 'rgba(255, 232, 118, 0.99)';
    case 'han':
      return 'rgba(255, 246, 212, 0.96)';
    case 'iast':
      return 'rgba(255, 210, 108, 0.95)';
    case 'devanagari':
      return 'rgba(255, 224, 152, 0.96)';
    case 'diplomatic':
    default:
      return 'rgba(255, 236, 186, 0.95)';
  }
}

/**
 * Shared global vermilion radial disc + golden border + core aura template (drawn ONCE
 * per pixelSize/coreRadius in <0.5ms and blitted in 0.01ms for instant Frame-1 visuals!).
 */
function getBaseDiscTemplate(pixelSize: number, coreRadius: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const key = `${pixelSize}:${coreRadius}`;
  const hit = BASE_DISC_TEMPLATES.get(key);
  if (hit) return hit;

  const tpl = document.createElement('canvas');
  tpl.width = pixelSize;
  tpl.height = pixelSize;
  const ctx = tpl.getContext('2d', { alpha: true });
  if (!ctx) return null;

  const scale = pixelSize / 400;
  ctx.save();
  ctx.scale(scale, scale);

  const bgGrad = ctx.createRadialGradient(200, 200, 0, 200, 200, 196);
  bgGrad.addColorStop(0.0, '#fffaf5');
  bgGrad.addColorStop(0.12, '#fde6d6');
  bgGrad.addColorStop(0.21, '#ee936e');
  bgGrad.addColorStop(0.28, '#d42b1d');
  bgGrad.addColorStop(0.72, '#c41915');
  bgGrad.addColorStop(1.0, '#9f1110');
  ctx.beginPath();
  ctx.arc(200, 200, 196, 0, Math.PI * 2);
  ctx.fillStyle = bgGrad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(200, 200, 193.5, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(253, 224, 115, 0.44)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  const coreGrad = ctx.createRadialGradient(200, 200, 0, 200, 200, coreRadius);
  coreGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.96)');
  coreGrad.addColorStop(0.6, 'rgba(255, 231, 212, 0.58)');
  coreGrad.addColorStop(1.0, 'rgba(212, 43, 29, 0)');
  ctx.beginPath();
  ctx.arc(200, 200, coreRadius, 0, Math.PI * 2);
  ctx.fillStyle = coreGrad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(200, 200, coreRadius + 2, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255, 225, 125, 0.42)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.restore();
  BASE_DISC_TEMPLATES.set(key, tpl);
  return tpl;
}

function drawWheelCenterSeed(
  ctx: CanvasRenderingContext2D,
  pixelSize: number,
  centerBijaSiddham: string | null,
  isAvatar: boolean
): void {
  const scale = pixelSize / 400;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = '#bd1413';
  if (centerBijaSiddham) {
    ctx.font = `600 ${isAvatar ? 58 : 48}px "Noto Sans Siddham", "Noto Serif SC", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(centerBijaSiddham, 200, 204);
  } else {
    const omPaths = getOmPath2D();
    if (omPaths) {
      if (isAvatar) {
        ctx.translate(152, 152);
        ctx.scale(0.96, 0.96);
      } else {
        ctx.translate(160, 160);
        ctx.scale(0.8, 0.8);
      }
      ctx.fill(omPaths.base);
      ctx.fill(omPaths.mark);
    }
  }
  ctx.restore();
}

function drawSingleRingOnCanvas(
  ctx: CanvasRenderingContext2D,
  pixelSize: number,
  ring: MantraWheelRingLayout,
  paintMode: 'card' | 'stage' | 'zoom' | 'avatar',
  isMixed = false
): void {
  const clusters = splitScriptGraphemes(ring.text);
  if (clusters.length === 0) return;

  const scale = pixelSize / 400;
  const TWO_PI = Math.PI * 2;
  const cap = Math.max(1, ring.capacityUnits);
  const r = ring.radius;
  const fontWeight = ring.fontSize >= 10 ? 600 : 500;

  ctx.save();
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${fontWeight} ${ring.fontSize}px ${resolveCanvasFontFamily(ring.scriptClass)}`;
  ctx.fillStyle = resolveRingGoldFillStyle(ring, isMixed);

  // Smart chord batching keeps circular curvature sub-pixel smooth (<0.25px sagitta)
  // while cutting fillText calls by 3x-7x for instant, zero-stutter rasterization!
  // Monumental enlarged glyphs (>16px on short mantras) always place 1-by-1 along exact tangents.
  const maxChordBatch =
    ring.fontSize > 16
      ? 1
      : paintMode === 'zoom'
        ? ring.fontSize <= 5.5
          ? 3
          : ring.fontSize <= 9
            ? 2
            : 1
        : paintMode === 'card'
          ? ring.fontSize <= 5.5
            ? 7
            : ring.fontSize <= 9
              ? 5
              : 3
          : paintMode === 'avatar'
            ? r >= 110
              ? 4
              : 3
            : ring.fontSize <= 5.5
              ? 6
              : ring.fontSize <= 9
                ? 4
                : r >= 120
                  ? 2
                  : 1;

  let usedUnits = 0;
  let i = 0;
  while (i < clusters.length) {
    let batchText = '';
    let batchW = 0;
    let count = 0;
    while (i < clusters.length && count < maxChordBatch) {
      const cl = clusters[i];
      const w = estimateClusterEmWidth(cl);
      if (count > 0 && (batchW + w) * ring.fontSize > r * 0.22) break;
      batchText += cl;
      batchW += w;
      i += 1;
      count += 1;
    }
    if (batchText.trim().length > 0) {
      const midFrac = (usedUnits + batchW * 0.5) / cap;
      if (midFrac < 0.998) {
        const angle = midFrac * TWO_PI;
        ctx.save();
        ctx.translate(200, 200);
        ctx.rotate(angle);
        ctx.fillText(batchText, 0, -r);
        ctx.restore();
      }
    }
    usedUnits += batchW;
  }
  ctx.restore();
}

/**
 * Synchronously renders a complete high-DPI Mantra Wheel onto a square `<canvas>` context.
 * Used directly by the GIF89a animated exporter for 100% pixel-identical wheel exports!
 */
export function renderMantraWheelToCanvas(
  ctx: CanvasRenderingContext2D,
  model: MantraWheelModel,
  pixelSize: number,
  paintMode: 'stage' | 'zoom' = 'zoom'
): void {
  const coreRadius = 42;
  const tpl = getBaseDiscTemplate(pixelSize, coreRadius);
  ctx.clearRect(0, 0, pixelSize, pixelSize);
  if (tpl) {
    ctx.drawImage(tpl, 0, 0);
  }
  const isMixed = model.contentPlan.isMixed;
  for (let r = 0; r < model.fullRings.length; r++) {
    drawSingleRingOnCanvas(ctx, pixelSize, model.fullRings[r], paintMode, isMixed);
  }
  drawWheelCenterSeed(ctx, pixelSize, model.centerBijaSiddham, false);
}

// Central 5ms frame-budgeted paint scheduler: guarantees 0 Long Tasks (>50ms) across 16+ cards or 30-ring stage!
interface WheelPaintJob {
  cancelled: boolean;
  priority: number; // higher runs first (stage > visible card > avatar)
  step: () => boolean; // returns true when finished
}

const wheelPaintQueue: WheelPaintJob[] = [];
let wheelPaintRafId = 0;

function flushWheelPaintQueue(): void {
  wheelPaintRafId = 0;
  if (wheelPaintQueue.length === 0) return;

  // Higher priority jobs (stage wheel) run ahead of card thumbnails
  wheelPaintQueue.sort((a, b) => b.priority - a.priority);

  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
  const FRAME_BUDGET_MS = 5;

  while (wheelPaintQueue.length > 0) {
    const job = wheelPaintQueue[0];
    if (job.cancelled) {
      wheelPaintQueue.shift();
      continue;
    }
    const done = job.step();
    if (done) {
      wheelPaintQueue.shift();
    }
    if (nowFn() - start >= FRAME_BUDGET_MS) {
      break;
    }
  }

  if (wheelPaintQueue.length > 0 && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    wheelPaintRafId = window.requestAnimationFrame(flushWheelPaintQueue);
  }
}

function enqueueWheelPaintJob(job: WheelPaintJob): void {
  wheelPaintQueue.push(job);
  if (!wheelPaintRafId && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    wheelPaintRafId = window.requestAnimationFrame(flushWheelPaintQueue);
  }
}

function evictAndStoreWheelBitmap(fullKey: string, bmp: ImageBitmap | HTMLCanvasElement): void {
  const prev = CANVAS_WHEEL_BITMAP_CACHE.get(fullKey);
  if (prev && prev !== bmp) {
    CANVAS_WHEEL_BITMAP_CACHE.delete(fullKey);
    if (typeof ImageBitmap !== 'undefined' && prev instanceof ImageBitmap) {
      try {
        prev.close();
      } catch {
        // ignore
      }
    }
  }
  if (CANVAS_WHEEL_BITMAP_CACHE.size >= MAX_CACHED_WHEEL_BITMAPS) {
    const oldestKey = CANVAS_WHEEL_BITMAP_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestVal = CANVAS_WHEEL_BITMAP_CACHE.get(oldestKey);
      CANVAS_WHEEL_BITMAP_CACHE.delete(oldestKey);
      if (oldestVal && typeof ImageBitmap !== 'undefined' && oldestVal instanceof ImageBitmap) {
        try {
          oldestVal.close();
        } catch {
          // ignore
        }
      }
    }
  }
  CANVAS_WHEEL_BITMAP_CACHE.set(fullKey, bmp);
}

/**
 * Off-main-thread async GPU texture snapshot: avoids synchronous Skia display-list
 * flushes (`drawImage` copying a just-painted canvas blocks the main thread for ~15-20ms per card!).
 */
function storeWheelBitmapInLru(fullKey: string, srcCanvas: HTMLCanvasElement): void {
  if (typeof document === 'undefined' || CANVAS_WHEEL_BITMAP_CACHE.has(fullKey)) return;
  if (typeof createImageBitmap === 'function') {
    const schedule = () => {
      if (CANVAS_WHEEL_BITMAP_CACHE.has(fullKey) || !srcCanvas.width || !srcCanvas.height) return;
      createImageBitmap(srcCanvas)
        .then((bmp) => {
          evictAndStoreWheelBitmap(fullKey, bmp);
        })
        .catch(() => {
          // ignore detached canvas snapshot errors
        });
    };
    const ric =
      typeof window !== 'undefined'
        ? (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
            .requestIdleCallback
        : undefined;
    if (typeof ric === 'function') {
      ric(schedule, { timeout: 1200 });
    } else {
      setTimeout(schedule, 200);
    }
    return;
  }
  // Fallback for legacy browsers without createImageBitmap
  setTimeout(() => {
    if (CANVAS_WHEEL_BITMAP_CACHE.has(fullKey) || !srcCanvas.width || !srcCanvas.height) return;
    const copy = document.createElement('canvas');
    copy.width = srcCanvas.width;
    copy.height = srcCanvas.height;
    const cctx = copy.getContext('2d');
    if (cctx) {
      cctx.drawImage(srcCanvas, 0, 0);
      evictAndStoreWheelBitmap(fullKey, copy);
    }
  }, 250);
}

// Single shared IntersectionObserver for Discovery card wheels (offscreen cards don't paint until scrolled near!)
let sharedCardWheelObserver: IntersectionObserver | null = null;
const cardWheelVisibilityCallbacks = new WeakMap<Element, () => void>();

function observeCardWheelVisibility(el: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible();
    return () => {};
  }
  if (!sharedCardWheelObserver) {
    sharedCardWheelObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cb = cardWheelVisibilityCallbacks.get(entry.target);
            if (cb) {
              cardWheelVisibilityCallbacks.delete(entry.target);
              sharedCardWheelObserver?.unobserve(entry.target);
              cb();
            }
          }
        }
      },
      { rootMargin: '220px' }
    );
  }
  cardWheelVisibilityCallbacks.set(el, onVisible);
  sharedCardWheelObserver.observe(el);
  return () => {
    cardWheelVisibilityCallbacks.delete(el);
    sharedCardWheelObserver?.unobserve(el);
  };
}

export interface MantraWheelSvgProps {
  entry: DharaniEntry;
  variant?: MantraWheelVariant;
  className?: string;
  /** Currently focused/recited verse index (highlights the exact span on the wheel!) */
  activeVerseIdx?: number | null;
  /** Intra-verse recitation progress [0..1] for live glowing beacon tracking */
  activeVerseProgress?: number;
  /** True when live audio recitation is active */
  isChanting?: boolean;
  /** Optional explicit script/content selection (纯悉昙 / 纯汉字 / 纯IAST / 混合); null uses DB original */
  contentSelection?: MantraContentSelection | null;
}

/**
 * Pure 5-element vector mini-avatar medallion (20x20px) — ZERO `<textPath>` layout cost!
 */
const MiniAvatarWheelVector: React.FC<{
  className: string;
  titleShort: string;
  isChanting: boolean;
}> = React.memo(({ className, titleShort, isChanting }) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradId = `mw-mbg-${uid}`;
  return (
    <svg
      className={`mantra-wheel-svg is-variant-mini-avatar ${isChanting ? 'is-chanting-live' : ''} ${className}`.trim()}
      viewBox="0 0 400 400"
      role="img"
      aria-label={`${titleShort}咒轮图`}
      focusable="false"
    >
      <defs>
        <radialGradient id={gradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fffaf5" />
          <stop offset="28%" stopColor="#fde6d6" />
          <stop offset="44%" stopColor="#d42b1d" />
          <stop offset="100%" stopColor="#9f1110" />
        </radialGradient>
      </defs>
      <circle cx="200" cy="200" r="196" fill={`url(#${gradId})`} />
      <circle
        cx="200"
        cy="200"
        r="188"
        fill="none"
        stroke="#fde073"
        strokeOpacity="0.65"
        strokeWidth="6"
      />
      <circle
        cx="200"
        cy="200"
        r="142"
        fill="none"
        stroke="#ffe56e"
        strokeOpacity="0.88"
        strokeWidth="18"
        strokeDasharray="20 14"
      />
      <g className="mantra-wheel-center" fill="#bd1413" transform="translate(132, 132) scale(1.36)">
        <path d={SIDDHAM_OM_BASE_PATH} />
        <path d={SIDDHAM_OM_MARK_PATH} />
      </g>
    </svg>
  );
});

/**
 * Leaf-only live verse arc + moving golden beacon overlay for the Fullscreen Stage Wheel.
 * Only 2–4 lightweight SVG primitives — updating on verse/syllable ticks NEVER redraws
 * the 30-ring full-corpus `<canvas>` base!
 */
const StageWheelLiveOverlay: React.FC<{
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

const ClientCanvasMantraWheel: React.FC<{
  entry: DharaniEntry;
  variant: 'card' | 'stage' | 'zoom' | 'avatar';
  className: string;
  titleShort: string;
  activeVerseIdx: number | null;
  activeVerseProgress?: number;
  isChanting: boolean;
  contentSelection?: MantraContentSelection | null;
}> = React.memo(
  ({
    entry,
    variant,
    className,
    titleShort,
    activeVerseIdx,
    activeVerseProgress,
    isChanting,
    contentSelection,
  }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const isStage = variant === 'stage';
    const isZoom = variant === 'zoom';
    const isStageOrZoom = isStage || isZoom;
    const isAvatar = variant === 'avatar';

    const contentPlan = useMemo(
      () => resolveMantraContentPlan(entry, contentSelection),
      [entry, contentSelection]
    );

    const stageModel = useMemo(
      () => (isStageOrZoom ? buildFullMantraWheelModel(entry, contentSelection) : null),
      [isStageOrZoom, entry, contentSelection]
    );
    const centerBijaSiddham = useMemo(
      () => (stageModel ? stageModel.centerBijaSiddham : extractCenterBija(entry)),
      [stageModel, entry]
    );
    const coreRadius = isAvatar ? 50 : 42;
    const pixelSize = useMemo(() => {
      const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
      if (isZoom) return Math.min(1600, Math.round(840 * dpr));
      if (isStage) return Math.min(480, Math.round(300 * Math.min(1.6, dpr)));
      if (isAvatar) return Math.min(120, Math.round(56 * dpr));
      return Math.min(360, Math.round(180 * Math.min(2, dpr)));
    }, [isZoom, isStage, isAvatar]);

    const fullCacheKey = `${variant}:${entry.id}:${entry.verses.length}:${entry.bijaIast || ''}:${contentPlan.cacheKey}:${pixelSize}`;

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (canvas.width !== pixelSize || canvas.height !== pixelSize) {
        canvas.width = pixelSize;
        canvas.height = pixelSize;
      }
      const ctx = canvas.getContext('2d', { alpha: true });
      if (!ctx) return;

      const cachedHit = CANVAS_WHEEL_BITMAP_CACHE.get(fullCacheKey);
      if (cachedHit) {
        CANVAS_WHEEL_BITMAP_CACHE.delete(fullCacheKey);
        CANVAS_WHEEL_BITMAP_CACHE.set(fullCacheKey, cachedHit);
        ctx.clearRect(0, 0, pixelSize, pixelSize);
        ctx.drawImage(cachedHit, 0, 0);
        return;
      }

      const tpl = getBaseDiscTemplate(pixelSize, coreRadius);
      ctx.clearRect(0, 0, pixelSize, pixelSize);
      if (tpl) ctx.drawImage(tpl, 0, 0);
      drawWheelCenterSeed(ctx, pixelSize, centerBijaSiddham, isAvatar);

      let cancelled = false;
      let activeJob: WheelPaintJob | null = null;
      let stopObserving: (() => void) | null = null;

      const startProgressiveRingPaint = () => {
        if (cancelled) return;
        void ensureWheelFontsLoaded().then(() => {
          if (cancelled) return;
          const lateHit = CANVAS_WHEEL_BITMAP_CACHE.get(fullCacheKey);
          if (lateHit) {
            ctx.clearRect(0, 0, pixelSize, pixelSize);
            ctx.drawImage(lateHit, 0, 0);
            return;
          }

          let ringsToPaint: MantraWheelRingLayout[] | null = stageModel ? stageModel.fullRings : null;
          let isMixedRings = stageModel ? stageModel.contentPlan.isMixed : contentPlan.isMixed;
          let ringCursor = 0;
          const ringsPerStep = isZoom ? 2 : isStage ? 1 : 2;
          const job: WheelPaintJob = {
            cancelled: false,
            priority: isZoom ? 20 : isStage ? 10 : isAvatar ? 5 : 2,
            step: () => {
              if (cancelled || job.cancelled) return true;
              if (!ringsToPaint) {
                if (isAvatar) {
                  const av = buildAvatarMantraWheelModel(entry, contentSelection);
                  ringsToPaint = av.rings;
                  isMixedRings = av.isMixed;
                } else {
                  const fm = buildFullMantraWheelModel(entry, contentSelection);
                  ringsToPaint = fm.fullRings;
                  isMixedRings = fm.contentPlan.isMixed;
                }
                if (entry.verses.length > 80) return false;
              }
              const end = Math.min(ringsToPaint.length, ringCursor + ringsPerStep);
              for (let r = ringCursor; r < end; r++) {
                drawSingleRingOnCanvas(ctx, pixelSize, ringsToPaint[r], variant, isMixedRings);
              }
              ringCursor = end;
              if (ringCursor >= ringsToPaint.length) {
                drawWheelCenterSeed(ctx, pixelSize, centerBijaSiddham, isAvatar);
                if (!isZoom) {
                  storeWheelBitmapInLru(fullCacheKey, canvas);
                }
                return true;
              }
              return false;
            },
          };
          activeJob = job;
          enqueueWheelPaintJob(job);
        });
      };

      if (variant === 'card') {
        stopObserving = observeCardWheelVisibility(canvas, startProgressiveRingPaint);
      } else {
        startProgressiveRingPaint();
      }

      return () => {
        cancelled = true;
        if (activeJob) activeJob.cancelled = true;
        if (stopObserving) stopObserving();
      };
    }, [
      fullCacheKey,
      pixelSize,
      stageModel,
      entry,
      contentSelection,
      contentPlan.isMixed,
      centerBijaSiddham,
      coreRadius,
      isAvatar,
      isStage,
      isZoom,
      variant,
    ]);

    if (isStageOrZoom && stageModel) {
      return (
        <div
          className={`mantra-wheel-svg mantra-wheel-canvas-wrap is-variant-${variant} ${isChanting ? 'is-chanting-live' : ''} ${className}`.trim()}
          role="img"
          aria-label={`${titleShort}咒轮图`}
        >
          <canvas
            ref={canvasRef}
            width={pixelSize}
            height={pixelSize}
            className="mantra-wheel-canvas"
          />
          <StageWheelLiveOverlay
            model={stageModel}
            activeVerseIdx={activeVerseIdx}
            isChanting={isChanting}
            explicitProgress={activeVerseProgress}
          />
        </div>
      );
    }

    return (
      <canvas
        ref={canvasRef}
        width={pixelSize}
        height={pixelSize}
        className={`mantra-wheel-svg mantra-wheel-canvas is-variant-${variant} ${isChanting ? 'is-chanting-live' : ''} ${className}`.trim()}
        role="img"
        aria-label={`${titleShort}咒轮图`}
      />
    );
  }
);

/**
 * Authentic Circular Buddhist Dhāraṇī Cakra (佛教咒轮图) renderer.
 * - Client Browser: renders 100% full content via GPU-cached high-DPI `<canvas>` bitmaps.
 * - SSR / Node: renders full semantic vector `<svg viewBox="0 0 400 400">` with `<textPath>`.
 */
export const MantraWheelSvg: React.FC<MantraWheelSvgProps> = React.memo(
  ({
    entry,
    variant = 'card',
    className = '',
    activeVerseIdx = null,
    activeVerseProgress,
    isChanting = false,
    contentSelection = null,
  }) => {
    const titleShort = useMemo(
      () => extractReaderDisplayTitle(entry.titleZh).shortTitle,
      [entry.titleZh]
    );

    if (variant === 'mini-avatar') {
      return (
        <MiniAvatarWheelVector
          className={className}
          titleShort={titleShort}
          isChanting={isChanting}
        />
      );
    }

    if (typeof document !== 'undefined') {
      return (
        <ClientCanvasMantraWheel
          entry={entry}
          variant={variant}
          className={className}
          titleShort={titleShort}
          activeVerseIdx={activeVerseIdx}
          activeVerseProgress={activeVerseProgress}
          isChanting={isChanting}
          contentSelection={contentSelection}
        />
      );
    }

    return (
      <SsrMantraWheelSvg
        entry={entry}
        variant={variant}
        className={className}
        titleShort={titleShort}
        activeVerseIdx={activeVerseIdx}
        activeVerseProgress={activeVerseProgress ?? 0}
        isChanting={isChanting}
        contentSelection={contentSelection}
      />
    );
  }
);

const SsrMantraWheelSvg: React.FC<{
  entry: DharaniEntry;
  variant: 'card' | 'stage' | 'zoom' | 'avatar';
  className: string;
  titleShort: string;
  activeVerseIdx: number | null;
  activeVerseProgress: number;
  isChanting: boolean;
  contentSelection?: MantraContentSelection | null;
}> = ({
  entry,
  variant,
  className,
  titleShort,
  activeVerseIdx,
  activeVerseProgress,
  isChanting,
  contentSelection,
}) => {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');

  const isStageOrZoom = variant === 'stage' || variant === 'zoom';
  const isAvatar = variant === 'avatar';

  const fullModel = !isAvatar ? buildFullMantraWheelModel(entry, contentSelection) : null;
  const avatarModel = isAvatar ? buildAvatarMantraWheelModel(entry, contentSelection) : null;

  const gradId = `mw-bg-${uid}`;
  const glowId = `mw-core-${uid}`;
  const hlGlowId = `mw-hlglow-${uid}`;

  const ringsToRender = isAvatar ? avatarModel!.rings : fullModel!.fullRings;
  const centerBijaSiddham = isAvatar ? avatarModel!.centerBijaSiddham : fullModel!.centerBijaSiddham;

  const activeSpans =
    isStageOrZoom && fullModel && activeVerseIdx !== null && activeVerseIdx >= 0
      ? fullModel.verseSpanMap.get(activeVerseIdx) || []
      : [];

  const activeSpanByRing =
    activeSpans.length > 0
      ? new Map<number, WheelVerseSpan>(activeSpans.map((sp) => [sp.ringIdx, sp]))
      : null;

  let liveBeacon: { x: number; y: number; radius: number } | null = null;
  if (isStageOrZoom && fullModel && activeSpans.length > 0 && isChanting) {
    const totalSpanFrac = activeSpans.reduce(
      (acc, s) => acc + Math.max(0.008, s.endFrac - s.startFrac),
      0
    );
    const target = Math.min(1, Math.max(0, activeVerseProgress)) * totalSpanFrac;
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
    const ring = fullModel.fullRings[chosen.ringIdx];
    if (ring) {
      const pt = polarToCartesian400(ring.radius, localFrac);
      liveBeacon = { x: pt.x, y: pt.y, radius: Math.max(3.2, ring.fontSize * 0.62) };
    }
  }

  const coreRadius = isAvatar ? 50 : 42;

  return (
    <svg
      className={`mantra-wheel-svg is-variant-${variant} ${isChanting ? 'is-chanting-live' : ''} ${className}`.trim()}
      viewBox="0 0 400 400"
      role="img"
      aria-label={`${titleShort}咒轮图`}
      focusable="false"
    >
      <defs>
        <radialGradient id={gradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fffaf5" />
          <stop offset="12%" stopColor="#fde6d6" />
          <stop offset="21%" stopColor="#ee936e" />
          <stop offset="28%" stopColor="#d42b1d" />
          <stop offset="72%" stopColor="#c41915" />
          <stop offset="100%" stopColor="#9f1110" />
        </radialGradient>

        <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
          <stop offset="60%" stopColor="#ffe7d4" stopOpacity="0.58" />
          <stop offset="100%" stopColor="#d42b1d" stopOpacity="0" />
        </radialGradient>

        {isStageOrZoom && (
          <filter id={hlGlowId} x="-35%" y="-35%" width="170%" height="170%">
            <feGaussianBlur stdDeviation="2.6" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        )}

        {ringsToRender.map((ring) => (
          <path
            key={`p-${ring.index}`}
            id={`mw-p-${uid}-${ring.index}`}
            d={buildTopStartClockwiseCirclePath(ring.radius)}
          />
        ))}
      </defs>

      <circle cx="200" cy="200" r="196" fill={`url(#${gradId})`} />
      <circle
        cx="200"
        cy="200"
        r="193.5"
        fill="none"
        stroke="#fde073"
        strokeOpacity={0.4}
        strokeWidth={1.6}
      />
      <circle cx="200" cy="200" r={coreRadius} fill={`url(#${glowId})`} />
      <circle
        cx="200"
        cy="200"
        r={coreRadius + 2}
        fill="none"
        stroke="#ffe17d"
        strokeOpacity="0.4"
        strokeWidth="1.2"
      />

      {isStageOrZoom && fullModel && activeSpans.length > 0 && (
        <g className="mantra-wheel-active-arcs" filter={`url(#${hlGlowId})`}>
          {activeSpans.map((sp, idx) => {
            const ring = fullModel.fullRings[sp.ringIdx];
            if (!ring) return null;
            const arcD = buildClockwiseArcPath400(ring.radius, sp.startFrac, sp.endFrac);
            return (
              <path
                key={`hl-arc-${sp.ringIdx}-${idx}`}
                d={arcD}
                fill="none"
                stroke={isChanting ? '#fff9d2' : '#ffe680'}
                strokeOpacity={isChanting ? 0.88 : 0.62}
                strokeWidth={Math.max(5.5, ring.fontSize * 1.48)}
                strokeLinecap="round"
                className="mw-active-arc-path"
              />
            );
          })}
        </g>
      )}

      <g className="mantra-wheel-rings" fill="#ffe56e">
        {ringsToRender.map((ring) => {
          const activeSp = activeSpanByRing?.get(ring.index);
          const pathHref = `#mw-p-${uid}-${ring.index}`;
          const ringFillOpacity = ring.index % 2 === 0 ? 0.98 : 0.91;

          return (
            <text
              key={`t-${ring.index}`}
              className={ring.scriptClass}
              fontSize={ring.fontSize}
              fontWeight={ring.fontSize >= 10 ? 600 : 500}
              letterSpacing={ring.letterSpacing}
              fillOpacity={ringFillOpacity}
              dominantBaseline="central"
            >
              <textPath href={pathHref} startOffset="0%" textAnchor="start">
                {activeSp ? (
                  <>
                    {activeSp.charStart > 0 && ring.text.slice(0, activeSp.charStart)}
                    <tspan
                      className="mw-active-verse-tspan"
                      fill="#7a0909"
                      fontWeight="800"
                      fillOpacity="1"
                    >
                      {ring.text.slice(activeSp.charStart, activeSp.charEnd)}
                    </tspan>
                    {activeSp.charEnd < ring.text.length && ring.text.slice(activeSp.charEnd)}
                  </>
                ) : (
                  ring.text
                )}
              </textPath>
            </text>
          );
        })}
      </g>

      {liveBeacon && isChanting && (
        <g className="mantra-wheel-live-beacon" pointerEvents="none">
          <circle
            cx={liveBeacon.x}
            cy={liveBeacon.y}
            r={liveBeacon.radius * 1.9}
            fill="#fff7c2"
            fillOpacity="0.45"
          />
          <circle
            cx={liveBeacon.x}
            cy={liveBeacon.y}
            r={liveBeacon.radius * 0.85}
            fill="#ffffff"
            stroke="#d92b1d"
            strokeWidth="1.2"
          />
        </g>
      )}

      <g className="mantra-wheel-center" fill="#bd1413">
        {centerBijaSiddham ? (
          <text
            x="200"
            y="212"
            textAnchor="middle"
            className="mw-center-bija"
            fontSize={isAvatar ? '58' : '48'}
          >
            {centerBijaSiddham}
          </text>
        ) : (
          <g
            transform={
              isAvatar
                ? 'translate(152, 152) scale(0.96)'
                : 'translate(160, 160) scale(0.8)'
            }
          >
            <path d={SIDDHAM_OM_BASE_PATH} />
            <path d={SIDDHAM_OM_MARK_PATH} />
          </g>
        )}
      </g>
    </svg>
  );
};

export interface TheaterCornerMantraWheelButtonProps {
  entry: DharaniEntry;
  isPlaying: boolean;
  rate: number;
  isModalOpen: boolean;
  contentSelection?: MantraContentSelection | null;
  onOpen: () => void;
}

/**
 * Bottom-Right Rotating Mantra Wheel & Conical Pagoda Launcher (replaces the music turntable disc):
 * - Spins smoothly clockwise on the GPU Compositor thread via Web Animations API synced to `rate`.
 * - Displays the live vermilion-gold Mantra Wheel with a crisp zoom badge cue;
 *   clicking immediately opens the enlarged Mantra Wheel / Full-Content 3D Conical Pagoda modal.
 */
export const TheaterCornerMantraWheelButton: React.FC<TheaterCornerMantraWheelButtonProps> =
  React.memo(({ entry, isPlaying, rate, isModalOpen, contentSelection = null, onOpen }) => {
    const rotorRef = useRef<HTMLSpanElement | null>(null);
    const animRef = useRef<Animation | null>(null);

    useEffect(() => {
      const el = rotorRef.current;
      if (!el || typeof el.animate !== 'function') return;

      const anim = el.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
        { duration: 28000, iterations: Infinity, easing: 'linear' }
      );
      anim.playbackRate = Math.max(0.25, rate);
      animRef.current = anim;

      const onVisibility = () => {
        if (document.hidden) anim.pause();
        else anim.play();
      };
      if (document.hidden) anim.pause();
      document.addEventListener('visibilitychange', onVisibility);

      return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        anim.cancel();
        animRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      if (animRef.current) {
        animRef.current.playbackRate = Math.max(0.25, rate);
      }
    }, [rate]);

    return (
      <button
        id="theater-action-mantra-wheel"
        type="button"
        className={`theater-corner-wheel-btn ${isPlaying ? 'is-chanting' : ''} ${isModalOpen ? 'is-open' : ''}`}
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onOpen();
        }}
        title="点击放大全本咒轮 · 切换3D圆锥塔 · 切换字形与导出GIF"
        aria-label="放大查看全本咒轮与3D圆锥塔"
      >
        <span className="theater-corner-wheel-frame">
          <span ref={rotorRef} className="theater-corner-wheel-rotor">
            <MantraWheelSvg
              entry={entry}
              variant="avatar"
              isChanting={isPlaying}
              contentSelection={contentSelection}
            />
          </span>
          <span className="theater-corner-wheel-zoom-badge" aria-hidden="true">
            <ZoomIn size={10} />
          </span>
        </span>
        <span className="theater-action-label theater-corner-wheel-label">咒轮·塔</span>
      </button>
    );
  });

export interface TheaterStageMantraWheelProps {
  entry: DharaniEntry;
  activeVerseIdx: number;
  isPlaying: boolean;
  rate: number;
  contentSelection?: MantraContentSelection | null;
}

/**
 * Full-Size Rotating Mantra Wheel Panel (kept exported for tests and standalone views):
 * Clickable to open the enlarged Mantra Wheel & Full-Content 3D Conical Pagoda modal.
 */
export const TheaterStageMantraWheel: React.FC<TheaterStageMantraWheelProps> = React.memo(
  ({ entry, activeVerseIdx, isPlaying, rate, contentSelection: initialSelection = null }) => {
    const rotorRef = useRef<HTMLDivElement | null>(null);
    const animRef = useRef<Animation | null>(null);
    const [zoomOpen, setZoomOpen] = useState(false);
    const [contentSelection, setContentSelection] = useState<MantraContentSelection | null>(
      initialSelection
    );

    useEffect(() => {
      setContentSelection(initialSelection);
    }, [entry.id, initialSelection]);

    useEffect(() => {
      const el = rotorRef.current;
      if (!el || typeof el.animate !== 'function') return;

      const anim = el.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
        { duration: 40000, iterations: Infinity, easing: 'linear' }
      );
      anim.playbackRate = Math.max(0.25, rate);
      animRef.current = anim;

      const onVisibility = () => {
        if (document.hidden) anim.pause();
        else anim.play();
      };
      if (document.hidden) anim.pause();
      document.addEventListener('visibilitychange', onVisibility);

      return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        anim.cancel();
        animRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      if (animRef.current) {
        animRef.current.playbackRate = Math.max(0.25, rate);
      }
    }, [rate]);

    const openZoom = useCallback((ev?: React.MouseEvent | React.KeyboardEvent) => {
      ev?.stopPropagation();
      setZoomOpen(true);
    }, []);

    const closeZoom = useCallback(() => {
      setZoomOpen(false);
    }, []);

    const model = useMemo(
      () => buildFullMantraWheelModel(entry, contentSelection),
      [entry, contentSelection]
    );
    const totalVerses = Math.max(1, entry.verses.length);
    const rateLabel = `${Number.isInteger(rate) ? rate.toFixed(1) : Number(rate).toFixed(2).replace(/0$/, '')}x`;

    return (
      <div
        id="theater-stage-mantra-wheel"
        className={`theater-stage-wheel-panel ${isPlaying ? 'is-chanting' : ''}`}
        aria-label="实时高亮顺时针旋转全本咒轮"
      >
        <div
          className="theater-stage-wheel-frame is-zoomable"
          role="button"
          tabIndex={0}
          title="点击放大查看全本咒轮"
          aria-label="点击放大查看全本咒轮"
          onClick={openZoom}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              openZoom(ev);
            }
          }}
        >
          <div ref={rotorRef} className="theater-stage-wheel-rotor">
            <MantraWheelSvg
              entry={entry}
              variant="stage"
              activeVerseIdx={activeVerseIdx}
              isChanting={isPlaying}
              contentSelection={contentSelection}
            />
          </div>
          <span className="tsw-zoom-hover-pill" aria-hidden="true">
            <ZoomIn size={13} />
            <span>点击放大细读</span>
          </span>
        </div>
        <div
          className="theater-stage-wheel-caption is-zoomable"
          role="button"
          tabIndex={0}
          onClick={openZoom}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              openZoom(ev);
            }
          }}
        >
          <span className="tsw-dot" aria-hidden="true" />
          <span>全本咒轮 · {model.fullRings.length} 环</span>
          {entry.verses.length > 0 && (
            <span>
              第 {Math.min(totalVerses, activeVerseIdx + 1)}/{totalVerses} 句
            </span>
          )}
          <span className="tsw-rate">{rateLabel} 顺旋</span>
          <span className="tsw-zoom-cue">
            <ZoomIn size={11} />
            放大
          </span>
        </div>
        {zoomOpen && (
          <Suspense fallback={null}>
            <LazyMantraWheelZoomModal
              entry={entry}
              activeVerseIdx={activeVerseIdx}
              isPlaying={isPlaying}
              rate={rate}
              contentSelection={contentSelection}
              onContentSelectionChange={setContentSelection}
              onClose={closeZoom}
            />
          </Suspense>
        )}
      </div>
    );
  }
);
