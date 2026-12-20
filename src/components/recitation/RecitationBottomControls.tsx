import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Minus,
  Play,
  Plus,
  Square,
} from 'lucide-react';
import {
  RECITATION_MAX_SECONDS,
  RECITATION_MAX_UNITS,
  RECITATION_MIN_SECONDS,
  RECITATION_MIN_UNITS,
  RECITATION_SCRIPT_DEFS,
  RECITATION_SPEED_PRESETS,
  RECITATION_UNITS_PRESETS,
  formatCountdownSpeedLabel,
  formatRecitationCountdown,
  type RecitationScriptId,
  type RecitationSessionState,
  type RecitationSettings,
} from '../../core/recitation/recitationEngine';

export interface RecitationBottomControlsProps {
  theme: 'light' | 'dark';
  session: RecitationSessionState;
  settings: RecitationSettings;
  onUpdateSettings: (patch: Partial<RecitationSettings>) => void;
  scriptId: RecitationScriptId;
  availableScripts: readonly RecitationScriptId[];
  onSelectScript: (scriptId: RecitationScriptId) => void;
  currentLineNumber: number;
  totalLines: number;
  canStepPrev: boolean;
  canStepNext: boolean;
  hasMultipleVerses: boolean;
  onStartOrStop: () => void;
  onStepPrev: () => void;
  onStepNext: () => void;
  isBrowserFullscreen: boolean;
  onToggleBrowserFullscreen: () => void;
}

/**
 * In-Place Bottom Cinema Dock bar when Recitation Mode is active inside the native Theater.
 * Sits right inside `#theater-cinema-dock` at the bottom of the screen, keeping Start/Stop,
 * line progress, 每行字数 (line content amount), and 倒计时速度 (countdown speed) always
 * within one tap without switching screens or obscuring the stage.
 */
export const RecitationBottomControls: React.FC<RecitationBottomControlsProps> = ({
  theme,
  session,
  settings,
  onUpdateSettings,
  scriptId,
  availableScripts,
  onSelectScript,
  currentLineNumber,
  totalLines,
  canStepPrev,
  canStepNext,
  hasMultipleVerses,
  onStartOrStop,
  onStepPrev,
  onStepNext,
  isBrowserFullscreen,
  onToggleBrowserFullscreen,
}) => {
  const isRunningActive = session.phase === 'memorizing' || session.phase === 'recalling';

  return (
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
          className={`recite-main-action-btn is-dock-compact ${isRunningActive ? 'is-stop' : 'is-start'}`}
          onClick={onStartOrStop}
        >
          {isRunningActive ? (
            <>
              <Square size={13} fill="currentColor" aria-hidden="true" />
              <span>停止</span>
            </>
          ) : session.phase === 'paused' ? (
            <>
              <Play size={13} fill="currentColor" aria-hidden="true" />
              <span>
                开始背诵
                {session.pausedFrom === 'memorizing'
                  ? ` (${formatRecitationCountdown(session.remainingMs)})`
                  : ''}
              </span>
            </>
          ) : (
            <>
              <Play size={13} fill="currentColor" aria-hidden="true" />
              <span>{session.phase === 'completed' ? '重新背诵' : '开始背诵'}</span>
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
      </div>

      <div className="theater-dock-right is-recite-right">
        {availableScripts.length > 1 && (
          <div className="recite-dock-script-select-wrap" title="选择拖字拼背的文字层">
            <span className="recite-setting-label">拼背</span>
            <select
              id="recite-script-select"
              className="recite-dock-select"
              aria-label="选择拼背文字层"
              value={scriptId}
              onChange={(e) => onSelectScript(e.target.value as RecitationScriptId)}
            >
              {availableScripts.map((sid) => {
                const def = RECITATION_SCRIPT_DEFS.find((d) => d.id === sid)!;
                return (
                  <option key={sid} value={sid}>
                    {def.shortLabelZh}
                  </option>
                );
              })}
            </select>
          </div>
        )}

        {/* Setting 1: 每行内容多少 */}
        <div id="recite-setting-units" className="recite-setting-group is-dock-compact">
          <span className="recite-setting-label">每行字数</span>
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

          <div className="recite-preset-chips is-dock-presets" role="group" aria-label="快捷每行字数">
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
                  {n}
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

        <span className="recite-setting-sep is-dock-sep" aria-hidden="true" />

        {/* Setting 2: 倒计时速度 */}
        <div id="recite-setting-speed" className="recite-setting-group is-dock-compact">
          <span className="recite-setting-label">倒计时</span>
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

          <div className="recite-preset-chips is-dock-presets" role="group" aria-label="快捷倒计时速度">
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
                  {preset.labelZh}
                </button>
              );
            })}
          </div>
        </div>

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
