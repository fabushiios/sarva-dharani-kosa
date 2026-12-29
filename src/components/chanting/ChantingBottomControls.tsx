import '../../styles/mobileProgressBar.css';
import React, { useCallback, useEffect, useMemo } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Film,
  Layers,
  LayoutGrid,
  LayoutList,
  Loader2,
  Maximize2,
  Mic,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import {
  CHANTING_COLOR_PALETTES,
  type ChantingColorThemeId,
  type ChantingNoiseDefenseMode,
  type ChantingPracticeMode,
  type ChantingPronunciationStandard,
  type ChantingRecognitionMode,
  type ChantingSettings,
  type ChantingVideoAspect,
} from '../../core/chanting/chantingAlignmentEngine';
import type { DharaniVerse } from '../../types/kosaTypes';
import { formatChantingDuration } from '../../services/chanting/chantingVideoRecorder';
import {
  getNeuralPhoneRecognizerStatus,
  primeChantingRecognitionMode,
  setActiveChantingRecognitionMode,
  type PhoneRecognizerStatus,
} from '../../services/chanting/phoneticChantingEngine';
import { TheaterBottomRainbowScrubber } from '../theater/TheaterBottomRainbowScrubber';
import type { RainbowRailPlan } from '../../core/theater/theaterRainbowRail';

const EMPTY_CHANT_VERSES: readonly DharaniVerse[] = [];

export interface TheaterDockChapterControlsProps {
  activeChapter: { ordinalLabel: string; shortTitle: string; title: string };
  totalChapters: number;
  prevChapter: { ordinalLabel: string; title: string } | null;
  nextChapter: { ordinalLabel: string; title: string } | null;
  isMantraOnly?: boolean;
  level2MantraCount?: number;
  activeLevel2Mantra?: { ordinalLabel: string; shortTitle: string; title: string } | null;
  isMantraPopoverOpen?: boolean;
  onToggleMantraPopover?: () => void;
  isDrawerOpen: boolean;
  onToggleDrawer: () => void;
  onStepChapter: (delta: -1 | 1) => void;
}

export interface ChantingBottomControlsProps {
  theme: 'light' | 'dark';
  phase: 'idle' | 'listening' | 'paused' | 'completed';
  settings: ChantingSettings;
  onUpdateSettings: (patch: Partial<ChantingSettings>) => void;
  /** On-device phone recognizer download/readiness state */
  phoneModelStatus?: PhoneRecognizerStatus;
  /** Actual currently active recognition engine reported by LiveChantingController */
  activeEngine?: string;
  /** Retry downloading/initializing the on-device phone model after an error */
  onRetryPhoneModel?: () => void;
  /** Optional stage verses so hovering the chapter/verse scrubber displays rich previews */
  verses?: readonly DharaniVerse[];
  verseNumber: number;
  totalVerses: number;
  segmentIdx: number;
  segmentCount: number;
  completedSyllables: number;
  totalSyllables: number;
  elapsedSec: number;
  hasRecordedAudio: boolean;
  isFinalizingExport: boolean;
  canStepPrev: boolean;
  canStepNext: boolean;
  onStartOrPause: () => void;
  onFinishAndExport: () => void;
  onStepPrev: () => void;
  onStepNext: () => void;
  onResetLine: () => void;
  onAuditionVerse?: () => void;
  /** Optional direct verse seek handler (falls back to synced #theater-rainbow-verse-rail slot click) */
  onSeekVerse?: (verseIdx: number) => void;
  /** Optional shared chapter-aware rainbow rail plan */
  rainbowPlan?: RainbowRailPlan;
  /** Optional chapter selector callback when clicking/dragging a chapter bar */
  onSelectChapter?: (chapterIndex: number, targetVerseIdx: number) => void;
  /** Inline desktop chapter directory trigger + prev/next chapter stepper (parity with Listen dock) */
  chapterControls?: TheaterDockChapterControlsProps | null;
  /** Theater continuous-play ("连播") switch state, synced with Listen Mode */
  autoAdvance?: boolean;
  onToggleAutoAdvance?: () => void;
  /** True when the current entry belongs to a multi-entry sutra collection (合集) */
  inSutraCollection?: boolean;
  /** True when the collection has another chantable episode after the current entry */
  hasNextCollectionEpisode?: boolean;
  collectionLabelZh?: string;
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
  /** Progressive-disclosure chanting settings popover state */
  settingsOpen?: boolean;
  onToggleSettings?: () => void;
  onCloseSettings?: () => void;
  /** Optional Classical Chinese Buddhist Ruby annotation mode (shown in 念诵设置 for Han sutra cards) */
  hanRubyMode?: 'off' | 'overrides' | 'all';
  onChangeHanRubyMode?: (next: 'off' | 'overrides' | 'all') => void;
}

