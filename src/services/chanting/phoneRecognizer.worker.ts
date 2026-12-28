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

import {
  SILERO_VAD_HOP_SAMPLES,
  SILERO_VAD_INPUT_SAMPLES,
  SILERO_VAD_STATE_SIZE,
  SILERO_VAD_V5_MIN_BYTES,
  SileroVadFrontend,
  type SileroVadRunner,
} from '../../core/chanting/phonetic/sileroVad';
import {
  CAMPPLUS_MIN_BYTES,
  SpeakerVerifier,
  type SpeakerEmbeddingRunner,
} from '../../core/chanting/phonetic/speakerVerifier';
import {
  ZIPA_HARD_MIN_FEAT_FRAMES,
  ZipaStreamingFrontend,
  type FrontendChunk,
  type ZipaRunner,
} from '../../core/chanting/phonetic/streamingFrontend';

/* eslint-disable @typescript-eslint/no-explicit-any */
type OrtLike = any;

interface InitMsg {
  type: 'init';
  ortUrls: string[];
  modelUrls: string[];
  cacheBucket: string;
  cacheKey: string;
  evictCacheKeys?: string[];
  vadUrls?: string[];
  vadCacheKey?: string;
  svUrls?: string[];
  svCacheKey?: string;
}

export interface WorkerTelemetry {
  backend: 'programmatic' | 'webgpu' | 'wasm';
  vadReady: boolean;
  svReady: boolean;
  svEnrolled: boolean;
  svPrototypes: number;
  svCosine: number;
  svGain: number;
  inferenceMs: number;
  windowSec: number;
  levelerGain: number;
  vadMean: number;
}

const ctx = self as unknown as {
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent) => void) | null;
  ort?: OrtLike;
};

