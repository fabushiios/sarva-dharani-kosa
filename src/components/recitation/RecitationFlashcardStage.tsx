import '../../styles/mobileProgressBar.css';
import '../../styles/recitation.css';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Flame,
  Minus,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Trophy,
  Volume2,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { TheaterStageLayerFlags } from '../../core/theater/theaterInterlinear';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import { TIBETAN_CHAR_RE } from '../../core/tibetan/tibetanTextCleaner';
import {
  DEFAULT_RECITATION_SETTINGS,
  RECITATION_AUTO_ADVANCE_DELAY_MS,
  RECITATION_MAX_SECONDS,
  RECITATION_MAX_UNITS,
  RECITATION_MIN_SECONDS,
  RECITATION_MIN_UNITS,
  RECITATION_SCRIPT_DEFS,
  RECITATION_SPEED_PRESETS,
  RECITATION_UNITS_PRESETS,
  buildRecitationFlashcards,
  clampRecitationSeconds,
  clampRecitationUnits,
  createInitialRecitationSession,
  createScrambledTiles,
  evaluateRecitationAnswer,
  findCardIndexForTokenOffset,
  formatCountdownSpeedLabel,
  formatRecitationCountdown,
  isActiveFlashcardContentVisible,
  recitationSessionReducer,
  resolveAvailableRecitationScripts,
  resolveDefaultRecitationScript,
  type RecitationBankTile,
  type RecitationLineCard,
  type RecitationPhase,
  type RecitationScriptId,
  type RecitationSessionState,
  type RecitationSettings,
} from '../../core/recitation/recitationEngine';
import {
  loadRecitationSettings,
  saveRecitationSettings,
} from '../../services/storage/storageService';
import { PhoneticText } from '../common/PhoneticText';

