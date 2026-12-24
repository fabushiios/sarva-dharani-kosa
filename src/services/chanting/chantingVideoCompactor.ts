/**
 * src/services/chanting/chantingVideoCompactor.ts
 *
 * Compacted HD Karaoke Video Renderer & Fast Offline Encoder for Chanting Mode ("念诵模式").
 *
 * Architecture:
 * 1. `ChantingVisualTimelineRecorder` records deduplicated visual line states & lightweight
 *    syllable/progress keyframes stamped on the exact recorded PCM audio sample clock (zero drift!).
 * 2. When `chantingSmartTrimmer` produces a compaction plan that removes long pauses, leading/
 *    trailing silence, or non-recitation speech/noise, `encodeCompactedChantingVideo` reconstructs
 *    a seamless HD 24fps karaoke video + compacted voice track containing ONLY the user's chanting:
 *    - Tier 1 (Primary — 10x–40x faster than real-time): WebCodecs (`VideoEncoder` + `AudioEncoder`)
 *      muxed via lazy-loaded `mp4-muxer` (H.264 + AAC Fast-Start MP4) or `webm-muxer` (VP9/VP8 + Opus).
 *    - Tier 2 (Fallback — universal): Silent WebAudio (`AudioBufferSourceNode` -> `MediaStreamDestination`)
 *      + synchronized 24fps offscreen `<canvas>` captured via `MediaRecorder`.
 */

import type { ChantingVideoAspect } from '../../core/chanting/chantingAlignmentEngine';
import {
  computeWaveformBarsFromPcm,
  mapCompactedTimeToSourceTime,
  type ChantingCompactionPlan,
} from '../../core/chanting/chantingSmartTrimmer';
import type { TheaterScriptLayerId } from '../../core/theater/theaterInterlinear';
import {
  buildChantingExportFileName,
  pickSupportedVideoRecorderMimeType,
  renderChantingVideoFrame,
  type ChantingVideoFrameSnapshot,
  type RecordedChantingVideo,
} from './chantingVideoRecorder';

interface ChantingVisualLineState {
  dharaniTitle: string;
  sourceBadge: string;
  theme: 'light' | 'dark';
  colorTheme: ChantingVideoFrameSnapshot['colorTheme'];
  activeLayers: readonly TheaterScriptLayerId[];
  verseNumber: number;
  totalVerses: number;
  segmentIdx: number;
  segmentCount: number;
  lineTarget: ChantingVideoFrameSnapshot['lineTarget'];
  prevLinesByLayer: ChantingVideoFrameSnapshot['prevLinesByLayer'];
  nextLinesByLayer: ChantingVideoFrameSnapshot['nextLinesByLayer'];
  mantraWheelCanvas?: HTMLCanvasElement | null;
  fingerprint: string;
}

interface ChantingVisualFrameEvent {
  timeMs: number;
  lineStateIdx: number;
  completedCount: number;
  activeSyllableFill: number;
  recognizedSnippet: string;
}

const IDLE_WAVEFORM_BARS = new Array<number>(20).fill(0.06);

function buildLineStateFingerprint(snap: ChantingVideoFrameSnapshot): string {
  const segKey = snap.lineTarget?.segmentKey ?? '';
  const layers = snap.activeLayers.join(',');
  return `${snap.dharaniTitle}|${snap.sourceBadge}|${snap.theme}|${snap.colorTheme}|${layers}|${snap.verseNumber}/${snap.totalVerses}|${snap.segmentIdx}/${snap.segmentCount}|${segKey}`;
}

/**
 * Records a lightweight, deduplicated, PCM-clock-locked history of visual chanting frames during
 * a live recording session so the compacted video can re-render any kept timestamp with 0ms drift.
 */
export class ChantingVisualTimelineRecorder {
  private lineStates: ChantingVisualLineState[] = [];
  private events: ChantingVisualFrameEvent[] = [];

  public reset(): void {
    this.lineStates = [];
    this.events = [];
  }

