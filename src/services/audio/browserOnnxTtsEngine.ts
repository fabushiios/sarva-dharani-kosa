/**
 * src/services/audio/browserOnnxTtsEngine.ts
 *
 * Zero-Backend Browser-Side 48,000 Hz Classical Sanskrit Neural VITS Engine
 * Runs the authentic IIT Madras / Ninada Studio Sanskrit VITS ONNX models (`sa.onnx` / `sa_female.onnx`)
 * directly in the browser via `onnxruntime-web` (WebAssembly SIMD), hosted on
 * Hugging Face Hub CDN (`https://huggingface.co/bhrum108/sarva-dharani-kosa-tts`)
 * with persistent Browser CacheStorage (`sarva-dharani-onnx-v2`), idle pre-warming,
 * priority mutex scheduling, native `\u200a` (U+200A) inherent-`a` phonetic conditioning,
 * exact VITS duration-tensor frame shaping, and 31-tap polyphase half-band 48kHz mastering.
 */

import { iastToDevanagari } from '../../core/sanskrit/transliterator';
import { edgeFetch, expandEdgeCandidateUrls } from '../../core/network/edgeOriginRouter';

export const HF_MODEL_CDN_BASE = (
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_HF_MODEL_BASE_URL) ||
  'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main'
).replace(/\/+$/, '');

export const HF_TTS_API_BASE_URL = (
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_HF_TTS_API_URL) ||
  'https://bhrum108-sarva-dharani-kosa-tts-api.hf.space'
).replace(/\/+$/, '');

export const HF_CHINA_MIRROR_BASE =
  'https://hf-mirror.com/bhrum108/sarva-dharani-kosa-tts/resolve/main';

const ORT_CDN_URLS = [
  '/ort-static/ort.min.js',
  'https://registry.npmmirror.com/onnxruntime-web/1.20.1/files/dist/ort.min.js',
  '/ort-cdn/ort.min.js',
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.min.js',
  'https://unpkg.com/onnxruntime-web@1.20.1/dist/ort.min.js',
];
const ORT_WASM_DIR = 'https://registry.npmmirror.com/onnxruntime-web/1.20.1/files/dist/';
const STATIC_MODEL_RELATIVE_PATHS = new Set<string>([
  'vocabs.json',
  'onnx_mobile/sa.onnx',
  'onnx_mobile/sa_female.onnx',
]);
const CACHE_BUCKET = 'sarva-dharani-onnx-v2';
const SOURCE_SAMPLE_RATE = 24000;
const TARGET_SAMPLE_RATE = 48000;
const VITS_HOP_LENGTH_24K = 256;
const ONSET_PAD_SAMPLES_24K = 240; // 10ms clean zero pre-pad so initial plosives/affricates are never clipped
const PEAK_TARGET_LINEAR = 0.8912509381337456; // -1.0 dBFS

/**
 * Ninada Sanskrit (`languages.sa`) dedicated inherent-`a` (hrasva `a`) realization token:
 * U+200A HAIR SPACE (`id = 102` in `vocabs.json`, present exclusively in Sanskrit `sa` and absent in Hindi `hi`).
 * Appending `\u200a` to Devanāgarī words ending in a bare consonant prevents modern Indo-Aryan word-final
 * schwa deletion (`cipa` -> `ci-pa`, `hunupa` -> `hu-nu-pa`, `dharma` -> `dhar-ma`) without introducing
 * any Avagraha glottal stop or vowel duplication (`pa-a`).
 */
export const VITS_INHERENT_A_MARKER = '\u200a';

/**
 * Explicit whitespace patterns that NEVER match U+200A (`\u200a`), so `.trim()` / `.split()`
 * cannot accidentally strip or split our Sanskrit inherent-`a` phonetic marker.
 */
const ASCII_WS_SPLIT_RE = /[ \t\r\n\f\v\u00a0\u3000]+/;
const ASCII_WS_TRIM_RE = /^[ \t\r\n\f\v\u00a0\u3000]+|[ \t\r\n\f\v\u00a0\u3000]+$/g;

/**
 * Maximum words per VITS inference call so Transformer attention O(L^2) stays < 300ms
 * and never blocks the browser main thread on long mantra lines.
 */
const MAX_WORDS_PER_VITS_CHUNK = 5;
const MAX_CHARS_PER_VITS_CHUNK = 48;

export const DEVA_CONSONANTS = new Set(
  Array.from('कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसहळ\u0958\u0959\u095a\u095b\u095c\u095d\u095e\u095f')
);

