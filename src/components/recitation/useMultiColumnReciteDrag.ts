import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { TheaterScriptLayerId } from '../../core/theater/theaterInterlinear';
import type { RecitationBankTile } from '../../core/recitation/recitationEngine';
import type { MultiColumnRecitationCard } from '../../core/recitation/recitationStageWindow';
import type { MultiColumnRecitationAction } from '../../core/recitation/multiColumnRecitation';

export interface ActiveMultiColumnDrag {
  pointerId: number;
  layerId: TheaterScriptLayerId;
  tile: RecitationBankTile;
  source: { kind: 'bank' } | { kind: 'slot'; slotIndex: number };
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  hasMoved: boolean;
  hoverSlotIndex: number | null;
}

const DRAG_ACTIVATION_PX = 6;
const DROP_HIT_SLOP_PX = 14;

/**
 * Shared Pointer Events drag-and-drop coordinator linking:
 * - Target drop boxes in `.theater-mv-focal-zone`
 * - Scrambled candidate tile columns in `.theater-mv-ghost-zone.is-next-zone`
 *
 * Strictly constrains each tile to its own column's slots (`layerId`), supports
 * smooth drag-to-drop, slot-to-slot swap, drag-out-to-return, and single-tap quick fill.
 */
export function useMultiColumnReciteDrag(params: {
  enabled: boolean;
  activeCard: MultiColumnRecitationCard | null;
  dispatch: React.Dispatch<MultiColumnRecitationAction>;
  /** Called right before/upon pointerup after a tile drag or tap to suppress trailing synthetic stage clicks */
  onDragInteractionEnd?: () => void;
}) {
  const { enabled, activeCard, dispatch, onDragInteractionEnd } = params;
  const activeCardRef = useRef<MultiColumnRecitationCard | null>(activeCard);
  activeCardRef.current = activeCard;
  const onDragEndRef = useRef(onDragInteractionEnd);
  onDragEndRef.current = onDragInteractionEnd;

  const slotMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const activeDragRef = useRef<ActiveMultiColumnDrag | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const [dragVisual, setDragVisual] = useState<ActiveMultiColumnDrag | null>(null);

  const registerSlotEl = useCallback(
    (layerId: TheaterScriptLayerId, slotIndex: number, el: HTMLDivElement | null) => {
      const key = `${layerId}:${slotIndex}`;
      if (el) {
        slotMapRef.current.set(key, el);
      } else {
        slotMapRef.current.delete(key);
      }
    },
    []
  );

  const findDropSlotForLayer = useCallback(
    (layerId: TheaterScriptLayerId, clientX: number, clientY: number): number | null => {
      const prefix = `${layerId}:`;
      let bestIdx: number | null = null;
      let bestDistSq = Infinity;

      for (const [key, el] of slotMapRef.current.entries()) {
        if (!key.startsWith(prefix)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (
          clientX >= rect.left - DROP_HIT_SLOP_PX &&
          clientX <= rect.right + DROP_HIT_SLOP_PX &&
          clientY >= rect.top - DROP_HIT_SLOP_PX &&
          clientY <= rect.bottom + DROP_HIT_SLOP_PX
        ) {
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          const distSq = (clientX - cx) ** 2 + (clientY - cy) ** 2;
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestIdx = Number(key.slice(prefix.length));
          }
        }
      }
      return bestIdx;
    },
    []
  );

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!enabled && activeDragRef.current) {
      cleanupRef.current?.();
      cleanupRef.current = null;
      activeDragRef.current = null;
      setDragVisual(null);
    }
  }, [enabled]);

  const startTilePointerDrag = useCallback(
    (
      e: React.PointerEvent,
      layerId: TheaterScriptLayerId,
      tile: RecitationBankTile,
      source: { kind: 'bank' } | { kind: 'slot'; slotIndex: number }
    ) => {
      if (!enabled) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();

      cleanupRef.current?.();

      const drag: ActiveMultiColumnDrag = {
        pointerId: e.pointerId,
        layerId,
        tile,
        source,
        startX: e.clientX,
        startY: e.clientY,
        currentX: e.clientX,
        currentY: e.clientY,
        hasMoved: false,
        hoverSlotIndex: null,
      };
      activeDragRef.current = drag;

      const onPointerMove = (moveEv: PointerEvent) => {
        const cur = activeDragRef.current;
        if (!cur || moveEv.pointerId !== cur.pointerId) return;
        const dist = Math.hypot(moveEv.clientX - cur.startX, moveEv.clientY - cur.startY);
        if (!cur.hasMoved && dist >= DRAG_ACTIVATION_PX) {
          cur.hasMoved = true;
        }
        if (cur.hasMoved) {
          moveEv.preventDefault();
          cur.currentX = moveEv.clientX;
          cur.currentY = moveEv.clientY;
          cur.hoverSlotIndex = findDropSlotForLayer(cur.layerId, moveEv.clientX, moveEv.clientY);
          setDragVisual({ ...cur });
        }
      };

      const finishDrag = (endEv: PointerEvent, commit: boolean) => {
        const cur = activeDragRef.current;
        if (!cur || endEv.pointerId !== cur.pointerId) return;
        cleanup();
        activeDragRef.current = null;
        setDragVisual(null);
        onDragEndRef.current?.();

        if (!commit) return;

        if (!cur.hasMoved) {
          if (cur.source.kind === 'bank') {
            dispatch({
              type: 'PLACE_TILE_IN_NEXT_EMPTY',
              layerId: cur.layerId,
              tileId: cur.tile.tileId,
              card: activeCardRef.current,
            });
          } else {
            dispatch({
              type: 'REMOVE_FROM_SLOT',
              layerId: cur.layerId,
              slotIndex: cur.source.slotIndex,
            });
          }
          return;
        }

        const dropSlot = findDropSlotForLayer(cur.layerId, endEv.clientX, endEv.clientY);
        if (dropSlot !== null) {
          dispatch({
            type: 'PLACE_TILE_IN_SLOT',
            layerId: cur.layerId,
            tileId: cur.tile.tileId,
            slotIndex: dropSlot,
            card: activeCardRef.current,
          });
        } else if (cur.source.kind === 'slot') {
          dispatch({
            type: 'REMOVE_FROM_SLOT',
            layerId: cur.layerId,
            slotIndex: cur.source.slotIndex,
          });
        }
      };

      const onPointerUp = (upEv: PointerEvent) => finishDrag(upEv, true);
      const onPointerCancel = (cancelEv: PointerEvent) => finishDrag(cancelEv, false);

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        cleanupRef.current = null;
      };

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      cleanupRef.current = cleanup;
    },
    [enabled, findDropSlotForLayer, dispatch]
  );

  return {
    registerSlotEl,
    startTilePointerDrag,
    dragVisual,
  };
}
