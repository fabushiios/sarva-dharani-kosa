/**
 * src/services/audio/audioExportWorker.ts
 *
 * Dedicated Web Worker for high-speed off-main-thread audio export:
 * 1. C-compiled WebAssembly LAME MP3 encoding (`wasm-media-encoders`, ~45x-90x realtime)
 *    supporting both streaming chunk-by-chunk pipelining (overlapped with ONNX synthesis)
 *    and one-shot full-buffer encoding.
 * 2. Off-main-thread 48,000 Hz Neural Resonance & Vedic Svara TD-PSOLA DSP rendering
 *    so Hall / Vedic Chant exports never block the browser UI thread.
 */

import { createMp3Encoder } from 'wasm-media-encoders';
import {
  renderNeuralResonanceStereoPcm,
  type NeuralResonanceVariant,
  type ResonanceSyllableSpan,
} from './neuralResonanceDsp';

type Mp3EncoderInstance = Awaited<ReturnType<typeof createMp3Encoder>>;

interface Mp3StreamSession {
  encoder: Mp3EncoderInstance;
  channels: 1 | 2;
  parts: Uint8Array[];
  totalBytes: number;
}

const VALID_CBR_BITRATES = [
  8, 16, 24, 32, 40, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
] as const;

type ValidCbrBitrate = (typeof VALID_CBR_BITRATES)[number];