const BARE_VIRAMA_SYLLABLE_RE = /^(?:[\u0915-\u0939\u0958-\u095f]\u093c?\u094d)+$/;
const TRAILING_PUNCT_RE = /[।॥|.,;:!?'"()[\]{}—–-]+$/u;

/**
 * Precomputed 8-pair (16-tap odd branch / 31-tap full) symmetric Kaiser-windowed (beta = 7.0)
 * half-band polyphase 2x FIR interpolation weights for 24,000 Hz -> 48,000 Hz upsampling.
 */
export const HALFBAND_ODD_WEIGHTS: Float64Array = (() => {
  const M = 8;
  const beta = 7.0;
  const besselI0 = (x: number): number => {
    let sum = 1.0;
    let term = 1.0;
    const halfX = x * 0.5;
    for (let k = 1; k <= 24; k++) {
      term *= (halfX * halfX) / (k * k);
      sum += term;
      if (term < 1e-12 * sum) break;
    }
    return sum;
  };
  const denom = besselI0(beta);
  const w = new Float64Array(M);
  let total = 0;
  for (let k = 0; k < M; k++) {
    const d = k + 0.5;
    // Math.sin(Math.PI * (k + 0.5)) is already (-1)^k, giving alternating half-band taps
    const sinc = Math.sin(Math.PI * d) / (Math.PI * d);
    const ratio = d / M;
    const win = besselI0(beta * Math.sqrt(Math.max(0, 1 - ratio * ratio))) / denom;
    const val = sinc * win;
    w[k] = val;
    total += 2 * val;
  }
  for (let k = 0; k < M; k++) {
    w[k] /= total;
  }
  return w;
})();

interface StudioVocabSpec {
  blank_id: number;
  pad_id: number;
  char_to_id: Record<string, number>;
}

interface OrtTensor {
  data: Float32Array | BigInt64Array | Int32Array;
  dims: readonly number[];
  dispose?: () => void;
}

interface OrtSession {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
}

interface OrtGlobal {
  env: {
    wasm: {
      wasmPaths: string;
      numThreads?: number;
      simd?: boolean;
    };
  };
  Tensor: new (
    type: 'int64' | 'float32',
    data: BigInt64Array | Float32Array,
    dims: number[]
  ) => OrtTensor;
  InferenceSession: {
    create(
      buffer: ArrayBuffer | Uint8Array,
      options?: { executionProviders?: string[]; graphOptimizationLevel?: string }
    ): Promise<OrtSession>;
  };
}

export type BrowserOnnxStatus = 'idle' | 'loading' | 'ready' | 'error';

export type BrowserOnnxLoadPhase =
  | 'idle'
  | 'runtime'
  | 'downloading'
  | 'compiling'
  | 'ready'
  | 'error';

export interface BrowserOnnxLoadProgress {
  voice: 'male' | 'female';
  status: BrowserOnnxStatus;
  phase: BrowserOnnxLoadPhase;
  loadedBytes: number;
  totalBytes: number;
  /** Monotonic integer 0..100 */
  percent: number;
  fromCache?: boolean;
  error?: string | null;
}

const DEFAULT_ONNX_ESTIMATED_BYTES = 22_800_000;

type OnnxStatusListener = (voice: 'male' | 'female', status: BrowserOnnxStatus) => void;
type OnnxProgressListener = (progress: BrowserOnnxLoadProgress) => void;

let ortLoadPromise: Promise<OrtGlobal> | null = null;
let vocabPromise: Promise<StudioVocabSpec> | null = null;
const sessionCache = new Map<string, Promise<{ session: OrtSession; modelId: string }>>();
const readyVoices = new Set<'male' | 'female'>();
const activeModelIds = new Map<'male' | 'female', string>();
const warmupInflightPromises = new Map<'male' | 'female', Promise<boolean>>();
const voiceLoadStatus: Record<'male' | 'female', BrowserOnnxStatus> = {
  male: 'idle',
  female: 'idle',
};
const voiceLoadProgress: Record<'male' | 'female', BrowserOnnxLoadProgress> = {
  male: {
    voice: 'male',
    status: 'idle',
    phase: 'idle',
    loadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    fromCache: false,
    error: null,
  },
  female: {
    voice: 'female',
    status: 'idle',
    phase: 'idle',
    loadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    fromCache: false,
    error: null,
  },
};
const onnxStatusListeners = new Set<OnnxStatusListener>();
const onnxProgressListeners = new Set<OnnxProgressListener>();

function emitBrowserOnnxProgress(voice: 'male' | 'female'): void {
  const snapshot: BrowserOnnxLoadProgress = { ...voiceLoadProgress[voice] };
  for (const listener of onnxProgressListeners) {
    try {
      listener(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

function updateBrowserOnnxProgress(
  voice: 'male' | 'female',
  patch: Partial<Omit<BrowserOnnxLoadProgress, 'voice'>>
): void {
  const cur = voiceLoadProgress[voice];
  const nextStatus = patch.status ?? cur.status;
  // Never regress once a voice is ready (e.g. secondary worker warming from CacheStorage)
  if (readyVoices.has(voice) && nextStatus !== 'ready') {
    return;
  }

  const nextPhase = patch.phase ?? cur.phase;
  const rawPercent =
    typeof patch.percent === 'number' && Number.isFinite(patch.percent)
      ? Math.max(0, Math.min(100, Math.round(patch.percent)))
      : cur.percent;
  const nextPercent =
    nextStatus === 'ready'
      ? 100
      : nextStatus === 'loading' && cur.status === 'loading'
        ? Math.max(cur.percent, rawPercent)
        : rawPercent;
  const nextLoaded =
    typeof patch.loadedBytes === 'number' && Number.isFinite(patch.loadedBytes)
      ? Math.max(0, Math.round(patch.loadedBytes))
      : cur.loadedBytes;
  const nextTotal =
    typeof patch.totalBytes === 'number' && Number.isFinite(patch.totalBytes)
      ? Math.max(0, Math.round(patch.totalBytes))
      : cur.totalBytes;
  const nextFromCache = patch.fromCache ?? cur.fromCache;
  const nextError = patch.error !== undefined ? patch.error : cur.error;

  const loadedStepChanged = Math.floor(nextLoaded / 131_072) !== Math.floor(cur.loadedBytes / 131_072);
  const changed =
    cur.status !== nextStatus ||
    cur.phase !== nextPhase ||
    cur.percent !== nextPercent ||
    cur.totalBytes !== nextTotal ||
    cur.fromCache !== nextFromCache ||
    cur.error !== nextError ||
    loadedStepChanged;

  if (!changed) return;

  voiceLoadProgress[voice] = {
    voice,
    status: nextStatus,
    phase: nextPhase,
    loadedBytes: nextLoaded,
    totalBytes: nextTotal,
    percent: nextPercent,
    fromCache: nextFromCache,
    error: nextError,
  };

  if (voiceLoadStatus[voice] !== nextStatus) {
    voiceLoadStatus[voice] = nextStatus;
    for (const listener of onnxStatusListeners) {
      try {
        listener(voice, nextStatus);
      } catch {
        // ignore listener errors
      }
    }
  }

  emitBrowserOnnxProgress(voice);
}

function setBrowserOnnxStatus(voice: 'male' | 'female', status: BrowserOnnxStatus): void {
  const cur = voiceLoadProgress[voice];
  if (status === 'ready') {
    updateBrowserOnnxProgress(voice, {
      status: 'ready',
      phase: 'ready',
      percent: 100,
      loadedBytes: cur.totalBytes || cur.loadedBytes,
      error: null,
    });
    return;
  }
  if (status === 'loading') {
    updateBrowserOnnxProgress(voice, {
      status: 'loading',
      phase: cur.phase === 'idle' || cur.phase === 'error' ? 'runtime' : cur.phase,
      percent: Math.max(cur.percent, 2),
      error: null,
    });
    return;
  }
  if (status === 'error') {
    updateBrowserOnnxProgress(voice, {
      status: 'error',
      phase: 'error',
    });
    return;
  }
  updateBrowserOnnxProgress(voice, {
    status: 'idle',
    phase: 'idle',
    loadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    fromCache: false,
    error: null,
  });
}

export function getBrowserOnnxStatus(voice: 'male' | 'female' = 'male'): BrowserOnnxStatus {
  if (readyVoices.has(voice)) return 'ready';
  return voiceLoadStatus[voice];
}

export function getBrowserOnnxProgress(
  voice: 'male' | 'female' = 'male'
): BrowserOnnxLoadProgress {
  if (readyVoices.has(voice)) {
    const cur = voiceLoadProgress[voice];
    return {
      ...cur,
      voice,
      status: 'ready',
      phase: 'ready',
      percent: 100,
      error: null,
    };
  }
  return { ...voiceLoadProgress[voice] };
}

export function subscribeBrowserOnnxStatus(listener: OnnxStatusListener): () => void {
  onnxStatusListeners.add(listener);
  return () => {
    onnxStatusListeners.delete(listener);
  };
}

export function subscribeBrowserOnnxProgress(listener: OnnxProgressListener): () => void {
  onnxProgressListeners.add(listener);
  return () => {
    onnxProgressListeners.delete(listener);
  };
}

interface QueuedTask {
  voice: 'male' | 'female';
  priority: 'high' | 'low';
  abort: () => void;
  run: (slot: OnnxWorkerSlot | null) => Promise<void>;
}

const inferenceQueue: QueuedTask[] = [];
let mainThreadRunning = false;
let observedOnnxRtf = 0;

function nowPerfMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function recordObservedOnnxRtf(wallMs: number, audioSamples48k: number): void {
  if (audioSamples48k < TARGET_SAMPLE_RATE * 0.45) return;
  const audioSec = audioSamples48k / TARGET_SAMPLE_RATE;
  const wallSec = Math.max(0.01, wallMs / 1000);
  const sampleRtf = wallSec / audioSec;
  if (!Number.isFinite(sampleRtf) || sampleRtf <= 0.02 || sampleRtf >= 25) return;
  observedOnnxRtf = observedOnnxRtf <= 0 ? sampleRtf : observedOnnxRtf * 0.65 + sampleRtf * 0.35;
}

/**
 * Returns the exponential moving average Real-Time Factor (wallSec / audioSec) measured
 * per single ONNX worker core (0 if not yet measured). Values > 1.0 mean a single core
 * synthesizes slower than real-time.
 */
export function getObservedBrowserOnnxRtf(): number {
  return observedOnnxRtf;
}

function createAbortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Purges any pending low-priority prefetch/prewarm tasks that have not yet started executing,
 * ensuring immediate zero-wait turnaround when the user clicks Play or switches Dhāraṇī entries.
 */
export function cancelLowPriorityBrowserOnnxTasks(): void {
  for (let i = inferenceQueue.length - 1; i >= 0; i--) {
    if (inferenceQueue[i].priority === 'low') {
      const [removed] = inferenceQueue.splice(i, 1);
      removed.abort();
    }
  }
}

function scheduleInference<T>(
  voice: 'male' | 'female',
  taskFn: (slot: OnnxWorkerSlot | null) => Promise<T>,
  priority: 'high' | 'low' = 'high',
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanupSignal = () => {
      if (signal) {
        signal.removeEventListener('abort', onSignalAbort);
      }
    };

    const abortTask = () => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(createAbortError());
    };

    const taskEntry: QueuedTask = {
      voice,
      priority,
      abort: abortTask,
      run: async (slot) => {
        if (settled || signal?.aborted) {
          abortTask();
          return;
        }
        settled = true;
        cleanupSignal();
        try {
          const res = await taskFn(slot);
          resolve(res);
        } catch (err) {
          reject(err);
        }
      },
    };

    const onSignalAbort = () => {
      const idx = inferenceQueue.indexOf(taskEntry);
      if (idx !== -1) {
        inferenceQueue.splice(idx, 1);
      }
      abortTask();
    };

    if (signal) {
      signal.addEventListener('abort', onSignalAbort, { once: true });
    }

    if (priority === 'high') {
      let insertIdx = inferenceQueue.length;
      for (let i = 0; i < inferenceQueue.length; i++) {
        if (inferenceQueue[i].priority === 'low') {
          insertIdx = i;
          break;
        }
      }
      inferenceQueue.splice(insertIdx, 0, taskEntry);
    } else {
      inferenceQueue.push(taskEntry);
    }

    drainInferenceQueue();
  });
}

function pickIdleWorkerSlotForVoice(voice: 'male' | 'female'): OnnxWorkerSlot | null {
  let idleReady: OnnxWorkerSlot | null = null;
  let anyReadyForVoice = false;
  let idleAny: OnnxWorkerSlot | null = null;

  for (const slot of workerPool) {
    if (slot.terminated) continue;
    if (slot.readyVoices.has(voice)) {
      anyReadyForVoice = true;
      if (!slot.busy && !idleReady) {
        idleReady = slot;
      }
    } else if (!slot.busy && !slot.warmingVoices.has(voice) && !idleAny) {
      idleAny = slot;
    }
  }

  if (idleReady) return idleReady;
  // If no slot has compiled this voice yet (e.g., cold start or voice switch), dispatch to an idle slot.
  // If another slot is already compiled & busy while secondary slots are warming, wait for whichever finishes first.
  if (!anyReadyForVoice && idleAny) return idleAny;
  return null;
}

function drainInferenceQueue(): void {
  if (inferenceQueue.length === 0) return;

  const hasLiveWorkers = !workerFailed && workerPool.some((s) => !s.terminated);
  if (hasLiveWorkers) {
    while (inferenceQueue.length > 0) {
      // Find the first queued task (strictly high-priority first) that has an eligible idle worker slot.
      let pickedTaskIdx = -1;
      let pickedSlot: OnnxWorkerSlot | null = null;
      for (let i = 0; i < inferenceQueue.length; i++) {
        const candidateSlot = pickIdleWorkerSlotForVoice(inferenceQueue[i].voice);
        if (candidateSlot) {
          pickedTaskIdx = i;
          pickedSlot = candidateSlot;
          break;
        }
      }
      if (pickedTaskIdx === -1 || !pickedSlot) {
        break;
      }
      const [task] = inferenceQueue.splice(pickedTaskIdx, 1);
      const assignedSlot = pickedSlot;
      assignedSlot.busy = true;
      void task.run(assignedSlot).finally(() => {
        assignedSlot.busy = false;
        drainInferenceQueue();
      });
    }
    return;
  }

  if (mainThreadRunning) return;
  mainThreadRunning = true;
  void (async () => {
    try {
      while (inferenceQueue.length > 0) {
        const next = inferenceQueue.shift();
        if (next) {
          await next.run(null);
        }
      }
    } finally {
      mainThreadRunning = false;
      if (inferenceQueue.length > 0) {
        drainInferenceQueue();
      }
    }
  })();
}

function hasSameOriginEdgeProxy(): boolean {
  if (typeof window === 'undefined' || !window.location?.origin) return false;
  const host = (window.location.hostname || '').toLowerCase();
  return Boolean(host) && !host.endsWith('.static.hf.space');
}

function buildCandidateUrls(url: string): string[] {
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const allowProxy = hasSameOriginEdgeProxy();
  if (url.startsWith(HF_MODEL_CDN_BASE)) {
    const rel = url.slice(HF_MODEL_CDN_BASE.length).replace(/^\/+/, '');
    const candidates: string[] = [];
    if (origin && allowProxy && STATIC_MODEL_RELATIVE_PATHS.has(rel)) {
      candidates.push(`${origin}/models-static/${rel}`);
    }
    if (origin && allowProxy) {
      candidates.push(`${origin}/hf-cdn/${rel}`);
    }
    candidates.push(`${HF_CHINA_MIRROR_BASE}/${rel}`, url);
    return expandEdgeCandidateUrls(candidates);
  }
  if (url.startsWith('/') && origin) {
    return expandEdgeCandidateUrls([`${origin}${url}`]);
  }
  return expandEdgeCandidateUrls([url]);
}

const ONNX_MIN_VALID_BYTES = 1_000_000;

function isValidCachedResponseForUrl(url: string, resp: Response): boolean {
  if (!resp || !resp.ok) return false;
  const ct = (resp.headers?.get?.('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) return false;
  const isOnnx = url.endsWith('.onnx');
  if (isOnnx) {
    if (ct.includes('application/json') || ct.includes('text/plain')) return false;
    const clHeader = resp.headers?.get?.('content-length');
    if (clHeader) {
      const cl = Number(clHeader);
      if (Number.isFinite(cl) && cl < ONNX_MIN_VALID_BYTES) return false;
    }
  }
  return true;
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  return edgeFetch(url, { mode: 'cors' }, { timeoutMs });
}

async function fetchWithPersistentCache(url: string): Promise<Response> {
  const isOnnx = url.endsWith('.onnx');
  const timeoutMs = isOnnx ? 45_000 : 12_000;
  const cache =
    typeof window !== 'undefined' && 'caches' in window
      ? await window.caches.open(CACHE_BUCKET).catch(() => null)
      : null;

  if (cache) {
    try {
      const cached = await cache.match(url);
      if (cached && isValidCachedResponseForUrl(url, cached)) {
        return cached;
      }
      if (cached) {
        await cache.delete(url).catch(() => {});
      }
    } catch {
      // ignore cache match error
    }
  }

  let lastErr: unknown = null;
  for (const candidateUrl of buildCandidateUrls(url)) {
    try {
      const fresh = await fetchWithTimeout(candidateUrl, timeoutMs);
      if (!isValidCachedResponseForUrl(url, fresh)) continue;
      if (url.endsWith('.json')) {
        try {
          const parsed = (await fresh.clone().json()) as { languages?: { sa?: unknown } };
          if (!parsed || typeof parsed !== 'object' || !parsed.languages?.sa) continue;
        } catch {
          continue;
        }
      }
      if (cache) {
        await cache.put(url, fresh.clone()).catch(() => {});
      }
      return fresh;
    } catch (err) {
      lastErr = err;
    }
  }

  if (lastErr) throw lastErr;
  return fetchWithTimeout(url, timeoutMs);
}

interface WorkerInferResponse {
  clause48k: Float32Array;
  shapedDurs: number[];
  modelId: string;
}

interface OnnxWorkerClient {
  warmup(voice: 'male' | 'female'): Promise<string>;
  infer(params: {
    voice: 'male' | 'female';
    interleaved: BigInt64Array;
    effRate: number;
    lengthScale?: number;
    validChars: string[];
    isBareVirama: boolean;
    coreCharCount?: number;
    headCharCount?: number;
  }): Promise<WorkerInferResponse>;
  terminate(): void;
}

interface OnnxWorkerSlot {
  index: number;
  client: OnnxWorkerClient;
  busy: boolean;
  readyVoices: Set<'male' | 'female'>;
  warmingVoices: Map<'male' | 'female', Promise<string>>;
  terminated: boolean;
}

const workerPool: OnnxWorkerSlot[] = [];
let workerFailed = false;
let maxPoolSlotsAllowed = 3;
let maxExportPoolSlotsAllowed = 8;
let nextWorkerSlotIndex = 0;
let burstReleaseTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Computes safe concurrent single-threaded ONNX Worker count for this device:
 * - Mobile / low-RAM (<=3GB) / <=2 cores: 1 worker (saves RAM)
 * - 4..7 cores desktop/laptop: 2 parallel workers (~1.7x-1.9x throughput, brings RTF below 1.0)
 * - >=8 cores & >=8GB RAM desktop: 3 parallel workers
 */
export function getBrowserOnnxPoolCapacity(): number {
  if (workerFailed || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return 1;
  }
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;
  const hw = Number(nav?.hardwareConcurrency) || 2;
  const mem = typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : undefined;
  const ua = typeof nav?.userAgent === 'string' ? nav.userAgent : '';
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);

  let cap = 1;
  if (isMobileUa || (mem !== undefined && mem <= 3) || hw <= 2) {
    cap = 1;
  } else if (hw >= 8 && (mem === undefined || mem >= 8)) {
    cap = 3;
  } else if (hw >= 4) {
    cap = 2;
  }
  return Math.max(1, Math.min(cap, maxPoolSlotsAllowed));
}

/**
 * Computes burst concurrent single-threaded ONNX Worker count for full-Dhāraṇī audio export.
 * Reuses the already-downloaded ONNX model from Browser CacheStorage (0 extra network bytes)
 * across up to 8 CPU cores during export, then releases excess workers back to idle RAM budget.
 */
export function getBrowserOnnxExportPoolCapacity(): number {
  if (workerFailed || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return 1;
  }
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number })
      : undefined;
  const hw = Number(nav?.hardwareConcurrency) || 2;
  const mem = typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : undefined;
  const ua = typeof nav?.userAgent === 'string' ? nav.userAgent : '';
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);

  if ((mem !== undefined && mem <= 3) || hw <= 2) {
    return 1;
  }

  let cap: number;
  if (isMobileUa) {
    // Modern 6+ core phones with >=4GB RAM safely support 2 parallel mobile-ONNX workers (~220MB)
    cap = hw >= 6 && (mem === undefined || mem >= 4) ? 2 : 1;
  } else if (hw >= 12 && (mem === undefined || mem >= 8)) {
    cap = Math.min(8, hw - 2);
  } else if (hw >= 8 && (mem === undefined || mem >= 8)) {
    cap = Math.min(6, hw - 2);
  } else if (hw >= 6) {
    cap = 4;
  } else if (hw >= 4) {
    cap = 3;
  } else {
    cap = 2;
  }

  return Math.max(1, Math.min(cap, maxExportPoolSlotsAllowed));
}

/**
 * Returns how many Dedicated ONNX Workers currently have `voice` compiled and ready for parallel inference.
 */
export function getReadyBrowserOnnxWorkerCount(voice: 'male' | 'female' = 'male'): number {
  let count = 0;
  for (const slot of workerPool) {
    if (!slot.terminated && slot.readyVoices.has(voice)) {
      count++;
    }
  }
  return count;
}

