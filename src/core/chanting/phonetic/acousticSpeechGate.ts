/**
 * src/core/chanting/phonetic/acousticSpeechGate.ts
 *
 * Pure TypeScript, zero-DOM, deterministic per-20ms-frame physical acoustic speech gate
 * for anti-cough, anti-throat-clearing, and anti-mouse-click rejection in live chanting.
 *
 * Pipeline (16 kHz mono PCM, 320-sample / 20 ms hop, 400-sample / 25 ms analysis window):
 *   1. Internal 85 Hz 2nd-order Butterworth high-pass filter (safe even if caller passes raw PCM).
 *   2. Time-domain energy, peak, Crest Factor (peak / rms), ZCR, and high-frequency impulse ratio.
 *   3. 1600 Hz 2nd-order Butterworth low-pass vocal-core energy share (zero FFT cost).
 *   4. Normalized Autocorrelation Function (NACF) pitch periodicity in F0 ∈ [80, 450] Hz (lags 35..200).
 *   5. Adaptive minimum-statistics ambient noise floor (fast decay, slow rise on non-voiced frames).
 *   6. Short-burst duration filter (< 40 ms isolated impulse killer) + symmetric ±2 frame (40 ms)
 *      temporal lookaround protecting voiceless consonant onsets (s, sh, t, k, p) before vowels.
 *   7. Optional asymmetric fusion with Silero VAD v5 neural speech probabilities.
 */

export const GATE_SAMPLE_RATE = 16000;
export const GATE_HOP_SAMPLES = 320; // 20 ms @ 16 kHz (matches SAMPLES_PER_OUTPUT_FRAME)
export const GATE_WIN_SAMPLES = 400; // 25 ms @ 16 kHz (matches Kaldi fbank window)
export const GATE_NACF_MIN_LAG = 35; // ~457 Hz max F0
export const GATE_NACF_MAX_LAG = 240; // ~66.7 Hz min F0 (covers deep male chanting)
export const GATE_NACF_CORR_LEN = GATE_WIN_SAMPLES - GATE_NACF_MAX_LAG; // 160 samples (10 ms)

export interface AcousticSpeechGateConfig {
  /** Minimum clamped ambient noise floor RMS (prevents div-by-zero in digital silence) */
  minNoiseFloor: number;
  /** Maximum clamped ambient noise floor RMS (prevents runaway floor in loud rooms) */
  maxNoiseFloor: number;
  /** Fast decay factor when frame RMS < noiseFloor */
  noiseFloorDecayAlpha: number;
  /** Slow rise factor only on non-voiced / low-SNR frames */
  noiseFloorRiseAlpha: number;
  /** Minimum SNR (rms / noiseFloor) ramp start / full */
  snrEdgeLow: number;
  snrEdgeHigh: number;
  /** Absolute RMS ramp start / full (passes quiet chanting at RMS = 0.012 with margin) */
  rmsEdgeLow: number;
  rmsEdgeHigh: number;
  /** NACF pitch periodicity ramp (67–457 Hz) */
  nacfEdgeLow: number;
  nacfEdgeHigh: number;
  /** Time-domain zero-crossing rate upper ramp */
  zcrEdgeLow: number;
  zcrEdgeHigh: number;
  /** High-frequency impulse energy proxy ramp: rms(diff(x)) / rms(x) */
  hfRatioEdgeLow: number;
  hfRatioEdgeHigh: number;
  /** Crest factor (peak / rms) upper ramp */
  crestEdgeLow: number;
  crestEdgeHigh: number;
  /** Low-mid vocal band energy share (120–1600 Hz / total) lower ramp */
  vocalBandEdgeLow: number;
  vocalBandEdgeHigh: number;
  /** Isolated short-burst impulse killer: consecutive frames required before full pass */
  minBurstFrames: number;
  /** Candidate threshold for counting toward burst duration */
  burstCandidateThreshold: number;
  /** Temporal lookaround (frames) protecting voiceless consonant onsets (s, sh, t, k, p) */
  onsetLookbackFrames: number;
  onsetLookaheadFrames: number;
  /** Optional fusion weights when Silero VAD v5 probability is provided */
  vadWeight: number;
  acousticWeight: number;
  /** Skip internal HPF when upstream audio graph already applied a 65 Hz high-pass filter */
  skipInputHpf?: boolean;
}

