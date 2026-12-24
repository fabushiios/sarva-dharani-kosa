/**
 * src/core/chanting/chantingConveyorModel.ts
 *
 * Pure deterministic state & slot-layout engine for the 2-Line Cyclic Conveyor-Belt
 * Chanting Stage ("流水线双行循环念诵"):
 *
 * 1. Two stationary reading rows (Row 0 = top, Row 1 = bottom) hold consecutive
 *    segments `S_k` and `S_{k+1}` without page-flipping or wheel-rolling.
 * 2. As each syllable/character on the active row finishes being chanted:
 *    - It departs upward with a lift animation into a compact 1-line "已念" strip
 *      directly above the 2-line focal card.
 *    - Its vacated slot on the active row is immediately refilled in-place with the
 *      corresponding upcoming unshown unit from `S_{k+2}` (sliding in from the open
 *      blank space beside the row like a conveyor belt).
 * 3. When the active row finishes `S_k`, focus shifts seamlessly to the other row
 *    (`S_{k+1}`), while the just-finished row completes loading any remaining tail
 *    units of `S_{k+2}` from the right blank margin.
 * 4. When the user finishes both rows (`S_k` + `S_{k+1}`), Row 0 already holds the
 *    complete `S_{k+2}` at the exact original position — enabling an endless,
 *    zero-jump 2-line reading loop across the entire mantra or sutra.
 */

import type {
  ChantingLineTarget,
  ChantingSyllableTarget,
} from './chantingAlignmentEngine';
import type { TheaterScriptLayerId } from '../theater/theaterInterlinear';

export interface ChantingConveyorAnchor {
  /** Which visual row (0 = top, 1 = bottom) holds the currently active segment */
  activeRowIndex: 0 | 1;
  /** Segment key of the currently active segment (distance 0) */
  activeSegKey: string;
  /** Segment key currently sitting in the waiting row (distance +1) */
  waitingSegKey: string | null;
  /** Segment key currently feeding into the active row as refill (distance +2) */
  refillSegKey: string | null;
  /** Row index that just finished chanting on the most recent 1-line handoff */
  justCompletedRowIndex: 0 | 1 | null;
  /** Segment key now waiting in `justCompletedRowIndex` if it matched the prior refill */
  justCompletedSegKey: string | null;
  /** How many leading units of `justCompletedSegKey` were already visible before handoff */
  justCompletedPriorRefillCount: number;
  /** Monotonic handoff counter */
  handoffTick: number;
}

export interface ResolveConveyorAnchorParams {
  activeSegKey: string;
  waitingSegKey: string | null;
  refillSegKey: string | null;
  /** Number of already-chanted units on the previous active line right before transition */
  prevActivePastCount: number;
}

/**
 * Pure transition function maintaining double-buffered row parity across 1-line advances,
 * 2-line lookahead jumps, and arbitrary manual seeks.
 */
