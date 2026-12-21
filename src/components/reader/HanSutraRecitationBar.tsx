/**
 * src/components/reader/HanSutraRecitationBar.tsx
 *
 * Shared Classical Chinese Buddhist Sutra Neural Recitation UI & Ruby Annotation System
 * used identically in `InlineOriginalTextPanel` (Main Reader + Fullscreen Original Modal)
 * and `CanonLibrary` (Full CBETA Canon Modal).
 *
 * Provides:
 *  - `HanSutraRecitationToolbarTrigger`: compact toolbar controls (`正音朗读` + `佛经注音` 3-mode toggle)
 *  - `HanSutraRecitationBar`: sticky studio control strip with real-time synchronized `<ruby>` clause
 *    readout, Buddhist审音 calibration chips, first-time ONNX download progress bar + instant-speech
 *    switch, voice/acoustics/speed controls, paragraph stepping, loop, auto-scroll, and WAV export
 *  - `HanRubyParagraphText`: scholarly `<ruby>` inline pinyin renderer (`overrides` = highlight Buddhist
 *    审音 & rare chars only; `all` = annotate every Han character)
 *  - `useHanSutraRecitation`: shared React hook handling engine subscription, Unihan hydration,
 *    auto-scroll sync, and paragraph start triggers
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Volume2,
  Square,
  SkipBack,
  SkipForward,
  Repeat,
  Navigation,
  Download,
  Loader2,
  BookOpenCheck,
  Sparkles,
  Zap,
  X,
} from 'lucide-react';
import {
  analyzeBuddhistChineseG2p,
  ensureUnihanPinyinLoaded,
  isUnihanPinyinLoaded,
  type HanSyllableToken,
} from '../../core/chinese/buddhistG2p';
import {
  HAN_KOKORO_VOICES,
  hasCachedChineseKokoroModel,
  type HanKokoroVoiceId,
} from '../../services/audio/chineseKokoroOnnxEngine';
import {
  hanSutraAudioEngine,
  type HanSutraAudioMode,
  type HanSutraParagraphInput,
  type HanSutraPlaybackState,
} from '../../services/audio/hanSutraAudioEngine';

export type HanRubyMode = 'off' | 'overrides' | 'all';

const RUBY_MODE_STORAGE_KEY = 'sarva_han_ruby_mode';

function loadSavedRubyMode(): HanRubyMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'off';
    const raw = window.localStorage.getItem(RUBY_MODE_STORAGE_KEY);
    if (raw === 'overrides' || raw === 'all' || raw === 'off') return raw;
  } catch {
    // ignore
  }
  return 'off';
}

function saveRubyMode(mode: HanRubyMode): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(RUBY_MODE_STORAGE_KEY, mode);
    }
  } catch {
    // ignore
  }
}

export interface UseHanSutraRecitationParams {
  scriptureId: string;
  scriptureTitle: string;
  paragraphs: ReadonlyArray<HanSutraParagraphInput>;
  enabled: boolean;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  paraAttrName?: 'data-orig-para' | 'data-para-idx';
}

export function useHanSutraRecitation({
  scriptureId,
  scriptureTitle,
  paragraphs,
  enabled,
  scrollContainerRef,
  paraAttrName = 'data-orig-para',
}: UseHanSutraRecitationParams) {
  const [playback, setPlayback] = useState<HanSutraPlaybackState>(() =>
    hanSutraAudioEngine.getState()
  );
  const [rubyMode, setRubyModeState] = useState<HanRubyMode>(() => loadSavedRubyMode());
  const [unihanReady, setUnihanReady] = useState<boolean>(() => isUnihanPinyinLoaded());
  const [barVisible, setBarVisible] = useState<boolean>(false);
  const [modelCached, setModelCached] = useState<boolean>(false);

  const isThisScriptureActive = playback.scriptureId === scriptureId;
  const isPlayingThis = isThisScriptureActive && playback.isPlaying;
  const activeParaIndex = isThisScriptureActive ? playback.activeParaIndex : null;

  useEffect(() => {
    const unsub = hanSutraAudioEngine.subscribe((next) => {
      setPlayback(next);
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void hasCachedChineseKokoroModel().then((cached) => {
      if (alive) setModelCached(cached);
    });
    return () => {
      alive = false;
    };
  }, [enabled, playback.modelProgress.status]);

  // Hydrate full 44,692-char Unihan table whenever Ruby annotations are turned on
  useEffect(() => {
    if (rubyMode === 'off' || unihanReady) return;
    let alive = true;
    void ensureUnihanPinyinLoaded().then(() => {
      if (alive) setUnihanReady(true);
    });
    return () => {
      alive = false;
    };
  }, [rubyMode, unihanReady]);

  // Auto-scroll active recited paragraph smoothly into view
  useEffect(() => {
    if (!isPlayingThis || !playback.autoScroll || activeParaIndex === null) return;
    const root = scrollContainerRef?.current;
    if (!root || typeof root.querySelector !== 'function') return;
    const el = root.querySelector(`[${paraAttrName}="${activeParaIndex}"]`);
    if (el && typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        // ignore in jsdom
      }
    }
  }, [isPlayingThis, playback.autoScroll, activeParaIndex, scrollContainerRef, paraAttrName]);

  const setRubyMode = useCallback((next: HanRubyMode) => {
    setRubyModeState(next);
    saveRubyMode(next);
  }, []);

  const cycleRubyMode = useCallback(() => {
    setRubyModeState((prev) => {
      const next: HanRubyMode =
        prev === 'off' ? 'overrides' : prev === 'overrides' ? 'all' : 'off';
      saveRubyMode(next);
      return next;
    });
  }, []);

  const startReciting = useCallback(
    async (startParaIndex?: number) => {
      if (!enabled || paragraphs.length === 0) return;
      setBarVisible(true);
      await hanSutraAudioEngine.playScripture({
        scriptureId,
        scriptureTitle,
        paragraphs,
        startParaIndex,
      });
    },
    [enabled, paragraphs, scriptureId, scriptureTitle]
  );

  const togglePlay = useCallback(() => {
    if (isPlayingThis) {
      hanSutraAudioEngine.stop();
    } else {
      const resumePara =
        isThisScriptureActive && playback.activeParaIndex !== null
          ? playback.activeParaIndex
          : undefined;
      void startReciting(resumePara);
    }
  }, [isPlayingThis, isThisScriptureActive, playback.activeParaIndex, startReciting]);

  const closeBar = useCallback(() => {
    if (isPlayingThis) {
      hanSutraAudioEngine.stop();
    }
    setBarVisible(false);
  }, [isPlayingThis]);

  return {
    playback,
    isThisScriptureActive,
    isPlayingThis,
    activeParaIndex,
    rubyMode,
    unihanReady,
    setRubyMode,
    cycleRubyMode,
    barVisible: barVisible || isPlayingThis,
    modelCached,
    startReciting,
    togglePlay,
    closeBar,
  };
}

// ============================================================================
// Toolbar Trigger Buttons (placed cleanly beside ScriptureLanguageSwitcher)
// ============================================================================

export interface HanSutraRecitationToolbarTriggerProps {
  isPlaying: boolean;
  isLoading: boolean;
  rubyMode: HanRubyMode;
  modelCached?: boolean;
  onTogglePlay: () => void;
  onCycleRubyMode: () => void;
}

export const HanSutraRecitationToolbarTrigger: React.FC<HanSutraRecitationToolbarTriggerProps> =
  React.memo(({ isPlaying, isLoading, rubyMode, modelCached, onTogglePlay, onCycleRubyMode }) => {
    const rubyLabel =
      rubyMode === 'off' ? '佛经注音' : rubyMode === 'overrides' ? '难字审音' : '全字注音';

    return (
      <div className="han-recite-toolbar-group" role="group" aria-label="汉文经典正音朗读与注音">
        <button
          type="button"
          className={`btn-scholarly han-recite-trigger-btn ${isPlaying ? 'primary is-playing' : ''}`}
          onClick={onTogglePlay}
          title={
            isPlaying
              ? '停止汉文正音朗读'
              : modelCached
                ? '使用已缓存的 48kHz 汉文神经正音引擎朗读本经（秒开）'
                : '开启 48kHz 汉文佛经正音神经朗读（经五层审音校核，杜绝多音字误读）'
          }
          aria-pressed={isPlaying}
        >
          {isLoading ? (
            <Loader2 size={13} className="spin" aria-hidden="true" />
          ) : isPlaying ? (
            <Square size={12} aria-hidden="true" />
          ) : (
            <Volume2 size={13} aria-hidden="true" />
          )}
          <span>{isPlaying ? '停止朗读' : '正音朗读'}</span>
        </button>

        <button
          type="button"
          className={`btn-scholarly han-ruby-toggle-btn ${rubyMode !== 'off' ? 'gold is-active' : ''}`}
          onClick={onCycleRubyMode}
          title="切换佛经注音显示：关闭 → 仅标佛经审音难字 → 全文逐字注音"
          aria-pressed={rubyMode !== 'off'}
        >
          <BookOpenCheck size={13} aria-hidden="true" />
          <span>{rubyLabel}</span>
        </button>
      </div>
    );
  });

// ============================================================================
// Sticky Live Recitation Studio Control Bar
// ============================================================================

export interface HanSutraRecitationBarProps {
  playback: HanSutraPlaybackState;
  isThisScriptureActive: boolean;
  onTogglePlay: () => void;
  onClose: () => void;
}

const RATE_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0.78, label: '0.78× 慢诵' },
  { value: 0.92, label: '0.92× 庄严' },
  { value: 1.0, label: '1.0× 标准' },
  { value: 1.15, label: '1.15× 流畅' },
];

export const HanSutraRecitationBar: React.FC<HanSutraRecitationBarProps> = React.memo(
  ({ playback, isThisScriptureActive, onTogglePlay, onClose }) => {
    const [exporting, setExporting] = useState(false);

    const isPlaying = isThisScriptureActive && playback.isPlaying;
    const isNeuralMode = playback.mode !== 'instant-corrected-speech';
    const mp = playback.modelProgress;
    const isModelBusy =
      isNeuralMode && (mp.status === 'downloading' || mp.status === 'compiling');

    const loadedMB = (mp.loadedBytes / (1024 * 1024)).toFixed(1);
    const totalMB = (Math.max(mp.totalBytes, mp.loadedBytes) / (1024 * 1024)).toFixed(0);

    const handleExportPara = useCallback(async () => {
      if (exporting) return;
      setExporting(true);
      try {
        await hanSutraAudioEngine.exportParagraphWav();
      } finally {
        setExporting(false);
      }
    }, [exporting]);

    return (
      <div
        className="han-recite-bar"
        role="region"
        aria-label="汉文经典正音神经朗读控制台"
        dir="ltr"
      >
        <div className="han-recite-bar-top">
          <div className="han-recite-bar-controls">
            <button
              type="button"
              className={`btn-scholarly primary han-recite-main-btn`}
              onClick={onTogglePlay}
            >
              {playback.isLoadingClause && isPlaying ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : isPlaying ? (
                <Square size={12} aria-hidden="true" />
              ) : (
                <Volume2 size={13} aria-hidden="true" />
              )}
              <span>
                {playback.isLoadingClause && isPlaying
                  ? '合成中…'
                  : isPlaying
                    ? '停止'
                    : '继续朗读'}
              </span>
            </button>

            <button
              type="button"
              className="btn-scholarly han-recite-icon-btn"
              onClick={() => hanSutraAudioEngine.stepParagraph(-1)}
              title="上一段"
              aria-label="跳至上一段朗读"
            >
              <SkipBack size={13} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="btn-scholarly han-recite-icon-btn"
              onClick={() => hanSutraAudioEngine.stepParagraph(1)}
              title="下一段"
              aria-label="跳至下一段朗读"
            >
              <SkipForward size={13} aria-hidden="true" />
            </button>

            <select
              className="han-recite-select"
              aria-label="朗读引擎与声场模式"
              value={playback.mode}
              onChange={(e) => hanSutraAudioEngine.setMode(e.target.value as HanSutraAudioMode)}
            >
              <option value="neural-vits-48k">48kHz 佛经神经正音（纯净 · 18MB）</option>
              <option value="neural-vits-hall">48kHz 神经正音 · 禅堂共鸣</option>
              <option value="instant-corrected-speech">极速审音语音（免下载）</option>
            </select>

            <select
              className="han-recite-select"
              aria-label="诵读音色"
              value={playback.voice}
              onChange={(e) => hanSutraAudioEngine.setVoice(e.target.value as HanKokoroVoiceId)}
            >
              {HAN_KOKORO_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.shortLabel}
                </option>
              ))}
            </select>

            <select
              className="han-recite-select han-recite-rate-select"
              aria-label="朗读语速"
              value={String(
                RATE_PRESETS.reduce((best, p) =>
                  Math.abs(p.value - playback.rate) < Math.abs(best.value - playback.rate)
                    ? p
                    : best
                ).value
              )}
              onChange={(e) => hanSutraAudioEngine.setRate(Number(e.target.value))}
            >
              {RATE_PRESETS.map((r) => (
                <option key={r.value} value={String(r.value)}>
                  {r.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              className={`btn-scholarly han-recite-icon-btn ${playback.loopParagraph ? 'gold' : ''}`}
              onClick={() => hanSutraAudioEngine.toggleLoopParagraph()}
              title={playback.loopParagraph ? '已开启单段循环' : '开启单段循环跟读'}
              aria-pressed={playback.loopParagraph}
            >
              <Repeat size={13} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={`btn-scholarly han-recite-icon-btn ${playback.autoScroll ? 'gold' : ''}`}
              onClick={() => hanSutraAudioEngine.toggleAutoScroll()}
              title={playback.autoScroll ? '自动跟随滚动已开启' : '开启自动跟随滚动'}
              aria-pressed={playback.autoScroll}
            >
              <Navigation size={13} aria-hidden="true" />
            </button>

            {isNeuralMode && (
              <button
                type="button"
                className="btn-scholarly han-recite-icon-btn"
                disabled={exporting || playback.activeParaIndex === null}
                onClick={handleExportPara}
                title="导出当前朗读段落为 48kHz 无损 WAV 音频"
                aria-label="导出当前段落 WAV 音频"
              >
                {exporting ? (
                  <Loader2 size={13} className="spin" aria-hidden="true" />
                ) : (
                  <Download size={13} aria-hidden="true" />
                )}
              </button>
            )}
          </div>

          <button
            type="button"
            className="han-recite-close-btn"
            onClick={onClose}
            aria-label="关闭汉文正音朗读栏"
            title="关闭朗读栏"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        {/* First-time 18MB VITS neural model download / compile progress bar with instant-speech escape hatch */}
        {isModelBusy && (
          <div className="han-recite-progress-row">
            <div className="han-recite-progress-info">
              <Loader2 size={12} className="spin" aria-hidden="true" />
              <span>
                {mp.status === 'compiling'
                  ? '正在启动 48kHz 汉文 VITS 神经正音引擎…'
                  : `首次下载轻量 48kHz 汉文神经模型 ${mp.percent}%${
                      mp.totalBytes > 0 ? ` (${loadedMB}/${totalMB} MB)` : ''
                    } · 缓存后永久秒开`}
              </span>
              <button
                type="button"
                className="han-recite-instant-switch"
                onClick={() => hanSutraAudioEngine.setMode('instant-corrected-speech')}
              >
                <Zap size={11} aria-hidden="true" />
                <span>先用极速审音试听</span>
              </button>
            </div>
            <div className="han-recite-progress-track" aria-hidden="true">
              <div
                className="han-recite-progress-fill"
                style={{ width: `${Math.max(4, mp.status === 'compiling' ? 100 : mp.percent)}%` }}
              />
            </div>
          </div>
        )}

        {/* Error banner with one-click fallback */}
        {playback.error && (
          <div className="han-recite-error-row" role="alert">
            <span>{playback.error}</span>
            {isNeuralMode && (
              <button
                type="button"
                className="han-recite-instant-switch"
                onClick={() => hanSutraAudioEngine.setMode('instant-corrected-speech')}
              >
                <Zap size={11} aria-hidden="true" />
                <span>切换极速审音语音</span>
              </button>
            )}
          </div>
        )}

        {/* Live Synchronized Clause Ruby Readout & Buddhist 审音 Verification Chips */}
        {isThisScriptureActive && playback.activeG2p && (
          <div className="han-recite-live-clause">
            <div className="han-recite-live-meta">
              <span className="han-recite-para-badge">
                第 {(playback.activeParaIndex ?? 0) + 1} 段 ·{' '}
                {(playback.activeClauseIndex ?? 0) + 1}/{Math.max(1, playback.totalClauses)} 句
              </span>
              {playback.modelProgress.status === 'ready' && isNeuralMode && (
                <span className="han-recite-engine-badge">
                  VITS 48kHz · WASM
                </span>
              )}
              {playback.activeG2p.highlights.length > 0 && (
                <div className="han-recite-override-chips" aria-label="本句佛经审音校核">
                  <Sparkles size={11} aria-hidden="true" />
                  {playback.activeG2p.highlights.slice(0, 4).map((h, i) => (
                    <span
                      key={`${h.text}-${i}`}
                      className="han-recite-override-chip"
                      title={h.note}
                    >
                      {h.text} <strong>{h.pinyinMarked}</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="han-recite-live-ruby-line" lang="zh-Hant">
              {playback.activeG2p.tokens.map((tok, i) =>
                tok.isGloss ? (
                  <span
                    key={i}
                    className={`han-ruby-gloss is-gloss-${tok.glossKind || 'editorial'}`}
                    data-gloss-kind={tok.glossKind || 'editorial'}
                    title={tok.glossTipZh}
                  >
                    {tok.glossLabel || tok.char}
                  </span>
                ) : tok.isHan && tok.pinyinMarked ? (
                  <ruby
                    key={i}
                    className={tok.isBuddhistOverride ? 'han-ruby is-override' : 'han-ruby'}
                    title={tok.overrideNote || tok.pinyinMarked}
                  >
                    {tok.char}
                    <rt>{tok.pinyinMarked}</rt>
                  </ruby>
                ) : (
                  <span key={i} className="han-ruby-punct">
                    {tok.char}
                  </span>
                )
              )}
            </div>
          </div>
        )}
      </div>
    );
  }
);

// ============================================================================
// Inline Scholarly Ruby Text Renderer for Scripture Paragraphs
// ============================================================================

const RARE_CJK_RE = /[\u3400-\u4DBF\u{20000}-\u{323AF}]/u;

export const HanRubyParagraphText: React.FC<{
  text: string;
  mode: Exclude<HanRubyMode, 'off'>;
  unihanReady: boolean;
  isMantraContext?: boolean;
}> = React.memo(({ text, mode, unihanReady, isMantraContext }) => {
  const tokens: HanSyllableToken[] = useMemo(() => {
    void unihanReady; // recompute once Unihan table finishes lazy hydration
    return analyzeBuddhistChineseG2p(
      text,
      typeof isMantraContext === 'boolean' ? { isMantraContext } : undefined
    ).tokens;
  }, [text, unihanReady, isMantraContext]);

  return (
    <>
      {tokens.map((tok, i) => {
        if (tok.isGloss) {
          return (
            <span
              key={i}
              className={`han-ruby-gloss is-gloss-${tok.glossKind || 'editorial'}`}
              data-gloss-kind={tok.glossKind || 'editorial'}
              title={tok.glossTipZh}
            >
              {tok.glossLabel || tok.char}
            </span>
          );
        }
        if (!tok.isHan || !tok.pinyinMarked) {
          return <React.Fragment key={i}>{tok.char}</React.Fragment>;
        }
        const shouldAnnotate =
          mode === 'all' || tok.isBuddhistOverride || RARE_CJK_RE.test(tok.char);
        if (!shouldAnnotate) {
          return <React.Fragment key={i}>{tok.char}</React.Fragment>;
        }
        return (
          <ruby
            key={i}
            className={tok.isBuddhistOverride ? 'han-ruby is-override' : 'han-ruby'}
            title={tok.overrideNote || tok.pinyinMarked}
          >
            {tok.char}
            <rt>{tok.pinyinMarked}</rt>
          </ruby>
        );
      })}
    </>
  );
});
