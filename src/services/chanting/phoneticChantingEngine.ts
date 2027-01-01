/**
 * src/services/chanting/phoneticChantingEngine.ts
 *
 * Main-thread glue for the on-device phonetic read-along engine ("跟诵"):
 *
 *   mic PCM (48 kHz) -> streaming resampler (16 kHz) -> phoneRecognizer.worker (ZIPA ONNX)
 *     -> FrontendChunk -> PhoneticChantSession (text-constrained tracking + GOP scoring)
 *
 * Supports dual recognition mode bus:
 * - `'programmatic'` (default): instant 0 ms readiness, zero background ONNX download.
 * - `'model'`: on-demand download & WASM/WebGPU compilation of the 70 MB neural phone recognizer.
 */

import {
  getMandarinPinyinsForChar,
  type ChantingLineTarget,
  type ChantingRecognitionMode,
} from '../../core/chanting/chantingAlignmentEngine';
import {
  PhoneticChantSession,
  type ChantingNoiseDefenseMode,
  type ChantingPracticeMode,
  type PhoneticLineCompleted,
  type PhoneticLineScored,
  type PhoneticProgress,
  type PhoneticSessionDiagnostics,
} from '../../core/chanting/phonetic/phoneticChantSession';
import type { LexiconSyllableInput } from '../../core/chanting/phonetic/pronunciationLexicon';
import type { PronunciationStandard } from '../../core/chanting/phonetic/pronunciationScorer';
import type {
  ReadingStyleSnapshot,
  VisibleStyleSources,
} from '../../core/chanting/phonetic/readingStyleDetector';
import { SILERO_VAD_UPSTREAM_URLS } from '../../core/chanting/phonetic/sileroVad';
import { CAMPPLUS_UPSTREAM_URLS } from '../../core/chanting/phonetic/speakerVerifier';
import type { FrontendChunk } from '../../core/chanting/phonetic/streamingFrontend';
import type { WorkerTelemetry } from './phoneRecognizer.worker';
import {
  HF_MODEL_CDN_BASE,
  getBrowserOnnxAssetCandidateUrls,
  getBrowserOnnxOrtUrls,
} from '../audio/browserOnnxTtsEngine';
import { registerChantingModeSyncHook } from '../storage/storageService';

// ---------------------------------------------------------------------------------------------
// Recognizer worker singleton & recognition mode bus
// ---------------------------------------------------------------------------------------------

export type PhoneRecognizerStatus =
  | { state: 'idle' }
  | { state: 'loading'; loaded: number; total: number }
  | { state: 'ready'; loadMs: number; backend?: 'webgpu' | 'wasm' }
  | { state: 'error'; message: string };

/** Relative path of the primary model inside the project's HF model repo (served via /hf-cdn). */
export const ZIPA_MODEL_REL_PATH = 'asr/zipa-small-crctc-ns-700k.int8.onnx';
const ZIPA_LEGACY_MODEL_REL_PATH = 'asr/zipa-small-crctc-500k.int8.onnx';
const ZIPA_UPSTREAM_700K_URLS = [
  'https://hf-mirror.com/anyspeech/zipa-small-crctc-ns-700k/resolve/main/model.int8.onnx',
  'https://huggingface.co/anyspeech/zipa-small-crctc-ns-700k/resolve/main/model.int8.onnx',
];
const ZIPA_UPSTREAM_500K_URLS = [
  'https://hf-mirror.com/anyspeech/zipa-small-crctc-500k/resolve/main/model.int8.onnx',
  'https://huggingface.co/anyspeech/zipa-small-crctc-500k/resolve/main/model.int8.onnx',
];
const ASR_CACHE_BUCKET = 'sarva-dharani-asr-v1';
const ASR_CACHE_KEY = 'https://sarva-dharani.local/asr/zipa-small-crctc-ns-700k.int8.onnx';
const ASR_LEGACY_CACHE_KEY = 'https://sarva-dharani.local/asr/zipa-small-crctc-500k.int8.onnx';
export const SILERO_VAD_MODEL_REL_PATH = 'asr/silero_vad_v5.1.2.onnx';
const VAD_CACHE_KEY = 'https://sarva-dharani.local/asr/silero_vad_v5.1.2.onnx';
export const SV_MODEL_REL_PATH = 'asr/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx';
const SV_CACHE_KEY = 'https://sarva-dharani.local/asr/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx';

