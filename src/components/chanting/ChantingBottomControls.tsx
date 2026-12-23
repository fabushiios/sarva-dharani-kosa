import React from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Maximize2,
  Mic,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Volume2,
} from 'lucide-react';
import {
  CHANTING_COLOR_PALETTES,
  type ChantingColorThemeId,
  type ChantingPronunciationStandard,
  type ChantingSettings,
  type ChantingVideoAspect,
} from '../../core/chanting/chantingAlignmentEngine';
import { formatChantingDuration } from '../../services/chanting/chantingVideoRecorder';
import type { PhoneRecognizerStatus } from '../../services/chanting/phoneticChantingEngine';

export interface ChantingBottomControlsProps {
  theme: 'light' | 'dark';
  phase: 'idle' | 'listening' | 'paused' | 'completed';
  settings: ChantingSettings;
  onUpdateSettings: (patch: Partial<ChantingSettings>) => void;
  /** On-device phone recognizer download/readiness state */
  phoneModelStatus?: PhoneRecognizerStatus;
  /** Retry downloading/initializing the on-device phone model after an error */
  onRetryPhoneModel?: () => void;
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
  isBrowserFullscreen: boolean;
  onToggleBrowserFullscreen: () => void;
}

/**
 * Native Bottom Cinema Dock bar when Chanting Mode ("念诵模式") is active inside the Theater.
 */
export const ChantingBottomControls: React.FC<ChantingBottomControlsProps> = ({
  theme,
  phase,
  settings,
  onUpdateSettings,
  phoneModelStatus,
  onRetryPhoneModel,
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
  isBrowserFullscreen,
  onToggleBrowserFullscreen,
}) => {
  const isListening = phase === 'listening';
  const isPaused = phase === 'paused';
  const isLight = theme === 'light';

  const modelReady = phoneModelStatus?.state === 'ready';
  const modelError = phoneModelStatus?.state === 'error';
  const modelWaiting = !isListening && !isPaused && !modelReady && !modelError;

  const modelDownloadPct =
    phoneModelStatus?.state === 'loading' && phoneModelStatus.total > 0
      ? Math.min(100, Math.round((phoneModelStatus.loaded / phoneModelStatus.total) * 100))
      : null;
  const modelInitializing =
    phoneModelStatus?.state === 'loading' &&
    phoneModelStatus.total > 0 &&
    phoneModelStatus.loaded >= phoneModelStatus.total;
  const modelLoadedMb =
    phoneModelStatus?.state === 'loading' && phoneModelStatus.loaded > 0
      ? `${Math.round(phoneModelStatus.loaded / (1024 * 1024))}MB`
      : null;

  const modelStatusMeta = (() => {
    const st = phoneModelStatus;
    if (!st || st.state === 'idle') {
      return {
        cls: 'is-loading',
        label: '模型准备中',
        title: '正在准备下载端侧音素模型，下载完成后即可开始精准跟诵',
      };
    }
    if (st.state === 'ready') {
      return {
        cls: 'is-ready',
        label: '精准跟诵',
        title: '端侧音素模型已就绪，支持逐音节跟诵定位与发音纠错',
      };
    }
    if (st.state === 'loading') {
      if (modelInitializing) {
        return {
          cls: 'is-loading',
          label: '模型初始化…',
          title: '端侧发音模型已下载完成，正在初始化 WASM 推理引擎',
        };
      }
      const pct = modelDownloadPct !== null ? Math.min(99, modelDownloadPct) : null;
      return {
        cls: 'is-loading',
        label: pct !== null ? `模型 ${pct}%` : modelLoadedMb ? `模型 ${modelLoadedMb}` : '模型下载中',
        title: '正在下载并初始化端侧发音模型，完成后即可开始精准跟诵',
      };
    }
    return {
      cls: 'is-error',
      label: '模型下载失败',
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

        {completedSyllables > 0 && (
          <button
            id="chant-reset-line-btn"
            type="button"
            className="chant-dock-mini-btn"
            onClick={onResetLine}
            title="重置本句高亮进度"
          >
            <RotateCcw size={11} aria-hidden="true" />
            <span>重念本句</span>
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
            <Volume2 size={11} aria-hidden="true" />
            <span>示范音</span>
          </button>
        )}

        {(isListening || isPaused || hasRecordedAudio) && (
          <button
            id="chant-finish-export-btn"
            type="button"
            disabled={isFinalizingExport}
            className="chant-dock-finish-btn"
            onClick={onFinishAndExport}
            title="完成本次念诵并导出念诵视频或音频"
          >
            <CheckCircle2 size={13} aria-hidden="true" />
            <span>{isFinalizingExport ? '正在生成…' : '完成并导出'}</span>
          </button>
        )}
      </div>

      <div className="theater-dock-right is-chant-right">
        <span
          id="chant-model-status"
          className={`chant-model-status-pill ${modelStatusMeta.cls}`}
          title={modelStatusMeta.title}
        >
          <span className="chant-model-status-dot" aria-hidden="true" />
          <span>{modelStatusMeta.label}</span>
        </span>

        <select
          id="chant-standard-select"
          className="chant-dock-select"
          aria-label="发音评判标准"
          value={settings.pronunciationStandard}
          onChange={(e) =>
            onUpdateSettings({
              pronunciationStandard: e.target.value as ChantingPronunciationStandard,
            })
          }
          title="选择发音评判标准：任意栏（梵音/拼读/古汉皆可）或严格梵音（检查送气、长短音、卷舌）"
        >
          <option value="any-column">任意栏跟诵</option>
          <option value="sanskrit-strict">严格梵音</option>
        </select>

        <select
          id="chant-noise-filter-select"
          className="chant-dock-select"
          aria-label="环境降噪档位"
          value={settings.sensitivity}
          onChange={(e) =>
            onUpdateSettings({
              sensitivity: e.target.value as ChantingSettings['sensitivity'],
            })
          }
          title="环境抗干扰与近讲降噪：强抗噪适合周围有电视或人声，轻声灵敏适合安静环境轻声念诵"
        >
          <option value="balanced">标准抗噪</option>
          <option value="gentle">强抗噪</option>
          <option value="sensitive">轻声灵敏</option>
        </select>

        <div
          className="chant-dock-color-dots"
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
                className={`chant-color-preset-btn ${active ? 'is-active' : ''}`}
                onClick={() =>
                  onUpdateSettings({ colorTheme: pal.id as ChantingColorThemeId })
                }
                title={`双色配色：${pal.labelZh}（已念 / 未念）`}
              >
                <span
                  className="chant-color-dot-pair"
                  style={{ background: c.doneColor }}
                  aria-hidden="true"
                />
                <span
                  className="chant-color-dot-pair"
                  style={{ background: c.pendingColor }}
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </div>

        <button
          id="chant-aspect-toggle-btn"
          type="button"
          disabled={isListening || isPaused}
          className="chant-dock-mini-btn"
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
          <span>{settings.videoAspect === '16:9' ? '16:9 视频' : '9:16 竖屏'}</span>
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
    </div>
  );
};
