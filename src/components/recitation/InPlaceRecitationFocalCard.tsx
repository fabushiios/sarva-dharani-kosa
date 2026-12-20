import '../../styles/recitation.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  EyeOff,
  Flame,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Trophy,
  Volume2,
} from 'lucide-react';
import {
  RECITATION_SCRIPT_DEFS,
  evaluateRecitationAnswer,
  formatRecitationCountdown,
  isActiveFlashcardContentVisible,
  type RecitationBankTile,
  type RecitationLineCard,
  type RecitationScriptId,
  type RecitationSessionAction,
  type RecitationSessionState,
} from '../../core/recitation/recitationEngine';
import { PhoneticText } from '../common/PhoneticText';

export interface InPlaceRecitationFocalCardProps {
  theme: 'light' | 'dark';
  session: RecitationSessionState;
  activeCard: RecitationLineCard | null;
  scriptId: RecitationScriptId;
  availableScripts: readonly RecitationScriptId[];
  onSelectScript: (scriptId: RecitationScriptId) => void;
  totalLines: number;
  currentLineNumber: number;
  dispatch: React.Dispatch<RecitationSessionAction>;
  onPlayCurrentVerse?: () => void;
  onRestartAll: () => void;
  onExitRecitation: () => void;
  /** The native `<TheaterLiveFocalVerse />` rendered directly as the front face of the flashcard! */
  children: React.ReactNode;
}

interface ActivePointerDrag {
  pointerId: number;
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

function renderTokenGlyph(text: string, scriptId: RecitationScriptId): React.ReactNode {
  if (scriptId === 'phonetic') {
    return <PhoneticText text={text} />;
  }
  return text;
}

/**
 * In-Place Flashcard wrapper rendered directly inside the native Theater `.theater-mv-focal-zone`.
 *
 * - In `idle` / `memorizing` / `correct`, renders the original multi-column / interlinear
 *   `<TheaterLiveFocalVerse />` (`children`) directly inside a crisp flashcard frame with live
 *   countdown bar — zero screen switching!
 * - In `paused`, strictly unmounts `children` (anti-peek) and freezes the countdown.
 * - In `recalling`, unmounts `children` and presents target drop boxes + scrambled draggable
 *   tiles right in the center spotlight.
 */
export const InPlaceRecitationFocalCard: React.FC<InPlaceRecitationFocalCardProps> = ({
  theme,
  session,
  activeCard,
  scriptId,
  availableScripts,
  onSelectScript,
  totalLines,
  currentLineNumber,
  dispatch,
  onPlayCurrentVerse,
  onRestartAll,
  onExitRecitation,
  children,
}) => {
  const activeCardRef = useRef<RecitationLineCard | null>(activeCard);
  activeCardRef.current = activeCard;

  const slotRefs = useRef<Array<HTMLDivElement | null>>([]);
  const activeDragRef = useRef<ActivePointerDrag | null>(null);
  const [dragVisual, setDragVisual] = useState<ActivePointerDrag | null>(null);
  const dragListenersCleanupRef = useRef<(() => void) | null>(null);

  const findDropSlotAtPoint = useCallback((clientX: number, clientY: number): number | null => {
    const slop = 8;
    let bestIdx: number | null = null;
    let bestDistSq = Infinity;
    for (let i = 0; i < slotRefs.current.length; i++) {
      const el = slotRefs.current[i];
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (
        clientX >= rect.left - slop &&
        clientX <= rect.right + slop &&
        clientY >= rect.top - slop &&
        clientY <= rect.bottom + slop
      ) {
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const distSq = (clientX - cx) ** 2 + (clientY - cy) ** 2;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestIdx = i;
        }
      }
    }
    return bestIdx;
  }, []);

