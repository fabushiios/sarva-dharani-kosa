/**
 * src/core/chanting/acousticSyllableDetector.ts
 *
 * Pure, deterministic real-time vocal syllable-nucleus detector for Chanting Mode ("念诵模式").
 * Serves both as:
 * 1. A seamless zero-network fallback engine whenever browser Web Speech API is unavailable
 *    or unreachable (e.g. Firefox, offline sessions, or regions blocking cloud ASR endpoints).
 * 2. A live microphone voice-activity & phrase-pause telemetry source alongside Web Speech ASR.
 *
 * Filters out percussive transients (keyboard taps, mouse clicks) via minimum voiced duration
 * (`>= 55ms`) and rejects broadband hiss/noise via spectral flatness + speech-band energy ratio.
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
}

export interface AcousticDetectorConfig {
  sensitivity: ChantingSensitivity;
  /** Expected prosodic weight of the current target syllable */
  currentWeight?: 'guru' | 'laghu';
}

export interface AcousticStepResult {
  /** True when a distinct new chanted syllable nucleus was confirmed on this frame */
  syllableDetected: boolean;
  /** True when user is actively voicing speech right now */
  isVoiced: boolean;
  /** True when speech has been silent for >= phrasePauseMs after at least 1 voiced syllable */
  phrasePauseDetected: boolean;
  /** Normalized meter level [0, 1] for waveform visualization */
  meterLevel: number;
  /** Current adaptive ambient noise floor */
  noiseFloor: number;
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
}

const SENSITIVITY_PARAMS: Record<
  ChantingSensitivity,
  {
    onsetMultiplier: number;
    minAbsoluteRms: number;
    retriggerDropRatio: number;
    maxFlatness: number;
    minVoicedDurationMs: number;
    laghuCooldownMs: number;
    guruCooldownMs: number;
    phrasePauseMs: number;
  }
> = {
  gentle: {
    onsetMultiplier: 3.1,
    minAbsoluteRms: 0.032,
    retriggerDropRatio: 0.56,
    maxFlatness: 0.62,
    minVoicedDurationMs: 75,
    laghuCooldownMs: 220,
    guruCooldownMs: 320,
    phrasePauseMs: 560,
  },
  balanced: {
    onsetMultiplier: 2.4,
    minAbsoluteRms: 0.022,
    retriggerDropRatio: 0.64,
    maxFlatness: 0.70,
    minVoicedDurationMs: 55,
    laghuCooldownMs: 175,
    guruCooldownMs: 255,
    phrasePauseMs: 440,
  },
  sensitive: {
    onsetMultiplier: 1.85,
    minAbsoluteRms: 0.014,
    retriggerDropRatio: 0.72,
    maxFlatness: 0.78,
    minVoicedDurationMs: 45,
    laghuCooldownMs: 140,
    guruCooldownMs: 205,
    phrasePauseMs: 360,
  },
};

export function createAcousticDetectorState(): AcousticDetectorState {
  return {
    noiseFloor: 0.008,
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
  };
}

export function resetAcousticLineTracking(state: AcousticDetectorState): void {
  state.hadAnyVoiceSinceReset = false;
  state.phrasePauseEmitted = false;
  state.inSyllable = false;
  state.syllableEmittedForBurst = false;
  state.peakEnergyInSyllable = 0;
}

/**
 * Computes real-time speech-band RMS, full-band RMS, and spectral flatness from Web Audio
 * `AnalyserNode` time-domain and frequency-domain snapshots.
 */
