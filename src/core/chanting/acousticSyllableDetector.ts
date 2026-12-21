/**
 * src/core/chanting/acousticSyllableDetector.ts
 *
 * Pure, deterministic K-song-grade real-time vocal syllable-nucleus & legato flow engine
 * for Chanting Mode ("念诵模式").
 *
 * Designed like professional karaoke tracking (全民K歌 / Apple Music Sing):
 * 1. Zero-latency local vocal activity + harmonic periodicity check (rejects keyboard clicks,
 *    room fans, and broadband hiss while picking up soft meditative chanting cleanly).
 * 2. Dual-mechanism syllable advancement:
 *    - Crisp syllable onset & valley-retrigger detection for articulated chanting.
 *    - Adaptive-tempo continuous legato flow for unbroken single-breath Dhāraṇī chanting
 *      (stops instantaneously the moment the user pauses voicing!).
 * 3. Smooth sub-syllable fill ratio (`activeSyllableFill` in `[0, 1]`) for real-time
 *    left-to-right karaoke color sweep on the active character across all script columns.
 */

import type { ChantingSensitivity } from './chantingAlignmentEngine';

export interface AcousticFrameInput {
  /** RMS amplitude in human voice fundamental/formant band (120Hz–3600Hz), normalized [0, 1] */
  speechRms: number;
  /** Broadband RMS amplitude [0, 1] */
  fullRms: number;
  /** Spectral flatness in [0, 1] (0 = pure tonal/voiced harmonic, 1 = flat white noise) */
  spectralFlatness: number;
  /** Monotonic timestamp in milliseconds */
  nowMs: number;
  /** Optional time-domain zero-crossing rate [0, 1] (voiced vowels typically < 0.28) */
  zeroCrossingRate?: number;
  /** Optional low-mid formant energy share (120–1400Hz / speech band) in [0, 1] */
  vocalHarmonicShare?: number;
}

export interface AcousticDetectorConfig {
  sensitivity: ChantingSensitivity;
  /** Expected prosodic weight of the current target syllable */
  currentWeight?: 'guru' | 'laghu';
  /** Expected character/sub-beat complexity of the current syllable (e.g. 2 for multi-char 萨姆) */
  syllableComplexity?: number;
}

export type AcousticTriggerReason = 'none' | 'onset' | 'valley' | 'legato';

export interface AcousticStepResult {
  /** True when a distinct new chanted syllable was confirmed on this frame */
  syllableDetected: boolean;
  /** Which mechanism confirmed the syllable step */
  triggerReason: AcousticTriggerReason;
  /** True when user is actively voicing speech right now */
  isVoiced: boolean;
  /** True when speech has been silent for >= phrasePauseMs after at least 1 voiced syllable */
  phrasePauseDetected: boolean;
  /** Smooth karaoke left-to-right sweep progress [0, 1] across the active syllable */
  activeSyllableFill: number;
  /** Total voiced duration accumulated on the current line (ms) */
  totalVoicedMsOnLine: number;
  /** Voiced duration accumulated since the last syllable emission (ms) */
  voicedMsSinceLastStep: number;
  /** Normalized meter level [0, 1] for waveform visualization */
  meterLevel: number;
  /** Current adaptive ambient noise floor */
  noiseFloor: number;
  /** Current calibrated laghu syllable duration in ms */
  tempoMsPerLaghu: number;
}

export interface AcousticDetectorState {
  noiseFloor: number;
  smoothedEnergy: number;
  inSyllable: boolean;
  voicedStartMs: number;
  peakEnergyInSyllable: number;
  syllableEmittedForBurst: boolean;
  lastEmissionMs: number;
  lastVoicedMs: number;
  lastFrameMs: number;
  hadAnyVoiceSinceReset: boolean;
  phrasePauseEmitted: boolean;
  /** Continuous voiced time accumulated toward current syllable sweep / legato step (ms) */
  voicedAccumMsInUnit: number;
  /** Total voiced time accumulated on the active line (ms) */
  totalVoicedMsOnLine: number;
  /** Dynamically calibrated base laghu syllable duration (ms), adapted to user's real tempo */
  tempoMsPerLaghu: number;
  /** Previous unit's prosodic weight for accurate inter-onset tempo estimation */
  lastEmittedWeight: 'guru' | 'laghu';
}

const SENSITIVITY_PARAMS: Record<
  ChantingSensitivity,
  {
    onsetMultiplier: number;
    minAbsoluteRms: number;
    retriggerDropRatio: number;
    maxFlatness: number;
    maxZcr: number;
    minVoicedDurationMs: number;
    laghuCooldownMs: number;
    guruCooldownMs: number;
    legatoFactor: number;
    phrasePauseMs: number;
  }
