/**
 * src/core/chanting/chantingSmartTrimmer.ts
 *
 * Pure, zero-DOM intelligent silence & non-recitation removal engine for Chanting Mode ("念诵模式").
 *
 * Solves two real-world recording problems cleanly and non-destructively:
 * 1. Long pauses & leading/trailing dead air: removes extended silence before chanting begins,
 *    long pauses mid-recitation (e.g. pausing 10s–2m before continuing), and trailing dead air
 *    after finishing, while preserving short natural breaths (< ~0.95s) and inserting calm,
 *    click-free breath bridges (~260–320ms) across cut boundaries.
 * 2. Non-recitation content during blank intervals: fuses multi-feature acoustic VAD (speech-band
 *    110–3600Hz RMS, adaptive noise floor, zero-crossing rate, pitch autocorrelation voicing) with
 *    text-constrained chanting progress anchors (ZIPA ONNX phonetic tracker, Web Speech ASR, manual
 *    sync, or primary acoustic tracker) so isolated coughs, throat clearing, background chatter, or
 *    aside speech that never matched the mantra are cleanly dropped while genuine chanting is
 *    preserved with generous consonant pre-roll and vowel-decay post-roll.
 */

export type ChantingAnchorKind =
  | 'phonetic-syllable'
  | 'phonetic-line'
  | 'asr-syllable'
  | 'asr-line'
  | 'acoustic-syllable'
  | 'acoustic-line'
  | 'manual-syllable';

export type ChantingAnchorConfidence = 'verified' | 'acoustic-primary' | 'acoustic-aux';

export interface ChantingActivityAnchor {
  /** Timestamp in milliseconds on the exact recorded PCM sample clock */
  timeMs: number;
  kind: ChantingAnchorKind;
  confidence: ChantingAnchorConfidence;
  verseIdx: number;
  segmentIdx: number;
  completedCount: number;
  totalUnits: number;
  lineCompleted: boolean;
  /** Optional estimate (ms) of recognition pipeline latency behind actual spoken audio */
  estimatedLagMs?: number;
}

export interface ChantingTimelineEventLike {
  timestampMs: number;
  verseIdx: number;
  segmentIdx: number;
  completedCount: number;
  totalUnits: number;
  lineCompleted: boolean;
}

export interface ChantingSmartTrimConfig {
  /** Frame hop size in ms for PCM acoustic analysis (default 20ms) */
  frameHopMs: number;
  /** Raw gap >= this duration (ms) between chanting regions will be compressed/removed */
  minSilenceToCutMs: number;
  /** Natural breath pause (ms) inserted between two kept segments within the same verse */
  bridgePauseMs: number;
  /** Natural breath pause (ms) inserted when a cut also crosses a line/verse boundary */
  lineBridgePauseMs: number;
  /** Pre-roll padding (ms) kept before vocal onset to protect initial consonants */
  leadPadMs: number;
  /** Post-roll padding (ms) kept after vocal offset to protect trailing nasal/vowel decay */
  tailPadMs: number;
  /** Raised-cosine fade duration (ms) at cut edges to eliminate clicks and pops */
  edgeFadeMs: number;
  /** Minimum voiced island duration (ms) to filter out brief clicks & mic bumps */
  minSpeechIslandMs: number;
  /** Short intra-phrase gaps <= this duration (ms) merge into one cohesive speech island */
  intraIslandGapBridgeMs: number;
  /** How far before an anchor (ms) a contiguous vocal phrase may start when trimming long chatter */
  anchorLookbackMs: number;
  /** How far after an anchor (ms) a contiguous vocal release may extend when trimming long chatter */
  anchorLookaheadMs: number;
  /** Max unanchored lead (ms) tolerated at the front of a merged island before trimming leading chatter */
  maxUnanchoredLeadInsideIslandMs: number;
  /** Max unanchored tail (ms) tolerated at the end of a merged island before trimming trailing chatter */
  maxUnanchoredTailInsideIslandMs: number;
  /** Minimum total removed duration (ms) before applying compaction (avoids unnecessary re-encode) */
  minTotalTrimToApplyMs: number;
}

export const DEFAULT_CHANTING_SMART_TRIM_CONFIG: ChantingSmartTrimConfig = {
  frameHopMs: 20,
  minSilenceToCutMs: 950,
  bridgePauseMs: 260,
  lineBridgePauseMs: 320,
  leadPadMs: 180,
  tailPadMs: 260,
  edgeFadeMs: 24,
  minSpeechIslandMs: 100,
  intraIslandGapBridgeMs: 480,
  anchorLookbackMs: 1600,
  anchorLookaheadMs: 900,
  maxUnanchoredLeadInsideIslandMs: 2200,
  maxUnanchoredTailInsideIslandMs: 2800,
  minTotalTrimToApplyMs: 600,
};

export interface SpeechIsland {
  startMs: number;
  endMs: number;
  peakRms: number;
  meanVoicing: number;
}

export interface SpeechIslandAnalysis {
  islands: SpeechIsland[];
  frameSpeechRms: Float32Array;
  frameHopMs: number;
  noiseFloor: number;
  speechPeak: number;
  highThresh: number;
  lowThresh: number;
}

