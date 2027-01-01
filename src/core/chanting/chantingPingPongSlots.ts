/**
 * src/core/chanting/chantingPingPongSlots.ts
 *
 * Pure deterministic state & slot mapping for the 2-slot alternating ping-pong
 * chanting buffer ("双行交替预载"):
 *
 * - Even active line index `i` (0, 2, 4, ...):
 *   - Row 0 (top slot)    -> line `i`     (ACTIVE)
 *   - Row 1 (bottom slot) -> line `i + 1` (NEXT / PRELOADED, if < N)
 *
 * - Odd active line index `i` (1, 3, 5, ...):
 *   - Row 0 (top slot)    -> line `i + 1` (NEXT / PRELOADED, immediately replaces finished `i - 1`)
 *   - Row 1 (bottom slot) -> line `i`     (ACTIVE, stays rock-solid with zero jump or wait)
 *
 * When the user finishes Row 1 (line `i`), Row 0 already displays line `i + 1`
 * ready to recite immediately while Row 1 swaps in-place to line `i + 2`.
 */

export interface ChantingPingPongAnchor {
  /** Which visual slot (0 = top, 1 = bottom) holds the currently active line */
  activeSlot: 0 | 1;
  /** Segment key of the currently active line */
  activeSegKey: string;
  /** Segment key currently preloaded in the opposite (waiting) slot */
  nextSegKey: string | null;
  /** Monotonic swap counter for Row 0 (increments only when Row 0 content is replaced) */
  row0SwapTick: number;
  /** Monotonic swap counter for Row 1 (increments only when Row 1 content is replaced) */
  row1SwapTick: number;
  /** Which slot(s) actually changed content on the latest transition */
  lastSwappedSlot?: 0 | 1 | 'both' | null;
}

export interface ResolvePingPongAnchorParams {
  activeSegKey: string;
  nextSegKey: string | null;
  /** Optional remembered slot (0 or 1) so jumping back to a previously visited line restores its exact original row */
  preferredSlot?: 0 | 1 | null;
}

/**
 * Transitions the ping-pong anchor when chanting starts, advances line-by-line,
 * steps backward by 1 line (preserving each line's original slot!), or jumps to a
 * non-adjacent line via manual seek.
 */