> = {
  gentle: {
    onsetMultiplier: 2.6,
    minAbsoluteRms: 0.022,
    retriggerDropRatio: 0.62,
    maxFlatness: 0.66,
    maxZcr: 0.30,
    minVoicedDurationMs: 65,
    laghuCooldownMs: 205,
    guruCooldownMs: 295,
    legatoFactor: 1.28,
    phrasePauseMs: 460,
  },
  balanced: {
    onsetMultiplier: 2.1,
    minAbsoluteRms: 0.014,
    retriggerDropRatio: 0.70,
    maxFlatness: 0.74,
    maxZcr: 0.34,
    minVoicedDurationMs: 50,
    laghuCooldownMs: 160,
    guruCooldownMs: 230,
    legatoFactor: 1.12,
    phrasePauseMs: 360,
  },
  sensitive: {
    onsetMultiplier: 1.65,
    minAbsoluteRms: 0.009,
    retriggerDropRatio: 0.78,
    maxFlatness: 0.80,
    maxZcr: 0.38,
    minVoicedDurationMs: 40,
    laghuCooldownMs: 130,
    guruCooldownMs: 185,
    legatoFactor: 0.98,
    phrasePauseMs: 290,
  },
};

const DEFAULT_TEMPO_MS_PER_LAGHU = 260;
const MIN_TEMPO_MS_PER_LAGHU = 165;
const MAX_TEMPO_MS_PER_LAGHU = 480;

export function createAcousticDetectorState(): AcousticDetectorState {
  return {
    noiseFloor: 0.007,
    smoothedEnergy: 0,
    inSyllable: false,
    voicedStartMs: 0,
    peakEnergyInSyllable: 0,
    syllableEmittedForBurst: false,
    lastEmissionMs: -10000,
    lastVoicedMs: -10000,
    lastFrameMs: 0,
    hadAnyVoiceSinceReset: false,
    phrasePauseEmitted: false,
    voicedAccumMsInUnit: 0,
    totalVoicedMsOnLine: 0,
    tempoMsPerLaghu: DEFAULT_TEMPO_MS_PER_LAGHU,
    lastEmittedWeight: 'laghu',
  };
}

export function resetAcousticLineTracking(state: AcousticDetectorState): void {
  state.hadAnyVoiceSinceReset = false;
  state.phrasePauseEmitted = false;
  state.inSyllable = false;
  state.syllableEmittedForBurst = false;
  state.peakEnergyInSyllable = 0;
  state.voicedAccumMsInUnit = 0;
  state.totalVoicedMsOnLine = 0;
  // Intentionally preserve `noiseFloor` and `tempoMsPerLaghu` across lines so user pacing stays calibrated!
}

/**
 * Calibrates the user's personal chanting tempo (ms per laghu beat) from verified ASR or onset intervals.
 */
export function calibrateAcousticTempo(
  state: AcousticDetectorState,
  observedMsPerLaghu: number
): void {
  if (!Number.isFinite(observedMsPerLaghu)) return;
  if (observedMsPerLaghu < 120 || observedMsPerLaghu > 650) return;
  const clamped = Math.max(
    MIN_TEMPO_MS_PER_LAGHU,
    Math.min(MAX_TEMPO_MS_PER_LAGHU, observedMsPerLaghu)
  );
  state.tempoMsPerLaghu = state.tempoMsPerLaghu * 0.72 + clamped * 0.28;
}

/**
 * Notifies the acoustic tracker that ASR or a manual click already advanced the cursor,
 * resetting the active syllable fill cleanly so acoustic doesn't double-step the same syllable.
 */
export function syncAcousticAfterExternalAdvance(
  state: AcousticDetectorState,
  nowMs: number
): void {
  state.voicedAccumMsInUnit = 0;
  state.lastEmissionMs = nowMs;
  state.syllableEmittedForBurst = true;
  state.hadAnyVoiceSinceReset = true;
}

/**
 * Computes real-time speech-band RMS, full-band RMS, spectral flatness, zero-crossing rate,
 * and low-mid vocal formant share from Web Audio `AnalyserNode` snapshots.
 */
