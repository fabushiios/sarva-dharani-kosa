/**
 * src/services/audio/chineseKokoroOnnxEngine.ts
 *
 * Zero-Backend Browser-Side 48,000 Hz Classical Chinese Buddhist Sutra Neural TTS Engine.
 * Runs `onnx-community/Kokoro-82M-v1.1-zh-ONNX` (Apache 2.0, StyleTTS2 + iSTFTNet @ 24,000 Hz)
 * directly in a Dedicated Web Worker via `onnxruntime-web` (WebGPU when available, automatic
 * WebAssembly SIMD fallback), fed exclusively with our authoritative 5-layer Buddhist Sutra G2P
 * phoneme tokens (`src/core/chinese/buddhistG2p.ts`) so every ancient Chinese character, Buddhist
 *审音 term (`般若 bō rě`, `南無 nā mó`, `迦葉 jiā shè`), and CBETA rare transliteration glyph is
 * synthesized with exact accuracy — followed by 31-tap Kaiser polyphase half-band 48 kHz mastering.
 */

import {
  analyzeBuddhistChineseG2p,
  ensureUnihanPinyinLoaded,
  type BuddhistG2pResult,
} from '../../core/chinese/buddhistG2p';
import { HALFBAND_ODD_WEIGHTS } from './browserOnnxTtsEngine';

export const ZH_KOKORO_HF_BASE =
  'https://huggingface.co/onnx-community/Kokoro-82M-v1.1-zh-ONNX/resolve/main';
export const ZH_KOKORO_CHINA_MIRROR_BASE =
  'https://hf-mirror.com/onnx-community/Kokoro-82M-v1.1-zh-ONNX/resolve/main';

const CACHE_BUCKET = 'sarva-han-kokoro-onnx-v1';
const SOURCE_SAMPLE_RATE = 24000;
const TARGET_SAMPLE_RATE = 48000;
const STYLE_DIM = 256;
const PEAK_TARGET_LINEAR = 0.8912509381337456; // -1.0 dBFS
const ONNX_MIN_VALID_BYTES = 50_000_000; // Kokoro ONNX checkpoints are >= 120 MB
const VOICE_MIN_VALID_BYTES = 100_000; // Voice style .bin files are 522,240 bytes (510 * 256 * 4)

const ORT_ALL_CDN_URLS = [
  '/ort-cdn/ort.all.min.js',
  'https://registry.npmmirror.com/onnxruntime-web/1.20.1/files/dist/ort.all.min.js',
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.all.min.js',
  'https://unpkg.com/onnxruntime-web@1.20.1/dist/ort.all.min.js',
  '/ort-cdn/ort.min.js',
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.min.js',
];

const ORT_WASM_DIR = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';

export type HanKokoroVoiceId = 'zm_010' | 'zf_001' | 'zm_009' | 'zf_094';

export interface HanKokoroVoiceOption {
  id: HanKokoroVoiceId;
  label: string;
  shortLabel: string;
  gender: 'male' | 'female';
  description: string;
}

export const HAN_KOKORO_VOICES: ReadonlyArray<HanKokoroVoiceOption> = Object.freeze([
  {
    id: 'zm_010',
    label: '沉稳男声（经典诵读推荐）',
    shortLabel: '沉稳男声',
    gender: 'male',
    description: 'Kokoro v1.1-zh 官方精选男声，沉静端庄，适合长篇大藏经讽诵',
  },
  {
    id: 'zf_001',
    label: '温润女声（经典诵读推荐）',
    shortLabel: '温润女声',
    gender: 'female',
    description: 'Kokoro v1.1-zh 官方精选女声，清净柔和，咬字明晰',
  },
  {
    id: 'zm_009',
    label: '厚重男声（法会庄严）',
    shortLabel: '厚重男声',
    gender: 'male',
    description: '低沉稳健，适合《金刚经》《华严经》《法华经》庄严讽诵',
  },
  {
    id: 'zf_094',
    label: '清朗女声（明晰跟读）',
    shortLabel: '清朗女声',
    gender: 'female',
    description: '清晰透亮，适合《心经》《阿弥陀经》逐句学习跟诵',
  },
]);

export type KokoroEngineStatus = 'idle' | 'downloading' | 'compiling' | 'ready' | 'error';

export interface KokoroLoadProgress {
  status: KokoroEngineStatus;
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  backend?: 'webgpu' | 'wasm';
  modelRel?: string;
  error?: string | null;
}

