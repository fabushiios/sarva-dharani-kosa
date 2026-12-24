import React, { useLayoutEffect, useEffect, useMemo, useRef } from 'react';
import type {
  ChantingColorThemeId,
  ChantingLineTarget,
  ChantingSyllableTarget,
} from '../../core/chanting/chantingAlignmentEngine';
import {
  buildChantedHistoryStrip,
  buildConveyorRowModel,
  pickPrimaryHistoryLayer,
  type ChantedHistoryItem,
  type ConveyorRowModel,
  type ConveyorRowSlot,
} from '../../core/chanting/chantingConveyorModel';
import {
  THEATER_SCRIPT_LAYER_DEFS,
  buildTheaterParallelColumnsLayout,
  isIastRubyOverSiddhamActive,
  resolveParallelWindowLayerPresence,
  type TheaterParallelColumnSpec,
  type TheaterScriptLayerId,
  type TheaterStageLayerFlags,
  type TheaterStageLayoutMode,
  type TheaterVerseSegment,
} from '../../core/theater/theaterInterlinear';
import type { ChantingSyllableFeedback } from '../theater/TheaterLiveFocalVerse';
import { PhoneticText } from '../common/PhoneticText';
import { SiddhamAksharaRuby } from '../common/SiddhamIastRubyText';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface ChantingConveyorStageProps {
  layoutMode: TheaterStageLayoutMode;
  layers: TheaterStageLayerFlags;
  parallelColumns?: readonly TheaterParallelColumnSpec[];
  colorTheme: ChantingColorThemeId;
  activeRowIndex: 0 | 1;
  activeTarget: ChantingLineTarget;
  activeSegment: TheaterVerseSegment;
  waitingTarget: ChantingLineTarget | null;
  waitingSegment: TheaterVerseSegment | null;
  refillTarget: ChantingLineTarget | null;
  refillSegment: TheaterVerseSegment | null;
  prevTarget: ChantingLineTarget | null;
  completedCount: number;
  lineCompleteFlash: boolean;
  activeSyllableFill: number;
  priorRefilledCountOnWaiting: number;
  syllableFeedback?: Readonly<Record<number, ChantingSyllableFeedback>>;
  onSelectActiveUnit: (unitIdx1Based: number) => void;
  onSeekSegment: (verseIdx: number, segmentIdx: number) => void;
}

function getUnitRawLayerText(
  unit: ChantingSyllableTarget | null,
  layerId: TheaterScriptLayerId
): string {
  if (!unit) return '';
  return unit.displayByLayer[layerId] || '';
}

function renderUnitGlyphContent(
  unit: ChantingSyllableTarget,
  layerId: TheaterScriptLayerId,
  text: string,
  showIastRubyOnSiddham: boolean
): React.ReactNode {
  const trimmed = text.trimStart();
  if (!trimmed) return null;
  if (layerId === 'siddham') {
    return (
      <SiddhamAksharaRuby
        glyph={trimmed}
        fallbackIast={unit.iastRaw}
        enabled={showIastRubyOnSiddham}
      />
    );
  }
  if (layerId === 'phonetic') {
    return <PhoneticText text={trimmed} />;
  }
  return trimmed;
}

function getLayerRoleClass(
  layerId: TheaterScriptLayerId,
  showIastRubyOnSiddham: boolean
): string {
  if (layerId === 'siddham') {
    return `siddham-glyph theater-focal-siddham${showIastRubyOnSiddham ? ' has-iast-ruby' : ''}`;
  }
  if (layerId === 'phonetic') return 'theater-focal-phonetic';
  if (layerId === 'iast') return 'theater-focal-iast';
  if (layerId === 'classical') return 'theater-focal-classical';
  if (layerId === 'devanagari') return 'theater-focal-devanagari';
  return 'theater-focal-meaning';
}