export function extractAcousticFrameFromAnalyser(
  timeDomain: Float32Array,
  freqBytes: Uint8Array,
  sampleRate: number,
  nowMs: number
): AcousticFrameInput {
  let sumSq = 0;
  let zeroCrossings = 0;
  let prev = timeDomain.length > 0 ? timeDomain[0] : 0;

  for (let i = 0; i < timeDomain.length; i++) {
    const v = timeDomain[i];
    sumSq += v * v;
    if (i > 0 && ((v >= 0 && prev < 0) || (v < 0 && prev >= 0))) {
      zeroCrossings++;
    }
    prev = v;
  }
  const fullRms = Math.sqrt(sumSq / Math.max(1, timeDomain.length));
  const zeroCrossingRate = zeroCrossings / Math.max(1, timeDomain.length - 1);

  const nyquist = Math.max(1000, sampleRate / 2);
  const binCount = freqBytes.length;
  const binHz = nyquist / Math.max(1, binCount);
  const lowBin = Math.max(1, Math.floor(110 / binHz));
  const midHighBin = Math.min(binCount - 1, Math.ceil(1500 / binHz));
  const highBin = Math.min(binCount - 1, Math.ceil(3600 / binHz));

  let speechPowerSum = 0;
  let vocalCorePowerSum = 0;
  let totalPowerSum = 0;
  let logSum = 0;
  let speechBins = 0;

  for (let b = 0; b < binCount; b++) {
    const mag = freqBytes[b] / 255;
    const pwr = mag * mag;
    totalPowerSum += pwr;
    if (b >= lowBin && b <= highBin) {
      speechPowerSum += pwr;
      if (b <= midHighBin) {
        vocalCorePowerSum += pwr;
      }
      logSum += Math.log(Math.max(1e-6, pwr));
      speechBins++;
    }
  }

  const speechRatio = totalPowerSum > 1e-8 ? Math.min(1, speechPowerSum / totalPowerSum) : 0;
  const speechRms = fullRms * Math.sqrt(Math.max(0, speechRatio));
  const vocalHarmonicShare =
    speechPowerSum > 1e-8 ? Math.min(1, vocalCorePowerSum / speechPowerSum) : 0;

  let spectralFlatness = 1;
  if (speechBins > 0 && speechPowerSum > 1e-8) {
    const arithMean = speechPowerSum / speechBins;
    const geomMean = Math.exp(logSum / speechBins);
    spectralFlatness = Math.max(0, Math.min(1, geomMean / Math.max(1e-8, arithMean)));
  }

  return {
    speechRms,
    fullRms,
    spectralFlatness,
    nowMs,
    zeroCrossingRate,
    vocalHarmonicShare,
  };
}

/**
 * Feeds one audio analysis frame (~16–33ms) into the K-song vocal syllable & legato flow state machine.
 */