export function resolveNextConveyorAnchor(
  prev: ChantingConveyorAnchor | null,
  params: ResolveConveyorAnchorParams
): ChantingConveyorAnchor {
  const { activeSegKey, waitingSegKey, refillSegKey, prevActivePastCount } = params;

  if (!prev) {
    return {
      activeRowIndex: 0,
      activeSegKey,
      waitingSegKey,
      refillSegKey,
      justCompletedRowIndex: null,
      justCompletedSegKey: null,
      justCompletedPriorRefillCount: 0,
      handoffTick: 0,
    };
  }

  // Same active segment: keep row parity stable while updating lookahead keys if needed
  if (prev.activeSegKey === activeSegKey) {
    if (prev.waitingSegKey === waitingSegKey && prev.refillSegKey === refillSegKey) {
      return prev;
    }
    return {
      ...prev,
      waitingSegKey,
      refillSegKey,
    };
  }

  // Normal sequential 1-line advance: the old waiting row becomes active cleanly!
  if (prev.waitingSegKey !== null && prev.waitingSegKey === activeSegKey) {
    const nextActiveRow: 0 | 1 = prev.activeRowIndex === 0 ? 1 : 0;
    const refillMatchedWaiting =
      prev.refillSegKey !== null &&
      waitingSegKey !== null &&
      prev.refillSegKey === waitingSegKey;

    return {
      activeRowIndex: nextActiveRow,
      activeSegKey,
      waitingSegKey,
      refillSegKey,
      justCompletedRowIndex: prev.activeRowIndex,
      justCompletedSegKey: refillMatchedWaiting ? waitingSegKey : null,
      justCompletedPriorRefillCount: refillMatchedWaiting
        ? Math.max(0, prevActivePastCount)
        : 0,
      handoffTick: prev.handoffTick + 1,
    };
  }

  // 2-line fast lookahead jump: landed directly on the segment already refilling in activeRowIndex
  if (prev.refillSegKey !== null && prev.refillSegKey === activeSegKey) {
    return {
      activeRowIndex: prev.activeRowIndex,
      activeSegKey,
      waitingSegKey,
      refillSegKey,
      justCompletedRowIndex: null,
      justCompletedSegKey: null,
      justCompletedPriorRefillCount: 0,
      handoffTick: prev.handoffTick + 1,
    };
  }

  // Manual seek or jump to a distant verse: anchor freshly at Row 0
  return {
    activeRowIndex: 0,
    activeSegKey,
    waitingSegKey,
    refillSegKey,
    justCompletedRowIndex: null,
    justCompletedSegKey: null,
    justCompletedPriorRefillCount: 0,
    handoffTick: prev.handoffTick + 1,
  };
}

/**
 * Computes the exact count of ALREADY-CHANTED (past) units and the 0-based active ordinal
 * on the active chanting line.
 *
 * Matches `buildProgressFromCount` & `TheaterLiveFocalVerse`:
 * - completedCount = 0 -> pastCount = 0, currentOrdinal = null (all pending)
 * - completedCount = 1 -> pastCount = 0, currentOrdinal = 0 (unit 0 is actively being chanted)
 * - completedCount = 2 -> pastCount = 1, currentOrdinal = 1 (unit 0 is done -> floats up & refills!)
 * - lineCompleteFlash = true -> pastCount = totalUnits, currentOrdinal = null (all units done)
 */
export function computeActiveChantIndices(params: {
  totalUnits: number;
  completedCount: number;
  lineCompleteFlash: boolean;
}): { pastCount: number; currentOrdinal: number | null } {
  const total = Math.max(0, Math.floor(params.totalUnits));
  if (total === 0) {
    return { pastCount: 0, currentOrdinal: null };
  }
  if (params.lineCompleteFlash) {
    return { pastCount: total, currentOrdinal: null };
  }
  const completed = Math.max(0, Math.min(total, Math.floor(params.completedCount)));
  if (completed === 0) {
    return { pastCount: 0, currentOrdinal: null };
  }
  return {
    pastCount: Math.max(0, completed - 1),
    currentOrdinal: completed - 1,
  };
}

export type ConveyorSlotKind =
  | 'incoming-refill'
  | 'vacated'
  | 'current'
  | 'pending'
  | 'waiting';

export type ConveyorEntryDirection = 'none' | 'left' | 'right';

export interface ConveyorRowSlot {
  /** Stable React key preserving identity across refill -> waiting -> active transitions */
  slotKey: string;
  /** 0-based visual position within this row */
  slotIndex: number;
  kind: ConveyorSlotKind;
  /** Unit rendered inside this slot (null only for `'vacated'` when no refill unit exists) */
  unit: ChantingSyllableTarget | null;
  /** Segment key that owns `unit` */
  sourceSegmentKey: string;
  /** Original unit that just departed upward from this slot (for upward lift ghost animation) */
  departedUnit: ChantingSyllableTarget | null;
  /** Direction the newly arrived unit glides in from the blank side beside the row */
  entryDirection: ConveyorEntryDirection;
  /** Optional stagger delay (ms) for tail units gliding in from the right margin */
  entryDelayMs: number;
}

