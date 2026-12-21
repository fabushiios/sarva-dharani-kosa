/**
 * src/services/chanting/phoneticChantingEngine.ts
 *
 * Main-thread glue for the on-device phonetic read-along engine ("跟诵"):
 *
 *   mic PCM (48 kHz) -> streaming resampler (16 kHz) -> phoneRecognizer.worker (ZIPA ONNX)
 *     -> FrontendChunk -> PhoneticChantSession (text-constrained tracking + GOP scoring)
 *
 * The recognizer worker is a process-wide singleton so the 70 MB model is downloaded/compiled once
 * and survives chanting sessions. Its load state is observable for the UI.
 */

import { getMandarinPinyinsForChar, type ChantingLineTarget } from '../../core/chanting/chantingAlignmentEngine';
import {
  PhoneticChantSession,
  type PhoneticLineCompleted,
  type PhoneticLineScored,
  type PhoneticProgress,
} from '../../core/chanting/phonetic/phoneticChantSession';
import type { LexiconSyllableInput } from '../../core/chanting/phonetic/pronunciationLexicon';
import type { PronunciationStandard } from '../../core/chanting/phonetic/pronunciationScorer';
import type { FrontendChunk } from '../../core/chanting/phonetic/streamingFrontend';
import {
  HF_MODEL_CDN_BASE,
  getBrowserOnnxAssetCandidateUrls,
  getBrowserOnnxOrtUrls,
} from '../audio/browserOnnxTtsEngine';

// ---------------------------------------------------------------------------------------------
// Recognizer worker singleton
// ---------------------------------------------------------------------------------------------

export type PhoneRecognizerStatus =
  | { state: 'idle' }
  | { state: 'loading'; loaded: number; total: number }
  | { state: 'ready'; loadMs: number }
  | { state: 'error'; message: string };

/** Relative path of the model inside the project's HF model repo (served via /hf-cdn). */
export const ZIPA_MODEL_REL_PATH = 'asr/zipa-small-crctc-500k.int8.onnx';
/** Upstream public model (CC-BY-4.0, anyspeech/zipa-small-crctc-500k) as last-resort fallback. */
const ZIPA_UPSTREAM_URLS = [
  'https://hf-mirror.com/anyspeech/zipa-small-crctc-500k/resolve/main/model.int8.onnx',
  'https://huggingface.co/anyspeech/zipa-small-crctc-500k/resolve/main/model.int8.onnx',
];
const ASR_CACHE_BUCKET = 'sarva-dharani-asr-v1';
const ASR_CACHE_KEY = 'https://sarva-dharani.local/asr/zipa-small-crctc-500k.int8.onnx';

let worker: Worker | null = null;
let status: PhoneRecognizerStatus = { state: 'idle' };
const statusListeners = new Set<(s: PhoneRecognizerStatus) => void>();
let chunkSink: ((chunk: FrontendChunk) => void) | null = null;
let flushWaiters: Array<() => void> = [];

function setStatus(next: PhoneRecognizerStatus): void {
  status = next;
  for (const l of statusListeners) {
    try {
      l(next);
    } catch {
      // ignore listener errors
    }
  }
}

