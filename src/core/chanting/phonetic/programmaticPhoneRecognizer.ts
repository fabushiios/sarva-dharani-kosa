/**
 * src/core/chanting/phonetic/programmaticPhoneRecognizer.ts
 *
 * Pure TypeScript, zero-download, zero-WASM deterministic 16 kHz acoustic-phonetic phone
 * recognizer ("程序识别") emitting calibrated 127-dim IPA log-posteriors (`FrontendChunk`)
 * on the exact global 20 ms (`320`-sample) frame grid expected by `PhoneticChantSession`.
 *
 * 4-Layer Architecture:
 *   1. Physical Speech Gate + 65 Hz Butterworth HPF + Soft RMS Leveler:
 *      Rejects ambient silence, isolated < 40 ms clicks/taps, high-crest-factor coughs,
 *      while protecting voiceless consonant onsets (`s, ś, ṣ, t, k, p`) via ±40 ms lookaround.
 *   2. Gate-2-Confirmed Primary Speaker Guard (`ProgrammaticSpeakerGuard`):
 *      Enrolls up to 2 vocal-register prototypes (12-dim L2-normalized DCT-II MFCC `c1..c12`
 *      + octave-wrapped `log2(F0)`) strictly from Gate-2 confirmed chanting spans.
 *   3. 10 ms Sub-Frame Acoustic Analyzer:
 *      512-pt Radix-2 FFT + 40-bin Log-Mel filterbank + centered-block NACF F0 (`72.7–457 Hz`)
 *      + 18-order Levinson-Durbin LPC all-pole formant tracker (`F1, F2, F3`, `BW1, BW2`,
 *      Fant `+6.5 * log2(f/f1)` cascade tilt-compensated oral `F2` prominence, lateral valley,
 *      rhotic `F3` lowering) + online VTLN speaker vocal-tract normalization.
 *   4. Calibrated 127-Token IPA Posterior Classifier:
 *      Dual-lag (`10 ms` / `20 ms`) plosive burst & +40 ms VOT window, oral-vowel locus memory
 *      for humming codas (`oṃ`, `hūṃ`), Sanskrit length (`ː`) & aspiration (`ʰ`), and prolonged
 *      melodic hold equilibrium (`blankLogit = bestLogit + 0.48` after 5 steady frames so
 *      sustained monotone vowels never trigger CTC blank-collapse or chatter-debt stalls).
 */

import type { ChantingNoiseDefenseMode } from './phoneticChantSession';
import { ZIPA_VOCAB_SIZE, tokenId } from './phoneInventory';
import { SAMPLES_PER_OUTPUT_FRAME, type FrontendChunk } from './streamingFrontend';

const SR = 16000;
const SUB_SHIFT = 160; // 10 ms @ 16 kHz (2 sub-frames per 20 ms output frame)
const WIN_LEN = 400; // 25 ms @ 16 kHz
const FFT_N = 512;
const FFT_HALF = 256; // 0..8000 Hz, 31.25 Hz / bin
const HZ_PER_BIN = SR / FFT_N; // 31.25 Hz
const MEL_BINS = 40;
const MFCC_DIM = 12;
const LPC_ORDER = 18;
const LOOKAHEAD_FRAMES = 2; // 40 ms causal lookahead for VOT & onset protection

const SUB_RING_SIZE = 512;
const SUB_RING_MASK = SUB_RING_SIZE - 1;
const SPK_RING_SIZE = 2048; // ~40.96 s of 20 ms speaker history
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

function smoothstepFall(fullBelow: number, zeroAbove: number, x: number): number {
  return 1 - smoothstepRise(fullBelow, zeroAbove, x);
}

function gaussScore(val: number, center: number, sigma: number): number {
  const z = (val - center) / Math.max(1e-3, sigma);
  return -0.5 * z * z;
}

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

function safeTokId(sym: string): number {
  try {
    const id = tokenId(sym);
    return typeof id === 'number' && id > 0 && id < ZIPA_VOCAB_SIZE ? id : -1;
  } catch {
    return -1;
  }
}

const TOK = {
  a: safeTokId('a'),
  e: safeTokId('e'),
  eps: safeTokId('ɛ'),
  schwa: safeTokId('ə'),
  ibar: safeTokId('ɨ'),
  i: safeTokId('i'),
  icap: safeTokId('ɪ'),
  o: safeTokId('o'),
  openo: safeTokId('ɔ'),
  u: safeTokId('u'),
  ucap: safeTokId('ʊ'),
  long: safeTokId('ː'),
  asp: safeTokId('ʰ'),
  p: safeTokId('p'),
  b: safeTokId('b'),
  t: safeTokId('t'),
  d: safeTokId('d'),
  rt: safeTokId('ʈ'),
  rd: safeTokId('ɖ'),
  c: safeTokId('c'),
  jpal: safeTokId('ɟ'),
  k: safeTokId('k'),
  g: safeTokId('g'),
  m: safeTokId('m'),
  n: safeTokId('n'),
  rn: safeTokId('ɳ'),
  ny: safeTokId('ɲ'),
  ng: safeTokId('ŋ'),
  s: safeTokId('s'),
  z: safeTokId('z'),
  sh: safeTokId('ʃ'),
  tc: safeTokId('ɕ'),
  rsh: safeTokId('ʂ'),
  zh: safeTokId('ʒ'),
  rzh: safeTokId('ʐ'),
  f: safeTokId('f'),
  v: safeTokId('v'),
  x: safeTokId('x'),
  h: safeTokId('h'),
  hv: safeTokId('ɦ'),
  l: safeTokId('l'),
  r: safeTokId('r'),
  rapprox: safeTokId('ɹ'),
  flap: safeTokId('ɾ'),
  j: safeTokId('j'),
  w: safeTokId('w'),
} as const;

