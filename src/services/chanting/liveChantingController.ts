/**
 * src/services/chanting/liveChantingController.ts
 *
 * Orchestrates live microphone capture, dual-engine on-device chanting recognition
 * (instant zero-download `ProgrammaticChantingEngine` by default, or switchable neural
 * `PhoneticChantingEngine` ZIPA CR-CTC ONNX), live mic waveform telemetry, lossless Int16
 * PCM voice recording (MP3 & WAV export), and synchronized HD dual-color karaoke video recording.
 */

import {
  advanceMonotonicChantingProgress,
  buildProgressFromCount,
  createInitialLineProgress,
  type ChantingEnginePreference,
  type ChantingLineProgressState,
  type ChantingLineTarget,
  type ChantingNoiseDefenseMode,
  type ChantingPracticeMode,
  type ChantingRecognitionMode,
  type ChantingSensitivity,
  type ChantingVideoAspect,
} from '../../core/chanting/chantingAlignmentEngine';
import {
  createAcousticDetectorState,
  extractAcousticFrameFromAnalyser,
  resetAcousticLineTracking,
  stepAcousticSyllableDetector,
  type AcousticDetectorState,
} from '../../core/chanting/acousticSyllableDetector';
import {
  buildChantingExportFileName,
  ChantingVideoCanvasRecorder,
  type ChantingVideoFrameSnapshot,
  type RecordedChantingVideo,
} from './chantingVideoRecorder';
import type { LineScore, PronunciationStandard } from '../../core/chanting/phonetic/pronunciationScorer';
import type {
  ReadingStyleSnapshot,
  VisibleStyleSources,
} from '../../core/chanting/phonetic/readingStyleDetector';
import {
  PhoneticChantingEngine,
  ensureNeuralPhoneRecognizer,
  getActiveChantingRecognitionMode,
  getNeuralPhoneRecognizerStatus,
  subscribeChantingRecognitionMode,
  subscribePhoneRecognizerStatus,
  type PhoneRecognizerStatus,
  type PhoneticEngineCallbacks,
  type PhoneticLiveDiagnostics,
} from './phoneticChantingEngine';
import { ProgrammaticChantingEngine } from './programmaticChantingEngine';
import {
  analyzeChantingKeepSegments,
  buildChantingTrimSummary,
  compactChantingPcm,
  compactChantingTimeline,
  type ChantingActivityAnchor,
  type ChantingCompactionPlan,
  type ChantingTrimSummary,
} from '../../core/chanting/chantingSmartTrimmer';
import { ChantingVisualTimelineRecorder } from './chantingVideoCompactor';

type ProgressSource = 'programmatic' | 'phonetic' | 'manual';

/** Approximate recognition latency (ms) behind actual spoken audio per tracking source */
const SOURCE_LAG_MS: Record<ProgressSource, number> = {
  programmatic: 35,
  phonetic: 120,
  manual: 0,
};

