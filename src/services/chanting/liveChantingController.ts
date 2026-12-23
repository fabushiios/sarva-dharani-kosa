/**
 * src/services/chanting/liveChantingController.ts
 *
 * Orchestrates live microphone capture, dual-engine real-time chanting recognition
 * (Web Speech API Phonetic Fuzzy ASR + Web Audio Acoustic Syllable-Nucleus Fallback),
 * lossless Int16 PCM voice recording (for MP3 & WAV export via `audioExportEncoder.ts`),
 * and synchronized HD dual-color karaoke video recording (`ChantingVideoCanvasRecorder`).
 */

import {
  alignTranscriptToChantingLine,
  buildProgressFromCount,
  countSpokenSyllableTokens,
  createInitialLineProgress,
  findMultiLineLookaheadMatch,
  type ChantingEnginePreference,
  type ChantingLineProgressState,
  type ChantingLineTarget,
  type ChantingSensitivity,
  type ChantingVideoAspect,
} from '../../core/chanting/chantingAlignmentEngine';
import {
  calibrateAcousticTempo,
  createAcousticDetectorState,
  extractAcousticFrameFromAnalyser,
  resetAcousticLineTracking,
  stepAcousticSyllableDetector,
  syncAcousticAfterExternalAdvance,
  type AcousticDetectorState,
} from '../../core/chanting/acousticSyllableDetector';
import {
  buildChantingExportFileName,
  ChantingVideoCanvasRecorder,
  type ChantingVideoFrameSnapshot,
  type RecordedChantingVideo,
} from './chantingVideoRecorder';
import type { LineScore, PronunciationStandard } from '../../core/chanting/phonetic/pronunciationScorer';
import {
  PhoneticChantingEngine,
  ensurePhoneRecognizer,
  getPhoneRecognizerStatus,
  subscribePhoneRecognizerStatus,
  type PhoneRecognizerStatus,
} from './phoneticChantingEngine';
import {
  analyzeChantingKeepSegments,
  buildChantingTrimSummary,
  compactChantingPcm,
  compactChantingTimeline,
  type ChantingActivityAnchor,
  type ChantingAnchorConfidence,
  type ChantingAnchorKind,
  type ChantingCompactionPlan,
  type ChantingTrimSummary,
} from '../../core/chanting/chantingSmartTrimmer';
import { ChantingVisualTimelineRecorder } from './chantingVideoCompactor';

type ProgressSource = 'phonetic' | 'asr' | 'acoustic' | 'manual';

/** Approximate recognition latency (ms) behind actual spoken audio per tracking source */
const SOURCE_LAG_MS: Record<ProgressSource, number> = {
  phonetic: 320,
  asr: 650,
  acoustic: 60,
  manual: 0,
};

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getBrowserSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export type ActiveRecognitionEngine = 'phonetic' | 'hybrid' | 'asr' | 'acoustic' | 'manual';

export interface ChantingTimelineEvent {
  timestampMs: number;
  verseIdx: number;
  segmentIdx: number;
  completedCount: number;
  totalUnits: number;
  lineCompleted: boolean;
}

export interface CompletedChantingRecording {
  dharaniTitle: string;
  durationSec: number;
  sampleRate: number;
  pcmMono: Float32Array;
  video: RecordedChantingVideo | null;
  videoSupported: boolean;
  completedLinesCount: number;
  totalLinesCount: number;
  engineUsed: ActiveRecognitionEngine;
  timeline: ChantingTimelineEvent[];
  /** Smart-trimmed version (blank pauses & non-recitation removed); null/absent when not applicable */
  smartTrim?: ChantingSmartTrimResult | null;
}

export interface ChantingSmartTrimResult {
  summary: ChantingTrimSummary;
  plan: ChantingCompactionPlan;
  /** Compacted mono PCM containing only the user's recitation */
  pcmMono: Float32Array;
  durationSec: number;
  timeline: ChantingTimelineEvent[];
  visualTimeline: ChantingVisualTimelineRecorder;
  aspect: ChantingVideoAspect;
}

export interface ChantingTargetLocation {
  verseIdx: number;
  segmentIdx: number;
  segmentKey: string;
}

export interface LiveChantingCallbacks {
  onProgressUpdate: (progress: ChantingLineProgressState) => void;
  onLineCompleted: (
    progress: ChantingLineProgressState,
    carryoverTranscript: string,
    advanceSteps: number,
    instantAdvance: boolean,
    nextTargetLocation: ChantingTargetLocation | null
  ) => void;
  /** Emitted once a completed line's audio is final and per-syllable GOP scoring finishes. */
  onLineScored?: (segmentKey: string, score: LineScore) => void;
  onTelemetry: (telemetry: {
    meterLevel: number;
    waveformBars: number[];
    isVoiced: boolean;
    recognizedSnippet: string;
    elapsedSec: number;
    activeEngine: ActiveRecognitionEngine;
    notice: string | null;
  }) => void;
  onError: (message: string) => void;
}

const PCM_CAPTURE_WORKLET_CODE = `
class ChantingPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      const copy = new Float32Array(input[0].length);
      copy.set(input[0]);
      this.port.postMessage(copy.buffer, [copy.buffer]);
    }
    return true;
  }
}
registerProcessor('chanting-pcm-capture-processor', ChantingPcmCaptureProcessor);
`;

export function isBrowserSpeechRecognitionAvailable(): boolean {
  return getBrowserSpeechRecognitionCtor() !== null;
}

export function isMicrophoneApiAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function')
  );
}

/**
 * Merges captured Int16 PCM chunks into a single normalized Float32Array [-1, 1].
 */
export function mergeInt16ChunksToFloat32(chunks: readonly Int16Array[]): Float32Array {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
  if (total === 0) return new Float32Array(0);
  const out = new Float32Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    for (let j = 0; j < c.length; j++) {
      out[offset++] = c[j] / 32768;
    }
  }
  return out;
}

