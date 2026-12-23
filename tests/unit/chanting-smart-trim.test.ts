import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  analyzeChantingKeepSegments,
  buildChantingTrimSummary,
  compactChantingPcm,
  compactChantingTimeline,
  computeWaveformBarsFromPcm,
  detectChantingSpeechIslands,
  mapCompactedTimeToSourceTime,
  type ChantingActivityAnchor,
  type ChantingTimelineEventLike,
} from '../../src/core/chanting/chantingSmartTrimmer';
import {
  ChantingVisualTimelineRecorder,
  resampleMonoFloat32Pcm,
} from '../../src/services/chanting/chantingVideoCompactor';
import type { ChantingVideoFrameSnapshot } from '../../src/services/chanting/chantingVideoRecorder';
import type { CompletedChantingRecording } from '../../src/services/chanting/liveChantingController';
import {
  ChantingExportModal,
  formatChantingTrimSummaryZh,
} from '../../src/components/chanting/ChantingExportModal';

/**
 * Generates deterministic low-level ambient noise + speech-like harmonic bursts (F0 + 2nd/3rd/4th
 * harmonics with syllable amplitude modulation) so VAD spectral + autocorrelation checks mirror real voice.
 */
function buildSyntheticChantingPcm(
  durationSec: number,
  sampleRate: number,
  voicedSpansSec: Array<{ start: number; end: number; amp?: number; f0?: number }>
): Float32Array {
  const totalSamples = Math.round(durationSec * sampleRate);
  const pcm = new Float32Array(totalSamples);

  // Subtle deterministic room floor (~-58 dBFS)
  let seed = 1337;
  for (let i = 0; i < totalSamples; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    pcm[i] = white * 0.0012;
  }

  for (const span of voicedSpansSec) {
    const startIdx = Math.max(0, Math.floor(span.start * sampleRate));
    const endIdx = Math.min(totalSamples, Math.floor(span.end * sampleRate));
    const amp = span.amp ?? 0.24;
    const f0 = span.f0 ?? 185;
    const len = Math.max(1, endIdx - startIdx);
    const rampSamples = Math.min(Math.floor(0.03 * sampleRate), Math.floor(len / 4));

    for (let i = startIdx; i < endIdx; i++) {
      const t = i / sampleRate;
      const local = i - startIdx;
      let env = 1;
      if (local < rampSamples) env = local / rampSamples;
      else if (endIdx - 1 - i < rampSamples) env = (endIdx - 1 - i) / rampSamples;
      // Gentle syllable-like envelope modulation (~3.5 Hz) staying voiced throughout
      const sylMod = 0.72 + 0.28 * Math.sin(2 * Math.PI * 3.5 * t);
      const voice =
        0.55 * Math.sin(2 * Math.PI * f0 * t) +
        0.3 * Math.sin(2 * Math.PI * f0 * 2 * t) +
        0.18 * Math.sin(2 * Math.PI * f0 * 3 * t) +
        0.09 * Math.sin(2 * Math.PI * f0 * 4 * t);
      pcm[i] += voice * amp * env * sylMod;
    }
  }

  return pcm;
}

function makeDummyFrameSnapshot(
  verseNumber: number,
  completedCount: number,
  recognizedSnippet = ''
): ChantingVideoFrameSnapshot {
  return {
    dharaniTitle: '大悲心陀罗尼测试',
    sourceBadge: '大正藏 T1060',
    theme: 'dark',
    colorTheme: 'sutra-gold',
    activeLayers: ['modernPhoneticZh', 'iast'],
    verseNumber,
    totalVerses: 4,
    segmentIdx: 0,
    segmentCount: 1,
    lineTarget: null,
    completedCount,
    activeSyllableFill: 1,
    prevLinesByLayer: {},
    nextLinesByLayer: {},
    recognizedSnippet,
    meterLevel: 0.4,
    waveformBars: new Array(20).fill(0.2),
    elapsedSec: 0,
  };
}

