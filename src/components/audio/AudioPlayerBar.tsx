import '../../styles/mobileProgressBar.css';
import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Square,
  Repeat,
  Radio,
  Volume2,
  Navigation,
  SlidersHorizontal,
  ChevronUp,
  ChevronDown,
  Check,
  Download,
  FileAudio,
  Loader2,
  Share2,
} from 'lucide-react';
import type { DharaniVerse } from '../../types/kosaTypes';
import {
  isNeuralEngineMode,
  isProgrammaticEngineMode,
  sanskritAudioEngine,
  type AudioEngineMode,
  type PlaybackState,
} from '../../services/audio/sanskritAudioEngine';
import {
  CHANT_RATE_PRESETS,
  formatChantRateLabel,
  isRatePresetActive,
} from '../../core/audio/chantRatePresets';
import { useDharaniAudioExport } from '../../services/audio/dharaniAudioExportStore';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import { PhoneticText } from '../common/PhoneticText';
import { ProgrammaticArticulationTuner } from './ProgrammaticArticulationTuner';
import {
  usePlaybackProgressBar,
  usePlaybackSyllable,
} from './usePlaybackSelector';

interface AudioPlayerBarProps {
  entryId?: string;
  dharaniTitleZh: string;
  verses?: DharaniVerse[];
  playbackState: PlaybackState;
  onPlayAll: () => void;
  onStop: () => void;
  onToggleLoop: () => void;
  onToggleAutoScroll: () => void;
  onChangeRate: (rate: number) => void;
  onChangeMode: (mode: AudioEngineMode) => void;
  onSharePoster?: () => void;
}

const EMPTY_VERSES: DharaniVerse[] = [];

