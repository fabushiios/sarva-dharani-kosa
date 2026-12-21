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
  type ChantingEnginePreference,
  type ChantingLineProgressState,
  type ChantingLineTarget,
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

export type ActiveRecognitionEngine = 'asr' | 'acoustic' | 'manual';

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
  onLineCompleted: (progress: ChantingLineProgressState, carryoverTranscript: string) => void;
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
  private activeEngine: ActiveRecognitionEngine = 'asr';
  private sensitivity: ChantingSensitivity = 'balanced';
  private notice: string | null = null;

  private currentTarget: ChantingLineTarget | null = null;
  private currentProgress: ChantingLineProgressState = createInitialLineProgress();
  private lineResultFloorIdx = 0;
  private lineConsumedInResult = 0;
  private latestResultIndexSeen = 0;
  private latestResultLengthSeen = 0;
  private recognizedSnippet = '';
  private lineAdvanceLocked = false;

  private acousticState: AcousticDetectorState = createAcousticDetectorState();
  private analysisTimerId: number | null = null;
  private timeBuf: Float32Array = new Float32Array(2048);
  private freqBuf: Uint8Array = new Uint8Array(1024);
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

  public async start(opts: {
    target: ChantingLineTarget | null;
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

      // 1. Live Analyser for waveform visualization & acoustic syllable tracking
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.35;
      source.connect(analyser);
      this.analyser = analyser;
      this.timeBuf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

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
    this.lastResumeWallMs = performance.now();

    // 5. Start Primary Speech Recognition OR Acoustic Syllable Engine
    const wantsAcousticOnly = this.enginePref === 'acoustic';
    const hasSpeechApi = isBrowserSpeechRecognitionAvailable();

    if (!wantsAcousticOnly && hasSpeechApi) {
      this.activeEngine = 'asr';
      this.startSpeechRecognition();
    } else {
      this.activeEngine = 'acoustic';
      if (!wantsAcousticOnly && !hasSpeechApi) {
        this.notice = '当前浏览器不支持云端语音转写，已启用本地声学音节追踪（支持全咒录音与导出）';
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

        // Gather all alternatives from `lineResultFloorIdx .. resLen - 1` so multi-segment ASR utterances stay continuous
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
              buf += alt.transcript.slice(this.lineConsumedInResult);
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
          this.recognizedSnippet = primaryTail.slice(-28);
          this.processSpokenCandidates(candidates, allFinal);
        }
      };

      rec.onerror = (ev: SpeechRecognitionErrorEventLike) => {
        const code = ev?.error || '';
        if (code === 'no-speech' || code === 'aborted') {
          return;
        }
        this.asrConsecutiveErrors += 1;

        // If browser speech cloud service is unreachable (common in China / offline / Firefox / privacy mode),
        // seamlessly switch to local acoustic syllable tracker without breaking the user's recording!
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
              ? '浏览器云端语音识别网络受限，已自动切换为本地声学音节追踪'
              : '已自动切换为本地声学音节追踪（持续同步高亮与录音）';
        }
      };

      rec.onend = () => {
        if (this.state === 'listening' && this.activeEngine === 'asr') {
          // Chrome stops continuous recognition after ~60s of quiet; restart seamlessly
          if (this.asrRestartTimer !== null) window.clearTimeout(this.asrRestartTimer);
          this.asrRestartTimer = window.setTimeout(() => {
            this.asrRestartTimer = null;
            if (this.state === 'listening' && this.activeEngine === 'asr') {
              this.startSpeechRecognition();
            }
          }, 160);
        }
      };

      rec.start();
      this.recognition = rec;
    } catch {
      this.activeEngine = 'acoustic';
      this.notice = '已切换为本地声学音节追踪';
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

  private processSpokenCandidates(candidates: readonly string[], isFinalOrPause: boolean): void {
    if (!this.currentTarget || this.lineAdvanceLocked) return;

    const nextProgress = alignTranscriptToChantingLine(
      this.currentTarget,
      candidates,
      this.currentProgress,
      {
        sensitivity: this.sensitivity,
        isFinalOrPause,
      }
    );

    if (
      nextProgress.completedCount > this.currentProgress.completedCount ||
      (nextProgress.lineCompleted && !this.currentProgress.lineCompleted)
    ) {
      this.currentProgress = nextProgress;
      this.recordTimelinePoint(nextProgress);
      this.callbacks.onProgressUpdate(nextProgress);

      if (nextProgress.lineCompleted) {
        this.lineAdvanceLocked = true;
        this.completedLinesSet.add(this.currentTarget.segmentKey);
        const primary = candidates[0] || '';
        const carryover =
          nextProgress.consumedChars > 0 && nextProgress.consumedChars < primary.length
            ? primary.slice(nextProgress.consumedChars).trim()
            : '';
        // Anchor next line past everything consumed so far
        this.lineResultFloorIdx = this.latestResultIndexSeen;
        this.lineConsumedInResult = Math.max(0, this.latestResultLengthSeen - carryover.length);
        this.callbacks.onLineCompleted(nextProgress, carryover);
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

  private startAnalysisLoop(): void {
    if (this.analysisTimerId !== null) window.clearInterval(this.analysisTimerId);

    this.analysisTimerId = window.setInterval(() => {
      if (this.state !== 'listening' || !this.analyser) return;

      const nowMs = performance.now();
      this.analyser.getFloatTimeDomainData(this.timeBuf);
      this.analyser.getByteFrequencyData(this.freqBuf);

      const frame = extractAcousticFrameFromAnalyser(
        this.timeBuf,
        this.freqBuf,
        this.sampleRate,
        nowMs
      );

      const target = this.currentTarget;
      const nextUnit =
        target && this.currentProgress.completedCount < target.units.length
          ? target.units[this.currentProgress.completedCount]
          : null;

      const acousticStep = stepAcousticSyllableDetector(this.acousticState, frame, {
        sensitivity: this.sensitivity,
        currentWeight: nextUnit?.weight ?? 'laghu',
      });

      // Shift waveform bars smoothly for live UI & video canvas visualizer
      const nextBar = Math.max(0.06, Math.min(1, acousticStep.meterLevel));
      this.waveformBars = [...this.waveformBars.slice(1), nextBar];

      // In Acoustic engine mode: advance 1 syllable per confirmed vocal syllable nucleus
      if (
        this.activeEngine === 'acoustic' &&
        target &&
        !this.lineAdvanceLocked &&
        target.units.length > 0
      ) {
        if (acousticStep.syllableDetected && this.currentProgress.completedCount < target.units.length) {
          const nextCount = this.currentProgress.completedCount + 1;
          const nextProgress = buildProgressFromCount(target, nextCount, {
            matchedSnippet: `声学追踪 ${nextCount}/${target.units.length}`,
          });
          this.currentProgress = nextProgress;
          this.recordTimelinePoint(nextProgress);
          this.callbacks.onProgressUpdate(nextProgress);

          if (nextProgress.lineCompleted) {
            this.lineAdvanceLocked = true;
            this.completedLinesSet.add(target.segmentKey);
            this.callbacks.onLineCompleted(nextProgress, '');
          }
        }
      } else if (
        this.activeEngine === 'asr' &&
        acousticStep.phrasePauseDetected &&
        target &&
        !this.lineAdvanceLocked &&
        this.recognizedSnippet
      ) {
        // When user pauses briefly near the end of a line during ASR mode, run a pause-aware completion check
        this.processSpokenCandidates([this.recognizedSnippet], true);
      }

      this.callbacks.onTelemetry({
        meterLevel: acousticStep.meterLevel,
        waveformBars: this.waveformBars,
        isVoiced: acousticStep.isVoiced,
        recognizedSnippet: this.recognizedSnippet,
        elapsedSec: this.getElapsedSec(),
        activeEngine: this.activeEngine,
        notice: this.notice,
      });
    }, 33);
  }

  public getElapsedSec(): number {
    if (this.state === 'listening') {
      return (this.activeElapsedMs + (performance.now() - this.lastResumeWallMs)) / 1000;
    }
    return this.activeElapsedMs / 1000;
  }

  /**
   * Transitions tracking smoothly onto a new line/segment (either auto-advanced or user-jumped).
   */
  public setActiveLine(
    target: ChantingLineTarget | null,
    carryoverTranscript = ''
  ): void {
    this.currentTarget = target;
    this.currentProgress = createInitialLineProgress();
    this.lineAdvanceLocked = false;
    resetAcousticLineTracking(this.acousticState);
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
    const nextProgress = buildProgressFromCount(this.currentTarget, completedCount, {
      matchedSnippet: this.recognizedSnippet,
    });
    this.currentProgress = nextProgress;
    this.recordTimelinePoint(nextProgress);
    this.callbacks.onProgressUpdate(nextProgress);

    if (nextProgress.lineCompleted && !this.lineAdvanceLocked) {
      this.lineAdvanceLocked = true;
      this.completedLinesSet.add(this.currentTarget.segmentKey);
      this.callbacks.onLineCompleted(nextProgress, '');
    }
  }

  public updateSensitivity(sensitivity: ChantingSensitivity): void {
    this.sensitivity = sensitivity;
  }

  public updateEnginePreference(engine: ChantingEnginePreference): void {
    if (this.enginePref === engine) return;
    this.enginePref = engine;
    if (this.state !== 'listening') return;

    if (engine === 'acoustic') {
      this.stopSpeechRecognitionOnly();
      this.activeEngine = 'acoustic';
      this.notice = '已切换为本地声学音节追踪';
    } else if (isBrowserSpeechRecognitionAvailable()) {
      this.activeEngine = 'asr';
      this.notice = null;
      this.startSpeechRecognition();
    } else {
      this.activeEngine = 'acoustic';
      this.notice = '当前浏览器不支持云端语音转写，已保持本地声学音节追踪';
    }
  }

  public updateVideoFrame(snapshot: ChantingVideoFrameSnapshot): void {
    this.videoRecorder?.updateSnapshot({
      ...snapshot,
      waveformBars: this.waveformBars,
      elapsedSec: this.getElapsedSec(),
      recognizedSnippet: this.recognizedSnippet,
    });
  }

  public pause(): void {
    if (this.state !== 'listening') return;
    this.activeElapsedMs += performance.now() - this.lastResumeWallMs;
    this.state = 'paused';
    this.stopSpeechRecognitionOnly();
    this.videoRecorder?.pause();
  }

  public resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'listening';
    this.lastResumeWallMs = performance.now();
    this.videoRecorder?.resume();
    if (this.activeEngine === 'asr' && isBrowserSpeechRecognitionAvailable()) {
      this.startSpeechRecognition();
    }
  }

  public async finishAndFinalize(): Promise<CompletedChantingRecording> {
    if (this.state === 'listening') {
      this.activeElapsedMs += performance.now() - this.lastResumeWallMs;
    }
    this.state = 'idle';
    const durationSec = Math.max(0.2, this.activeElapsedMs / 1000);

    this.stopSpeechRecognitionOnly();
    if (this.analysisTimerId !== null) {
      window.clearInterval(this.analysisTimerId);
      this.analysisTimerId = null;
    }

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
    if (this.analysisTimerId !== null) {
      window.clearInterval(this.analysisTimerId);
      this.analysisTimerId = null;
    }
    if (this.videoRecorder) {
      this.videoRecorder.dispose();
      this.videoRecorder = null;
    }
    this.releaseAudioHardware();
    this.pcmChunks = [];
  }
}