export function resolveNextPingPongAnchor(
  prev: ChantingPingPongAnchor | null,
  params: ResolvePingPongAnchorParams
): ChantingPingPongAnchor {
  const { activeSegKey, nextSegKey, preferredSlot = null } = params;

  if (!prev) {
    return {
      activeSlot: preferredSlot ?? 0,
      activeSegKey,
      nextSegKey,
      row0SwapTick: 0,
      row1SwapTick: 0,
      lastSwappedSlot: null,
    };
  }

  const prevRow0 = prev.activeSlot === 0 ? prev.activeSegKey : prev.nextSegKey;
  const prevRow1 = prev.activeSlot === 1 ? prev.activeSegKey : prev.nextSegKey;

  // Same active segment: keep slot parity & swap ticks untouched unless canonical preferredSlot corrects drift.
  if (prev.activeSegKey === activeSegKey) {
    const resolvedSlot: 0 | 1 = preferredSlot ?? prev.activeSlot;
    if (resolvedSlot === prev.activeSlot && prev.nextSegKey === nextSegKey) {
      return prev;
    }
    const nextRow0 = resolvedSlot === 0 ? activeSegKey : nextSegKey;
    const nextRow1 = resolvedSlot === 1 ? activeSegKey : nextSegKey;
    const r0Changed = prevRow0 !== nextRow0;
    const r1Changed = prevRow1 !== nextRow1;
    return {
      activeSlot: resolvedSlot,
      activeSegKey,
      nextSegKey,
      row0SwapTick:
        r0Changed && resolvedSlot !== prev.activeSlot ? prev.row0SwapTick + 1 : prev.row0SwapTick,
      row1SwapTick:
        r1Changed && resolvedSlot !== prev.activeSlot ? prev.row1SwapTick + 1 : prev.row1SwapTick,
      lastSwappedSlot:
        resolvedSlot !== prev.activeSlot
          ? r0Changed && r1Changed
            ? 'both'
            : r0Changed
              ? 0
              : r1Changed
                ? 1
                : null
          : prev.lastSwappedSlot,
    };
  }

  // Sequential forward advance: user finished the active line and moved to the preloaded next line.
  if (prev.nextSegKey !== null && prev.nextSegKey === activeSegKey) {
    const nextActiveSlot: 0 | 1 = preferredSlot ?? (prev.activeSlot === 0 ? 1 : 0);
    if (nextActiveSlot !== prev.activeSlot) {
      return {
        activeSlot: nextActiveSlot,
        activeSegKey,
        nextSegKey,
        // Only the JUST-FINISHED slot swaps to the new upcoming line; the newly active slot stays rock-solid.
        row0SwapTick: prev.activeSlot === 0 ? prev.row0SwapTick + 1 : prev.row0SwapTick,
        row1SwapTick: prev.activeSlot === 1 ? prev.row1SwapTick + 1 : prev.row1SwapTick,
        lastSwappedSlot: prev.activeSlot,
      };
    }
  }

  // Sequential backward step: user stepped back 1 line so the previously active line becomes `nextSegKey`.
  // Keep the previously active line rock-solid in its existing slot and restore the previous line in the opposite slot!
  if (nextSegKey !== null && nextSegKey === prev.activeSegKey) {
    const nextActiveSlot: 0 | 1 = preferredSlot ?? (prev.activeSlot === 0 ? 1 : 0);
    if (nextActiveSlot !== prev.activeSlot) {
      return {
        activeSlot: nextActiveSlot,
        activeSegKey,
        nextSegKey,
        row0SwapTick: nextActiveSlot === 0 ? prev.row0SwapTick + 1 : prev.row0SwapTick,
        row1SwapTick: nextActiveSlot === 1 ? prev.row1SwapTick + 1 : prev.row1SwapTick,
        lastSwappedSlot: nextActiveSlot,
      };
    }
  }

  // Non-sequential manual seek / jump (or parity self-heal): honor canonical preferredSlot if provided, else Row 0.
  const targetSlot: 0 | 1 = preferredSlot ?? 0;
  const nextRow0 = targetSlot === 0 ? activeSegKey : nextSegKey;
  const nextRow1 = targetSlot === 1 ? activeSegKey : nextSegKey;
  const r0Changed = prevRow0 !== nextRow0;
  const r1Changed = prevRow1 !== nextRow1;

  return {
    activeSlot: targetSlot,
    activeSegKey,
    nextSegKey,
    row0SwapTick: r0Changed ? prev.row0SwapTick + 1 : prev.row0SwapTick,
    row1SwapTick: r1Changed ? prev.row1SwapTick + 1 : prev.row1SwapTick,
    lastSwappedSlot: r0Changed && r1Changed ? 'both' : r0Changed ? 0 : r1Changed ? 1 : null,
  };
}

export interface ChantingPingPongRowSlot<T> {
  slotIndex: 0 | 1;
  item: T | null;
  role: 'active' | 'waiting' | 'empty';
  swapTick: number;
  /** True only when this slot is the waiting/preloaded slot that was just replaced */
  justSwapped: boolean;
}

/**
 * Pure slot mapping from `(activeItem, nextItem, anchor)` to `[row0, row1]`.
 */
export function resolvePingPongRows<T>(params: {
  activeItem: T | null;
  nextItem: T | null;
  activeSlot: 0 | 1;
  row0SwapTick: number;
  row1SwapTick: number;
  lastSwappedSlot?: 0 | 1 | 'both' | null;
}): [ChantingPingPongRowSlot<T>, ChantingPingPongRowSlot<T>] {
  const { activeItem, nextItem, activeSlot, row0SwapTick, row1SwapTick, lastSwappedSlot } = params;

  const row0Item = activeSlot === 0 ? activeItem : nextItem;
  const row1Item = activeSlot === 0 ? nextItem : activeItem;

  const row0Role: 'active' | 'waiting' | 'empty' = !row0Item
    ? 'empty'
    : activeSlot === 0
      ? 'active'
      : 'waiting';
  const row1Role: 'active' | 'waiting' | 'empty' = !row1Item
    ? 'empty'
    : activeSlot === 1
      ? 'active'
      : 'waiting';

  const row0WasSwapped =
    lastSwappedSlot === undefined || lastSwappedSlot === 0 || lastSwappedSlot === 'both';
  const row1WasSwapped =
    lastSwappedSlot === undefined || lastSwappedSlot === 1 || lastSwappedSlot === 'both';

  return [
    {
      slotIndex: 0,
      item: row0Item,
      role: row0Role,
      swapTick: row0SwapTick,
      justSwapped: row0Role === 'waiting' && row0SwapTick > 0 && row0WasSwapped,
    },
    {
      slotIndex: 1,
      item: row1Item,
      role: row1Role,
      swapTick: row1SwapTick,
      justSwapped: row1Role === 'waiting' && row1SwapTick > 0 && row1WasSwapped,
    },
  ];
}
