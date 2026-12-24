import { describe, expect, it } from 'vitest';
import {
  AcousticSpeechGate,
  GATE_HOP_SAMPLES,
  GATE_SAMPLE_RATE,
  fuseSpeechProbability,
} from '../../src/core/chanting/phonetic/acousticSpeechGate';
import {
  SILERO_VAD_HOP_SAMPLES,
  SILERO_VAD_INPUT_SAMPLES,
  SILERO_VAD_STATE_SIZE,
  SileroVadFrontend,
} from '../../src/core/chanting/phonetic/sileroVad';

/** Deterministic PRNG (Mulberry32) so synthetic noise tests are 100% reproducible. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Synthesizes a voiced harmonic vowel with realistic formant harmonics at 16 kHz. */
function synthVoicedVowel(durationSec: number, f0Hz: number, targetRms: number): Float32Array {
  const n = Math.round(durationSec * GATE_SAMPLE_RATE);
  const out = new Float32Array(n);
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const t = i / GATE_SAMPLE_RATE;
    const env = Math.min(1, i / 160, (n - 1 - i) / 160);
    // Rich vocal harmonics (F0 + F1/F2 formant emphasis below 1500 Hz)
    const s =
      1.0 * Math.sin(2 * Math.PI * f0Hz * t) +
      0.85 * Math.sin(2 * Math.PI * f0Hz * 2 * t) +
      0.65 * Math.sin(2 * Math.PI * f0Hz * 3 * t) +
      0.40 * Math.sin(2 * Math.PI * f0Hz * 4 * t) +
      0.20 * Math.sin(2 * Math.PI * f0Hz * 5 * t);
    out[i] = s * env;
    sumSq += out[i] * out[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, n));
  const scale = rms > 1e-8 ? targetRms / rms : 0;
  for (let i = 0; i < n; i++) out[i] *= scale;
  return out;
}

/** Synthesizes an isolated mechanical mouse click (12 ms high-crest broadband impulse). */
function synthMouseClick(totalDurationSec: number, clickOffsetSec: number, peakAmp = 0.45): Float32Array {
  const rng = makeRng(101);
  const n = Math.round(totalDurationSec * GATE_SAMPLE_RATE);
  const out = new Float32Array(n);
  // Quiet room floor
  for (let i = 0; i < n; i++) out[i] = (rng() * 2 - 1) * 0.002;
  const start = Math.round(clickOffsetSec * GATE_SAMPLE_RATE);
  const len = Math.round(0.012 * GATE_SAMPLE_RATE); // 12 ms
  for (let i = 0; i < len && start + i < n; i++) {
    const decay = Math.exp(-i / 28);
    // Sharp transient + high-frequency mechanical click
    const hf = (rng() * 2 - 1) * 0.7 + Math.sin(2 * Math.PI * 3600 * (i / GATE_SAMPLE_RATE)) * 0.3;
    out[start + i] += peakAmp * decay * hf;
  }
  return out;
}

/** Synthesizes a dry cough / throat-clearing burst (260 ms broadband turbulent noise). */
function synthCoughBurst(totalDurationSec: number, offsetSec: number, targetRms = 0.14): Float32Array {
  const rng = makeRng(202);
  const n = Math.round(totalDurationSec * GATE_SAMPLE_RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (rng() * 2 - 1) * 0.002;
  const start = Math.round(offsetSec * GATE_SAMPLE_RATE);
  const len = Math.round(0.26 * GATE_SAMPLE_RATE);
  let sumSq = 0;
  const burst = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const env = Math.sin((Math.PI * i) / len) ** 0.7;
    // Unvoiced broadband turbulent noise (no stable vocal F0 periodicity)
    burst[i] = (rng() * 2 - 1) * env;
    sumSq += burst[i] * burst[i];
  }
  const scale = targetRms / Math.sqrt(sumSq / Math.max(1, len));
  for (let i = 0; i < len && start + i < n; i++) {
    out[start + i] += burst[i] * scale;
  }
  return out;
}

