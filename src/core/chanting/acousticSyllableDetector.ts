/**
 * src/core/chanting/acousticSyllableDetector.ts
 *
 * Theoretical-limit 60fps real-time vocal syllable-nucleus & formant spectral-flux tracker
 * for Chanting Mode ("念诵模式").
 *
 * Engineered to track the full human physiological range of Buddhist Dhāraṇī chanting — from
 * slow meditative 1.5 syl/s up to rapid fluent 11+ syl/s (80–120ms/syllable) with ~16–32ms latency:
 * 1. High-resolution speech-band envelope (1024-pt FFT @ 60fps `requestAnimationFrame`) with fast
 *    attack/release so rapid consonant-vowel valleys are never smeared together.
 * 2. Normalized Formant Spectral Flux (150–3800Hz half-wave rectified L1 flux): detects rapid
 *    syllable/vowel transitions even during flat-volume single-breath rapid chanting where RMS
 *    energy barely dips.
 * 3. Triple-mechanism syllable confirmation with dynamic tempo-scaled cooldowns (60ms–190ms):
 *    - `onset` / `valley`: articulated energy attack or dipped-valley peak.
 *    - `flux`: sharp formant spectrum transition between adjacent rapid syllables.
 *    - `legato`: adaptive-tempo continuous monotone pacing (freezes instantly on silence!).
 * 4. Smooth sub-syllable fill ratio (`activeSyllableFill` in `[0, 1]`) for 60fps K-song sweep.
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
  /** Optional low-mid formant energy share (110–1500Hz / speech band) in [0, 1] */
  vocalHarmonicShare?: number;
  /** Optional normalized formant spectral flux [0, 1] measuring phonetic change between frames */
  spectralFlux?: number;
}

export interface AcousticDetectorConfig {
  sensitivity: ChantingSensitivity;
  /** Expected prosodic weight of the current target syllable */
  currentWeight?: 'guru' | 'laghu';
  /** Expected character/sub-beat complexity of the current syllable (e.g. 2 for multi-char 萨姆) */
  syllableComplexity?: number;
}

export type AcousticTriggerReason = 'none' | 'onset' | 'valley' | 'flux' | 'legato';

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
  /** Dynamically calibrated base laghu syllable duration (ms), adapts 78ms..460ms */
  tempoMsPerLaghu: number;
  /** Previous unit's prosodic weight for accurate inter-onset tempo estimation */
  lastEmittedWeight: 'guru' | 'laghu';
  /** Adaptive voiced spectral flux baseline for formant boundary peak picking */
  fluxBaseline: number;
  /** Previous frame's spectral flux for rising-edge peak detection */
  prevFlux: number;
  /** Accumulated above-baseline formant movement inside the current syllable (blocks sustained-vowel runaway) */
  unitFluxAccum: number;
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
    absMinCooldownMs: number;
    maxBaseCooldownMs: number;
    cooldownTempoRatio: number;
    minFluxPeak: number;
    fluxMultiplier: number;
    legatoFactor: number;
    phrasePauseMs: number;
  }
> = {
  gentle: {
    onsetMultiplier: 2.75,
    minAbsoluteRms: 0.023,
    retriggerDropRatio: 0.58,
    maxFlatness: 0.65,
    maxZcr: 0.29,
    minVoicedDurationMs: 56,
    absMinCooldownMs: 112,
    maxBaseCooldownMs: 230,
    cooldownTempoRatio: 0.66,
    minFluxPeak: 0.24,
    fluxMultiplier: 2.2,
    legatoFactor: 1.55,
    phrasePauseMs: 460,
  },
  balanced: {
    onsetMultiplier: 2.25,
    minAbsoluteRms: 0.017,
    retriggerDropRatio: 0.64,
    maxFlatness: 0.72,
    maxZcr: 0.32,
    minVoicedDurationMs: 42,
    absMinCooldownMs: 88,
    maxBaseCooldownMs: 185,
    cooldownTempoRatio: 0.58,
    minFluxPeak: 0.19,
    fluxMultiplier: 1.95,
    legatoFactor: 1.32,
    phrasePauseMs: 360,
  },
  sensitive: {
    onsetMultiplier: 1.85,
    minAbsoluteRms: 0.012,
    retriggerDropRatio: 0.72,
    maxFlatness: 0.78,
    maxZcr: 0.36,
    minVoicedDurationMs: 32,
    absMinCooldownMs: 70,
    maxBaseCooldownMs: 145,
    cooldownTempoRatio: 0.50,
    minFluxPeak: 0.15,
    fluxMultiplier: 1.72,
    legatoFactor: 1.15,
    phrasePauseMs: 280,
  },
};

