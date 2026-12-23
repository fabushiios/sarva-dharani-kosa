/**
 * src/core/chanting/phonetic/streamingFrontend.ts
 *
 * Sliding-window streaming wrapper around the (non-causal) ZIPA CTC phone recognizer.
 *
 *   mic PCM (16 kHz) -> every `hop` run the model on the last `window` seconds
 *                    -> emit token log-probs on a global 20 ms frame grid
 *
 * Windows always start on multiples of 320 samples (one output frame) so that frames from
 * overlapping windows land on the same global grid. Frames close to a window's left edge lack
 * left context, so they are only written when no better (later) window will cover them; frames
 * older than the next window's left margin are reported as COMMITTED (final).
 *
 * Environment-agnostic: the actual ONNX execution is injected (`ZipaRunner`), so the same code
 * runs in the browser Web Worker (onnxruntime-web) and the Node evaluation harness.
 */

import { FBANK_NUM_BINS, computeKaldiFbank } from './kaldiFbank';
import { ZIPA_VOCAB_SIZE } from './phoneInventory';

export const SAMPLES_PER_OUTPUT_FRAME = 320; // 20 ms @ 16 kHz
export const OUTPUT_FRAME_MS = 20;

export type ZipaRunner = (
  feats: Float32Array,
  numFeatFrames: number
) => Promise<{ logProbs: Float32Array; numOutFrames: number }>;

export interface StreamingFrontendOptions {
  windowSec: number;
  hopSec: number;
  /** Left-context margin; frames within it of a window start are not trusted */
  leftMarginSec: number;
  /** Peak-amplitude gate below which a hop is treated as silence (model skipped) */
  silenceGate: number;
}

export const DEFAULT_FRONTEND_OPTIONS: StreamingFrontendOptions = {
  windowSec: 1.4,
  hopSec: 0.08,
  leftMarginSec: 0.32,
  silenceGate: 0.004,
};

export interface FrontendChunk {
  /** Global output-frame index of the first row in `tokenLogProbs` */
  startFrame: number;
  numFrames: number;
  /** Row-major (numFrames x 127) token log-probs */
  tokenLogProbs: Float32Array;
  /** All global frames < commitBefore are final and will never be rewritten */
  commitBefore: number;
  /** Model inference wall time (ms) */
  inferenceMs: number;
  /** End of the processed audio, in global output frames */
  audioEndFrame: number;
}

export class ZipaStreamingFrontend {
  private readonly runner: ZipaRunner;
  readonly opts: StreamingFrontendOptions;
  private readonly windowSamples: number;
  private readonly hopSamples: number;
  private readonly leftMarginFrames: number;
  private buf: Float32Array;
  private bufStart = 0; // global sample index of buf[0]
  private total = 0; // global samples received
  private processedEnd = 0; // global sample index up to which windows were run
  private busy = false;

  constructor(runner: ZipaRunner, opts: Partial<StreamingFrontendOptions> = {}) {
    this.runner = runner;
    this.opts = { ...DEFAULT_FRONTEND_OPTIONS, ...opts };
    const toFrames = (sec: number) => Math.max(1, Math.round((sec * 16000) / SAMPLES_PER_OUTPUT_FRAME));
    this.windowSamples = toFrames(this.opts.windowSec) * SAMPLES_PER_OUTPUT_FRAME;
    this.hopSamples = toFrames(this.opts.hopSec) * SAMPLES_PER_OUTPUT_FRAME;
    this.leftMarginFrames = toFrames(this.opts.leftMarginSec);
    this.buf = new Float32Array(this.windowSamples * 4);
  }

