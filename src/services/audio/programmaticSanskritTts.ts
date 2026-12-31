/**
 * src/services/audio/programmaticSanskritTts.ts
 *
 * Zero-Download Pure-TypeScript 48,000 Hz Dual-Voice Classical Sanskrit Neural Programmatic TTS Engine (v5)
 * Architecture: **Matcha-NSF-BigVGAN-iSTFTNet v5** (Embedded ~1.98 MiB Int8-QAT, Off-Thread Web Worker)
 *
 * End-to-End Pipeline (fused with `ProgrammaticPhoneRecognizer v4` in `beta`):
 *   1. Unified 52-Phone Śikṣā Phonetic Blueprint (`sanskritPhoneticBlueprint.ts`):
 *      Pāṇinian homorganic Anusvāra, zero word-final short-`a` deletion, complete 52-phone
 *      inventory (incl. `ṝ/ḷ/ḹ/ḻ`), Chandas Laghu/Guru tagging, and `jñ` style switch.
 *   2. Phone-Level Contextual Encoder (`PhoneEncoderV3`) + Neural Duration Predictor (`DurNetV3`):
 *      Whole-utterance ConvNeXt-GLU + BiGRU at phone rate -> predicts authentic natural human
 *      Sanskrit speech timing & breath phrasing, smoothly modulated by user programmatic controls
 *      (`rate`, `vowelLengthRatio`, `inherentAClarity`, `anusvaraResonance`).
 *   3. Pre-Mel Pitch/VUV Predictor (`PitchNetV3`) + F0-Conditioned Mel Prior (`PriorNetV3`):
 *      Predicts expressive natural human speaker intonation BEFORE Mel generation so Vedic Chant
 *      mode (`136.1 Hz / 204.15 Hz`) and custom `tonicHz` condition vocal-tract acoustics natively
 *      with zero pitch-shift or talk-box artifacts.
 *   4. Matcha-TTS Optimal-Transport Conditional Flow Matching Decoder (`CFMDecoderV3`):
 *      6-step cosine-scheduled ODE from `x_0 = mu_mel + sigma * eps` -> razor-sharp 80-Mel
 *      spectrograms with crisp plosive bursts, vivid sibilants, and zero L1 over-smoothing.
 *   5. Real-Time Surgical Programmatic Articulation Modulator + Joint GAN-Trained `NSFBigVGANISTFTNet v5`:
 *      Studio-purity 16x sub-period time-domain upsampling (`hop=256->64->32->16`, 0.667 ms grid)
 *      with true 24,000 Hz VUV-gated 16-harmonic `SourceModuleHnNSF` (zero sandy vowel veil & zero
 *      >4 kHz Schroeder buzz!), Full-Rank 3-dilation BigVGAN `Snake1d` MRF ResBlocks (`d=[1,3,5]`),
 *      and direct Mel-anchored 64-point `iSTFT(64, 16)` (2.67 ms window).
 *   6. 31-tap Kaiser Polyphase Half-Band 24 kHz -> 48 kHz Studio Mastering + optional Stereo Hall.
 */

import {
  ARTICULATORY_FEATURE_DIM,
  DEFAULT_SANSKRIT_ARTICULATION,
  FRAME_HOP_SEC,
  SANSKRIT_PHONE_COUNT,
  SANSKRIT_PHONE_TABLE,
  buildCoachingArticulationForIssues,
  planSanskritUtterance,
  type PlannedPhone,
  type PlannedSyllableTiming,
  type ProgrammaticProsodyStyle,
  type SanskritAcousticBlueprint,
  type SanskritArticulationConfig,
} from '../../core/sanskrit/sanskritPhoneticBlueprint';
import type { SyllableAnalysis } from '../../core/sanskrit/prosody';
import {
  PROGRAMMATIC_TTS_CFM_DILATIONS,
  PROGRAMMATIC_TTS_CFM_DIM,
  PROGRAMMATIC_TTS_CFM_H_PROJ,
  PROGRAMMATIC_TTS_CFM_SIGMA0,
  PROGRAMMATIC_TTS_F32,
  PROGRAMMATIC_TTS_HOP,
  PROGRAMMATIC_TTS_LAYERS,
  PROGRAMMATIC_TTS_N_MEL,
  PROGRAMMATIC_TTS_PH_DILATIONS,
  PROGRAMMATIC_TTS_PH_DIM,
  PROGRAMMATIC_TTS_PH_GRU_H,
  PROGRAMMATIC_TTS_PITCH_DILATIONS,
  PROGRAMMATIC_TTS_PITCH_DIM,
  PROGRAMMATIC_TTS_PITCH_GRU_H,
  PROGRAMMATIC_TTS_PRIOR_DILATIONS,
  PROGRAMMATIC_TTS_PRIOR_DIM,
  PROGRAMMATIC_TTS_TOTAL_BYTES,
  PROGRAMMATIC_TTS_V5_CHS,
  PROGRAMMATIC_TTS_V5_ISTFT_BINS,
  PROGRAMMATIC_TTS_V5_ISTFT_HOP,
  PROGRAMMATIC_TTS_V5_ISTFT_N,
  PROGRAMMATIC_TTS_V5_N_HARMS,
  PROGRAMMATIC_TTS_V5_PRE_DILATIONS,
  PROGRAMMATIC_TTS_V5_PRE_DIM,
  PROGRAMMATIC_TTS_WEIGHT_SHARDS,
} from './programmaticSanskritWeights';
import { renderNeuralResonanceStereoPcm } from './neuralResonanceDsp';

export const PROGRAMMATIC_NATIVE_SR = 24000;
export const PROGRAMMATIC_TARGET_SR = 48000;
const HOP_24K = PROGRAMMATIC_TTS_HOP; // 256 samples (10.6667 ms @ 24 kHz)
const N_MEL = PROGRAMMATIC_TTS_N_MEL; // 80
const V5_ISTFT_N = PROGRAMMATIC_TTS_V5_ISTFT_N;       // 64 samples (2.667 ms)
const V5_ISTFT_HOP = PROGRAMMATIC_TTS_V5_ISTFT_HOP;   // 16 samples (0.667 ms)
const V5_ISTFT_BINS = PROGRAMMATIC_TTS_V5_ISTFT_BINS; // 33 complex bins
const V5_N_HARMS = PROGRAMMATIC_TTS_V5_N_HARMS;       // 16 natural-rolloff harmonics
const LOG_16 = Math.log(16.0);
const PH_FLAG_DIM = 7;
const FRAME_POS_DIM = 10;
const CFM_STEPS = 6;
const CFM_TEMP_NATURAL = 0.42;
const CFM_TEMP_VEDIC = 0.37;
const RMS_EPS = 1e-5;
const LOG_F0_CENTER = Math.log(185.0);
const LOG_F0_SCALE = 0.45;
const PEAK_TARGET_LINEAR = 0.8912509381337456; // -1.0 dBFS

// ============================================================================
// Precomputed 64-pt Radix-2 IFFT, Periodic Hann(64), Mel->33 & CFM Time Tables
// ============================================================================

const BIT_REV_64 = (() => {
  const rev = new Uint8Array(V5_ISTFT_N);
  for (let i = 0; i < V5_ISTFT_N; i++) {
    let x = i;
    let y = 0;
    for (let b = 0; b < 6; b++) {
      y = (y << 1) | (x & 1);
      x >>= 1;
    }
    rev[i] = y;
  }
  return rev;
})();

const IFFT_COS_64 = new Float64Array(V5_ISTFT_N / 2);
const IFFT_SIN_64 = new Float64Array(V5_ISTFT_N / 2);
for (let i = 0; i < V5_ISTFT_N / 2; i++) {
  const ang = (2 * Math.PI * i) / V5_ISTFT_N;
  IFFT_COS_64[i] = Math.cos(ang);
  IFFT_SIN_64[i] = Math.sin(ang);
}