/** Synthesizes an unvoiced fricative /s/ onset (35 ms) directly followed by a voiced vowel (140 ms). */
function synthFricativePlusVowel(f0Hz = 180, vowelRms = 0.05): Float32Array {
  const rng = makeRng(303);
  const silence = new Float32Array(Math.round(0.16 * GATE_SAMPLE_RATE));
  for (let i = 0; i < silence.length; i++) silence[i] = (rng() * 2 - 1) * 0.0015;
  const fricLen = Math.round(0.035 * GATE_SAMPLE_RATE);
  const fric = new Float32Array(fricLen);
  for (let i = 0; i < fricLen; i++) fric[i] = (rng() * 2 - 1) * 0.03;
  const vowel = synthVoicedVowel(0.14, f0Hz, vowelRms);
  const out = new Float32Array(silence.length + fric.length + vowel.length);
  out.set(silence, 0);
  out.set(fric, silence.length);
  out.set(vowel, silence.length + fric.length);
  return out;
}

describe('AcousticSpeechGate (Layer 3 physical anti-click & anti-cough)', () => {
  it('scores quiet and normal chanting vowels >= 0.70', () => {
    const cases: Array<[string, number, number]> = [
      ['quiet male (RMS 0.012, 130 Hz)', 130, 0.012],
      ['quiet female (RMS 0.012, 230 Hz)', 230, 0.012],
      ['normal male (RMS 0.060, 140 Hz)', 140, 0.060],
      ['normal female (RMS 0.060, 240 Hz)', 240, 0.060],
    ];
    for (const [_label, f0, rms] of cases) {
      const gate = new AcousticSpeechGate();
      // 160 ms silence lead-in + 240 ms vowel
      const lead = new Float32Array(Math.round(0.16 * GATE_SAMPLE_RATE));
      const vowel = synthVoicedVowel(0.24, f0, rms);
      gate.pushPcm(lead);
      gate.pushPcm(vowel);
      const probs = gate.sampleSpeechProbs(0, gate.processedFrames);
      const vowelProbs = Array.from(probs.subarray(10, probs.length - 1));
      const maxProb = Math.max(...vowelProbs);
      expect(maxProb).toBeGreaterThanOrEqual(0.70);
    }
  });

  it('crushes isolated mechanical mouse clicks (<= 0.05)', () => {
    const gate = new AcousticSpeechGate();
    const pcm = synthMouseClick(0.50, 0.22, 0.45);
    gate.pushPcm(pcm);
    const probs = gate.sampleSpeechProbs(0, gate.processedFrames);
    const maxProb = Math.max(...Array.from(probs));
    expect(maxProb).toBeLessThanOrEqual(0.05);
  });

  it('crushes broadband dry cough / throat-clearing bursts (<= 0.25)', () => {
    const gate = new AcousticSpeechGate();
    const pcm = synthCoughBurst(0.70, 0.20, 0.14);
    gate.pushPcm(pcm);
    const probs = gate.sampleSpeechProbs(0, gate.processedFrames);
    const maxProb = Math.max(...Array.from(probs));
    expect(maxProb).toBeLessThanOrEqual(0.25);
  });

  it('protects voiceless consonant onset (/s/) immediately preceding a real vowel via ±40ms lookaround', () => {
    const gate = new AcousticSpeechGate();
    const pcm = synthFricativePlusVowel(180, 0.05);
    gate.pushPcm(pcm);
    const probs = gate.sampleSpeechProbs(0, gate.processedFrames);
    // Silence is 0..160ms (frames 0..7); fricative /s/ is 160..195ms (frames 8..9); vowel starts ~frame 10
    expect(probs[9]).toBeGreaterThanOrEqual(0.50);
    expect(Math.max(...Array.from(probs.subarray(10)))).toBeGreaterThanOrEqual(0.75);
  });

  it('fuses physical acoustic probability with Silero VAD using asymmetric acoustic veto', () => {
    // Real quiet vowel: both agree -> passes cleanly
    expect(fuseSpeechProbability(0.90, 0.65)).toBeGreaterThan(0.70);
    // Click fooling VAD: physical acoustic is 0.02 -> veto pulls fused score well below 0.25
    expect(fuseSpeechProbability(0.02, 0.60)).toBeLessThan(0.20);
    // Cough fooling VAD: physical acoustic is 0.12 -> veto keeps fused score < 0.25
    expect(fuseSpeechProbability(0.12, 0.70)).toBeLessThan(0.25);
    // Soft /u/ or plosive burst on reverberant laptop mic: strong Silero VAD (0.88) passes
    expect(fuseSpeechProbability(0.10, 0.88)).toBeGreaterThanOrEqual(0.55);
    // Sharp click (ac=0.02) still crushed even if Silero VAD spikes to 0.85
    expect(fuseSpeechProbability(0.02, 0.85)).toBeLessThan(0.25);
    // Fallback when VAD is unavailable
    expect(fuseSpeechProbability(0.82, undefined)).toBeCloseTo(0.82, 5);
  });
});