function float32ToInt16Pcm(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

function encodeMonoFloat32ToWavBlob(pcm: Float32Array, sampleRate: number): Blob {
  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  const dataBytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  let off = 44;
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(off, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
    off += 2;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

/**
 * Encodes a finalized user chanting recording's PCM buffer into 192kbps MP3 Blob.
 * Lazily loads `audioExportEncoder` so initial theater boot pays zero WASM/LAME bundle cost.
 */
export async function encodeRecordedChantingToMp3(
  recording: CompletedChantingRecording,
  onProgress?: (ratio: number) => void
): Promise<{ blob: Blob; url: string; fileName: string }> {
  const { encodePcmToMp3Bytes, uint8ArrayToAudioBlob } = await import('../audio/audioExportEncoder');
  const mp3Bytes = await encodePcmToMp3Bytes(
    [recording.pcmMono],
    recording.sampleRate || 48000,
    192,
    onProgress
  );
  const blob = uint8ArrayToAudioBlob(mp3Bytes, 'audio/mpeg');
  const url =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : '';
  return {
    blob,
    url,
    fileName: buildChantingExportFileName(recording.dharaniTitle, 'mp3'),
  };
}

/**
 * Encodes a finalized user chanting recording's PCM buffer into 16-bit lossless WAV Blob.
 */
export function encodeRecordedChantingToWav(recording: CompletedChantingRecording): {
  blob: Blob;
  url: string;
  fileName: string;
} {
  const blob = encodeMonoFloat32ToWavBlob(recording.pcmMono, recording.sampleRate || 48000);
  const url =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(blob)
      : '';
  return {
    blob,
    url,
    fileName: buildChantingExportFileName(recording.dharaniTitle, 'wav'),
  };
}

export class LiveChantingController {
  private callbacks: LiveChantingCallbacks;
  private micStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private pcmWorkletNode: AudioWorkletNode | null = null;
  private pcmScriptNode: ScriptProcessorNode | null = null;
  private workletBlobUrl: string | null = null;
  private recognition: SpeechRecognitionLike | null = null;
  private videoRecorder: ChantingVideoCanvasRecorder | null = null;
  private videoActive = false;

  private pcmChunks: Int16Array[] = [];
  private sampleRate = 48000;
  private timeline: ChantingTimelineEvent[] = [];
  /** Total captured PCM samples — the exact audio clock of the recorded file */
  private pcmSampleCount = 0;
  /** Chanting activity anchors on the PCM clock used by the smart trimmer */
  private anchors: ChantingActivityAnchor[] = [];
  /** PCM-clock-locked visual frame history for re-rendering the compacted video */
  private visualTimeline = new ChantingVisualTimelineRecorder();
  private videoAspect: ChantingVideoAspect = '9:16';
  private lastProgressSource: ProgressSource = 'acoustic';

  private state: 'idle' | 'listening' | 'paused' = 'idle';
  private enginePref: ChantingEnginePreference = 'auto';
  private activeEngine: ActiveRecognitionEngine = 'hybrid';
  private sensitivity: ChantingSensitivity = 'balanced';
  private notice: string | null = null;

  private currentTarget: ChantingLineTarget | null = null;
  private upcomingTargets: ChantingLineTarget[] = [];
  /** Fused visual progress (acoustic momentum leashed to ASR phonetic anchor) */
  private currentProgress: ChantingLineProgressState = createInitialLineProgress();
  /** Pure phonetic ASR alignment state on the active line (never polluted by acoustic pre-steps!) */
  private asrProgress: ChantingLineProgressState = createInitialLineProgress();
  private asrSpokenTokensOnLine = 0;
  private asrHasEverResponded = false;
  private voicedMsSinceLastAsr = 0;
  private lastAnalysisWallMs = 0;
  private lastLineCompletedWallMs = 0;
  private carryoverChainDepth = 0;

  private lineResultFloorIdx = 0;
  private lineConsumedInResult = 0;
  private latestResultIndexSeen = 0;
  private latestResultLengthSeen = 0;
  private recognizedSnippet = '';
  private lineAdvanceLocked = false;
  private lineStartWallMs = 0;
  private lastEmittedFill = 0;
  private lastTelemetryWallMs = 0;

  private acousticState: AcousticDetectorState = createAcousticDetectorState();
  private analysisRafId: number | null = null;
  private analysisTimerId: number | null = null;
  private timeBuf: Float32Array = new Float32Array(1024);
  private freqBuf: Uint8Array = new Uint8Array(512);
  /** 8 perceptual vocal formant sub-bands for vibrato-immune Spectral Flux */
  private prevNormSpectrum: Float32Array = new Float32Array(8);
  private waveformBars: number[] = new Array<number>(20).fill(0.06);

  private activeElapsedMs = 0;
  private lastResumeWallMs = 0;
  private completedLinesSet = new Set<string>();
  private totalLinesCount = 1;
  private dharaniTitle = '';
  private asrRestartTimer: number | null = null;
  private asrConsecutiveErrors = 0;

  private phoneticEngine: PhoneticChantingEngine | null = null;
  private unsubPhoneStatus: (() => void) | null = null;
  private pronunciationStandard: PronunciationStandard = 'any-column';
  private phoneticNoticeClearTimer: number | null = null;

  constructor(callbacks: LiveChantingCallbacks) {
    this.callbacks = callbacks;
  }

  private formatPhoneticStatusNotice(st: PhoneRecognizerStatus): string | null {
    if (st.state === 'loading') {
      if (st.total > 0) {
        const pct = Math.min(99, Math.round((st.loaded / st.total) * 100));
        return `正在加载本地发音模型 ${pct}%，当前暂用基础跟诵…`;
      }
      return '正在准备本地发音模型，当前暂用基础跟诵…';
    }
    if (st.state === 'error') {
      return '本地发音模型暂不可用，已切换为基础跟诵';
    }
    return null;
  }

  private stopPhoneticEngine(): void {
    if (this.phoneticNoticeClearTimer !== null) {
      window.clearTimeout(this.phoneticNoticeClearTimer);
      this.phoneticNoticeClearTimer = null;
    }
    if (this.unsubPhoneStatus) {
      this.unsubPhoneStatus();
      this.unsubPhoneStatus = null;
    }
    if (this.phoneticEngine) {
      this.phoneticEngine.dispose();
      this.phoneticEngine = null;
    }
  }

  private activatePhoneticEngine(showSwitchNotice: boolean): boolean {
    if (!PhoneticChantingEngine.isReady() || this.upcomingTargets.length === 0) return false;
    if (this.phoneticEngine) {
      this.phoneticEngine.dispose();
      this.phoneticEngine = null;
    }
    const engine = new PhoneticChantingEngine(
      {
        onProgress: (p) => {
          if (this.state !== 'listening' || !this.currentTarget || this.lineAdvanceLocked) return;
          if (p.lineTag !== this.currentTarget.segmentKey) return;
          const total = this.currentTarget.units.length;
          if (total === 0) return;
          const hasActive = p.activeFill > 0.05 && p.completedInLine < total;
          const rawCount = Math.min(total, p.completedInLine + (hasActive ? 1 : 0));
          const count = Math.max(this.currentProgress.completedCount, rawCount);
          const fill =
            count === rawCount
              ? hasActive
                ? Math.max(0.18, p.activeFill)
                : p.completedInLine > 0
                  ? 1
                  : 0
              : this.lastEmittedFill;
          if (
            count === this.currentProgress.completedCount &&
            Math.abs(fill - this.lastEmittedFill) < 0.02
          ) {
            return;
          }
          const nextProgress: ChantingLineProgressState = {
            ...buildProgressFromCount(this.currentTarget, count, {
              activeSyllableFill: fill,
              matchedSnippet: this.recognizedSnippet,
            }),
            lineCompleted: false,
          };
          const prevCount = this.currentProgress.completedCount;
          this.currentProgress = nextProgress;
          this.lastEmittedFill = fill;
          if (count > prevCount) {
            this.recordTimelinePoint(nextProgress, 'phonetic');
          }
          this.callbacks.onProgressUpdate(nextProgress);
        },
        onLineCompleted: (e) => {
          if (this.state !== 'listening' || !this.currentTarget || this.lineAdvanceLocked) return;
          if (e.lineTag !== this.currentTarget.segmentKey) return;
          this.completeCurrentLine(this.currentProgress, '', false, e.advanceSteps, true);
        },
        onLineScored: (e) => {
          this.callbacks.onLineScored?.(e.lineTag, e.score);
        },
      },
      this.pronunciationStandard
    );
    if (!engine.start(this.upcomingTargets, this.sampleRate)) {
      engine.dispose();
      return false;
    }
    this.stopSpeechRecognitionOnly();
    this.phoneticEngine = engine;
    this.activeEngine = 'phonetic';
    if (this.phoneticNoticeClearTimer !== null) {
      window.clearTimeout(this.phoneticNoticeClearTimer);
      this.phoneticNoticeClearTimer = null;
    }
    if (showSwitchNotice) {
      this.notice = '本地发音模型已就绪，已切换为精准跟诵';
      this.phoneticNoticeClearTimer = window.setTimeout(() => {
        this.phoneticNoticeClearTimer = null;
        if (this.activeEngine === 'phonetic') this.notice = null;
      }, 3500);
    } else {
      this.notice = null;
    }
    return true;
  }

  private usesSpeechRecognition(): boolean {
    return this.activeEngine === 'hybrid' || this.activeEngine === 'asr';
  }

  private usesAcousticDriving(): boolean {
    return this.activeEngine === 'hybrid' || this.activeEngine === 'acoustic';
  }

  /**
   * True when Web Speech ASR is active and responsive, engaging the strict phonetic leash that
   * guarantees acoustic energy NEVER jumps ahead of lines the user hasn't actually chanted.
   * Gracefully relaxes only if browser ASR is unavailable or silently unreachable (e.g. GFW timeout).
   */
  private isAsrActivelyVerifying(): boolean {
    if (this.activeEngine === 'asr') return true;
    if (this.activeEngine !== 'hybrid') return false;
    if (this.asrHasEverResponded) {
      return this.voicedMsSinceLastAsr < 2400;
    }
    // Before first ASR response: protect against false jumps during first 1.6s of voice,
    // then unlock high-precision 8-band acoustic if cloud ASR is silently blocked.
    return this.voicedMsSinceLastAsr < 1600;
  }

  private resolveEngineFromPreference(pref: ChantingEnginePreference): {
    engine: ActiveRecognitionEngine;
    notice: string | null;
  } {
    if (pref === 'acoustic') {
      return { engine: 'acoustic', notice: null };
    }
    const hasSpeechApi = isBrowserSpeechRecognitionAvailable();
    if (!hasSpeechApi) {
      return {
        engine: 'acoustic',
        notice: '当前浏览器不支持云端语音转写，已启用本地 K 歌声学追踪（支持全咒录音与导出）',
      };
    }
    if (pref === 'asr-zh') {
      return { engine: 'asr', notice: null };
    }
    // Default 'auto' & 'asr-sa': Phonetic-Leashed K-Song Hybrid Fusion
    return { engine: 'hybrid', notice: null };
  }

  public async start(opts: {
    target: ChantingLineTarget | null;
    upcomingTargets?: readonly ChantingLineTarget[];
    totalLinesCount: number;
    dharaniTitle: string;
    engine: ChantingEnginePreference;
    sensitivity: ChantingSensitivity;
    pronunciationStandard?: PronunciationStandard;
    videoAspect: ChantingVideoAspect;
    initialVideoFrame: ChantingVideoFrameSnapshot;
  }): Promise<{ ok: boolean; activeEngine: ActiveRecognitionEngine; error?: string }> {
    this.dispose();

    this.enginePref = opts.engine;
    this.sensitivity = opts.sensitivity;
    this.pronunciationStandard = opts.pronunciationStandard ?? 'any-column';
    ensurePhoneRecognizer();
    this.currentTarget = opts.target;
    this.upcomingTargets =
      opts.upcomingTargets && opts.upcomingTargets.length > 0
        ? opts.upcomingTargets.slice(0, 6)
        : opts.target
          ? [opts.target]
          : [];
    this.currentProgress = createInitialLineProgress();
    this.asrProgress = createInitialLineProgress();
    this.asrSpokenTokensOnLine = 0;
    this.asrHasEverResponded = false;
    this.voicedMsSinceLastAsr = 0;
    this.lastAnalysisWallMs = 0;
    this.lastLineCompletedWallMs = 0;
    this.carryoverChainDepth = 0;
    this.totalLinesCount = Math.max(1, opts.totalLinesCount);
    this.dharaniTitle = opts.dharaniTitle;
    this.pcmChunks = [];
    this.timeline = [];
    this.pcmSampleCount = 0;
    this.anchors = [];
    this.visualTimeline = new ChantingVisualTimelineRecorder();
    this.videoAspect = opts.videoAspect;
    this.lastProgressSource = 'acoustic';
    this.completedLinesSet = new Set<string>();
    this.activeElapsedMs = 0;
    this.recognizedSnippet = '';
    this.notice = null;
    this.lineResultFloorIdx = 0;
    this.lineConsumedInResult = 0;
    this.lineAdvanceLocked = false;
    this.asrConsecutiveErrors = 0;
    this.lastEmittedFill = 0;
    this.lastTelemetryWallMs = 0;
    this.acousticState = createAcousticDetectorState();

    if (!isMicrophoneApiAvailable()) {
      const msg = '当前浏览器不支持麦克风录制（需 HTTPS 安全环境），可点击音节手动跟诵体验';
      this.callbacks.onError(msg);
      return { ok: false, activeEngine: 'manual', error: msg };
    }

    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
    } catch (err) {
      const rawName = err instanceof Error ? err.name : '';
      const msg =
        rawName === 'NotAllowedError' || rawName === 'PermissionDeniedError'
          ? '未获得麦克风权限：请在浏览器地址栏允许麦克风访问后再点击「开始念诵」'
          : rawName === 'NotFoundError' || rawName === 'DevicesNotFoundError'
            ? '未检测到可用麦克风设备，请接入麦克风后重试'
            : '麦克风初始化失败，请检查系统音频权限后重试';
      this.callbacks.onError(msg);
      return { ok: false, activeEngine: 'manual', error: msg };
    }

    try {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxCtor) {
        throw new Error('AudioContext unavailable');
      }
      const ctx = new AudioCtxCtor({ sampleRate: 48000 });
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      this.audioCtx = ctx;
      this.sampleRate = ctx.sampleRate || 48000;

      const source = ctx.createMediaStreamSource(this.micStream);

      // 1. Crisp 1024-pt Analyser (~21ms window @ 48kHz, balanced smoothing 0.25) for vibrato-free 8-band formant flux
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;
      source.connect(analyser);
      this.analyser = analyser;
      this.timeBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.prevNormSpectrum = new Float32Array(8);

      // 2. Processed vocal track -> MediaStreamDestination for HD Video MediaRecorder
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -22;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.12;
      const dest = ctx.createMediaStreamDestination();
      source.connect(compressor);
      compressor.connect(dest);

      // 3. Direct lossless PCM capture for instant MP3 / WAV export
      await this.attachPcmCapture(ctx, source);

      // 4. Synchronized HD Dual-Color Canvas Video Recorder
      const vRec = new ChantingVideoCanvasRecorder(opts.videoAspect);
      this.videoActive = vRec.start(dest.stream, opts.initialVideoFrame);
      this.videoRecorder = this.videoActive ? vRec : null;
      this.visualTimeline.record(0, opts.initialVideoFrame);
    } catch {
      this.dispose();
      const msg = '音频采集引擎启动失败，请刷新页面后重试';
      this.callbacks.onError(msg);
      return { ok: false, activeEngine: 'manual', error: msg };
    }

    this.state = 'listening';
    const now = performance.now();
    this.lastResumeWallMs = now;
    this.lineStartWallMs = now;
    this.lastAnalysisWallMs = now;

    // 5. Start unified on-device Phonetic Follow engine (falling back smoothly while the model loads)
    if (this.enginePref === 'auto' && this.activatePhoneticEngine(false)) {
      // activeEngine === 'phonetic'
    } else {
      const resolved = this.resolveEngineFromPreference(this.enginePref);
      this.activeEngine = resolved.engine;
      this.notice =
        this.enginePref === 'auto'
          ? (this.formatPhoneticStatusNotice(getPhoneRecognizerStatus()) ?? resolved.notice)
          : resolved.notice;
      if (this.usesSpeechRecognition()) {
        this.startSpeechRecognition();
      }
      if (this.enginePref === 'auto') {
        this.unsubPhoneStatus = subscribePhoneRecognizerStatus((st) => {
          if (this.state !== 'listening' || this.enginePref !== 'auto') return;
          if (st.state === 'ready' && this.activeEngine !== 'phonetic') {
            this.activatePhoneticEngine(true);
            return;
          }
          if (this.activeEngine !== 'phonetic') {
            this.notice = this.formatPhoneticStatusNotice(st) ?? this.notice;
          }
        });
      }
    }

    this.startAnalysisLoop();
    return { ok: true, activeEngine: this.activeEngine };
  }

  private async attachPcmCapture(
    ctx: AudioContext,
    source: MediaStreamAudioSourceNode
  ): Promise<void> {
    if (
      typeof AudioWorkletNode !== 'undefined' &&
      ctx.audioWorklet &&
      typeof Blob !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      try {
        const blob = new Blob([PCM_CAPTURE_WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        this.workletBlobUrl = url;
        await ctx.audioWorklet.addModule(url);
        const node = new AudioWorkletNode(ctx, 'chanting-pcm-capture-processor');
        node.port.onmessage = (ev: MessageEvent) => {
          if (this.state !== 'listening') return;
          if (ev.data instanceof ArrayBuffer) {
            const f32 = new Float32Array(ev.data);
            this.pcmChunks.push(float32ToInt16Pcm(f32));
            this.pcmSampleCount += f32.length;
            if (this.activeEngine === 'phonetic' && this.phoneticEngine?.isActive) {
              this.phoneticEngine.pushPcm(f32);
            }
          }
        };
        const silentGain = ctx.createGain();
        silentGain.gain.value = 0;
        source.connect(node);
        node.connect(silentGain);
        silentGain.connect(ctx.destination);
        this.pcmWorkletNode = node;
        return;
      } catch {
        // Fallback smoothly to ScriptProcessorNode
      }
    }

    if (typeof ctx.createScriptProcessor === 'function') {
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = (ev: AudioProcessingEvent) => {
        if (this.state !== 'listening') return;
        const input = ev.inputBuffer.getChannelData(0);
        if (input && input.length > 0) {
          this.pcmChunks.push(float32ToInt16Pcm(input));
          this.pcmSampleCount += input.length;
          if (this.activeEngine === 'phonetic' && this.phoneticEngine?.isActive) {
            this.phoneticEngine.pushPcm(input);
          }
        }
      };
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      source.connect(proc);
      proc.connect(silentGain);
      silentGain.connect(ctx.destination);
      this.pcmScriptNode = proc;
    }
  }

  private resolveRecognitionLang(): string {
    if (this.enginePref === 'asr-sa') return 'en-IN';
    return 'zh-CN';
  }

  private startSpeechRecognition(): void {
    const Ctor = getBrowserSpeechRecognitionCtor();
    if (!Ctor || this.state !== 'listening') return;

    this.stopSpeechRecognitionOnly();

    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 4;
      rec.lang = this.resolveRecognitionLang();

      this.lineResultFloorIdx = 0;
      this.lineConsumedInResult = 0;
      this.latestResultIndexSeen = 0;
      this.latestResultLengthSeen = 0;

      rec.onresult = (ev: SpeechRecognitionEventLike) => {
        if (this.state !== 'listening' || !this.currentTarget || this.lineAdvanceLocked) return;
        this.asrConsecutiveErrors = 0;

        const resLen = ev.results.length;
        if (resLen === 0) return;

        // Gather all alternatives strictly from the current line's watermark (`lineResultFloorIdx .. resLen - 1`)
        const startRes = Math.max(0, Math.min(this.lineResultFloorIdx, resLen - 1));
        const altCount = Math.min(4, ev.results[resLen - 1]?.length || 1);
        const candidates: string[] = [];
        let allFinal = true;

        for (let a = 0; a < altCount; a++) {
          let buf = '';
          for (let r = startRes; r < resLen; r++) {
            const res = ev.results[r];
            if (!res) continue;
            if (!res.isFinal) allFinal = false;
            const alt = res[Math.min(a, res.length - 1)] || res[0];
            if (!alt?.transcript) continue;
            if (r === startRes && this.lineConsumedInResult > 0) {
              const primaryLenAtR = (res[0]?.transcript || '').length;
              if (primaryLenAtR <= this.lineConsumedInResult) {
                continue;
              }
              const deltaChars = primaryLenAtR - this.lineConsumedInResult;
              buf += alt.transcript.slice(Math.max(0, alt.transcript.length - deltaChars));
            } else {
              buf += alt.transcript;
            }
          }
          const clean = buf.trim();
          if (clean && !candidates.includes(clean)) {
            candidates.push(clean);
          }
        }

        const primaryTail = candidates[0] || '';
        this.latestResultIndexSeen = resLen - 1;
        this.latestResultLengthSeen = (ev.results[resLen - 1]?.[0]?.transcript || '').length;

        if (primaryTail) {
          this.asrHasEverResponded = true;
          this.voicedMsSinceLastAsr = 0;
          this.carryoverChainDepth = 0;
          this.recognizedSnippet = primaryTail.slice(-22);
          this.processSpokenCandidates(candidates, allFinal, true);
        }
      };

      rec.onerror = (ev: SpeechRecognitionErrorEventLike) => {
        const code = ev?.error || '';
        if (code === 'no-speech' || code === 'aborted') {
          return;
        }
        this.asrConsecutiveErrors += 1;

        if (
          code === 'network' ||
          code === 'service-not-allowed' ||
          code === 'language-not-supported' ||
          this.asrConsecutiveErrors >= 3
        ) {
          this.stopSpeechRecognitionOnly();
          this.activeEngine = 'acoustic';
          this.notice =
            code === 'network'
              ? '云端语音受限，已无缝保持本地 K 歌声学追踪'
              : '已切换为本地 K 歌声学追踪（持续同步高亮与录音）';
        }
      };

      rec.onend = () => {
        if (this.state === 'listening' && this.usesSpeechRecognition()) {
          if (this.asrRestartTimer !== null) window.clearTimeout(this.asrRestartTimer);
          this.asrRestartTimer = window.setTimeout(() => {
            this.asrRestartTimer = null;
            if (this.state === 'listening' && this.usesSpeechRecognition()) {
              this.startSpeechRecognition();
            }
          }, 120);
        }
      };

      rec.start();
      this.recognition = rec;
    } catch {
      this.activeEngine = 'acoustic';
      this.notice = '已切换为本地 K 歌声学追踪';
    }
  }

  private stopSpeechRecognitionOnly(): void {
    if (this.asrRestartTimer !== null) {
      window.clearTimeout(this.asrRestartTimer);
      this.asrRestartTimer = null;
    }
    if (this.recognition) {
      const rec = this.recognition;
      this.recognition = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
  }

  /**
   * Zero-deadtime synchronous line completion & pre-rotation with exact destination target location:
   * Immediately rotates internal tracking onto `upcomingTargets[advanceSteps]` while passing the
   * exact `nextTargetLocation` so React stage navigation is 100% idempotent (never double-advances!).
   */
  private completeCurrentLine(
    progress: ChantingLineProgressState,
    carryover: string,
    anchorToLatestResult: boolean,
    advanceSteps = 1,
    overflowFirstSyllable = false
  ): void {
    if (!this.currentTarget || this.lineAdvanceLocked) return;

    const safeSteps = Math.max(1, advanceSteps);
    const finalized: ChantingLineProgressState = {
      ...buildProgressFromCount(this.currentTarget, this.currentTarget.units.length, {
        consumedChars: progress.consumedChars,
        confidence: progress.confidence,
        matchedSnippet: progress.matchedSnippet,
        activeSyllableFill: 1,
      }),
      lineCompleted: true,
    };

    // Mark all completed lines in this step as completed
    for (let i = 0; i < safeSteps && i < this.upcomingTargets.length; i++) {
      this.completedLinesSet.add(this.upcomingTargets[i].segmentKey);
    }
    this.completedLinesSet.add(this.currentTarget.segmentKey);
    this.recordTimelinePoint(finalized, this.lastProgressSource);

    const nowMs = performance.now();
    this.lastLineCompletedWallMs = nowMs;

    if (anchorToLatestResult) {
      this.lineResultFloorIdx = this.latestResultIndexSeen;
      this.lineConsumedInResult = Math.max(0, this.latestResultLengthSeen - carryover.length);
    }

    const nextTargetObj =
      this.upcomingTargets.length > safeSteps ? this.upcomingTargets[safeSteps] : null;
    const nextTargetLocation: ChantingTargetLocation | null = nextTargetObj
      ? {
          verseIdx: nextTargetObj.verseIdx,
          segmentIdx: nextTargetObj.segmentIdx,
          segmentKey: nextTargetObj.segmentKey,
        }
      : null;

    const instantAdvance =
      safeSteps > 1 ||
      Boolean(carryover) ||
      overflowFirstSyllable ||
      this.acousticState.tempoMsPerLaghu < 175 ||
      this.acousticState.inSyllable;

    // Notify React stage with exact destination location (idempotent, zero double-skip race!)
    this.callbacks.onLineCompleted(
      finalized,
      carryover,
      safeSteps,
      instantAdvance,
      nextTargetLocation
    );

    // Pre-rotate internal controller SYNCHRONOUSLY onto the next upcoming line (0ms deadtime!)
    if (nextTargetObj) {
      const nextQueue = this.upcomingTargets.slice(safeSteps);
      this.upcomingTargets = nextQueue;
      this.currentTarget = nextTargetObj;
      this.lineAdvanceLocked = false;
      this.lineStartWallMs = nowMs;
      this.asrProgress = createInitialLineProgress();
      this.asrSpokenTokensOnLine = 0;
      this.recognizedSnippet = carryover ? carryover.slice(-22) : '';
      resetAcousticLineTracking(this.acousticState);

      if (overflowFirstSyllable && nextTargetObj.units.length >= 2) {
        // Carry the continuous syllable onset right onto syllable #1 of the new line (strictly leashed!)
        this.currentProgress = {
          ...buildProgressFromCount(nextTargetObj, 1, {
            activeSyllableFill: 0.22,
            matchedSnippet: this.recognizedSnippet,
          }),
          lineCompleted: false,
        };
        this.lastEmittedFill = 0.22;
        this.acousticState.hadAnyVoiceSinceReset = true;
        this.acousticState.syllableEmittedForBurst = true;
        this.acousticState.inSyllable = true;
      } else {
        this.currentProgress = createInitialLineProgress();
        this.lastEmittedFill = 0;
      }

      // Process genuine leftover carryover (capped depth <= 2, lookahead DISABLED to prevent domino cascades!)
      if (carryover && this.state === 'listening' && this.carryoverChainDepth < 2) {
        this.carryoverChainDepth += 1;
        this.processSpokenCandidates([carryover], false, false);
      }
    } else {
      // Very last line of the entire mantra -> lock cleanly while Export Modal finalizes!
      this.lineAdvanceLocked = true;
      this.currentProgress = finalized;
      this.lastEmittedFill = 1;
    }
  }

  private processSpokenCandidates(
    candidates: readonly string[],
    isFinalOrPause: boolean,
    allowLookahead = true
  ): void {
    if (!this.currentTarget || this.lineAdvanceLocked) return;

    const nowMs = performance.now();
    // Ignore delayed `isFinal: true` arriving within 320ms of a line switch so previous line's
    // finalization packet never prematurely triggers shortLinePauseFinish on the brand-new line!
    const effectiveIsFinalOrPause =
      isFinalOrPause && nowMs - this.lastLineCompletedWallMs >= 320;

    const primaryText = candidates[0] || '';
    const spokenTokenCount = countSpokenSyllableTokens(primaryText);
    if (spokenTokenCount > this.asrSpokenTokensOnLine) {
      this.asrSpokenTokensOnLine = spokenTokenCount;
    }

    // 1. Align purely against `this.asrProgress` (unpolluted phonetic ground truth!)
    const prevAsrCount = this.asrProgress.completedCount;
    const nextAsrProgress = alignTranscriptToChantingLine(
      this.currentTarget,
      candidates,
      this.asrProgress,
      {
        sensitivity: this.sensitivity,
        isFinalOrPause: effectiveIsFinalOrPause,
      }
    );

    const asrAdvanced =
      nextAsrProgress.completedCount > prevAsrCount ||
      (nextAsrProgress.lineCompleted && !this.asrProgress.lineCompleted);

    if (asrAdvanced) {
      this.asrProgress = nextAsrProgress;

      // Calibrate tempo from ASR-verified timing (unlocks up to 11.8 syl/s ONLY when phonetically proven!)
      if (nextAsrProgress.completedCount > prevAsrCount) {
        const lineElapsed = nowMs - this.lineStartWallMs;
        if (lineElapsed >= 160 && nextAsrProgress.completedCount >= 2) {
          calibrateAcousticTempo(
            this.acousticState,
            lineElapsed / nextAsrProgress.completedCount,
            true
          );
        }
        // Only reset acoustic syllable timer if ASR actually pushed PAST the visual acoustic cursor
        if (nextAsrProgress.completedCount > this.currentProgress.completedCount) {
          syncAcousticAfterExternalAdvance(this.acousticState, nowMs);
        }
      }

      // Fuse pure ASR anchor into visual progress (monotonic forward, never jerks backward)
      const fusedCompleted = Math.max(
        this.currentProgress.completedCount,
        nextAsrProgress.completedCount
      );
      const fusedProgress: ChantingLineProgressState =
        nextAsrProgress.lineCompleted
          ? nextAsrProgress
          : fusedCompleted > this.currentProgress.completedCount
            ? buildProgressFromCount(this.currentTarget, fusedCompleted, {
                consumedChars: nextAsrProgress.consumedChars,
                confidence: nextAsrProgress.confidence,
                matchedSnippet: nextAsrProgress.matchedSnippet,
                activeSyllableFill: 0.35,
              })
            : {
                ...this.currentProgress,
                consumedChars: Math.max(
                  this.currentProgress.consumedChars,
                  nextAsrProgress.consumedChars
                ),
                confidence: Math.max(this.currentProgress.confidence, nextAsrProgress.confidence),
                matchedSnippet: nextAsrProgress.matchedSnippet || this.currentProgress.matchedSnippet,
              };

      this.currentProgress = fusedProgress;
      this.lastEmittedFill = fusedProgress.activeSyllableFill;
      this.recordTimelinePoint(fusedProgress, 'asr');
      this.callbacks.onProgressUpdate(fusedProgress);

      if (nextAsrProgress.lineCompleted) {
        const carryover =
          nextAsrProgress.consumedChars > 0 && nextAsrProgress.consumedChars < primaryText.length
            ? primaryText.slice(nextAsrProgress.consumedChars).trim()
            : '';
        this.completeCurrentLine(fusedProgress, carryover, true, 1, false);
        return;
      }
    }

    // 2. High-Precision Unconsumed-Tail Lookahead (ONLY inspects text STRICTLY AFTER what the
    //    current line already matched — eliminating 100% of repetitive `namo`/`namaḥ` false jumps!)
    if (
      !allowLookahead ||
      this.upcomingTargets.length < 2 ||
      this.lineAdvanceLocked ||
      nowMs - this.lineStartWallMs < 280
    ) {
      return;
    }

    const consumedOffset = Math.max(0, this.asrProgress.consumedChars);
    const unconsumedCandidates = candidates
      .map((raw) => {
        const trimmed = (raw || '').trim();
        if (!trimmed) return '';
        const slicePos = Math.min(trimmed.length, consumedOffset);
        return trimmed.slice(slicePos).trim();
      })
      .filter(Boolean);

    if (unconsumedCandidates.length === 0) return;

    const unconsumedTokens = countSpokenSyllableTokens(unconsumedCandidates[0]);
    const totalUnits = this.currentTarget.units.length;
    const minCurrentProgressForNextLine =
      totalUnits <= 2 ? 1 : Math.max(2, Math.ceil(totalUnits * 0.55));
    const currentLineSubstantiallyDone =
      this.asrProgress.completedCount >= minCurrentProgressForNextLine;
    const deepRapidBurstTail =
      unconsumedTokens >= 4 && nowMs - this.lineStartWallMs >= 650;

    if (!currentLineSubstantiallyDone && !deepRapidBurstTail) {
      return;
    }

    const multiHit = findMultiLineLookaheadMatch(
      this.upcomingTargets,
      unconsumedCandidates,
      this.sensitivity
    );
    if (!multiHit.matched || multiHit.lineOffset < 1) {
      return;
    }

    // Physical speed sanity check for multi-line jumps (cannot physically chant 20 syllables in 250ms!)
    let skippedSyls = multiHit.matchedCount;
    for (let i = 0; i < multiHit.lineOffset && i < this.upcomingTargets.length; i++) {
      skippedSyls += this.upcomingTargets[i].units.length;
    }
    const elapsed = nowMs - this.lineStartWallMs;
    if (multiHit.lineOffset >= 2 && elapsed < skippedSyls * 68) {
      return;
    }

    if (skippedSyls >= 3 && elapsed >= 200) {
      calibrateAcousticTempo(this.acousticState, elapsed / skippedSyls, true);
    }
    this.completeCurrentLine(
      this.currentProgress,
      multiHit.carryoverTranscript,
      true,
      multiHit.lineOffset,
      false
    );
  }

  /** Exact audio clock (ms) of the recorded PCM file (pauses excluded, 0 drift vs. exported audio) */
  private getAudioClockMs(): number {
    if (this.pcmSampleCount <= 0) return Math.round(this.getElapsedSec() * 1000);
    return (this.pcmSampleCount / Math.max(1, this.sampleRate)) * 1000;
  }

  private recordTimelinePoint(
    progress: ChantingLineProgressState,
    source: ProgressSource = this.lastProgressSource
  ): void {
    if (!this.currentTarget) return;
    this.lastProgressSource = source;
    const audioMs = this.getAudioClockMs();
    this.timeline.push({
      timestampMs: Math.round(audioMs),
      verseIdx: this.currentTarget.verseIdx,
      segmentIdx: this.currentTarget.segmentIdx,
      completedCount: progress.completedCount,
      totalUnits: this.currentTarget.units.length,
      lineCompleted: progress.lineCompleted,
    });

    // Smart-trim activity anchor: proves the user was genuinely chanting at this moment
    const isLine = progress.lineCompleted;
    let kind: ChantingAnchorKind;
    let confidence: ChantingAnchorConfidence;
    if (source === 'phonetic') {
      kind = isLine ? 'phonetic-line' : 'phonetic-syllable';
      confidence = 'verified';
    } else if (source === 'asr') {
      kind = isLine ? 'asr-line' : 'asr-syllable';
      confidence = 'verified';
    } else if (source === 'manual') {
      kind = 'manual-syllable';
      confidence = 'verified';
    } else {
      kind = isLine ? 'acoustic-line' : 'acoustic-syllable';
      confidence = this.activeEngine === 'acoustic' ? 'acoustic-primary' : 'acoustic-aux';
    }
    this.anchors.push({
      timeMs: audioMs,
      kind,
      confidence,
      verseIdx: this.currentTarget.verseIdx,
      segmentIdx: this.currentTarget.segmentIdx,
      completedCount: progress.completedCount,
      totalUnits: this.currentTarget.units.length,
      lineCompleted: progress.lineCompleted,
      estimatedLagMs: SOURCE_LAG_MS[source],
    });
  }

  private stopAnalysisLoop(): void {
    if (
      this.analysisRafId !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelAnimationFrame === 'function'
    ) {
      window.cancelAnimationFrame(this.analysisRafId);
      this.analysisRafId = null;
    }
    if (this.analysisTimerId !== null) {
      window.clearInterval(this.analysisTimerId);
      this.analysisTimerId = null;
    }
  }

  private runAnalysisTick(): void {
    if (this.state !== 'listening' || !this.analyser) return;

    const nowMs = performance.now();
    const tickDt =
      this.lastAnalysisWallMs > 0
        ? Math.max(1, Math.min(80, nowMs - this.lastAnalysisWallMs))
        : 16;
    this.lastAnalysisWallMs = nowMs;

    this.analyser.getFloatTimeDomainData(this.timeBuf);
    this.analyser.getByteFrequencyData(this.freqBuf);

    const frame = extractAcousticFrameFromAnalyser(
      this.timeBuf,
      this.freqBuf,
      this.sampleRate,
      nowMs,
      this.prevNormSpectrum
    );

    const target = this.currentTarget;
    const totalUnits = target?.units.length ?? 0;
    const activeUnitIdx =
      target && totalUnits > 0
        ? Math.min(totalUnits - 1, Math.max(0, this.currentProgress.completedCount - 1))
        : 0;
    const activeUnit = target && totalUnits > 0 ? target.units[activeUnitIdx] : null;

    const acousticStep = stepAcousticSyllableDetector(this.acousticState, frame, {
      sensitivity: this.sensitivity,
      currentWeight: activeUnit?.weight ?? 'laghu',
      syllableComplexity: activeUnit?.modernCoreChars.length ?? 1,
    });

    if (acousticStep.isVoiced && this.activeEngine === 'hybrid') {
      this.voicedMsSinceLastAsr += tickDt;
    }

    if (target && !this.lineAdvanceLocked && totalUnits > 0) {
      const curCount = this.currentProgress.completedCount;

      // Phonetic-Leashed Hybrid Acoustic Driving:
      // Gives 0-lag 60fps K-song sweep while STRICTLY refusing to run ahead or skip lines
      // when Web Speech ASR has not phonetically verified the current line!
      if (this.usesAcousticDriving()) {
        const asrGated = this.isAsrActivelyVerifying();
        const phoneticConfirmed = this.asrProgress.completedCount;
        const maxLeadAhead =
          this.sensitivity === 'sensitive' ? 3 : this.sensitivity === 'gentle' ? 1 : 2;

        const acousticStepCap = !asrGated
          ? totalUnits
          : phoneticConfirmed > 0
            ? Math.min(totalUnits, phoneticConfirmed + maxLeadAhead)
            : totalUnits >= 2
              ? Math.min(totalUnits - 1, maxLeadAhead)
              : 1;

        const minPhoneticToFinish =
          totalUnits <= 3 ? 1 : Math.max(2, Math.ceil(totalUnits * 0.42));
        const minVoicedMsForLine = Math.max(
          220,
          totalUnits * Math.min(105, acousticStep.tempoMsPerLaghu * 0.65)
        );
        const phoneticPassesFinish =
          !asrGated ||
          phoneticConfirmed >= minPhoneticToFinish ||
          (totalUnits === 1 && this.asrSpokenTokensOnLine >= 1);
        const canAcousticCompleteLine =
          phoneticPassesFinish && acousticStep.totalVoicedMsOnLine >= minVoicedMsForLine;

        if (acousticStep.syllableDetected) {
          if (curCount < acousticStepCap) {
            const nextCount = curCount + 1;
            const initialFill = nextCount === totalUnits ? 0.24 : 0.28;
            const nextProgress: ChantingLineProgressState = {
              ...buildProgressFromCount(target, nextCount, {
                activeSyllableFill: initialFill,
                matchedSnippet: this.recognizedSnippet,
              }),
              lineCompleted: false,
            };
            this.currentProgress = nextProgress;
            this.lastEmittedFill = initialFill;
            this.recordTimelinePoint(nextProgress, 'acoustic');
            this.callbacks.onProgressUpdate(nextProgress);
          } else if (curCount >= totalUnits && canAcousticCompleteLine) {
            // Verified final syllable finished & fresh next-line syllable beat arrived -> 0ms pre-rotate!
            this.completeCurrentLine(this.currentProgress, '', true, 1, true);
          }
        } else if (curCount > 0 && !this.lineAdvanceLocked) {
          // Smooth 60fps K-song left-to-right fill sweep across the active syllable while voicing!
          if (
            acousticStep.isVoiced &&
            Math.abs(acousticStep.activeSyllableFill - this.lastEmittedFill) >= 0.05
          ) {
            this.lastEmittedFill = acousticStep.activeSyllableFill;
            this.currentProgress = {
              ...this.currentProgress,
              activeSyllableFill: acousticStep.activeSyllableFill,
            };
            this.callbacks.onProgressUpdate(this.currentProgress);
          }

          // On the FINAL syllable (`curCount === totalUnits`): wait cleanly until user releases voice
          // (never jump mid-vowel while user is still sustaining the final syllable!)
          if (curCount >= totalUnits && canAcousticCompleteLine) {
            const isFast = acousticStep.tempoMsPerLaghu < 160;
            const tailReleaseMs = isFast ? 150 : 210;
            const releasedAfterFinal =
              !acousticStep.isVoiced &&
              this.acousticState.hadAnyVoiceSinceReset &&
              nowMs - this.acousticState.lastVoicedMs >= tailReleaseMs;
            if (releasedAfterFinal) {
              this.completeCurrentLine(this.currentProgress, '', true, 1, false);
            }
          }
        }

        // Phrase-pause completion check (strictly gated by `canAcousticCompleteLine` & same-target guard!)
        if (
          acousticStep.phrasePauseDetected &&
          !this.lineAdvanceLocked &&
          this.currentTarget === target
        ) {
          if (this.usesSpeechRecognition() && this.recognizedSnippet) {
            this.processSpokenCandidates([this.recognizedSnippet], true, true);
          }
          if (
            !this.lineAdvanceLocked &&
            this.currentTarget === target &&
            this.currentProgress.completedCount >= Math.max(1, totalUnits - 1) &&
            canAcousticCompleteLine
          ) {
            this.completeCurrentLine(this.currentProgress, '', true, 1, false);
          }
        }
      } else if (
        acousticStep.phrasePauseDetected &&
        !this.lineAdvanceLocked &&
        this.currentTarget === target
      ) {
        if (this.usesSpeechRecognition() && this.recognizedSnippet) {
          this.processSpokenCandidates([this.recognizedSnippet], true, true);
        }
      }
    }

    // Throttle visual waveform & telemetry UI updates to ~30fps while keeping detection at true 60fps!
    if (nowMs - this.lastTelemetryWallMs >= 32) {
      this.lastTelemetryWallMs = nowMs;
      const nextBar = Math.max(0.06, Math.min(1, acousticStep.meterLevel));
      this.waveformBars = [...this.waveformBars.slice(1), nextBar];
      this.callbacks.onTelemetry({
        meterLevel: acousticStep.meterLevel,
        waveformBars: this.waveformBars,
        isVoiced: acousticStep.isVoiced,
        recognizedSnippet: this.recognizedSnippet,
        elapsedSec: this.getElapsedSec(),
        activeEngine: this.activeEngine,
        notice: this.notice,
      });
    }
  }

  private startAnalysisLoop(): void {
    this.stopAnalysisLoop();

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const tick = () => {
        if (this.state !== 'listening') {
          this.analysisRafId = null;
          return;
        }
        this.runAnalysisTick();
        this.analysisRafId = window.requestAnimationFrame(tick);
      };
      this.analysisRafId = window.requestAnimationFrame(tick);
      // Lightweight fallback heartbeat in case tab visibility throttles rAF
      this.analysisTimerId = window.setInterval(() => {
        if (this.state === 'listening' && performance.now() - this.acousticState.lastFrameMs >= 45) {
          this.runAnalysisTick();
        }
      }, 50);
    } else {
      this.analysisTimerId = window.setInterval(() => this.runAnalysisTick(), 16);
    }
  }

  public getElapsedSec(): number {
    if (this.state === 'listening') {
      return (this.activeElapsedMs + (performance.now() - this.lastResumeWallMs)) / 1000;
    }
    return this.activeElapsedMs / 1000;
  }

  /**
   * Transitions tracking onto a new line/segment (or refreshes the lookahead window if
   * the controller already pre-rotated synchronously to `target` with 0ms deadtime!).
   */
  public setActiveLine(
    target: ChantingLineTarget | null,
    carryoverTranscript = '',
    upcomingTargets: readonly ChantingLineTarget[] = [],
    forceRestart = false
  ): void {
    const queue =
      upcomingTargets.length > 0 ? upcomingTargets.slice(0, 6) : target ? [target] : [];

    // Zero-deadtime fast path: controller ALREADY pre-rotated to this exact line!
    // Preserve any rapid syllables already captured during React's render frame!
    if (
      !forceRestart &&
      target &&
      this.currentTarget &&
      this.currentTarget.segmentKey === target.segmentKey &&
      !this.lineAdvanceLocked
    ) {
      this.upcomingTargets = queue;
      this.phoneticEngine?.setQueue(queue, false);
      this.callbacks.onProgressUpdate(this.currentProgress);
      return;
    }

    this.currentTarget = target;
    this.upcomingTargets = queue;
    this.currentProgress = createInitialLineProgress();
    this.asrProgress = createInitialLineProgress();
    this.asrSpokenTokensOnLine = 0;
    this.carryoverChainDepth = 0;
    this.lineAdvanceLocked = false;
    this.lineStartWallMs = performance.now();
    this.lastEmittedFill = 0;
    resetAcousticLineTracking(this.acousticState);

    this.recognizedSnippet = carryoverTranscript ? carryoverTranscript.slice(-22) : '';
    if (!carryoverTranscript) {
      this.lineResultFloorIdx = this.latestResultIndexSeen;
      this.lineConsumedInResult = this.latestResultLengthSeen;
    }
    this.phoneticEngine?.setQueue(queue, true);
    this.callbacks.onProgressUpdate(this.currentProgress);

    if (carryoverTranscript && this.state === 'listening' && target && this.activeEngine !== 'phonetic') {
      this.processSpokenCandidates([carryoverTranscript], false, false);
    }
  }

  /**
   * Manual click-to-sync on a syllable (lets users nudge cursor past any rare syllable seamlessly).
   */
  public syncToSyllableCount(completedCount: number): void {
    if (!this.currentTarget) return;
    syncAcousticAfterExternalAdvance(this.acousticState, performance.now());
    const nextProgress = buildProgressFromCount(this.currentTarget, completedCount, {
      matchedSnippet: this.recognizedSnippet,
      activeSyllableFill: 1,
    });
    this.currentProgress = nextProgress;
    this.asrProgress = nextProgress;
    this.lastEmittedFill = 1;
    this.recordTimelinePoint(nextProgress, 'manual');
    this.callbacks.onProgressUpdate(nextProgress);

    if (nextProgress.lineCompleted && !this.lineAdvanceLocked) {
      this.completeCurrentLine(nextProgress, '', true, 1, false);
      if (this.activeEngine === 'phonetic' && this.phoneticEngine?.isActive) {
        this.phoneticEngine.setQueue(this.upcomingTargets, true);
      }
    } else if (this.activeEngine === 'phonetic' && this.phoneticEngine?.isActive) {
      this.phoneticEngine.syncToSyllable(nextProgress.completedCount);
    }
  }

  public updateSensitivity(sensitivity: ChantingSensitivity): void {
    this.sensitivity = sensitivity;
  }

  public updatePronunciationStandard(standard: PronunciationStandard): void {
    this.pronunciationStandard = standard;
    this.phoneticEngine?.setStandard(standard);
  }

  public updateEnginePreference(engine: ChantingEnginePreference): void {
    if (this.enginePref === engine) return;
    this.enginePref = engine;
    if (this.state !== 'listening') return;

    if (engine === 'auto' && this.activatePhoneticEngine(false)) {
      return;
    }
    this.stopPhoneticEngine();
    const resolved = this.resolveEngineFromPreference(engine);
    this.activeEngine = resolved.engine;
    this.notice = resolved.notice;

    if (this.usesSpeechRecognition()) {
      this.startSpeechRecognition();
    } else {
      this.stopSpeechRecognitionOnly();
    }
  }

  public updateVideoFrame(snapshot: ChantingVideoFrameSnapshot): void {
    const fullSnapshot: ChantingVideoFrameSnapshot = {
      ...snapshot,
      waveformBars: this.waveformBars,
      elapsedSec: this.getElapsedSec(),
      recognizedSnippet: this.recognizedSnippet,
      activeSyllableFill: this.currentProgress.activeSyllableFill,
    };
    this.videoRecorder?.updateSnapshot(fullSnapshot);
    if (this.state === 'listening') {
      this.visualTimeline.record(this.getAudioClockMs(), fullSnapshot);
    }
  }

  public pause(): void {
    if (this.state !== 'listening') return;
    this.activeElapsedMs += performance.now() - this.lastResumeWallMs;
    this.state = 'paused';
    this.stopSpeechRecognitionOnly();
    this.stopAnalysisLoop();
    this.videoRecorder?.pause();
  }

  public resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'listening';
    this.lastResumeWallMs = performance.now();
    this.videoRecorder?.resume();
    if (this.usesSpeechRecognition() && isBrowserSpeechRecognitionAvailable()) {
      this.startSpeechRecognition();
    }
    this.startAnalysisLoop();
  }

  public async finishAndFinalize(): Promise<CompletedChantingRecording> {
    if (this.state === 'listening') {
      this.activeElapsedMs += performance.now() - this.lastResumeWallMs;
    }
    this.state = 'idle';
    const durationSec = Math.max(0.2, this.activeElapsedMs / 1000);

    this.stopSpeechRecognitionOnly();
    this.stopAnalysisLoop();

    if (this.phoneticEngine?.isActive) {
      try {
        await this.phoneticEngine.finish();
      } catch {
        // ignore flush errors
      }
    }
    this.stopPhoneticEngine();

    const video = this.videoRecorder ? await this.videoRecorder.stop(durationSec) : null;
    this.videoRecorder = null;

    const pcmMono = mergeInt16ChunksToFloat32(this.pcmChunks);
    const completedLinesCount = this.completedLinesSet.size;
    const result: CompletedChantingRecording = {
      dharaniTitle: this.dharaniTitle,
      durationSec,
      sampleRate: this.sampleRate,
      pcmMono,
      video,
      videoSupported: this.videoActive,
      completedLinesCount,
      totalLinesCount: this.totalLinesCount,
      engineUsed: this.activeEngine,
      timeline: this.timeline.slice(),
      smartTrim: this.buildSmartTrim(pcmMono),
    };

    this.releaseAudioHardware();
    return result;
  }

  /**
   * Computes the intelligent blank/non-recitation removal plan entirely on-device.
   * Returns null when nothing meaningful can be trimmed (or on any analysis error).
   */
  private buildSmartTrim(pcmMono: Float32Array): ChantingSmartTrimResult | null {
    try {
      if (pcmMono.length === 0) return null;
      const plan = analyzeChantingKeepSegments({
        pcmMono,
        sampleRate: this.sampleRate,
        anchors: this.anchors,
      });
      if (!plan.applied) return null;
      const compactedPcm = compactChantingPcm(pcmMono, this.sampleRate, plan);
      if (compactedPcm.length === 0) return null;
      return {
        summary: buildChantingTrimSummary(plan),
        plan,
        pcmMono: compactedPcm,
        durationSec: Math.max(0.2, compactedPcm.length / this.sampleRate),
        timeline: compactChantingTimeline(this.timeline, plan),
        visualTimeline: this.visualTimeline,
        aspect: this.videoAspect,
      };
    } catch {
      return null;
    }
  }

  private releaseAudioHardware(): void {
    if (this.pcmWorkletNode) {
      try {
        this.pcmWorkletNode.disconnect();
      } catch {
        // ignore
      }
      this.pcmWorkletNode = null;
    }
    if (this.pcmScriptNode) {
      try {
        this.pcmScriptNode.disconnect();
      } catch {
        // ignore
      }
      this.pcmScriptNode = null;
    }
    if (this.workletBlobUrl) {
      try {
        URL.revokeObjectURL(this.workletBlobUrl);
      } catch {
        // ignore
      }
      this.workletBlobUrl = null;
    }
    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      void ctx.close().catch(() => {});
    }
    this.analyser = null;
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.micStream = null;
    }
  }

  public dispose(): void {
    this.state = 'idle';
    this.stopSpeechRecognitionOnly();
    this.stopPhoneticEngine();
    this.stopAnalysisLoop();
    if (this.videoRecorder) {
      this.videoRecorder.dispose();
      this.videoRecorder = null;
    }
    this.releaseAudioHardware();
    this.pcmChunks = [];
    this.pcmSampleCount = 0;
    this.anchors = [];
  }
}