export type ActiveRecognitionEngine =
  | 'programmatic'
  | 'phonetic'
  | 'hybrid'
  | 'asr'
  | 'acoustic'
  | 'manual';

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
  onLineScored?: (segmentKey: string, score: LineScore) => void;
  onStyleDetected?: (snap: ReadingStyleSnapshot) => void;
  onDiagnostics?: (diag: PhoneticLiveDiagnostics) => void;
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
  constructor() {
    super();
    this._batchSize = Math.max(128, Math.round((typeof sampleRate === 'number' ? sampleRate : 48000) * 0.016));
    this._buf = new Float32Array(this._batchSize);
    this._offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      const src = input[0];
      let read = 0;
      while (read < src.length) {
        const take = Math.min(this._batchSize - this._offset, src.length - read);
        this._buf.set(src.subarray(read, read + take), this._offset);
        this._offset += take;
        read += take;
        if (this._offset >= this._batchSize) {
          const out = this._buf;
          this._buf = new Float32Array(this._batchSize);
          this._offset = 0;
          this.port.postMessage(out.buffer, [out.buffer]);
        }
      }
    }
    return true;
  }
}
registerProcessor('chanting-pcm-capture-processor', ChantingPcmCaptureProcessor);
`;

export function isBrowserSpeechRecognitionAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

export function isMicrophoneApiAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function')
  );
}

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
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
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

function formatModelNotReadyMessage(st: PhoneRecognizerStatus): string {
  if (st.state === 'error') {
    return `本地发音模型加载失败（${st.message}），请点击重试下载模型`;
  }
  if (st.state === 'loading') {
    if (st.total > 0 && st.loaded >= st.total) {
      return '本地发音模型已下载，正在初始化推理引擎，请稍候片刻再开始念诵…';
    }
    if (st.total > 0) {
      const pct = Math.min(99, Math.round((st.loaded / st.total) * 100));
      return `正在下载本地发音模型 ${pct}%，请等待下载完成后开始念诵…`;
    }
  }
  return '本地发音模型正在下载准备中，请等待下载完成后开始念诵…';
}

/**
 * Decides whether a newly completed line should flip immediately (0 ms) or show a brief
 * full-line vermilion completion flash (~90 ms) while the controller pre-tracks the next line
 * in the background with 0 ms audio deadtime.
 *
 * - Steady syllable-by-syllable chanting (`prevConfirmed >= totalUnits - 1` and `advanceSteps <= 1`)
 *   and single-syllable lines (`totalUnits <= 1`) flip immediately so pacing stays snappy.
 * - Multi-syllable burst jumps straight to completion (`totalUnits >= 2 && prevConfirmed < totalUnits - 1`)
 *   or multi-line jumps (`advanceSteps > 1`) show the crisp flash so syllables visibly light up
 *   instead of vanishing in a single React render batch ("一闪而过").
 */
export function shouldUseInstantLineAdvance(
  totalUnits: number,
  prevConfirmed: number,
  advanceSteps = 1
): boolean {
  if (advanceSteps > 1) return false;
  if (totalUnits >= 2 && prevConfirmed < totalUnits - 1) return false;
  return true;
}

export class LiveChantingController {
  private callbacks: LiveChantingCallbacks;
  private micStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private highPassFilter: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;
  private pcmWorkletNode: AudioWorkletNode | null = null;
  private pcmScriptNode: ScriptProcessorNode | null = null;
  private workletBlobUrl: string | null = null;
  private videoRecorder: ChantingVideoCanvasRecorder | null = null;
  private videoActive = false;

  private pcmChunks: Int16Array[] = [];
  private sampleRate = 48000;
  private timeline: ChantingTimelineEvent[] = [];
  private pcmSampleCount = 0;
  private anchors: ChantingActivityAnchor[] = [];
  private visualTimeline = new ChantingVisualTimelineRecorder();
  private videoAspect: ChantingVideoAspect = '9:16';
  private lastProgressSource: ProgressSource = 'programmatic';

  private state: 'idle' | 'listening' | 'paused' | 'completed' = 'idle';
  private recognitionMode: ChantingRecognitionMode = 'programmatic';
  private activeEngine: ActiveRecognitionEngine = 'programmatic';
  private sensitivity: ChantingSensitivity = 'balanced';
  private notice: string | null = null;

  private currentTarget: ChantingLineTarget | null = null;
  private upcomingTargets: ChantingLineTarget[] = [];
  private currentProgress: ChantingLineProgressState = createInitialLineProgress();
  private recognizedSnippet = '';
  private lineAdvanceLocked = false;
  private lastEmittedFill = 0;
  private lastTelemetryWallMs = 0;

  private acousticState: AcousticDetectorState = createAcousticDetectorState();
  private analysisRafId: number | null = null;
  private analysisTimerId: number | null = null;
  private timeBuf: Float32Array = new Float32Array(1024);
  private freqBuf: Uint8Array = new Uint8Array(512);
  private prevNormSpectrum: Float32Array = new Float32Array(8);
  private waveformBars: number[] = new Array<number>(20).fill(0.06);
  private meterLevel = 0;

  private activeElapsedMs = 0;
  private lastResumeWallMs = 0;
  private completedLinesSet = new Set<string>();
  private totalLinesCount = 1;
  private dharaniTitle = '';
  private currentEntryId = '';
  private countedEntryIds = new Set<string>();
  private capturedVideo: RecordedChantingVideo | null = null;
  private captureStopped = false;

  private phoneticEngine: PhoneticChantingEngine | null = null;
  private programmaticEngine: ProgrammaticChantingEngine | null = null;
  private unsubMode: (() => void) | null = null;
  private unsubPhoneStatus: (() => void) | null = null;
  private pronunciationStandard: PronunciationStandard = 'auto';
  private practiceMode: ChantingPracticeMode = 'flow';
  private noiseDefense: ChantingNoiseDefenseMode = 'auto';
  private visibleSources: VisibleStyleSources = { iast: true, phonetic: true, classical: false };
  private voicedStallMs = 0;
  private lastProgressWallMs = 0;
  private replayCtx: AudioContext | null = null;
  private replaySource: AudioBufferSourceNode | null = null;

  constructor(callbacks: LiveChantingCallbacks) {
    this.callbacks = callbacks;
  }

  private get activeStreamEngine(): ProgrammaticChantingEngine | PhoneticChantingEngine | null {
    return this.programmaticEngine ?? this.phoneticEngine;
  }

  private clearPendingModelWait(): void {
    if (this.unsubPhoneStatus) {
      this.unsubPhoneStatus();
      this.unsubPhoneStatus = null;
    }
  }

  private emitImmediateTelemetry(): void {
    this.callbacks.onTelemetry({
      meterLevel: this.meterLevel,
      waveformBars: this.waveformBars,
      isVoiced: false,
      recognizedSnippet: this.recognizedSnippet,
      elapsedSec: this.getElapsedSec(),
      activeEngine: this.activeEngine,
      notice: this.notice,
    });
  }

  private stopRecognitionEngines(): void {
    if (this.programmaticEngine) {
      this.programmaticEngine.dispose();
      this.programmaticEngine = null;
    }
    if (this.phoneticEngine) {
      this.phoneticEngine.dispose();
      this.phoneticEngine = null;
    }
  }

  private buildEngineCallbacks(source: ProgressSource): PhoneticEngineCallbacks {
    return {
      onProgress: (p) => {
        if (this.state !== 'listening' || !this.currentTarget || this.lineAdvanceLocked) return;
        if (p.lineTag !== this.currentTarget.segmentKey) return;
        const total = this.currentTarget.units.length;
        if (total === 0) return;
        const nextProgress = advanceMonotonicChantingProgress(
          this.currentTarget,
          this.currentProgress,
          p,
          this.recognizedSnippet
        );
        const count = nextProgress.completedCount;
        const confirmedCount = nextProgress.confirmedCount ?? 0;
        const fill = nextProgress.activeSyllableFill;
        if (
          this.currentProgress.segmentKey === this.currentTarget.segmentKey &&
          count === this.currentProgress.completedCount &&
          confirmedCount === (this.currentProgress.confirmedCount ?? 0) &&
          Math.abs(fill - this.lastEmittedFill) < 0.02
        ) {
          return;
        }
        const prevCount =
          this.currentProgress.segmentKey === this.currentTarget.segmentKey
            ? this.currentProgress.completedCount
            : 0;
        const prevConfirmed =
          this.currentProgress.segmentKey === this.currentTarget.segmentKey
            ? (this.currentProgress.confirmedCount ?? 0)
            : 0;
        this.currentProgress = nextProgress;
        this.lastEmittedFill = fill;
        if (count > prevCount || confirmedCount > prevConfirmed) {
          this.voicedStallMs = 0;
          this.lastProgressWallMs = performance.now();
          this.notice = null;
          this.recordTimelinePoint(nextProgress, source);
        }
        this.callbacks.onProgressUpdate(nextProgress);
      },
      onLineCompleted: (e) => {
        if (this.state !== 'listening' || !this.currentTarget || this.lineAdvanceLocked) return;
        if (e.lineTag !== this.currentTarget.segmentKey) return;
        this.voicedStallMs = 0;
        this.lastProgressWallMs = performance.now();
        this.notice = null;
        const total = this.currentTarget.units.length;
        const prevConfirmed =
          this.currentProgress.segmentKey === this.currentTarget.segmentKey
            ? (this.currentProgress.confirmedCount ?? this.currentProgress.completedCount)
            : 0;
        const instantAdvance = shouldUseInstantLineAdvance(total, prevConfirmed, e.advanceSteps);
        this.completeCurrentLine(this.currentProgress, e.advanceSteps, instantAdvance);
      },
      onLineScored: (e) => {
        this.callbacks.onLineScored?.(e.lineTag, e.score);
      },
      onStyleDetected: (snap) => {
        this.callbacks.onStyleDetected?.(snap);
      },
      onDiagnostics: this.callbacks.onDiagnostics
        ? (diag) => this.callbacks.onDiagnostics?.(diag)
        : undefined,
      onError: (message) => {
        this.callbacks.onError(`端侧发音识别异常：${message}`);
      },
    };
  }

  private activateProgrammaticEngine(): boolean {
    if (this.upcomingTargets.length === 0) return false;
    this.stopRecognitionEngines();
    const engine = new ProgrammaticChantingEngine(this.buildEngineCallbacks('programmatic'), {
      standard: this.pronunciationStandard,
      practiceMode: this.practiceMode,
      noiseDefense: this.noiseDefense,
      visibleSources: this.visibleSources,
    });
    if (!engine.start(this.upcomingTargets, this.sampleRate)) {
      engine.dispose();
      return false;
    }
    this.programmaticEngine = engine;
    this.activeEngine = 'programmatic';
    this.lastProgressSource = 'programmatic';
    this.notice = null;
    return true;
  }

  private activatePhoneticEngine(): boolean {
    if (!PhoneticChantingEngine.isReady() || this.upcomingTargets.length === 0) return false;
    this.stopRecognitionEngines();
    const engine = new PhoneticChantingEngine(this.buildEngineCallbacks('phonetic'), {
      standard: this.pronunciationStandard,
      practiceMode: this.practiceMode,
      noiseDefense: this.noiseDefense,
      visibleSources: this.visibleSources,
    });
    if (!engine.start(this.upcomingTargets, this.sampleRate)) {
      engine.dispose();
      return false;
    }
    this.phoneticEngine = engine;
    this.activeEngine = 'phonetic';
    this.lastProgressSource = 'phonetic';
    this.notice = null;
    return true;
  }

  public async start(opts: {
    entryId?: string;
    target: ChantingLineTarget | null;
    upcomingTargets?: readonly ChantingLineTarget[];
    totalLinesCount: number;
    dharaniTitle: string;
    engine?: ChantingEnginePreference;
    recognitionMode?: ChantingRecognitionMode;
    sensitivity: ChantingSensitivity;
    pronunciationStandard?: PronunciationStandard;
    practiceMode?: ChantingPracticeMode;
    noiseDefense?: ChantingNoiseDefenseMode;
    visibleSources?: VisibleStyleSources;
    videoAspect: ChantingVideoAspect;
    initialVideoFrame: ChantingVideoFrameSnapshot;
  }): Promise<{ ok: boolean; activeEngine: ActiveRecognitionEngine; error?: string }> {
    this.dispose();

    this.recognitionMode =
      opts.recognitionMode ?? getActiveChantingRecognitionMode() ?? 'programmatic';
    this.sensitivity = opts.sensitivity;
    this.pronunciationStandard = opts.pronunciationStandard ?? 'auto';
    this.practiceMode = opts.practiceMode ?? 'flow';
    this.noiseDefense = opts.noiseDefense ?? 'auto';
    this.visibleSources = opts.visibleSources ?? { iast: true, phonetic: true, classical: false };
    this.voicedStallMs = 0;
    this.lastProgressWallMs = performance.now();

    if (this.recognitionMode === 'model') {
      ensureNeuralPhoneRecognizer();
      if (!PhoneticChantingEngine.isReady()) {
        const msg = formatModelNotReadyMessage(getNeuralPhoneRecognizerStatus());
        this.callbacks.onError(msg);
        return { ok: false, activeEngine: 'manual', error: msg };
      }
    }

    this.currentTarget = opts.target;
    this.upcomingTargets =
      opts.upcomingTargets && opts.upcomingTargets.length > 0
        ? opts.upcomingTargets.slice(0, 12)
        : opts.target
          ? [opts.target]
          : [];
    this.currentProgress = createInitialLineProgress(this.currentTarget?.segmentKey);
    this.totalLinesCount = Math.max(1, opts.totalLinesCount);
    this.dharaniTitle = opts.dharaniTitle;
    this.currentEntryId = opts.entryId || '';
    this.countedEntryIds = new Set(this.currentEntryId ? [this.currentEntryId] : []);
    this.capturedVideo = null;
    this.captureStopped = false;
    this.pcmChunks = [];
    this.timeline = [];
    this.pcmSampleCount = 0;
    this.anchors = [];
    this.visualTimeline = new ChantingVisualTimelineRecorder();
    this.videoAspect = opts.videoAspect;
    this.lastProgressSource = this.recognitionMode === 'model' ? 'phonetic' : 'programmatic';
    this.completedLinesSet = new Set<string>();
    this.activeElapsedMs = 0;
    this.recognizedSnippet = '';
    this.notice = null;
    this.lineAdvanceLocked = false;
    this.lastEmittedFill = 0;
    this.lastTelemetryWallMs = 0;
    this.meterLevel = 0;
    this.acousticState = createAcousticDetectorState();

    if (!isMicrophoneApiAvailable()) {
      const msg = '当前浏览器不支持麦克风录制（需 HTTPS 安全环境），可点击音节手动跟诵体验';
      this.callbacks.onError(msg);
      return { ok: false, activeEngine: 'manual', error: msg };
    }

    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
          sampleRate: 48000,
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

      let captureSource: AudioNode = source;
      if (typeof ctx.createBiquadFilter === 'function') {
        const hpf = ctx.createBiquadFilter();
        hpf.type = 'highpass';
        hpf.frequency.value = 65;
        hpf.Q.value = Math.SQRT1_2;
        source.connect(hpf);
        this.highPassFilter = hpf;
        captureSource = hpf;
      }

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;
      captureSource.connect(analyser);
      this.analyser = analyser;
      this.timeBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.prevNormSpectrum = new Float32Array(8);

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -22;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.12;
      const dest = ctx.createMediaStreamDestination();
      captureSource.connect(compressor);
      compressor.connect(dest);

      await this.attachPcmCapture(ctx, captureSource);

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

    const started =
      this.recognitionMode === 'model'
        ? this.activatePhoneticEngine()
        : this.activateProgrammaticEngine();
    if (!started) {
      this.dispose();
      const msg =
        this.recognitionMode === 'model'
          ? formatModelNotReadyMessage(getNeuralPhoneRecognizerStatus())
          : '程序识音引擎启动失败，请刷新后重试';
      this.callbacks.onError(msg);
      return { ok: false, activeEngine: 'manual', error: msg };
    }

    this.unsubMode = subscribeChantingRecognitionMode((mode) => {
      this.updateRecognitionMode(mode);
    });

    this.state = 'listening';
    const now = performance.now();
    this.lastResumeWallMs = now;
    this.startAnalysisLoop();
    return { ok: true, activeEngine: this.activeEngine };
  }

  private async attachPcmCapture(ctx: AudioContext, source: AudioNode): Promise<void> {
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
            const eng = this.activeStreamEngine;
            if (eng?.isActive && this.currentTarget && !this.lineAdvanceLocked) {
              eng.pushPcm(f32);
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
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (ev: AudioProcessingEvent) => {
        if (this.state !== 'listening') return;
        const input = ev.inputBuffer.getChannelData(0);
        if (input && input.length > 0) {
          this.pcmChunks.push(float32ToInt16Pcm(input));
          this.pcmSampleCount += input.length;
          const eng = this.activeStreamEngine;
          if (eng?.isActive && this.currentTarget && !this.lineAdvanceLocked) {
            eng.pushPcm(input);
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

  private completeCurrentLine(
    progress: ChantingLineProgressState,
    advanceSteps = 1,
    instantAdvance = true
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

    const entryKeyPrefix = this.currentEntryId ? `${this.currentEntryId}::` : '';
    for (let i = 0; i < safeSteps && i < this.upcomingTargets.length; i++) {
      this.completedLinesSet.add(`${entryKeyPrefix}${this.upcomingTargets[i].segmentKey}`);
    }
    this.completedLinesSet.add(`${entryKeyPrefix}${this.currentTarget.segmentKey}`);
    this.recordTimelinePoint(finalized, this.lastProgressSource);

    const nextTargetObj =
      this.upcomingTargets.length > safeSteps ? this.upcomingTargets[safeSteps] : null;
    const nextTargetLocation: ChantingTargetLocation | null = nextTargetObj
      ? {
          verseIdx: nextTargetObj.verseIdx,
          segmentIdx: nextTargetObj.segmentIdx,
          segmentKey: nextTargetObj.segmentKey,
        }
      : null;

    this.callbacks.onLineCompleted(
      finalized,
      '',
      safeSteps,
      instantAdvance,
      nextTargetLocation
    );

    if (nextTargetObj) {
      const nextQueue = this.upcomingTargets.slice(safeSteps);
      this.upcomingTargets = nextQueue;
      this.currentTarget = nextTargetObj;
      this.lineAdvanceLocked = false;
      this.recognizedSnippet = '';
      this.currentProgress = createInitialLineProgress(this.currentTarget?.segmentKey);
      this.lastEmittedFill = 0;
      resetAcousticLineTracking(this.acousticState);
      if (instantAdvance) {
        // Synchronously reset stage highlight in the same React 18 batch as focusVerseIdx/focusSegmentIdx
        // so the newly entered line never flashes the previous line's completedCount!
        this.callbacks.onProgressUpdate(this.currentProgress);
      }
    } else {
      this.lineAdvanceLocked = true;
      this.currentProgress = finalized;
      this.lastEmittedFill = 1;
    }
  }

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

    const isLine = progress.lineCompleted;
    const kind =
      source === 'manual'
        ? 'manual-syllable'
        : isLine
          ? 'phonetic-line'
          : 'phonetic-syllable';
    this.anchors.push({
      timeMs: audioMs,
      kind,
      confidence: 'verified',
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
    if (nowMs - this.lastTelemetryWallMs < 75) return;
    this.lastTelemetryWallMs = nowMs;

    this.analyser.getFloatTimeDomainData(this.timeBuf);
    this.analyser.getByteFrequencyData(this.freqBuf);

    const frame = extractAcousticFrameFromAnalyser(
      this.timeBuf,
      this.freqBuf,
      this.sampleRate,
      nowMs,
      this.prevNormSpectrum
    );

    const acousticStep = stepAcousticSyllableDetector(this.acousticState, frame, {
      sensitivity: this.sensitivity,
      currentWeight: 'laghu',
      syllableComplexity: 1,
    });

    const elapsedSec = this.getElapsedSec();
    const nextBar = Math.max(0.06, Math.min(1, acousticStep.meterLevel));
    this.meterLevel = acousticStep.meterLevel;
    this.waveformBars = [...this.waveformBars.slice(1), nextBar];

    if (acousticStep.isVoiced && !this.lineAdvanceLocked && nowMs - this.lastProgressWallMs >= 1200) {
      this.voicedStallMs = Math.min(8000, this.voicedStallMs + 80);
      if (this.voicedStallMs >= 2400 && !this.notice) {
        this.notice =
          this.noiseDefense === 'auto'
            ? '检测到声音但进度未推进，可点选音节定位或切换「纯净独诵」'
            : '检测到声音但进度未推进，可轻点当前音节手动对齐';
      }
    } else if (!acousticStep.isVoiced) {
      this.voicedStallMs = Math.max(0, this.voicedStallMs - 160);
      if (this.voicedStallMs === 0 && this.notice?.startsWith('检测到声音')) {
        this.notice = null;
      }
    }

    this.videoRecorder?.updateTelemetry(
      this.waveformBars,
      this.meterLevel,
      elapsedSec,
      this.recognizedSnippet
    );
    this.callbacks.onTelemetry({
      meterLevel: this.meterLevel,
      waveformBars: this.waveformBars,
      isVoiced: acousticStep.isVoiced,
      recognizedSnippet: this.recognizedSnippet,
      elapsedSec,
      activeEngine: this.activeEngine,
      notice: this.notice,
    });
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
      this.analysisTimerId = window.setInterval(() => {
        if (this.state === 'listening' && performance.now() - this.lastTelemetryWallMs >= 90) {
          this.runAnalysisTick();
        }
      }, 90);
    } else {
      this.analysisTimerId = window.setInterval(() => this.runAnalysisTick(), 75);
    }
  }

  public getElapsedSec(): number {
    if (this.state === 'listening') {
      return (this.activeElapsedMs + (performance.now() - this.lastResumeWallMs)) / 1000;
    }
    return this.activeElapsedMs / 1000;
  }

  public getCurrentTargetKey(): string | null {
    return this.currentTarget?.segmentKey ?? null;
  }

  public setActiveLine(
    target: ChantingLineTarget | null,
    _carryoverTranscript = '',
    upcomingTargets: readonly ChantingLineTarget[] = [],
    forceRestart = false
  ): void {
    const queue =
      upcomingTargets.length > 0 ? upcomingTargets.slice(0, 12) : target ? [target] : [];

    if (
      !forceRestart &&
      target &&
      this.currentTarget &&
      this.currentTarget.segmentKey === target.segmentKey &&
      !this.lineAdvanceLocked
    ) {
      this.upcomingTargets = queue;
      this.activeStreamEngine?.setQueue(queue, false);
      if (this.currentTarget?.segmentKey === target.segmentKey) {
        this.callbacks.onProgressUpdate(this.currentProgress);
      }
      return;
    }

    this.currentTarget = target;
    this.upcomingTargets = queue;
    this.currentProgress = createInitialLineProgress(this.currentTarget?.segmentKey);
    this.lineAdvanceLocked = false;
    this.lastEmittedFill = 0;
    this.recognizedSnippet = '';
    this.voicedStallMs = 0;
    this.lastProgressWallMs = performance.now();
    this.notice = null;
    resetAcousticLineTracking(this.acousticState);

    this.activeStreamEngine?.setQueue(queue, true);
    if (this.currentTarget?.segmentKey === (target?.segmentKey ?? null)) {
      this.callbacks.onProgressUpdate(this.currentProgress);
    }
  }

  public syncToSyllableCount(completedCount: number): void {
    if (!this.currentTarget) return;
    const nextProgress = buildProgressFromCount(this.currentTarget, completedCount, {
      confirmedCount: completedCount,
      matchedSnippet: this.recognizedSnippet,
      activeSyllableFill: 1,
    });
    this.currentProgress = nextProgress;
    this.lastEmittedFill = 1;
    this.voicedStallMs = 0;
    this.lastProgressWallMs = performance.now();
    this.notice = null;
    this.recordTimelinePoint(nextProgress, 'manual');
    this.callbacks.onProgressUpdate(nextProgress);

    const eng = this.activeStreamEngine;
    if (nextProgress.lineCompleted && !this.lineAdvanceLocked) {
      this.completeCurrentLine(nextProgress, 1, false);
      if (eng?.isActive) {
        eng.setQueue(this.upcomingTargets, true);
      }
    } else if (eng?.isActive) {
      eng.syncToSyllable(nextProgress.completedCount);
    }
  }

  public updateSensitivity(sensitivity: ChantingSensitivity): void {
    this.sensitivity = sensitivity;
  }

  public updatePronunciationStandard(standard: PronunciationStandard): void {
    this.pronunciationStandard = standard;
    this.activeStreamEngine?.setStandard(standard);
  }

  public updatePracticeMode(mode: ChantingPracticeMode): void {
    this.practiceMode = mode;
    this.activeStreamEngine?.setPracticeMode(mode);
  }

  public updateNoiseDefense(mode: ChantingNoiseDefenseMode): void {
    this.noiseDefense = mode;
    this.activeStreamEngine?.setNoiseDefense(mode);
  }

  public updateVisibleSources(sources: VisibleStyleSources): void {
    this.visibleSources = { ...sources };
    this.activeStreamEngine?.setVisibleSources(sources);
  }

  public updateRecognitionMode(mode: ChantingRecognitionMode): void {
    this.recognitionMode = mode;
    if (mode === 'model') {
      ensureNeuralPhoneRecognizer();
    } else {
      this.clearPendingModelWait();
    }
    if (this.state === 'idle' || this.state === 'completed' || this.upcomingTargets.length === 0) return;

    const alreadyOnTargetEngine =
      (mode === 'model' && this.phoneticEngine !== null) ||
      (mode === 'programmatic' && this.programmaticEngine !== null);
    if (alreadyOnTargetEngine) return;

    const prevDone = this.currentProgress.confirmedCount ?? this.currentProgress.completedCount;
    if (mode === 'programmatic') {
      if (this.activateProgrammaticEngine()) {
        if (prevDone > 0) this.programmaticEngine?.syncToSyllable(prevDone);
        this.emitImmediateTelemetry();
      }
      return;
    }

    if (PhoneticChantingEngine.isReady()) {
      this.clearPendingModelWait();
      if (this.activatePhoneticEngine()) {
        if (prevDone > 0) this.phoneticEngine?.syncToSyllable(prevDone);
        this.emitImmediateTelemetry();
      }
      return;
    }

    // Ensure the neural worker is actively downloading/compiling, keep programmatic tracking
    // active seamlessly in the meantime, and automatically hot-swap the instant it reports 'ready'.
    ensureNeuralPhoneRecognizer();
    if (!this.programmaticEngine) {
      this.activateProgrammaticEngine();
      if (prevDone > 0) this.activeStreamEngine?.syncToSyllable(prevDone);
    }
    this.notice = '模型加载中，就绪后自动切换为模型识别…';
    this.emitImmediateTelemetry();

    if (!this.unsubPhoneStatus) {
      this.unsubPhoneStatus = subscribePhoneRecognizerStatus(() => {
        if (this.recognitionMode !== 'model' || this.state === 'idle' || this.state === 'completed') {
          this.clearPendingModelWait();
          return;
        }
        const neuralSt = getNeuralPhoneRecognizerStatus();
        if (neuralSt.state === 'ready' && PhoneticChantingEngine.isReady()) {
          this.clearPendingModelWait();
          if (this.upcomingTargets.length > 0 && !this.phoneticEngine) {
            const liveDone = this.currentProgress.confirmedCount ?? this.currentProgress.completedCount;
            if (this.activatePhoneticEngine()) {
              if (liveDone > 0) this.activeStreamEngine?.syncToSyllable(liveDone);
              this.emitImmediateTelemetry();
            }
          }
        } else if (neuralSt.state === 'error') {
          this.clearPendingModelWait();
          this.notice = '模型加载失败，继续使用程序精准识音';
          this.emitImmediateTelemetry();
        }
      });
    }
  }

  public updateEnginePreference(_engine: ChantingEnginePreference): void {
    // Unified recognition architecture (mode controlled via updateRecognitionMode).
  }

  public async playRecordedSlice(startMs: number, endMs: number): Promise<boolean> {
    if (this.pcmChunks.length === 0 || this.pcmSampleCount <= 0) return false;
    const sr = Math.max(8000, this.sampleRate || 48000);
    const padBefore = Math.round(0.16 * sr);
    const padAfter = Math.round(0.18 * sr);
    const s0 = Math.max(0, Math.floor((startMs / 1000) * sr) - padBefore);
    const s1 = Math.min(this.pcmSampleCount, Math.ceil((Math.max(endMs, startMs + 120) / 1000) * sr) + padAfter);
    const len = s1 - s0;
    if (len < Math.round(0.05 * sr)) return false;

    const slice = new Float32Array(len);
    let cursor = 0;
    let outIdx = 0;
    for (let i = 0; i < this.pcmChunks.length && outIdx < len; i++) {
      const c = this.pcmChunks[i];
      const cEnd = cursor + c.length;
      if (cEnd > s0 && cursor < s1) {
        const from = Math.max(0, s0 - cursor);
        const to = Math.min(c.length, s1 - cursor);
        for (let j = from; j < to && outIdx < len; j++) {
          slice[outIdx++] = c[j] / 32768;
        }
      }
      cursor = cEnd;
    }

    const fade = Math.min(Math.floor(len / 4), Math.round(0.015 * sr));
    for (let i = 0; i < fade; i++) {
      const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / Math.max(1, fade));
      slice[i] *= g;
      slice[len - 1 - i] *= g;
    }

    try {
      this.stopRecordedReplay();
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxCtor) return false;
      const ctx = this.audioCtx && this.audioCtx.state !== 'closed'
        ? this.audioCtx
        : (this.replayCtx && this.replayCtx.state !== 'closed'
            ? this.replayCtx
            : (this.replayCtx = new AudioCtxCtor({ sampleRate: sr })));
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const buffer = ctx.createBuffer(1, len, sr);
      buffer.copyToChannel(slice, 0);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.onended = () => {
        if (this.replaySource === src) this.replaySource = null;
      };
      this.replaySource = src;
      src.start();
      return true;
    } catch {
      return false;
    }
  }

  public stopRecordedReplay(): void {
    if (this.replaySource) {
      try {
        this.replaySource.stop();
        this.replaySource.disconnect();
      } catch {
        // ignore
      }
      this.replaySource = null;
    }
  }

  public hasRecordedPcm(): boolean {
    return this.pcmSampleCount > 0;
  }

  public hasCapturedRecording(): boolean {
    return (
      this.pcmSampleCount > 0 ||
      this.capturedVideo !== null ||
      this.activeElapsedMs > 0 ||
      this.state === 'listening' ||
      this.state === 'paused' ||
      this.state === 'completed'
    );
  }

  /**
   * Temporarily locks line tracking during an automatic switch to the next collection episode
   * while keeping microphone capture, PCM buffers, and video recording alive without interruption.
   */
  public prepareEntryTransition(): void {
    if (this.state !== 'listening' && this.state !== 'paused') return;
    this.lineAdvanceLocked = true;
    this.currentTarget = null;
    this.upcomingTargets = [];
    this.recognizedSnippet = '';
    this.notice = null;
    this.activeStreamEngine?.markAudioBoundary();
  }

  /**
   * Seamlessly binds the next collection episode into the currently active chanting session
   * without dropping microphone permissions or splitting the recording.
   */
  public transitionToNextEntry(opts: {
    entryId: string;
    dharaniTitle: string;
    collectionTitle?: string;
    totalLinesCount: number;
    target: ChantingLineTarget | null;
    upcomingTargets: readonly ChantingLineTarget[];
    videoFrame: ChantingVideoFrameSnapshot;
  }): void {
    if (this.state !== 'listening' && this.state !== 'paused') return;
    this.currentEntryId = opts.entryId;
    if (opts.entryId && !this.countedEntryIds.has(opts.entryId)) {
      this.countedEntryIds.add(opts.entryId);
      this.totalLinesCount += Math.max(1, opts.totalLinesCount);
    }
    this.dharaniTitle = opts.collectionTitle || opts.dharaniTitle;
    this.setActiveLine(opts.target, '', opts.upcomingTargets, true);
    this.updateVideoFrame(opts.videoFrame);
  }

  public updateVideoFrame(snapshot: ChantingVideoFrameSnapshot): void {
    const fullSnapshot: ChantingVideoFrameSnapshot = {
      ...snapshot,
      meterLevel: this.meterLevel,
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
    this.stopAnalysisLoop();
    this.activeStreamEngine?.markAudioBoundary();
    this.videoRecorder?.pause();
  }

  public resume(): void {
    if (this.state !== 'paused') return;
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }
    this.state = 'listening';
    if (this.recognitionMode === 'model' && !this.phoneticEngine && PhoneticChantingEngine.isReady()) {
      this.updateRecognitionMode('model');
    } else if (this.recognitionMode === 'programmatic' && !this.programmaticEngine) {
      this.updateRecognitionMode('programmatic');
    }
    this.lastResumeWallMs = performance.now();
    this.lastProgressWallMs = this.lastResumeWallMs;
    this.voicedStallMs = 0;
    this.videoRecorder?.resume();
    this.startAnalysisLoop();
  }

  /**
   * Stops live microphone & recognition capture when chanting finishes naturally, releasing
   * audio hardware immediately while keeping raw PCM/video buffers ready ONLY if the user
   * later manually triggers export (zero automatic trimming, WAV/MP3 encoding, or video export).
   */
  public async completeCapture(): Promise<void> {
    if (this.captureStopped) return;
    if (this.state === 'listening') {
      this.activeElapsedMs += performance.now() - this.lastResumeWallMs;
    }
    this.state = 'completed';
    this.captureStopped = true;
    const durationSec = Math.max(0.2, this.activeElapsedMs / 1000);

    this.stopAnalysisLoop();
    this.stopRecordedReplay();

    const eng = this.activeStreamEngine;
    if (eng?.isActive) {
      try {
        await eng.finish();
      } catch {
        // ignore flush errors
      }
    }
    this.stopRecognitionEngines();

    this.capturedVideo = this.videoRecorder ? await this.videoRecorder.stop(durationSec) : null;
    this.videoRecorder = null;

    this.releaseAudioHardware();
    this.meterLevel = 0;
    this.notice = null;
    this.emitImmediateTelemetry();
  }

  public async finishAndFinalize(): Promise<CompletedChantingRecording> {
    if (!this.captureStopped) {
      await this.completeCapture();
    }
    this.state = 'idle';
    const durationSec = Math.max(0.2, this.activeElapsedMs / 1000);

    const video = this.capturedVideo;
    this.capturedVideo = null;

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

    return result;
  }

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
    this.stopRecordedReplay();
    this.clearPendingModelWait();
    if (this.unsubMode) {
      this.unsubMode();
      this.unsubMode = null;
    }
    if (this.replayCtx) {
      const rCtx = this.replayCtx;
      this.replayCtx = null;
      void rCtx.close().catch(() => {});
    }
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
    if (this.highPassFilter) {
      try {
        this.highPassFilter.disconnect();
      } catch {
        // ignore
      }
      this.highPassFilter = null;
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
    this.captureStopped = false;
    this.clearPendingModelWait();
    if (this.unsubMode) {
      this.unsubMode();
      this.unsubMode = null;
    }
    this.stopRecognitionEngines();
    this.stopAnalysisLoop();
    if (this.videoRecorder) {
      this.videoRecorder.dispose();
      this.videoRecorder = null;
    }
    if (this.capturedVideo?.url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(this.capturedVideo.url);
      } catch {
        // ignore
      }
    }
    this.capturedVideo = null;
    this.releaseAudioHardware();
    this.pcmChunks = [];
    this.pcmSampleCount = 0;
    this.anchors = [];
    this.currentEntryId = '';
    this.countedEntryIds.clear();
  }
}