export interface ConveyorRowModel {
  role: 'active' | 'waiting';
  segmentKey: string;
  slots: ConveyorRowSlot[];
  /**
   * 0-based slot index immediately before which the conveyor reading-head seam divider
   * should be placed (null when no incoming refill sits beside remaining active units).
   */
  seamBeforeSlotIndex: number | null;
  /** Number of slots currently occupied by incoming next-round refill units */
  refilledCount: number;
}

/**
 * Builds the exact ordered visual slots for either the ACTIVE or WAITING row of the
 * 2-line cyclic conveyor stage.
 */
export function buildConveyorRowModel(params: {
  role: 'active' | 'waiting';
  primaryTarget: ChantingLineTarget;
  refillTarget?: ChantingLineTarget | null;
  completedCount?: number;
  lineCompleteFlash?: boolean;
  /** On a waiting row that just finished chanting, leading units already visible stay steady */
  priorRefilledCount?: number;
}): ConveyorRowModel {
  const {
    role,
    primaryTarget,
    refillTarget = null,
    completedCount = 0,
    lineCompleteFlash = false,
    priorRefilledCount = 0,
  } = params;

  if (role === 'waiting') {
    const safePrior = Math.max(0, Math.floor(priorRefilledCount));
    const slots: ConveyorRowSlot[] = primaryTarget.units.map((unit, idx) => {
      const isNewlyArrivedTail = safePrior > 0 && idx >= safePrior;
      return {
        slotKey: `${primaryTarget.segmentKey}#u${idx}`,
        slotIndex: idx,
        kind: 'waiting',
        unit,
        sourceSegmentKey: primaryTarget.segmentKey,
        departedUnit: null,
        entryDirection: isNewlyArrivedTail ? 'right' : 'none',
        entryDelayMs: isNewlyArrivedTail ? Math.min(260, (idx - safePrior) * 42) : 0,
      };
    });
    return {
      role: 'waiting',
      segmentKey: primaryTarget.segmentKey,
      slots,
      seamBeforeSlotIndex: null,
      refilledCount: 0,
    };
  }

  const total = primaryTarget.units.length;
  const { pastCount, currentOrdinal } = computeActiveChantIndices({
    totalUnits: total,
    completedCount,
    lineCompleteFlash,
  });

  const slots: ConveyorRowSlot[] = [];
  let refilledCount = 0;

  for (let i = 0; i < total; i++) {
    const origUnit = primaryTarget.units[i];
    if (i < pastCount) {
      const refillUnit =
        refillTarget && i < refillTarget.units.length ? refillTarget.units[i] : null;
      if (refillUnit && refillTarget) {
        refilledCount += 1;
        slots.push({
          slotKey: `${refillTarget.segmentKey}#u${i}`,
          slotIndex: i,
          kind: 'incoming-refill',
          unit: refillUnit,
          sourceSegmentKey: refillTarget.segmentKey,
          departedUnit: origUnit,
          entryDirection: 'left',
          entryDelayMs: 0,
        });
      } else {
        slots.push({
          slotKey: `${primaryTarget.segmentKey}#vac${i}`,
          slotIndex: i,
          kind: 'vacated',
          unit: null,
          sourceSegmentKey: primaryTarget.segmentKey,
          departedUnit: origUnit,
          entryDirection: 'none',
          entryDelayMs: 0,
        });
      }
    } else if (currentOrdinal !== null && i === currentOrdinal) {
      slots.push({
        slotKey: `${primaryTarget.segmentKey}#u${i}`,
        slotIndex: i,
        kind: 'current',
        unit: origUnit,
        sourceSegmentKey: primaryTarget.segmentKey,
        departedUnit: null,
        entryDirection: 'none',
        entryDelayMs: 0,
      });
    } else {
      slots.push({
        slotKey: `${primaryTarget.segmentKey}#u${i}`,
        slotIndex: i,
        kind: 'pending',
        unit: origUnit,
        sourceSegmentKey: primaryTarget.segmentKey,
        departedUnit: null,
        entryDirection: 'none',
        entryDelayMs: 0,
      });
    }
  }

  const seamBeforeSlotIndex =
    pastCount > 0 && pastCount < total && refilledCount > 0 ? pastCount : null;

  return {
    role: 'active',
    segmentKey: primaryTarget.segmentKey,
    slots,
    seamBeforeSlotIndex,
    refilledCount,
  };
}