export interface RecitationFlashcardStageProps {
  entry: DharaniEntry;
  theme: 'light' | 'dark';
  variant?: 'theater' | 'reader';
  stageLayers?: Partial<TheaterStageLayerFlags>;
  onPlayVerse?: (verseArrayIdx: number) => void;
  onExitRecitation?: () => void;
  /** Optional deterministic overrides for unit/SSR tests */
  initialPhaseOverride?: RecitationPhase;
  initialSettingsOverride?: Partial<RecitationSettings>;
  initialScriptOverride?: RecitationScriptId;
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

const MAX_FULL_DECK_CARDS = 64;
const DECK_WINDOW_BEFORE = 12;
const DRAG_ACTIVATION_PX = 6;

function renderTokenGlyph(text: string, scriptId: RecitationScriptId): React.ReactNode {
  if (scriptId === 'phonetic') {
    return <PhoneticText text={text} />;
  }
  return text;
}

function formatCardVerseLabel(card: RecitationLineCard): string {
  if (card.verseNumbers.length === 0) return '';
  if (card.verseNumbers.length === 1) return `第${card.verseNumbers[0]}句`;
  return `第${card.verseNumbers[0]}–${card.verseNumbers[card.verseNumbers.length - 1]}句`;
}

export const RecitationFlashcardStage: React.FC<RecitationFlashcardStageProps> = ({
  entry,
  theme,
  variant = 'theater',
  stageLayers,
  onPlayVerse,
  onExitRecitation,
  initialPhaseOverride,
  initialSettingsOverride,
  initialScriptOverride,
}) => {
  const [settings, setSettings] = useState<RecitationSettings>(() => {
    const stored = loadRecitationSettings();
    if (!initialSettingsOverride) return stored;
    return {
      unitsPerLine: clampRecitationUnits(
        initialSettingsOverride.unitsPerLine ?? stored.unitsPerLine
      ),
      useOriginalVerses:
        initialSettingsOverride.useOriginalVerses ?? stored.useOriginalVerses,
      countdownSeconds: clampRecitationSeconds(
        initialSettingsOverride.countdownSeconds ?? stored.countdownSeconds
      ),
    };
  });

  const availableScripts = useMemo(
    () => resolveAvailableRecitationScripts(entry),
    [entry]
  );

  const [selectedScript, setSelectedScript] = useState<RecitationScriptId>(() => {
    if (initialScriptOverride && availableScripts.includes(initialScriptOverride)) {
      return initialScriptOverride;
    }
    return (
      resolveDefaultRecitationScript(entry, null, stageLayers) ??
      availableScripts[0] ??
      'phonetic'
    );
  });

  // Keep selected script valid when switching mantras
  useEffect(() => {
    if (availableScripts.length === 0) return;
    if (!availableScripts.includes(selectedScript)) {
      const next =
        resolveDefaultRecitationScript(entry, null, stageLayers) ?? availableScripts[0];
      if (next) setSelectedScript(next);
    }
  }, [availableScripts, selectedScript, entry, stageLayers]);

  const effectiveScript: RecitationScriptId = availableScripts.includes(selectedScript)
    ? selectedScript
    : availableScripts[0] ?? 'phonetic';

  const cards = useMemo(
    () =>
      buildRecitationFlashcards(entry, effectiveScript, {
        unitsPerLine: settings.unitsPerLine,
        useOriginalVerses: settings.useOriginalVerses,
      }),
    [entry, effectiveScript, settings.unitsPerLine, settings.useOriginalVerses]
  );

  const [session, dispatch] = useReducer(
    recitationSessionReducer,
    undefined,
    (): RecitationSessionState => {
      const base = createInitialRecitationSession(settings.countdownSeconds, 0);
      if (!initialPhaseOverride || cards.length === 0) return base;
      const firstCard = cards[0];
      if (initialPhaseOverride === 'memorizing') {
        return { ...base, phase: 'memorizing' };
      }
      if (initialPhaseOverride === 'paused') {
        return {
          ...base,
          phase: 'paused',
          pausedFrom: 'memorizing',
          remainingMs: Math.round(base.totalDurationMs * 0.6),
        };
      }
      if (initialPhaseOverride === 'recalling') {
        const scrambled = createScrambledTiles(firstCard.tokens, () => 0.37);
        return {
          ...base,
          phase: 'recalling',
          remainingMs: 0,
          bankTiles: scrambled,
          slots: new Array<RecitationBankTile | null>(firstCard.tokens.length).fill(null),
        };
      }
      if (initialPhaseOverride === 'completed') {
        return {
          ...base,
          phase: 'completed',
          completedLines: cards.map((c) => c.lineIndex),
        };
      }
      return base;
    }
  );

  const activeCard = cards[session.activeLineIndex] ?? null;
  const activeCardRef = useRef<RecitationLineCard | null>(activeCard);
  activeCardRef.current = activeCard;
  const cardsLenRef = useRef<number>(cards.length);
  cardsLenRef.current = cards.length;

  // Track previous identity so entry/script/chunk changes reset smoothly without losing position on chunk resize
  const prevDeckKeyRef = useRef<string>(
    `${entry.id}|${effectiveScript}|${settings.unitsPerLine}|${settings.useOriginalVerses ? 1 : 0}`
  );
  const lastTokenOffsetRef = useRef<number>(0);
  if (activeCard) {
    lastTokenOffsetRef.current = activeCard.startTokenOffset;
  }

  useEffect(() => {
    const nextKey = `${entry.id}|${effectiveScript}|${settings.unitsPerLine}|${settings.useOriginalVerses ? 1 : 0}`;
    if (prevDeckKeyRef.current === nextKey) return;
    const prevParts = prevDeckKeyRef.current.split('|');
    const sameEntryAndScript = prevParts[0] === entry.id && prevParts[1] === effectiveScript;
    prevDeckKeyRef.current = nextKey;

    const mappedIdx = sameEntryAndScript
      ? findCardIndexForTokenOffset(cards, lastTokenOffsetRef.current)
      : 0;
    dispatch({
      type: 'RESET_FOR_NEW_CARDS',
      nextActiveLineIndex: mappedIdx,
      totalLines: cards.length,
    });
  }, [entry.id, effectiveScript, settings.unitsPerLine, settings.useOriginalVerses, cards]);

  // Sync countdown speed changes into reducer immediately
  useEffect(() => {
    dispatch({ type: 'SET_DURATION', countdownSeconds: settings.countdownSeconds });
  }, [settings.countdownSeconds]);

  // Persist user settings cleanly
  const updateSettings = useCallback((patch: Partial<RecitationSettings>) => {
    setSettings((prev) => {
      const next: RecitationSettings = {
        unitsPerLine: clampRecitationUnits(patch.unitsPerLine ?? prev.unitsPerLine),
        useOriginalVerses: patch.useOriginalVerses ?? prev.useOriginalVerses,
        countdownSeconds: clampRecitationSeconds(
          patch.countdownSeconds ?? prev.countdownSeconds
        ),
      };
      saveRecitationSettings(next);
      return next;
    });
  }, []);

  // Wall-clock precision countdown loop when phase === 'memorizing'
  useEffect(() => {
    if (session.phase !== 'memorizing' || !activeCardRef.current) return;
    let rafId: number | null = null;
    let lastTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let accumDelta = 0;

    const step = (now: number) => {
      const dt = Math.max(0, Math.min(250, now - lastTs));
      lastTs = now;
      accumDelta += dt;
      if (accumDelta >= 45) {
        const sendDelta = accumDelta;
        accumDelta = 0;
        dispatch({
          type: 'TICK',
          deltaMs: sendDelta,
          activeCard: activeCardRef.current,
        });
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [session.phase, session.activeLineIndex]);

  // Auto-advance to the next line's countdown after answering correctly
  useEffect(() => {
    if (session.phase !== 'correct') return;
    const timer = window.setTimeout(() => {
      dispatch({ type: 'ADVANCE_AFTER_CORRECT', totalLines: cardsLenRef.current });
    }, RECITATION_AUTO_ADVANCE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [session.phase, session.activeLineIndex]);

  // Auto-scroll active flashcard smoothly into the center of the deck
  const cardElRefs = useRef<Map<number, HTMLElement>>(new Map());
  useEffect(() => {
    const el = cardElRefs.current.get(session.activeLineIndex);
    if (el && typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        // jsdom / non-scrolling fallback
      }
    }
  }, [session.activeLineIndex, session.phase]);

  // Keyboard shortcut: Space toggles Start / Stop when not typing in an input
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (ev.code === 'Space' && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault();
        if (session.phase === 'memorizing' || session.phase === 'recalling') {
          dispatch({ type: 'STOP_PAUSE' });
        } else if (cardsLenRef.current > 0) {
          dispatch({ type: 'START_OR_RESUME', totalLines: cardsLenRef.current });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session.phase]);

  // Cross-device Pointer Events drag-and-drop (Mouse + Trackpad + Touch)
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

  const canInteractRecall =
    session.phase === 'recalling' ||
    (session.phase === 'paused' && session.pausedFrom === 'recalling');

  // Cancel any active drag if phase leaves recallable state
  useEffect(() => {
    if (!canInteractRecall && activeDragRef.current) {
      dragListenersCleanupRef.current?.();
      dragListenersCleanupRef.current = null;
      activeDragRef.current = null;
      setDragVisual(null);
    }
  }, [canInteractRecall]);

  const startTilePointerDrag = useCallback(
    (
      e: React.PointerEvent,
      tile: RecitationBankTile,
      source: { kind: 'bank' } | { kind: 'slot'; slotIndex: number }
    ) => {
      if (!canInteractRecall) return;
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
          // Crisp single tap / click shortcut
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
    [canInteractRecall, findDropSlotAtPoint]
  );

  // Compute placed tile IDs & live answer evaluation
  const placedTileIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const slot of session.slots) {
      if (slot) s.add(slot.tileId);
    }
    return s;
  }, [session.slots]);

  const answerEval = useMemo(() => {
    const showRecallEval =
      session.phase === 'recalling' ||
      session.phase === 'correct' ||
      (session.phase === 'paused' && session.pausedFrom === 'recalling');
    if (!activeCard || !showRecallEval) {
      return null;
    }
    return evaluateRecitationAnswer(session.slots, activeCard.tokens);
  }, [activeCard, session.phase, session.pausedFrom, session.slots]);

  const completedLineSet = useMemo(
    () => new Set(session.completedLines),
    [session.completedLines]
  );

  const displayTitle = useMemo(
    () => extractReaderDisplayTitle(entry.titleZh),
    [entry.titleZh]
  );

  const isRunningActive = session.phase === 'memorizing' || session.phase === 'recalling';
  const showActiveContent = isActiveFlashcardContentVisible(session);
  const progressPct =
    cards.length > 0 ? Math.round((session.completedLines.length / cards.length) * 100) : 0;
  const countdownRatio =
    session.totalDurationMs > 0
      ? Math.max(0, Math.min(1, session.remainingMs / session.totalDurationMs))
      : 0;

  // Smart deck windowing so even 400+ line dhāraṇīs stay 60fps
  const [expandedAllCards, setExpandedAllCards] = useState(false);
  useEffect(() => {
    setExpandedAllCards(false);
  }, [entry.id, effectiveScript, settings.unitsPerLine, settings.useOriginalVerses]);

  const visibleDeckSlice = useMemo(() => {
    const visibleEnd = Math.min(cards.length, session.activeLineIndex + 1);
    if (expandedAllCards || visibleEnd <= MAX_FULL_DECK_CARDS) {
      return { start: 0, end: visibleEnd, items: cards.slice(0, visibleEnd) };
    }
    const start = Math.max(0, session.activeLineIndex - DECK_WINDOW_BEFORE);
    return { start, end: visibleEnd, items: cards.slice(start, visibleEnd) };
  }, [cards, expandedAllCards, session.activeLineIndex]);

  const handlePrimaryStartStop = useCallback(() => {
    if (cards.length === 0) return;
    if (session.phase === 'memorizing' || session.phase === 'recalling') {
      dispatch({ type: 'STOP_PAUSE' });
    } else {
      dispatch({ type: 'START_OR_RESUME', totalLines: cards.length });
    }
  }, [cards.length, session.phase]);

  const handleStepLine = useCallback(
    (delta: number) => {
      if (cards.length <= 1) return;
      const next = Math.max(0, Math.min(cards.length - 1, session.activeLineIndex + delta));
      dispatch({
        type: 'SELECT_LINE',
        lineIndex: next,
        totalLines: cards.length,
        autoStart: false,
      });
    },
    [cards.length, session.activeLineIndex]
  );

  const isTibetanCard =
    effectiveScript === 'siddham' &&
    Boolean(activeCard?.tokens.some((t) => TIBETAN_CHAR_RE.test(t.text)));
  const scriptClass =
    effectiveScript === 'siddham'
      ? isTibetanCard
        ? 'is-script-tibetan tibetan-glyph'
        : 'is-script-siddham siddham-glyph'
      : effectiveScript === 'devanagari'
        ? 'is-script-devanagari'
        : effectiveScript === 'iast'
          ? 'is-script-iast'
          : effectiveScript === 'classical'
            ? 'is-script-classical'
            : 'is-script-phonetic';

  const stopBubble = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  return (
    <div
      id="recitation-flashcard-stage"
      className={`recite-stage-shell is-variant-${variant}`}
      data-theme-mode={theme}
      data-recite-phase={session.phase}
      data-recite-script={effectiveScript}
      data-recite-units={settings.useOriginalVerses ? 'verse' : settings.unitsPerLine}
      data-recite-seconds={settings.countdownSeconds}
      onClick={stopBubble}
      onTouchStart={stopBubble}
      onTouchMove={stopBubble}
      onTouchEnd={stopBubble}
      onWheel={stopBubble}
    >
      {/* 1. Compact Header: Title, Progress & Script Switcher */}
      <div className="recite-stage-header">
        <div className="recite-header-info">
          <div className="recite-header-title-row">
            <span className="recite-mode-badge">
              <Sparkles size={12} aria-hidden="true" />
              <span>闪卡背诵</span>
            </span>
            <h2 className="recite-entry-title" title={displayTitle.shortTitle}>
              {displayTitle.shortTitle}
            </h2>
            <span className="recite-progress-pill" aria-live="polite">
              已背 {session.completedLines.length} / {cards.length} 行
            </span>
          </div>
          <div className="recite-master-progress-track" aria-hidden="true">
            <div
              className="recite-master-progress-fill"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        <div className="recite-header-tools">
          {availableScripts.length > 1 && (
            <div className="recite-script-pills" role="radiogroup" aria-label="选择背诵文字层">
              {availableScripts.map((sid) => {
                const def = RECITATION_SCRIPT_DEFS.find((d) => d.id === sid)!;
                const active = sid === effectiveScript;
                return (
                  <button
                    key={sid}
                    id={`recite-script-btn-${sid}`}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`recite-script-pill ${active ? 'is-active' : ''}`}
                    onClick={() => setSelectedScript(sid)}
                  >
                    {def.shortLabelZh}
                  </button>
                );
              })}
            </div>
          )}

          {onPlayVerse && activeCard && (
            <button
              id="recite-audition-verse-btn"
              type="button"
              className="recite-audition-btn"
              onClick={() => onPlayVerse(activeCard.verseIdx)}
              title="试听当前行对应的 48kHz 梵音"
            >
              <Volume2 size={13} aria-hidden="true" />
              <span>听音</span>
            </button>
          )}
        </div>
      </div>

      {/* 2. Scrollable Flashcard Deck — Every Line Becomes a Flashcard */}
      <div className="recite-deck-scroll" role="region" aria-label="逐行闪卡背诵区">
        {cards.length === 0 ? (
          <div className="recite-empty-state">
            <p>当前经咒暂无可用于背诵的文字内容。</p>
            {onExitRecitation && (
              <button type="button" className="recite-primary-btn" onClick={onExitRecitation}>
                返回阅读
              </button>
            )}
          </div>
        ) : (
          <div className="recite-deck-list">
            {session.phase === 'completed' && (
              <div id="recite-completed-banner" className="recite-completed-banner" role="status">
                <div className="recite-completed-icon" aria-hidden="true">
                  <Trophy size={26} />
                </div>
                <div className="recite-completed-copy">
                  <h3>全篇闪卡背诵通关！</h3>
                  <p>
                    已完成全部 <strong>{cards.length}</strong> 行记忆挑战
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
                    onClick={() =>
                      dispatch({
                        type: 'RESTART_ALL',
                        totalLines: cards.length,
                        autoStart: true,
                      })
                    }
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>再背一遍</span>
                  </button>
                  {onExitRecitation && (
                    <button
                      type="button"
                      className="recite-secondary-btn"
                      onClick={onExitRecitation}
                    >
                      退出背诵
                    </button>
                  )}
                </div>
              </div>
            )}

            {visibleDeckSlice.start > 0 && (
              <button
                type="button"
                className="recite-window-expand-btn"
                onClick={() => setExpandedAllCards(true)}
              >
                上方还有 {visibleDeckSlice.start} 行闪卡 · 点击展开全部 {cards.length} 行
              </button>
            )}

            {visibleDeckSlice.items.map((card) => {
              const isActive = card.lineIndex === session.activeLineIndex;
              const isDone = completedLineSet.has(card.lineIndex);
              const isSessionActive =
                session.phase === 'memorizing' ||
                session.phase === 'paused' ||
                session.phase === 'recalling' ||
                session.phase === 'correct';
              const isUpcomingVeiled =
                !isActive && !isDone && isSessionActive && card.lineIndex > session.activeLineIndex;
              const verseLabel = formatCardVerseLabel(card);

              // Active card's visual state
              const isActiveMemorizing = isActive && session.phase === 'memorizing';
              const isActivePaused = isActive && session.phase === 'paused';
              const isActiveRecalling = isActive && session.phase === 'recalling';
              const isActiveCorrect = isActive && session.phase === 'correct';
              const isActiveIdle = isActive && session.phase === 'idle';

              return (
                <article
                  key={`flashcard-${card.lineIndex}-${card.tokens[0]?.id ?? 'empty'}`}
                  ref={(el) => {
                    if (el) cardElRefs.current.set(card.lineIndex, el);
                    else cardElRefs.current.delete(card.lineIndex);
                  }}
                  id={`recite-card-${card.lineIndex}`}
                  className={[
                    'recite-flashcard',
                    isActive ? 'is-active' : 'is-inactive',
                    isDone ? 'is-mastered' : '',
                    isActiveMemorizing ? 'is-memorizing' : '',
                    isActivePaused ? 'is-paused' : '',
                    isActiveRecalling ? 'is-recalling' : '',
                    isActiveCorrect ? 'is-correct' : '',
                    isUpcomingVeiled ? 'is-veiled' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-line-index={card.lineIndex}
                  data-card-state={
                    isActive ? session.phase : isDone ? 'done' : isUpcomingVeiled ? 'veiled' : 'idle'
                  }
                  onClick={() => {
                    if (!isActive) {
                      dispatch({
                        type: 'SELECT_LINE',
                        lineIndex: card.lineIndex,
                        totalLines: cards.length,
                        autoStart: false,
                      });
                    }
                  }}
                >
                  {/* Top Countdown Progress Strip on Active Card */}
                  {(isActiveMemorizing || (isActivePaused && session.pausedFrom === 'memorizing')) && (
                    <div className="recite-card-timer-bar" aria-hidden="true">
                      <div
                        className={`recite-card-timer-fill ${isActivePaused ? 'is-paused' : ''} ${countdownRatio <= 0.28 ? 'is-urgent' : ''}`}
                        style={{ width: `${(countdownRatio * 100).toFixed(2)}%` }}
                      />
                    </div>
                  )}

                  {/* Flashcard Header */}
                  <div className="recite-card-head">
                    <div className="recite-card-meta">
                      <span className="recite-card-line-badge">第 {card.lineIndex + 1} 行</span>
                      {verseLabel && <span className="recite-card-verse-ref">{verseLabel}</span>}
                      <span className="recite-card-count-chip">{card.tokens.length} 字</span>
                    </div>

                    <div className="recite-card-status">
                      {isActiveMemorizing && (
                        <>
                          <span
                            id="recite-countdown-badge"
                            className={`recite-timer-pill ${countdownRatio <= 0.28 ? 'is-urgent' : ''}`}
                            aria-live="off"
                          >
                            <Timer size={13} aria-hidden="true" />
                            <span>{formatRecitationCountdown(session.remainingMs)}</span>
                          </span>
                          <button
                            type="button"
                            className="recite-card-action-btn is-stop"
                            onClick={(e) => {
                              e.stopPropagation();
                              dispatch({ type: 'STOP_PAUSE' });
                            }}
                          >
                            <Square size={11} fill="currentColor" aria-hidden="true" />
                            <span>停止</span>
                          </button>
                        </>
                      )}

                      {isActivePaused && (
                        <>
                          <span className="recite-status-pill is-paused">
                            <EyeOff size={12} aria-hidden="true" />
                            <span>
                              {session.pausedFrom === 'memorizing'
                                ? `已暂停 · 剩 ${formatRecitationCountdown(session.remainingMs)}`
                                : '已暂停作答'}
                            </span>
                          </span>
                          <button
                            type="button"
                            className="recite-card-action-btn is-start"
                            onClick={(e) => {
                              e.stopPropagation();
                              dispatch({ type: 'START_OR_RESUME', totalLines: cards.length });
                            }}
                          >
                            <Play size={11} fill="currentColor" aria-hidden="true" />
                            <span>继续背诵</span>
                          </button>
                        </>
                      )}

                      {isActiveRecalling && (
                        <>
                          <span className="recite-status-pill is-recalling">
                            拖字入框 {answerEval?.filledCount ?? 0}/{card.tokens.length}
                          </span>
                          <button
                            type="button"
                            className="recite-card-mini-btn"
                            title="清空已填方框"
                            onClick={(e) => {
                              e.stopPropagation();
                              dispatch({ type: 'CLEAR_SLOTS' });
                            }}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                            <span>清空</span>
                          </button>
                          <button
                            type="button"
                            className="recite-card-mini-btn"
                            title="重新倒计时记忆本行"
                            onClick={(e) => {
                              e.stopPropagation();
                              dispatch({ type: 'REMEMORIZE_LINE' });
                            }}
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                            <span>重记</span>
                          </button>
                        </>
                      )}

                      {isActiveCorrect && (
                        <span className="recite-status-pill is-correct" role="status">
                          <Check size={13} aria-hidden="true" />
                          <span>回答正确！即将进入下一行…</span>
                        </span>
                      )}

                      {isActiveIdle && (
                        <button
                          id="recite-card-start-btn"
                          type="button"
                          className="recite-card-action-btn is-start"
                          onClick={(e) => {
                            e.stopPropagation();
                            dispatch({ type: 'START_OR_RESUME', totalLines: cards.length });
                          }}
                        >
                          <Play size={11} fill="currentColor" aria-hidden="true" />
                          <span>开始背诵</span>
                        </button>
                      )}

                      {!isActive && isDone && (
                        <span className="recite-status-pill is-done">
                          <Check size={12} aria-hidden="true" />
                          <span>已背过</span>
                        </span>
                      )}

                      {!isActive && !isDone && (
                        <span className="recite-status-pill is-waiting">
                          {isUpcomingVeiled ? '待背诵' : '点击选中'}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Flashcard Body */}
                  <div className="recite-card-body">
                    {/* Case A: Active Card PAUSED BEFORE countdown ends -> Strictly HIDE content (Anti-Peek!) */}
                    {isActivePaused && session.pausedFrom === 'memorizing' ? (
                      <div id="recite-paused-mask" className="recite-card-masked" role="status">
                        <div className="recite-masked-icon" aria-hidden="true">
                          <EyeOff size={22} />
                        </div>
                        <div className="recite-masked-title">
                          倒计时已停止 · 本行内容已隐藏
                        </div>
                        <p className="recite-masked-desc">
                          剩余记忆时间 {formatRecitationCountdown(session.remainingMs)}
                          ，点击「开始背诵」后内容重新出现并继续倒计时
                        </p>
                        <button
                          type="button"
                          className="recite-primary-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            dispatch({ type: 'START_OR_RESUME', totalLines: cards.length });
                          }}
                        >
                          <Play size={14} fill="currentColor" aria-hidden="true" />
                          <span>开始背诵</span>
                        </button>
                      </div>
                    ) : /* Case B: Active Card RECALLING (including post-countdown pause — never hides boxes/tiles!) */
                    isActiveRecalling || (isActivePaused && session.pausedFrom === 'recalling') ? (
                      <div id="recite-recall-board" className="recite-recall-board">
                        <div
                          className={`recite-slots-grid ${session.lastCheckHadError ? 'has-error-shake' : ''}`}
                          role="group"
                          aria-label="记忆拼字方框"
                        >
                          {card.tokens.map((expectedTok, slotIdx) => {
                            const placed = session.slots[slotIdx] ?? null;
                            const isHoverTarget =
                              Boolean(dragVisual?.hasMoved) &&
                              dragVisual?.hoverSlotIndex === slotIdx;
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
                                key={`slot-${card.lineIndex}-${slotIdx}`}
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
                                        dispatch({
                                          type: 'REMOVE_FROM_SLOT',
                                          slotIndex: slotIdx,
                                        });
                                      }
                                    }}
                                    title="拖动可互换位置，轻点可退回下方字池"
                                  >
                                    {renderTokenGlyph(placed.text, effectiveScript)}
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
                          <span>拖动下方打乱的字进入上方方框（轻点可顺序快填）</span>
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
                                  isPlaced ? 'is-used' : 'is-available',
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
                                {renderTokenGlyph(tile.text, effectiveScript)}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : /* Case C: Upcoming Veiled Flashcard while session is active */
                    isUpcomingVeiled ? (
                      <div className="recite-card-veiled-strip" aria-label="待背诵闪卡（背面朝上）">
                        <span className="recite-veiled-dots" aria-hidden="true">
                          {card.tokens.map((tok) => (
                            <span key={tok.id} className="recite-veiled-box" />
                          ))}
                        </span>
                        <span className="recite-veiled-caption">背面朝上 · 完成当前行后自动翻开</span>
                      </div>
                    ) : (
                      /* Case D: Visible Flashcard Face (idle, memorizing, correct celebration, or mastered card) */
                      <div
                        className={`recite-card-front-tokens ${isActiveMemorizing ? 'is-hero-memorize' : ''} ${isActiveCorrect ? 'is-celebrate' : ''} ${scriptClass}`}
                        data-content-visible={isActive ? (showActiveContent ? 'true' : 'false') : 'true'}
                      >
                        {card.tokens.map((tok, tIdx) => (
                          <span
                            key={tok.id}
                            className={`recite-front-token is-rb-tint-${tIdx % 8} ${scriptClass}`}
                          >
                            {renderTokenGlyph(tok.text, effectiveScript)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* 3. Bottom Control & Settings Dock (Start/Stop + 每行内容多少 + 倒计时速度) */}
      <div
        id="recite-bottom-dock"
        className="recite-bottom-dock"
        role="region"
        aria-label="背诵控制与参数设置"
      >
        <div
          id="recite-dock-progress-bar"
          className="recite-dock-progress-track"
          role="progressbar"
          aria-label="背诵总进度"
          aria-valuemin={0}
          aria-valuemax={Math.max(1, cards.length)}
          aria-valuenow={Math.min(cards.length, session.activeLineIndex + 1)}
        >
          <span
            className="recite-dock-progress-fill"
            style={{
              width: `${
                cards.length > 0
                  ? Math.min(
                      100,
                      Math.max(
                        6,
                        Math.round(
                          ((session.activeLineIndex +
                            (session.phase === 'correct' || session.phase === 'completed'
                              ? 1
                              : 0.25)) /
                            cards.length) *
                            100
                        )
                      )
                    )
                  : 0
              }%`,
            }}
          />
        </div>
        <div className="recite-dock-primary">
          <button
            id="recite-start-stop-btn"
            type="button"
            disabled={cards.length === 0}
            className={`recite-main-action-btn ${isRunningActive ? 'is-stop' : 'is-start'}`}
            onClick={handlePrimaryStartStop}
          >
            {isRunningActive ? (
              <>
                <Square size={14} fill="currentColor" aria-hidden="true" />
                <span>停止</span>
              </>
            ) : session.phase === 'paused' ? (
              <>
                <Play size={14} fill="currentColor" aria-hidden="true" />
                <span>
                  开始背诵
                  {session.pausedFrom === 'memorizing'
                    ? ` (${formatRecitationCountdown(session.remainingMs)})`
                    : ''}
                </span>
              </>
            ) : (
              <>
                <Play size={14} fill="currentColor" aria-hidden="true" />
                <span>{session.phase === 'completed' ? '重新背诵' : '开始背诵'}</span>
              </>
            )}
          </button>

          {cards.length > 0 && (
            <div className="recite-line-stepper" aria-label="切换背诵行">
              <button
                id="recite-prev-line-btn"
                type="button"
                disabled={session.activeLineIndex <= 0}
                onClick={() => handleStepLine(-1)}
                aria-label="上一行"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="recite-line-counter">
                第 {session.activeLineIndex + 1} / {cards.length} 行
              </span>
              <button
                id="recite-next-line-btn"
                type="button"
                disabled={session.activeLineIndex >= cards.length - 1}
                onClick={() => handleStepLine(1)}
                aria-label="下一行"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>

        <div className="recite-dock-settings">
          {/* Setting 1: 每行内容多少 */}
          <div id="recite-setting-units" className="recite-setting-group">
            <span className="recite-setting-label">每行字数</span>
            <div className="recite-stepper-pill">
              <button
                id="recite-units-dec"
                type="button"
                disabled={!settings.useOriginalVerses && settings.unitsPerLine <= RECITATION_MIN_UNITS}
                onClick={() =>
                  updateSettings({
                    useOriginalVerses: false,
                    unitsPerLine: Math.max(RECITATION_MIN_UNITS, settings.unitsPerLine - 1),
                  })
                }
                aria-label="减少每行字数"
              >
                <Minus size={12} />
              </button>
              <span id="recite-units-value" className="recite-stepper-val">
                {settings.useOriginalVerses ? '按原句' : `${settings.unitsPerLine}字`}
              </span>
              <button
                id="recite-units-inc"
                type="button"
                disabled={!settings.useOriginalVerses && settings.unitsPerLine >= RECITATION_MAX_UNITS}
                onClick={() =>
                  updateSettings({
                    useOriginalVerses: false,
                    unitsPerLine: Math.min(RECITATION_MAX_UNITS, settings.unitsPerLine + 1),
                  })
                }
                aria-label="增加每行字数"
              >
                <Plus size={12} />
              </button>
            </div>

            <div className="recite-preset-chips" role="group" aria-label="快捷每行字数">
              {RECITATION_UNITS_PRESETS.map((n) => {
                const isSel = !settings.useOriginalVerses && settings.unitsPerLine === n;
                return (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={isSel}
                    className={`recite-preset-chip ${isSel ? 'is-selected' : ''}`}
                    onClick={() => updateSettings({ useOriginalVerses: false, unitsPerLine: n })}
                  >
                    {n}
                  </button>
                );
              })}
              {entry.verses.length > 1 && (
                <button
                  type="button"
                  aria-pressed={settings.useOriginalVerses}
                  className={`recite-preset-chip ${settings.useOriginalVerses ? 'is-selected' : ''}`}
                  onClick={() => updateSettings({ useOriginalVerses: !settings.useOriginalVerses })}
                  title="按原经咒分句每句一张闪卡"
                >
                  原句
                </button>
              )}
            </div>
          </div>

          <span className="recite-setting-sep" aria-hidden="true" />

          {/* Setting 2: 倒计时速度 */}
          <div id="recite-setting-speed" className="recite-setting-group">
            <span className="recite-setting-label">倒计时速度</span>
            <div className="recite-stepper-pill">
              <button
                id="recite-speed-dec"
                type="button"
                disabled={settings.countdownSeconds <= RECITATION_MIN_SECONDS}
                onClick={() =>
                  updateSettings({
                    countdownSeconds: Math.max(
                      RECITATION_MIN_SECONDS,
                      settings.countdownSeconds - 1
                    ),
                  })
                }
                aria-label="加快倒计时（减少1秒）"
                title="减少 1 秒（更快）"
              >
                <Minus size={12} />
              </button>
              <span id="recite-speed-value" className="recite-stepper-val is-wide">
                {formatCountdownSpeedLabel(settings.countdownSeconds)}
              </span>
              <button
                id="recite-speed-inc"
                type="button"
                disabled={settings.countdownSeconds >= RECITATION_MAX_SECONDS}
                onClick={() =>
                  updateSettings({
                    countdownSeconds: Math.min(
                      RECITATION_MAX_SECONDS,
                      settings.countdownSeconds + 1
                    ),
                  })
                }
                aria-label="放慢倒计时（增加1秒）"
                title="增加 1 秒（更慢）"
              >
                <Plus size={12} />
              </button>
            </div>

            <div className="recite-preset-chips" role="group" aria-label="快捷倒计时速度">
              {RECITATION_SPEED_PRESETS.map((preset) => {
                const isSel = settings.countdownSeconds === preset.seconds;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSel}
                    className={`recite-preset-chip ${isSel ? 'is-selected' : ''}`}
                    onClick={() => updateSettings({ countdownSeconds: preset.seconds })}
                    title={`${preset.labelZh}（每行记忆倒计时 ${preset.seconds} 秒）`}
                  >
                    {preset.labelZh}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Floating Lifted Tile Ghost while Pointer-Dragging */}
      {dragVisual?.hasMoved && (
        <div
          className={`recite-drag-ghost ${scriptClass}`}
          style={{
            left: `${dragVisual.currentX}px`,
            top: `${dragVisual.currentY}px`,
          }}
          aria-hidden="true"
        >
          {renderTokenGlyph(dragVisual.tile.text, effectiveScript)}
        </div>
      )}
    </div>
  );
};

export { DEFAULT_RECITATION_SETTINGS };