function buildWorkerSource(): string {
  const weightsJson = JSON.stringify(Array.from(HALFBAND_ODD_WEIGHTS));
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const allowProxy = hasSameOriginEdgeProxy();
  const edgeOrigins = origin ? expandEdgeCandidateUrls([origin]) : [];
  const resolvedOrtUrls = expandEdgeCandidateUrls(
    ORT_CDN_URLS.filter((u) => allowProxy || !u.startsWith('/')).map((u) =>
      u.startsWith('/') && origin ? `${origin}${u}` : u
    )
  );
  const ortUrlsJson = JSON.stringify(resolvedOrtUrls);
  const edgeOriginsJson = JSON.stringify(edgeOrigins);
  return `
"use strict";
const PAGE_ORIGIN = ${JSON.stringify(origin)};
const EDGE_ORIGINS = ${edgeOriginsJson};
const ALLOW_SAME_ORIGIN_PROXY = ${allowProxy ? 'true' : 'false'};
const HF_BASE = ${JSON.stringify(HF_MODEL_CDN_BASE)};
const HF_MIRROR = ${JSON.stringify(HF_CHINA_MIRROR_BASE)};
const STATIC_MODEL_PATHS = new Set(${JSON.stringify(Array.from(STATIC_MODEL_RELATIVE_PATHS))});
const ORT_URLS = ${ortUrlsJson};
const ORT_WASM_DIR = ${JSON.stringify(ORT_WASM_DIR)};
const CACHE_BUCKET = ${JSON.stringify(CACHE_BUCKET)};
const ODD_WEIGHTS = new Float64Array(${weightsJson});
const HOP_24K = 256;
const ONSET_PAD_24K = 240;
const PEAK_TARGET = 0.8912509381337456;
const MAX_NORM_GAIN = 14.0;
const ONNX_MIN_VALID_BYTES = ${ONNX_MIN_VALID_BYTES};
const INHERENT_A_CH = String.fromCharCode(0x200a);
const VIRAMA_CH = String.fromCharCode(0x094d);

let ortPromise = null;
const sessions = new Map();

function getCandidates(url) {
  if (url.indexOf(HF_BASE) === 0) {
    const rel = url.slice(HF_BASE.length).replace(/^\\/+/, "");
    const list = [];
    const originsToTry = EDGE_ORIGINS.length > 0 ? EDGE_ORIGINS : (PAGE_ORIGIN ? [PAGE_ORIGIN] : []);
    if (ALLOW_SAME_ORIGIN_PROXY && STATIC_MODEL_PATHS.has(rel)) {
      for (const eo of originsToTry) list.push(eo + "/models-static/" + rel);
    }
    if (ALLOW_SAME_ORIGIN_PROXY) {
      for (const eo of originsToTry) list.push(eo + "/hf-cdn/" + rel);
    }
    list.push(HF_MIRROR + "/" + rel, url);
    return list;
  }
  return [url];
}

function isValidResp(url, resp) {
  if (!resp || !resp.ok) return false;
  const ct = (resp.headers && resp.headers.get("content-type") || "").toLowerCase();
  if (ct.indexOf("text/html") !== -1) return false;
  if (url.endsWith(".onnx")) {
    if (ct.indexOf("application/json") !== -1 || ct.indexOf("text/plain") !== -1) return false;
    const clRaw = resp.headers && resp.headers.get("content-length");
    if (clRaw) {
      const cl = Number(clRaw);
      if (Number.isFinite(cl) && cl < ONNX_MIN_VALID_BYTES) return false;
    }
  }
  return true;
}

async function fetchTimed(url, timeoutMs) {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl && timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await fetch(url, { mode: "cors", signal: ctrl ? ctrl.signal : undefined });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

const DEFAULT_ESTIMATED_MODEL_BYTES = ${DEFAULT_ONNX_ESTIMATED_BYTES};

function postProgress(voice, phase, loadedBytes, totalBytes, percent, fromCache) {
  try {
    self.postMessage({
      type: "progress",
      voice,
      phase,
      loadedBytes: loadedBytes || 0,
      totalBytes: totalBytes || 0,
      percent: Math.max(0, Math.min(100, Math.round(percent || 0))),
      fromCache: Boolean(fromCache)
    });
  } catch (_) {}
}

async function readResponseWithProgress(resp, voice, totalHint) {
  const clHeader = resp.headers && resp.headers.get("content-length");
  const parsedCl = clHeader ? Number(clHeader) : 0;
  const totalBytes = Number.isFinite(parsedCl) && parsedCl > ONNX_MIN_VALID_BYTES ? parsedCl : (totalHint || DEFAULT_ESTIMATED_MODEL_BYTES);
  if (!resp.body || typeof resp.body.getReader !== "function") {
    const buf = await resp.arrayBuffer();
    postProgress(voice, "downloading", buf.byteLength, Math.max(totalBytes, buf.byteLength), 88, false);
    return new Uint8Array(buf);
  }
  const reader = resp.body.getReader();
  const chunks = [];
  let loaded = 0;
  let lastReportedPct = 15;
  let lastReportedBytes = 0;
  postProgress(voice, "downloading", 0, totalBytes, 16, false);
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    const chunk = step.value;
    if (chunk && chunk.byteLength > 0) {
      chunks.push(chunk);
      loaded += chunk.byteLength;
      const denom = Math.max(totalBytes, loaded);
      const pct = Math.min(88, 16 + Math.round((loaded / denom) * 72));
      if (pct > lastReportedPct || loaded - lastReportedBytes >= 262144) {
        lastReportedPct = pct;
        lastReportedBytes = loaded;
        postProgress(voice, "downloading", loaded, denom, pct, false);
      }
    }
  }
  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    combined.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  postProgress(voice, "downloading", loaded, Math.max(totalBytes, loaded), 88, false);
  return combined;
}

async function fetchModelBytesStreamed(url, voice) {
  const timeoutMs = 45000;
  let cache = null;
  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(CACHE_BUCKET);
      const hit = await cache.match(url);
      if (hit && isValidResp(url, hit)) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength >= ONNX_MIN_VALID_BYTES) {
          postProgress(voice, "downloading", buf.byteLength, buf.byteLength, 88, true);
          return new Uint8Array(buf);
        }
        try { await cache.delete(url); } catch (_) {}
      } else if (hit) {
        try { await cache.delete(url); } catch (_) {}
      }
    } catch (_) {}
  }
  let lastErr = null;
  for (const cand of getCandidates(url)) {
    try {
      const net = await fetchTimed(cand, timeoutMs);
      if (!isValidResp(url, net)) continue;
      const bytes = await readResponseWithProgress(net, voice, DEFAULT_ESTIMATED_MODEL_BYTES);
      if (bytes.byteLength < ONNX_MIN_VALID_BYTES) continue;
      if (cache) {
        try {
          await cache.put(
            url,
            new Response(bytes.slice().buffer, {
              status: 200,
              headers: {
                "content-type": "application/octet-stream",
                "content-length": String(bytes.byteLength)
              }
            })
          );
        } catch (_) {}
      }
      return bytes;
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  const fallback = await fetchTimed(url, timeoutMs);
  if (!fallback.ok) throw new Error("HTTP " + fallback.status);
  return readResponseWithProgress(fallback, voice, DEFAULT_ESTIMATED_MODEL_BYTES);
}

async function fetchCached(url) {
  const timeoutMs = url.endsWith(".onnx") ? 45000 : 12000;
  let cache = null;
  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(CACHE_BUCKET);
      const hit = await cache.match(url);
      if (hit && isValidResp(url, hit)) return hit;
      if (hit) {
        try { await cache.delete(url); } catch (_) {}
      }
    } catch (_) {}
  }
  let lastErr = null;
  for (const cand of getCandidates(url)) {
    try {
      const net = await fetchTimed(cand, timeoutMs);
      if (!isValidResp(url, net)) continue;
      if (cache) {
        try { await cache.put(url, net.clone()); } catch (_) {}
      }
      return net;
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  return fetchTimed(url, timeoutMs);
}

async function ensureOrt(voiceForProgress) {
  if (self.ort) return self.ort;
  if (ortPromise) return ortPromise;
  if (voiceForProgress) {
    postProgress(voiceForProgress, "runtime", 0, DEFAULT_ESTIMATED_MODEL_BYTES, 6, false);
  }
  ortPromise = (async () => {
    let lastErr = null;
    for (const url of ORT_URLS) {
      try {
        try {
          self.importScripts(url);
        } catch (_) {
          const resp = await fetchCached(url);
          if (!resp.ok) throw new Error("HTTP " + resp.status);
          const ct = (resp.headers.get("content-type") || "").toLowerCase();
          if (ct.indexOf("text/html") !== -1) throw new Error("Unexpected HTML");
          const code = await resp.text();
          (0, eval)(code);
        }
        if (self.ort) {
          const slashIdx = url.lastIndexOf("/");
          self.ort.env.wasm.wasmPaths = slashIdx !== -1 ? url.slice(0, slashIdx + 1) : ORT_WASM_DIR;
          self.ort.env.wasm.simd = true;
          // Always use 1 WASM thread per Dedicated Worker; pthreads inside a Blob Worker
          // can hang even under COOP/COEP, while parallel single-threaded workers scale reliably.
          self.ort.env.wasm.numThreads = 1;
          if (voiceForProgress) {
            postProgress(voiceForProgress, "runtime", 0, DEFAULT_ESTIMATED_MODEL_BYTES, 15, false);
          }
          return self.ort;
        }
      } catch (e) {
        lastErr = e;
      }
    }
    ortPromise = null;
    throw lastErr || new Error("Failed to load onnxruntime-web in worker");
  })();
  return ortPromise;
}

async function fetchModelBytes(voice) {
  const mobileRel = voice === "female" ? "onnx_mobile/sa_female.onnx" : "onnx_mobile/sa.onnx";
  const studioRel = voice === "female" ? "onnx/sa_female.onnx" : "onnx/sa.onnx";
  let chosenRel = mobileRel;
  let bytes = await fetchModelBytesStreamed(HF_BASE + "/" + mobileRel, voice).catch(() => null);
  if (!bytes || bytes.byteLength < ONNX_MIN_VALID_BYTES) {
    chosenRel = studioRel;
    bytes = await fetchModelBytesStreamed(HF_BASE + "/" + studioRel, voice);
  }
  if (!bytes || bytes.byteLength < ONNX_MIN_VALID_BYTES) {
    if (typeof caches !== "undefined") {
      try {
        const c = await caches.open(CACHE_BUCKET);
        await c.delete(HF_BASE + "/" + chosenRel);
      } catch (_) {}
    }
    throw new Error("Truncated ONNX model " + chosenRel + " (" + (bytes ? bytes.byteLength : 0) + " bytes)");
  }
  return { bytes, totalBytes: bytes.byteLength, modelId: "bhrum108/sarva-dharani-kosa-tts:" + chosenRel };
}

async function getSession(voice) {
  let p = sessions.get(voice);
  if (!p) {
    p = (async () => {
      postProgress(voice, "runtime", 0, DEFAULT_ESTIMATED_MODEL_BYTES, 4, false);
      const [ort, loadedModel] = await Promise.all([ensureOrt(voice), fetchModelBytes(voice)]);
      const modelId = loadedModel.modelId;
      const totalBytes = loadedModel.totalBytes || DEFAULT_ESTIMATED_MODEL_BYTES;
      let bytes = loadedModel.bytes;
      loadedModel.bytes = null;
      postProgress(voice, "compiling", totalBytes, totalBytes, 91, false);
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all"
      });
      bytes = null;
      postProgress(voice, "compiling", totalBytes, totalBytes, 96, false);
      // Run 3-token micro warmup so WASM SIMD kernels & arena memory are hot before first click
      try {
        const warmIds = new BigInt64Array([143n, 5n, 143n]);
        const warmScales = new Float32Array([1.0, 0.25, 0.0]);
        await session.run({
          input_ids: new ort.Tensor("int64", warmIds, [1, 3]),
          scales: new ort.Tensor("float32", warmScales, [3])
        });
      } catch (_) {}
      postProgress(voice, "ready", totalBytes, totalBytes, 100, false);
      return { session, modelId };
    })();
    p.catch(() => sessions.delete(voice));
    sessions.set(voice, p);
  }
  return p;
}

function segmentRms(buf, s0, e0) {
  const s = Math.max(0, s0);
  const e = Math.min(buf.length, e0);
  if (e <= s) return 0;
  let sumSq = 0;
  for (let i = s; i < e; i++) {
    const v = buf[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / (e - s));
}

function cosineTail(buf, fadeStart, fadeEnd) {
  const s = Math.max(0, fadeStart);
  const e = Math.min(buf.length, fadeEnd);
  const len = e - s;
  if (len <= 1) return;
  for (let i = 0; i < len; i++) {
    buf[s + i] *= 0.5 * (1 + Math.cos((Math.PI * i) / (len - 1)));
  }
}

function shapeWav24k(rawWav24k, chars, rawDurs, effRate, isBareVirama, coreCharCount, headCharCount) {
  let expectedLen = chars.length * 2 + 1;
  if (chars.length === 0 || rawDurs.length !== expectedLen || rawWav24k.length === 0) {
    return { wav24k: rawWav24k, durs: rawDurs.slice() };
  }
  let wav = rawWav24k;
  let curChars = chars;
  let durs = rawDurs.map((d) => Math.max(0, Math.round(d)));
  let prefix = new Int32Array(expectedLen + 1);
  for (let i = 0; i < expectedLen; i++) prefix[i + 1] = prefix[i] + durs[i];

  if (!isBareVirama && coreCharCount > 0 && coreCharCount < curChars.length) {
    const coreEndBlankIdx = 2 * coreCharCount;
    const coreLastCh = curChars[coreCharCount - 1];
    const maxTrail = coreLastCh === INHERENT_A_CH ? 4 : 16;
    let trailFrames = Math.min(durs[coreEndBlankIdx], maxTrail);
    let cutFrame = prefix[coreEndBlankIdx] + trailFrames;
    if (coreLastCh !== INHERENT_A_CH && coreLastCh !== VIRAMA_CH && cutFrame < 14) {
      let nxtIdx = coreEndBlankIdx + 1;
      while (nxtIdx < expectedLen - 2 && cutFrame < 14) {
        const segR = segmentRms(wav, prefix[nxtIdx] * HOP_24K, prefix[nxtIdx + 1] * HOP_24K);
        if (segR < 0.055) break;
        const extra = Math.min(durs[nxtIdx], 14 - cutFrame);
        trailFrames += extra;
        cutFrame += extra;
        nxtIdx++;
      }
    }
    const cutSamples = Math.min(wav.length, cutFrame * HOP_24K);
    const sliced = wav.slice(0, cutSamples);
    const fadeSamples = Math.min(cutSamples, 2 * HOP_24K);
    cosineTail(sliced, cutSamples - fadeSamples, cutSamples);
    wav = sliced;
    curChars = curChars.slice(0, coreCharCount);
    durs = durs.slice(0, coreEndBlankIdx + 1);
    durs[coreEndBlankIdx] = trailFrames;
    expectedLen = curChars.length * 2 + 1;
    prefix = new Int32Array(expectedLen + 1);
    for (let i = 0; i < expectedLen; i++) prefix[i + 1] = prefix[i] + durs[i];
  }

  // Svara carrier: discard the unstable lone-vowel onset repetitions, keep the steady middle repetition.
  if (!isBareVirama && headCharCount > 0 && headCharCount < curChars.length && wav.length > 0) {
    const startSamples = Math.max(0, Math.min(wav.length - 1, prefix[2 * headCharCount + 1] * HOP_24K));
    const headed = wav.slice(startSamples);
    const fadeIn = Math.min(headed.length, 2 * HOP_24K);
    for (let i = 0; i < fadeIn; i++) headed[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeIn - 1)));
    wav = headed;
    curChars = curChars.slice(headCharCount);
    durs = durs.slice(2 * headCharCount);
    durs[0] = 0;
    expectedLen = curChars.length * 2 + 1;
    prefix = new Int32Array(expectedLen + 1);
    for (let i = 0; i < expectedLen; i++) prefix[i + 1] = prefix[i] + durs[i];
  }

  const lastCharIdx = curChars.length - 1;
  const lastTokenIdx = 2 * lastCharIdx + 1;
  const lastChar = curChars[lastCharIdx];

  if (isBareVirama && lastChar === INHERENT_A_CH) {
    const keepVot = Math.min(durs[lastTokenIdx], 2);
    const cutFrame = prefix[lastTokenIdx] + keepVot;
    const silentTail = 3;
    const cutSamples = Math.min(wav.length, cutFrame * HOP_24K);
    const out = new Float32Array(cutSamples + silentTail * HOP_24K);
    out.set(wav.subarray(0, cutSamples), 0);
    const fadeSamples = Math.min(cutSamples, 2 * HOP_24K);
    cosineTail(out, cutSamples - fadeSamples, cutSamples);
    durs[lastTokenIdx] = keepVot;
    durs[lastTokenIdx + 1] = silentTail;
    return { wav24k: out, durs };
  }

  if (lastChar === VIRAMA_CH) {
    const prevBlankIdx = lastTokenIdx - 1;
    const prevBlankRms = segmentRms(wav, prefix[prevBlankIdx] * HOP_24K, prefix[prevBlankIdx + 1] * HOP_24K);
    const viramaRms = segmentRms(wav, prefix[lastTokenIdx] * HOP_24K, prefix[lastTokenIdx + 1] * HOP_24K);
    if (durs[prevBlankIdx] >= 2 && prevBlankRms < 0.032 && viramaRms > 0.015) {
      const cutSamples = Math.min(wav.length, prefix[lastTokenIdx] * HOP_24K);
      const silentTail = 4;
      const out = new Float32Array(cutSamples + silentTail * HOP_24K);
      out.set(wav.subarray(0, cutSamples), 0);
      const fadeSamples = Math.min(cutSamples, 2 * HOP_24K);
      cosineTail(out, cutSamples - fadeSamples, cutSamples);
      durs[lastTokenIdx] = 0;
      durs[lastTokenIdx + 1] = silentTail;
      return { wav24k: out, durs };
    }
  }

  if (lastChar === INHERENT_A_CH) {
    const prevBlankIdx = lastTokenIdx - 1;
    const prevBlankRms = segmentRms(wav, prefix[prevBlankIdx] * HOP_24K, prefix[prevBlankIdx + 1] * HOP_24K);
    const maxHs = prevBlankRms >= 0.055
      ? Math.max(4, Math.round(13 / effRate) - durs[prevBlankIdx])
      : Math.max(9, Math.round(12 / effRate));
    if (durs[lastTokenIdx] > maxHs) {
      const cutFrame = prefix[lastTokenIdx] + maxHs;
      const cutSamples = Math.min(wav.length, cutFrame * HOP_24K);
      const silentTail = 4;
      const out = new Float32Array(cutSamples + silentTail * HOP_24K);
      out.set(wav.subarray(0, cutSamples), 0);
      const fadeSamples = Math.min(maxHs * HOP_24K, 4 * HOP_24K);
      cosineTail(out, cutSamples - fadeSamples, cutSamples);
      durs[lastTokenIdx] = maxHs;
      durs[lastTokenIdx + 1] = silentTail;
      return { wav24k: out, durs };
    }
  }

  return { wav24k: wav, durs };
}

function upsampleAndMaster(pcm24k) {
  const nRaw = pcm24k.length;
  if (nRaw === 0) return new Float32Array(0);
  const clean24 = new Float32Array(ONSET_PAD_24K + nRaw);
  let prevX = Number.isFinite(pcm24k[0]) ? pcm24k[0] : 0;
  let prevY = 0;
  let sum = 0;
  for (let i = 0; i < nRaw; i++) {
    const rawX = pcm24k[i];
    const x = Number.isFinite(rawX) ? rawX : 0;
    const y = x - prevX + 0.995 * prevY;
    prevX = x;
    prevY = y;
    clean24[ONSET_PAD_24K + i] = y;
    sum += y;
  }
  const mean = sum / nRaw;
  for (let i = 0; i < nRaw; i++) clean24[ONSET_PAD_24K + i] -= mean;

  const microFadeIn = Math.min(36, Math.floor(nRaw / 4));
  for (let i = 0; i < microFadeIn; i++) {
    clean24[ONSET_PAD_24K + i] *= 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, microFadeIn - 1)));
  }
  const fadeOut24 = Math.min(384, Math.floor(nRaw / 3));
  cosineTail(clean24, clean24.length - fadeOut24, clean24.length);

  const n24 = clean24.length;
  const n48 = n24 * 2;
  const out = new Float32Array(n48);
  const w0 = ODD_WEIGHTS[0], w1 = ODD_WEIGHTS[1], w2 = ODD_WEIGHTS[2], w3 = ODD_WEIGHTS[3];
  const w4 = ODD_WEIGHTS[4], w5 = ODD_WEIGHTS[5], w6 = ODD_WEIGHTS[6], w7 = ODD_WEIGHTS[7];
  const M = 8;
  const safeStart = Math.min(n24, M);
  const safeEnd = Math.max(safeStart, n24 - M);
  for (let n = 0; n < safeStart; n++) {
    out[2 * n] = clean24[n];
    let acc = 0;
    for (let k = 0; k < M; k++) {
      const idxL = n - k;
      const idxR = n + 1 + k;
      acc += ODD_WEIGHTS[k] * ((idxL >= 0 ? clean24[idxL] : 0) + (idxR < n24 ? clean24[idxR] : 0));
    }
    out[2 * n + 1] = acc;
  }
  for (let n = safeStart; n < safeEnd; n++) {
    out[2 * n] = clean24[n];
    out[2 * n + 1] =
      w0 * (clean24[n] + clean24[n + 1]) +
      w1 * (clean24[n - 1] + clean24[n + 2]) +
      w2 * (clean24[n - 2] + clean24[n + 3]) +
      w3 * (clean24[n - 3] + clean24[n + 4]) +
      w4 * (clean24[n - 4] + clean24[n + 5]) +
      w5 * (clean24[n - 5] + clean24[n + 6]) +
      w6 * (clean24[n - 6] + clean24[n + 7]) +
      w7 * (clean24[n - 7] + clean24[n + 8]);
  }
  for (let n = safeEnd; n < n24; n++) {
    out[2 * n] = clean24[n];
    let acc = 0;
    for (let k = 0; k < M; k++) {
      const idxL = n - k;
      const idxR = n + 1 + k;
      acc += ODD_WEIGHTS[k] * ((idxL >= 0 ? clean24[idxL] : 0) + (idxR < n24 ? clean24[idxR] : 0));
    }
    out[2 * n + 1] = acc;
  }

  let peak = 0;
  for (let i = 0; i < n48; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  if (Number.isFinite(peak) && peak > 1e-5) {
    const scale = peak >= 0.065 ? (PEAK_TARGET / peak) : Math.min(PEAK_TARGET / peak, MAX_NORM_GAIN);
    for (let i = 0; i < n48; i++) out[i] *= scale;
  }
  return out;
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  const id = msg.id;
  try {
    if (msg.type === "warmup") {
      const { modelId } = await getSession(msg.voice);
      self.postMessage({ id, ok: true, modelId });
      return;
    }
    if (msg.type === "infer") {
      const [ort, { session, modelId }] = await Promise.all([ensureOrt(), getSession(msg.voice)]);
      const ids = new BigInt64Array(msg.interleavedBuffer);
      const lenScale = typeof msg.lengthScale === "number" && msg.lengthScale > 0 ? msg.lengthScale : (1.0 / msg.effRate);
      const scales = new Float32Array([lenScale, 0.25, 0.0]);
      const inputIdsTensor = new ort.Tensor("int64", ids, [1, ids.length]);
      const scalesTensor = new ort.Tensor("float32", scales, [3]);
      let outputs = null;
      let shaped;
      try {
        outputs = await session.run({
          input_ids: inputIdsTensor,
          scales: scalesTensor
        });
        const wavName = session.outputNames[0] || "waveform";
        const durName = session.outputNames[1] || "durations";
        const wavOut = outputs[wavName].data;
        const durTensor = outputs[durName];
        const rawDurs = durTensor && durTensor.data ? Array.from(durTensor.data, (v) => Number(v)) : [];
        shaped = shapeWav24k(
          wavOut,
          msg.validChars,
          rawDurs,
          msg.effRate,
          Boolean(msg.isBareVirama),
          Number(msg.coreCharCount || 0),
          Number(msg.headCharCount || 0)
        );
      } finally {
        try { inputIdsTensor.dispose && inputIdsTensor.dispose(); } catch {}
        try { scalesTensor.dispose && scalesTensor.dispose(); } catch {}
        if (outputs) {
          for (const k of Object.keys(outputs)) {
            try { outputs[k] && outputs[k].dispose && outputs[k].dispose(); } catch {}
          }
        }
      }
      const clause48k = upsampleAndMaster(shaped.wav24k);
      self.postMessage(
        { id, ok: true, pcm48kBuffer: clause48k.buffer, shapedDurs: shaped.durs, modelId },
        [clause48k.buffer]
      );
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
`;
}