let worker: Worker | null = null;
let status: PhoneRecognizerStatus = { state: 'idle' };
let activeRecognitionMode: ChantingRecognitionMode | null = null;
const statusListeners = new Set<(s: PhoneRecognizerStatus) => void>();
const modeListeners = new Set<(m: ChantingRecognitionMode) => void>();
let chunkSink: ((chunk: FrontendChunk, gen?: number, telemetry?: WorkerTelemetry) => void) | null = null;
let ackSink: ((gen?: number) => void) | null = null;
let runtimeErrorSink: ((message: string, gen?: number) => void) | null = null;
let flushWaiters: Array<{ gen: number; resolve: () => void }> = [];
let nextSessionGen = 1;

function notifyEffectiveStatus(): void {
  const effective = getPhoneRecognizerStatus();
  for (const l of statusListeners) {
    try {
      l(effective);
    } catch {
      // ignore listener errors
    }
  }
}

function setStatus(next: PhoneRecognizerStatus): void {
  status = next;
  notifyEffectiveStatus();
}

export function getActiveChantingRecognitionMode(): ChantingRecognitionMode | null {
  return activeRecognitionMode;
}

export function primeChantingRecognitionMode(mode: ChantingRecognitionMode): void {
  if (activeRecognitionMode === null) {
    activeRecognitionMode = mode;
  }
}

export function subscribeChantingRecognitionMode(
  listener: (mode: ChantingRecognitionMode) => void
): () => void {
  modeListeners.add(listener);
  return () => modeListeners.delete(listener);
}

export function setActiveChantingRecognitionMode(mode: ChantingRecognitionMode): void {
  const changed = activeRecognitionMode !== mode;
  activeRecognitionMode = mode;
  if (mode === 'model') {
    ensureNeuralPhoneRecognizer();
  }
  if (changed) {
    for (const l of modeListeners) {
      try {
        l(mode);
      } catch {
        // ignore listener errors
      }
    }
    notifyEffectiveStatus();
  }
}

registerChantingModeSyncHook((mode, fromSave) => {
  if (fromSave) {
    setActiveChantingRecognitionMode(mode);
  } else {
    primeChantingRecognitionMode(mode);
  }
});

/** Raw status of the neural ONNX phone recognizer worker (regardless of active recognition mode). */
export function getNeuralPhoneRecognizerStatus(): PhoneRecognizerStatus {
  return status;
}

export function getPhoneRecognizerStatus(): PhoneRecognizerStatus {
  if (activeRecognitionMode === 'programmatic') {
    return { state: 'ready', loadMs: 0 };
  }
  return status;
}

export function subscribePhoneRecognizerStatus(listener: (s: PhoneRecognizerStatus) => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

export function isPhoneRecognizerSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof Worker !== 'undefined' &&
    typeof WebAssembly !== 'undefined' &&
    typeof BigInt64Array !== 'undefined'
  );
}

function resolveAbsolute(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  return origin ? `${origin}${url.startsWith('/') ? '' : '/'}${url}` : url;
}

/** Retries downloading/initializing the on-device neural phone recognizer after a network/load failure. */
export function retryPhoneRecognizer(): void {
  if (activeRecognitionMode === 'programmatic') {
    notifyEffectiveStatus();
    return;
  }
  if (status.state === 'loading' || (status.state === 'ready' && worker)) return;
  if (worker) {
    try {
      worker.terminate();
    } catch {
      // ignore
    }
    worker = null;
  }
  setStatus({ state: 'idle' });
  ensureNeuralPhoneRecognizer();
}

