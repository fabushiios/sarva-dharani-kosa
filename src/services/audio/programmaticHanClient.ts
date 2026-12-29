/**
 * src/services/audio/programmaticHanClient.ts
 *
 * Non-blocking Priority-Queued Off-Thread Client for Programmatic Chinese Buddhist TTS.
 * - Executes Matcha-OT-CFM + Vocos-16kHz WASM SIMD128 synthesis inside `programmaticHanWorker.ts`.
 * - Deduplicates concurrent/lookahead requests by `cacheKey` and supports high-priority preemption
 *   of queued background prefetch tasks when the user switches verse/mode/articulation.
 * - Streams real-time same-origin weight pack download/cache progress to UI listeners.
 * - Transparently falls back to direct synthesis in Node/Vitest/SSR environments.
 */

import {
  analyzeBuddhistChineseG2p,
  ensureUnihanPinyinLoaded,
  type BuddhistG2pResult,
} from '../../core/chinese/buddhistG2p';
import type { PlannedHanCharTiming } from '../../core/chinese/hanPhoneticBlueprint';
import type { ProgrammaticHanSynthesisOptions } from './programmaticHanTts';
import type { ProgrammaticHanWorkerRes } from './programmaticHanWorker';

export interface ProgrammaticHanLoadProgress {
  status: 'idle' | 'downloading' | 'compiling' | 'ready' | 'error';
  loadedBytes: number;
  totalBytes: number;
  backend: 'wasm';
  modelLabel: string;
  error?: string;
}

export interface AsyncProgrammaticHanResult {
  channels: Float32Array[];
  pcm48k: Float32Array;
  sampleRate: number;
  durationSec: number;
  g2p: BuddhistG2pResult;
  charTimings: PlannedHanCharTiming[];
  synthesisMs: number;
}

interface QueuedHanTask {
  reqId: number;
  cacheKey: string;
  priority: 'high' | 'low';
  text: string;
  g2p?: BuddhistG2pResult;
  opts: ProgrammaticHanSynthesisOptions;
  resolve: (res: AsyncProgrammaticHanResult) => void;
  reject: (err: Error) => void;
}

const HAN_MATCHA_CACHE_NAME = 'sarva-dharani-prog-han-matcha-v1';
const TOTAL_WEIGHT_BYTES_EST = 36_460_000; // 19.36 MiB matcha + 15.41 MiB vocos

let workerInstance: Worker | null = null;
let workerFailed = false;
let nextReqId = 1;
let activeTask: QueuedHanTask | null = null;
const taskQueue: QueuedHanTask[] = [];
const inflightByKey = new Map<string, Promise<AsyncProgrammaticHanResult>>();
let warmupSent = false;

let currentProgress: ProgrammaticHanLoadProgress = {
  status: 'idle',
  loadedBytes: 0,
  totalBytes: TOTAL_WEIGHT_BYTES_EST,
  backend: 'wasm',
  modelLabel: 'Matcha-Vocos 播音女声 (34.8MB)',
};

const progressListeners = new Set<(p: ProgrammaticHanLoadProgress) => void>();

function updateProgress(patch: Partial<ProgrammaticHanLoadProgress>): void {
  currentProgress = { ...currentProgress, ...patch };
  for (const fn of progressListeners) {
    try {
      fn(currentProgress);
    } catch {
      // ignore listener error
    }
  }
}

export function getProgrammaticHanProgress(): ProgrammaticHanLoadProgress {
  return currentProgress;
}

export function subscribeProgrammaticHanProgress(
  fn: (p: ProgrammaticHanLoadProgress) => void
): () => void {
  progressListeners.add(fn);
  return () => {
    progressListeners.delete(fn);
  };
}

export async function hasCachedProgrammaticHanModel(): Promise<boolean> {
  if (currentProgress.status === 'ready') return true;
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(HAN_MATCHA_CACHE_NAME);
    const [m, v] = await Promise.all([
      cache.match('/audio/prog-han-matcha.bin'),
      cache.match('/audio/prog-han-vocos.bin'),
    ]);
    return Boolean(m?.ok && v?.ok);
  } catch {
    return false;
  }
}

function canUseModuleWorker(): boolean {
  return typeof Worker !== 'undefined' && typeof window !== 'undefined' && !workerFailed;
}