export const DEFAULT_ACOUSTIC_SPEECH_GATE_CONFIG: AcousticSpeechGateConfig = {
  minNoiseFloor: 0.0015,
  maxNoiseFloor: 0.04,
  noiseFloorDecayAlpha: 0.25,
  noiseFloorRiseAlpha: 0.008,
  snrEdgeLow: 1.6,
  snrEdgeHigh: 3.2,
  rmsEdgeLow: 0.004,
  rmsEdgeHigh: 0.010,
  nacfEdgeLow: 0.22,
  nacfEdgeHigh: 0.48,
  zcrEdgeLow: 0.22,
  zcrEdgeHigh: 0.38,
  hfRatioEdgeLow: 0.75,
  hfRatioEdgeHigh: 1.25,
  crestEdgeLow: 4.5,
  crestEdgeHigh: 7.0,
  vocalBandEdgeLow: 0.25,
  vocalBandEdgeHigh: 0.55,
  minBurstFrames: 2,
  burstCandidateThreshold: 0.35,
  onsetLookbackFrames: 4,
  onsetLookaheadFrames: 9,
  vadWeight: 0.55,
  acousticWeight: 0.45,
  skipInputHpf: false,
};

export interface AcousticGateFrameFeatures {
  rms: number;
  peak: number;
  crestFactor: number;
  zcr: number;
  /** Spectral tilt proxy: rms(x[n] - x[n-1]) / rms(x) */
  hfImpulseRatio: number;
  /** Peak Normalized Autocorrelation in lags 35..240 (67–457 Hz) */
  nacfPeak: number;
  /** Lag corresponding to nacfPeak (samples) */
  nacfLag: number;
  /** Energy ratio in <=1600 Hz vocal core vs total band energy [0, 1] */
  vocalBandShare: number;
  snr: number;
  noiseFloor: number;
}