  public get eventCount(): number {
    return this.events.length;
  }

  public record(audioTimeMs: number, snapshot: ChantingVideoFrameSnapshot): void {
    const t = Math.max(0, Number.isFinite(audioTimeMs) ? audioTimeMs : 0);
    const fp = buildLineStateFingerprint(snapshot);

    let lineStateIdx = this.lineStates.length - 1;
    if (lineStateIdx < 0 || this.lineStates[lineStateIdx].fingerprint !== fp) {
      this.lineStates.push({
        dharaniTitle: snapshot.dharaniTitle,
        sourceBadge: snapshot.sourceBadge,
        theme: snapshot.theme,
        colorTheme: snapshot.colorTheme,
        activeLayers: snapshot.activeLayers.slice(),
        verseNumber: snapshot.verseNumber,
        totalVerses: snapshot.totalVerses,
        segmentIdx: snapshot.segmentIdx,
        segmentCount: snapshot.segmentCount,
        lineTarget: snapshot.lineTarget,
        prevLinesByLayer: { ...snapshot.prevLinesByLayer },
        nextLinesByLayer: { ...snapshot.nextLinesByLayer },
        mantraWheelCanvas: snapshot.mantraWheelCanvas ?? null,
        fingerprint: fp,
      });
      lineStateIdx = this.lineStates.length - 1;
    } else if (snapshot.mantraWheelCanvas && !this.lineStates[lineStateIdx].mantraWheelCanvas) {
      this.lineStates[lineStateIdx].mantraWheelCanvas = snapshot.mantraWheelCanvas;
    }

    const completedCount = snapshot.completedCount;
    const activeSyllableFill = snapshot.activeSyllableFill ?? 1;
    const recognizedSnippet = snapshot.recognizedSnippet || '';

    const prev = this.events[this.events.length - 1];
    if (
      prev &&
      prev.lineStateIdx === lineStateIdx &&
      prev.completedCount === completedCount &&
      prev.recognizedSnippet === recognizedSnippet &&
      Math.abs(prev.activeSyllableFill - activeSyllableFill) < 0.025
    ) {
      return;
    }

    const monotonicTime = prev ? Math.max(prev.timeMs, t) : t;
    this.events.push({
      timeMs: monotonicTime,
      lineStateIdx,
      completedCount,
      activeSyllableFill,
      recognizedSnippet,
    });
  }

  /**
   * Reconstructs the exact `ChantingVideoFrameSnapshot` at `srcTimeMs`, decorated with the
   * compacted output timer (`outTimeMs`) and real audio-synced waveform bars from `compactedPcm`.
   */
  public resolveSnapshotAt(
    srcTimeMs: number,
    outTimeMs: number,
    compactedPcm: Float32Array,
    sampleRate: number,
    inBridge: boolean
  ): ChantingVideoFrameSnapshot | null {
    if (this.events.length === 0 || this.lineStates.length === 0) return null;

    // Binary search for the latest event with `ev.timeMs <= srcTimeMs`
    let lo = 0;
    let hi = this.events.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.events[mid].timeMs <= srcTimeMs) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    const ev = this.events[best];
    const ls = this.lineStates[ev.lineStateIdx];
    const waveformBars = inBridge
      ? IDLE_WAVEFORM_BARS
      : computeWaveformBarsFromPcm(compactedPcm, sampleRate, outTimeMs, 20);
    const meterLevel = inBridge ? 0.06 : waveformBars[waveformBars.length - 1] ?? 0.06;

    return {
      dharaniTitle: ls.dharaniTitle,
      sourceBadge: ls.sourceBadge,
      theme: ls.theme,
      colorTheme: ls.colorTheme,
      activeLayers: ls.activeLayers,
      verseNumber: ls.verseNumber,
      totalVerses: ls.totalVerses,
      segmentIdx: ls.segmentIdx,
      segmentCount: ls.segmentCount,
      lineTarget: ls.lineTarget,
      completedCount: ev.completedCount,
      activeSyllableFill: ev.activeSyllableFill,
      prevLinesByLayer: ls.prevLinesByLayer,
      nextLinesByLayer: ls.nextLinesByLayer,
      recognizedSnippet: inBridge ? '' : ev.recognizedSnippet,
      meterLevel,
      waveformBars,
      elapsedSec: Math.max(0, outTimeMs / 1000),
      mantraWheelCanvas: ls.mantraWheelCanvas ?? null,
    };
  }
}