/**
 * Minimalist Bottom Cinema Dock when Chanting Mode ("念诵模式") is active.
 * Includes the bottom rainbow verse & intra-verse syllable progress bar (`#theater-video-scrubber`)
 * so mobile & desktop always display live bottom progress and allow tap/drag verse seeking.
 */
export const ChantingBottomControls: React.FC<ChantingBottomControlsProps> = ({
  theme,
  phase,
  settings,
  onUpdateSettings,
  phoneModelStatus,
  activeEngine,
  onRetryPhoneModel,
  verses = EMPTY_CHANT_VERSES,
  verseNumber,
  totalVerses,
  segmentIdx,
  segmentCount,
  completedSyllables,
  totalSyllables,
  elapsedSec,
  hasRecordedAudio,
  isFinalizingExport,
  canStepPrev,
  canStepNext,
  onStartOrPause,
  onFinishAndExport,
  onStepPrev,
  onStepNext,
  onResetLine,
  onAuditionVerse,
  onSeekVerse,
  rainbowPlan,
  onSelectChapter,
  chapterControls = null,
  autoAdvance = true,
  onToggleAutoAdvance,
  inSutraCollection = false,
  hasNextCollectionEpisode = false,
  collectionLabelZh,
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
  hanRubyMode,
  onChangeHanRubyMode,
}) => {
  const isListening = phase === 'listening';
  const isPaused = phase === 'paused';
  const isCompleted = phase === 'completed';
  const isLight = theme === 'light';

  const focusVerseIdx = Math.max(0, Math.min(Math.max(0, totalVerses - 1), verseNumber - 1));

  const intraVerseProgress = useMemo<number>(() => {
    const safeSegCount = Math.max(1, segmentCount);
    const clampedSeg = Math.max(0, Math.min(safeSegCount - 1, segmentIdx));
    const subRatio =
      phase === 'completed'
        ? 1
        : totalSyllables > 0
          ? Math.min(1, Math.max(0, completedSyllables / totalSyllables))
          : 0;
    return Math.min(1, Math.max(0, (clampedSeg + subRatio) / safeSegCount));
  }, [phase, segmentCount, segmentIdx, completedSyllables, totalSyllables]);

  const handleSeekVerseFromScrubber = useCallback(
    (targetVerseIdx: number) => {
      const clampedTarget = Math.max(0, Math.min(Math.max(0, totalVerses - 1), targetVerseIdx));
      if (onSeekVerse) {
        onSeekVerse(clampedTarget);
        return;
      }
      if (typeof document !== 'undefined') {
        const rail = document.getElementById('theater-rainbow-verse-rail');
        if (rail) {
          const exactBtn = rail.querySelector<HTMLButtonElement>(
            `.theater-rainbow-block-btn[data-verse-idx="${clampedTarget}"]`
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
              const dist = Math.abs(vIdx - clampedTarget);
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
      if (clampedTarget < focusVerseIdx && canStepPrev) {
        onStepPrev();
      } else if (clampedTarget > focusVerseIdx && canStepNext) {
        onStepNext();
      }
    },
    [totalVerses, onSeekVerse, focusVerseIdx, canStepPrev, canStepNext, onStepPrev, onStepNext]
  );

  const effectiveRecMode: ChantingRecognitionMode =
    settings.recognitionMode === 'model' ? 'model' : 'programmatic';
  primeChantingRecognitionMode(effectiveRecMode);
  useEffect(() => {
    setActiveChantingRecognitionMode(effectiveRecMode);
  }, [effectiveRecMode]);

  const isModelMode = effectiveRecMode === 'model';
  const effectiveModelSt = isModelMode
    ? phoneModelStatus ?? getNeuralPhoneRecognizerStatus()
    : undefined;
  const modelReady = !isModelMode || effectiveModelSt?.state === 'ready';
  const modelError = isModelMode && effectiveModelSt?.state === 'error';
  const modelWaiting = isModelMode && !isListening && !isPaused && !modelReady && !modelError;

  const modelDownloadPct =
    isModelMode && effectiveModelSt?.state === 'loading' && effectiveModelSt.total > 0
      ? Math.min(100, Math.round((effectiveModelSt.loaded / effectiveModelSt.total) * 100))
      : null;
  const modelInitializing =
    isModelMode &&
    effectiveModelSt?.state === 'loading' &&
    effectiveModelSt.total > 0 &&
    effectiveModelSt.loaded >= effectiveModelSt.total;
  const modelLoadedMb =
    isModelMode && effectiveModelSt?.state === 'loading' && effectiveModelSt.loaded > 0
      ? `${Math.round(effectiveModelSt.loaded / (1024 * 1024))}MB`
      : null;

  const modelStatusMeta = (() => {
    if (!isModelMode) {
      return {
        cls: 'is-ready',
        label: '程序精准',
        shortLabel: '设置',
        title: '纯程序零等待精准识音已就绪（点开即念）· 点击调整识别方式、发音标准与双色高亮',
      };
    }
    const st = effectiveModelSt;
    if ((isListening || isPaused) && activeEngine === 'programmatic' && st?.state !== 'error') {
      const pct = modelDownloadPct !== null ? Math.min(99, modelDownloadPct) : null;
      return {
        cls: 'is-loading',
        label: modelInitializing
          ? '切换模型中…'
          : pct !== null
            ? `加载模型 ${pct}%`
            : '加载模型中',
        shortLabel: pct !== null ? `${pct}%` : '切换中',
        title: '神经网络模型加载中，当前由程序识音无缝衔接，模型就绪后将自动切换为模型识别',
      };
    }
    if (!st || st.state === 'idle') {
      return {
        cls: 'is-loading',
        label: '模型准备中',
        shortLabel: '准备中',
        title: '正在准备下载端侧音素模型，下载完成后即可开始精准跟诵',
      };
    }
    if (st.state === 'ready') {
      return {
        cls: 'is-ready',
        label: '模型精准',
        shortLabel: '设置',
        title: '端侧神经网络音素模型已就绪 · 点击调整识别方式、发音标准与双色高亮',
      };
    }
    if (st.state === 'loading') {
      if (modelInitializing) {
        return {
          cls: 'is-loading',
          label: '模型初始化…',
          shortLabel: '初始化',
          title: '端侧发音模型已下载完成，正在初始化 WASM 推理引擎',
        };
      }
      const pct = modelDownloadPct !== null ? Math.min(99, modelDownloadPct) : null;
      return {
        cls: 'is-loading',
        label: pct !== null ? `模型 ${pct}%` : modelLoadedMb ? `模型 ${modelLoadedMb}` : '模型下载中',
        shortLabel: pct !== null ? `${pct}%` : '加载中',
        title: '正在下载并初始化端侧发音模型，完成后即可开始精准跟诵',
      };
    }
    return {
      cls: 'is-error',
      label: '模型下载失败',
      shortLabel: '异常',
      title: `端侧模型暂不可用（${st.message}），请点击重试下载`,
    };
  })();

  const startWaitingLabel = modelInitializing
    ? '模型初始化中…'
    : modelDownloadPct !== null
      ? `模型下载中 ${Math.min(99, modelDownloadPct)}%`
      : modelLoadedMb
        ? `模型下载中 ${modelLoadedMb}`
        : '准备发音模型…';

  return (
    <>
      {totalVerses > 0 && (
        <TheaterBottomRainbowScrubber
          verses={verses}
          totalVerses={totalVerses}
          focusVerseIdx={focusVerseIdx}
          isPlaying={false}
          theme={theme}
          practiceMode="chant"
          intraVerseProgress={intraVerseProgress}
          rainbowPlan={rainbowPlan}
          onSeekVerse={handleSeekVerseFromScrubber}
          onSelectChapter={onSelectChapter}
        />
      )}
      <div
        id="chant-bottom-dock"
        className="theater-dock-bar is-chant-dock-bar"
        data-theme-mode={theme}
        role="region"
        aria-label="念诵模式语音识别与录制控制"
      >
        <div className="theater-dock-left is-chant-left">
          <button
            id="chant-start-pause-btn"
            type="button"
            disabled={totalVerses === 0 || isFinalizingExport || modelWaiting}
            className={`chant-dock-mic-btn ${
              isListening
                ? 'is-listening'
                : isPaused
                  ? 'is-paused'
                  : modelError
                    ? 'is-model-error'
                    : modelWaiting
                      ? 'is-model-loading'
                      : ''
            }`}
            style={
              modelWaiting && modelDownloadPct !== null
                ? ({ '--model-progress': `${modelDownloadPct}%` } as React.CSSProperties)
                : undefined
            }
            onClick={modelError && onRetryPhoneModel ? onRetryPhoneModel : onStartOrPause}
            aria-label={
              isListening
                ? '暂停念诵'
                : isPaused
                  ? '继续念诵'
                  : isCompleted
                    ? '再念一遍'
                    : modelError
                      ? '重试下载模型'
                      : modelWaiting
                        ? startWaitingLabel
                        : '开始念诵'
            }
            title={
              isListening
                ? '暂停念诵识别与录制 (Space)'
                : isPaused
                  ? '继续念诵识别与录制 (Space)'
                  : isCompleted
                    ? '本篇已念完 · 点击重新从第 1 句开始念诵 (Space)'
                    : modelError
                      ? '点击重新下载端侧发音模型'
                      : modelWaiting
                        ? '正在下载并初始化端侧发音模型，完成后即可开始精准跟诵'
                        : '开启麦克风开始精准跟诵，实时高亮并录制视频/音频 (Space)'
            }
          >
            {isListening ? (
              <>
                <Pause size={14} fill="currentColor" aria-hidden="true" />
                <span>暂停念诵</span>
              </>
            ) : isPaused ? (
              <>
                <Play size={14} fill="currentColor" aria-hidden="true" />
                <span>继续念诵</span>
              </>
            ) : isCompleted ? (
              <>
                <RotateCcw size={14} aria-hidden="true" />
                <span>再念一遍</span>
              </>
            ) : modelError ? (
              <>
                <RefreshCw size={14} aria-hidden="true" />
                <span>重试下载模型</span>
              </>
            ) : modelWaiting ? (
              <>
                <Loader2 size={14} className="chant-spin-icon" aria-hidden="true" />
                <span>{startWaitingLabel}</span>
              </>
            ) : (
              <>
                <Mic size={14} aria-hidden="true" />
                <span>开始念诵</span>
              </>
            )}
          </button>

          {(isListening || isPaused || elapsedSec > 0) && (
            <span id="chant-recording-timer" className="chant-dock-timer-pill" role="status">
              {isListening && <span className="chant-live-dot" aria-hidden="true" />}
              <span>{formatChantingDuration(elapsedSec)}</span>
            </span>
          )}

          {totalVerses > 0 && (
            <div className="recite-line-stepper is-dock-compact" aria-label="切换念诵句段">
              <button
                id="chant-prev-line-btn"
                type="button"
                disabled={!canStepPrev}
                onClick={onStepPrev}
                aria-label="上一句"
              >
                <ChevronLeft size={13} />
              </button>
              <span className="recite-line-counter">
                第 {verseNumber} / {totalVerses} 句
                {segmentCount > 1 ? ` · ${segmentIdx + 1}/${segmentCount}` : ''}
                {totalSyllables > 0 ? ` (${completedSyllables}/${totalSyllables})` : ''}
              </span>
              <button
                id="chant-next-line-btn"
                type="button"
                disabled={!canStepNext}
                onClick={onStepNext}
                aria-label="下一句"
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
                  title={`${chapterControls.isMantraOnly ? '上一咒' : '上一章'}：${chapterControls.prevChapter.ordinalLabel} · ${chapterControls.prevChapter.title} (Shift+←)`}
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
                    ? `${chapterControls.isMantraOnly ? '下一咒' : '下一章'}：${chapterControls.nextChapter.ordinalLabel} · ${chapterControls.nextChapter.title} (Shift+→)`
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

          {completedSyllables > 0 && (
            <button
              id="chant-reset-line-btn"
              type="button"
              className="chant-dock-mini-btn"
              onClick={onResetLine}
              title="重置本句高亮进度"
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>重念</span>
            </button>
          )}

          {onAuditionVerse && !isListening && (
            <button
              id="chant-audition-verse-btn"
              type="button"
              className="chant-dock-mini-btn"
              onClick={onAuditionVerse}
              title="试听当前句 48kHz 梵音示范"
            >
              <Volume2 size={12} aria-hidden="true" />
              <span>示范</span>
            </button>
          )}

          {(isListening || isPaused || hasRecordedAudio) && (
            <button
              id="chant-finish-export-btn"
              type="button"
              disabled={isFinalizingExport}
              className={`chant-dock-finish-btn ${isCompleted ? 'is-ready-export' : ''}`}
              onClick={onFinishAndExport}
              title={
                isCompleted
                  ? '手动打开导出窗口并开始生成念诵视频或音频'
                  : '结束本次念诵并打开导出窗口生成念诵视频或音频'
              }
            >
              {isCompleted ? (
                <Film size={13} aria-hidden="true" />
              ) : (
                <CheckCircle2 size={13} aria-hidden="true" />
              )}
              <span>
                {isFinalizingExport ? '生成中…' : isCompleted ? '导出视频' : '完成导出'}
              </span>
            </button>
          )}
        </div>

        <div className="theater-dock-right is-chant-right">
          {showLayersButton && onToggleLayers && (
            <button
              id="chant-dock-layers-btn"
              type="button"
              className={`theater-dock-text-btn theater-dock-layers-btn is-always-visible ${layersOpen ? 'is-open' : ''}`}
              onClick={onToggleLayers}
              aria-label="切换显示文字层与排版"
              aria-expanded={layersOpen}
              title="切换显示文字层（悉昙/拼读/IAST/古汉/天城/释义）与全文复制"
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
              title="切回多行合一悉昙标注视图"
            >
              <LayoutGrid size={13} aria-hidden="true" />
              <span>合一</span>
            </button>
          )}

          {onToggleAutoAdvance && (
            <button
              id="chant-dock-autoadvance"
              type="button"
              className={`theater-dock-switch ${autoAdvance ? 'is-on' : ''}`}
              role="switch"
              aria-checked={autoAdvance}
              onClick={onToggleAutoAdvance}
              title={
                autoAdvance
                  ? hasNextCollectionEpisode
                    ? `合集连播已开启：念完本篇将自动切换《${collectionLabelZh || '当前合集'}》下一篇继续读诵 · 点击关闭`
                    : inSutraCollection
                      ? '合集连播已开启（当前为合集最后一篇）· 点击关闭'
                      : '连播已开启：在合集内念完将自动切换下一篇继续读诵 · 点击关闭'
                  : '开启合集连播：在合集内念完本篇后自动切换下一篇继续读诵'
              }
            >
              <Repeat size={13} aria-hidden="true" />
              <span>连播</span>
            </button>
          )}

          <button
            id="chant-settings-toggle-btn"
            type="button"
            className={`theater-dock-text-btn chant-dock-settings-btn ${modelStatusMeta.cls} ${settingsOpen ? 'is-open' : ''}`}
            onClick={onToggleSettings}
            aria-expanded={settingsOpen}
            aria-controls="chant-settings-popover"
            title={modelStatusMeta.title}
          >
            <span className="chant-model-status-dot" aria-hidden="true" />
            <SlidersHorizontal size={12} aria-hidden="true" />
            <span>{modelStatusMeta.shortLabel}</span>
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

        {/* Serene Progressive-Disclosure Chanting Settings Popover (Desktop card / Mobile bottom sheet) */}
        <div
          id="chant-settings-popover"
          className={`theater-mode-settings-popover is-chant-popover ${settingsOpen ? 'is-open' : ''}`}
          data-theme-mode={theme}
          role="dialog"
          aria-label="念诵偏好设置"
          aria-hidden={!settingsOpen}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="theater-layer-sheet-grabber" aria-hidden="true" />
          <div className="theater-popover-head">
            <span>
              <SlidersHorizontal size={13} aria-hidden="true" />
              念诵设置
            </span>
            <div className="theater-mode-popover-head-right">
              <span
                id="chant-model-status"
                className={`chant-model-status-pill ${modelStatusMeta.cls}`}
                title={modelStatusMeta.title}
              >
                <span className="chant-model-status-dot" aria-hidden="true" />
                <span>{modelStatusMeta.label}</span>
              </span>
              {onCloseSettings && (
                <button
                  type="button"
                  className="theater-popover-close"
                  onClick={onCloseSettings}
                  aria-label="关闭念诵设置"
                >
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          <div className="theater-mode-popover-section is-inline-row">
            <div className="theater-popover-label">识别方式</div>
            <button
              id="chant-recognition-mode-toggle-btn"
              type="button"
              className="chant-aspect-segmented-btn"
              onClick={() => {
                const nextMode: ChantingRecognitionMode =
                  settings.recognitionMode === 'model' ? 'programmatic' : 'model';
                setActiveChantingRecognitionMode(nextMode);
                onUpdateSettings({ recognitionMode: nextMode });
              }}
              title="程序识别：纯程序声学共振峰精准追踪，无需下载模型，点开即念；模型识别：使用端侧神经网络音素模型识音"
            >
              <span className={settings.recognitionMode !== 'model' ? 'is-active' : ''}>
                程序识别
              </span>
              <span className={settings.recognitionMode === 'model' ? 'is-active' : ''}>
                模型识别
              </span>
            </button>
          </div>

          <div className="theater-mode-popover-section is-inline-row">
            <div className="theater-popover-label">跟诵模式</div>
            <button
              id="chant-practice-mode-toggle-btn"
              type="button"
              className="chant-aspect-segmented-btn"
              onClick={() => {
                const nextMode: ChantingPracticeMode =
                  (settings.practiceMode ?? 'flow') === 'coach' ? 'flow' : 'coach';
                onUpdateSettings({ practiceMode: nextMode });
              }}
              title="流畅持诵：容错顺滑，专注持诵节奏；梵音正音：更细颗粒度发音校验"
            >
              <span className={(settings.practiceMode ?? 'flow') === 'flow' ? 'is-active' : ''}>
                流畅持诵
              </span>
              <span className={settings.practiceMode === 'coach' ? 'is-active' : ''}>
                梵音正音
              </span>
            </button>
          </div>

          <div className="theater-mode-popover-section">
            <div className="theater-popover-label">发音评判标准</div>
            <select
              id="chant-standard-select"
              className="chant-dock-select is-popover-select"
              aria-label="发音评判标准"
              value={settings.pronunciationStandard}
              onChange={(e) =>
                onUpdateSettings({
                  pronunciationStandard: e.target.value as ChantingPronunciationStandard,
                })
              }
              title="智能识音：根据你实际念诵的声音自动识别梵音、拼读或古汉，并动态匹配评分"
            >
              <option value="auto">智能识音（自动匹配梵音 / 拼读 / 古汉）</option>
              <option value="sanskrit-strict">严格梵音（检查送气、长短音、卷舌）</option>
              <option value="modern">拼读跟诵（现代汉字音读）</option>
              <option value="classical">古汉跟诵（传统汉译音读）</option>
              <option value="any-column">任意栏宽松（不限定栏位）</option>
            </select>
          </div>

          <div className="theater-mode-popover-section is-inline-row">
            <div className="theater-popover-label">收音环境</div>
            <button
              id="chant-noise-defense-toggle-btn"
              type="button"
              className="chant-aspect-segmented-btn"
              onClick={() => {
                const nextDefense: ChantingNoiseDefenseMode =
                  (settings.noiseDefense ?? 'auto') === 'quiet' ? 'auto' : 'quiet';
                onUpdateSettings({ noiseDefense: nextDefense });
              }}
              title="抗干扰：过滤旁人交谈与远场杂音；纯净独诵：安静环境下取消声纹与音量门控，极轻声也可识别"
            >
              <span className={(settings.noiseDefense ?? 'auto') === 'auto' ? 'is-active' : ''}>
                抗干扰
              </span>
              <span className={settings.noiseDefense === 'quiet' ? 'is-active' : ''}>
                纯净独诵
              </span>
            </button>
          </div>

          {hanRubyMode !== undefined && onChangeHanRubyMode && (
            <div className="theater-mode-popover-section">
              <div className="theater-popover-label">拼音标注</div>
              <div className="theater-popover-chips" role="group" aria-label="念诵拼音标注模式">
                <button
                  id="chant-ruby-all-btn"
                  type="button"
                  aria-pressed={hanRubyMode === 'all'}
                  className={`theater-pop-chip ${hanRubyMode === 'all' ? 'active' : ''}`}
                  onClick={() => onChangeHanRubyMode('all')}
                  title="为全部古汉字上方标注审音拼音（默认开启）"
                >
                  全字注音
                </button>
                <button
                  id="chant-ruby-overrides-btn"
                  type="button"
                  aria-pressed={hanRubyMode === 'overrides'}
                  className={`theater-pop-chip ${hanRubyMode === 'overrides' ? 'active' : ''}`}
                  onClick={() => onChangeHanRubyMode('overrides')}
                  title="仅为般若/南無/卷第/降伏等佛经特读字标注审音"
                >
                  难字审音
                </button>
                <button
                  id="chant-ruby-off-btn"
                  type="button"
                  aria-pressed={hanRubyMode === 'off'}
                  className={`theater-pop-chip ${hanRubyMode === 'off' ? 'active' : ''}`}
                  onClick={() => onChangeHanRubyMode('off')}
                  title="隐藏上方拼音，仅显示纯净古汉原文"
                >
                  纯古汉原文
                </button>
              </div>
            </div>
          )}

          <div className="theater-mode-popover-section">
            <div className="theater-popover-label">已念 / 未念双色配色</div>
            <div
              className="chant-dock-color-dots is-popover-palettes"
              role="group"
              aria-label="已念与未念双色字体方案"
            >
              {CHANTING_COLOR_PALETTES.map((pal) => {
                const c = isLight ? pal.light : pal.dark;
                const active = settings.colorTheme === pal.id;
                return (
                  <button
                    key={pal.id}
                    id={`chant-color-${pal.id}`}
                    type="button"
                    aria-pressed={active}
                    className={`chant-color-preset-btn is-labeled ${active ? 'is-active' : ''}`}
                    onClick={() =>
                      onUpdateSettings({ colorTheme: pal.id as ChantingColorThemeId })
                    }
                    title={`双色配色：${pal.labelZh}（已念 / 未念）`}
                  >
                    <span className="chant-color-swatch-pair" aria-hidden="true">
                      <span
                        className="chant-color-dot-pair"
                        style={{ background: c.doneColor }}
                      />
                      <span
                        className="chant-color-dot-pair"
                        style={{ background: c.pendingColor }}
                      />
                    </span>
                    <span className="chant-color-preset-name">{pal.labelZh}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="theater-mode-popover-section is-inline-row">
            <div className="theater-popover-label">录制视频画幅</div>
            <button
              id="chant-aspect-toggle-btn"
              type="button"
              disabled={isListening || isPaused}
              className="chant-aspect-segmented-btn"
              onClick={() =>
                onUpdateSettings({
                  videoAspect: (settings.videoAspect === '16:9'
                    ? '9:16'
                    : '16:9') as ChantingVideoAspect,
                })
              }
              title={
                isListening || isPaused
                  ? '录制过程中画幅已锁定'
                  : '切换导出念诵视频的画幅比例（16:9 横屏 / 9:16 竖屏）'
              }
            >
              <span className={settings.videoAspect === '16:9' ? 'is-active' : ''}>16:9 横屏</span>
              <span className={settings.videoAspect === '9:16' ? 'is-active' : ''}>9:16 竖屏</span>
            </button>
          </div>

          {onToggleAutoAdvance && (
            <div className="theater-mode-popover-section is-inline-row">
              <div className="theater-popover-label">合集连播</div>
              <button
                id="chant-settings-autoadvance-btn"
                type="button"
                role="switch"
                aria-checked={autoAdvance}
                className="chant-aspect-segmented-btn"
                onClick={onToggleAutoAdvance}
                title="开启后，在合集内念完本篇将自动切换下一篇继续读诵（不自动弹出导出）"
              >
                <span className={autoAdvance ? 'is-active' : ''}>自动连播</span>
                <span className={!autoAdvance ? 'is-active' : ''}>单篇停驻</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
};