export interface AcousticGateFrameResult {
  features: AcousticGateFrameFeatures;
  /** Raw per-frame acoustic speech probability before burst/lookaround smoothing */
  rawAcousticSpeechProb: number;
  /** Burst-filtered acoustic speech probability in [0, 1] */
  acousticSpeechProb: number;
  /** Final speech probability (fused with optional Silero VAD v5 prob) in [0, 1] */
  speechProb: number;
  /** True when frame is likely an isolated impulse click (< 40 ms) */
  isImpulseClick: boolean;
  /** True when frame matches sustained non-periodic cough/throat-clearing noise */
  isNonPeriodicNoise: boolean;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Fuses physical acoustic speech probability with optional neural Silero VAD v5 probability.
 * Uses an asymmetric acoustic veto so neither a mechanical click fooling VAD nor a cough
 * with brief broadband resonance can easily pass, while protecting monotone periodic chanting
 * vowels when Silero VAD dips.
 */
export function fuseSpeechProbability(
  acousticProb: number,
  vadProb: number | undefined,
  cfg: Pick<AcousticSpeechGateConfig, 'acousticWeight' | 'vadWeight'> = DEFAULT_ACOUSTIC_SPEECH_GATE_CONFIG
): number {
  const ac = Number.isFinite(acousticProb) ? clamp01(acousticProb) : 0;
  if (vadProb === undefined || !Number.isFinite(vadProb)) {
    return ac;
  }
  const vp = clamp01(vadProb);
  const blended = cfg.acousticWeight * ac + cfg.vadWeight * vp;
  // When Silero VAD v5 is strongly confident (vp >= 0.75) and the frame is not a pure
  // impulse click or digital silence (ac >= 0.06), trust neural VAD so soft vowels
  // (e.g. /u/ in "bu") and plosive bursts (b/d/p/t) on reverberant laptop mics pass cleanly.
  if (vp >= 0.75 && ac >= 0.06) {
    return clamp01(Math.max(blended, vp * 0.72));
  }
  // Protect sustained/monotone harmonic chanting vowels (e.g. prolonged "oṃ / āāā")
  // when Silero VAD (trained on conversational speech) dips to 0.04..0.45.
  if (ac >= 0.62 && vp >= 0.12) {
    return clamp01(Math.max(blended, ac * 0.78));
  }
  if (ac >= 0.78 && vp >= 0.04) {
    return clamp01(Math.max(blended, ac * 0.72));
  }
  const vetoFactor = Math.min(1, Math.max(ac, 0.15) / 0.35);
  return clamp01(blended * vetoFactor);
}

/** Precomputed 2nd-order Butterworth biquad coefficients at 16 kHz. */
interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeButterworthHighpass(fc: number, fs: number): BiquadCoeffs {
  const w0 = (2 * Math.PI * fc) / fs;
  const cosW0 = Math.cos(w0);
  const alpha = Math.sin(w0) / Math.SQRT2; // Q = 1 / sqrt(2)
  const a0 = 1 + alpha;
  return {
    b0: (1 + cosW0) / 2 / a0,
    b1: -(1 + cosW0) / a0,
    b2: (1 + cosW0) / 2 / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  };
}

function makeButterworthLowpass(fc: number, fs: number): BiquadCoeffs {
  const w0 = (2 * Math.PI * fc) / fs;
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
}

const HPF_65_COEFFS = makeButterworthHighpass(65, GATE_SAMPLE_RATE);
const LPF_1600_COEFFS = makeButterworthLowpass(1600, GATE_SAMPLE_RATE);

const RING_SLOTS = 512; // ~10.24 s of 20 ms frames (power of 2)
const RING_MASK = RING_SLOTS - 1;

/**
 * Stateful streaming physical acoustic speech gate operating on 16 kHz mono PCM.
 * Processes incoming PCM in 320-sample (20 ms) hops, caches per-frame probabilities
 * in a ring buffer keyed by global 20 ms frame index, and applies symmetric ±2-frame
 * temporal lookaround when reading frame windows so voiceless consonant onsets
 * (`s, sh, t, k, p`) adjacent to real vowels are preserved while isolated clicks/coughs
 * are crushed.
 */
export class AcousticSpeechGate {
  readonly cfg: AcousticSpeechGateConfig;
  private noiseFloor: number;
  private hpfZ1 = 0;
  private hpfZ2 = 0;

  // Rolling 16 kHz high-passed PCM buffer aligned to global sample clock
  private pcmRing = new Float32Array(GATE_WIN_SAMPLES * 8);
  private pcmStartSample = 0;
  private totalSamples = 0;
  private nextFrameIdx = 0;

  // Burst duration state
  private burstRun = 0;

  // Per-frame cached metrics in a ring buffer keyed by global 20 ms frame index
  private readonly rawRing = new Float32Array(RING_SLOTS);
  private readonly acRing = new Float32Array(RING_SLOTS);
  private readonly rmsRing = new Float32Array(RING_SLOTS);
  private readonly snrRing = new Float32Array(RING_SLOTS);
  private readonly tagRing = new Int32Array(RING_SLOTS).fill(-1);

  // Zero-allocation scratch buffer for per-frame 400-sample analysis
  private readonly winScratch = new Float32Array(GATE_WIN_SAMPLES);

  constructor(cfg: Partial<AcousticSpeechGateConfig> = {}) {
    this.cfg = { ...DEFAULT_ACOUSTIC_SPEECH_GATE_CONFIG, ...cfg };
    this.noiseFloor = Math.max(this.cfg.minNoiseFloor, 0.0025);
  }

