/**
 * src/services/audio/programmaticSanskritClient.ts
 *
 * Non-blocking Priority-Queued Off-Thread Client for Programmatic Classical Sanskrit TTS.
 * - Executes synthesis inside `programmaticSanskritWorker.ts` in browser environments so
 *   60fps `requestAnimationFrame` syllable highlighting NEVER drops frames or skips syllables.
 * - Deduplicates concurrent/lookahead requests by `cacheKey` and supports high-priority preemption
 *   of queued background prefetch tasks when the user switches verse/voice/mode.
 * - Transparently falls back to direct local synthesis in Node/Vitest/SSR environments without Worker.
 */

import type { ProgrammaticSynthesisOptions } from './programmaticSanskritTts';
import type { PlannedSyllableTiming } from '../../core/sanskrit/sanskritPhoneticBlueprint';
import type { ProgrammaticWorkerRes } from './programmaticSanskritWorker';

export interface AsyncProgrammaticSynthesisResult {
  channels: Float32Array[];
  sampleRate: number;
  durationSec: number;
  syllableTimings: PlannedSyllableTiming[];
  synthesisMs: number;
}

interface QueuedSynthTask {
  reqId: number;
  cacheKey: string;
  priority: 'high' | 'low';
  text: string;
  opts: ProgrammaticSynthesisOptions;
  resolve: (res: AsyncProgrammaticSynthesisResult) => void;
  reject: (err: Error) => void;
}

let workerInstance: Worker | null = null;
let workerFailed = false;
let nextReqId = 1;
let activeTask: QueuedSynthTask | null = null;
const taskQueue: QueuedSynthTask[] = [];
const inflightByKey = new Map<string, Promise<AsyncProgrammaticSynthesisResult>>();
let warmupSent = false;

function canUseModuleWorker(): boolean {
  return typeof Worker !== 'undefined' && typeof window !== 'undefined' && !workerFailed;
}

function getOrCreateWorker(): Worker | null {
  if (!canUseModuleWorker()) return null;
  if (workerInstance) return workerInstance;
  try {
    const w = new Worker(new URL('./programmaticSanskritWorker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (ev: MessageEvent<ProgrammaticWorkerRes>) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'warmup-done') return;

      const cur = activeTask;
      if (!cur || cur.reqId !== msg.reqId) return;
      activeTask = null;
      inflightByKey.delete(cur.cacheKey);

      if (msg.type === 'synth-done') {
        cur.resolve({
          channels: msg.channels,
          sampleRate: msg.sampleRate,
          durationSec: msg.durationSec,
          syllableTimings: msg.syllableTimings,
          synthesisMs: msg.synthesisMs,
        });
      } else if (msg.type === 'error') {
        cur.reject(new Error(msg.message || 'Programmatic Sanskrit worker error'));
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
      // Gracefully recover active & queued tasks on fallback path
      const failedTasks: QueuedSynthTask[] = [];
      if (activeTask) {
        failedTasks.push(activeTask);
        activeTask = null;
      }
      while (taskQueue.length > 0) {
        const t = taskQueue.shift();
        if (t) failedTasks.push(t);
      }
      for (const task of failedTasks) {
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
  opts: ProgrammaticSynthesisOptions
): Promise<AsyncProgrammaticSynthesisResult> {
  const mod = await import('./programmaticSanskritTts');
  const res = mod.synthesizeProgrammaticSanskrit(text, opts);
  return {
    channels: res.channels,
    sampleRate: res.sampleRate,
    durationSec: res.durationSec,
    syllableTimings: res.blueprint.syllableTimings,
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

  // Always pick the earliest high-priority task before any low-priority prefetch
  let pickIdx = taskQueue.findIndex((t) => t.priority === 'high');
  if (pickIdx < 0) pickIdx = 0;
  const [task] = taskQueue.splice(pickIdx, 1);
  activeTask = task;
  worker.postMessage({
    type: 'synthesize',
    reqId: task.reqId,
    text: task.text,
    opts: task.opts,
  });
}

/**
 * Warms embedded Int8 weights inside the Web Worker without touching the main UI thread.
 */
export function warmupProgrammaticSanskritWorker(): void {
  if (warmupSent) return;
  const worker = getOrCreateWorker();
  if (!worker) return;
  warmupSent = true;
  if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
    void caches.delete('sarva-dharani-prog-vits-v6').catch(() => {});
  }
  worker.postMessage({ type: 'warmup', reqId: nextReqId++ });
}

/**
 * Cancels queued (not-yet-started) low-priority lookahead prefetch tasks so interactive clicks
 * and verse seeks get immediate worker priority.
 */
export function cancelQueuedProgrammaticPrefetches(): void {
  for (let i = taskQueue.length - 1; i >= 0; i--) {
    if (taskQueue[i].priority === 'low') {
      const [removed] = taskQueue.splice(i, 1);
      inflightByKey.delete(removed.cacheKey);
      removed.reject(new Error('Prefetch cancelled'));
    }
  }
}

/**
 * Synthesizes Sanskrit audio asynchronously off the main thread, deduplicating identical cacheKeys.
 */
export function synthesizeProgrammaticSanskritAsync(
  text: string,
  opts: ProgrammaticSynthesisOptions,
  cacheKey: string,
  priority: 'high' | 'low' = 'high'
): Promise<AsyncProgrammaticSynthesisResult> {
  const existing = inflightByKey.get(cacheKey);
  if (existing) {
    // Promote queued low-priority task to high priority if playback now needs it immediately
    if (priority === 'high') {
      const queued = taskQueue.find((t) => t.cacheKey === cacheKey);
      if (queued) queued.priority = 'high';
    }
    return existing;
  }

  // In Node/Vitest (no Worker), execute directly via lazy import with microtask scheduling
  if (!canUseModuleWorker()) {
    const p = runDirectFallback(text, opts).finally(() => {
      inflightByKey.delete(cacheKey);
    });
    inflightByKey.set(cacheKey, p);
    return p;
  }

  const p = new Promise<AsyncProgrammaticSynthesisResult>((resolve, reject) => {
    const task: QueuedSynthTask = {
      reqId: nextReqId++,
      cacheKey,
      priority,
      text,
      opts,
      resolve,
      reject,
    };
    if (priority === 'high') {
      // Insert ahead of all low-priority prefetches while preserving FIFO among high-priority tasks
      const firstLow = taskQueue.findIndex((t) => t.priority === 'low');
      if (firstLow >= 0) taskQueue.splice(firstLow, 0, task);
      else taskQueue.push(task);
    } else {
      taskQueue.push(task);
    }
    pumpQueue();
  });
  inflightByKey.set(cacheKey, p);
  return p;
}