let frontend: ZipaStreamingFrontend | null = null;
let vad: SileroVadFrontend | null = null;
let speakerVerifier: SpeakerVerifier | null = null;
let noiseDefenseMode: 'auto' | 'quiet' = 'auto';
let activeBackend: 'webgpu' | 'wasm' = 'wasm';
let pendingEnrollSpans: Array<{ startFrame: number; endFrame: number; gen: number }> = [];
let pumping = false;
let flushRequested = false;
let receivedPcmSeq = 0;
let ackedPcmSeq = 0;
let currentSessionGen = 0;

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
      const canThread =
        typeof self !== 'undefined' &&
        Boolean((self as any).crossOriginIsolated) &&
        typeof SharedArrayBuffer !== 'undefined';
      const hc = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
      ort.env.wasm.numThreads = canThread ? Math.min(4, Math.max(2, hc >> 1)) : 1;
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
      if (loaded - lastPost > 256 * 1024) {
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

async function loadModelBytes(
  urls: string[],
  bucket: string,
  cacheKey: string,
  minBytes = MIN_MODEL_BYTES,
  reportProgress = true,
  evictCacheKeys?: string[]
): Promise<Uint8Array> {
  let cache: Cache | null = null;
  if (typeof caches !== 'undefined') {
    try {
      cache = await caches.open(bucket);
      const hit = await cache.match(cacheKey);
      if (hit && hit.ok) {
        const bytes = reportProgress ? await readWithProgress(hit) : new Uint8Array(await hit.arrayBuffer());
        if (bytes.byteLength >= minBytes) return bytes;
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
      const bytes = reportProgress ? await readWithProgress(resp) : new Uint8Array(await resp.arrayBuffer());
      if (bytes.byteLength < minBytes) throw new Error(`Truncated model (${bytes.byteLength} bytes)`);
      if (cache) {
        try {
          await cache.put(
            cacheKey,
            new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })
          );
          if (evictCacheKeys && evictCacheKeys.length > 0) {
            for (const oldKey of evictCacheKeys) {
              if (oldKey !== cacheKey) {
                await cache.delete(oldKey).catch(() => false);
              }
            }
          }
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

async function initSileroVad(ort: OrtLike, vadBytes: Uint8Array | null): Promise<SileroVadFrontend | null> {
  if (!vadBytes) return null;
  try {
    const vadSession = await ort.InferenceSession.create(vadBytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      enableMemPattern: true,
      enableCpuMemArena: true,
      executionMode: 'sequential',
    });
    const srBuf = new BigInt64Array([16000n]);
    let srShape: number[] = [];
    const nextStateScratch = new Float32Array(SILERO_VAD_STATE_SIZE);
    const runWithSrShape = async (input576: Float32Array, state256: Float32Array) => {
      const inputT = new ort.Tensor('float32', input576, [1, SILERO_VAD_INPUT_SAMPLES]);
      const stateT = new ort.Tensor('float32', state256, [2, 1, 128]);
      const srT = new ort.Tensor('int64', srBuf, srShape);
      try {
        const out = await vadSession.run({ input: inputT, state: stateT, sr: srT });
        try {
          const prob = (out.output.data as Float32Array)[0];
          nextStateScratch.set(out.stateN.data as Float32Array);
          return { prob, nextState: nextStateScratch };
        } finally {
          out.output?.dispose?.();
          out.stateN?.dispose?.();
        }
      } finally {
        inputT.dispose?.();
        stateT.dispose?.();
        srT.dispose?.();
      }
    };
    const vadRunner: SileroVadRunner = async (input576, state256) => {
      try {
        return await runWithSrShape(input576, state256);
      } catch (e) {
        if (srShape.length === 0) {
          srShape = [1];
          return await runWithSrShape(input576, state256);
        }
        throw e;
      }
    };
    const instance = new SileroVadFrontend(vadRunner);
    instance.pushPcm(new Float32Array(SILERO_VAD_HOP_SAMPLES));
    await instance.processPending();
    instance.reset();
    return instance;
  } catch {
    return null;
  }
}

async function initSpeakerVerifier(ort: OrtLike, svBytes: Uint8Array | null): Promise<SpeakerVerifier | null> {
  if (!svBytes) return null;
  try {
    const svSession = await ort.InferenceSession.create(svBytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      enableMemPattern: true,
      enableCpuMemArena: true,
      executionMode: 'sequential',
    });
    const svRunner: SpeakerEmbeddingRunner = async (fbankCmn, numFrames) => {
      const packed =
        fbankCmn.byteOffset === 0 && fbankCmn.byteLength === fbankCmn.buffer.byteLength
          ? fbankCmn
          : fbankCmn.slice();
      const xT = new ort.Tensor('float32', packed, [1, numFrames, 80]);
      try {
        const out = await svSession.run({ x: xT });
        try {
          const embTensor = out.embedding ?? out[Object.keys(out)[0]];
          return (embTensor.data as Float32Array).slice();
        } finally {
          for (const k of Object.keys(out)) out[k]?.dispose?.();
        }
      } finally {
        xT.dispose?.();
      }
    };
    const sv = new SpeakerVerifier(svRunner);
    sv.setEnabled(noiseDefenseMode !== 'quiet');
    // Warm up CAM++ WASM arena on 60 frames (~0.6 s)
    await svRunner(new Float32Array(60 * 80), 60);
    return sv;
  } catch {
    return null;
  }
}

async function createZipaSession(ort: OrtLike, bytes: Uint8Array): Promise<{ session: any; backend: 'webgpu' | 'wasm' }> {
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean((navigator as any).gpu);
  if (hasWebGpu) {
    try {
      const adapter = await (navigator as any).gpu.requestAdapter();
      if (adapter) {
        const session = await ort.InferenceSession.create(bytes, {
          executionProviders: ['webgpu', 'wasm'],
          graphOptimizationLevel: 'all',
          enableMemPattern: true,
        });
        return { session, backend: 'webgpu' };
      }
    } catch {
      // Fall back transparently to WASM SIMD
    }
  }
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
    enableMemPattern: true,
    enableCpuMemArena: true,
    executionMode: 'sequential',
  });
  return { session, backend: 'wasm' };
}

const PROD_WINDOW_SEC = 1.28;
const PROD_COMPACT_WINDOW_SEC = 0.96;
const PROD_LEFT_MARGIN_SEC = 0.28;

async function init(msg: InitMsg): Promise<void> {
  const t0 = performance.now();
  const vadBytesPromise =
    msg.vadUrls && msg.vadUrls.length > 0 && msg.vadCacheKey
      ? loadModelBytes(msg.vadUrls, msg.cacheBucket, msg.vadCacheKey, SILERO_VAD_V5_MIN_BYTES, false).catch(
          () => null
        )
      : Promise.resolve(null);
  const [ort, bytes, vadBytes] = await Promise.all([
    loadOrt(msg.ortUrls),
    loadModelBytes(msg.modelUrls, msg.cacheBucket, msg.cacheKey, MIN_MODEL_BYTES, true, msg.evictCacheKeys),
    vadBytesPromise,
  ]);
  const created = await createZipaSession(ort, bytes);
  const session = created.session;
  activeBackend = created.backend;

  const lenScratch = new BigInt64Array(1);
  const runner: ZipaRunner = async (feats, numFeatFrames) => {
    if (numFeatFrames < ZIPA_HARD_MIN_FEAT_FRAMES) {
      const numOutFrames = Math.max(0, Math.floor((numFeatFrames - 7) / 2));
      const logProbs = new Float32Array(numOutFrames * 127).fill(-30);
      for (let f = 0; f < numOutFrames; f++) logProbs[f * 127] = 0;
      return { logProbs, numOutFrames };
    }
    const packedFeats =
      feats.byteOffset === 0 && feats.byteLength === feats.buffer.byteLength ? feats : feats.slice();
    lenScratch[0] = BigInt(numFeatFrames);
    const x = new ort.Tensor('float32', packedFeats, [1, numFeatFrames, 80]);
    const xl = new ort.Tensor('int64', lenScratch, [1]);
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
  // Warm up both the startup min-window shape and steady-state 1.28 s window shape
  const t1 = performance.now();
  const warm = new ZipaStreamingFrontend(runner, {
    windowSec: PROD_WINDOW_SEC,
    compactWindowSec: PROD_COMPACT_WINDOW_SEC,
    leftMarginSec: PROD_LEFT_MARGIN_SEC,
  });
  const steadySamples = Math.round(warm.opts.windowSec * 16000);
  const noise = new Float32Array(Math.max(steadySamples, 2560));
  for (let i = 0; i < noise.length; i++) noise[i] = (Math.random() - 0.5) * 0.02;
  warm.pushPcm(noise.subarray(0, 2560));
  await warm.step(false);
  warm.pushPcm(noise.subarray(2560, steadySamples));
  await warm.step(true);
  vad = await initSileroVad(ort, vadBytes);
  frontend = new ZipaStreamingFrontend(runner, {
    windowSec: PROD_WINDOW_SEC,
    compactWindowSec: PROD_COMPACT_WINDOW_SEC,
    leftMarginSec: PROD_LEFT_MARGIN_SEC,
    enableSpeechGate: true,
    enableSoftLeveler: true,
    speechGateConfig: { skipInputHpf: true },
    vadProbProvider: (startFrame, numFrames) => vad?.sampleFrameProbs(startFrame, numFrames),
    speakerGainProvider: (startFrame, numFrames) => speakerVerifier?.sampleSpeakerGains(startFrame, numFrames),
  });
  ctx.postMessage({
    type: 'ready',
    loadMs,
    warmupMs: performance.now() - t1,
    vadReady: vad !== null,
    backend: activeBackend,
  });

  // Load CAM++ speaker verification ONNX in the background so chanting starts with zero added delay.
  if (msg.svUrls && msg.svUrls.length > 0 && msg.svCacheKey) {
    void loadModelBytes(msg.svUrls, msg.cacheBucket, msg.svCacheKey, CAMPPLUS_MIN_BYTES, false)
      .then((svBytes) => initSpeakerVerifier(ort, svBytes))
      .then((sv) => {
        if (sv) {
          if (frontend) sv.alignClock(frontend.receivedSamples);
          speakerVerifier = sv;
          ctx.postMessage({ type: 'svReady', ready: true });
        }
      })
      .catch(() => {
        // Graceful degradation: Solution 1 (near-field RMS + chatter breaker) remains active.
      });
  }
}

function postChunk(chunk: FrontendChunk, gen: number): void {
  const telemetry: WorkerTelemetry = {
    backend: activeBackend,
    vadReady: vad !== null,
    svReady: speakerVerifier !== null,
    svEnrolled: speakerVerifier?.isEnrolled ?? false,
    svPrototypes: speakerVerifier?.prototypeCount ?? 0,
    svCosine: speakerVerifier?.latestCosine ?? 1.0,
    svGain: speakerVerifier?.latestGain ?? 1.0,
    inferenceMs: chunk.inferenceMs,
    windowSec: frontend?.activeWindowSec ?? PROD_WINDOW_SEC,
    levelerGain: chunk.levelerGain ?? 1.0,
    vadMean: chunk.vadMean ?? 1.0,
  };
  const transfer: Transferable[] = [chunk.tokenLogProbs.buffer];
  if (chunk.speechProbs) transfer.push(chunk.speechProbs.buffer);
  if (chunk.frameRms) transfer.push(chunk.frameRms.buffer);
  ctx.postMessage({ type: 'chunk', chunk, gen, telemetry }, transfer);
}

async function pump(): Promise<void> {
  if (pumping || !frontend) return;
  pumping = true;
  let hadError = false;
  const genAtStart = currentSessionGen;
  try {
    // Run ZIPA streaming inference & emit highlight chunks FIRST so CAM++ verification
    // never adds blocking latency to live karaoke cursor updates.
    while (frontend.hasPendingHop()) {
      if (vad) {
        try {
          await vad.processPending();
        } catch {
          vad = null;
        }
      }
      const gen = currentSessionGen;
      const seqBeforeStep = receivedPcmSeq;
      const ch = await frontend.step(false);
      if (!ch) {
        if (gen !== currentSessionGen) continue;
        break;
      }
      if (gen === currentSessionGen) {
        ackedPcmSeq = Math.max(ackedPcmSeq, seqBeforeStep);
        postChunk(ch, gen);
      }
    }
    if (receivedPcmSeq > ackedPcmSeq) {
      ackedPcmSeq = receivedPcmSeq;
      ctx.postMessage({ type: 'ack', gen: currentSessionGen });
    }
    // Run CAM++ enrollment & periodic speaker verification AFTER posting ZIPA chunks
    if (speakerVerifier && noiseDefenseMode !== 'quiet') {
      try {
        while (pendingEnrollSpans.length > 0) {
          const span = pendingEnrollSpans.shift()!;
          if (span.gen === currentSessionGen) {
            await speakerVerifier.enrollFromFrameRange(span.startFrame, span.endFrame);
          }
        }
        if (speakerVerifier.isEnrolled && frontend) {
          const endFrame = Math.floor(frontend.receivedSamples / 320);
          await speakerVerifier.verifyUpToFrame(endFrame);
        }
      } catch {
        // Non-fatal: keep chanting uninterrupted
      }
    } else if (pendingEnrollSpans.length > 0) {
      pendingEnrollSpans = [];
    }
    if (flushRequested) {
      flushRequested = false;
      if (vad) {
        try {
          await vad.processPending();
        } catch {
          vad = null;
        }
      }
      const gen = currentSessionGen;
      const ch = await frontend.step(true);
      if (ch && gen === currentSessionGen) postChunk(ch, gen);
      ctx.postMessage({ type: 'flushed', gen });
    }
  } catch (e) {
    hadError = true;
    const wasFlushing = flushRequested;
    flushRequested = false;
    ackedPcmSeq = receivedPcmSeq;
    ctx.postMessage({
      type: 'error',
      message: e instanceof Error ? e.message : String(e),
      gen: genAtStart,
    });
    if (wasFlushing) ctx.postMessage({ type: 'flushed', gen: genAtStart });
  } finally {
    pumping = false;
  }
  // Never spin in a tight microtask loop after an error; wait for the next incoming message
  // so ctx.onmessage is never starved.
  if (!hadError && frontend && (frontend.hasPendingHop() || flushRequested || receivedPcmSeq > ackedPcmSeq)) {
    void pump();
  }
}

type WorkerMsg =
  | InitMsg
  | { type: 'pcm'; samples?: Float32Array; gen?: number }
  | { type: 'enrollSpeaker'; startFrame: number; endFrame: number; gen?: number }
  | { type: 'setNoiseDefense'; mode: 'auto' | 'quiet' }
  | { type: 'boundary'; gen?: number }
  | { type: 'flush'; gen?: number }
  | { type: 'reset'; gen?: number; keepSpeakerEnrollment?: boolean };

ctx.onmessage = (ev: MessageEvent) => {
  const msg = ev.data as WorkerMsg;
  switch (msg.type) {
    case 'init':
      init(msg).catch((e) =>
        ctx.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) })
      );
      break;
    case 'pcm':
      if (frontend && msg.samples && (msg.gen === undefined || msg.gen === currentSessionGen)) {
        if (vad) {
          try {
            vad.pushPcm(msg.samples);
          } catch {
            vad = null;
          }
        }
        if (speakerVerifier) {
          try {
            speakerVerifier.pushPcm(msg.samples);
          } catch {
            // ignore
          }
        }
        frontend.pushPcm(msg.samples);
        receivedPcmSeq += 1;
        void pump();
      }
      break;
    case 'flush':
      if (msg.gen === undefined || msg.gen === currentSessionGen) {
        flushRequested = true;
        void pump();
      }
      break;
    case 'enrollSpeaker':
      if (speakerVerifier && (msg.gen === undefined || msg.gen === currentSessionGen)) {
        pendingEnrollSpans.push({
          startFrame: msg.startFrame,
          endFrame: msg.endFrame,
          gen: currentSessionGen,
        });
        if (pendingEnrollSpans.length > 8) pendingEnrollSpans.shift();
        void pump();
      }
      break;
    case 'setNoiseDefense':
      noiseDefenseMode = msg.mode === 'quiet' ? 'quiet' : 'auto';
      speakerVerifier?.setEnabled(noiseDefenseMode !== 'quiet');
      break;
    case 'boundary':
      if (msg.gen === undefined || msg.gen === currentSessionGen) {
        frontend?.markBoundary();
        vad?.resetStateOnly();
        speakerVerifier?.markBoundary();
        if (receivedPcmSeq > ackedPcmSeq) {
          ackedPcmSeq = receivedPcmSeq;
          ctx.postMessage({ type: 'ack', gen: currentSessionGen });
        }
      }
      break;
    case 'reset':
      currentSessionGen = msg.gen ?? currentSessionGen + 1;
      pendingEnrollSpans = [];
      speakerVerifier?.reset(Boolean(msg.keepSpeakerEnrollment));
      flushRequested = false;
      receivedPcmSeq = 0;
      ackedPcmSeq = 0;
      frontend?.reset();
      vad?.reset();
      break;
    default:
      break;
  }
};
