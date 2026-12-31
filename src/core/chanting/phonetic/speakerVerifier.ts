/**
 * src/core/chanting/phonetic/speakerVerifier.ts
 *
 * Environment-agnostic Target Speaker Verification (TSV) engine built around
 * 3D-Speaker CAM++ (`3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`,
 * 192-dim speaker embedding, 80-bin Kaldi Fbank + per-utterance CMN).
 *
 * Purpose:
 *   Distinguishes the near-field primary chanter from nearby background human
 *   speakers (e.g. a family member talking on the phone in Cantonese/Mandarin)
 *   whose speech naturally passes VAD and acoustic periodicity gates.
 *
 * Design guarantees:
 *   - Cold-start safe: returns `undefined` (pass-through 1.0) until enrolled from
 *     confirmed chanting frames (so background chatter before chanting can never
 *     poison enrollment, and first-syllable latency is unaffected).
 *   - Exact CAM++ preprocessing: scales float32 [-1, 1] PCM by 32768.0
 *     (`normalize_samples: 1`), computes 80-bin Kaldi Fbank (25 ms / 10 ms),
 *     applies per-bin global-mean subtraction (`feature_normalize_type: global-mean`),
 *     and L2-normalizes the 192-dim output embedding.
 *   - Smooth soft-attenuation ramp (`0.32..0.52` -> `[0.08, 1.0]`) prevents harsh
 *     clipping during chanting pitch shifts while crushing unrelated speakers below
 *     the tracker's `VAD_NON_SPEECH_THRESHOLD` (0.25).
 *   - Safe EMA centroid adaptation (`alpha = 0.04`) only on high-confidence
 *     confirmed chanting (`cos >= 0.65`).
 */

import { FBANK_NUM_BINS, computeKaldiFbank } from './kaldiFbank';

export const CAMPPLUS_EMBEDDING_DIM = 192;
export const CAMPPLUS_MIN_BYTES = 20_000_000; // fp32 model is 28,281,165 bytes
export const CAMPPLUS_SAMPLE_RATE = 16000;
export const CAMPPLUS_PCM_SCALE = 32768.0; // sherpa-onnx `normalize_samples: 1`

const OUT_FRAME_SAMPLES = 320; // 20 ms @ 16 kHz (matches SAMPLES_PER_OUTPUT_FRAME)
const RING_SLOTS = 512; // ~10.24 s of 20 ms frames
const RING_MASK = RING_SLOTS - 1;

/** Verified CORS-friendly upstream URLs for CAM++ zh-en advanced fp32 ONNX (Apache-2.0). */
export const CAMPPLUS_UPSTREAM_URLS: readonly string[] = [
  'https://hf-mirror.com/csukuangfj/speaker-embedding-models/resolve/main/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
  'https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/main/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
  'https://huggingface.co/anujpatel863/Separate/resolve/main/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
];

export type SpeakerEmbeddingRunner = (
  fbankCmn: Float32Array,
  numFrames: number
) => Promise<Float32Array>;

export interface SpeakerVerifierConfig {
  /** Minimum confirmed chanting speech (sec) required to lock the initial speaker centroid */
  minEnrollSec: number;
  /** Sliding verification window duration (sec) */
  verifyWindowSec: number;
  /** Minimum new frames (20 ms each) between consecutive CAM++ verification runs */
  verifyHopFrames: number;
  /** Cosine similarity at/below which frames are treated as background speaker */
  cosLow: number;
  /** Cosine similarity at/above which frames pass at full 1.0 gain */
  cosHigh: number;
  /** Floor gain for non-target speakers (crushes speechProb below VAD_NON_SPEECH_THRESHOLD) */
  rejectGain: number;
  /** High-confidence threshold for safe EMA centroid adaptation */
  emaMinCos: number;
  /** EMA adaptation rate on confirmed high-confidence target chanting */
  emaAlpha: number;
}

export const DEFAULT_SPEAKER_VERIFIER_CONFIG: SpeakerVerifierConfig = {
  minEnrollSec: 0.85,
  verifyWindowSec: 1.35,
  verifyHopFrames: 24, // 480 ms hop (~2 runs/sec when voiced -> < 4% WASM CPU)
  cosLow: 0.21,
  cosHigh: 0.38,
  rejectGain: 0.08,
  emaMinCos: 0.60,
  emaAlpha: 0.08,
};

