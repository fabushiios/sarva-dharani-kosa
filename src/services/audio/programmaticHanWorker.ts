/**
 * src/services/audio/programmaticHanWorker.ts
 *
 * Dedicated single-file Web Worker for Native Programmatic Chinese Buddhist TTS
 * (Matcha-OT-CFM + Vocos-16kHz + inline WASM SIMD128, zero `onnxruntime-web`,
 * zero dynamic imports, zero G2P/Unihan duplication).
 */

import {
  synthesizeProgrammaticHanFromG2pLoaded,
  warmupProgrammaticHanModelOnlyAsync,
  type ProgrammaticHanSynthesisOptions,
} from './programmaticHanSynthCore';
import type { BuddhistG2pResult } from '../../core/chinese/buddhistG2p';
import type { PlannedHanCharTiming } from '../../core/chinese/hanPhoneticBlueprint';

export interface ProgrammaticHanWorkerWarmupReq {
  type: 'warmup';
  reqId: number;
}

export interface ProgrammaticHanWorkerSynthReq {
  type: 'synthesize';
  reqId: number;
  g2p: BuddhistG2pResult;
  opts: ProgrammaticHanSynthesisOptions;
}

export type ProgrammaticHanWorkerReq =
  | ProgrammaticHanWorkerWarmupReq
  | ProgrammaticHanWorkerSynthReq;

export interface ProgrammaticHanWorkerProgressRes {
  type: 'progress';
  loadedBytes: number;
  totalBytes: number;
  status: 'downloading' | 'ready';
}

export interface ProgrammaticHanWorkerWarmupRes {
  type: 'warmup-done';
  reqId: number;
  ready: boolean;
}

export interface ProgrammaticHanWorkerSynthRes {
  type: 'synth-done';
  reqId: number;
  channels: Float32Array[];
  pcm48k: Float32Array;
  sampleRate: number;
  durationSec: number;
  g2p: BuddhistG2pResult;
  charTimings: PlannedHanCharTiming[];
  synthesisMs: number;
}

export interface ProgrammaticHanWorkerErrRes {
  type: 'error';
  reqId: number;
  message: string;
}

export type ProgrammaticHanWorkerRes =
  | ProgrammaticHanWorkerProgressRes
  | ProgrammaticHanWorkerWarmupRes
  | ProgrammaticHanWorkerSynthRes
  | ProgrammaticHanWorkerErrRes;

const workerScope = self as unknown as {
  postMessage: (msg: ProgrammaticHanWorkerRes, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent<ProgrammaticHanWorkerReq>) => void) | null;
};

let lastProgPostMs = 0;

function emitProgress(loadedBytes: number, totalBytes: number, force = false): void {
  const now = performance.now();
  if (!force && now - lastProgPostMs < 110 && loadedBytes < totalBytes) return;
  lastProgPostMs = now;
  const done = totalBytes > 0 && loadedBytes >= totalBytes;
  workerScope.postMessage({
    type: 'progress',
    loadedBytes,
    totalBytes,
    status: done ? 'ready' : 'downloading',
  });
}

workerScope.onmessage = async (ev: MessageEvent<ProgrammaticHanWorkerReq>) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === 'warmup') {
    try {
      const ready = await warmupProgrammaticHanModelOnlyAsync((loaded, total) => {
        emitProgress(loaded, total);
      });
      if (ready) emitProgress(36_460_000, 36_460_000, true);
      workerScope.postMessage({ type: 'warmup-done', reqId: msg.reqId, ready });
    } catch (err) {
      workerScope.postMessage({
        type: 'error',
        reqId: msg.reqId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === 'synthesize') {
    try {
      const res = await synthesizeProgrammaticHanFromG2pLoaded(msg.g2p, msg.opts, (loaded, total) => {
        emitProgress(loaded, total);
      });
      emitProgress(36_460_000, 36_460_000, true);

      const uniqueBuffers = new Set<ArrayBuffer>();
      const transfer: Transferable[] = [];
      for (const ch of res.channels) {
        const buf = ch.buffer as ArrayBuffer;
        if (!uniqueBuffers.has(buf)) {
          uniqueBuffers.add(buf);
          transfer.push(buf);
        }
      }
      const monoBuf = res.pcm48k.buffer as ArrayBuffer;
      if (!uniqueBuffers.has(monoBuf)) {
        uniqueBuffers.add(monoBuf);
        transfer.push(monoBuf);
      }

      workerScope.postMessage(
        {
          type: 'synth-done',
          reqId: msg.reqId,
          channels: res.channels,
          pcm48k: res.pcm48k,
          sampleRate: res.sampleRate,
          durationSec: res.durationSec,
          g2p: res.g2p,
          charTimings: res.charTimings,
          synthesisMs: res.synthesisMs,
        },
        transfer
      );
    } catch (err) {
      workerScope.postMessage({
        type: 'error',
        reqId: msg.reqId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