export interface CompactedVideoEncodeOptions {
  timeline: ChantingVisualTimelineRecorder;
  plan: ChantingCompactionPlan;
  compactedPcm: Float32Array;
  sampleRate: number;
  aspect: ChantingVideoAspect;
  dharaniTitle: string;
  fps?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number, stageLabel: string) => void;
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Clean linear resampler to guarantee standard 48 kHz input for WebCodecs AAC & Opus encoders.
 */
export function resampleMonoFloat32Pcm(
  pcm: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  const srcSr = Math.max(8000, Math.round(fromRate || 48000));
  const dstSr = Math.max(8000, Math.round(toRate || 48000));
  if (srcSr === dstSr || pcm.length === 0) return pcm;

  const outLen = Math.max(1, Math.round((pcm.length * dstSr) / srcSr));
  const out = new Float32Array(outLen);
  const ratio = srcSr / dstSr;

  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = pcm[idx] ?? 0;
    const b = pcm[Math.min(pcm.length - 1, idx + 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

interface ResolvedWebCodecsPair {
  container: 'mp4' | 'webm';
  extension: 'mp4' | 'webm';
  mimeType: string;
  videoConfig: VideoEncoderConfig;
  audioConfig: AudioEncoderConfig;
  mp4VideoCodec?: 'avc' | 'vp9';
  mp4AudioCodec?: 'aac' | 'opus';
  webmVideoCodec?: 'V_VP9' | 'V_VP8';
  webmAudioCodec?: 'A_OPUS';
}

async function probeSupportedWebCodecsPair(
  width: number,
  height: number,
  fps: number,
  aspect: ChantingVideoAspect
): Promise<ResolvedWebCodecsPair | null> {
  if (
    typeof VideoEncoder === 'undefined' ||
    typeof AudioEncoder === 'undefined' ||
    typeof VideoFrame === 'undefined' ||
    typeof AudioData === 'undefined' ||
    typeof VideoEncoder.isConfigSupported !== 'function' ||
    typeof AudioEncoder.isConfigSupported !== 'function'
  ) {
    return null;
  }

  const videoBitrate = aspect === '16:9' ? 2_400_000 : 2_000_000;
  const targetSampleRate = 48000;

  const findVideo = async (
    codecs: readonly string[],
    isAvc: boolean
  ): Promise<VideoEncoderConfig | null> => {
    for (const codec of codecs) {
      const cfg: VideoEncoderConfig = {
        codec,
        width,
        height,
        bitrate: videoBitrate,
        framerate: fps,
        latencyMode: 'realtime',
        ...(isAvc ? { avc: { format: 'avc' as const } } : {}),
      };
      try {
        const res = await VideoEncoder.isConfigSupported(cfg);
        if (res.supported) return res.config ?? cfg;
      } catch {
        // try next codec candidate
      }
    }
    return null;
  };

  const findAudio = async (codec: string): Promise<AudioEncoderConfig | null> => {
    for (const numberOfChannels of [1, 2]) {
      const cfg: AudioEncoderConfig = {
        codec,
        sampleRate: targetSampleRate,
        numberOfChannels,
        bitrate: 128_000,
      };
      try {
        const res = await AudioEncoder.isConfigSupported(cfg);
        if (res.supported) return res.config ?? cfg;
      } catch {
        // try next channel count
      }
    }
    return null;
  };

  // Priority 1: Universal Fast-Start MP4 (H.264 AVC + AAC-LC) — plays natively on iOS, Safari, WeChat, Chrome, Windows, macOS
  // Prefer Baseline profiles first so no hardware encoder emits out-of-order B-frames into mp4-muxer
  const avcCfg = await findVideo(
    ['avc1.420028', 'avc1.42001f', 'avc1.42E01E', 'avc1.4d0028', 'avc1.640028'],
    true
  );
  const aacCfg = avcCfg ? await findAudio('mp4a.40.2') : null;
  if (avcCfg && aacCfg) {
    return {
      container: 'mp4',
      extension: 'mp4',
      mimeType: 'video/mp4',
      videoConfig: avcCfg,
      audioConfig: aacCfg,
      mp4VideoCodec: 'avc',
      mp4AudioCodec: 'aac',
    };
  }

  // Priority 2: Open-codec WebM (VP9 or VP8 + Opus) — works cleanly on Linux Chromium, Firefox 130+, Android
  const opusCfg = await findAudio('opus');
  if (opusCfg) {
    const vp9Cfg = await findVideo(['vp09.00.31.08', 'vp09.00.10.08'], false);
    if (vp9Cfg) {
      return {
        container: 'webm',
        extension: 'webm',
        mimeType: 'video/webm',
        videoConfig: vp9Cfg,
        audioConfig: opusCfg,
        webmVideoCodec: 'V_VP9',
        webmAudioCodec: 'A_OPUS',
      };
    }
    const vp8Cfg = await findVideo(['vp8'], false);
    if (vp8Cfg) {
      return {
        container: 'webm',
        extension: 'webm',
        mimeType: 'video/webm',
        videoConfig: vp8Cfg,
        audioConfig: opusCfg,
        webmVideoCodec: 'V_VP8',
        webmAudioCodec: 'A_OPUS',
      };
    }
    // Priority 3: MP4 with AVC + Opus (supported by mp4-muxer & Chromium)
    if (avcCfg) {
      return {
        container: 'mp4',
        extension: 'mp4',
        mimeType: 'video/mp4',
        videoConfig: avcCfg,
        audioConfig: opusCfg,
        mp4VideoCodec: 'avc',
        mp4AudioCodec: 'opus',
      };
    }
  }

  return null;
}

async function waitForQueueRoom(
  getQueueSize: () => number,
  maxQueue: number,
  getError: () => Error | null
): Promise<void> {
  let spins = 0;
  while (getQueueSize() > maxQueue && !getError() && spins < 200) {
    await new Promise((r) => setTimeout(r, 8));
    spins++;
  }
}

/**
 * Tier 1 Fast Offline Encoder: renders & encodes the compacted karaoke video via hardware-accelerated
 * WebCodecs (`VideoEncoder` + `AudioEncoder`) and muxes into a seekable Fast-Start MP4 or WebM.
 */
async function encodeWithWebCodecs(
  opts: CompactedVideoEncodeOptions,
  width: number,
  height: number,
  fps: number
): Promise<RecordedChantingVideo | null> {
  if (typeof document === 'undefined') return null;

  const pair = await probeSupportedWebCodecsPair(width, height, fps, opts.aspect);
  if (!pair) return null;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const targetSr = pair.audioConfig.sampleRate || 48000;
  const audioChannels = pair.audioConfig.numberOfChannels || 1;
  const pcmForEncode = resampleMonoFloat32Pcm(opts.compactedPcm, opts.sampleRate, targetSr);
  const durationMs = Math.max(200, opts.plan.compactedDurationMs);
  const totalFrames = Math.max(1, Math.ceil((durationMs / 1000) * fps));

  let addVideoChunk: (chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata) => void;
  let addAudioChunk: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => void;
  let finalizeBuffer: () => ArrayBuffer;

  if (pair.container === 'mp4') {
    const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: {
        codec: pair.mp4VideoCodec ?? 'avc',
        width,
        height,
        frameRate: fps,
      },
      audio: {
        codec: pair.mp4AudioCodec ?? 'aac',
        numberOfChannels: audioChannels,
        sampleRate: targetSr,
      },
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset',
    });
    addVideoChunk = (chunk, meta) => muxer.addVideoChunk(chunk, meta);
    addAudioChunk = (chunk, meta) => muxer.addAudioChunk(chunk, meta);
    finalizeBuffer = () => {
      muxer.finalize();
      return target.buffer;
    };
  } else {
    const { Muxer, ArrayBufferTarget } = await import('webm-muxer');
    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: {
        codec: pair.webmVideoCodec ?? 'V_VP8',
        width,
        height,
        frameRate: fps,
      },
      audio: {
        codec: pair.webmAudioCodec ?? 'A_OPUS',
        numberOfChannels: audioChannels,
        sampleRate: targetSr,
      },
      firstTimestampBehavior: 'offset',
    });
    addVideoChunk = (chunk, meta) => muxer.addVideoChunk(chunk, meta);
    addAudioChunk = (chunk, meta) => muxer.addAudioChunk(chunk, meta);
    finalizeBuffer = () => {
      muxer.finalize();
      return target.buffer;
    };
  }

  let encoderError: Error | null = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        addVideoChunk(chunk, meta);
      } catch (err) {
        encoderError = err instanceof Error ? err : new Error(String(err));
      }
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => {
      try {
        addAudioChunk(chunk, meta);
      } catch (err) {
        encoderError = err instanceof Error ? err : new Error(String(err));
      }
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  try {
    videoEncoder.configure(pair.videoConfig);
    audioEncoder.configure(pair.audioConfig);

    opts.onProgress?.(8, '正在智能编码纯净念诵音轨…');

    // 1. Encode compacted voice PCM track cleanly in native frame-sized chunks
    const audioChunkFrames = pair.audioConfig.codec === 'opus' ? 960 : 1024;
    for (let offset = 0; offset < pcmForEncode.length; offset += audioChunkFrames) {
      if (opts.signal?.aborted) return null;
      if (encoderError) throw encoderError;
      const count = Math.min(audioChunkFrames, pcmForEncode.length - offset);
      const planar = new Float32Array(count * audioChannels);
      const slice = pcmForEncode.subarray(offset, offset + count);
      for (let ch = 0; ch < audioChannels; ch++) {
        planar.set(slice, ch * count);
      }
      const timestampUs = Math.round((offset / targetSr) * 1_000_000);
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: targetSr,
        numberOfFrames: count,
        numberOfChannels: audioChannels,
        timestamp: timestampUs,
        data: planar,
      });
      audioEncoder.encode(audioData);
      audioData.close();

      if (audioEncoder.encodeQueueSize > 16) {
        await waitForQueueRoom(() => audioEncoder.encodeQueueSize, 8, () => encoderError);
      }
      if ((offset / audioChunkFrames) % 60 === 0) {
        const audioRatio = offset / Math.max(1, pcmForEncode.length);
        opts.onProgress?.(8 + Math.round(audioRatio * 14), '正在智能编码纯净念诵音轨…');
        await yieldTick();
      }
    }

    // 2. Render & encode compacted HD karaoke video frames
    const frameDurationUs = Math.round(1_000_000 / fps);
    const keyframeInterval = fps * 2;

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (opts.signal?.aborted) return null;
      if (encoderError) throw encoderError;
      const outTimeMs = (frameIdx / fps) * 1000;
      const mapped = mapCompactedTimeToSourceTime(opts.plan, outTimeMs);
      const snap = opts.timeline.resolveSnapshotAt(
        mapped.srcTimeMs,
        outTimeMs,
        opts.compactedPcm,
        opts.sampleRate,
        mapped.inBridge
      );
      if (snap) {
        renderChantingVideoFrame(ctx, width, height, snap, opts.aspect);
      }

      const timestampUs = Math.round((frameIdx * 1_000_000) / fps);
      const vf = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });
      videoEncoder.encode(vf, {
        keyFrame: frameIdx === 0 || frameIdx % keyframeInterval === 0,
      });
      vf.close();

      if (videoEncoder.encodeQueueSize > 6) {
        await waitForQueueRoom(() => videoEncoder.encodeQueueSize, 3, () => encoderError);
      }
      if (frameIdx % 8 === 0 || frameIdx === totalFrames - 1) {
        const pct = 22 + Math.round(((frameIdx + 1) / totalFrames) * 72);
        opts.onProgress?.(Math.min(95, pct), '正在智能精剪念诵视频…');
        await yieldTick();
      }
    }

    if (opts.signal?.aborted) return null;
    opts.onProgress?.(96, '正在封装高清念诵视频…');
    await Promise.all([videoEncoder.flush(), audioEncoder.flush()]);
    if (opts.signal?.aborted) return null;
    if (encoderError) throw encoderError;

    const buffer = finalizeBuffer();
    if (!buffer || buffer.byteLength < 512) {
      return null;
    }

    const blob = new Blob([buffer], { type: pair.mimeType });
    const url =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(blob)
        : '';

    opts.onProgress?.(100, '精剪完成');
    return {
      blob,
      url,
      mimeType: pair.mimeType,
      extension: pair.extension,
      fileName: buildChantingExportFileName(opts.dharaniTitle, pair.extension),
      durationSec: durationMs / 1000,
      width,
      height,
      sizeBytes: blob.size,
    };
  } catch {
    return null;
  } finally {
    try {
      if (videoEncoder.state !== 'closed') videoEncoder.close();
    } catch {
      // ignore
    }
    try {
      if (audioEncoder.state !== 'closed') audioEncoder.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Tier 2 Fallback Encoder: plays the compacted PCM silently through Web Audio into a
 * `MediaStreamDestination` muxed with a synced offscreen `<canvas>` stream via `MediaRecorder`.
 * Only used on older browsers lacking WebCodecs (`VideoEncoder`/`AudioEncoder`).
 */
async function encodeWithMediaRecorderFallback(
  opts: CompactedVideoEncodeOptions,
  width: number,
  height: number,
  fps: number
): Promise<RecordedChantingVideo | null> {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  const mimeInfo = pickSupportedVideoRecorderMimeType();
  if (!mimeInfo) return null;

  const AudioCtxCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtxCtor) return null;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof canvas.captureStream !== 'function') return null;

  let audioCtx: AudioContext | null = null;
  let timerId: number | null = null;

  try {
    audioCtx = new AudioCtxCtor({ sampleRate: opts.sampleRate || 48000 });
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    const sr = opts.sampleRate || audioCtx.sampleRate || 48000;
    const audioBuf = audioCtx.createBuffer(1, Math.max(1, opts.compactedPcm.length), sr);
    audioBuf.copyToChannel(new Float32Array(opts.compactedPcm), 0);

    const srcNode = audioCtx.createBufferSource();
    srcNode.buffer = audioBuf;
    const dest = audioCtx.createMediaStreamDestination();
    srcNode.connect(dest);

    const firstMapped = mapCompactedTimeToSourceTime(opts.plan, 0);
    const firstSnap = opts.timeline.resolveSnapshotAt(
      firstMapped.srcTimeMs,
      0,
      opts.compactedPcm,
      sr,
      firstMapped.inBridge
    );
    if (firstSnap) {
      renderChantingVideoFrame(ctx, width, height, firstSnap, opts.aspect);
    }

    const videoStream = canvas.captureStream(fps);
    const combined = new MediaStream([
      ...videoStream.getVideoTracks(),
      ...dest.stream.getAudioTracks(),
    ]);
    const recorder = new MediaRecorder(combined, {
      mimeType: mimeInfo.mimeType,
      videoBitsPerSecond: opts.aspect === '16:9' ? 2_400_000 : 2_000_000,
      audioBitsPerSecond: 128_000,
    });

    const chunks: Blob[] = [];
    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const durationMs = Math.max(200, opts.plan.compactedDurationMs);

    await new Promise<void>((resolve) => {
      let finished = false;
      const finishAll = () => {
        if (finished) return;
        finished = true;
        opts.signal?.removeEventListener('abort', finishAll);
        if (timerId !== null) {
          window.clearInterval(timerId);
          timerId = null;
        }
        try {
          srcNode.stop();
        } catch {
          // already ended
        }
        if (recorder.state !== 'inactive') {
          recorder.addEventListener('stop', () => resolve(), { once: true });
          try {
            recorder.stop();
          } catch {
            resolve();
          }
          window.setTimeout(resolve, 1200);
        } else {
          resolve();
        }
      };

      if (opts.signal?.aborted) {
        finishAll();
        return;
      }
      opts.signal?.addEventListener('abort', finishAll, { once: true });

      const startAudioTime = audioCtx!.currentTime;
      recorder.start(400);
      srcNode.onended = finishAll;
      srcNode.start(startAudioTime);

      timerId = window.setInterval(() => {
        if (!audioCtx || finished) return;
        if (opts.signal?.aborted) {
          finishAll();
          return;
        }
        const elapsedMs = Math.max(0, (audioCtx.currentTime - startAudioTime) * 1000);
        const clampedMs = Math.min(durationMs, elapsedMs);
        const mapped = mapCompactedTimeToSourceTime(opts.plan, clampedMs);
        const snap = opts.timeline.resolveSnapshotAt(
          mapped.srcTimeMs,
          clampedMs,
          opts.compactedPcm,
          sr,
          mapped.inBridge
        );
        if (snap) {
          renderChantingVideoFrame(ctx, width, height, snap, opts.aspect);
        }
        opts.onProgress?.(
          Math.min(98, Math.max(5, Math.round((clampedMs / durationMs) * 96))),
          '正在智能精剪念诵视频…'
        );
        if (elapsedMs >= durationMs + 120) {
          finishAll();
        }
      }, Math.round(1000 / fps));

      window.setTimeout(finishAll, durationMs + 3000);
    });

    for (const t of videoStream.getTracks()) {
      try {
        t.stop();
      } catch {
        // ignore
      }
    }

    if (opts.signal?.aborted || chunks.length === 0) return null;
    const blob = new Blob(chunks, { type: mimeInfo.mimeType });
    if (blob.size < 256) return null;

    const url =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(blob)
        : '';

    opts.onProgress?.(100, '精剪完成');
    return {
      blob,
      url,
      mimeType: mimeInfo.mimeType,
      extension: mimeInfo.extension,
      fileName: buildChantingExportFileName(opts.dharaniTitle, mimeInfo.extension),
      durationSec: durationMs / 1000,
      width,
      height,
      sizeBytes: blob.size,
    };
  } catch {
    return null;
  } finally {
    if (timerId !== null) window.clearInterval(timerId);
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
    }
  }
}

/**
 * Encodes the smart-trimmed chanting recording into a crisp, AV-synchronized video containing
 * ONLY the user's recitation segments. Prefers fast offline WebCodecs (MP4/WebM) and falls back
 * transparently to silent WebAudio + MediaRecorder on browsers without WebCodecs.
 */
export async function encodeCompactedChantingVideo(
  opts: CompactedVideoEncodeOptions
): Promise<RecordedChantingVideo | null> {
  if (opts.signal?.aborted || opts.timeline.eventCount === 0 || opts.compactedPcm.length === 0) {
    return null;
  }
  const width = opts.aspect === '16:9' ? 1280 : 720;
  const height = opts.aspect === '16:9' ? 720 : 1280;
  const fps = opts.fps ?? 24;

  // Tier 1: Ultra-fast hardware-accelerated WebCodecs (MP4 H.264+AAC or WebM VP9/VP8+Opus)
  const fastResult = await encodeWithWebCodecs(opts, width, height, fps);
  if (fastResult || opts.signal?.aborted) return fastResult;

  // Tier 2: Silent WebAudio + Canvas MediaRecorder fallback
  return encodeWithMediaRecorderFallback(opts, width, height, fps);
}