function clampMp3Bitrate(kbps: number): ValidCbrBitrate {
  let best: ValidCbrBitrate = 192;
  let bestDiff = Infinity;
  for (const candidate of VALID_CBR_BITRATES) {
    const diff = Math.abs(candidate - kbps);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

const ENCODE_SLICE_SAMPLES = 48000; // 1 second per WASM call keeps output buffer compact
const sessions = new Map<string, Mp3StreamSession>();
const idleEncoders: Mp3EncoderInstance[] = [];
const abortedIds = new Set<number>();

async function acquireMp3Encoder(): Promise<Mp3EncoderInstance> {
  const cached = idleEncoders.pop();
  if (cached) return cached;
  return createMp3Encoder();
}

function releaseMp3Encoder(enc: Mp3EncoderInstance | null | undefined): void {
  if (!enc || idleEncoders.length >= 2) return;
  idleEncoders.push(enc);
}

function encodeFloatChannelsIntoParts(
  encoder: Mp3EncoderInstance,
  channels: 1 | 2,
  left: Float32Array,
  right: Float32Array | null,
  parts: Uint8Array[],
  onProgress?: (ratio: number) => void,
  jobId?: number
): number {
  const totalSamples = left.length;
  let addedBytes = 0;

  for (let offset = 0; offset < totalSamples; offset += ENCODE_SLICE_SAMPLES) {
    if (jobId !== undefined && abortedIds.has(jobId)) {
      abortedIds.delete(jobId);
      throw new Error('ABORTED');
    }
    const end = Math.min(totalSamples, offset + ENCODE_SLICE_SAMPLES);
    const lSlice = left.subarray(offset, end);
    const encodedView =
      channels === 2 && right
        ? encoder.encode([lSlice, right.subarray(offset, end)])
        : encoder.encode([lSlice]);

    if (encodedView.byteLength > 0) {
      // Copy immediately: wasm-media-encoders reuses its internal WASM output buffer on next encode()
      const copy = new Uint8Array(encodedView.byteLength);
      copy.set(encodedView);
      parts.push(copy);
      addedBytes += copy.byteLength;
    }

    if (onProgress && totalSamples > ENCODE_SLICE_SAMPLES) {
      onProgress(Math.min(0.98, end / totalSamples));
    }
  }

  return addedBytes;
}

function concatParts(parts: Uint8Array[], totalBytes: number): Uint8Array {
  const output = new Uint8Array(totalBytes);
  let byteOffset = 0;
  for (const part of parts) {
    output.set(part, byteOffset);
    byteOffset += part.byteLength;
  }
  return output;
}

interface WorkerRequestMessage {
  id: number;
  type:
    | 'mp3-init'
    | 'mp3-chunk'
    | 'mp3-finalize'
    | 'mp3-abort'
    | 'mp3-encode-full'
    | 'dsp-resonance'
    | 'cancel-job';
  sessionId?: string;
  targetJobId?: number;
  channels?: number;
  sampleRate?: number;
  kbps?: number;
  leftBuffer?: ArrayBuffer;
  rightBuffer?: ArrayBuffer;
  dryBuffer?: ArrayBuffer;
  voice?: 'male' | 'female';
  variant?: NeuralResonanceVariant;
  timings?: ResonanceSyllableSpan[];
  includeOpeningBell?: boolean;
  tailSec?: number;
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<WorkerRequestMessage>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

workerScope.onmessage = async (ev: MessageEvent<WorkerRequestMessage>) => {
  const msg = ev.data;
  const { id, type } = msg;

  try {
    if (type === 'cancel-job') {
      if (typeof msg.targetJobId === 'number') {
        abortedIds.add(msg.targetJobId);
      }
      workerScope.postMessage({ id, ok: true });
      return;
    }

    if (type === 'mp3-abort') {
      if (msg.sessionId) {
        const sess = sessions.get(msg.sessionId);
        sessions.delete(msg.sessionId);
        if (sess) {
          try {
            sess.encoder.finalize();
            releaseMp3Encoder(sess.encoder);
          } catch {
            // discard encoder if finalize fails
          }
        }
      }
      workerScope.postMessage({ id, ok: true });
      return;
    }

    if (type === 'mp3-init') {
      const sessionId = msg.sessionId || `sess-${id}`;
      const channels: 1 | 2 = (msg.channels ?? 1) > 1 ? 2 : 1;
      const sampleRate = msg.sampleRate || 48000;
      const bitrate = clampMp3Bitrate(msg.kbps ?? 192);
      const encoder = await acquireMp3Encoder();
      encoder.configure({ sampleRate, channels, bitrate });
      sessions.set(sessionId, {
        encoder,
        channels,
        parts: [],
        totalBytes: 0,
      });
      workerScope.postMessage({ id, ok: true, sessionId });
      return;
    }

    if (type === 'mp3-chunk') {
      const session = msg.sessionId ? sessions.get(msg.sessionId) : undefined;
      if (!session) {
        throw new Error('MP3 streaming session not found');
      }
      if (!msg.leftBuffer) {
        workerScope.postMessage({ id, ok: true });
        return;
      }
      const left = new Float32Array(msg.leftBuffer);
      const right =
        session.channels === 2 && msg.rightBuffer ? new Float32Array(msg.rightBuffer) : null;
      if (left.length > 0) {
        session.totalBytes += encodeFloatChannelsIntoParts(
          session.encoder,
          session.channels,
          left,
          right,
          session.parts
        );
      }
      workerScope.postMessage({ id, ok: true });
      return;
    }

    if (type === 'mp3-finalize') {
      const sessionId = msg.sessionId || '';
      const session = sessions.get(sessionId);
      if (!session) {
        throw new Error('MP3 streaming session not found');
      }
      sessions.delete(sessionId);
      const flushedView = session.encoder.finalize();
      if (flushedView.byteLength > 0) {
        const copy = new Uint8Array(flushedView.byteLength);
        copy.set(flushedView);
        session.parts.push(copy);
        session.totalBytes += copy.byteLength;
      }
      releaseMp3Encoder(session.encoder);
      const output = concatParts(session.parts, session.totalBytes);
      workerScope.postMessage({ id, ok: true, mp3Buffer: output.buffer }, [output.buffer]);
      return;
    }

    if (type === 'mp3-encode-full') {
      const channels: 1 | 2 = (msg.channels ?? 1) > 1 ? 2 : 1;
      const sampleRate = msg.sampleRate || 48000;
      const bitrate = clampMp3Bitrate(msg.kbps ?? 192);
      const left = msg.leftBuffer ? new Float32Array(msg.leftBuffer) : new Float32Array(0);
      const right =
        channels === 2 && msg.rightBuffer ? new Float32Array(msg.rightBuffer) : null;

      const encoder = await acquireMp3Encoder();
      encoder.configure({ sampleRate, channels, bitrate });
      const parts: Uint8Array[] = [];
      let totalBytes = encodeFloatChannelsIntoParts(
        encoder,
        channels,
        left,
        right,
        parts,
        (ratio) => {
          workerScope.postMessage({ id, type: 'progress', ratio });
        },
        id
      );

      if (abortedIds.has(id)) {
        abortedIds.delete(id);
        try {
          encoder.finalize();
          releaseMp3Encoder(encoder);
        } catch {
          // ignore
        }
        throw new Error('ABORTED');
      }

      const flushedView = encoder.finalize();
      if (flushedView.byteLength > 0) {
        const copy = new Uint8Array(flushedView.byteLength);
        copy.set(flushedView);
        parts.push(copy);
        totalBytes += copy.byteLength;
      }
      releaseMp3Encoder(encoder);
      const output = concatParts(parts, totalBytes);
      workerScope.postMessage({ id, ok: true, mp3Buffer: output.buffer }, [output.buffer]);
      return;
    }

    if (type === 'dsp-resonance') {
      if (!msg.dryBuffer || !msg.variant) {
        throw new Error('Missing DSP resonance parameters');
      }
      const dry = new Float32Array(msg.dryBuffer);
      const res = renderNeuralResonanceStereoPcm(dry, {
        sampleRate: msg.sampleRate || 48000,
        voice: msg.voice || 'male',
        variant: msg.variant,
        timings: msg.timings,
        includeOpeningBell: msg.includeOpeningBell ?? true,
        tailSec: msg.tailSec,
      });
      workerScope.postMessage(
        {
          id,
          ok: true,
          leftBuffer: res.left.buffer,
          rightBuffer: res.right.buffer,
          durationSec: res.durationSec,
          tonicHz: res.tonicHz,
        },
        [res.left.buffer, res.right.buffer]
      );
      return;
    }

    throw new Error(`Unknown audioExportWorker command: ${String(type)}`);
  } catch (err) {
    abortedIds.delete(id);
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ id, ok: false, error: message });
  }
};
