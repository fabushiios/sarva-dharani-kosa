/**
 * src/services/audio/neuralResonanceDsp.ts
 *
 * 48,000 Hz Post-Neural Acoustic Resonance & Vedic Svara Chanting DSP Engine
 * Operates directly on the authentic Classical Sanskrit Neural VITS (`sa.onnx` / `sa_female.onnx`)
 * PCM waveform so 100% of Sanskrit consonant bursts, retroflexes, aspirates, visargas, and sandhi
 * coarticulations are preserved while adding two selectable resonance modes:
 *
 * 1. `'hall'` (`neural-resonance-hall` — 殿堂共鸣版: Layers 1 + 3):
 *    - Preserves the neural model's natural expressive speaking prosody (0% pitch alteration)
 *    - Layer 1a: 5-string constant-peak-gain `136.1 Hz` (Ṣaḍja) sympathetic resonator bank
 *      (`136.1 Hz` Sa, `204.15 Hz` Pa, `272.2 Hz` Sa', `340.25 Hz` Ga, `408.3 Hz` Pa') excited
 *      organically by the voice + subtle Tanpura silk & optional `544.4 Hz` singing bowl chime
 *    - Layer 1b: 4×4 Hadamard Feedback Delay Network (FDN) stereo stone-sanctum reverb with `18 ms`
 *      Haas pre-delay (keeping consonants front-and-center) & warm high-frequency damping
 *    - Layer 3: Envelope-gated sub-harmonic chest warmth (`68.05 Hz` + `136.1 Hz`) blooming on
 *      voiced vowels and nasal codas (`ṃ / nām / hūṃ`)
 *
 * 2. `'vedic-chant'` (`neural-vedic-chant` — 定调梵呗版: Layers 1 + 2 + 3):
 *    - Layer 2: Strict Voiced/Unvoiced YIN pitch-track separation + epoch-synchronized,
 *      formant-preserving TD-PSOLA pitch locking. Plosives, aspirates, and sibilants bypass 100%
 *      bit-for-bit untouched, while voiced vowel nuclei gently lock onto the `136.1 Hz` Vedic Svara
 *      chanting scale (Laghu steady on tonic `Sa = 136.1 Hz`, Guru rising in solemn *Svarita*
 *      inflection `~148.1 Hz -> 136.1 Hz`, verse-final *Nyāsa* cadence on pure `136.1 Hz`;
 *      female voice locks harmonically onto `Pa = 204.15 Hz` or `Sa' = 272.2 Hz`).
 *    - Layers 1 + 3: Full sympathetic string resonance (now ringing in exact harmonic unison with
 *      the pitch-locked vowels), sub-harmonic chest warmth, and stereo sanctum FDN reverb.
 */

export type NeuralResonanceVariant = 'hall' | 'vedic-chant';

export interface ResonanceSyllableSpan {
  syl: {
    weight: 'guru' | 'laghu';
    iast: string;
    vowel: string;
  };
  startSec: number;
  endSec: number;
}

export interface NeuralResonanceOptions {
  sampleRate?: number;
  voice: 'male' | 'female';
  variant: NeuralResonanceVariant;
  timings?: ResonanceSyllableSpan[];
  includeOpeningBell?: boolean;
  tailSec?: number;
}

export interface NeuralResonanceOutput {
  left: Float32Array;
  right: Float32Array;
  durationSec: number;
  tonicHz: number;
}

export interface PitchTrack48k {
  hopSamples: number;
  voiced: Uint8Array;
  f0Hz: Float32Array;
  medianVoicedHz: number;
}

export const COSMIC_SA_HZ = 136.1;

interface BiquadBandpassState {
  b0: number;
  b2: number;
  a1: number;
  a2: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  gain: number;
  panL: number;
  panR: number;
}

function createConstantPeakBandpass(
  freqHz: number,
  q: number,
  sampleRate: number,
  gain: number,
  pan: number // -1 (left) .. +1 (right)
): BiquadBandpassState {
  const w0 = (2 * Math.PI * freqHz) / sampleRate;
  const sinW0 = Math.sin(w0);
  const cosW0 = Math.cos(w0);
  const alpha = sinW0 / (2 * Math.max(0.5, q));
  const invA0 = 1 / (1 + alpha);

  // Equal-power stereo panning
  const angle = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4;
  return {
    b0: alpha * invA0,
    b2: -alpha * invA0,
    a1: (-2 * cosW0) * invA0,
    a2: (1 - alpha) * invA0,
    x1: 0,
    x2: 0,
    y1: 0,
    y2: 0,
    gain,
    panL: Math.cos(angle),
    panR: Math.sin(angle),
  };
}

function sanitizeFinitePcm(input: Float32Array): Float32Array {
  for (let i = 0; i < input.length; i++) {
    if (!Number.isFinite(input[i])) {
      const clean = new Float32Array(input.length);
      for (let j = 0; j < input.length; j++) {
        clean[j] = Number.isFinite(input[j]) ? input[j] : 0;
      }
      return clean;
    }
  }
  return input;
}

const NASAL_SYLLABLE_RE = /[ṃṁmnṇñṅ]/i;

// Cached 512-point radix-2 FFT twiddle tables & bit-reversal indices for exact FFT-based YIN
const YIN_FFT_SIZE = 512;
const YIN_FFT_BITREV = new Uint16Array(YIN_FFT_SIZE);
const YIN_FFT_COS = new Float64Array(YIN_FFT_SIZE >> 1);
const YIN_FFT_SIN = new Float64Array(YIN_FFT_SIZE >> 1);
(() => {
  const bits = 9; // log2(512)
  for (let i = 0; i < YIN_FFT_SIZE; i++) {
    let rev = 0;
    let x = i;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    YIN_FFT_BITREV[i] = rev;
  }
  const step = (-2 * Math.PI) / YIN_FFT_SIZE;
  for (let k = 0; k < YIN_FFT_SIZE >> 1; k++) {
    YIN_FFT_COS[k] = Math.cos(step * k);
    YIN_FFT_SIN[k] = Math.sin(step * k);
  }
})();

