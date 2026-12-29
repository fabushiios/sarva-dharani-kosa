import '../../styles/mobileProgressBar.css';
import React, { useCallback, useMemo } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Layers,
  LayoutGrid,
  LayoutList,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  RECITATION_MAX_SECONDS,
  RECITATION_MAX_UNITS,
  RECITATION_MIN_SECONDS,
  RECITATION_MIN_UNITS,
  RECITATION_SPEED_PRESETS,
  RECITATION_UNITS_PRESETS,
  formatCountdownSpeedLabel,
  formatRecitationCountdown,
  type RecitationSettings,
} from '../../core/recitation/recitationEngine';
import {
  isMultiColumnRecallBoardVisible,
  type MultiColumnRecitationState,
} from '../../core/recitation/multiColumnRecitation';
import type { DharaniVerse } from '../../types/kosaTypes';
import { TheaterBottomRainbowScrubber } from '../theater/TheaterBottomRainbowScrubber';
import type { RainbowRailPlan } from '../../core/theater/theaterRainbowRail';
import type { TheaterDockChapterControlsProps } from '../chanting/ChantingBottomControls';

const EMPTY_RECITE_VERSES: readonly DharaniVerse[] = [];

export interface RecitationBottomControlsProps {
  theme: 'light' | 'dark';
  session: MultiColumnRecitationState;
  settings: RecitationSettings;
  onUpdateSettings: (patch: Partial<RecitationSettings>) => void;
  currentLineNumber: number;
  totalLines: number;
  canStepPrev: boolean;
  canStepNext: boolean;
  hasMultipleVerses: boolean;
  onStartOrStop: () => void;
  onStepPrev: () => void;
  onStepNext: () => void;
  onClearSlots: () => void;
  onRememorizeLine: () => void;
  onAuditionVerse?: () => void;
  /** Optional direct line/verse seek handler (falls back to synced #theater-rainbow-verse-rail slot click) */
  onSeekLine?: (lineIdx: number) => void;
  /** Optional shared chapter-aware rainbow rail plan */
  rainbowPlan?: RainbowRailPlan;
  /** Optional chapter selector callback when clicking/dragging a chapter bar */
  onSelectChapter?: (chapterIndex: number, targetVerseIdx: number) => void;
  /** Inline desktop chapter directory trigger + prev/next chapter stepper (parity with Listen dock) */
  chapterControls?: TheaterDockChapterControlsProps | null;
  isBrowserFullscreen: boolean;
  onToggleBrowserFullscreen: () => void;
  /** Unified script layers trigger (opens the shared 文字与排版 popover/sheet) */
  showLayersButton?: boolean;
  activeLayersCount?: number;
  layersOpen?: boolean;
  onToggleLayers?: () => void;
  /** Desktop parallel layout quick exit pill when already in parallel view */
  isParallelLayout?: boolean;
  onExitParallelLayout?: () => void;
  /** Progressive-disclosure recitation settings popover state */
  settingsOpen?: boolean;
  onToggleSettings?: () => void;
  onCloseSettings?: () => void;
}

/**
 * Minimalist Bottom Cinema Dock when Recitation Mode ("背诵模式") is active.
 * Includes the bottom rainbow line & memorization/recall progress bar (`#theater-video-scrubber`)
 * while strictly honoring recitation anti-peek rules (no unmemorized future text preview).
 */