function getOrCreateWorker(): Worker | null {
  if (!canUseModuleWorker()) return null;
  if (workerInstance) return workerInstance;
  try {
    const w = new Worker(new URL('./programmaticHanWorker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (ev: MessageEvent<ProgrammaticHanWorkerRes>) => {
      const msg = ev.data;
      if (!msg) return;

      if (msg.type === 'progress') {
        updateProgress({
          status: msg.status,
          loadedBytes: msg.loadedBytes,
          totalBytes: Math.max(msg.totalBytes, msg.loadedBytes),
          error: undefined,
        });
        return;
      }

      if (msg.type === 'warmup-done') {
        if (msg.ready) {
          updateProgress({
            status: 'ready',
            loadedBytes: TOTAL_WEIGHT_BYTES_EST,
            totalBytes: TOTAL_WEIGHT_BYTES_EST,
            error: undefined,
          });
        }
        return;
      }

      const cur = activeTask;
      if (!cur || cur.reqId !== msg.reqId) return;
      activeTask = null;
      inflightByKey.delete(cur.cacheKey);

      if (msg.type === 'synth-done') {
        updateProgress({
          status: 'ready',
          loadedBytes: TOTAL_WEIGHT_BYTES_EST,
          totalBytes: TOTAL_WEIGHT_BYTES_EST,
          error: undefined,
        });
        cur.resolve({
          channels: msg.channels,
          pcm48k: msg.pcm48k,
          sampleRate: msg.sampleRate,
          durationSec: msg.durationSec,
          g2p: msg.g2p,
          charTimings: msg.charTimings,
          synthesisMs: msg.synthesisMs,
        });
      } else if (msg.type === 'error') {
        updateProgress({ status: 'error', error: msg.message });
        cur.reject(new Error(msg.message || 'Programmatic Han TTS worker error'));
      }
      pumpQueue();
    };
    w.onerror = () => {
      workerFailed = true;
      try {
        w.terminate();
      } catch {
        // ignore
      }
      workerInstance = null;
      const failed: QueuedHanTask[] = [];
      if (activeTask) {
        failed.push(activeTask);
        activeTask = null;
      }
      while (taskQueue.length > 0) {
        const t = taskQueue.shift();
        if (t) failed.push(t);
      }
      for (const task of failed) {
        void runDirectFallback(task.text, task.opts)
          .then((res) => {
            inflightByKey.delete(task.cacheKey);
            task.resolve(res);
          })
          .catch((err) => {
            inflightByKey.delete(task.cacheKey);
            task.reject(err instanceof Error ? err : new Error(String(err)));
          });
      }
    };
    workerInstance = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

async function runDirectFallback(
  text: string,
  opts: ProgrammaticHanSynthesisOptions
): Promise<AsyncProgrammaticHanResult> {
  const mod = await import('./programmaticHanTts');
  const res = await mod.synthesizeProgrammaticHanLoaded(text, opts, (loaded, total) => {
    const done = total > 0 && loaded >= total;
    updateProgress({
      status: done ? 'ready' : 'downloading',
      loadedBytes: loaded,
      totalBytes: Math.max(total, loaded),
    });
  });
  updateProgress({
    status: 'ready',
    loadedBytes: TOTAL_WEIGHT_BYTES_EST,
    totalBytes: TOTAL_WEIGHT_BYTES_EST,
    error: undefined,
  });
  return {
    channels: res.channels,
    pcm48k: res.pcm48k,
    sampleRate: res.sampleRate,
    durationSec: res.durationSec,
    g2p: res.g2p,
    charTimings: res.charTimings,
    synthesisMs: res.synthesisMs,
  };
}

function pumpQueue(): void {
  if (activeTask || taskQueue.length === 0) return;
  const worker = getOrCreateWorker();
  if (!worker) {
    const task = taskQueue.shift()!;
    activeTask = task;
    void runDirectFallback(task.text, task.opts)
      .then((res) => {
        if (activeTask === task) activeTask = null;
        inflightByKey.delete(task.cacheKey);
        task.resolve(res);
        pumpQueue();
      })
      .catch((err) => {
        if (activeTask === task) activeTask = null;
        inflightByKey.delete(task.cacheKey);
        task.reject(err instanceof Error ? err : new Error(String(err)));
        pumpQueue();
      });
    return;
  }

  let pickIdx = taskQueue.findIndex((t) => t.priority === 'high');
  if (pickIdx < 0) pickIdx = 0;
  const [task] = taskQueue.splice(pickIdx, 1);
  activeTask = task;

  void ensureUnihanPinyinLoaded()
    .then(() => {
      if (activeTask !== task) return;
      const g2p =
        task.g2p ??
        analyzeBuddhistChineseG2p(
          task.text,
          task.opts.isMantraContext !== undefined
            ? { isMantraContext: task.opts.isMantraContext }
            : undefined
        );
      worker.postMessage({
        type: 'synthesize',
        reqId: task.reqId,
        g2p,
        opts: task.opts,
      });
    })
    .catch((err) => {
      if (activeTask === task) activeTask = null;
      inflightByKey.delete(task.cacheKey);
      task.reject(err instanceof Error ? err : new Error(String(err)));
      pumpQueue();
    });
}

export function warmupProgrammaticHanWorker(): void {
  if (warmupSent) return;
  const worker = getOrCreateWorker();
  if (!worker) return;
  warmupSent = true;
  if (currentProgress.status === 'idle') {
    updateProgress({ status: 'downloading' });
  }
  worker.postMessage({ type: 'warmup', reqId: nextReqId++ });
}

export function cancelQueuedProgrammaticHanPrefetches(): void {
  for (let i = taskQueue.length - 1; i >= 0; i--) {
    if (taskQueue[i].priority === 'low') {
      const [removed] = taskQueue.splice(i, 1);
      inflightByKey.delete(removed.cacheKey);
      removed.reject(new Error('Prefetch cancelled'));
    }
  }
}

export function synthesizeProgrammaticHanAsync(
  text: string,
  opts: ProgrammaticHanSynthesisOptions,
  cacheKey: string,
  priority: 'high' | 'low' = 'high'
): Promise<AsyncProgrammaticHanResult> {
  const existing = inflightByKey.get(cacheKey);
  if (existing) {
    if (priority === 'high') {
      const queued = taskQueue.find((t) => t.cacheKey === cacheKey);
      if (queued) queued.priority = 'high';
    }
    return existing;
  }

  if (!canUseModuleWorker()) {
    const p = runDirectFallback(text, opts).finally(() => {
      inflightByKey.delete(cacheKey);
    });
    inflightByKey.set(cacheKey, p);
    return p;
  }

  const p = new Promise<AsyncProgrammaticHanResult>((resolve, reject) => {
    const task: QueuedHanTask = {
      reqId: nextReqId++,
      cacheKey,
      priority,
      text,
      opts,
      resolve,
      reject,
    };
    taskQueue.push(task);
    pumpQueue();
  });

  inflightByKey.set(cacheKey, p);
  return p;
}
