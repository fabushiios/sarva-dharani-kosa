/**
 * src/services/audio/programmaticHanSynthCore.ts
 *
 * Self-contained, zero-dynamic-import Native Matcha-OT-CFM + Vocos-16kHz -> 48 kHz
 * synthesis core safe for single-file Web Worker bundling (`programmaticHanWorker.ts`).
 *
 * Takes an already-computed `BuddhistG2pResult` (produced in <0.2ms on the main thread
 * or in `programmaticHanTts.ts`) so the Web Worker NEVER duplicates `buddhistG2p.ts` or
 * the 162 KB `unihanTonedPinyin.ts` table.
 */

import type { BuddhistG2pResult } from '../../core/chinese/buddhistG2p';
import {
  HAN_ARTICULATION_PRESETS,
  clampHanArticulationConfig,
  planHanUtterance,
  type HanAcousticPlan,
  type HanArticulationConfig,
  type HanArticulationPresetId,
  type PlannedHanCharTiming,
} from '../../core/chinese/hanPhoneticBlueprint';
import {
  HAN_MATCHA_HOP_LENGTH,
  HAN_MATCHA_SAMPLE_RATE,
  ensureNativeHanMatchaLoaded,
  isNativeHanMatchaLoaded,
  runNativeHanMatchaInference,
} from './nativeHanMatchaEngine';
import { renderNeuralResonanceStereoPcm } from './neuralResonanceDsp';

export const PROGRAMMATIC_HAN_NATIVE_SR = HAN_MATCHA_SAMPLE_RATE; // 16000
export const PROGRAMMATIC_HAN_TARGET_SR = 48000;
const UPSAMPLE_FACTOR = 3; // exact integer 16000 * 3 = 48000
const FRAME_SEC_16K = HAN_MATCHA_HOP_LENGTH / PROGRAMMATIC_HAN_NATIVE_SR; // 0.016s
const ONSET_PAD_48K = 480; // 10 ms clean silence onset pad @ 48 kHz
const PEAK_TARGET_LINEAR = 0.8912509381337456; // -1.0 dBFS
const MAX_TOKENS_PER_CHUNK = 36;

export type ProgrammaticHanAudioStyle = 'broadcast-pure' | 'solemn-chant' | 'hall-resonance';

export interface ProgrammaticHanSynthesisOptions {
  /** Playback rate multiplier (1.0 = normal, 0.85 = slower, 1.15 = brisk) */
  rate?: number;
  /** Whether Tang Esoteric / Dhāraṇī mantra审音 mode is active */
  isMantraContext?: boolean;
  /** Acoustic rendering style (`broadcast-pure`, `solemn-chant`, `hall-resonance`) */
  style?: ProgrammaticHanAudioStyle;
  /** Articulation preset baseline */
  preset?: HanArticulationPresetId;
  /** Fine-grained white-box articulation overrides */
  articulation?: Partial<HanArticulationConfig>;
  /** Optional deterministic seed override */
  seed?: number;
}

export interface ProgrammaticHanSynthesisResult {
  /** Mono `[pcm48k]` or stereo `[left48k, right48k]` (for `hall-resonance`) at 48,000 Hz */
  channels: Float32Array[];
  /** Always-available clean mono 48 kHz PCM (for direct WAV export or dry mixing) */
  pcm48k: Float32Array;
  sampleRate: number;
  durationSec: number;
  g2p: BuddhistG2pResult;
  charTimings: PlannedHanCharTiming[];
  synthesisMs: number;
}

// ============================================================================
// Exact 3x Integer Kaiser-Windowed Polyphase FIR Upsampler (16 kHz -> 48 kHz)
// ============================================================================