function createWorkerSlot(): OnnxWorkerSlot | null {
  if (workerFailed || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }

  const slotIndex = nextWorkerSlotIndex++;
  try {
    const blob = new Blob([buildWorkerSource()], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    const worker = new Worker(blobUrl);
    let blobUrlRevoked = false;
    const revokeBlobUrlOnce = () => {
      if (blobUrlRevoked) return;
      blobUrlRevoked = true;
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore
      }
    };
    const revokeTimer = setTimeout(revokeBlobUrlOnce, 10_000);
    if (typeof (revokeTimer as unknown as { unref?: () => void })?.unref === 'function') {
      (revokeTimer as unknown as { unref: () => void }).unref();
    }
    let nextMsgId = 1;
    const pending = new Map<
      number,
      { resolve: (val: unknown) => void; reject: (err: Error) => void }
    >();
    const voiceInitPromises = new Map<'male' | 'female', Promise<string>>();

    const slot: OnnxWorkerSlot = {
      index: slotIndex,
      client: null as unknown as OnnxWorkerClient,
      busy: false,
      readyVoices: new Set<'male' | 'female'>(),
      warmingVoices: voiceInitPromises,
      terminated: false,
    };

    const teardownWorker = (reason: string, permanentFailure: boolean) => {
      if (slot.terminated) return;
      slot.terminated = true;
      slot.busy = false;
      const poolIdx = workerPool.indexOf(slot);
      if (poolIdx !== -1) {
        workerPool.splice(poolIdx, 1);
      }
      slot.readyVoices.clear();
      voiceInitPromises.clear();
      if (permanentFailure) {
        if (workerPool.length === 0) {
          workerFailed = true;
        } else {
          // A secondary worker crashed (e.g. memory pressure): cap pool sizes so healthy worker(s) continue
          const safeLen = Math.max(1, workerPool.length);
          maxPoolSlotsAllowed = Math.min(maxPoolSlotsAllowed, safeLen);
          maxExportPoolSlotsAllowed = Math.min(maxExportPoolSlotsAllowed, safeLen);
        }
      }
      for (const [, p] of pending) {
        p.reject(new Error(reason));
      }
      pending.clear();
      try {
        worker.terminate();
      } catch {
        // ignore
      }
      revokeBlobUrlOnce();
      drainInferenceQueue();
    };

    const terminate = () => {
      teardownWorker('Worker terminated', false);
    };

    worker.onmessage = (ev: MessageEvent) => {
      revokeBlobUrlOnce();
      const data = ev.data as {
        type?: string;
        voice?: 'male' | 'female';
        phase?: BrowserOnnxLoadPhase;
        loadedBytes?: number;
        totalBytes?: number;
        percent?: number;
        fromCache?: boolean;
        id?: number;
        ok?: boolean;
        error?: string;
        modelId?: string;
        pcm48kBuffer?: ArrayBuffer;
        shapedDurs?: number[];
      };
      if (data && data.type === 'progress' && (data.voice === 'male' || data.voice === 'female')) {
        const phase: BrowserOnnxLoadPhase = data.phase || 'downloading';
        if (phase === 'ready') {
          updateBrowserOnnxProgress(data.voice, {
            status: 'ready',
            phase: 'ready',
            loadedBytes: data.loadedBytes,
            totalBytes: data.totalBytes,
            percent: 100,
            fromCache: data.fromCache,
            error: null,
          });
        } else {
          updateBrowserOnnxProgress(data.voice, {
            status: 'loading',
            phase,
            loadedBytes: data.loadedBytes,
            totalBytes: data.totalBytes,
            percent: data.percent,
            fromCache: data.fromCache,
            error: null,
          });
        }
        return;
      }
      if (typeof data?.id !== 'number') return;
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      if (!data.ok) {
        entry.reject(new Error(data.error || 'Worker ONNX error'));
        return;
      }
      if (data.pcm48kBuffer) {
        entry.resolve({
          clause48k: new Float32Array(data.pcm48kBuffer),
          shapedDurs: data.shapedDurs || [],
          modelId: data.modelId || 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
        } satisfies WorkerInferResponse);
      } else {
        entry.resolve(data.modelId || 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx');
      }
    };

    worker.onerror = (err) => {
      teardownWorker(err.message || 'Worker crashed', true);
    };

    slot.client = {
      warmup(voice: 'male' | 'female'): Promise<string> {
        if (slot.terminated) {
          return Promise.reject(new Error('Worker terminated'));
        }
        let p = voiceInitPromises.get(voice);
        if (!p) {
          p = new Promise<string>((resolve, reject) => {
            const id = nextMsgId++;
            pending.set(id, {
              resolve: (val) => {
                const modelId = String(val);
                slot.readyVoices.add(voice);
                readyVoices.add(voice);
                activeModelIds.set(voice, modelId);
                setBrowserOnnxStatus(voice, 'ready');
                resolve(modelId);
                drainInferenceQueue();
              },
              reject: (e) => {
                voiceInitPromises.delete(voice);
                reject(e);
              },
            });
            worker.postMessage({ id, type: 'warmup', voice });
          });
          voiceInitPromises.set(voice, p);
        }
        return p;
      },
      infer(params): Promise<WorkerInferResponse> {
        if (slot.terminated) {
          return Promise.reject(new Error('Worker terminated'));
        }
        return new Promise<WorkerInferResponse>((resolve, reject) => {
          const id = nextMsgId++;
          const copy = new BigInt64Array(params.interleaved);
          pending.set(id, {
            resolve: (val) => {
              const res = val as WorkerInferResponse;
              slot.readyVoices.add(params.voice);
              readyVoices.add(params.voice);
              activeModelIds.set(params.voice, res.modelId);
              setBrowserOnnxStatus(params.voice, 'ready');
              resolve(res);
            },
            reject,
          });
          worker.postMessage(
            {
              id,
              type: 'infer',
              voice: params.voice,
              interleavedBuffer: copy.buffer,
              effRate: params.effRate,
              lengthScale: params.lengthScale,
              validChars: params.validChars,
              isBareVirama: params.isBareVirama,
              coreCharCount: params.coreCharCount ?? 0,
              headCharCount: params.headCharCount ?? 0,
            },
            [copy.buffer]
          );
        });
      },
      terminate,
    };

    workerPool.push(slot);
    return slot;
  } catch {
    if (workerPool.length === 0) {
      workerFailed = true;
    } else {
      const safeLen = Math.max(1, workerPool.length);
      maxPoolSlotsAllowed = Math.min(maxPoolSlotsAllowed, safeLen);
      maxExportPoolSlotsAllowed = Math.min(maxExportPoolSlotsAllowed, safeLen);
    }
    return null;
  }
}

function getOrCreatePrimaryWorkerSlot(): OnnxWorkerSlot | null {
  if (workerFailed || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  const existing = workerPool.find((s) => !s.terminated);
  if (existing) {
    return existing;
  }
  return createWorkerSlot();
}

function spawnAndWarmWorkerPoolToTarget(voice: 'male' | 'female', targetCap: number): void {
  if (workerFailed || !readyVoices.has(voice) || targetCap <= 1) return;
  while (workerPool.filter((s) => !s.terminated).length < targetCap) {
    const created = createWorkerSlot();
    if (!created) break;
  }
  for (let i = 1; i < workerPool.length; i++) {
    const slot = workerPool[i];
    if (!slot || slot.terminated || slot.readyVoices.has(voice) || slot.warmingVoices.has(voice)) {
      continue;
    }
    void slot.client.warmup(voice).catch(() => {
      slot.client.terminate();
    });
  }
}

/**
 * Lazily spawns and warms secondary Dedicated ONNX Workers (up to `getBrowserOnnxPoolCapacity()`)
 * ONLY after the primary worker has cached the model in CacheStorage (zero extra network downloads).
 * Enables parallel multi-core ONNX synthesis so continuous recitation runs faster than real-time.
 */
export function warmSecondaryOnnxWorkers(voice: 'male' | 'female' = 'male'): void {
  if (workerFailed || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return;
  }
  const capacity = getBrowserOnnxPoolCapacity();
  if (capacity <= 1) return;

  if (readyVoices.has(voice)) {
    spawnAndWarmWorkerPoolToTarget(voice, capacity);
    return;
  }

  const inflight = warmupInflightPromises.get(voice);
  if (inflight) {
    void inflight.then((ok) => {
      if (ok) spawnAndWarmWorkerPoolToTarget(voice, getBrowserOnnxPoolCapacity());
    });
  }
}

/**
 * Spawns and warms burst Dedicated ONNX Workers (up to `getBrowserOnnxExportPoolCapacity()`,
 * typically 3..8 workers on desktop) directly from Browser CacheStorage (0 extra network bytes)
 * so full-Dhāraṇī audio export saturates all available CPU cores concurrently.
 */
export function warmOnnxWorkersForExport(
  voice: 'male' | 'female' = 'male',
  desiredCount?: number
): number {
  if (burstReleaseTimer !== null) {
    clearTimeout(burstReleaseTimer);
    burstReleaseTimer = null;
  }
  if (workerFailed || typeof window === 'undefined' || typeof Worker === 'undefined') {
    return 1;
  }
  const maxCap = getBrowserOnnxExportPoolCapacity();
  const targetCap =
    typeof desiredCount === 'number' && desiredCount > 0
      ? Math.max(1, Math.min(maxCap, Math.floor(desiredCount)))
      : maxCap;
  if (targetCap <= 1) return 1;

  if (readyVoices.has(voice)) {
    spawnAndWarmWorkerPoolToTarget(voice, targetCap);
    return targetCap;
  }

  const inflight = warmupInflightPromises.get(voice);
  if (inflight) {
    void inflight.then((ok) => {
      if (ok) {
        spawnAndWarmWorkerPoolToTarget(
          voice,
          Math.max(1, Math.min(getBrowserOnnxExportPoolCapacity(), targetCap))
        );
      }
    });
  }
  return targetCap;
}

/**
 * Releases excess burst export workers back down to the normal playback pool capacity
 * after an idle cooldown so RAM stays low during ordinary reading.
 */
export function releaseBurstOnnxExportWorkers(idleDelayMs = 15_000): void {
  if (burstReleaseTimer !== null) {
    clearTimeout(burstReleaseTimer);
    burstReleaseTimer = null;
  }
  if (typeof setTimeout === 'undefined') return;

  const reclaim = () => {
    burstReleaseTimer = null;
    if (inferenceQueue.length > 0) {
      // Pool is still busy; retry later
      burstReleaseTimer = setTimeout(reclaim, Math.max(3000, idleDelayMs));
      if (typeof (burstReleaseTimer as unknown as { unref?: () => void })?.unref === 'function') {
        (burstReleaseTimer as unknown as { unref: () => void }).unref();
      }
      return;
    }
    const keepCount = getBrowserOnnxPoolCapacity();
    for (let i = workerPool.length - 1; i >= keepCount; i--) {
      const slot = workerPool[i];
      if (slot && !slot.terminated && !slot.busy) {
        slot.client.terminate();
      }
    }
  };

  burstReleaseTimer = setTimeout(reclaim, Math.max(0, idleDelayMs));
  if (typeof (burstReleaseTimer as unknown as { unref?: () => void })?.unref === 'function') {
    (burstReleaseTimer as unknown as { unref: () => void }).unref();
  }
}

async function ensureOrtLoaded(): Promise<OrtGlobal> {
  if (typeof window === 'undefined') {
    throw new Error('Browser ONNX engine requires window environment');
  }
  const win = window as unknown as { ort?: OrtGlobal; crossOriginIsolated?: boolean };
  if (win.ort) {
    return win.ort;
  }
  if (ortLoadPromise) {
    return ortLoadPromise;
  }

  ortLoadPromise = (async () => {
    let lastError: unknown = null;
    const origin = window.location?.origin || '';
    const allowProxy = hasSameOriginEdgeProxy();
    const candidateUrls = ORT_CDN_URLS.filter((u) => allowProxy || !u.startsWith('/')).map((u) =>
      u.startsWith('/') && origin ? `${origin}${u}` : u
    );
    for (const src of candidateUrls) {
      try {
        await new Promise<void>((resolve, reject) => {
          const script = document.createElement('script');
          script.src = src;
          script.async = true;
          script.crossOrigin = 'anonymous';
          script.onload = () => resolve();
          script.onerror = () => reject(new Error(`Failed to load ${src}`));
          document.head.appendChild(script);
        });
        if (win.ort) {
          const slashIdx = src.lastIndexOf('/');
          win.ort.env.wasm.wasmPaths = slashIdx !== -1 ? src.slice(0, slashIdx + 1) : ORT_WASM_DIR;
          win.ort.env.wasm.simd = true;
          win.ort.env.wasm.numThreads = 1;
          return win.ort;
        }
      } catch (err) {
        lastError = err;
      }
    }
    ortLoadPromise = null;
    throw lastError instanceof Error ? lastError : new Error('Unable to load onnxruntime-web');
  })();

  return ortLoadPromise;
}

async function getSanskritVocab(): Promise<StudioVocabSpec> {
  if (!vocabPromise) {
    vocabPromise = (async () => {
      const res = await fetchWithPersistentCache(`${HF_MODEL_CDN_BASE}/vocabs.json`);
      if (!res.ok) {
        vocabPromise = null;
        throw new Error(`Failed to load vocabs.json (${res.status})`);
      }
      const json = (await res.json()) as {
        languages: Record<string, StudioVocabSpec>;
      };
      return json.languages.sa;
    })();
  }
  return vocabPromise;
}

async function readMainThreadModelResponse(
  res: Response,
  voice: 'male' | 'female'
): Promise<Uint8Array> {
  const clRaw = res.headers?.get('content-length');
  const parsedCl = clRaw ? Number(clRaw) : 0;
  const totalBytes =
    Number.isFinite(parsedCl) && parsedCl > ONNX_MIN_VALID_BYTES
      ? parsedCl
      : DEFAULT_ONNX_ESTIMATED_BYTES;
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = await res.arrayBuffer();
    updateBrowserOnnxProgress(voice, {
      status: 'loading',
      phase: 'downloading',
      loadedBytes: buf.byteLength,
      totalBytes: Math.max(totalBytes, buf.byteLength),
      percent: 88,
    });
    return new Uint8Array(buf);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  updateBrowserOnnxProgress(voice, {
    status: 'loading',
    phase: 'downloading',
    loadedBytes: 0,
    totalBytes,
    percent: 16,
  });
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    const chunk = step.value;
    if (chunk && chunk.byteLength > 0) {
      chunks.push(chunk);
      loaded += chunk.byteLength;
      const denom = Math.max(totalBytes, loaded);
      const pct = Math.min(88, 16 + Math.round((loaded / denom) * 72));
      updateBrowserOnnxProgress(voice, {
        status: 'loading',
        phase: 'downloading',
        loadedBytes: loaded,
        totalBytes: denom,
        percent: pct,
      });
    }
  }
  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    combined.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  updateBrowserOnnxProgress(voice, {
    status: 'loading',
    phase: 'downloading',
    loadedBytes: loaded,
    totalBytes: Math.max(totalBytes, loaded),
    percent: 88,
  });
  return combined;
}

async function getOrLoadSession(voice: 'male' | 'female'): Promise<{
  session: OrtSession;
  modelId: string;
}> {
  const mobileRel =
    voice === 'female' ? 'onnx_mobile/sa_female.onnx' : 'onnx_mobile/sa.onnx';
  const studioRel = voice === 'female' ? 'onnx/sa_female.onnx' : 'onnx/sa.onnx';

  let sessPromise = sessionCache.get(voice);
  if (!sessPromise) {
    sessPromise = (async () => {
      updateBrowserOnnxProgress(voice, {
        status: 'loading',
        phase: 'runtime',
        loadedBytes: 0,
        totalBytes: DEFAULT_ONNX_ESTIMATED_BYTES,
        percent: 4,
        error: null,
      });
      // Download model bytes in parallel with loading ONNX Runtime script (eliminates sequential waterfall)
      const fetchModelPromise = (async () => {
        let chosenRel = mobileRel;
        let res = await fetchWithPersistentCache(`${HF_MODEL_CDN_BASE}/${mobileRel}`).catch(
          () => null
        );
        if (!res || !res.ok) {
          chosenRel = studioRel;
          res = await fetchWithPersistentCache(`${HF_MODEL_CDN_BASE}/${studioRel}`);
        }
        if (!res.ok) {
          throw new Error(`Failed to download ONNX model ${chosenRel} (${res.status})`);
        }
        const bytes = await readMainThreadModelResponse(res, voice);
        if (bytes.byteLength < ONNX_MIN_VALID_BYTES) {
          if (typeof window !== 'undefined' && 'caches' in window) {
            try {
              const c = await window.caches.open(CACHE_BUCKET);
              await c.delete(`${HF_MODEL_CDN_BASE}/${chosenRel}`);
            } catch {
              // ignore cache cleanup error
            }
          }
          throw new Error(`Truncated ONNX model ${chosenRel} (${bytes.byteLength} bytes)`);
        }
        return { bytes, totalBytes: bytes.byteLength, chosenRel };
      })();

      const [ort, loadedModel] = await Promise.all([
        ensureOrtLoaded().then((loadedOrt) => {
          updateBrowserOnnxProgress(voice, {
            status: 'loading',
            phase: 'runtime',
            percent: 15,
          });
          return loadedOrt;
        }),
        fetchModelPromise,
      ]);
      const chosenRel = loadedModel.chosenRel;
      let modelBytes: Uint8Array | null = loadedModel.bytes;
      (loadedModel as { bytes: Uint8Array | null }).bytes = null;
      updateBrowserOnnxProgress(voice, {
        status: 'loading',
        phase: 'compiling',
        loadedBytes: loadedModel.totalBytes,
        totalBytes: loadedModel.totalBytes,
        percent: 91,
      });
      const session = await ort.InferenceSession.create(modelBytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      modelBytes = null;
      updateBrowserOnnxProgress(voice, {
        status: 'loading',
        phase: 'compiling',
        loadedBytes: loadedModel.totalBytes,
        totalBytes: loadedModel.totalBytes,
        percent: 96,
      });
      // Run 3-token micro warmup so WASM SIMD kernels are compiled before user interaction
      try {
        const warmIds = new BigInt64Array([143n, 5n, 143n]);
        const warmScales = new Float32Array([1.0, 0.25, 0.0]);
        await session.run({
          input_ids: new ort.Tensor('int64', warmIds, [1, 3]),
          scales: new ort.Tensor('float32', warmScales, [3]),
        });
      } catch {
        // Ignore warmup glitch if any
      }
      const modelId = `bhrum108/sarva-dharani-kosa-tts:${chosenRel}`;
      readyVoices.add(voice);
      activeModelIds.set(voice, modelId);
      setBrowserOnnxStatus(voice, 'ready');
      return { session, modelId };
    })();
    sessPromise.catch(() => {
      sessionCache.delete(voice);
      readyVoices.delete(voice);
    });
    sessionCache.set(voice, sessPromise);
  }

  const loaded = await sessPromise;
  readyVoices.add(voice);
  setBrowserOnnxStatus(voice, 'ready');
  return loaded;
}

/**
 * Returns true if the ONNX Runtime Web session for `voice` is already downloaded and compiled in RAM.
 */
export function isBrowserOnnxReady(voice: 'male' | 'female' = 'male'): boolean {
  return readyVoices.has(voice);
}

export function getBrowserOnnxOrtUrls(): readonly string[] {
  return ORT_CDN_URLS;
}

export function getBrowserOnnxAssetCandidateUrls(url: string): string[] {
  return buildCandidateUrls(url);
}

let keepAliveSent = false;

export function sendHfKeepAliveBeacon(): void {
  if (keepAliveSent || typeof window === 'undefined' || typeof fetch === 'undefined') {
    return;
  }
  const initialHost = (window.location?.hostname || '').toLowerCase();
  const initialIsStaticHf = initialHost.endsWith('.static.hf.space');
  const initialIsLocal = initialHost === 'localhost' || initialHost === '127.0.0.1';
  // On Cloudflare Pages origins (e.g. sarvakosa.com / *.pages.dev), `.github/workflows/hf-keepalive.yml`
  // keeps both Hugging Face Spaces warm every 30 min at 0 Cloudflare Worker quota cost.
  if (initialHost && !initialIsStaticHf && !initialIsLocal) {
    return;
  }
  keepAliveSent = true;

  const fetchHealthWithTimeout = async (
    url: string,
    extraInit?: RequestInit,
    timeoutMs = 10_000
  ): Promise<Response> => {
    if (typeof AbortController === 'undefined') {
      return fetch(url, { method: 'GET', cache: 'no-store', ...extraInit });
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { method: 'GET', cache: 'no-store', ...extraInit, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  const fireKeepAlive = async () => {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') {
      return;
    }
    const ts = Date.now();
    const host = (window.location?.hostname || '').toLowerCase();
    const isStaticHf = host.endsWith('.static.hf.space');

    if (isStaticHf) {
      void fetchHealthWithTimeout(`${HF_TTS_API_BASE_URL}/api/health?keepalive=${ts}`, {
        mode: 'cors',
      }).catch(() => {});
    }
  };

  // Immediate warmup ping on Static HF Space entry so HF Neural TTS API Space is hot before user clicks Play
  const bootTimer = setTimeout(() => {
    void fireKeepAlive().catch(() => {});
  }, 120);
  if (typeof (bootTimer as unknown as { unref?: () => void })?.unref === 'function') {
    (bootTimer as unknown as { unref: () => void }).unref();
  }

  // Periodic 20-minute keep-alive while the user keeps the study page open on HF Static Space
  const timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    void fireKeepAlive().catch(() => {});
  }, 20 * 60 * 1000);

  if (typeof (timer as unknown as { unref?: () => void })?.unref === 'function') {
    (timer as unknown as { unref: () => void }).unref();
  }
}

/**
 * Pre-downloads and compiles the ONNX model in the background Dedicated Worker (or fallback main thread)
 * so that when the user clicks Play, zero download or WASM JIT compilation delay occurs.
 */
export async function warmupBrowserOnnxVits(voice: 'male' | 'female' = 'male'): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (readyVoices.has(voice)) {
    setBrowserOnnxStatus(voice, 'ready');
    return true;
  }
  const existing = warmupInflightPromises.get(voice);
  if (existing) {
    return existing;
  }

  sendHfKeepAliveBeacon();
  setBrowserOnnxStatus(voice, 'loading');

  const task = (async (): Promise<boolean> => {
    try {
      const vocabReq = getSanskritVocab();
      // Attach a noop catch while worker initializes so an early vocab failure never causes unhandled rejection
      vocabReq.catch(() => {});

      const primarySlot = getOrCreatePrimaryWorkerSlot();
      let workerReady = false;
      if (primarySlot) {
        try {
          await primarySlot.client.warmup(voice);
          workerReady = true;
        } catch {
          // Transient worker/CDN error should fall back cleanly to main-thread session loader
          primarySlot.client.terminate();
        }
      }

      if (workerReady) {
        await vocabReq;
      } else {
        await Promise.all([vocabReq, getOrLoadSession(voice)]);
      }

      readyVoices.add(voice);
      setBrowserOnnxStatus(voice, 'ready');
      return true;
    } catch {
      if (!readyVoices.has(voice)) {
        setBrowserOnnxStatus(voice, 'error');
      }
      return false;
    }
  })();

  warmupInflightPromises.set(voice, task);
  void task.finally(() => {
    if (warmupInflightPromises.get(voice) === task) {
      warmupInflightPromises.delete(voice);
    }
  });
  return task;
}

/**
 * Waits up to `timeoutMs` for the ONNX session to finish loading; resolves `false` on timeout.
 */
export async function waitForBrowserOnnxReady(
  voice: 'male' | 'female' = 'male',
  timeoutMs = 7500
): Promise<boolean> {
  if (readyVoices.has(voice)) return true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const ok = await Promise.race<boolean>([
      warmupBrowserOnnxVits(voice),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    return ok;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function trimAsciiWs(s: string): string {
  return s.replace(ASCII_WS_TRIM_RE, '');
}

/**
 * Conditions an individual Devanāgarī word token for Classical Sanskrit Śikṣā pronunciation:
 * - Appends `VITS_INHERENT_A_MARKER` (`\u200a`) whenever the word ends on a bare Devanāgarī
 *   consonant (or consonant + Nukta `़`), guaranteeing full realization of final short `a`
 *   (`चिप` -> `चिप\u200a` = "ci-pa", `हुनुप` -> `हुनुप\u200a` = "hu-nu-pa", `प` -> `प\u200a` = "pa").
 * - Leaves overt vowel signs (`ा..ौ`, `ृ..ॣ`), Anusvāra (`ं`), Visarga (`ः`), Candrabindu (`ँ`),
 *   and Virāma (`्`, e.g. `फट्`, `ओम्`, `सम्यक्`) untouched.
 */
export function conditionDevanagariWordForVits(word: string): string {
  const clean = trimAsciiWs(word).replace(/\u200a+/g, '');
  if (!clean) return '';

  const trailingMatch = clean.match(TRAILING_PUNCT_RE);
  const core = trailingMatch ? clean.slice(0, clean.length - trailingMatch[0].length) : clean;
  const suffixPunct = trailingMatch ? trailingMatch[0] : '';
  if (!core) return clean;

  const chars = Array.from(core);
  const last = chars[chars.length - 1];
  const secondLast = chars.length >= 2 ? chars[chars.length - 2] : '';

  const endsWithBareConsonant =
    DEVA_CONSONANTS.has(last) || (last === '\u093c' && DEVA_CONSONANTS.has(secondLast));

  if (endsWithBareConsonant) {
    return `${core}${VITS_INHERENT_A_MARKER}${suffixPunct}`;
  }
  return `${core}${suffixPunct}`;
}

function splitClauseIntoBreathChunks(
  vitsText: string,
  endPauseMs: number
): Array<{ vitsText: string; pauseMs: number; isBareVirama?: boolean }> {
  const words = trimAsciiWs(vitsText).split(ASCII_WS_SPLIT_RE).filter(Boolean);
  if (words.length <= MAX_WORDS_PER_VITS_CHUNK && vitsText.length <= MAX_CHARS_PER_VITS_CHUNK) {
    return [{ vitsText: words.join(' '), pauseMs: endPauseMs }];
  }

  const chunks: Array<{ vitsText: string; pauseMs: number; isBareVirama?: boolean }> = [];
  let currentWords: string[] = [];
  let currentLen = 0;

  for (const w of words) {
    const nextLen = currentLen === 0 ? w.length : currentLen + 1 + w.length;
    if (
      currentWords.length > 0 &&
      (currentWords.length >= MAX_WORDS_PER_VITS_CHUNK || nextLen > MAX_CHARS_PER_VITS_CHUNK)
    ) {
      chunks.push({
        vitsText: currentWords.join(' '),
        pauseMs: 0,
      });
      currentWords = [w];
      currentLen = w.length;
    } else {
      currentWords.push(w);
      currentLen = nextLen;
    }
  }

  if (currentWords.length > 0) {
    chunks.push({
      vitsText: currentWords.join(' '),
      pauseMs: endPauseMs,
    });
  }

  return chunks;
}

export function normalizeSikshaDevanagari(
  rawText: string,
  isSingleSyllable: boolean
): {
  clauses: Array<{
    vitsText: string;
    pauseMs: number;
    isBareVirama?: boolean;
    hadLongVocalic?: boolean;
  }>;
} {
  const cleanedInput = trimAsciiWs(rawText).replace(/\u200a+/g, '');
  const hasDeva = /[\u0900-\u097F]/.test(cleanedInput);
  const rawDeva = (hasDeva ? cleanedInput : iastToDevanagari(cleanedInput)).normalize('NFC');
  const hadLongVocalic =
    /[ॠॄॡॣṝḹṜḸ]/.test(cleanedInput) || /[ॠॄॡॣ]/.test(rawDeva);

  let deva = rawDeva
    .replace(/[\u0951-\u0954\u1cd0-\u1cff\u200c\u200d\ufeff]/g, '')
    .replace(/ॐ/g, 'ओम्')
    .replace(/ॠ/g, 'ऋ')
    .replace(/ॄ/g, 'ृ')
    .replace(/ऌ/g, 'लृ')
    .replace(/ॡ/g, 'लृ')
    .replace(/ॢ/g, '्लृ')
    .replace(/ॣ/g, '्लृ');

  if (isSingleSyllable) {
    let single = trimAsciiWs(deva.replace(/ऽ+/g, '').replace(/[-–—]+/g, ' '));
    if (!single) {
      return { clauses: [{ vitsText: 'अ', pauseMs: 0 }] };
    }
    // Isolated vowelless consonant cell in 34x14 matrix (e.g. 'क्', 'क्ष्'):
    // synthesize consonant + `\u200a` and window strictly to the consonant burst before `\u200a` vowel onset.
    if (BARE_VIRAMA_SYLLABLE_RE.test(single)) {
      const withoutFinalVirama = single.slice(0, -1);
      return {
        clauses: [
          {
            vitsText: `${withoutFinalVirama}${VITS_INHERENT_A_MARKER}`,
            pauseMs: 0,
            isBareVirama: true,
          },
        ],
      };
    }
    // Siddhaṃ Chapters 8–15 phonotactic *a-kāra* onset prosthesis:
    // Word-initial Repha + consonant ('र्क..र्क्न', 阿勒迦～阿勒迦那) and velar/palatal/retroflex nasal + homorganic stop
    // ('ङ्क..ङ्कै', 阿盎迦) never occur word-initially in Sanskrit corpus and require traditional prosthetic 'अ'.
    if (
      !ASCII_WS_SPLIT_RE.test(single) &&
      /^(?:र\u094d[\u0915-\u0939]|[ङञण]\u094d[\u0915-\u0928])/u.test(single)
    ) {
      single = `अ${single}`;
    }
    const conditionedSingle = single
      .split(ASCII_WS_SPLIT_RE)
      .filter(Boolean)
      .map(conditionDevanagariWordForVits)
      .join(' ');
    return {
      clauses: [
        hadLongVocalic
          ? { vitsText: conditionedSingle, pauseMs: 0, hadLongVocalic: true }
          : { vitsText: conditionedSingle, pauseMs: 0 },
      ],
    };
  }

  // Elided Avagraha ('सोऽहम्' -> 'सो हम्') and compound hyphens ('सर्व-बुद्ध' -> 'सर्व बुद्ध')
  deva = deva.replace(/[ \t]*ऽ+[ \t]*/g, ' ').replace(/[-–—]+/g, ' ');
  const parts = deva.split(/(॥|।|\|\||\|)/);
  const rawClauses: Array<{ vitsText: string; pauseMs: number }> = [];
  let cur = '';

  for (const p of parts) {
    const ps = trimAsciiWs(p);
    if (!ps) continue;
    if (ps === '॥' || ps === '||') {
      if (trimAsciiWs(cur)) {
        rawClauses.push({ vitsText: trimAsciiWs(cur), pauseMs: 165 });
        cur = '';
      } else if (rawClauses.length > 0) {
        rawClauses[rawClauses.length - 1].pauseMs = 165;
      }
    } else if (ps === '।' || ps === '|') {
      if (trimAsciiWs(cur)) {
        rawClauses.push({ vitsText: trimAsciiWs(cur), pauseMs: 95 });
        cur = '';
      } else if (rawClauses.length > 0) {
        rawClauses[rawClauses.length - 1].pauseMs = Math.max(
          rawClauses[rawClauses.length - 1].pauseMs,
          95
        );
      }
    } else {
      cur = cur ? `${cur} ${ps}` : ps;
    }
  }
  if (trimAsciiWs(cur)) {
    rawClauses.push({ vitsText: trimAsciiWs(cur), pauseMs: 0 });
  }

  const finalClauses: Array<{ vitsText: string; pauseMs: number; isBareVirama?: boolean }> = [];
  for (const cl of rawClauses) {
    const conditionedWords = cl.vitsText
      .split(ASCII_WS_SPLIT_RE)
      .filter(Boolean)
      .map(conditionDevanagariWordForVits)
      .join(' ');
    const breathChunks = splitClauseIntoBreathChunks(conditionedWords, cl.pauseMs);
    for (const bc of breathChunks) {
      finalClauses.push(bc);
    }
  }

  return {
    clauses:
      finalClauses.length > 0
        ? finalClauses
        : [{ vitsText: conditionDevanagariWordForVits(deva) || 'अ', pauseMs: 0 }],
  };
}

/**
 * Builds prosodic Daṇḍa (`।`) conditioning + Guru/Laghu `lengthScale` for isolated single-syllable
 * VITS inference so 1-token / 2-token syllables (`उ`, `ऊ`, `ऐ`, `खृ`, `तु`, `वि`, `ठो`, `चौ`, `हं`, `अँ`)
 * never suffer VITS stochastic duration collapse, and can be sliced cleanly before `' ।'` via `coreCharCount`.
 */
/**
 * Isolated Svara carrier table: `[totalRepeats, headRepeats]` per voice and conditioned Devanāgarī vowel.
 *
 * VITS cannot articulate a *lone* vowel cleanly: the first ~60 ms is a mis-aligned open vowel that glides
 * into the target (`उ` → "ao-u", `इ`/`ई` → near-identical blurred `i`). Repeating the vowel (`उउउउ ।`) lets the
 * duration predictor settle on one steady articulation; the first `headRepeats` repetitions are discarded
 * and only the next one (plus its trailing blank) is played. Values were selected by sweeping
 * (repeats, head) per voice and minimising F1/F2 drift of the retained segment (see
 * `tests/unit/test_svara_carrier_stability.py`).
 */
export const SVARA_CARRIER_TABLE: Record<'male' | 'female', Record<string, [number, number]>> = {
  male: {
    'अ': [2, 1], 'आ': [2, 1], 'इ': [2, 1], 'ई': [2, 1], 'उ': [5, 2], 'ऊ': [4, 1],
    'ऋ': [5, 2], 'लृ': [5, 2], 'ए': [3, 2], 'ओ': [5, 2], 'औ': [2, 1], 'अः': [5, 3],
    'अँ': [5, 3],
  },
  female: {
    'अ': [2, 1], 'आ': [4, 1], 'इ': [2, 1], 'ई': [2, 1], 'उ': [3, 1], 'ऊ': [3, 2],
    'ऋ': [3, 2], 'लृ': [5, 2], 'ए': [4, 2], 'ऐ': [2, 1], 'ओ': [2, 1], 'औ': [2, 1],
    'अं': [2, 1], 'अः': [4, 1], 'अँ': [3, 2],
  },
};

export const SVARA_CARRIER_LS_HRASVA = 1.8;
export const SVARA_CARRIER_LS_GURU = 3.0;

export function getSvaraCarrierSpec(
  voice: 'male' | 'female',
  clean: string
): { repeats: number; head: number } | null {
  const hit = SVARA_CARRIER_TABLE[voice]?.[clean];
  return hit ? { repeats: hit[0], head: hit[1] } : null;
}

export function buildSingleSyllableProsodicPlan(
  conditionedVitsText: string,
  isBareVirama = false,
  hadLongVocalic = false,
  voice: 'male' | 'female' = 'male'
): {
  inferenceText: string;
  useProsodicSlice: boolean;
  baseLengthScale: number;
  carrierRepeats?: number;
  carrierHead?: number;
} {
  const clean = trimAsciiWs(conditionedVitsText);
  if (!clean || isBareVirama || /[।॥]/.test(clean) || ASCII_WS_SPLIT_RE.test(clean)) {
    return {
      inferenceText: clean,
      useProsodicSlice: false,
      baseLengthScale: 1.0,
    };
  }

  const isStandaloneGuruVowel =
    /^[आईऊएऐओऔ]$/u.test(clean) || (hadLongVocalic && (clean === 'ऋ' || clean === 'लृ'));
  const isStandaloneHrasvaVowel =
    /^[अइउऋ]$/u.test(clean) || (!hadLongVocalic && clean === 'लृ');
  const isGuruSyllable =
    hadLongVocalic || /[ाीूेैोौंःँ]|\u094d$/u.test(clean);

  const carrier = getSvaraCarrierSpec(voice, clean);
  if (carrier) {
    return {
      inferenceText: `${clean.repeat(carrier.repeats)} ।`,
      useProsodicSlice: true,
      // The retained steady repetition is short at lengthScale 1.0; stretch it so Hrasva (Laghu) and
      // Dīrgha (Guru) vowels keep an audible length contrast.
      baseLengthScale: isStandaloneGuruVowel || isGuruSyllable ? SVARA_CARRIER_LS_GURU : SVARA_CARRIER_LS_HRASVA,
      carrierRepeats: carrier.repeats,
      carrierHead: carrier.head,
    };
  }

  let baseLengthScale = 0.95;
  if (isStandaloneGuruVowel) {
    baseLengthScale = 1.35;
  } else if (isStandaloneHrasvaVowel) {
    baseLengthScale = 1.08;
  } else if (isGuruSyllable) {
    baseLengthScale = 1.15;
  }

  return {
    inferenceText: `${clean} ।`,
    useProsodicSlice: true,
    baseLengthScale,
  };
}

function computeSegmentRms(buf: Float32Array, startSample: number, endSample: number): number {
  const s = Math.max(0, startSample);
  const e = Math.min(buf.length, endSample);
  if (e <= s) return 0;
  let sumSq = 0;
  for (let i = s; i < e; i++) {
    const v = buf[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / (e - s));
}

function applyRaisedCosineTail(buf: Float32Array, fadeStart: number, fadeEnd: number): void {
  const s = Math.max(0, fadeStart);
  const e = Math.min(buf.length, fadeEnd);
  const len = e - s;
  if (len <= 1) return;
  for (let i = 0; i < len; i++) {
    const w = 0.5 * (1 + Math.cos((Math.PI * i) / (len - 1)));
    buf[s + i] *= w;
  }
}

/**
 * Uses the exact VITS `durations` alignment tensor (`1 frame = 256 samples @ 24kHz`) to:
 * 0. When `coreCharCount > 0`, slice out prosodic conditioning suffix (`' ।'`) cleanly after the core syllable.
 * 1. Window bare Virāma matrix cells (`क्..ह्`) strictly to their consonant release burst.
 * 2. Suppress post-stop Virāma vowel epenthesis (`फट्` -> crisp `"phaṭ"`, never `"pha-ṭa"`),
 *    while preserving continuous nasal codas (`ओम्` -> full `[mː]` resonance).
 * 3. Cap utterance-final `\u200a` short-`a` duration to Laghu (~11 frames) so `cipa` / `hunupa` / `ka`
 *    never over-lengthen into Dīrgha `ā`.
 */
export function shapeVitsWaveform24kWithDurations(
  rawWav24k: Float32Array,
  chars: string[],
  rawDurs: number[],
  effRate = 1.0,
  isBareVirama = false,
  coreCharCount = 0,
  headCharCount = 0
): { wav24k: Float32Array; durs: number[] } {
  let expectedLen = chars.length * 2 + 1;
  if (chars.length === 0 || rawDurs.length !== expectedLen || rawWav24k.length === 0) {
    return { wav24k: rawWav24k, durs: rawDurs.slice() };
  }

  let wav = rawWav24k;
  let curChars = chars;
  let durs = rawDurs.map((d) => Math.max(0, Math.round(d)));
  let prefixFrames = new Int32Array(expectedLen + 1);
  for (let i = 0; i < expectedLen; i++) {
    prefixFrames[i + 1] = prefixFrames[i] + durs[i];
  }

  // 0. Slice off prosodic Daṇḍa conditioning suffix (' ।') strictly before space token `2 * coreCharCount + 1`
  if (!isBareVirama && coreCharCount > 0 && coreCharCount < curChars.length) {
    const coreEndBlankIdx = 2 * coreCharCount;
    const coreLastChar = curChars[coreCharCount - 1];
    const maxTrailFrames = coreLastChar === VITS_INHERENT_A_MARKER ? 4 : 16;
    let trailFrames = Math.min(durs[coreEndBlankIdx], maxTrailFrames);
    let cutFrame = prefixFrames[coreEndBlankIdx] + trailFrames;
    if (coreLastChar !== VITS_INHERENT_A_MARKER && coreLastChar !== '\u094d' && cutFrame < 14) {
      let nxtIdx = coreEndBlankIdx + 1;
      while (nxtIdx < expectedLen - 2 && cutFrame < 14) {
        const segR = computeSegmentRms(
          wav,
          prefixFrames[nxtIdx] * VITS_HOP_LENGTH_24K,
          prefixFrames[nxtIdx + 1] * VITS_HOP_LENGTH_24K
        );
        if (segR < 0.055) break;
        const extra = Math.min(durs[nxtIdx], 14 - cutFrame);
        trailFrames += extra;
        cutFrame += extra;
        nxtIdx++;
      }
    }
    const cutSamples = Math.min(wav.length, cutFrame * VITS_HOP_LENGTH_24K);
    const sliced = wav.slice(0, cutSamples);
    const fadeSamples = Math.min(cutSamples, 2 * VITS_HOP_LENGTH_24K);
    applyRaisedCosineTail(sliced, cutSamples - fadeSamples, cutSamples);
    wav = sliced;
    curChars = curChars.slice(0, coreCharCount);
    durs = durs.slice(0, coreEndBlankIdx + 1);
    durs[coreEndBlankIdx] = trailFrames;
    expectedLen = curChars.length * 2 + 1;
    prefixFrames = new Int32Array(expectedLen + 1);
    for (let i = 0; i < expectedLen; i++) {
      prefixFrames[i + 1] = prefixFrames[i] + durs[i];
    }
  }

  // Svara carrier: discard the unstable lone-vowel onset repetitions, keep the steady middle repetition.
  if (!isBareVirama && headCharCount > 0 && headCharCount < curChars.length && wav.length > 0) {
    const startSamples = Math.max(
      0,
      Math.min(wav.length - 1, prefixFrames[2 * headCharCount + 1] * VITS_HOP_LENGTH_24K)
    );
    const headed = wav.slice(startSamples);
    const fadeIn = Math.min(headed.length, 2 * VITS_HOP_LENGTH_24K);
    for (let i = 0; i < fadeIn; i++) {
      headed[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeIn - 1)));
    }
    wav = headed;
    curChars = curChars.slice(headCharCount);
    durs = durs.slice(2 * headCharCount);
    durs[0] = 0;
    expectedLen = curChars.length * 2 + 1;
    prefixFrames = new Int32Array(expectedLen + 1);
    for (let i = 0; i < expectedLen; i++) {
      prefixFrames[i + 1] = prefixFrames[i] + durs[i];
    }
  }

  const lastCharIdx = curChars.length - 1;
  const lastTokenIdx = 2 * lastCharIdx + 1;
  const lastChar = curChars[lastCharIdx];

  // 1. Bare Virāma matrix cell (e.g. 'क्'): keep strictly consonant closure + release burst
  if (isBareVirama && lastChar === VITS_INHERENT_A_MARKER) {
    const keepVotFrames = Math.min(durs[lastTokenIdx], 2);
    const cutFrame = prefixFrames[lastTokenIdx] + keepVotFrames;
    const silentTailFrames = 3;
    const cutSamples = Math.min(wav.length, cutFrame * VITS_HOP_LENGTH_24K);
    const out = new Float32Array(cutSamples + silentTailFrames * VITS_HOP_LENGTH_24K);
    out.set(wav.subarray(0, cutSamples), 0);
    const fadeSamples = Math.min(cutSamples, 2 * VITS_HOP_LENGTH_24K);
    applyRaisedCosineTail(out, cutSamples - fadeSamples, cutSamples);
    durs[lastTokenIdx] = keepVotFrames;
    durs[lastTokenIdx + 1] = silentTailFrames;
    return { wav24k: out, durs };
  }

  // 2. Utterance-final Virāma epenthesis suppression ('फट्', 'सम्यक्', 'तत्')
  if (lastChar === '\u094d') {
    const prevBlankIdx = lastTokenIdx - 1;
    const blankStart = prefixFrames[prevBlankIdx] * VITS_HOP_LENGTH_24K;
    const blankEnd = prefixFrames[prevBlankIdx + 1] * VITS_HOP_LENGTH_24K;
    const viramaStart = prefixFrames[lastTokenIdx] * VITS_HOP_LENGTH_24K;
    const viramaEnd = prefixFrames[lastTokenIdx + 1] * VITS_HOP_LENGTH_24K;

    const prevBlankRms = computeSegmentRms(wav, blankStart, blankEnd);
    const viramaRms = computeSegmentRms(wav, viramaStart, viramaEnd);

    // Oral stop closure has silent blank (< 0.032 RMS) followed by spurious voiced epenthesis on '्';
    // nasal codas ('ओम्') have voiced blank (~0.09 RMS) and are preserved intact.
    if (durs[prevBlankIdx] >= 2 && prevBlankRms < 0.032 && viramaRms > 0.015) {
      const cutSamples = Math.min(wav.length, viramaStart);
      const silentTailFrames = 4;
      const out = new Float32Array(cutSamples + silentTailFrames * VITS_HOP_LENGTH_24K);
      out.set(wav.subarray(0, cutSamples), 0);
      const fadeSamples = Math.min(cutSamples, 2 * VITS_HOP_LENGTH_24K);
      applyRaisedCosineTail(out, cutSamples - fadeSamples, cutSamples);
      durs[lastTokenIdx] = 0;
      durs[lastTokenIdx + 1] = silentTailFrames;
      return { wav24k: out, durs };
    }
  }

  // 3. Utterance-final `\u200a` Laghu duration cap (prevents short `a` from sounding like long `ā`)
  if (lastChar === VITS_INHERENT_A_MARKER) {
    const prevBlankIdx = lastTokenIdx - 1;
    const blankStart = prefixFrames[prevBlankIdx] * VITS_HOP_LENGTH_24K;
    const blankEnd = prefixFrames[prevBlankIdx + 1] * VITS_HOP_LENGTH_24K;
    const prevBlankRms = computeSegmentRms(wav, blankStart, blankEnd);

    const maxHsFrames =
      prevBlankRms >= 0.055
        ? Math.max(4, Math.round(13 / effRate) - durs[prevBlankIdx])
        : Math.max(9, Math.round(12 / effRate));

    if (durs[lastTokenIdx] > maxHsFrames) {
      const cutFrame = prefixFrames[lastTokenIdx] + maxHsFrames;
      const cutSamples = Math.min(wav.length, cutFrame * VITS_HOP_LENGTH_24K);
      const silentTailFrames = 4;
      const out = new Float32Array(cutSamples + silentTailFrames * VITS_HOP_LENGTH_24K);
      out.set(wav.subarray(0, cutSamples), 0);
      const fadeSamples = Math.min(
        maxHsFrames * VITS_HOP_LENGTH_24K,
        4 * VITS_HOP_LENGTH_24K
      );
      applyRaisedCosineTail(out, cutSamples - fadeSamples, cutSamples);
      durs[lastTokenIdx] = maxHsFrames;
      durs[lastTokenIdx + 1] = silentTailFrames;
      return { wav24k: out, durs };
    }
  }

  return { wav24k: wav, durs };
}

/**
 * 24kHz -> 48kHz Mastering Pipeline:
 * 1. 1-pole high-pass DC blocker + mean removal at 24kHz.
 * 2. Ultra-short 1.5ms micro-ramp + 10ms clean zero pre-pad (`ONSET_PAD_SAMPLES_24K`) so initial
 *    palatal/plosive bursts (`च` in `cipa`, `क`, `त`, `प`) are 100% preserved without onset clipping.
 * 3. 31-tap symmetric Kaiser half-band polyphase 2x FIR upsampler to 48,000 Hz.
 * 4. Peak normalization to -1.0 dBFS (with max-gain guard against floor noise amplification).
 */
export function upsample24kTo48kAndMaster(pcm24k: Float32Array): Float32Array {
  const nRaw = pcm24k.length;
  if (nRaw === 0) return new Float32Array(0);

  // 1. DC blocker at 24kHz: y[n] = x[n] - x[n-1] + 0.995 * y[n-1]
  const clean24 = new Float32Array(ONSET_PAD_SAMPLES_24K + nRaw);
  let prevX = Number.isFinite(pcm24k[0]) ? pcm24k[0] : 0;
  let prevY = 0;
  let sum = 0;
  for (let i = 0; i < nRaw; i++) {
    const rawX = pcm24k[i];
    const x = Number.isFinite(rawX) ? rawX : 0;
    const y = x - prevX + 0.995 * prevY;
    prevX = x;
    prevY = y;
    clean24[ONSET_PAD_SAMPLES_24K + i] = y;
    sum += y;
  }
  const mean = sum / nRaw;
  for (let i = 0; i < nRaw; i++) {
    clean24[ONSET_PAD_SAMPLES_24K + i] -= mean;
  }

  // 2. Micro 1.5ms (36 samples @ 24kHz) attack after the 10ms zero pre-pad + 16ms tail release
  const microFadeIn = Math.min(36, Math.floor(nRaw / 4));
  for (let i = 0; i < microFadeIn; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, microFadeIn - 1)));
    clean24[ONSET_PAD_SAMPLES_24K + i] *= w;
  }
  const fadeOut24 = Math.min(Math.round(0.016 * SOURCE_SAMPLE_RATE), Math.floor(nRaw / 3));
  applyRaisedCosineTail(clean24, clean24.length - fadeOut24, clean24.length);

  // 3. 31-tap polyphase half-band FIR 2x upsampler (24kHz -> 48kHz)
  const n24 = clean24.length;
  const n48 = n24 * 2;
  const out = new Float32Array(n48);
  const M = HALFBAND_ODD_WEIGHTS.length; // 8

  for (let n = 0; n < n24; n++) {
    out[2 * n] = clean24[n];
    let acc = 0;
    for (let k = 0; k < M; k++) {
      const idxLeft = n - k;
      const idxRight = n + 1 + k;
      const sLeft = idxLeft >= 0 ? clean24[idxLeft] : 0;
      const sRight = idxRight < n24 ? clean24[idxRight] : 0;
      acc += HALFBAND_ODD_WEIGHTS[k] * (sLeft + sRight);
    }
    out[2 * n + 1] = acc;
  }

  // 4. Peak normalize to -1.0 dBFS with floor-hiss amplification guard
  let peak = 0;
  for (let i = 0; i < n48; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  if (Number.isFinite(peak) && peak > 1e-5) {
    const scale =
      peak >= 0.065 ? PEAK_TARGET_LINEAR / peak : Math.min(PEAK_TARGET_LINEAR / peak, 14.0);
    for (let i = 0; i < n48; i++) {
      out[i] *= scale;
    }
  }
  return out;
}

export interface AcousticChunkSpan {
  speechStartSec: number;
  speechEndSec: number;
  charCount: number;
}

/**
 * Extracts exact per-word acoustic `[speechStartSec, speechEndSec]` spans at 48kHz directly from
 * the VITS `durations` alignment tensor so karaoke syllable highlighting locks onto each spoken word.
 */
function extractWordSpansFromDurations(
  chars: string[],
  durs: number[],
  chunkStartSample48k: number,
  clauseLen48k: number
): AcousticChunkSpan[] {
  const expectedLen = chars.length * 2 + 1;
  if (chars.length === 0 || durs.length !== expectedLen) return [];

  const samplesPerFrame48k = VITS_HOP_LENGTH_24K * 2; // 512 samples @ 48kHz
  const baseOffset48k = chunkStartSample48k + ONSET_PAD_SAMPLES_24K * 2;
  const prefixFrames = new Int32Array(expectedLen + 1);
  for (let i = 0; i < expectedLen; i++) {
    prefixFrames[i + 1] = prefixFrames[i] + Math.max(0, durs[i]);
  }

  const spans: AcousticChunkSpan[] = [];
  let wordFirstChar = -1;
  let wordVisibleChars = 0;

  const flushWord = (lastCharIdx: number) => {
    if (wordFirstChar < 0 || lastCharIdx < wordFirstChar) return;
    const firstTokenIdx = 2 * wordFirstChar + 1;
    // Include trailing blank of final character (often carries vowel release in VITS)
    const endTokenExclusive = Math.min(expectedLen, 2 * lastCharIdx + 3);
    const startSample = Math.min(
      chunkStartSample48k + clauseLen48k,
      baseOffset48k + prefixFrames[firstTokenIdx] * samplesPerFrame48k
    );
    const endSample = Math.min(
      chunkStartSample48k + clauseLen48k,
      baseOffset48k + prefixFrames[endTokenExclusive] * samplesPerFrame48k
    );
    const speechStartSec = startSample / TARGET_SAMPLE_RATE;
    const speechEndSec = Math.max(speechStartSec + 0.045, endSample / TARGET_SAMPLE_RATE);
    spans.push({
      speechStartSec,
      speechEndSec,
      charCount: Math.max(1, wordVisibleChars),
    });
    wordFirstChar = -1;
    wordVisibleChars = 0;
  };

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === ' ') {
      flushWord(i - 1);
    } else {
      if (wordFirstChar < 0) wordFirstChar = i;
      if (ch !== VITS_INHERENT_A_MARKER) {
        wordVisibleChars++;
      }
    }
  }
  flushWord(chars.length - 1);
  return spans;
}