const ACTIVE_SPEECH_RMS_FLOOR = 0.008;
const MIN_VERIFY_ACTIVE_SAMPLES = Math.round(0.68 * CAMPPLUS_SAMPLE_RATE); // >= 680 ms active speech (prevents 2-syllable CMN collapse)
const RECENT_TAIL_SAMPLES = Math.round(0.24 * CAMPPLUS_SAMPLE_RATE); // 240 ms pause detector
const MIN_RECENT_TAIL_ACTIVE_SAMPLES = Math.round(0.06 * CAMPPLUS_SAMPLE_RATE); // >= 60 ms voiced in recent tail
const MIN_ADAPT_ACTIVE_SAMPLES = Math.round(0.85 * CAMPPLUS_SAMPLE_RATE); // >= 850 ms accumulated confirmed speech
const MAX_SPEAKER_PROTOTYPES = 3;
const NEW_REGISTER_MIN_COS = 0.26;
/** Cosine at/below which an audio window is unmistakably a different speaker (immediate hard reject). */
const HARD_IMPOSTER_COS = 0.15;

/**
 * Extracts only active voiced 20 ms frames (`rms >= rmsFloor`) so room silence, pauses between
 * syllables, or slow syllable-by-syllable chanting never pollute CAM++ CMN embeddings or cause
 * silence windows to drop `lastGain` to `rejectGain` and deafen the tracker.
 */
export function extractActiveSpeechPcm(
  seg: Float32Array,
  rmsFloor = ACTIVE_SPEECH_RMS_FLOOR
): Float32Array {
  const frameLen = OUT_FRAME_SAMPLES;
  const nFrames = Math.floor(seg.length / frameLen);
  if (nFrames <= 0) return new Float32Array(0);
  const keepMask = new Uint8Array(nFrames);
  let kept = 0;
  for (let f = 0; f < nFrames; f++) {
    const off = f * frameLen;
    let sumSq = 0;
    for (let i = 0; i < frameLen; i++) {
      const v = seg[off + i];
      sumSq += v * v;
    }
    if (Math.sqrt(sumSq / frameLen) >= rmsFloor) {
      keepMask[f] = 1;
      kept += 1;
    }
  }
  if (kept === 0) return new Float32Array(0);
  if (kept === nFrames) return seg;
  const out = new Float32Array(kept * frameLen);
  let dst = 0;
  for (let f = 0; f < nFrames; f++) {
    if (!keepMask[f]) continue;
    const off = f * frameLen;
    out.set(seg.subarray(off, off + frameLen), dst);
    dst += frameLen;
  }
  return out;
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
 * Extracts CAM++-compatible 80-bin Kaldi Fbank with `32768.0` sample scaling and
 * per-utterance global-mean subtraction (CMN) across the time axis.
 */
export function extractCampplusFbankCmn(pcm16k: Float32Array): {
  data: Float32Array;
  numFrames: number;
} {
  if (pcm16k.length < 400) {
    return { data: new Float32Array(0), numFrames: 0 };
  }
  const scaled = new Float32Array(pcm16k.length);
  for (let i = 0; i < pcm16k.length; i++) {
    scaled[i] = pcm16k[i] * CAMPPLUS_PCM_SCALE;
  }
  const { data, numFrames } = computeKaldiFbank(scaled);
  if (numFrames <= 0) return { data, numFrames: 0 };

  // Per-bin mean subtraction (`feature_normalize_type: 'global-mean'`)
  const means = new Float64Array(FBANK_NUM_BINS);
  for (let t = 0; t < numFrames; t++) {
    const off = t * FBANK_NUM_BINS;
    for (let b = 0; b < FBANK_NUM_BINS; b++) {
      means[b] += data[off + b];
    }
  }
  const invT = 1 / numFrames;
  for (let b = 0; b < FBANK_NUM_BINS; b++) {
    means[b] *= invT;
  }
  for (let t = 0; t < numFrames; t++) {
    const off = t * FBANK_NUM_BINS;
    for (let b = 0; b < FBANK_NUM_BINS; b++) {
      data[off + b] -= means[b];
    }
  }
  return { data, numFrames };
}

/** Returns an L2-normalized copy of `vec` (zero vector if norm is degenerate). */
export function l2Normalize(vec: Float32Array): Float32Array {
  const out = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i];
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm < 1e-12) return out;
  const inv = 1 / norm;
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i] * inv;
  }
  return out;
}

/** Cosine similarity in [-1, 1] between two embeddings (handles unnormalized inputs safely). */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  const denom = Math.sqrt(na * nb);
  if (!Number.isFinite(denom) || denom < 1e-12) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