export interface ChantingKeepSegment {
  srcStartMs: number;
  srcEndMs: number;
  srcStartSample: number;
  srcEndSample: number;
  outStartMs: number;
  outEndMs: number;
  outStartSample: number;
  outEndSample: number;
  fadeIn: boolean;
  fadeOut: boolean;
  trailingBridgeMs: number;
  crossedLineBoundaryAfter: boolean;
}

export type ChantingCompactionMode = 'anchored' | 'vad-fallback' | 'unchanged';

export interface ChantingCompactionPlan {
  applied: boolean;
  mode: ChantingCompactionMode;
  originalDurationMs: number;
  compactedDurationMs: number;
  removedDurationMs: number;
  removedGapCount: number;
  droppedNonRecitationIslands: number;
  keptSegments: ChantingKeepSegment[];
}

export interface ChantingTrimSummary {
  applied: boolean;
  mode: ChantingCompactionMode;
  originalDurationSec: number;
  compactedDurationSec: number;
  removedDurationSec: number;
  keptSegmentCount: number;
  removedGapCount: number;
  droppedNonRecitationIslands: number;
}

export interface ChantingSmartTrimInput {
  pcmMono: Float32Array;
  sampleRate: number;
  anchors: readonly ChantingActivityAnchor[];
  config?: Partial<ChantingSmartTrimConfig>;
}