export const RecitationBottomControls: React.FC<RecitationBottomControlsProps> = ({
  theme,
  session,
  settings,
  onUpdateSettings,
  currentLineNumber,
  totalLines,
  canStepPrev,
  canStepNext,
  hasMultipleVerses,
  onStartOrStop,
  onStepPrev,
  onStepNext,
  onClearSlots,
  onRememorizeLine,
  onAuditionVerse,
  onSeekLine,
  rainbowPlan,
  onSelectChapter,
  chapterControls = null,
  isBrowserFullscreen,
  onToggleBrowserFullscreen,
  showLayersButton = false,
  activeLayersCount = 0,
  layersOpen = false,
  onToggleLayers,
  isParallelLayout = false,
  onExitParallelLayout,
  settingsOpen = false,
  onToggleSettings,
  onCloseSettings,
}) => {
  const isRunningActive = session.phase === 'memorizing' || session.phase === 'recalling';
  const isRecallBoardVisible = isMultiColumnRecallBoardVisible(session);
  const unitsSummary = settings.useOriginalVerses ? '原句' : `${settings.unitsPerLine}字`;
  const speedSummary = `${settings.countdownSeconds}秒`;

  const focusLineIdx = Math.max(0, Math.min(Math.max(0, totalLines - 1), currentLineNumber - 1));

  const intraLineProgress = useMemo<number>(() => {
    const { phase, pausedFrom } = session;
    if (phase === 'correct' || phase === 'completed') return 1;
    if (phase === 'recalling' || (phase === 'paused' && pausedFrom === 'recalling')) {
      const cols = Object.values(session.columns);
      let totalSlots = 0;
      let filledSlots = 0;
      for (const col of cols) {
        if (!col) continue;
        totalSlots += col.slots.length;
        for (const slot of col.slots) {
          if (slot) filledSlots += 1;
        }
      }
      return totalSlots > 0 ? 0.35 + 0.65 * (filledSlots / totalSlots) : 0.35;
    }
    if (phase === 'memorizing' || (phase === 'paused' && pausedFrom === 'memorizing')) {
      const dur = Math.max(1, session.totalDurationMs);
      const rem = Math.max(0, Math.min(dur, session.remainingMs));
      return 0.35 * (1 - rem / dur);
    }
    return 0;
  }, [session]);

  const handleSeekLineFromScrubber = useCallback(
    (targetLineIdx: number) => {
      const clampedTarget = Math.max(0, Math.min(Math.max(0, totalLines - 1), targetLineIdx));
      if (onSeekLine) {
        onSeekLine(clampedTarget);
        return;
      }
      if (clampedTarget === focusLineIdx) return;
      if (clampedTarget === focusLineIdx - 1 && canStepPrev) {
        onStepPrev();
        return;
      }
      if (clampedTarget === focusLineIdx + 1 && canStepNext) {
        onStepNext();
        return;
      }
      if (typeof document !== 'undefined') {
        const rail = document.getElementById('theater-rainbow-verse-rail');
        if (rail) {
          const railTotal = Number(rail.getAttribute('data-total-verses') || 0);
          const mappedVerseIdx =
            railTotal > 1 && totalLines > 1
              ? Math.round((clampedTarget / (totalLines - 1)) * (railTotal - 1))
              : clampedTarget;
          const exactBtn = rail.querySelector<HTMLButtonElement>(
            `.theater-rainbow-block-btn[data-verse-idx="${mappedVerseIdx}"]`
          );
          if (exactBtn) {
            exactBtn.click();
            return;
          }
          const buttons = rail.querySelectorAll<HTMLButtonElement>('.theater-rainbow-block-btn');
          let bestBtn: HTMLButtonElement | null = null;
          let bestDist = Number.POSITIVE_INFINITY;
          buttons.forEach((btn) => {
            const vIdx = Number(btn.getAttribute('data-verse-idx'));
            if (Number.isFinite(vIdx)) {
              const dist = Math.abs(vIdx - mappedVerseIdx);
              if (dist < bestDist) {
                bestDist = dist;
                bestBtn = btn;
              }
            }
          });
          if (bestBtn) {
            (bestBtn as HTMLButtonElement).click();
            return;
          }
        }
      }
      if (clampedTarget < focusLineIdx && canStepPrev) {
        onStepPrev();
      } else if (clampedTarget > focusLineIdx && canStepNext) {
        onStepNext();
      }
    },
    [totalLines, onSeekLine, focusLineIdx, canStepPrev, canStepNext, onStepPrev, onStepNext]
  );

  return (
    <>
      {totalLines > 0 && (
        <TheaterBottomRainbowScrubber
          verses={EMPTY_RECITE_VERSES}
          totalVerses={totalLines}
          focusVerseIdx={focusLineIdx}
          isPlaying={false}
          theme={theme}
          practiceMode="recite"
          intraVerseProgress={intraLineProgress}
          rainbowPlan={rainbowPlan}
          onSeekVerse={handleSeekLineFromScrubber}
          onSelectChapter={onSelectChapter}
        />
      )}
      <div
        id="recite-bottom-dock"
        className="theater-dock-bar is-recite-dock-bar"
        data-theme-mode={theme}
        role="region"
        aria-label="背诵控制与参数设置"
      >
        <div className="theater-dock-left is-recite-left">
          <button
            id="recite-start-stop-btn"
            type="button"
            disabled={totalLines === 0}
            className={`recite-dock-cta-btn recite-dock-play-btn ${isRunningActive ? 'is-running' : ''}`}
            onClick={onStartOrStop}
            aria-label={isRunningActive ? '停止背诵' : '开始背诵'}
            title={isRunningActive ? '停止背诵（或轻触屏幕 / 空格）' : '开始背诵（或轻触屏幕 / 空格）'}
          >
            {isRunningActive ? (
              <>
                <Pause size={13} fill="currentColor" aria-hidden="true" />
                <span>暂停背诵</span>
              </>
            ) : (
              <>
                <Play size={13} fill="currentColor" aria-hidden="true" />
                <span>{session.phase === 'paused' ? '继续背诵' : '开始背诵'}</span>
              </>
            )}
          </button>

          {totalLines > 0 && (
            <div className="recite-line-stepper is-dock-compact" aria-label="切换背诵行">
              <button
                id="recite-prev-line-btn"
                type="button"
                disabled={!canStepPrev}
                onClick={onStepPrev}
                aria-label="上一行"
              >
                <ChevronLeft size={13} />
              </button>
              <span className="recite-line-counter">
                第 {currentLineNumber} / {totalLines} 行
              </span>
              <button
                id="recite-next-line-btn"
                type="button"
                disabled={!canStepNext}
                onClick={onStepNext}
                aria-label="下一行"
              >
                <ChevronRight size={13} />
              </button>
            </div>
          )}

          {chapterControls && (
            <div
              id="theater-dock-chapter-controls"
              className="theater-dock-chapter-controls"
              role="group"
              aria-label={chapterControls.isMantraOnly ? '咒语切换与目录' : '章节切换与目录'}
            >
              <span className="theater-dock-chapter-sep" aria-hidden="true" />
              <button
                id="theater-dock-chapter-btn"
                type="button"
                className={`theater-dock-chapter-trigger ${chapterControls.isDrawerOpen ? 'is-open' : ''}`}
                onClick={chapterControls.onToggleDrawer}
                aria-expanded={chapterControls.isDrawerOpen}
                title={`当前：${chapterControls.activeChapter.ordinalLabel} ${chapterControls.activeChapter.title}（共 ${chapterControls.totalChapters} ${chapterControls.isMantraOnly ? '段' : '章'}）· 点击展开${chapterControls.isMantraOnly ? '咒语' : '章节'}目录`}
              >
                <LayoutList size={13} aria-hidden="true" />
                <span className="theater-dock-chapter-ord">
                  {chapterControls.activeChapter.ordinalLabel}
                </span>
                <span className="theater-dock-chapter-name">
                  {chapterControls.activeChapter.shortTitle}
                </span>
                <ChevronDown size={12} className="theater-dock-chapter-caret" aria-hidden="true" />
              </button>

              {Boolean(chapterControls.level2MantraCount && chapterControls.onToggleMantraPopover) && (
                <button
                  id="theater-dock-mantra-btn"
                  type="button"
                  className={`theater-dock-mantra-trigger ${chapterControls.isMantraPopoverOpen ? 'is-open' : ''} ${chapterControls.activeLevel2Mantra ? 'is-in-mantra' : ''}`}
                  onClick={chapterControls.onToggleMantraPopover}
                  aria-expanded={Boolean(chapterControls.isMantraPopoverOpen)}
                  aria-label={`经中咒语快捷切换（共 ${chapterControls.level2MantraCount} 咒）`}
                  title={
                    chapterControls.activeLevel2Mantra
                      ? `当前咒语：${chapterControls.activeLevel2Mantra.ordinalLabel} · ${chapterControls.activeLevel2Mantra.title}（全经共 ${chapterControls.level2MantraCount} 咒）· 点击切换`
                      : `全经共含 ${chapterControls.level2MantraCount} 段咒语 · 点击快捷定位`
                  }
                >
                  <Sparkles size={12} aria-hidden="true" />
                  {chapterControls.activeLevel2Mantra ? (
                    <>
                      <span className="theater-dock-mantra-ord">
                        {chapterControls.activeLevel2Mantra.ordinalLabel}
                      </span>
                      <span className="theater-dock-mantra-name">
                        {chapterControls.activeLevel2Mantra.shortTitle}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="theater-dock-mantra-name">咒语</span>
                      <em className="theater-dock-mantra-badge">
                        {chapterControls.level2MantraCount}
                      </em>
                    </>
                  )}
                  <ChevronDown size={11} className="theater-dock-mantra-caret" aria-hidden="true" />
                </button>
              )}

              <span className="theater-dock-chapter-sep" aria-hidden="true" />

              {chapterControls.prevChapter && (
                <button
                  id="theater-dock-prev-chapter-btn"
                  type="button"
                  className="theater-dock-chapter-step-btn is-prev"
                  onClick={() => chapterControls.onStepChapter(-1)}
                  aria-label={`${chapterControls.isMantraOnly ? '上一咒' : '上一章'}：${chapterControls.prevChapter.title}`}
                  title={`${chapterControls.isMantraOnly ? '上一咒' : '上一章'}：${chapterControls.prevChapter.ordinalLabel} · ${chapterControls.prevChapter.title}`}
                >
                  <ChevronLeft size={13} aria-hidden="true" />
                  <span className="theater-dock-chapter-step-label">
                    {chapterControls.isMantraOnly ? '上一咒' : '上一章'}
                  </span>
                </button>
              )}

              <button
                id="theater-dock-next-chapter-btn"
                type="button"
                className="theater-dock-chapter-step-btn is-next"
                disabled={!chapterControls.nextChapter}
                onClick={() => chapterControls.onStepChapter(1)}
                aria-label={
                  chapterControls.nextChapter
                    ? `${chapterControls.isMantraOnly ? '下一咒' : '下一章'}：${chapterControls.nextChapter.title}`
                    : chapterControls.isMantraOnly
                      ? '已是最后一咒'
                      : '已是最后一章'
                }
                title={
                  chapterControls.nextChapter
                    ? `${chapterControls.isMantraOnly ? '下一咒' : '下一章'}：${chapterControls.nextChapter.ordinalLabel} · ${chapterControls.nextChapter.title}`
                    : chapterControls.isMantraOnly
                      ? '已是最后一咒'
                      : '已是最后一章'
                }
              >
                <span>{chapterControls.isMantraOnly ? '下一咒' : '下一章'}</span>
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            </div>
          )}

          {session.phase === 'memorizing' && (
            <span id="recite-countdown-badge" className="recite-dock-status-pill is-counting">
              {formatRecitationCountdown(session.remainingMs)}
            </span>
          )}

          {session.phase === 'paused' && session.pausedFrom === 'memorizing' && (
            <span className="recite-dock-status-pill is-paused">
              剩 {formatRecitationCountdown(session.remainingMs)}
            </span>
          )}

          {isRecallBoardVisible && (
            <>
              <button
                id="recite-clear-slots-btn"
                type="button"
                className="recite-card-mini-btn"
                onClick={onClearSlots}
                title="清空全部方框"
              >
                <Trash2 size={12} aria-hidden="true" />
                <span>清空</span>
              </button>
              <button
                id="recite-rememorize-btn"
                type="button"
                className="recite-card-mini-btn"
                onClick={onRememorizeLine}
                title="重新倒计时记忆本行"
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>重记</span>
              </button>
            </>
          )}

          {onAuditionVerse && !(session.phase === 'paused' && session.pausedFrom === 'memorizing') && (
            <button
              id="recite-audition-verse-btn"
              type="button"
              className="recite-card-mini-btn"
              onClick={onAuditionVerse}
              title="试听当前句梵音"
            >
              <Volume2 size={12} aria-hidden="true" />
              <span>听音</span>
            </button>
          )}
        </div>

        <div className="theater-dock-right is-recite-right">
          {showLayersButton && onToggleLayers && (
            <button
              id="recite-dock-layers-btn"
              type="button"
              className={`theater-dock-text-btn theater-dock-layers-btn is-always-visible ${layersOpen ? 'is-open' : ''}`}
              onClick={onToggleLayers}
              aria-label="切换背诵文字层"
              aria-expanded={layersOpen}
              title="勾选需要背诵的文字层（悉昙/拼读/IAST/古汉/天城/释义）"
            >
              <Layers size={13} aria-hidden="true" />
              <span>字层</span>
              {activeLayersCount > 0 && (
                <em className="theater-dock-layers-count">{activeLayersCount}</em>
              )}
            </button>
          )}

          {isParallelLayout && onExitParallelLayout && (
            <button
              type="button"
              className="theater-dock-text-btn theater-dock-unified-btn"
              onClick={onExitParallelLayout}
              title="切回多行合一悉昙背诵视图"
            >
              <LayoutGrid size={13} aria-hidden="true" />
              <span>合一</span>
            </button>
          )}

          <button
            id="recite-settings-toggle-btn"
            type="button"
            className={`theater-dock-text-btn recite-dock-settings-btn ${settingsOpen ? 'is-open' : ''}`}
            onClick={onToggleSettings}
            aria-expanded={settingsOpen}
            aria-controls="recite-settings-popover"
            title="调整每行背诵字数与记忆倒计时速度"
          >
            <SlidersHorizontal size={12} aria-hidden="true" />
            <span className="recite-settings-summary-text">
              {unitsSummary} · {speedSummary}
            </span>
          </button>

          <button
            type="button"
            className="theater-dock-icon-btn theater-dock-fullscreen-btn"
            onClick={onToggleBrowserFullscreen}
            title={isBrowserFullscreen ? '退出浏览器全屏' : '进入浏览器全屏'}
            aria-label={isBrowserFullscreen ? '退出浏览器全屏' : '进入浏览器全屏'}
          >
            {isBrowserFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>

        {/* Serene Progressive-Disclosure Recitation Settings Popover (Desktop card / Mobile bottom sheet) */}
        <div
          id="recite-settings-popover"
          className={`theater-mode-settings-popover is-recite-popover ${settingsOpen ? 'is-open' : ''}`}
          data-theme-mode={theme}
          role="dialog"
          aria-label="背诵参数设置"
          aria-hidden={!settingsOpen}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="theater-layer-sheet-grabber" aria-hidden="true" />
          <div className="theater-popover-head">
            <span>
              <SlidersHorizontal size={13} aria-hidden="true" />
              背诵设置
            </span>
            {onCloseSettings && (
              <button
                type="button"
                className="theater-popover-close"
                onClick={onCloseSettings}
                aria-label="关闭背诵设置"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Setting 1: 每行内容多少 */}
          <div id="recite-setting-units" className="theater-mode-popover-section">
            <div className="recite-popover-row-head">
              <span className="theater-popover-label">每行字数</span>
              <div className="recite-stepper-pill is-dock-compact">
                <button
                  id="recite-units-dec"
                  type="button"
                  disabled={!settings.useOriginalVerses && settings.unitsPerLine <= RECITATION_MIN_UNITS}
                  onClick={() =>
                    onUpdateSettings({
                      useOriginalVerses: false,
                      unitsPerLine: Math.max(RECITATION_MIN_UNITS, settings.unitsPerLine - 1),
                    })
                  }
                  aria-label="减少每行字数"
                >
                  <Minus size={11} />
                </button>
                <span id="recite-units-value" className="recite-stepper-val">
                  {settings.useOriginalVerses ? '原句' : `${settings.unitsPerLine}字`}
                </span>
                <button
                  id="recite-units-inc"
                  type="button"
                  disabled={!settings.useOriginalVerses && settings.unitsPerLine >= RECITATION_MAX_UNITS}
                  onClick={() =>
                    onUpdateSettings({
                      useOriginalVerses: false,
                      unitsPerLine: Math.min(RECITATION_MAX_UNITS, settings.unitsPerLine + 1),
                    })
                  }
                  aria-label="增加每行字数"
                >
                  <Plus size={11} />
                </button>
              </div>
            </div>

            <div className="recite-preset-chips is-popover-presets" role="group" aria-label="快捷每行字数">
              {RECITATION_UNITS_PRESETS.map((n) => {
                const isSel = !settings.useOriginalVerses && settings.unitsPerLine === n;
                return (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={isSel}
                    className={`recite-preset-chip ${isSel ? 'is-selected' : ''}`}
                    onClick={() => onUpdateSettings({ useOriginalVerses: false, unitsPerLine: n })}
                  >
                    {n}字
                  </button>
                );
              })}
              {hasMultipleVerses && (
                <button
                  type="button"
                  aria-pressed={settings.useOriginalVerses}
                  className={`recite-preset-chip ${settings.useOriginalVerses ? 'is-selected' : ''}`}
                  onClick={() =>
                    onUpdateSettings({ useOriginalVerses: !settings.useOriginalVerses })
                  }
                  title="按原语义分句每行一张闪卡"
                >
                  原句
                </button>
              )}
            </div>
          </div>

          {/* Setting 2: 倒计时速度 */}
          <div id="recite-setting-speed" className="theater-mode-popover-section">
            <div className="recite-popover-row-head">
              <span className="theater-popover-label">记忆倒计时</span>
              <div className="recite-stepper-pill is-dock-compact">
                <button
                  id="recite-speed-dec"
                  type="button"
                  disabled={settings.countdownSeconds <= RECITATION_MIN_SECONDS}
                  onClick={() =>
                    onUpdateSettings({
                      countdownSeconds: Math.max(
                        RECITATION_MIN_SECONDS,
                        settings.countdownSeconds - 1
                      ),
                    })
                  }
                  aria-label="加快倒计时（减少1秒）"
                >
                  <Minus size={11} />
                </button>
                <span id="recite-speed-value" className="recite-stepper-val is-wide">
                  {formatCountdownSpeedLabel(settings.countdownSeconds)}
                </span>
                <button
                  id="recite-speed-inc"
                  type="button"
                  disabled={settings.countdownSeconds >= RECITATION_MAX_SECONDS}
                  onClick={() =>
                    onUpdateSettings({
                      countdownSeconds: Math.min(
                        RECITATION_MAX_SECONDS,
                        settings.countdownSeconds + 1
                      ),
                    })
                  }
                  aria-label="放慢倒计时（增加1秒）"
                >
                  <Plus size={11} />
                </button>
              </div>
            </div>

            <div className="recite-preset-chips is-popover-presets" role="group" aria-label="快捷倒计时速度">
              {RECITATION_SPEED_PRESETS.map((preset) => {
                const isSel = settings.countdownSeconds === preset.seconds;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSel}
                    className={`recite-preset-chip ${isSel ? 'is-selected' : ''}`}
                    onClick={() => onUpdateSettings({ countdownSeconds: preset.seconds })}
                    title={`${preset.labelZh}（每行记忆倒计时 ${preset.seconds} 秒）`}
                  >
                    {preset.labelZh} · {preset.seconds}s
                  </button>
                );
              })}
            </div>
          </div>

          <p className="theater-mode-popover-footnote">
            需要背诵的文字会自动同步下方「字层」中所选内容
          </p>
        </div>
      </div>
    </>
  );
};