const AudioLiveSyllableReadout: React.FC<{
  fallbackSyl: PlaybackState['currentSyllableInfo'];
  fallbackModernZh: string;
  dharaniTitleZh: string;
}> = React.memo(({ fallbackSyl, fallbackModernZh, dharaniTitleZh }) => {
  const live = usePlaybackSyllable(true);
  const syl = live.currentSyllableInfo ?? fallbackSyl;
  const modernZh = live.currentSyllableInfo ? live.currentSyllableModernZh : fallbackModernZh;

  if (!syl) {
    return (
      <div className="audio-idle-title">
        跟诵中：<strong>{dharaniTitleZh}</strong>
      </div>
    );
  }

  return (
    <div
      className="audio-live-syl-row"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.45rem',
        flexWrap: 'nowrap',
        overflowX: 'auto',
        scrollbarWidth: 'none',
        minWidth: 0,
      }}
    >
      <span
        className="siddham-glyph"
        style={{ fontSize: '1.18rem', color: 'var(--accent-vermilion)', flexShrink: 0 }}
      >
        {syl.siddham}
      </span>
      <span className="live-syl-badge" style={{ flexShrink: 0 }}>
        {syl.iast}
      </span>
      <span
        style={{
          fontSize: '0.8rem',
          fontWeight: 700,
          color: 'var(--accent-jade)',
          background: 'var(--accent-jade-soft)',
          padding: '0.06rem 0.42rem',
          borderRadius: '5px',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <PhoneticText text={modernZh} />
      </span>
      <span
        style={{
          fontSize: '0.68rem',
          padding: '0.06rem 0.38rem',
          borderRadius: '5px',
          background: 'var(--accent-gold-soft)',
          color: 'var(--accent-gold)',
          fontWeight: 600,
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        {syl.weight === 'guru' ? '— 重2拍' : '⏑ 轻1拍'}
      </span>
    </div>
  );
});

const AudioBarProgressTrack: React.FC<{
  isPlaying: boolean;
  isExporting: boolean;
  fallbackProgress: number;
  pausedProgress?: number;
  exportPercent: number;
}> = React.memo(({ isPlaying, isExporting, fallbackProgress, pausedProgress = 0, exportPercent }) => {
  const fillRef = useRef<HTMLDivElement | null>(null);
  const idleFraction = isExporting
    ? Math.min(1, Math.max(0.04, exportPercent / 100))
    : Math.min(1, Math.max(0, pausedProgress));

  usePlaybackProgressBar(fillRef, {
    active: isPlaying,
    minFraction: 0.04,
    fallbackFraction: isPlaying ? fallbackProgress : idleFraction,
  });

  const initialScale = isPlaying
    ? Math.min(1, Math.max(0.04, fallbackProgress || 0.04))
    : idleFraction;

  return (
    <div className="audio-bar-progress-track" aria-hidden="true">
      <div
        ref={fillRef}
        className="audio-bar-progress-fill"
        style={{
          width: '100%',
          transformOrigin: 'left center',
          transform: `scaleX(${initialScale})`,
          willChange: 'transform',
        }}
      />
    </div>
  );
});

const AudioPlayerBarInner: React.FC<AudioPlayerBarProps> = ({
  entryId,
  dharaniTitleZh,
  verses = EMPTY_VERSES,
  playbackState,
  onPlayAll,
  onStop,
  onToggleLoop,
  onToggleAutoScroll,
  onChangeRate,
  onChangeMode,
  onSharePoster,
}) => {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rateMenuOpen, setRateMenuOpen] = useState(false);
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const shortTitle = extractReaderDisplayTitle(dharaniTitleZh).shortTitle;

  const {
    isExporting,
    exportingFormat,
    progress: exportProgress,
    exportedMp3,
    exportedWav,
    latestExported,
    exportError,
    expectedMp3FileName,
    expectedWavFileName,
    triggerDownload,
  } = useDharaniAudioExport({
    entryId: entryId || dharaniTitleZh || 'default-dharani',
    dharaniTitle: dharaniTitleZh,
    verses,
    rate: playbackState.rate,
    voice: playbackState.voice,
    mode: playbackState.mode,
  });

  useEffect(() => {
    if ((!settingsOpen && !rateMenuOpen) || typeof document === 'undefined') return;
    const handleOutside = (ev: MouseEvent) => {
      if (capsuleRef.current && !capsuleRef.current.contains(ev.target as Node)) {
        setSettingsOpen(false);
        setRateMenuOpen(false);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setSettingsOpen(false);
        setRateMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [settingsOpen, rateMenuOpen]);

  const rateLabel = formatChantRateLabel(playbackState.rate);
  const isLocalEngineReady = playbackState.onnxStatus === 'ready';

  return (
    <footer className="audio-player-bar" aria-label="梵音摩多轻重律吟诵控制台">
      <div ref={capsuleRef} className="audio-bar-inner is-floating-capsule">
        <AudioBarProgressTrack
          isPlaying={playbackState.isPlaying}
          isExporting={isExporting}
          fallbackProgress={playbackState.verseProgress ?? 0}
          pausedProgress={
            playbackState.currentVerseIndex !== null && verses.length > 0
              ? Math.min(1, Math.max(0.04, playbackState.currentVerseIndex / verses.length))
              : 0
          }
          exportPercent={exportProgress?.percent ?? 5}
        />

        <div className="audio-primary-row">
          <div className="audio-controls-left">
            {playbackState.isPlaying ? (
              <button
                id="audio-bar-stop-btn"
                type="button"
                className="audio-play-btn"
                onClick={onStop}
              >
                <Square size={14} />
                <span>{playbackState.isLoadingAudio ? '准备中' : '停止'}</span>
              </button>
            ) : (
              <button
                id="audio-bar-play-btn"
                type="button"
                className="audio-play-btn"
                onClick={onPlayAll}
              >
                <Play size={14} />
                <span>同步跟诵</span>
              </button>
            )}
          </div>

          <div className="audio-live-readout">
            {isLocalEngineReady && !playbackState.isPlaying && !isExporting ? (
              <span
                className="audio-onnx-ready-dot"
                role="status"
                aria-label="本地 48kHz 梵音引擎已就绪"
                title="本地 48kHz 梵音神经引擎已就绪（离线零延迟）"
              />
            ) : (
              <Radio
                size={14}
                style={{ flexShrink: 0 }}
                color={
                  playbackState.isPlaying || isExporting
                    ? 'var(--accent-vermilion)'
                    : 'var(--text-muted)'
                }
              />
            )}
            {isExporting ? (
              <div
                style={{
                  fontSize: '0.79rem',
                  color: 'var(--accent-vermilion)',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                正在导出 {exportingFormat?.toUpperCase()} ({exportProgress?.percent ?? 5}%)…
              </div>
            ) : playbackState.autoplayBlocked ? (
              <div
                style={{
                  fontSize: '0.79rem',
                  color: 'var(--accent-vermilion)',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                音频已就绪 · 轻触页面或点击「同步跟诵」
              </div>
            ) : (playbackState as PlaybackState & { error?: string | null }).error ? (
              <div
                role="alert"
                style={{
                  fontSize: '0.78rem',
                  color: 'var(--accent-vermilion)',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={(playbackState as PlaybackState & { error?: string | null }).error || ''}
              >
                {(playbackState as PlaybackState & { error?: string | null }).error}
              </div>
            ) : playbackState.isLoadingAudio ? (
              <div className="audio-api-model-progress-wrap" role="status" aria-live="polite">
                <div
                  style={{
                    fontSize: '0.79rem',
                    color: 'var(--accent-vermilion)',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {!isLocalEngineReady &&
                  (playbackState.activePlaybackSource === 'api' ||
                    playbackState.onnxStatus === 'loading')
                    ? `云端 API 准备中 · 加载梵音模型 ${Math.max(0, Math.min(100, Math.round(playbackState.onnxProgress?.percent ?? 2)))}%`
                    : '正在准备 48kHz 古典梵音…'}
                </div>
                {!isLocalEngineReady &&
                  (playbackState.activePlaybackSource === 'api' ||
                    playbackState.onnxStatus === 'loading') && (
                    <span
                      id="audio-bar-api-model-progress"
                      className="audio-api-model-progress-track"
                      role="progressbar"
                      aria-label="梵音模型加载进度"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.max(
                        0,
                        Math.min(100, Math.round(playbackState.onnxProgress?.percent ?? 2))
                      )}
                    >
                      <span
                        className="audio-api-model-progress-fill"
                        style={{
                          width: `${Math.max(4, Math.min(100, Math.round(playbackState.onnxProgress?.percent ?? 2)))}%`,
                        }}
                      />
                    </span>
                  )}
              </div>
            ) : playbackState.isPlaying ? (
              <div className="audio-playing-readout-stack">
                <AudioLiveSyllableReadout
                  fallbackSyl={playbackState.currentSyllableInfo}
                  fallbackModernZh={playbackState.currentSyllableModernZh}
                  dharaniTitleZh={shortTitle}
                />
                {!isProgrammaticEngineMode(playbackState.mode) &&
                  !isLocalEngineReady &&
                  (playbackState.activePlaybackSource === 'api' ||
                    playbackState.onnxStatus === 'loading') && (
                    <div
                      id="audio-bar-api-model-progress"
                      className="audio-api-model-progress-inline"
                      role="status"
                      aria-live="polite"
                    >
                      <span className="audio-api-model-progress-label">
                        API 朗读中 · 梵音模型{' '}
                        {Math.max(0, Math.min(100, Math.round(playbackState.onnxProgress?.percent ?? 2)))}%
                      </span>
                      <span
                        className="audio-api-model-progress-track"
                        role="progressbar"
                        aria-label="梵音模型加载进度"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.max(
                          0,
                          Math.min(100, Math.round(playbackState.onnxProgress?.percent ?? 2))
                        )}
                      >
                        <span
                          className="audio-api-model-progress-fill"
                          style={{
                            width: `${Math.max(4, Math.min(100, Math.round(playbackState.onnxProgress?.percent ?? 2)))}%`,
                          }}
                        />
                      </span>
                    </div>
                  )}
              </div>
            ) : exportError ? (
              <div
                style={{
                  fontSize: '0.78rem',
                  color: 'var(--accent-vermilion)',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={exportError}
              >
                {exportError}
              </div>
            ) : latestExported ? (
              <div
                className="audio-idle-title"
                style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  已导出：<strong>{latestExported.fileName}</strong>
                </span>
                <a
                  href={latestExported.url}
                  download={latestExported.fileName}
                  style={{
                    color: 'var(--accent-vermilion)',
                    fontWeight: 700,
                    textDecoration: 'underline',
                    flexShrink: 0,
                  }}
                >
                  保存
                </a>
              </div>
            ) : (
              <div
                className="audio-idle-title"
                data-onnx-status={playbackState.onnxStatus || 'idle'}
                title={
                  isProgrammaticEngineMode(playbackState.mode)
                    ? `${shortTitle} · 零下载 48kHz 程序化标准梵音引擎已就绪（支持实时发音微调）`
                    : isLocalEngineReady
                      ? `${shortTitle} · 本地 48kHz 梵音神经引擎已就绪`
                      : `${shortTitle} · 48kHz 古典梵音跟诵就绪`
                }
              >
                <strong>{shortTitle}</strong>
                <span className="audio-idle-sub">
                  {isProgrammaticEngineMode(playbackState.mode)
                    ? ' · ⚡ 程序梵音 48kHz'
                    : ' · 48kHz 古典梵音'}
                </span>
              </div>
            )}
          </div>

          <div className="audio-capsule-quick-actions">
            <div className="audio-rate-anchor">
              <button
                id="audio-bar-rate-cycle-btn"
                type="button"
                className={`audio-icon-btn audio-capsule-pill-btn ${rateMenuOpen ? 'active' : ''}`}
                aria-haspopup="menu"
                aria-expanded={rateMenuOpen}
                aria-label={`念诵速度 ${rateLabel}，点击选择倍速`}
                onClick={() => {
                  setSettingsOpen(false);
                  setRateMenuOpen((v) => !v);
                }}
                title="点击选择念诵速度（0.5x–2.0x）"
              >
                <span>{rateLabel}</span>
              </button>

              {rateMenuOpen && (
                <div
                  id="audio-bar-rate-popover"
                  className="audio-rate-popover"
                  role="menu"
                  aria-label="选择念诵速度"
                >
                  <div className="audio-rate-popover-head">
                    <span>念诵速度</span>
                    <span className="audio-rate-popover-cur">{rateLabel}</span>
                  </div>
                  <div className="audio-rate-popover-list">
                    {CHANT_RATE_PRESETS.map((preset) => {
                      const isSelected = isRatePresetActive(playbackState.rate, preset.value);
                      return (
                        <button
                          key={preset.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isSelected}
                          className={`audio-rate-popover-opt ${isSelected ? 'is-selected' : ''}`}
                          onClick={() => {
                            onChangeRate(preset.value);
                            setRateMenuOpen(false);
                          }}
                        >
                          <span className="audio-rate-opt-val">{preset.shortLabel}</span>
                          <span className="audio-rate-opt-name">{preset.nameZh}</span>
                          <span className="audio-rate-opt-check" aria-hidden="true">
                            {isSelected ? <Check size={13} /> : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <button
              id="audio-bar-loop-btn"
              type="button"
              aria-pressed={playbackState.loopVerse}
              className={`audio-icon-btn audio-capsule-pill-btn audio-loop-capsule-btn ${playbackState.loopVerse ? 'active' : ''}`}
              onClick={onToggleLoop}
              title={playbackState.loopVerse ? '关闭单句循环' : '开启单句循环持诵'}
            >
              <Repeat size={13} />
              <span className="audio-desktop-inline-label">{playbackState.loopVerse ? '循环开' : '循环'}</span>
            </button>

            <button
              id="audio-bar-settings-toggle-btn"
              type="button"
              className={`audio-mobile-expand-btn ${settingsOpen ? 'active' : ''}`}
              onClick={() => {
                setRateMenuOpen(false);
                setSettingsOpen((v) => !v);
              }}
              aria-expanded={settingsOpen}
              title="声线、唱诵风格、分享图与音频导出"
            >
              <SlidersHorizontal size={13} />
              <span>声学</span>
              {settingsOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </button>
          </div>
        </div>

        <div className={`audio-secondary-drawer ${settingsOpen ? 'is-open' : ''}`}>
          <div className="audio-popover-head">
            <span className="audio-popover-title">声学风格与音频导出</span>
            <span className={`audio-popover-status ${isLocalEngineReady ? 'is-ready' : ''}`}>
              {isLocalEngineReady && <span className="audio-onnx-ready-dot" aria-hidden="true" />}
              <span>
                {isLocalEngineReady
                  ? '本地 48kHz 引擎就绪'
                  : playbackState.onnxStatus === 'loading'
                    ? `正在加载本地梵音模型 ${Math.max(0, Math.min(100, Math.round(playbackState.onnxProgress?.percent ?? 2)))}%`
                    : '48kHz 云端梵音就绪'}
              </span>
            </span>
          </div>

          <div className="audio-mobile-toggles-row">
            <button
              type="button"
              aria-pressed={playbackState.loopVerse}
              className={`audio-icon-btn audio-mobile-loop-drawer-btn ${playbackState.loopVerse ? 'active' : ''}`}
              onClick={onToggleLoop}
              title={playbackState.loopVerse ? '关闭单句循环' : '开启单句循环持诵'}
            >
              <Repeat size={13} />
              <span>{playbackState.loopVerse ? '单句循环:开' : '单句循环'}</span>
            </button>

            <button
              id="audio-bar-autoscroll-btn"
              type="button"
              aria-pressed={playbackState.autoScroll}
              className={`audio-icon-btn ${playbackState.autoScroll ? 'active' : ''}`}
              onClick={onToggleAutoScroll}
              title="吟诵时自动平滑滚动定位到当前发音音节"
            >
              <Navigation size={13} />
              <span>{playbackState.autoScroll ? '自动追字:开' : '自动追字'}</span>
            </button>

            <button
              id="audio-bar-voice-btn"
              type="button"
              aria-pressed={playbackState.voice === 'female'}
              className="audio-icon-btn"
              onClick={() =>
                sanskritAudioEngine.setVoice(
                  playbackState.voice === 'male' ? 'female' : 'male'
                )
              }
              title="切换 48kHz 古典梵语男声 / 女声"
            >
              <span>{playbackState.voice === 'female' ? '清亮女声' : '浑厚男声'}</span>
            </button>

            <button
              id="audio-bar-drone-btn"
              type="button"
              aria-pressed={playbackState.omDroneActive}
              className={`audio-icon-btn ${playbackState.omDroneActive ? 'active' : ''}`}
              onClick={() => sanskritAudioEngine.toggleOmDrone()}
              title="开启或关闭 136.1Hz Ṣaḍja (Oṃ) 持续共振背景场"
            >
              <span>{playbackState.omDroneActive ? 'Om 共振:开' : 'Om 共振场'}</span>
            </button>
          </div>

          <div className="audio-settings-right">
            <div className="audio-select-row">
              <label
                htmlFor="audio-engine-mode-select"
                className="audio-field-label"
                title={isLocalEngineReady ? '本地 48kHz 梵音神经引擎已加载就绪' : '唱诵风格'}
              >
                <Volume2 size={13} />
                <span>风格</span>
              </label>
              <select
                id="audio-engine-mode-select"
                className={`audio-select ${isLocalEngineReady && isNeuralEngineMode(playbackState.mode) ? 'is-onnx-ready' : ''}`}
                data-onnx-status={playbackState.onnxStatus || 'idle'}
                title={
                  isLocalEngineReady
                    ? '本地 48kHz 梵音神经模型已加载就绪（本地推理）'
                    : '48kHz 梵音神经模型就绪'
                }
                value={playbackState.mode}
                onChange={(e) => onChangeMode(e.target.value as AudioEngineMode)}
              >
                <option value="neural-vits-48k">
                  {isLocalEngineReady ? '🟢 48kHz 神经VITS (sa.onnx)' : '模型原声 · 48kHz 神经梵音'}
                </option>
                <option value="neural-resonance-hall">
                  {isLocalEngineReady
                    ? '🟢 48kHz 神经共振 · 殿堂共鸣 (136.1Hz)'
                    : '模型 · 殿堂共鸣 · 立体声场 (136.1Hz)'}
                </option>
                <option value="neural-vedic-chant">
                  {isLocalEngineReady
                    ? '🟢 48kHz 神经共振 · 定调梵呗 (136.1Hz)'
                    : '模型 · 定调梵呗 · 沉稳持诵 (136.1Hz)'}
                </option>
                <option value="programmatic-sanskrit-48k">
                  ⚡ 程序标准梵音 · 48kHz 零下载
                </option>
                <option value="programmatic-sanskrit-vedic">
                  ⚡ 程序定调梵呗 · 原生 136.1Hz
                </option>
                <option value="programmatic-sanskrit-hall">
                  ⚡ 程序殿堂共鸣 · 立体声场 (136.1Hz)
                </option>
                <option value="studio-vocal-chant">共振峰电子合成</option>
                <option value="mandarin-phonetic-guide">普通话谐音慢速领诵</option>
                <option value="indic-devanagari-tts">印度天城文系统语音</option>
              </select>
            </div>

            <div className="audio-select-row">
              <label htmlFor="audio-speed-select" className="audio-field-label">
                <span>语速</span>
              </label>
              <select
                id="audio-speed-select"
                className="audio-select"
                value={playbackState.rate}
                onChange={(e) => onChangeRate(parseFloat(e.target.value))}
              >
                {CHANT_RATE_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.shortLabel} {preset.nameZh}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {isProgrammaticEngineMode(playbackState.mode) && (
            <ProgrammaticArticulationTuner
              preset={playbackState.articulationPreset}
              articulation={playbackState.articulation}
            />
          )}

          <div className="audio-popover-exports">
            {onSharePoster && (
              <button
                id="audio-bar-share-poster-btn"
                type="button"
                className="audio-download-btn"
                disabled={verses.length === 0}
                onClick={() => {
                  setSettingsOpen(false);
                  onSharePoster();
                }}
                title="将当前陀罗尼生成为手机竖屏分享图（附二维码直达本音频）"
              >
                <Share2 size={13} />
                <span>分享图</span>
              </button>
            )}

            <button
              id="audio-bar-download-mp3-btn"
              type="button"
              className="audio-download-btn"
              disabled={isExporting || verses.length === 0}
              onClick={() => triggerDownload('mp3')}
              title={`下载当前陀罗尼 MP3 音频：${expectedMp3FileName}`}
            >
              {isExporting && exportingFormat === 'mp3' ? (
                <>
                  <Loader2 size={13} className="spin-icon" />
                  <span>导出 {exportProgress?.percent ?? 5}%</span>
                </>
              ) : (
                <>
                  <Download size={13} />
                  <span className="audio-label-full">{exportedMp3 ? '保存 MP3' : '下载音频 (MP3)'}</span>
                  <span className="audio-label-short">{exportedMp3 ? '存MP3' : 'MP3'}</span>
                </>
              )}
            </button>

            <button
              id="audio-bar-download-wav-btn"
              type="button"
              className={`audio-icon-btn ${exportedWav ? 'active' : ''}`}
              disabled={isExporting || verses.length === 0}
              onClick={() => triggerDownload('wav')}
              title={`下载无损 48kHz WAV 音频：${expectedWavFileName}`}
            >
              {isExporting && exportingFormat === 'wav' ? (
                <>
                  <Loader2 size={13} className="spin-icon" />
                  <span>WAV {exportProgress?.percent ?? 5}%</span>
                </>
              ) : (
                <>
                  <FileAudio size={13} />
                  <span>WAV</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
};

export const AudioPlayerBar: React.FC<AudioPlayerBarProps> = React.memo(AudioPlayerBarInner);
