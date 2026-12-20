import '../../styles/recitation.css';
import React from 'react';
import { Check, EyeOff, RotateCcw, Trophy } from 'lucide-react';
import {
  THEATER_SCRIPT_LAYER_DEFS,
  type TheaterParallelColumnSpec,
  type TheaterScriptLayerId,
} from '../../core/theater/theaterInterlinear';
import {
  formatRecitationCountdown,
  type RecitationBankTile,
} from '../../core/recitation/recitationEngine';
import type { MultiColumnRecitationCard } from '../../core/recitation/recitationStageWindow';
import type {
  MultiColumnRecitationAction,
  MultiColumnRecitationState,
} from '../../core/recitation/multiColumnRecitation';
import type { ActiveMultiColumnDrag } from './useMultiColumnReciteDrag';
import { PhoneticText } from '../common/PhoneticText';

function getLayerLabel(layerId: TheaterScriptLayerId): string {
  return THEATER_SCRIPT_LAYER_DEFS.find((d) => d.id === layerId)?.label ?? layerId;
}

function getLayerGlyphClass(layerId: TheaterScriptLayerId): string {
  switch (layerId) {
    case 'siddham':
      return 'is-script-siddham siddham-glyph';
    case 'devanagari':
      return 'is-script-devanagari';
    case 'iast':
      return 'is-script-iast';
    case 'classical':
      return 'is-script-classical';
    case 'meaning':
      return 'is-script-meaning';
    default:
      return 'is-script-phonetic';
  }
}

function renderLayerGlyph(text: string, layerId: TheaterScriptLayerId): React.ReactNode {
  if (layerId === 'phonetic') {
    return <PhoneticText text={text} />;
  }
  return text;
}

export interface RecitationFocalMaskProps {
  theme: 'light' | 'dark';
  session: MultiColumnRecitationState;
  onRestartAll: () => void;
  onExitRecitation: () => void;
}

/**
 * Minimal, borderless native focal mask rendered inside `.theater-mv-focal-zone`
 * when the user taps the screen to stop/pause (strict anti-peek!) or completes the entire mantra.
 * Tapping anywhere on the paused mask bubbles to the stage tap handler and resumes immediately.
 */
