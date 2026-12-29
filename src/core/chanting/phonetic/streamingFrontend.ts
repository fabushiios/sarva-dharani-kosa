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

import {
  FBANK_FRAME_SHIFT,
  FBANK_NUM_BINS,
  FBANK_SILENCE_VALUE,
  computeKaldiFbankSingleFrame,
  fbankFrameCount,
} from './kaldiFbank';
import { AcousticSpeechGate, type AcousticSpeechGateConfig } from './acousticSpeechGate';
import { ZIPA_VOCAB_SIZE } from './phoneInventory';

export const SAMPLES_PER_OUTPUT_FRAME = 320; // 20 ms @ 16 kHz
export const OUTPUT_FRAME_MS = 20;
/**
 * Hard minimum Kaldi fbank frames required by ZIPA's 3-layer Conv2dSubsampling
 * (`(T - 7) // 2 >= 1` => `T >= 9`; rounded up to 10 frames = 100 ms = 5 output frames).
 */
export const ZIPA_HARD_MIN_FEAT_FRAMES = 10;
export const ZIPA_HARD_MIN_SAMPLES = ZIPA_HARD_MIN_FEAT_FRAMES * FBANK_FRAME_SHIFT; // 1600 samples
/**
 * Right-edge silence padding frames (10 ms each) appended to fbank features so ZIPA's
 * 3-layer valid Conv2dSubsampling (`T_out = (T - 7) // 2`) emits posteriors all the way
 * to the latest captured audio frame (`(T + 8 - 7) // 2 === T / 2`), recovering ~80 ms
 * of right-edge recognition latency on provisional frames (always overwritten before commit).
 */
export const ZIPA_DEFAULT_RIGHT_PAD_FRAMES = 8;

export type ZipaRunner = (
  feats: Float32Array,
  numFeatFrames: number
) => Promise<{ logProbs: Float32Array; numOutFrames: number }>;

export interface StreamingFrontendOptions {
  windowSec: number;
  hopSec: number;
  /** Left-context margin; frames within it of a window start are not trusted */
  leftMarginSec: number;
  /** Peak-amplitude gate below which a hop is treated as silence (model skipped after hangover) */
  silenceGate: number;
  /** Trailing inference duration (sec) after the last voiced sample so final phones get full right-context */
  silentHangoverSec?: number;
  /** Minimum audio duration (sec) before the first streaming inference runs (>= 0.10 s for ZIPA Conv2dSubsampling) */
  minWindowSec?: number;
  /**
   * Synthetic Kaldi-silence fbank frames appended at the right edge of every non-silent window
   * to counter Conv2dSubsampling's 7-frame right truncation on provisional frames (default 8).
   */
  rightPadFrames?: number;
  /**
   * Compact fallback window (sec) automatically engaged on slower CPUs (when EMA inference wall
   * time is 130–320 ms) to keep per-hop latency low while maintaining ample overlap headroom.
   * Set <= 0 or equal to `windowSec` to disable adaptive shrinking.
   */
  compactWindowSec?: number;
  /**
   * Enables Layer 3 physical acoustic speech gate (anti-click, anti-cough, adaptive ambient floor).
   * Enabled by default in production; can be disabled in raw-PCM synthetic tests.
   */
  enableSpeechGate?: boolean;
  /** Minimum fused speech probability in [0, 1] required to trigger ZIPA inference (default 0.35). */
  speechGateThreshold?: number;
  /** Optional overrides for AcousticSpeechGateConfig. */
  speechGateConfig?: Partial<AcousticSpeechGateConfig>;
  /** Optional provider returning Silero VAD v5 probabilities for [startFrame, startFrame + numFrames). */
  vadProbProvider?: (startFrame: number, numFrames: number) => Float32Array | undefined;
  /** Optional provider returning CAM++ target-speaker gains [0.08, 1.0] for [startFrame, startFrame + numFrames). */
  speakerGainProvider?: (startFrame: number, numFrames: number) => Float32Array | undefined;
  /**
   * Enables a slow-attack/slow-release Soft RMS Leveler applied ONLY to the PCM copy fed into
   * ZIPA fbank extraction (target voiced RMS 0.08, gain [0.5, 4.0]). Raw PCM for VAD/AcousticGate/
   * frameRms/CAM++ is untouched.
   */
  enableSoftLeveler?: boolean;
}

