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

export type ActiveRecognitionEngine = 'hybrid' | 'asr' | 'acoustic' | 'manual';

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
}

export interface LiveChantingCallbacks {
  onProgressUpdate: (progress: ChantingLineProgressState) => void;
  onLineCompleted: (
    progress: ChantingLineProgressState,
    carryoverTranscript: string,
    advanceSteps: number,
    instantAdvance: boolean
  ) => void;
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

  private state: 'idle' | 'listening' | 'paused' = 'idle';
  private enginePref: ChantingEnginePreference = 'auto';
  private activeEngine: ActiveRecognitionEngine = 'hybrid';
  private sensitivity: ChantingSensitivity = 'balanced';
  private notice: string | null = null;

  private currentTarget: ChantingLineTarget | null = null;
  private upcomingTargets: ChantingLineTarget[] = [];
  private currentProgress: ChantingLineProgressState = createInitialLineProgress();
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
  private prevNormSpectrum: Float32Array = new Float32Array(512);
  private waveformBars: number[] = new Array<number>(20).fill(0.06);

  private activeElapsedMs = 0;
  private lastResumeWallMs = 0;
  private completedLinesSet = new Set<string>();
  private totalLinesCount = 1;
  private dharaniTitle = '';
  private asrRestartTimer: number | null = null;
  private asrConsecutiveErrors = 0;

  constructor(callbacks: LiveChantingCallbacks) {
    this.callbacks = callbacks;
  }

  private usesSpeechRecognition(): boolean {
    return this.activeEngine === 'hybrid' || this.activeEngine === 'asr';
  }

  private usesAcousticDriving(): boolean {
    return this.activeEngine === 'hybrid' || this.activeEngine === 'acoustic';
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
    // Default 'auto' & 'asr-sa': K-song Hybrid Fusion (Zero-latency 60fps Acoustic Flow + Cloud ASR Anchor!)
    return { engine: 'hybrid', notice: null };
  }

