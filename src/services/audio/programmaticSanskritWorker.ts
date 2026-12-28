/**
 * src/services/audio/programmaticSanskritWorker.ts
 *
 * Dedicated module Web Worker for Native Programmatic Classical Sanskrit TTS v6.
 * Runs all neural synthesis (`Native VITS-iSTFTNet-16` + 31 KB inline WASM SIMD128) off the main
 * UI thread so 60fps karaoke syllable highlighting (`requestAnimationFrame`) NEVER stutters,
 * freezes, or skips syllables — even while pre-warming upcoming verses in the background.
 */

import {
  synthesizeProgrammaticSanskritLoaded,
  warmupProgrammaticSanskritTtsAsync,
  type ProgrammaticSynthesisOptions,
} from './programmaticSanskritTts';
import type { PlannedSyllableTiming } from '../../core/sanskrit/sanskritPhoneticBlueprint';

export interface ProgrammaticWorkerWarmupReq {
  type: 'warmup';
  reqId: number;
  voice?: 'male' | 'female';
}

export interface ProgrammaticWorkerSynthReq {
  type: 'synthesize';
  reqId: number;
  text: string;
  opts: ProgrammaticSynthesisOptions;
}

export type ProgrammaticWorkerReq = ProgrammaticWorkerWarmupReq | ProgrammaticWorkerSynthReq;

export interface ProgrammaticWorkerWarmupRes {
  type: 'warmup-done';
  reqId: number;
  ready: boolean;
}

export interface ProgrammaticWorkerSynthRes {
  type: 'synth-done';
  reqId: number;
  channels: Float32Array[];
  sampleRate: number;
  durationSec: number;
  syllableTimings: PlannedSyllableTiming[];
  synthesisMs: number;
}

export interface ProgrammaticWorkerErrRes {
  type: 'error';
  reqId: number;
  message: string;
}

export type ProgrammaticWorkerRes =
  | ProgrammaticWorkerWarmupRes
  | ProgrammaticWorkerSynthRes
  | ProgrammaticWorkerErrRes;

const workerScope = self as unknown as {
  postMessage: (msg: ProgrammaticWorkerRes, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent<ProgrammaticWorkerReq>) => void) | null;
};

workerScope.onmessage = async (ev: MessageEvent<ProgrammaticWorkerReq>) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === 'warmup') {
    try {
      const ready = await warmupProgrammaticSanskritTtsAsync(msg.voice ?? 'male');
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
      const res = await synthesizeProgrammaticSanskritLoaded(msg.text, msg.opts);
      const uniqueBuffers = new Set<ArrayBuffer>();
      const transfer: Transferable[] = [];
      for (const ch of res.channels) {
        const buf = ch.buffer as ArrayBuffer;
        if (!uniqueBuffers.has(buf)) {
          uniqueBuffers.add(buf);
          transfer.push(buf);
        }
      }
      workerScope.postMessage(
        {
          type: 'synth-done',
          reqId: msg.reqId,
          channels: res.channels,
          sampleRate: res.sampleRate,
          durationSec: res.durationSec,
          syllableTimings: res.blueprint.syllableTimings,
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