function besselI0(x: number): number {
  let sum = 1.0;
  let term = 1.0;
  const halfX = x * 0.5;
  for (let k = 1; k <= 24; k++) {
    term *= (halfX * halfX) / (k * k);
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

const POLYPHASE_3X = (() => {
  const halfTaps = 8; // 16 taps per fractional phase
  const beta = 7.2;
  const denom = besselI0(beta);

  const buildBranch = (frac: number): Float64Array => {
    const w = new Float64Array(halfTaps * 2);
    let sum = 0;
    for (let k = 0; k < halfTaps * 2; k++) {
      const m = k - (halfTaps - 1); // -7 .. +8
      const d = m - frac;
      const sinc = Math.abs(d) < 1e-9 ? 1.0 : Math.sin(Math.PI * d) / (Math.PI * d);
      const r = d / halfTaps;
      const win = Math.abs(r) >= 1.0 ? 0.0 : besselI0(beta * Math.sqrt(1.0 - r * r)) / denom;
      w[k] = sinc * win;
      sum += w[k];
    }
    for (let k = 0; k < w.length; k++) w[k] /= sum;
    return w;
  };

  return {
    halfTaps,
    p1: buildBranch(1.0 / 3.0),
    p2: buildBranch(2.0 / 3.0),
  };
})();

export function upsample16kTo48kPolyphase(pcm16k: Float32Array): Float32Array {
  const n = pcm16k.length;
  if (n === 0) return new Float32Array(0);
  const out = new Float32Array(n * UPSAMPLE_FACTOR);
  const { halfTaps, p1, p2 } = POLYPHASE_3X;
  const taps = halfTaps * 2;
  const tapOffset = halfTaps - 1;

  for (let i = 0; i < n; i++) {
    const o = i * 3;
    out[o] = pcm16k[i];

    let s1 = 0.0;
    let s2 = 0.0;
    if (i >= tapOffset && i + halfTaps < n) {
      const base = i - tapOffset;
      for (let k = 0; k < taps; k++) {
        const v = pcm16k[base + k];
        s1 += v * p1[k];
        s2 += v * p2[k];
      }
    } else {
      for (let k = 0; k < taps; k++) {
        let idx = i - tapOffset + k;
        if (idx < 0) idx = 0;
        else if (idx >= n) idx = n - 1;
        const v = pcm16k[idx];
        s1 += v * p1[k];
        s2 += v * p2[k];
      }
    }
    out[o + 1] = s1;
    out[o + 2] = s2;
  }
  return out;
}

// ============================================================================
// Transparent 48 kHz Studio Broadcast EQ & Mastering Chain
// ============================================================================

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

const HPF_60_48K: BiquadCoeffs = (() => {
  const w0 = (2 * Math.PI * 60) / PROGRAMMATIC_HAN_TARGET_SR;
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

function makeLowShelf48k(freqHz: number, gainDb: number): BiquadCoeffs {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * freqHz) / PROGRAMMATIC_HAN_TARGET_SR;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) * 0.5 * Math.sqrt(2);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
  return {
    b0: (A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha)) / a0,
    b1: (2 * A * (A - 1 - (A + 1) * cosW0)) / a0,
    b2: (A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha)) / a0,
    a1: (-2 * (A - 1 + (A + 1) * cosW0)) / a0,
    a2: (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha) / a0,
  };
}

function makePeakingEq48k(freqHz: number, q: number, gainDb: number): BiquadCoeffs {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * freqHz) / PROGRAMMATIC_HAN_TARGET_SR;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosW0) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha / A) / a0,
  };
}

function applyBiquadInPlace(x: Float32Array, c: BiquadCoeffs): void {
  let z1 = 0.0;
  let z2 = 0.0;
  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < x.length; i++) {
    const inp = x[i];
    const out = b0 * inp + z1;
    z1 = b1 * inp - a1 * out + z2;
    z2 = b2 * inp - a2 * out;
    x[i] = out;
  }
}