const ChantingConveyorStageInner: React.FC<ChantingConveyorStageProps> = ({
  layoutMode,
  layers,
  parallelColumns,
  colorTheme,
  activeRowIndex,
  activeTarget,
  activeSegment,
  waitingTarget,
  waitingSegment,
  refillTarget,
  refillSegment,
  prevTarget,
  completedCount,
  lineCompleteFlash,
  activeSyllableFill,
  priorRefilledCountOnWaiting,
  syllableFeedback,
  onSelectActiveUnit,
  onSeekSegment,
}) => {
  const stageRootRef = useRef<HTMLDivElement | null>(null);

  const displaysInWindow = useMemo(
    () =>
      [activeSegment?.display, waitingSegment?.display, refillSegment?.display].filter(
        Boolean
      ) as TheaterVerseSegment['display'][],
    [activeSegment, waitingSegment, refillSegment]
  );

  const fallbackParallelLayout = useMemo(() => {
    if (parallelColumns) return null;
    return buildTheaterParallelColumnsLayout(
      layers,
      resolveParallelWindowLayerPresence(displaysInWindow)
    );
  }, [parallelColumns, layers, displaysInWindow]);

  const resolvedParallelColumns = parallelColumns ?? fallbackParallelLayout!.columns;
  const expandedCols = useMemo(
    () => resolvedParallelColumns.filter((c) => c.isExpanded),
    [resolvedParallelColumns]
  );

  const hasAnySiddham = useMemo(
    () => displaysInWindow.some((d) => Boolean(d.siddham?.trim())),
    [displaysInWindow]
  );
  const showIastRubyOnSiddham = isIastRubyOverSiddhamActive(layers, hasAnySiddham);

  // Active stacked layers for mobile / narrow mode (strictly honoring user's layer toggles)
  const stackedLayers = useMemo<TheaterScriptLayerId[]>(() => {
    const out: TheaterScriptLayerId[] = [];
    for (const def of THEATER_SCRIPT_LAYER_DEFS) {
      if (!layers[def.key]) continue;
      if (def.id === 'iast' && showIastRubyOnSiddham) continue;
      if (def.id === 'meaning') continue;
      const hasContent =
        activeTarget.units.some((u) => (u.displayByLayer[def.id] || '').trim().length > 0) ||
        Boolean(
          waitingTarget?.units.some((u) => (u.displayByLayer[def.id] || '').trim().length > 0)
        );
      if (hasContent) out.push(def.id);
    }
    if (out.length === 0) {
      const fallback = pickPrimaryHistoryLayer(
        THEATER_SCRIPT_LAYER_DEFS.filter((d) => layers[d.key]).map((d) => d.id),
        activeTarget
      );
      out.push(fallback);
    }
    return out;
  }, [layers, showIastRubyOnSiddham, activeTarget, waitingTarget]);

  const activeRowModel = useMemo<ConveyorRowModel>(
    () =>
      buildConveyorRowModel({
        role: 'active',
        primaryTarget: activeTarget,
        refillTarget,
        completedCount,
        lineCompleteFlash,
      }),
    [activeTarget, refillTarget, completedCount, lineCompleteFlash]
  );

  const waitingRowModel = useMemo<ConveyorRowModel | null>(
    () =>
      waitingTarget
        ? buildConveyorRowModel({
            role: 'waiting',
            primaryTarget: waitingTarget,
            priorRefilledCount: priorRefilledCountOnWaiting,
          })
        : null,
    [waitingTarget, priorRefilledCountOnWaiting]
  );

  const historyItems = useMemo<ChantedHistoryItem[]>(
    () =>
      buildChantedHistoryStrip({
        prevTarget,
        activeTarget,
        completedCount,
        lineCompleteFlash,
        maxItems: layoutMode === 'parallel' ? 16 : 12,
      }),
    [prevTarget, activeTarget, completedCount, lineCompleteFlash, layoutMode]
  );

  const stackedPrimaryHistoryLayer = useMemo<TheaterScriptLayerId>(
    () => pickPrimaryHistoryLayer(stackedLayers, activeTarget),
    [stackedLayers, activeTarget]
  );

  const chantingFillPct = `${Math.round(
    Math.max(0.18, Math.min(1, lineCompleteFlash ? 1 : activeSyllableFill)) * 100
  )}%`;

  // Arrange visual Row 0 (top) and Row 1 (bottom) according to stationary parity
  const orderedRows = useMemo<
    Array<{
      visualRowIndex: 0 | 1;
      model: ConveyorRowModel;
      segment: TheaterVerseSegment;
      refillSeg: TheaterVerseSegment | null;
    }>
  >(() => {
    const activeRowEntry = {
      visualRowIndex: activeRowIndex,
      model: activeRowModel,
      segment: activeSegment,
      refillSeg: refillSegment,
    };
    if (!waitingRowModel || !waitingSegment) {
      return [activeRowEntry];
    }
    const waitingVisualIdx: 0 | 1 = activeRowIndex === 0 ? 1 : 0;
    const waitingRowEntry = {
      visualRowIndex: waitingVisualIdx,
      model: waitingRowModel,
      segment: waitingSegment,
      refillSeg: null,
    };
    return activeRowIndex === 0
      ? [activeRowEntry, waitingRowEntry]
      : [waitingRowEntry, activeRowEntry];
  }, [
    activeRowIndex,
    activeRowModel,
    activeSegment,
    refillSegment,
    waitingRowModel,
    waitingSegment,
  ]);

  // Strict single-line auto-fitting across both rows so neither row ever wraps or overflows
  useIsomorphicLayoutEffect(() => {
    const root = stageRootRef.current;
    if (!root || typeof window === 'undefined') return;
    let rafId = 0;
    let disposed = false;

    const runFit = () => {
      if (disposed) return;
      if (layoutMode === 'parallel') {
        const cells = root.querySelectorAll<HTMLElement>(
          '.chant-conveyor-row .theater-parallel-focal-cell:not(.is-layer-meaning)'
        );
        cells.forEach((cell) => {
          cell.style.fontSize = '';
        });
        cells.forEach((cell) => {
          const inner = cell.firstElementChild as HTMLElement | null;
          if (!inner) return;
          const avail = cell.clientWidth - 10;
          if (avail <= 36) return;
          const needed = inner.scrollWidth;
          if (needed > avail + 1) {
            const basePx = parseFloat(window.getComputedStyle(cell).fontSize);
            if (Number.isFinite(basePx) && basePx > 0) {
              const ratio = Math.max(0.46, (avail / needed) * 0.96);
              cell.style.fontSize = `${(basePx * ratio).toFixed(2)}px`;
            }
          }
        });
      } else {
        const flows = root.querySelectorAll<HTMLElement>('.chant-conveyor-stacked-flow');
        flows.forEach((flow) => {
          const host = flow.parentElement;
          if (!host) return;
          flow.style.removeProperty('--th-stacked-fit');
          const avail = host.clientWidth - 12;
          if (avail <= 48) return;
          const needed = flow.scrollWidth;
          if (needed > avail + 1) {
            const ratio = Math.max(0.54, (avail / needed) * 0.96);
            flow.style.setProperty('--th-stacked-fit', ratio.toFixed(3));
          }
        });
      }
    };

    runFit();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (rafId) window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(runFit);
      });
      ro.observe(root);
    }

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!disposed) runFit();
      });
    }

    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [
    layoutMode,
    activeTarget.segmentKey,
    waitingTarget?.segmentKey,
    refillTarget?.segmentKey,
    completedCount,
    lineCompleteFlash,
    expandedCols.length,
    stackedLayers.join(','),
    showIastRubyOnSiddham,
  ]);

  const handleSlotClick = (
    e: React.MouseEvent,
    rowModel: ConveyorRowModel,
    rowSeg: TheaterVerseSegment,
    refillSeg: TheaterVerseSegment | null,
    slot: ConveyorRowSlot
  ) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement | null)?.blur?.();
    if (rowModel.role === 'waiting') {
      onSeekSegment(rowSeg.verseIdx, rowSeg.segmentIdx);
      return;
    }
    if (slot.kind === 'incoming-refill') {
      if (refillSeg) {
        onSeekSegment(refillSeg.verseIdx, refillSeg.segmentIdx);
      }
      return;
    }
    if (slot.kind === 'current' || slot.kind === 'pending') {
      onSelectActiveUnit(slot.slotIndex + 1);
    }
  };

  // --- Render Top Compact Single-Line "已念" Strip ---
  const renderHistoryTokensForLayer = (layerId: TheaterScriptLayerId) => {
    const nonEmpty = historyItems.filter(
      (item) => getUnitRawLayerText(item.unit, layerId).trim().length > 0
    );
    if (nonEmpty.length === 0) {
      return (
        <span className="chant-history-placeholder" aria-hidden="true">
          已念内容将上移至此
        </span>
      );
    }
    return (
      <span className="chant-history-track-inner">
        {nonEmpty.map((item, idx) => {
          const raw = getUnitRawLayerText(item.unit, layerId);
          const hasGap = idx > 0 && raw.startsWith(' ');
          return (
            <React.Fragment key={`${item.historyKey}-${layerId}`}>
              {item.isNewLineBreak && idx > 0 && (
                <span className="chant-history-line-sep" aria-hidden="true">
                  ·
                </span>
              )}
              {hasGap && (
                <span className="theater-k-wordgap" aria-hidden="true">
                  {' '}
                </span>
              )}
              <span
                role="button"
                tabIndex={-1}
                className={`theater-chant-tok is-${layerId} is-chant-done chant-history-tok`}
                data-chant-state="done"
                onClick={(e) => {
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement | null)?.blur?.();
                  onSeekSegment(item.verseIdx, item.segmentIdx);
                }}
                title="已念内容 · 点击回到此句"
              >
                {renderUnitGlyphContent(item.unit, layerId, raw, showIastRubyOnSiddham)}
              </span>
            </React.Fragment>
          );
        })}
      </span>
    );
  };

  const renderTopHistoryStrip = () => {
    const isEmpty = historyItems.length === 0;
    if (layoutMode === 'parallel') {
      return (
        <div
          id="chant-completed-history-strip"
          className={`chant-history-strip is-parallel-history ${isEmpty ? 'is-empty' : 'has-items'}`}
          data-history-count={historyItems.length}
          data-chant-color={colorTheme}
          aria-label="已念过的内容"
        >
          <span className="chant-history-tag" aria-hidden="true">
            已念
          </span>
          <div
            className={`theater-parallel-focal-grid chant-history-parallel-grid is-cols-${Math.min(6, Math.max(1, expandedCols.length))}`}
            style={
              fallbackParallelLayout
                ? ({
                    '--th-parallel-cols': fallbackParallelLayout.gridTemplateColumns,
                  } as React.CSSProperties)
                : undefined
            }
          >
            {expandedCols.map((col, idx) => (
              <div
                key={`hist-col-${col.id}`}
                className={`chant-history-parallel-cell is-layer-${col.id} ${idx > 0 ? 'has-left-divider' : ''} ${col.id === 'siddham' ? `siddham-glyph${showIastRubyOnSiddham ? ' has-iast-ruby' : ''}` : ''}`}
                data-layer={col.id}
              >
                <div className="chant-history-track">
                  {renderHistoryTokensForLayer(col.id)}
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    }

    return (
      <div
        id="chant-completed-history-strip"
        className={`chant-history-strip is-stacked-history ${isEmpty ? 'is-empty' : 'has-items'}`}
        data-history-count={historyItems.length}
        data-chant-color={colorTheme}
        aria-label="已念过的内容"
      >
        <span className="chant-history-tag" aria-hidden="true">
          已念
        </span>
        <div
          className={`chant-history-track is-layer-${stackedPrimaryHistoryLayer} ${stackedPrimaryHistoryLayer === 'siddham' ? `siddham-glyph${showIastRubyOnSiddham ? ' has-iast-ruby' : ''}` : ''}`}
        >
          {renderHistoryTokensForLayer(stackedPrimaryHistoryLayer)}
        </div>
      </div>
    );
  };

  // --- Render a Parallel Column Cell inside Row 0 or Row 1 ---
  const renderParallelConveyorCell = (
    rowModel: ConveyorRowModel,
    rowSeg: TheaterVerseSegment,
    refillSeg: TheaterVerseSegment | null,
    layerId: TheaterScriptLayerId
  ) => {
    if (layerId === 'meaning') {
      const hasPerUnitMeaning = rowModel.slots.some(
        (s) => getUnitRawLayerText(s.unit, 'meaning').trim().length > 0
      );
      if (!hasPerUnitMeaning) {
        const text = rowSeg.display.meaningZh?.trim() || '';
        return text ? (
          <span className="theater-parallel-static-text is-meaning-prose">{text}</span>
        ) : (
          <span className="theater-parallel-empty-dash" aria-hidden="true">
            —
          </span>
        );
      }
    }

    const hasAnyVisibleSlot = rowModel.slots.some(
      (s) =>
        getUnitRawLayerText(s.unit, layerId).trim().length > 0 ||
        getUnitRawLayerText(s.departedUnit, layerId).trim().length > 0
    );
    if (!hasAnyVisibleSlot) {
      return (
        <span className="theater-parallel-empty-dash" aria-hidden="true">
          —
        </span>
      );
    }

    return (
      <span
        className={`theater-parallel-flow theater-karaoke-flow chant-conveyor-flow is-${layerId}-flow ${layerId === 'siddham' && showIastRubyOnSiddham ? 'has-iast-ruby' : ''}`}
      >
        {rowModel.slots.map((slot) => {
          const rawText = getUnitRawLayerText(slot.unit, layerId);
          const departedRaw = getUnitRawLayerText(slot.departedUnit, layerId);
          const trimmedText = rawText.trimStart();
          const trimmedDeparted = departedRaw.trimStart();

          if (!trimmedText && !trimmedDeparted) {
            return null;
          }

          const needsWordGap =
            slot.slotIndex > 0 &&
            slot.slotIndex !== rowModel.seamBeforeSlotIndex &&
            rawText.startsWith(' ');

          const showSeamBefore = rowModel.seamBeforeSlotIndex === slot.slotIndex;
          const isIncoming = slot.kind === 'incoming-refill';
          const isVacated = slot.kind === 'vacated';
          const isCurrent = slot.kind === 'current';
          const isPending = slot.kind === 'pending' || slot.kind === 'waiting';

          const stateClass = isCurrent
            ? 'is-chant-current'
            : isIncoming
              ? 'is-chant-pending chant-conveyor-incoming'
              : isVacated
                ? 'chant-conveyor-vacated'
                : 'is-chant-pending';

          const entryClass =
            slot.entryDirection === 'left'
              ? 'is-entering-from-left'
              : slot.entryDirection === 'right'
                ? 'is-entering-from-right'
                : '';

          const evalFb =
            rowModel.role === 'active' &&
            slot.unit &&
            (isCurrent || isPending) &&
            syllableFeedback
              ? syllableFeedback[slot.unit.sylIndex]
              : undefined;

          const slotStyle =
            slot.entryDelayMs > 0
              ? ({ '--conveyor-delay': `${slot.entryDelayMs}ms` } as React.CSSProperties)
              : undefined;

          return (
            <React.Fragment key={`${layerId}-${slot.slotKey}`}>
              {showSeamBefore && (
                <span
                  className="chant-conveyor-seam"
                  data-seam-before={slot.slotIndex}
                  aria-hidden="true"
                />
              )}
              {needsWordGap && (
                <span className="theater-k-wordgap" aria-hidden="true">
                  {' '}
                </span>
              )}
              <span
                className={`chant-conveyor-slot ${isIncoming ? 'is-refill-slot' : ''} ${isVacated ? 'is-vacated-slot' : ''} ${isCurrent ? 'is-current-slot' : ''}`}
                data-conveyor-slot={slot.slotIndex}
                data-conveyor-kind={slot.kind}
                data-conveyor-entry={slot.entryDirection}
              >
                {slot.departedUnit && trimmedDeparted && (
                  <span
                    key={`dep-${rowModel.segmentKey}-${layerId}-${slot.slotIndex}`}
                    className={`chant-conveyor-departing is-${layerId} is-chant-done`}
                    aria-hidden="true"
                  >
                    {renderUnitGlyphContent(
                      slot.departedUnit,
                      layerId,
                      departedRaw,
                      showIastRubyOnSiddham
                    )}
                  </span>
                )}
                {slot.unit && trimmedText ? (
                  <span
                    role="button"
                    tabIndex={-1}
                    className={`theater-k-tok theater-chant-tok is-${layerId} ${stateClass} ${entryClass}`}
                    data-syl-index={slot.unit.sylIndex}
                    data-chant-state={
                      isCurrent
                        ? 'current'
                        : isIncoming
                          ? 'incoming'
                          : rowModel.role === 'waiting'
                            ? 'waiting'
                            : 'pending'
                    }
                    data-chant-eval={evalFb?.status}
                    style={slotStyle}
                    onClick={(e) => handleSlotClick(e, rowModel, rowSeg, refillSeg, slot)}
                    title={
                      isIncoming
                        ? '下一轮待念（已从旁边流水线入列 · 点击跳至此句）'
                        : rowModel.role === 'waiting'
                          ? '下一行待念（点击跳至此句）'
                          : '点击同步念诵进度至此音节'
                    }
                  >
                    {renderUnitGlyphContent(
                      slot.unit,
                      layerId,
                      rawText,
                      showIastRubyOnSiddham
                    )}
                  </span>
                ) : (
                  <span className="chant-conveyor-vacated-spacer" aria-hidden="true">
                    {'\u200B'}
                  </span>
                )}
              </span>
            </React.Fragment>
          );
        })}
      </span>
    );
  };

  // --- Render Stacked (Mobile / Narrow) Interlinear Row ---
  const renderStackedConveyorRow = (
    rowModel: ConveyorRowModel,
    rowSeg: TheaterVerseSegment,
    refillSeg: TheaterVerseSegment | null
  ) => (
    <div className="theater-focal-interlinear-body chant-conveyor-stacked-body">
      <div
        className={`theater-interlinear-flow chant-conveyor-stacked-flow is-stack-${Math.min(6, stackedLayers.length)}`}
        data-stack-depth={stackedLayers.length}
      >
        {rowModel.slots.map((slot) => {
          const showSeamBefore = rowModel.seamBeforeSlotIndex === slot.slotIndex;
          const isIncoming = slot.kind === 'incoming-refill';
          const isVacated = slot.kind === 'vacated';
          const isCurrent = slot.kind === 'current';
          const entryClass =
            slot.entryDirection === 'left'
              ? 'is-entering-from-left'
              : slot.entryDirection === 'right'
                ? 'is-entering-from-right'
                : '';
          const slotStyle =
            slot.entryDelayMs > 0
              ? ({ '--conveyor-delay': `${slot.entryDelayMs}ms` } as React.CSSProperties)
              : undefined;

          return (
            <React.Fragment key={`stk-${slot.slotKey}`}>
              {showSeamBefore && (
                <span
                  className="chant-conveyor-seam is-stacked-seam"
                  data-seam-before={slot.slotIndex}
                  aria-hidden="true"
                />
              )}
              <div
                className={[
                  'theater-il-col',
                  'chant-conveyor-il-col',
                  isCurrent ? 'is-col-active' : '',
                  isIncoming ? 'is-refill-col' : '',
                  isVacated ? 'is-vacated-col' : '',
                  entryClass,
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-conveyor-slot={slot.slotIndex}
                data-conveyor-kind={slot.kind}
                data-conveyor-entry={slot.entryDirection}
                style={slotStyle}
                onClick={(e) => handleSlotClick(e, rowModel, rowSeg, refillSeg, slot)}
              >
                {stackedLayers.map((layerId) => {
                  const rawText = getUnitRawLayerText(slot.unit, layerId);
                  const departedRaw = getUnitRawLayerText(slot.departedUnit, layerId);
                  const trimmedText = rawText.trimStart();
                  const trimmedDeparted = departedRaw.trimStart();
                  const stateClass = isCurrent
                    ? 'is-chant-current'
                    : isIncoming
                      ? 'is-chant-pending chant-conveyor-incoming'
                      : isVacated
                        ? 'chant-conveyor-vacated'
                        : 'is-chant-pending';

                  return (
                    <div
                      key={`${slot.slotKey}-${layerId}`}
                      className={`theater-il-cell is-${layerId} ${getLayerRoleClass(layerId, showIastRubyOnSiddham)}`}
                      data-layer={layerId}
                    >
                      <span className="theater-il-cell-inner chant-conveyor-slot">
                        {slot.departedUnit && trimmedDeparted && (
                          <span
                            key={`sdep-${rowModel.segmentKey}-${layerId}-${slot.slotIndex}`}
                            className={`chant-conveyor-departing is-${layerId} is-chant-done`}
                            aria-hidden="true"
                          >
                            {renderUnitGlyphContent(
                              slot.departedUnit,
                              layerId,
                              departedRaw,
                              showIastRubyOnSiddham
                            )}
                          </span>
                        )}
                        {slot.unit && trimmedText ? (
                          <span
                            className={`theater-k-tok theater-chant-tok is-${layerId} ${stateClass}`}
                            data-syl-index={slot.unit.sylIndex}
                            data-chant-state={
                              isCurrent
                                ? 'current'
                                : isIncoming
                                  ? 'incoming'
                                  : rowModel.role === 'waiting'
                                    ? 'waiting'
                                    : 'pending'
                            }
                          >
                            {renderUnitGlyphContent(
                              slot.unit,
                              layerId,
                              rawText,
                              showIastRubyOnSiddham
                            )}
                          </span>
                        ) : (
                          <span className="chant-conveyor-vacated-spacer" aria-hidden="true">
                            {'\u00A0'}
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );

  // --- Render One Conveyor Row (Row 0 or Row 1) ---
  const renderConveyorRow = (entry: (typeof orderedRows)[number]) => {
    const { visualRowIndex, model, segment, refillSeg } = entry;
    const isActive = model.role === 'active';
    const isParallel = layoutMode === 'parallel';

    return (
      <div
        key={`conveyor-row-${visualRowIndex}`}
        className={`chant-pair-row chant-conveyor-row is-pair-${model.role} is-visual-row-${visualRowIndex}`}
        data-conveyor-row={visualRowIndex}
        data-row-role={model.role}
        data-segment-key={model.segmentKey}
        data-refilled-count={model.refilledCount}
      >
        <div
          className={[
            'theater-verse-focal',
            isParallel ? 'is-parallel-focal' : 'is-interlinear-focal',
            'is-single-line-phrase',
            'is-live-karaoke',
            'is-chanting-follow',
            'is-conveyor-focal',
            isActive ? 'is-conveyor-active-row' : 'is-conveyor-waiting-row',
            isParallel ? `is-cols-${Math.min(6, Math.max(1, expandedCols.length))}` : '',
          ]
            .filter(Boolean)
            .join(' ')}
          data-verse-id={segment.verse.id}
          data-layout-mode={layoutMode}
          data-chanting-follow="true"
          data-chant-color={colorTheme}
          data-single-line="true"
          style={
            isActive
              ? ({ '--chant-fill': chantingFillPct } as React.CSSProperties)
              : undefined
          }
        >
          {isParallel ? (
            <div className="theater-focal-parallel-body chant-conveyor-parallel-body">
              {expandedCols.length === 0 ? (
                <div className="theater-focal-all-off-hint">
                  已关闭全部文字层 · 点击上方开关即可重新开启
                </div>
              ) : (
                <div
                  className="theater-parallel-focal-grid"
                  style={
                    fallbackParallelLayout
                      ? ({
                          '--th-parallel-cols': fallbackParallelLayout.gridTemplateColumns,
                        } as React.CSSProperties)
                      : undefined
                  }
                >
                  {expandedCols.map((col, idx) => (
                    <div
                      key={col.id}
                      className={`theater-parallel-focal-cell is-layer-${col.id} is-on is-expanded ${idx === 0 ? 'is-first-expanded' : ''} ${idx > 0 ? 'has-left-divider' : ''} ${getLayerRoleClass(col.id, showIastRubyOnSiddham)}`}
                      data-layer={col.id}
                      data-col-expanded="true"
                      data-siddham-iast-ruby={
                        col.id === 'siddham' && showIastRubyOnSiddham ? 'true' : undefined
                      }
                    >
                      {renderParallelConveyorCell(model, segment, refillSeg, col.id)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            renderStackedConveyorRow(model, segment, refillSeg)
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={stageRootRef}
      id="chant-conveyor-stage"
      className={`chant-conveyor-stage is-layout-${layoutMode}`}
      data-active-row={activeRowIndex}
      data-chant-color={colorTheme}
    >
      {renderTopHistoryStrip()}
      <div className="chant-pair-stack chant-conveyor-rows">
        {orderedRows.map((rowEntry, idx) => (
          <React.Fragment key={`row-wrap-${rowEntry.visualRowIndex}`}>
            {idx > 0 && <div className="chant-pair-divider" aria-hidden="true" />}
            {renderConveyorRow(rowEntry)}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
};

export const ChantingConveyorStage = React.memo(ChantingConveyorStageInner);
