/**
 * src/core/chanting/phonetic/programmaticPhoneRecognizer.ts
 *
 * Pure TypeScript, zero-download, zero-WASM 16 kHz streaming acoustic-phonetic phone
 * recognizer ("程序识别") emitting calibrated 127-dim IPA log-posteriors + Silero-distilled
 * neural VAD probabilities (`FrontendChunk`) on the exact global 20 ms (`320`-sample) frame
 * grid expected by `PhoneticChantSession`.
 *
 * 4-Layer Architecture (v4):
 *   1. Exact 65 Hz 2nd-Order Butterworth HPF (`HPF_65_COEFFS`) + Physical `AcousticSpeechGate`:
 *      Eliminates DC/mic rumble and fuses physical periodicity/crest/SNR cues with the student's
 *      embedded Silero-distilled neural VAD head (exact same fusion curve as Model mode).
 *   2. Exact 10 ms 80-Bin Kaldi Log-Mel + 2-Channel Gain-Invariant Streaming Normalization:
 *      - ch0: per-frame spectral shape `(logMel - frameMean) * 0.35`, clamped [-4, 4]
 *      - ch1: causal peak-relative log-energy `(logMel - peakLogE + 2.5) * 0.25`, clamped [-2.5, 1.5]
 *      Instant 0-frame volume invariance from quiet laptop mics (RMS 0.007) to close phones (0.30).
 *   3. Embedded Int8-QAT `ProgrammaticAcousticNetV4` (~1.03 MiB Int8 across 4 lazy-cached shards):
 *      - 2-layer Frequency-Shift-Invariant Conv2d Stem (2 -> 24 -> 32, k=(3,5), strides (1,2) & (2,2))
 *      - Linear(640 -> 192) + RMSNorm + SiLU
 *      - Causal GRU (192 -> 192) + Residual + RMSNorm (infinite causal phonetic context)
 *      - 4 strictly causal dilated ConvNeXt-GLU blocks (`[-4..0]`, `[-8..0]`, `[-12..0]`, `[-16..0]`)
 *      - 2 lookahead ConvNeXt-GLU blocks (`[-2..+2]`, `[-4..+4]`, total lookahead = 7 frames = 140 ms)
 *      - Dual heads: 127-dim ZIPA-700k IPA Log-Posteriors + 1-dim Silero-v5-distilled Neural VAD
 *      Incremental ring-buffer execution is 100% bit-exact with full-utterance batch inference and
 *      runs in ~3–5 ms per 40 ms hop in pure JavaScript.
 *   4. Multi-Prototype Pitch-Aware `ProgrammaticSpeakerGuard`:
 *      Enrolls up to 4 vowel/register prototypes + true unwrapped `log2(F0)` register strictly
 *      from Gate-2 confirmed chanting spans (>= 100 voiced frames) so vowel transitions never
 *      false-reject the primary chanter.
 */

