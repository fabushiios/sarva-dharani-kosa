import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileAudio,
  Film,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { formatChantingDuration } from '../../services/chanting/chantingVideoRecorder';
import {
  encodeRecordedChantingToMp3,
  encodeRecordedChantingToWav,
  type CompletedChantingRecording,
} from '../../services/chanting/liveChantingController';

function triggerMediaDownload(blob: Blob, fileName: string, existingUrl?: string): void {
  if (typeof document === 'undefined') return;
  const createdUrl = !existingUrl && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
    ? URL.createObjectURL(blob)
    : '';
  const href = existingUrl || createdUrl;
  if (!href) return;
  const a = document.createElement('a');
  a.href = href;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (createdUrl) {
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(createdUrl);
      } catch {
        // ignore
      }
    }, 30_000);
  }
}

export interface ChantingExportModalProps {
  theme: 'light' | 'dark';
  recording: CompletedChantingRecording;
  isFullCompletion: boolean;
  onRestartChanting: () => void;
  onClose: () => void;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const ChantingExportModal: React.FC<ChantingExportModalProps> = ({
  theme,
  recording,
  isFullCompletion,
  onRestartChanting,
  onClose,
}) => {
  const [mp3State, setMp3State] = useState<{
    status: 'idle' | 'encoding' | 'ready' | 'error';
    percent: number;
    url: string;
    fileName: string;
    sizeBytes: number;
  }>({ status: 'idle', percent: 0, url: '', fileName: '', sizeBytes: 0 });
  const [wavInfo, setWavInfo] = useState<{
    blob: Blob;
    url: string;
    fileName: string;
    sizeBytes: number;
  } | null>(null);
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  const hasAudioSamples = recording.pcmMono.length > 0;

  // Prepare lightweight immediate WAV preview URL when audio exists
  useEffect(() => {
    if (!hasAudioSamples) {
      setWavInfo(null);
      return;
    }
    const encoded = encodeRecordedChantingToWav(recording);
    setWavInfo({
      blob: encoded.blob,
      url: encoded.url,
      fileName: encoded.fileName,
      sizeBytes: encoded.blob.size,
    });
    return () => {
      if (encoded.url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(encoded.url);
      }
    };
  }, [recording, hasAudioSamples]);

  useEffect(() => {
    return () => {
      if (mp3State.url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(mp3State.url);
      }
    };
  }, [mp3State.url]);

  const engineLabelZh = useMemo(() => {
    if (recording.engineUsed === 'phonetic') return '端侧音素精准跟诵';
    if (recording.engineUsed === 'hybrid') return 'K歌双轨融合 (声学+语音)';
    if (recording.engineUsed === 'asr') return '语音精准校对';
    if (recording.engineUsed === 'acoustic') return '本地声学 K歌节奏';
    return '手动跟诵';
  }, [recording.engineUsed]);

  const handleDownloadVideo = () => {
    if (!recording.video) return;
    triggerMediaDownload(recording.video.blob, recording.video.fileName, recording.video.url);
    setDownloadNotice(`已开始下载视频：${recording.video.fileName}`);
  };

  const handleDownloadWav = () => {
    if (!wavInfo) return;
    triggerMediaDownload(wavInfo.blob, wavInfo.fileName, wavInfo.url);
    setDownloadNotice(`已开始下载无损音频：${wavInfo.fileName}`);
  };

  const handleDownloadMp3 = async () => {
    if (!hasAudioSamples) return;
    if (mp3State.status === 'ready' && mp3State.url) {
      const a = document.createElement('a');
      a.href = mp3State.url;
      a.download = mp3State.fileName;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setDownloadNotice(`已开始下载 MP3：${mp3State.fileName}`);
      return;
    }
    setMp3State((prev) => ({ ...prev, status: 'encoding', percent: 5 }));
    try {
      const encoded = await encodeRecordedChantingToMp3(recording, (ratio) => {
        setMp3State((prev) => ({
          ...prev,
          percent: Math.max(5, Math.min(99, Math.round(ratio * 100))),
        }));
      });
      setMp3State({
        status: 'ready',
        percent: 100,
        url: encoded.url,
        fileName: encoded.fileName,
        sizeBytes: encoded.blob.size,
      });
      triggerMediaDownload(encoded.blob, encoded.fileName, encoded.url);
      setDownloadNotice(`已开始下载 MP3：${encoded.fileName}`);
    } catch {
      setMp3State((prev) => ({ ...prev, status: 'error', percent: 0 }));
      setDownloadNotice('MP3 编码失败，请改用无损 WAV 下载');
    }
  };

  return (
    <div
      className="chant-export-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="chant-export-modal-title"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        id="chant-export-modal"
        className="chant-export-modal"
        data-theme-mode={theme}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="chant-export-header">
          <div className="chant-export-title-wrap">
            <span className="chant-export-badge">
              {isFullCompletion ? (
                <>
                  <Sparkles size={13} aria-hidden="true" />
                  <span>全篇念诵圆满 · 随喜赞叹</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <span>念诵录制完成 · 可导出视频与音频</span>
                </>
              )}
            </span>
            <h2 id="chant-export-modal-title" className="chant-export-title">
              {recording.dharaniTitle}
            </h2>
          </div>

          <button
            id="chant-export-close-x"
            type="button"
            className="chant-export-close-btn"
            onClick={onClose}
            aria-label="关闭导出窗口"
          >
            <X size={16} />
          </button>
        </div>

        <div className="chant-export-stats">
          <div className="chant-export-stat-card">
            <span className="chant-export-stat-label">念诵时长</span>
            <span className="chant-export-stat-val">
              {formatChantingDuration(recording.durationSec)}
            </span>
          </div>
          <div className="chant-export-stat-card">
            <span className="chant-export-stat-label">已完成句段</span>
            <span className="chant-export-stat-val">
              {recording.completedLinesCount} / {recording.totalLinesCount}
            </span>
          </div>
          <div className="chant-export-stat-card">
            <span className="chant-export-stat-label">识别追踪引擎</span>
            <span className="chant-export-stat-val" style={{ fontSize: '0.86rem' }}>
              {engineLabelZh}
            </span>
          </div>
        </div>

        <div className="chant-export-preview-box">
          {recording.video?.url ? (
            <video
              id="chant-export-video-preview"
              className="chant-export-video-player"
              src={recording.video.url}
              controls
              playsInline
            />
          ) : wavInfo?.url ? (
            <div className="chant-export-audio-player-wrap">
              <span style={{ fontSize: '0.8rem', opacity: 0.8 }}>
                已录制清晰原声念诵音频（点击试听）：
              </span>
              <audio
                id="chant-export-audio-preview"
                className="chant-export-audio-player"
                src={wavInfo.url}
                controls
              />
            </div>
          ) : (
            <div className="chant-export-audio-player-wrap">
              <span style={{ fontSize: '0.82rem', opacity: 0.78 }}>
                本次未采集到麦克风音频流，请确保已授权麦克风后再录制。
              </span>
            </div>
          )}
        </div>

        <div className="chant-export-actions">
          <button
            id="chant-export-video-btn"
            type="button"
            disabled={!recording.video}
            className="chant-export-dl-btn is-primary"
            onClick={handleDownloadVideo}
          >
            <Film size={15} aria-hidden="true" />
            <span>
              {recording.video
                ? `导出念诵视频 (${recording.video.extension.toUpperCase()} · ${formatSize(recording.video.sizeBytes)})`
                : '当前环境不支持视频封装'}
            </span>
          </button>

          <button
            id="chant-export-mp3-btn"
            type="button"
            disabled={!hasAudioSamples || mp3State.status === 'encoding'}
            className="chant-export-dl-btn"
            onClick={() => void handleDownloadMp3()}
          >
            {mp3State.status === 'encoding' ? (
              <>
                <Loader2 size={15} className="spin-icon" aria-hidden="true" />
                <span>编码 MP3 {mp3State.percent}%</span>
              </>
            ) : (
              <>
                <Download size={15} aria-hidden="true" />
                <span>
                  {mp3State.status === 'ready'
                    ? `保存 MP3 (${formatSize(mp3State.sizeBytes)})`
                    : '导出念诵音频 MP3'}
                </span>
              </>
            )}
          </button>

          <button
            id="chant-export-wav-btn"
            type="button"
            disabled={!wavInfo}
            className="chant-export-dl-btn"
            onClick={handleDownloadWav}
          >
            <FileAudio size={15} aria-hidden="true" />
            <span>
              {wavInfo
                ? `导出无损 WAV (${formatSize(wavInfo.sizeBytes)})`
                : '无损 WAV 音频'}
            </span>
          </button>
        </div>

        <div className="chant-export-footer">
          <span className="chant-export-hint">
            {downloadNotice || '所有语音与视频均在您的设备本地录制合成，零上传保护隐私。'}
          </span>
          <div className="chant-export-footer-btns">
            <button
              id="chant-export-restart-btn"
              type="button"
              className="chant-dock-mini-btn"
              onClick={onRestartChanting}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>再念一遍</span>
            </button>
            <button
              id="chant-export-close-btn"
              type="button"
              className="chant-dock-mini-btn"
              onClick={onClose}
            >
              <span>返回剧场</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