export const RecitationFocalMask: React.FC<RecitationFocalMaskProps> = ({
  theme,
  session,
  onRestartAll,
  onExitRecitation,
}) => {
  if (session.phase === 'completed') {
    return (
      <div
        id="recite-completed-banner"
        className="recite-native-mask is-completed"
        data-theme-mode={theme}
        role="status"
      >
        <div className="recite-native-mask-head">
          <Trophy size={22} aria-hidden="true" />
          <span>全篇背诵通关！</span>
        </div>
        <p className="recite-native-mask-sub">
          已完成当前经咒全部背诵挑战
          {session.wrongAttemptCount === 0
            ? ' · 一次全对，功德圆满'
            : ` · 累计纠错 ${session.wrongAttemptCount} 次`}
        </p>
        <div
          className="recite-completed-actions"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            id="recite-restart-all-btn"
            type="button"
            className="recite-primary-btn"
            onClick={onRestartAll}
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>再背一遍</span>
          </button>
          <button
            type="button"
            className="recite-secondary-btn"
            onClick={onExitRecitation}
          >
            退出背诵
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      id="recite-paused-mask"
      className="recite-native-mask is-paused"
      data-theme-mode={theme}
      role="status"
    >
      <div className="recite-native-mask-head">
        <EyeOff size={18} aria-hidden="true" />
        <span>
          {session.pausedFrom === 'memorizing'
            ? '倒计时已停止 · 本行内容已隐藏'
            : '背诵已暂停 · 作答区已隐藏'}
        </span>
      </div>
      <p className="recite-native-mask-sub">
        {session.pausedFrom === 'memorizing'
          ? `剩余 ${formatRecitationCountdown(session.remainingMs)} · 轻触屏幕重新显示并继续倒计时`
          : '轻触屏幕恢复当前行拖字拼背'}
      </p>
    </div>
  );
};

export interface RecitationFocalDropZonesProps {
  theme: 'light' | 'dark';
  isParallelDesktop: boolean;
  expandedColumns: readonly TheaterParallelColumnSpec[];
  activeLayers: readonly TheaterScriptLayerId[];
  card: MultiColumnRecitationCard;
  session: MultiColumnRecitationState;
  dragVisual: ActiveMultiColumnDrag | null;
  registerSlotEl: (layerId: TheaterScriptLayerId, slotIndex: number, el: HTMLDivElement | null) => void;
  startTilePointerDrag: (
    e: React.PointerEvent,
    layerId: TheaterScriptLayerId,
    tile: RecitationBankTile,
    source: { kind: 'bank' } | { kind: 'slot'; slotIndex: number }
  ) => void;
  dispatch: React.Dispatch<MultiColumnRecitationAction>;
}

/**
 * Target drop boxes rendered directly inside `.theater-mv-focal-zone` during `recalling`.
 * Strictly aligns 1-to-1 with every active script column (`--th-parallel-cols` on desktop,
 * labeled vertical rows on mobile/narrow screens).
 */
export const RecitationFocalDropZones: React.FC<RecitationFocalDropZonesProps> = ({
  theme,
  isParallelDesktop,
  expandedColumns,
  activeLayers,
  card,
  session,
  dragVisual,
  registerSlotEl,
  startTilePointerDrag,
  dispatch,
}) => {
  const orderedLayers: TheaterScriptLayerId[] = isParallelDesktop
    ? expandedColumns.map((c) => c.id)
    : [...activeLayers];

  const colCount = Math.min(6, Math.max(1, orderedLayers.length));

  const renderSlotsForLayer = (layerId: TheaterScriptLayerId) => {
    const colState = session.columns[layerId];
    const expectedTokens = card.tokensByLayer[layerId] ?? [];
    const glyphClass = getLayerGlyphClass(layerId);

    if (expectedTokens.length === 0 || !colState) {
      return <span className="recite-mc-col-empty" aria-hidden="true">—</span>;
    }

    return (
      <div
        className={`recite-mc-slots-wrap ${colState.lastCheckHadError ? 'has-error-shake' : ''} ${colState.isCorrect ? 'is-col-correct' : ''}`}
        role="group"
        aria-label={`${getLayerLabel(layerId)}记忆拼字方框`}
      >
        {expectedTokens.map((expectedTok, slotIdx) => {
          const placed = colState.slots[slotIdx] ?? null;
          const isHoverTarget =
            Boolean(dragVisual?.hasMoved) &&
            dragVisual?.layerId === layerId &&
            dragVisual?.hoverSlotIndex === slotIdx;
          const isBeingDragged =
            Boolean(dragVisual?.hasMoved) &&
            dragVisual?.layerId === layerId &&
            dragVisual?.source.kind === 'slot' &&
            dragVisual.source.slotIndex === slotIdx;
          const isWrong = colState.isComplete && colState.wrongIndices.includes(slotIdx);
          const isRight = colState.isComplete && !isWrong;

          return (
            <div
              key={`${card.lineKey}-${layerId}-slot-${slotIdx}`}
              ref={(el) => registerSlotEl(layerId, slotIdx, el)}
              id={`recite-slot-${layerId}-${slotIdx}`}
              data-recite-layer={layerId}
              data-recite-slot-idx={slotIdx}
              data-slot-filled={placed ? 'true' : 'false'}
              className={[
                'recite-mc-drop-slot',
                `is-layer-${layerId}`,
                placed ? 'is-filled' : 'is-empty',
                isHoverTarget ? 'is-drop-over' : '',
                isWrong ? 'is-slot-wrong' : '',
                isRight ? 'is-slot-right' : '',
                glyphClass,
              ]
                .filter(Boolean)
                .join(' ')}
              aria-label={`${getLayerLabel(layerId)} 第 ${slotIdx + 1} 格${placed ? `：已填入 ${placed.text}` : '（空）'}`}
            >
              <span className="recite-mc-slot-num" aria-hidden="true">
                {slotIdx + 1}
              </span>
              {placed ? (
                <button
                  type="button"
                  draggable={false}
                  className={`recite-mc-placed-tile ${isBeingDragged ? 'is-drag-source' : ''} ${glyphClass}`}
                  onPointerDown={(e) =>
                    startTilePointerDrag(e, layerId, placed, {
                      kind: 'slot',
                      slotIndex: slotIdx,
                    })
                  }
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter') {
                      e.preventDefault();
                      dispatch({ type: 'REMOVE_FROM_SLOT', layerId, slotIndex: slotIdx });
                    }
                  }}
                  title="拖动可同列互换，轻点退回下方字池"
                >
                  {renderLayerGlyph(placed.text, layerId)}
                </button>
              ) : (
                <span
                  className="recite-slot-placeholder"
                  aria-hidden="true"
                  data-expected-len={expectedTok.text.length}
                />
              )}
            </div>
          );
        })}
        {colState.isCorrect && (
          <span
            className="recite-mc-col-done-badge"
            title={`${getLayerLabel(layerId)}列已全部拼对`}
            aria-label={`${getLayerLabel(layerId)}列已拼对`}
          >
            <Check size={12} aria-hidden="true" />
          </span>
        )}
      </div>
    );
  };

  if (isParallelDesktop) {
    return (
      <div
        id="recite-focal-slots-grid"
        className={`recite-mc-slots-grid is-parallel is-cols-${colCount}`}
        data-theme-mode={theme}
        data-active-layers={orderedLayers.join(',')}
      >
        {orderedLayers.map((layerId) => {
          const colState = session.columns[layerId];
          return (
            <div
              key={layerId}
              className={`recite-mc-slot-col is-layer-${layerId} ${colState?.isCorrect ? 'is-col-correct' : ''} ${colState?.lastCheckHadError ? 'has-col-error' : ''}`}
              data-recite-col-layer={layerId}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {renderSlotsForLayer(layerId)}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div
      id="recite-focal-slots-grid"
      className="recite-mc-slots-grid is-stacked"
      data-theme-mode={theme}
      data-active-layers={orderedLayers.join(',')}
    >
      {orderedLayers.map((layerId) => {
        const expected = card.tokensByLayer[layerId] ?? [];
        if (expected.length === 0) return null;
        const colState = session.columns[layerId];
        return (
          <div
            key={layerId}
            className={`recite-mc-stacked-slot-row is-layer-${layerId} ${colState?.isCorrect ? 'is-col-correct' : ''}`}
            data-recite-col-layer={layerId}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span className={`recite-mc-layer-tag is-layer-${layerId}`}>
              {getLayerLabel(layerId)}
            </span>
            {renderSlotsForLayer(layerId)}
          </div>
        );
      })}
    </div>
  );
};

export interface RecitationBottomTileBankZoneProps {
  theme: 'light' | 'dark';
  isParallelDesktop: boolean;
  expandedColumns: readonly TheaterParallelColumnSpec[];
  activeLayers: readonly TheaterScriptLayerId[];
  card: MultiColumnRecitationCard;
  session: MultiColumnRecitationState;
  dragVisual: ActiveMultiColumnDrag | null;
  startTilePointerDrag: (
    e: React.PointerEvent,
    layerId: TheaterScriptLayerId,
    tile: RecitationBankTile,
    source: { kind: 'bank' } | { kind: 'slot'; slotIndex: number }
  ) => void;
  dispatch: React.Dispatch<MultiColumnRecitationAction>;
}

/**
 * Multi-column scrambled candidate tile bank rendered directly inside `.is-next-zone`
 * (the exact area underneath the focal band where upcoming lines would otherwise appear).
 * Every open script layer switch gets its own aligned column of draggable tiles directly
 * below its corresponding focal drop boxes.
 */
export const RecitationBottomTileBankZone: React.FC<RecitationBottomTileBankZoneProps> = ({
  theme,
  isParallelDesktop,
  expandedColumns,
  activeLayers,
  card,
  session,
  dragVisual,
  startTilePointerDrag,
  dispatch,
}) => {
  const orderedLayers: TheaterScriptLayerId[] = isParallelDesktop
    ? expandedColumns.map((c) => c.id)
    : [...activeLayers];

  const colCount = Math.min(6, Math.max(1, orderedLayers.length));

  const renderBankForLayer = (layerId: TheaterScriptLayerId) => {
    const colState = session.columns[layerId];
    const expectedTokens = card.tokensByLayer[layerId] ?? [];
    const glyphClass = getLayerGlyphClass(layerId);

    if (expectedTokens.length === 0 || !colState) {
      return <span className="recite-mc-col-empty" aria-hidden="true" />;
    }

    const placedIds = new Set<string>();
    for (const s of colState.slots) {
      if (s) placedIds.add(s.tileId);
    }

    return (
      <div
        className="recite-mc-bank-tiles"
        role="group"
        aria-label={`${getLayerLabel(layerId)}打乱候选字`}
      >
        {colState.bankTiles.map((tile) => {
          const isPlaced = placedIds.has(tile.tileId);
          const isBeingDragged =
            Boolean(dragVisual?.hasMoved) &&
            dragVisual?.layerId === layerId &&
            dragVisual?.source.kind === 'bank' &&
            dragVisual.tile.tileId === tile.tileId;

          return (
            <button
              key={tile.tileId}
              type="button"
              draggable={false}
              disabled={isPlaced}
              data-bank-layer={layerId}
              data-bank-tile-id={tile.tileId}
              data-tile-placed={isPlaced ? 'true' : 'false'}
              className={[
                'recite-mc-bank-tile',
                `is-layer-${layerId}`,
                isPlaced ? 'is-used' : 'is-available',
                isBeingDragged ? 'is-drag-source' : '',
                glyphClass,
              ]
                .filter(Boolean)
                .join(' ')}
              onPointerDown={(e) => {
                if (isPlaced) return;
                startTilePointerDrag(e, layerId, tile, { kind: 'bank' });
              }}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !isPlaced) {
                  e.preventDefault();
                  dispatch({
                    type: 'PLACE_TILE_IN_NEXT_EMPTY',
                    layerId,
                    tileId: tile.tileId,
                    card,
                  });
                }
              }}
              aria-label={`${getLayerLabel(layerId)} 候选字 ${tile.text}${isPlaced ? '（已填入）' : ''}`}
            >
              {renderLayerGlyph(tile.text, layerId)}
            </button>
          );
        })}
      </div>
    );
  };

  if (isParallelDesktop) {
    return (
      <div
        id="recite-tile-bank-zone"
        className={`recite-mc-bank-grid is-parallel is-cols-${colCount}`}
        data-theme-mode={theme}
        data-active-layers={orderedLayers.join(',')}
      >
        {orderedLayers.map((layerId) => {
          const colState = session.columns[layerId];
          return (
            <div
              key={layerId}
              className={`recite-mc-bank-col is-layer-${layerId} ${colState?.isCorrect ? 'is-col-correct' : ''}`}
              data-bank-col-layer={layerId}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {renderBankForLayer(layerId)}
              {colState?.lastCheckHadError && (
                <div className="recite-mc-col-err-tip" role="alert">
                  有 {colState.wrongIndices.length} 处不对，请拖动互换
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div
      id="recite-tile-bank-zone"
      className="recite-mc-bank-grid is-stacked"
      data-theme-mode={theme}
      data-active-layers={orderedLayers.join(',')}
    >
      {orderedLayers.map((layerId) => {
        const expected = card.tokensByLayer[layerId] ?? [];
        if (expected.length === 0) return null;
        const colState = session.columns[layerId];
        return (
          <div
            key={layerId}
            className={`recite-mc-stacked-bank-row is-layer-${layerId} ${colState?.isCorrect ? 'is-col-correct' : ''}`}
            data-bank-col-layer={layerId}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span className={`recite-mc-layer-tag is-layer-${layerId}`}>
              {getLayerLabel(layerId)}
            </span>
            {renderBankForLayer(layerId)}
          </div>
        );
      })}
    </div>
  );
};

export interface RecitationDragGhostProps {
  theme: 'light' | 'dark';
  dragVisual: ActiveMultiColumnDrag | null;
}

export const RecitationDragGhost: React.FC<RecitationDragGhostProps> = ({ theme, dragVisual }) => {
  if (!dragVisual?.hasMoved) return null;
  const glyphClass = getLayerGlyphClass(dragVisual.layerId);
  return (
    <div
      className={`recite-drag-ghost is-layer-${dragVisual.layerId} ${glyphClass}`}
      data-theme-mode={theme}
      style={{
        left: `${dragVisual.currentX}px`,
        top: `${dragVisual.currentY}px`,
      }}
      aria-hidden="true"
    >
      {renderLayerGlyph(dragVisual.tile.text, dragVisual.layerId)}
    </div>
  );
};