/** Explicitly starts the background download + compile of the neural ONNX phone recognizer. */
export function ensureNeuralPhoneRecognizer(): void {
  if (worker || !isPhoneRecognizerSupported()) {
    if (!isPhoneRecognizerSupported() && status.state === 'idle') {
      setStatus({ state: 'error', message: '当前浏览器不支持本地发音识别（需要 WebAssembly + Worker）' });
    }
    return;
  }
  try {
    worker = new Worker(new URL('./phoneRecognizer.worker.ts', import.meta.url), {
      type: 'module',
      name: 'phone-recognizer',
    });
  } catch (e) {
    setStatus({ state: 'error', message: e instanceof Error ? e.message : String(e) });
    return;
  }
  setStatus({ state: 'loading', loaded: 0, total: 0 });
  worker.onmessage = (ev: MessageEvent) => {
    const msg = ev.data as {
      type: string;
      loaded?: number;
      total?: number;
      loadMs?: number;
      backend?: 'webgpu' | 'wasm';
      message?: string;
      chunk?: FrontendChunk;
      telemetry?: WorkerTelemetry;
      gen?: number;
    };
    switch (msg.type) {
      case 'progress':
        if (status.state === 'loading' || status.state === 'idle') {
          setStatus({ state: 'loading', loaded: msg.loaded ?? 0, total: msg.total ?? 0 });
        }
        break;
      case 'ready':
        setStatus({ state: 'ready', loadMs: msg.loadMs ?? 0, backend: msg.backend });
        break;
      case 'chunk':
        if (msg.chunk && chunkSink) chunkSink(msg.chunk, msg.gen, msg.telemetry);
        break;
      case 'ack':
        ackSink?.(msg.gen);
        break;
      case 'flushed': {
        const ws = flushWaiters;
        flushWaiters = [];
        for (const w of ws) w.resolve();
        break;
      }
      case 'error':
        if (status.state !== 'ready') {
          setStatus({ state: 'error', message: msg.message ?? 'unknown error' });
          worker?.terminate();
          worker = null;
        } else {
          runtimeErrorSink?.(msg.message ?? '端侧推理异常', msg.gen);
        }
        break;
      default:
        break;
    }
  };
  worker.onerror = (ev) => {
    const errMsg = ev.message || 'worker failed';
    if (status.state !== 'ready') {
      setStatus({ state: 'error', message: errMsg });
      worker?.terminate();
      worker = null;
    } else {
      runtimeErrorSink?.(errMsg);
    }
  };
  const ortUrls = Array.from(new Set(getBrowserOnnxOrtUrls().map(resolveAbsolute)));
  const modelUrls = [
    ...getBrowserOnnxAssetCandidateUrls(`${HF_MODEL_CDN_BASE}/${ZIPA_MODEL_REL_PATH}`),
    ...ZIPA_UPSTREAM_700K_URLS,
    ...getBrowserOnnxAssetCandidateUrls(`${HF_MODEL_CDN_BASE}/${ZIPA_LEGACY_MODEL_REL_PATH}`),
    ...ZIPA_UPSTREAM_500K_URLS,
  ];
  const vadUrls = [
    ...getBrowserOnnxAssetCandidateUrls(`${HF_MODEL_CDN_BASE}/${SILERO_VAD_MODEL_REL_PATH}`),
    ...SILERO_VAD_UPSTREAM_URLS,
  ];
  const svUrls = [
    ...getBrowserOnnxAssetCandidateUrls(`${HF_MODEL_CDN_BASE}/${SV_MODEL_REL_PATH}`),
    ...CAMPPLUS_UPSTREAM_URLS,
  ];
  worker.postMessage({
    type: 'init',
    ortUrls,
    modelUrls: Array.from(new Set(modelUrls)),
    cacheBucket: ASR_CACHE_BUCKET,
    cacheKey: ASR_CACHE_KEY,
    evictCacheKeys: [ASR_LEGACY_CACHE_KEY],
    vadUrls: Array.from(new Set(vadUrls)),
    vadCacheKey: VAD_CACHE_KEY,
    svUrls: Array.from(new Set(svUrls)),
    svCacheKey: SV_CACHE_KEY,
  });
}