const DEFAULT_TEMPO_MS_PER_LAGHU = 230;
/** Unverified acoustic self-calibration floor (~8.7 syl/s) so noise spikes NEVER collapse tempo! */
const MIN_ACOUSTIC_TEMPO_MS_PER_LAGHU = 115;
/** ASR-verified rapid chanting tempo floor (~11.8 syl/s) when phonetic alignment proves ultra-fast cadence! */
const MIN_VERIFIED_TEMPO_MS_PER_LAGHU = 85;
const MAX_TEMPO_MS_PER_LAGHU = 460;

/** 8 perceptual vocal formant sub-bands covering F1/F2/F3 (150–3800Hz); immune to F0 pitch vibrato bin jitter! */
const FORMANT_SUBBAND_EDGES_HZ = [150, 300, 500, 800, 1200, 1700, 2300, 3000, 3800] as const;
const FORMANT_SUBBAND_COUNT = FORMANT_SUBBAND_EDGES_HZ.length - 1;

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
    voicedAccumMsInUnit: 0,
    totalVoicedMsOnLine: 0,
    tempoMsPerLaghu: DEFAULT_TEMPO_MS_PER_LAGHU,
    lastEmittedWeight: 'laghu',
    fluxBaseline: 0.07,
    prevFlux: 0,
    unitFluxAccum: 0,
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
  state.unitFluxAccum = 0;
  // Preserve `noiseFloor`, `tempoMsPerLaghu`, and `fluxBaseline` across lines so calibrated cadence
  // carries seamlessly into the next line.
}

/**
 * Calibrates the user's personal chanting tempo (ms per laghu beat).
 * Acoustic-only observations are strictly floored at `MIN_ACOUSTIC_TEMPO_MS_PER_LAGHU` (115ms) with
 * stable smoothing so a pair of noisy spikes can NEVER trigger a runaway tempo collapse!
 * Phonetic ASR-verified timings (`isAsrVerified = true`) unlock the full 85ms (~11.8 syl/s) ceiling.
 */
export function calibrateAcousticTempo(
  state: AcousticDetectorState,
  observedMsPerLaghu: number,
  isAsrVerified = false
): void {
  if (!Number.isFinite(observedMsPerLaghu)) return;
  const minAccepted = isAsrVerified ? 75 : 95;
  if (observedMsPerLaghu < minAccepted || observedMsPerLaghu > 650) return;

  const floorMs = isAsrVerified ? MIN_VERIFIED_TEMPO_MS_PER_LAGHU : MIN_ACOUSTIC_TEMPO_MS_PER_LAGHU;
  const clamped = Math.max(floorMs, Math.min(MAX_TEMPO_MS_PER_LAGHU, observedMsPerLaghu));
  const alpha = isAsrVerified
    ? clamped < state.tempoMsPerLaghu
      ? 0.42
      : 0.24
    : clamped < state.tempoMsPerLaghu
      ? 0.26
      : 0.22;
  state.tempoMsPerLaghu = state.tempoMsPerLaghu * (1 - alpha) + clamped * alpha;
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
  state.unitFluxAccum = 0;
  state.lastEmissionMs = nowMs;
  state.syllableEmittedForBurst = true;
  state.hadAnyVoiceSinceReset = true;
}