  get receivedSamples(): number {
    return this.total;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  reset(): void {
    this.bufStart = 0;
    this.total = 0;
    this.processedEnd = 0;
  }

  pushPcm(chunk: Float32Array): void {
    const used = this.total - this.bufStart;
    if (used + chunk.length > this.buf.length) {
      // keep only what the next window needs
      const keepFrom = Math.max(this.bufStart, this.total - this.windowSamples - this.hopSamples);
      const keep = this.total - keepFrom;
      const nextLen = Math.max(this.buf.length, (keep + chunk.length) * 2);
      const next = new Float32Array(nextLen);
      next.set(this.buf.subarray(keepFrom - this.bufStart, used));
      this.buf = next;
      this.bufStart = keepFrom;
    }
    this.buf.set(chunk, this.total - this.bufStart);
    this.total += chunk.length;
  }

  /** True when at least one hop of new audio is waiting. */
  hasPendingHop(): boolean {
    return this.total - this.processedEnd >= this.hopSamples;
  }

  /**
   * Runs ONE window on the newest audio (skipping intermediate hops if inference fell behind).
   * When `final` is set, processes whatever remains (end of session).
   */
  async step(final = false): Promise<FrontendChunk | null> {
    if (this.busy) return null;
    const alignedEnd = Math.floor(this.total / SAMPLES_PER_OUTPUT_FRAME) * SAMPLES_PER_OUTPUT_FRAME;
    if (!final && alignedEnd - this.processedEnd < this.hopSamples) return null;
    if (alignedEnd <= this.processedEnd) return null;
    this.busy = true;
    try {
      const we = alignedEnd;
      const ws = Math.max(0, we - this.windowSamples);
      const wsFrame = ws / SAMPLES_PER_OUTPUT_FRAME;
      const pcm = this.buf.subarray(ws - this.bufStart, we - this.bufStart);

      let peak = 0;
      const newFrom = Math.max(ws, this.processedEnd) - ws;
      for (let i = newFrom; i < pcm.length; i++) {
        const a = Math.abs(pcm[i]);
        if (a > peak) peak = a;
      }

      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      let logProbs: Float32Array;
      let numOut: number;
      let silent = false;
      if (peak < this.opts.silenceGate && this.processedEnd > 0) {
        // Silent hop: synthesize "certain blank" rows instead of spending inference
        silent = true;
        numOut = Math.floor(pcm.length / SAMPLES_PER_OUTPUT_FRAME);
        logProbs = new Float32Array(numOut * ZIPA_VOCAB_SIZE).fill(-30);
        for (let f = 0; f < numOut; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      } else {
        const { data, numFrames } = computeKaldiFbank(pcm);
        const out = await this.runner(data, numFrames);
        logProbs = out.logProbs;
        numOut = out.numOutFrames;
      }
      const inferenceMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

      // Rows to write: skip the untrusted left margin unless this is the very first window.
      // Silent windows only fill the newly received region (older rows hold real speech).
      const firstTrusted = ws === 0 ? 0 : this.leftMarginFrames;
      const prevEndFrame = this.processedEnd / SAMPLES_PER_OUTPUT_FRAME;
      // never leave a gap: if the trusted region starts after what we already have, start earlier
      const writeFrom = silent
        ? Math.min(numOut, Math.max(0, prevEndFrame - wsFrame))
        : Math.min(firstTrusted, Math.max(0, prevEndFrame - wsFrame));
      const rows = Math.max(0, numOut - writeFrom);
      const tokenLogProbs = logProbs.slice(writeFrom * ZIPA_VOCAB_SIZE, numOut * ZIPA_VOCAB_SIZE);

      this.processedEnd = we;
      const nextWs = Math.max(0, we + this.hopSamples - this.windowSamples);
      const commitBefore = final
        ? wsFrame + numOut
        : nextWs > 0
          ? nextWs / SAMPLES_PER_OUTPUT_FRAME + this.leftMarginFrames
          : 0;

      return {
        startFrame: wsFrame + writeFrom,
        numFrames: rows,
        tokenLogProbs,
        commitBefore,
        inferenceMs,
        audioEndFrame: we / SAMPLES_PER_OUTPUT_FRAME,
      };
    } finally {
      this.busy = false;
    }
  }
}

/** Expected fbank feature width (exported for runners that need to shape tensors). */
export const ZIPA_FEATURE_DIM = FBANK_NUM_BINS;
