/**
 * src/services/audio/programmaticSanskritTts.ts
 *
 * Zero-Download Pure-TypeScript 48,000 Hz Dual-Voice Classical Sanskrit Neural Programmatic TTS Engine (v2)
 *
 * End-to-End Architecture (mutually reinforcing `ProgrammaticPhoneRecognizer v4` in `beta`):
 *   1. Unified Śikṣā Phonetic Blueprint (`sanskritPhoneticBlueprint.ts`):
 *      52-phone Classical Sanskrit phonology + Pāṇinian 18-dim articulatory features +
 *      exact Chandas Laghu:Guru timing + 12-dim utterance-cadence features (`hop = 256` @ 24 kHz).
 *   2. Embedded Int8-QAT Acoustic Decoder (`AcousticNetV2`, ~695 KiB Int8):
 *      6 Multi-Scale Voice-FiLM ConvNeXt-GLU Blocks (D=160) + BiGRU(112) ->
 *      80-band high-resolution log-Mel spectrogram + FULL Natural Human F0(t) + VUV.
 *   3. Real-Time Programmatic Articulation Modulator:
 *      Surgically modulates retroflex F3 depression, voiceless/voiced aspiration, 3-way sibilant
 *      separation (ś/ṣ/s), Anusvāra nasal resonance, Visarga echo, word-final short `a`, and timbre
 *      on the interpretable 80-Mel & F0 bottleneck with zero retraining.
 *   4. GAN-Trained Harmonic-Plus-Noise Neural iSTFT Vocoder (`HNVocosNet`, ~431 KiB Int8):
 *      Continuous-phase Schroeder-dispersed 60-harmonic excitation + 75%-overlapped continuous
 *      Gaussian breathiness -> 5 Voice-FiLM ConvNeXt-GLU blocks predicting full 513-bin complex
 *      vocal-tract magnitude/phase & noise filters -> exact periodic-Hann iSTFT(1024, 256) ->
 *      31-tap Kaiser Polyphase Half-Band 24 kHz -> 48 kHz Studio Mastering.
 *      Trained jointly end-to-end with Multi-Resolution STFT + MRD + MPD adversarial GAN losses
 *      to completely eliminate parametric/WORLD robotic metallic buzz.
 */

import {
  ARTICULATORY_FEATURE_DIM,
  DEFAULT_SANSKRIT_ARTICULATION,
  FRAME_HOP_SEC,
  SANSKRIT_PHONE_COUNT,
  SANSKRIT_PHONE_TABLE,
  planSanskritUtterance,
  type PlannedPhone,
  type ProgrammaticProsodyStyle,
  type SanskritAcousticBlueprint,
  type SanskritArticulationConfig,
} from '../../core/sanskrit/sanskritPhoneticBlueprint';
import type { SyllableAnalysis } from '../../core/sanskrit/prosody';
import type { PronunciationIssue } from '../../core/chanting/phonetic/pronunciationScorer';
import {
  PROGRAMMATIC_TTS_AC_DILATIONS,
  PROGRAMMATIC_TTS_AC_DIM,
  PROGRAMMATIC_TTS_AC_GRU_H,
  PROGRAMMATIC_TTS_AC_OUT_DIM,
  PROGRAMMATIC_TTS_AC_POS_DIM,
  PROGRAMMATIC_TTS_F32,
  PROGRAMMATIC_TTS_HOP,
  PROGRAMMATIC_TTS_LAYERS,
  PROGRAMMATIC_TTS_N_FFT,
  PROGRAMMATIC_TTS_N_MEL,
  PROGRAMMATIC_TTS_N_NOISE_KNOTS,
  PROGRAMMATIC_TTS_N_PHASE_KNOTS,
  PROGRAMMATIC_TTS_TOTAL_BYTES,
  PROGRAMMATIC_TTS_VOC_DILATIONS,
  PROGRAMMATIC_TTS_VOC_DIM,
  PROGRAMMATIC_TTS_WEIGHT_SHARDS,
} from './programmaticSanskritWeights';
import { renderNeuralResonanceStereoPcm } from './neuralResonanceDsp';

export const PROGRAMMATIC_NATIVE_SR = 24000;
export const PROGRAMMATIC_TARGET_SR = 48000;
const HOP_24K = PROGRAMMATIC_TTS_HOP; // 256 samples (10.6667 ms @ 24 kHz)
const FFT_N = PROGRAMMATIC_TTS_N_FFT; // 1024
const HALF_N = FFT_N / 2 + 1;         // 513
const N_MEL = PROGRAMMATIC_TTS_N_MEL; // 80
const N_NOISE_KNOTS = PROGRAMMATIC_TTS_N_NOISE_KNOTS; // 128
const N_PHASE_KNOTS = PROGRAMMATIC_TTS_N_PHASE_KNOTS; // 64
const N_HARMONICS = 60;
const RMS_EPS = 1e-5;
const INV_WIN_L2 = 1.0 / 19.59591794; // 1 / sqrt(sum(hann_1024^2)) -> unit RMS STFT excitations
const LOG_F0_CENTER = Math.log(185.0);
const LOG_F0_SCALE = 0.45;
const PEAK_TARGET_LINEAR = 0.8912509381337456; // -1.0 dBFS

// ============================================================================
// Precomputed FFT, Periodic Hann, Harmonic & Frequency Interpolation Tables
// ============================================================================

function hzToMel(hz: number): number {
  return 2595.0 * Math.log10(1.0 + hz / 700.0);
}