export interface MappedSourceTime {
  srcTimeMs: number;
  segmentIndex: number;
  inBridge: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function percentileSorted(sorted: Float32Array, p: number): number {
  if (sorted.length === 0) return 0;
  const idx = clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[idx];
}

/**
 * Estimates human pitch-range (75–450 Hz) voicing periodicity on a single frame using
 * subsampled normalized autocorrelation. Returns [0, 1] where voiced vowels typically score
 * >= 0.30 and broadband noise / clicks score < 0.22.
 */
function computeFramePitchVoicing(
  bandSamples: Float32Array,
  start: number,
  length: number,
  sampleRate: number
): number {
  const step = Math.max(1, Math.round(sampleRate / 12000));
  const subSr = sampleRate / step;
  const subLen = Math.floor(length / step);
  if (subLen < 40) return 0;

  const minLag = Math.max(4, Math.floor(subSr / 450));
  const maxLag = Math.min(Math.floor(subLen * 0.65), Math.ceil(subSr / 75));
  if (maxLag <= minLag) return 0;

  let energy0 = 0;
  for (let i = 0; i < subLen; i++) {
    const v = bandSamples[start + i * step];
    energy0 += v * v;
  }
  if (energy0 < 1e-8) return 0;

  let best = 0;
  // Stride by 2 lags for speed while maintaining crisp harmonic peak detection
  for (let lag = minLag; lag <= maxLag; lag += 2) {
    const n = subLen - lag;
    if (n < 24) break;
    let cross = 0;
    let eA = 0;
    let eB = 0;
    for (let i = 0; i < n; i++) {
      const a = bandSamples[start + i * step];
      const b = bandSamples[start + (i + lag) * step];
      cross += a * b;
      eA += a * a;
      eB += b * b;
    }
    const denom = Math.sqrt(eA * eB);
    if (denom > 1e-8) {
      const corr = cross / denom;
      if (corr > best) best = corr;
    }
  }
  return clamp(best, 0, 1);
}

/**
 * Extracts voiced speech islands directly from raw mono PCM using a 110–3600 Hz speech-band
 * filter, adaptive ambient noise floor, zero-crossing rate, pitch periodicity voicing, and
 * dual-threshold hysteresis.
 */
export function detectChantingSpeechIslands(
  pcmMono: Float32Array,
  sampleRate: number,
  partialConfig?: Partial<ChantingSmartTrimConfig>
): SpeechIslandAnalysis {
  const cfg: ChantingSmartTrimConfig = {
    ...DEFAULT_CHANTING_SMART_TRIM_CONFIG,
    ...partialConfig,
  };
  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  const hopSamples = Math.max(64, Math.round((sr * cfg.frameHopMs) / 1000));
  const frameCount = Math.floor(pcmMono.length / hopSamples);

  if (frameCount <= 0) {
    return {
      islands: [],
      frameSpeechRms: new Float32Array(0),
      frameHopMs: cfg.frameHopMs,
      noiseFloor: 0.005,
      speechPeak: 0,
      highThresh: 0.01,
      lowThresh: 0.006,
    };
  }

  // Fast 1-pole speech-band filter: HPF ~110Hz -> LPF ~3600Hz (rejects AC hum, desk thumps, ultrasonic hiss)
  const hpRc = 1 / (2 * Math.PI * 110);
  const dt = 1 / sr;
  const hpAlpha = hpRc / (hpRc + dt);
  const lpRc = 1 / (2 * Math.PI * 3600);
  const lpAlpha = dt / (lpRc + dt);

  // Reusable per-frame scratch buffer (zero large memory allocation!)
  const frameBandBuf = new Float32Array(hopSamples);
  const frameSpeechRms = new Float32Array(frameCount);
  const frameSpeechRatio = new Float32Array(frameCount);
  const frameZcr = new Float32Array(frameCount);
  const frameVoicing = new Float32Array(frameCount);

  let hpPrevIn = 0;
  let hpPrevOut = 0;
  let lpPrevOut = 0;

  for (let f = 0; f < frameCount; f++) {
    const base = f * hopSamples;
    let fullSq = 0;
    let bandSq = 0;
    let zeroCrossings = 0;
    let prevBand = 0;

    for (let i = 0; i < hopSamples; i++) {
      const x = pcmMono[base + i];
      fullSq += x * x;

      const hp = hpAlpha * (hpPrevOut + x - hpPrevIn);
      hpPrevIn = x;
      hpPrevOut = hp;

      const bp = lpPrevOut + lpAlpha * (hp - lpPrevOut);
      lpPrevOut = bp;

      frameBandBuf[i] = bp;
      bandSq += bp * bp;

      if (i > 0 && ((bp >= 0 && prevBand < 0) || (bp < 0 && prevBand >= 0))) {
        zeroCrossings++;
      }
      prevBand = bp;
    }

    const fullRms = Math.sqrt(fullSq / hopSamples);
    const bandRms = Math.sqrt(bandSq / hopSamples);
    frameSpeechRms[f] = bandRms;
    frameSpeechRatio[f] = fullRms > 1e-6 ? clamp(bandRms / fullRms, 0, 1) : 0;
    frameZcr[f] = zeroCrossings / Math.max(1, hopSamples - 1);
    frameVoicing[f] =
      bandRms >= 0.004 ? computeFramePitchVoicing(frameBandBuf, 0, hopSamples, sr) : 0;
  }

  // Adaptive ambient noise floor & vocal peak estimation
  const sortedRms = Float32Array.from(frameSpeechRms).sort();
  const rawFloor = percentileSorted(sortedRms, 0.15);
  const speechPeak = percentileSorted(sortedRms, 0.92);
  const noiseFloor = clamp(rawFloor, 0.002, 0.045);

  const absMin = speechPeak < 0.03 ? Math.max(0.005, speechPeak * 0.3) : 0.01;
  const floorTerm = noiseFloor * 2.65;
  const highThresh = Math.max(absMin, floorTerm);
  const lowThresh = highThresh * 0.56;

  // Dual-threshold hysteresis frame classification with 3-frame median-like smoothing on onset
  const activeFlags = new Uint8Array(frameCount);
  let inSpeech = false;
  let consecutiveHigh = 0;

  for (let f = 0; f < frameCount; f++) {
    const rms = frameSpeechRms[f];
    const ratio = frameSpeechRatio[f];
    const zcr = frameZcr[f];
    const voicing = frameVoicing[f];

    // Speech onset requires tonal/voiced vocal evidence OR strong speech-band energy with non-hiss ZCR
    const strongVoiceOnset =
      rms >= highThresh &&
      ratio >= 0.32 &&
      zcr <= 0.36 &&
      (voicing >= 0.22 || rms >= highThresh * 1.65);

    const sustainVoice =
      rms >= lowThresh &&
      ratio >= 0.24 &&
      zcr <= 0.46 &&
      (voicing >= 0.14 || rms >= highThresh * 0.95);

    if (!inSpeech) {
      if (strongVoiceOnset) {
        consecutiveHigh++;
        if (consecutiveHigh >= 2) {
          inSpeech = true;
          activeFlags[f] = 1;
          if (f > 0) activeFlags[f - 1] = 1;
        }
      } else {
        consecutiveHigh = 0;
      }
    } else {
      if (sustainVoice || strongVoiceOnset) {
        activeFlags[f] = 1;
      } else {
        inSpeech = false;
        consecutiveHigh = 0;
      }
    }
  }

  // Extract raw contiguous runs and drop ultra-short clicks (< minSpeechIslandMs)
  const rawRuns: Array<{ startFrame: number; endFrame: number }> = [];
  let runStart = -1;
  const minRunFrames = Math.max(2, Math.ceil(cfg.minSpeechIslandMs / cfg.frameHopMs));

  for (let f = 0; f <= frameCount; f++) {
    const on = f < frameCount && activeFlags[f] === 1;
    if (on && runStart < 0) {
      runStart = f;
    } else if (!on && runStart >= 0) {
      if (f - runStart >= minRunFrames) {
        rawRuns.push({ startFrame: runStart, endFrame: f });
      }
      runStart = -1;
    }
  }

  // Bridge short intra-phrase gaps (consonantal stops / micro-breaths <= intraIslandGapBridgeMs)
  const maxBridgeFrames = Math.max(1, Math.round(cfg.intraIslandGapBridgeMs / cfg.frameHopMs));
  const mergedRuns: Array<{ startFrame: number; endFrame: number }> = [];
  for (const run of rawRuns) {
    const prev = mergedRuns[mergedRuns.length - 1];
    if (prev && run.startFrame - prev.endFrame <= maxBridgeFrames) {
      prev.endFrame = run.endFrame;
    } else {
      mergedRuns.push({ ...run });
    }
  }

  const totalMs = (pcmMono.length / sr) * 1000;
  const islands: SpeechIsland[] = mergedRuns.map((r) => {
    let peak = 0;
    let voicingSum = 0;
    let voicingCnt = 0;
    for (let f = r.startFrame; f < r.endFrame; f++) {
      if (frameSpeechRms[f] > peak) peak = frameSpeechRms[f];
      if (activeFlags[f] === 1) {
        voicingSum += frameVoicing[f];
        voicingCnt++;
      }
    }
    return {
      startMs: clamp(r.startFrame * cfg.frameHopMs, 0, totalMs),
      endMs: clamp(r.endFrame * cfg.frameHopMs, 0, totalMs),
      peakRms: peak,
      meanVoicing: voicingCnt > 0 ? voicingSum / voicingCnt : 0,
    };
  });

  return {
    islands,
    frameSpeechRms,
    frameHopMs: cfg.frameHopMs,
    noiseFloor,
    speechPeak,
    highThresh,
    lowThresh,
  };
}

/**
 * Finds the quietest local acoustic dip near `targetMs` within `+-searchRadiusMs` so forced splits
 * inside a long mixed chanting+chatter island never slice through the middle of a vowel.
 */
function snapToQuietValleyMs(
  frameSpeechRms: Float32Array,
  frameHopMs: number,
  targetMs: number,
  minMs: number,
  maxMs: number,
  searchRadiusMs = 350
): number {
  if (frameSpeechRms.length === 0) return clamp(targetMs, minMs, maxMs);
  const loMs = Math.max(minMs, targetMs - searchRadiusMs);
  const hiMs = Math.min(maxMs, targetMs + searchRadiusMs);
  const loFrame = clamp(Math.floor(loMs / frameHopMs), 0, frameSpeechRms.length - 1);
  const hiFrame = clamp(Math.ceil(hiMs / frameHopMs), loFrame, frameSpeechRms.length - 1);

  let bestFrame = clamp(Math.round(targetMs / frameHopMs), loFrame, hiFrame);
  let bestVal = Infinity;
  for (let f = loFrame; f <= hiFrame; f++) {
    const v = frameSpeechRms[f];
    if (v < bestVal) {
      bestVal = v;
      bestFrame = f;
    }
  }
  return clamp(bestFrame * frameHopMs, minMs, maxMs);
}

interface RawKeepRange {
  startMs: number;
  endMs: number;
  firstVerseIdx: number | null;
  lastVerseIdx: number | null;
  firstSegIdx: number | null;
  lastSegIdx: number | null;
}

function buildUnchangedPlan(pcmLength: number, sampleRate: number): ChantingCompactionPlan {
  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  const durationMs = (pcmLength / sr) * 1000;
  const keptSegments: ChantingKeepSegment[] =
    pcmLength > 0
      ? [
          {
            srcStartMs: 0,
            srcEndMs: durationMs,
            srcStartSample: 0,
            srcEndSample: pcmLength,
            outStartMs: 0,
            outEndMs: durationMs,
            outStartSample: 0,
            outEndSample: pcmLength,
            fadeIn: false,
            fadeOut: false,
            trailingBridgeMs: 0,
            crossedLineBoundaryAfter: false,
          },
        ]
      : [];
  return {
    applied: false,
    mode: 'unchanged',
    originalDurationMs: durationMs,
    compactedDurationMs: durationMs,
    removedDurationMs: 0,
    removedGapCount: 0,
    droppedNonRecitationIslands: 0,
    keptSegments,
  };
}

/**
 * Analyzes a completed chanting PCM recording + activity anchors and computes the optimal
 * compaction plan that removes blank pauses and non-recitation intervals while preserving
 * all genuine user chanting with natural margins and breath bridges.
 */
export function analyzeChantingKeepSegments(
  input: ChantingSmartTrimInput
): ChantingCompactionPlan {
  const { pcmMono, sampleRate, anchors } = input;
  const cfg: ChantingSmartTrimConfig = {
    ...DEFAULT_CHANTING_SMART_TRIM_CONFIG,
    ...input.config,
  };
  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  const totalSamples = pcmMono.length;
  const totalDurationMs = (totalSamples / sr) * 1000;

  if (totalSamples === 0 || totalDurationMs < 400) {
    return buildUnchangedPlan(totalSamples, sr);
  }

  const vad = detectChantingSpeechIslands(pcmMono, sr, cfg);
  if (vad.islands.length === 0) {
    // Completely silent mic / muted track — never produce a broken 0-byte export
    return buildUnchangedPlan(totalSamples, sr);
  }

  // Normalize and sort anchors chronologically by their speech-compensated effective time
  type NormalizedAnchor = ChantingActivityAnchor & { effectiveMs: number };
  const sortedAnchors: NormalizedAnchor[] = anchors
    .filter((a) => Number.isFinite(a.timeMs))
    .map((a) => ({
      ...a,
      timeMs: clamp(a.timeMs, 0, totalDurationMs),
      effectiveMs: clamp(a.timeMs - (a.estimatedLagMs ?? 0), 0, totalDurationMs),
    }))
    .sort((a, b) => a.effectiveMs - b.effectiveMs);

  const verifiedAnchors = sortedAnchors.filter((a) => a.confidence === 'verified');
  const primaryAcousticAnchors = sortedAnchors.filter((a) => a.confidence === 'acoustic-primary');
  const auxAcousticAnchors = sortedAnchors.filter((a) => a.confidence === 'acoustic-aux');

  const hasTrustedAnchors = verifiedAnchors.length > 0 || primaryAcousticAnchors.length > 0;
  const hasAnyAnchors = sortedAnchors.length > 0;

  const rawKeptRanges: RawKeepRange[] = [];
  let droppedNonRecitationIslands = 0;
  let mode: ChantingCompactionMode = hasAnyAnchors ? 'anchored' : 'vad-fallback';

  if (hasAnyAnchors) {
    const trustedPool = hasTrustedAnchors
      ? [...verifiedAnchors, ...primaryAcousticAnchors].sort(
          (a, b) => a.effectiveMs - b.effectiveMs
        )
      : auxAcousticAnchors;

    // Assign each anchor uniquely to its owning speech island (recognition always lags behind speech,
    // so an anchor fired in a post-line pause belongs strictly to the preceding island, NEVER to
    // subsequent non-recitation chatter!).
    const assignAnchorsToIslands = (pool: readonly NormalizedAnchor[]): NormalizedAnchor[][] => {
      const buckets: NormalizedAnchor[][] = vad.islands.map(() => []);
      for (const a of pool) {
        // 1. Direct hit: effectiveMs falls inside an island
        let ownerIdx = -1;
        for (let idx = 0; idx < vad.islands.length; idx++) {
          const isl = vad.islands[idx];
          if (a.effectiveMs >= isl.startMs && a.effectiveMs <= isl.endMs) {
            ownerIdx = idx;
            break;
          }
        }
        // 2. Otherwise prefer the nearest PRECEDING island (recognition commit lag after speech ends)
        if (ownerIdx < 0) {
          let bestLag = Infinity;
          for (let idx = 0; idx < vad.islands.length; idx++) {
            const isl = vad.islands[idx];
            if (isl.endMs <= a.effectiveMs) {
              const lag = a.effectiveMs - isl.endMs;
              if (lag <= 950 && lag < bestLag) {
                bestLag = lag;
                ownerIdx = idx;
              }
            }
          }
        }
        // 3. Fallback if estimatedLagMs slightly over-compensated before the island's vocal onset
        if (ownerIdx < 0) {
          let bestLead = Infinity;
          for (let idx = 0; idx < vad.islands.length; idx++) {
            const isl = vad.islands[idx];
            if (isl.startMs >= a.effectiveMs) {
              const lead = isl.startMs - a.effectiveMs;
              if (lead <= 320 && lead < bestLead) {
                bestLead = lead;
                ownerIdx = idx;
              }
            }
          }
        }
        // 4. Final fallback: raw timeMs directly inside an island
        if (ownerIdx < 0) {
          for (let idx = 0; idx < vad.islands.length; idx++) {
            const isl = vad.islands[idx];
            if (a.timeMs >= isl.startMs && a.timeMs <= isl.endMs) {
              ownerIdx = idx;
              break;
            }
          }
        }
        if (ownerIdx >= 0) {
          buckets[ownerIdx].push(a);
        }
      }
      return buckets;
    };

    const trustedBuckets = assignAnchorsToIslands(trustedPool);
    const auxBuckets =
      hasTrustedAnchors && auxAcousticAnchors.length >= 2
        ? assignAnchorsToIslands(auxAcousticAnchors)
        : null;

    for (let islandIdx = 0; islandIdx < vad.islands.length; islandIdx++) {
      const island = vad.islands[islandIdx];
      let islandAnchors = trustedBuckets[islandIdx];

      // Resilience check: in hybrid mode if cloud ASR stalled silently for a stretch (> 3.5s from any
      // verified anchor), accept >= 2 advancing acoustic-aux syllable anchors owned by this island.
      if (islandAnchors.length === 0 && auxBuckets) {
        const nearbyVerified = verifiedAnchors.some(
          (v) => v.timeMs >= island.startMs - 3500 && v.effectiveMs <= island.endMs + 3500
        );
        if (!nearbyVerified && auxBuckets[islandIdx].length >= 2) {
          islandAnchors = auxBuckets[islandIdx];
        }
      }

      if (islandAnchors.length === 0) {
        // Voiced / noisy island with ZERO chanting progress anchors -> non-recitation content!
        droppedNonRecitationIslands++;
        continue;
      }

      // Split any ultra-long continuous island if the user chatted without pausing for > ~5s
      // between two anchored chanting bursts.
      const splitGapThresholdMs =
        cfg.maxUnanchoredTailInsideIslandMs + cfg.maxUnanchoredLeadInsideIslandMs;
      const anchorGroups: NormalizedAnchor[][] = [];
      let curGroup: NormalizedAnchor[] = [islandAnchors[0]];
      for (let i = 1; i < islandAnchors.length; i++) {
        const prevA = islandAnchors[i - 1];
        const nextA = islandAnchors[i];
        if (nextA.effectiveMs - prevA.timeMs > splitGapThresholdMs) {
          anchorGroups.push(curGroup);
          curGroup = [nextA];
        } else {
          curGroup.push(nextA);
        }
      }
      anchorGroups.push(curGroup);

      for (let gIdx = 0; gIdx < anchorGroups.length; gIdx++) {
        const grp = anchorGroups[gIdx];
        const firstA = grp[0];
        const lastA = grp[grp.length - 1];

        let segStart = gIdx === 0 ? island.startMs : Math.max(island.startMs, firstA.effectiveMs - cfg.anchorLookbackMs);
        let segEnd =
          gIdx === anchorGroups.length - 1
            ? island.endMs
            : Math.min(island.endMs, lastA.timeMs + cfg.anchorLookaheadMs);

        // Guard against long unanchored chatter attached continuously to the front of chanting
        if (firstA.effectiveMs - segStart > cfg.maxUnanchoredLeadInsideIslandMs) {
          const targetStart = Math.max(segStart, firstA.effectiveMs - cfg.anchorLookbackMs);
          segStart = snapToQuietValleyMs(
            vad.frameSpeechRms,
            vad.frameHopMs,
            targetStart,
            segStart,
            Math.max(segStart, firstA.effectiveMs - 120)
          );
        }

        // Guard against long unanchored chatter attached continuously to the back of chanting
        if (segEnd - lastA.timeMs > cfg.maxUnanchoredTailInsideIslandMs) {
          const targetEnd = Math.min(segEnd, lastA.timeMs + cfg.anchorLookaheadMs);
          segEnd = snapToQuietValleyMs(
            vad.frameSpeechRms,
            vad.frameHopMs,
            targetEnd,
            Math.min(segEnd, lastA.timeMs + 120),
            segEnd
          );
        }

        if (segEnd > segStart + 40) {
          rawKeptRanges.push({
            startMs: segStart,
            endMs: segEnd,
            firstVerseIdx: firstA.verseIdx,
            lastVerseIdx: lastA.verseIdx,
            firstSegIdx: firstA.segmentIdx,
            lastSegIdx: lastA.segmentIdx,
          });
        }
      }
    }

    // Safety fallback: if anchors existed (e.g. manual clicks during silence) yet NONE overlapped
    // any vocal island, fall back to pure VAD rather than dropping all audio!
    if (rawKeptRanges.length === 0) {
      mode = 'vad-fallback';
      droppedNonRecitationIslands = 0;
      for (const island of vad.islands) {
        rawKeptRanges.push({
          startMs: island.startMs,
          endMs: island.endMs,
          firstVerseIdx: null,
          lastVerseIdx: null,
          firstSegIdx: null,
          lastSegIdx: null,
        });
      }
    }
  } else {
    // Pure acoustic VAD fallback when zero recognition anchors occurred
    for (const island of vad.islands) {
      rawKeptRanges.push({
        startMs: island.startMs,
        endMs: island.endMs,
        firstVerseIdx: null,
        lastVerseIdx: null,
        firstSegIdx: null,
        lastSegIdx: null,
      });
    }
  }

  rawKeptRanges.sort((a, b) => a.startMs - b.startMs);

  // Merge segments whose raw silence gap is shorter than `minSilenceToCutMs` so natural
  // recitation breathing rhythm stays completely untouched!
  const mergedRanges: RawKeepRange[] = [];
  for (const r of rawKeptRanges) {
    const prev = mergedRanges[mergedRanges.length - 1];
    if (prev && r.startMs - prev.endMs < cfg.minSilenceToCutMs) {
      prev.endMs = Math.max(prev.endMs, r.endMs);
      if (r.lastVerseIdx !== null) prev.lastVerseIdx = r.lastVerseIdx;
      if (r.lastSegIdx !== null) prev.lastSegIdx = r.lastSegIdx;
    } else {
      mergedRanges.push({ ...r });
    }
  }

  // Apply generous pre-roll & post-roll padding and resolve any tiny overlap between padded edges
  const paddedRanges: RawKeepRange[] = mergedRanges.map((r) => ({
    ...r,
    startMs: clamp(r.startMs - cfg.leadPadMs, 0, totalDurationMs),
    endMs: clamp(r.endMs + cfg.tailPadMs, 0, totalDurationMs),
  }));

  const finalRanges: RawKeepRange[] = [];
  for (const r of paddedRanges) {
    const prev = finalRanges[finalRanges.length - 1];
    // If padding made two ranges touch or come within 120ms, merge seamlessly
    if (prev && r.startMs <= prev.endMs + 120) {
      prev.endMs = Math.max(prev.endMs, r.endMs);
      if (r.lastVerseIdx !== null) prev.lastVerseIdx = r.lastVerseIdx;
      if (r.lastSegIdx !== null) prev.lastSegIdx = r.lastSegIdx;
    } else {
      finalRanges.push(r);
    }
  }

  // Build exact sample-aligned destination timeline with natural breath bridges
  const keptSegments: ChantingKeepSegment[] = [];
  let outSampleCursor = 0;

  for (let i = 0; i < finalRanges.length; i++) {
    const cur = finalRanges[i];
    const next = i + 1 < finalRanges.length ? finalRanges[i + 1] : null;
    const srcStartSample = clamp(Math.round((cur.startMs / 1000) * sr), 0, totalSamples);
    const srcEndSample = clamp(Math.round((cur.endMs / 1000) * sr), srcStartSample, totalSamples);
    const segSamples = srcEndSample - srcStartSample;
    if (segSamples <= 0) continue;

    const crossedLine =
      next !== null &&
      cur.lastVerseIdx !== null &&
      next.firstVerseIdx !== null &&
      (cur.lastVerseIdx !== next.firstVerseIdx || cur.lastSegIdx !== next.firstSegIdx);

    const trailingBridgeMs = next
      ? crossedLine
        ? cfg.lineBridgePauseMs
        : cfg.bridgePauseMs
      : 0;
    const bridgeSamples = Math.round((trailingBridgeMs / 1000) * sr);

    const outStartSample = outSampleCursor;
    const outEndSample = outSampleCursor + segSamples;

    keptSegments.push({
      srcStartMs: (srcStartSample / sr) * 1000,
      srcEndMs: (srcEndSample / sr) * 1000,
      srcStartSample,
      srcEndSample,
      outStartMs: (outStartSample / sr) * 1000,
      outEndMs: (outEndSample / sr) * 1000,
      outStartSample,
      outEndSample,
      fadeIn: srcStartSample > 0,
      fadeOut: srcEndSample < totalSamples,
      trailingBridgeMs,
      crossedLineBoundaryAfter: crossedLine,
    });

    outSampleCursor = outEndSample + bridgeSamples;
  }

  if (keptSegments.length === 0) {
    return buildUnchangedPlan(totalSamples, sr);
  }

  const compactedDurationMs = (outSampleCursor / sr) * 1000;
  const removedDurationMs = Math.max(0, totalDurationMs - compactedDurationMs);

  // Count distinct removed gaps (leading, internal between kept segments, trailing)
  let removedGapCount = 0;
  if (keptSegments[0].srcStartMs >= 250) removedGapCount++;
  for (let i = 0; i + 1 < keptSegments.length; i++) {
    if (keptSegments[i + 1].srcStartMs - keptSegments[i].srcEndMs >= 200) {
      removedGapCount++;
    }
  }
  const lastSeg = keptSegments[keptSegments.length - 1];
  if (totalDurationMs - lastSeg.srcEndMs >= 250) removedGapCount++;

  const shouldApply =
    removedDurationMs >= cfg.minTotalTrimToApplyMs || droppedNonRecitationIslands > 0;

  if (!shouldApply) {
    return buildUnchangedPlan(totalSamples, sr);
  }

  return {
    applied: true,
    mode,
    originalDurationMs: totalDurationMs,
    compactedDurationMs,
    removedDurationMs,
    removedGapCount: Math.max(1, removedGapCount),
    droppedNonRecitationIslands,
    keptSegments,
  };
}

/**
 * Produces a click-free compacted mono Float32Array PCM buffer containing ONLY the kept
 * recitation segments separated by smooth natural breath bridges with raised-cosine fades.
 */
export function compactChantingPcm(
  pcmMono: Float32Array,
  sampleRate: number,
  plan: ChantingCompactionPlan,
  partialConfig?: Partial<ChantingSmartTrimConfig>
): Float32Array {
  if (!plan.applied || plan.keptSegments.length === 0) {
    return pcmMono;
  }
  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  const edgeFadeMs = partialConfig?.edgeFadeMs ?? DEFAULT_CHANTING_SMART_TRIM_CONFIG.edgeFadeMs;
  const lastSeg = plan.keptSegments[plan.keptSegments.length - 1];
  const totalOutSamples = Math.max(
    1,
    lastSeg.outEndSample + Math.round((lastSeg.trailingBridgeMs / 1000) * sr)
  );

  const out = new Float32Array(totalOutSamples);
  const targetFadeSamples = Math.max(16, Math.round((edgeFadeMs / 1000) * sr));

  for (const seg of plan.keptSegments) {
    const len = seg.srcEndSample - seg.srcStartSample;
    if (len <= 0) continue;
    const slice = pcmMono.subarray(seg.srcStartSample, seg.srcEndSample);
    out.set(slice, seg.outStartSample);

    const fadeLen = Math.min(targetFadeSamples, Math.floor(len / 3));
    if (fadeLen > 0) {
      if (seg.fadeIn) {
        for (let i = 0; i < fadeLen; i++) {
          const gain = 0.5 * (1 - Math.cos((Math.PI * i) / fadeLen));
          out[seg.outStartSample + i] *= gain;
        }
      }
      if (seg.fadeOut) {
        for (let i = 0; i < fadeLen; i++) {
          const gain = 0.5 * (1 - Math.cos((Math.PI * i) / fadeLen));
          out[seg.outEndSample - 1 - i] *= gain;
        }
      }
    }
  }

  return out;
}

/**
 * Remaps a timestamp in compacted output space (`outTimeMs`) back to its exact source recording
 * timestamp (`srcTimeMs`) so synchronized karaoke frames stay 100% locked to the compacted voice.
 */
export function mapCompactedTimeToSourceTime(
  plan: ChantingCompactionPlan,
  outTimeMs: number
): MappedSourceTime {
  const segs = plan.keptSegments;
  if (segs.length === 0) {
    return { srcTimeMs: Math.max(0, outTimeMs), segmentIndex: 0, inBridge: false };
  }
  const t = Math.max(0, outTimeMs);

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (t <= seg.outEndMs) {
      const offset = Math.max(0, t - seg.outStartMs);
      return {
        srcTimeMs: clamp(seg.srcStartMs + offset, seg.srcStartMs, seg.srcEndMs),
        segmentIndex: i,
        inBridge: false,
      };
    }
    const bridgeEnd = seg.outEndMs + seg.trailingBridgeMs;
    if (t < bridgeEnd && i + 1 < segs.length) {
      const nextSeg = segs[i + 1];
      const bridgeMid = seg.outEndMs + seg.trailingBridgeMs * 0.45;
      // Hold finished previous phrase in first half of breath bridge, then cue upcoming phrase cleanly
      return {
        srcTimeMs: t < bridgeMid ? seg.srcEndMs : nextSeg.srcStartMs,
        segmentIndex: t < bridgeMid ? i : i + 1,
        inBridge: true,
      };
    }
  }