  get processedFrames(): number {
    return this.nextFrameIdx;
  }

  get currentNoiseFloor(): number {
    return this.noiseFloor;
  }

  reset(): void {
    this.noiseFloor = Math.max(this.cfg.minNoiseFloor, 0.0025);
    this.hpfZ1 = 0;
    this.hpfZ2 = 0;
    this.pcmStartSample = 0;
    this.totalSamples = 0;
    this.nextFrameIdx = 0;
    this.burstRun = 0;
    this.tagRing.fill(-1);
  }

  /**
   * Pushes 16 kHz mono PCM samples into the gate, applies 85 Hz HPF, and evaluates
   * every newly completed 20 ms (320-sample) frame.
   */
  pushPcm(chunk: Float32Array): void {
    if (chunk.length === 0) return;
    const used = this.totalSamples - this.pcmStartSample;
    if (used + chunk.length > this.pcmRing.length) {
      const keepFrom = Math.max(this.pcmStartSample, this.totalSamples - GATE_WIN_SAMPLES * 2);
      const keep = this.totalSamples - keepFrom;
      const nextLen = Math.max(this.pcmRing.length, (keep + chunk.length) * 2);
      const next = new Float32Array(nextLen);
      next.set(this.pcmRing.subarray(keepFrom - this.pcmStartSample, used));
      this.pcmRing = next;
      this.pcmStartSample = keepFrom;
    }

    const dstOff = this.totalSamples - this.pcmStartSample;
    const dst = this.pcmRing;
    if (this.cfg.skipInputHpf) {
      dst.set(chunk, dstOff);
    } else {
      // Apply 65 Hz 2nd-order Butterworth HPF (Direct Form II Transposed) into pcmRing
      const { b0, b1, b2, a1, a2 } = HPF_65_COEFFS;
      let z1 = this.hpfZ1;
      let z2 = this.hpfZ2;
      for (let i = 0; i < chunk.length; i++) {
        const x = chunk[i];
        const y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        dst[dstOff + i] = y;
      }
      this.hpfZ1 = z1;
      this.hpfZ2 = z2;
    }
    this.totalSamples += chunk.length;

    // Evaluate every completed 20 ms frame [f * 320, f * 320 + 320)
    const winPad = GATE_WIN_SAMPLES - GATE_HOP_SAMPLES; // 80 samples left context
    while ((this.nextFrameIdx + 1) * GATE_HOP_SAMPLES <= this.totalSamples) {
      const f = this.nextFrameIdx;
      const fEnd = (f + 1) * GATE_HOP_SAMPLES;
      const wStart = fEnd - GATE_WIN_SAMPLES;
      if (wStart >= this.pcmStartSample) {
        this.winScratch.set(
          this.pcmRing.subarray(wStart - this.pcmStartSample, fEnd - this.pcmStartSample)
        );
      } else {
        // First frame (f = 0) has only 320 samples: zero-pad left 80 samples
        const availStart = Math.max(this.pcmStartSample, wStart);
        const pad = availStart - wStart;
        this.winScratch.fill(0, 0, Math.min(winPad, pad));
        this.winScratch.set(
          this.pcmRing.subarray(availStart - this.pcmStartSample, fEnd - this.pcmStartSample),
          pad
        );
      }
      this.evaluateAndStoreFrame(f, this.winScratch);
      this.nextFrameIdx = f + 1;
    }
  }