// Precomputed DSP tables (allocated once per process)
const HAMMING_400 = (() => {
  const w = new Float32Array(WIN_LEN);
  for (let i = 0; i < WIN_LEN; i++) {
    w[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (WIN_LEN - 1));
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

const FFT_COS = new Float32Array(FFT_N / 2);
const FFT_SIN = new Float32Array(FFT_N / 2);
for (let i = 0; i < FFT_N / 2; i++) {
  const ang = (-2 * Math.PI * i) / FFT_N;
  FFT_COS[i] = Math.cos(ang);
  FFT_SIN[i] = Math.sin(ang);
}

function radix2Fft512(re: Float32Array, im: Float32Array): void {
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

interface MelFilterSpec {
  startBin: number;
  weights: Float32Array;
}

const MEL_BANK_40: readonly MelFilterSpec[] = (() => {
  const loMel = hzToMel(60);
  const hiMel = hzToMel(7600);
  const pts = new Float32Array(MEL_BINS + 2);
  for (let m = 0; m < MEL_BINS + 2; m++) {
    const mel = loMel + ((hiMel - loMel) * m) / (MEL_BINS + 1);
    pts[m] = melToHz(mel) / HZ_PER_BIN;
  }
  const bank: MelFilterSpec[] = [];
  for (let m = 0; m < MEL_BINS; m++) {
    const left = pts[m];
    const center = pts[m + 1];
    const right = pts[m + 2];
    const b0 = Math.max(1, Math.floor(left));
    const b1 = Math.min(FFT_HALF - 1, Math.ceil(right));
    const w = new Float32Array(Math.max(1, b1 - b0 + 1));
    for (let b = b0; b <= b1; b++) {
      let v = 0;
      if (b >= left && b <= center) {
        v = (b - left) / Math.max(1e-5, center - left);
      } else if (b > center && b <= right) {
        v = (right - b) / Math.max(1e-5, right - center);
      }
      w[b - b0] = Math.max(0, v);
    }
    bank.push({ startBin: b0, weights: w });
  }
  return bank;
})();

const DCT_12_X_40 = (() => {
  const mat = new Float32Array(MFCC_DIM * MEL_BINS);
  const scale = Math.sqrt(2 / MEL_BINS);
  for (let c = 0; c < MFCC_DIM; c++) {
    const k = c + 1; // c1..c12 (exclude c0 energy for gain-invariant timbre matching)
    for (let m = 0; m < MEL_BINS; m++) {
      mat[c * MEL_BINS + m] = scale * Math.cos((Math.PI * k * (m + 0.5)) / MEL_BINS);
    }
  }
  return mat;
})();

const LPC_COS_TABLE = (() => {
  const tbl = new Float32Array(FFT_HALF * (LPC_ORDER + 1));
  for (let b = 0; b < FFT_HALF; b++) {
    const omega = (Math.PI * b) / FFT_HALF;
    for (let k = 0; k <= LPC_ORDER; k++) {
      tbl[b * (LPC_ORDER + 1) + k] = Math.cos(omega * k);
    }
  }
  return tbl;
})();

const LPC_SIN_TABLE = (() => {
  const tbl = new Float32Array(FFT_HALF * (LPC_ORDER + 1));
  for (let b = 0; b < FFT_HALF; b++) {
    const omega = (Math.PI * b) / FFT_HALF;
    for (let k = 0; k <= LPC_ORDER; k++) {
      tbl[b * (LPC_ORDER + 1) + k] = Math.sin(omega * k);
    }
  }
  return tbl;
})();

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
          this.pitchFrames === 0
            ? oct
            : this.pitchOctaveMean * 0.92 + oct * 0.08;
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
      const diff = Math.min(Math.abs(oct - this.pitchOctaveMean), 1 - Math.abs(oct - this.pitchOctaveMean));
      if (diff > 0.28) sim -= (diff - 0.28) * 0.45;
    }
    const rawGain = 0.2 + 0.8 * smoothstepRise(0.28, 0.64, sim);
    this.latestGain = this.latestGain * 0.65 + rawGain * 0.35;
    return this.latestGain;
  }
}

interface SubFrameFeatures {
  rawRms: number;
  leveledRms: number;
  logE: number;
  crest: number;
  zcr: number;
  nacf: number;
  f0Hz: number;
  lowMurmurShare: number;
  vocalCoreShare: number;
  palatalSibShare: number;
  alveolarSibShare: number;
  centroidHz: number;
  flatness: number;
  spectralFlux: number;
  f1Hz: number;
  f2Hz: number;
  f3Hz: number;
  bw1Hz: number;
  bw2Hz: number;
  f2TiltPromDb: number;
  lateralValleyDb: number;
  rawSpeechProb: number;
  mfcc12: Float32Array;
}

function createEmptySubFrame(): SubFrameFeatures {
  return {
    rawRms: 0,
    leveledRms: 0,
    logE: -18,
    crest: 1,
    zcr: 0,
    nacf: 0,
    f0Hz: 0,
    lowMurmurShare: 0,
    vocalCoreShare: 0,
    palatalSibShare: 0,
    alveolarSibShare: 0,
    centroidHz: 0,
    flatness: 0,
    spectralFlux: 0,
    f1Hz: 500,
    f2Hz: 1500,
    f3Hz: 2500,
    bw1Hz: 200,
    bw2Hz: 250,
    f2TiltPromDb: 0,
    lateralValleyDb: 0,
    rawSpeechProb: 0,
    mfcc12: new Float32Array(MFCC_DIM),
  };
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
  private readonly speakerGuard = new ProgrammaticSpeakerGuard();

  // Streaming PCM ring/buffer in 16 kHz sample coordinates
  private pcmBuf = new Float32Array(65536);
  private pcmBufStart = 0;
  private totalSamples = 0;
  private boundarySample = 0;
  private extractedSubFrame = 0;
  private processedFrame = 0;

  // 65 Hz 2nd-order Butterworth HPF state (fc = 65 Hz @ 16 kHz)
  private hpfX1 = 0;
  private hpfX2 = 0;
  private hpfY1 = 0;
  private hpfY2 = 0;

  // Adaptive ambient floor & soft leveler
  private noiseFloor = 0.0018;
  private levelerGain = 1.0;

  // Online vocal-tract length normalization (VTLN scale ~1.0 male/neutral, ~0.86 high female)
  private vtlnScale = 1.0;
  private lastOralVowelF2 = 1550;
  private holdTokenId = -1;
  private holdSteadyFrames = 0;

  // Scratch buffers
  private readonly subRing: SubFrameFeatures[] = Array.from({ length: SUB_RING_SIZE }, createEmptySubFrame);
  private readonly subTag = new Int32Array(SUB_RING_SIZE).fill(-1);
  private readonly rawWin = new Float32Array(WIN_LEN);
  private readonly leveledWin = new Float32Array(WIN_LEN);
  private readonly preWin = new Float32Array(WIN_LEN);
  private readonly fftRe = new Float32Array(FFT_N);
  private readonly fftIm = new Float32Array(FFT_N);
  private readonly powSpec = new Float32Array(FFT_HALF);
  private readonly logMel = new Float32Array(MEL_BINS);
  private readonly prevLogMel = new Float32Array(MEL_BINS);
  private hasPrevMel = false;
  private readonly lpcR = new Float64Array(LPC_ORDER + 1);
  private readonly lpcA = new Float64Array(LPC_ORDER + 1);
  private readonly lpcPrev = new Float64Array(LPC_ORDER + 1);
  private readonly lpcEnvDb = new Float32Array(FFT_HALF);
  private readonly logitsScratch = new Float32Array(ZIPA_VOCAB_SIZE);

  private lastInferenceMs = 0;
  private lastF0Hz = 0;
  private lastF1Hz = 500;
  private lastF2Hz = 1500;

  constructor(opts: ProgrammaticRecognizerOptions = {}) {
    this.noiseDefense = opts.noiseDefense ?? 'auto';
    this.enableSoftLeveler = opts.enableSoftLeveler ?? true;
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
    this.boundarySample = this.totalSamples;
    const boundaryFrame = Math.floor(this.totalSamples / SAMPLES_PER_OUTPUT_FRAME);
    if (boundaryFrame > this.processedFrame) {
      this.processedFrame = boundaryFrame;
    }
    this.extractedSubFrame = Math.max(
      this.extractedSubFrame,
      Math.floor(this.totalSamples / SUB_SHIFT)
    );
    this.hasPrevMel = false;
    this.holdTokenId = -1;
    this.holdSteadyFrames = 0;
  }

  reset(): void {
    this.pcmBufStart = 0;
    this.totalSamples = 0;
    this.boundarySample = 0;
    this.extractedSubFrame = 0;
    this.processedFrame = 0;
    this.hpfX1 = 0;
    this.hpfX2 = 0;
    this.hpfY1 = 0;
    this.hpfY2 = 0;
    this.noiseFloor = 0.0018;
    this.levelerGain = 1.0;
    this.vtlnScale = 1.0;
    this.lastOralVowelF2 = 1550;
    this.holdTokenId = -1;
    this.holdSteadyFrames = 0;
    this.hasPrevMel = false;
    this.subTag.fill(-1);
    this.speakerGuard.reset(false);
  }

  pushPcm(samples16k: Float32Array): void {
    if (samples16k.length === 0) return;
    const curLen = this.totalSamples - this.pcmBufStart;
    const needed = curLen + samples16k.length;
    if (needed > this.pcmBuf.length) {
      // Compact consumed history older than 1.5 s (24000 samples)
      const keepFrom = Math.max(
        this.pcmBufStart,
        Math.min(this.processedFrame * SAMPLES_PER_OUTPUT_FRAME, this.totalSamples) - 4096
      );
      const drop = keepFrom - this.pcmBufStart;
      if (drop > 0) {
        this.pcmBuf.copyWithin(0, drop, curLen);
        this.pcmBufStart = keepFrom;
      }
      const afterLen = this.totalSamples - this.pcmBufStart;
      if (afterLen + samples16k.length > this.pcmBuf.length) {
        const grown = new Float32Array(Math.max(this.pcmBuf.length * 2, afterLen + samples16k.length + 8192));
        grown.set(this.pcmBuf.subarray(0, afterLen));
        this.pcmBuf = grown;
      }
    }

    // 65 Hz 2nd-order Butterworth HPF (b0=0.98212, b1=-1.96424, b2=0.98212, a1=-1.96392, a2=0.96456)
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
    const availFrames = Math.floor(this.totalSamples / SAMPLES_PER_OUTPUT_FRAME);
    const targetEndFrame = final ? availFrames : availFrames - LOOKAHEAD_FRAMES;
    if (targetEndFrame <= this.processedFrame) return null;

    const t0 = performance.now();
    const maxSubNeeded = Math.min(
      Math.floor(this.totalSamples / SUB_SHIFT),
      targetEndFrame * 2 + LOOKAHEAD_FRAMES * 2 + 1
    );
    const firstSub = Math.max(
      this.extractedSubFrame,
      Math.max(0, this.processedFrame * 2 - 4)
    );
    if (this.extractedSubFrame < firstSub) {
      this.extractedSubFrame = firstSub;
    }
    while (this.extractedSubFrame < maxSubNeeded) {
      this.extractAndStoreSubFrame(this.extractedSubFrame);
      this.extractedSubFrame++;
    }

    const startFrame = this.processedFrame;
    const numFrames = targetEndFrame - startFrame;
    const tokenLogProbs = new Float32Array(numFrames * ZIPA_VOCAB_SIZE);
    const speechProbs = new Float32Array(numFrames);
    const frameRms = new Float32Array(numFrames);

    for (let i = 0; i < numFrames; i++) {
      const globalFrame = startFrame + i;
      this.classifyOutputFrame(
        globalFrame,
        tokenLogProbs.subarray(i * ZIPA_VOCAB_SIZE, (i + 1) * ZIPA_VOCAB_SIZE),
        speechProbs,
        frameRms,
        i
      );
    }

    this.processedFrame = targetEndFrame;
    const inferenceMs = performance.now() - t0;
    this.lastInferenceMs = inferenceMs;

    return {
      startFrame,
      numFrames,
      tokenLogProbs,
      commitBefore: targetEndFrame,
      inferenceMs,
      audioEndFrame: targetEndFrame,
      speechProbs,
      frameRms,
      levelerGain: this.levelerGain,
    };
  }

  private getSub(subIdx: number): SubFrameFeatures | null {
    if (subIdx < 0) return null;
    const slot = subIdx & SUB_RING_MASK;
    return this.subTag[slot] === subIdx ? this.subRing[slot] : null;
  }

  private readWindow400(subIdx: number, out: Float32Array): void {
    const center = subIdx * SUB_SHIFT + (SUB_SHIFT >> 1);
    const start = center - (WIN_LEN >> 1);
    const lo = Math.max(this.pcmBufStart, this.boundarySample);
    const hi = this.totalSamples;
    const avail = hi - lo;
    if (avail <= 0) {
      out.fill(0);
      return;
    }
    if (start >= lo && start + WIN_LEN <= hi) {
      out.set(this.pcmBuf.subarray(start - this.pcmBufStart, start + WIN_LEN - this.pcmBufStart));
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

  private extractAndStoreSubFrame(subIdx: number): void {
    const raw = this.rawWin;
    this.readWindow400(subIdx, raw);

    let mean = 0;
    for (let i = 0; i < WIN_LEN; i++) mean += raw[i];
    mean /= WIN_LEN;

    let sumSq = 0;
    let peak = 0;
    let zc = 0;
    let prevS = raw[0] - mean;
    for (let i = 0; i < WIN_LEN; i++) {
      const s = raw[i] - mean;
      raw[i] = s;
      sumSq += s * s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
      if (i > 0 && ((prevS < 0 && s >= 0) || (prevS >= 0 && s < 0))) zc++;
      prevS = s;
    }
    const rawRms = Math.sqrt(sumSq / WIN_LEN);
    const crest = peak / Math.max(1e-5, rawRms);
    const zcr = zc / (WIN_LEN - 1);

    // Update soft RMS leveler on voiced-level signals only
    if (this.enableSoftLeveler && rawRms > Math.max(0.004, this.noiseFloor * 2.2)) {
      const targetGain = clamp(0.08 / Math.max(1e-4, rawRms), 0.5, 4.0);
      const alpha = targetGain < this.levelerGain ? 0.22 : 0.06;
      this.levelerGain = this.levelerGain * (1 - alpha) + targetGain * alpha;
    }
    const gain = this.enableSoftLeveler ? this.levelerGain : 1.0;
    const lev = this.leveledWin;
    let levSq = 0;
    for (let i = 0; i < WIN_LEN; i++) {
      const v = raw[i] * gain;
      lev[i] = v;
      levSq += v * v;
    }
    const leveledRms = Math.sqrt(levSq / WIN_LEN);
    const logE = Math.log(Math.max(1e-8, levSq / WIN_LEN));

    // Centered-block [40..180) NACF pitch tracker (lags 35..220 => 72.7..457 Hz)
    // Minimum block-energy guard prevents 1-sample left-edge onset singularity.
    let bestNacf = 0;
    let bestLag = 0;
    const minBlockE = Math.max(1e-7, 0.06 * levSq);
    if (rawRms > 0.0015) {
      let e0 = 0;
      for (let i = 40; i < 180; i++) e0 += lev[i] * lev[i];
      if (e0 >= minBlockE) {
        for (let lag = 35; lag <= 220; lag++) {
          let corr = 0;
          let ek = 0;
          for (let i = 40; i < 180; i++) {
            const a = lev[i];
            const b = lev[i + lag];
            corr += a * b;
            ek += b * b;
          }
          if (ek >= minBlockE) {
            const r = corr / Math.sqrt(e0 * ek);
            if (r > bestNacf) {
              bestNacf = r;
              bestLag = lag;
            }
          }
        }
      }
    }
    const f0Hz = bestNacf >= 0.34 && bestLag > 0 ? SR / bestLag : 0;

    // Adaptive ambient noise floor update
    if (rawRms < this.noiseFloor) {
      this.noiseFloor = clamp(this.noiseFloor * 0.78 + rawRms * 0.22, 0.0012, 0.035);
    } else if (bestNacf < 0.28 && rawRms < this.noiseFloor * 2.5) {
      this.noiseFloor = clamp(this.noiseFloor * 0.992 + rawRms * 0.008, 0.0012, 0.035);
    }

    // Online vocal-tract scale adaptation from median F0
    if (f0Hz >= 85 && f0Hz <= 360 && bestNacf >= 0.55) {
      const targetScale = clamp(Math.pow(f0Hz / 135, 0.24), 0.88, 1.24);
      this.vtlnScale = this.vtlnScale * 0.96 + targetScale * 0.04;
    }

    // 512-pt FFT power spectrum on Hamming-windowed signal
    this.fftRe.fill(0);
    this.fftIm.fill(0);
    for (let i = 0; i < WIN_LEN; i++) {
      this.fftRe[i] = lev[i] * HAMMING_400[i];
    }
    radix2Fft512(this.fftRe, this.fftIm);

    let totalPow = 1e-10;
    let lowMurmurPow = 0;
    let vocalCorePow = 0;
    let palatalSibPow = 0;
    let alveolarSibPow = 0;
    let weightedFreq = 0;
    let logPowSum = 0;
    const specBins = FFT_HALF - 1;
    for (let b = 1; b < FFT_HALF; b++) {
      const p = this.fftRe[b] * this.fftRe[b] + this.fftIm[b] * this.fftIm[b] + 1e-12;
      this.powSpec[b] = p;
      const hz = b * HZ_PER_BIN;
      totalPow += p;
      weightedFreq += hz * p;
      logPowSum += Math.log(p);
      if (hz >= 80 && hz <= 420) lowMurmurPow += p;
      if (hz >= 280 && hz <= 2700) vocalCorePow += p;
      if (hz >= 2200 && hz <= 4500) palatalSibPow += p;
      if (hz >= 4200 && hz <= 7600) alveolarSibPow += p;
    }

    const centroidHz = weightedFreq / totalPow;
    const flatness = clamp(Math.exp(logPowSum / specBins) / (totalPow / specBins), 0, 1);

    // 40-bin log-Mel + spectral flux + 12-dim L2-normalized DCT-II MFCC
    let flux = 0;
    for (let m = 0; m < MEL_BINS; m++) {
      const filt = MEL_BANK_40[m];
      const w = filt.weights;
      const b0 = filt.startBin;
      let e = 1e-10;
      for (let k = 0; k < w.length; k++) e += this.powSpec[b0 + k] * w[k];
      const lm = Math.log(e);
      this.logMel[m] = lm;
      if (this.hasPrevMel) {
        const d = lm - this.prevLogMel[m];
        if (d > 0) flux += d;
      }
      this.prevLogMel[m] = lm;
    }
    this.hasPrevMel = true;
    flux /= MEL_BINS;

    const slot = subIdx & SUB_RING_MASK;
    const dst = this.subRing[slot];
    let mfccNorm = 0;
    for (let c = 0; c < MFCC_DIM; c++) {
      let s = 0;
      const row = c * MEL_BINS;
      for (let m = 0; m < MEL_BINS; m++) s += DCT_12_X_40[row + m] * this.logMel[m];
      dst.mfcc12[c] = s;
      mfccNorm += s * s;
    }
    mfccNorm = Math.sqrt(Math.max(1e-9, mfccNorm));
    for (let c = 0; c < MFCC_DIM; c++) dst.mfcc12[c] /= mfccNorm;

    // 18-order Levinson-Durbin LPC on 0.97 pre-emphasized Hamming window
    this.preWin[0] = lev[0] * HAMMING_400[0];
    for (let i = 1; i < WIN_LEN; i++) {
      this.preWin[i] = (lev[i] - 0.97 * lev[i - 1]) * HAMMING_400[i];
    }
    this.extractLpcFormants(dst);

    // Physical per-subframe speech probability (SNR + RMS + periodicity/sibilance - crest impulse veto)
    const snr = rawRms / Math.max(1e-5, this.noiseFloor);
    const rmsGate =
      this.noiseDefense === 'quiet'
        ? smoothstepRise(0.0018, 0.0055, rawRms)
        : smoothstepRise(0.0032, 0.0095, rawRms);
    const snrGate =
      this.noiseDefense === 'quiet'
        ? smoothstepRise(1.35, 2.4, snr)
        : smoothstepRise(1.65, 3.1, snr);
    const voicedCue = smoothstepRise(0.24, 0.52, bestNacf) * smoothstepRise(0.22, 0.52, vocalCorePow / totalPow);
    const fricCue =
      smoothstepRise(0.25, 0.58, (palatalSibPow + alveolarSibPow) / totalPow) *
      smoothstepRise(0.14, 0.28, zcr) *
      smoothstepFall(5.2, 7.8, crest);
    const impulsePenalty = smoothstepFall(5.4, 8.2, crest);

    dst.rawRms = rawRms;
    dst.leveledRms = leveledRms;
    dst.logE = logE;
    dst.crest = crest;
    dst.zcr = zcr;
    dst.nacf = bestNacf;
    dst.f0Hz = f0Hz;
    dst.lowMurmurShare = lowMurmurPow / totalPow;
    dst.vocalCoreShare = vocalCorePow / totalPow;
    dst.palatalSibShare = palatalSibPow / totalPow;
    dst.alveolarSibShare = alveolarSibPow / totalPow;
    dst.centroidHz = centroidHz;
    dst.flatness = flatness;
    dst.spectralFlux = flux;
    dst.rawSpeechProb = clamp(
      rmsGate * snrGate * impulsePenalty * Math.max(voicedCue, fricCue * 0.88, snrGate * 0.32),
      0,
      1
    );
    this.subTag[slot] = subIdx;
  }

  private extractLpcFormants(dst: SubFrameFeatures): void {
    const x = this.preWin;
    for (let k = 0; k <= LPC_ORDER; k++) {
      let acc = 0;
      const lim = WIN_LEN - k;
      for (let i = 0; i < lim; i++) acc += x[i] * x[i + k];
      this.lpcR[k] = acc;
    }
    if (this.lpcR[0] <= 1e-10) {
      dst.f1Hz = 500;
      dst.f2Hz = 1500;
      dst.f3Hz = 2500;
      dst.bw1Hz = 220;
      dst.bw2Hz = 260;
      dst.f2TiltPromDb = 0;
      dst.lateralValleyDb = 0;
      return;
    }

    // White-noise diagonal loading prevents singular LPC matrices on pure sinusoids
    this.lpcR[0] *= 1.0005;
    this.lpcA.fill(0);
    this.lpcPrev.fill(0);
    this.lpcA[0] = 1;
    let err = this.lpcR[0];
    for (let i = 1; i <= LPC_ORDER; i++) {
      let acc = this.lpcR[i];
      for (let j = 1; j < i; j++) acc += this.lpcPrev[j] * this.lpcR[i - j];
      const rc = clamp(-acc / Math.max(1e-12, err), -0.995, 0.995);
      this.lpcA[i] = rc;
      for (let j = 1; j < i; j++) {
        this.lpcA[j] = this.lpcPrev[j] + rc * this.lpcPrev[i - j];
      }
      err *= 1 - rc * rc;
      for (let j = 1; j <= i; j++) this.lpcPrev[j] = this.lpcA[j];
    }

    const gainDb = 10 * Math.log10(Math.max(1e-12, err));
    for (let b = 0; b < FFT_HALF; b++) {
      const row = b * (LPC_ORDER + 1);
      let re = 1;
      let im = 0;
      for (let k = 1; k <= LPC_ORDER; k++) {
        const ak = this.lpcA[k];
        re += ak * LPC_COS_TABLE[row + k];
        im -= ak * LPC_SIN_TABLE[row + k];
      }
      this.lpcEnvDb[b] = gainDb - 10 * Math.log10(Math.max(1e-10, re * re + im * im));
    }

    // Pick local maxima in [220..3800 Hz] (bins 7..122)
    const peaksBin: number[] = [];
    const peaksDb: number[] = [];
    for (let b = 7; b <= 122; b++) {
      const v = this.lpcEnvDb[b];
      if (v > this.lpcEnvDb[b - 1] && v >= this.lpcEnvDb[b + 1]) {
        // Parabolic interpolation
        const l = this.lpcEnvDb[b - 1];
        const r = this.lpcEnvDb[b + 1];
        const denom = l - 2 * v + r;
        const delta = Math.abs(denom) > 1e-5 ? clamp((0.5 * (l - r)) / denom, -0.5, 0.5) : 0;
        peaksBin.push(b + delta);
        peaksDb.push(v - 0.25 * (l - r) * delta);
      }
    }

    const estimateBw = (binCenter: number, peakVal: number): number => {
      const b0 = clamp(Math.round(binCenter), 2, FFT_HALF - 3);
      const target = peakVal - 3;
      let left = b0;
      while (left > 2 && this.lpcEnvDb[left] > target && b0 - left < 16) left--;
      let right = b0;
      while (right < FFT_HALF - 3 && this.lpcEnvDb[right] > target && right - b0 < 16) right++;
      return Math.max(50, (right - left) * HZ_PER_BIN);
    };

    let f1 = 500;
    let f2 = 1500;
    let f3 = 2550;
    let f1Db = this.lpcEnvDb[16];
    let f2Db = this.lpcEnvDb[48];
    let bw1 = 180;
    let bw2 = 220;

    let idx = 0;
    while (idx < peaksBin.length && peaksBin[idx] * HZ_PER_BIN < 220) idx++;
    if (idx < peaksBin.length && peaksBin[idx] * HZ_PER_BIN <= 1050) {
      f1 = peaksBin[idx] * HZ_PER_BIN;
      f1Db = peaksDb[idx];
      bw1 = estimateBw(peaksBin[idx], f1Db);
      idx++;
    }
    // Find strongest F2 candidate >= max(720, f1 + 260) and <= 2950 Hz
    let bestF2Idx = -1;
    let bestF2Score = -1e9;
    for (let k = idx; k < peaksBin.length; k++) {
      const hz = peaksBin[k] * HZ_PER_BIN;
      if (hz < Math.max(680, f1 + 240)) continue;
      if (hz > 2980) break;
      // Fant cascade tilt compensation (+6.5 dB / octave) so high front F2 (~2300 Hz) isn't overshadowed
      const comp = peaksDb[k] + 6.5 * Math.log2(Math.max(1, hz / Math.max(220, f1)));
      if (comp > bestF2Score) {
        bestF2Score = comp;
        bestF2Idx = k;
      }
    }
    if (bestF2Idx >= 0) {
      f2 = peaksBin[bestF2Idx] * HZ_PER_BIN;
      f2Db = peaksDb[bestF2Idx];
      bw2 = estimateBw(peaksBin[bestF2Idx], f2Db);
      for (let k = bestF2Idx + 1; k < peaksBin.length; k++) {
        const hz = peaksBin[k] * HZ_PER_BIN;
        if (hz >= f2 + 260 && hz <= 3900) {
          f3 = hz;
          break;
        }
      }
    }

    // Fant cascade tilt-compensated F2 prominence over F1 separates oral vowels [i/u] from nasal zeroes
    const f2TiltPromDb = f2Db - f1Db + 6.5 * Math.log2(Math.max(1, f2 / Math.max(220, f1)));

    // Lateral ~1900-2300 Hz anti-resonance valley depth relative to F1/F3 line
    let minMidDb = 1e9;
    for (let b = 56; b <= 74; b++) {
      if (this.lpcEnvDb[b] < minMidDb) minMidDb = this.lpcEnvDb[b];
    }
    const f3Bin = clamp(Math.round(f3 / HZ_PER_BIN), 60, 124);
    const refMidDb = 0.5 * (f1Db + this.lpcEnvDb[f3Bin]);
    const lateralValleyDb = Math.max(0, refMidDb - minMidDb);

    dst.f1Hz = f1;
    dst.f2Hz = f2;
    dst.f3Hz = f3;
    dst.bw1Hz = bw1;
    dst.bw2Hz = bw2;
    dst.f2TiltPromDb = f2TiltPromDb;
    dst.lateralValleyDb = lateralValleyDb;
  }

  private classifyOutputFrame(
    globalFrame: number,
    outLogProbs: Float32Array,
    speechProbs: Float32Array,
    frameRms: Float32Array,
    outOffset: number
  ): void {
    const s0 = this.getSub(globalFrame * 2);
    const s1 = this.getSub(globalFrame * 2 + 1) ?? s0;
    if (!s0 || !s1) {
      this.writeSilenceRow(outLogProbs);
      speechProbs[outOffset] = 0;
      frameRms[outOffset] = 0;
      return;
    }

    const rawRms = Math.max(s0.rawRms, s1.rawRms);
    frameRms[outOffset] = rawRms;

    // ±2 frame (40 ms) causal lookaround speech gate: rejects isolated <40 ms clicks while
    // preserving voiceless plosive bursts & sibilant onsets preceding a voiced vowel.
    const rawSp = Math.max(s0.rawSpeechProb, s1.rawSpeechProb);
    let neighborActive = 0;
    let upcomingVoiced = 0;
    for (let d = -4; d <= 4; d++) {
      if (d === 0 || d === 1) continue;
      const nb = this.getSub(globalFrame * 2 + d);
      if (!nb) continue;
      if (nb.rawSpeechProb >= 0.36) neighborActive++;
      if (d >= 2 && nb.nacf >= 0.45 && nb.rawSpeechProb >= 0.42) upcomingVoiced = 1;
    }

    let speechProb = rawSp;
    if (neighborActive === 0 && rawSp < 0.72) {
      // Isolated < 20-30 ms transient impulse -> suppress
      speechProb *= 0.18;
    } else if (upcomingVoiced && rawRms > this.noiseFloor * 1.5 && Math.max(s0.crest, s1.crest) < 7.2) {
      // Voiceless consonant release / aspiration right before a vowel
      speechProb = Math.max(speechProb, 0.56);
    }

    const isVoiced = Math.max(s0.nacf, s1.nacf) >= 0.42 && speechProb >= 0.25;
    const f0Hz = s1.f0Hz > 0 ? s1.f0Hz : s0.f0Hz;
    this.speakerGuard.recordFrame(globalFrame, s1.mfcc12, f0Hz, isVoiced);
    const spkGain =
      this.noiseDefense === 'quiet'
        ? 1.0
        : this.speakerGuard.evaluateGain(s1.mfcc12, f0Hz, isVoiced);
    speechProb = clamp(speechProb * spkGain, 0, 1);
    speechProbs[outOffset] = speechProb;

    if (speechProb < 0.16 || rawRms < this.noiseFloor * 1.22) {
      this.holdTokenId = -1;
      this.holdSteadyFrames = 0;
      this.writeSilenceRow(outLogProbs);
      return;
    }

    // Dual-lag (10 ms & 20 ms) closure-to-burst step detector
    const prev1 = this.getSub(globalFrame * 2 - 1);
    const prev2 = this.getSub(globalFrame * 2 - 2);
    const curLogE = Math.max(s0.logE, s1.logE);
    const dLogE1 = prev1 ? curLogE - prev1.logE : 0;
    const dLogE2 = prev2 ? curLogE - prev2.logE : dLogE1;
    const dLogE = Math.max(dLogE1, dLogE2);
    const flux = Math.max(s0.spectralFlux, s1.spectralFlux);
    const burstStrength = clamp(
      smoothstepRise(1.1, 3.4, dLogE) * 0.65 + smoothstepRise(0.45, 1.35, flux) * 0.35,
      0,
      1
    );

    // +40 ms (4 sub-frames) VOT / upcoming vowel F2 locus lookahead
    let votToVowelSub = 99;
    let upcomingVowelF2 = s1.f2Hz;
    let upcomingVowelF3 = s1.f3Hz;
    let sibilantHoldCount = 0;
    for (let k = 0; k <= 4; k++) {
      const fSub = this.getSub(globalFrame * 2 + k);
      if (!fSub) continue;
      if (fSub.palatalSibShare + fSub.alveolarSibShare >= 0.38 && fSub.nacf < 0.42) {
        sibilantHoldCount++;
      }
      if (votToVowelSub === 99 && fSub.nacf >= 0.48 && fSub.vocalCoreShare >= 0.45) {
        votToVowelSub = k;
        upcomingVowelF2 = fSub.f2Hz;
        upcomingVowelF3 = fSub.f3Hz;
      }
    }

    // Speaker-normalized formant frequencies (divided by online VTLN scale)
    const invScale = 1 / this.vtlnScale;
    const f1 = (0.45 * s0.f1Hz + 0.55 * s1.f1Hz) * invScale;
    const f2 = (0.45 * s0.f2Hz + 0.55 * s1.f2Hz) * invScale;
    const f3 = (0.45 * s0.f3Hz + 0.55 * s1.f3Hz) * invScale;
    const nextF2Norm = upcomingVowelF2 * invScale;
    const nextF3Norm = upcomingVowelF3 * invScale;
    const nacf = Math.max(s0.nacf, s1.nacf);
    const lowMurmur = 0.5 * (s0.lowMurmurShare + s1.lowMurmurShare);
    const vocalCore = 0.5 * (s0.vocalCoreShare + s1.vocalCoreShare);
    const palSib = Math.max(s0.palatalSibShare, s1.palatalSibShare);
    const alvSib = Math.max(s0.alveolarSibShare, s1.alveolarSibShare);
    const sibTotal = palSib + alvSib;
    const centroid = 0.5 * (s0.centroidHz + s1.centroidHz);
    const flatness = 0.5 * (s0.flatness + s1.flatness);
    const zcr = Math.max(s0.zcr, s1.zcr);
    const f2Prom = 0.5 * (s0.f2TiltPromDb + s1.f2TiltPromDb);
    const latValley = 0.5 * (s0.lateralValleyDb + s1.lateralValleyDb);
    const bw1 = 0.5 * (s0.bw1Hz + s1.bw1Hz);

    this.lastF0Hz = f0Hz;
    this.lastF1Hz = f1;
    this.lastF2Hz = f2;

    const logits = this.logitsScratch;
    logits.fill(-11.5);
    const addLogit = (id: number, val: number) => {
      if (id > 0 && val > logits[id]) logits[id] = val;
    };

    // 1. Sibilants & Fricatives (sustained aperiodic noise vs brief plosive burst)
    const isUnvoicedFric = nacf < 0.44 && (sibTotal >= 0.28 || zcr >= 0.16 || flatness >= 0.18);
    if (isUnvoicedFric || sibTotal >= 0.34) {
      const continuantBonus = sibilantHoldCount >= 3 ? 1.8 : votToVowelSub >= 3 ? 0.9 : -0.6;
      const alvScore =
        2.2 +
        continuantBonus +
        3.2 * smoothstepRise(0.22, 0.55, alvSib) +
        1.6 * smoothstepRise(3800, 5600, centroid) -
        1.4 * smoothstepRise(0.32, 0.6, palSib);
      addLogit(TOK.s, alvScore);
      addLogit(TOK.z, alvScore - (nacf >= 0.35 ? 0.3 : 1.5));

      const palScore =
        2.1 +
        continuantBonus +
        3.3 * smoothstepRise(0.22, 0.55, palSib) +
        gaussScore(centroid, 3300, 950) -
        1.1 * smoothstepRise(5200, 6800, centroid);
      addLogit(TOK.sh, palScore);
      addLogit(TOK.tc, palScore + (nextF2Norm >= 1850 ? 0.35 : -0.15));
      addLogit(TOK.zh, palScore - (nacf >= 0.35 ? 0.35 : 1.6));

      const retroSibScore =
        palScore + (nextF3Norm < 2380 || f3 < 2380 ? 0.65 : -0.45) + gaussScore(centroid, 2850, 750) * 0.4;
      addLogit(TOK.rsh, retroSibScore);
      addLogit(TOK.rzh, retroSibScore - (nacf >= 0.38 ? 0.25 : 1.5));

      // Labiodental [f] & glottal/velar [h / ɦ / x] (diffuse flat spectrum, lower sibilant peak)
      const diffuseFric =
        1.6 +
        2.2 * smoothstepRise(0.16, 0.42, flatness) +
        1.4 * smoothstepFall(0.42, 0.16, sibTotal);
      addLogit(TOK.f, diffuseFric + gaussScore(centroid, 2700, 1400) * 0.5);
      const glotScore =
        1.8 +
        2.0 * smoothstepRise(0.12, 0.36, flatness) +
        1.2 * smoothstepRise(0.25, 0.55, vocalCore) +
        (votToVowelSub <= 3 ? 0.7 : 0);
      addLogit(TOK.h, glotScore);
      addLogit(TOK.hv, glotScore + (nacf >= 0.32 ? 0.5 : -0.6));
      addLogit(TOK.x, glotScore - 0.3 + gaussScore(centroid, 2100, 900) * 0.5);
    }

    // 2. Plosive Releases & Affricates (transient burst + short VOT into upcoming vowel)
    const isPlosiveWindow =
      (burstStrength >= 0.26 && sibilantHoldCount <= 2) ||
      (nacf < 0.5 && votToVowelSub >= 1 && votToVowelSub <= 3 && sibTotal < 0.48);
    if (isPlosiveWindow) {
      const baseStop = 2.0 + 2.8 * burstStrength + (votToVowelSub <= 3 ? 0.9 : 0);
      const voicedStopBias = nacf >= 0.36 || lowMurmur >= 0.46 ? 0.55 : -0.55;
      const aspBonus = votToVowelSub >= 2 && votToVowelSub <= 4 && nacf < 0.36 ? 1.1 : -0.8;

      // Labial [p / b]: low diffuse burst (< 1550 Hz) + falling/low F2 locus
      const labCue =
        baseStop +
        1.5 * smoothstepFall(1750, 2900, centroid) +
        1.1 * smoothstepFall(1500, 2150, Math.min(f2, nextF2Norm));
      addLogit(TOK.p, labCue - voicedStopBias * 0.5);
      addLogit(TOK.b, labCue + voicedStopBias);

      // Dental/Alveolar [t / d]: high-frequency burst (> 2800 Hz) + ~1750 Hz coronal locus
      const corCue =
        baseStop +
        1.6 * smoothstepRise(2400, 4200, centroid) +
        0.7 * gaussScore(nextF2Norm, 1750, 550);
      addLogit(TOK.t, corCue - voicedStopBias * 0.5);
      addLogit(TOK.d, corCue + voicedStopBias);

      // Retroflex [ʈ / ɖ]: mid-high burst with lowered F3 (< 2380 Hz)
      const retCue = corCue + (nextF3Norm < 2380 || f3 < 2380 ? 0.75 : -0.55);
      addLogit(TOK.rt, retCue - voicedStopBias * 0.5);
      addLogit(TOK.rd, retCue + voicedStopBias);

      // Palatal / Affricate [c / ɟ]: strong 2.3-4.2 kHz palatal burst + high front F2
      const palStopCue =
        baseStop +
        1.7 * smoothstepRise(0.18, 0.45, palSib) +
        0.9 * smoothstepRise(1650, 2250, nextF2Norm);
      addLogit(TOK.c, palStopCue - voicedStopBias * 0.4);
      addLogit(TOK.jpal, palStopCue + voicedStopBias);

      // Velar [k / g]: compact mid-frequency burst (1300-2900 Hz) converging with upcoming vowel F2
      const velCue =
        baseStop +
        1.5 * gaussScore(centroid, clamp(nextF2Norm, 1300, 2600), 750) +
        0.8 * smoothstepFall(0.32, 0.12, alvSib);
      addLogit(TOK.k, velCue - voicedStopBias * 0.5);
      addLogit(TOK.g, velCue + voicedStopBias);

      if (aspBonus > 0) {
        addLogit(TOK.asp, baseStop + aspBonus);
      }
    }

    // 3. Voiced Sonorants: Vowels, Nasals, Liquids & Approximants
    if (nacf >= 0.30 || vocalCore >= 0.38) {
      const voiceStrength = 2.4 + 2.6 * smoothstepRise(0.28, 0.72, nacf);

      // Nasal murmur vs High Oral Vowel discrimination via low-murmur share + Fant tilt-compensated F2 prominence
      const nasalCue =
        smoothstepRise(0.46, 0.76, lowMurmur) *
        smoothstepFall(2.5, 9.5, f2Prom) *
        smoothstepFall(460, 280, f1);

      if (nasalCue >= 0.22) {
        const baseNasal = voiceStrength + 2.4 * nasalCue;
        const locusF2 = this.lastOralVowelF2 * 0.45 + f2 * 0.55;
        addLogit(TOK.m, baseNasal + 1.2 * smoothstepFall(1280, 1750, locusF2));
        addLogit(TOK.n, baseNasal + 1.0 + gaussScore(locusF2, 1620, 380) * 0.8);
        addLogit(TOK.rn, baseNasal + (f3 < 2360 ? 0.9 : -0.4));
        addLogit(TOK.ny, baseNasal + 1.1 * smoothstepRise(1850, 2300, locusF2));
        addLogit(
          TOK.ng,
          baseNasal +
            0.9 * smoothstepFall(1450, 950, locusF2) +
            0.6 * smoothstepFall(450, 280, Math.abs(f3 - f2))
        );
      }

      // Liquids & Semivowels [l, r/ɹ/ɾ, j, w/v]
      const latScore =
        voiceStrength -
        0.5 +
        1.9 * smoothstepRise(3.5, 9.5, latValley) +
        gaussScore(f1, 390, 130) * 0.7 +
        gaussScore(f2, 1520, 420) * 0.5;
      addLogit(TOK.l, latScore);

      const rhoticScore =
        voiceStrength -
        0.4 +
        2.3 * smoothstepFall(2380, 1850, f3) +
        0.8 * smoothstepFall(700, 350, f3 - f2);
      addLogit(TOK.r, rhoticScore);
      addLogit(TOK.rapprox, rhoticScore + 0.15);
      if (dLogE1 < -0.6 || dLogE1 > 0.8) {
        addLogit(TOK.flap, rhoticScore + 0.45);
      }

      // Palatal glide [j] (very low F1 < 340, very high F2 > 2150) & Labial-velar [w/v] (low F1, low F2 < 980)
      const glideJ =
        voiceStrength - 0.3 + 1.6 * smoothstepFall(380, 250, f1) + 1.8 * smoothstepRise(2050, 2500, f2);
      addLogit(TOK.j, glideJ);

      const glideW =
        voiceStrength - 0.3 + 1.5 * smoothstepFall(420, 270, f1) + 1.8 * smoothstepFall(1080, 720, f2);
      addLogit(TOK.w, glideW);
      addLogit(TOK.v, glideW + (zcr >= 0.08 ? 0.45 : -0.15));

      // Oral Vowels in normalized (F1, F2) space
      const oralBoost =
        voiceStrength +
        1.5 * smoothstepRise(0.35, 0.72, vocalCore) +
        0.9 * smoothstepRise(-2.0, 5.5, f2Prom) -
        1.6 * nasalCue +
        0.4 * smoothstepFall(320, 140, bw1);

      const scoreA = oralBoost + 1.35 * (gaussScore(f1, 730, 165) + gaussScore(f2, 1240, 280));
      const scoreE = oralBoost + 1.3 * (gaussScore(f1, 475, 115) + gaussScore(f2, 1980, 310));
      const scoreEps = oralBoost + 1.25 * (gaussScore(f1, 585, 120) + gaussScore(f2, 1820, 300));
      const scoreSchwa = oralBoost + 1.15 * (gaussScore(f1, 510, 130) + gaussScore(f2, 1480, 290));
      const scoreIbar = oralBoost + 1.2 * (gaussScore(f1, 360, 105) + gaussScore(f2, 1560, 280));
      const scoreI = oralBoost + 1.4 * (gaussScore(f1, 305, 95) + gaussScore(f2, 2320, 340));
      const scoreO = oralBoost + 1.35 * (gaussScore(f1, 485, 115) + gaussScore(f2, 880, 235));
      const scoreU = oralBoost + 1.4 * (gaussScore(f1, 330, 100) + gaussScore(f2, 790, 235));

      addLogit(TOK.a, scoreA);
      addLogit(TOK.e, scoreE);
      addLogit(TOK.eps, scoreEps);
      addLogit(TOK.schwa, scoreSchwa);
      addLogit(TOK.ibar, scoreIbar);
      addLogit(TOK.i, scoreI);
      addLogit(TOK.icap, scoreI - 0.35);
      addLogit(TOK.o, scoreO);
      addLogit(TOK.openo, scoreO - 0.25);
      addLogit(TOK.u, scoreU);
      addLogit(TOK.ucap, scoreU - 0.3);

      if (nacf >= 0.52 && nasalCue < 0.35 && vocalCore >= 0.48) {
        this.lastOralVowelF2 = this.lastOralVowelF2 * 0.6 + f2 * 0.4;
      }
    }

    // Find winning phone token & calibrate blank equilibrium for prolonged melodic chanting holds
    let bestId = 1;
    let bestLogit = -11.5;
    for (let id = 1; id < ZIPA_VOCAB_SIZE; id++) {
      if (logits[id] > bestLogit) {
        bestLogit = logits[id];
        bestId = id;
      }
    }

    if (bestId === this.holdTokenId && flux < 0.65) {
      this.holdSteadyFrames++;
    } else {
      this.holdTokenId = bestId;
      this.holdSteadyFrames = 1;
    }

    // Emit Sanskrit vowel length companion (`ː`) on sustained steady vowels (>= 6 frames = 120 ms)
    const isVowelWinner =
      bestId === TOK.a ||
      bestId === TOK.e ||
      bestId === TOK.eps ||
      bestId === TOK.i ||
      bestId === TOK.o ||
      bestId === TOK.u;
    if (isVowelWinner && this.holdSteadyFrames >= 6 && TOK.long > 0) {
      logits[TOK.long] = Math.max(logits[TOK.long], bestLogit - 0.55);
    }

    // Melodic hold equilibrium: during initial attack (frames 1..4), phone dominates strongly over <blk>;
    // on prolonged steady holds (>= 5 frames), raise <blk> to `bestLogit + 0.48` so `logP(blank) >= -0.68`
    // (zero chatter-debt false trips!) while keeping the phone posterior strong (zero blank-collapse!).
    if (this.holdSteadyFrames >= 5) {
      const ramp = smoothstepRise(4, 8, this.holdSteadyFrames);
      logits[0] = bestLogit + (-1.6 * (1 - ramp) + 0.48 * ramp);
    } else {
      logits[0] = bestLogit - 1.85 + (1 - speechProb) * 2.2;
    }

    // Log-softmax normalization across all 127 tokens
    let maxL = logits[0];
    for (let id = 1; id < ZIPA_VOCAB_SIZE; id++) {
      if (logits[id] > maxL) maxL = logits[id];
    }
    let sumExp = 0;
    for (let id = 0; id < ZIPA_VOCAB_SIZE; id++) {
      sumExp += Math.exp(logits[id] - maxL);
    }
    const logZ = maxL + Math.log(Math.max(1e-12, sumExp));
    for (let id = 0; id < ZIPA_VOCAB_SIZE; id++) {
      outLogProbs[id] = logits[id] - logZ;
    }
  }

  private writeSilenceRow(outLogProbs: Float32Array): void {
    outLogProbs.fill(-12.5);
    // log(1 - 126 * exp(-12.5)) ≈ -0.00047
    outLogProbs[0] = -0.0005;
  }
}