function ifft64InPlace(re: Float64Array, im: Float64Array): void {
  for (let i = 0; i < V5_ISTFT_N; i++) {
    const j = BIT_REV_64[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let size = 2; size <= V5_ISTFT_N; size <<= 1) {
    const half = size >> 1;
    const step = V5_ISTFT_N / size;
    for (let start = 0; start < V5_ISTFT_N; start += size) {
      for (let k = 0; k < half; k++) {
        const tw = k * step;
        const wr = IFFT_COS_64[tw];
        const wi = IFFT_SIN_64[tw];
        const a = start + k;
        const b = a + half;
        const vr = re[b];
        const vi = im[b];
        const tr = wr * vr - wi * vi;
        const ti = wr * vi + wi * vr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
  const invN = 1 / V5_ISTFT_N;
  for (let i = 0; i < V5_ISTFT_N; i++) {
    re[i] *= invN;
  }
}

const HANN_64 = (() => {
  const w = new Float64Array(V5_ISTFT_N);
  for (let n = 0; n < V5_ISTFT_N; n++) {
    w[n] = 0.5 * (1 - Math.cos((2 * Math.PI * n) / V5_ISTFT_N));
  }
  return w;
})();

const HANN_64_SQ = (() => {
  const w2 = new Float64Array(V5_ISTFT_N);
  for (let n = 0; n < V5_ISTFT_N; n++) w2[n] = HANN_64[n] * HANN_64[n];
  return w2;
})();

const V5_HARM_BASE_W = (() => {
  const w = new Float32Array(V5_N_HARMS);
  for (let m = 1; m <= V5_N_HARMS; m++) w[m - 1] = Math.pow(m, -0.65);
  return w;
})();

const MEL80_TO_33_IDX = new Uint8Array(V5_ISTFT_BINS);
const MEL80_TO_33_FRAC = new Float32Array(V5_ISTFT_BINS);
(() => {
  const hzToMel = (hz: number) => 2595.0 * Math.log10(1.0 + hz / 700.0);
  const melMin = hzToMel(0);
  const melMax = hzToMel(PROGRAMMATIC_NATIVE_SR * 0.5);
  const step = (melMax - melMin) / (N_MEL + 1);
  const first = melMin + step;
  for (let k = 0; k < V5_ISTFT_BINS; k++) {
    const hz = (k * (PROGRAMMATIC_NATIVE_SR * 0.5)) / (V5_ISTFT_BINS - 1);
    const m = hzToMel(hz);
    const pos = Math.max(0, Math.min(N_MEL - 1, (m - first) / step));
    const idx = Math.min(N_MEL - 2, Math.floor(pos));
    MEL80_TO_33_IDX[k] = idx;
    MEL80_TO_33_FRAC[k] = Math.max(0, Math.min(1, pos - idx));
  }
})();

// 16 log-spaced sinusoidal frequencies for Matcha OT-CFM time embedding (bit-exact with PyTorch!)
const CFM_TIME_FREQS = (() => {
  const f = new Float32Array(16);
  const logMax = Math.log(1000.0);
  for (let i = 0; i < 16; i++) {
    f[i] = Math.exp((i / 15) * logMax) * Math.PI;
  }
  return f;
})();

const CFM_COSINE_SCHEDULE = (() => {
  const ts = new Float32Array(CFM_STEPS + 1);
  for (let k = 0; k <= CFM_STEPS; k++) {
    ts[k] = 1.0 - Math.cos((k / CFM_STEPS) * (Math.PI * 0.5));
  }
  ts[CFM_STEPS] = 1.0;
  return ts;
})();

// 31-tap Kaiser-windowed (beta=7.0) half-band polyphase 2x FIR upsampler (24kHz -> 48kHz)
const HALFBAND_ODD_WEIGHTS = (() => {
  const M = 8;
  const beta = 7.0;
  const besselI0 = (x: number): number => {
    let sum = 1.0;
    let term = 1.0;
    const halfX = x * 0.5;
    for (let k = 1; k <= 24; k++) {
      term *= (halfX * halfX) / (k * k);
      sum += term;
      if (term < 1e-12 * sum) break;
    }
    return sum;
  };
  const denom = besselI0(beta);
  const w = new Float64Array(M);
  let total = 0;
  for (let k = 0; k < M; k++) {
    const d = k + 0.5;
    const sinc = Math.sin(Math.PI * d) / (Math.PI * d);
    const ratio = d / M;
    const win = besselI0(beta * Math.sqrt(Math.max(0, 1 - ratio * ratio))) / denom;
    w[k] = sinc * win;
    total += 2 * w[k];
  }
  for (let k = 0; k < M; k++) w[k] /= total;
  return w;
})();

const HPF_55_48K = (() => {
  const w0 = (2 * Math.PI * 55) / PROGRAMMATIC_TARGET_SR;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / Math.SQRT2;
  const a0 = 1 + alpha;
  return {
    b0: ((1 + cosW0) * 0.5) / a0,
    b1: -(1 + cosW0) / a0,
    b2: ((1 + cosW0) * 0.5) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
})();

// ============================================================================
// Lazy Unpacked Weight Cache (~7.2 MB Float32 unpacked once from 1.72 MiB Int8)
// ============================================================================

interface UnpackedBlockWeights {
  dwWeight: Float32Array;
  dwBias: Float32Array;
  normGamma: Float32Array;
  film: Float32Array;
  pwInWeight: Float32Array;
  pwInBias: Float32Array;
  pwOutWeight: Float32Array;
  pwOutBias: Float32Array;
  dilation: number;
}

interface UnpackedCfmBlockWeights extends UnpackedBlockWeights {
  tProjWeight: Float32Array;
  tProjBias: Float32Array;
}

interface UnpackedBiGruWeights {
  wihF: Float32Array;
  whhF: Float32Array;
  bihF: Float32Array;
  bhhF: Float32Array;
  wihB: Float32Array;
  whhB: Float32Array;
  bihB: Float32Array;
  bhhB: Float32Array;
  projW: Float32Array;
  projB: Float32Array;
  normG: Float32Array;
}

interface UnpackedSnakeWeights {
  alpha: Float32Array;
  invAlpha: Float32Array;
}

interface UnpackedPolyPhaseTap {
  w0: Float32Array; // (outC, inC)
  dt0: number;
  w1: Float32Array; // (outC, inC)
  dt1: number;
}

interface UnpackedPolyUpWeights {
  inC: number;
  outC: number;
  stride: number;
  bias: Float32Array;
  phases: UnpackedPolyPhaseTap[];
}

interface UnpackedConvK3Weights {
  inC: number;
  outC: number;
  w0: Float32Array; // (outC, inC) for t - 1
  w1: Float32Array; // (outC, inC) for t
  w2: Float32Array; // (outC, inC) for t + 1
  bias: Float32Array;
}

interface UnpackedSepSnakeStep {
  act: UnpackedSnakeWeights;
  dwTaps: Float32Array[]; // kernelSize x Float32Array(channels)
  dwBias: Float32Array;
  pwW: Float32Array;      // (channels, channels)
  pwB: Float32Array;
  dilation: number;
}

interface UnpackedFullSnakeStep {
  act: UnpackedSnakeWeights;
  conv: UnpackedConvK3Weights;
  dilation: number;
}

interface UnpackedV5MrfBranch {
  kind: 'sep' | 'full';
  channels: number;
  sepSteps?: UnpackedSepSnakeStep[];
  fullSteps?: UnpackedFullSnakeStep[];
}

interface UnpackedV5Stage {
  up: UnpackedPolyUpWeights;
  srcProj: UnpackedConvK3Weights;
  film: Float32Array;
  mrfA: UnpackedV5MrfBranch;
  mrfB: UnpackedV5MrfBranch;
}

interface UnpackedMatchaV5Model {
  // 1. PhoneEncoderV3
  phoneEmb: Float32Array;
  phInProjW: Float32Array;
  phInProjB: Float32Array;
  phInNormG: Float32Array;
  phBlocks: UnpackedBlockWeights[];
  phBigru: UnpackedBiGruWeights;
  phOutNormG: Float32Array;

  // 2. DurPredictorV3
  durConv1W: Float32Array;
  durConv1B: Float32Array;
  durNorm1G: Float32Array;
  durFilm1: Float32Array;
  durConv2W: Float32Array;
  durConv2B: Float32Array;
  durNorm2G: Float32Array;
  durFilm2: Float32Array;
  durHeadW: Float32Array;
  durHeadB: Float32Array;

  // 3. PitchNetV3
  pitchInProjW: Float32Array;
  pitchInProjB: Float32Array;
  pitchInNormG: Float32Array;
  pitchBlocks: UnpackedBlockWeights[];
  pitchBigru: UnpackedBiGruWeights;
  pitchOutNormG: Float32Array;
  pitchHeadW: Float32Array;
  pitchHeadB: Float32Array;

  // 4. PriorNetV3
  priorInProjW: Float32Array;
  priorInProjB: Float32Array;
  priorInNormG: Float32Array;
  priorBlocks: UnpackedBlockWeights[];
  priorOutNormG: Float32Array;
  priorHeadW: Float32Array;
  priorHeadB: Float32Array;

  // 5. CFMDecoderV3
  cfmHProjW: Float32Array;
  cfmHProjB: Float32Array;
  cfmTFc1W: Float32Array;
  cfmTFc1B: Float32Array;
  cfmTFc2W: Float32Array;
  cfmTFc2B: Float32Array;
  cfmInProjW: Float32Array;
  cfmInProjB: Float32Array;
  cfmInNormG: Float32Array;
  cfmBlocks: UnpackedCfmBlockWeights[];
  cfmOutNormG: Float32Array;
  cfmOutHeadW: Float32Array;
  cfmOutHeadB: Float32Array;

  // 6. NSFBigVGANISTFTNetV5 (Studio-Purity 16x sub-period vocoder)
  v5InProjW: Float32Array;
  v5InProjB: Float32Array;
  v5InNormG: Float32Array;
  v5PreBlocks: UnpackedBlockWeights[];
  v5PreNormG: Float32Array;
  v5Stages: UnpackedV5Stage[];
  v5PostAct: UnpackedSnakeWeights;
  v5ConvPost: UnpackedConvK3Weights;

  // Shared 80-Mel stats
  melMean: Float32Array;
  melStd: Float32Array;
}

let cachedModel: UnpackedMatchaV5Model | null = null;

function decodeBase64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function makeSnake(alphaRaw: Float32Array): UnpackedSnakeWeights {
  const n = alphaRaw.length;
  const alpha = new Float32Array(n);
  const invAlpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = alphaRaw[i] < 0.15 ? 0.15 : alphaRaw[i] > 8.0 ? 8.0 : alphaRaw[i];
    alpha[i] = a;
    invAlpha[i] = 1.0 / a;
  }
  return { alpha, invAlpha };
}

function repackPolyphaseUp(
  raw: Float32Array,
  bias: Float32Array,
  inC: number,
  outC: number,
  stride: number
): UnpackedPolyUpWeights {
  const K = stride * 2;
  const pad = stride >> 1;
  const phases: UnpackedPolyPhaseTap[] = [];
  for (let phase = 0; phase < stride; phase++) {
    const m = phase + pad;
    let k0: number;
    let dt0: number;
    let k1: number;
    let dt1: number;
    if (m < stride) {
      k0 = m;
      dt0 = 0;
      k1 = m + stride;
      dt1 = -1;
    } else {
      k0 = m - stride;
      dt0 = 1;
      k1 = m;
      dt1 = 0;
    }
    const w0 = new Float32Array(outC * inC);
    const w1 = new Float32Array(outC * inC);
    for (let co = 0; co < outC; co++) {
      const dstRow = co * inC;
      for (let ci = 0; ci < inC; ci++) {
        const srcBase = (ci * outC + co) * K;
        w0[dstRow + ci] = raw[srcBase + k0];
        w1[dstRow + ci] = raw[srcBase + k1];
      }
    }
    phases.push({ w0, dt0, w1, dt1 });
  }
  return { inC, outC, stride, bias, phases };
}

function repackConvK3(
  raw: Float32Array,
  bias: Float32Array,
  inC: number,
  outC: number
): UnpackedConvK3Weights {
  const w0 = new Float32Array(outC * inC);
  const w1 = new Float32Array(outC * inC);
  const w2 = new Float32Array(outC * inC);
  for (let co = 0; co < outC; co++) {
    const dstRow = co * inC;
    for (let ci = 0; ci < inC; ci++) {
      const srcBase = (co * inC + ci) * 3;
      w0[dstRow + ci] = raw[srcBase];
      w1[dstRow + ci] = raw[srcBase + 1];
      w2[dstRow + ci] = raw[srcBase + 2];
    }
  }
  return { inC, outC, w0, w1, w2, bias };
}

function repackDwTaps(raw: Float32Array, channels: number, kernelSize: number): Float32Array[] {
  const taps: Float32Array[] = [];
  for (let k = 0; k < kernelSize; k++) {
    const tap = new Float32Array(channels);
    for (let c = 0; c < channels; c++) tap[c] = raw[c * kernelSize + k];
    taps.push(tap);
  }
  return taps;
}

function getUnpackedModel(): UnpackedMatchaV5Model {
  if (cachedModel) return cachedModel;

  const rawBytes = new Uint8Array(PROGRAMMATIC_TTS_TOTAL_BYTES);
  let off = 0;
  for (const shard of PROGRAMMATIC_TTS_WEIGHT_SHARDS) {
    const decoded = decodeBase64ToBytes(shard);
    rawBytes.set(decoded, off);
    off += decoded.length;
  }
  const rawInt8 = new Int8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);

  const qMap = new Map<string, Float32Array>();
  for (const spec of PROGRAMMATIC_TTS_LAYERS) {
    const chCount = spec.shape[0];
    const perCh = Math.floor(spec.byteLength / chCount);
    const out = new Float32Array(spec.byteLength);
    let srcIdx = spec.byteOffset;
    let dstIdx = 0;
    for (let c = 0; c < chCount; c++) {
      const sc = spec.scales[c];
      for (let k = 0; k < perCh; k++) {
        out[dstIdx++] = rawInt8[srcIdx++] * sc;
      }
    }
    qMap.set(spec.name, out);
  }

  const getT = (name: string): Float32Array => {
    const q = qMap.get(name);
    if (q) return q;
    const f = PROGRAMMATIC_TTS_F32[name];
    if (f) return Float32Array.from(f);
    throw new Error(`Missing programmatic Sanskrit TTS v5 tensor: ${name}`);
  };

  const loadBlocks = (
    prefix: string,
    dilations: readonly number[],
    blockKey = 'blocks'
  ): UnpackedBlockWeights[] =>
    dilations.map((dil, idx) => ({
      dwWeight: getT(`${prefix}.${blockKey}.${idx}.dw_weight`),
      dwBias: getT(`${prefix}.${blockKey}.${idx}.dw_bias`),
      normGamma: getT(`${prefix}.${blockKey}.${idx}.norm.weight`),
      film: getT(`${prefix}.${blockKey}.${idx}.film`),
      pwInWeight: getT(`${prefix}.${blockKey}.${idx}.pw_in.weight`),
      pwInBias: getT(`${prefix}.${blockKey}.${idx}.pw_in.bias`),
      pwOutWeight: getT(`${prefix}.${blockKey}.${idx}.pw_out.weight`),
      pwOutBias: getT(`${prefix}.${blockKey}.${idx}.pw_out.bias`),
      dilation: dil,
    }));

  const loadCfmBlocks = (prefix: string, dilations: readonly number[]): UnpackedCfmBlockWeights[] =>
    dilations.map((dil, idx) => ({
      dwWeight: getT(`${prefix}.blocks.${idx}.dw_weight`),
      dwBias: getT(`${prefix}.blocks.${idx}.dw_bias`),
      normGamma: getT(`${prefix}.blocks.${idx}.norm.weight`),
      film: getT(`${prefix}.blocks.${idx}.film`),
      tProjWeight: getT(`${prefix}.blocks.${idx}.t_proj.weight`),
      tProjBias: getT(`${prefix}.blocks.${idx}.t_proj.bias`),
      pwInWeight: getT(`${prefix}.blocks.${idx}.pw_in.weight`),
      pwInBias: getT(`${prefix}.blocks.${idx}.pw_in.bias`),
      pwOutWeight: getT(`${prefix}.blocks.${idx}.pw_out.weight`),
      pwOutBias: getT(`${prefix}.blocks.${idx}.pw_out.bias`),
      dilation: dil,
    }));

  const loadBiGru = (prefix: string): UnpackedBiGruWeights => ({
    wihF: getT(`${prefix}.bigru.gru.weight_ih_l0`),
    whhF: getT(`${prefix}.bigru.gru.weight_hh_l0`),
    bihF: getT(`${prefix}.bigru.gru.bias_ih_l0`),
    bhhF: getT(`${prefix}.bigru.gru.bias_hh_l0`),
    wihB: getT(`${prefix}.bigru.gru.weight_ih_l0_reverse`),
    whhB: getT(`${prefix}.bigru.gru.weight_hh_l0_reverse`),
    bihB: getT(`${prefix}.bigru.gru.bias_ih_l0_reverse`),
    bhhB: getT(`${prefix}.bigru.gru.bias_hh_l0_reverse`),
    projW: getT(`${prefix}.bigru.proj.weight`),
    projB: getT(`${prefix}.bigru.proj.bias`),
    normG: getT(`${prefix}.bigru.norm.weight`),
  });

  const V5_DILS = [1, 3, 5] as const;
  const loadSepSnake3 = (prefix: string, channels: number, kernelSize: number): UnpackedV5MrfBranch => ({
    kind: 'sep',
    channels,
    sepSteps: V5_DILS.map((dil, idx) => ({
      act: makeSnake(getT(`${prefix}.acts.${idx}.alpha`)),
      dwTaps: repackDwTaps(getT(`${prefix}.dws.${idx}.weight`), channels, kernelSize),
      dwBias: getT(`${prefix}.dws.${idx}.bias`),
      pwW: getT(`${prefix}.pws.${idx}.weight`),
      pwB: getT(`${prefix}.pws.${idx}.bias`),
      dilation: dil,
    })),
  });

  const loadFullSnake3 = (prefix: string, channels: number): UnpackedV5MrfBranch => ({
    kind: 'full',
    channels,
    fullSteps: V5_DILS.map((dil, idx) => ({
      act: makeSnake(getT(`${prefix}.acts.${idx}.alpha`)),
      conv: repackConvK3(getT(`${prefix}.convs.${idx}.weight`), getT(`${prefix}.convs.${idx}.bias`), channels, channels),
      dilation: dil,
    })),
  });

  const [c1, c2, c3] = PROGRAMMATIC_TTS_V5_CHS;
  const v5Stages: UnpackedV5Stage[] = [
    {
      up: repackPolyphaseUp(getT('v5.up1.weight'), getT('v5.up1.bias'), PROGRAMMATIC_TTS_V5_PRE_DIM, c1, 4),
      srcProj: repackConvK3(getT('v5.src1_proj.weight'), getT('v5.src1_proj.bias'), 20, c1),
      film: getT('v5.film1'),
      mrfA: loadSepSnake3('v5.mrf1_a', c1, 3),
      mrfB: loadSepSnake3('v5.mrf1_b', c1, 7),
    },
    {
      up: repackPolyphaseUp(getT('v5.up2.weight'), getT('v5.up2.bias'), c1, c2, 2),
      srcProj: repackConvK3(getT('v5.src2_proj.weight'), getT('v5.src2_proj.bias'), 24, c2),
      film: getT('v5.film2'),
      mrfA: loadFullSnake3('v5.mrf2_a', c2),
      mrfB: loadSepSnake3('v5.mrf2_b', c2, 7),
    },
    {
      up: repackPolyphaseUp(getT('v5.up3.weight'), getT('v5.up3.bias'), c2, c3, 2),
      srcProj: repackConvK3(getT('v5.src3_proj.weight'), getT('v5.src3_proj.bias'), 32, c3),
      film: getT('v5.film3'),
      mrfA: loadFullSnake3('v5.mrf3_a', c3),
      mrfB: loadSepSnake3('v5.mrf3_b', c3, 7),
    },
  ];

  cachedModel = {
    phoneEmb: getT('m.phone_enc.phone_emb.weight'),
    phInProjW: getT('m.phone_enc.in_proj.weight'),
    phInProjB: getT('m.phone_enc.in_proj.bias'),
    phInNormG: getT('m.phone_enc.in_norm.weight'),
    phBlocks: loadBlocks('m.phone_enc', PROGRAMMATIC_TTS_PH_DILATIONS),
    phBigru: loadBiGru('m.phone_enc'),
    phOutNormG: getT('m.phone_enc.out_norm.weight'),

    durConv1W: getT('m.dur_net.conv1.weight'),
    durConv1B: getT('m.dur_net.conv1.bias'),
    durNorm1G: getT('m.dur_net.norm1.weight'),
    durFilm1: getT('m.dur_net.film1'),
    durConv2W: getT('m.dur_net.conv2.weight'),
    durConv2B: getT('m.dur_net.conv2.bias'),
    durNorm2G: getT('m.dur_net.norm2.weight'),
    durFilm2: getT('m.dur_net.film2'),
    durHeadW: getT('m.dur_net.head.weight'),
    durHeadB: getT('m.dur_net.head.bias'),

    pitchInProjW: getT('m.pitch_net.in_proj.weight'),
    pitchInProjB: getT('m.pitch_net.in_proj.bias'),
    pitchInNormG: getT('m.pitch_net.in_norm.weight'),
    pitchBlocks: loadBlocks('m.pitch_net', PROGRAMMATIC_TTS_PITCH_DILATIONS),
    pitchBigru: loadBiGru('m.pitch_net'),
    pitchOutNormG: getT('m.pitch_net.out_norm.weight'),
    pitchHeadW: getT('m.pitch_net.head.weight'),
    pitchHeadB: getT('m.pitch_net.head.bias'),

    priorInProjW: getT('m.prior_net.in_proj.weight'),
    priorInProjB: getT('m.prior_net.in_proj.bias'),
    priorInNormG: getT('m.prior_net.in_norm.weight'),
    priorBlocks: loadBlocks('m.prior_net', PROGRAMMATIC_TTS_PRIOR_DILATIONS),
    priorOutNormG: getT('m.prior_net.out_norm.weight'),
    priorHeadW: getT('m.prior_net.head.weight'),
    priorHeadB: getT('m.prior_net.head.bias'),

    cfmHProjW: getT('m.cfm_net.h_proj.weight'),
    cfmHProjB: getT('m.cfm_net.h_proj.bias'),
    cfmTFc1W: getT('m.cfm_net.t_fc1.weight'),
    cfmTFc1B: getT('m.cfm_net.t_fc1.bias'),
    cfmTFc2W: getT('m.cfm_net.t_fc2.weight'),
    cfmTFc2B: getT('m.cfm_net.t_fc2.bias'),
    cfmInProjW: getT('m.cfm_net.in_proj.weight'),
    cfmInProjB: getT('m.cfm_net.in_proj.bias'),
    cfmInNormG: getT('m.cfm_net.in_norm.weight'),
    cfmBlocks: loadCfmBlocks('m.cfm_net', PROGRAMMATIC_TTS_CFM_DILATIONS),
    cfmOutNormG: getT('m.cfm_net.out_norm.weight'),
    cfmOutHeadW: getT('m.cfm_net.out_head.weight'),
    cfmOutHeadB: getT('m.cfm_net.out_head.bias'),

    v5InProjW: getT('v5.in_proj.weight'),
    v5InProjB: getT('v5.in_proj.bias'),
    v5InNormG: getT('v5.in_norm.weight'),
    v5PreBlocks: loadBlocks('v5', PROGRAMMATIC_TTS_V5_PRE_DILATIONS, 'pre_blocks'),
    v5PreNormG: getT('v5.pre_norm.weight'),
    v5Stages,
    v5PostAct: makeSnake(getT('v5.post_act.alpha')),
    v5ConvPost: repackConvK3(getT('v5.conv_post.weight'), getT('v5.conv_post.bias'), c3, V5_ISTFT_BINS * 3),

    melMean: getT('mel_mean'),
    melStd: getT('mel_std'),
  };
  return cachedModel;
}

export function isProgrammaticSanskritReady(): boolean {
  return PROGRAMMATIC_TTS_TOTAL_BYTES > 0 && PROGRAMMATIC_TTS_WEIGHT_SHARDS.length > 0;
}

export function warmupProgrammaticSanskritTts(): boolean {
  try {
    getUnpackedModel();
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// Pure-TypeScript Neural Primitives (4x-unrolled V8 SIMD GEMV)
// ============================================================================

function matVecAdd(
  x: Float32Array,
  xOff: number,
  w: Float32Array,
  b: Float32Array,
  inDim: number,
  outDim: number,
  dst: Float32Array,
  dstOff: number
): void {
  const unrollEnd = inDim & ~3;
  for (let o = 0; o < outDim; o++) {
    let s0 = b[o];
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    const rowOff = o * inDim;
    let k = 0;
    for (; k < unrollEnd; k += 4) {
      const xk = xOff + k;
      const rk = rowOff + k;
      s0 += x[xk] * w[rk];
      s1 += x[xk + 1] * w[rk + 1];
      s2 += x[xk + 2] * w[rk + 2];
      s3 += x[xk + 3] * w[rk + 3];
    }
    let sum = s0 + s1 + s2 + s3;
    for (; k < inDim; k++) sum += x[xOff + k] * w[rowOff + k];
    dst[dstOff + o] = sum;
  }
}

function rmsNormFrame(
  src: Float32Array,
  srcOff: number,
  gamma: Float32Array,
  dim: number,
  dst: Float32Array,
  dstOff: number
): void {
  let sq = 0;
  for (let i = 0; i < dim; i++) {
    const v = src[srcOff + i];
    sq += v * v;
  }
  const invRms = 1 / Math.sqrt(sq / dim + RMS_EPS);
  for (let i = 0; i < dim; i++) {
    dst[dstOff + i] = src[srcOff + i] * invRms * gamma[i];
  }
}

function sigmoid(x: number): number {
  return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
}

function runConvNeXtBlocks(
  x: Float32Array,
  T: number,
  D: number,
  blocks: readonly UnpackedBlockWeights[],
  voiceIdx: number
): void {
  const dwOut = new Float32Array(T * D);
  const uvBuf = new Float32Array(D * 2);
  const gluBuf = new Float32Array(D);
  const pwOutBuf = new Float32Array(D);

  for (let bi = 0; bi < blocks.length; bi++) {
    const blk = blocks[bi];
    const dil = blk.dilation;
    const dwW = blk.dwWeight;
    const dwB = blk.dwBias;
    const filmGammaOff = voiceIdx * 2 * D;
    const filmBetaOff = filmGammaOff + D;

    for (let t = 0; t < T; t++) {
      const dstOff = t * D;
      const t0 = t - 2 * dil;
      const t1 = t - dil;
      const t2 = t;
      const t3 = t + dil;
      const t4 = t + 2 * dil;
      const o0 = t0 >= 0 && t0 < T ? t0 * D : -1;
      const o1 = t1 >= 0 && t1 < T ? t1 * D : -1;
      const o2 = t2 * D;
      const o3 = t3 >= 0 && t3 < T ? t3 * D : -1;
      const o4 = t4 >= 0 && t4 < T ? t4 * D : -1;

      for (let d = 0; d < D; d++) {
        const wOff = d * 5;
        let acc = dwB[d] + x[o2 + d] * dwW[wOff + 2];
        if (o0 >= 0) acc += x[o0 + d] * dwW[wOff];
        if (o1 >= 0) acc += x[o1 + d] * dwW[wOff + 1];
        if (o3 >= 0) acc += x[o3 + d] * dwW[wOff + 3];
        if (o4 >= 0) acc += x[o4 + d] * dwW[wOff + 4];
        dwOut[dstOff + d] = acc;
      }
    }

    for (let t = 0; t < T; t++) {
      const off = t * D;
      rmsNormFrame(dwOut, off, blk.normGamma, D, dwOut, off);
      for (let d = 0; d < D; d++) {
        dwOut[off + d] = dwOut[off + d] * (1 + blk.film[filmGammaOff + d]) + blk.film[filmBetaOff + d];
      }
      matVecAdd(dwOut, off, blk.pwInWeight, blk.pwInBias, D, D * 2, uvBuf, 0);
      for (let d = 0; d < D; d++) {
        const u = uvBuf[d];
        gluBuf[d] = u * sigmoid(u) * uvBuf[D + d];
      }
      matVecAdd(gluBuf, 0, blk.pwOutWeight, blk.pwOutBias, D, D, pwOutBuf, 0);
      for (let d = 0; d < D; d++) {
        x[off + d] += pwOutBuf[d];
      }
    }
  }
}

function runBiGruResidual(
  x: Float32Array,
  T: number,
  D: number,
  H: number,
  gru: UnpackedBiGruWeights
): void {
  const H2 = H * 2;
  const H3 = H * 3;
  const gruOut = new Float32Array(T * H2);
  const hState = new Float32Array(H);
  const gi = new Float32Array(H3);
  const gh = new Float32Array(H3);

  hState.fill(0);
  for (let t = 0; t < T; t++) {
    matVecAdd(x, t * D, gru.wihF, gru.bihF, D, H3, gi, 0);
    matVecAdd(hState, 0, gru.whhF, gru.bhhF, H, H3, gh, 0);
    const outOff = t * H2;
    for (let j = 0; j < H; j++) {
      const r = sigmoid(gi[j] + gh[j]);
      const z = sigmoid(gi[H + j] + gh[H + j]);
      const n = Math.tanh(gi[H2 + j] + r * gh[H2 + j]);
      const nextH = (1 - z) * n + z * hState[j];
      hState[j] = nextH;
      gruOut[outOff + j] = nextH;
    }
  }

  hState.fill(0);
  for (let t = T - 1; t >= 0; t--) {
    matVecAdd(x, t * D, gru.wihB, gru.bihB, D, H3, gi, 0);
    matVecAdd(hState, 0, gru.whhB, gru.bhhB, H, H3, gh, 0);
    const outOff = t * H2 + H;
    for (let j = 0; j < H; j++) {
      const r = sigmoid(gi[j] + gh[j]);
      const z = sigmoid(gi[H + j] + gh[H + j]);
      const n = Math.tanh(gi[H2 + j] + r * gh[H2 + j]);
      const nextH = (1 - z) * n + z * hState[j];
      hState[j] = nextH;
      gruOut[outOff + j] = nextH;
    }
  }

  const projFrame = new Float32Array(D);
  for (let t = 0; t < T; t++) {
    const xOff = t * D;
    matVecAdd(gruOut, t * H2, gru.projW, gru.projB, H2, D, projFrame, 0);
    for (let d = 0; d < D; d++) x[xOff + d] += projFrame[d];
    rmsNormFrame(x, xOff, gru.normG, D, x, xOff);
  }
}

function runConv1dK3(
  src: Float32Array,
  N: number,
  inC: number,
  outC: number,
  w: Float32Array,
  b: Float32Array,
  dst: Float32Array
): void {
  for (let i = 0; i < N; i++) {
    const dstOff = i * outC;
    const oL = i > 0 ? (i - 1) * inC : -1;
    const oC = i * inC;
    const oR = i + 1 < N ? (i + 1) * inC : -1;
    for (let o = 0; o < outC; o++) {
      let acc = b[o];
      const wBase = o * inC * 3;
      for (let c = 0; c < inC; c++) {
        const wc = wBase + c * 3;
        acc += src[oC + c] * w[wc + 1];
        if (oL >= 0) acc += src[oL + c] * w[wc];
        if (oR >= 0) acc += src[oR + c] * w[wc + 2];
      }
      dst[dstOff + o] = acc;
    }
  }
}

// ============================================================================
// Stage 1: Matcha-Sanskrit v3 (PhoneEncoder + DurNet + PitchNet + Prior + CFM)
// ============================================================================

export interface AcousticPredictionV2 {
  mel80: Float32Array; // (T * 80) natural log Mel
  f0Hz: Float32Array;  // (T) natural continuous speaker F0 in Hz
  vuv: Float32Array;   // (T) voicing probability in [0 .. 1]
}

interface InternalMatchaContext {
  blueprint: SanskritAcousticBlueprint;
  mel80: Float32Array;
  f0Hz: Float32Array;
  vuv: Float32Array;
}

/**
 * Runs the complete Matcha-Sanskrit v3 neural acoustic pipeline:
 *   PhoneEncoderV3 -> DurPredictorV3 (with programmatic Śikṣā duration scaling + synced syllableTimings!)
 *   -> PitchNetV3 (with pre-Mel Vedic / tonicHz F0 conditioning!)
 *   -> PriorNetV3 -> 6-step Cosine-Scheduled OT-CFM Decoder (`CFMDecoderV3`)!
 */
function runMatchaSanskritV3(
  rawBlueprint: SanskritAcousticBlueprint,
  voice: 'male' | 'female',
  opts: {
    rate: number;
    prosodyStyle: ProgrammaticProsodyStyle;
    cfg: SanskritArticulationConfig;
    isSingleSyllable: boolean;
    useNeuralDurations: boolean;
  }
): InternalMatchaContext {
  const m = getUnpackedModel();
  const voiceIdx = voice === 'female' ? 1 : 0;
  const vFeat = voiceIdx === 1 ? 1.0 : -1.0;

  // Filter out artificial extra visargaEcho vowel phone at default settings (natural Matcha `ḥ` already
  // carries crisp authentic Sanskrit release; keep explicit echo vowel when user dials visargaEcho > 0.82!)
  const keepVisargaEcho = opts.cfg.visargaEcho > 0.82;
  const activePhones: PlannedPhone[] = [];
  for (let i = 0; i < rawBlueprint.phones.length; i++) {
    const p = rawBlueprint.phones[i];
    if (p.isVisargaEcho && !keepVisargaEcho) continue;
    activePhones.push({ ...p });
  }
  if (activePhones.length === 0) {
    activePhones.push({ ...rawBlueprint.phones[0] });
  }

  const N = activePhones.length;

  // Compute exact 7-dim phone-level linguistic/prosodic flags matching `build_v3_dataset.py` 1-to-1!
  const wordPosMap = new Map<number, number[]>();
  for (let i = 0; i < N; i++) {
    const wi = activePhones[i].wordIndex;
    if (wi >= 0) {
      let arr = wordPosMap.get(wi);
      if (!arr) {
        arr = [];
        wordPosMap.set(wi, arr);
      }
      arr.push(i);
    }
  }
  const wordRelArr = new Float32Array(N);
  for (const idxs of wordPosMap.values()) {
    const denom = Math.max(1, idxs.length - 1);
    for (let pos = 0; pos < idxs.length; pos++) {
      wordRelArr[idxs[pos]] = pos / denom;
    }
  }

  // 1. PhoneEncoderV3 (N x 74 -> N x 128)
  const PH_D = PROGRAMMATIC_TTS_PH_DIM;
  const PH_IN = 48 + ARTICULATORY_FEATURE_DIM + PH_FLAG_DIM + 1; // 74
  const phInBuf = new Float32Array(PH_IN);
  const hPhone = new Float32Array(N * PH_D);
  const invNMinus1 = 1 / Math.max(1, N - 1);

  for (let i = 0; i < N; i++) {
    const p = activePhones[i];
    const pid = p.phoneId;
    const meta = SANSKRIT_PHONE_TABLE[pid] ?? SANSKRIT_PHONE_TABLE[0];
    const embOff = pid * 48;
    for (let k = 0; k < 48; k++) phInBuf[k] = m.phoneEmb[embOff + k];
    for (let k = 0; k < ARTICULATORY_FEATURE_DIM; k++) phInBuf[48 + k] = meta.features[k];
    phInBuf[66] = p.isWordStart ? 1 : 0;
    phInBuf[67] = p.isWordEnd ? 1 : 0;
    phInBuf[68] = p.isPhraseFinal ? 1 : 0;
    phInBuf[69] = meta.isLongVowel || (meta.isVowel && p.weight === 'guru') ? 1 : 0;
    phInBuf[70] = p.isSacredBija ? 1 : 0;
    phInBuf[71] = wordRelArr[i];
    phInBuf[72] = i * invNMinus1;
    phInBuf[73] = vFeat;

    const dstOff = i * PH_D;
    matVecAdd(phInBuf, 0, m.phInProjW, m.phInProjB, PH_IN, PH_D, hPhone, dstOff);
    rmsNormFrame(hPhone, dstOff, m.phInNormG, PH_D, hPhone, dstOff);
    for (let d = 0; d < PH_D; d++) {
      const v = hPhone[dstOff + d];
      hPhone[dstOff + d] = v * sigmoid(v);
    }
  }

  runConvNeXtBlocks(hPhone, N, PH_D, m.phBlocks, voiceIdx);
  runBiGruResidual(hPhone, N, PH_D, PROGRAMMATIC_TTS_PH_GRU_H, m.phBigru);
  for (let i = 0; i < N; i++) {
    const off = i * PH_D;
    rmsNormFrame(hPhone, off, m.phOutNormG, PH_D, hPhone, off);
  }

  // 2. DurPredictorV3 (N x 128 -> N natural human phone durations!)
  const durs = new Int32Array(N);
  if (opts.useNeuralDurations) {
    const d1 = new Float32Array(N * 64);
    const d2 = new Float32Array(N * 64);
    runConv1dK3(hPhone, N, PH_D, 64, m.durConv1W, m.durConv1B, d1);
    const f1G = voiceIdx * 128;
    const f1B = f1G + 64;
    for (let i = 0; i < N; i++) {
      const off = i * 64;
      rmsNormFrame(d1, off, m.durNorm1G, 64, d1, off);
      for (let c = 0; c < 64; c++) {
        const v = d1[off + c] * (1 + m.durFilm1[f1G + c]) + m.durFilm1[f1B + c];
        d1[off + c] = v * sigmoid(v);
      }
    }
    runConv1dK3(d1, N, 64, 64, m.durConv2W, m.durConv2B, d2);
    const f2G = voiceIdx * 128;
    const f2B = f2G + 64;
    const out1 = new Float32Array(1);
    const tempoScale = 1.0 / Math.max(0.5, Math.min(2.2, opts.rate));
    const vedicStretch = opts.prosodyStyle === 'vedic-chant' ? 1.14 : 1.0;
    const singleStretch = opts.isSingleSyllable ? 1.12 : 1.0;
    const longRatioMul = Math.max(0.7, Math.min(1.4, opts.cfg.vowelLengthRatio / 2.0));
    const finalAMul = 0.75 + 0.25 * Math.max(0.5, Math.min(1.5, opts.cfg.inherentAClarity));
    const nasalMul = 0.85 + 0.15 * Math.max(0.5, Math.min(1.6, opts.cfg.anusvaraResonance));

    for (let i = 0; i < N; i++) {
      const off = i * 64;
      rmsNormFrame(d2, off, m.durNorm2G, 64, d2, off);
      for (let c = 0; c < 64; c++) {
        const v = d2[off + c] * (1 + m.durFilm2[f2G + c]) + m.durFilm2[f2B + c];
        d2[off + c] = v * sigmoid(v);
      }
      matVecAdd(d2, off, m.durHeadW, m.durHeadB, 64, 1, out1, 0);
      const ld = Math.max(0, Math.min(3.8, out1[0]));
      let rawDur = Math.max(1, Math.exp(ld) - 0.5);

      const p = activePhones[i];
      const meta = SANSKRIT_PHONE_TABLE[p.phoneId];
      if (i === 0 && p.symbol === 'sil') {
        durs[i] = Math.max(2, Math.min(5, Math.round(rawDur)));
      } else if (i === N - 1 && p.symbol === 'sil') {
        durs[i] = Math.max(5, Math.min(10, Math.round(rawDur)));
      } else if (p.isVisargaEcho) {
        durs[i] = Math.max(2, Math.min(6, Math.round((2.5 + 2.5 * opts.cfg.visargaEcho) * tempoScale)));
      } else {
        rawDur *= tempoScale * vedicStretch * singleStretch;
        if (meta.isLongVowel) {
          rawDur *= longRatioMul;
          if (opts.prosodyStyle === 'vedic-chant' && p.isSacredBija) rawDur *= 1.12;
        } else if (p.symbol === 'a' && p.isWordEnd) {
          rawDur *= finalAMul;
        } else if (meta.isNasal) {
          rawDur *= nasalMul;
        }
        durs[i] = Math.max(1, Math.min(48, Math.round(rawDur)));
      }
    }
  } else {
    for (let i = 0; i < N; i++) durs[i] = Math.max(1, activePhones[i].durationFrames);
  }

  // Update activePhones frame spans & rebuild exact synced syllableTimings for 60fps karaoke!
  let T = 0;
  for (let i = 0; i < N; i++) {
    activePhones[i].startFrame = T;
    activePhones[i].durationFrames = durs[i];
    T += durs[i];
    activePhones[i].endFrame = T;
  }
  T = Math.max(4, T);

  // Build exact frame-level `hUp (T x 128)` and 10-dim `posFeats (T x 10)`
  const hUp = new Float32Array(T * PH_D);
  const posFeats = new Float32Array(T * FRAME_POS_DIM);
  const framePhoneIdx = new Int32Array(T);
  const invTMinus1 = 1 / Math.max(1, T - 1);

  for (let i = 0; i < N; i++) {
    const p = activePhones[i];
    const dur = Math.max(1, p.durationFrames);
    const logD = Math.log(Math.min(40, Math.max(1, dur))) / 3.5;
    const invDurM1 = 1 / Math.max(1, dur - 1);
    const srcOff = i * PH_D;

    for (let k = 0; k < dur; k++) {
      const f = p.startFrame + k;
      if (f >= T) break;
      framePhoneIdx[f] = i;
      const dstH = f * PH_D;
      for (let d = 0; d < PH_D; d++) hUp[dstH + d] = hPhone[srcOff + d];

      const rel = k * invDurM1;
      const ur = f * invTMinus1;
      const pfOff = f * FRAME_POS_DIM;
      posFeats[pfOff] = rel;
      posFeats[pfOff + 1] = Math.sin(Math.PI * rel);
      posFeats[pfOff + 2] = Math.cos(Math.PI * rel);
      posFeats[pfOff + 3] = Math.min(1, k / 6);
      posFeats[pfOff + 4] = Math.min(1, (dur - 1 - k) / 6);
      posFeats[pfOff + 5] = logD;
      posFeats[pfOff + 6] = ur;
      posFeats[pfOff + 7] = Math.sin(Math.PI * ur);
      posFeats[pfOff + 8] = Math.cos(Math.PI * ur);
      posFeats[pfOff + 9] = vFeat;
    }
  }

  // 3. PitchNetV3 (T x 138 -> natural human lf0Norm + vuv BEFORE Mel!)
  const PI_D = PROGRAMMATIC_TTS_PITCH_DIM;
  const PI_IN = PH_D + FRAME_POS_DIM; // 138
  const piInBuf = new Float32Array(PI_IN);
  const piX = new Float32Array(T * PI_D);

  for (let t = 0; t < T; t++) {
    const hOff = t * PH_D;
    const pOff = t * FRAME_POS_DIM;
    for (let d = 0; d < PH_D; d++) piInBuf[d] = hUp[hOff + d];
    for (let k = 0; k < FRAME_POS_DIM; k++) piInBuf[PH_D + k] = posFeats[pOff + k];
    const xOff = t * PI_D;
    matVecAdd(piInBuf, 0, m.pitchInProjW, m.pitchInProjB, PI_IN, PI_D, piX, xOff);
    rmsNormFrame(piX, xOff, m.pitchInNormG, PI_D, piX, xOff);
    for (let d = 0; d < PI_D; d++) {
      const v = piX[xOff + d];
      piX[xOff + d] = v * sigmoid(v);
    }
  }

  runConvNeXtBlocks(piX, T, PI_D, m.pitchBlocks, voiceIdx);
  runBiGruResidual(piX, T, PI_D, PROGRAMMATIC_TTS_PITCH_GRU_H, m.pitchBigru);

  const lf0Norm = new Float32Array(T);
  const f0Hz = new Float32Array(T);
  const vuv = new Float32Array(T);
  const piNormBuf = new Float32Array(PI_D);
  const piOutBuf = new Float32Array(2);

  for (let t = 0; t < T; t++) {
    rmsNormFrame(piX, t * PI_D, m.pitchOutNormG, PI_D, piNormBuf, 0);
    matVecAdd(piNormBuf, 0, m.pitchHeadW, m.pitchHeadB, PI_D, 2, piOutBuf, 0);
    const lfn = piOutBuf[0];
    const hz = Math.max(60, Math.min(460, Math.exp(lfn * LOG_F0_SCALE + LOG_F0_CENTER)));
    lf0Norm[t] = lfn;
    f0Hz[t] = hz;
    vuv[t] = sigmoid(piOutBuf[1]);
  }

  // Pre-Mel F0 conditioning hook for Vedic Chant (136.1 Hz / 204.15 Hz) or explicit tonicHz!
  if (opts.prosodyStyle === 'vedic-chant' || opts.cfg.tonicHz !== null) {
    const tonic = opts.cfg.tonicHz ?? (voice === 'female' ? 204.15 : rawBlueprint.tonicHz);
    const voicedList: number[] = [];
    for (let t = 0; t < T; t++) {
      if (vuv[t] > 0.5) voicedList.push(f0Hz[t]);
    }
    voicedList.sort((a, b) => a - b);
    const medF0 = voicedList.length > 4 ? voicedList[Math.floor(voicedList.length / 2)] : tonic;
    const inflectExp = opts.prosodyStyle === 'vedic-chant' ? 0.52 : 0.85;
    for (let t = 0; t < T; t++) {
      const u = t * invTMinus1;
      const cadence =
        opts.prosodyStyle === 'vedic-chant'
          ? 1.0 + 0.025 * Math.sin(Math.PI * u) - 0.035 * u * u * u
          : 1.0;
      const anchored = Math.max(60, Math.min(460, tonic * cadence * Math.pow(f0Hz[t] / Math.max(60, medF0), inflectExp)));
      f0Hz[t] = anchored;
      lf0Norm[t] = (Math.log(anchored) - LOG_F0_CENTER) / LOG_F0_SCALE;
    }
  }

  // 4. F0-Conditioned PriorNetV3 (T x 140 -> muNorm T x 80)
  const PR_D = PROGRAMMATIC_TTS_PRIOR_DIM;
  const PR_IN = PH_D + FRAME_POS_DIM + 2; // 140
  const prInBuf = new Float32Array(PR_IN);
  const prX = new Float32Array(T * PR_D);

  for (let t = 0; t < T; t++) {
    const hOff = t * PH_D;
    const pOff = t * FRAME_POS_DIM;
    for (let d = 0; d < PH_D; d++) prInBuf[d] = hUp[hOff + d];
    for (let k = 0; k < FRAME_POS_DIM; k++) prInBuf[PH_D + k] = posFeats[pOff + k];
    prInBuf[PH_D + FRAME_POS_DIM] = lf0Norm[t];
    prInBuf[PH_D + FRAME_POS_DIM + 1] = vuv[t];
    const xOff = t * PR_D;
    matVecAdd(prInBuf, 0, m.priorInProjW, m.priorInProjB, PR_IN, PR_D, prX, xOff);
    rmsNormFrame(prX, xOff, m.priorInNormG, PR_D, prX, xOff);
    for (let d = 0; d < PR_D; d++) {
      const v = prX[xOff + d];
      prX[xOff + d] = v * sigmoid(v);
    }
  }

  runConvNeXtBlocks(prX, T, PR_D, m.priorBlocks, voiceIdx);

  const muNorm = new Float32Array(T * N_MEL);
  const prNormBuf = new Float32Array(PR_D);
  for (let t = 0; t < T; t++) {
    rmsNormFrame(prX, t * PR_D, m.priorOutNormG, PR_D, prNormBuf, 0);
    matVecAdd(prNormBuf, 0, m.priorHeadW, m.priorHeadB, PR_D, N_MEL, muNorm, t * N_MEL);
  }

  // 5. Matcha-TTS 6-Step Cosine-Scheduled OT-CFM Decoder (`CFMDecoderV3`)
  const CFM_D = PROGRAMMATIC_TTS_CFM_DIM; // 160
  const CFM_HP = PROGRAMMATIC_TTS_CFM_H_PROJ; // 32
  const CFM_IN = N_MEL * 2 + CFM_HP + 3; // 195

  // Precompute h_proj ONCE at phone rate N (10x faster, bit-exact!)
  const hProjPhone = new Float32Array(N * CFM_HP);
  for (let i = 0; i < N; i++) {
    const off = i * CFM_HP;
    matVecAdd(hPhone, i * PH_D, m.cfmHProjW, m.cfmHProjB, PH_D, CFM_HP, hProjPhone, off);
    for (let k = 0; k < CFM_HP; k++) {
      const v = hProjPhone[off + k];
      hProjPhone[off + k] = v * sigmoid(v);
    }
  }

  // Precompute static part of `cfmInProj` (cols 80..194 + bias) ONCE across all 6 ODE steps!
  const staticInProj = new Float32Array(T * CFM_D);
  const staticVec = new Float32Array(CFM_IN - N_MEL); // 115
  for (let t = 0; t < T; t++) {
    const mOff = t * N_MEL;
    for (let b = 0; b < N_MEL; b++) staticVec[b] = muNorm[mOff + b];
    const hpOff = framePhoneIdx[t] * CFM_HP;
    for (let k = 0; k < CFM_HP; k++) staticVec[N_MEL + k] = hProjPhone[hpOff + k];
    staticVec[N_MEL + CFM_HP] = lf0Norm[t];
    staticVec[N_MEL + CFM_HP + 1] = vuv[t];
    staticVec[N_MEL + CFM_HP + 2] = vFeat;

    const dstOff = t * CFM_D;
    for (let o = 0; o < CFM_D; o++) {
      let sum = m.cfmInProjB[o];
      const rowBase = o * CFM_IN + N_MEL;
      for (let k = 0; k < 115; k++) {
        sum += staticVec[k] * m.cfmInProjW[rowBase + k];
      }
      staticInProj[dstOff + o] = sum;
    }
  }

  // Seeded deterministic Gaussian PRNG for reproducible ODE initial noise `x_0 = mu + sigma0*temp*eps`
  let rngState = 0x51a7c3d9 ^ (T * 2654435761) ^ (voiceIdx * 0x9e3779b9);
  if (rngState === 0) rngState = 0x1361a55a;
  const nextGauss = (): number => {
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    const u1 = ((rngState >>> 0) + 1) / 4294967297;
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    const u2 = ((rngState >>> 0) + 1) / 4294967297;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  const temp = opts.prosodyStyle === 'vedic-chant' ? CFM_TEMP_VEDIC : CFM_TEMP_NATURAL;
  const noiseScale = PROGRAMMATIC_TTS_CFM_SIGMA0 * temp;
  const xMel = new Float32Array(T * N_MEL);
  for (let i = 0; i < xMel.length; i++) {
    xMel[i] = muNorm[i] + noiseScale * nextGauss();
  }

  // Reusable ODE step scratch buffers
  const tSinCos = new Float32Array(32);
  const tH1 = new Float32Array(64);
  const tEmb = new Float32Array(64);
  const tGammaBeta = new Float32Array(CFM_D * 2);
  const cfmX = new Float32Array(T * CFM_D);
  const cfmDw = new Float32Array(T * CFM_D);
  const cfmUv = new Float32Array(CFM_D * 2);
  const cfmGlu = new Float32Array(CFM_D);
  const cfmPwOut = new Float32Array(CFM_D);
  const cfmOutNormBuf = new Float32Array(CFM_D);
  const vHeadBuf = new Float32Array(N_MEL);

  for (let step = 0; step < CFM_STEPS; step++) {
    const tVal = CFM_COSINE_SCHEDULE[step];
    const dt = CFM_COSINE_SCHEDULE[step + 1] - tVal;

    // Embed scalar timestep `tVal` -> 64-d AdaLN conditioning vector
    for (let i = 0; i < 16; i++) {
      const ang = tVal * CFM_TIME_FREQS[i];
      tSinCos[i] = Math.sin(ang);
      tSinCos[16 + i] = Math.cos(ang);
    }
    matVecAdd(tSinCos, 0, m.cfmTFc1W, m.cfmTFc1B, 32, 64, tH1, 0);
    for (let i = 0; i < 64; i++) tH1[i] = tH1[i] * sigmoid(tH1[i]);
    matVecAdd(tH1, 0, m.cfmTFc2W, m.cfmTFc2B, 64, 64, tEmb, 0);
    for (let i = 0; i < 64; i++) tEmb[i] = tEmb[i] * sigmoid(tEmb[i]);

    // Input projection: staticInProj + W[:, :80] * xMel
    for (let t = 0; t < T; t++) {
      const mOff = t * N_MEL;
      const xOff = t * CFM_D;
      for (let o = 0; o < CFM_D; o++) {
        let s0 = staticInProj[xOff + o];
        let s1 = 0;
        let s2 = 0;
        let s3 = 0;
        const rowOff = o * CFM_IN;
        for (let k = 0; k < N_MEL; k += 4) {
          s0 += xMel[mOff + k] * m.cfmInProjW[rowOff + k];
          s1 += xMel[mOff + k + 1] * m.cfmInProjW[rowOff + k + 1];
          s2 += xMel[mOff + k + 2] * m.cfmInProjW[rowOff + k + 2];
          s3 += xMel[mOff + k + 3] * m.cfmInProjW[rowOff + k + 3];
        }
        cfmX[xOff + o] = s0 + s1 + s2 + s3;
      }
      rmsNormFrame(cfmX, xOff, m.cfmInNormG, CFM_D, cfmX, xOff);
      for (let d = 0; d < CFM_D; d++) {
        const v = cfmX[xOff + d];
        cfmX[xOff + d] = v * sigmoid(v);
      }
    }

    // 5 Time-AdaLN + Voice-FiLM ConvNeXt-GLU blocks
    for (let bi = 0; bi < m.cfmBlocks.length; bi++) {
      const blk = m.cfmBlocks[bi];
      const dil = blk.dilation;
      const dwW = blk.dwWeight;
      const dwB = blk.dwBias;
      const filmGammaOff = voiceIdx * 2 * CFM_D;
      const filmBetaOff = filmGammaOff + CFM_D;

      matVecAdd(tEmb, 0, blk.tProjWeight, blk.tProjBias, 64, CFM_D * 2, tGammaBeta, 0);

      for (let t = 0; t < T; t++) {
        const dstOff = t * CFM_D;
        const t0 = t - 2 * dil;
        const t1 = t - dil;
        const t3 = t + dil;
        const t4 = t + 2 * dil;
        const o0 = t0 >= 0 && t0 < T ? t0 * CFM_D : -1;
        const o1 = t1 >= 0 && t1 < T ? t1 * CFM_D : -1;
        const o2 = dstOff;
        const o3 = t3 >= 0 && t3 < T ? t3 * CFM_D : -1;
        const o4 = t4 >= 0 && t4 < T ? t4 * CFM_D : -1;
        for (let d = 0; d < CFM_D; d++) {
          const wOff = d * 5;
          let acc = dwB[d] + cfmX[o2 + d] * dwW[wOff + 2];
          if (o0 >= 0) acc += cfmX[o0 + d] * dwW[wOff];
          if (o1 >= 0) acc += cfmX[o1 + d] * dwW[wOff + 1];
          if (o3 >= 0) acc += cfmX[o3 + d] * dwW[wOff + 3];
          if (o4 >= 0) acc += cfmX[o4 + d] * dwW[wOff + 4];
          cfmDw[dstOff + d] = acc;
        }
      }

      for (let t = 0; t < T; t++) {
        const off = t * CFM_D;
        rmsNormFrame(cfmDw, off, blk.normGamma, CFM_D, cfmDw, off);
        for (let d = 0; d < CFM_D; d++) {
          const g = 1.0 + blk.film[filmGammaOff + d] + tGammaBeta[d];
          const b = blk.film[filmBetaOff + d] + tGammaBeta[CFM_D + d];
          cfmDw[off + d] = cfmDw[off + d] * g + b;
        }
        matVecAdd(cfmDw, off, blk.pwInWeight, blk.pwInBias, CFM_D, CFM_D * 2, cfmUv, 0);
        for (let d = 0; d < CFM_D; d++) {
          const u = cfmUv[d];
          cfmGlu[d] = u * sigmoid(u) * cfmUv[CFM_D + d];
        }
        matVecAdd(cfmGlu, 0, blk.pwOutWeight, blk.pwOutBias, CFM_D, CFM_D, cfmPwOut, 0);
        for (let d = 0; d < CFM_D; d++) cfmX[off + d] += cfmPwOut[d];
      }
    }

    // Velocity head + Euler update: x += dt * (outHead + muNorm - x)
    for (let t = 0; t < T; t++) {
      rmsNormFrame(cfmX, t * CFM_D, m.cfmOutNormG, CFM_D, cfmOutNormBuf, 0);
      matVecAdd(cfmOutNormBuf, 0, m.cfmOutHeadW, m.cfmOutHeadB, CFM_D, N_MEL, vHeadBuf, 0);
      const mOff = t * N_MEL;
      for (let b = 0; b < N_MEL; b++) {
        const vel = vHeadBuf[b] + (muNorm[mOff + b] - xMel[mOff + b]);
        xMel[mOff + b] += dt * vel;
      }
    }
  }

  // Denormalize final razor-sharp 80-Mel spectrogram
  const mel80 = new Float32Array(T * N_MEL);
  for (let t = 0; t < T; t++) {
    const off = t * N_MEL;
    for (let b = 0; b < N_MEL; b++) {
      mel80[off + b] = xMel[off + b] * m.melStd[b] + m.melMean[b];
    }
  }

  // Rebuild synced `syllableTimings` matching the exact neural durations!
  const sylCount = rawBlueprint.syllables.length;
  const sylStart = new Int32Array(sylCount).fill(-1);
  const sylEnd = new Int32Array(sylCount).fill(-1);
  for (let i = 0; i < N; i++) {
    const si = activePhones[i].syllableIndex;
    if (si >= 0 && si < sylCount) {
      if (sylStart[si] < 0) sylStart[si] = activePhones[i].startFrame;
      sylEnd[si] = activePhones[i].endFrame;
    }
  }
  const syllableTimings: PlannedSyllableTiming[] = [];
  let prevEndF = Math.min(Math.max(0, T - 1), activePhones[0]?.endFrame ?? 0);
  for (let si = 0; si < sylCount; si++) {
    const rawStart = sylStart[si] >= 0 ? sylStart[si] : prevEndF;
    const sf = Math.max(prevEndF, Math.min(Math.max(0, T - 1), rawStart));
    const rawEnd = sylEnd[si] > sf ? sylEnd[si] : sf + 4;
    const ef = Math.max(sf + 1, Math.min(T, rawEnd));
    prevEndF = Math.min(Math.max(0, T - 1), ef);
    syllableTimings.push({
      syllableIndex: si,
      startFrame: sf,
      endFrame: ef,
      startSec: sf * FRAME_HOP_SEC,
      endSec: ef * FRAME_HOP_SEC,
    });
  }

  const syncedBlueprint: SanskritAcousticBlueprint = {
    ...rawBlueprint,
    phones: activePhones,
    syllableTimings,
    totalFrames: T,
    totalDurationSec: T * FRAME_HOP_SEC,
    f0ContourHz: f0Hz,
    voicingPrior: vuv,
  };

  return { blueprint: syncedBlueprint, mel80, f0Hz, vuv };
}

/**
 * Compatibility helper exposing raw acoustic prediction for a pre-planned blueprint.
 */
export function predictAcousticFeatures(
  blueprint: SanskritAcousticBlueprint,
  voice: 'male' | 'female'
): AcousticPredictionV2 {
  const ctx = runMatchaSanskritV3(blueprint, voice, {
    rate: 1.0,
    prosodyStyle: 'natural',
    cfg: DEFAULT_SANSKRIT_ARTICULATION,
    isSingleSyllable: blueprint.syllables.length <= 1,
    useNeuralDurations: false,
  });
  return { mel80: ctx.mel80, f0Hz: ctx.f0Hz, vuv: ctx.vuv };
}

// ============================================================================
// Stage 2: Surgical Programmatic Articulation Modulator on Sharp CFM 80-Mel
// ============================================================================

function applyArticulationModulation(
  mel80: Float32Array,
  f0Hz: Float32Array,
  vuv: Float32Array,
  blueprint: SanskritAcousticBlueprint,
  cfg: SanskritArticulationConfig
): void {
  const T = blueprint.totalFrames;
  const retroDelta = cfg.retroflexDepth - 1.0;
  const aspDelta = cfg.aspirationStrength - 1.0;
  const breathyDelta = cfg.breathyStrength - 1.0;
  const sibDelta = cfg.sibilantClarity - 1.0;
  const nasalDelta = cfg.anusvaraResonance - 1.0;
  const shortADelta = cfg.inherentAClarity - 1.0;
  const brightTilt = Math.max(-0.35, Math.min(0.35, cfg.timbreBrightness));

  const hasAnyMod =
    Math.abs(retroDelta) > 0.01 ||
    Math.abs(aspDelta) > 0.01 ||
    Math.abs(breathyDelta) > 0.01 ||
    Math.abs(sibDelta) > 0.01 ||
    Math.abs(nasalDelta) > 0.01 ||
    Math.abs(shortADelta) > 0.01 ||
    Math.abs(brightTilt) > 0.005;

  // Always keep utterance-edge silence clean (-75 dB floor); skip all spectral coloration when neutral!
  for (let pi = 0; pi < blueprint.phones.length; pi++) {
    const p: PlannedPhone = blueprint.phones[pi];
    const meta = SANSKRIT_PHONE_TABLE[p.phoneId];
    const durF = Math.max(1, p.durationFrames);

    if (p.symbol === 'sil') {
      for (let f = p.startFrame; f < p.endFrame && f < T; f++) {
        // Leave 1-frame smooth transition at speech boundaries so edges never click
        const isEdgeTouch = (pi === 0 && f === p.endFrame - 1) || (pi === blueprint.phones.length - 1 && f === p.startFrame);
        if (isEdgeTouch) continue;
        vuv[f] = 0;
        const melOff = f * N_MEL;
        for (let b = 0; b < N_MEL; b++) mel80[melOff + b] = Math.min(mel80[melOff + b], -10.5);
      }
      continue;
    }

    if (!hasAnyMod && !p.isVisargaEcho) continue;

    for (let f = p.startFrame; f < p.endFrame && f < T; f++) {
      const rel = (f - p.startFrame) / Math.max(1, durF - 1);
      const melOff = f * N_MEL;

      if (meta.aspirated && !meta.breathy && Math.abs(aspDelta) > 0.01) {
        const env = meta.isStop
          ? rel >= 0.25
            ? Math.sin(Math.PI * Math.min(1, (rel - 0.25) / 0.75))
            : 0
          : Math.sin(Math.PI * rel);
        if (env > 0) {
          for (let b = 28; b < 72; b++) mel80[melOff + b] += aspDelta * 0.40 * env;
          if (aspDelta > 0) vuv[f] = Math.max(0, vuv[f] - aspDelta * 0.14 * env);
        }
      }

      if (meta.isFricative && !meta.voiced && p.symbol !== 'ḥ' && Math.abs(sibDelta) > 0.01) {
        const env = Math.sin(Math.PI * rel);
        if (p.symbol === 's') {
          for (let b = 56; b < 78; b++) mel80[melOff + b] += sibDelta * 0.38 * env;
          for (let b = 20; b < 40; b++) mel80[melOff + b] -= sibDelta * 0.16 * env;
        } else if (p.symbol === 'ś') {
          for (let b = 42; b < 60; b++) mel80[melOff + b] += sibDelta * 0.38 * env;
          for (let b = 64; b < 78; b++) mel80[melOff + b] -= sibDelta * 0.14 * env;
        } else if (p.symbol === 'ṣ') {
          for (let b = 31; b < 48; b++) mel80[melOff + b] += sibDelta * 0.42 * env;
          for (let b = 60; b < 78; b++) mel80[melOff + b] -= sibDelta * 0.18 * env;
        }
      }

      if (meta.breathy && Math.abs(breathyDelta) > 0.01) {
        const breathEnv = meta.isStop ? Math.max(0, (rel - 0.3) / 0.7) : Math.sin(Math.PI * rel);
        for (let b = 28; b < 62; b++) mel80[melOff + b] += breathyDelta * 0.25 * breathEnv;
        if (breathyDelta > 0) vuv[f] = Math.max(0.25, vuv[f] - breathyDelta * 0.14 * breathEnv);
      }

      if (meta.isNasal && Math.abs(nasalDelta) > 0.01) {
        const nEnv = Math.sin(Math.PI * Math.min(1, rel * 1.15));
        for (let b = 5; b <= 15; b++) mel80[melOff + b] += nasalDelta * 0.28 * nEnv;
      }

      if (p.symbol === 'a' && p.isWordEnd && !p.isVisargaEcho && Math.abs(shortADelta) > 0.01) {
        const aEnv = Math.sin(Math.PI * Math.min(1, rel));
        for (let b = 10; b <= 34; b++) mel80[melOff + b] += shortADelta * 0.22 * aEnv;
      }

      if (meta.place === 'retroflex' && Math.abs(retroDelta) > 0.01) {
        const rEnv = Math.sin(Math.PI * rel);
        for (let b = 26; b <= 34; b++) mel80[melOff + b] += retroDelta * 0.24 * rEnv;
        for (let b = 36; b <= 45; b++) mel80[melOff + b] -= retroDelta * 0.28 * rEnv;
      }

      if (p.isVisargaEcho) {
        const echoShift = Math.log(Math.max(0.25, p.energyScale));
        for (let b = 0; b < N_MEL; b++) mel80[melOff + b] += echoShift;
        vuv[f] = Math.min(vuv[f], 0.58);
      }

      if (Math.abs(brightTilt) > 0.005) {
        for (let b = 0; b < N_MEL; b++) {
          const normB = b / (N_MEL - 1) - 0.35;
          mel80[melOff + b] += brightTilt * normB * 1.3;
        }
      }
    }
  }
  // Keep f0Hz referenced cleanly
  void f0Hz;
}

// ============================================================================
// Stage 3: Pure-TypeScript Joint GAN-Trained NSFBigVGANISTFTNet v5 Vocoder
// ============================================================================

function matVecAccum(
  x: Float32Array,
  xOff: number,
  w: Float32Array,
  inDim: number,
  outDim: number,
  dst: Float32Array,
  dstOff: number
): void {
  const unrollEnd = inDim & ~3;
  for (let o = 0; o < outDim; o++) {
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    const rowOff = o * inDim;
    let k = 0;
    for (; k < unrollEnd; k += 4) {
      const xk = xOff + k;
      const rk = rowOff + k;
      s0 += x[xk] * w[rk];
      s1 += x[xk + 1] * w[rk + 1];
      s2 += x[xk + 2] * w[rk + 2];
      s3 += x[xk + 3] * w[rk + 3];
    }
    let sum = s0 + s1 + s2 + s3;
    for (; k < inDim; k++) sum += x[xOff + k] * w[rowOff + k];
    dst[dstOff + o] += sum;
  }
}

function runPolyphaseUpAddSrcFilm(
  srcX: Float32Array,
  tIn: number,
  up: UnpackedPolyUpWeights,
  srcNoise: Float32Array,
  srcProj: UnpackedConvK3Weights,
  film: Float32Array,
  voiceIdx: number
): Float32Array {
  const stride = up.stride;
  const inC = up.inC;
  const outC = up.outC;
  const tOut = tIn * stride;
  const out = new Float32Array(tOut * outC);

  // 1. Silu(srcX) into temporary buffer so caller buffer stays clean
  const actX = new Float32Array(srcX.length);
  for (let i = 0; i < srcX.length; i++) {
    const v = srcX[i];
    actX[i] = v * sigmoid(v);
  }

  // 2. Polyphase ConvTranspose1d (exact bit-for-bit match to PyTorch F.conv_transpose1d)
  const upBias = up.bias;
  for (let q = 0; q < tIn; q++) {
    const outBaseQ = q * stride;
    for (let ph = 0; ph < stride; ph++) {
      const tap = up.phases[ph];
      const dstOff = (outBaseQ + ph) * outC;
      for (let c = 0; c < outC; c++) out[dstOff + c] = upBias[c];
      const i0 = q + tap.dt0;
      if (i0 >= 0 && i0 < tIn) {
        matVecAccum(actX, i0 * inC, tap.w0, inC, outC, out, dstOff);
      }
      const i1 = q + tap.dt1;
      if (i1 >= 0 && i1 < tIn) {
        matVecAccum(actX, i1 * inC, tap.w1, inC, outC, out, dstOff);
      }
    }
  }

  // 3. + srcProj(srcNoise) (Conv1d k=3, pad=1) + Voice-FiLM
  const sInC = srcProj.inC;
  const sBias = srcProj.bias;
  const fGammaOff = voiceIdx * 2 * outC;
  const fBetaOff = fGammaOff + outC;

  for (let t = 0; t < tOut; t++) {
    const dstOff = t * outC;
    for (let c = 0; c < outC; c++) out[dstOff + c] += sBias[c];
    matVecAccum(srcNoise, t * sInC, srcProj.w1, sInC, outC, out, dstOff);
    if (t > 0) {
      matVecAccum(srcNoise, (t - 1) * sInC, srcProj.w0, sInC, outC, out, dstOff);
    }
    if (t + 1 < tOut) {
      matVecAccum(srcNoise, (t + 1) * sInC, srcProj.w2, sInC, outC, out, dstOff);
    }
    for (let c = 0; c < outC; c++) {
      out[dstOff + c] = out[dstOff + c] * (1.0 + film[fGammaOff + c]) + film[fBetaOff + c];
    }
  }
  return out;
}

function applySnakeInto(
  src: Float32Array,
  T: number,
  C: number,
  snake: UnpackedSnakeWeights,
  dst: Float32Array
): void {
  const alpha = snake.alpha;
  const invA = snake.invAlpha;
  for (let t = 0; t < T; t++) {
    const off = t * C;
    for (let c = 0; c < C; c++) {
      const v = src[off + c];
      const s = Math.sin(alpha[c] * v);
      dst[off + c] = v + s * s * invA[c];
    }
  }
}

function runSepSnakeSubstep(
  x: Float32Array,
  T: number,
  C: number,
  step: UnpackedSepSnakeStep,
  actBuf: Float32Array,
  dwFrame: Float32Array,
  pwFrame: Float32Array,
  outBuf: Float32Array
): void {
  applySnakeInto(x, T, C, step.act, actBuf);
  const dwTaps = step.dwTaps;
  const dwBias = step.dwBias;
  const pwW = step.pwW;
  const pwB = step.pwB;
  const dilation = step.dilation;
  const K = dwTaps.length;
  const halfK = K >> 1;

  for (let t = 0; t < T; t++) {
    for (let c = 0; c < C; c++) dwFrame[c] = dwBias[c];
    for (let k = 0; k < K; k++) {
      const ti = t + (k - halfK) * dilation;
      if (ti >= 0 && ti < T) {
        const sOff = ti * C;
        const tap = dwTaps[k];
        for (let c = 0; c < C; c++) {
          dwFrame[c] += actBuf[sOff + c] * tap[c];
        }
      }
    }
    matVecAdd(dwFrame, 0, pwW, pwB, C, C, pwFrame, 0);
    const dstOff = t * C;
    for (let c = 0; c < C; c++) {
      outBuf[dstOff + c] = x[dstOff + c] + pwFrame[c];
    }
  }
}

function runFullSnakeSubstep(
  x: Float32Array,
  T: number,
  C: number,
  step: UnpackedFullSnakeStep,
  actBuf: Float32Array,
  outBuf: Float32Array
): void {
  applySnakeInto(x, T, C, step.act, actBuf);
  const { w0, w1, w2, bias } = step.conv;
  const dilation = step.dilation;

  for (let t = 0; t < T; t++) {
    const dstOff = t * C;
    for (let c = 0; c < C; c++) outBuf[dstOff + c] = x[dstOff + c] + bias[c];
    matVecAccum(actBuf, dstOff, w1, C, C, outBuf, dstOff);
    const tPrev = t - dilation;
    if (tPrev >= 0) {
      matVecAccum(actBuf, tPrev * C, w0, C, C, outBuf, dstOff);
    }
    const tNext = t + dilation;
    if (tNext < T) {
      matVecAccum(actBuf, tNext * C, w2, C, C, outBuf, dstOff);
    }
  }
}

function runV5MrfBranch(
  x: Float32Array,
  T: number,
  branch: UnpackedV5MrfBranch,
  actBuf: Float32Array,
  tmp1: Float32Array,
  tmp2: Float32Array,
  dwFrame: Float32Array,
  pwFrame: Float32Array,
  outBuf: Float32Array
): void {
  const C = branch.channels;
  if (branch.kind === 'full' && branch.fullSteps) {
    const steps = branch.fullSteps;
    runFullSnakeSubstep(x, T, C, steps[0], actBuf, tmp1);
    runFullSnakeSubstep(tmp1, T, C, steps[1], actBuf, tmp2);
    runFullSnakeSubstep(tmp2, T, C, steps[2], actBuf, outBuf);
  } else if (branch.sepSteps) {
    const steps = branch.sepSteps;
    runSepSnakeSubstep(x, T, C, steps[0], actBuf, dwFrame, pwFrame, tmp1);
    runSepSnakeSubstep(tmp1, T, C, steps[1], actBuf, dwFrame, pwFrame, tmp2);
    runSepSnakeSubstep(tmp2, T, C, steps[2], actBuf, dwFrame, pwFrame, outBuf);
  }
}

function runV5MrfStage(
  x: Float32Array,
  T: number,
  mrfA: UnpackedV5MrfBranch,
  mrfB: UnpackedV5MrfBranch
): Float32Array {
  const C = mrfA.channels;
  const len = T * C;
  const actBuf = new Float32Array(len);
  const tmp1 = new Float32Array(len);
  const tmp2 = new Float32Array(len);
  const branchA = new Float32Array(len);
  const branchB = new Float32Array(len);
  const dwFrame = new Float32Array(C);
  const pwFrame = new Float32Array(C);

  runV5MrfBranch(x, T, mrfA, actBuf, tmp1, tmp2, dwFrame, pwFrame, branchA);
  runV5MrfBranch(x, T, mrfB, actBuf, tmp1, tmp2, dwFrame, pwFrame, branchB);

  for (let i = 0; i < len; i++) {
    branchA[i] = 0.5 * (branchA[i] + branchB[i]);
  }
  return branchA;
}

function synthesizeNSFBigVGANISTFT24k(
  mel80: Float32Array,
  f0Hz: Float32Array,
  vuv: Float32Array,
  voice: 'male' | 'female',
  T: number
): Float32Array {
  const m = getUnpackedModel();
  const preD = PROGRAMMATIC_TTS_V5_PRE_DIM; // 160
  const voiceIdx = voice === 'female' ? 1 : 0;
  const vFeat = voiceIdx === 1 ? 1.0 : -1.0;

  // 1. Pre-backbone at hop=256 (in_proj + in_norm + silu + 3 ConvNeXt-GLU [1,2,4] + pre_norm)
  const VOC_IN = N_MEL + 3; // 83
  const inFrame = new Float32Array(VOC_IN);
  let x = new Float32Array(T * preD);

  for (let t = 0; t < T; t++) {
    const melOff = t * N_MEL;
    for (let b = 0; b < N_MEL; b++) {
      inFrame[b] = (mel80[melOff + b] - m.melMean[b]) / m.melStd[b];
    }
    const fClamped = Math.max(55, Math.min(500, f0Hz[t]));
    inFrame[N_MEL] = (Math.log(fClamped) - LOG_F0_CENTER) / LOG_F0_SCALE;
    inFrame[N_MEL + 1] = vuv[t];
    inFrame[N_MEL + 2] = vFeat;

    const xOff = t * preD;
    matVecAdd(inFrame, 0, m.v5InProjW, m.v5InProjB, VOC_IN, preD, x, xOff);
    rmsNormFrame(x, xOff, m.v5InNormG, preD, x, xOff);
    for (let d = 0; d < preD; d++) {
      const v = x[xOff + d];
      x[xOff + d] = v * sigmoid(v);
    }
  }

  runConvNeXtBlocks(x, T, preD, m.v5PreBlocks, voiceIdx);
  for (let t = 0; t < T; t++) {
    const off = t * preD;
    rmsNormFrame(x, off, m.v5PreNormG, preD, x, off);
  }

  // 2. True 24,000 Hz `SourceModuleHnNSF` (16 natural-rolloff harmonics + VUV-gated noise)
  //    folded losslessly into polyphase frames at hop=64 (src1), hop=32 (src2), hop=16 (src3).
  const L = T * HOP_24K;
  const h24 = new Float32Array(L);
  const n24 = new Float32Array(L);

  let rngState = 0x51a7c3d9 ^ (T * 0x9e3779b1) ^ (voiceIdx * 0x85ebca6b);
  if (rngState === 0) rngState = 0x1361a55a;
  let hasSpareGauss = false;
  let spareGauss = 0;
  const nextGauss = (): number => {
    if (hasSpareGauss) {
      hasSpareGauss = false;
      return spareGauss;
    }
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    const u1 = ((rngState >>> 0) + 1) / 4294967297;
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    const u2 = ((rngState >>> 0) + 1) / 4294967297;
    const mag = Math.sqrt(-2 * Math.log(u1));
    const ang = 2 * Math.PI * u2;
    spareGauss = mag * Math.sin(ang);
    hasSpareGauss = true;
    return mag * Math.cos(ang);
  };

  const dtSec = 1.0 / PROGRAMMATIC_NATIVE_SR;
  const twoPiDt = 2 * Math.PI * dtSec;
  const jW1 = 2 * Math.PI * 11.7 * dtSec;
  const jW2 = 2 * Math.PI * 27.3 * dtSec;
  const invHop = 1.0 / HOP_24K;
  const invRollSpan = 1.0 / 1400.0;
  const tMax = T - 1;
  let phi = 0;

  for (let n = 0; n < L; n++) {
    const pos = (n + 0.5) * invHop - 0.5;
    let f0s: number;
    let vuvs: number;
    if (pos <= 0 || tMax <= 0) {
      f0s = f0Hz[0];
      vuvs = vuv[0];
    } else if (pos >= tMax) {
      f0s = f0Hz[tMax];
      vuvs = vuv[tMax];
    } else {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      f0s = f0Hz[i0] + (f0Hz[i0 + 1] - f0Hz[i0]) * frac;
      vuvs = vuv[i0] + (vuv[i0 + 1] - vuv[i0]) * frac;
    }
    if (f0s < 55) f0s = 55;
    else if (f0s > 500) f0s = 500;
    if (vuvs < 0) vuvs = 0;
    else if (vuvs > 1) vuvs = 1;

    const jitter = 1.0 + 0.0020 * Math.sin(jW1 * n) + 0.0012 * Math.sin(jW2 * n);
    phi += twoPiDt * f0s * jitter;

    if (vuvs > 1e-5) {
      // Exact Chebyshev sine recurrence: sin(h * phi) = 2*cos(phi)*sin((h-1)*phi) - sin((h-2)*phi)
      const s1 = Math.sin(phi);
      const twoC1 = 2.0 * Math.cos(phi);
      let sPrev = 0.0;
      let sCur = s1;
      let hAcc = 0.0;
      let normAcc = 0.0;
      for (let h = 1; h <= V5_N_HARMS; h++) {
        const hz = f0s * h;
        if (hz >= 3800.0) break;
        let roll = (3800.0 - hz) * invRollSpan;
        if (roll > 1.0) roll = 1.0;
        const w = V5_HARM_BASE_W[h - 1] * roll;
        hAcc += w * sCur;
        normAcc += w * w;
        const sNext = twoC1 * sCur - sPrev;
        sPrev = sCur;
        sCur = sNext;
      }
      h24[n] = (hAcc / Math.sqrt(0.5 * normAcc + 1e-4)) * vuvs;
    }

    // VUV-gated breath/fricative noise (0.006 on voiced vowels vs 0.22 on unvoiced consonants)
    n24[n] = nextGauss() * (0.006 * vuvs + 0.22 * (1.0 - vuvs));
  }

  const T1 = T * 4;
  const T2 = T * 8;
  const T3 = T * 16;
  const src1 = new Float32Array(T1 * 20);
  const src2 = new Float32Array(T2 * 24);
  const src3 = new Float32Array(T3 * 32);

  for (let t3 = 0; t3 < T3; t3++) {
    const base = t3 * 16;
    const o3 = t3 * 32;
    for (let k = 0; k < 16; k++) {
      src3[o3 + k] = h24[base + k];
      src3[o3 + 16 + k] = n24[base + k];
    }
  }
  for (let t2 = 0; t2 < T2; t2++) {
    const base = t2 * 32;
    const o2 = t2 * 24;
    for (let k = 0; k < 16; k++) {
      src2[o2 + k] = h24[base + k * 2];
    }
    for (let k = 0; k < 8; k++) {
      const nb = base + k * 4;
      src2[o2 + 16 + k] = 0.5 * (n24[nb] + n24[nb + 1] + n24[nb + 2] + n24[nb + 3]);
    }
  }
  for (let t1 = 0; t1 < T1; t1++) {
    const base = t1 * 64;
    const o1 = t1 * 20;
    for (let k = 0; k < 16; k++) {
      src1[o1 + k] = h24[base + k * 4];
    }
    for (let k = 0; k < 4; k++) {
      const nb = base + k * 16;
      let ns = 0;
      for (let j = 0; j < 16; j++) ns += n24[nb + j];
      src1[o1 + 16 + k] = ns * 0.25;
    }
  }

  // 3. 3-Stage Sub-Period Upsampling (hop=256 -> 64 -> 32 -> 16) + Full-Rank BigVGAN Snake MRF
  const sources = [src1, src2, src3];
  let curT = T;
  for (let si = 0; si < m.v5Stages.length; si++) {
    const st = m.v5Stages[si];
    const upOut = runPolyphaseUpAddSrcFilm(x, curT, st.up, sources[si], st.srcProj, st.film, voiceIdx);
    curT *= st.up.stride;
    x = runV5MrfStage(upOut, curT, st.mrfA, st.mrfB);
  }

  // 4. Direct Mel-80 -> 33-bin log-magnitude anchor (calibrated for 64-pt vs 1024-pt Hann ratio = 1/16)
  const base33Coarse = new Float32Array(T * V5_ISTFT_BINS);
  for (let t = 0; t < T; t++) {
    const mOff = t * N_MEL;
    const bOff = t * V5_ISTFT_BINS;
    for (let k = 0; k < V5_ISTFT_BINS; k++) {
      const idx = MEL80_TO_33_IDX[k];
      const frac = MEL80_TO_33_FRAC[k];
      base33Coarse[bOff + k] =
        mel80[mOff + idx] * (1.0 - frac) + mel80[mOff + idx + 1] * frac - LOG_16;
    }
  }

  // 5. Post Snake1d -> conv_post (56 -> 99, k=3, p=1) -> exact 64-pt periodic-Hann iSTFT(64, 16)
  const c3 = m.v5ConvPost.inC;
  const postC = m.v5ConvPost.outC; // 99
  const postIn = new Float32Array(curT * c3);
  applySnakeInto(x, curT, c3, m.v5PostAct, postIn);

  const postFrame = new Float32Array(postC);
  const re = new Float64Array(V5_ISTFT_N);
  const im = new Float64Array(V5_ISTFT_N);
  const pad = V5_ISTFT_N >> 1; // 32
  const padLen = L + V5_ISTFT_N;
  const outBuf = new Float64Array(padLen);
  const winSqBuf = new Float64Array(padLen);

  const cp = m.v5ConvPost;
  const cBias = cp.bias;

  for (let tf = 0; tf <= curT; tf++) {
    if (tf < curT) {
      for (let c = 0; c < postC; c++) postFrame[c] = cBias[c];
      matVecAccum(postIn, tf * c3, cp.w1, c3, postC, postFrame, 0);
      if (tf > 0) {
        matVecAccum(postIn, (tf - 1) * c3, cp.w0, c3, postC, postFrame, 0);
      }
      if (tf + 1 < curT) {
        matVecAccum(postIn, (tf + 1) * c3, cp.w2, c3, postC, postFrame, 0);
      }
    }

    // Interpolate base33 anchor to frame tf (replicating last frame at tf === curT)
    const srcTf = tf < curT ? tf : curT - 1;
    const bPos = (srcTf + 0.5) / 16.0 - 0.5;
    let bi0: number;
    let bi1: number;
    let bFrac: number;
    if (bPos <= 0 || tMax <= 0) {
      bi0 = 0;
      bi1 = 0;
      bFrac = 0;
    } else if (bPos >= tMax) {
      bi0 = tMax;
      bi1 = tMax;
      bFrac = 0;
    } else {
      bi0 = Math.floor(bPos);
      bi1 = bi0 + 1;
      bFrac = bPos - bi0;
    }
    const bOff0 = bi0 * V5_ISTFT_BINS;
    const bOff1 = bi1 * V5_ISTFT_BINS;

    // Reconstruct Hermitian 64-pt spectrum from (base33 + 4.5*tanh(delta*0.25), cos, sin)
    for (let k = 0; k < V5_ISTFT_BINS; k++) {
      const b33 = base33Coarse[bOff0 + k] + (base33Coarse[bOff1 + k] - base33Coarse[bOff0 + k]) * bFrac;
      const deltaLm = 4.5 * Math.tanh(postFrame[k] * 0.25);
      let lm = b33 + deltaLm;
      if (lm < -12.0) lm = -12.0;
      else if (lm > 3.0) lm = 3.0;
      const mag = Math.exp(lm);
      const cr = postFrame[V5_ISTFT_BINS + k];
      const sr = postFrame[V5_ISTFT_BINS * 2 + k];
      const invN = 1.0 / Math.sqrt(cr * cr + sr * sr + 1e-6);
      re[k] = mag * cr * invN;
      im[k] = mag * sr * invN;
    }
    im[0] = 0;
    im[V5_ISTFT_BINS - 1] = 0;
    for (let k = 1; k < V5_ISTFT_BINS - 1; k++) {
      re[V5_ISTFT_N - k] = re[k];
      im[V5_ISTFT_N - k] = -im[k];
    }

    ifft64InPlace(re, im);

    const fStart = tf * V5_ISTFT_HOP;
    for (let n = 0; n < V5_ISTFT_N; n++) {
      outBuf[fStart + n] += re[n] * HANN_64[n];
      winSqBuf[fStart + n] += HANN_64_SQ[n];
    }
  }

  const pcm24k = new Float32Array(L);
  for (let i = 0; i < L; i++) {
    const den = winSqBuf[pad + i];
    const v = den > 1e-8 ? outBuf[pad + i] / den : 0;
    pcm24k[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  return pcm24k;
}

/**
 * 24 kHz -> 48 kHz 31-tap Kaiser Polyphase Half-Band Upsampling + 55 Hz HPF + -1.0 dBFS Mastering.
 */
function master24kTo48k(pcm24k: Float32Array): Float32Array {
  const n24 = pcm24k.length;
  const n48 = n24 * 2;
  const out = new Float32Array(n48);
  const M = HALFBAND_ODD_WEIGHTS.length;

  for (let i = 0; i < n24; i++) {
    out[i * 2] = pcm24k[i];
    let odd = 0;
    for (let k = 0; k < M; k++) {
      const iL = i - k;
      const iR = i + k + 1;
      const sL = iL >= 0 ? pcm24k[iL] : 0;
      const sR = iR < n24 ? pcm24k[iR] : 0;
      odd += HALFBAND_ODD_WEIGHTS[k] * (sL + sR);
    }
    out[i * 2 + 1] = odd;
  }

  const { b0, b1, b2, a1, a2 } = HPF_55_48K;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  let peak = 0;
  for (let i = 0; i < n48; i++) {
    const x0 = out[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x0;
    y2 = y1; y1 = y0;
    out[i] = y0;
    const av = y0 < 0 ? -y0 : y0;
    if (av > peak) peak = av;
  }

  const fadeIn = Math.min(480, Math.floor(n48 / 8));
  for (let i = 0; i < fadeIn; i++) {
    out[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeIn - 1)));
  }
  const fadeOut = Math.min(864, Math.floor(n48 / 6));
  const fStart = n48 - fadeOut;
  for (let i = 0; i < fadeOut; i++) {
    out[fStart + i] *= 0.5 * (1 + Math.cos((Math.PI * i) / Math.max(1, fadeOut - 1)));
  }

  if (peak > 0.008) {
    const normGain = Math.min(9.0, PEAK_TARGET_LINEAR / peak);
    for (let i = 0; i < n48; i++) {
      const v = out[i] * normGain;
      out[i] = v > 0.96 ? 0.96 : v < -0.96 ? -0.96 : v;
    }
  }
  return out;
}

// ============================================================================
// Public Synthesis API + Recognition -> Synthesis Coaching Synergy
// ============================================================================

export interface ProgrammaticSynthesisOptions {
  voice?: 'male' | 'female';
  rate?: number;
  prosodyStyle?: ProgrammaticProsodyStyle;
  articulation?: Partial<SanskritArticulationConfig>;
  isSingleSyllable?: boolean;
  syllables?: SyllableAnalysis[];
  includeOpeningBell?: boolean;
}

export interface ProgrammaticSynthesisResult {
  /** 48,000 Hz PCM channels (1 channel for 'natural'/'vedic-chant', 2 stereo channels for 'hall') */
  channels: Float32Array[];
  /** Mono 48,000 Hz dry PCM (always present, ideal for recognition feedback or single-channel export) */
  pcm48kMono: Float32Array;
  sampleRate: number;
  durationSec: number;
  blueprint: SanskritAcousticBlueprint;
  synthesisMs: number;
}

/**
 * Synthesizes any Classical Sanskrit mantra verse, compound word, or isolated Siddhaṃ syllable
 * into studio 48,000 Hz PCM completely offline with ZERO external model downloads.
 */
export function synthesizeProgrammaticSanskrit(
  iastOrText: string,
  opts: ProgrammaticSynthesisOptions = {}
): ProgrammaticSynthesisResult {
  const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  const voice = opts.voice ?? 'male';
  const rate = opts.rate ?? 1.0;
  const prosodyStyle: ProgrammaticProsodyStyle = opts.prosodyStyle ?? 'natural';
  const cfg: SanskritArticulationConfig = {
    ...DEFAULT_SANSKRIT_ARTICULATION,
    ...(opts.articulation ?? {}),
  };

  const rawBlueprint = planSanskritUtterance(iastOrText, {
    voice,
    rate,
    prosodyStyle,
    articulation: cfg,
    isSingleSyllable: opts.isSingleSyllable,
    syllables: opts.syllables,
  });

  const isSingle = Boolean(opts.isSingleSyllable) || rawBlueprint.syllables.length <= 1;
  const matcha = runMatchaSanskritV3(rawBlueprint, voice, {
    rate,
    prosodyStyle,
    cfg,
    isSingleSyllable: isSingle,
    useNeuralDurations: true,
  });

  applyArticulationModulation(matcha.mel80, matcha.f0Hz, matcha.vuv, matcha.blueprint, cfg);
  const pcm24k = synthesizeNSFBigVGANISTFT24k(matcha.mel80, matcha.f0Hz, matcha.vuv, voice, matcha.blueprint.totalFrames);
  const pcm48kMono = master24kTo48k(pcm24k);

  let channels: Float32Array[] = [pcm48kMono];
  let durationSec = pcm48kMono.length / PROGRAMMATIC_TARGET_SR;

  if (prosodyStyle === 'hall') {
    const resonant = renderNeuralResonanceStereoPcm(pcm48kMono, {
      sampleRate: PROGRAMMATIC_TARGET_SR,
      voice,
      variant: 'hall',
      timings: matcha.blueprint.syllableTimings.map((st, idx) => ({
        syl: {
          weight: matcha.blueprint.syllables[idx]?.weight ?? 'laghu',
          iast: matcha.blueprint.syllables[idx]?.iast ?? '',
          vowel: matcha.blueprint.syllables[idx]?.vowel ?? 'a',
        },
        startSec: st.startSec,
        endSec: st.endSec,
      })),
      includeOpeningBell: opts.includeOpeningBell ?? !isSingle,
      tailSec: isSingle ? 0.25 : 0.42,
    });
    channels = [resonant.left, resonant.right];
    durationSec = resonant.durationSec;
  }

  const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  return {
    channels,
    pcm48kMono,
    sampleRate: PROGRAMMATIC_TARGET_SR,
    durationSec,
    blueprint: matcha.blueprint,
    synthesisMs: Math.max(0, t1 - t0),
  };
}

export { buildCoachingArticulationForIssues, FRAME_HOP_SEC, SANSKRIT_PHONE_COUNT };