export const DEFAULT_FRONTEND_OPTIONS: StreamingFrontendOptions = {
  windowSec: 0.96,
  hopSec: 0.04,
  leftMarginSec: 0.24,
  silenceGate: 0.0035,
  silentHangoverSec: 0.24,
  minWindowSec: 0.16,
  rightPadFrames: ZIPA_DEFAULT_RIGHT_PAD_FRAMES,
  compactWindowSec: 0.72,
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
  /**
   * Optional per-frame fused speech probability [0, 1] (AcousticSpeechGate + Silero VAD v5)
   * aligned to [startFrame, startFrame + numFrames) on the global 20 ms frame grid.
   */
  speechProbs?: Float32Array;
  /**
   * Optional per-frame post-HPF RMS energy aligned to [startFrame, startFrame + numFrames)
   * for near-field primary-speaker energy gating.
   */
  frameRms?: Float32Array;
  /** Optional Soft RMS Leveler gain applied to ZIPA fbank input (for diagnostics) */
  levelerGain?: number;
  /** Optional mean Silero VAD prob on this chunk (for diagnostics) */
  vadMean?: number;
}

const FBANK_RING_SLOTS = 256; // power of 2 (>= 2.56 s of 10 ms fbank frames)
const FBANK_RING_MASK = FBANK_RING_SLOTS - 1;
const ADAPTIVE_DOWNSHIFT_MS = 95;
const ADAPTIVE_UPSHIFT_MS = 65;

export class ZipaStreamingFrontend {
  private readonly runner: ZipaRunner;
  readonly opts: Required<Omit<StreamingFrontendOptions, 'speechGateConfig' | 'vadProbProvider' | 'speakerGainProvider'>>;
  private readonly speechGate: AcousticSpeechGate | null;
  private readonly speechGateThreshold: number;
  private readonly vadProbProvider?: (startFrame: number, numFrames: number) => Float32Array | undefined;
  private readonly speakerGainProvider?: (startFrame: number, numFrames: number) => Float32Array | undefined;
  private readonly windowSamples: number;
  private readonly compactWindowSamples: number;
  private readonly hopSamples: number;
  private readonly minWindowSamples: number;
  private readonly leftMarginFrames: number;
  private readonly compactLeftMarginFrames: number;
  private readonly hangoverSamples: number;
  private readonly rightPadFrames: number;
  private activeWindowSamples: number;
  private activeLeftMarginFrames: number;
  private emaInferenceMs = 0;
  private buf: Float32Array;
  private bufStart = 0; // global sample index of buf[0]
  private boundarySample = 0; // frame-aligned discontinuity boundary (pause/resume/seek)
  private total = 0; // global samples received
  private processedEnd = 0; // global sample index up to which windows were run
  private lastVoicedSample = -Infinity; // global sample index of newest voiced hop
  private generation = 0; // increments on reset()/markBoundary() so stale in-flight inference is safely dropped
  private busy = false;

  // O(1) bit-identical incremental cache for interior Kaldi fbank frames
  private readonly fbankRingData = new Float32Array(FBANK_RING_SLOTS * FBANK_NUM_BINS);
  private readonly fbankRingTag = new Int32Array(FBANK_RING_SLOTS).fill(-1);
  private featScratch: Float32Array;
  private levelerScratch: Float32Array = new Float32Array(0);
  private levelerRmsEma = 0;
  private cachedLevelerGain = 1.0;

