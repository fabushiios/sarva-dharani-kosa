/**
 * src/core/chanting/phonetic/sileroVad.ts
 *
 * Environment-agnostic streaming wrapper for Silero VAD v5.1.2 (16 kHz ONNX).
 *
 * - Feeds exact [1, 576] float32 input (64-sample rolling left context + 512 new samples = 32 ms)
 *   plus [2, 1, 128] LSTM state to avoid the silent [1, 512] accuracy bug.
 * - Maps 32 ms (512-sample) VAD probabilities onto the global 20 ms (320-sample) output frame
 *   grid via exact integer sample-overlap weighting (lcm(512, 320) = 2560 samples -> 5:8 exact ratio,
 *   zero floating-point drift, zero extra latency).
 */

export const SILERO_VAD_SAMPLE_RATE = 16000;
export const SILERO_VAD_HOP_SAMPLES = 512; // 32 ms @ 16 kHz
export const SILERO_VAD_CONTEXT_SAMPLES = 64; // v5 rolling left context
export const SILERO_VAD_INPUT_SAMPLES = SILERO_VAD_CONTEXT_SAMPLES + SILERO_VAD_HOP_SAMPLES; // 576
export const SILERO_VAD_STATE_SIZE = 2 * 1 * 128; // 256
export const SILERO_VAD_V5_MIN_BYTES = 2_000_000; // v5.1.2 is 2,327,524 bytes

const OUT_FRAME_SAMPLES = 320; // 20 ms @ 16 kHz (matches SAMPLES_PER_OUTPUT_FRAME)

/** Verified pinned Silero VAD v5.1.2 ONNX upstream mirrors (exact 2,327,524 bytes). */
export const SILERO_VAD_UPSTREAM_URLS: readonly string[] = [
  'https://hf-mirror.com/deepghs/silero-vad-onnx/resolve/main/silero_vad.onnx',
  'https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.22/dist/silero_vad_v5.onnx',
  'https://huggingface.co/deepghs/silero-vad-onnx/resolve/main/silero_vad.onnx',
  'https://raw.githubusercontent.com/snakers4/silero-vad/v5.1.2/src/silero_vad/data/silero_vad.onnx',
];

export type SileroVadRunner = (
  input576: Float32Array,
  state256: Float32Array
) => Promise<{ prob: number; nextState: Float32Array }>;

export class SileroVadFrontend {
  private readonly runner: SileroVadRunner;
  private readonly context = new Float32Array(SILERO_VAD_CONTEXT_SAMPLES);
  private readonly state = new Float32Array(SILERO_VAD_STATE_SIZE);
  private readonly inputScratch = new Float32Array(SILERO_VAD_INPUT_SAMPLES);
  private pending = new Float32Array(SILERO_VAD_HOP_SAMPLES * 4);
  private pendingLen = 0;

  private static readonly RING_SIZE = 512; // ~16.4 s of 32 ms chunks
  private static readonly RING_MASK = 511;
  private readonly probRing = new Float32Array(SileroVadFrontend.RING_SIZE);
  private readonly tagRing = new Int32Array(SileroVadFrontend.RING_SIZE).fill(-1);
  private nextChunkIdx = 0;
  private generation = 0;

  constructor(runner: SileroVadRunner) {
    this.runner = runner;
  }

  get processedChunks(): number {
    return this.nextChunkIdx;
  }

  reset(): void {
    this.generation += 1;
    this.context.fill(0);
    this.state.fill(0);
    this.pendingLen = 0;
    this.tagRing.fill(-1);
    this.nextChunkIdx = 0;
  }

  /** Clears LSTM state and zeroes buffered partial chunk audio without breaking the global chunk clock. */
  resetStateOnly(): void {
    this.generation += 1;
    this.context.fill(0);
    this.state.fill(0);
    if (this.pendingLen > 0) {
      this.pending.fill(0, 0, this.pendingLen);
    }
  }

  pushPcm(samples: Float32Array): void {
    if (samples.length === 0) return;
    if (this.pendingLen + samples.length > this.pending.length) {
      const next = new Float32Array(
        Math.max(this.pending.length * 2, this.pendingLen + samples.length)
      );
      next.set(this.pending.subarray(0, this.pendingLen));
      this.pending = next;
    }
    this.pending.set(samples, this.pendingLen);
    this.pendingLen += samples.length;
  }

  /** Runs all complete 512-sample chunks currently buffered. */
  async processPending(): Promise<void> {
    const gen = this.generation;
    let offset = 0;
    try {
      while (offset + SILERO_VAD_HOP_SAMPLES <= this.pendingLen) {
        this.inputScratch.set(this.context, 0);
        this.inputScratch.set(
          this.pending.subarray(offset, offset + SILERO_VAD_HOP_SAMPLES),
          SILERO_VAD_CONTEXT_SAMPLES
        );
        const { prob, nextState } = await this.runner(this.inputScratch, this.state);
        if (gen !== this.generation) return;

        this.state.set(nextState);
        this.context.set(
          this.inputScratch.subarray(SILERO_VAD_HOP_SAMPLES, SILERO_VAD_INPUT_SAMPLES)
        );

        const k = this.nextChunkIdx++;
        const slot = k & SileroVadFrontend.RING_MASK;
        this.probRing[slot] = Number.isFinite(prob) ? Math.max(0, Math.min(1, prob)) : 0;
        this.tagRing[slot] = k;
        offset += SILERO_VAD_HOP_SAMPLES;
      }
    } finally {
      // Always trim chunks that already incremented `nextChunkIdx` (unless a full `reset()` cleared `pendingLen`).
      if (offset > 0 && this.pendingLen > 0) {
        const drop = Math.min(offset, this.pendingLen);
        const rem = this.pendingLen - drop;
        if (rem > 0) {
          this.pending.copyWithin(0, drop, this.pendingLen);
        }
        this.pendingLen = rem;
      }
    }
  }

  /**
   * Maps global 20 ms frames `[startFrame, startFrame + numFrames)` via exact integer
   * sample-overlap weighting against completed 32 ms VAD chunks.
   * Returns `undefined` before the first 512-sample chunk finishes.
   */
  sampleFrameProbs(startFrame: number, numFrames: number): Float32Array | undefined {
    if (this.nextChunkIdx === 0 || numFrames <= 0) return undefined;
    const out = new Float32Array(numFrames);
    const lastK = this.nextChunkIdx - 1;

    const getProb = (k: number): number | null => {
      const clamped = k > lastK ? lastK : k;
      if (clamped < 0) return null;
      const slot = clamped & SileroVadFrontend.RING_MASK;
      return this.tagRing[slot] === clamped ? this.probRing[slot] : null;
    };

    for (let i = 0; i < numFrames; i++) {
      const f = startFrame + i;
      const f0 = f * OUT_FRAME_SAMPLES;
      const f1 = f0 + OUT_FRAME_SAMPLES;
      const kMin = Math.floor(f0 / SILERO_VAD_HOP_SAMPLES);
      const kMax = Math.floor((f1 - 1) / SILERO_VAD_HOP_SAMPLES);
      let acc = 0;
      let wSum = 0;
      for (let k = kMin; k <= kMax; k++) {
        const p = getProb(k);
        if (p === null) continue;
        const c0 = k * SILERO_VAD_HOP_SAMPLES;
        const c1 = c0 + SILERO_VAD_HOP_SAMPLES;
        const ov = Math.min(f1, c1) - Math.max(f0, c0);
        if (ov > 0) {
          acc += p * ov;
          wSum += ov;
        }
      }
      out[i] = wSum > 0 ? acc / wSum : (getProb(lastK) ?? 1);
    }
    return out;
  }
}
