/**
 * src/services/chanting/phoneRecognizer.worker.ts
 *
 * Dedicated module worker running the on-device phone recognizer (ZIPA small CR-CTC, int8 ONNX)
 * with onnxruntime-web (WASM SIMD). Receives 16 kHz mono PCM, runs sliding windows through
 * ZipaStreamingFrontend, and posts per-frame token log-probabilities back to the main thread.
 *
 * Protocol (main -> worker):
 *   { type: 'init', ortUrls: string[], modelUrls: string[], cacheBucket: string, cacheKey: string }
 *   { type: 'pcm', samples: Float32Array }            // 16 kHz mono
 *   { type: 'flush' }                                 // process remaining audio (stop / pause)
 *   { type: 'reset' }                                 // restart the frame clock at 0
 * Worker -> main:
 *   { type: 'progress', loaded, total }
 *   { type: 'ready', loadMs, warmupMs }
 *   { type: 'chunk', chunk: FrontendChunk }
 *   { type: 'flushed' }
 *   { type: 'error', message }
 */

import { ZipaStreamingFrontend, type FrontendChunk, type ZipaRunner } from '../../core/chanting/phonetic/streamingFrontend';

/* eslint-disable @typescript-eslint/no-explicit-any */
type OrtLike = any;

interface InitMsg {
  type: 'init';
  ortUrls: string[];
  modelUrls: string[];
  cacheBucket: string;
  cacheKey: string;
}

const ctx = self as unknown as {
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent) => void) | null;
  ort?: OrtLike;
};

let frontend: ZipaStreamingFrontend | null = null;
let pumping = false;
let flushRequested = false;

const MIN_MODEL_BYTES = 10 * 1024 * 1024;

async function loadOrt(urls: string[]): Promise<OrtLike> {
  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      const resp = await fetch(url, { mode: 'cors' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) throw new Error('Unexpected HTML');
      const code = await resp.text();
      // ort.min.js starts with `"use strict"; var ort = ...`. Under indirect eval, strict mode
      // scopes `var ort` to the eval environment instead of globalThis, so wrap in new Function
      // to capture and export `ort` reliably inside ES Module Workers.
      const loader = new Function(
        `${code}\n;return typeof ort !== "undefined" ? ort : (typeof self !== "undefined" && self.ort) || globalThis.ort;`
      );
      const ort = loader() ?? ctx.ort ?? (globalThis as any).ort;
      if (!ort || typeof ort.InferenceSession?.create !== 'function') {
        throw new Error('ort global missing');
      }
      (globalThis as any).ort = ort;
      const slash = url.lastIndexOf('/');
      ort.env.wasm.wasmPaths = url.slice(0, slash + 1);
      ort.env.wasm.simd = true;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      return ort;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error('onnxruntime-web unavailable');
}

async function readWithProgress(resp: Response): Promise<Uint8Array> {
  const total = Number(resp.headers.get('content-length') || 0);
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    const buf = new Uint8Array(await resp.arrayBuffer());
    ctx.postMessage({ type: 'progress', loaded: buf.byteLength, total: buf.byteLength });
    return buf;
  }
  const reader = resp.body.getReader();
  const parts: Uint8Array[] = [];
  let loaded = 0;
  let lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      parts.push(value);
      loaded += value.byteLength;
      if (loaded - lastPost > 512 * 1024) {
        lastPost = loaded;
        ctx.postMessage({ type: 'progress', loaded, total });
      }
    }
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  ctx.postMessage({ type: 'progress', loaded, total: total || loaded });
  return out;
}

async function loadModelBytes(urls: string[], bucket: string, cacheKey: string): Promise<Uint8Array> {
  let cache: Cache | null = null;
  if (typeof caches !== 'undefined') {
    try {
      cache = await caches.open(bucket);
      const hit = await cache.match(cacheKey);
      if (hit && hit.ok) {
        const bytes = await readWithProgress(hit);
        if (bytes.byteLength >= MIN_MODEL_BYTES) return bytes;
        await cache.delete(cacheKey).catch(() => false);
      }
    } catch {
      cache = null;
    }
  }
  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      const resp = await fetch(url, { mode: 'cors' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/json')) throw new Error(`Bad content-type ${ct}`);
      const bytes = await readWithProgress(resp);
      if (bytes.byteLength < MIN_MODEL_BYTES) throw new Error(`Truncated model (${bytes.byteLength} bytes)`);
      if (cache) {
        try {
          await cache.put(
            cacheKey,
            new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })
          );
        } catch {
          // quota exceeded etc. — still usable this session
        }
      }
      return bytes;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error('model download failed');
}

async function init(msg: InitMsg): Promise<void> {
  const t0 = performance.now();
  const [ort, bytes] = await Promise.all([
    loadOrt(msg.ortUrls),
    loadModelBytes(msg.modelUrls, msg.cacheBucket, msg.cacheKey),
  ]);
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  const runner: ZipaRunner = async (feats, numFeatFrames) => {
    const x = new ort.Tensor('float32', feats, [1, numFeatFrames, 80]);
    const xl = new ort.Tensor('int64', BigInt64Array.from([BigInt(numFeatFrames)]), [1]);
    try {
      const out = await session.run({ x, x_lens: xl });
      try {
        const n = Number((out.log_probs_len.data as BigInt64Array)[0]);
        return { logProbs: (out.log_probs.data as Float32Array).slice(0, n * 127), numOutFrames: n };
      } finally {
        out.log_probs?.dispose?.();
        out.log_probs_len?.dispose?.();
      }
    } finally {
      x.dispose?.();
      xl.dispose?.();
    }
  };
  const loadMs = performance.now() - t0;
  // Warm up kernels with ~1 s of low noise (fail loudly if WASM execution is broken)
  const t1 = performance.now();
  const warm = new ZipaStreamingFrontend(runner);
  const noise = new Float32Array(16000);
  for (let i = 0; i < noise.length; i++) noise[i] = (Math.random() - 0.5) * 0.02;
  warm.pushPcm(noise);
  await warm.step(true);
  frontend = new ZipaStreamingFrontend(runner);
  ctx.postMessage({ type: 'ready', loadMs, warmupMs: performance.now() - t1 });
}

function postChunk(chunk: FrontendChunk): void {
  ctx.postMessage({ type: 'chunk', chunk }, [chunk.tokenLogProbs.buffer]);
}

async function pump(): Promise<void> {
  if (pumping || !frontend) return;
  pumping = true;
  try {
    while (frontend.hasPendingHop()) {
      const ch = await frontend.step(false);
      if (!ch) break;
      postChunk(ch);
    }
    if (flushRequested) {
      flushRequested = false;
      const ch = await frontend.step(true);
      if (ch) postChunk(ch);
      ctx.postMessage({ type: 'flushed' });
    }
  } catch (e) {
    ctx.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  } finally {
    pumping = false;
  }
  if (frontend && (frontend.hasPendingHop() || flushRequested)) void pump();
}

type WorkerMsg =
  | InitMsg
  | { type: 'pcm'; samples?: Float32Array }
  | { type: 'flush' }
  | { type: 'reset' };

ctx.onmessage = (ev: MessageEvent) => {
  const msg = ev.data as WorkerMsg;
  switch (msg.type) {
    case 'init':
      init(msg).catch((e) =>
        ctx.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) })
      );
      break;
    case 'pcm':
      if (frontend && msg.samples) {
        frontend.pushPcm(msg.samples);
        void pump();
      }
      break;
    case 'flush':
      flushRequested = true;
      void pump();
      break;
    case 'reset':
      frontend?.reset();
      break;
    default:
      break;
  }
};