const BIT_REV_1024 = (() => {
  const rev = new Uint16Array(FFT_N);
  for (let i = 0; i < FFT_N; i++) {
    let x = i;
    let y = 0;
    for (let b = 0; b < 10; b++) {
      y = (y << 1) | (x & 1);
      x >>= 1;
    }
    rev[i] = y;
  }
  return rev;
})();

const FFT_COS_1024 = new Float64Array(FFT_N / 2);
const FFT_SIN_1024 = new Float64Array(FFT_N / 2);
for (let i = 0; i < FFT_N / 2; i++) {
  const ang = (-2 * Math.PI * i) / FFT_N;
  FFT_COS_1024[i] = Math.cos(ang);
  FFT_SIN_1024[i] = Math.sin(ang);
}

function fft1024InPlace(re: Float64Array, im: Float64Array, inverse: boolean): void {
  for (let i = 0; i < FFT_N; i++) {
    const j = BIT_REV_1024[i];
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
        const wr = FFT_COS_1024[tw];
        const wi = inverse ? -FFT_SIN_1024[tw] : FFT_SIN_1024[tw];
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
  if (inverse) {
    const invN = 1 / FFT_N;
    for (let i = 0; i < FFT_N; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

// Exact PyTorch periodic Hann window: 0.5 * (1 - cos(2 * pi * n / N))
const HANN_1024 = (() => {
  const w = new Float64Array(FFT_N);
  for (let n = 0; n < FFT_N; n++) {
    w[n] = 0.5 * (1 - Math.cos((2 * Math.PI * n) / FFT_N));
  }
  return w;
})();

const HANN_1024_SQ = (() => {
  const w2 = new Float64Array(FFT_N);
  for (let n = 0; n < FFT_N; n++) w2[n] = HANN_1024[n] * HANN_1024[n];
  return w2;
})();

// Precomputed Schroeder-dispersed 60-harmonic excitation tables (matches PyTorch bit-for-bit!)
const HARM_WEIGHTS = new Float32Array(N_HARMONICS);
const HARM_COS_PSI = new Float32Array(N_HARMONICS);
const HARM_SIN_PSI = new Float32Array(N_HARMONICS);
for (let m = 0; m < N_HARMONICS; m++) {
  const k = m + 1;
  HARM_WEIGHTS[m] = Math.pow(k, -0.3);
  const psi = (-Math.PI * k * (k - 1)) / 36.0;
  HARM_COS_PSI[m] = Math.cos(psi);
  HARM_SIN_PSI[m] = Math.sin(psi);
}

// Piecewise-linear Mel80 -> 513, Noise128 -> 513, and Phase64 -> 513 lookup tables
const MEL80_IDX = new Uint16Array(HALF_N);
const MEL80_FRAC = new Float32Array(HALF_N);
const NOISE128_IDX = new Uint16Array(HALF_N);
const NOISE128_FRAC = new Float32Array(HALF_N);
const PHASE64_IDX = new Uint16Array(HALF_N);
const PHASE64_FRAC = new Float32Array(HALF_N);

(() => {
  const melMin = hzToMel(0);
  const melMax = hzToMel(PROGRAMMATIC_NATIVE_SR * 0.5);
  // 80 interior Mel centers matching build_mel80_to_513_interp(): linspace(melMin, melMax, 82)[1:-1]
  const m80Step = (melMax - melMin) / (N_MEL + 1);
  const m80First = melMin + m80Step;

  const n128Step = (melMax - melMin) / (N_NOISE_KNOTS - 1);
  const p64Step = (melMax - melMin) / (N_PHASE_KNOTS - 1);

  for (let k = 0; k < HALF_N; k++) {
    const hz = (k * (PROGRAMMATIC_NATIVE_SR * 0.5)) / (HALF_N - 1);
    const mel = hzToMel(hz);

    const posM = Math.max(0, Math.min(N_MEL - 1, (mel - m80First) / m80Step));
    const idxM = Math.min(N_MEL - 2, Math.floor(posM));
    MEL80_IDX[k] = idxM;
    MEL80_FRAC[k] = Math.max(0, Math.min(1, posM - idxM));

    const posN = Math.max(0, Math.min(N_NOISE_KNOTS - 1, (mel - melMin) / n128Step));
    const idxN = Math.min(N_NOISE_KNOTS - 2, Math.floor(posN));
    NOISE128_IDX[k] = idxN;
    NOISE128_FRAC[k] = Math.max(0, Math.min(1, posN - idxN));

    const posP = Math.max(0, Math.min(N_PHASE_KNOTS - 1, (mel - melMin) / p64Step));
    const idxP = Math.min(N_PHASE_KNOTS - 2, Math.floor(posP));
    PHASE64_IDX[k] = idxP;
    PHASE64_FRAC[k] = Math.max(0, Math.min(1, posP - idxP));
  }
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

// 55 Hz 2nd-order Butterworth HPF @ 48 kHz (removes sub-audible DC / rumble cleanly while keeping full bass warmth)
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
// Lazy Unpacked Weight Cache (~4.4 MB Float32 unpacked once from 1.10 MiB Int8)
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

interface UnpackedTtsModelV2 {
  // AcousticNetV2
  curEmb: Float32Array;
  prevEmb: Float32Array;
  nextEmb: Float32Array;
  acInProjW: Float32Array;
  acInProjB: Float32Array;
  acInNormG: Float32Array;
  acBlocks: UnpackedBlockWeights[];
  gruWihF: Float32Array;
  gruWhhF: Float32Array;
  gruBihF: Float32Array;
  gruBhhF: Float32Array;
  gruWihB: Float32Array;
  gruWhhB: Float32Array;
  gruBihB: Float32Array;
  gruBhhB: Float32Array;
  gruProjW: Float32Array;
  gruProjB: Float32Array;
  gruNormG: Float32Array;
  acOutNormG: Float32Array;
  acOutHeadW: Float32Array;
  acOutHeadB: Float32Array;
  // HNVocosNet
  vocInProjW: Float32Array;
  vocInProjB: Float32Array;
  vocInNormG: Float32Array;
  vocBlocks: UnpackedBlockWeights[];
  vocOutNormG: Float32Array;
  vocOutHeadW: Float32Array;
  vocOutHeadB: Float32Array;
  // Shared 80-Mel stats
  melMean: Float32Array;
  melStd: Float32Array;
}

let cachedModel: UnpackedTtsModelV2 | null = null;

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

function getUnpackedModel(): UnpackedTtsModelV2 {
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
    throw new Error(`Missing programmatic Sanskrit TTS v2 tensor: ${name}`);
  };

  const loadBlocks = (prefix: string, dilations: readonly number[]): UnpackedBlockWeights[] =>
    dilations.map((dil, idx) => ({
      dwWeight: getT(`${prefix}.blocks.${idx}.dw_weight`),
      dwBias: getT(`${prefix}.blocks.${idx}.dw_bias`),
      normGamma: getT(`${prefix}.blocks.${idx}.norm.weight`),
      film: getT(`${prefix}.blocks.${idx}.film`),
      pwInWeight: getT(`${prefix}.blocks.${idx}.pw_in.weight`),
      pwInBias: getT(`${prefix}.blocks.${idx}.pw_in.bias`),
      pwOutWeight: getT(`${prefix}.blocks.${idx}.pw_out.weight`),
      pwOutBias: getT(`${prefix}.blocks.${idx}.pw_out.bias`),
      dilation: dil,
    }));

  cachedModel = {
    curEmb: getT('ac.cur_emb.weight'),
    prevEmb: getT('ac.prev_emb.weight'),
    nextEmb: getT('ac.next_emb.weight'),
    acInProjW: getT('ac.in_proj.weight'),
    acInProjB: getT('ac.in_proj.bias'),
    acInNormG: getT('ac.in_norm.weight'),
    acBlocks: loadBlocks('ac', PROGRAMMATIC_TTS_AC_DILATIONS),
    gruWihF: getT('ac.bigru.gru.weight_ih_l0'),
    gruWhhF: getT('ac.bigru.gru.weight_hh_l0'),
    gruBihF: getT('ac.bigru.gru.bias_ih_l0'),
    gruBhhF: getT('ac.bigru.gru.bias_hh_l0'),
    gruWihB: getT('ac.bigru.gru.weight_ih_l0_reverse'),
    gruWhhB: getT('ac.bigru.gru.weight_hh_l0_reverse'),
    gruBihB: getT('ac.bigru.gru.bias_ih_l0_reverse'),
    gruBhhB: getT('ac.bigru.gru.bias_hh_l0_reverse'),
    gruProjW: getT('ac.bigru.proj.weight'),
    gruProjB: getT('ac.bigru.proj.bias'),
    gruNormG: getT('ac.bigru.norm.weight'),
    acOutNormG: getT('ac.out_norm.weight'),
    acOutHeadW: getT('ac.out_head.weight'),
    acOutHeadB: getT('ac.out_head.bias'),

    vocInProjW: getT('voc.in_proj.weight'),
    vocInProjB: getT('voc.in_proj.bias'),
    vocInNormG: getT('voc.in_norm.weight'),
    vocBlocks: loadBlocks('voc', PROGRAMMATIC_TTS_VOC_DILATIONS),
    vocOutNormG: getT('voc.out_norm.weight'),
    vocOutHeadW: getT('voc.out_head.weight'),
    vocOutHeadB: getT('voc.out_head.bias'),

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

// ============================================================================
// Stage 1: AcousticNetV2 Inference (52-phone -> 80-Mel + Natural Human F0 + VUV)
// ============================================================================

export interface AcousticPredictionV2 {
  mel80: Float32Array; // (T * 80) natural log Mel
  f0Hz: Float32Array;  // (T) natural continuous speaker F0 in Hz
  vuv: Float32Array;   // (T) voicing probability in [0 .. 1]
}

export function predictAcousticFeatures(
  blueprint: SanskritAcousticBlueprint,
  voice: 'male' | 'female'
): AcousticPredictionV2 {
  const m = getUnpackedModel();
  const T = blueprint.totalFrames;
  const D = PROGRAMMATIC_TTS_AC_DIM;
  const H = PROGRAMMATIC_TTS_AC_GRU_H;
  const voiceIdx = voice === 'female' ? 1 : 0;
  const vFeat = voiceIdx === 1 ? 1.0 : -1.0;

  const IN_DIM = 32 + 16 + 16 + ARTICULATORY_FEATURE_DIM + PROGRAMMATIC_TTS_AC_POS_DIM + 1; // 95
  const inFrame = new Float32Array(IN_DIM);
  const x = new Float32Array(T * D);
  const phones = blueprint.phones;
  const nP = phones.length;
  const invTMinus1 = 1 / Math.max(1, T - 1);

  for (let pi = 0; pi < nP; pi++) {
    const p = phones[pi];
    const pid = p.phoneId;
    const prevPid = pi > 0 ? phones[pi - 1].phoneId : 0;
    const nextPid = pi + 1 < nP ? phones[pi + 1].phoneId : 0;
    const durF = Math.max(1, p.durationFrames);
    const logD = Math.log(Math.min(26, Math.max(2, durF))) / 3.5;
    const artic = SANSKRIT_PHONE_TABLE[pid]?.features ?? SANSKRIT_PHONE_TABLE[0].features;

    const cOff = pid * 32;
    for (let k = 0; k < 32; k++) inFrame[k] = m.curEmb[cOff + k];
    const pOff = prevPid * 16;
    for (let k = 0; k < 16; k++) inFrame[32 + k] = m.prevEmb[pOff + k];
    const nOff = nextPid * 16;
    for (let k = 0; k < 16; k++) inFrame[48 + k] = m.nextEmb[nOff + k];
    for (let k = 0; k < ARTICULATORY_FEATURE_DIM; k++) inFrame[64 + k] = artic[k];
    inFrame[87] = logD;
    inFrame[88] = p.isWordStart ? 1 : 0;
    inFrame[89] = p.isWordEnd ? 1 : 0;
    inFrame[90] = p.isPhraseFinal ? 1 : 0;
    inFrame[94] = vFeat;

    for (let f = p.startFrame; f < p.endFrame && f < T; f++) {
      const rel = (f - p.startFrame) / Math.max(1, durF - 1);
      const uttRel = f * invTMinus1;
      inFrame[82] = rel;
      inFrame[83] = Math.sin(Math.PI * rel);
      inFrame[84] = Math.cos(Math.PI * rel);
      inFrame[85] = Math.min(1, (f - p.startFrame) / 6);
      inFrame[86] = Math.min(1, (p.endFrame - 1 - f) / 6);
      inFrame[91] = uttRel;
      inFrame[92] = Math.sin(Math.PI * uttRel);
      inFrame[93] = Math.cos(Math.PI * uttRel);

      const xOff = f * D;
      matVecAdd(inFrame, 0, m.acInProjW, m.acInProjB, IN_DIM, D, x, xOff);
      rmsNormFrame(x, xOff, m.acInNormG, D, x, xOff);
      for (let d = 0; d < D; d++) {
        const v = x[xOff + d];
        x[xOff + d] = v * sigmoid(v);
      }
    }
  }

  // 6 Multi-Scale Voice-FiLM ConvNeXt-GLU Blocks
  runConvNeXtBlocks(x, T, D, m.acBlocks, voiceIdx);

  // Bidirectional GRU (exact PyTorch GRU equations)
  const H3 = H * 3;
  const H2 = H * 2;
  const gruOut = new Float32Array(T * H2);
  const hState = new Float32Array(H);
  const gi = new Float32Array(H3);
  const gh = new Float32Array(H3);

  hState.fill(0);
  for (let t = 0; t < T; t++) {
    matVecAdd(x, t * D, m.gruWihF, m.gruBihF, D, H3, gi, 0);
    matVecAdd(hState, 0, m.gruWhhF, m.gruBhhF, H, H3, gh, 0);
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
    matVecAdd(x, t * D, m.gruWihB, m.gruBihB, D, H3, gi, 0);
    matVecAdd(hState, 0, m.gruWhhB, m.gruBhhB, H, H3, gh, 0);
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
  const outFrame = new Float32Array(PROGRAMMATIC_TTS_AC_OUT_DIM);
  const mel80 = new Float32Array(T * N_MEL);
  const f0Hz = new Float32Array(T);
  const vuv = new Float32Array(T);

  for (let t = 0; t < T; t++) {
    const xOff = t * D;
    matVecAdd(gruOut, t * H2, m.gruProjW, m.gruProjB, H2, D, projFrame, 0);
    for (let d = 0; d < D; d++) x[xOff + d] += projFrame[d];
    rmsNormFrame(x, xOff, m.gruNormG, D, x, xOff);
    rmsNormFrame(x, xOff, m.acOutNormG, D, projFrame, 0);
    matVecAdd(projFrame, 0, m.acOutHeadW, m.acOutHeadB, D, PROGRAMMATIC_TTS_AC_OUT_DIM, outFrame, 0);

    const melOff = t * N_MEL;
    for (let b = 0; b < N_MEL; b++) {
      mel80[melOff + b] = outFrame[b] * m.melStd[b] + m.melMean[b];
    }
    const rawHz = Math.exp(outFrame[N_MEL] * LOG_F0_SCALE + LOG_F0_CENTER);
    f0Hz[t] = Math.max(60, Math.min(460, rawHz));
    vuv[t] = sigmoid(outFrame[N_MEL + 1]);
  }

  return { mel80, f0Hz, vuv };
}

// ============================================================================
// Stage 2: Real-Time Programmatic Articulation Modulator on 80-Mel & F0
// ============================================================================

function applyArticulationModulation(
  pred: AcousticPredictionV2,
  blueprint: SanskritAcousticBlueprint,
  cfg: SanskritArticulationConfig,
  prosodyStyle: ProgrammaticProsodyStyle
): AcousticPredictionV2 {
  const T = blueprint.totalFrames;
  const mel80 = pred.mel80;
  const vuv = pred.vuv;
  const f0Hz = new Float32Array(T);

  // 1. Gently 3-tap smooth predicted natural human F0 to eliminate single-frame quantization steps
  const smoothPredF0 = new Float32Array(T);
  for (let t = 0; t < T; t++) {
    const fL = pred.f0Hz[Math.max(0, t - 1)];
    const fC = pred.f0Hz[t];
    const fR = pred.f0Hz[Math.min(T - 1, t + 1)];
    smoothPredF0[t] = 0.2 * fL + 0.6 * fC + 0.2 * fR;
  }

  // Compute voiced median of predicted F0 (for smooth relative anchoring in Vedic Chant mode)
  const voicedF0List: number[] = [];
  for (let t = 0; t < T; t++) {
    if (vuv[t] > 0.5) voicedF0List.push(smoothPredF0[t]);
  }
  voicedF0List.sort((a, b) => a - b);
  const medPredF0 =
    voicedF0List.length > 0 ? voicedF0List[Math.floor(voicedF0List.length / 2)] : 165;

  const retroDelta = cfg.retroflexDepth - 1.0;
  const aspDelta = cfg.aspirationStrength - 1.0;
  const breathyDelta = cfg.breathyStrength - 1.0;
  const sibDelta = cfg.sibilantClarity - 1.0;
  const nasalDelta = cfg.anusvaraResonance - 1.0;
  const shortADelta = cfg.inherentAClarity - 1.0;
  const brightTilt = Math.max(-0.35, Math.min(0.35, cfg.timbreBrightness));

  for (let pi = 0; pi < blueprint.phones.length; pi++) {
    const p: PlannedPhone = blueprint.phones[pi];
    const meta = SANSKRIT_PHONE_TABLE[p.phoneId];
    const durF = Math.max(1, p.durationFrames);

    for (let f = p.startFrame; f < p.endFrame && f < T; f++) {
      const rel = (f - p.startFrame) / Math.max(1, durF - 1);
      const melOff = f * N_MEL;

      // Clean utterance-edge & long-danda silence gating (-75 dB floor)
      if (p.symbol === 'sil' || (p.symbol === 'sp' && durF >= 8)) {
        vuv[f] = 0;
        for (let b = 0; b < N_MEL; b++) mel80[melOff + b] = Math.min(mel80[melOff + b], -10.5);
      } else {
        // Voiceless aspirates (kh/ch/ṭh/th/ph) & Visarga (ḥ): zero-centered VOT/breath boost
        if (meta.aspirated && !meta.breathy && Math.abs(aspDelta) > 0.01) {
          const env = meta.isStop
            ? rel >= 0.25
              ? Math.sin(Math.PI * Math.min(1, (rel - 0.25) / 0.75))
              : 0
            : Math.sin(Math.PI * rel);
          if (env > 0) {
            for (let b = 28; b < 72; b++) mel80[melOff + b] += aspDelta * 0.45 * env;
            if (aspDelta > 0) vuv[f] = Math.max(0, vuv[f] - aspDelta * 0.16 * env);
          }
        }

        // 3-way Sanskrit sibilant spectral separation (s dental / ś palatal / ṣ retroflex)
        if (meta.isFricative && !meta.voiced && p.symbol !== 'ḥ' && Math.abs(sibDelta) > 0.01) {
          const env = Math.sin(Math.PI * rel);
          if (p.symbol === 's') {
            for (let b = 56; b < 78; b++) mel80[melOff + b] += sibDelta * 0.42 * env;
            for (let b = 20; b < 40; b++) mel80[melOff + b] -= sibDelta * 0.18 * env;
          } else if (p.symbol === 'ś') {
            for (let b = 42; b < 60; b++) mel80[melOff + b] += sibDelta * 0.42 * env;
            for (let b = 64; b < 78; b++) mel80[melOff + b] -= sibDelta * 0.16 * env;
          } else if (p.symbol === 'ṣ') {
            for (let b = 31; b < 48; b++) mel80[melOff + b] += sibDelta * 0.46 * env;
            for (let b = 60; b < 78; b++) mel80[melOff + b] -= sibDelta * 0.20 * env;
          }
        }

        // Voiced breathy aspirates (gh/jh/ḍh/dh/bh) & voiced h: authentic silky glottal breath
        if (meta.breathy && Math.abs(breathyDelta) > 0.01) {
          const breathEnv = meta.isStop ? Math.max(0, (rel - 0.3) / 0.7) : Math.sin(Math.PI * rel);
          for (let b = 28; b < 62; b++) mel80[melOff + b] += breathyDelta * 0.28 * breathEnv;
          if (breathyDelta > 0) vuv[f] = Math.max(0.25, vuv[f] - breathyDelta * 0.15 * breathEnv);
        }

        // Anusvāra & nasal coda warmth (220..520 Hz nasal murmur, Mel80 bins 5..15)
        if (meta.isNasal && Math.abs(nasalDelta) > 0.01) {
          const nEnv = Math.sin(Math.PI * Math.min(1, rel * 1.15));
          for (let b = 5; b <= 15; b++) mel80[melOff + b] += nasalDelta * 0.30 * nEnv;
          if (p.isSacredBija || p.isWordEnd) {
            for (let b = 0; b < 24; b++) mel80[melOff + b] += nasalDelta * 0.14 * nEnv;
          }
        }

        // Word-final inherent short `a` retention clarity
        if (p.symbol === 'a' && p.isWordEnd && !p.isVisargaEcho && Math.abs(shortADelta) > 0.01) {
          const aEnv = Math.sin(Math.PI * Math.min(1, rel));
          for (let b = 10; b <= 34; b++) mel80[melOff + b] += shortADelta * 0.25 * aEnv;
        }

        // Retroflex F3 lowering / depression signature (ṭ/ṭh/ḍ/ḍh/ṇ/ṣ/ṛ/ṝ)
        if (meta.place === 'retroflex' && Math.abs(retroDelta) > 0.01) {
          const rEnv = Math.sin(Math.PI * rel);
          for (let b = 26; b <= 34; b++) mel80[melOff + b] += retroDelta * 0.26 * rEnv;
          for (let b = 36; b <= 45; b++) mel80[melOff + b] -= retroDelta * 0.30 * rEnv;
        }

        // Graceful classical Visarga echoed half-vowel scaling
        if (p.isVisargaEcho) {
          const echoShift = Math.log(Math.max(0.25, p.energyScale));
          for (let b = 0; b < N_MEL; b++) mel80[melOff + b] += echoShift;
          vuv[f] = Math.min(vuv[f], 0.62);
        }

        // Global timbre warmth/brightness spectral tilt
        if (Math.abs(brightTilt) > 0.005) {
          for (let b = 0; b < N_MEL; b++) {
            const normB = b / (N_MEL - 1) - 0.35;
            mel80[melOff + b] += brightTilt * normB * 1.35;
          }
        }
      }

      // F0 selection:
      // - Natural & Hall: 100% FULL predicted human speaker intonation (zero robotic flat pitch!)
      // - Vedic Chant: Smoothly anchors pitch onto 136.1 Hz / 204.15 Hz Cosmic Sa with natural 25% micro-prosody
      if (prosodyStyle === 'vedic-chant') {
        const microRatio = Math.pow(smoothPredF0[f] / Math.max(60, medPredF0), 0.26);
        f0Hz[f] = Math.max(65, Math.min(440, blueprint.f0ContourHz[f] * microRatio));
      } else {
        f0Hz[f] = smoothPredF0[f];
      }
    }
  }

  return { mel80, f0Hz, vuv };
}

// ============================================================================
// Stage 3: Pure-TypeScript GAN-Trained HN-Vocos Neural iSTFT Vocoder (24 kHz)
// ============================================================================

function synthesizeHNVocos24k(
  mel80: Float32Array,
  f0Hz: Float32Array,
  vuv: Float32Array,
  voice: 'male' | 'female',
  T: number
): Float32Array {
  const m = getUnpackedModel();
  const D = PROGRAMMATIC_TTS_VOC_DIM;
  const voiceIdx = voice === 'female' ? 1 : 0;
  const vFeat = voiceIdx === 1 ? 1.0 : -1.0;

  // 1. Run HNVocosNet ConvNeXt-GLU backbone (T x 83 -> T x D)
  const VOC_IN = N_MEL + 3; // 83
  const inFrame = new Float32Array(VOC_IN);
  const x = new Float32Array(T * D);

  for (let t = 0; t < T; t++) {
    const melOff = t * N_MEL;
    for (let b = 0; b < N_MEL; b++) {
      inFrame[b] = (mel80[melOff + b] - m.melMean[b]) / m.melStd[b];
    }
    const fClamped = Math.max(55, Math.min(500, f0Hz[t]));
    inFrame[N_MEL] = (Math.log(fClamped) - LOG_F0_CENTER) / LOG_F0_SCALE;
    inFrame[N_MEL + 1] = vuv[t];
    inFrame[N_MEL + 2] = vFeat;

    const xOff = t * D;
    matVecAdd(inFrame, 0, m.vocInProjW, m.vocInProjB, VOC_IN, D, x, xOff);
    rmsNormFrame(x, xOff, m.vocInNormG, D, x, xOff);
    for (let d = 0; d < D; d++) {
      const v = x[xOff + d];
      x[xOff + d] = v * sigmoid(v);
    }
  }

  runConvNeXtBlocks(x, T, D, m.vocBlocks, voiceIdx);

  // 2. Generate continuous-phase Schroeder-dispersed harmonic excitation h[n] & white noise w[n]
  const L = T * HOP_24K;
  const hWav = new Float32Array(L);
  const wWav = new Float32Array(L);

  // Deterministic xorshift32 + Box-Muller Gaussian PRNG for silky continuous noise
  let rngState = 0x51a7c3d9;
  const nextRandNorm = (): number => {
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

  let phi = 0;
  const twoPiOverSr = (2 * Math.PI) / PROGRAMMATIC_NATIVE_SR;
  const jW1 = (2 * Math.PI * 11.7) / PROGRAMMATIC_NATIVE_SR;
  const jW2 = (2 * Math.PI * 27.3) / PROGRAMMATIC_NATIVE_SR;
  const invHop = 1 / HOP_24K;
  const tMax = T - 1;

  for (let n = 0; n < L; n++) {
    // Exact PyTorch F.interpolate(mode='linear', align_corners=False) coordinate mapping
    const pos = (n + 0.5) * invHop - 0.5;
    let f0s: number;
    let vuvs: number;
    if (pos <= 0) {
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

    const jitter = 1.0 + 0.0022 * Math.sin(jW1 * n) + 0.0014 * Math.sin(jW2 * n);
    const f0j = f0s * jitter;
    phi += twoPiOverSr * f0j;
    if (phi > 6.283185307179586) phi -= 6.283185307179586;

    if (vuvs > 1e-4) {
      // Exact Chebyshev/rotation recurrence for 60 Schroeder-dispersed harmonics (zero trig inside loop!)
      const c1 = Math.cos(phi);
      const s1 = Math.sin(phi);
      let cm = c1;
      let sm = s1;
      let sum = 0;
      let normSq = 0;
      for (let mIdx = 0; mIdx < N_HARMONICS; mIdx++) {
        const hz = f0j * (mIdx + 1);
        if (hz >= 11800) break;
        let aa = 1.0;
        if (hz > 10600) aa = (11800 - hz) / 1200;
        const ew = HARM_WEIGHTS[mIdx] * aa;
        sum += ew * (cm * HARM_COS_PSI[mIdx] - sm * HARM_SIN_PSI[mIdx]);
        normSq += ew * ew;
        const nextC = cm * c1 - sm * s1;
        const nextS = sm * c1 + cm * s1;
        cm = nextC;
        sm = nextS;
      }
      hWav[n] = (sum / Math.sqrt(0.5 * normSq + 1e-6)) * vuvs;
    }
    wWav[n] = nextRandNorm();
  }

  // 3. Center-reflect-pad hWav & wWav by FFT_N/2 = 512 (exact torch.stft center=True, pad_mode='reflect')
  const pad = FFT_N >> 1;
  const padLen = L + FFT_N;
  const hPad = new Float64Array(padLen);
  const wPad = new Float64Array(padLen);
  for (let i = 0; i < L; i++) {
    hPad[pad + i] = hWav[i];
    wPad[pad + i] = wWav[i];
  }
  const lLast = L - 1;
  for (let k = 0; k < pad; k++) {
    const lSrc = Math.min(lLast, k + 1);
    const rSrc = Math.max(0, lLast - 1 - k);
    hPad[pad - 1 - k] = hWav[lSrc];
    wPad[pad - 1 - k] = wWav[lSrc];
    hPad[pad + L + k] = hWav[rSrc];
    wPad[pad + L + k] = wWav[rSrc];
  }

  // 4. Per-frame complex neural STFT filtering + exact periodic-Hann iSTFT overlap-add!
  const HEAD_OUT = HALF_N + N_NOISE_KNOTS + N_PHASE_KNOTS * 2; // 769
  const normBuf = new Float32Array(D);
  const headBuf = new Float32Array(HEAD_OUT);
  const ampH = new Float64Array(HALF_N);
  const ampN = new Float64Array(HALF_N);
  const cosH = new Float64Array(HALF_N);
  const sinH = new Float64Array(HALF_N);

  const reH = new Float64Array(FFT_N);
  const imH = new Float64Array(FFT_N);
  const reW = new Float64Array(FFT_N);
  const imW = new Float64Array(FFT_N);
  const outBuf = new Float64Array(padLen);
  const winSqBuf = new Float64Array(padLen);

  const phOff = HALF_N + N_NOISE_KNOTS;
  const phSinOff = phOff + N_PHASE_KNOTS;

  for (let tf = 0; tf <= T; tf++) {
    // Replicate final frame T-1 for STFT frame tf === T (exact match with pad_last in PyTorch!)
    const srcF = tf < T ? tf : T - 1;
    if (tf < T) {
      rmsNormFrame(x, srcF * D, m.vocOutNormG, D, normBuf, 0);
      matVecAdd(normBuf, 0, m.vocOutHeadW, m.vocOutHeadB, D, HEAD_OUT, headBuf, 0);

      const melOff = srcF * N_MEL;
      for (let k = 0; k < HALF_N; k++) {
        // Mel80 -> 513 skip-base
        const mi = MEL80_IDX[k];
        const mf = MEL80_FRAC[k];
        const baseLog = mel80[melOff + mi] * (1 - mf) + mel80[melOff + mi + 1] * mf;

        // 1. Harmonic magnitude filter
        let lh = baseLog + headBuf[k];
        if (lh < -12) lh = -12;
        else if (lh > 6) lh = 6;
        ampH[k] = Math.exp(lh);

        // 2. Continuous noise magnitude filter (128 Mel knots -> 513)
        const ni = NOISE128_IDX[k];
        const nf = NOISE128_FRAC[k];
        const dn = headBuf[HALF_N + ni] * (1 - nf) + headBuf[HALF_N + ni + 1] * nf;
        let ln = baseLog + dn;
        if (ln < -12) ln = -12;
        else if (ln > 6) ln = 6;
        ampN[k] = Math.exp(ln);

        // 3. Learned smooth vocal-tract & glottal phase rotation (64 knots -> 513, unit complex)
        const piK = PHASE64_IDX[k];
        const pfK = PHASE64_FRAC[k];
        const ck = headBuf[phOff + piK] * (1 - pfK) + headBuf[phOff + piK + 1] * pfK;
        const sk = headBuf[phSinOff + piK] * (1 - pfK) + headBuf[phSinOff + piK + 1] * pfK;
        const invNorm = 1 / Math.sqrt(ck * ck + sk * sk + 1e-6);
        cosH[k] = ck * invNorm;
        sinH[k] = sk * invNorm;
      }
    }

    // Windowed FFT of harmonic excitation & noise excitation at frame tf
    const frameStart = tf * HOP_24K;
    for (let n = 0; n < FFT_N; n++) {
      const wn = HANN_1024[n];
      reH[n] = hPad[frameStart + n] * wn;
      imH[n] = 0;
      reW[n] = wPad[frameStart + n] * wn;
      imW[n] = 0;
    }
    fft1024InPlace(reH, imH, false);
    fft1024InPlace(reW, imW, false);

    // Complex neural filtering: Y = ampH * (H * e^{i theta}) + ampN * W (Hermitian symmetric!)
    reH[0] = (ampH[0] * (reH[0] * cosH[0] - imH[0] * sinH[0]) + ampN[0] * reW[0]) * INV_WIN_L2;
    imH[0] = 0;
    reH[HALF_N - 1] =
      (ampH[HALF_N - 1] * (reH[HALF_N - 1] * cosH[HALF_N - 1] - imH[HALF_N - 1] * sinH[HALF_N - 1]) +
        ampN[HALF_N - 1] * reW[HALF_N - 1]) *
      INV_WIN_L2;
    imH[HALF_N - 1] = 0;

    for (let k = 1; k < HALF_N - 1; k++) {
      const hr = reH[k] * INV_WIN_L2;
      const hi = imH[k] * INV_WIN_L2;
      const wr = reW[k] * INV_WIN_L2;
      const wi = imW[k] * INV_WIN_L2;
      const ah = ampH[k];
      const an = ampN[k];
      const ch = cosH[k];
      const sh = sinH[k];
      const yr = ah * (hr * ch - hi * sh) + an * wr;
      const yi = ah * (hr * sh + hi * ch) + an * wi;
      reH[k] = yr;
      imH[k] = yi;
      reH[FFT_N - k] = yr;
      imH[FFT_N - k] = -yi;
    }

    // IFFT + periodic Hann synthesis window overlap-add
    fft1024InPlace(reH, imH, true);
    for (let n = 0; n < FFT_N; n++) {
      outBuf[frameStart + n] += reH[n] * HANN_1024[n];
      winSqBuf[frameStart + n] += HANN_1024_SQ[n];
    }
  }

  // Extract center [pad .. pad + L) normalized by exact window-squared COLA envelope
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

  // 55 Hz 2nd-order Butterworth HPF + measure peak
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

  // Smooth 10ms fade-in & 18ms fade-out
  const fadeIn = Math.min(480, Math.floor(n48 / 8));
  for (let i = 0; i < fadeIn; i++) {
    out[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeIn - 1)));
  }
  const fadeOut = Math.min(864, Math.floor(n48 / 6));
  const fStart = n48 - fadeOut;
  for (let i = 0; i < fadeOut; i++) {
    out[fStart + i] *= 0.5 * (1 + Math.cos((Math.PI * i) / Math.max(1, fadeOut - 1)));
  }

  // -1.0 dBFS studio peak normalization (with gentle ceiling protection)
  if (peak > 1e-4) {
    const normGain = Math.min(4.0, PEAK_TARGET_LINEAR / peak);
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
  const prosodyStyle: ProgrammaticProsodyStyle = opts.prosodyStyle ?? 'natural';
  const cfg: SanskritArticulationConfig = {
    ...DEFAULT_SANSKRIT_ARTICULATION,
    ...(opts.articulation ?? {}),
  };

  const blueprint = planSanskritUtterance(iastOrText, {
    voice,
    rate: opts.rate ?? 1.0,
    prosodyStyle,
    articulation: cfg,
    isSingleSyllable: opts.isSingleSyllable,
    syllables: opts.syllables,
  });

  const rawPred = predictAcousticFeatures(blueprint, voice);
  const mod = applyArticulationModulation(rawPred, blueprint, cfg, prosodyStyle);
  const pcm24k = synthesizeHNVocos24k(mod.mel80, mod.f0Hz, mod.vuv, voice, blueprint.totalFrames);
  const pcm48kMono = master24kTo48k(pcm24k);

  let channels: Float32Array[] = [pcm48kMono];
  let durationSec = pcm48kMono.length / PROGRAMMATIC_TARGET_SR;

  if (prosodyStyle === 'hall') {
    const resonant = renderNeuralResonanceStereoPcm(pcm48kMono, {
      sampleRate: PROGRAMMATIC_TARGET_SR,
      voice,
      variant: 'hall',
      timings: blueprint.syllableTimings.map((st, idx) => ({
        syl: {
          weight: blueprint.syllables[idx]?.weight ?? 'laghu',
          iast: blueprint.syllables[idx]?.iast ?? '',
          vowel: blueprint.syllables[idx]?.vowel ?? 'a',
        },
        startSec: st.startSec,
        endSec: st.endSec,
      })),
      includeOpeningBell: opts.includeOpeningBell ?? !opts.isSingleSyllable,
      tailSec: opts.isSingleSyllable ? 0.25 : 0.42,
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
    blueprint,
    synthesisMs: Math.max(0, t1 - t0),
  };
}

/**
 * Recognition -> Synthesis Mutual Synergy Helper:
 * Translates diagnosed `PronunciationIssue[]` from `ProgrammaticPhoneRecognizer` / `PronunciationScorer`
 * into an automatically boosted `SanskritArticulationConfig` so coaching audition emphasizes the exact
 * classical Sanskrit phonetic distinctions the practitioner missed!
 */
export function buildCoachingArticulationForIssues(
  issues: readonly PronunciationIssue[],
  base: Partial<SanskritArticulationConfig> = {}
): SanskritArticulationConfig {
  const cfg: SanskritArticulationConfig = {
    ...DEFAULT_SANSKRIT_ARTICULATION,
    ...base,
  };
  for (const iss of issues) {
    if (iss.kind === 'retroflex') {
      cfg.retroflexDepth = Math.max(cfg.retroflexDepth, 1.48);
      cfg.sibilantClarity = Math.max(cfg.sibilantClarity, 1.32);
    } else if (iss.kind === 'aspiration-missing') {
      const exp = (iss.expected || '').toLowerCase();
      if (/^(gh|jh|ḍh|dh|bh|h)$/.test(exp)) {
        cfg.breathyStrength = Math.max(cfg.breathyStrength, 1.46);
      } else {
        cfg.aspirationStrength = Math.max(cfg.aspirationStrength, 1.48);
      }
    } else if (iss.kind === 'length-short') {
      cfg.vowelLengthRatio = Math.max(cfg.vowelLengthRatio, 2.38);
    } else if (iss.kind === 'substitution' || iss.kind === 'voicing') {
      cfg.inherentAClarity = Math.max(cfg.inherentAClarity, 1.2);
      cfg.sibilantClarity = Math.max(cfg.sibilantClarity, 1.25);
    }
  }
  return cfg;
}

export { FRAME_HOP_SEC, SANSKRIT_PHONE_COUNT };
