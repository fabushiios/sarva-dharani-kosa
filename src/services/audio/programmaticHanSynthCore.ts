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

    raw16kParts.push(inf.audio);
    total16kSamples += inf.audio.length;

    let frameCursor = 0;
    const chunkAudioSec = inf.audio.length / PROGRAMMATIC_HAN_NATIVE_SR;
    const rawFramesSec = Math.max(FRAME_SEC_16K, inf.totalFrames * FRAME_SEC_16K);
    const timeScale = chunkAudioSec > 0 ? chunkAudioSec / rawFramesSec : 1.0;

    for (let i = 0; i < ch.tokenIds.length; i++) {
      const fDur = inf.durations[i] || 1;
      const g2pIdx = ch.g2pTokenIndices[i];
      const startSec = cursor16kSec + frameCursor * FRAME_SEC_16K * timeScale;
      const endSec = cursor16kSec + (frameCursor + fDur) * FRAME_SEC_16K * timeScale;
      if (g2pIdx >= 0 && g2p.tokens[g2pIdx]?.isHan) {
        charTimings.push({ tokenIdx: g2pIdx, startSec, endSec });
      }
      frameCursor += fDur;
    }

    cursor16kSec += chunkAudioSec;
    if (cIdx + 1 < chunks.length) {
      const gap16k = Math.round(0.09 * PROGRAMMATIC_HAN_NATIVE_SR);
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