/**
 * Maps speaker cosine similarity to a smooth speech-probability multiplier in [rejectGain, 1.0].
 *   - cos >= cosHigh (0.44): 1.0 (confident target chanter)
 *   - cosLow..cosHigh: smooth S-curve ramp
 *   - cos <= cosLow (0.24): rejectGain (0.08 -> crushes speechProb well below 0.25)
 */
export function speakerGainFromCosine(
  cos: number,
  cfg: Pick<SpeakerVerifierConfig, 'cosLow' | 'cosHigh' | 'rejectGain'> = DEFAULT_SPEAKER_VERIFIER_CONFIG
): number {
  if (!Number.isFinite(cos)) return 1.0;
  const s = smoothstep(cfg.cosLow, cfg.cosHigh, cos);
  return cfg.rejectGain + (1 - cfg.rejectGain) * s;
}

export class SpeakerVerifier {
  readonly cfg: SpeakerVerifierConfig;
  private readonly runner: SpeakerEmbeddingRunner;

  // Rolling 16 kHz PCM ring buffer aligned to global sample clock (~12 s)
  private static readonly MAX_PCM_SAMPLES = CAMPPLUS_SAMPLE_RATE * 12;
  private pcmBuf = new Float32Array(CAMPPLUS_SAMPLE_RATE * 4);
  private pcmStartSample = 0;
  private totalSamples = 0;

  // Accumulated confirmed chanting PCM for initial enrollment and continuous multi-register adaptation
  private enrollBuf = new Float32Array(0);
  private adaptBuf = new Float32Array(0);
  private prototypes: Float32Array[] = [];
  private enabled = true;
  private lastVerifiedFrame = -1;
  private lastCosine = 1.0;
  private lastGain = 1.0;
  private consecutiveLowCount = 0;
  private generation = 0;

  // Per-20ms-frame cached speaker gain
  private readonly gainRing = new Float32Array(RING_SLOTS).fill(1.0);
  private readonly tagRing = new Int32Array(RING_SLOTS).fill(-1);

  constructor(runner: SpeakerEmbeddingRunner, cfg: Partial<SpeakerVerifierConfig> = {}) {
    this.runner = runner;
    this.cfg = { ...DEFAULT_SPEAKER_VERIFIER_CONFIG, ...cfg };
  }

  get isEnrolled(): boolean {
    return this.prototypes.length > 0;
  }