  constructor(runner: ZipaRunner, opts: Partial<StreamingFrontendOptions> = {}) {
    this.runner = runner;
    const defaultCompact =
      opts.windowSec !== undefined && opts.compactWindowSec === undefined
        ? opts.windowSec
        : (DEFAULT_FRONTEND_OPTIONS.compactWindowSec ?? 0.72);
    const { speechGateConfig, vadProbProvider, speakerGainProvider, ...restOpts } = opts;
    this.opts = {
      ...DEFAULT_FRONTEND_OPTIONS,
      silentHangoverSec: DEFAULT_FRONTEND_OPTIONS.silentHangoverSec ?? 0.24,
      minWindowSec: DEFAULT_FRONTEND_OPTIONS.minWindowSec ?? 0.16,
      rightPadFrames: DEFAULT_FRONTEND_OPTIONS.rightPadFrames ?? ZIPA_DEFAULT_RIGHT_PAD_FRAMES,
      compactWindowSec: defaultCompact,
      enableSpeechGate: restOpts.enableSpeechGate ?? false,
      speechGateThreshold: restOpts.speechGateThreshold ?? 0.25,
      enableSoftLeveler: restOpts.enableSoftLeveler ?? false,
      ...restOpts,
    };
    this.speechGate = this.opts.enableSpeechGate ? new AcousticSpeechGate(speechGateConfig) : null;
    this.speechGateThreshold = this.opts.speechGateThreshold;
    this.vadProbProvider = vadProbProvider;
    this.speakerGainProvider = speakerGainProvider;
    const toFrames = (sec: number) => Math.max(1, Math.round((sec * 16000) / SAMPLES_PER_OUTPUT_FRAME));
    this.windowSamples = Math.max(ZIPA_HARD_MIN_SAMPLES, toFrames(this.opts.windowSec) * SAMPLES_PER_OUTPUT_FRAME);
    this.compactWindowSamples =
      this.opts.compactWindowSec > 0
        ? Math.min(
            this.windowSamples,
            Math.max(ZIPA_HARD_MIN_SAMPLES, toFrames(this.opts.compactWindowSec) * SAMPLES_PER_OUTPUT_FRAME)
          )
        : this.windowSamples;
    this.hopSamples = toFrames(this.opts.hopSec) * SAMPLES_PER_OUTPUT_FRAME;
    this.minWindowSamples = Math.min(
      this.windowSamples,
      Math.max(
        ZIPA_HARD_MIN_SAMPLES,
        this.hopSamples,
        toFrames(this.opts.minWindowSec) * SAMPLES_PER_OUTPUT_FRAME
      )
    );
    this.leftMarginFrames = toFrames(this.opts.leftMarginSec);
    this.compactLeftMarginFrames = Math.min(
      this.leftMarginFrames,
      Math.max(1, Math.floor((this.compactWindowSamples / SAMPLES_PER_OUTPUT_FRAME) * 0.25))
    );
    this.hangoverSamples = Math.max(0, Math.round(this.opts.silentHangoverSec * 16000));
    this.rightPadFrames = Math.max(0, Math.round(this.opts.rightPadFrames));
    this.activeWindowSamples = this.windowSamples;
    this.activeLeftMarginFrames = this.leftMarginFrames;
    this.buf = new Float32Array(this.windowSamples * 4);
    this.featScratch = new Float32Array(
      (fbankFrameCount(this.windowSamples) + this.rightPadFrames) * FBANK_NUM_BINS
    );
  }