export function stepAcousticSyllableDetector(
  state: AcousticDetectorState,
  frame: AcousticFrameInput,
  config: AcousticDetectorConfig
): AcousticStepResult {
  const params = SENSITIVITY_PARAMS[config.sensitivity] ?? SENSITIVITY_PARAMS.balanced;
  const speechRms = Math.max(0, frame.speechRms);
  const dt = state.lastFrameMs > 0 ? Math.max(1, Math.min(200, frame.nowMs - state.lastFrameMs)) : 20;
  state.lastFrameMs = frame.nowMs;

  // Fast attack, responsive release envelope smoother
  const alpha = speechRms > state.smoothedEnergy ? 0.58 : 0.30;
  state.smoothedEnergy = state.smoothedEnergy * (1 - alpha) + speechRms * alpha;

  const energy = state.smoothedEnergy;
  const speechShare = frame.fullRms > 1e-5 ? speechRms / frame.fullRms : 0;
  const onsetThreshold = Math.max(params.minAbsoluteRms, state.noiseFloor * params.onsetMultiplier);
  const releaseThreshold = onsetThreshold * 0.60;

  const zcrOk =
    frame.zeroCrossingRate === undefined ? true : frame.zeroCrossingRate <= params.maxZcr;
  const formantOk =
    frame.vocalHarmonicShare === undefined ? true : frame.vocalHarmonicShare >= 0.24;

  const isTonalSpeech =
    frame.spectralFlatness <= params.maxFlatness && speechShare >= 0.30 && zcrOk && formantOk;
  const isVoiced = energy >= onsetThreshold && isTonalSpeech;

  // Slowly adapt background noise floor during non-voiced frames
  if (!isVoiced && energy < onsetThreshold * 1.15) {
    const floorAlpha = Math.min(0.08, (dt / 1000) * 0.9);
    state.noiseFloor = Math.max(
      0.004,
      Math.min(0.055, state.noiseFloor * (1 - floorAlpha) + energy * floorAlpha)
    );
  }

  const currentWeight = config.currentWeight ?? 'laghu';
  const complexityBoost =
    config.syllableComplexity && config.syllableComplexity > 1
      ? Math.min(1.45, 1 + (config.syllableComplexity - 1) * 0.28)
      : 1;
  const weightMultiplier = currentWeight === 'guru' ? 1.32 : 1.0;
  const expectedUnitMs = state.tempoMsPerLaghu * weightMultiplier * complexityBoost;
  const minCooldown =
    currentWeight === 'guru' ? params.guruCooldownMs : params.laghuCooldownMs;

  let syllableDetected = false;
  let triggerReason: AcousticTriggerReason = 'none';
  let wasValleyRetrigger = false;

  if (isVoiced) {
    state.lastVoicedMs = frame.nowMs;
    state.phrasePauseEmitted = false;
    state.totalVoicedMsOnLine += dt;
    state.voicedAccumMsInUnit += dt;

    if (!state.inSyllable) {
      state.inSyllable = true;
      state.voicedStartMs = frame.nowMs;
      state.peakEnergyInSyllable = energy;
      state.syllableEmittedForBurst = false;
    } else {
      // Detect dipped-valley re-onset during legato chanting (e.g. "sa-myak-saṃ-bud-dha")
      if (energy > state.peakEnergyInSyllable) {
        state.peakEnergyInSyllable = energy;
      } else if (
        state.syllableEmittedForBurst &&
        energy <= state.peakEnergyInSyllable * params.retriggerDropRatio
      ) {
        state.peakEnergyInSyllable = energy;
        state.syllableEmittedForBurst = false;
        state.voicedStartMs = frame.nowMs;
        wasValleyRetrigger = true;
      }
    }

    const voicedDuration = frame.nowMs - state.voicedStartMs;
    const sinceLastEmission = frame.nowMs - state.lastEmissionMs;

    // Mechanism 1: Articulated syllable nucleus onset / valley peak
    if (
      !state.syllableEmittedForBurst &&
      voicedDuration >= params.minVoicedDurationMs &&
      sinceLastEmission >= minCooldown
    ) {
      syllableDetected = true;
      triggerReason = wasValleyRetrigger ? 'valley' : 'onset';
      if (state.hadAnyVoiceSinceReset && sinceLastEmission >= 140 && sinceLastEmission <= 720) {
        const normFactor = state.lastEmittedWeight === 'guru' ? 1.32 : 1.0;
        calibrateAcousticTempo(state, sinceLastEmission / normFactor);
      }
      state.syllableEmittedForBurst = true;
      state.lastEmissionMs = frame.nowMs;
      state.lastEmittedWeight = currentWeight;
      state.hadAnyVoiceSinceReset = true;
      state.voicedAccumMsInUnit = Math.min(55, voicedDuration);
    } else if (
      // Mechanism 2: K-song continuous monotone legato flow (single-breath smooth chanting!)
      // Only fires while user's genuine tonal voice is continuously active — freezes immediately on silence.
      state.syllableEmittedForBurst &&
      state.voicedAccumMsInUnit >= expectedUnitMs * params.legatoFactor &&
      sinceLastEmission >= Math.max(minCooldown, expectedUnitMs * 0.85)
    ) {
      syllableDetected = true;
      triggerReason = 'legato';
      state.lastEmissionMs = frame.nowMs;
      state.lastEmittedWeight = currentWeight;
      state.hadAnyVoiceSinceReset = true;
      state.voicedAccumMsInUnit = 0;
      state.peakEnergyInSyllable = energy;
    }
  } else if (
    state.inSyllable &&
    (energy < releaseThreshold ||
      frame.nowMs - state.lastVoicedMs >= 45 ||
      (state.syllableEmittedForBurst &&
        energy <= state.peakEnergyInSyllable * params.retriggerDropRatio))
  ) {
    state.inSyllable = false;
    state.syllableEmittedForBurst = false;
    state.peakEnergyInSyllable = 0;
  }

  let phrasePauseDetected = false;
  if (
    state.hadAnyVoiceSinceReset &&
    !state.phrasePauseEmitted &&
    !isVoiced &&
    frame.nowMs - state.lastVoicedMs >= params.phrasePauseMs
  ) {
    phrasePauseDetected = true;
    state.phrasePauseEmitted = true;
  }

  // Smooth K-song sweep progress [0, 1] across the currently active syllable
  const rawFill = state.voicedAccumMsInUnit / Math.max(120, expectedUnitMs);
  const activeSyllableFill = state.hadAnyVoiceSinceReset
    ? Math.max(0.18, Math.min(1, 0.18 + rawFill * 0.82))
    : Math.max(0, Math.min(0.95, rawFill));

  const meterLevel = Math.max(
    0,
    Math.min(1, (energy - state.noiseFloor * 0.55) / Math.max(0.045, onsetThreshold * 3.4))
  );

  return {
    syllableDetected,
    triggerReason,
    isVoiced,
    phrasePauseDetected,
    activeSyllableFill,
    totalVoicedMsOnLine: state.totalVoicedMsOnLine,
    voicedMsSinceLastStep: state.voicedAccumMsInUnit,
    meterLevel,
    noiseFloor: state.noiseFloor,
    tempoMsPerLaghu: state.tempoMsPerLaghu,
  };
}