describe('Chanting Smart Trimmer (念诵视频/音频智能清除空白与非念诵内容)', () => {
  const SR = 16000;

  it('removes leading, long mid-recitation, and trailing blank intervals while preserving short natural breaths', () => {
    // 20s total:
    //  0.0–3.0s  leading silence (3.0s -> trim)
    //  3.0–5.2s  chanting part 1A (2.2s)
    //  5.2–5.65s short natural breath (450ms -> keep!)
    //  5.65–7.4s chanting part 1B (1.75s)
    //  7.4–14.4s long blank pause (7.0s -> cut to ~320ms bridge!)
    // 14.4–16.8s chanting part 2 (2.4s)
    // 16.8–20.0s trailing silence (3.2s -> trim)
    const pcm = buildSyntheticChantingPcm(20, SR, [
      { start: 3.0, end: 5.2 },
      { start: 5.65, end: 7.4 },
      { start: 14.4, end: 16.8, f0: 205 },
    ]);

    const anchors: ChantingActivityAnchor[] = [
      { timeMs: 3600, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 2, totalUnits: 6, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 4900, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 4, totalUnits: 6, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 6200, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 5, totalUnits: 6, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 7350, kind: 'phonetic-line', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 6, totalUnits: 6, lineCompleted: true, estimatedLagMs: 320 },
      { timeMs: 15000, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 1, segmentIdx: 0, completedCount: 2, totalUnits: 5, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 16750, kind: 'phonetic-line', confidence: 'verified', verseIdx: 1, segmentIdx: 0, completedCount: 5, totalUnits: 5, lineCompleted: true, estimatedLagMs: 320 },
    ];

    const plan = analyzeChantingKeepSegments({ pcmMono: pcm, sampleRate: SR, anchors });
    expect(plan.applied).toBe(true);
    expect(plan.mode).toBe('anchored');
    expect(plan.keptSegments.length).toBe(2);
    expect(plan.removedGapCount).toBeGreaterThanOrEqual(3); // leading + mid + trailing
    expect(plan.removedDurationMs).toBeGreaterThan(10_500);
    expect(plan.compactedDurationMs).toBeGreaterThan(6_500);
    expect(plan.compactedDurationMs).toBeLessThan(9_200);

    // First kept segment must span continuously across the 450ms natural breath (3.0s .. 7.4s)
    expect(plan.keptSegments[0].srcStartMs).toBeLessThanOrEqual(3000);
    expect(plan.keptSegments[0].srcEndMs).toBeGreaterThanOrEqual(7380);
    // Line boundary crossed between verse 0 and verse 1 -> line bridge pause applied
    expect(plan.keptSegments[0].crossedLineBoundaryAfter).toBe(true);
    expect(plan.keptSegments[0].trailingBridgeMs).toBeGreaterThanOrEqual(300);

    // Compacted PCM must match planned duration and remain clean (no NaN, bounded, faded edges)
    const compacted = compactChantingPcm(pcm, SR, plan);
    expect(Math.abs(compacted.length / SR - plan.compactedDurationMs / 1000)).toBeLessThan(0.05);
    expect(Math.abs(compacted[0])).toBeLessThan(1e-4);
    expect(Math.abs(compacted[compacted.length - 1])).toBeLessThan(1e-4);

    let maxAbs = 0;
    let hasNan = false;
    for (let i = 0; i < compacted.length; i++) {
      const v = compacted[i];
      if (!Number.isFinite(v)) hasNan = true;
      const a = Math.abs(v);
      if (a > maxAbs) maxAbs = a;
    }
    expect(hasNan).toBe(false);
    expect(maxAbs).toBeGreaterThan(0.1);
    expect(maxAbs).toBeLessThanOrEqual(1.0);
  });

  it('drops unanchored non-recitation speech/chatter bursts during blank intervals', () => {
    // 16s total:
    //  0.0–2.0s   silence
    //  2.0–4.5s   genuine chanting (verified anchors)
    //  4.5–6.5s   silence
    //  6.5–9.0s   NON-RECITATION aside chatter (loud voice, ZERO verified anchors — even with an acoustic-aux blip)
    //  9.0–11.5s  silence
    // 11.5–14.0s  genuine chanting (verified anchors)
    // 14.0–16.0s  silence
    const pcm = buildSyntheticChantingPcm(16, SR, [
      { start: 2.0, end: 4.5, f0: 185 },
      { start: 6.5, end: 9.0, f0: 230, amp: 0.3 }, // louder non-recitation chatter
      { start: 11.5, end: 14.0, f0: 190 },
    ]);

    const islands = detectChantingSpeechIslands(pcm, SR);
    expect(islands.islands.length).toBe(3);

    const anchors: ChantingActivityAnchor[] = [
      { timeMs: 2600, kind: 'asr-syllable', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 2, totalUnits: 4, lineCompleted: false, estimatedLagMs: 650 },
      { timeMs: 4500, kind: 'asr-line', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 4, totalUnits: 4, lineCompleted: true, estimatedLagMs: 650 },
      // Simulate a stray hybrid acoustic-aux step during chatter — verified anchors should still reject it
      { timeMs: 7400, kind: 'acoustic-syllable', confidence: 'acoustic-aux', verseIdx: 1, segmentIdx: 0, completedCount: 1, totalUnits: 4, lineCompleted: false, estimatedLagMs: 60 },
      { timeMs: 12200, kind: 'asr-syllable', confidence: 'verified', verseIdx: 1, segmentIdx: 0, completedCount: 2, totalUnits: 4, lineCompleted: false, estimatedLagMs: 650 },
      { timeMs: 14100, kind: 'asr-line', confidence: 'verified', verseIdx: 1, segmentIdx: 0, completedCount: 4, totalUnits: 4, lineCompleted: true, estimatedLagMs: 650 },
    ];

    const plan = analyzeChantingKeepSegments({ pcmMono: pcm, sampleRate: SR, anchors });
    expect(plan.applied).toBe(true);
    expect(plan.mode).toBe('anchored');
    expect(plan.droppedNonRecitationIslands).toBe(1);
    expect(plan.keptSegments.length).toBe(2);

    // Neither kept segment may contain the 6.5s–9.0s non-recitation chatter island
    for (const seg of plan.keptSegments) {
      const overlapsChatter = seg.srcStartMs < 8900 && seg.srcEndMs > 6600;
      expect(overlapsChatter).toBe(false);
    }

    const summary = buildChantingTrimSummary(plan);
    expect(summary.applied).toBe(true);
    expect(summary.droppedNonRecitationIslands).toBe(1);
    expect(summary.removedDurationSec).toBeGreaterThan(9.0);
  });

  it('falls back cleanly to pure acoustic VAD when no recognition anchors exist', () => {
    const pcm = buildSyntheticChantingPcm(17, SR, [
      { start: 4.0, end: 6.5 },
      { start: 11.5, end: 14.0 },
    ]);

    const plan = analyzeChantingKeepSegments({ pcmMono: pcm, sampleRate: SR, anchors: [] });
    expect(plan.applied).toBe(true);
    expect(plan.mode).toBe('vad-fallback');
    expect(plan.keptSegments.length).toBe(2);
    expect(plan.removedDurationMs).toBeGreaterThan(9_500);
  });

  it('leaves completely silent recordings and continuous dense chanting unchanged', () => {
    // 1. All-silent room floor
    const silentPcm = buildSyntheticChantingPcm(6, SR, []);
    const silentPlan = analyzeChantingKeepSegments({ pcmMono: silentPcm, sampleRate: SR, anchors: [] });
    expect(silentPlan.applied).toBe(false);
    expect(silentPlan.mode).toBe('unchanged');
    expect(compactChantingPcm(silentPcm, SR, silentPlan).length).toBe(silentPcm.length);

    // 2. Continuous chanting with zero long pauses
    const densePcm = buildSyntheticChantingPcm(5, SR, [
      { start: 0.1, end: 2.4 },
      { start: 2.65, end: 4.9 },
    ]);
    const denseAnchors: ChantingActivityAnchor[] = [
      { timeMs: 800, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 2, totalUnits: 6, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 2400, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 4, totalUnits: 6, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 4800, kind: 'phonetic-line', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 6, totalUnits: 6, lineCompleted: true, estimatedLagMs: 320 },
    ];
    const densePlan = analyzeChantingKeepSegments({ pcmMono: densePcm, sampleRate: SR, anchors: denseAnchors });
    expect(densePlan.applied).toBe(false);
    expect(densePlan.mode).toBe('unchanged');
  });

  it('remaps compacted timestamps, timeline events, visual snapshots, and resampled PCM accurately', () => {
    const pcm = buildSyntheticChantingPcm(15, SR, [
      { start: 2.0, end: 4.5 },
      { start: 10.0, end: 12.5 },
    ]);
    const anchors: ChantingActivityAnchor[] = [
      { timeMs: 3000, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 2, totalUnits: 4, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 4400, kind: 'phonetic-line', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 4, totalUnits: 4, lineCompleted: true, estimatedLagMs: 320 },
      { timeMs: 11200, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 1, segmentIdx: 0, completedCount: 2, totalUnits: 4, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 12400, kind: 'phonetic-line', confidence: 'verified', verseIdx: 1, segmentIdx: 0, completedCount: 4, totalUnits: 4, lineCompleted: true, estimatedLagMs: 320 },
    ];

    const plan = analyzeChantingKeepSegments({ pcmMono: pcm, sampleRate: SR, anchors });
    expect(plan.applied).toBe(true);
    expect(plan.keptSegments.length).toBe(2);

    const seg0 = plan.keptSegments[0];
    const seg1 = plan.keptSegments[1];

    // Segment 0 start & end mapping
    const mStart = mapCompactedTimeToSourceTime(plan, seg0.outStartMs);
    expect(mStart.inBridge).toBe(false);
    expect(mStart.segmentIndex).toBe(0);
    expect(Math.abs(mStart.srcTimeMs - seg0.srcStartMs)).toBeLessThan(1);

    // Early half of breath bridge holds previous line; second half cues next line
    const mBridgeEarly = mapCompactedTimeToSourceTime(plan, seg0.outEndMs + seg0.trailingBridgeMs * 0.2);
    expect(mBridgeEarly.inBridge).toBe(true);
    expect(mBridgeEarly.segmentIndex).toBe(0);

    const mBridgeLate = mapCompactedTimeToSourceTime(plan, seg0.outEndMs + seg0.trailingBridgeMs * 0.75);
    expect(mBridgeLate.inBridge).toBe(true);
    expect(mBridgeLate.segmentIndex).toBe(1);
    expect(Math.abs(mBridgeLate.srcTimeMs - seg1.srcStartMs)).toBeLessThan(1);

    // Compacted timeline preserves monotonicity & drops out-of-window events
    const rawTimeline: ChantingTimelineEventLike[] = [
      { timestampMs: 3000, verseIdx: 0, segmentIdx: 0, completedCount: 2, totalUnits: 4, lineCompleted: false },
      { timestampMs: 7500, verseIdx: 0, segmentIdx: 0, completedCount: 4, totalUnits: 4, lineCompleted: false }, // inside cut gap
      { timestampMs: 11200, verseIdx: 1, segmentIdx: 0, completedCount: 2, totalUnits: 4, lineCompleted: false },
    ];
    const compactedTl = compactChantingTimeline(rawTimeline, plan);
    expect(compactedTl.length).toBe(2);
    expect(compactedTl[0].verseIdx).toBe(0);
    expect(compactedTl[1].verseIdx).toBe(1);
    expect(compactedTl[1].timestampMs).toBeGreaterThan(compactedTl[0].timestampMs);
    expect(compactedTl[1].timestampMs).toBeLessThan(plan.compactedDurationMs + 50);

    // Visual timeline recorder deduplication + binary-search lookup + bridge waveform behavior
    const compactedPcm = compactChantingPcm(pcm, SR, plan);
    const vis = new ChantingVisualTimelineRecorder();
    vis.record(0, makeDummyFrameSnapshot(1, 0, ''));
    vis.record(100, makeDummyFrameSnapshot(1, 0, '')); // identical -> deduplicated
    vis.record(3000, makeDummyFrameSnapshot(1, 2, '拿玛'));
    vis.record(10500, makeDummyFrameSnapshot(2, 1, '萨达'));
    expect(vis.eventCount).toBe(3);

    const snapDuringVerse1 = vis.resolveSnapshotAt(3200, 1200, compactedPcm, SR, false);
    expect(snapDuringVerse1?.verseNumber).toBe(1);
    expect(snapDuringVerse1?.completedCount).toBe(2);
    expect(snapDuringVerse1?.recognizedSnippet).toBe('拿玛');
    expect(snapDuringVerse1?.elapsedSec).toBeCloseTo(1.2, 2);

    const snapInBridge = vis.resolveSnapshotAt(seg0.srcEndMs, seg0.outEndMs + 50, compactedPcm, SR, true);
    expect(snapInBridge?.recognizedSnippet).toBe('');
    expect(snapInBridge?.waveformBars.length).toBe(20);

    const bars = computeWaveformBarsFromPcm(compactedPcm, SR, 1200, 20);
    expect(bars.length).toBe(20);
    expect(Math.max(...bars)).toBeGreaterThan(0.15);

    // Linear resampler 16k -> 48k
    const up = resampleMonoFloat32Pcm(compactedPcm.subarray(0, 1600), 16000, 48000);
    expect(up.length).toBe(4800);
    expect(Number.isFinite(up[2400])).toBe(true);
  });

  it('renders ChantingExportModal with smart-trim summary & version toggle by default, and stays backward-compatible without smartTrim', () => {
    const pcm = buildSyntheticChantingPcm(14, SR, [
      { start: 3.0, end: 5.5 },
      { start: 10.0, end: 12.2 },
    ]);
    const anchors: ChantingActivityAnchor[] = [
      { timeMs: 3600, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 2, totalUnits: 4, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 5400, kind: 'phonetic-line', confidence: 'verified', verseIdx: 0, segmentIdx: 0, completedCount: 4, totalUnits: 4, lineCompleted: true, estimatedLagMs: 320 },
      { timeMs: 11000, kind: 'phonetic-syllable', confidence: 'verified', verseIdx: 1, segmentIdx: 0, completedCount: 2, totalUnits: 4, lineCompleted: false, estimatedLagMs: 320 },
      { timeMs: 12100, kind: 'phonetic-line', confidence: 'verified', verseIdx: 1, segmentIdx: 0, completedCount: 4, totalUnits: 4, lineCompleted: true, estimatedLagMs: 320 },
    ];
    const plan = analyzeChantingKeepSegments({ pcmMono: pcm, sampleRate: SR, anchors });
    const compactedPcm = compactChantingPcm(pcm, SR, plan);
    const summary = buildChantingTrimSummary(plan);
    const vis = new ChantingVisualTimelineRecorder();
    vis.record(0, makeDummyFrameSnapshot(1, 0));

    const summaryZh = formatChantingTrimSummaryZh({
      originalDurationSec: 45,
      compactedDurationSec: 18,
      removedDurationSec: 27,
      droppedNonRecitationIslands: 2,
    });
    expect(summaryZh).toContain('27.0 秒');
    expect(summaryZh).toContain('含 2 段非念诵杂音/说话');
    expect(summaryZh).toContain('00:45');
    expect(summaryZh).toContain('00:18');

    const trimmedRecording: CompletedChantingRecording = {
      dharaniTitle: '大悲心陀罗尼',
      durationSec: 14,
      sampleRate: SR,
      pcmMono: pcm,
      video: null,
      videoSupported: true,
      completedLinesCount: 2,
      totalLinesCount: 2,
      engineUsed: 'phonetic',
      timeline: [],
      smartTrim: {
        summary,
        plan,
        pcmMono: compactedPcm,
        durationSec: compactedPcm.length / SR,
        timeline: [],
        visualTimeline: vis,
        aspect: '9:16',
      },
    };

    const htmlWithTrim = renderToStaticMarkup(
      React.createElement(ChantingExportModal, {
        theme: 'dark',
        recording: trimmedRecording,
        isFullCompletion: true,
        onRestartChanting: () => {},
        onClose: () => {},
      })
    );
    expect(htmlWithTrim).toContain('id="chant-export-trim-panel"');
    expect(htmlWithTrim).toContain('id="chant-export-trim-toggle"');
    expect(htmlWithTrim).toContain('智能精剪版');
    expect(htmlWithTrim).toContain('原始完整版');
    expect(htmlWithTrim).toContain('aria-checked="true"');
    expect(htmlWithTrim).toContain('已智能移除');

    // Without smartTrim (legacy recording shape): no trim panel rendered
    const legacyRecording: CompletedChantingRecording = {
      dharaniTitle: '大悲心陀罗尼',
      durationSec: 5,
      sampleRate: SR,
      pcmMono: pcm.subarray(0, SR * 5),
      video: null,
      videoSupported: true,
      completedLinesCount: 1,
      totalLinesCount: 2,
      engineUsed: 'hybrid',
      timeline: [],
    };
    const htmlWithoutTrim = renderToStaticMarkup(
      React.createElement(ChantingExportModal, {
        theme: 'light',
        recording: legacyRecording,
        isFullCompletion: false,
        onRestartChanting: () => {},
        onClose: () => {},
      })
    );
    expect(htmlWithoutTrim).not.toContain('id="chant-export-trim-panel"');
    expect(htmlWithoutTrim).toContain('大悲心陀罗尼');
  });
});