export interface KokoroSynthesisResult {
  pcm48k: Float32Array;
  sampleRate: number;
  durationSec: number;
  g2p: BuddhistG2pResult;
  modelId: string;
  backend: 'webgpu' | 'wasm';
}

type ProgressListener = (progress: KokoroLoadProgress) => void;

const progressListeners = new Set<ProgressListener>();
let currentProgress: KokoroLoadProgress = {
  status: 'idle',
  loadedBytes: 0,
  totalBytes: 0,
  percent: 0,
  error: null,
};

function emitProgress(patch: Partial<KokoroLoadProgress>): void {
  currentProgress = { ...currentProgress, ...patch };
  for (const listener of progressListeners) {
    try {
      listener(currentProgress);
    } catch {
      // ignore listener errors
    }
  }
}

export function getChineseKokoroProgress(): KokoroLoadProgress {
  return currentProgress;
}

export function subscribeChineseKokoroProgress(listener: ProgressListener): () => void {
  progressListeners.add(listener);
  return () => {
    progressListeners.delete(listener);
  };
}

export function isChineseKokoroReady(): boolean {
  return currentProgress.status === 'ready';
}

/**
 * Checks whether the Kokoro-82M-v1.1-zh ONNX model is already cached in Browser CacheStorage
 * so the UI can indicate instant zero-download availability.
 */