  const last = segs[segs.length - 1];
  return { srcTimeMs: last.srcEndMs, segmentIndex: segs.length - 1, inBridge: false };
}

/**
 * Remaps chanting timeline events from original recording time onto the compacted timeline.
 */
export function compactChantingTimeline<T extends ChantingTimelineEventLike>(
  timeline: readonly T[],
  plan: ChantingCompactionPlan
): T[] {
  if (!plan.applied || plan.keptSegments.length === 0) {
    return timeline.slice();
  }
  const out: T[] = [];
  for (const ev of timeline) {
    const t = ev.timestampMs;
    for (const seg of plan.keptSegments) {
      // Allow small tolerance around edges so line-completion events recorded slightly after vocal end stay mapped
      if (t >= seg.srcStartMs - 150 && t <= seg.srcEndMs + 350) {
        const clampedOffset = clamp(t - seg.srcStartMs, 0, seg.srcEndMs - seg.srcStartMs);
        out.push({
          ...ev,
          timestampMs: Math.round(seg.outStartMs + clampedOffset),
        });
        break;
      }
    }
  }
  return out;
}

/**
 * Computes scrolling vocal waveform bar levels [0.06, 1] directly from compacted PCM audio at
 * `timeMs`, guaranteeing exact visual-audio synchronization on every rendered video frame.
 */
