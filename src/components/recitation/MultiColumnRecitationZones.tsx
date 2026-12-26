import '../../styles/recitation.css';
import React from 'react';
import { Check, EyeOff, RotateCcw, Trophy } from 'lucide-react';
import {
  THEATER_SCRIPT_LAYER_DEFS,
  type TheaterParallelColumnSpec,
  type TheaterScriptLayerId,
} from '../../core/theater/theaterInterlinear';
import {
  isAlreadyParenthesized,
  shouldParenthesizePhoneticSub,
} from '../../core/theater/unifiedGlyphBlocks';
import {
  formatRecitationCountdown,
  type RecitationBankTile,
} from '../../core/recitation/recitationEngine';
import type {
  MultiColumnRecitationCard,
  UnifiedRecitationTileContent,
} from '../../core/recitation/recitationStageWindow';
import type {
  MultiColumnRecitationAction,
  MultiColumnRecitationState,
  RecitationColumnKey,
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

function resolveUnifiedTileSpec(
  tile: RecitationBankTile,
  card: MultiColumnRecitationCard | null | undefined
): UnifiedRecitationTileContent | null {
  if (!card?.unifiedTiles || card.unifiedTiles.length === 0) return null;
  return card.unifiedTiles[tile.originIndex] ?? null;
}

function formatUnifiedTileAriaText(
  tile: RecitationBankTile,
  spec: UnifiedRecitationTileContent | null,
  card?: MultiColumnRecitationCard | null
): string {
  if (!spec) return tile.text;
  const parts = [spec.primaryText];
  if (spec.topIast) parts.push(spec.topIast);
  const wrapPhoneticInParens = shouldParenthesizePhoneticSub({
    primaryLayer: spec.primaryLayer,
    bottomLayers: spec.bottomLayers.map((b) => b.layerId),
    classicalLayerActive: Boolean(
      card?.activeLayers.includes('classical') && (card.tokensByLayer.classical?.length ?? 0) > 0
    ),
  });
  for (const bl of spec.bottomLayers) {
    if (!bl.text) continue;
    if (
      bl.layerId === 'phonetic' &&
      wrapPhoneticInParens &&
      !isAlreadyParenthesized(bl.text)
    ) {
      parts.push(`(${bl.text})`);
    } else {
      parts.push(bl.text);
    }
  }
  return parts.join(' ');
}

const UnifiedReciteTileFace: React.FC<{
  tile: RecitationBankTile;
  card: MultiColumnRecitationCard | null | undefined;
}> = ({ tile, card }) => {
  const spec = resolveUnifiedTileSpec(tile, card);
  if (!spec) {
    return <span className="recite-unified-main">{tile.text}</span>;
  }
  const wrapPhoneticInParens = shouldParenthesizePhoneticSub({
    primaryLayer: spec.primaryLayer,
    bottomLayers: spec.bottomLayers.map((b) => b.layerId),
    classicalLayerActive: Boolean(
      card?.activeLayers.includes('classical') && (card.tokensByLayer.classical?.length ?? 0) > 0
    ),
  });
  return (
    <span
      className={`recite-unified-tile-face is-primary-${spec.primaryLayer} is-subs-${spec.bottomLayers.length}`}
      data-unified-tile="true"
      data-unified-primary={spec.primaryLayer}
    >
      {spec.topIast && (
        <span className="recite-unified-top-iast" data-layer="iast">
          {spec.topIast}
        </span>
      )}
      <span
        className={`recite-unified-main ${getLayerGlyphClass(spec.primaryLayer)}`}
        data-layer={spec.primaryLayer}
      >
        {renderLayerGlyph(spec.primaryText, spec.primaryLayer)}
      </span>
      {spec.bottomLayers.length > 0 && (
        <span className="recite-unified-bottom-stack">
          {spec.bottomLayers.map((bl, blIdx) => {
            const showPhoneticParens =
              bl.layerId === 'phonetic' &&
              wrapPhoneticInParens &&
              Boolean(bl.text.trim()) &&
              !isAlreadyParenthesized(bl.text);
            const showDotSep = blIdx > 0 && !showPhoneticParens;
            return (
              <React.Fragment key={bl.layerId}>
                {showDotSep && (
                  <span className="recite-unified-sub-sep" aria-hidden="true">
                    ·
                  </span>
                )}
                <span
                  className={`recite-unified-sub is-sub-${bl.layerId} ${getLayerGlyphClass(bl.layerId)} ${showPhoneticParens ? 'has-phonetic-parens' : ''}`}
                  data-layer={bl.layerId}
                  data-phonetic-parens={showPhoneticParens ? 'true' : undefined}
                >
                  {showPhoneticParens ? (
                    <>
                      <span className="recite-unified-sub-paren is-open" aria-hidden="true">
                        (
                      </span>
                      {renderLayerGlyph(bl.text, bl.layerId)}
                      <span className="recite-unified-sub-paren is-close" aria-hidden="true">
                        )
                      </span>
                    </>
                  ) : (
                    renderLayerGlyph(bl.text, bl.layerId)
                  )}
                </span>
              </React.Fragment>
            );
          })}
        </span>
      )}
    </span>
  );
};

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
  registerSlotEl: (layerId: RecitationColumnKey, slotIndex: number, el: HTMLDivElement | null) => void;
  startTilePointerDrag: (
    e: React.PointerEvent,
    layerId: RecitationColumnKey,
    tile: RecitationBankTile,
    source: { kind: 'bank' } | { kind: 'slot'; slotIndex: number }
  ) => void;
  dispatch: React.Dispatch<MultiColumnRecitationAction>;
}