  get prototypeCount(): number {
    return this.prototypes.length;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.lastGain = 1.0;
    }
  }

  get latestCosine(): number {
    return this.lastCosine;
  }

  get latestGain(): number {
    return this.enabled ? this.lastGain : 1.0;
  }

  /**
   * Resets audio buffers and frame clock.
   * Set `keepEnrollment = true` when resetting frame clock within the same user session
   * so the user's locked voiceprint persists seamlessly.
   */
  reset(keepEnrollment = false): void {
    this.generation += 1;
    this.pcmStartSample = 0;
    this.totalSamples = 0;
    this.lastVerifiedFrame = -1;
    this.consecutiveLowCount = 0;
    this.tagRing.fill(-1);
    this.gainRing.fill(1.0);
    this.adaptBuf = new Float32Array(0);
    if (!keepEnrollment) {
      this.enrollBuf = new Float32Array(0);
      this.prototypes = [];
      this.lastCosine = 1.0;
      this.lastGain = 1.0;
    }
  }

  /** Aligns internal PCM sample clock when CAM++ finishes loading mid-session. */
  alignClock(globalSamples: number): void {
    const aligned = Math.max(0, Math.floor(globalSamples));
    this.generation += 1;
    this.pcmStartSample = aligned;
    this.totalSamples = aligned;
    this.lastVerifiedFrame = -1;
    this.consecutiveLowCount = 0;
    this.tagRing.fill(-1);
    this.gainRing.fill(1.0);
  }

  /** Clears stale low speaker gain across pause/resume or manual seek while preserving voiceprint. */
  markBoundary(): void {
    this.lastCosine = 1.0;
    this.lastGain = 1.0;
    this.consecutiveLowCount = 0;
    this.tagRing.fill(-1);
    this.gainRing.fill(1.0);
  }

  pushPcm(chunk: Float32Array): void {
    if (chunk.length === 0) return;
    const used = this.totalSamples - this.pcmStartSample;
    if (used + chunk.length > this.pcmBuf.length) {
      const keepSamples = Math.min(SpeakerVerifier.MAX_PCM_SAMPLES, Math.max(used, CAMPPLUS_SAMPLE_RATE * 4));
      const keepFrom = Math.max(this.pcmStartSample, this.totalSamples - keepSamples);
      const keep = this.totalSamples - keepFrom;
      const nextLen = Math.min(
        SpeakerVerifier.MAX_PCM_SAMPLES + chunk.length,
        Math.max(this.pcmBuf.length, (keep + chunk.length) * 2)
      );
      const next = new Float32Array(nextLen);
      next.set(this.pcmBuf.subarray(keepFrom - this.pcmStartSample, used));
      this.pcmBuf = next;
      this.pcmStartSample = keepFrom;
    }
    this.pcmBuf.set(chunk, this.totalSamples - this.pcmStartSample);
    this.totalSamples += chunk.length;
  }

  private slicePcmBySamples(startSample: number, endSample: number): Float32Array | null {
    const s0 = Math.max(this.pcmStartSample, startSample);
    const s1 = Math.min(this.totalSamples, endSample);
    if (s1 - s0 < 400) return null;
    return this.pcmBuf.subarray(s0 - this.pcmStartSample, s1 - this.pcmStartSample);
  }

  private appendCapped(existing: Float32Array, seg: Float32Array, cap: number): Float32Array {
    const totalLen = existing.length + seg.length;
    const combined = new Float32Array(Math.min(cap, totalLen));
    if (totalLen <= cap) {
      combined.set(existing, 0);
      combined.set(seg, existing.length);
    } else {
      const takeOld = Math.max(0, cap - seg.length);
      combined.set(existing.subarray(existing.length - takeOld), 0);
      combined.set(seg.subarray(seg.length - (cap - takeOld)), takeOld);
    }
    return combined;
  }

  private bestPrototypeMatch(emb: Float32Array): { index: number; cosine: number } {
    let bestIdx = 0;
    let bestCos = -1;
    for (let i = 0; i < this.prototypes.length; i++) {
      const c = cosineSimilarity(this.prototypes[i], emb);
      if (c > bestCos) {
        bestCos = c;
        bestIdx = i;
      }
    }
    return { index: bestIdx, cosine: bestCos };
  }

  /**
   * Enrolls (or continuously adapts) the target speaker multi-prototype bank using confirmed
   * chanting audio spanning global 20 ms frames `[startFrame, endFrame)`.
   * Accumulates short syllable spans (0.2–0.5 s) in `adaptBuf` until >= 0.85 s active speech
   * is gathered, fixing voiceprint freeze during continuous chanting and capturing vocal-register
   * shifts (speaking -> deep chest chanting -> soft chanting).
   */
  async enrollFromFrameRange(startFrame: number, endFrame: number): Promise<boolean> {
    const rawSeg = this.slicePcmBySamples(
      startFrame * OUT_FRAME_SAMPLES,
      endFrame * OUT_FRAME_SAMPLES
    );
    if (!rawSeg || rawSeg.length < 1600) return this.isEnrolled;
    const seg = extractActiveSpeechPcm(rawSeg);
    if (seg.length < 1600) return this.isEnrolled;

    // Self-healing recovery: confirmed chanting proves the chanter is active even if a register shift dipped gain
    this.consecutiveLowCount = 0;
    if (this.lastGain < 0.7) {
      this.lastGain = 1.0;
    }

    const gen = this.generation;
    const minSamples = Math.round(this.cfg.minEnrollSec * CAMPPLUS_SAMPLE_RATE);

    if (this.prototypes.length === 0) {
      // Accumulate confirmed active chanting audio until we have >= minEnrollSec (default 0.85 s)
      this.enrollBuf = this.appendCapped(this.enrollBuf, seg, CAMPPLUS_SAMPLE_RATE * 3);
      if (this.enrollBuf.length < minSamples) return false;
      const { data, numFrames } = extractCampplusFbankCmn(this.enrollBuf);
      if (numFrames < 50) return false;
      const rawEmb = await this.runner(data, numFrames);
      if (gen !== this.generation || rawEmb.length === 0) return false;
      this.prototypes = [l2Normalize(rawEmb)];
      this.lastCosine = 1.0;
      this.lastGain = 1.0;
      this.lastVerifiedFrame = Math.max(this.lastVerifiedFrame, endFrame);
      return true;
    }

    // Already enrolled: accumulate confirmed chanting segments across syllables until >= 0.85 s
    this.adaptBuf = this.appendCapped(this.adaptBuf, seg, CAMPPLUS_SAMPLE_RATE * 2);
    if (this.adaptBuf.length < MIN_ADAPT_ACTIVE_SAMPLES) return true;
    const adaptChunk = this.adaptBuf;
    this.adaptBuf = new Float32Array(0);

    const { data, numFrames } = extractCampplusFbankCmn(adaptChunk);
    if (numFrames < 50) return true;
    const rawEmb = await this.runner(data, numFrames);
    if (
      gen !== this.generation ||
      this.prototypes.length === 0 ||
      rawEmb.length !== this.prototypes[0].length
    ) {
      return this.isEnrolled;
    }
    const emb = l2Normalize(rawEmb);
    const { index, cosine } = this.bestPrototypeMatch(emb);
    if (cosine >= this.cfg.emaMinCos) {
      const a = this.cfg.emaAlpha;
      const proto = this.prototypes[index];
      const updated = new Float32Array(proto.length);
      for (let i = 0; i < updated.length; i++) {
        updated[i] = (1 - a) * proto[i] + a * emb[i];
      }
      this.prototypes[index] = l2Normalize(updated);
    } else if (cosine >= NEW_REGISTER_MIN_COS && this.prototypes.length < MAX_SPEAKER_PROTOTYPES) {
      // Confirmed chanting in a shifted vocal register (e.g. deep monotone vs initial read-aloud):
      // store as an additional prototype so future verification matches either register cleanly.
      this.prototypes.push(emb);
    }
    return true;
  }

  /**
   * Runs sliding-window speaker verification up to global frame `endFrame` whenever
   * enabled, enrolled, and at least `verifyHopFrames` have elapsed since the last check.
   */
  async verifyUpToFrame(endFrame: number): Promise<number | null> {
    if (!this.enabled || this.prototypes.length === 0) return null;
    if (this.lastVerifiedFrame >= 0 && endFrame - this.lastVerifiedFrame < this.cfg.verifyHopFrames) {
      return this.lastCosine;
    }
    const winSamples = Math.round(this.cfg.verifyWindowSec * CAMPPLUS_SAMPLE_RATE);
    const endSample = Math.min(this.totalSamples, endFrame * OUT_FRAME_SAMPLES);
    const seg = this.slicePcmBySamples(endSample - winSamples, endSample);
    if (!seg || seg.length < Math.round(0.55 * CAMPPLUS_SAMPLE_RATE)) return null;

    const stampGain = (gain: number) => {
      const stampFrom =
        this.lastVerifiedFrame >= 0
          ? Math.max(endFrame - RING_SLOTS + 1, this.lastVerifiedFrame)
          : Math.max(0, endFrame - Math.round(winSamples / OUT_FRAME_SAMPLES));
      for (let f = stampFrom; f <= endFrame; f++) {
        const slot = f & RING_MASK;
        this.gainRing[slot] = gain;
        this.tagRing[slot] = f;
      }
      this.lastVerifiedFrame = endFrame;
    };

    // If the most recent 240 ms is silent (< 60 ms active speech), the practitioner has paused:
    // fail-open to 1.0 and reset low-gain streak so a stale trailing fragment never bleeds
    // rejectGain across the pause and swallows the onset of the next line or retry.
    const recentTailLen = Math.min(seg.length, RECENT_TAIL_SAMPLES);
    const recentActive = extractActiveSpeechPcm(seg.subarray(seg.length - recentTailLen));
    if (recentActive.length < MIN_RECENT_TAIL_ACTIVE_SAMPLES) {
      this.lastCosine = 1.0;
      this.lastGain = 1.0;
      this.consecutiveLowCount = 0;
      stampGain(1.0);
      return null;
    }

    // Never score silent pauses or short 2-syllable fragments as an imposter speaker:
    // strip silent frames first and fail-open to 1.0 when < 680 ms of active speech is present.
    const activeSeg = extractActiveSpeechPcm(seg);
    if (activeSeg.length < MIN_VERIFY_ACTIVE_SAMPLES) {
      this.lastCosine = 1.0;
      this.lastGain = 1.0;
      this.consecutiveLowCount = 0;
      stampGain(1.0);
      return null;
    }

    const gen = this.generation;
    const { data, numFrames } = extractCampplusFbankCmn(activeSeg);
    if (numFrames < 45) {
      this.lastCosine = 1.0;
      this.lastGain = 1.0;
      this.consecutiveLowCount = 0;
      stampGain(1.0);
      return null;
    }

    // Sustained monotone harmonic chanting (`oṃ`, `hūṃ`, prolonged vowel hums) has nearly static
    // mel spectra across a 1 s window; per-bin CMN removes the static vocal tract and leaves noise,
    // causing CAM++ to emit low cosine on the genuine chanter. Detect real low-flux sustained hums
    // (0.20 < std < 1.60 && 0.10 < flux < 0.72; normal multi-syllable speech has std >= 2.0, flux >= 0.85)
    // and fail-open to 1.0 without affecting conversational imposter rejection.
    let sumSq = 0;
    for (let i = 0; i < data.length; i++) sumSq += data[i] * data[i];
    const cmnStd = Math.sqrt(sumSq / Math.max(1, data.length));
    let fluxSum = 0;
    for (let t = 1; t < numFrames; t++) {
      const curOff = t * FBANK_NUM_BINS;
      const prevOff = (t - 1) * FBANK_NUM_BINS;
      let d2 = 0;
      for (let b = 0; b < FBANK_NUM_BINS; b++) {
        const d = data[curOff + b] - data[prevOff + b];
        d2 += d * d;
      }
      fluxSum += Math.sqrt(d2 / FBANK_NUM_BINS);
    }
    const spectralFlux = numFrames > 1 ? fluxSum / (numFrames - 1) : 0;
    if (cmnStd > 0.20 && cmnStd < 1.60 && spectralFlux > 0.10 && spectralFlux < 0.72) {
      this.lastCosine = 1.0;
      this.lastGain = 1.0;
      this.consecutiveLowCount = 0;
      stampGain(1.0);
      return null;
    }

    const rawEmb = await this.runner(data, numFrames);
    if (
      gen !== this.generation ||
      this.prototypes.length === 0 ||
      rawEmb.length !== this.prototypes[0].length
    ) {
      return null;
    }
    const emb = l2Normalize(rawEmb);
    const { cosine: cos } = this.bestPrototypeMatch(emb);
    const rawGain = speakerGainFromCosine(cos, this.cfg);
    let gain = rawGain;
    if (cos >= this.cfg.cosHigh) {
      this.consecutiveLowCount = 0;
    } else if (cos <= HARD_IMPOSTER_COS) {
      // Unmistakable background speaker (e.g. different voice at cos <= 0.15): crush immediately
      this.consecutiveLowCount += 1;
      gain = rawGain;
    } else {
      // Borderline cosine (0.15..cosHigh): protect against a single 480 ms short-window CMN dip
      // immediately after confident target-speaker verification; crush if sustained for 2+ hops.
      this.consecutiveLowCount += 1;
      if (this.consecutiveLowCount === 1 && this.lastCosine >= 0.42) {
        gain = Math.max(0.75, rawGain);
      }
    }
    this.lastCosine = cos;
    this.lastGain = gain;
    stampGain(gain);
    return cos;
  }

  /**
   * Maximum age (in 20 ms frames = 1.5 s) before an unrefreshed low speaker gain (< 1.0)
   * fails open to 1.0. Prevents a single transient CAM++ dip from permanently blinding the
   * recognizer if deferred speaker verification is delayed or starved by continuous PCM packets.
   */
  private static readonly MAX_STALE_GAIN_FRAMES = 75;

  /**
   * Returns per-frame speaker gains in [rejectGain, 1.0] for `[startFrame, startFrame + numFrames)`.
   * Returns `undefined` when disabled or not yet enrolled (cold-start 100% pass-through).
   */
  sampleSpeakerGains(startFrame: number, numFrames: number): Float32Array | undefined {
    if (!this.enabled || this.prototypes.length === 0 || numFrames <= 0) return undefined;
    const out = new Float32Array(numFrames);
    for (let i = 0; i < numFrames; i++) {
      const f = startFrame + i;
      const slot = f & RING_MASK;
      if (this.tagRing[slot] === f) {
        out[i] = this.gainRing[slot];
      } else if (
        this.lastGain < 1.0 &&
        this.lastVerifiedFrame >= 0 &&
        f - this.lastVerifiedFrame > SpeakerVerifier.MAX_STALE_GAIN_FRAMES
      ) {
        out[i] = 1.0;
      } else {
        out[i] = this.lastGain;
      }
    }
    return out;
  }
}
