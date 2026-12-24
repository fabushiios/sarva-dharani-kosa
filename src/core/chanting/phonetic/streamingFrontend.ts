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

export type FrontendNoiseSensitivity = 'gentle' | 'balanced' | 'sensitive';

export interface FrontendNoiseProfile {
  /** Peak-amplitude gate below which a hop is treated as silence */
  silenceGate: number;
  /** Minimum RMS energy required for a hop to count as near-field voice */
  minRmsGate: number;
  /** Multiplier above tracked steady ambient noise floor (0 disables adaptive floor) */
  noiseFloorSnr: number;
  /** Upper cap on the adaptive RMS gate so loud rooms never block close-up chanting */
  maxAdaptiveRmsGate: number;
}

/**
 * Near-field acoustic gating presets mapped from the UI's anti-interference / sensitivity mode:
 * - `gentle`:   strong noise rejection (noisy rooms / nearby TV — close-up voice only)
 * - `balanced`: default balanced rejection (filters distant TV & room ambiance, keeps soft chanting)
 * - `sensitive`: quiet-room / whisper mode (minimal RMS floor)
 */
export function getFrontendNoiseProfile(sensitivity: FrontendNoiseSensitivity = 'balanced'): FrontendNoiseProfile {
  switch (sensitivity) {
    case 'gentle':
      return {
        silenceGate: 0.024,
        minRmsGate: 0.018,
        noiseFloorSnr: 2.4,
        maxAdaptiveRmsGate: 0.055,
      };
    case 'sensitive':
      return {
        silenceGate: 0.004,
        minRmsGate: 0.0035,
        noiseFloorSnr: 1.5,
        maxAdaptiveRmsGate: 0.02,
      };
    case 'balanced':
    default:
      return {
        silenceGate: 0.0085,
        minRmsGate: 0.0055,
        noiseFloorSnr: 2.0,
        maxAdaptiveRmsGate: 0.032,
      };
  }
}

export interface StreamingFrontendOptions {
  windowSec: number;
  hopSec: number;
  /** Left-context margin; frames within it of a window start are not trusted */
  leftMarginSec: number;
  /** Peak-amplitude gate below which a hop is treated as silence (model skipped after hangover) */
  silenceGate: number;
  /** Minimum hop RMS energy required to count as near-field voice (filters faint room/TV bleed) */
  minRmsGate?: number;
  /** Adaptive ambient noise-floor multiplier (0 disables adaptive floor tracking) */
  noiseFloorSnr?: number;
  /** Maximum RMS threshold the adaptive ambient noise floor may raise the gate to */
  maxAdaptiveRmsGate?: number;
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
}

const DEFAULT_NOISE_PROFILE = getFrontendNoiseProfile('balanced');

export const DEFAULT_FRONTEND_OPTIONS: StreamingFrontendOptions = {
  windowSec: 0.96,
  hopSec: 0.04,
  leftMarginSec: 0.24,
  silenceGate: DEFAULT_NOISE_PROFILE.silenceGate,
  minRmsGate: DEFAULT_NOISE_PROFILE.minRmsGate,
  noiseFloorSnr: DEFAULT_NOISE_PROFILE.noiseFloorSnr,
  maxAdaptiveRmsGate: DEFAULT_NOISE_PROFILE.maxAdaptiveRmsGate,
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
}

const FBANK_RING_SLOTS = 256; // power of 2 (>= 2.56 s of 10 ms fbank frames)
const FBANK_RING_MASK = FBANK_RING_SLOTS - 1;
const ADAPTIVE_DOWNSHIFT_MS = 130;
const ADAPTIVE_UPSHIFT_MS = 105;
const ADAPTIVE_MAX_COMPACT_MS = 320;
const MIN_STAT_RING_LEN = 12; // ~0.5-1.2 s rolling minimum-statistics window for steady ambient estimation
const RMS_SUBWIN_SAMPLES = 640; // 40 ms sub-window so coalesced chunks never dilute brief consonant bursts

export class ZipaStreamingFrontend {
  private readonly runner: ZipaRunner;
  readonly opts: Required<StreamingFrontendOptions>;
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
  private ambientFloorRms = 0;
  private readonly minStatRing = new Float32Array(MIN_STAT_RING_LEN);
  private minStatCount = 0;
  private minStatIdx = 0;
  private buf: Float32Array;
  private bufStart = 0; // global sample index of buf[0]
  private total = 0; // global samples received
  private processedEnd = 0; // global sample index up to which windows were run
  private lastVoicedSample = -Infinity; // global sample index of newest voiced hop
  private generation = 0; // increments on reset() so stale in-flight inference is safely dropped
  private busy = false;

  // O(1) bit-identical incremental cache for interior Kaldi fbank frames
  private readonly fbankRingData = new Float32Array(FBANK_RING_SLOTS * FBANK_NUM_BINS);
  private readonly fbankRingTag = new Int32Array(FBANK_RING_SLOTS).fill(-1);
  private featScratch: Float32Array;