function fft512InPlace(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const N = YIN_FFT_SIZE;
  for (let i = 0; i < N; i++) {
    const j = YIN_FFT_BITREV[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1;
    const stride = N / len;
    for (let start = 0; start < N; start += len) {
      for (let k = 0; k < half; k++) {
        const twIdx = k * stride;
        const wr = YIN_FFT_COS[twIdx];
        const wi = inverse ? -YIN_FFT_SIN[twIdx] : YIN_FFT_SIN[twIdx];
        const uIdx = start + k;
        const vIdx = uIdx + half;
        const vr = re[vIdx];
        const vi = im[vIdx];
        const tr = wr * vr - wi * vi;
        const ti = wr * vi + wi * vr;
        re[vIdx] = re[uIdx] - tr;
        im[vIdx] = im[uIdx] - ti;
        re[uIdx] += tr;
        im[uIdx] += ti;
      }
    }
  }
  if (inverse) {
    const invN = 1 / N;
    for (let i = 0; i < N; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * Computes per-hop (5ms) energy, high-frequency diff energy, and zero-crossing counts in a single
 * linear pass so 20ms sliding-window consonant/silence rejection executes in O(1) per frame.
 */
function computeHopVoicingStats(
  dry: Float32Array,
  hopSamples: number,
  numFrames: number
): {
  hopEnergy: Float64Array;
  hopHfDiff: Float64Array;
  hopZc: Int32Array;
  hopCount: Int32Array;
} {
  const n = dry.length;
  const hopEnergy = new Float64Array(numFrames);
  const hopHfDiff = new Float64Array(numFrames);
  const hopZc = new Int32Array(numFrames);
  const hopCount = new Int32Array(numFrames);

  let prev = n > 0 ? dry[0] : 0;
  for (let f = 0; f < numFrames; f++) {
    const start = f * hopSamples;
    const end = Math.min(n, start + hopSamples);
    let e = 0;
    let hf = 0;
    let zc = 0;
    for (let i = start; i < end; i++) {
      const s = dry[i];
      e += s * s;
      const ds = s - prev;
      hf += ds * ds;
      if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) {
        zc++;
      }
      prev = s;
    }
    hopEnergy[f] = e;
    hopHfDiff[f] = hf;
    hopZc[f] = zc;
    hopCount[f] = end - start;
  }

  return { hopEnergy, hopHfDiff, hopZc, hopCount };
}

/**
 * Fast O(N) voicing-gate-only detector for `'hall'` mode (skips YIN pitch estimation completely
 * since Hall mode preserves 100% original speaking pitch and only gates sub-harmonic warmth).
 */
function estimateVoicingMask48k(
  dry: Float32Array,
  sampleRate = 48000,
  voice: 'male' | 'female' = 'male'
): PitchTrack48k {
  const hopSamples = Math.max(60, Math.round(0.005 * sampleRate));
  const n = dry.length;
  const numFrames = Math.max(1, Math.ceil(n / hopSamples));
  const voiced = new Uint8Array(numFrames);
  const f0Hz = new Float32Array(numFrames);
  const defaultMedian = voice === 'female' ? 204.15 : COSMIC_SA_HZ;

  if (n < Math.round(0.025 * sampleRate)) {
    return { hopSamples, voiced, f0Hz, medianVoicedHz: defaultMedian };
  }

  const { hopEnergy, hopHfDiff, hopZc, hopCount } = computeHopVoicingStats(dry, hopSamples, numFrames);

  // 20ms window centered at frame f spans hops [f - 2 .. f + 2] (with 1-hop radius = 15..25ms)
  for (let f = 0; f < numFrames; f++) {
    const hStart = Math.max(0, f - 2);
    const hEnd = Math.min(numFrames - 1, f + 1);
    let energy = 0;
    let hfDiff = 0;
    let zc = 0;
    let wLen = 0;
    for (let h = hStart; h <= hEnd; h++) {
      energy += hopEnergy[h];
      hfDiff += hopHfDiff[h];
      zc += hopZc[h];
      wLen += hopCount[h];
    }
    if (wLen < 64) continue;
    const rms = Math.sqrt(energy / wLen);
    const zcrPerSec = (zc * sampleRate) / wLen;
    const hfRatio = hfDiff / Math.max(1e-12, energy);
    if (rms >= 0.012 && zcrPerSec <= 2800 && hfRatio <= 0.36) {
      voiced[f] = 1;
    }
  }

  // Bridge single-frame dropouts
  for (let f = 1; f < numFrames - 1; f++) {
    if (!voiced[f] && voiced[f - 1] && voiced[f + 1]) {
      voiced[f] = 1;
    }
  }

  // Suppress ultra-short blips (< 4 frames = 20ms) and erode 1 frame at edges
  let idx = 0;
  while (idx < numFrames) {
    if (!voiced[idx]) {
      idx++;
      continue;
    }
    let end = idx;
    while (end + 1 < numFrames && voiced[end + 1]) end++;
    const len = end - idx + 1;
    if (len < 4) {
      for (let k = idx; k <= end; k++) voiced[k] = 0;
    } else if (len >= 6) {
      voiced[idx] = 0;
      voiced[end] = 0;
    }
    idx = end + 1;
  }

  return { hopSamples, voiced, f0Hz, medianVoicedHz: defaultMedian };
}

/**
 * Estimates frame-level voicing and fundamental frequency `f0` on 48,000 Hz speech
 * using 4x anti-aliased decimation (12,000 Hz) + exact 512-point FFT YIN cumulative mean
 * normalized difference, with strict ZCR and high-frequency frication guards so Sanskrit
 * consonants (`k/t/p/bh/ś/ṣ/s/ḥ`) are never misclassified as voiced vowel nuclei.
 */
export function estimatePitchTrack48k(
  dryInput: Float32Array,
  sampleRate = 48000,
  voice: 'male' | 'female' = 'male'
): PitchTrack48k {
  const dry = sanitizeFinitePcm(dryInput);
  const hopSamples = Math.max(60, Math.round(0.005 * sampleRate)); // 5ms (240 samples @ 48kHz)
  const n = dry.length;
  const numFrames = Math.max(1, Math.ceil(n / hopSamples));
  const voiced = new Uint8Array(numFrames);
  const f0Hz = new Float32Array(numFrames);

  if (n < Math.round(0.025 * sampleRate)) {
    return {
      hopSamples,
      voiced,
      f0Hz,
      medianVoicedHz: voice === 'female' ? 204.15 : COSMIC_SA_HZ,
    };
  }

  // 4x boxcar-smoothed decimation to 12,000 Hz so winDec (240) + tauMax (147) = 387 <= 512 FFT!
  const dec = sampleRate >= 36000 ? 4 : Math.max(1, Math.round(sampleRate / 12000));
  const srDec = sampleRate / dec;
  const nDec = Math.floor(n / dec);
  const xDec = new Float32Array(nDec);
  const cumSq = new Float64Array(nDec + 1);
  const invDec = 1 / dec;

  if (dec === 4) {
    let accSq = 0;
    for (let i = 0, j = 0; i < nDec; i++, j += 4) {
      const v = (dry[j] + dry[j + 1] + dry[j + 2] + dry[j + 3]) * 0.25;
      xDec[i] = v;
      accSq += v * v;
      cumSq[i + 1] = accSq;
    }
  } else {
    let accSq = 0;
    for (let i = 0, j = 0; i < nDec; i++, j += dec) {
      let s = 0;
      for (let k = 0; k < dec; k++) s += dry[j + k];
      const v = s * invDec;
      xDec[i] = v;
      accSq += v * v;
      cumSq[i + 1] = accSq;
    }
  }

  const minF0 = voice === 'female' ? 145 : 82;
  const maxF0 = voice === 'female' ? 380 : 240;
  const tauMin = Math.max(6, Math.floor(srDec / maxF0));
  const tauMax = Math.min(Math.floor(nDec / 2) - 2, Math.ceil(srDec / minF0));

  if (tauMax <= tauMin + 2) {
    return {
      hopSamples,
      voiced,
      f0Hz,
      medianVoicedHz: voice === 'female' ? 204.15 : COSMIC_SA_HZ,
    };
  }

  const maxWinDec = nDec - tauMax - 2;
  const winDec = Math.min(Math.round(0.02 * srDec), maxWinDec);
  if (winDec < 16) {
    return {
      hopSamples,
      voiced,
      f0Hz,
      medianVoicedHz: voice === 'female' ? 204.15 : COSMIC_SA_HZ,
    };
  }

  const { hopEnergy, hopHfDiff, hopZc, hopCount } = computeHopVoicingStats(dry, hopSamples, numFrames);
  const cmndf = new Float64Array(tauMax + 1);
  const useFft = winDec + tauMax <= YIN_FFT_SIZE;
  const fftRe = useFft ? new Float64Array(YIN_FFT_SIZE) : null;
  const fftIm = useFft ? new Float64Array(YIN_FFT_SIZE) : null;
  const prodRe = useFft ? new Float64Array(YIN_FFT_SIZE) : null;
  const prodIm = useFft ? new Float64Array(YIN_FFT_SIZE) : null;

  for (let f = 0; f < numFrames; f++) {
    // O(1) sliding 20ms voicing gate across 4 adjacent 5ms hops
    const hStart = Math.max(0, f - 2);
    const hEnd = Math.min(numFrames - 1, f + 1);
    let energy = 0;
    let hfDiffEnergy = 0;
    let zc = 0;
    let wLen = 0;
    for (let h = hStart; h <= hEnd; h++) {
      energy += hopEnergy[h];
      hfDiffEnergy += hopHfDiff[h];
      zc += hopZc[h];
      wLen += hopCount[h];
    }
    if (wLen < 64) continue;

    const rms = Math.sqrt(energy / wLen);
    const zcrPerSec = (zc * sampleRate) / wLen;
    const hfRatio = hfDiffEnergy / Math.max(1e-12, energy);

    // Reject silence, sibilants (ś/ṣ/s), visarga (ḥ), and unvoiced aspirate bursts
    if (rms < 0.012 || zcrPerSec > 2800 || hfRatio > 0.36) {
      continue;
    }

    const center48 = Math.min(n - 1, f * hopSamples + (hopSamples >> 1));
    const centerDec = Math.floor(center48 / dec);
    const sDec = Math.max(
      0,
      Math.min(nDec - winDec - tauMax - 1, centerDec - (winDec >> 1))
    );

    cmndf[0] = 1.0;
    let runningSum = 0;

    if (useFft && fftRe && fftIm && prodRe && prodIm) {
      // Exact FFT cross-correlation: pack a[j] = xDec[s+j] (0..winDec-1) in Re,
      // b[j] = xDec[s+j] (0..winDec+tauMax-1) in Im -> ONE forward FFT + ONE inverse FFT!
      const bLen = winDec + tauMax;
      fftRe.fill(0);
      fftIm.fill(0);
      for (let j = 0; j < winDec; j++) {
        const v = xDec[sDec + j];
        fftRe[j] = v;
        fftIm[j] = v;
      }
      for (let j = winDec; j < bLen; j++) {
        fftIm[j] = xDec[sDec + j];
      }

      fft512InPlace(fftRe, fftIm, false);

      // Unpack Hermitian-symmetric A = FFT(Re), B = FFT(Im) and compute C = conj(A) * B
      prodRe[0] = fftRe[0] * fftIm[0];
      prodIm[0] = 0;
      const halfN = YIN_FFT_SIZE >> 1;
      prodRe[halfN] = fftRe[halfN] * fftIm[halfN];
      prodIm[halfN] = 0;

      for (let k = 1; k < halfN; k++) {
        const nk = YIN_FFT_SIZE - k;
        const zr = fftRe[k];
        const zi = fftIm[k];
        const znr = fftRe[nk];
        const zni = fftIm[nk];

        const ar = 0.5 * (zr + znr);
        const ai = 0.5 * (zi - zni);
        const br = 0.5 * (zi + zni);
        const bi = 0.5 * (znr - zr);

        // conj(A) * B = (ar - i*ai)(br + i*bi)
        const cr = ar * br + ai * bi;
        const ci = ar * bi - ai * br;
        prodRe[k] = cr;
        prodIm[k] = ci;
        prodRe[nk] = cr;
        prodIm[nk] = -ci;
      }

      fft512InPlace(prodRe, prodIm, true);

      const e0 = cumSq[sDec + winDec] - cumSq[sDec];
      for (let tau = 1; tau <= tauMax; tau++) {
        const eTau = cumSq[sDec + tau + winDec] - cumSq[sDec + tau];
        const sumSq = Math.max(0, e0 + eTau - 2 * prodRe[tau]);
        runningSum += sumSq;
        cmndf[tau] = runningSum > 1e-12 ? (sumSq * tau) / runningSum : 1.0;
      }
    } else {
      for (let tau = 1; tau <= tauMax; tau++) {
        let sumSq = 0;
        for (let j = 0; j < winDec; j++) {
          const d = xDec[sDec + j] - xDec[sDec + j + tau];
          sumSq += d * d;
        }
        runningSum += sumSq;
        cmndf[tau] = runningSum > 1e-12 ? (sumSq * tau) / runningSum : 1.0;
      }
    }

    let bestTau = -1;
    for (let tau = tauMin; tau < tauMax; tau++) {
      if (cmndf[tau] < 0.18 && cmndf[tau] <= cmndf[tau + 1]) {
        bestTau = tau;
        break;
      }
    }

    if (bestTau < 0) {
      let minVal = 1.0;
      let minIdx = -1;
      for (let tau = tauMin; tau <= tauMax; tau++) {
        if (cmndf[tau] < minVal) {
          minVal = cmndf[tau];
          minIdx = tau;
        }
      }
      if (minIdx >= tauMin && minVal < 0.23) {
        bestTau = minIdx;
      }
    }

    if (bestTau >= tauMin) {
      let refinedTau = bestTau;
      if (bestTau > 1 && bestTau < tauMax) {
        const ym1 = cmndf[bestTau - 1];
        const y0 = cmndf[bestTau];
        const yp1 = cmndf[bestTau + 1];
        const denom = 2 * (2 * y0 - ym1 - yp1);
        if (Math.abs(denom) > 1e-9) {
          const delta = Math.max(-0.5, Math.min(0.5, (ym1 - yp1) / denom));
          refinedTau = bestTau + delta;
        }
      }
      const estHz = srDec / refinedTau;
      if (estHz >= minF0 && estHz <= maxF0) {
        voiced[f] = 1;
        f0Hz[f] = estHz;
      }
    }
  }

  // Bridge single-frame dropouts inside stable vowels
  for (let f = 1; f < numFrames - 1; f++) {
    if (!voiced[f] && voiced[f - 1] && voiced[f + 1]) {
      const a = f0Hz[f - 1];
      const b = f0Hz[f + 1];
      if (Math.abs(a - b) / Math.max(1, a) < 0.12) {
        voiced[f] = 1;
        f0Hz[f] = 0.5 * (a + b);
      }
    }
  }

  // Suppress ultra-short blips (< 4 frames = 20ms) and erode 1 frame (5ms) at edges
  // so plosive burst-to-vowel formant transitions remain 100% untouched
  let idx = 0;
  while (idx < numFrames) {
    if (!voiced[idx]) {
      idx++;
      continue;
    }
    let end = idx;
    while (end + 1 < numFrames && voiced[end + 1]) {
      end++;
    }
    const len = end - idx + 1;
    if (len < 4) {
      for (let k = idx; k <= end; k++) {
        voiced[k] = 0;
        f0Hz[k] = 0;
      }
    } else if (len >= 6) {
      voiced[idx] = 0;
      f0Hz[idx] = 0;
      voiced[end] = 0;
      f0Hz[end] = 0;
    }
    idx = end + 1;
  }

  // 3-point median + gentle [1,2,1]/4 smoothing within voiced islands
  const smoothed = new Float32Array(f0Hz);
  for (let f = 1; f < numFrames - 1; f++) {
    if (voiced[f] && voiced[f - 1] && voiced[f + 1]) {
      const a = f0Hz[f - 1];
      const b = f0Hz[f];
      const c = f0Hz[f + 1];
      const med = a > b ? (b > c ? b : a > c ? c : a) : a > c ? a : b > c ? c : b;
      smoothed[f] = med;
    }
  }
  for (let f = 1; f < numFrames - 1; f++) {
    if (voiced[f] && voiced[f - 1] && voiced[f + 1]) {
      f0Hz[f] = 0.25 * smoothed[f - 1] + 0.5 * smoothed[f] + 0.25 * smoothed[f + 1];
    } else {
      f0Hz[f] = smoothed[f];
    }
  }

  const voicedVals: number[] = [];
  for (let f = 0; f < numFrames; f++) {
    if (voiced[f] && f0Hz[f] > 0) {
      voicedVals.push(f0Hz[f]);
    }
  }
  voicedVals.sort((a, b) => a - b);
  const defaultMedian = voice === 'female' ? 204.15 : COSMIC_SA_HZ;
  const medianVoicedHz =
    voicedVals.length > 0 ? voicedVals[Math.floor(voicedVals.length / 2)] : defaultMedian;

  return {
    hopSamples,
    voiced,
    f0Hz,
    medianVoicedHz,
  };
}

function resolveVedicTonicHz(voice: 'male' | 'female', medianVoicedHz: number): number {
  if (voice === 'male') {
    return COSMIC_SA_HZ; // 136.10 Hz (Ṣaḍja)
  }
  // Female voice: lock to pure 3:2 Pañcama (204.15 Hz) or 2:1 Octave Sa' (272.20 Hz)
  // whichever is closest to the speaker's natural register to preserve natural vocal timbre
  return medianVoicedHz >= 240 ? COSMIC_SA_HZ * 2.0 : COSMIC_SA_HZ * 1.5;
}

function findSyllableIndexAtSec(
  sec: number,
  timings: ResonanceSyllableSpan[],
  cursorHint: number
): number {
  const len = timings.length;
  if (len === 0) return -1;

  // Fast O(1) path for monotonically advancing synthesis positions
  let idx = cursorHint < 0 ? 0 : cursorHint >= len ? len - 1 : cursorHint;
  if (sec >= timings[idx].startSec) {
    while (idx + 1 < len && sec >= timings[idx + 1].startSec) {
      idx++;
    }
    return idx;
  }

  // Fallback binary search if sec moved backwards
  let lo = 0;
  let hi = idx;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (timings[mid].startSec <= sec) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function computeSvaraContourHz(
  sec: number,
  tonicHz: number,
  timings?: ResonanceSyllableSpan[],
  sylIdxOverride?: number
): number {
  if (!timings || timings.length === 0) {
    return tonicHz;
  }

  const sylIdx =
    sylIdxOverride !== undefined ? sylIdxOverride : findSyllableIndexAtSec(sec, timings, 0);
  if (sylIdx < 0) {
    return tonicHz;
  }

  const cur = timings[sylIdx];
  const dur = Math.max(0.04, cur.endSec - cur.startSec);
  const norm = Math.max(0, Math.min(1, (sec - cur.startSec) / dur));
  const isFinalSyl = sylIdx === timings.length - 1;
  const nextIsGuru = sylIdx + 1 < timings.length && timings[sylIdx + 1].syl.weight === 'guru';

  let baseHz = tonicHz;
  if (isFinalSyl) {
    // Verse-final Nyāsa cadence: settle serenely onto pure tonic Sa
    const settle = 0.5 * (1 + Math.cos(Math.PI * norm));
    baseHz = tonicHz * (1 + 0.018 * settle);
  } else if (cur.syl.weight === 'guru') {
    // Vedic Udātta / Svarita inflection on heavy 2-mātrā syllable (~ +1.35 semitones -> tonic)
    let arch: number;
    if (norm < 0.28) {
      arch = 0.5 * (1 - Math.cos((Math.PI * norm) / 0.28));
    } else {
      arch = 0.5 * (1 + Math.cos((Math.PI * (norm - 0.28)) / 0.72));
    }
    baseHz = tonicHz * (1 + 0.082 * arch);
  } else if (nextIsGuru && norm > 0.65) {
    // Subtle Anudātta preparatory dip before a heavy Guru syllable
    const dip = 0.5 * (1 - Math.cos((Math.PI * (norm - 0.65)) / 0.35));
    baseHz = tonicHz * (1 - 0.012 * dip);
  }

  // Subtle organic human breath vibrato after 75ms of sustained vowel
  const elapsedInSyl = Math.max(0, sec - cur.startSec);
  const vibRamp = elapsedInSyl > 0.075 ? Math.min(1, (elapsedInSyl - 0.075) / 0.12) : 0;
  const vibrato = 1 + 0.0032 * vibRamp * Math.sin(2 * Math.PI * 4.8 * sec);

  return baseHz * vibrato;
}

/**
 * Applies Voiced/Unvoiced-separated, epoch-synchronized TD-PSOLA so voiced vowel nuclei
 * lock onto the `136.1 Hz` Vedic Svara chanting contour while preserving 100% of consonant
 * transients and original vocal tract formants (F1/F2/F3/F4).
 */
export function applyVoicedTdPsola48k(
  dryInput: Float32Array,
  sampleRate = 48000,
  voice: 'male' | 'female' = 'male',
  timings?: ResonanceSyllableSpan[],
  pitchTrackOverride?: PitchTrack48k,
  tonicHzOverride?: number | null
): { pcm: Float32Array; tonicHz: number } {
  const dry = sanitizeFinitePcm(dryInput);
  const n = dry.length;
  const out = new Float32Array(dry);
  const track = pitchTrackOverride ?? estimatePitchTrack48k(dry, sampleRate, voice);
  const tonicHz =
    typeof tonicHzOverride === 'number' && Number.isFinite(tonicHzOverride) && tonicHzOverride > 55
      ? tonicHzOverride
      : resolveVedicTonicHz(voice, track.medianVoicedHz);
  const { hopSamples, voiced, f0Hz } = track;
  const numFrames = voiced.length;
  const invSr = 1 / sampleRate;
  const invHop = 1 / hopSamples;

  const sampleF0At = (sampleIdx: number): number => {
    const exactF = Math.max(0, Math.min(numFrames - 1, sampleIdx * invHop));
    const f0 = Math.floor(exactF);
    const f1 = Math.min(numFrames - 1, f0 + 1);
    const frac = exactF - f0;
    const hz0 = f0Hz[f0] > 0 ? f0Hz[f0] : tonicHz;
    const hz1 = f0Hz[f1] > 0 ? f0Hz[f1] : hz0;
    return hz0 + (hz1 - hz0) * frac;
  };

  let sylCursorHint = 0;
  let fIdx = 0;
  while (fIdx < numFrames) {
    if (!voiced[fIdx]) {
      fIdx++;
      continue;
    }
    let fEnd = fIdx;
    while (fEnd + 1 < numFrames && voiced[fEnd + 1]) {
      fEnd++;
    }

    const iStart = Math.max(0, fIdx * hopSamples);
    const iEnd = Math.min(n - 1, (fEnd + 1) * hopSamples - 1);

    if (iEnd - iStart >= Math.round(0.025 * sampleRate)) {
      // Determine dominant glottal impulse polarity across this voiced vowel island
      let maxPos = 0;
      let maxNeg = 0;
      for (let i = iStart; i <= iEnd; i++) {
        const v = dry[i];
        if (v > maxPos) maxPos = v;
        if (-v > maxNeg) maxNeg = -v;
      }
      const polarity = maxNeg > maxPos * 1.15 ? -1 : 1;

      // Extract pitch-synchronous glottal epoch marks (period bounds scaled to sampleRate)
      const srScale = sampleRate / 48000;
      const minPeriodSamps = Math.max(16, Math.round(80 * srScale));
      const maxPeriodSamps = Math.max(minPeriodSamps + 16, Math.round(640 * srScale));
      const minSearchStep = Math.max(10, Math.round(50 * srScale));
      const marks: number[] = [];
      const pInit = Math.max(
        minPeriodSamps,
        Math.min(maxPeriodSamps, Math.round(sampleRate / sampleF0At(iStart)))
      );
      const firstSearchEnd = Math.min(iEnd, iStart + pInit);
      let m0 = iStart;
      let bestPeak = -Infinity;
      for (let i = iStart; i <= firstSearchEnd; i++) {
        const val = polarity * dry[i];
        if (val > bestPeak) {
          bestPeak = val;
          m0 = i;
        }
      }
      marks.push(m0);

      let curMark = m0;
      let maxPeriod = pInit;
      while (curMark < iEnd) {
        const localPeriod = Math.max(
          minPeriodSamps,
          Math.min(maxPeriodSamps, Math.round(sampleRate / sampleF0At(curMark)))
        );
        if (localPeriod > maxPeriod) maxPeriod = localPeriod;
        const searchL = curMark + Math.max(minSearchStep, Math.round(0.72 * localPeriod));
        const searchR = Math.min(iEnd, curMark + Math.round(1.28 * localPeriod));
        if (searchL >= iEnd || searchR <= searchL) break;

        const expected = curMark + localPeriod;
        const invLocalP = 0.18 / localPeriod;
        let nextMark = expected;
        let bestScore = -Infinity;
        for (let i = searchL; i <= searchR; i++) {
          const distPenalty = 1 - Math.abs(i - expected) * invLocalP;
          const score = polarity * dry[i] * distPenalty;
          if (score > bestScore) {
            bestScore = score;
            nextMark = i;
          }
        }
        marks.push(nextMark);
        curMark = nextMark;
      }

      if (marks.length >= 3) {
        const firstM = marks[0];
        const lastM = marks[marks.length - 1];
        const islandLeft = Math.max(0, firstM - maxPeriod - 4);
        const islandRight = Math.min(n - 1, lastM + maxPeriod + 4);
        const spanLen = islandRight - islandLeft + 1;

        const psolaSum = new Float32Array(spanLen);
        const psolaWeight = new Float32Array(spanLen);

        let anaIdx = 0;
        let synPos = firstM;

        while (synPos <= lastM) {
          while (
            anaIdx + 1 < marks.length &&
            Math.abs(marks[anaIdx + 1] - synPos) <= Math.abs(marks[anaIdx] - synPos)
          ) {
            anaIdx++;
          }

          const mk = marks[anaIdx];
          const anaPeriod =
            anaIdx > 0 && anaIdx + 1 < marks.length
              ? Math.round(0.5 * (marks[anaIdx + 1] - marks[anaIdx - 1]))
              : anaIdx > 0
                ? marks[anaIdx] - marks[anaIdx - 1]
                : marks[1] - marks[0];
          const safeAnaP = Math.max(minPeriodSamps, Math.min(maxPeriodSamps, anaPeriod));

          const srcHz = sampleRate / safeAnaP;
          const synSec = synPos * invSr;
          let svaraHz: number;
          if (timings && timings.length > 0) {
            sylCursorHint = findSyllableIndexAtSec(synSec, timings, sylCursorHint);
            svaraHz = computeSvaraContourHz(synSec, tonicHz, timings, sylCursorHint);
          } else {
            svaraHz = tonicHz;
          }
          // 90% musical lock in log-pitch space with gentle clamp [0.74x .. 1.34x]
          // so extreme micro-intonation never causes unnatural timbre stretching
          const blendedHz = Math.exp(0.1 * Math.log(srcHz) + 0.9 * Math.log(svaraHz));
          const clampedHz = Math.max(srcHz * 0.74, Math.min(srcHz * 1.34, blendedHz));
          const synPeriod = sampleRate / clampedHz;

          const halfW = safeAnaP;
          const centerSyn = Math.round(synPos);
          const dMin = Math.max(-halfW, islandLeft - centerSyn, -mk);
          const dMax = Math.min(halfW, islandRight - centerSyn, n - 1 - mk);

          // Fast Hann window recurrence: eliminates ~700 Math.cos calls per glottal epoch!
          const stepTheta = Math.PI / halfW;
          const cStep = Math.cos(stepTheta);
          const sStep = Math.sin(stepTheta);
          const startTheta = stepTheta * dMin;
          let cCur = Math.cos(startTheta);
          let sCur = Math.sin(startTheta);
          let dstIdx = centerSyn + dMin - islandLeft;
          let srcIdx = mk + dMin;

          for (let d = dMin; d <= dMax; d++) {
            const w = 0.5 * (1 + cCur);
            psolaSum[dstIdx] += dry[srcIdx] * w;
            psolaWeight[dstIdx] += w;
            const nextC = cCur * cStep - sCur * sStep;
            sCur = sCur * cStep + cCur * sStep;
            cCur = nextC;
            dstIdx++;
            srcIdx++;
          }

          synPos += synPeriod;
        }

        const activeSpan = lastM - firstM;
        const fadeLen = Math.min(Math.round(0.008 * sampleRate), Math.floor(activeSpan / 4));

        for (let i = firstM; i <= lastM; i++) {
          const bufIdx = i - islandLeft;
          const wSum = psolaWeight[bufIdx];
          // True unity-gain OLA normalization (pitching down has overlapping Hann sum ~0.47-0.75)
          const shiftedSample = wSum > 1e-3 ? psolaSum[bufIdx] / wSum : dry[i];

          let alpha = 1.0;
          if (fadeLen > 1) {
            if (i - firstM < fadeLen) {
              alpha = 0.5 * (1 - Math.cos((Math.PI * (i - firstM)) / fadeLen));
            } else if (lastM - i < fadeLen) {
              alpha = 0.5 * (1 - Math.cos((Math.PI * (lastM - i)) / fadeLen));
            }
          }
          out[i] = (1 - alpha) * dry[i] + alpha * shiftedSample;
        }
      }
    }

    fIdx = fEnd + 1;
  }

  return { pcm: out, tonicHz };
}

/**
 * Renders 48,000 Hz stereo PCM combining authentic Sanskrit Neural VITS speech with either:
 * - `'hall'` (`neural-resonance-hall`): Sympathetic `136.1 Hz` string resonators + envelope-gated
 *   sub-harmonic chest warmth + bronze bowl shimmer + 4×4 Hadamard FDN sanctum stereo reverb.
 * - `'vedic-chant'` (`neural-vedic-chant`): All of `'hall'` PLUS Voiced/Unvoiced TD-PSOLA Svara
 *   pitch locking onto the `136.1 Hz` harmonic scale.
 */
export function renderNeuralResonanceStereoPcm(
  dryMonoPcmInput: Float32Array,
  options: NeuralResonanceOptions
): NeuralResonanceOutput {
  const dryMonoPcm = sanitizeFinitePcm(dryMonoPcmInput);
  const sampleRate = options.sampleRate || 48000;
  const { voice, variant, timings, includeOpeningBell = true } = options;
  const tailSec = Math.max(0, options.tailSec ?? 0.22);

  // Step 1: Optional Layer 2 (Voiced/Unvoiced TD-PSOLA Svara Pitch Lock for 'vedic-chant')
  // In 'hall' mode, skip expensive YIN pitch tracking and use O(N) voicing gate only!
  const isVedic = variant === 'vedic-chant';
  const pitchTrack = isVedic
    ? estimatePitchTrack48k(dryMonoPcm, sampleRate, voice)
    : estimateVoicingMask48k(dryMonoPcm, sampleRate, voice);

  let vocalBase: Float32Array;
  let tonicHz: number;

  if (isVedic) {
    const locked = applyVoicedTdPsola48k(
      dryMonoPcm,
      sampleRate,
      voice,
      timings,
      pitchTrack
    );
    vocalBase = locked.pcm;
    tonicHz = locked.tonicHz;
  } else {
    vocalBase = dryMonoPcm;
    tonicHz = resolveVedicTonicHz(voice, pitchTrack.medianVoicedHz);
  }

  const dryLen = vocalBase.length;
  const tailSamples = Math.round(tailSec * sampleRate);
  const totalSamples = Math.max(480, dryLen + tailSamples);

  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  // Precompute per-syllable nasal/guru boost table ONCE outside the 48kHz sample loop
  // (eliminates 48,000 regex tests per second!)
  const sylSpans = timings || [];
  const sylCount = sylSpans.length;
  const sylStarts = new Float64Array(sylCount);
  const sylEnds = new Float64Array(sylCount);
  const sylBoosts = new Float32Array(sylCount);
  for (let i = 0; i < sylCount; i++) {
    const sp = sylSpans[i];
    sylStarts[i] = sp.startSec;
    sylEnds[i] = sp.endSec;
    sylBoosts[i] = NASAL_SYLLABLE_RE.test(sp.syl.iast)
      ? 1.32
      : sp.syl.weight === 'guru'
        ? 1.16
        : 1.0;
  }
  let sylCursor = 0;

  // Step 2: Configure Layer 1a — 5-String Constant-Peak Sympathetic Resonator Bank (136.1 Hz Series)
  // Unrolled into local scalars to eliminate per-sample object/array indirection
  const symGainScale = isVedic ? 0.095 : 0.075;
  const r0 = createConstantPeakBandpass(COSMIC_SA_HZ, 26, sampleRate, symGainScale * 1.0, -0.18);
  const r1 = createConstantPeakBandpass(COSMIC_SA_HZ * 1.5, 28, sampleRate, symGainScale * 0.78, 0.24);
  const r2 = createConstantPeakBandpass(COSMIC_SA_HZ * 2.0, 30, sampleRate, symGainScale * 0.68, -0.32);
  const r3 = createConstantPeakBandpass(COSMIC_SA_HZ * 2.5, 32, sampleRate, symGainScale * 0.36, 0.38);
  const r4 = createConstantPeakBandpass(COSMIC_SA_HZ * 3.0, 34, sampleRate, symGainScale * 0.42, -0.12);

  const r0b0 = r0.b0, r0b2 = r0.b2, r0a1 = r0.a1, r0a2 = r0.a2, r0gL = r0.gain * r0.panL, r0gR = r0.gain * r0.panR;
  const r1b0 = r1.b0, r1b2 = r1.b2, r1a1 = r1.a1, r1a2 = r1.a2, r1gL = r1.gain * r1.panL, r1gR = r1.gain * r1.panR;
  const r2b0 = r2.b0, r2b2 = r2.b2, r2a1 = r2.a1, r2a2 = r2.a2, r2gL = r2.gain * r2.panL, r2gR = r2.gain * r2.panR;
  const r3b0 = r3.b0, r3b2 = r3.b2, r3a1 = r3.a1, r3a2 = r3.a2, r3gL = r3.gain * r3.panL, r3gR = r3.gain * r3.panR;
  const r4b0 = r4.b0, r4b2 = r4.b2, r4a1 = r4.a1, r4a2 = r4.a2, r4gL = r4.gain * r4.panL, r4gR = r4.gain * r4.panR;

  let r0x1 = 0, r0x2 = 0, r0y1 = 0, r0y2 = 0;
  let r1x1 = 0, r1x2 = 0, r1y1 = 0, r1y2 = 0;
  let r2x1 = 0, r2x2 = 0, r2y1 = 0, r2y2 = 0;
  let r3x1 = 0, r3x2 = 0, r3y1 = 0, r3y2 = 0;
  let r4x1 = 0, r4x2 = 0, r4y1 = 0, r4y2 = 0;

  // Step 3: Configure Layer 1b — Stereo Stone-Sanctum 4×4 Hadamard FDN Reverb with 18ms Haas Pre-Delay
  const preDelaySamples = Math.max(1, Math.round(0.018 * sampleRate));
  const preDelayBuf = new Float32Array(preDelaySamples);
  let preIdx = 0;

  // Mutually coprime FDN delay lines (~31ms, ~39ms, ~48ms, ~59ms @ 48kHz)
  const scaleSr = sampleRate / 48000;
  const fdnLen0 = Math.max(64, Math.round(1493 * scaleSr));
  const fdnLen1 = Math.max(64, Math.round(1877 * scaleSr));
  const fdnLen2 = Math.max(64, Math.round(2311 * scaleSr));
  const fdnLen3 = Math.max(64, Math.round(2837 * scaleSr));
  const d0 = new Float32Array(fdnLen0);
  const d1 = new Float32Array(fdnLen1);
  const d2 = new Float32Array(fdnLen2);
  const d3 = new Float32Array(fdnLen3);
  let p0 = 0;
  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  let lp0 = 0;
  let lp1 = 0;
  let lp2 = 0;
  let lp3 = 0;

  const fdnFeedbackHalf = 0.5 * (isVedic ? 0.81 : 0.78);
  const fdnDamp = 0.36; // Warm carved-stone HF absorption (> 3.2 kHz)
  const fdnOneMinusDamp = 1 - fdnDamp;
  let revHpPrevX = 0;
  let revHpPrevY = 0;
  const revHpR = Math.exp((-2 * Math.PI * 115) / sampleRate);

  // Step 4: Configure Layer 3 — Voiced-Gated Sub-Harmonic Chest Warmth Follower
  let lowVocalLp = 0;
  const lowLpAlpha = 1 - Math.exp((-2 * Math.PI * 320) / sampleRate);
  let vocalEnv = 0;
  const envAttack = 1 - Math.exp(-1 / (0.014 * sampleRate));
  const envRelease = 1 - Math.exp(-1 / (0.048 * sampleRate));
  const subChestGainBase = isVedic ? 0.095 : 0.075;
  const droneSilkGain = isVedic ? 0.024 : 0.018;
  const dryGain = isVedic ? 0.87 : 0.89;
  const wetGain = isVedic ? 0.23 : 0.20;

  const subFreq1 = voice === 'female' ? COSMIC_SA_HZ : COSMIC_SA_HZ * 0.5;
  const subFreq2 = voice === 'female' ? COSMIC_SA_HZ * 1.5 : COSMIC_SA_HZ;

  const invSr = 1 / sampleRate;
  const totalDurSec = totalSamples * invSr;
  const fadeInSec = 0.025;
  const fadeOutSec = Math.min(0.18, Math.max(0.035, tailSec > 0 ? tailSec * 0.75 : 0.035));
  const invFadeInSec = 1 / fadeInSec;
  const invFadeOutSec = 1 / fadeOutSec;

  const voicedArr = pitchTrack.voiced;
  const maxVoicedIdx = voicedArr.length - 1;
  const hopSamples = pitchTrack.hopSamples;
  let frameIdx = 0;
  let hopCounter = 0;

  // Unit-circle phasor recurrence oscillators (replaces ~400,000 Math.sin calls/sec!)
  const twoPiInvSr = 2 * Math.PI * invSr;

  const wSub1 = twoPiInvSr * subFreq1;
  const cSub1 = Math.cos(wSub1), sSub1 = Math.sin(wSub1);
  let sub1Re = 1.0, sub1Im = 0.0;

  const wSub2 = twoPiInvSr * subFreq2;
  const cSub2 = Math.cos(wSub2), sSub2 = Math.sin(wSub2);
  let sub2Re = 1.0, sub2Im = 0.0;

  const wBreath = twoPiInvSr * 0.22;
  const cBreath = Math.cos(wBreath), sBreath = Math.sin(wBreath);
  let brRe = 1.0, brIm = 0.0;

  const wSa = twoPiInvSr * COSMIC_SA_HZ;
  const cSa = Math.cos(wSa), sSa = Math.sin(wSa);
  let saRe = 1.0, saIm = 0.0;

  const wPa = twoPiInvSr * (COSMIC_SA_HZ * 1.5);
  const cPa = Math.cos(wPa), sPa = Math.sin(wPa);
  let paRe = Math.cos(0.4), paIm = Math.sin(0.4);

  const wSa2 = twoPiInvSr * (COSMIC_SA_HZ * 2.0);
  const cSa2 = Math.cos(wSa2), sSa2 = Math.sin(wSa2);
  let sa2Re = Math.cos(1.1), sa2Im = Math.sin(1.1);

  const bellEndSample = includeOpeningBell ? Math.min(totalSamples, Math.ceil(1.35 * sampleRate)) : 0;
  const bellDecayStep = Math.exp(-4.2 * invSr);
  let bellDecayCur = 1.0;
  const wBell1 = twoPiInvSr * (COSMIC_SA_HZ * 4);
  const cBell1 = Math.cos(wBell1), sBell1 = Math.sin(wBell1);
  let b1Re = 1.0, b1Im = 0.0;
  const wBell2 = twoPiInvSr * (COSMIC_SA_HZ * 8);
  const cBell2 = Math.cos(wBell2), sBell2 = Math.sin(wBell2);
  let b2Re = 1.0, b2Im = 0.0;
  const wBell3 = twoPiInvSr * (COSMIC_SA_HZ * 12);
  const cBell3 = Math.cos(wBell3), sBell3 = Math.sin(wBell3);
  let b3Re = 1.0, b3Im = 0.0;

  const invBellAttackSec = 1 / 0.008;

  for (let n = 0; n < totalSamples; n++) {
    const t = n * invSr;
    const x = n < dryLen ? vocalBase[n] : 0;

    // Advance active syllable pointer for Guru/Nasal warmth weighting (zero regexes!)
    let resonanceBoost = 1.0;
    if (sylCount > 0) {
      while (sylCursor + 1 < sylCount && t > sylEnds[sylCursor]) {
        sylCursor++;
      }
      if (t >= sylStarts[sylCursor] && t <= sylEnds[sylCursor]) {
        resonanceBoost = sylBoosts[sylCursor];
      }
    }

    // Smooth voicing gate so sub-harmonics never trigger on unvoiced consonants
    const isVoicedSample = n < dryLen && voicedArr[frameIdx] === 1 ? 1.0 : 0.0;
    if (++hopCounter >= hopSamples) {
      hopCounter = 0;
      if (frameIdx < maxVoicedIdx) frameIdx++;
    }

    lowVocalLp += lowLpAlpha * (x - lowVocalLp);
    const targetEnv = (lowVocalLp < 0 ? -lowVocalLp : lowVocalLp) * isVoicedSample;
    vocalEnv += (targetEnv > vocalEnv ? envAttack : envRelease) * (targetEnv - vocalEnv);

    // Layer 3: Sub-Harmonic Chest Resonance (phase-continuous 68.05 Hz / 136.1 Hz warmth)
    const chestWarmth =
      vocalEnv * subChestGainBase * resonanceBoost * (0.62 * sub1Im + 0.38 * sub2Im);

    // Layer 1a: Unrolled 5-String Sympathetic Resonator Bank excited directly by the voice
    const symInput = x + chestWarmth * 0.35;

    const y0 = r0b0 * symInput + r0b2 * r0x2 - r0a1 * r0y1 - r0a2 * r0y2;
    r0x2 = r0x1; r0x1 = symInput; r0y2 = r0y1; r0y1 = y0;

    const y1 = r1b0 * symInput + r1b2 * r1x2 - r1a1 * r1y1 - r1a2 * r1y2;
    r1x2 = r1x1; r1x1 = symInput; r1y2 = r1y1; r1y1 = y1;

    const y2 = r2b0 * symInput + r2b2 * r2x2 - r2a1 * r2y1 - r2a2 * r2y2;
    r2x2 = r2x1; r2x1 = symInput; r2y2 = r2y1; r2y1 = y2;

    const y3 = r3b0 * symInput + r3b2 * r3x2 - r3a1 * r3y1 - r3a2 * r3y2;
    r3x2 = r3x1; r3x1 = symInput; r3y2 = r3y1; r3y1 = y3;

    const y4 = r4b0 * symInput + r4b2 * r4x2 - r4a1 * r4y1 - r4a2 * r4y2;
    r4x2 = r4x1; r4x1 = symInput; r4y2 = r4y1; r4y1 = y4;

    const symL = (y0 * r0gL + y1 * r1gL + y2 * r2gL + y3 * r3gL + y4 * r4gL) * resonanceBoost;
    const symR = (y0 * r0gR + y1 * r1gR + y2 * r2gR + y3 * r3gR + y4 * r4gR) * resonanceBoost;

    // Subtle breathing Tanpura silk + optional gentle opening bronze bowl harmonic (544.4 Hz = 4 * Sa)
    const bedFadeIn = t < fadeInSec ? t * invFadeInSec : 1.0;
    const remSec = totalDurSec - t;
    const bedFadeOut = remSec < fadeOutSec ? (remSec > 0 ? remSec * invFadeOutSec : 0.0) : 1.0;
    const bedEnv = bedFadeIn * bedFadeOut;

    const slowBreath = 0.88 + 0.12 * brIm;
    const tanpuraSilk =
      bedEnv * droneSilkGain * slowBreath * (0.56 * saIm + 0.28 * paIm + 0.16 * sa2Im);

    let bellSample = 0;
    if (n < bellEndSample) {
      const bellAttack = t < 0.008 ? t * invBellAttackSec : 1.0;
      bellSample = bellAttack * bellDecayCur * 0.036 * (b1Im + 0.35 * b2Im + 0.15 * b3Im);
      bellDecayCur *= bellDecayStep;
      const nb1Re = b1Re * cBell1 - b1Im * sBell1;
      b1Im = b1Re * sBell1 + b1Im * cBell1;
      b1Re = nb1Re;
      const nb2Re = b2Re * cBell2 - b2Im * sBell2;
      b2Im = b2Re * sBell2 + b2Im * cBell2;
      b2Re = nb2Re;
      const nb3Re = b3Re * cBell3 - b3Im * sBell3;
      b3Im = b3Re * sBell3 + b3Im * cBell3;
      b3Re = nb3Re;
    }

    // Advance phasor oscillators (re-normalize every 4096 samples to keep unit magnitude)
    let tmpRe = sub1Re * cSub1 - sub1Im * sSub1;
    sub1Im = sub1Re * sSub1 + sub1Im * cSub1;
    sub1Re = tmpRe;

    tmpRe = sub2Re * cSub2 - sub2Im * sSub2;
    sub2Im = sub2Re * sSub2 + sub2Im * cSub2;
    sub2Re = tmpRe;

    tmpRe = brRe * cBreath - brIm * sBreath;
    brIm = brRe * sBreath + brIm * cBreath;
    brRe = tmpRe;

    tmpRe = saRe * cSa - saIm * sSa;
    saIm = saRe * sSa + saIm * cSa;
    saRe = tmpRe;

    tmpRe = paRe * cPa - paIm * sPa;
    paIm = paRe * sPa + paIm * cPa;
    paRe = tmpRe;

    tmpRe = sa2Re * cSa2 - sa2Im * sSa2;
    sa2Im = sa2Re * sSa2 + sa2Im * cSa2;
    sa2Re = tmpRe;

    if ((n & 4095) === 4095) {
      let invM = 1 / Math.hypot(sub1Re, sub1Im); sub1Re *= invM; sub1Im *= invM;
      invM = 1 / Math.hypot(sub2Re, sub2Im); sub2Re *= invM; sub2Im *= invM;
      invM = 1 / Math.hypot(brRe, brIm); brRe *= invM; brIm *= invM;
      invM = 1 / Math.hypot(saRe, saIm); saRe *= invM; saIm *= invM;
      invM = 1 / Math.hypot(paRe, paIm); paRe *= invM; paIm *= invM;
      invM = 1 / Math.hypot(sa2Re, sa2Im); sa2Re *= invM; sa2Im *= invM;
    }

    // Layer 1b: 115 Hz High-Pass -> 18ms Haas Pre-Delay -> 4×4 Hadamard Stereo Sanctum FDN
    const revInRaw = x * 0.85 + (symL + symR) * 0.55 + bellSample * 0.6;
    const revHp = revInRaw - revHpPrevX + revHpR * revHpPrevY;
    revHpPrevX = revInRaw;
    revHpPrevY = revHp;

    const preDelayed = preDelayBuf[preIdx];
    preDelayBuf[preIdx] = revHp;
    if (++preIdx >= preDelaySamples) preIdx = 0;

    const o0 = d0[p0];
    const o1 = d1[p1];
    const o2 = d2[p2];
    const o3 = d3[p3];

    // 1-pole warm stone damping inside feedback loop
    lp0 = o0 * fdnOneMinusDamp + lp0 * fdnDamp;
    lp1 = o1 * fdnOneMinusDamp + lp1 * fdnDamp;
    lp2 = o2 * fdnOneMinusDamp + lp2 * fdnDamp;
    lp3 = o3 * fdnOneMinusDamp + lp3 * fdnDamp;

    // Orthogonal 4×4 Hadamard mixing matrix (0.5 * H_4)
    const s01 = lp0 + lp1;
    const d01 = lp0 - lp1;
    const s23 = lp2 + lp3;
    const d23 = lp2 - lp3;

    d0[p0] = (s01 + s23) * fdnFeedbackHalf + preDelayed;
    d1[p1] = (d01 + d23) * fdnFeedbackHalf + preDelayed * 0.85;
    d2[p2] = (s01 - s23) * fdnFeedbackHalf - preDelayed * 0.75;
    d3[p3] = (d01 - d23) * fdnFeedbackHalf + preDelayed * 0.65;

    if (++p0 >= fdnLen0) p0 = 0;
    if (++p1 >= fdnLen1) p1 = 0;
    if (++p2 >= fdnLen2) p2 = 0;
    if (++p3 >= fdnLen3) p3 = 0;

    const wetScale = wetGain * bedFadeOut;
    const wetL = (o0 + o2 * 0.82 - o1 * 0.35) * wetScale;
    const wetR = (o1 + o3 * 0.82 + o2 * 0.35) * wetScale;

    const mixL =
      x * dryGain +
      chestWarmth +
      symL +
      tanpuraSilk * 1.04 +
      bellSample * 1.05 +
      wetL;
    const mixR =
      x * dryGain +
      chestWarmth +
      symR +
      tanpuraSilk * 0.96 +
      bellSample * 0.92 +
      wetR;

    // Transparent soft-knee mastering ceiling (-0.72 dBFS = 0.92) preventing any clipping
    left[n] = softLimitSample(mixL);
    right[n] = softLimitSample(mixR);
  }

  return {
    left,
    right,
    durationSec: totalSamples * invSr,
    tonicHz,
  };
}

function softLimitSample(v: number): number {
  if (!Number.isFinite(v)) {
    return 0;
  }
  const absV = Math.abs(v);
  if (absV <= 0.80) {
    return v;
  }
  const sign = v < 0 ? -1 : 1;
  const excess = (absV - 0.80) / 0.12;
  const compressed = 0.80 + 0.12 * Math.tanh(excess);
  return sign * Math.min(0.92, compressed);
}