  /**
   * Evaluates a single 400-sample (25 ms @ 16 kHz) window without mutating the PCM ring.
   * Useful for deterministic unit tests and offline analysis.
   */
  evaluateWindow(win: Float32Array, vadProb?: number): AcousticGateFrameResult {
    const N = win.length;
    let sumSq = 0;
    let peak = 0;
    let zc = 0;
    let diffSumSq = 0;
    let prev = N > 0 ? win[0] : 0;

    // 1600 Hz LPF energy (Direct Form II Transposed, reset per window for deterministic frame score)
    const { b0, b1, b2, a1, a2 } = LPF_1600_COEFFS;
    let lpZ1 = 0;
    let lpZ2 = 0;
    let lpSumSq = 0;

    for (let i = 0; i < N; i++) {
      const x = win[i];
      sumSq += x * x;
      const ax = x < 0 ? -x : x;
      if (ax > peak) peak = ax;
      if (i > 0) {
        if ((x >= 0 && prev < 0) || (x < 0 && prev >= 0)) zc++;
        const d = x - prev;
        diffSumSq += d * d;
      }
      prev = x;

      const y = b0 * x + lpZ1;
      lpZ1 = b1 * x - a1 * y + lpZ2;
      lpZ2 = b2 * x - a2 * y;
      lpSumSq += y * y;
    }

    const rms = Math.sqrt(sumSq / Math.max(1, N));
    const crestFactor = peak / Math.max(rms, 1e-7);
    const zcr = N > 1 ? zc / (N - 1) : 0;
    const hfImpulseRatio = Math.sqrt(diffSumSq / Math.max(1, N - 1)) / Math.max(rms, 1e-7);
    const vocalBandShare = sumSq > 1e-10 ? clamp01(lpSumSq / sumSq) : 0;

    // Normalized Autocorrelation Function (NACF) over F0 ∈ [80, 450] Hz (lags 35..200)
    const corrLen = Math.min(GATE_NACF_CORR_LEN, Math.max(1, N - GATE_NACF_MAX_LAG));
    let e0 = 0;
    for (let i = 0; i < corrLen; i++) e0 += win[i] * win[i];

    let nacfPeak = 0;
    let nacfLag = GATE_NACF_MIN_LAG;
    if (e0 > 1e-10 && N >= GATE_NACF_MAX_LAG + corrLen) {
      let ek = 0;
      for (let i = 0; i < corrLen; i++) {
        const s = win[i + GATE_NACF_MIN_LAG];
        ek += s * s;
      }
      for (let lag = GATE_NACF_MIN_LAG; lag <= GATE_NACF_MAX_LAG; lag++) {
        let dot = 0;
        for (let i = 0; i < corrLen; i++) {
          dot += win[i] * win[i + lag];
        }
        const denom = Math.sqrt(Math.max(e0 * ek, 1e-12));
        const r = dot / denom;
        if (r > nacfPeak) {
          nacfPeak = r;
          nacfLag = lag;
        }
        if (lag < GATE_NACF_MAX_LAG) {
          const outS = win[lag];
          const inS = win[lag + corrLen];
          ek = Math.max(0, ek - outS * outS + inS * inS);
        }
      }
    }

    // Adaptive minimum-statistics ambient noise floor (fast decay, slow rise on non-voiced frames)
    const c = this.cfg;
    if (rms < this.noiseFloor) {
      this.noiseFloor = (1 - c.noiseFloorDecayAlpha) * this.noiseFloor + c.noiseFloorDecayAlpha * rms;
    } else if (nacfPeak < 0.45 || rms < this.noiseFloor * 2.5) {
      const capped = Math.min(rms, this.noiseFloor * 1.5);
      this.noiseFloor = (1 - c.noiseFloorRiseAlpha) * this.noiseFloor + c.noiseFloorRiseAlpha * capped;
    }
    this.noiseFloor = Math.max(c.minNoiseFloor, Math.min(c.maxNoiseFloor, this.noiseFloor));
    const snr = rms / this.noiseFloor;

    const snrScore = smoothstep(c.snrEdgeLow, c.snrEdgeHigh, snr) * smoothstep(c.rmsEdgeLow, c.rmsEdgeHigh, rms);
    const pitchScore = smoothstep(c.nacfEdgeLow, c.nacfEdgeHigh, nacfPeak);
    const zcrScore = 1 - smoothstep(c.zcrEdgeLow, c.zcrEdgeHigh, zcr);
    const hfScore = 1 - smoothstep(c.hfRatioEdgeLow, c.hfRatioEdgeHigh, hfImpulseRatio);
    const crestScore = 1 - smoothstep(c.crestEdgeLow, c.crestEdgeHigh, crestFactor);
    const bandScore = smoothstep(c.vocalBandEdgeLow, c.vocalBandEdgeHigh, vocalBandShare);

    const weighted =
      0.45 * pitchScore +
      0.18 * zcrScore +
      0.14 * hfScore +
      0.13 * bandScore +
      0.10 * crestScore;

    const rawAcousticSpeechProb = clamp01(
      snrScore * weighted * (0.20 + 0.80 * pitchScore) * (0.05 + 0.95 * crestScore)
    );

    const isImpulseClick = crestFactor >= 5.5 && hfImpulseRatio >= 1.0 && nacfPeak < 0.50;
    const isNonPeriodicNoise = snr >= 2.2 && nacfPeak < 0.38 && (zcr >= 0.30 || vocalBandShare < 0.40);

    // Burst duration check (< 40 ms isolated impulse killer)
    let acousticSpeechProb: number;
    if (rawAcousticSpeechProb >= c.burstCandidateThreshold && !isImpulseClick) {
      this.burstRun += 1;
      acousticSpeechProb = this.burstRun >= c.minBurstFrames ? rawAcousticSpeechProb : rawAcousticSpeechProb * 0.10;
    } else {
      this.burstRun = 0;
      acousticSpeechProb = isImpulseClick ? rawAcousticSpeechProb * 0.10 : rawAcousticSpeechProb;
    }

    const speechProb = fuseSpeechProbability(acousticSpeechProb, vadProb, c);

    return {
      features: {
        rms,
        peak,
        crestFactor,
        zcr,
        hfImpulseRatio,
        nacfPeak,
        nacfLag,
        vocalBandShare,
        snr,
        noiseFloor: this.noiseFloor,
      },
      rawAcousticSpeechProb,
      acousticSpeechProb,
      speechProb,
      isImpulseClick,
      isNonPeriodicNoise,
    };
  }