  get receivedSamples(): number {
    return this.total;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  /** Active window duration (sec), which may step down to `compactWindowSec` on slower devices. */
  get activeWindowSec(): number {
    return this.activeWindowSamples / 16000;
  }

  reset(): void {
    this.generation += 1;
    this.bufStart = 0;
    this.boundarySample = 0;
    this.total = 0;
    this.processedEnd = 0;
    this.lastVoicedSample = -Infinity;
    this.levelerRmsEma = 0;
    this.cachedLevelerGain = 1.0;
    this.fbankRingTag.fill(-1);
    this.speechGate?.reset();
  }

  /**
   * Marks an audio discontinuity (pause/resume or manual seek) WITHOUT resetting the global
   * sample/frame clock: drops any in-flight window spanning pre-boundary audio and prevents
   * future Conformer windows from attending to pre-boundary PCM.
   */
  markBoundary(): void {
    this.generation += 1;
    const aligned = Math.floor(this.total / SAMPLES_PER_OUTPUT_FRAME) * SAMPLES_PER_OUTPUT_FRAME;
    if (this.total > aligned && aligned >= this.bufStart) {
      this.buf.fill(0, aligned - this.bufStart, this.total - this.bufStart);
    }
    this.boundarySample = aligned;
    this.processedEnd = Math.max(this.processedEnd, aligned);
    this.lastVoicedSample = -Infinity;
    this.fbankRingTag.fill(-1);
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
    this.speechGate?.pushPcm(chunk);
  }

  /** True when at least one valid window + hop of new audio is waiting. */
  hasPendingHop(): boolean {
    const alignedEnd = Math.floor(this.total / SAMPLES_PER_OUTPUT_FRAME) * SAMPLES_PER_OUTPUT_FRAME;
    if (alignedEnd - this.boundarySample < this.minWindowSamples) return false;
    return alignedEnd - this.processedEnd >= this.hopSamples;
  }

  /** Seeds adaptive windowing from warmup inference wall time so slower CPUs start compact on syllable #1. */
  seedInferenceMs(inferenceMs: number): void {
    if (!Number.isFinite(inferenceMs) || inferenceMs <= 0) return;
    this.emaInferenceMs = inferenceMs;
    this.updateAdaptiveWindow(inferenceMs);
  }

  private updateAdaptiveWindow(inferenceMs: number): void {
    if (this.compactWindowSamples >= this.windowSamples) return;
    this.emaInferenceMs =
      this.emaInferenceMs === 0 ? inferenceMs : this.emaInferenceMs * 0.7 + inferenceMs * 0.3;
    // Stay in compact window mode on ALL slower devices (never revert back up to a heavier window
    // when inference time is high, which previously caused multi-hundred-millisecond highlight lag).
    if (
      this.emaInferenceMs >= ADAPTIVE_DOWNSHIFT_MS &&
      this.activeWindowSamples !== this.compactWindowSamples
    ) {
      this.activeWindowSamples = this.compactWindowSamples;
      this.activeLeftMarginFrames = this.compactLeftMarginFrames;
    } else if (
      this.emaInferenceMs <= ADAPTIVE_UPSHIFT_MS &&
      this.activeWindowSamples !== this.windowSamples
    ) {
      this.activeWindowSamples = this.windowSamples;
      this.activeLeftMarginFrames = this.leftMarginFrames;
    }
  }

  /**
   * Extracts bit-identical Kaldi 80-bin fbank features for window `[ws, we)` using the O(1)
   * interior-frame ring cache so only newly arrived frames + 2 edge frames run FFT, optionally
   * appending `rightPadFrames` exact Kaldi silence frames at the right edge.
   */
  private extractWindowFbank(pcm: Float32Array, ws: number): { data: Float32Array; numFrames: number } {
    const numSamples = pcm.length;
    const realFrames = fbankFrameCount(numSamples);
    const totalFrames = realFrames > 0 ? realFrames + this.rightPadFrames : 0;
    const needed = totalFrames * FBANK_NUM_BINS;
    if (this.featScratch.length < needed) {
      this.featScratch = new Float32Array(needed);
    }
    const out = needed === this.featScratch.length ? this.featScratch : this.featScratch.subarray(0, needed);
    if (realFrames <= 0) return { data: out, numFrames: 0 };

    const wsFbank = Math.round(ws / FBANK_FRAME_SHIFT);
    const exactAligned = wsFbank * FBANK_FRAME_SHIFT === ws && realFrames * FBANK_FRAME_SHIFT === numSamples;

    for (let f = 0; f < realFrames; f++) {
      const dstOff = f * FBANK_NUM_BINS;
      if (exactAligned && f > 0 && f < realFrames - 1) {
        const globalF = wsFbank + f;
        const slot = globalF & FBANK_RING_MASK;
        const ringOff = slot * FBANK_NUM_BINS;
        if (this.fbankRingTag[slot] !== globalF) {
          computeKaldiFbankSingleFrame(pcm, numSamples, f, realFrames, this.fbankRingData, ringOff);
          this.fbankRingTag[slot] = globalF;
        }
        out.set(this.fbankRingData.subarray(ringOff, ringOff + FBANK_NUM_BINS), dstOff);
      } else {
        computeKaldiFbankSingleFrame(pcm, numSamples, f, realFrames, out, dstOff);
      }
    }
    if (this.rightPadFrames > 0) {
      out.fill(FBANK_SILENCE_VALUE, realFrames * FBANK_NUM_BINS, needed);
    }
    return { data: out, numFrames: totalFrames };
  }

  private prepareFbankPcm(pcm: Float32Array, hasSpeechEvidence: boolean): Float32Array {
    if (!this.opts.enableSoftLeveler) return pcm;
    if (hasSpeechEvidence && pcm.length > 0) {
      let sumSq = 0;
      for (let i = 0; i < pcm.length; i++) sumSq += pcm[i] * pcm[i];
      const winRms = Math.sqrt(sumSq / pcm.length);
      if (winRms >= 0.004) {
        this.levelerRmsEma =
          this.levelerRmsEma === 0 ? winRms : this.levelerRmsEma * 0.86 + winRms * 0.14;
        const targetGain = Math.max(0.5, Math.min(4.0, 0.08 / this.levelerRmsEma));
        if (Math.abs(targetGain - this.cachedLevelerGain) / Math.max(this.cachedLevelerGain, 0.1) > 0.04) {
          this.cachedLevelerGain = targetGain;
          this.fbankRingTag.fill(-1);
        }
      }
    }
    const g = this.cachedLevelerGain;
    if (Math.abs(g - 1.0) < 0.02) return pcm;
    if (this.levelerScratch.length < pcm.length) {
      this.levelerScratch = new Float32Array(pcm.length);
    }
    const out = this.levelerScratch.subarray(0, pcm.length);
    for (let i = 0; i < pcm.length; i++) {
      const s = pcm[i] * g;
      out[i] = s > 1 ? 1 : s < -1 ? -1 : s;
    }
    return out;
  }

  /**
   * Runs ONE window on the newest audio (skipping intermediate hops if inference fell behind).
   * When `final` is set, processes whatever remains (end of session).
   */
  async step(final = false): Promise<FrontendChunk | null> {
    if (this.busy) return null;
    const alignedEnd = Math.floor(this.total / SAMPLES_PER_OUTPUT_FRAME) * SAMPLES_PER_OUTPUT_FRAME;
    if (
      !final &&
      (alignedEnd - this.boundarySample < this.minWindowSamples || alignedEnd - this.processedEnd < this.hopSamples)
    ) {
      return null;
    }
    if (alignedEnd <= this.processedEnd) return null;
    this.busy = true;
    const gen = this.generation;
    try {
      const curWinSamples = this.activeWindowSamples;
      const curLeftMargin = this.activeLeftMarginFrames;
      const we = alignedEnd;
      const ws = Math.max(this.boundarySample, we - curWinSamples);
      const wsFrame = ws / SAMPLES_PER_OUTPUT_FRAME;
      const pcm = this.buf.subarray(ws - this.bufStart, we - this.bufStart);
      const maxRealOut = Math.floor(pcm.length / SAMPLES_PER_OUTPUT_FRAME);

      let peak = 0;
      const newFrom = Math.max(ws, this.processedEnd) - ws;
      for (let i = newFrom; i < pcm.length; i++) {
        const a = Math.abs(pcm[i]);
        if (a > peak) peak = a;
      }

      // Evaluate Layer 2 (Silero VAD) + Layer 3 (AcousticSpeechGate) on newly arrived frames
      const prevEndFrameForGate = Math.floor(this.processedEnd / SAMPLES_PER_OUTPUT_FRAME);
      const weFrame = we / SAMPLES_PER_OUTPUT_FRAME;
      const newFrameStart = Math.max(wsFrame, prevEndFrameForGate);
      const newFrameCount = Math.max(0, weFrame - newFrameStart);
      let hasSpeechEvidence = peak >= this.opts.silenceGate;
      if (hasSpeechEvidence && (this.speechGate || this.vadProbProvider) && newFrameCount > 0) {
        const vadNew = this.vadProbProvider?.(newFrameStart, newFrameCount);
        const fusedNew = this.speechGate
          ? this.speechGate.sampleSpeechProbs(newFrameStart, newFrameCount, vadNew)
          : vadNew;
        if (fusedNew && fusedNew.length > 0) {
          const spkNew = this.speakerGainProvider?.(newFrameStart, newFrameCount);
          let maxSp = 0;
          for (let i = 0; i < fusedNew.length; i++) {
            const g = spkNew && i < spkNew.length ? spkNew[i] : 1.0;
            // Firmly rejected background speaker (g <= 0.22) is multiplied directly;
            // uncertain vocal-register transition (0.22 < g < 1) uses sqrt(g) to prevent
            // VAD * CAM++ multiplicative avalanche from blanking out the real chanter.
            const effG = g <= 0.22 ? g : Math.sqrt(g);
            const v = fusedNew[i] * effG;
            if (v > maxSp) maxSp = v;
          }
          hasSpeechEvidence = maxSp >= this.speechGateThreshold;
        }
      }
      if (hasSpeechEvidence) {
        this.lastVoicedSample = we;
      }

      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      let logProbs: Float32Array;
      let numOut: number;
      let silent = false;
      const tooShortForModel = pcm.length < ZIPA_HARD_MIN_SAMPLES;
      const inHangover = we - this.lastVoicedSample <= this.hangoverSamples;
      if (tooShortForModel || (!hasSpeechEvidence && !inHangover && this.processedEnd > this.boundarySample)) {
        // Either micro-flush below ZIPA Conv2dSubsampling floor (< 100 ms) or true silence
        // past right-context hangover: synthesize "certain blank" rows at 0% CPU.
        silent = true;
        numOut = maxRealOut;
        logProbs = new Float32Array(numOut * ZIPA_VOCAB_SIZE).fill(-30);
        for (let f = 0; f < numOut; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      } else {
        const leveledPcm = this.prepareFbankPcm(pcm, hasSpeechEvidence);
        const { data, numFrames } = this.extractWindowFbank(leveledPcm, ws);
        const out = await this.runner(data, numFrames);
        if (gen !== this.generation) return null;
        logProbs = out.logProbs;
        numOut = Math.min(out.numOutFrames, maxRealOut);
      }
      if (gen !== this.generation) return null;
      const inferenceMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      if (!silent && pcm.length >= curWinSamples) {
        this.updateAdaptiveWindow(inferenceMs);
      }

      // Rows to write: skip the untrusted left margin unless this is the very first window after start/boundary.
      // Silent windows only fill the newly received region (older rows hold real speech).
      const firstTrusted = ws === this.boundarySample ? 0 : curLeftMargin;
      const prevEndFrame = this.processedEnd / SAMPLES_PER_OUTPUT_FRAME;
      // never leave a gap: if the trusted region starts after what we already have, start earlier
      const writeFrom = silent
        ? Math.min(numOut, Math.max(0, prevEndFrame - wsFrame))
        : Math.min(firstTrusted, Math.max(0, prevEndFrame - wsFrame));
      const rows = Math.max(0, numOut - writeFrom);
      const tokenLogProbs = logProbs.slice(writeFrom * ZIPA_VOCAB_SIZE, numOut * ZIPA_VOCAB_SIZE);

      this.processedEnd = we;
      const nextWs = Math.max(this.boundarySample, we + this.hopSamples - this.activeWindowSamples);
      const commitBefore = final
        ? wsFrame + numOut
        : nextWs > this.boundarySample
          ? nextWs / SAMPLES_PER_OUTPUT_FRAME + this.activeLeftMarginFrames
          : this.boundarySample / SAMPLES_PER_OUTPUT_FRAME;

      const outStartFrame = wsFrame + writeFrom;
      let speechProbs: Float32Array | undefined;
      let vadMean: number | undefined;
      if (rows > 0 && (this.speechGate || this.vadProbProvider || this.speakerGainProvider)) {
        const vadSlice = this.vadProbProvider?.(outStartFrame, rows);
        if (vadSlice && vadSlice.length > 0) {
          let sum = 0;
          for (let i = 0; i < vadSlice.length; i++) sum += vadSlice[i];
          vadMean = sum / vadSlice.length;
        }
        const baseSp = this.speechGate
          ? this.speechGate.sampleSpeechProbs(outStartFrame, rows, vadSlice)
          : vadSlice
            ? vadSlice.slice()
            : new Float32Array(rows).fill(1.0);
        const spkSlice = this.speakerGainProvider?.(outStartFrame, rows);
        if (spkSlice) {
          for (let i = 0; i < baseSp.length && i < spkSlice.length; i++) {
            const g = spkSlice[i];
            const effG = g <= 0.22 ? g : Math.sqrt(g);
            baseSp[i] *= effG;
          }
        }
        speechProbs = baseSp;
      }
      const frameRms =
        rows > 0 && this.speechGate
          ? this.speechGate.sampleFrameRms(outStartFrame, rows)
          : undefined;

      return {
        startFrame: outStartFrame,
        numFrames: rows,
        tokenLogProbs,
        commitBefore,
        inferenceMs,
        audioEndFrame: we / SAMPLES_PER_OUTPUT_FRAME,
        speechProbs,
        frameRms,
        levelerGain: this.opts.enableSoftLeveler ? this.cachedLevelerGain : 1.0,
        vadMean,
      };
    } finally {
      this.busy = false;
    }
  }
}

/** Expected fbank feature width (exported for runners that need to shape tensors). */
export const ZIPA_FEATURE_DIM = FBANK_NUM_BINS;