/**
 * Computes real-time speech-band RMS, full-band RMS, spectral flatness, zero-crossing rate,
 * low-mid vocal formant share, and 8-band perceptual Formant Spectral Flux from Web Audio `AnalyserNode`.
 * Aggregating into 8 formant sub-bands eliminates F0 pitch-vibrato bin jitter on sustained vowels
 * while preserving sharp consonant/vowel boundary sensitivity even at 9–11 syl/s!
 */
export function extractAcousticFrameFromAnalyser(
  timeDomain: Float32Array,
  freqBytes: Uint8Array,
  sampleRate: number,
  nowMs: number,
  prevNormSpectrum?: Float32Array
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
  const highBin = Math.min(binCount - 1, Math.ceil(3800 / binHz));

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

  // 8-band perceptual Formant Spectral Flux (immune to F0 pitch vibrato jitter on held vowels!)
  let spectralFlux: number | undefined;
  if (prevNormSpectrum && prevNormSpectrum.length >= FORMANT_SUBBAND_COUNT) {
    const curBands = [0, 0, 0, 0, 0, 0, 0, 0];
    let bandTotal = 0;
    for (let sb = 0; sb < FORMANT_SUBBAND_COUNT; sb++) {
      const bStart = Math.max(1, Math.floor(FORMANT_SUBBAND_EDGES_HZ[sb] / binHz));
      const bEnd = Math.min(binCount - 1, Math.ceil(FORMANT_SUBBAND_EDGES_HZ[sb + 1] / binHz));
      let sum = 0;
      let cnt = 0;
      for (let b = bStart; b <= bEnd; b++) {
        sum += freqBytes[b] / 255;
        cnt++;
      }
      const meanMag = cnt > 0 ? sum / cnt : 0;
      curBands[sb] = meanMag;
      bandTotal += meanMag;
    }

    let posFluxSum = 0;
    const invTotal = bandTotal > 1e-4 ? 1 / bandTotal : 0;
    for (let sb = 0; sb < FORMANT_SUBBAND_COUNT; sb++) {
      const curNorm = curBands[sb] * invTotal;
      const prevVal = prevNormSpectrum[sb];
      if (curNorm > prevVal) {
        posFluxSum += curNorm - prevVal;
      }
      prevNormSpectrum[sb] = curNorm;
    }
    spectralFlux = Math.max(0, Math.min(1, posFluxSum));
  }

  return {
    speechRms,
    fullRms,
    spectralFlatness,
    nowMs,
    zeroCrossingRate,
    vocalHarmonicShare,
    spectralFlux,
  };
}

/**
 * Feeds one 60fps audio analysis frame (~16ms) into the precision K-song vocal state machine.
 */