/**
 * Ensures the active phone recognizer is ready.
 * When `activeRecognitionMode === 'programmatic'`, reports instant readiness without downloading
 * the 70 MB ONNX stack; otherwise initializes the neural ONNX worker.
 */
export function ensurePhoneRecognizer(): void {
  if (activeRecognitionMode === 'programmatic') {
    notifyEffectiveStatus();
    return;
  }
  ensureNeuralPhoneRecognizer();
}

// ---------------------------------------------------------------------------------------------
// Streaming resampler (any rate -> 16 kHz), precomputed windowed-sinc FIR / polyphase bank
// ---------------------------------------------------------------------------------------------

const POLYPHASE_PHASES = 64;

export class StreamingResampler16k {
  private readonly ratio: number;
  private readonly taps: number;
  private readonly cutoff: number;
  private readonly integerRatio: number;
  private readonly intKernel: Float32Array | null;
  private readonly polyTable: Float32Array | null;
  private readonly polyWidth: number;
  private hist: Float32Array;
  private histLen = 0;
  private pos = 0;

  constructor(readonly inputRate: number) {
    this.ratio = inputRate / 16000;
    this.cutoff = Math.min(1, 1 / this.ratio) * 0.92;
    this.taps = this.ratio <= 1 ? 8 : Math.ceil(8 * this.ratio);
    this.hist = new Float32Array(8192);

    const rounded = Math.round(this.ratio);
    if (inputRate !== 16000 && rounded >= 2 && Math.abs(this.ratio - rounded) < 1e-6) {
      this.integerRatio = rounded;
      const half = this.taps;
      const k = new Float32Array(2 * half + 1);
      for (let d = -half; d <= half; d++) {
        k[d + half] = this.evalKernel(d);
      }
      this.intKernel = k;
      this.polyTable = null;
      this.polyWidth = 0;
    } else if (inputRate !== 16000) {
      this.integerRatio = 0;
      this.intKernel = null;
      const half = this.taps;
      const width = 2 * half + 2;
      const tbl = new Float32Array(POLYPHASE_PHASES * width);
      for (let p = 0; p < POLYPHASE_PHASES; p++) {
        const frac = p / POLYPHASE_PHASES;
        const rowOff = p * width;
        for (let j = 0; j < width; j++) {
          const offset = j - half - frac;
          tbl[rowOff + j] = this.evalKernel(offset);
        }
      }
      this.polyTable = tbl;
      this.polyWidth = width;
    } else {
      this.integerRatio = 1;
      this.intKernel = null;
      this.polyTable = null;
      this.polyWidth = 0;
    }
  }

  private evalKernel(x: number): number {
    if (x === 0) return this.cutoff;
    const half = this.taps;
    if (Math.abs(x) >= half) return 0;
    const px = Math.PI * x;
    const sinc = Math.sin(this.cutoff * px) / px;
    const win = 0.5 + 0.5 * Math.cos((Math.PI * x) / half);
    return sinc * win;
  }