function masterBroadcast48k(pcm16k: Float32Array, cfg: HanArticulationConfig): Float32Array {
  if (pcm16k.length === 0) return new Float32Array(0);
  const up = upsample16kTo48kPolyphase(pcm16k);

  const out = new Float32Array(ONSET_PAD_48K + up.length);
  out.set(up, ONSET_PAD_48K);

  applyBiquadInPlace(out, HPF_60_48K);
  if (Math.abs(cfg.warmthDb) >= 0.05) {
    applyBiquadInPlace(out, makeLowShelf48k(220, cfg.warmthDb));
  }
  if (Math.abs(cfg.presenceDb) >= 0.05) {
    applyBiquadInPlace(out, makePeakingEq48k(3400, 1.15, cfg.presenceDb));
  }

  const fadeInN = Math.min(144, up.length >> 2);
  for (let i = 0; i < fadeInN; i++) {
    out[ONSET_PAD_48K + i] *= i / fadeInN;
  }
  const fadeOutN = Math.min(480, up.length >> 2);
  const tailStart = out.length - fadeOutN;
  for (let i = 0; i < fadeOutN; i++) {
    out[tailStart + i] *= (fadeOutN - 1 - i) / fadeOutN;
  }

  let peak = 1e-6;
  for (let i = 0; i < out.length; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  const gain = PEAK_TARGET_LINEAR / peak;
  for (let i = 0; i < out.length; i++) {
    out[i] *= gain;
  }
  return out;
}

interface PlanChunk {
  tokenIds: number[];
  g2pTokenIndices: number[];
  durationMultipliers: number[];
  roles: HanAcousticPlan['roles'];
}

function splitPlanIntoChunks(plan: HanAcousticPlan): PlanChunk[] {
  const n = plan.tokenIds.length;
  if (n <= MAX_TOKENS_PER_CHUNK) {
    return [
      {
        tokenIds: plan.tokenIds,
        g2pTokenIndices: plan.g2pTokenIndices,
        durationMultipliers: plan.durationMultipliers,
        roles: plan.roles,
      },
    ];
  }

  const chunks: PlanChunk[] = [];
  let start = 0;
  while (start < n) {
    let end = Math.min(n, start + MAX_TOKENS_PER_CHUNK);
    if (end < n) {
      let punctSplit = -1;
      for (let k = end - 1; k >= start + Math.max(8, MAX_TOKENS_PER_CHUNK - 14); k--) {
        if (plan.roles[k] === 'punct-comma' || plan.roles[k] === 'punct-period') {
          punctSplit = k + 1;
          break;
        }
      }
      if (punctSplit > start) end = punctSplit;
    }
    chunks.push({
      tokenIds: plan.tokenIds.slice(start, end),
      g2pTokenIndices: plan.g2pTokenIndices.slice(start, end),
      durationMultipliers: plan.durationMultipliers.slice(start, end),
      roles: plan.roles.slice(start, end),
    });
    start = end;
  }
  return chunks;
}

const DIPHTHONG_OR_NASAL_FINAL_RE =
  /(ang|eng|ing|ong|ian|uan|uang|iao|uai|ai|ei|ao|ou|an|en|in|un)[1-5]?$/;

interface AlignedChunkResult {
  trimmedAudio: Float32Array;
  timings: Array<{ tokenIdx: number; startSec: number; endSec: number }>;
}

/**
 * Acoustic-Locked Viterbi Syllable Aligner & Smart Silence Trimmer.
 *
 * Matcha-Icefall-ZH-EN uses unsupervised MAS + full-context UNet, so its internal
 * `DurationPredictor` routinely dumps leading/trailing silence onto the first/last 2 tokens
 * and collapses 3–4 spoken syllables onto a single middle token (causing karaoke highlight
 * to freeze for 500–850 ms and then rush through silence).
 *
 * This aligner reads the *actual* synthesized 16 kHz waveform & 80-band log-mel spectrogram:
 *  1. Detects true voiced + fricative speech bounds `[speechStart, speechEnd]`, preserving
 *     48 ms natural consonant lead-in and 80 ms release tail while trimming dead padding.
 *  2. Locks internal comma/period pauses to real acoustic silence valleys between sub-phrases.
 *  3. Runs exact Viterbi DP inside each voiced sub-phrase to snap character boundaries onto
 *     real inter-syllable energy dips and spectral-flux onsets within physiological bounds.
 */
function alignChunkToAcousticEnvelope(
  audio: Float32Array,
  mel: Float32Array,
  totalFrames: number,
  g2p: BuddhistG2pResult,
  ch: PlanChunk
): AlignedChunkResult {
  const hop = HAN_MATCHA_HOP_LENGTH;
  const T = Math.max(1, totalFrames);
  const hasMel = mel.length >= 80 * T;

  // 1. Per-frame waveform RMS, high-band fricative activity, and speech-band spectral flux
  const rms = new Float32Array(T);
  const flux = new Float32Array(T);
  const speechActivity = new Float32Array(T);
  let peakRms = 1e-6;
  let minHiMel = 1e9;
  let maxHiMel = -1e9;
  const hiMel = new Float32Array(T);

  for (let f = 0; f < T; f++) {
    const s0 = f * hop;
    const s1 = Math.min(audio.length, s0 + hop);
    let e = 0;
    for (let k = s0; k < s1; k++) {
      const v = audio[k];
      e += v * v;
    }
    const r = s1 > s0 ? Math.sqrt(e / (s1 - s0)) : 0;
    rms[f] = r;
    if (r > peakRms) peakRms = r;

    if (hasMel) {
      let hiSum = 0;
      for (let b = 20; b <= 68; b++) {
        hiSum += mel[b * T + f];
      }
      const hm = hiSum / 49;
      hiMel[f] = hm;
      if (hm < minHiMel) minHiMel = hm;
      if (hm > maxHiMel) maxHiMel = hm;

      if (f > 0) {
        let fl = 0;
        for (let b = 4; b <= 58; b++) {
          const diff = mel[b * T + f] - mel[b * T + (f - 1)];
          if (diff > 0) fl += diff;
        }
        flux[f] = fl;
      }
    }
  }

  // Smooth RMS over 3 frames and blend normalized high-frequency mel so unvoiced fricative
  // initials (s/sh/x/f/h/q/ch/c) are captured immediately without clipping or late onset.
  const sRms = new Float32Array(T);
  const hiRange = Math.max(1e-3, maxHiMel - minHiMel);
  for (let f = 0; f < T; f++) {
    const a = rms[Math.max(0, f - 1)];
    const b = rms[f];
    const c = rms[Math.min(T - 1, f + 1)];
    sRms[f] = 0.25 * a + 0.5 * b + 0.25 * c;
    const normRms = sRms[f] / peakRms;
    const normHi = hasMel ? Math.max(0, (hiMel[f] - minHiMel) / hiRange) : 0;
    // Only boost fricative activity when waveform is not pure digital floor (>0.0025 RMS)
    const fricBoost = sRms[f] > 0.0025 ? Math.max(0, normHi - 0.42) * 0.45 : 0;
    speechActivity[f] = Math.max(normRms, fricBoost);
  }

  // 2. Detect true speech bounds [speechStart, speechEnd)
  const onsetThresh = Math.max(0.055, 0.011 / peakRms);
  const offsetThresh = Math.max(0.045, 0.009 / peakRms);
  let speechStart = 0;
  let foundStart = false;
  for (let f = 0; f < T; f++) {
    if (speechActivity[f] >= onsetThresh) {
      speechStart = f;
      foundStart = true;
      break;
    }
  }
  let speechEnd = T;
  if (foundStart) {
    for (let f = T - 1; f >= speechStart; f--) {
      if (speechActivity[f] >= offsetThresh) {
        speechEnd = f + 1;
        break;
      }
    }
  }
  if (!foundStart || speechEnd <= speechStart + 2) {
    speechStart = 0;
    speechEnd = T;
  }

  // Preserve 48 ms (3 frames) lead-in for soft consonant attacks & 80 ms (5 frames) decay tail
  const trimStartFrame = Math.max(0, speechStart - 3);
  const trimEndFrame = Math.min(T, speechEnd + 5);
  const trimStartSample = Math.min(audio.length, trimStartFrame * hop);
  const trimEndSample = Math.min(audio.length, Math.max(trimStartSample, trimEndFrame * hop));
  const trimmedAudio =
    trimEndSample > trimStartSample ? audio.subarray(trimStartSample, trimEndSample) : audio;
  const trimmedAudioSec = trimmedAudio.length / PROGRAMMATIC_HAN_NATIVE_SR;
  const trimmedFrameSpan = Math.max(1, trimEndFrame - trimStartFrame);
  const secPerFrame =
    trimmedAudioSec > 0 ? trimmedAudioSec / trimmedFrameSpan : FRAME_SEC_16K;

  // 3. Split Han characters into voiced sub-phrases separated by internal punctuation pauses
  interface SubPhrase {
    items: Array<{ g2pIdx: number; weight: number }>;
    pauseWeightAfter: number;
  }
  const phrases: SubPhrase[] = [{ items: [], pauseWeightAfter: 0 }];
  for (let i = 0; i < ch.tokenIds.length; i++) {
    const role = ch.roles[i];
    const gIdx = ch.g2pTokenIndices[i];
    if (gIdx >= 0 && g2p.tokens[gIdx]?.isHan) {
      const tok = g2p.tokens[gIdx];
      let w = ch.durationMultipliers[i] || 1.0;
      const py = tok.pinyinNumbered || '';
      const tone = Number(py.slice(-1)) || 1;
      if (tone === 5) w *= 0.78;
      else if (tone === 3) w *= 1.06;
      if (DIPHTHONG_OR_NASAL_FINAL_RE.test(py)) w *= 1.05;
      phrases[phrases.length - 1].items.push({ g2pIdx: gIdx, weight: w });
    } else if (
      (role === 'punct-comma' || role === 'punct-period') &&
      phrases[phrases.length - 1].items.length > 0
    ) {
      phrases[phrases.length - 1].pauseWeightAfter =
        (role === 'punct-period' ? 1.8 : 1.1) * (ch.durationMultipliers[i] || 1.0);
      phrases.push({ items: [], pauseWeightAfter: 0 });
    }
  }
  const activePhrases = phrases.filter((p) => p.items.length > 0);
  if (activePhrases.length === 0) {
    return { trimmedAudio, timings: [] };
  }
  for (const p of activePhrases) {
    if (p.items.length > 1) {
      p.items[p.items.length - 1].weight *= 1.14; // natural Mandarin phrase-final lengthening
    }
  }

  // 4. Compute syllable-boundary score B[f] (local energy dip + forward spectral-flux onset)
  let maxFlux = 1e-6;
  for (let f = speechStart; f < speechEnd; f++) {
    if (flux[f] > maxFlux) maxFlux = flux[f];
  }
  const boundaryScore = new Float32Array(T);
  for (let f = speechStart; f < speechEnd; f++) {
    let localSum = 0;
    let cnt = 0;
    const lo = Math.max(speechStart, f - 6);
    const hi = Math.min(speechEnd - 1, f + 6);
    for (let k = lo; k <= hi; k++) {
      localSum += sRms[k];
      cnt++;
    }
    const localMean = cnt > 0 ? localSum / cnt : peakRms;
    const dip =
      localMean > 1e-5 ? Math.max(0, Math.min(1, 1 - sRms[f] / (localMean + 1e-5))) : 0;
    const fwdFlux =
      Math.max(
        flux[f],
        f + 1 < T ? flux[f + 1] * 0.9 : 0,
        f + 2 < T ? flux[f + 2] * 0.65 : 0
      ) / maxFlux;
    boundaryScore[f] = 0.55 * dip + 0.45 * fwdFlux;
  }

  // 5. Map internal punctuation pauses onto real acoustic silence valleys
  const phraseSpans: Array<{ startF: number; endF: number }> = [];
  if (activePhrases.length === 1) {
    phraseSpans.push({ startF: speechStart, endF: speechEnd });
  } else {
    const silThresh = Math.max(0.015, peakRms * 0.085);
    const valleys: Array<{ start: number; end: number; mid: number; len: number }> = [];
    let inSil = false;
    let sBeg = 0;
    for (let f = speechStart + 3; f < speechEnd - 3; f++) {
      if (sRms[f] < silThresh) {
        if (!inSil) {
          inSil = true;
          sBeg = f;
        }
      } else if (inSil) {
        inSil = false;
        if (f - sBeg >= 4) {
          valleys.push({ start: sBeg, end: f, mid: (sBeg + f) * 0.5, len: f - sBeg });
        }
      }
    }
    if (inSil && speechEnd - 3 - sBeg >= 4) {
      valleys.push({
        start: sBeg,
        end: speechEnd - 3,
        mid: (sBeg + speechEnd - 3) * 0.5,
        len: speechEnd - 3 - sBeg,
      });
    }

    const totalW = activePhrases.reduce(
      (acc, p) => acc + p.items.reduce((a, x) => a + x.weight, 0) + p.pauseWeightAfter,
      0
    );
    let curF = speechStart;
    let cumW = 0;
    for (let pIdx = 0; pIdx < activePhrases.length; pIdx++) {
      const p = activePhrases[pIdx];
      const pW = p.items.reduce((a, x) => a + x.weight, 0);
      cumW += pW;
      if (pIdx === activePhrases.length - 1) {
        phraseSpans.push({ startF: curF, endF: speechEnd });
      } else {
        const expectedMid =
          speechStart +
          ((cumW + p.pauseWeightAfter * 0.5) / Math.max(1e-3, totalW)) *
            (speechEnd - speechStart);
        const tol = Math.max(12, (speechEnd - speechStart) * 0.25);
        let bestV: (typeof valleys)[number] | null = null;
        let bestScore = -1e9;
        for (const v of valleys) {
          if (v.start <= curF + 4 || v.end >= speechEnd - 4) continue;
          const dist = Math.abs(v.mid - expectedMid);
          if (dist > tol) continue;
          const sc = v.len * 1.5 - dist * 0.6;
          if (sc > bestScore) {
            bestScore = sc;
            bestV = v;
          }
        }
        if (bestV) {
          phraseSpans.push({ startF: curF, endF: bestV.start });
          curF = bestV.end;
        } else {
          const splitF = Math.round(
            speechStart + (cumW / Math.max(1e-3, totalW)) * (speechEnd - speechStart)
          );
          const clampedEnd = Math.min(speechEnd - 4, Math.max(curF + 4, splitF));
          phraseSpans.push({ startF: curF, endF: clampedEnd });
          curF = Math.min(speechEnd - 3, clampedEnd + 2);
        }
        cumW += p.pauseWeightAfter;
      }
    }
  }

  // 6. Exact Viterbi DP inside each continuous voiced sub-phrase
  const timings: Array<{ tokenIdx: number; startSec: number; endSec: number }> = [];
  for (let pIdx = 0; pIdx < activePhrases.length; pIdx++) {
    const items = activePhrases[pIdx].items;
    const { startF, endF } = phraseSpans[pIdx];
    const K = items.length;
    const L = Math.max(1, endF - startF);
    const wSum = items.reduce((a, x) => a + x.weight, 0) || 1;
    const targetDur = items.map((x) => (x.weight / wSum) * L);

    let bounds: Int32Array | null = null;
    if (K > 1 && L > K * 3) {
      const dp: Float64Array[] = new Array(K + 1);
      const back: Int32Array[] = new Array(K + 1);
      for (let j = 0; j <= K; j++) {
        dp[j] = new Float64Array(L + 1).fill(1e18);
        back[j] = new Int32Array(L + 1).fill(-1);
      }
      dp[0][0] = 0;

      for (let j = 0; j < K; j++) {
        const td = targetDur[j];
        const minD = Math.max(3, Math.floor(td * 0.55));
        const maxD = Math.max(minD + 2, Math.ceil(td * 1.55));
        const invTd = 1 / Math.max(3, td);
        const dpJ = dp[j];
        const dpNext = dp[j + 1];
        const backNext = back[j + 1];

        for (let t = 0; t <= L; t++) {
          const baseCost = dpJ[t];
          if (baseCost >= 1e17) continue;
          const lo = t + minD;
          const hi = Math.min(L, t + maxD);
          for (let nt = lo; nt <= hi; nt++) {
            const diff = (nt - t - td) * invTd;
            const durCost = 3.2 * diff * diff;
            const bReward =
              j < K - 1 ? 1.15 * boundaryScore[Math.min(T - 1, startF + nt)] : 0;
            const cost = baseCost + durCost - bReward;
            if (cost < dpNext[nt]) {
              dpNext[nt] = cost;
              backNext[nt] = t;
            }
          }
        }
      }

      if (dp[K][L] < 1e17) {
        bounds = new Int32Array(K + 1);
        bounds[K] = L;
        let cur = L;
        for (let j = K; j >= 1; j--) {
          cur = back[j][cur];
          bounds[j - 1] = cur;
        }
      }
    }

    if (bounds) {
      for (let j = 0; j < K; j++) {
        const sf = startF + bounds[j] - trimStartFrame;
        const ef = startF + bounds[j + 1] - trimStartFrame;
        timings.push({
          tokenIdx: items[j].g2pIdx,
          startSec: Math.max(0, sf * secPerFrame),
          endSec: Math.max(0.02, ef * secPerFrame),
        });
      }
    } else {
      let c = 0;
      for (let j = 0; j < K; j++) {
        const nc = j === K - 1 ? L : Math.max(c + 1, Math.round(c + targetDur[j]));
        const sf = startF + c - trimStartFrame;
        const ef = startF + nc - trimStartFrame;
        timings.push({
          tokenIdx: items[j].g2pIdx,
          startSec: Math.max(0, sf * secPerFrame),
          endSec: Math.max(0.02, ef * secPerFrame),
        });
        c = nc;
      }
    }
  }

  return { trimmedAudio, timings };
}

export function isProgrammaticHanReady(): boolean {
  return isNativeHanMatchaLoaded();
}

export async function warmupProgrammaticHanModelOnlyAsync(
  onProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<boolean> {
  try {
    await ensureNativeHanMatchaLoaded(onProgress);
    return true;
  } catch {
    return false;
  }
}

/**
 * Pure worker-safe 48 kHz synthesis from a pre-analyzed `BuddhistG2pResult` (zero dynamic imports!).
 */
export async function synthesizeProgrammaticHanFromG2pLoaded(
  g2p: BuddhistG2pResult,
  options: ProgrammaticHanSynthesisOptions = {},
  onProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<ProgrammaticHanSynthesisResult> {
  const t0 = performance.now();
  await ensureNativeHanMatchaLoaded(onProgress);

  const basePreset: HanArticulationPresetId =
    options.preset ?? (options.style === 'solemn-chant' ? 'solemn-chant' : 'broadcast-pure');
  const presetCfg =
    HAN_ARTICULATION_PRESETS[basePreset]?.config ?? HAN_ARTICULATION_PRESETS['broadcast-pure'].config;
  const cfg = clampHanArticulationConfig({
    ...presetCfg,
    ...(options.articulation ?? {}),
  });

  const plan = planHanUtterance(g2p, cfg);
  if (plan.hanCount === 0 || plan.tokenIds.length === 0) {
    return {
      channels: [new Float32Array(0)],
      pcm48k: new Float32Array(0),
      sampleRate: PROGRAMMATIC_HAN_TARGET_SR,
      durationSec: 0,
      g2p,
      charTimings: [],
      synthesisMs: performance.now() - t0,
    };
  }

  const rate = Math.max(0.55, Math.min(1.85, Number(options.rate) || 1.0));
  const lengthScale = cfg.syllablePacing / rate;
  const chunks = splitPlanIntoChunks(plan);

  const raw16kParts: Float32Array[] = [];
  const charTimings: PlannedHanCharTiming[] = [];
  let cursor16kSec = ONSET_PAD_48K / PROGRAMMATIC_HAN_TARGET_SR;
  let total16kSamples = 0;

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const ch = chunks[cIdx];
    const inf = runNativeHanMatchaInference(ch.tokenIds, {
      lengthScale,
      noiseScale: cfg.timbreSteadiness,
      odeSteps: 3,
      seed: options.seed !== undefined ? options.seed + cIdx * 97 : undefined,
      adjustDurations: (durs) => {
        for (let i = 0; i < ch.durationMultipliers.length; i++) {
          const mult = ch.durationMultipliers[i];
          if (Math.abs(mult - 1.0) >= 0.01) {
            durs[i] = Math.max(1, Math.round(durs[i] * mult));
          }
        }
      },
    });

    const aligned = alignChunkToAcousticEnvelope(
      inf.audio,
      inf.mel,
      inf.totalFrames,
      g2p,
      ch
    );

    raw16kParts.push(aligned.trimmedAudio);
    total16kSamples += aligned.trimmedAudio.length;

    for (const t of aligned.timings) {
      charTimings.push({
        tokenIdx: t.tokenIdx,
        startSec: cursor16kSec + t.startSec,
        endSec: cursor16kSec + t.endSec,
      });
    }

    cursor16kSec += aligned.trimmedAudio.length / PROGRAMMATIC_HAN_NATIVE_SR;
    if (cIdx + 1 < chunks.length) {
      const gap16k = Math.round(0.08 * PROGRAMMATIC_HAN_NATIVE_SR);
      raw16kParts.push(new Float32Array(gap16k));
      total16kSamples += gap16k;
      cursor16kSec += gap16k / PROGRAMMATIC_HAN_NATIVE_SR;
    }
  }

  const merged16k = new Float32Array(total16kSamples);
  let off = 0;
  for (const part of raw16kParts) {
    merged16k.set(part, off);
    off += part.length;
  }

  const pcm48k = masterBroadcast48k(merged16k, cfg);
  let channels: Float32Array[] = [pcm48k];
  let durationSec = pcm48k.length / PROGRAMMATIC_HAN_TARGET_SR;

  if (options.style === 'hall-resonance' && pcm48k.length > 0) {
    const stereo = renderNeuralResonanceStereoPcm(pcm48k, {
      sampleRate: PROGRAMMATIC_HAN_TARGET_SR,
      voice: 'female',
      variant: 'hall',
      includeOpeningBell: false,
      tailSec: 0.38,
    });
    channels = [stereo.left, stereo.right];
    durationSec = stereo.left.length / PROGRAMMATIC_HAN_TARGET_SR;
  }

  return {
    channels,
    pcm48k,
    sampleRate: PROGRAMMATIC_HAN_TARGET_SR,
    durationSec,
    g2p,
    charTimings,
    synthesisMs: performance.now() - t0,
  };
}