/**
 * Target drop boxes rendered directly inside `.theater-mv-focal-zone` during `recalling`.
 * - In default unified mode (both mobile & desktop), combines all active script layers into ONE
 *   row of composite drop slots (Siddhaṃ largest, IAST above, Classical/Phonetic small below).
 * - In desktop parallel multi-column mode, aligns 1-to-1 with `--th-parallel-cols`.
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
  const isUnifiedMode = !isParallelDesktop && card.layoutMode === 'unified';

  if (isUnifiedMode) {
    const colState = session.columns.unified;
    const expectedTokens = card.unifiedExpectedTokens ?? [];
    const primaryLayer = card.unifiedPrimaryLayer ?? 'siddham';
    const subCount = card.unifiedTiles?.[0]?.bottomLayers.length ?? 0;

    if (expectedTokens.length === 0 || !colState) {
      return (
        <div
          id="recite-focal-slots-grid"
          className="recite-mc-slots-grid is-unified"
          data-theme-mode={theme}
          data-recite-unified="true"
          data-active-layers={activeLayers.join(',')}
        >
          <span className="recite-mc-col-empty" aria-hidden="true">—</span>
        </div>
      );
    }

    return (
      <div
        id="recite-focal-slots-grid"
        className={`recite-mc-slots-grid is-unified is-primary-${primaryLayer} is-subs-${subCount}`}
        data-theme-mode={theme}
        data-recite-unified="true"
        data-active-layers={activeLayers.join(',')}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div
          className={`recite-mc-unified-slot-row ${colState.lastCheckHadError ? 'has-error-shake' : ''} ${colState.isCorrect ? 'is-col-correct' : ''}`}
          data-recite-col-layer="unified"
          role="group"
          aria-label="合体记忆拼字方框"
        >
          <div className="recite-mc-slots-wrap is-unified-slots-wrap">
            {expectedTokens.map((expectedTok, slotIdx) => {
              const placed = colState.slots[slotIdx] ?? null;
              const isHoverTarget =
                Boolean(dragVisual?.hasMoved) &&
                dragVisual?.layerId === 'unified' &&
                dragVisual?.hoverSlotIndex === slotIdx;
              const isBeingDragged =
                Boolean(dragVisual?.hasMoved) &&
                dragVisual?.layerId === 'unified' &&
                dragVisual?.source.kind === 'slot' &&
                dragVisual.source.slotIndex === slotIdx;
              const isWrong = colState.isComplete && colState.wrongIndices.includes(slotIdx);
              const isRight = colState.isComplete && !isWrong;
              const placedSpec = placed ? resolveUnifiedTileSpec(placed, card) : null;

              return (
                <div
                  key={`${card.lineKey}-unified-slot-${slotIdx}`}
                  ref={(el) => registerSlotEl('unified', slotIdx, el)}
                  id={`recite-slot-unified-${slotIdx}`}
                  data-recite-layer="unified"
                  data-recite-slot-idx={slotIdx}
                  data-slot-filled={placed ? 'true' : 'false'}
                  className={[
                    'recite-mc-drop-slot',
                    'is-unified-slot',
                    `is-layer-${primaryLayer}`,
                    placed ? 'is-filled' : 'is-empty',
                    isHoverTarget ? 'is-drop-over' : '',
                    isWrong ? 'is-slot-wrong' : '',
                    isRight ? 'is-slot-right' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-label={`第 ${slotIdx + 1} 格${placed ? `：已填入 ${formatUnifiedTileAriaText(placed, placedSpec, card)}` : '（空）'}`}
                >
                  <span className="recite-mc-slot-num" aria-hidden="true">
                    {slotIdx + 1}
                  </span>
                  {placed ? (
                    <button
                      type="button"
                      draggable={false}
                      className={`recite-mc-placed-tile is-unified-tile ${isBeingDragged ? 'is-drag-source' : ''}`}
                      onPointerDown={(e) =>
                        startTilePointerDrag(e, 'unified', placed, {
                          kind: 'slot',
                          slotIndex: slotIdx,
                        })
                      }
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter') {
                          e.preventDefault();
                          dispatch({ type: 'REMOVE_FROM_SLOT', layerId: 'unified', slotIndex: slotIdx });
                        }
                      }}
                      title="拖动可互换位置，轻点退回下方字池"
                    >
                      <UnifiedReciteTileFace tile={placed} card={card} />
                    </button>
                  ) : (
                    <span
                      className="recite-slot-placeholder is-unified-placeholder"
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
                title="本行已全部拼对"
                aria-label="本行已拼对"
              >
                <Check size={12} aria-hidden="true" />
              </span>
            )}
          </div>
        </div>
      </div>
    );
  }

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
    layerId: RecitationColumnKey,
    tile: RecitationBankTile,
    source: { kind: 'bank' } | { kind: 'slot'; slotIndex: number }
  ) => void;
  dispatch: React.Dispatch<MultiColumnRecitationAction>;
}

/**
 * Scrambled candidate tile bank rendered directly inside `.is-next-zone`
 * (the exact area underneath the focal band where upcoming lines would otherwise appear).
 * - In default unified mode (mobile & desktop), renders ONE compact bank of composite tiles
 *   combining all enabled layers (Siddhaṃ largest, IAST above, Classical/Phonetic small below)
 *   so dragging moves all layers of each syllable together as one card.
 * - In desktop parallel multi-column mode, renders aligned columns per layer.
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
  const isUnifiedMode = !isParallelDesktop && card.layoutMode === 'unified';

  if (isUnifiedMode) {
    const colState = session.columns.unified;
    const expectedTokens = card.unifiedExpectedTokens ?? [];
    const primaryLayer = card.unifiedPrimaryLayer ?? 'siddham';
    const subCount = card.unifiedTiles?.[0]?.bottomLayers.length ?? 0;

    if (expectedTokens.length === 0 || !colState) {
      return null;
    }

    const placedIds = new Set<string>();
    for (const s of colState.slots) {
      if (s) placedIds.add(s.tileId);
    }

    return (
      <div
        id="recite-tile-bank-zone"
        className={`recite-mc-bank-grid is-unified is-primary-${primaryLayer} is-subs-${subCount}`}
        data-theme-mode={theme}
        data-recite-unified="true"
        data-active-layers={activeLayers.join(',')}
      >
        <div
          className={`recite-mc-unified-bank-box ${colState.isCorrect ? 'is-col-correct' : ''}`}
          data-bank-col-layer="unified"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div
            className="recite-mc-bank-tiles is-unified-bank-tiles"
            role="group"
            aria-label="合体打乱候选字"
          >
            {colState.bankTiles.map((tile) => {
              const isPlaced = placedIds.has(tile.tileId);
              const isBeingDragged =
                Boolean(dragVisual?.hasMoved) &&
                dragVisual?.layerId === 'unified' &&
                dragVisual?.source.kind === 'bank' &&
                dragVisual.tile.tileId === tile.tileId;
              const tileSpec = resolveUnifiedTileSpec(tile, card);

              return (
                <button
                  key={tile.tileId}
                  type="button"
                  draggable={false}
                  disabled={isPlaced}
                  data-bank-layer="unified"
                  data-bank-tile-id={tile.tileId}
                  data-tile-placed={isPlaced ? 'true' : 'false'}
                  className={[
                    'recite-mc-bank-tile',
                    'is-unified-tile',
                    `is-layer-${primaryLayer}`,
                    isPlaced ? 'is-used' : 'is-available',
                    isBeingDragged ? 'is-drag-source' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onPointerDown={(e) => {
                    if (isPlaced) return;
                    startTilePointerDrag(e, 'unified', tile, { kind: 'bank' });
                  }}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !isPlaced) {
                      e.preventDefault();
                      dispatch({
                        type: 'PLACE_TILE_IN_NEXT_EMPTY',
                        layerId: 'unified',
                        tileId: tile.tileId,
                        card,
                      });
                    }
                  }}
                  aria-label={`候选字 ${formatUnifiedTileAriaText(tile, tileSpec, card)}${isPlaced ? '（已填入）' : ''}`}
                >
                  <UnifiedReciteTileFace tile={tile} card={card} />
                </button>
              );
            })}
          </div>
          {colState.lastCheckHadError && (
            <div className="recite-mc-col-err-tip" role="alert">
              有 {colState.wrongIndices.length} 处不对，请拖动互换
            </div>
          )}
        </div>
      </div>
    );
  }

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
  card?: MultiColumnRecitationCard | null;
}

export const RecitationDragGhost: React.FC<RecitationDragGhostProps> = ({
  theme,
  dragVisual,
  card,
}) => {
  if (!dragVisual?.hasMoved) return null;

  if (dragVisual.layerId === 'unified') {
    const primaryLayer = card?.unifiedPrimaryLayer ?? 'siddham';
    return (
      <div
        className={`recite-drag-ghost is-unified-ghost is-layer-${primaryLayer}`}
        data-theme-mode={theme}
        data-recite-unified-ghost="true"
        style={{
          left: `${dragVisual.currentX}px`,
          top: `${dragVisual.currentY}px`,
        }}
        aria-hidden="true"
      >
        <UnifiedReciteTileFace tile={dragVisual.tile} card={card} />
      </div>
    );
  }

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