  process(input: Float32Array): Float32Array {
    if (this.inputRate === 16000) return input.slice();
    if (this.histLen + input.length > this.hist.length) {
      const next = new Float32Array(Math.max(this.hist.length * 2, this.histLen + input.length));
      next.set(this.hist.subarray(0, this.histLen));
      this.hist = next;
    }
    this.hist.set(input, this.histLen);
    this.histLen += input.length;

    const half = this.taps;
    const avail = this.histLen - half - this.pos;
    if (avail <= 0) return new Float32Array(0);
    const maxOut = Math.ceil(avail / this.ratio) + 1;
    const out = new Float32Array(maxOut);
    let outIdx = 0;
    const hist = this.hist;

    if (this.intKernel) {
      const kern = this.intKernel;
      const step = this.integerRatio;
      let center = Math.round(this.pos);
      const limit = this.histLen - half;
      while (center < limit) {
        const i0 = Math.max(0, center - half);
        const i1 = Math.min(this.histLen - 1, center + half);
        let acc = 0;
        let ki = i0 - center + half;
        for (let i = i0; i <= i1; i++, ki++) acc += hist[i] * kern[ki];
        out[outIdx++] = acc;
        center += step;
      }
      this.pos = center;
    } else if (this.polyTable) {
      const tbl = this.polyTable;
      const width = this.polyWidth;
      let center = this.pos;
      const limit = this.histLen - half;
      while (center < limit) {
        const base = Math.floor(center);
        const frac = center - base;
        const phase = Math.min(POLYPHASE_PHASES - 1, Math.round(frac * POLYPHASE_PHASES) % POLYPHASE_PHASES);
        const rowOff = phase * width;
        const startIdx = base - half;
        const i0 = Math.max(0, startIdx);
        const i1 = Math.min(this.histLen - 1, startIdx + width - 1);
        let acc = 0;
        let ki = rowOff + (i0 - startIdx);
        for (let i = i0; i <= i1; i++, ki++) acc += hist[i] * tbl[ki];
        out[outIdx++] = acc;
        center += this.ratio;
      }
      this.pos = center;
    }

    const drop = Math.max(0, Math.floor(this.pos - half));
    if (drop > 0) {
      hist.copyWithin(0, drop, this.histLen);
      this.histLen -= drop;
      this.pos -= drop;
    }
    return outIdx === out.length ? out : out.subarray(0, outIdx);
  }
}

// ---------------------------------------------------------------------------------------------
// Chanting engine
// ---------------------------------------------------------------------------------------------

export interface PhoneticLiveDiagnostics {
  session: PhoneticSessionDiagnostics;
  worker: WorkerTelemetry | null;
}

export interface PhoneticEngineCallbacks {
  onProgress: (p: PhoneticProgress) => void;
  onLineCompleted: (e: PhoneticLineCompleted) => void;
  onLineScored: (e: PhoneticLineScored) => void;
  onStyleDetected?: (snap: ReadingStyleSnapshot) => void;
  onDiagnostics?: (diag: PhoneticLiveDiagnostics) => void;
  onError?: (message: string) => void;
}

export interface PhoneticEngineOptions {
  standard?: PronunciationStandard;
  practiceMode?: ChantingPracticeMode;
  noiseDefense?: ChantingNoiseDefenseMode;
  visibleSources?: VisibleStyleSources;
}

export function chantingTargetToLexicon(target: ChantingLineTarget): LexiconSyllableInput[] {
  return target.units.map((u) => ({
    iastRaw: target.trackingMode === 'syllable' ? u.iastRaw : u.iastNorm,
    modernCoreChars: u.modernCoreChars,
    modernSubChars: u.modernSubChars,
    modernRaw: (u.displayByLayer.phonetic || '').trim() || undefined,
    classicalChars: u.classicalChars,
    classicalPinyins: u.classicalPinyins,
  }));
}

export class PhoneticChantingEngine {
  private session: PhoneticChantSession | null = null;
  private resampler: StreamingResampler16k | null = null;
  private pendingPcm: Float32Array[] = [];
  private pendingLen = 0;
  private standard: PronunciationStandard;
  private practiceMode: ChantingPracticeMode;
  private noiseDefense: ChantingNoiseDefenseMode;
  private visibleSources: VisibleStyleSources;
  private lastWorkerTelemetry: WorkerTelemetry | null = null;
  private active = false;
  private workerInFlight = false;
  private workerInFlightSinceMs = 0;
  private sessionGen = 0;
  private static readonly WORKER_IN_FLIGHT_WATCHDOG_MS = 2500;

  constructor(
    private readonly callbacks: PhoneticEngineCallbacks,
    standardOrOpts: PronunciationStandard | PhoneticEngineOptions = 'auto'
  ) {
    if (typeof standardOrOpts === 'string') {
      this.standard = standardOrOpts;
      this.practiceMode = 'flow';
      this.noiseDefense = 'auto';
      this.visibleSources = { iast: true, phonetic: true, classical: false };
    } else {
      this.standard = standardOrOpts.standard ?? 'auto';
      this.practiceMode = standardOrOpts.practiceMode ?? 'flow';
      this.noiseDefense = standardOrOpts.noiseDefense ?? 'auto';
      this.visibleSources = standardOrOpts.visibleSources ?? { iast: true, phonetic: true, classical: false };
    }
  }

