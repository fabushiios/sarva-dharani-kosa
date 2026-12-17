/**
 * src/services/audio/audioExportEncoder.ts
 *
 * Pure browser-compatible 48,000 Hz MP3 (MPEG-1 Layer III, 192 kbps) & 16-bit PCM WAV
 * audio encoder, Dharani-title filename builder, clause splitter, and reliable
 * cross-browser download trigger.
 */

import { normalizeRareCharsForOsFilename } from '../../core/share/filenameSanitizer';
import {
  renderNeuralResonanceStereoPcm,
  type NeuralResonanceOptions,
  type NeuralResonanceOutput,
} from './neuralResonanceDsp';

export type AudioExportFormat = 'mp3' | 'wav';

export interface AudioExportProgress {
  phase: 'synthesizing' | 'encoding';
  completedChunks: number;
  totalChunks: number;
  percent: number;
}

export interface ExportedDharaniAudio {
  blob: Blob;
  url: string;
  format: AudioExportFormat;
  mimeType: 'audio/mpeg' | 'audio/wav';
  fileName: string;
  dharaniTitle: string;
  durationSec: number;
  sampleRate: number;
  model: string;
}

const MAX_UTF8_BASENAME_BYTES = 248;
const MP3_FRAME_SAMPLES = 1152;

const WINDOWS_RESERVED_FILENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
let sharedUtf8Encoder: TextEncoder | null = null;

function getSharedUtf8Encoder(): TextEncoder | null {
  if (typeof TextEncoder === 'undefined') return null;
  if (!sharedUtf8Encoder) {
    sharedUtf8Encoder = new TextEncoder();
  }
  return sharedUtf8Encoder;
}

/**
 * Sanitizes a Dharani title so it matches the exact displayed Dharani name
 * while remaining 100% legal on Windows, macOS, Linux, iOS, and Android filesystems.
 */