export function extractAcousticFrameFromAnalyser(
  timeDomain: Float32Array,
  freqBytes: Uint8Array,
  sampleRate: number,
  nowMs: number
): AcousticFrameInput {
  let sumSq = 0;
  for (let i = 0; i < timeDomain.length; i++) {
    const v = timeDomain[i];
    sumSq += v * v;
  }
  const fullRms = Math.sqrt(sumSq / Math.max(1, timeDomain.length));

  const nyquist = Math.max(1000, sampleRate / 2);
  const binCount = freqBytes.length;
  const binHz = nyquist / Math.max(1, binCount);
  const lowBin = Math.max(1, Math.floor(120 / binHz));
  const highBin = Math.min(binCount - 1, Math.ceil(3600 / binHz));

  let speechPowerSum = 0;
  let totalPowerSum = 0;
  let logSum = 0;
  let speechBins = 0;

  for (let b = 0; b < binCount; b++) {
    const mag = freqBytes[b] / 255;
    const pwr = mag * mag;
    totalPowerSum += pwr;
    if (b >= lowBin && b <= highBin) {
      speechPowerSum += pwr;
      logSum += Math.log(Math.max(1e-6, pwr));
      speechBins++;
    }
  }

  const speechRatio = totalPowerSum > 1e-8 ? Math.min(1, speechPowerSum / totalPowerSum) : 0;
  const speechRms = fullRms * Math.sqrt(Math.max(0, speechRatio));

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
  };
}

/**
 * Feeds one audio analysis frame (~16-33ms) into the syllable-nucleus state machine.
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

  // Fast attack, medium release envelope smoother
  const alpha = speechRms > state.smoothedEnergy ? 0.55 : 0.28;
  state.smoothedEnergy = state.smoothedEnergy * (1 - alpha) + speechRms * alpha;

  const energy = state.smoothedEnergy;
  const speechShare = frame.fullRms > 1e-5 ? speechRms / frame.fullRms : 0;
  const onsetThreshold = Math.max(params.minAbsoluteRms, state.noiseFloor * params.onsetMultiplier);
  const releaseThreshold = onsetThreshold * 0.62;

  const isTonalSpeech =
    frame.spectralFlatness <= params.maxFlatness && speechShare >= 0.32;
  const isVoiced = energy >= onsetThreshold && isTonalSpeech;

  // Slowly adapt background noise floor during non-voiced frames
  if (!isVoiced && energy < onsetThreshold * 1.15) {
    const floorAlpha = Math.min(0.08, (dt / 1000) * 0.9);
    state.noiseFloor = Math.max(
      0.004,
      Math.min(0.06, state.noiseFloor * (1 - floorAlpha) + energy * floorAlpha)
    );
  }

  let syllableDetected = false;
  const minCooldown =
    config.currentWeight === 'guru' ? params.guruCooldownMs : params.laghuCooldownMs;

  if (isVoiced) {
    state.lastVoicedMs = frame.nowMs;
    state.phrasePauseEmitted = false;

    if (!state.inSyllable) {
      state.inSyllable = true;
      state.voicedStartMs = frame.nowMs;
      state.peakEnergyInSyllable = energy;
      state.syllableEmittedForBurst = false;
    } else {
      // Detect dipped-valley re-onset during legato chanting (e.g. "sa-myak-saṃ-bud-dha" in one breath!)
      if (energy > state.peakEnergyInSyllable) {
        state.peakEnergyInSyllable = energy;
      } else if (
        state.syllableEmittedForBurst &&
        energy <= state.peakEnergyInSyllable * params.retriggerDropRatio
      ) {
        // Syllable valley passed -> re-arm for next legato peak
        state.peakEnergyInSyllable = energy;
        state.syllableEmittedForBurst = false;
        state.voicedStartMs = frame.nowMs;
      }
    }

    const voicedDuration = frame.nowMs - state.voicedStartMs;
    const sinceLastEmission = frame.nowMs - state.lastEmissionMs;

    if (
      !state.syllableEmittedForBurst &&
      voicedDuration >= params.minVoicedDurationMs &&
      sinceLastEmission >= minCooldown
    ) {
      syllableDetected = true;
      state.syllableEmittedForBurst = true;
      state.lastEmissionMs = frame.nowMs;
      state.hadAnyVoiceSinceReset = true;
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

  const meterLevel = Math.max(
    0,
    Math.min(1, (energy - state.noiseFloor * 0.6) / Math.max(0.06, onsetThreshold * 3.8))
  );

  return {
    syllableDetected,
    isVoiced,
    phrasePauseDetected,
    meterLevel,
    noiseFloor: state.noiseFloor,
  };
}