describe('SileroVadFrontend (Layer 2 exact 32ms -> 20ms frame overlap mapping)', () => {
  it('passes exact 576-sample context+hop inputs and maps 5 VAD chunks onto 8 output frames with zero drift', async () => {
    const seenInputLengths: number[] = [];
    const chunkProbs = [0.1, 0.9, 0.2, 0.8, 0.4];
    let callIdx = 0;

    const vad = new SileroVadFrontend(async (input576, state256) => {
      seenInputLengths.push(input576.length);
      expect(state256.length).toBe(SILERO_VAD_STATE_SIZE);
      const prob = chunkProbs[callIdx++] ?? 0.5;
      return { prob, nextState: state256 };
    });

    // Push exactly lcm(512, 320) = 2560 samples (5 VAD chunks = 8 output frames)
    const pcm = new Float32Array(5 * SILERO_VAD_HOP_SAMPLES);
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin(i * 0.05) * 0.1;
    vad.pushPcm(pcm);
    await vad.processPending();

    expect(vad.processedChunks).toBe(5);
    expect(seenInputLengths).toEqual([
      SILERO_VAD_INPUT_SAMPLES,
      SILERO_VAD_INPUT_SAMPLES,
      SILERO_VAD_INPUT_SAMPLES,
      SILERO_VAD_INPUT_SAMPLES,
      SILERO_VAD_INPUT_SAMPLES,
    ]);

    const mapped = vad.sampleFrameProbs(0, 8);
    expect(mapped).toBeDefined();
    expect(mapped!.length).toBe(8);
    // Exact integer overlap weights for f = 0..7:
    // f=0: 1.0*p0 = 0.1
    // f=1: 0.6*p0 + 0.4*p1 = 0.06 + 0.36 = 0.42
    // f=2: 1.0*p1 = 0.9
    // f=3: 0.2*p1 + 0.8*p2 = 0.18 + 0.16 = 0.34
    // f=4: 0.8*p2 + 0.2*p3 = 0.16 + 0.16 = 0.32
    // f=5: 1.0*p3 = 0.8
    // f=6: 0.4*p3 + 0.6*p4 = 0.32 + 0.24 = 0.56
    // f=7: 1.0*p4 = 0.4
    const expected = [0.1, 0.42, 0.9, 0.34, 0.32, 0.8, 0.56, 0.4];
    for (let f = 0; f < 8; f++) {
      expect(mapped![f]).toBeCloseTo(expected[f], 5);
    }

    // Verify reset clears state cleanly
    vad.reset();
    expect(vad.processedChunks).toBe(0);
    expect(vad.sampleFrameProbs(0, 4)).toBeUndefined();
    expect(GATE_HOP_SAMPLES).toBe(320);
  });
});