  static isReady(): boolean {
    return status.state === 'ready' && worker !== null;
  }

  /** Begins streaming. Requires the neural recognizer worker to be ready. */
  start(queue: readonly ChantingLineTarget[], inputSampleRate: number): boolean {
    if (!PhoneticChantingEngine.isReady() || !worker) return false;
    const gen = nextSessionGen++;
    this.sessionGen = gen;
    this.workerInFlight = false;
    this.workerInFlightSinceMs = 0;
    this.pendingPcm = [];
    this.pendingLen = 0;
    this.lastWorkerTelemetry = null;
    this.resampler = new StreamingResampler16k(inputSampleRate);
    this.session = new PhoneticChantSession(
      queue.map(chantingTargetToLexicon),
      getMandarinPinyinsForChar,
      {
        onProgress: (p) => this.callbacks.onProgress(p),
        onLineCompleted: (e) => this.callbacks.onLineCompleted(e),
        onLineScored: (e) => this.callbacks.onLineScored(e),
        onStyleDetected: (snap) => this.callbacks.onStyleDetected?.(snap),
        onConfirmedSpeechSpan: (span) => {
          worker?.postMessage({
            type: 'enrollSpeaker',
            startFrame: span.startFrame,
            endFrame: span.endFrame,
            gen: this.sessionGen,
          });
        },
      },
      {
        standard: this.standard,
        practiceMode: this.practiceMode,
        noiseDefense: this.noiseDefense,
        visibleSources: this.visibleSources,
      },
      queue.map((t) => t.segmentKey)
    );
    worker.postMessage({ type: 'setNoiseDefense', mode: this.noiseDefense });
    worker.postMessage({ type: 'reset', gen });
    chunkSink = (chunk, chunkGen, telemetry) => {
      if (!this.active || !this.session) return;
      if (chunkGen !== undefined && chunkGen !== this.sessionGen) return;
      if (telemetry) this.lastWorkerTelemetry = telemetry;
      // Release the single-flight slot and dispatch any buffered mic PCM to the worker BEFORE
      // running synchronous main-thread Viterbi/scoring/React updates so the next ONNX inference
      // overlaps in parallel with UI rendering instead of idling behind it.
      this.workerInFlight = false;
      this.workerInFlightSinceMs = 0;
      this.flushPendingPcm(320);
      this.session.ingest(chunk);
      if (this.active && this.session && this.callbacks.onDiagnostics) {
        this.callbacks.onDiagnostics({
          session: this.session.getDiagnostics(),
          worker: this.lastWorkerTelemetry,
        });
      }
      if (this.active && !this.workerInFlight) {
        this.flushPendingPcm(320);
      }
    };
    ackSink = (ackGen) => {
      if (!this.active) return;
      if (ackGen !== undefined && ackGen !== this.sessionGen) return;
      this.workerInFlight = false;
      this.workerInFlightSinceMs = 0;
      this.flushPendingPcm(320);
    };
    runtimeErrorSink = (message, errGen) => {
      if (!this.active) return;
      if (errGen !== undefined && errGen !== this.sessionGen) return;
      this.workerInFlight = false;
      this.workerInFlightSinceMs = 0;
      this.callbacks.onError?.(message);
    };
    this.active = true;
    return true;
  }

  get isActive(): boolean {
    return this.active;
  }

  get currentTag(): string {
    return this.session?.currentTag ?? '';
  }

  setStandard(standard: PronunciationStandard): void {
    this.standard = standard;
    this.session?.setStandard(standard);
  }

  setPracticeMode(mode: ChantingPracticeMode): void {
    this.practiceMode = mode;
    this.session?.setPracticeMode(mode);
  }

  setNoiseDefense(mode: ChantingNoiseDefenseMode): void {
    this.noiseDefense = mode;
    this.session?.setNoiseDefense(mode);
    worker?.postMessage({ type: 'setNoiseDefense', mode });
  }