export function sanitizeDharaniFileBaseName(
  rawTitle: string | undefined | null,
  fallbackTitle = '陀罗尼音频'
): string {
  const candidate = normalizeRareCharsForOsFilename(String(rawTitle ?? ''), {
    normalizeExtA: false,
  })
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .replace(/[\\/:*?"<>|]+/g, '·')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');

  const rawBase = candidate || fallbackTitle;
  const base = WINDOWS_RESERVED_FILENAME_RE.test(rawBase) ? `${rawBase}_audio` : rawBase;

  const encoder = getSharedUtf8Encoder();
  if (!encoder) {
    return Array.from(base).slice(0, 80).join('');
  }

  if (encoder.encode(base).byteLength <= MAX_UTF8_BASENAME_BYTES) {
    return base;
  }

  let acc = '';
  let usedBytes = 0;
  for (const cp of base) {
    const code = cp.codePointAt(0) ?? 0;
    const cpBytes = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (usedBytes + cpBytes > MAX_UTF8_BASENAME_BYTES) {
      break;
    }
    acc += cp;
    usedBytes += cpBytes;
  }
  const truncated = acc.trim().replace(/[.\s]+$/g, '') || fallbackTitle;
  return WINDOWS_RESERVED_FILENAME_RE.test(truncated) ? `${truncated}_audio` : truncated;
}

/**
 * Builds the exact exported audio filename matching the Dharani's name,
 * e.g. `千手千眼观世音菩萨广大圆满无碍大悲心陀罗尼（大悲咒全本）.mp3`.
 */
export function buildDharaniAudioFileName(
  dharaniTitle: string | undefined | null,
  format: AudioExportFormat = 'mp3',
  fallbackTitle = '陀罗尼音频'
): string {
  const ext = format === 'wav' ? 'wav' : 'mp3';
  const baseName = sanitizeDharaniFileBaseName(dharaniTitle, fallbackTitle);
  return `${baseName}.${ext}`;
}

/**
 * Splits a verse's IAST text into bounded sub-clauses (`<= maxChars`) along daṇḍas or word boundaries
 * so every cloud TTS or Worker ONNX synthesis step completes quickly without hitting HTTP gateway timeouts.
 */
export function splitIastIntoExportSubclauses(
  iastText: string,
  maxChars = 220
): string[] {
  const trimmed = (iastText || '').trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  const dandaParts = trimmed
    .split(/(?<=(?:॥|।|\|\||\|))\s*/u)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  const pushOversizedByWords = (segment: string) => {
    const words = segment.split(/\s+/).filter(Boolean);
    let buf = '';
    for (const w of words) {
      if (!buf) {
        buf = w;
      } else if (buf.length + 1 + w.length <= maxChars) {
        buf += ` ${w}`;
      } else {
        chunks.push(buf);
        buf = w;
      }
    }
    if (buf) {
      chunks.push(buf);
    }
  };

  for (const part of dandaParts) {
    if (!current) {
      if (part.length <= maxChars) {
        current = part;
      } else {
        pushOversizedByWords(part);
      }
    } else if (current.length + 1 + part.length <= maxChars) {
      current += ` ${part}`;
    } else {
      chunks.push(current);
      current = '';
      if (part.length <= maxChars) {
        current = part;
      } else {
        pushOversizedByWords(part);
      }
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks.length > 0 ? chunks : [trimmed];
}

/**
 * Converts float32 PCM [-1, 1] into clamped signed 16-bit PCM samples.
 */
export function float32ToInt16Pcm(floatSamples: Float32Array): Int16Array {
  const len = floatSamples.length;
  const out = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    const raw = Number.isFinite(floatSamples[i]) ? floatSamples[i] : 0;
    const clamped = Math.max(-1, Math.min(1, raw));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return out;
}

/**
 * Encodes mono or stereo Float32Array PCM channels into standard 16-bit RIFF WAVE bytes.
 */
export function encodePcmToWavBytes(
  channels: Float32Array[],
  sampleRate = 48000
): Uint8Array {
  const safeChannels =
    channels.length > 0 && channels[0].length > 0
      ? channels
      : [new Float32Array(Math.max(480, Math.round(sampleRate * 0.05)))];

  const numChannels = Math.min(2, safeChannels.length);
  const left = safeChannels[0];
  const right = numChannels > 1 ? safeChannels[1] : left;
  const numFrames = left.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM = 1
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const rawL = Number.isFinite(left[i]) ? left[i] : 0;
    const sL = Math.max(-1, Math.min(1, rawL));
    view.setInt16(offset, sL < 0 ? Math.round(sL * 0x8000) : Math.round(sL * 0x7fff), true);
    offset += 2;
    if (numChannels > 1) {
      const rawR = Number.isFinite(right[i]) ? right[i] : sL;
      const sR = Math.max(-1, Math.min(1, rawR));
      view.setInt16(offset, sR < 0 ? Math.round(sR * 0x8000) : Math.round(sR * 0x7fff), true);
      offset += 2;
    }
  }

  return new Uint8Array(arrayBuffer);
}

function createExportAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Audio export aborted', 'AbortError');
  }
  const err = new Error('Audio export aborted');
  err.name = 'AbortError';
  return err;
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

interface ExportWorkerPending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  onProgress?: (ratio: number) => void;
}

interface ExportWorkerClient {
  request(
    payload: Record<string, unknown>,
    transfer?: Transferable[],
    onProgress?: (ratio: number) => void,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>>;
  fireAndForget(payload: Record<string, unknown>): void;
}

let sharedExportWorkerClient: ExportWorkerClient | null = null;
let exportWorkerDisabled = false;
let nextExportSessionSeq = 1;

function getExportWorkerClient(): ExportWorkerClient | null {
  if (
    exportWorkerDisabled ||
    typeof window === 'undefined' ||
    typeof Worker === 'undefined'
  ) {
    return null;
  }
  if (sharedExportWorkerClient) {
    return sharedExportWorkerClient;
  }

  try {
    const worker = new Worker(new URL('./audioExportWorker.ts', import.meta.url), {
      type: 'module',
    });
    if (typeof worker.postMessage !== 'function') {
      exportWorkerDisabled = true;
      return null;
    }

    let nextMsgId = 1;
    const pending = new Map<number, ExportWorkerPending>();

    const failAllAndDisable = (reason: string) => {
      exportWorkerDisabled = true;
      sharedExportWorkerClient = null;
      for (const [, p] of pending) {
        p.reject(new Error(reason));
      }
      pending.clear();
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    };

    worker.onmessage = (ev: MessageEvent) => {
      const data = ev.data as Record<string, unknown> | null;
      if (!data || typeof data.id !== 'number') return;
      const entry = pending.get(data.id);
      if (!entry) return;
      if (data.type === 'progress' && typeof data.ratio === 'number') {
        entry.onProgress?.(data.ratio);
        return;
      }
      pending.delete(data.id);
      if (data.ok) {
        entry.resolve(data);
      } else {
        const msg = typeof data.error === 'string' ? data.error : 'Audio export worker error';
        if (msg === 'ABORTED') {
          entry.reject(createExportAbortError());
        } else {
          entry.reject(new Error(msg));
        }
      }
    };

    worker.onerror = (ev) => {
      failAllAndDisable(ev?.message || 'Audio export worker crashed');
    };

    const client: ExportWorkerClient = {
      request(payload, transfer = [], onProgress, signal) {
        if (signal?.aborted) {
          return Promise.reject(createExportAbortError());
        }
        return new Promise<Record<string, unknown>>((resolve, reject) => {
          const id = nextMsgId++;
          let settled = false;

          const cleanup = () => {
            signal?.removeEventListener('abort', onAbort);
          };

          const onAbort = () => {
            if (settled) return;
            settled = true;
            pending.delete(id);
            cleanup();
            try {
              worker.postMessage({ id: nextMsgId++, type: 'cancel-job', targetJobId: id });
            } catch {
              // ignore
            }
            reject(createExportAbortError());
          };

          if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
          }

          pending.set(id, {
            resolve: (val) => {
              if (settled) return;
              settled = true;
              cleanup();
              resolve(val);
            },
            reject: (err) => {
              if (settled) return;
              settled = true;
              cleanup();
              reject(err);
            },
            onProgress,
          });

          try {
            worker.postMessage({ ...payload, id }, transfer);
          } catch (err) {
            if (!settled) {
              settled = true;
              pending.delete(id);
              cleanup();
              failAllAndDisable(err instanceof Error ? err.message : String(err));
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          }
        });
      },
      fireAndForget(payload) {
        try {
          worker.postMessage({ ...payload, id: nextMsgId++ });
        } catch {
          // ignore
        }
      },
    };

    sharedExportWorkerClient = client;
    return client;
  } catch {
    exportWorkerDisabled = true;
    return null;
  }
}

function copyFloat32BufferForTransfer(src: Float32Array): ArrayBuffer {
  const copy = new Float32Array(src.length);
  copy.set(src);
  return copy.buffer;
}

/**
 * Offloads 48,000 Hz Neural Resonance (`'hall'` / `'vedic-chant'`) stereo DSP rendering
 * into the Dedicated Export Worker when running in a browser, keeping the UI completely responsive.
 * Transparently falls back to in-process synchronous execution in Node/SSR/restricted environments.
 */
export async function renderNeuralResonanceOffMainThread(
  dryMonoPcm: Float32Array,
  options: NeuralResonanceOptions,
  signal?: AbortSignal
): Promise<NeuralResonanceOutput> {
  if (signal?.aborted) {
    throw createExportAbortError();
  }
  const client = getExportWorkerClient();
  if (client) {
    try {
      const dryBuf = copyFloat32BufferForTransfer(dryMonoPcm);
      const res = await client.request(
        {
          type: 'dsp-resonance',
          dryBuffer: dryBuf,
          sampleRate: options.sampleRate || 48000,
          voice: options.voice,
          variant: options.variant,
          timings: options.timings,
          includeOpeningBell: options.includeOpeningBell ?? true,
          tailSec: options.tailSec,
        },
        [dryBuf],
        undefined,
        signal
      );
      if (res.leftBuffer instanceof ArrayBuffer && res.rightBuffer instanceof ArrayBuffer) {
        return {
          left: new Float32Array(res.leftBuffer),
          right: new Float32Array(res.rightBuffer),
          durationSec:
            typeof res.durationSec === 'number'
              ? res.durationSec
              : new Float32Array(res.leftBuffer).length / (options.sampleRate || 48000),
          tonicHz: typeof res.tonicHz === 'number' ? res.tonicHz : 136.1,
        };
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw createExportAbortError();
      }
      // Fall through to in-process DSP if worker fails
    }
  }
  if (signal?.aborted) {
    throw createExportAbortError();
  }
  return renderNeuralResonanceStereoPcm(dryMonoPcm, options);
}

export interface StreamingMp3EncoderSession {
  pushChunk(channels: Float32Array[]): Promise<void>;
  finalize(): Promise<Uint8Array>;
  abort(): void;
}

/**
 * Creates a streaming C-WASM LAME MP3 encoder session (inside the Dedicated Export Worker
 * when in browser, or in-process `wasm-media-encoders` otherwise) so synthesized PCM chunks
 * are encoded concurrently WHILE remaining verses are still synthesizing.
 */
export async function createStreamingMp3Encoder(options: {
  channels: 1 | 2;
  sampleRate?: number;
  kbps?: number;
  signal?: AbortSignal;
}): Promise<StreamingMp3EncoderSession | null> {
  const { signal } = options;
  if (signal?.aborted) {
    throw createExportAbortError();
  }
  const numChannels: 1 | 2 = options.channels > 1 ? 2 : 1;
  const sampleRate = options.sampleRate || 48000;
  const kbps = clampMp3Bitrate(options.kbps ?? 192);

  // 1. Prefer Dedicated Export Worker for zero main-thread blocking & true parallel pipelining
  const client = getExportWorkerClient();
  if (client) {
    const sessionId = `mp3-stream-${nextExportSessionSeq++}`;
    try {
      await client.request(
        {
          type: 'mp3-init',
          sessionId,
          channels: numChannels,
          sampleRate,
          kbps,
        },
        [],
        undefined,
        signal
      );

      let closed = false;
      let chain: Promise<void> = Promise.resolve();

      return {
        pushChunk(chList: Float32Array[]): Promise<void> {
          if (closed || signal?.aborted) {
            return Promise.reject(createExportAbortError());
          }
          const leftSrc = chList[0];
          if (!leftSrc || leftSrc.length === 0) {
            return Promise.resolve();
          }
          const leftBuf = copyFloat32BufferForTransfer(leftSrc);
          const rightBuf =
            numChannels === 2
              ? copyFloat32BufferForTransfer(chList[1] ?? leftSrc)
              : undefined;
          const transfer: Transferable[] = rightBuf ? [leftBuf, rightBuf] : [leftBuf];

          chain = chain.then(() => {
            if (closed || signal?.aborted) {
              throw createExportAbortError();
            }
            return client
              .request(
                {
                  type: 'mp3-chunk',
                  sessionId,
                  leftBuffer: leftBuf,
                  rightBuffer: rightBuf,
                },
                transfer,
                undefined,
                signal
              )
              .then(() => undefined);
          });
          return chain;
        },
        async finalize(): Promise<Uint8Array> {
          if (closed) {
            throw createExportAbortError();
          }
          await chain;
          if (signal?.aborted) {
            closed = true;
            client.fireAndForget({ type: 'mp3-abort', sessionId });
            throw createExportAbortError();
          }
          closed = true;
          const res = await client.request(
            { type: 'mp3-finalize', sessionId },
            [],
            undefined,
            signal
          );
          if (!(res.mp3Buffer instanceof ArrayBuffer)) {
            throw new Error('MP3 worker returned invalid buffer');
          }
          return new Uint8Array(res.mp3Buffer);
        },
        abort(): void {
          if (closed) return;
          closed = true;
          client.fireAndForget({ type: 'mp3-abort', sessionId });
        },
      };
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw createExportAbortError();
      }
      // Fall through to in-process WASM streaming encoder
    }
  }

  // 2. In-process `wasm-media-encoders` streaming session (Node / Vitest / no-Worker fallback)
  try {
    const encoder = await acquireInProcessWasmMp3Encoder(signal);
    encoder.configure({ sampleRate, channels: numChannels, bitrate: kbps });
    const parts: Uint8Array[] = [];
    let totalBytes = 0;
    let closed = false;

    return {
      async pushChunk(chList: Float32Array[]): Promise<void> {
        if (closed || signal?.aborted) {
          throw createExportAbortError();
        }
        const left = chList[0];
        if (!left || left.length === 0) return;
        const right = numChannels === 2 ? chList[1] ?? left : null;
        const sliceLen = 48000;
        for (let offset = 0; offset < left.length; offset += sliceLen) {
          if (signal?.aborted) throw createExportAbortError();
          const end = Math.min(left.length, offset + sliceLen);
          const lSlice = left.subarray(offset, end);
          const encodedView =
            numChannels === 2 && right
              ? encoder.encode([lSlice, right.subarray(offset, end)])
              : encoder.encode([lSlice]);
          if (encodedView.byteLength > 0) {
            const copy = new Uint8Array(encodedView.byteLength);
            copy.set(encodedView);
            parts.push(copy);
            totalBytes += copy.byteLength;
          }
        }
      },
      async finalize(): Promise<Uint8Array> {
        if (closed || signal?.aborted) {
          throw createExportAbortError();
        }
        closed = true;
        const flushed = encoder.finalize();
        if (flushed.byteLength > 0) {
          const copy = new Uint8Array(flushed.byteLength);
          copy.set(flushed);
          parts.push(copy);
          totalBytes += copy.byteLength;
        }
        releaseInProcessWasmMp3Encoder(encoder);
        const out = new Uint8Array(totalBytes);
        let off = 0;
        for (const p of parts) {
          out.set(p, off);
          off += p.byteLength;
        }
        return out;
      },
      abort(): void {
        if (closed) return;
        closed = true;
        parts.length = 0;
        totalBytes = 0;
        try {
          encoder.finalize();
          releaseInProcessWasmMp3Encoder(encoder);
        } catch {
          // discard broken encoder
        }
      },
    };
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw createExportAbortError();
    }
    return null;
  }
}

