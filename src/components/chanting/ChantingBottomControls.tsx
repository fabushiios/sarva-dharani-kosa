import React from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Mic,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Volume2,
} from 'lucide-react';
import {
  CHANTING_COLOR_PALETTES,
  type ChantingColorThemeId,
  type ChantingEnginePreference,
  type ChantingSensitivity,
  type ChantingSettings,
  type ChantingVideoAspect,
} from '../../core/chanting/chantingAlignmentEngine';
import { formatChantingDuration } from '../../services/chanting/chantingVideoRecorder';

export interface ChantingBottomControlsProps {
  theme: 'light' | 'dark';
  phase: 'idle' | 'listening' | 'paused' | 'completed';
  settings: ChantingSettings;
  onUpdateSettings: (patch: Partial<ChantingSettings>) => void;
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
          disabled={totalVerses === 0 || isFinalizingExport}
          className={`chant-dock-mic-btn ${isListening ? 'is-listening' : isPaused ? 'is-paused' : ''}`}
          onClick={onStartOrPause}
          aria-label={isListening ? '暂停念诵' : isPaused ? '继续念诵' : '开始念诵'}
          title={
            isListening
              ? '暂停念诵识别与录制 (Space)'
              : isPaused
                ? '继续念诵识别与录制 (Space)'
                : '开启麦克风开始念诵，实时高亮并录制视频/音频 (Space)'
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
        <select
          id="chant-engine-select"
          className="chant-dock-select"
          aria-label="念诵语音识别引擎"
          value={settings.engine}
          onChange={(e) =>
            onUpdateSettings({ engine: e.target.value as ChantingEnginePreference })
          }
          title="选择念诵语音识别引擎"
        >
          <option value="auto">K歌融合跟诵 (推荐)</option>
          <option value="acoustic">纯声学 K歌节奏</option>
          <option value="asr-zh">语音精准校对 (中文)</option>
          <option value="asr-sa">梵音英印融合 (IAST)</option>
        </select>

        <select
          id="chant-sensitivity-select"
          className="chant-dock-select"
          aria-label="识别灵敏度"
          value={settings.sensitivity}
          onChange={(e) =>
            onUpdateSettings({ sensitivity: e.target.value as ChantingSensitivity })
          }
          title="调节念诵跟读灵敏度与节奏响应"
        >
          <option value="gentle">稳健防误触</option>
          <option value="balanced">标准 K歌</option>
          <option value="sensitive">极速灵敏</option>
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
          className="theater-dock-icon-btn"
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