export function getPhoneRecognizerStatus(): PhoneRecognizerStatus {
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

/** Starts (or returns) the background download + compile of the phone recognizer. */
export function ensurePhoneRecognizer(): void {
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
      message?: string;
      chunk?: FrontendChunk;
    };
    switch (msg.type) {
      case 'progress':
        if (status.state === 'loading' || status.state === 'idle') {
          setStatus({ state: 'loading', loaded: msg.loaded ?? 0, total: msg.total ?? 0 });
        }
        break;
      case 'ready':
        setStatus({ state: 'ready', loadMs: msg.loadMs ?? 0 });
        break;
      case 'chunk':
        if (msg.chunk && chunkSink) chunkSink(msg.chunk);
        break;
      case 'flushed': {
        const ws = flushWaiters;
        flushWaiters = [];
        for (const w of ws) w();
        break;
      }
      case 'error':
        if (status.state !== 'ready') {
          setStatus({ state: 'error', message: msg.message ?? 'unknown error' });
          worker?.terminate();
          worker = null;
        }
        break;
      default:
        break;
    }
  };
  worker.onerror = (ev) => {
    if (status.state !== 'ready') {
      setStatus({ state: 'error', message: ev.message || 'worker failed' });
      worker?.terminate();
      worker = null;
    }
  };
  const ortUrls = Array.from(new Set(getBrowserOnnxOrtUrls().map(resolveAbsolute)));
  const modelUrls = [
    ...getBrowserOnnxAssetCandidateUrls(`${HF_MODEL_CDN_BASE}/${ZIPA_MODEL_REL_PATH}`),
    ...ZIPA_UPSTREAM_URLS,
  ];
  worker.postMessage({
    type: 'init',
    ortUrls,
    modelUrls: Array.from(new Set(modelUrls)),
    cacheBucket: ASR_CACHE_BUCKET,
    cacheKey: ASR_CACHE_KEY,
  });
}

// ---------------------------------------------------------------------------------------------
// Streaming resampler (any rate -> 16 kHz), windowed-sinc low-pass + fractional interpolation
// ---------------------------------------------------------------------------------------------

export class StreamingResampler16k {
  private readonly ratio: number; // input samples per output sample
  private readonly taps: number;
  private readonly cutoff: number;
  private hist: Float32Array;
  private histLen = 0;
  private pos = 0; // fractional read position (input samples) relative to hist[0]

  constructor(readonly inputRate: number) {
    this.ratio = inputRate / 16000;
    this.cutoff = Math.min(1, 1 / this.ratio) * 0.92;
    this.taps = this.ratio <= 1 ? 8 : Math.ceil(8 * this.ratio);
    this.hist = new Float32Array(8192);
  }

  private kernel(x: number): number {
    if (x === 0) return this.cutoff;
    const half = this.taps;
    if (Math.abs(x) >= half) return 0;
    const px = Math.PI * x;
    const sinc = Math.sin(this.cutoff * px) / px;
    const win = 0.5 + 0.5 * Math.cos((Math.PI * x) / half); // Hann
    return sinc * win;
  }

  process(input: Float32Array): Float32Array {
    if (this.inputRate === 16000) return input.slice();
    // append
    if (this.histLen + input.length > this.hist.length) {
      const next = new Float32Array(Math.max(this.hist.length * 2, this.histLen + input.length));
      next.set(this.hist.subarray(0, this.histLen));
      this.hist = next;
    }
    this.hist.set(input, this.histLen);
    this.histLen += input.length;

    const out: number[] = [];
    const half = this.taps;
    while (this.pos + half < this.histLen) {
      const center = this.pos;
      const i0 = Math.max(0, Math.ceil(center - half));
      const i1 = Math.min(this.histLen - 1, Math.floor(center + half));
      let acc = 0;
      for (let i = i0; i <= i1; i++) acc += this.hist[i] * this.kernel(i - center);
      out.push(acc);
      this.pos += this.ratio;
    }
    // drop consumed history, keeping `half` samples of left context
    const drop = Math.max(0, Math.floor(this.pos - half));
    if (drop > 0) {
      this.hist.copyWithin(0, drop, this.histLen);
      this.histLen -= drop;
      this.pos -= drop;
    }
    return Float32Array.from(out);
  }
}

// ---------------------------------------------------------------------------------------------
// Chanting engine
// ---------------------------------------------------------------------------------------------

export interface PhoneticEngineCallbacks {
  onProgress: (p: PhoneticProgress) => void;
  onLineCompleted: (e: PhoneticLineCompleted) => void;
  onLineScored: (e: PhoneticLineScored) => void;
}

export function chantingTargetToLexicon(target: ChantingLineTarget): LexiconSyllableInput[] {
  return target.units.map((u) => ({
    iastRaw: target.trackingMode === 'syllable' ? u.iastRaw : u.iastNorm,
    modernCoreChars: u.modernCoreChars,
    modernSubChars: u.modernSubChars,
    modernRaw: (u.displayByLayer.phonetic || '').trim() || undefined,
    classicalChars: u.classicalChars,
  }));
}

