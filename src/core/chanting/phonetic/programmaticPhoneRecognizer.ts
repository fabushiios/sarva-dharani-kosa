/**
 * src/core/chanting/phonetic/programmaticPhoneRecognizer.ts
 *
 * Pure TypeScript, zero-download, zero-WASM 16 kHz streaming acoustic-phonetic phone
 * recognizer ("程序识别") emitting calibrated 127-dim IPA log-posteriors (`FrontendChunk`)
 * on the exact global 20 ms (`320`-sample) frame grid expected by `PhoneticChantSession`.
 *
 * 4-Layer Architecture:
 *   1. Physical Speech Gate (`AcousticSpeechGate`) + 65 Hz Butterworth HPF + Causal Soft RMS Leveler:
 *      Rejects ambient silence, isolated < 40 ms clicks/taps, and dry unvoiced coughs while
 *      protecting quiet voiceless stop/affricate closures 100–160 ms before voiced vowels.
 *   2. Gate-2-Confirmed Primary Speaker Guard (`ProgrammaticSpeakerGuard`):
 *      Enrolls up to 2 vocal-register prototypes (12-dim L2-normalized DCT-II MFCC + octave-wrapped
 *      `log2(F0)`) strictly from Gate-2 confirmed chanting spans.
 *   3. Exact 10 ms Sub-Frame 80-Bin Kaldi Log-Mel + 60 ms Centered Patch Splicing (`480` dims):
 *      DC removal -> causal Soft RMS Leveler (target voiced RMS 0.08, gain [0.5, 4.0]) ->
 *      replicate-padded 0.97 pre-emphasis -> Povey window (`Hann^0.85`) -> 512-pt Radix-2 FFT ->
 *      80 Kaldi Mel filterbanks (20..7600 Hz), spliced across `[t-1, t, t+1]` (`6 x 10 ms` sub-frames
 *      = `480` dims, matching Zipformer's 60 ms Conv2d frontend).
 *   4. Embedded Int8-QAT 6-Block Multi-Scale Bottleneck Dilated ResTCN (`ProgrammaticAcousticNet`):
 *      261.0 KiB embedded Int8 weights (split across 3 clean TS shards, ~108 KiB gzipped),
 *      600 ms receptive field (`[-24..+5]` output frames) distilled with Int8 Quantization-Aware
 *      Training from the 127-token ZIPA CR-CTC teacher across multi-speaker Mandarin (拼读 & 古汉)
 *      and Classical Sanskrit speech. Incremental unclamped ring-buffer caching runs in < 2 ms per 40 ms hop.
 */

import { AcousticSpeechGate, DEFAULT_ACOUSTIC_SPEECH_GATE_CONFIG } from './acousticSpeechGate';
import type { ChantingNoiseDefenseMode } from './phoneticChantSession';
import { ZIPA_VOCAB_SIZE } from './phoneInventory';
import {
  PROGRAMMATIC_TCN_ACTIVE_IDS,
  PROGRAMMATIC_TCN_BOTTLENECK,
  PROGRAMMATIC_TCN_DIM,
  PROGRAMMATIC_TCN_IN_DIM,
  PROGRAMMATIC_TCN_LAYERS,
  PROGRAMMATIC_TCN_LOOKAHEAD_FRAMES,
  PROGRAMMATIC_TCN_RAW_FEAT_DIM,
  PROGRAMMATIC_TCN_VOCAB,
  PROGRAMMATIC_TCN_WEIGHT_SHARDS,
  type QuantizedInt8LayerSpec,
} from './programmaticAcousticWeights';
import { SAMPLES_PER_OUTPUT_FRAME, type FrontendChunk } from './streamingFrontend';

const SR = 16000;
const SUB_SHIFT = 160; // 10 ms @ 16 kHz (2 sub-frames per 20 ms output frame)
const WIN_LEN = 400; // 25 ms @ 16 kHz
const PAD_LEFT = 120; // (400 - 160) / 2
const FFT_N = 512;
const FFT_HALF = 256;
const HZ_PER_BIN = SR / FFT_N; // 31.25 Hz
const KALDI_BINS = 80;
const MFCC_DIM = 12;
const FLOAT32_EPS = 1.1920928955078125e-7;
const RMS_EPS = 1e-5;

const FRAME_RING_SIZE = 2048; // 40.96 s of 20 ms frames (prevents wrap even on long batch utterances)
const FRAME_RING_MASK = FRAME_RING_SIZE - 1;
const SPK_RING_SIZE = 2048; // 40.96 s of 20 ms speaker history
const SPK_RING_MASK = SPK_RING_SIZE - 1;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstepRise(edge0: number, edge1: number, x: number): number {
  if (x <= edge0) return 0;
  if (x >= edge1) return 1;
  const t = (x - edge0) / Math.max(1e-6, edge1 - edge0);
  return t * t * (3 - 2 * t);
}

const POVEY_400 = (() => {
  const w = new Float64Array(WIN_LEN);
  for (let i = 0; i < WIN_LEN; i++) {
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN_LEN - 1));
    w[i] = Math.pow(hann, 0.85);
  }
  return w;
})();

const BIT_REV_512 = (() => {
  const rev = new Uint16Array(FFT_N);
  for (let i = 0; i < FFT_N; i++) {
    let x = i;
    let y = 0;
    for (let b = 0; b < 9; b++) {
      y = (y << 1) | (x & 1);
      x >>= 1;
    }
    rev[i] = y;
  }
  return rev;
})();

const FFT_COS = new Float64Array(FFT_N / 2);
const FFT_SIN = new Float64Array(FFT_N / 2);
for (let i = 0; i < FFT_N / 2; i++) {
  const ang = (-2 * Math.PI * i) / FFT_N;
  FFT_COS[i] = Math.cos(ang);
  FFT_SIN[i] = Math.sin(ang);
}