export function stepAcousticSyllableDetector(
  state: AcousticDetectorState,
  frame: AcousticFrameInput,
  config: AcousticDetectorConfig
): AcousticStepResult {
  const params = SENSITIVITY_PARAMS[config.sensitivity] ?? SENSITIVITY_PARAMS.balanced;
  const speechRms = Math.max(0, frame.speechRms);
  const dt = state.lastFrameMs > 0 ? Math.max(1, Math.min(200, frame.nowMs - state.lastFrameMs)) : 16;
  state.lastFrameMs = frame.nowMs;

  // Crisp yet vibrato-resistant envelope smoother
  const alpha = speechRms > state.smoothedEnergy ? 0.62 : 0.34;
  state.smoothedEnergy = state.smoothedEnergy * (1 - alpha) + speechRms * alpha;

  const energy = state.smoothedEnergy;
  const speechShare = frame.fullRms > 1e-5 ? speechRms / frame.fullRms : 0;
  const onsetThreshold = Math.max(params.minAbsoluteRms, state.noiseFloor * params.onsetMultiplier);
  const releaseThreshold = onsetThreshold * 0.60;

  const zcrOk =
    frame.zeroCrossingRate === undefined ? true : frame.zeroCrossingRate <= params.maxZcr;
  const formantOk =
    frame.vocalHarmonicShare === undefined ? true : frame.vocalHarmonicShare >= 0.25;

  const isTonalSpeech =
    frame.spectralFlatness <= params.maxFlatness && speechShare >= 0.32 && zcrOk && formantOk;
  const isVoiced = energy >= onsetThreshold && isTonalSpeech;

  // Slowly adapt background noise floor during non-voiced frames & relax overly-fast tempo after >1.2s silence
  if (!isVoiced && energy < onsetThreshold * 1.15) {
    const floorAlpha = Math.min(0.08, (dt / 1000) * 0.9);
    state.noiseFloor = Math.max(
      0.005,
      Math.min(0.06, state.noiseFloor * (1 - floorAlpha) + energy * floorAlpha)
    );
    if (
      state.lastVoicedMs > 0 &&
      frame.nowMs - state.lastVoicedMs >= 1200 &&
      state.tempoMsPerLaghu < DEFAULT_TEMPO_MS_PER_LAGHU
    ) {
      const relaxAlpha = Math.min(0.06, (dt / 1000) * 0.45);
      state.tempoMsPerLaghu =
        state.tempoMsPerLaghu * (1 - relaxAlpha) + DEFAULT_TEMPO_MS_PER_LAGHU * relaxAlpha;
    }
  }

  const currentWeight = config.currentWeight ?? 'laghu';
  const fastRatio = Math.max(0, Math.min(1, (185 - state.tempoMsPerLaghu) / 90));
  const weightMultiplier = currentWeight === 'guru' ? 1.30 - fastRatio * 0.14 : 1.0;
  const complexityBoost =
    config.syllableComplexity && config.syllableComplexity > 1
      ? Math.min(1.36, 1 + (config.syllableComplexity - 1) * (0.24 - fastRatio * 0.08))
      : 1;
  const expectedUnitMs = state.tempoMsPerLaghu * weightMultiplier * complexityBoost;

  // Dynamic adaptive cooldown: tight (~88ms balanced / ~70ms sensitive) when chanting fast, relaxed when slow!
  const adaptiveCooldown = Math.max(
    params.absMinCooldownMs,
    Math.min(
      params.maxBaseCooldownMs * (currentWeight === 'guru' ? 1.2 : 1.0),
      expectedUnitMs * params.cooldownTempoRatio
    )
  );

  let syllableDetected = false;
  let triggerReason: AcousticTriggerReason = 'none';
  let wasValleyRetrigger = false;
  const curFlux = frame.spectralFlux ?? 0;

  if (isVoiced) {
    state.lastVoicedMs = frame.nowMs;
    state.phrasePauseEmitted = false;
    state.totalVoicedMsOnLine += dt;
    state.voicedAccumMsInUnit += dt;

    // Accumulate ONLY above-baseline formant movement so held monotone vowels stay near 0!
    if (frame.spectralFlux !== undefined) {
      const excessFlux = Math.max(0, curFlux - Math.max(0.06, state.fluxBaseline * 1.2));
      state.unitFluxAccum += excessFlux;
    }

    if (!state.inSyllable) {
      state.inSyllable = true;
      state.voicedStartMs = frame.nowMs;
      state.peakEnergyInSyllable = energy;
      state.syllableEmittedForBurst = false;
    } else {
      // Detect clear dipped-valley re-onset during rapid articulated chanting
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

    // Mechanism 1: Articulated syllable nucleus onset / clear valley peak
    if (
      !state.syllableEmittedForBurst &&
      voicedDuration >= params.minVoicedDurationMs &&
      sinceLastEmission >= adaptiveCooldown
    ) {
      syllableDetected = true;
      triggerReason = wasValleyRetrigger ? 'valley' : 'onset';
      if (state.hadAnyVoiceSinceReset && sinceLastEmission >= 95 && sinceLastEmission <= 680) {
        const normFactor = state.lastEmittedWeight === 'guru' ? 1.24 : 1.0;
        calibrateAcousticTempo(state, sinceLastEmission / normFactor, false);
      }
      state.syllableEmittedForBurst = true;
      state.lastEmissionMs = frame.nowMs;
      state.lastEmittedWeight = currentWeight;
      state.hadAnyVoiceSinceReset = true;
      state.voicedAccumMsInUnit = Math.min(40, voicedDuration);
      state.unitFluxAccum = 0;
    } else if (
      // Mechanism 2: 8-band Formant Spectral Flux phonetic transition (catches rapid flat-volume chanting
      // cleanly while ignoring pitch vibrato & weak breath hiss!)
      state.syllableEmittedForBurst &&
      frame.spectralFlux !== undefined &&
      energy >= onsetThreshold * 1.15 &&
      curFlux >= Math.max(params.minFluxPeak, state.fluxBaseline * params.fluxMultiplier) &&
      curFlux > state.prevFlux + 0.025 &&
      sinceLastEmission >= params.absMinCooldownMs
    ) {
      syllableDetected = true;
      triggerReason = 'flux';
      if (sinceLastEmission >= 95 && sinceLastEmission <= 650) {
        const normFactor = state.lastEmittedWeight === 'guru' ? 1.24 : 1.0;
        calibrateAcousticTempo(state, sinceLastEmission / normFactor, false);
      }
      state.lastEmissionMs = frame.nowMs;
      state.lastEmittedWeight = currentWeight;
      state.hadAnyVoiceSinceReset = true;
      state.voicedAccumMsInUnit = 0;
      state.unitFluxAccum = 0;
      state.peakEnergyInSyllable = energy;
    } else if (
      // Mechanism 3: Guarded legato flow — refuses to machine-gun through a single sustained vowel!
      state.syllableEmittedForBurst &&
      sinceLastEmission >= Math.max(adaptiveCooldown, expectedUnitMs * 0.92) &&
      (frame.spectralFlux === undefined
        ? state.voicedAccumMsInUnit >= expectedUnitMs * params.legatoFactor
        : (state.voicedAccumMsInUnit >= expectedUnitMs * params.legatoFactor &&
            state.unitFluxAccum >= params.minFluxPeak * 1.05) ||
          state.voicedAccumMsInUnit >= expectedUnitMs * (params.legatoFactor + 0.78))
    ) {
      syllableDetected = true;
      triggerReason = 'legato';
      state.lastEmissionMs = frame.nowMs;
      state.lastEmittedWeight = currentWeight;
      state.hadAnyVoiceSinceReset = true;
      state.voicedAccumMsInUnit = 0;
      state.unitFluxAccum = 0;
      state.peakEnergyInSyllable = energy;
    }

    // Update adaptive voiced spectral flux baseline smoothly
    if (frame.spectralFlux !== undefined) {
      state.fluxBaseline = state.fluxBaseline * 0.88 + curFlux * 0.12;
    }
  } else if (
    state.inSyllable &&
    (energy < releaseThreshold ||
      frame.nowMs - state.lastVoicedMs >= 42 ||
      (state.syllableEmittedForBurst &&
        energy <= state.peakEnergyInSyllable * params.retriggerDropRatio))
  ) {
    state.inSyllable = false;
    state.syllableEmittedForBurst = false;
    state.peakEnergyInSyllable = 0;
  }

  state.prevFlux = curFlux;

  // Dynamic phrase pause threshold
  const effectivePhrasePauseMs = Math.max(
    230,
    Math.min(params.phrasePauseMs, state.tempoMsPerLaghu * 1.6)
  );
  let phrasePauseDetected = false;
  if (
    state.hadAnyVoiceSinceReset &&
    !state.phrasePauseEmitted &&
    !isVoiced &&
    frame.nowMs - state.lastVoicedMs >= effectivePhrasePauseMs
  ) {
    phrasePauseDetected = true;
    state.phrasePauseEmitted = true;
  }

  // Smooth K-song sweep progress [0, 1] across the currently active syllable
  const rawFill = state.voicedAccumMsInUnit / Math.max(85, expectedUnitMs);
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