  public async start(opts: {
    target: ChantingLineTarget | null;
    upcomingTargets?: readonly ChantingLineTarget[];
    totalLinesCount: number;
    dharaniTitle: string;
    engine: ChantingEnginePreference;
    sensitivity: ChantingSensitivity;
    videoAspect: ChantingVideoAspect;
    initialVideoFrame: ChantingVideoFrameSnapshot;
  }): Promise<{ ok: boolean; activeEngine: ActiveRecognitionEngine; error?: string }> {
    this.dispose();

    this.enginePref = opts.engine;
    this.sensitivity = opts.sensitivity;
    this.currentTarget = opts.target;
    this.upcomingTargets =
      opts.upcomingTargets && opts.upcomingTargets.length > 0
        ? opts.upcomingTargets.slice(0, 6)
        : opts.target
          ? [opts.target]
          : [];
    this.currentProgress = createInitialLineProgress();
    this.totalLinesCount = Math.max(1, opts.totalLinesCount);
    this.dharaniTitle = opts.dharaniTitle;
    this.pcmChunks = [];
    this.timeline = [];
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

      // 1. Ultra-low-latency 1024-pt Analyser (~21ms window @ 48kHz, smoothing 0.12) for 60fps spectral flux!
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.12;
      source.connect(analyser);
      this.analyser = analyser;
      this.timeBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      this.prevNormSpectrum = new Float32Array(analyser.frequencyBinCount);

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

    // 5. Start Hybrid (60fps K-song Acoustic Flow + Web Speech Anchor) / ASR / Pure Acoustic
    const resolved = this.resolveEngineFromPreference(this.enginePref);
    this.activeEngine = resolved.engine;
    this.notice = resolved.notice;
    if (this.usesSpeechRecognition()) {
      this.startSpeechRecognition();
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
              if (this.lineConsumedInResult < alt.transcript.length) {
                buf += alt.transcript.slice(this.lineConsumedInResult);
              }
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
          this.recognizedSnippet = primaryTail.slice(-22);
          this.processSpokenCandidates(candidates, allFinal);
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
   * Zero-deadtime synchronous line completion & pre-rotation:
   * Immediately rotates internal tracking onto `upcomingTargets[advanceSteps]` at 0ms latency
   * while notifying React to advance the visual stage, so rapid 8–11 syl/s chanting NEVER drops
   * syllables during a UI transition window!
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

    // Mark all skipped/completed lines in this step as completed
    for (let i = 0; i < safeSteps && i < this.upcomingTargets.length; i++) {
      this.completedLinesSet.add(this.upcomingTargets[i].segmentKey);
    }
    this.completedLinesSet.add(this.currentTarget.segmentKey);
    this.recordTimelinePoint(finalized);

    if (anchorToLatestResult) {
      this.lineResultFloorIdx = this.latestResultIndexSeen;
      this.lineConsumedInResult = Math.max(0, this.latestResultLengthSeen - carryover.length);
    }

    const instantAdvance =
      safeSteps > 1 ||
      Boolean(carryover) ||
      overflowFirstSyllable ||
      this.acousticState.tempoMsPerLaghu < 175 ||
      this.acousticState.inSyllable;

    // Notify React stage to shift focusVerseIdx / focusSegmentIdx immediately
    this.callbacks.onLineCompleted(finalized, carryover, safeSteps, instantAdvance);

    // Pre-rotate internal controller SYNCHRONOUSLY onto the next upcoming line (0ms deadtime!)
    if (this.upcomingTargets.length > safeSteps) {
      const nextQueue = this.upcomingTargets.slice(safeSteps);
      const nextTarget = nextQueue[0];
      this.upcomingTargets = nextQueue;
      this.currentTarget = nextTarget;
      this.lineAdvanceLocked = false;
      this.lineStartWallMs = performance.now();
      this.recognizedSnippet = carryover ? carryover.slice(-22) : '';
      resetAcousticLineTracking(this.acousticState);

      if (overflowFirstSyllable && nextTarget.units.length > 0) {
        // Carry the continuous syllable onset right onto syllable #1 of the new line (zero dropped beat!)
        this.currentProgress = {
          ...buildProgressFromCount(nextTarget, 1, {
            activeSyllableFill: 0.25,
            matchedSnippet: this.recognizedSnippet,
          }),
          lineCompleted: false,
        };
        this.lastEmittedFill = 0.25;
        this.acousticState.hadAnyVoiceSinceReset = true;
        this.acousticState.syllableEmittedForBurst = true;
        this.acousticState.inSyllable = true;
      } else {
        this.currentProgress = createInitialLineProgress();
        this.lastEmittedFill = 0;
      }

      if (carryover && this.state === 'listening') {
        this.processSpokenCandidates([carryover], false);
      }
    } else {
      // Very last line of the entire mantra -> lock cleanly while Export Modal finalizes!
      this.lineAdvanceLocked = true;
      this.currentProgress = finalized;
      this.lastEmittedFill = 1;
    }
  }

  private processSpokenCandidates(candidates: readonly string[], isFinalOrPause: boolean): void {
    if (!this.currentTarget || this.lineAdvanceLocked) return;

    const prevCount = this.currentProgress.completedCount;
    const nextProgress = alignTranscriptToChantingLine(
      this.currentTarget,
      candidates,
      this.currentProgress,
      {
        sensitivity: this.sensitivity,
        isFinalOrPause,
      }
    );

    const nowMs = performance.now();
    if (
      nextProgress.completedCount > prevCount ||
      (nextProgress.lineCompleted && !this.currentProgress.lineCompleted)
    ) {
      // Calibrate user's real chanting speed aggressively from ASR timing
      if (nextProgress.completedCount > prevCount) {
        const lineElapsed = nowMs - this.lineStartWallMs;
        if (lineElapsed >= 160 && nextProgress.completedCount >= 2) {
          calibrateAcousticTempo(this.acousticState, lineElapsed / nextProgress.completedCount);
        }
        syncAcousticAfterExternalAdvance(this.acousticState, nowMs);
      }

      this.currentProgress = nextProgress;
      this.lastEmittedFill = nextProgress.activeSyllableFill;
      this.recordTimelinePoint(nextProgress);
      this.callbacks.onProgressUpdate(nextProgress);

      if (nextProgress.lineCompleted) {
        const primary = candidates[0] || '';
        const carryover =
          nextProgress.consumedChars > 0 && nextProgress.consumedChars < primary.length
            ? primary.slice(nextProgress.consumedChars).trim()
            : '';
        this.completeCurrentLine(nextProgress, carryover, true, 1, false);
        return;
      }
    }

    // 5-Line Sliding Window Rapid Catch-Up:
    // When fast chanters outrun cloud ASR latency across 1–4 lines in one breath, snap straight
    // to the exact future line + syllable where the user's voice actually is right now!
    if (
      this.upcomingTargets.length >= 2 &&
      !this.lineAdvanceLocked &&
      (this.currentProgress.completedCount >=
        Math.max(1, Math.floor(this.currentTarget.units.length * 0.35)) ||
        this.acousticState.totalVoicedMsOnLine >= 240)
    ) {
      const multiHit = findMultiLineLookaheadMatch(
        this.upcomingTargets,
        candidates,
        this.sensitivity
      );
      if (multiHit.matched && multiHit.lineOffset >= 1) {
        // User chanted rapidly through `multiHit.lineOffset` lines -> calibrate tempo faster immediately!
        let skippedSyls = multiHit.matchedCount;
        for (let i = 0; i < multiHit.lineOffset && i < this.upcomingTargets.length; i++) {
          skippedSyls += this.upcomingTargets[i].units.length;
        }
        const elapsed = Math.max(180, nowMs - this.lineStartWallMs);
        if (skippedSyls >= 3) {
          calibrateAcousticTempo(this.acousticState, elapsed / skippedSyls);
        }
        this.completeCurrentLine(
          this.currentProgress,
          multiHit.carryoverTranscript,
          true,
          multiHit.lineOffset,
          false
        );
      }
    }
  }

  private recordTimelinePoint(progress: ChantingLineProgressState): void {
    if (!this.currentTarget) return;
    this.timeline.push({
      timestampMs: Math.round(this.getElapsedSec() * 1000),
      verseIdx: this.currentTarget.verseIdx,
      segmentIdx: this.currentTarget.segmentIdx,
      completedCount: progress.completedCount,
      totalUnits: this.currentTarget.units.length,
      lineCompleted: progress.lineCompleted,
    });
  }

  private stopAnalysisLoop(): void {
    if (this.analysisRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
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

    if (target && !this.lineAdvanceLocked && totalUnits > 0) {
      const curCount = this.currentProgress.completedCount;

      // 60fps Real-Time Acoustic Driving (active in BOTH 'hybrid' default mode AND 'acoustic' mode!)
      if (this.usesAcousticDriving()) {
        if (acousticStep.syllableDetected) {
          if (curCount < totalUnits) {
            const nextCount = curCount + 1;
            const initialFill = nextCount === totalUnits ? 0.26 : 0.30;
            const nextProgress: ChantingLineProgressState = {
              ...buildProgressFromCount(target, nextCount, {
                activeSyllableFill: initialFill,
                matchedSnippet: this.recognizedSnippet,
              }),
              lineCompleted: false,
            };
            this.currentProgress = nextProgress;
            this.lastEmittedFill = initialFill;
            this.recordTimelinePoint(nextProgress);
            this.callbacks.onProgressUpdate(nextProgress);
          } else {
            // Already on the final syllable & fresh syllable onset/flux arrived -> user is chanting
            // non-stop into the next line! Complete at 0ms and carry this beat directly to syllable #1!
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

          // On the FINAL syllable (`curCount === totalUnits`): adaptive snappy completion!
          if (curCount >= totalUnits) {
            const isFast = acousticStep.tempoMsPerLaghu < 160;
            const tailFillCutoff = isFast ? 0.84 : 0.90;
            const tailReleaseMs = isFast ? 125 : 175;
            const finishedTailFill = acousticStep.activeSyllableFill >= tailFillCutoff;
            const releasedAfterFinal =
              !acousticStep.isVoiced &&
              this.acousticState.hadAnyVoiceSinceReset &&
              nowMs - this.acousticState.lastVoicedMs >= tailReleaseMs;
            if (finishedTailFill || releasedAfterFinal) {
              this.completeCurrentLine(this.currentProgress, '', true, 1, false);
            }
          }
        }
      }

      // Phrase-pause completion check
      if (acousticStep.phrasePauseDetected && !this.lineAdvanceLocked) {
        if (this.usesSpeechRecognition() && this.recognizedSnippet) {
          this.processSpokenCandidates([this.recognizedSnippet], true);
        }
        if (
          !this.lineAdvanceLocked &&
          this.usesAcousticDriving() &&
          this.currentProgress.completedCount >= Math.max(1, totalUnits - 1) &&
          acousticStep.totalVoicedMsOnLine >=
            Math.max(160, (totalUnits - 1) * Math.min(130, acousticStep.tempoMsPerLaghu * 0.7))
        ) {
          this.completeCurrentLine(this.currentProgress, '', true, 1, false);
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
   * Transitions tracking onto a new line/segment (or refreshes the 5-line lookahead window if
   * the controller already pre-rotated synchronously to `target` with 0ms deadtime!).
   */
  public setActiveLine(
    target: ChantingLineTarget | null,
    carryoverTranscript = '',
    upcomingTargets: readonly ChantingLineTarget[] = []
  ): void {
    const queue =
      upcomingTargets.length > 0 ? upcomingTargets.slice(0, 6) : target ? [target] : [];

    // Zero-deadtime fast path: controller ALREADY pre-rotated to this exact line!
    // Preserve any rapid syllables already captured during React's render frame!
    if (
      target &&
      this.currentTarget &&
      this.currentTarget.segmentKey === target.segmentKey &&
      !this.lineAdvanceLocked
    ) {
      this.upcomingTargets = queue;
      this.callbacks.onProgressUpdate(this.currentProgress);
      return;
    }

    this.currentTarget = target;
    this.upcomingTargets = queue;
    this.currentProgress = createInitialLineProgress();
    this.lineAdvanceLocked = false;
    this.lineStartWallMs = performance.now();
    this.lastEmittedFill = 0;
    resetAcousticLineTracking(this.acousticState);

    this.recognizedSnippet = carryoverTranscript ? carryoverTranscript.slice(-22) : '';
    if (!carryoverTranscript) {
      this.lineResultFloorIdx = this.latestResultIndexSeen;
      this.lineConsumedInResult = this.latestResultLengthSeen;
    }
    this.callbacks.onProgressUpdate(this.currentProgress);

    if (carryoverTranscript && this.state === 'listening' && target) {
      this.processSpokenCandidates([carryoverTranscript], false);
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
    this.lastEmittedFill = 1;
    this.recordTimelinePoint(nextProgress);
    this.callbacks.onProgressUpdate(nextProgress);

    if (nextProgress.lineCompleted && !this.lineAdvanceLocked) {
      this.completeCurrentLine(nextProgress, '', true, 1, false);
    }
  }

  public updateSensitivity(sensitivity: ChantingSensitivity): void {
    this.sensitivity = sensitivity;
  }

  public updateEnginePreference(engine: ChantingEnginePreference): void {
    if (this.enginePref === engine) return;
    this.enginePref = engine;
    if (this.state !== 'listening') return;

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
    this.videoRecorder?.updateSnapshot({
      ...snapshot,
      waveformBars: this.waveformBars,
      elapsedSec: this.getElapsedSec(),
      recognizedSnippet: this.recognizedSnippet,
      activeSyllableFill: this.currentProgress.activeSyllableFill,
    });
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
    };

    this.releaseAudioHardware();
    return result;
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
    this.stopAnalysisLoop();
    if (this.videoRecorder) {
      this.videoRecorder.dispose();
      this.videoRecorder = null;
    }
    this.releaseAudioHardware();
    this.pcmChunks = [];
  }
}