function radix2Fft512(re: Float64Array, im: Float64Array): void {
  for (let i = 0; i < FFT_N; i++) {
    const j = BIT_REV_512[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let size = 2; size <= FFT_N; size <<= 1) {
    const half = size >> 1;
    const step = FFT_N / size;
    for (let start = 0; start < FFT_N; start += size) {
      for (let k = 0; k < half; k++) {
        const tw = k * step;
        const wr = FFT_COS[tw];
        const wi = FFT_SIN[tw];
        const a = start + k;
        const b = a + half;
        const tr = wr * re[b] - wi * im[b];
        const ti = wr * im[b] + wi * re[b];
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

interface KaldiMelFilter {
  startBin: number;
  weights: Float64Array;
}

const KALDI_MEL_80: readonly KaldiMelFilter[] = (() => {
  const lin2mel = (f: number) => 1127.0 * Math.log(1 + f / 700);
  const melLow = lin2mel(20);
  const melHigh = lin2mel(7600);
  const delta = (melHigh - melLow) / (KALDI_BINS + 1);
  const bank: KaldiMelFilter[] = [];
  for (let b = 0; b < KALDI_BINS; b++) {
    const left = melLow + b * delta;
    const center = melLow + (b + 1) * delta;
    const right = melLow + (b + 2) * delta;
    let first = -1;
    const row: number[] = [];
    for (let k = 0; k < FFT_HALF; k++) {
      const mel = lin2mel(HZ_PER_BIN * k);
      const up = (mel - left) / (center - left);
      const down = (right - mel) / (right - center);
      const v = Math.max(0, Math.min(up, down));
      if (v > 0) {
        if (first < 0) first = k;
        row.length = k - first + 1;
        row[k - first] = v;
      }
    }
    const w = new Float64Array(row.length);
    for (let i = 0; i < row.length; i++) w[i] = row[i] ?? 0;
    bank.push({ startBin: Math.max(0, first), weights: w });
  }
  return bank;
})();

const DCT_12_X_80 = (() => {
  const mat = new Float32Array(MFCC_DIM * KALDI_BINS);
  const scale = Math.sqrt(2 / KALDI_BINS);
  for (let c = 0; c < MFCC_DIM; c++) {
    const k = c + 1;
    for (let m = 0; m < KALDI_BINS; m++) {
      mat[c * KALDI_BINS + m] = scale * Math.cos((Math.PI * k * (m + 0.5)) / KALDI_BINS);
    }
  }
  return mat;
})();

interface DecodedLayer {
  readonly inDim: number;
  readonly outDim: number;
  readonly weights: Float32Array;
  readonly bias: Float32Array;
  readonly gamma: Float32Array | null;
}

interface DecodedBottleneckBlock {
  readonly comp: DecodedLayer;
  readonly tconv: DecodedLayer;
}

interface DecodedTcnWeights {
  readonly stem: DecodedLayer;
  readonly blocks: readonly [
    DecodedBottleneckBlock,
    DecodedBottleneckBlock,
    DecodedBottleneckBlock,
    DecodedBottleneckBlock,
    DecodedBottleneckBlock,
    DecodedBottleneckBlock,
  ];
  readonly head: DecodedLayer;
  readonly activeIds: Int32Array;
}

let cachedTcnWeights: DecodedTcnWeights | null = null;

function decodeBase64ToUint8(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binStr = atob(b64);
  const len = binStr.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = binStr.charCodeAt(i) & 0xff;
  }
  return out;
}

function hydrateInt8Layer(rawShards: readonly Uint8Array[], spec: QuantizedInt8LayerSpec): DecodedLayer {
  const { shard, inDim, outDim, byteOffset, scales, bias, gamma } = spec;
  const rawBytes = rawShards[shard];
  const weights = new Float32Array(outDim * inDim);
  for (let r = 0; r < outDim; r++) {
    const s = scales[r];
    const dstRow = r * inDim;
    const srcRow = byteOffset + r * inDim;
    for (let c = 0; c < inDim; c++) {
      weights[dstRow + c] = (rawBytes[srcRow + c] - 128) * s;
    }
  }
  return {
    inDim,
    outDim,
    weights,
    bias: Float32Array.from(bias),
    gamma: gamma ? Float32Array.from(gamma) : null,
  };
}

function getDecodedTcnWeights(): DecodedTcnWeights {
  if (cachedTcnWeights) return cachedTcnWeights;
  const rawShards = PROGRAMMATIC_TCN_WEIGHT_SHARDS.map((b64) => decodeBase64ToUint8(b64));
  const byName = new Map<string, DecodedLayer>();
  for (const spec of PROGRAMMATIC_TCN_LAYERS) {
    byName.set(spec.name, hydrateInt8Layer(rawShards, spec));
  }
  cachedTcnWeights = {
    stem: byName.get('stem')!,
    blocks: [
      { comp: byName.get('comp0')!, tconv: byName.get('tconv0')! },
      { comp: byName.get('comp1')!, tconv: byName.get('tconv1')! },
      { comp: byName.get('comp2')!, tconv: byName.get('tconv2')! },
      { comp: byName.get('comp3')!, tconv: byName.get('tconv3')! },
      { comp: byName.get('comp4')!, tconv: byName.get('tconv4')! },
      { comp: byName.get('comp5')!, tconv: byName.get('tconv5')! },
    ],
    head: byName.get('head')!,
    activeIds: Int32Array.from(PROGRAMMATIC_TCN_ACTIVE_IDS),
  };
  return cachedTcnWeights;
}

function linearRelu(x: Float32Array, layer: DecodedLayer, out: Float32Array): void {
  const { inDim, outDim, weights, bias } = layer;
  for (let r = 0; r < outDim; r++) {
    const rowOff = r * inDim;
    let acc = bias[r];
    for (let c = 0; c < inDim; c++) {
      acc += weights[rowOff + c] * x[c];
    }
    out[r] = acc > 0 ? acc : 0;
  }
}

function linearRmsNormRelu(
  x: Float32Array,
  layer: DecodedLayer,
  out: Float32Array,
  residual: Float32Array | null
): void {
  const { inDim, outDim, weights, bias, gamma } = layer;
  let sumSq = 0;
  for (let r = 0; r < outDim; r++) {
    const rowOff = r * inDim;
    let acc = bias[r];
    for (let c = 0; c < inDim; c++) {
      acc += weights[rowOff + c] * x[c];
    }
    out[r] = acc;
    sumSq += acc * acc;
  }
  const invRms = 1.0 / Math.sqrt(sumSq / outDim + RMS_EPS);
  if (gamma) {
    if (residual) {
      for (let r = 0; r < outDim; r++) {
        const v = out[r] * invRms * gamma[r];
        out[r] = residual[r] + (v > 0 ? v : 0);
      }
    } else {
      for (let r = 0; r < outDim; r++) {
        const v = out[r] * invRms * gamma[r];
        out[r] = v > 0 ? v : 0;
      }
    }
  }
}

class ProgrammaticSpeakerGuard {
  private readonly mfccRing = new Float32Array(SPK_RING_SIZE * MFCC_DIM);
  private readonly f0Ring = new Float32Array(SPK_RING_SIZE);
  private readonly voicedRing = new Uint8Array(SPK_RING_SIZE);
  private readonly tagRing = new Int32Array(SPK_RING_SIZE).fill(-1);
  private readonly proto0 = new Float32Array(MFCC_DIM);
  private readonly proto1 = new Float32Array(MFCC_DIM);
  private protoCount = 0;
  private enrolledFrames = 0;
  private pitchOctaveMean = 0;
  private pitchFrames = 0;
  private latestGain = 1.0;

  get isEnrolled(): boolean {
    return this.enrolledFrames >= 24;
  }

  get gain(): number {
    return this.latestGain;
  }

  reset(keepPrototypes = false): void {
    this.tagRing.fill(-1);
    this.latestGain = 1.0;
    if (!keepPrototypes) {
      this.proto0.fill(0);
      this.proto1.fill(0);
      this.protoCount = 0;
      this.enrolledFrames = 0;
      this.pitchOctaveMean = 0;
      this.pitchFrames = 0;
    }
  }

  recordFrame(frameIdx: number, mfcc12: Float32Array, f0Hz: number, isVoiced: boolean): void {
    const slot = frameIdx & SPK_RING_MASK;
    this.mfccRing.set(mfcc12, slot * MFCC_DIM);
    this.f0Ring[slot] = f0Hz;
    this.voicedRing[slot] = isVoiced ? 1 : 0;
    this.tagRing[slot] = frameIdx;
  }

  enrollSpan(startFrame: number, endFrame: number): void {
    const sum = new Float32Array(MFCC_DIM);
    let count = 0;
    for (let f = startFrame; f < endFrame; f++) {
      const slot = f & SPK_RING_MASK;
      if (this.tagRing[slot] !== f || !this.voicedRing[slot]) continue;
      const off = slot * MFCC_DIM;
      for (let d = 0; d < MFCC_DIM; d++) sum[d] += this.mfccRing[off + d];
      count++;
      const f0 = this.f0Ring[slot];
      if (f0 >= 70 && f0 <= 450) {
        const oct = Math.log2(f0) % 1;
        this.pitchOctaveMean =
          this.pitchFrames === 0 ? oct : this.pitchOctaveMean * 0.92 + oct * 0.08;
        this.pitchFrames++;
      }
    }
    if (count < 3) return;
    let norm = 0;
    for (let d = 0; d < MFCC_DIM; d++) norm += sum[d] * sum[d];
    norm = Math.sqrt(Math.max(1e-9, norm));
    for (let d = 0; d < MFCC_DIM; d++) sum[d] /= norm;

    if (this.protoCount === 0) {
      this.proto0.set(sum);
      this.protoCount = 1;
    } else {
      let c0 = 0;
      for (let d = 0; d < MFCC_DIM; d++) c0 += this.proto0[d] * sum[d];
      if (c0 >= 0.72) {
        const alpha = 0.18;
        let n0 = 0;
        for (let d = 0; d < MFCC_DIM; d++) {
          this.proto0[d] = this.proto0[d] * (1 - alpha) + sum[d] * alpha;
          n0 += this.proto0[d] * this.proto0[d];
        }
        n0 = Math.sqrt(Math.max(1e-9, n0));
        for (let d = 0; d < MFCC_DIM; d++) this.proto0[d] /= n0;
      } else if (this.protoCount === 1) {
        this.proto1.set(sum);
        this.protoCount = 2;
      } else {
        const alpha = 0.18;
        let n1 = 0;
        for (let d = 0; d < MFCC_DIM; d++) {
          this.proto1[d] = this.proto1[d] * (1 - alpha) + sum[d] * alpha;
          n1 += this.proto1[d] * this.proto1[d];
        }
        n1 = Math.sqrt(Math.max(1e-9, n1));
        for (let d = 0; d < MFCC_DIM; d++) this.proto1[d] /= n1;
      }
    }
    this.enrolledFrames += count;
  }

  evaluateGain(mfcc12: Float32Array, f0Hz: number, isVoiced: boolean): number {
    if (!this.isEnrolled || !isVoiced) {
      this.latestGain = 1.0;
      return 1.0;
    }
    let sim = 0;
    for (let d = 0; d < MFCC_DIM; d++) sim += this.proto0[d] * mfcc12[d];
    if (this.protoCount >= 2) {
      let sim1 = 0;
      for (let d = 0; d < MFCC_DIM; d++) sim1 += this.proto1[d] * mfcc12[d];
      if (sim1 > sim) sim = sim1;
    }
    if (f0Hz >= 70 && f0Hz <= 450 && this.pitchFrames >= 12) {
      const oct = Math.log2(f0Hz) % 1;
      const diff = Math.min(
        Math.abs(oct - this.pitchOctaveMean),
        1 - Math.abs(oct - this.pitchOctaveMean)
      );
      if (diff > 0.28) sim -= (diff - 0.28) * 0.45;
    }
    const rawGain = 0.2 + 0.8 * smoothstepRise(0.26, 0.62, sim);
    this.latestGain = this.latestGain * 0.65 + rawGain * 0.35;
    return this.latestGain;
  }
}

export interface ProgrammaticRecognizerOptions {
  noiseDefense?: ChantingNoiseDefenseMode;
  enableSoftLeveler?: boolean;
}

export interface ProgrammaticRecognizerTelemetry {
  inferenceMs: number;
  levelerGain: number;
  speakerEnrolled: boolean;
  speakerGain: number;
  activeF0Hz: number;
  activeF1Hz: number;
  activeF2Hz: number;
}

export class ProgrammaticPhoneRecognizer {
  private noiseDefense: ChantingNoiseDefenseMode;
  private readonly enableSoftLeveler: boolean;
  private readonly speechGate = new AcousticSpeechGate();
  private readonly speakerGuard = new ProgrammaticSpeakerGuard();
  private readonly tcn: DecodedTcnWeights;

  private pcmBuf = new Float32Array(65536);
  private pcmBufStart = 0;
  private totalSamples = 0;
  private boundarySample = 0;
  private boundaryFrame = 0;

  // Incremental unclamped ring-buffer validity cursors (bit-exact with full batch pass)
  private rawExtractedFrame = 0;
  private stemValidFrame = 0;
  private b0ValidFrame = 0;
  private b1ValidFrame = 0;
  private b2ValidFrame = 0;
  private committedFrame = 0;
  private emittedEndFrame = 0;

  private hpfX1 = 0;
  private hpfX2 = 0;
  private hpfY1 = 0;
  private hpfY2 = 0;

  private noiseFloor = 0.0018;
  // Power before automatic gain, so level changes do not masquerade as room noise.
  private readonly background = new Float32Array(KALDI_BINS);
  private readonly delayed = new Float32Array(KALDI_BINS * 3);
  private readonly decay = new Float32Array(KALDI_BINS);
  private quietFrames = 0;
  private backgroundRms = 0;

  private resetRoomHistory(): void {
    this.background.fill(0);
    this.delayed.fill(0);
    this.decay.fill(0);
    this.quietFrames = 0;
    this.backgroundRms = 0;
  }
  private levelerGain = 1.0;

  // Raw 160-dim Mel feature + 6-Block TCN activation & compressed-bottleneck ring buffers
  private readonly rawFeatRing = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_RAW_FEAT_DIM);
  private readonly hStemRing = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_DIM);
  private readonly h0Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_DIM);
  private readonly h1Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_DIM);
  private readonly h2Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_DIM);
  private readonly h3Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_DIM);
  private readonly h4Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_DIM);
  private readonly h5Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_DIM);
  private readonly c0Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_BOTTLENECK);
  private readonly c1Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_BOTTLENECK);
  private readonly c2Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_BOTTLENECK);
  private readonly c3Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_BOTTLENECK);
  private readonly c4Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_BOTTLENECK);
  private readonly c5Ring = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_TCN_BOTTLENECK);
  private readonly frameRawRmsRing = new Float32Array(FRAME_RING_SIZE);
  private readonly frameVoicedRing = new Uint8Array(FRAME_RING_SIZE);
  private readonly frameSpkGainRing = new Float32Array(FRAME_RING_SIZE).fill(1.0);

  private readonly winScratch = new Float64Array(WIN_LEN);
  private readonly preScratch = new Float64Array(WIN_LEN);
  private readonly fftRe = new Float64Array(FFT_N);
  private readonly fftIm = new Float64Array(FFT_N);
  private readonly powSpec = new Float64Array(FFT_HALF);
  private readonly splice480 = new Float32Array(PROGRAMMATIC_TCN_IN_DIM);
  private readonly mfccScratch = new Float32Array(MFCC_DIM);
  private readonly tapConcat = new Float32Array(PROGRAMMATIC_TCN_BOTTLENECK * 3);
  private readonly headNorm = new Float32Array(PROGRAMMATIC_TCN_DIM);
  private readonly logitsScratch = new Float32Array(PROGRAMMATIC_TCN_VOCAB);

  private lastInferenceMs = 0;
  private lastF0Hz = 0;
  private lastF1Hz = 500;
  private lastF2Hz = 1500;

  constructor(opts: ProgrammaticRecognizerOptions = {}) {
    this.noiseDefense = opts.noiseDefense ?? 'auto';
    this.enableSoftLeveler = opts.enableSoftLeveler ?? true;
    this.tcn = getDecodedTcnWeights();
  }

  get telemetry(): ProgrammaticRecognizerTelemetry {
    return {
      inferenceMs: this.lastInferenceMs,
      levelerGain: this.levelerGain,
      speakerEnrolled: this.speakerGuard.isEnrolled,
      speakerGain: this.noiseDefense === 'quiet' ? 1.0 : this.speakerGuard.gain,
      activeF0Hz: this.lastF0Hz,
      activeF1Hz: this.lastF1Hz,
      activeF2Hz: this.lastF2Hz,
    };
  }

  setNoiseDefense(mode: ChantingNoiseDefenseMode): void {
    this.noiseDefense = mode;
  }

  enrollConfirmedSpeechSpan(startFrame: number, endFrame: number): void {
    if (this.noiseDefense === 'quiet') return;
    this.speakerGuard.enrollSpan(startFrame, endFrame);
  }

  markBoundary(): void {
    const alignedFrame = Math.floor(this.totalSamples / SAMPLES_PER_OUTPUT_FRAME);
    this.resetRoomHistory();
    this.boundaryFrame = alignedFrame;
    this.boundarySample = alignedFrame * SAMPLES_PER_OUTPUT_FRAME;
    if (alignedFrame > this.rawExtractedFrame) this.rawExtractedFrame = alignedFrame;
    if (alignedFrame > this.stemValidFrame) this.stemValidFrame = alignedFrame;
    if (alignedFrame > this.b0ValidFrame) this.b0ValidFrame = alignedFrame;
    if (alignedFrame > this.b1ValidFrame) this.b1ValidFrame = alignedFrame;
    if (alignedFrame > this.b2ValidFrame) this.b2ValidFrame = alignedFrame;
    if (alignedFrame > this.committedFrame) this.committedFrame = alignedFrame;
    if (alignedFrame > this.emittedEndFrame) this.emittedEndFrame = alignedFrame;
  }

  reset(): void {
    this.pcmBufStart = 0;
    this.totalSamples = 0;
    this.boundarySample = 0;
    this.boundaryFrame = 0;
    this.rawExtractedFrame = 0;
    this.stemValidFrame = 0;
    this.b0ValidFrame = 0;
    this.b1ValidFrame = 0;
    this.b2ValidFrame = 0;
    this.committedFrame = 0;
    this.emittedEndFrame = 0;
    this.hpfX1 = 0;
    this.hpfX2 = 0;
    this.hpfY1 = 0;
    this.hpfY2 = 0;
    this.resetRoomHistory();
    this.noiseFloor = 0.0018;
    this.levelerGain = 1.0;
    this.lastInferenceMs = 0;
    this.lastF0Hz = 0;
    this.lastF1Hz = 500;
    this.lastF2Hz = 1500;
    this.speechGate.reset();
    this.speakerGuard.reset(false);
  }

  pushPcm(samples16k: Float32Array): void {
    if (samples16k.length === 0) return;
    this.speechGate.pushPcm(samples16k);

    const curLen = this.totalSamples - this.pcmBufStart;
    const needed = curLen + samples16k.length;
    if (needed > this.pcmBuf.length) {
      const keepFrom = Math.max(
        this.pcmBufStart,
        Math.min(this.committedFrame * SAMPLES_PER_OUTPUT_FRAME, this.totalSamples) - 8192
      );
      const drop = keepFrom - this.pcmBufStart;
      if (drop > 0) {
        this.pcmBuf.copyWithin(0, drop, curLen);
        this.pcmBufStart = keepFrom;
      }
      const afterLen = this.totalSamples - this.pcmBufStart;
      if (afterLen + samples16k.length > this.pcmBuf.length) {
        const grown = new Float32Array(
          Math.max(this.pcmBuf.length * 2, afterLen + samples16k.length + 8192)
        );
        grown.set(this.pcmBuf.subarray(0, afterLen));
        this.pcmBuf = grown;
      }
    }

    const dstOff = this.totalSamples - this.pcmBufStart;
    let x1 = this.hpfX1;
    let x2 = this.hpfX2;
    let y1 = this.hpfY1;
    let y2 = this.hpfY2;
    for (let i = 0; i < samples16k.length; i++) {
      const x0 = samples16k[i];
      const y0 = 0.98212 * x0 - 1.96424 * x1 + 0.98212 * x2 + 1.96392 * y1 - 0.96456 * y2;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
      this.pcmBuf[dstOff + i] = y0;
    }
    this.hpfX1 = x1;
    this.hpfX2 = x2;
    this.hpfY1 = y1;
    this.hpfY2 = y2;
    this.totalSamples += samples16k.length;
  }

  step(final = false): FrontendChunk | null {
    const availFrames = final
      ? Math.floor(this.totalSamples / SAMPLES_PER_OUTPUT_FRAME)
      : Math.max(
          this.boundaryFrame,
          Math.floor((this.totalSamples - PAD_LEFT) / SAMPLES_PER_OUTPUT_FRAME)
        );

    if (!final && availFrames <= this.emittedEndFrame) return null;
    if (final && availFrames <= this.committedFrame && availFrames <= this.emittedEndFrame) {
      return null;
    }

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    while (this.rawExtractedFrame < availFrames) {
      this.extractRawFrame(this.rawExtractedFrame);
      this.rawExtractedFrame++;
    }

    const writeStart = this.committedFrame;
    const numFrames = availFrames - writeStart;
    if (numFrames <= 0) return null;

    const minFrame = Math.max(this.boundaryFrame, availFrames - FRAME_RING_SIZE + 32);
    const maxFrame = availFrames - 1;

    // 1. Centered 60ms 3-frame spliced stem (`[X[t-1], X[t], X[t+1]]`): recompute only from stemValidFrame
    const stemStart = Math.max(minFrame, this.stemValidFrame);
    const rawDim = PROGRAMMATIC_TCN_RAW_FEAT_DIM;
    const dim = PROGRAMMATIC_TCN_DIM;
    for (let t = stemStart; t < availFrames; t++) {
      const s0 = clamp(t - 1, minFrame, maxFrame) & FRAME_RING_MASK;
      const s1 = t & FRAME_RING_MASK;
      const s2 = clamp(t + 1, minFrame, maxFrame) & FRAME_RING_MASK;
      this.splice480.set(this.rawFeatRing.subarray(s0 * rawDim, (s0 + 1) * rawDim), 0);
      this.splice480.set(this.rawFeatRing.subarray(s1 * rawDim, (s1 + 1) * rawDim), rawDim);
      this.splice480.set(this.rawFeatRing.subarray(s2 * rawDim, (s2 + 1) * rawDim), rawDim * 2);
      linearRmsNormRelu(
        this.splice480,
        this.tcn.stem,
        this.hStemRing.subarray(s1 * dim, (s1 + 1) * dim),
        null
      );
    }

    // 2. Incremental 6-Block Dilated ResTCN: only recompute frames whose right-context wasn't final yet
    const b0Start = Math.max(minFrame, this.b0ValidFrame);
    const b1Start = Math.max(minFrame, this.b1ValidFrame);
    const b2Start = Math.max(minFrame, this.b2ValidFrame);

    // Block 0 (taps [-1, 0, +1])
    this.runBottleneckStage(
      stemStart,
      b0Start,
      availFrames,
      minFrame,
      maxFrame,
      -1,
      0,
      1,
      this.hStemRing,
      this.c0Ring,
      this.tcn.blocks[0],
      this.h0Ring
    );

    // Block 1 (taps [-1, 0, +1])
    this.runBottleneckStage(
      b0Start,
      b1Start,
      availFrames,
      minFrame,
      maxFrame,
      -1,
      0,
      1,
      this.h0Ring,
      this.c1Ring,
      this.tcn.blocks[1],
      this.h1Ring
    );

    // Block 2 (taps [-2, 0, +2])
    this.runBottleneckStage(
      b1Start,
      b2Start,
      availFrames,
      minFrame,
      maxFrame,
      -2,
      0,
      2,
      this.h1Ring,
      this.c2Ring,
      this.tcn.blocks[2],
      this.h2Ring
    );

    // Blocks 3, 4, 5 are strictly causal (taps <= 0): any frame < b2Start already has exact final activations!
    this.runBottleneckStage(
      b2Start,
      b2Start,
      availFrames,
      minFrame,
      maxFrame,
      -3,
      -1,
      0,
      this.h2Ring,
      this.c3Ring,
      this.tcn.blocks[3],
      this.h3Ring
    );
    this.runBottleneckStage(
      b2Start,
      b2Start,
      availFrames,
      minFrame,
      maxFrame,
      -6,
      -3,
      0,
      this.h3Ring,
      this.c4Ring,
      this.tcn.blocks[4],
      this.h4Ring
    );
    this.runBottleneckStage(
      b2Start,
      b2Start,
      availFrames,
      minFrame,
      maxFrame,
      -10,
      -5,
      0,
      this.h4Ring,
      this.c5Ring,
      this.tcn.blocks[5],
      this.h5Ring
    );

    // Advance unclamped validity cursors (exact right-lookahead horizons: 1, 2, 3, 5)
    this.stemValidFrame = Math.max(this.stemValidFrame, availFrames - 1);
    this.b0ValidFrame = Math.max(this.b0ValidFrame, availFrames - 2);
    this.b1ValidFrame = Math.max(this.b1ValidFrame, availFrames - 3);
    this.b2ValidFrame = Math.max(this.b2ValidFrame, availFrames - 5);

    const rawSpeechProbs = this.speechGate.sampleSpeechProbs(writeStart, numFrames);
    const frameRms = this.speechGate.sampleFrameRms(writeStart, numFrames);
    const speechProbs = new Float32Array(numFrames);
    const tokenLogProbs = new Float32Array(numFrames * ZIPA_VOCAB_SIZE);

    for (let i = 0; i < numFrames; i++) {
      const t = writeStart + i;
      const slot = t & FRAME_RING_MASK;
      const g = this.noiseDefense === 'quiet' ? 1.0 : this.frameSpkGainRing[slot];
      const effG = g <= 0.22 ? g : Math.sqrt(g);
      const sp = clamp(rawSpeechProbs[i] * effG, 0, 1);
      speechProbs[i] = sp;

      const outRow = tokenLogProbs.subarray(i * ZIPA_VOCAB_SIZE, (i + 1) * ZIPA_VOCAB_SIZE);
      const gateCrushThresh = this.noiseDefense === 'quiet' ? 0.035 : 0.06;
      if (sp < gateCrushThresh) {
        this.writeSilenceRow(outRow);
      } else {
        this.runHeadLogSoftmax(slot, outRow);
      }
    }

    // A vowel up to 9 frames ahead may rescue a weak onset. The first
    // vowel frame itself is revised when the speech burst is confirmed.
    // Publish provisional frames immediately, but don't freeze them early.
    const gate = DEFAULT_ACOUSTIC_SPEECH_GATE_CONFIG;
    const commitHorizon = Math.max(
      PROGRAMMATIC_TCN_LOOKAHEAD_FRAMES,
      gate.onsetLookaheadFrames + gate.minBurstFrames - 1
    );
    const commitBefore = final
      ? availFrames
      : Math.max(this.boundaryFrame, availFrames - commitHorizon);

    this.committedFrame = Math.max(this.committedFrame, commitBefore);
    this.emittedEndFrame = availFrames;

    const inferenceMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    this.lastInferenceMs = inferenceMs;

    return {
      startFrame: writeStart,
      numFrames,
      tokenLogProbs,
      commitBefore,
      inferenceMs,
      audioEndFrame: availFrames,
      speechProbs,
      frameRms,
      levelerGain: this.levelerGain,
    };
  }

  private readSubWindow400(subIdx: number, out: Float64Array): void {
    const start = subIdx * SUB_SHIFT - PAD_LEFT;
    const lo = Math.max(this.pcmBufStart, this.boundarySample);
    const hi = this.totalSamples;
    const avail = hi - lo;
    if (avail <= 0) {
      out.fill(0);
      return;
    }
    if (start >= lo && start + WIN_LEN <= hi) {
      const base = start - this.pcmBufStart;
      for (let i = 0; i < WIN_LEN; i++) out[i] = this.pcmBuf[base + i];
      return;
    }
    for (let i = 0; i < WIN_LEN; i++) {
      let s = start + i;
      if (s < lo) {
        s = lo + Math.min(avail - 1, lo - s - 1);
      } else if (s >= hi) {
        s = hi - 1 - Math.min(avail - 1, s - hi);
      }
      out[i] = this.pcmBuf[s - this.pcmBufStart];
    }
  }

  private extractSubKaldi80(
    subIdx: number,
    outFeat: Float32Array,
    featOffset: number,
    computeTelemetry: boolean
  ): { rawRms: number; f0Hz: number; isVoiced: boolean } {
    const win = this.winScratch;
    this.readSubWindow400(subIdx, win);

    let mean = 0;
    for (let i = 0; i < WIN_LEN; i++) mean += win[i];
    mean /= WIN_LEN;

    let sumSq = 0;
    for (let i = 0; i < WIN_LEN; i++) {
      const v = win[i] - mean;
      win[i] = v;
      sumSq += v * v;
    }
    const rawRms = Math.sqrt(sumSq / WIN_LEN);

    if (rawRms < this.noiseFloor) {
      this.noiseFloor = clamp(this.noiseFloor * 0.78 + rawRms * 0.22, 0.0012, 0.035);
    } else if (rawRms < this.noiseFloor * 2.2) {
      this.noiseFloor = clamp(this.noiseFloor * 0.992 + rawRms * 0.008, 0.0012, 0.035);
    }
    if (this.enableSoftLeveler && rawRms > Math.max(0.004, this.noiseFloor * 2.2)) {
      const tg = clamp(0.08 / Math.max(1e-4, rawRms), 0.5, 4.0);
      const alpha = tg < this.levelerGain ? 0.22 : 0.06;
      this.levelerGain = this.levelerGain * (1 - alpha) + tg * alpha;
    }

    const gain = this.enableSoftLeveler ? this.levelerGain : 1.0;
    for (let i = 0; i < WIN_LEN; i++) {
      win[i] = clamp(win[i] * gain, -1.0, 1.0);
    }

    let f0Hz = 0;
    let bestNacf = 0;
    if (computeTelemetry && rawRms > Math.max(0.0025, this.noiseFloor * 1.6)) {
      let e0 = 0;
      for (let i = 40; i < 168; i += 2) e0 += win[i] * win[i];
      if (e0 > 1e-7) {
        let bestLag = 0;
        for (let lag = 36; lag <= 216; lag += 2) {
          let corr = 0;
          let ek = 0;
          for (let i = 40; i < 168; i += 2) {
            const a = win[i];
            const b = win[i + lag];
            corr += a * b;
            ek += b * b;
          }
          if (ek > 1e-7) {
            const r = corr / Math.sqrt(e0 * ek);
            if (r > bestNacf) {
              bestNacf = r;
              bestLag = lag;
            }
          }
        }
        if (bestNacf >= 0.42 && bestLag > 0) {
          f0Hz = SR / bestLag;
        }
      }
    }

    const pre = this.preScratch;
    pre[0] = win[0] * 0.03;
    for (let i = 1; i < WIN_LEN; i++) {
      pre[i] = win[i] - 0.97 * win[i - 1];
    }

    const re = this.fftRe;
    const im = this.fftIm;
    for (let i = 0; i < WIN_LEN; i++) {
      re[i] = pre[i] * POVEY_400[i];
      im[i] = 0;
    }
    re.fill(0, WIN_LEN, FFT_N);
    im.fill(0, WIN_LEN, FFT_N);
    radix2Fft512(re, im);

    const pow = this.powSpec;
    for (let k = 0; k < FFT_HALF; k++) {
      pow[k] = re[k] * re[k] + im[k] * im[k];
    }

    // Estimate only in quiet windows. Leave very low-level input alone; a
    // delayed per-band envelope attenuates reflections after the direct sound.
    const quiet = rawRms < 0.002;
    if (quiet) {
      this.quietFrames = Math.min(60, this.quietFrames + 1);
      this.backgroundRms = this.quietFrames === 1 ? rawRms : Math.min(rawRms, this.backgroundRms * 1.001 + 0.000001);
    }
    const suppression = this.noiseDefense === 'auto' && this.quietFrames >= 10
      ? clamp((this.backgroundRms - 0.00032) / 0.00015, 0, 1) : 0;
    const delayOffset = (subIdx % 3) * KALDI_BINS;
    const gainSquared = gain * gain;
    for (let b = 0; b < KALDI_BINS; b++) {
      const filt = KALDI_MEL_80[b];
      const w = filt.weights;
      const s0 = filt.startBin;
      let acc = 0;
      for (let i = 0; i < w.length; i++) acc += w[i] * pow[s0 + i];
      const power = acc / gainSquared;
      if (quiet) this.background[b] += (power - this.background[b]) / this.quietFrames;
      this.decay[b] = Math.max(this.delayed[delayOffset + b], 0.82 * this.decay[b]);
      this.delayed[delayOffset + b] = power;
      const residue = suppression * (this.background[b] + 0.05 * this.decay[b]);
      const clean = Math.max(acc * 0.015, acc - gainSquared * residue);
      const logMel = Math.log(Math.max(clean, FLOAT32_EPS));
      outFeat[featOffset + b] = (logMel + 8.5) * 0.2;
    }

    if (computeTelemetry && bestNacf >= 0.42) {
      let p1Bin = 16;
      let p1Val = -1;
      for (let k = 8; k <= 30; k++) {
        if (pow[k] > p1Val) {
          p1Val = pow[k];
          p1Bin = k;
        }
      }
      let p2Bin = 48;
      let p2Val = -1;
      const k2Start = Math.max(26, p1Bin + 7);
      for (let k = k2Start; k <= 88; k++) {
        const comp = pow[k] * (k * 0.04);
        if (comp > p2Val) {
          p2Val = comp;
          p2Bin = k;
        }
      }
      this.lastF0Hz = f0Hz;
      this.lastF1Hz = p1Bin * HZ_PER_BIN;
      this.lastF2Hz = p2Bin * HZ_PER_BIN;
    }

    return {
      rawRms,
      f0Hz,
      isVoiced: bestNacf >= 0.45 && rawRms > Math.max(0.003, this.noiseFloor * 1.8),
    };
  }

  private extractRawFrame(frameIdx: number): void {
    const slot = frameIdx & FRAME_RING_MASK;
    const rawOff = slot * PROGRAMMATIC_TCN_RAW_FEAT_DIM;
    const r0 = this.extractSubKaldi80(frameIdx * 2, this.rawFeatRing, rawOff, false);
    const r1 = this.extractSubKaldi80(frameIdx * 2 + 1, this.rawFeatRing, rawOff + KALDI_BINS, true);

    this.frameRawRmsRing[slot] = Math.max(r0.rawRms, r1.rawRms);
    this.frameVoicedRing[slot] = r1.isVoiced ? 1 : 0;

    let mfccNorm = 0;
    for (let c = 0; c < MFCC_DIM; c++) {
      let s = 0;
      const row = c * KALDI_BINS;
      for (let m = 0; m < KALDI_BINS; m++) {
        s += DCT_12_X_80[row + m] * this.rawFeatRing[rawOff + KALDI_BINS + m];
      }
      this.mfccScratch[c] = s;
      mfccNorm += s * s;
    }
    mfccNorm = Math.sqrt(Math.max(1e-9, mfccNorm));
    for (let c = 0; c < MFCC_DIM; c++) this.mfccScratch[c] /= mfccNorm;

    this.speakerGuard.recordFrame(frameIdx, this.mfccScratch, r1.f0Hz, r1.isVoiced);
    this.frameSpkGainRing[slot] =
      this.noiseDefense === 'quiet'
        ? 1.0
        : this.speakerGuard.evaluateGain(this.mfccScratch, r1.f0Hz, r1.isVoiced);
  }

  private runBottleneckStage(
    compStart: number,
    convStart: number,
    endFrame: number,
    minFrame: number,
    maxFrame: number,
    d0: number,
    d1: number,
    d2: number,
    inRing: Float32Array,
    compRing: Float32Array,
    block: DecodedBottleneckBlock,
    outRing: Float32Array
  ): void {
    const dim = PROGRAMMATIC_TCN_DIM;
    const bDim = PROGRAMMATIC_TCN_BOTTLENECK;
    for (let t = compStart; t < endFrame; t++) {
      const slot = t & FRAME_RING_MASK;
      linearRelu(
        inRing.subarray(slot * dim, (slot + 1) * dim),
        block.comp,
        compRing.subarray(slot * bDim, (slot + 1) * bDim)
      );
    }
    for (let t = convStart; t < endFrame; t++) {
      const t0 = clamp(t + d0, minFrame, maxFrame) & FRAME_RING_MASK;
      const t1 = clamp(t + d1, minFrame, maxFrame) & FRAME_RING_MASK;
      const t2 = clamp(t + d2, minFrame, maxFrame) & FRAME_RING_MASK;
      this.tapConcat.set(compRing.subarray(t0 * bDim, (t0 + 1) * bDim), 0);
      this.tapConcat.set(compRing.subarray(t1 * bDim, (t1 + 1) * bDim), bDim);
      this.tapConcat.set(compRing.subarray(t2 * bDim, (t2 + 1) * bDim), bDim * 2);

      const curSlot = t & FRAME_RING_MASK;
      const res = inRing.subarray(curSlot * dim, (curSlot + 1) * dim);
      const dst = outRing.subarray(curSlot * dim, (curSlot + 1) * dim);
      linearRmsNormRelu(this.tapConcat, block.tconv, dst, res);
    }
  }

  private runHeadLogSoftmax(slot: number, outLogProbs: Float32Array): void {
    const dim = PROGRAMMATIC_TCN_DIM;
    const head = this.tcn.head;
    const activeIds = this.tcn.activeIds;
    const gamma = head.gamma!;
    const h = this.h5Ring.subarray(slot * dim, (slot + 1) * dim);

    let sumSq = 0;
    for (let i = 0; i < dim; i++) sumSq += h[i] * h[i];
    const invRms = 1.0 / Math.sqrt(sumSq / dim + RMS_EPS);
    for (let i = 0; i < dim; i++) {
      this.headNorm[i] = h[i] * invRms * gamma[i];
    }

    const { weights, bias, outDim } = head;
    const logits = this.logitsScratch;
    logits.fill(-13.5);
    let maxL = -13.5;
    for (let a = 0; a < outDim; a++) {
      const rowOff = a * dim;
      let acc = bias[a];
      for (let i = 0; i < dim; i++) {
        acc += weights[rowOff + i] * this.headNorm[i];
      }
      const vId = activeIds[a];
      logits[vId] = acc;
      if (acc > maxL) maxL = acc;
    }

    let sumExp = 0;
    for (let v = 0; v < PROGRAMMATIC_TCN_VOCAB; v++) {
      sumExp += Math.exp(logits[v] - maxL);
    }
    const logZ = maxL + Math.log(Math.max(1e-12, sumExp));
    for (let v = 0; v < PROGRAMMATIC_TCN_VOCAB; v++) {
      outLogProbs[v] = logits[v] - logZ;
    }
  }

  private writeSilenceRow(outLogProbs: Float32Array): void {
    outLogProbs.fill(-12.5);
    outLogProbs[0] = -0.0005;
  }
}