export interface ChantedHistoryItem {
  /** Stable React key so only newly chanted items trigger upward landing animation */
  historyKey: string;
  segmentKey: string;
  verseIdx: number;
  segmentIdx: number;
  unit: ChantingSyllableTarget;
  /** True when this unit starts a new line compared to the previous history item */
  isNewLineBreak: boolean;
}

/**
 * Builds the compact chronological list of recently chanted units displayed in the
 * single slim "已念" strip directly above the 2-line chanting focal area.
 */
export function buildChantedHistoryStrip(params: {
  prevTarget: ChantingLineTarget | null;
  activeTarget: ChantingLineTarget | null;
  completedCount: number;
  lineCompleteFlash: boolean;
  maxItems?: number;
}): ChantedHistoryItem[] {
  const {
    prevTarget,
    activeTarget,
    completedCount,
    lineCompleteFlash,
    maxItems = 14,
  } = params;

  const collected: ChantedHistoryItem[] = [];

  if (prevTarget && prevTarget.units.length > 0) {
    for (let i = 0; i < prevTarget.units.length; i++) {
      collected.push({
        historyKey: `${prevTarget.segmentKey}#h${i}`,
        segmentKey: prevTarget.segmentKey,
        verseIdx: prevTarget.verseIdx,
        segmentIdx: prevTarget.segmentIdx,
        unit: prevTarget.units[i],
        isNewLineBreak: false,
      });
    }
  }

  if (activeTarget && activeTarget.units.length > 0) {
    const { pastCount } = computeActiveChantIndices({
      totalUnits: activeTarget.units.length,
      completedCount,
      lineCompleteFlash,
    });
    for (let i = 0; i < pastCount; i++) {
      collected.push({
        historyKey: `${activeTarget.segmentKey}#h${i}`,
        segmentKey: activeTarget.segmentKey,
        verseIdx: activeTarget.verseIdx,
        segmentIdx: activeTarget.segmentIdx,
        unit: activeTarget.units[i],
        isNewLineBreak: i === 0 && collected.length > 0,
      });
    }
  }

  if (collected.length <= maxItems) {
    return collected;
  }

  const sliced = collected.slice(collected.length - maxItems);
  // First visible item never needs a leading line separator dot
  if (sliced.length > 0 && sliced[0].isNewLineBreak) {
    sliced[0] = { ...sliced[0], isNewLineBreak: false };
  }
  return sliced;
}

/**
 * Picks the single best readable layer to display inside the compact stacked-mobile
 * top "已念" strip so the history row always stays strictly ONE compact line.
 */
export function pickPrimaryHistoryLayer(
  activeLayers: readonly TheaterScriptLayerId[],
  sampleTarget: ChantingLineTarget | null
): TheaterScriptLayerId {
  const preference: readonly TheaterScriptLayerId[] = [
    'phonetic',
    'classical',
    'siddham',
    'iast',
    'devanagari',
    'meaning',
  ];

  const hasTextFor = (layer: TheaterScriptLayerId): boolean => {
    if (!sampleTarget || sampleTarget.units.length === 0) return true;
    return sampleTarget.units.some((u) => (u.displayByLayer[layer] || '').trim().length > 0);
  };

  for (const cand of preference) {
    if (activeLayers.includes(cand) && hasTextFor(cand)) {
      return cand;
    }
  }
  for (const cand of preference) {
    if (hasTextFor(cand)) {
      return cand;
    }
  }
  return activeLayers[0] ?? 'phonetic';
}