  setVisibleSources(sources: VisibleStyleSources): void {
    this.visibleSources = { ...sources };
    this.session?.setVisibleSources(sources);
  }

  getDiagnostics(): PhoneticLiveDiagnostics | null {
    if (!this.session) return null;
    return {
      session: this.session.getDiagnostics(),
      worker: this.lastWorkerTelemetry,
    };
  }

  markAudioBoundary(): void {
    this.pendingPcm = [];
    this.pendingLen = 0;
    if (this.active && worker) {
      worker.postMessage({ type: 'boundary', gen: this.sessionGen });
    }
  }

  setQueue(queue: readonly ChantingLineTarget[], restartLine = false): void {
    const s = this.session;
    if (!s || queue.length === 0) return;
    const keys = queue.map((t) => t.segmentKey);
    const cur = s.currentTag;
    const remainingInWindow = s.windowTags.length - s.line;
    const overlap = Math.min(keys.length, remainingInWindow);
    let prefixMatches = !restartLine && keys[0] === cur && overlap >= Math.min(keys.length, 4);
    if (prefixMatches) {
      for (let i = 0; i < overlap; i++) {
        if (s.windowTags[s.line + i] !== keys[i]) {
          prefixMatches = false;
          break;
        }
      }
    }
    if (prefixMatches) return;
    const isSeamlessRotation = !restartLine && keys[0] === cur;
    if (!isSeamlessRotation) {
      this.markAudioBoundary();
    }
    const anchor = isSeamlessRotation ? s.currentLineEntryFrame : s.latestFrame;
    s.replaceLines(queue.map(chantingTargetToLexicon), keys, anchor, isSeamlessRotation);
  }

  syncToSyllable(completedInLine: number): void {
    this.session?.jumpToSyllable(completedInLine);
  }

  private flushPendingPcm(minSamples: number, force = false): void {
    if (!this.active || !worker || this.pendingLen === 0) return;
    if (
      !force &&
      this.workerInFlight &&
      this.workerInFlightSinceMs > 0 &&
      performance.now() - this.workerInFlightSinceMs >= PhoneticChantingEngine.WORKER_IN_FLIGHT_WATCHDOG_MS
    ) {
      this.workerInFlight = false;
      this.workerInFlightSinceMs = 0;
    }
    if (!force && (this.workerInFlight || this.pendingLen < minSamples)) return;
    const buf =
      this.pendingPcm.length === 1 &&
      this.pendingPcm[0].byteOffset === 0 &&
      this.pendingPcm[0].byteLength === this.pendingPcm[0].buffer.byteLength
        ? this.pendingPcm[0]
        : new Float32Array(this.pendingLen);
    if (buf !== this.pendingPcm[0]) {
      let off = 0;
      for (const p of this.pendingPcm) {
        buf.set(p, off);
        off += p.length;
      }
    }
    this.pendingPcm = [];
    this.pendingLen = 0;
    if (!force) {
      this.workerInFlight = true;
      this.workerInFlightSinceMs = performance.now();
    }
    worker.postMessage({ type: 'pcm', samples: buf, gen: this.sessionGen }, [buf.buffer]);
  }

  pushPcm(samples: Float32Array): void {
    if (!this.active || !worker || !this.resampler) return;
    const pcm16 = this.resampler.process(samples);
    if (pcm16.length === 0) return;
    this.pendingPcm.push(pcm16);
    this.pendingLen += pcm16.length;
    this.flushPendingPcm(320);
  }

  async finish(): Promise<void> {
    if (!this.active || !worker) return;
    const gen = this.sessionGen;
    this.flushPendingPcm(1, true);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500);
      flushWaiters.push({
        gen,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });
      worker!.postMessage({ type: 'flush', gen });
    });
    this.session?.finish();
  }

  dispose(): void {
    this.active = false;
    this.workerInFlight = false;
    this.workerInFlightSinceMs = 0;
    chunkSink = null;
    ackSink = null;
    runtimeErrorSink = null;
    this.session = null;
    this.resampler = null;
    this.pendingPcm = [];
    this.pendingLen = 0;
  }
}