function parseDurationsTensor(tensor?: OrtTensor): number[] {
  if (!tensor || !tensor.data) return [];
  const data = tensor.data;
  const out = new Array<number>(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = Number(data[i]);
  }
  return out;
}

export async function synthesizePcmWithBrowserOnnxVits(
  text: string,
  voice: 'male' | 'female' = 'male',
  rate = 1.0,
  isSingleSyllable = false,
  priority: 'high' | 'low' = 'high',
  signal?: AbortSignal
): Promise<{
  pcm48k: Float32Array;
  durationSec: number;
  model: string;
  chunkSpans: AcousticChunkSpan[];
}> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  let primarySlot = getOrCreatePrimaryWorkerSlot();
  let vocab: StudioVocabSpec;
  let fallbackOrt: OrtGlobal | null = null;
  let fallbackSession: OrtSession | null = null;
  let resolvedModelId =
    activeModelIds.get(voice) ||
    (voice === 'female'
      ? 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa_female.onnx'
      : 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx');

  if (primarySlot) {
    try {
      const [v, mId] = await Promise.all([
        getSanskritVocab(),
        primarySlot.readyVoices.has(voice)
          ? Promise.resolve(resolvedModelId)
          : primarySlot.client.warmup(voice),
      ]);
      vocab = v;
      resolvedModelId = mId;
    } catch {
      primarySlot.client.terminate();
      primarySlot = null;
      const [ort, v, loaded] = await Promise.all([
        ensureOrtLoaded(),
        getSanskritVocab(),
        getOrLoadSession(voice),
      ]);
      fallbackOrt = ort;
      vocab = v;
      fallbackSession = loaded.session;
      resolvedModelId = loaded.modelId;
    }
  } else {
    const [ort, v, loaded] = await Promise.all([
      ensureOrtLoaded(),
      getSanskritVocab(),
      getOrLoadSession(voice),
    ]);
    fallbackOrt = ort;
    vocab = v;
    fallbackSession = loaded.session;
    resolvedModelId = loaded.modelId;
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  const effRate = Math.max(0.5, Math.min(2.0, rate));
  const { clauses } = normalizeSikshaDevanagari(text, isSingleSyllable);
  const c2i = vocab.char_to_id;
  const blankId = BigInt(vocab.blank_id ?? 143);

  const preparedClauses = clauses.map((cl) => {
    const coreCleaned = trimAsciiWs(
      cl.vitsText.replace(/[\u0951-\u0954\u1cd0-\u1cff\u200c\u200d\ufeff]/g, '').toLowerCase()
    );
    const prosodicPlan = isSingleSyllable
      ? buildSingleSyllableProsodicPlan(
          coreCleaned,
          Boolean(cl.isBareVirama),
          Boolean(cl.hadLongVocalic),
          voice
        )
      : { inferenceText: coreCleaned, useProsodicSlice: false, baseLengthScale: 1.0 };

    const coreValidChars: string[] = [];
    for (const ch of coreCleaned) {
      if (ch in c2i) {
        coreValidChars.push(ch);
      }
    }

    const cleaned = prosodicPlan.inferenceText;
    const validChars: string[] = [];
    const rawIds: bigint[] = [];
    for (const ch of cleaned) {
      if (ch in c2i) {
        validChars.push(ch);
        rawIds.push(BigInt(c2i[ch]));
      }
    }
    if (rawIds.length === 0) {
      validChars.push(' ');
      rawIds.push(BigInt(c2i[' '] ?? vocab.pad_id ?? 0));
    }

    const carrierReps = prosodicPlan.carrierRepeats ?? 0;
    const carrierHead = prosodicPlan.carrierHead ?? 0;
    const coreCharCount =
      prosodicPlan.useProsodicSlice &&
      coreValidChars.length > 0 &&
      coreValidChars.length < validChars.length
        ? carrierReps > 0
          ? coreValidChars.length * (carrierHead + 1)
          : coreValidChars.length
        : 0;
    const headCharCount =
      coreCharCount > 0 && carrierReps > 0 ? coreValidChars.length * carrierHead : 0;
    const effectiveLengthScale = prosodicPlan.baseLengthScale / effRate;

    const interleaved = new BigInt64Array(rawIds.length * 2 + 1);
    interleaved[0] = blankId;
    for (let i = 0; i < rawIds.length; i++) {
      interleaved[2 * i + 1] = rawIds[i];
      interleaved[2 * i + 2] = blankId;
    }

    return {
      cl,
      cleaned,
      validChars,
      coreCharCount,
      headCharCount,
      effectiveLengthScale,
      interleaved,
    };
  });

  // Schedule all breath clauses into the priority worker-pool dispatcher so multi-clause verses
  // run concurrently across parallel Dedicated Workers while preserving deterministic order.
  const clauseOutputs = await Promise.all(
    preparedClauses.map((prep) =>
      scheduleInference(
        voice,
        async (assignedSlot) => {
          const inferStartMs = nowPerfMs();
          if (assignedSlot && !assignedSlot.terminated) {
            try {
              const workerOut = await assignedSlot.client.infer({
                voice,
                interleaved: prep.interleaved,
                effRate,
                lengthScale: prep.effectiveLengthScale,
                validChars: prep.validChars,
                isBareVirama: Boolean(prep.cl.isBareVirama),
                coreCharCount: prep.coreCharCount,
                headCharCount: prep.headCharCount,
              });
              resolvedModelId = workerOut.modelId;
              if (!isSingleSyllable) {
                recordObservedOnnxRtf(nowPerfMs() - inferStartMs, workerOut.clause48k.length);
              }
              return {
                clause48k: workerOut.clause48k,
                shapedDurs: workerOut.shapedDurs,
              };
            } catch {
              assignedSlot.client.terminate();
            }
          }

          if (!fallbackOrt || !fallbackSession) {
            const [ort, loaded] = await Promise.all([
              ensureOrtLoaded(),
              getOrLoadSession(voice),
            ]);
            fallbackOrt = ort;
            fallbackSession = loaded.session;
            resolvedModelId = loaded.modelId;
          }

          const scales = new Float32Array([prep.effectiveLengthScale, 0.25, 0.0]);
          const inputIdsTensor = new fallbackOrt.Tensor('int64', prep.interleaved, [
            1,
            prep.interleaved.length,
          ]);
          const scalesTensor = new fallbackOrt.Tensor('float32', scales, [3]);
          const feeds: Record<string, OrtTensor> = {
            input_ids: inputIdsTensor,
            scales: scalesTensor,
          };
          let outputs: Record<string, OrtTensor> | null = null;
          try {
            outputs = await fallbackSession.run(feeds);
            const wavName = fallbackSession.outputNames[0] || 'waveform';
            const durName = fallbackSession.outputNames[1] || 'durations';
            const wavOut = outputs[wavName].data as Float32Array;
            const rawDurs = parseDurationsTensor(outputs[durName]);
            const { wav24k, durs } = shapeVitsWaveform24kWithDurations(
              wavOut,
              prep.validChars,
              rawDurs,
              effRate,
              Boolean(prep.cl.isBareVirama),
              prep.coreCharCount,
              prep.headCharCount
            );
            const clause48k = upsample24kTo48kAndMaster(wav24k);
            if (!isSingleSyllable) {
              recordObservedOnnxRtf(nowPerfMs() - inferStartMs, clause48k.length);
            }
            return {
              clause48k,
              shapedDurs: durs,
            };
          } finally {
            try {
              inputIdsTensor.dispose?.();
            } catch {
              // ignore
            }
            try {
              scalesTensor.dispose?.();
            } catch {
              // ignore
            }
            if (outputs) {
              for (const key of Object.keys(outputs)) {
                try {
                  outputs[key]?.dispose?.();
                } catch {
                  // ignore
                }
              }
            }
          }
        },
        priority,
        signal
      )
    )
  );

  if (signal?.aborted) {
    throw createAbortError();
  }

  const pcmParts: Float32Array[] = [];
  const chunkSpans: AcousticChunkSpan[] = [];
  let totalSamples = 0;

  for (let cIdx = 0; cIdx < preparedClauses.length; cIdx++) {
    const prep = preparedClauses[cIdx];
    const { clause48k, shapedDurs } = clauseOutputs[cIdx];
    const chunkStartSample = totalSamples;
    const spanChars =
      prep.coreCharCount > 0
        ? prep.validChars.slice(prep.headCharCount, prep.coreCharCount)
        : prep.validChars;
    const wordSpans = extractWordSpansFromDurations(
      spanChars,
      shapedDurs,
      chunkStartSample,
      clause48k.length
    );

    if (wordSpans.length > 0) {
      for (const ws of wordSpans) {
        chunkSpans.push(ws);
      }
    } else {
      const nSamps = clause48k.length;
      const maxLeadTrim = Math.min(Math.floor(nSamps * 0.25), Math.round(0.11 * TARGET_SAMPLE_RATE));
      const maxTailTrim = Math.min(Math.floor(nSamps * 0.3), Math.round(0.16 * TARGET_SAMPLE_RATE));
      let onsetIdx = 0;
      while (onsetIdx < maxLeadTrim && Math.abs(clause48k[onsetIdx]) < 0.022) {
        onsetIdx++;
      }
      let offsetIdx = nSamps - 1;
      while (offsetIdx > nSamps - 1 - maxTailTrim && Math.abs(clause48k[offsetIdx]) < 0.022) {
        offsetIdx--;
      }
      const speechStartSec = (chunkStartSample + onsetIdx) / TARGET_SAMPLE_RATE;
      const speechEndSec = Math.max(
        speechStartSec + 0.06,
        (chunkStartSample + Math.max(onsetIdx + 1, offsetIdx)) / TARGET_SAMPLE_RATE
      );
      const charCount = Math.max(
        1,
        prep.cleaned.replace(ASCII_WS_SPLIT_RE, '').replace(/\u200a/g, '').length
      );
      chunkSpans.push({ speechStartSec, speechEndSec, charCount });
    }

    pcmParts.push(clause48k);
    totalSamples += clause48k.length;

    if (prep.cl.pauseMs > 0 && cIdx < preparedClauses.length - 1) {
      const pauseSamps = Math.round(((prep.cl.pauseMs / effRate) / 1000) * TARGET_SAMPLE_RATE);
      if (pauseSamps > 0) {
        const silence = new Float32Array(pauseSamps);
        pcmParts.push(silence);
        totalSamples += pauseSamps;
      }
    }
  }

  const finalPcm = new Float32Array(Math.max(480, totalSamples));
  let offset = 0;
  for (const part of pcmParts) {
    finalPcm.set(part, offset);
    offset += part.length;
  }

  return {
    pcm48k: finalPcm,
    durationSec: finalPcm.length / TARGET_SAMPLE_RATE,
    model: resolvedModelId,
    chunkSpans,
  };
}

export async function synthesizeWithBrowserOnnxVits(
  ctx: BaseAudioContext,
  text: string,
  voice: 'male' | 'female' = 'male',
  rate = 1.0,
  isSingleSyllable = false,
  priority: 'high' | 'low' = 'high',
  signal?: AbortSignal
): Promise<{
  audioBuffer: AudioBuffer;
  pcm48k: Float32Array;
  durationSec: number;
  model: string;
  chunkSpans: AcousticChunkSpan[];
}> {
  const res = await synthesizePcmWithBrowserOnnxVits(
    text,
    voice,
    rate,
    isSingleSyllable,
    priority,
    signal
  );

  const audioBuffer = ctx.createBuffer(1, res.pcm48k.length, TARGET_SAMPLE_RATE);
  audioBuffer.getChannelData(0).set(res.pcm48k);

  return {
    audioBuffer,
    ...res,
  };
}
