import React, { useRef, useState } from 'react';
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
  Download,
  FileAudio,
  Loader2,
  Share2,
} from 'lucide-react';
import type { DharaniVerse } from '../../types/kosaTypes';
import {
  isNeuralEngineMode,
  sanskritAudioEngine,
  type AudioEngineMode,
  type PlaybackState,
} from '../../services/audio/sanskritAudioEngine';
import { useDharaniAudioExport } from '../../services/audio/dharaniAudioExportStore';
import { PhoneticText } from '../common/PhoneticText';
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
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.5rem',
        flexWrap: 'nowrap',
        overflowX: 'auto',
        scrollbarWidth: 'none',
        minWidth: 0,
      }}
    >
      <span
        className="siddham-glyph"
        style={{ fontSize: '1.25rem', color: 'var(--accent-vermilion)', flexShrink: 0 }}
      >
        {syl.siddham}
      </span>
      <span className="devanagari-glyph" style={{ fontSize: '1rem', flexShrink: 0 }}>
        {syl.devanagari}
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
          padding: '0.08rem 0.42rem',
          borderRadius: '4px',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <PhoneticText text={modernZh} />
      </span>
      <span
        className="ipa-text"
        style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', flexShrink: 0 }}
      >
        [{syl.ipa}]
      </span>
      <span
        style={{
          fontSize: '0.68rem',
          padding: '0.06rem 0.38rem',
          borderRadius: '4px',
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
  exportPercent: number;
}> = React.memo(({ isPlaying, isExporting, fallbackProgress, exportPercent }) => {
  const fillRef = useRef<HTMLDivElement | null>(null);
  const idleFraction = isExporting ? Math.min(1, Math.max(0.04, exportPercent / 100)) : 0;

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
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);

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

  return (
    <footer className="audio-player-bar" aria-label="梵音摩多轻重律吟诵控制台">
      <AudioBarProgressTrack
        isPlaying={playbackState.isPlaying}
        isExporting={isExporting}
        fallbackProgress={playbackState.verseProgress}
        exportPercent={exportProgress?.percent ?? 5}
      />

      <div className="audio-bar-inner">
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
                <span>{playbackState.isLoadingAudio ? '准备中 · 停止' : '停止讽诵'}</span>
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

            {onSharePoster && (
              <button
                id="audio-bar-share-poster-btn"
                type="button"
                className="audio-download-btn"
                disabled={verses.length === 0}
                onClick={onSharePoster}
                title="将当前陀罗尼生成为手机竖屏分享图（附二维码直达本音频）"
              >
                <Share2 size={14} />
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
                  <Loader2 size={14} className="spin-icon" />
                  <span>导出 {exportProgress?.percent ?? 5}%</span>
                </>
              ) : (
                <>
                  <Download size={14} />
                  <span className="audio-label-full">{exportedMp3 ? '保存 MP3' : '下载音频 (MP3)'}</span>
                  <span className="audio-label-short">{exportedMp3 ? '存MP3' : 'MP3'}</span>
                </>
              )}
            </button>

            <button
              id="audio-bar-download-wav-btn"
              type="button"
              className={`audio-icon-btn audio-desktop-only-btn ${exportedWav ? 'active' : ''}`}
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

          <div className="audio-live-readout">
            <Radio
              size={15}
              style={{ flexShrink: 0 }}
              color={
                playbackState.isPlaying || isExporting
                  ? 'var(--accent-vermilion)'
                  : 'var(--text-muted)'
              }
            />
            {isExporting ? (
              <div
                style={{
                  fontSize: '0.8rem',
                  color: 'var(--accent-vermilion)',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                ⏳ 正在导出「
                {exportingFormat === 'wav' ? expectedWavFileName : expectedMp3FileName}
                」({exportProgress?.percent ?? 5}%)...
              </div>
            ) : playbackState.autoplayBlocked ? (
              <div
                style={{
                  fontSize: '0.8rem',
                  color: 'var(--accent-vermilion)',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                ▶ 音频已就绪，请轻触页面或点击「同步跟诵」开始播放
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
                ⚠️ {(playbackState as PlaybackState & { error?: string | null }).error}
              </div>
            ) : playbackState.isLoadingAudio ? (
              <div
                style={{
                  fontSize: '0.8rem',
                  color: 'var(--accent-vermilion)',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {playbackState.onnxStatus === 'ready'
                  ? '⚡ 正在由本地 48kHz 梵音神经引擎合成发音...'
                  : '⚡ 正在通过 48kHz 梵音神经 API 瞬时发音（本地神经引擎加载中）...'}
              </div>
            ) : playbackState.isPlaying ? (
              <AudioLiveSyllableReadout
                fallbackSyl={playbackState.currentSyllableInfo}
                fallbackModernZh={playbackState.currentSyllableModernZh}
                dharaniTitleZh={dharaniTitleZh}
              />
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
                ⚠️ {exportError}
              </div>
            ) : latestExported ? (
              <div
                className="audio-idle-title"
                style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  已就绪：<strong>{latestExported.fileName}</strong> (
                  {latestExported.durationSec.toFixed(1)}s)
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
                  保存文件
                </a>
              </div>
            ) : (
              <div
                className="audio-idle-title"
                data-onnx-status={playbackState.onnxStatus || 'idle'}
                title={
                  playbackState.onnxStatus === 'ready'
                    ? `${dharaniTitleZh}（48,000 Hz 本地 ONNX 梵音神经引擎已加载完成，零网络延迟本地推理）`
                    : `${dharaniTitleZh}（进入网站即自动加载 48,000 Hz ONNX 神经模型，加载完成前由云端神经 API 瞬时响应）`
                }
              >
                待诵：<strong>{dharaniTitleZh}</strong> ·{' '}
                {playbackState.onnxStatus === 'ready'
                  ? '本地 48kHz 神经引擎已就绪'
                  : playbackState.onnxStatus === 'loading'
                    ? '本地神经引擎加载中（当前由 API 瞬时响应）'
                    : playbackState.onnxStatus === 'error'
                      ? '48kHz 云端梵音神经 API 就绪'
                      : '本地神经引擎准备中（API 瞬时响应）'}
              </div>
            )}
          </div>

          <button
            type="button"
            className={`audio-mobile-expand-btn ${mobileSettingsOpen ? 'active' : ''}`}
            onClick={() => setMobileSettingsOpen((v) => !v)}
            aria-expanded={mobileSettingsOpen}
            title="展开或收起讽诵控制选项"
          >
            <SlidersHorizontal size={13} />
            <span>设置</span>
            {mobileSettingsOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </button>
        </div>

        <div className={`audio-secondary-drawer ${mobileSettingsOpen ? 'is-open' : ''}`}>
          <div className="audio-mobile-toggles-row">
            <button
              id="audio-bar-loop-btn"
              type="button"
              aria-pressed={playbackState.loopVerse}
              className={`audio-icon-btn ${playbackState.loopVerse ? 'active' : ''}`}
              onClick={onToggleLoop}
              title="单句循环持诵模式"
            >
              <Repeat size={13} />
              <span>{playbackState.loopVerse ? '循环:开' : '单句循环'}</span>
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
              <span>{playbackState.autoScroll ? '追字:开' : '自动追字'}</span>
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
              <span>{playbackState.voice === 'female' ? '\u{1F469} 女声' : '\u{1F9D4} 男声'}</span>
            </button>

            <button
              id="audio-bar-drone-btn"
              type="button"
              aria-pressed={playbackState.omDroneActive}
              className={`audio-icon-btn ${playbackState.omDroneActive ? 'active' : ''}`}
              onClick={() => sanskritAudioEngine.toggleOmDrone()}
              title="开启或关闭 136.1Hz Ṣaḍja (Oṃ) 持续共振背景场"
            >
              <span>{playbackState.omDroneActive ? '\u{1F514} Om开' : '\u{1F515} Om共振'}</span>
            </button>
          </div>

          <div className="audio-settings-right">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', minWidth: 0 }}>
              <label
                htmlFor="audio-engine-mode-select"
                className="audio-field-label"
                title={
                  playbackState.onnxStatus === 'ready'
                    ? '本地 48kHz 梵音神经引擎已加载就绪'
                    : '发音引擎模式'
                }
              >
                {playbackState.onnxStatus === 'ready' ? (
                  <span
                    className="audio-onnx-ready-dot"
                    role="status"
                    aria-label="本地梵音神经引擎已加载就绪"
                    title="本地 48kHz 梵音神经引擎已加载就绪"
                  />
                ) : (
                  <Volume2 size={13} />
                )}
                <span>模式：</span>
              </label>
              <select
                id="audio-engine-mode-select"
                className={`audio-select ${playbackState.onnxStatus === 'ready' && isNeuralEngineMode(playbackState.mode) ? 'is-onnx-ready' : ''}`}
                data-onnx-status={playbackState.onnxStatus || 'idle'}
                title={
                  playbackState.onnxStatus === 'ready'
                    ? '本地 48kHz 梵音神经模型已加载就绪（本地推理）'
                    : '本地 48kHz 梵音神经模型加载中（加载完成前由 API 瞬时响应）'
                }
                value={playbackState.mode}
                onChange={(e) => onChangeMode(e.target.value as AudioEngineMode)}
              >
                <option value="neural-vits-48k">
                  {playbackState.onnxStatus === 'ready' ? '🟢 ' : ''}48kHz 神经VITS (sa.onnx)
                </option>
                <option value="neural-resonance-hall">
                  {playbackState.onnxStatus === 'ready' ? '🟢 ' : ''}48kHz 神经共振 · 殿堂共鸣 (136.1Hz)
                </option>
                <option value="neural-vedic-chant">
                  {playbackState.onnxStatus === 'ready' ? '🟢 ' : ''}48kHz 神经共振 · 定调梵呗 (136.1Hz)
                </option>
                <option value="studio-vocal-chant">
                  136.1Hz 纯共振峰电子合成
                </option>
                <option value="mandarin-phonetic-guide">
                  普通话谐音慢速领诵
                </option>
                <option value="indic-devanagari-tts">
                  印度天城文系统语音
                </option>
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', minWidth: 0 }}>
              <label htmlFor="audio-speed-select" className="audio-field-label">
                <span>速度：</span>
              </label>
              <select
                id="audio-speed-select"
                className="audio-select"
                value={playbackState.rate}
                onChange={(e) => onChangeRate(parseFloat(e.target.value))}
              >
                <option value={0.65}>0.65x 初学慢速</option>
                <option value={0.85}>0.85x 庄严从容</option>
                <option value={1}>1.0x 标准轻重律</option>
                <option value={1.25}>1.25x 熟诵连持</option>
                <option value={1.5}>1.5x 金刚疾诵</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
};

export const AudioPlayerBar: React.FC<AudioPlayerBarProps> = React.memo(AudioPlayerBarInner);