export async function hasCachedChineseKokoroModel(): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) return false;
  try {
    const cache = await window.caches.open(CACHE_BUCKET);
    for (const rel of ['onnx/model_fp16.onnx', 'onnx/model_quantized.onnx']) {
      const hit = await cache.match(`${ZH_KOKORO_HF_BASE}/${rel}`);
      if (hit && hit.ok) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function hasSameOriginEdgeProxy(): boolean {
  if (typeof window === 'undefined' || !window.location?.origin) return false;
  const host = (window.location.hostname || '').toLowerCase();
  return Boolean(host) && !host.endsWith('.static.hf.space');
}

function buildKokoroWorkerSource(): string {
  const weightsJson = JSON.stringify(Array.from(HALFBAND_ODD_WEIGHTS));
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const allowProxy = hasSameOriginEdgeProxy();
  const resolvedOrtUrls = ORT_ALL_CDN_URLS.filter((u) => allowProxy || !u.startsWith('/')).map((u) =>
    u.startsWith('/') && origin ? `${origin}${u}` : u
  );

  return `
"use strict";
const PAGE_ORIGIN = ${JSON.stringify(origin)};
const ALLOW_SAME_ORIGIN_PROXY = ${allowProxy ? 'true' : 'false'};
const HF_BASE = ${JSON.stringify(ZH_KOKORO_HF_BASE)};
const HF_MIRROR = ${JSON.stringify(ZH_KOKORO_CHINA_MIRROR_BASE)};
const ORT_URLS = ${JSON.stringify(resolvedOrtUrls)};
const ORT_WASM_DIR = ${JSON.stringify(ORT_WASM_DIR)};
const CACHE_BUCKET = ${JSON.stringify(CACHE_BUCKET)};
const ODD_WEIGHTS = new Float64Array(${weightsJson});
const STYLE_DIM = ${STYLE_DIM};
const PEAK_TARGET = ${PEAK_TARGET_LINEAR};
const ONNX_MIN_BYTES = ${ONNX_MIN_VALID_BYTES};
const VOICE_MIN_BYTES = ${VOICE_MIN_VALID_BYTES};

let ortPromise = null;
let sessionPromise = null;
let activeBackend = "wasm";
let activeModelRel = "onnx/model_fp16.onnx";
const voiceCache = new Map();

function postProgress(payload) {
  self.postMessage({ type: "progress", ...payload });
}

function buildCandidates(rel) {
  const cleanRel = rel.replace(/^\\/+/, "");
  const list = [];
  if (PAGE_ORIGIN && ALLOW_SAME_ORIGIN_PROXY) {
    list.push(PAGE_ORIGIN + "/zh-tts-cdn/" + cleanRel);
  }
  list.push(HF_BASE + "/" + cleanRel);
  list.push(HF_MIRROR + "/" + cleanRel);
  return list;
}

function isValidResponse(rel, resp) {
  if (!resp || !resp.ok) return false;
  const ct = (resp.headers && resp.headers.get("content-type") || "").toLowerCase();
  if (ct.indexOf("text/html") !== -1 || ct.indexOf("application/json") !== -1) return false;
  const clRaw = resp.headers && resp.headers.get("content-length");
  if (clRaw) {
    const cl = Number(clRaw);
    if (Number.isFinite(cl)) {
      if (rel.endsWith(".onnx") && cl < ONNX_MIN_BYTES) return false;
      if (rel.endsWith(".bin") && cl < VOICE_MIN_BYTES) return false;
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

async function fetchBinaryWithProgress(rel, reportProgress) {
  const cacheKey = HF_BASE + "/" + rel.replace(/^\\/+/, "");
  const minBytes = rel.endsWith(".onnx") ? ONNX_MIN_BYTES : VOICE_MIN_BYTES;
  const timeoutMs = rel.endsWith(".onnx") ? 180000 : 25000;
  let cache = null;
  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(CACHE_BUCKET);
      const hit = await cache.match(cacheKey);
      if (hit && isValidResponse(rel, hit)) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength >= minBytes) {
          if (reportProgress) {
            postProgress({ status: "downloading", loadedBytes: buf.byteLength, totalBytes: buf.byteLength, percent: 100, modelRel: rel });
          }
          return buf;
        }
        try { await cache.delete(cacheKey); } catch (_) {}
      }
    } catch (_) {}
  }

  let lastErr = null;
  for (const url of buildCandidates(rel)) {
    try {
      const resp = await fetchTimed(url, timeoutMs);
      if (!isValidResponse(rel, resp)) continue;

      const totalBytes = Number(resp.headers.get("content-length")) || (rel.endsWith(".onnx") ? 163630554 : 522240);
      let buffer;

      if (reportProgress && resp.body && typeof resp.body.getReader === "function") {
        const reader = resp.body.getReader();
        const chunks = [];
        let loaded = 0;
        let lastReportMs = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            loaded += value.byteLength;
            const now = Date.now();
            if (now - lastReportMs >= 160 || loaded >= totalBytes) {
              lastReportMs = now;
              const pct = Math.min(99, Math.round((loaded / Math.max(1, totalBytes)) * 100));
              postProgress({
                status: "downloading",
                loadedBytes: loaded,
                totalBytes: Math.max(totalBytes, loaded),
                percent: pct,
                modelRel: rel,
              });
            }
          }
        }
        const merged = new Uint8Array(loaded);
        let offset = 0;
        for (const ch of chunks) {
          merged.set(ch, offset);
          offset += ch.byteLength;
        }
        buffer = merged.buffer;
      } else {
        buffer = await resp.arrayBuffer();
      }

      if (buffer.byteLength < minBytes) {
        lastErr = new Error("Truncated asset " + rel + " (" + buffer.byteLength + " bytes)");
        continue;
      }

      if (reportProgress) {
        postProgress({
          status: "downloading",
          loadedBytes: buffer.byteLength,
          totalBytes: buffer.byteLength,
          percent: 100,
          modelRel: rel,
        });
      }

      if (cache) {
        try {
          await cache.put(
            cacheKey,
            new Response(buffer.slice(0), {
              status: 200,
              headers: {
                "Content-Type": "application/octet-stream",
                "Content-Length": String(buffer.byteLength),
              },
            })
          );
        } catch (_) {}
      }
      return buffer;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("Failed to download Chinese Kokoro asset: " + rel);
}

async function ensureOrt() {
  if (self.ort) return self.ort;
  if (ortPromise) return ortPromise;
  ortPromise = (async () => {
    let lastErr = null;
    for (const url of ORT_URLS) {
      try {
        try {
          self.importScripts(url);
        } catch (_) {
          const resp = await fetchTimed(url, 20000);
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
          self.ort.env.wasm.numThreads = 1;
          return self.ort;
        }
      } catch (e) {
        lastErr = e;
      }
    }
    ortPromise = null;
    throw lastErr || new Error("Failed to load onnxruntime-web");
  })();
  return ortPromise;
}

async function hasUsableWebGpu() {
  try {
    if (typeof navigator === "undefined" || !navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch (_) {
    return false;
  }
}

async function ensureVoice(voiceId) {
  let cached = voiceCache.get(voiceId);
  if (cached) return cached;
  const p = (async () => {
    const buf = await fetchBinaryWithProgress("voices/" + voiceId + ".bin", false);
    if (buf.byteLength % 4 !== 0 || buf.byteLength < STYLE_DIM * 4) {
      throw new Error("Invalid Kokoro voice embedding size: " + buf.byteLength);
    }
    return new Float32Array(buf);
  })();
  p.catch(() => voiceCache.delete(voiceId));
  voiceCache.set(voiceId, p);
  return p;
}

async function ensureSession() {
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async () => {
    const ort = await ensureOrt();
    const canWebGpu = await hasUsableWebGpu();

    // Recommended high-fidelity model order:
    // 1. model_fp16.onnx (163 MB): studio half-precision, zero int8 artifacts, WebGPU + WASM compatible
    // 2. model_quantized.onnx (127 MB): automatic fallback if fp16 fails to compile on an older runtime
    const modelCandidates = ["onnx/model_fp16.onnx", "onnx/model_quantized.onnx"];
    let lastErr = null;

    for (const rel of modelCandidates) {
      try {
        const buf = await fetchBinaryWithProgress(rel, true);
        postProgress({
          status: "compiling",
          loadedBytes: buf.byteLength,
          totalBytes: buf.byteLength,
          percent: 100,
          modelRel: rel,
        });

        let bytes = new Uint8Array(buf);
        const providerPlan = canWebGpu ? [["webgpu"], ["wasm"]] : [["wasm"]];

        for (const providers of providerPlan) {
          try {
            const session = await ort.InferenceSession.create(bytes, {
              executionProviders: providers,
              graphOptimizationLevel: "all",
            });
            activeBackend = providers[0];
            activeModelRel = rel;
            bytes = null;
            postProgress({
              status: "ready",
              loadedBytes: buf.byteLength,
              totalBytes: buf.byteLength,
              percent: 100,
              backend: activeBackend,
              modelRel: activeModelRel,
            });
            return { session, backend: activeBackend, modelRel: activeModelRel };
          } catch (epErr) {
            lastErr = epErr;
          }
        }
      } catch (dlErr) {
        lastErr = dlErr;
      }
    }

    sessionPromise = null;
    postProgress({ status: "error", error: String(lastErr && lastErr.message || lastErr || "ONNX init failed") });
    throw lastErr || new Error("Failed to initialize Kokoro Chinese ONNX session");
  })();
  sessionPromise.catch(() => { sessionPromise = null; });
  return sessionPromise;
}

function upsample24kTo48k(src) {
  const n = src.length;
  if (n === 0) return new Float32Array(0);
  const out = new Float32Array(n * 2);
  const M = ODD_WEIGHTS.length;
  for (let i = 0; i < n; i++) {
    out[2 * i] = src[i];
    let acc = 0;
    for (let k = 0; k < M; k++) {
      const iL = i - k;
      const iR = i + k + 1;
      const sL = iL >= 0 ? src[iL] : 0;
      const sR = iR < n ? src[iR] : 0;
      acc += ODD_WEIGHTS[k] * (sL + sR);
    }
    out[2 * i + 1] = acc;
  }
  return out;
}

function masterClausePcm24kTo48k(raw24k) {
  const n = raw24k.length;
  if (n < 128) return new Float32Array(0);

  // Sanitize & remove DC offset
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = raw24k[i];
    sum += Number.isFinite(v) ? v : 0;
  }
  const mean = sum / n;
  const clean = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(raw24k[i]) ? raw24k[i] - mean : 0;
    clean[i] = v;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
  }

  // Trim excessive leading/trailing dead air while preserving smooth onset & coda
  const thresh = Math.max(0.004, peak * 0.012);
  let first = 0;
  while (first < n && Math.abs(clean[first]) < thresh) first++;
  let last = n - 1;
  while (last > first && Math.abs(clean[last]) < thresh) last--;

  const prePad = 240;  // 10ms @ 24kHz
  const postPad = 720; // 30ms @ 24kHz
  const start = Math.max(0, first - prePad);
  const end = Math.min(n, last + 1 + postPad);
  const trimmed = clean.subarray(start, Math.max(start + 128, end));

  // Upsample 24kHz -> 48kHz via 31-tap Kaiser half-band polyphase filter
  const pcm48k = upsample24kTo48k(trimmed);

  // Raised-cosine 6ms fade-in & 14ms fade-out for zero-click clause concatenation
  const fadeIn = Math.min(288, Math.floor(pcm48k.length / 6));
  for (let i = 0; i < fadeIn; i++) {
    pcm48k[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeIn - 1)));
  }
  const fadeOut = Math.min(672, Math.floor(pcm48k.length / 5));
  const foStart = pcm48k.length - fadeOut;
  for (let i = 0; i < fadeOut; i++) {
    pcm48k[foStart + i] *= 0.5 * (1 + Math.cos((Math.PI * i) / Math.max(1, fadeOut - 1)));
  }

  // Peak normalize to -1.0 dBFS with safe ceiling gain
  let peak48 = 0;
  for (let i = 0; i < pcm48k.length; i++) {
    const a = Math.abs(pcm48k[i]);
    if (a > peak48) peak48 = a;
  }
  if (peak48 > 1e-5) {
    const gain = Math.min(8.0, PEAK_TARGET / peak48);
    for (let i = 0; i < pcm48k.length; i++) {
      let s = pcm48k[i] * gain;
      if (s > 0.995) s = 0.995;
      else if (s < -0.995) s = -0.995;
      pcm48k[i] = s;
    }
  }
  return pcm48k;
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  const id = msg.id;
  try {
    if (msg.type === "warmup") {
      const [{ backend, modelRel }] = await Promise.all([
        ensureSession(),
        ensureVoice(msg.voice || "zm_010"),
      ]);
      self.postMessage({ id, ok: true, backend, modelRel });
      return;
    }

    if (msg.type === "infer") {
      const ort = await ensureOrt();
      const [{ session, backend, modelRel }, voiceTable] = await Promise.all([
        ensureSession(),
        ensureVoice(msg.voice || "zm_010"),
      ]);

      const tokenIds = msg.tokenIds;
      const inputIds = new BigInt64Array(tokenIds.length);
      for (let i = 0; i < tokenIds.length; i++) {
        inputIds[i] = BigInt(tokenIds[i]);
      }

      const maxRow = Math.max(0, Math.floor(voiceTable.length / STYLE_DIM) - 1);
      const rowIdx = Math.min(Math.max(tokenIds.length - 2, 0), maxRow);
      const styleOffset = rowIdx * STYLE_DIM;
      const styleSlice = voiceTable.slice(styleOffset, styleOffset + STYLE_DIM);

      // Gentle speed compensation when token count exceeds 83 (per official Kokoro make_zh.py)
      const innerLen = Math.max(1, tokenIds.length - 2);
      const lengthComp = innerLen <= 83 ? 1.0 : Math.max(0.84, 1.0 - (innerLen - 83) / 500);
      const effSpeed = Math.max(0.55, Math.min(1.6, (Number(msg.speed) || 0.92) * lengthComp));

      const feeds = {
        input_ids: new ort.Tensor("int64", inputIds, [1, inputIds.length]),
        style: new ort.Tensor("float32", styleSlice, [1, STYLE_DIM]),
        speed: new ort.Tensor("float32", new Float32Array([effSpeed]), [1]),
      };

      const outputs = await session.run(feeds);
      const outTensor = outputs.waveform || outputs.audio || outputs[session.outputNames[0]];
      const raw24k = outTensor && outTensor.data ? outTensor.data : new Float32Array(0);
      const pcm48k = masterClausePcm24kTo48k(raw24k);

      if (feeds.input_ids.dispose) feeds.input_ids.dispose();
      if (feeds.style.dispose) feeds.style.dispose();
      if (feeds.speed.dispose) feeds.speed.dispose();
      if (outTensor && outTensor.dispose) outTensor.dispose();

      self.postMessage(
        {
          id,
          ok: true,
          pcm48k,
          backend,
          modelId: "onnx-community/Kokoro-82M-v1.1-zh-ONNX:" + modelRel,
        },
        [pcm48k.buffer]
      );
    }
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
};
`;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

let workerInstance: Worker | null = null;
let workerBlobUrl: string | null = null;
let nextRpcId = 1;
const pendingRpcs = new Map<number, PendingRpc>();
let warmupInflight: Promise<{ backend: 'webgpu' | 'wasm'; modelRel: string }> | null = null;

function ensureWorker(): Worker {
  if (workerInstance) return workerInstance;
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    throw new Error('Browser Web Worker unavailable for Kokoro Chinese neural TTS');
  }
  const source = buildKokoroWorkerSource();
  const blob = new Blob([source], { type: 'application/javascript' });
  workerBlobUrl = URL.createObjectURL(blob);
  const w = new Worker(workerBlobUrl);
  w.onmessage = (ev: MessageEvent) => {
    const data = ev.data || {};
    if (data.type === 'progress') {
      emitProgress({
        status: data.status,
        loadedBytes: data.loadedBytes ?? currentProgress.loadedBytes,
        totalBytes: data.totalBytes ?? currentProgress.totalBytes,
        percent: data.percent ?? currentProgress.percent,
        backend: data.backend ?? currentProgress.backend,
        modelRel: data.modelRel ?? currentProgress.modelRel,
        error: data.error ?? null,
      });
      return;
    }
    const rpc = pendingRpcs.get(data.id);
    if (!rpc) return;
    pendingRpcs.delete(data.id);
    if (data.ok) {
      rpc.resolve(data);
    } else {
      rpc.reject(new Error(data.error || 'Kokoro worker inference failed'));
    }
  };
  w.onerror = (ev) => {
    const err = new Error(ev.message || 'Kokoro Chinese TTS worker crashed');
    emitProgress({ status: 'error', error: err.message });
    for (const [, rpc] of pendingRpcs) {
      rpc.reject(err);
    }
    pendingRpcs.clear();
    terminateChineseKokoroWorker();
  };
  workerInstance = w;
  return w;
}

function callWorker<T>(payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    const e = new Error('Aborted');
    e.name = 'AbortError';
    return Promise.reject(e);
  }
  const worker = ensureWorker();
  const id = nextRpcId++;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      pendingRpcs.delete(id);
      const e = new Error('Aborted');
      e.name = 'AbortError';
      reject(e);
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    pendingRpcs.set(id, {
      resolve: (val) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(val as T);
      },
      reject: (err) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    });
    worker.postMessage({ ...payload, id });
  });
}