  private evaluateAndStoreFrame(frameIdx: number, win: Float32Array): void {
    const res = this.evaluateWindow(win);
    const slot = frameIdx & RING_MASK;
    this.rawRing[slot] = res.rawAcousticSpeechProb;
    this.acRing[slot] = res.acousticSpeechProb;
    this.rmsRing[slot] = res.features.rms;
    this.snrRing[slot] = res.features.snr;
    this.tagRing[slot] = frameIdx;

    // Retroactively promote the first frame of a confirmed >= 2-frame burst
    if (this.burstRun === this.cfg.minBurstFrames && frameIdx > 0) {
      const prevIdx = frameIdx - 1;
      const prevSlot = prevIdx & RING_MASK;
      if (this.tagRing[prevSlot] === prevIdx) {
        this.acRing[prevSlot] = this.rawRing[prevSlot];
      }
    }
  }

  /**
   * Returns protected & optionally VAD-fused per-frame speech probabilities for global frames
   * `[startFrame, startFrame + numFrames)`.
   *
   * Two-pass temporal onset/coda protection:
   *  - Forward lookahead (`1..onsetLookaheadFrames`, default 9 = 180 ms): protects voiceless stop
   *    closures & affricate/fricative onsets (`p/t/k/b/d/g/ts/tɕ/tʂ/s/ʃ`) that ZIPA's non-causal
   *    Conformer + 3-layer Conv2dSubsampling (+40 ms center shift) emits 60–160 ms BEFORE vowel
   *    RMS/VAD rises. Requires a genuine confirmed voiced speech nucleus ahead (isolated clicks and
   *    coughs have no confirmed nucleus and stay crushed).
   *  - Backward lookback (`1..onsetLookbackFrames`, default 4 = 80 ms): protects audible trailing
   *    voiceless codas (`-s`, `-ḥ`, `-t`, `-k`) immediately after a confirmed vowel nucleus.
   */
  sampleSpeechProbs(
    startFrame: number,
    numFrames: number,
    vadProbs?: Float32Array
  ): Float32Array {
    const out = new Float32Array(numFrames);
    if (numFrames <= 0) return out;
    const lb = this.cfg.onsetLookbackFrames;
    const la = this.cfg.onsetLookaheadFrames;
    const hasVad = vadProbs !== undefined && vadProbs.length > 0;

    const getAc = (f: number): number => {
      if (f < 0) return 0;
      const s = f & RING_MASK;
      return this.tagRing[s] === f ? this.acRing[s] : 0;
    };

    const acRaw = new Float32Array(numFrames);
    const fusedBase = new Float32Array(numFrames);
    const isNucleus = new Uint8Array(numFrames);

    for (let i = 0; i < numFrames; i++) {
      const f = startFrame + i;
      const ac = getAc(f);
      acRaw[i] = ac;
      const vp = hasVad && i < vadProbs!.length ? vadProbs![i] : undefined;
      const fused = fuseSpeechProbability(ac, vp, this.cfg);
      fusedBase[i] = fused;
      // Confirmed voiced speech nucleus: periodic vowel (ac >= 0.45) or strong non-click fused VAD
      if (ac >= 0.45 || (vp !== undefined && fused >= 0.50)) {
        isNucleus[i] = 1;
      }
    }

    for (let i = 0; i < numFrames; i++) {
      const f = startFrame + i;
      const slot = f & RING_MASK;
      let p = fusedBase[i];

      if (p < 0.72) {
        // 1. Forward lookahead (no RMS floor: voiceless stop closures are near-silent before the vowel)
        let maxFwd = 0;
        for (let d = 1; d <= la; d++) {
          const j = i + d;
          if (j < numFrames) {
            if (isNucleus[j] === 1 && fusedBase[j] > maxFwd) {
              maxFwd = fusedBase[j];
            }
          } else {
            const nac = getAc(f + d);
            if (nac >= 0.45 && nac > maxFwd) {
              maxFwd = nac;
            }
          }
        }
        if (maxFwd > 0) {
          p = Math.max(p, 0.85 * maxFwd);
        }

        // 2. Backward lookback (energy-guarded to protect trailing codas without bleeding into silence)
        if (p < 0.70 && this.tagRing[slot] === f) {
          const rms = this.rmsRing[slot];
          const snr = this.snrRing[slot];
          if (snr >= 1.2 && rms >= this.cfg.rmsEdgeLow * 0.5) {
            let maxBack = 0;
            for (let d = 1; d <= lb; d++) {
              const j = i - d;
              if (j >= 0) {
                if (isNucleus[j] === 1 && fusedBase[j] > maxBack) {
                  maxBack = fusedBase[j];
                }
              } else {
                const pac = getAc(f - d);
                if (pac >= 0.45 && pac > maxBack) {
                  maxBack = pac;
                }
              }
            }
            if (maxBack > 0) {
              p = Math.max(p, 0.78 * maxBack);
            }
          }
        }
      }

      out[i] = clamp01(p);
    }
    return out;
  }

  /**
   * Returns per-frame post-HPF RMS values for global 20 ms frames
   * `[startFrame, startFrame + numFrames)` for near-field primary-speaker energy gating.
   */
  sampleFrameRms(startFrame: number, numFrames: number): Float32Array {
    const out = new Float32Array(Math.max(0, numFrames));
    for (let i = 0; i < numFrames; i++) {
      const f = startFrame + i;
      const slot = f & RING_MASK;
      out[i] = this.tagRing[slot] === f ? this.rmsRing[slot] : 0;
    }
    return out;
  }
}