export function computeWaveformBarsFromPcm(
  pcmMono: Float32Array,
  sampleRate: number,
  timeMs: number,
  barCount = 20
): number[] {
  const count = Math.max(1, barCount);
  const bars = new Array<number>(count).fill(0.06);
  if (pcmMono.length === 0) return bars;

  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  const barStepMs = 32;
  const barSamples = Math.max(32, Math.round((sr * barStepMs) / 1000));
  const endSample = Math.round((Math.max(0, timeMs) / 1000) * sr);

  for (let i = 0; i < count; i++) {
    const sEnd = endSample - (count - 1 - i) * barSamples;
    const sStart = sEnd - barSamples;
    if (sEnd <= 0 || sStart >= pcmMono.length) {
      bars[i] = 0.06;
      continue;
    }
    const lo = Math.max(0, sStart);
    const hi = Math.min(pcmMono.length, sEnd);
    let sq = 0;
    const n = hi - lo;
    if (n <= 0) {
      bars[i] = 0.06;
      continue;
    }
    // Stride by 2 samples for fast O(1) per-frame waveform calculation
    let sampled = 0;
    for (let s = lo; s < hi; s += 2) {
      const v = pcmMono[s];
      sq += v * v;
      sampled++;
    }
    const rms = Math.sqrt(sq / Math.max(1, sampled));
    // Perceptual compression curve matching live mic meter visual response
    const level = clamp(Math.pow(rms * 4.4, 0.72), 0.06, 1);
    bars[i] = level;
  }
  return bars;
}

/**
 * Builds a concise UI-friendly summary object from a compaction plan.
 */
export function buildChantingTrimSummary(plan: ChantingCompactionPlan): ChantingTrimSummary {
  return {
    applied: plan.applied,
    mode: plan.mode,
    originalDurationSec: Math.max(0, plan.originalDurationMs / 1000),
    compactedDurationSec: Math.max(0, plan.compactedDurationMs / 1000),
    removedDurationSec: Math.max(0, plan.removedDurationMs / 1000),
    keptSegmentCount: plan.keptSegments.length,
    removedGapCount: plan.removedGapCount,
    droppedNonRecitationIslands: plan.droppedNonRecitationIslands,
  };
}