/**
 * Pre-warms both the full 44,692-char Unihan Pinyin table and the Kokoro-82M-v1.1-zh
 * browser ONNX session + selected voice style embedding.
 */
export async function warmupChineseKokoroEngine(
  voice: HanKokoroVoiceId = 'zm_010'
): Promise<{ backend: 'webgpu' | 'wasm'; modelRel: string }> {
  await ensureUnihanPinyinLoaded();
  if (warmupInflight) return warmupInflight;
  if (currentProgress.status === 'idle' || currentProgress.status === 'error') {
    emitProgress({ status: 'downloading', loadedBytes: 0, totalBytes: 0, percent: 0, error: null });
  }
  warmupInflight = callWorker<{ backend: 'webgpu' | 'wasm'; modelRel: string }>({
    type: 'warmup',
    voice,
  }).finally(() => {
    warmupInflight = null;
  });
  return warmupInflight;
}

/**
 * Synthesizes a single Classical Chinese Buddhist sutra clause into studio-mastered
 * 48,000 Hz mono Float32 PCM using Kokoro-82M-v1.1-zh driven by our authoritative
 * Buddhist G2P phoneme sequence.
 */
export async function synthesizeChineseSutraClauseWithKokoro(
  clauseText: string,
  options: {
    voice?: HanKokoroVoiceId;
    speed?: number;
    signal?: AbortSignal;
  } = {}
): Promise<KokoroSynthesisResult> {
  await ensureUnihanPinyinLoaded();
  const g2p = analyzeBuddhistChineseG2p(clauseText);
  if (g2p.kokoroTokenIds.length <= 2) {
    return {
      pcm48k: new Float32Array(0),
      sampleRate: TARGET_SAMPLE_RATE,
      durationSec: 0,
      g2p,
      modelId: 'onnx-community/Kokoro-82M-v1.1-zh-ONNX',
      backend: currentProgress.backend ?? 'wasm',
    };
  }

  const voice = options.voice ?? 'zm_010';
  const speed = options.speed ?? 0.92;

  const res = await callWorker<{
    pcm48k: Float32Array;
    backend: 'webgpu' | 'wasm';
    modelId: string;
  }>(
    {
      type: 'infer',
      voice,
      speed,
      tokenIds: g2p.kokoroTokenIds,
    },
    options.signal
  );

  const pcm48k = res.pcm48k instanceof Float32Array ? res.pcm48k : new Float32Array(res.pcm48k);
  return {
    pcm48k,
    sampleRate: TARGET_SAMPLE_RATE,
    durationSec: pcm48k.length / TARGET_SAMPLE_RATE,
    g2p,
    modelId: res.modelId,
    backend: res.backend,
  };
}

export function terminateChineseKokoroWorker(): void {
  if (workerInstance) {
    try {
      workerInstance.terminate();
    } catch {
      // ignore
    }
    workerInstance = null;
  }
  if (workerBlobUrl) {
    try {
      URL.revokeObjectURL(workerBlobUrl);
    } catch {
      // ignore
    }
    workerBlobUrl = null;
  }
}

export const CHINESE_KOKORO_SAMPLE_RATE = TARGET_SAMPLE_RATE;
export const CHINESE_KOKORO_NATIVE_RATE = SOURCE_SAMPLE_RATE;