export class PhoneticChantingEngine {
  private session: PhoneticChantSession | null = null;
  private resampler: StreamingResampler16k | null = null;
  private pendingPcm: Float32Array[] = [];
  private pendingLen = 0;
  private standard: PronunciationStandard;
  private active = false;

  constructor(
    private readonly callbacks: PhoneticEngineCallbacks,
    standard: PronunciationStandard = 'any-column'
  ) {
    this.standard = standard;
  }

  static isReady(): boolean {
    return status.state === 'ready' && worker !== null;
  }

  /** Begins streaming. Requires the recognizer to be ready. */
  start(queue: readonly ChantingLineTarget[], inputSampleRate: number): boolean {
    if (!PhoneticChantingEngine.isReady() || !worker) return false;
    this.resampler = new StreamingResampler16k(inputSampleRate);
    this.session = new PhoneticChantSession(
      queue.map(chantingTargetToLexicon),
      getMandarinPinyinsForChar,
      {
        onProgress: (p) => this.callbacks.onProgress(p),
        onLineCompleted: (e) => this.callbacks.onLineCompleted(e),
        onLineScored: (e) => this.callbacks.onLineScored(e),
      },
      { standard: this.standard },
      queue.map((t) => t.segmentKey)
    );
    worker.postMessage({ type: 'reset' });
    chunkSink = (chunk) => {
      if (this.active && this.session) this.session.ingest(chunk);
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

  /**
   * Syncs the line window with the app's queue (current line first).
   * Continuing onto a line the tracker itself rotated to re-decodes from that line's entry frame;
   * any other change (manual jump / reset) restarts at the newest audio.
   */
  setQueue(queue: readonly ChantingLineTarget[], restartLine = false): void {
    const s = this.session;
    if (!s || queue.length === 0) return;
    const keys = queue.map((t) => t.segmentKey);
    const cur = s.currentTag;
    const sameAsWindow =
      !restartLine &&
      keys[0] === cur &&
      keys.every((k, i) => s.windowTags[s.line + i] === k) &&
      s.windowTags.length - s.line >= Math.min(keys.length, 3);
    if (sameAsWindow) return;
    const anchor = !restartLine && keys[0] === cur ? s.currentLineEntryFrame : s.latestFrame;
    s.replaceLines(queue.map(chantingTargetToLexicon), keys, anchor);
  }

  /** Re-anchors the cursor inside the current line when the user manually taps a syllable. */
  syncToSyllable(completedInLine: number): void {
    this.session?.jumpToSyllable(completedInLine);
  }

  /** Feeds microphone PCM at the capture sample rate. */
  pushPcm(samples: Float32Array): void {
    if (!this.active || !worker || !this.resampler) return;
    const pcm16 = this.resampler.process(samples);
    if (pcm16.length === 0) return;
    this.pendingPcm.push(pcm16);
    this.pendingLen += pcm16.length;
    // batch ~20 ms (1 output frame) per message for minimal latency
    if (this.pendingLen >= 320) {
      const buf = new Float32Array(this.pendingLen);
      let off = 0;
      for (const p of this.pendingPcm) {
        buf.set(p, off);
        off += p.length;
      }
      this.pendingPcm = [];
      this.pendingLen = 0;
      worker.postMessage({ type: 'pcm', samples: buf }, [buf.buffer]);
    }
  }

  /** Processes remaining audio and flushes pending line scores. */
  async finish(): Promise<void> {
    if (!this.active || !worker) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500);
      flushWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
      worker!.postMessage({ type: 'flush' });
    });
    this.session?.finish();
  }

  dispose(): void {
    this.active = false;
    if (chunkSink) chunkSink = null;
    this.session = null;
    this.resampler = null;
    this.pendingPcm = [];
    this.pendingLen = 0;
  }
}