  useEffect(() => {
    return () => {
      dragListenersCleanupRef.current?.();
      dragListenersCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (session.phase !== 'recalling' && activeDragRef.current) {
      dragListenersCleanupRef.current?.();
      dragListenersCleanupRef.current = null;
      activeDragRef.current = null;
      setDragVisual(null);
    }
  }, [session.phase]);

  const startTilePointerDrag = useCallback(
    (
      e: React.PointerEvent,
      tile: RecitationBankTile,
      source: { kind: 'bank' } | { kind: 'slot'; slotIndex: number }
    ) => {
      if (session.phase !== 'recalling') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();

      dragListenersCleanupRef.current?.();

      const drag: ActivePointerDrag = {
        pointerId: e.pointerId,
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
          cur.hoverSlotIndex = findDropSlotAtPoint(moveEv.clientX, moveEv.clientY);
          setDragVisual({ ...cur });
        }
      };

      const finishDrag = (endEv: PointerEvent, commit: boolean) => {
        const cur = activeDragRef.current;
        if (!cur || endEv.pointerId !== cur.pointerId) return;
        cleanup();
        activeDragRef.current = null;
        setDragVisual(null);

        if (!commit) return;

        if (!cur.hasMoved) {
          if (cur.source.kind === 'bank') {
            dispatch({
              type: 'PLACE_TILE_IN_NEXT_EMPTY',
              tileId: cur.tile.tileId,
              activeCard: activeCardRef.current,
            });
          } else {
            dispatch({ type: 'REMOVE_FROM_SLOT', slotIndex: cur.source.slotIndex });
          }
          return;
        }

        const dropSlot = findDropSlotAtPoint(endEv.clientX, endEv.clientY);
        if (dropSlot !== null) {
          dispatch({
            type: 'PLACE_TILE_IN_SLOT',
            tileId: cur.tile.tileId,
            slotIndex: dropSlot,
            activeCard: activeCardRef.current,
          });
        } else if (cur.source.kind === 'slot') {
          dispatch({ type: 'REMOVE_FROM_SLOT', slotIndex: cur.source.slotIndex });
        }
      };

      const onPointerUp = (upEv: PointerEvent) => finishDrag(upEv, true);
      const onPointerCancel = (cancelEv: PointerEvent) => finishDrag(cancelEv, false);

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        dragListenersCleanupRef.current = null;
      };

      window.addEventListener('pointermove', onPointerMove, { passive: false });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      dragListenersCleanupRef.current = cleanup;
    },
    [session.phase, findDropSlotAtPoint, dispatch]
  );

  const placedTileIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const slot of session.slots) {
      if (slot) s.add(slot.tileId);
    }
    return s;
  }, [session.slots]);

  const answerEval = useMemo(() => {
    if (!activeCard || (session.phase !== 'recalling' && session.phase !== 'correct')) {
      return null;
    }
    return evaluateRecitationAnswer(session.slots, activeCard.tokens);
  }, [activeCard, session.phase, session.slots]);

  const showContent = isActiveFlashcardContentVisible(session);
  const countdownRatio =
    session.totalDurationMs > 0
      ? Math.max(0, Math.min(1, session.remainingMs / session.totalDurationMs))
      : 0;

  const scriptClass =
    scriptId === 'siddham'
      ? 'is-script-siddham siddham-glyph'
      : scriptId === 'devanagari'
        ? 'is-script-devanagari'
        : scriptId === 'iast'
          ? 'is-script-iast'
          : scriptId === 'classical'
            ? 'is-script-classical'
            : 'is-script-phonetic';

  const stopBubble = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const tokenCount = activeCard?.tokens.length ?? 0;

  return (
    <div
      id="inplace-recite-flashcard"
      className={[
        'inplace-recite-card',
        `is-phase-${session.phase}`,
        session.phase === 'memorizing' && countdownRatio <= 0.28 ? 'is-urgent' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-theme-mode={theme}
      data-recite-phase={session.phase}
      data-recite-script={scriptId}
      data-content-visible={showContent ? 'true' : 'false'}
      onClick={stopBubble}
      onPointerDown={stopBubble}
      onTouchStart={stopBubble}
    >
      {/* Countdown Progress Strip across top edge of the focal flashcard */}
      {(session.phase === 'memorizing' ||
        (session.phase === 'paused' && session.pausedFrom === 'memorizing')) && (
        <div className="recite-card-timer-bar" aria-hidden="true">
          <div
            className={`recite-card-timer-fill ${session.phase === 'paused' ? 'is-paused' : ''} ${countdownRatio <= 0.28 ? 'is-urgent' : ''}`}
            style={{ width: `${(countdownRatio * 100).toFixed(2)}%` }}
          />
        </div>
      )}

      {/* Sleek Flashcard Top Ribbon */}
      <div className="inplace-recite-ribbon">
        <div className="inplace-recite-ribbon-left">
          <span className="recite-mode-badge">
            <Sparkles size={11} aria-hidden="true" />
            <span>闪卡 · 第 {currentLineNumber}/{Math.max(1, totalLines)} 行</span>
          </span>
          {tokenCount > 0 && <span className="recite-card-count-chip">{tokenCount} 字</span>}
          {session.phase === 'recalling' && availableScripts.length > 1 && (
            <div className="recite-script-pills is-compact" role="radiogroup" aria-label="拼背文字层">
              {availableScripts.map((sid) => {
                const def = RECITATION_SCRIPT_DEFS.find((d) => d.id === sid)!;
                const active = sid === scriptId;
                return (
                  <button
                    key={sid}
                    id={`recite-script-btn-${sid}`}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`recite-script-pill ${active ? 'is-active' : ''}`}
                    onClick={() => onSelectScript(sid)}
                  >
                    {def.shortLabelZh}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="inplace-recite-ribbon-right">
          {onPlayCurrentVerse && session.phase !== 'paused' && (
            <button
              id="recite-audition-verse-btn"
              type="button"
              className="recite-card-mini-btn"
              onClick={onPlayCurrentVerse}
              title="试听当前句梵音"
            >
              <Volume2 size={12} aria-hidden="true" />
              <span>听音</span>
            </button>
          )}

          {session.phase === 'idle' && (
            <button
              id="recite-card-start-btn"
              type="button"
              className="recite-card-action-btn is-start"
              onClick={() => dispatch({ type: 'START_OR_RESUME', totalLines })}
            >
              <Play size={11} fill="currentColor" aria-hidden="true" />
              <span>开始背诵</span>
            </button>
          )}

          {session.phase === 'memorizing' && (
            <>
              <span
                id="recite-countdown-badge"
                className={`recite-timer-pill ${countdownRatio <= 0.28 ? 'is-urgent' : ''}`}
              >
                <Timer size={12} aria-hidden="true" />
                <span>{formatRecitationCountdown(session.remainingMs)}</span>
              </span>
              <button
                type="button"
                className="recite-card-action-btn is-stop"
                onClick={() => dispatch({ type: 'STOP_PAUSE' })}
              >
                <Square size={10} fill="currentColor" aria-hidden="true" />
                <span>停止</span>
              </button>
            </>
          )}

          {session.phase === 'paused' && (
            <>
              <span className="recite-status-pill is-paused">
                <EyeOff size={12} aria-hidden="true" />
                <span>
                  {session.pausedFrom === 'memorizing'
                    ? `已停止 · 剩 ${formatRecitationCountdown(session.remainingMs)}`
                    : '已暂停'}
                </span>
              </span>
              <button
                type="button"
                className="recite-card-action-btn is-start"
                onClick={() => dispatch({ type: 'START_OR_RESUME', totalLines })}
              >
                <Play size={11} fill="currentColor" aria-hidden="true" />
                <span>继续背诵</span>
              </button>
            </>
          )}

          {session.phase === 'recalling' && (
            <>
              <span className="recite-status-pill is-recalling">
                拖字入框 {answerEval?.filledCount ?? 0}/{tokenCount}
              </span>
              <button
                type="button"
                className="recite-card-mini-btn"
                onClick={() => dispatch({ type: 'CLEAR_SLOTS' })}
                title="清空方框"
              >
                <Trash2 size={11} aria-hidden="true" />
                <span>清空</span>
              </button>
              <button
                type="button"
                className="recite-card-mini-btn"
                onClick={() => dispatch({ type: 'REMEMORIZE_LINE' })}
                title="重新倒计时记忆本行"
              >
                <RotateCcw size={11} aria-hidden="true" />
                <span>重记</span>
              </button>
            </>
          )}

          {session.phase === 'correct' && (
            <span className="recite-status-pill is-correct" role="status">
              <Check size={13} aria-hidden="true" />
              <span>背诵正确！即将进入下一行…</span>
            </span>
          )}
        </div>
      </div>

      {/* Main Flashcard Body — Native Parallel/Stacked Verse OR Masked Face OR Drag-and-Drop Recall */}
      <div className="inplace-recite-body">
        {session.phase === 'completed' ? (
          <div id="recite-completed-banner" className="recite-completed-banner is-inplace" role="status">
            <div className="recite-completed-icon" aria-hidden="true">
              <Trophy size={24} />
            </div>
            <div className="recite-completed-copy">
              <h3>全篇背诵通关！</h3>
              <p>
                已完成当前经咒全部背诵挑战
                {session.wrongAttemptCount === 0
                  ? ' · 一次全对，功德圆满！'
                  : ` · 累计纠错 ${session.wrongAttemptCount} 次`}
              </p>
            </div>
            <div className="recite-completed-actions">
              <button
                id="recite-restart-all-btn"
                type="button"
                className="recite-primary-btn"
                onClick={onRestartAll}
              >
                <RotateCcw size={14} aria-hidden="true" />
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
        ) : session.phase === 'paused' ? (
          <div id="recite-paused-mask" className="recite-card-masked is-inplace" role="status">
            <div className="recite-masked-icon" aria-hidden="true">
              <EyeOff size={22} />
            </div>
            <div className="recite-masked-title">
              {session.pausedFrom === 'memorizing'
                ? '倒计时已停止 · 本行内容已隐藏'
                : '背诵已暂停 · 作答区已遮蔽'}
            </div>
            <p className="recite-masked-desc">
              {session.pausedFrom === 'memorizing'
                ? `剩余记忆时间 ${formatRecitationCountdown(session.remainingMs)}，点击「开始背诵」后内容重新出现并继续倒计时`
                : '点击「开始背诵」恢复本行拖字作答'}
            </p>
            <button
              type="button"
              className="recite-primary-btn"
              onClick={() => dispatch({ type: 'START_OR_RESUME', totalLines })}
            >
              <Play size={14} fill="currentColor" aria-hidden="true" />
              <span>开始背诵</span>
            </button>
          </div>
        ) : session.phase === 'recalling' && activeCard ? (
          <div id="recite-recall-board" className="recite-recall-board is-inplace">
            <div
              className={`recite-slots-grid ${session.lastCheckHadError ? 'has-error-shake' : ''}`}
              role="group"
              aria-label="记忆拼字方框"
            >
              {activeCard.tokens.map((expectedTok, slotIdx) => {
                const placed = session.slots[slotIdx] ?? null;
                const isHoverTarget =
                  Boolean(dragVisual?.hasMoved) && dragVisual?.hoverSlotIndex === slotIdx;
                const isBeingDragged =
                  Boolean(dragVisual?.hasMoved) &&
                  dragVisual?.source.kind === 'slot' &&
                  dragVisual.source.slotIndex === slotIdx;
                const showEval = Boolean(answerEval?.isComplete);
                const isSlotWrong =
                  showEval && Boolean(answerEval?.wrongIndices.includes(slotIdx));
                const isSlotRight =
                  showEval && Boolean(answerEval?.rightIndices.includes(slotIdx));

                return (
                  <div
                    key={`slot-${activeCard.lineIndex}-${slotIdx}`}
                    ref={(el) => {
                      slotRefs.current[slotIdx] = el;
                    }}
                    id={`recite-slot-${slotIdx}`}
                    data-recite-slot-idx={slotIdx}
                    data-slot-filled={placed ? 'true' : 'false'}
                    className={[
                      'recite-drop-slot',
                      placed ? 'is-filled' : 'is-empty',
                      isHoverTarget ? 'is-drop-over' : '',
                      isSlotWrong ? 'is-slot-wrong' : '',
                      isSlotRight ? 'is-slot-right' : '',
                      scriptClass,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    aria-label={`第 ${slotIdx + 1} 格${placed ? `：已填入 ${placed.text}` : '（空）'}`}
                  >
                    <span className="recite-slot-num" aria-hidden="true">
                      {slotIdx + 1}
                    </span>
                    {placed ? (
                      <button
                        type="button"
                        draggable={false}
                        className={`recite-placed-tile ${isBeingDragged ? 'is-drag-source' : ''} ${scriptClass}`}
                        onPointerDown={(e) =>
                          startTilePointerDrag(e, placed, {
                            kind: 'slot',
                            slotIndex: slotIdx,
                          })
                        }
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Backspace' ||
                            e.key === 'Delete' ||
                            e.key === 'Enter'
                          ) {
                            e.preventDefault();
                            dispatch({ type: 'REMOVE_FROM_SLOT', slotIndex: slotIdx });
                          }
                        }}
                        title="拖动可互换位置，轻点退回下方字池"
                      >
                        {renderTokenGlyph(placed.text, scriptId)}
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
            </div>

            {session.lastCheckHadError && answerEval && !answerEval.isAllCorrect && (
              <div className="recite-error-feedback" role="alert">
                <Flame size={13} aria-hidden="true" />
                <span>
                  还有 {answerEval.wrongIndices.length}{' '}
                  处位置不对（红框标出），请拖动互换或轻点退回重试
                </span>
              </div>
            )}

            <div className="recite-bank-divider">
              <span>凭记忆拖动下方打乱的字进入上方方框（轻点也可顺序快填）</span>
            </div>

            <div
              id="recite-tile-bank"
              className="recite-bank-grid"
              role="group"
              aria-label="打乱的候选字"
            >
              {session.bankTiles.map((tile) => {
                const isPlaced = placedTileIdSet.has(tile.tileId);
                const isBeingDragged =
                  Boolean(dragVisual?.hasMoved) &&
                  dragVisual?.source.kind === 'bank' &&
                  dragVisual.tile.tileId === tile.tileId;

                return (
                  <button
                    key={tile.tileId}
                    type="button"
                    draggable={false}
                    disabled={isPlaced}
                    data-bank-tile-id={tile.tileId}
                    data-tile-placed={isPlaced ? 'true' : 'false'}
                    className={[
                      'recite-bank-tile',
                      isPlaced ? 'is-available is-used' : 'is-available',
                      isBeingDragged ? 'is-drag-source' : '',
                      scriptClass,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onPointerDown={(e) => {
                      if (isPlaced) return;
                      startTilePointerDrag(e, tile, { kind: 'bank' });
                    }}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && !isPlaced) {
                        e.preventDefault();
                        dispatch({
                          type: 'PLACE_TILE_IN_NEXT_EMPTY',
                          tileId: tile.tileId,
                          activeCard,
                        });
                      }
                    }}
                    aria-label={`候选字 ${tile.text}${isPlaced ? '（已填入）' : ''}`}
                  >
                    {renderTokenGlyph(tile.text, scriptId)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          /* Native Original Focal Verse Content (`idle`, `memorizing`, or `correct`) */
          <div className={`inplace-recite-native-face ${session.phase === 'correct' ? 'is-celebrate' : ''}`}>
            {children}
          </div>
        )}
      </div>

      {/* Floating Drag Ghost */}
      {dragVisual?.hasMoved && (
        <div
          className={`recite-drag-ghost ${scriptClass}`}
          data-theme-mode={theme}
          style={{
            left: `${dragVisual.currentX}px`,
            top: `${dragVisual.currentY}px`,
          }}
          aria-hidden="true"
        >
          {renderTokenGlyph(dragVisual.tile.text, scriptId)}
        </div>
      )}
    </div>
  );
};