  constructor(runner: ZipaRunner, opts: Partial<StreamingFrontendOptions> = {}) {
    this.runner = runner;
    const defaultCompact =
      opts.windowSec !== undefined && opts.compactWindowSec === undefined
        ? opts.windowSec
        : (DEFAULT_FRONTEND_OPTIONS.compactWindowSec ?? 0.72);
    this.opts = {
      ...DEFAULT_FRONTEND_OPTIONS,
      minRmsGate: DEFAULT_FRONTEND_OPTIONS.minRmsGate ?? DEFAULT_NOISE_PROFILE.minRmsGate,
      noiseFloorSnr: DEFAULT_FRONTEND_OPTIONS.noiseFloorSnr ?? DEFAULT_NOISE_PROFILE.noiseFloorSnr,
      maxAdaptiveRmsGate:
        DEFAULT_FRONTEND_OPTIONS.maxAdaptiveRmsGate ?? DEFAULT_NOISE_PROFILE.maxAdaptiveRmsGate,
      silentHangoverSec: DEFAULT_FRONTEND_OPTIONS.silentHangoverSec ?? 0.24,
      minWindowSec: DEFAULT_FRONTEND_OPTIONS.minWindowSec ?? 0.16,
      rightPadFrames: DEFAULT_FRONTEND_OPTIONS.rightPadFrames ?? ZIPA_DEFAULT_RIGHT_PAD_FRAMES,
      compactWindowSec: defaultCompact,
      ...opts,
    };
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

  /** Current tracked ambient room noise RMS floor (for diagnostics/tests). */
  get trackedAmbientRms(): number {
    return this.ambientFloorRms;
  }

  /** Dynamically updates near-field noise gating parameters (e.g. when user toggles anti-noise level). */
  updateNoiseProfile(profile: Partial<FrontendNoiseProfile>): void {
    if (profile.silenceGate !== undefined) this.opts.silenceGate = Math.max(0, profile.silenceGate);
    if (profile.minRmsGate !== undefined) this.opts.minRmsGate = Math.max(0, profile.minRmsGate);
    if (profile.noiseFloorSnr !== undefined) this.opts.noiseFloorSnr = Math.max(0, profile.noiseFloorSnr);
    if (profile.maxAdaptiveRmsGate !== undefined) {
      this.opts.maxAdaptiveRmsGate = Math.max(0, profile.maxAdaptiveRmsGate);
    }
  }

  reset(): void {
    this.generation += 1;
    this.bufStart = 0;
    this.total = 0;
    this.processedEnd = 0;
    this.lastVoicedSample = -Infinity;
    this.ambientFloorRms = 0;
    this.minStatCount = 0;
    this.minStatIdx = 0;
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
  }

  /** True when at least one valid window + hop of new audio is waiting. */
  hasPendingHop(): boolean {
    const alignedEnd = Math.floor(this.total / SAMPLES_PER_OUTPUT_FRAME) * SAMPLES_PER_OUTPUT_FRAME;
    if (alignedEnd < this.minWindowSamples) return false;
    return alignedEnd - this.processedEnd >= this.hopSamples;
  }

  private updateAdaptiveWindow(inferenceMs: number): void {
    if (this.compactWindowSamples >= this.windowSamples) return;
    this.emaInferenceMs =
      this.emaInferenceMs === 0 ? inferenceMs : this.emaInferenceMs * 0.7 + inferenceMs * 0.3;
    const shouldCompact =
      this.emaInferenceMs >= ADAPTIVE_DOWNSHIFT_MS && this.emaInferenceMs <= ADAPTIVE_MAX_COMPACT_MS;
    const shouldRestore =
      this.emaInferenceMs <= ADAPTIVE_UPSHIFT_MS || this.emaInferenceMs > ADAPTIVE_MAX_COMPACT_MS + 40;
    if (shouldCompact && this.activeWindowSamples !== this.compactWindowSamples) {
      this.activeWindowSamples = this.compactWindowSamples;
      this.activeLeftMarginFrames = this.compactLeftMarginFrames;
    } else if (shouldRestore && this.activeWindowSamples !== this.windowSamples) {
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

  /**
   * Runs ONE window on the newest audio (skipping intermediate hops if inference fell behind).
   * When `final` is set, processes whatever remains (end of session).
   */
  async step(final = false): Promise<FrontendChunk | null> {
    if (this.busy) return null;
    const alignedEnd = Math.floor(this.total / SAMPLES_PER_OUTPUT_FRAME) * SAMPLES_PER_OUTPUT_FRAME;
    if (!final && (alignedEnd < this.minWindowSamples || alignedEnd - this.processedEnd < this.hopSamples)) {
      return null;
    }
    if (alignedEnd <= this.processedEnd) return null;
    this.busy = true;
    const gen = this.generation;
    try {
      const curWinSamples = this.activeWindowSamples;
      const curLeftMargin = this.activeLeftMarginFrames;
      const we = alignedEnd;
      const ws = Math.max(0, we - curWinSamples);
      const wsFrame = ws / SAMPLES_PER_OUTPUT_FRAME;
      const pcm = this.buf.subarray(ws - this.bufStart, we - this.bufStart);
      const maxRealOut = Math.floor(pcm.length / SAMPLES_PER_OUTPUT_FRAME);

      let peak = 0;
      let maxSubRms = 0;
      let minSubRms = Infinity;
      const newFrom = Math.max(ws, this.processedEnd) - ws;
      const newLen = Math.max(1, pcm.length - newFrom);
      for (let subStart = newFrom; subStart < pcm.length; subStart += RMS_SUBWIN_SAMPLES) {
        const subEnd = Math.min(pcm.length, subStart + RMS_SUBWIN_SAMPLES);
        let subSumSq = 0;
        for (let i = subStart; i < subEnd; i++) {
          const s = pcm[i];
          const a = Math.abs(s);
          if (a > peak) peak = a;
          subSumSq += s * s;
        }
        const subRms = Math.sqrt(subSumSq / Math.max(1, subEnd - subStart));
        if (subRms > maxSubRms) maxSubRms = subRms;
        if (subRms < minSubRms) minSubRms = subRms;
      }
      if (!Number.isFinite(minSubRms)) {
        minSubRms = maxSubRms;
      }
      const rms = newLen > 0 ? maxSubRms : 0;

      // Minimum-statistics adaptive ambient noise-floor estimator:
      // - Drops fast whenever a quiet sub-window arrives so chanting never latches a stale high gate.
      // - Rises slowly ONLY toward the rolling ~0.5-1.2 s minimum RMS (steady ambient bed / TV hum),
      //   so rhythmic human chanting with natural inter-syllable dips NEVER self-gates soft syllables.
      this.minStatRing[this.minStatIdx] = minSubRms;
      this.minStatIdx = (this.minStatIdx + 1) % MIN_STAT_RING_LEN;
      if (this.minStatCount < MIN_STAT_RING_LEN) this.minStatCount += 1;
      let recentMinRms = minSubRms;
      for (let k = 0; k < this.minStatCount; k++) {
        if (this.minStatRing[k] < recentMinRms) recentMinRms = this.minStatRing[k];
      }
      if (this.opts.noiseFloorSnr > 0) {
        if (minSubRms < this.ambientFloorRms) {
          this.ambientFloorRms = this.ambientFloorRms * 0.78 + minSubRms * 0.22;
        } else if (
          this.minStatCount >= Math.min(8, MIN_STAT_RING_LEN) &&
          recentMinRms <= this.opts.maxAdaptiveRmsGate
        ) {
          this.ambientFloorRms = this.ambientFloorRms * 0.985 + recentMinRms * 0.015;
        }
      }
      const adaptiveRmsGate =
        this.opts.noiseFloorSnr > 0
          ? Math.min(this.opts.maxAdaptiveRmsGate, this.ambientFloorRms * this.opts.noiseFloorSnr)
          : 0;
      const effectiveRmsGate = Math.max(this.opts.minRmsGate, adaptiveRmsGate);
      const isVoicedHop = peak >= this.opts.silenceGate && rms >= effectiveRmsGate;
      if (isVoicedHop) {
        this.lastVoicedSample = we;
      }

      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      let logProbs: Float32Array;
      let numOut: number;
      let silent = false;
      const tooShortForModel = pcm.length < ZIPA_HARD_MIN_SAMPLES;
      const inHangover = we - this.lastVoicedSample <= this.hangoverSamples;
      if (tooShortForModel || (!isVoicedHop && !inHangover)) {
        // Either micro-flush below ZIPA Conv2dSubsampling floor (< 100 ms) or silence / sub-gate
        // far-field room/TV noise past right-context hangover: synthesize "certain blank" at 0% CPU.
        silent = true;
        numOut = maxRealOut;
        logProbs = new Float32Array(numOut * ZIPA_VOCAB_SIZE).fill(-30);
        for (let f = 0; f < numOut; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      } else {
        const { data, numFrames } = this.extractWindowFbank(pcm, ws);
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

      // Rows to write: skip the untrusted left margin unless this is the very first window.
      // Silent windows only fill the newly received region (older rows hold real speech).
      const firstTrusted = ws === 0 ? 0 : curLeftMargin;
      const prevEndFrame = this.processedEnd / SAMPLES_PER_OUTPUT_FRAME;
      // never leave a gap: if the trusted region starts after what we already have, start earlier
      const writeFrom = silent
        ? Math.min(numOut, Math.max(0, prevEndFrame - wsFrame))
        : Math.min(firstTrusted, Math.max(0, prevEndFrame - wsFrame));
      const rows = Math.max(0, numOut - writeFrom);
      const tokenLogProbs = logProbs.slice(writeFrom * ZIPA_VOCAB_SIZE, numOut * ZIPA_VOCAB_SIZE);

      this.processedEnd = we;
      const nextWs = Math.max(0, we + this.hopSamples - this.activeWindowSamples);
      const commitBefore = final
        ? wsFrame + numOut
        : nextWs > 0
          ? nextWs / SAMPLES_PER_OUTPUT_FRAME + this.activeLeftMarginFrames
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