type InProcessWasmMp3Encoder = Awaited<
  ReturnType<typeof import('wasm-media-encoders')['createMp3Encoder']>
>;

const idleInProcessWasmEncoders: InProcessWasmMp3Encoder[] = [];

async function acquireInProcessWasmMp3Encoder(
  signal?: AbortSignal
): Promise<InProcessWasmMp3Encoder> {
  if (signal?.aborted) {
    throw createExportAbortError();
  }
  const cached = idleInProcessWasmEncoders.pop();
  if (cached) return cached;
  const { createMp3Encoder } = await import('wasm-media-encoders');
  if (signal?.aborted) {
    throw createExportAbortError();
  }
  return createMp3Encoder();
}

function releaseInProcessWasmMp3Encoder(enc: InProcessWasmMp3Encoder | null | undefined): void {
  if (!enc || idleInProcessWasmEncoders.length >= 2) return;
  idleInProcessWasmEncoders.push(enc);
}

async function encodePcmToMp3BytesWithWasmInProcess(
  safeChannels: Float32Array[],
  sampleRate: number,
  kbps: number,
  onProgress?: (ratio: number) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const numChannels: 1 | 2 = safeChannels.length > 1 ? 2 : 1;
  const encoder = await acquireInProcessWasmMp3Encoder(signal);
  encoder.configure({
    sampleRate,
    channels: numChannels,
    bitrate: clampMp3Bitrate(kbps),
  });

  const left = safeChannels[0];
  const right = numChannels === 2 ? safeChannels[1] : null;
  const totalSamples = left.length;
  const sliceLen = 48000;
  const mp3Parts: Uint8Array[] = [];
  let totalByteLength = 0;

  try {
    for (let offset = 0; offset < totalSamples; offset += sliceLen) {
      if (signal?.aborted) {
        throw createExportAbortError();
      }
      const end = Math.min(totalSamples, offset + sliceLen);
      const lSlice = left.subarray(offset, end);
      const encodedView =
        numChannels === 2 && right
          ? encoder.encode([lSlice, right.subarray(offset, end)])
          : encoder.encode([lSlice]);

      if (encodedView.byteLength > 0) {
        const copy = new Uint8Array(encodedView.byteLength);
        copy.set(encodedView);
        mp3Parts.push(copy);
        totalByteLength += copy.byteLength;
      }

      if (end < totalSamples) {
        onProgress?.(Math.min(0.98, end / totalSamples));
        if (typeof window !== 'undefined') {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        if (signal?.aborted) {
          throw createExportAbortError();
        }
      }
    }

    if (signal?.aborted) {
      throw createExportAbortError();
    }

    const flushed = encoder.finalize();
    if (flushed.byteLength > 0) {
      const copy = new Uint8Array(flushed.byteLength);
      copy.set(flushed);
      mp3Parts.push(copy);
      totalByteLength += copy.byteLength;
    }
    releaseInProcessWasmMp3Encoder(encoder);
  } catch (err) {
    try {
      encoder.finalize();
      releaseInProcessWasmMp3Encoder(encoder);
    } catch {
      // discard encoder on failure
    }
    throw err;
  }

  onProgress?.(1);

  const output = new Uint8Array(totalByteLength);
  let byteOffset = 0;
  for (const part of mp3Parts) {
    output.set(part, byteOffset);
    byteOffset += part.byteLength;
  }
  return output;
}

async function encodePcmToMp3BytesWithLameJsFallback(
  safeChannels: Float32Array[],
  sampleRate: number,
  kbps: number,
  onProgress?: (ratio: number) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const lameModule = await import('@breezystack/lamejs');
  if (signal?.aborted) {
    throw createExportAbortError();
  }

  const Mp3EncoderCtor =
    lameModule.Mp3Encoder ||
    (lameModule as unknown as { default?: { Mp3Encoder?: typeof lameModule.Mp3Encoder } })
      .default?.Mp3Encoder;

  if (typeof Mp3EncoderCtor !== 'function') {
    throw new Error('MP3 编码器初始化失败 (Mp3Encoder unavailable)');
  }

  const numChannels = Math.min(2, safeChannels.length);
  const leftInt16 = float32ToInt16Pcm(safeChannels[0]);
  const rightInt16 = numChannels > 1 ? float32ToInt16Pcm(safeChannels[1]) : null;
  const encoder = new Mp3EncoderCtor(numChannels, sampleRate, kbps);

  const mp3Parts: Uint8Array[] = [];
  const totalSamples = leftInt16.length;
  let frameCounter = 0;

  for (let i = 0; i < totalSamples; i += MP3_FRAME_SAMPLES) {
    if (signal?.aborted) {
      throw createExportAbortError();
    }
    const leftChunk = leftInt16.subarray(i, i + MP3_FRAME_SAMPLES);
    const encoded =
      numChannels > 1 && rightInt16
        ? encoder.encodeBuffer(leftChunk, rightInt16.subarray(i, i + MP3_FRAME_SAMPLES))
        : encoder.encodeBuffer(leftChunk);

    if (encoded && encoded.length > 0) {
      mp3Parts.push(new Uint8Array(encoded));
    }

    frameCounter++;
    if (frameCounter % 240 === 0) {
      onProgress?.(Math.min(0.98, i / Math.max(1, totalSamples)));
      if (typeof window !== 'undefined') {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      if (signal?.aborted) {
        throw createExportAbortError();
      }
    }
  }

  if (signal?.aborted) {
    throw createExportAbortError();
  }

  const flushed = encoder.flush();
  if (flushed && flushed.length > 0) {
    mp3Parts.push(new Uint8Array(flushed));
  }
  onProgress?.(1);

  const totalByteLength = mp3Parts.reduce((acc, chunk) => acc + chunk.byteLength, 0);
  const output = new Uint8Array(totalByteLength);
  let byteOffset = 0;
  for (const part of mp3Parts) {
    output.set(part, byteOffset);
    byteOffset += part.byteLength;
  }

  return output;
}

/**
 * Encodes mono or stereo 48,000 Hz Float32Array PCM channels into MPEG-1 Layer III (.mp3) bytes
 * using C-compiled WebAssembly LAME (`wasm-media-encoders`) inside a Dedicated Web Worker
 * (~45x-90x realtime, 0ms main-thread freeze), with transparent fallback to in-process WASM
 * and `@breezystack/lamejs`.
 */
export async function encodePcmToMp3Bytes(
  channels: Float32Array[],
  sampleRate = 48000,
  kbps = 192,
  onProgress?: (ratio: number) => void,
  signal?: AbortSignal
): Promise<Uint8Array> {
  if (signal?.aborted) {
    throw createExportAbortError();
  }

  const safeChannels =
    channels.length > 0 && channels[0].length > 0
      ? channels
      : [new Float32Array(Math.max(480, Math.round(sampleRate * 0.05)))];

  // 1. Off-main-thread Dedicated Worker C-WASM LAME encoder (browser fast path)
  const client = getExportWorkerClient();
  if (client) {
    try {
      const numChannels: 1 | 2 = safeChannels.length > 1 ? 2 : 1;
      const leftBuf = copyFloat32BufferForTransfer(safeChannels[0]);
      const rightBuf =
        numChannels === 2 ? copyFloat32BufferForTransfer(safeChannels[1]) : undefined;
      const transfer: Transferable[] = rightBuf ? [leftBuf, rightBuf] : [leftBuf];

      const res = await client.request(
        {
          type: 'mp3-encode-full',
          channels: numChannels,
          sampleRate,
          kbps,
          leftBuffer: leftBuf,
          rightBuffer: rightBuf,
        },
        transfer,
        onProgress,
        signal
      );
      if (res.mp3Buffer instanceof ArrayBuffer) {
        onProgress?.(1);
        return new Uint8Array(res.mp3Buffer);
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw createExportAbortError();
      }
      // Fall through to in-process WASM encoder
    }
  }

  // 2. In-process C-WASM LAME encoder (~8x faster than pure-JS lamejs)
  try {
    return await encodePcmToMp3BytesWithWasmInProcess(
      safeChannels,
      sampleRate,
      kbps,
      onProgress,
      signal
    );
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw createExportAbortError();
    }
    // 3. Final safety net: pure-JS @breezystack/lamejs (e.g., restricted WebView without WASM)
    return encodePcmToMp3BytesWithLameJsFallback(
      safeChannels,
      sampleRate,
      kbps,
      onProgress,
      signal
    );
  }
}

/**
 * Converts a Uint8Array into a typed Blob cleanly across DOM & Node environments.
 */
export function uint8ArrayToAudioBlob(
  bytes: Uint8Array,
  mimeType: 'audio/mpeg' | 'audio/wav'
): Blob {
  const ab = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
  return new Blob([ab], { type: mimeType });
}

/**
 * Triggers an immediate browser file download with the exact Dharani filename.
 * Safely keeps the anchor and Blob URL alive long enough for Safari, Chrome, Firefox,
 * Edge, and mobile browsers to stream the file to disk.
 */
export function triggerBrowserAudioDownload(
  blob: Blob,
  fileName: string,
  existingObjectUrl?: string
): string {
  const canCreateUrl =
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  const objectUrl =
    existingObjectUrl || (canCreateUrl ? URL.createObjectURL(blob) : '');

  if (
    objectUrl &&
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function'
  ) {
    const anchor = document.createElement('a') as HTMLAnchorElement;
    anchor.href = objectUrl;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    if (anchor.style) {
      anchor.style.position = 'fixed';
      anchor.style.left = '-9999px';
      anchor.style.top = '-9999px';
      anchor.style.opacity = '0';
      anchor.style.pointerEvents = 'none';
    }

    const host = document.body || document.documentElement;
    if (host && typeof host.appendChild === 'function') {
      host.appendChild(anchor);
    }

    if (typeof anchor.click === 'function') {
      anchor.click();
    } else if (typeof MouseEvent !== 'undefined' && typeof anchor.dispatchEvent === 'function') {
      anchor.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, view: window })
      );
    }

    setTimeout(() => {
      try {
        if (anchor.parentNode) {
          anchor.parentNode.removeChild(anchor);
        }
      } catch {
        // Ignore DOM cleanup errors
      }
    }, 1500);

    if (!existingObjectUrl && typeof URL.revokeObjectURL === 'function') {
      setTimeout(() => {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Ignore revoke errors
        }
      }, 120_000);
    }
  }

  return objectUrl;
}