import { AcousticSpeechGate, DEFAULT_ACOUSTIC_SPEECH_GATE_CONFIG } from './acousticSpeechGate';
import type { ChantingNoiseDefenseMode } from './phoneticChantSession';
import { TOKEN_TRACK_PHONE, TrackPhone, ZIPA_VOCAB_SIZE, tokenId } from './phoneInventory';
import {
  PROGRAMMATIC_NET_V4_C1,
  PROGRAMMATIC_NET_V4_C2,
  PROGRAMMATIC_NET_V4_DIM,
  PROGRAMMATIC_NET_V4_LAYERS,
  PROGRAMMATIC_NET_V4_LOOKAHEAD_FRAMES,
  PROGRAMMATIC_NET_V4_TOTAL_BYTES,
  PROGRAMMATIC_NET_V4_VOCAB,
  PROGRAMMATIC_NET_V4_WEIGHT_SHARDS,
  type QuantizedInt8LayerV4Spec,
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
const C1_FREQ = 40;
const C2_FREQ = 20;
const MFCC_DIM = 12;
const FLOAT32_EPS = 1.1920928955078125e-7;
const PEAK_FLOOR_LOGE = -8.5;
const RMS_EPS = 1e-5;

const FRAME_RING_SIZE = 256; // 5.12 s rolling frame ring (> max lookback 16 + horizon 10)
const FRAME_RING_MASK = FRAME_RING_SIZE - 1;
const SUB_RING_SIZE = FRAME_RING_SIZE * 2; // 512 sub-frames (5.12 s)
const SUB_RING_MASK = SUB_RING_SIZE - 1;
const BATCH_CHUNK_FRAMES = 128; // Safely < FRAME_RING_SIZE - 32 so arbitrarily long batch calls never wrap
const SPK_RING_SIZE = 2048; // 40.96 s of 20 ms speaker history
const SPK_RING_MASK = SPK_RING_SIZE - 1;
const MAX_SPK_PROTOS = 4;

// Exact 65 Hz 2nd-order Butterworth HPF (matches acousticSpeechGate.ts and training features.py)
const HPF_65 = (() => {
  const w0 = (2 * Math.PI * 65) / SR;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / Math.SQRT2;
  const a0 = 1 + alpha;
  return {
    b0: (1 + cosW0) / 2 / a0,
    b1: -(1 + cosW0) / a0,
    b2: (1 + cosW0) / 2 / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
})();

// 500 Hz 2nd-order Butterworth LPF used to measure closed-lip nasal murmur concentration
// (nasal murmur poles sit at ~200–350 Hz with oral antiformants suppressing > 500 Hz).
const LPF_500 = (() => {
  const w0 = (2 * Math.PI * 500) / SR;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / Math.SQRT2;
  const a0 = 1 + alpha;
  return {
    b0: (1 - cosW0) / 2 / a0,
    b1: (1 - cosW0) / a0,
    b2: (1 - cosW0) / 2 / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
})();

const ID_WORD_SEP = tokenId('▁');
const ID_NASAL_M = tokenId('m');
const ID_NASAL_N = tokenId('n');
const ID_NASAL_NG = tokenId('ŋ');
const ID_VOWEL_U = tokenId('u');
const ID_VOWEL_UH = tokenId('ʊ');
const ID_VOWEL_I = tokenId('i');
const ID_VOWEL_IH = tokenId('ɪ');
const ID_VOWEL_SCHWA = tokenId('ə');
const ID_VOWEL_SCHWA2 = tokenId('ɘ');
const ID_VOWEL_A = tokenId('a');
const ID_VOWEL_AA = tokenId('ɑ');
const ID_VOWEL_O = tokenId('o');
const ID_VOWEL_AO = tokenId('ɔ');
const ID_LABIAL_V_APPROX = tokenId('ʋ');
const ID_FRIC_H = tokenId('h');
const ID_FRIC_PHI = tokenId('ɸ');

// Analytic squared magnitude response of 0.97 pre-emphasis filter `H(z) = 1 - 0.97 z^-1`:
// dividing `pow[k]` by `PRE_EMPH_GAIN2[k]` recovers the exact un-pre-emphasized power spectrum
// with zero extra FFTs and 100% chunk-invariant bit-exactness.
const PRE_EMPH_GAIN2: Float64Array = (() => {
  const arr = new Float64Array(FFT_HALF);
  for (let k = 0; k < FFT_HALF; k++) {
    arr[k] = Math.max(1e-6, 1 + 0.97 * 0.97 - 2 * 0.97 * Math.cos((2 * Math.PI * k) / FFT_N));
  }
  return arr;
})();

const FRONT_HALLUC_IDS = [tokenId('e'), tokenId('ɛ'), tokenId('œ'), tokenId('ø')] as const;
const CENTRAL_HALLUC_IDS = [ID_VOWEL_SCHWA, ID_VOWEL_IH, ID_VOWEL_SCHWA2] as const;

// Lookup table marking every non-nasal oral phoneme token (excludes <blk>, diacritics, and nasals).
const IS_ORAL_TRACK_TOKEN: Uint8Array = (() => {
  const arr = new Uint8Array(ZIPA_VOCAB_SIZE);
  for (let t = 1; t < ZIPA_VOCAB_SIZE; t++) {
    const tp = TOKEN_TRACK_PHONE[t];
    if (
      tp > 0 &&
      tp !== TrackPhone.M &&
      tp !== TrackPhone.N &&
      tp !== TrackPhone.NG &&
      tp !== TrackPhone.NY &&
      tp !== TrackPhone.NN
    ) {
      arr[t] = 1;
    }
  }
  return arr;
})();

// Lookup table marking every consonant token (non-blank, non-vowel TrackPhone).
const IS_CONSONANT_TRACK_TOKEN: Uint8Array = (() => {
  const arr = new Uint8Array(ZIPA_VOCAB_SIZE);
  for (let t = 1; t < ZIPA_VOCAB_SIZE; t++) {
    const tp = TOKEN_TRACK_PHONE[t];
    if (tp > TrackPhone.U) {
      arr[t] = 1;
    }
  }
  return arr;
})();

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampInt(v: number, lo: number, hi: number): number {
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

interface DecodedLinear {
  readonly inDim: number;
  readonly outDim: number;
  readonly weights: Float32Array;
  readonly bias: Float32Array;
  readonly gamma: Float32Array | null;
}

interface DecodedConv2d {
  readonly inC: number;
  readonly outC: number;
  readonly weights: Float32Array;
  readonly bias: Float32Array;
  readonly gamma: Float32Array;
}

interface DecodedConvNeXtBlock {
  readonly taps: readonly [number, number, number, number, number];
  readonly dwWeight: Float32Array; // (D, 5)
  readonly dwBias: Float32Array; // (D)
  readonly normGamma: Float32Array; // (D)
  readonly pwIn: DecodedLinear; // D -> 2D
  readonly pwOut: DecodedLinear; // D -> D
}

interface DecodedNetV4Weights {
  readonly dim: number;
  readonly c1: number;
  readonly c2: number;
  readonly conv1: DecodedConv2d; // layout [oc, ic, kt, kf]
  readonly conv2Reordered: DecodedConv2d; // layout [oc, kt, kf, ic] for tight inner dot product
  readonly proj: DecodedLinear;
  readonly gruIh: DecodedLinear;
  readonly gruHh: DecodedLinear;
  readonly blocks: readonly DecodedConvNeXtBlock[];
  readonly ipaHead: DecodedLinear;
  readonly vadHead: DecodedLinear;
}

let cachedNetV4Weights: DecodedNetV4Weights | null = null;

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

function hydratePerRowInt8(allBytes: Uint8Array, spec: QuantizedInt8LayerV4Spec): Float32Array {
  const outRows = spec.shape[0];
  const rowLen = spec.byteLength / outRows;
  const weights = new Float32Array(spec.byteLength);
  const scales = spec.scales;
  const base = spec.byteOffset;
  for (let r = 0; r < outRows; r++) {
    const s = scales[r];
    const dstOff = r * rowLen;
    const srcOff = base + dstOff;
    for (let c = 0; c < rowLen; c++) {
      weights[dstOff + c] = (allBytes[srcOff + c] - 128) * s;
    }
  }
  return weights;
}

function getDecodedNetV4Weights(): DecodedNetV4Weights {
  if (cachedNetV4Weights) return cachedNetV4Weights;
  const allBytes = new Uint8Array(PROGRAMMATIC_NET_V4_TOTAL_BYTES);
  let writeOff = 0;
  for (const b64 of PROGRAMMATIC_NET_V4_WEIGHT_SHARDS) {
    const part = decodeBase64ToUint8(b64);
    allBytes.set(part, writeOff);
    writeOff += part.length;
  }

  const byName = new Map<string, QuantizedInt8LayerV4Spec>();
  for (const spec of PROGRAMMATIC_NET_V4_LAYERS) {
    byName.set(spec.name, spec);
  }

  const loadLinear = (name: string): DecodedLinear => {
    const spec = byName.get(name)!;
    return {
      outDim: spec.shape[0],
      inDim: spec.shape[1],
      weights: hydratePerRowInt8(allBytes, spec),
      bias: Float32Array.from(spec.bias!),
      gamma: spec.gamma ? Float32Array.from(spec.gamma) : null,
    };
  };

  const c1Spec = byName.get('conv1')!;
  const conv1: DecodedConv2d = {
    outC: c1Spec.shape[0],
    inC: c1Spec.shape[1],
    weights: hydratePerRowInt8(allBytes, c1Spec),
    bias: Float32Array.from(c1Spec.bias!),
    gamma: Float32Array.from(c1Spec.gamma!),
  };

  // Reorder conv2 from [oc, ic, kt, kf] -> [oc, kt, kf, ic] for cache-friendly inner loop over ic=24
  const c2Spec = byName.get('conv2')!;
  const c2Raw = hydratePerRowInt8(allBytes, c2Spec);
  const c2Out = c2Spec.shape[0];
  const c2In = c2Spec.shape[1];
  const c2Reordered = new Float32Array(c2Raw.length);
  for (let oc = 0; oc < c2Out; oc++) {
    for (let ic = 0; ic < c2In; ic++) {
      for (let kt = 0; kt < 3; kt++) {
        for (let kf = 0; kf < 5; kf++) {
          const srcIdx = ((oc * c2In + ic) * 3 + kt) * 5 + kf;
          const dstIdx = ((oc * 3 + kt) * 5 + kf) * c2In + ic;
          c2Reordered[dstIdx] = c2Raw[srcIdx];
        }
      }
    }
  }
  const conv2Reordered: DecodedConv2d = {
    outC: c2Out,
    inC: c2In,
    weights: c2Reordered,
    bias: Float32Array.from(c2Spec.bias!),
    gamma: Float32Array.from(c2Spec.gamma!),
  };

  const blocks: DecodedConvNeXtBlock[] = [];
  for (let i = 0; i < 6; i++) {
    const dwSpec = byName.get(`blk${i}_dw`)!;
    const taps = dwSpec.taps!;
    blocks.push({
      taps: [taps[0], taps[1], taps[2], taps[3], taps[4]],
      dwWeight: hydratePerRowInt8(allBytes, dwSpec),
      dwBias: Float32Array.from(dwSpec.bias!),
      normGamma: Float32Array.from(dwSpec.gamma!),
      pwIn: loadLinear(`blk${i}_pwin`),
      pwOut: loadLinear(`blk${i}_pwout`),
    });
  }

  cachedNetV4Weights = {
    dim: PROGRAMMATIC_NET_V4_DIM,
    c1: PROGRAMMATIC_NET_V4_C1,
    c2: PROGRAMMATIC_NET_V4_C2,
    conv1,
    conv2Reordered,
    proj: loadLinear('proj'),
    gruIh: loadLinear('gru_ih'),
    gruHh: loadLinear('gru_hh'),
    blocks,
    ipaHead: loadLinear('ipa_head'),
    vadHead: loadLinear('vad_head'),
  };
  return cachedNetV4Weights;
}

/** 4x-unrolled Float32 linear projection: out = W @ x + b */
function linearProject(x: Float32Array, layer: DecodedLinear, out: Float32Array): void {
  const { inDim, outDim, weights, bias } = layer;
  const inEnd4 = inDim & ~3;
  for (let r = 0; r < outDim; r++) {
    const rowOff = r * inDim;
    let s0 = bias[r];
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let c = 0;
    for (; c < inEnd4; c += 4) {
      s0 += weights[rowOff + c] * x[c];
      s1 += weights[rowOff + c + 1] * x[c + 1];
      s2 += weights[rowOff + c + 2] * x[c + 2];
      s3 += weights[rowOff + c + 3] * x[c + 3];
    }
    let acc = s0 + s1 + s2 + s3;
    for (; c < inDim; c++) {
      acc += weights[rowOff + c] * x[c];
    }
    out[r] = acc;
  }
}

/** 4x-unrolled Float32 linear projection with residual addition: out = residual + (W @ x + b) */
function linearProjectAdd(
  x: Float32Array,
  layer: DecodedLinear,
  residual: Float32Array,
  out: Float32Array
): void {
  const { inDim, outDim, weights, bias } = layer;
  const inEnd4 = inDim & ~3;
  for (let r = 0; r < outDim; r++) {
    const rowOff = r * inDim;
    let s0 = bias[r];
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let c = 0;
    for (; c < inEnd4; c += 4) {
      s0 += weights[rowOff + c] * x[c];
      s1 += weights[rowOff + c + 1] * x[c + 1];
      s2 += weights[rowOff + c + 2] * x[c + 2];
      s3 += weights[rowOff + c + 3] * x[c + 3];
    }
    let acc = s0 + s1 + s2 + s3;
    for (; c < inDim; c++) {
      acc += weights[rowOff + c] * x[c];
    }
    out[r] = residual[r] + acc;
  }
}

/**
 * Multi-prototype, pitch-aware primary speaker guard.
 * Requires >= 100 confirmed voiced frames (~2.0 s of diverse vowels) before engaging,
 * stores up to 4 vowel/register prototypes, and uses unwrapped `log2(F0)` so switching
 * vowels (/a/ -> /o/ -> /i/ -> /u/) never false-rejects the primary chanter.
 */
class ProgrammaticSpeakerGuard {
  private readonly mfccRing = new Float32Array(SPK_RING_SIZE * MFCC_DIM);
  private readonly f0Ring = new Float32Array(SPK_RING_SIZE);
  private readonly voicedRing = new Uint8Array(SPK_RING_SIZE);
  private readonly tagRing = new Int32Array(SPK_RING_SIZE).fill(-1);
  private readonly protos = new Float32Array(MAX_SPK_PROTOS * MFCC_DIM);
  private protoCount = 0;
  private enrolledFrames = 0;
  private pitchLog2Mean = 0;
  private pitchFrames = 0;
  private latestGain = 1.0;

  get isEnrolled(): boolean {
    return this.enrolledFrames >= 100;
  }

  get prototypeCount(): number {
    return this.protoCount;
  }

  get gain(): number {
    return this.latestGain;
  }

  reset(keepPrototypes = false): void {
    this.tagRing.fill(-1);
    this.latestGain = 1.0;
    if (!keepPrototypes) {
      this.protos.fill(0);
      this.protoCount = 0;
      this.enrolledFrames = 0;
      this.pitchLog2Mean = 0;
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
        const logF0 = Math.log2(f0);
        this.pitchLog2Mean =
          this.pitchFrames === 0 ? logF0 : this.pitchLog2Mean * 0.94 + logF0 * 0.06;
        this.pitchFrames++;
      }
    }
    if (count < 3) return;
    let norm = 0;
    for (let d = 0; d < MFCC_DIM; d++) norm += sum[d] * sum[d];
    norm = Math.sqrt(Math.max(1e-9, norm));
    for (let d = 0; d < MFCC_DIM; d++) sum[d] /= norm;

    if (this.protoCount === 0) {
      this.protos.set(sum, 0);
      this.protoCount = 1;
    } else {
      let bestIdx = 0;
      let bestSim = -2;
      for (let p = 0; p < this.protoCount; p++) {
        const pOff = p * MFCC_DIM;
        let c = 0;
        for (let d = 0; d < MFCC_DIM; d++) c += this.protos[pOff + d] * sum[d];
        if (c > bestSim) {
          bestSim = c;
          bestIdx = p;
        }
      }
      if (bestSim >= 0.78 || this.protoCount >= MAX_SPK_PROTOS) {
        const pOff = bestIdx * MFCC_DIM;
        const alpha = 0.16;
        let pn = 0;
        for (let d = 0; d < MFCC_DIM; d++) {
          const v = this.protos[pOff + d] * (1 - alpha) + sum[d] * alpha;
          this.protos[pOff + d] = v;
          pn += v * v;
        }
        pn = Math.sqrt(Math.max(1e-9, pn));
        for (let d = 0; d < MFCC_DIM; d++) this.protos[pOff + d] /= pn;
      } else {
        this.protos.set(sum, this.protoCount * MFCC_DIM);
        this.protoCount++;
      }
    }
    this.enrolledFrames += count;
  }

  evaluateGain(mfcc12: Float32Array, f0Hz: number, isVoiced: boolean): number {
    if (!this.isEnrolled || !isVoiced) {
      this.latestGain = this.latestGain * 0.65 + 0.35;
      return this.latestGain;
    }
    let bestSim = -1;
    for (let p = 0; p < this.protoCount; p++) {
      const pOff = p * MFCC_DIM;
      let sim = 0;
      for (let d = 0; d < MFCC_DIM; d++) sim += this.protos[pOff + d] * mfcc12[d];
      if (sim > bestSim) bestSim = sim;
    }
    let pitchOctDiff = 0;
    const hasPitch = f0Hz >= 70 && f0Hz <= 450 && this.pitchFrames >= 30;
    if (hasPitch) {
      pitchOctDiff = Math.abs(Math.log2(f0Hz) - this.pitchLog2Mean);
    }
    // Only attenuate when BOTH spectral envelope AND fundamental pitch register disagree
    // strongly with the enrolled chanter (prevents false rejection across different vowels).
    let rawGain = 1.0;
    if (hasPitch && pitchOctDiff > 0.58 && bestSim < 0.35) {
      const pitchPen = smoothstepRise(0.58, 0.95, pitchOctDiff);
      const specPen = 1.0 - smoothstepRise(-0.05, 0.35, bestSim);
      rawGain = 1.0 - 0.45 * pitchPen * specPen;
    } else if (bestSim < -0.10) {
      rawGain = 0.72 + 0.28 * smoothstepRise(-0.45, -0.10, bestSim);
    }
    this.latestGain = this.latestGain * 0.72 + rawGain * 0.28;
    return this.latestGain;
  }
}

export interface ProgrammaticRecognizerOptions {
  noiseDefense?: ChantingNoiseDefenseMode;
  enableSoftLeveler?: boolean;
  /** Internal diagnostic option: skip speechGate silence crush (for raw Python-vs-TS parity tests). */
  bypassSpeechGate?: boolean;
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
  private readonly bypassSpeechGate: boolean;
  private readonly speechGate = new AcousticSpeechGate();
  private readonly speakerGuard = new ProgrammaticSpeakerGuard();
  private readonly net: DecodedNetV4Weights;

  private pcmBuf = new Float32Array(65536);
  private pcmBufStart = 0;
  private totalSamples = 0;
  private boundarySample = 0;
  private boundaryFrame = 0;

  // Incremental unclamped ring-buffer validity cursors (bit-exact with full batch pass)
  private rawExtractedFrame = 0;
  private conv1ValidSub = 0;
  private stemValidFrame = 0;
  private b4ValidFrame = 0;
  private b5ValidFrame = 0;
  private committedFrame = 0;
  private emittedEndFrame = 0;

  // Exact 65 Hz Butterworth HPF state (Direct Form II Transposed)
  private hpfZ1 = 0;
  private hpfZ2 = 0;

  // Causal peak-energy tracker for ch1 gain-invariant normalization
  private peakLogE = PEAK_FLOOR_LOGE;
  private noiseFloor = 0.0018;
  // Causal post-speech silence tracker: resets GRU hidden state once after >= 440 ms of genuine
  // post-speech silence so multi-minute chanting sessions never accumulate out-of-distribution drift.
  private hasSeenSpeechSinceGruReset = false;
  private quietFrameRun = 0;
  // Causal bright-oral-vowel peak tracker for closed-lip nasal murmur calibration (`oṃ`, `hūṃ`, `trūṃ`)
  private recentBrightVowelRms = 0;
  private framesSinceBrightVowel = 1000;

  // Sub-frame and frame ring buffers (~4.0 MB total, constant O(1) memory)
  private readonly subFeatRing = new Float32Array(SUB_RING_SIZE * 2 * KALDI_BINS);
  private readonly c1Ring = new Float32Array(SUB_RING_SIZE * C1_FREQ * PROGRAMMATIC_NET_V4_C1);
  private readonly hProjRing = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_NET_V4_DIM);
  private readonly gruStateRing = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_NET_V4_DIM);
  private readonly hGruRing = new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_NET_V4_DIM);
  private readonly hBlkRings: readonly Float32Array[] = [
    new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_NET_V4_DIM),
    new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_NET_V4_DIM),
    new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_NET_V4_DIM),
    new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_NET_V4_DIM),
    new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_NET_V4_DIM),
    new Float32Array(FRAME_RING_SIZE * PROGRAMMATIC_NET_V4_DIM),
  ];
  private readonly neuralVadRing = new Float32Array(FRAME_RING_SIZE);
  private readonly frameSpkGainRing = new Float32Array(FRAME_RING_SIZE).fill(1.0);
  private readonly gruResetRing = new Uint8Array(FRAME_RING_SIZE);
  private readonly frameHumReadyRing = new Uint8Array(FRAME_RING_SIZE);
  private readonly frameDarkRoundedVowelRing = new Uint8Array(FRAME_RING_SIZE);
  private readonly frameDarkLabialFricRing = new Uint8Array(FRAME_RING_SIZE);

  // Zero-allocation scratch buffers
  private readonly zeroDim = new Float32Array(PROGRAMMATIC_NET_V4_DIM);
  private readonly winScratch = new Float64Array(WIN_LEN);
  private readonly preScratch = new Float64Array(WIN_LEN);
  private readonly fftRe = new Float64Array(FFT_N);
  private readonly fftIm = new Float64Array(FFT_N);
  private readonly powSpec = new Float64Array(FFT_HALF);
  private readonly logMelScratch = new Float32Array(KALDI_BINS);
  private readonly mfccScratch = new Float32Array(MFCC_DIM);
  private readonly c1Tmp = new Float32Array(PROGRAMMATIC_NET_V4_C1);
  private readonly c2Tmp = new Float32Array(PROGRAMMATIC_NET_V4_C2);
  private readonly conv2Flat = new Float32Array(PROGRAMMATIC_NET_V4_C2 * C2_FREQ);
  private readonly gruIhScratch = new Float32Array(PROGRAMMATIC_NET_V4_DIM * 3);
  private readonly gruHhScratch = new Float32Array(PROGRAMMATIC_NET_V4_DIM * 3);
  private readonly dwScratch = new Float32Array(PROGRAMMATIC_NET_V4_DIM);
  private readonly pwInScratch = new Float32Array(PROGRAMMATIC_NET_V4_DIM * 2);
  private readonly gluScratch = new Float32Array(PROGRAMMATIC_NET_V4_DIM);
  private readonly headNormScratch = new Float32Array(PROGRAMMATIC_NET_V4_DIM);
  private readonly logitsScratch = new Float32Array(PROGRAMMATIC_NET_V4_VOCAB);

  private lastInferenceMs = 0;
  private lastF0Hz = 0;
  private lastF1Hz = 500;
  private lastF2Hz = 1500;

  constructor(opts: ProgrammaticRecognizerOptions = {}) {
    this.noiseDefense = opts.noiseDefense ?? 'auto';
    this.bypassSpeechGate = opts.bypassSpeechGate ?? false;
    this.net = getDecodedNetV4Weights();
  }

  get telemetry(): ProgrammaticRecognizerTelemetry {
    return {
      inferenceMs: this.lastInferenceMs,
      levelerGain: 1.0,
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
    this.boundaryFrame = alignedFrame;
    this.boundarySample = alignedFrame * SAMPLES_PER_OUTPUT_FRAME;
    this.peakLogE = PEAK_FLOOR_LOGE;
    this.hasSeenSpeechSinceGruReset = false;
    this.quietFrameRun = 0;
    this.recentBrightVowelRms = 0;
    this.framesSinceBrightVowel = 1000;
    if (alignedFrame > this.rawExtractedFrame) this.rawExtractedFrame = alignedFrame;
    if (alignedFrame * 2 > this.conv1ValidSub) this.conv1ValidSub = alignedFrame * 2;
    if (alignedFrame > this.stemValidFrame) this.stemValidFrame = alignedFrame;
    if (alignedFrame > this.b4ValidFrame) this.b4ValidFrame = alignedFrame;
    if (alignedFrame > this.b5ValidFrame) this.b5ValidFrame = alignedFrame;
    if (alignedFrame > this.committedFrame) this.committedFrame = alignedFrame;
    if (alignedFrame > this.emittedEndFrame) this.emittedEndFrame = alignedFrame;
  }

  reset(): void {
    this.pcmBufStart = 0;
    this.totalSamples = 0;
    this.boundarySample = 0;
    this.boundaryFrame = 0;
    this.rawExtractedFrame = 0;
    this.conv1ValidSub = 0;
    this.stemValidFrame = 0;
    this.b4ValidFrame = 0;
    this.b5ValidFrame = 0;
    this.committedFrame = 0;
    this.emittedEndFrame = 0;
    this.hpfZ1 = 0;
    this.hpfZ2 = 0;
    this.peakLogE = PEAK_FLOOR_LOGE;
    this.noiseFloor = 0.0018;
    this.hasSeenSpeechSinceGruReset = false;
    this.quietFrameRun = 0;
    this.recentBrightVowelRms = 0;
    this.framesSinceBrightVowel = 1000;
    this.gruResetRing.fill(0);
    this.frameHumReadyRing.fill(0);
    this.frameDarkRoundedVowelRing.fill(0);
    this.frameDarkLabialFricRing.fill(0);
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
    const { b0, b1, b2, a1, a2 } = HPF_65;
    let z1 = this.hpfZ1;
    let z2 = this.hpfZ2;
    for (let i = 0; i < samples16k.length; i++) {
      const x = samples16k[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      this.pcmBuf[dstOff + i] = y;
    }
    this.hpfZ1 = z1;
    this.hpfZ2 = z2;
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

    const writeStart = this.committedFrame;
    const numFrames = availFrames - writeStart;
    if (numFrames <= 0) return null;

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const gate = DEFAULT_ACOUSTIC_SPEECH_GATE_CONFIG;
    const commitHorizon = Math.max(
      PROGRAMMATIC_NET_V4_LOOKAHEAD_FRAMES,
      gate.onsetLookaheadFrames + gate.minBurstFrames - 1
    );

    const speechProbs = new Float32Array(numFrames);
    const frameRms = this.speechGate.sampleFrameRms(writeStart, numFrames);
    const tokenLogProbs = new Float32Array(numFrames * ZIPA_VOCAB_SIZE);

    // Chunk long batch utterances safely within the 256-frame ring buffer while preserving
    // 100% bit-exactness with 40 ms incremental streaming hops.
    let subOutStart = writeStart;
    let curAvail = Math.min(availFrames, Math.max(this.rawExtractedFrame, writeStart) + BATCH_CHUNK_FRAMES);
    for (;;) {
      const isLastSub = curAvail >= availFrames;
      this.runNetworkUpTo(curAvail);

      const subOutEnd = isLastSub ? availFrames : Math.max(subOutStart, curAvail - commitHorizon);
      const subCount = subOutEnd - subOutStart;
      if (subCount > 0) {
        const vadSlice = new Float32Array(subCount);
        for (let i = 0; i < subCount; i++) {
          vadSlice[i] = this.neuralVadRing[(subOutStart + i) & FRAME_RING_MASK];
        }
        const rawSpeechProbs = this.bypassSpeechGate
          ? vadSlice
          : this.speechGate.sampleSpeechProbs(subOutStart, subCount, vadSlice);
        const gateCrushThresh = this.noiseDefense === 'quiet' ? 0.035 : 0.06;

        for (let i = 0; i < subCount; i++) {
          const t = subOutStart + i;
          const outIdx = t - writeStart;
          const slot = t & FRAME_RING_MASK;
          const g = this.noiseDefense === 'quiet' || this.bypassSpeechGate ? 1.0 : this.frameSpkGainRing[slot];
          const sp = clamp(rawSpeechProbs[i] * g, 0, 1);
          speechProbs[outIdx] = sp;

          const outRow = tokenLogProbs.subarray(outIdx * ZIPA_VOCAB_SIZE, (outIdx + 1) * ZIPA_VOCAB_SIZE);
          if (!this.bypassSpeechGate && sp < gateCrushThresh) {
            this.writeSilenceRow(outRow);
          } else {
            this.runHeadLogSoftmax(slot, outRow);
          }
        }
        subOutStart = subOutEnd;
      }

      if (isLastSub) break;
      curAvail = Math.min(availFrames, curAvail + BATCH_CHUNK_FRAMES);
    }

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
      levelerGain: 1.0,
    };
  }

  private runNetworkUpTo(endFrame: number): void {
    while (this.rawExtractedFrame < endFrame) {
      this.extractRawFrame(this.rawExtractedFrame);
      this.rawExtractedFrame++;
    }

    const minFrame = this.boundaryFrame;
    const maxFrame = endFrame - 1;
    const minSub = minFrame * 2;
    const endSub = endFrame * 2;
    const maxSub = endSub - 1;

    // 1. Conv2d layer 1: (2, 2*T, 80) -> (24, 2*T, 40) + RMSNorm + SiLU (lookahead +1 sub-frame)
    const c1StartSub = Math.max(minSub, this.conv1ValidSub);
    this.runConv1Range(c1StartSub, endSub, minSub, maxSub);

    // 2. Conv2d layer 2 + Proj + Causal GRU + 4 Causal ConvNeXt-GLU blocks (total stem lookahead +1 frame)
    const stemStart = Math.max(minFrame, this.stemValidFrame);
    this.runConv2ProjRange(stemStart, endFrame, minSub, maxSub);
    this.runCausalGruRange(stemStart, endFrame, minFrame);

    let prevRing = this.hGruRing;
    for (let b = 0; b < 4; b++) {
      this.runConvNeXtBlockRange(
        stemStart,
        endFrame,
        minFrame,
        maxFrame,
        prevRing,
        this.net.blocks[b],
        this.hBlkRings[b]
      );
      prevRing = this.hBlkRings[b];
    }

    // 3. Block 4 (taps [-2,-1,0,+1,+2], cumulative lookahead +3 frames)
    const b4Start = Math.max(minFrame, this.b4ValidFrame);
    this.runConvNeXtBlockRange(
      b4Start,
      endFrame,
      minFrame,
      maxFrame,
      this.hBlkRings[3],
      this.net.blocks[4],
      this.hBlkRings[4]
    );

    // 4. Block 5 (taps [-4,-2,0,+2,+4], cumulative lookahead +7 frames)
    const b5Start = Math.max(minFrame, this.b5ValidFrame);
    this.runConvNeXtBlockRange(
      b5Start,
      endFrame,
      minFrame,
      maxFrame,
      this.hBlkRings[4],
      this.net.blocks[5],
      this.hBlkRings[5]
    );

    // 5. Silero-distilled Neural VAD head for newly computed / revised frames [b5Start, endFrame)
    this.runVadHeadRange(b5Start, endFrame);

    // Advance unclamped validity cursors (exact right-lookahead horizons: 1 sub, 1, 3, 7 frames)
    this.conv1ValidSub = Math.max(this.conv1ValidSub, endSub - 1);
    this.stemValidFrame = Math.max(this.stemValidFrame, endFrame - 1);
    this.b4ValidFrame = Math.max(this.b4ValidFrame, endFrame - 3);
    this.b5ValidFrame = Math.max(this.b5ValidFrame, endFrame - 7);
  }

  private runConv1Range(startSub: number, endSub: number, minSub: number, maxSub: number): void {
    const { outC, weights, bias, gamma } = this.net.conv1;
    const subFeat = this.subFeatRing;
    const c1Out = this.c1Ring;
    const tmp = this.c1Tmp;

    for (let s = startSub; s < endSub; s++) {
      const s0 = clampInt(s - 1, minSub, maxSub) & SUB_RING_MASK;
      const s1 = s & SUB_RING_MASK;
      const s2 = clampInt(s + 1, minSub, maxSub) & SUB_RING_MASK;
      const xBase0 = s0 * 160;
      const xBase1 = s1 * 160;
      const xBase2 = s2 * 160;
      const outSubBase = s1 * C1_FREQ * outC;

      for (let fq = 0; fq < C1_FREQ; fq++) {
        const fInBase = fq * 2 - 2;
        const kfStart = fInBase < 0 ? -fInBase : 0;
        const kfEnd = fInBase + 5 > KALDI_BINS ? KALDI_BINS - fInBase : 5;

        let sumSq = 0;
        for (let oc = 0; oc < outC; oc++) {
          let acc = bias[oc];
          // ic = 0 (spectral shape) and ic = 1 (peak-relative energy)
          const wOc = oc * 30; // 2 * 3 * 5
          for (let ic = 0; ic < 2; ic++) {
            const icOff = ic * KALDI_BINS;
            const wIc = wOc + ic * 15;
            const b0 = xBase0 + icOff + fInBase;
            const b1 = xBase1 + icOff + fInBase;
            const b2 = xBase2 + icOff + fInBase;
            for (let kf = kfStart; kf < kfEnd; kf++) {
              acc +=
                weights[wIc + kf] * subFeat[b0 + kf] +
                weights[wIc + 5 + kf] * subFeat[b1 + kf] +
                weights[wIc + 10 + kf] * subFeat[b2 + kf];
            }
          }
          tmp[oc] = acc;
          sumSq += acc * acc;
        }

        const invRms = 1.0 / Math.sqrt(sumSq / outC + RMS_EPS);
        const dstBase = outSubBase + fq * outC;
        for (let oc = 0; oc < outC; oc++) {
          const v = tmp[oc] * invRms * gamma[oc];
          c1Out[dstBase + oc] = v / (1.0 + Math.exp(-v));
        }
      }
    }
  }

  private runConv2ProjRange(startFrame: number, endFrame: number, minSub: number, maxSub: number): void {
    const { inC, outC, weights, bias, gamma } = this.net.conv2Reordered;
    const proj = this.net.proj;
    const projGamma = proj.gamma!;
    const dim = this.net.dim;
    const c1Ring = this.c1Ring;
    const tmp32 = this.c2Tmp;
    const flat = this.conv2Flat;

    for (let t = startFrame; t < endFrame; t++) {
      const s0 = clampInt(t * 2 - 1, minSub, maxSub) & SUB_RING_MASK;
      const s1 = (t * 2) & SUB_RING_MASK;
      const s2 = clampInt(t * 2 + 1, minSub, maxSub) & SUB_RING_MASK;
      const xSub0 = s0 * C1_FREQ * inC;
      const xSub1 = s1 * C1_FREQ * inC;
      const xSub2 = s2 * C1_FREQ * inC;

      for (let fq = 0; fq < C2_FREQ; fq++) {
        const fInBase = fq * 2 - 2;
        const kfStart = fInBase < 0 ? -fInBase : 0;
        const kfEnd = fInBase + 5 > C1_FREQ ? C1_FREQ - fInBase : 5;

        let sumSq = 0;
        for (let oc = 0; oc < outC; oc++) {
          let acc = bias[oc];
          const wOc = oc * 15 * inC; // 3 * 5 * 24
          for (let kf = kfStart; kf < kfEnd; kf++) {
            const fiOff = (fInBase + kf) * inC;
            const x0 = xSub0 + fiOff;
            const x1 = xSub1 + fiOff;
            const x2 = xSub2 + fiOff;
            const w0 = wOc + kf * inC;
            const w1 = wOc + (5 + kf) * inC;
            const w2 = wOc + (10 + kf) * inC;
            // inC = 24 -> unrolled 4x
            for (let ic = 0; ic < inC; ic += 4) {
              acc +=
                weights[w0 + ic] * c1Ring[x0 + ic] +
                weights[w0 + ic + 1] * c1Ring[x0 + ic + 1] +
                weights[w0 + ic + 2] * c1Ring[x0 + ic + 2] +
                weights[w0 + ic + 3] * c1Ring[x0 + ic + 3] +
                weights[w1 + ic] * c1Ring[x1 + ic] +
                weights[w1 + ic + 1] * c1Ring[x1 + ic + 1] +
                weights[w1 + ic + 2] * c1Ring[x1 + ic + 2] +
                weights[w1 + ic + 3] * c1Ring[x1 + ic + 3] +
                weights[w2 + ic] * c1Ring[x2 + ic] +
                weights[w2 + ic + 1] * c1Ring[x2 + ic + 1] +
                weights[w2 + ic + 2] * c1Ring[x2 + ic + 2] +
                weights[w2 + ic + 3] * c1Ring[x2 + ic + 3];
            }
          }
          tmp32[oc] = acc;
          sumSq += acc * acc;
        }

        const invRms = 1.0 / Math.sqrt(sumSq / outC + RMS_EPS);
        for (let oc = 0; oc < outC; oc++) {
          const v = tmp32[oc] * invRms * gamma[oc];
          flat[oc * C2_FREQ + fq] = v / (1.0 + Math.exp(-v));
        }
      }

      // Linear(640 -> 192) + RMSNorm + SiLU
      const tSlot = t & FRAME_RING_MASK;
      const dst = this.hProjRing.subarray(tSlot * dim, (tSlot + 1) * dim);
      linearProject(flat, proj, dst);
      let sumSq = 0;
      for (let d = 0; d < dim; d++) sumSq += dst[d] * dst[d];
      const invRms = 1.0 / Math.sqrt(sumSq / dim + RMS_EPS);
      for (let d = 0; d < dim; d++) {
        const v = dst[d] * invRms * projGamma[d];
        dst[d] = v / (1.0 + Math.exp(-v));
      }
    }
  }

  private runCausalGruRange(startFrame: number, endFrame: number, minFrame: number): void {
    const dim = this.net.dim;
    const dim2 = dim * 2;
    const gruIh = this.net.gruIh;
    const gruHh = this.net.gruHh;
    const normGamma = gruHh.gamma!;
    const ih = this.gruIhScratch;
    const hh = this.gruHhScratch;

    for (let t = startFrame; t < endFrame; t++) {
      const tSlot = t & FRAME_RING_MASK;
      const x = this.hProjRing.subarray(tSlot * dim, (tSlot + 1) * dim);
      const hPrev =
        t === minFrame || this.gruResetRing[tSlot] === 1
          ? this.zeroDim
          : this.gruStateRing.subarray(
              ((t - 1) & FRAME_RING_MASK) * dim,
              (((t - 1) & FRAME_RING_MASK) + 1) * dim
            );

      linearProject(x, gruIh, ih);
      linearProject(hPrev, gruHh, hh);

      const hDst = this.gruStateRing.subarray(tSlot * dim, (tSlot + 1) * dim);
      const outDst = this.hGruRing.subarray(tSlot * dim, (tSlot + 1) * dim);
      let sumSq = 0;
      for (let d = 0; d < dim; d++) {
        // PyTorch _VF.gru gate order: (r, z, n)
        const r = 1.0 / (1.0 + Math.exp(-(ih[d] + hh[d])));
        const z = 1.0 / (1.0 + Math.exp(-(ih[dim + d] + hh[dim + d])));
        const n = Math.tanh(ih[dim2 + d] + r * hh[dim2 + d]);
        const hNew = (1.0 - z) * n + z * hPrev[d];
        hDst[d] = hNew;
        const res = x[d] + hNew;
        outDst[d] = res;
        sumSq += res * res;
      }
      const invRms = 1.0 / Math.sqrt(sumSq / dim + RMS_EPS);
      for (let d = 0; d < dim; d++) {
        outDst[d] = outDst[d] * invRms * normGamma[d];
      }
    }
  }

  private runConvNeXtBlockRange(
    startFrame: number,
    endFrame: number,
    minFrame: number,
    maxFrame: number,
    inRing: Float32Array,
    block: DecodedConvNeXtBlock,
    outRing: Float32Array
  ): void {
    const dim = this.net.dim;
    const { taps, dwWeight, dwBias, normGamma, pwIn, pwOut } = block;
    const t0Off = taps[0];
    const t1Off = taps[1];
    const t2Off = taps[2];
    const t3Off = taps[3];
    const t4Off = taps[4];
    const dwBuf = this.dwScratch;
    const pwBuf = this.pwInScratch;
    const gluBuf = this.gluScratch;

    for (let t = startFrame; t < endFrame; t++) {
      const i0 = (clampInt(t + t0Off, minFrame, maxFrame) & FRAME_RING_MASK) * dim;
      const i1 = (clampInt(t + t1Off, minFrame, maxFrame) & FRAME_RING_MASK) * dim;
      const i2 = (clampInt(t + t2Off, minFrame, maxFrame) & FRAME_RING_MASK) * dim;
      const i3 = (clampInt(t + t3Off, minFrame, maxFrame) & FRAME_RING_MASK) * dim;
      const i4 = (clampInt(t + t4Off, minFrame, maxFrame) & FRAME_RING_MASK) * dim;

      let sumSq = 0;
      for (let d = 0; d < dim; d++) {
        const wOff = d * 5;
        const v =
          dwBias[d] +
          inRing[i0 + d] * dwWeight[wOff] +
          inRing[i1 + d] * dwWeight[wOff + 1] +
          inRing[i2 + d] * dwWeight[wOff + 2] +
          inRing[i3 + d] * dwWeight[wOff + 3] +
          inRing[i4 + d] * dwWeight[wOff + 4];
        dwBuf[d] = v;
        sumSq += v * v;
      }

      const invRms = 1.0 / Math.sqrt(sumSq / dim + RMS_EPS);
      for (let d = 0; d < dim; d++) {
        dwBuf[d] = dwBuf[d] * invRms * normGamma[d];
      }

      linearProject(dwBuf, pwIn, pwBuf);
      for (let d = 0; d < dim; d++) {
        gluBuf[d] = pwBuf[d] / (1.0 + Math.exp(-pwBuf[dim + d]));
      }

      const curSlot = t & FRAME_RING_MASK;
      const res = inRing.subarray(curSlot * dim, (curSlot + 1) * dim);
      const dst = outRing.subarray(curSlot * dim, (curSlot + 1) * dim);
      linearProjectAdd(gluBuf, pwOut, res, dst);
    }
  }

  private runVadHeadRange(startFrame: number, endFrame: number): void {
    const dim = this.net.dim;
    const h5 = this.hBlkRings[5];
    const headGamma = this.net.ipaHead.gamma!;
    const vadW = this.net.vadHead.weights;
    const vadB = this.net.vadHead.bias[0];

    for (let t = startFrame; t < endFrame; t++) {
      const slot = t & FRAME_RING_MASK;
      const base = slot * dim;
      let sumSq = 0;
      for (let d = 0; d < dim; d++) {
        const v = h5[base + d];
        sumSq += v * v;
      }
      const invRms = 1.0 / Math.sqrt(sumSq / dim + RMS_EPS);
      let acc = vadB;
      for (let d = 0; d < dim; d++) {
        acc += vadW[d] * (h5[base + d] * invRms * headGamma[d]);
      }
      this.neuralVadRing[slot] = 1.0 / (1.0 + Math.exp(-acc));
    }
  }

  private runHeadLogSoftmax(slot: number, outLogProbs: Float32Array): void {
    const dim = this.net.dim;
    const head = this.net.ipaHead;
    const gamma = head.gamma!;
    const h = this.hBlkRings[5].subarray(slot * dim, (slot + 1) * dim);
    const normed = this.headNormScratch;

    let sumSq = 0;
    for (let d = 0; d < dim; d++) sumSq += h[d] * h[d];
    const invRms = 1.0 / Math.sqrt(sumSq / dim + RMS_EPS);
    for (let d = 0; d < dim; d++) {
      normed[d] = h[d] * invRms * gamma[d];
    }

    const logits = this.logitsScratch;
    linearProject(normed, head, logits);

    let maxL = -1e30;
    for (let v = 0; v < PROGRAMMATIC_NET_V4_VOCAB; v++) {
      if (logits[v] > maxL) maxL = logits[v];
    }
    let sumExp = 0;
    for (let v = 0; v < PROGRAMMATIC_NET_V4_VOCAB; v++) {
      sumExp += Math.exp(logits[v] - maxL);
    }
    const logZ = maxL + Math.log(Math.max(1e-12, sumExp));
    for (let v = 0; v < PROGRAMMATIC_NET_V4_VOCAB; v++) {
      outLogProbs[v] = logits[v] - logZ;
    }

    // 1. Closed-lip nasal murmur calibration (`oṃ`, `hūṃ`, `trūṃ` codas & utterance-initial `mu/ma/mi/mo` onsets):
    // Conversational CTC keeps `<blk>` (and word-sep `▁`) dominant during prolonged closed-lip
    // chanting murmurs even while vocal folds are strongly periodic, acoustic energy is trapped
    // in the low nasal pole (coda: >72% below 500 Hz after an open vowel; onset: >=90% below 312 Hz
    // and >=98.8% below 1031 Hz with <=0.3% above 1500 Hz), and the network's own nasal tokens
    // already beat every oral phoneme. Transfer mass strictly from `<blk>`/`▁` to `{m, n, ŋ}`
    // preserving exact relative nasal ratios and sum(p) == 1. Never fires on oral vowels, clicks, or silence.
    const humKind = this.frameHumReadyRing[slot];
    const minHumVad = humKind === 2 ? 0.70 : 0.90;
    if (!this.bypassSpeechGate && humKind > 0 && this.neuralVadRing[slot] >= minHumVad) {
      const pBlank = Math.exp(outLogProbs[0]);
      const pSep = humKind === 2 ? Math.exp(outLogProbs[ID_WORD_SEP]) : 0;
      const pBlankPool = pBlank + pSep;
      if (pBlankPool >= (humKind === 2 ? 0.40 : 0.45)) {
        const pM = Math.exp(outLogProbs[ID_NASAL_M]);
        const pN = Math.exp(outLogProbs[ID_NASAL_N]);
        const pNg = Math.exp(outLogProbs[ID_NASAL_NG]);
        const pNasal = pM + pN + pNg;
        // Closed-lip bilabial hum (`oṃ/hūṃ/trūṃ` codas & `m-` onsets) carries dominant bilabial `m`.
        // Coronal/velar fading oral vowels (`野`, `寫`, `第一`, stop voice-bars) often emit weak 3-15% `n`/`ŋ`
        // with zero `m`: require bilabial `m` dominance for `humKind === 1`, and require genuinely strong
        // nasal mass (>=0.18) when boosting non-bilabial `n`/`ŋ` murmurs under `humKind === 2`.
        const isBilabialHum = pM >= 0.03 && pM >= (pN + pNg) * 0.6;
        const humNasalQualified =
          humKind === 1
            ? pM >= 0.03 && pM >= (pN + pNg) * 0.8
            : isBilabialHum || pNasal >= 0.18;
        if (humNasalQualified) {
          let maxOral = 0;
          for (let t = 1; t < PROGRAMMATIC_NET_V4_VOCAB; t++) {
            if (IS_ORAL_TRACK_TOKEN[t] === 1) {
              const p = Math.exp(outLogProbs[t]);
              if (p > maxOral) maxOral = p;
            }
          }
          if (pNasal > maxOral * 1.15) {
            const targetNasal = Math.min(
              pBlankPool - 0.12,
              Math.max(pNasal, 0.58 + 0.16 * smoothstepRise(0.03, 0.15, pNasal))
            );
            const delta = targetNasal - pNasal;
            if (delta > 0.02) {
              const poolScale = Math.max(1e-6, (pBlankPool - delta) / pBlankPool);
              const logPoolScale = Math.log(poolScale);
              outLogProbs[0] += logPoolScale;
              if (humKind === 2 && pSep > 0) {
                outLogProbs[ID_WORD_SEP] += logPoolScale;
              }
              const logScale = Math.log(targetNasal / pNasal);
              outLogProbs[ID_NASAL_M] += logScale;
              outLogProbs[ID_NASAL_N] += logScale;
              outLogProbs[ID_NASAL_NG] += logScale;
            }
          }
        }
      }
    }

    // 2. Dark close-back rounded [u] calibration (eliminates compact-student `[u] -> [e]/[ə]` hallucination):
    // 0.97 pre-emphasis + per-frame log-Mel mean normalization lifts faint (-30 dB) F3 harmonics
    // around 2600 Hz on warm/close-mic back-rounded [u] (`mu`, `hu`, `bu`, `pu`, `tu`, `ku`, ...),
    // occasionally tricking the 1 MB student into emitting front mid vowel `e/ɛ` or central `ə`
    // with `u` crushed. By source-filter acoustics, genuine front vowels `[e, ɛ, i, ɪ]` ALWAYS carry
    // strong F2 energy in 1500-3800 Hz, and open/central vowels `[a, ə, ɤ]` carry F2 energy in
    // 1050-1500 Hz.
    //   - Level 1 (`darkBackLevel >= 1`): front `[e/ɛ]` is physically impossible -> reallocate
    //     spurious front (and co-occurring central/high-front) vowel mass into `{u, ʊ}`, only when
    //     front hallucination actually leads over central `ə` (`pFront >= pSchwa` unless Level 2).
    //   - Level 2 (`darkBackLevel >= 2`): ultra-dark close-rounded `[u]` (>=99.4% below 850 Hz,
    //     <=0.3% above 1200 Hz, deep Mel valley) also rules out central `ə/ɘ` even when `pFront < 0.12`.
    // Strictly conserves `sum(p) == 1`, `<blk>`, and all consonant posteriors; inert on genuine `[e/i/a/o/ə]`.
    const darkBackLevel = this.frameDarkRoundedVowelRing[slot];
    if (!this.bypassSpeechGate && darkBackLevel > 0 && this.neuralVadRing[slot] >= 0.85) {
      let pFront = 0;
      for (let i = 0; i < FRONT_HALLUC_IDS.length; i++) {
        pFront += Math.exp(outLogProbs[FRONT_HALLUC_IDS[i]]);
      }
      const pSchwa = Math.exp(outLogProbs[ID_VOWEL_SCHWA]) + Math.exp(outLogProbs[ID_VOWEL_SCHWA2]);
      const pOpenA = Math.exp(outLogProbs[ID_VOWEL_A]) + Math.exp(outLogProbs[ID_VOWEL_AA]);
      const pMidO = Math.exp(outLogProbs[ID_VOWEL_O]) + Math.exp(outLogProbs[ID_VOWEL_AO]);
      let maxCons = 0;
      for (let t = 1; t < PROGRAMMATIC_NET_V4_VOCAB; t++) {
        if (IS_CONSONANT_TRACK_TOKEN[t] === 1) {
          const p = Math.exp(outLogProbs[t]);
          if (p > maxCons) maxCons = p;
        }
      }
      if (pFront >= 0.12 && (darkBackLevel >= 2 || pFront >= pSchwa)) {
        let pCent = 0;
        for (let i = 0; i < CENTRAL_HALLUC_IDS.length; i++) {
          pCent += Math.exp(outLogProbs[CENTRAL_HALLUC_IDS[i]]);
        }
        const pHighI = Math.exp(outLogProbs[ID_VOWEL_I]);
        const pHighFront = pHighI + Math.exp(outLogProbs[ID_VOWEL_IH]);
        const includeHighI = pFront >= 0.10 && pFront > pHighFront;
        const pSpurious = pFront + pCent + (includeHighI ? pHighI : 0);
        if (pSpurious > maxCons && pSpurious > pOpenA && pSpurious > pMidO) {
          const keepFront = 0.10;
          const keepCent = 0.22;
          const logKeepFront = Math.log(keepFront);
          const logKeepCent = Math.log(keepCent);
          let moved = (1 - keepFront) * pFront + (1 - keepCent) * pCent;
          for (let i = 0; i < FRONT_HALLUC_IDS.length; i++) {
            outLogProbs[FRONT_HALLUC_IDS[i]] += logKeepFront;
          }
          for (let i = 0; i < CENTRAL_HALLUC_IDS.length; i++) {
            outLogProbs[CENTRAL_HALLUC_IDS[i]] += logKeepCent;
          }
          if (includeHighI) {
            moved += (1 - keepFront) * pHighI;
            outLogProbs[ID_VOWEL_I] += logKeepFront;
          }
          const pU = Math.exp(outLogProbs[ID_VOWEL_U]);
          const pUh = Math.exp(outLogProbs[ID_VOWEL_UH]);
          outLogProbs[ID_VOWEL_U] = Math.log(Math.max(1e-6, pU + moved * 0.88));
          outLogProbs[ID_VOWEL_UH] = Math.log(Math.max(1e-6, pUh + moved * 0.12));
        }
      } else if (
        darkBackLevel >= 2 &&
        pSchwa >= 0.14 &&
        pSchwa > maxCons * 1.1 &&
        pSchwa > pOpenA &&
        pSchwa > pMidO
      ) {
        const keepSchwa = 0.18;
        const logKeepSchwa = Math.log(keepSchwa);
        const moved = (1 - keepSchwa) * pSchwa;
        outLogProbs[ID_VOWEL_SCHWA] += logKeepSchwa;
        outLogProbs[ID_VOWEL_SCHWA2] += logKeepSchwa;
        const pU = Math.exp(outLogProbs[ID_VOWEL_U]);
        const pUh = Math.exp(outLogProbs[ID_VOWEL_UH]);
        outLogProbs[ID_VOWEL_U] = Math.log(Math.max(1e-6, pU + moved * 0.88));
        outLogProbs[ID_VOWEL_UH] = Math.log(Math.max(1e-6, pUh + moved * 0.12));
      }
    }

    // 3. Dark labialized intervocalic fricative calibration (`mu hu` -> `[hʷ / ɸʷ]` emitted as `ʋ`):
    // In rapid chanting of rounded-vowel sequences like `mu hu mu hu`, anticipatory lip rounding
    // turns intervocalic `h` into a dark voiced/murmured labialized transition whose spectrum sits
    // >=99.6% below 850 Hz with <=0.25% above 1200 Hz and deep Mel drop (dMid >= 3.2, dHi >= 4.5).
    // The compact model emits labiodental approximant `ʋ` (`TrackPhone.V`) while crushing `h`/`ɸ`.
    // Genuine `va`/`śva` carries strong open-oral mid/high energy (low850 <= 0.994, dMid <= 2.45,
    // dHi <= 4.10) and never triggers this gate. Split 42% of `ʋ` mass into `h` (30%) + `ɸ` (12%)
    // while keeping 58% on `ʋ` (strictly conserving `sum(p) == 1`).
    if (
      !this.bypassSpeechGate &&
      this.frameDarkLabialFricRing[slot] === 1 &&
      this.neuralVadRing[slot] >= 0.85
    ) {
      const pLabApprox = Math.exp(outLogProbs[ID_LABIAL_V_APPROX]);
      const pNasalM = Math.exp(outLogProbs[ID_NASAL_M]);
      if (pLabApprox >= 0.14 && pLabApprox > pNasalM * 1.1) {
        const keepV = 0.58;
        const moveH = 0.30 * pLabApprox;
        const movePhi = 0.12 * pLabApprox;
        outLogProbs[ID_LABIAL_V_APPROX] += Math.log(keepV);
        outLogProbs[ID_FRIC_H] = Math.log(Math.max(1e-6, Math.exp(outLogProbs[ID_FRIC_H]) + moveH));
        outLogProbs[ID_FRIC_PHI] = Math.log(Math.max(1e-6, Math.exp(outLogProbs[ID_FRIC_PHI]) + movePhi));
      }
    }
  }

  private writeSilenceRow(outLogProbs: Float32Array): void {
    outLogProbs.fill(-12.5);
    outLogProbs[0] = -0.0005;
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

  private extractSubKaldi2Ch(
    subIdx: number,
    computeTelemetry: boolean
  ): {
    rawRms: number;
    f0Hz: number;
    isVoiced: boolean;
    low500: number;
    low312: number;
    body312_937: number;
    low850: number;
    low1050: number;
    hi1200: number;
    mid1050_1500: number;
    hi1500_3800: number;
    dMid: number;
    dF2e: number;
    dHi: number;
  } {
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

    let low500 = 0;
    if (computeTelemetry && sumSq > 1e-10) {
      const { b0, b1, b2, a1, a2 } = LPF_500;
      let z1 = 0;
      let z2 = 0;
      let lpSq = 0;
      for (let i = 0; i < WIN_LEN; i++) {
        const x = win[i];
        const y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        lpSq += y * y;
      }
      low500 = lpSq / sumSq;
    }

    if (rawRms < this.noiseFloor) {
      this.noiseFloor = clamp(this.noiseFloor * 0.78 + rawRms * 0.22, 0.0012, 0.035);
    } else if (rawRms < this.noiseFloor * 2.2) {
      this.noiseFloor = clamp(this.noiseFloor * 0.992 + rawRms * 0.008, 0.0012, 0.035);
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

    // Analytic de-emphasis subband energy ratios
    let low312 = 0;
    let body312_937 = 0;
    let low850 = 0;
    let low1050 = 0;
    let hi1200 = 0;
    let mid1050_1500 = 0;
    let hi1500_3800 = 0;
    if (computeTelemetry) {
      let eTot = 1e-12;
      let eTotFull = 1e-12;
      let eLow312 = 0;
      let eBody = 0;
      let eLow850 = 0;
      let eLow1050 = 0;
      let eHi1200 = 0;
      let eMid = 0;
      let eHi = 0;
      for (let k = 2; k < FFT_HALF; k++) {
        const p = pow[k] / PRE_EMPH_GAIN2[k];
        eTotFull += p;
        if (k <= 27) eLow850 += p; // 62.5..843.75 Hz
        if (k >= 38) eHi1200 += p; // 1187.5..7968.75 Hz
        if (k >= 3 && k < 128) {
          eTot += p;
          if (k < 10) eLow312 += p; // 93.75..281.25 Hz
          if (k >= 10 && k <= 30) eBody += p; // 312.5..937.5 Hz
          if (k <= 33) eLow1050 += p; // 93.75..1031.25 Hz
          if (k >= 34 && k <= 48) eMid += p; // 1062.5..1500 Hz
          if (k >= 49 && k <= 121) eHi += p; // 1531.25..3781.25 Hz
        }
      }
      low312 = eLow312 / eTot;
      body312_937 = eBody / eTot;
      low850 = eLow850 / eTotFull;
      low1050 = eLow1050 / eTot;
      hi1200 = eHi1200 / eTotFull;
      mid1050_1500 = eMid / eTot;
      hi1500_3800 = eHi / eTot;
    }

    const logMel = this.logMelScratch;
    let fmean = 0;
    for (let b = 0; b < KALDI_BINS; b++) {
      const filt = KALDI_MEL_80[b];
      const w = filt.weights;
      const s0 = filt.startBin;
      let acc = 0;
      for (let i = 0; i < w.length; i++) acc += w[i] * pow[s0 + i];
      const lm = Math.log(Math.max(acc, FLOAT32_EPS));
      logMel[b] = lm;
      fmean += logMel[b];
    }
    fmean /= KALDI_BINS;

    let dMid = 0;
    let dF2e = 0;
    let dHi = 0;
    if (computeTelemetry) {
      let sLow = 0;
      let sMid = 0;
      let sF2e = 0;
      let sHi = 0;
      for (let b = 8; b <= 23; b++) sLow += logMel[b];
      for (let b = 24; b <= 39; b++) sMid += logMel[b];
      for (let b = 40; b <= 53; b++) sF2e += logMel[b];
      for (let b = 54; b <= 65; b++) sHi += logMel[b];
      const avgLow = sLow / 16;
      dMid = avgLow - sMid / 16;
      dF2e = avgLow - sF2e / 14;
      dHi = avgLow - sHi / 12;
    }

    // Strictly causal fast-attack / slow-release peakLogE tracker (exact match to features.py)
    if (fmean > this.peakLogE) {
      this.peakLogE = 0.50 * this.peakLogE + 0.50 * fmean;
    } else {
      this.peakLogE = Math.max(PEAK_FLOOR_LOGE, 0.996 * this.peakLogE + 0.004 * fmean);
    }
    const pk = this.peakLogE;

    const subSlot = subIdx & SUB_RING_MASK;
    const ch0Base = subSlot * 160;
    const ch1Base = ch0Base + KALDI_BINS;
    for (let b = 0; b < KALDI_BINS; b++) {
      const lm = logMel[b];
      this.subFeatRing[ch0Base + b] = clamp((lm - fmean) * 0.35, -4.0, 4.0);
      this.subFeatRing[ch1Base + b] = clamp((lm - pk + 2.5) * 0.25, -2.5, 1.5);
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
      low500,
      low312,
      body312_937,
      low850,
      low1050,
      hi1200,
      mid1050_1500,
      hi1500_3800,
      dMid,
      dF2e,
      dHi,
    };
  }

  private extractRawFrame(frameIdx: number): void {
    const slot = frameIdx & FRAME_RING_MASK;
    const r0 = this.extractSubKaldi2Ch(frameIdx * 2, false);
    const r1 = this.extractSubKaldi2Ch(frameIdx * 2 + 1, true);

    const frameRms = Math.max(r0.rawRms, r1.rawRms);
    const isBrightOralVowel =
      r1.isVoiced && r1.low500 < 0.68 && frameRms >= Math.max(0.005, this.noiseFloor * 2.5);
    if (isBrightOralVowel) {
      this.recentBrightVowelRms =
        this.framesSinceBrightVowel <= 10
          ? Math.max(this.recentBrightVowelRms * 0.96, frameRms)
          : frameRms;
      this.framesSinceBrightVowel = 0;
    } else {
      this.framesSinceBrightVowel = Math.min(1000, this.framesSinceBrightVowel + 1);
    }
    const isClosedLipHum =
      r1.isVoiced &&
      r1.low500 >= 0.72 &&
      r1.low1050 >= 0.985 &&
      r1.hi1200 <= 0.008 &&
      frameRms >= Math.max(0.003, this.noiseFloor * 1.8) &&
      this.framesSinceBrightVowel >= 1 &&
      this.framesSinceBrightVowel <= 25 &&
      frameRms <= this.recentBrightVowelRms * 0.72 &&
      frameRms >= this.recentBrightVowelRms * 0.14;
    const isPureNasalMurmur =
      r1.isVoiced &&
      frameRms >= Math.max(0.003, this.noiseFloor * 1.8) &&
      r1.low312 >= 0.90 &&
      r1.low1050 >= 0.988 &&
      r1.mid1050_1500 <= 0.006 &&
      r1.hi1500_3800 <= 0.003;
    this.frameHumReadyRing[slot] = isPureNasalMurmur ? 2 : isClosedLipHum ? 1 : 0;

    const isDarkRoundedL1 =
      r1.isVoiced &&
      frameRms >= Math.max(0.004, this.noiseFloor * 2.0) &&
      r1.dF2e >= 1.60 &&
      r1.dHi >= 2.20 &&
      ((r1.low1050 >= 0.988 &&
        r1.body312_937 >= 0.09 &&
        r1.mid1050_1500 <= 0.007 &&
        r1.hi1500_3800 <= 0.0035) ||
        (r1.low850 >= 0.988 &&
          r1.hi1200 <= 0.008 &&
          r1.dMid >= 2.00));
    const isDarkRoundedL2 =
      isDarkRoundedL1 &&
      r1.low850 >= 0.994 &&
      r1.hi1200 <= 0.003 &&
      r1.dMid >= 3.00 &&
      r1.dF2e >= 2.00 &&
      r1.dHi >= 3.20;
    this.frameDarkRoundedVowelRing[slot] = isDarkRoundedL2 ? 2 : isDarkRoundedL1 ? 1 : 0;

    const isDarkLabialFric =
      frameRms >= Math.max(0.003, this.noiseFloor * 1.8) &&
      r1.low850 >= 0.996 &&
      r1.hi1200 <= 0.0025 &&
      r1.dMid >= 3.20 &&
      r1.dF2e >= 2.50 &&
      r1.dHi >= 4.50;
    this.frameDarkLabialFricRing[slot] = isDarkLabialFric ? 1 : 0;

    const isQuiet = !r1.isVoiced && frameRms < Math.max(0.0025, this.noiseFloor * 1.6);
    if (!isQuiet && frameRms > Math.max(0.006, this.noiseFloor * 2.5)) {
      this.hasSeenSpeechSinceGruReset = true;
      this.quietFrameRun = 0;
    } else if (isQuiet) {
      this.quietFrameRun++;
    } else {
      this.quietFrameRun = 0;
    }
    const shouldResetGru =
      !this.bypassSpeechGate && this.hasSeenSpeechSinceGruReset && this.quietFrameRun === 22;
    this.gruResetRing[slot] = shouldResetGru ? 1 : 0;
    if (shouldResetGru) {
      this.hasSeenSpeechSinceGruReset = false;
    }

    // 12-dim L2-normalized DCT-II MFCC from raw log-Mel (for multi-prototype SpeakerGuard)
    let mfccNorm = 0;
    for (let c = 0; c < MFCC_DIM; c++) {
      let s = 0;
      const row = c * KALDI_BINS;
      for (let m = 0; m < KALDI_BINS; m++) {
        s += DCT_12_X_80[row + m] * this.logMelScratch[m];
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
}
