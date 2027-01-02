/**
 * src/services/audio/sanskritAudioEngine.ts
 *
 * Studio-Grade Multi-Engine Sanskrit Chanting & Pronunciation Synthesizer
 * Solves web playback lag and provides WAV audio file export/delivery:
 *
 * 1. 'studio-vocal-chant' (Default):
 *    - Pre-renders each verse into a continuous 48000 Hz PCM AudioBuffer with:
 *      * Rosenberg glottal vocal source + 3-formant (F1, F2, F3) smooth vowel tract trajectories
 *      * Consonant articulation synthesis (sibilant fricatives ś/ṣ/s, aspiration h/ḥ/bh/dh, nasal murmur ṃ/m/n)
 *      * Temple singing bowl chime & Tanpura (Sa-Pa 204.15Hz) harmonic accompaniment
 *      * Compatible with `/api/tts`, `/api/syllable/`, `/api/health` and `/audio/siddham_sprite_manifest.json` + `/audio/siddham_sprite_48k.ogg`
 *    - Hardware-clock (AudioContext.currentTime + requestAnimationFrame) 60fps synchronization:
 *      ZERO setTimeout jitter, ZERO lag, comfortable human follow-along tempo (Laghu=380ms, Guru=680ms).
 *
 * 2. 'mandarin-phonetic-guide':
 *    - Uses zh-CN Web Speech API to read the aligned "现代梵音拼读参考" clearly at a teaching pace
 *      while highlighting each Sanskrit syllable in sync.
 *
 * 3. 'indic-devanagari-tts':
 *    - Uses sa-IN / hi-IN Web Speech API for native Indic Devanāgarī reading with boundary tracking.
 *
 * 4. One-Click WAV File Generator (`renderVersesToWavBlob`):
 *    - Synthesizes any verse or the entire Dhāraṇī into a downloadable 48000 Hz 16-bit `.wav` file
 *      so users can play it in a native `<audio>` tag or send/save the audio file to their phone.
 */

import {
  analyzeProsodyLight,
  analyzeSanskritProsody,
  type SyllableAnalysis,
} from '../../core/sanskrit/prosody';
import { iastToDevanagari } from '../../core/sanskrit/transliterator';
import { edgeFetch } from '../../core/network/edgeOriginRouter';
import {
  enrichSyllablesWithPhonetics,
  mapSyllableToChinesePhonetics,
} from '../../core/sanskrit/phoneticMapperCore';
import type { DharaniVerse } from '../../types/kosaTypes';
import { buildTibetanLiturgicalTtsIast, buildTibetanVerseEnrichment } from '../../core/tibetan/tibetanPhonology';
import { isTibetanDominantText } from '../../core/tibetan/tibetanTextCleaner';
import {
  HF_TTS_API_BASE_URL,
  cancelLowPriorityBrowserOnnxTasks,
  getBrowserOnnxExportPoolCapacity,
  getBrowserOnnxPoolCapacity,
  getBrowserOnnxProgress,
  getBrowserOnnxStatus,
  getObservedBrowserOnnxRtf,
  getReadyBrowserOnnxWorkerCount,
  isBrowserOnnxReady,
  releaseBurstOnnxExportWorkers,
  sendHfKeepAliveBeacon,
  subscribeBrowserOnnxProgress,
  subscribeBrowserOnnxStatus,
  synthesizePcmWithBrowserOnnxVits,
  synthesizeWithBrowserOnnxVits,
  warmOnnxWorkersForExport,
  warmSecondaryOnnxWorkers,
  warmupBrowserOnnxVits,
  type AcousticChunkSpan,
  type BrowserOnnxLoadPhase,
  type BrowserOnnxLoadProgress,
  type BrowserOnnxStatus,
} from './browserOnnxTtsEngine';
import type {
  AudioExportFormat,
  AudioExportProgress,
  ExportedDharaniAudio,
  StreamingMp3EncoderSession,
} from './audioExportEncoder';
import {
  renderNeuralResonanceStereoPcm,
  type NeuralResonanceVariant,
} from './neuralResonanceDsp';
import {
  ARTICULATION_PRESETS,
  DEFAULT_SANSKRIT_ARTICULATION,
  buildCoachingArticulationForIssues,
  type ProgrammaticArticulationPresetId,
  type ProgrammaticProsodyStyle,
  type SanskritArticulationConfig,
} from '../../core/sanskrit/sanskritPhoneticBlueprint';
import {
  cancelQueuedProgrammaticPrefetches,
  synthesizeProgrammaticSanskritAsync,
  warmupProgrammaticSanskritWorker,
} from './programmaticSanskritClient';
import type { PronunciationIssue } from '../../core/chanting/phonetic/pronunciationScorer';

type AudioExportEncoderModule = typeof import('./audioExportEncoder');
let audioExportEncoderModPromise: Promise<AudioExportEncoderModule> | null = null;
function loadAudioExportEncoder(): Promise<AudioExportEncoderModule> {
  if (!audioExportEncoderModPromise) {
    audioExportEncoderModPromise = import('./audioExportEncoder');
  }
  return audioExportEncoderModPromise;
}

export type {
  AudioExportFormat,
  AudioExportProgress,
  BrowserOnnxLoadPhase,
  BrowserOnnxLoadProgress,
  BrowserOnnxStatus,
  ExportedDharaniAudio,
  NeuralResonanceVariant,
  ProgrammaticArticulationPresetId,
  ProgrammaticProsodyStyle,
  SanskritArticulationConfig,
};

export type ActivePlaybackSource =
  | 'api'
  | 'local-onnx'
  | 'cache'
  | 'programmatic'
  | 'synth'
  | 'speech'
  | null;

export type AudioEngineMode =
  | 'programmatic-sanskrit-48k'
  | 'programmatic-sanskrit-vedic'
  | 'programmatic-sanskrit-hall'
  | 'neural-vits-48k'
  | 'neural-resonance-hall'
  | 'neural-vedic-chant'
  | 'studio-vocal-chant'
  | 'mandarin-phonetic-guide'
  | 'indic-devanagari-tts';

export function isProgrammaticEngineMode(mode: AudioEngineMode): boolean {
  return (
    mode === 'programmatic-sanskrit-48k' ||
    mode === 'programmatic-sanskrit-vedic' ||
    mode === 'programmatic-sanskrit-hall'
  );
}

export function getProgrammaticProsodyStyle(mode: AudioEngineMode): ProgrammaticProsodyStyle | null {
  if (mode === 'programmatic-sanskrit-48k') return 'natural';
  if (mode === 'programmatic-sanskrit-vedic') return 'vedic-chant';
  if (mode === 'programmatic-sanskrit-hall') return 'hall';
  return null;
}

export function isNeuralEngineMode(mode: AudioEngineMode): boolean {
  return (
    mode === 'neural-vits-48k' ||
    mode === 'neural-resonance-hall' ||
    mode === 'neural-vedic-chant'
  );
}

export function getNeuralResonanceVariant(mode: AudioEngineMode): NeuralResonanceVariant | null {
  if (mode === 'neural-resonance-hall') return 'hall';
  if (mode === 'neural-vedic-chant') return 'vedic-chant';
  return null;
}

const TIBETAN_TTS_CACHE = new WeakMap<DharaniVerse, string>();

/**
 * Returns the speakable IAST phonetic sequence for a verse:
 * - When `preferTibetan` is true (e.g. `藏文` is the #1 active layer on hybrid `D1516` or pure Tibetan),
 *   returns `verse.tibetanTtsIast` or lazily computes it from `verse.diplomaticOriginal`.
 * - Otherwise returns authentic Sanskrit `verse.iast`, falling back to `verse.tibetanTtsIast` for pure Tibetan.
 */
export function getVerseSpeakableIast(
  verse: DharaniVerse | null | undefined,
  preferTibetan = false
): string {
  if (!verse) return '';
  if (preferTibetan) {
    const dip = (verse.diplomaticOriginal || '').trim();
    if (dip && isTibetanDominantText(dip)) {
      const cached = TIBETAN_TTS_CACHE.get(verse);
      if (cached !== undefined) return cached;
      const computed = buildTibetanLiturgicalTtsIast(dip).trim();
      if (computed) {
        TIBETAN_TTS_CACHE.set(verse, computed);
        return computed;
      }
      const fallbackEnr = buildTibetanVerseEnrichment(dip).tibetanTtsIast.trim();
      TIBETAN_TTS_CACHE.set(verse, fallbackEnr);
      return fallbackEnr;
    }
    const explicit = (verse.tibetanTtsIast || '').trim();
    if (explicit) return explicit;
  }
  return (verse.iast || '').trim() || (verse.tibetanTtsIast || '').trim();
}

export type SanskritVoiceGender = 'male' | 'female';

export interface PlaybackSyllableTiming {
  syl: SyllableAnalysis;
  classicalZh: string;
  modernZh: string;
  startSec: number;
  endSec: number;
}

export interface PlaybackProgressSnapshot {
  verseProgress: number;
  syllableProgress: number;
  currentVerseIndex: number;
  currentEntryId: string | null;
}

export interface PlaybackState {
  isPlaying: boolean;
  isLoadingAudio?: boolean;
  autoplayBlocked?: boolean;
  completedNaturally?: boolean;
  lastCompletedEntryId?: string | null;
  error?: string | null;
  currentEntryId?: string | null;
  currentVerseIndex: number | null;
  currentSyllableIndex: number | null;
  currentSyllableInfo: SyllableAnalysis | null;
  currentSyllableClassicalZh: string;
  currentSyllableModernZh: string;
  syllableProgress: number; // 0 to 1
  verseProgress: number;    // 0 to 1
  rate: number;
  loopVerse: boolean;
  autoScroll: boolean;
  mode: AudioEngineMode;
  voice: SanskritVoiceGender;
  omDroneActive: boolean;
  backendOnline: boolean;
  spriteCount: number;
  activeModel?: string;
  onnxStatus?: BrowserOnnxStatus;
  onnxProgress?: BrowserOnnxLoadProgress;
  activePlaybackSource?: ActivePlaybackSource;
  articulationPreset?: ProgrammaticArticulationPresetId;
  articulation?: SanskritArticulationConfig;
}

type StateListener = (state: PlaybackState) => void;
type MetaListener = () => void;
type ProgressListener = (progress: PlaybackProgressSnapshot) => void;

const SAMPLE_RATE = 48000;
const SA_FUNDAMENTAL_HZ = 136 + 0.1;
const PERSISTENT_TTS_CACHE_BUCKET = 'sarva-dharani-tts-audio-v1';
const PERSISTENT_TTS_CACHE_MAX_ENTRIES = 160;
const PERSISTENT_TTS_URL_PREFIX = 'https://sarva-tts-cache.local/v1/';

let persistentTtsEncoder: TextEncoder | null = null;
let persistentTtsDecoder: TextDecoder | null = null;

function buildPersistentTtsCacheUrl(cacheKey: string): string {
  // Dual 32-bit FNV-1a hash + length suffix (verified by exact cacheKey match inside payload)
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < cacheKey.length; i++) {
    const c = cacheKey.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 3);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${PERSISTENT_TTS_URL_PREFIX}${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}_${cacheKey.length}`;
}

function packNeuralVerseBinary(
  cacheKey: string,
  pcm48k: Float32Array,
  timings: PlaybackSyllableTiming[],
  totalDurationSec: number,
  model: string
): Uint8Array | null {
  if (typeof TextEncoder === 'undefined' || pcm48k.length === 0) return null;
  if (!persistentTtsEncoder) persistentTtsEncoder = new TextEncoder();

  const spans: Array<[number, number]> = new Array(timings.length);
  for (let i = 0; i < timings.length; i++) {
    spans[i] = [timings[i].startSec, timings[i].endSec];
  }
  const metaBytes = persistentTtsEncoder.encode(
    JSON.stringify({
      k: cacheKey,
      sr: SAMPLE_RATE,
      d: totalDurationSec,
      m: model,
      s: spans,
    })
  );
  const metaLen = metaBytes.byteLength;
  const pcmByteOffset = (4 + metaLen + 1) & ~1; // 2-byte align for Int16Array
  const totalBytes = pcmByteOffset + pcm48k.length * 2;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, metaLen, true);
  out.set(metaBytes, 4);

  const int16 = new Int16Array(out.buffer, pcmByteOffset, pcm48k.length);
  for (let i = 0; i < pcm48k.length; i++) {
    const v = pcm48k[i];
    const clamped = v >= 1 ? 1 : v <= -1 ? -1 : v;
    int16[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

function unpackNeuralVerseBinary(
  cacheKey: string,
  buf: ArrayBuffer
): {
  pcm48k: Float32Array;
  spans: Array<[number, number]>;
  totalDurationSec: number;
  model: string;
} | null {
  if (typeof TextDecoder === 'undefined' || buf.byteLength < 12) return null;
  if (!persistentTtsDecoder) persistentTtsDecoder = new TextDecoder();

  const view = new DataView(buf);
  const metaLen = view.getUint32(0, true);
  if (metaLen === 0 || 4 + metaLen >= buf.byteLength) return null;
  const pcmByteOffset = (4 + metaLen + 1) & ~1;
  if (pcmByteOffset >= buf.byteLength) return null;

  try {
    const metaJson = persistentTtsDecoder.decode(new Uint8Array(buf, 4, metaLen));
    const meta = JSON.parse(metaJson) as {
      k?: string;
      sr?: number;
      d?: number;
      m?: string;
      s?: Array<[number, number]>;
    };
    if (meta.k !== cacheKey || meta.sr !== SAMPLE_RATE || !Array.isArray(meta.s)) {
      return null;
    }
    const sampleCount = Math.floor((buf.byteLength - pcmByteOffset) / 2);
    if (sampleCount < 480) return null;
    const int16 = new Int16Array(buf, pcmByteOffset, sampleCount);
    const pcm48k = new Float32Array(sampleCount);
    const inv = 1 / 32768;
    for (let i = 0; i < sampleCount; i++) {
      pcm48k[i] = int16[i] * inv;
    }
    return {
      pcm48k,
      spans: meta.s,
      totalDurationSec:
        typeof meta.d === 'number' && meta.d > 0 ? meta.d : sampleCount / SAMPLE_RATE,
      model: typeof meta.m === 'string' && meta.m ? meta.m : 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
    };
  } catch {
    return null;
  }
}

const TTS_API_BASE_URL = (
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_TTS_API_BASE_URL) ||
  ''
).replace(/\/+$/, '');

export const AUDIO_API_ENDPOINTS = {
  tts: `${TTS_API_BASE_URL}/api/tts`,
  syllable: `${TTS_API_BASE_URL}/api/syllable/`,
  health: `${TTS_API_BASE_URL}/api/health`,
  spriteManifest: `${TTS_API_BASE_URL}/audio/siddham_sprite_manifest.json`,
  spriteOgg: `${TTS_API_BASE_URL}/audio/siddham_sprite_48k.ogg`,
} as const;

export const HF_AUDIO_API_ENDPOINTS = {
  tts: `${HF_TTS_API_BASE_URL}/api/tts`,
  syllable: `${HF_TTS_API_BASE_URL}/api/syllable/`,
  health: `${HF_TTS_API_BASE_URL}/api/health`,
} as const;

/**
 * Trims leading and trailing near-silent padding from a 48kHz PCM waveform while preserving
 * a protective 14ms pre-onset margin (with 10ms raised-cosine attack) and 26ms post-offset decay
 * (with 18ms raised-cosine release), shifting and safeguarding all syllable timing windows.
 */
export function trimSilenceAndShiftTimings(
  pcm: Float32Array,
  sampleRate: number,
  timings: PlaybackSyllableTiming[]
): {
  pcm: Float32Array;
  timings: PlaybackSyllableTiming[];
  durationSec: number;
} {
  const n = pcm.length;
  const minSamples = Math.round(0.06 * sampleRate);
  if (n <= minSamples) {
    return {
      pcm,
      timings,
      durationSec: n / sampleRate,
    };
  }

  const threshold = 0.008; // ~ -42 dBFS: preserves soft fricatives, aspirates & visargas while cutting dead air
  const preMargin = Math.round(0.006 * sampleRate); // 6ms natural onset cushion
  const postMargin = Math.round(0.014 * sampleRate); // 14ms smooth coda tail

  let firstActive = 0;
  while (firstActive < n && Math.abs(pcm[firstActive]) < threshold) {
    firstActive++;
  }

  if (firstActive >= n) {
    return {
      pcm,
      timings,
      durationSec: n / sampleRate,
    };
  }

  let lastActive = n - 1;
  while (lastActive > firstActive && Math.abs(pcm[lastActive]) < threshold) {
    lastActive--;
  }

  const cutStart = Math.max(0, firstActive - preMargin);
  const cutEnd = Math.min(n, Math.max(cutStart + minSamples, lastActive + 1 + postMargin));

  if (cutStart === 0 && cutEnd === n) {
    return {
      pcm,
      timings,
      durationSec: n / sampleRate,
    };
  }

  const outLen = cutEnd - cutStart;
  const trimmed = new Float32Array(outLen);
  trimmed.set(pcm.subarray(cutStart, cutEnd), 0);

  const fadeInLen = Math.min(Math.round(0.005 * sampleRate), Math.floor(outLen / 5));
  for (let i = 0; i < fadeInLen; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, fadeInLen - 1)));
    trimmed[i] *= w;
  }

  const fadeOutLen = Math.min(Math.round(0.012 * sampleRate), Math.floor(outLen / 4));
  const fadeOutStart = outLen - fadeOutLen;
  for (let i = 0; i < fadeOutLen; i++) {
    const w = 0.5 * (1 + Math.cos((Math.PI * i) / Math.max(1, fadeOutLen - 1)));
    trimmed[fadeOutStart + i] *= w;
  }

  const trimmedLeadSec = cutStart / sampleRate;
  const newDurationSec = outLen / sampleRate;

  if (timings.length === 0) {
    return {
      pcm: trimmed,
      timings: [],
      durationSec: newDurationSec,
    };
  }

  const rawFirstStart = timings[0].startSec;
  const rawLastEnd = timings[timings.length - 1].endSec;
  const rawSpan = Math.max(0.04, rawLastEnd - rawFirstStart);
  const leadClippedTooMuch = rawFirstStart < trimmedLeadSec - 0.03;
  const tailClippedTooMuch = rawLastEnd - trimmedLeadSec > newDurationSec + 0.03;

  // If original timings were spread across untrimmed leading/trailing silence, proportionally remap them
  // onto the trimmed speech envelope so first/last syllables never collapse to 32ms rapid jumps.
  let shiftedTimings: PlaybackSyllableTiming[];
  if (leadClippedTooMuch || tailClippedTooMuch) {
    const targetStart = Math.min(0.014, newDurationSec * 0.04);
    const targetEnd = Math.max(targetStart + 0.04, newDurationSec - Math.min(0.022, newDurationSec * 0.06));
    const targetSpan = targetEnd - targetStart;
    shiftedTimings = timings.map((t) => {
      const normS = Math.max(0, Math.min(1, (t.startSec - rawFirstStart) / rawSpan));
      const normE = Math.max(normS, Math.min(1, (t.endSec - rawFirstStart) / rawSpan));
      const s = targetStart + normS * targetSpan;
      const e = Math.min(newDurationSec, Math.max(s + 0.035, targetStart + normE * targetSpan));
      return {
        ...t,
        startSec: s,
        endSec: e,
      };
    });
  } else {
    shiftedTimings = timings.map((t) => {
      const s = Math.max(0, t.startSec - trimmedLeadSec);
      const e = Math.min(newDurationSec, Math.max(s + 0.035, t.endSec - trimmedLeadSec));
      return {
        ...t,
        startSec: s,
        endSec: e,
      };
    });
  }

  return {
    pcm: trimmed,
    timings: shiftedTimings,
    durationSec: newDurationSec,
  };
}

interface CachedNeuralVerse {
  audioBuffer?: AudioBuffer;
  pcm48k?: Float32Array;
  resonantBuffers?: Partial<
    Record<
      NeuralResonanceVariant,
      {
        buffer: AudioBuffer;
        durationSec: number;
      }
    >
  >;
  timings: PlaybackSyllableTiming[];
  totalDurationSec: number;
  model: string;
  source?: 'api' | 'local-onnx' | 'cache';
}

class SanskritAudioEngine {
  private audioCtx: AudioContext | null = null;
  private activeSourceNode: AudioBufferSourceNode | null = null;
  private scheduledStreamingSources: Set<AudioBufferSourceNode> = new Set();
  private activeSingleSyllableSource: AudioBufferSourceNode | null = null;
  private singleSyllableAbortController: AbortController | null = null;
  private singleSyllableRequestId = 0;
  private singleSyllableCache: Map<string, AudioBuffer> = new Map();
  private rafId: number | null = null;
  private abortController: AbortController | null = null;
  private prewarmAbortController: AbortController | null = null;
  private prewarmVerseControllers: Map<string, AbortController> = new Map();
  private prewarmDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private persistentCacheWriteCount = 0;
  private lastPrewarmSignature = '';
  private pendingPrewarmVerses: DharaniVerse[] = [];
  private droneGainNode: GainNode | null = null;
  private droneSubGains: GainNode[] = [];
  private droneOscillators: OscillatorNode[] = [];
  private neuralVerseCache: Map<string, CachedNeuralVerse> = new Map();
  private neuralInflightRequests: Map<
    string,
    { promise: Promise<CachedNeuralVerse>; signal?: AbortSignal }
  > = new Map();
  private exportedPcmCache: Map<
    string,
    {
      channels: Float32Array[];
      sampleRate: number;
      durationSec: number;
      model: string;
      timings?: PlaybackSyllableTiming[];
    }
  > = new Map();
  private pythonBackendAvailable = false;
  private cloudflareApiProxyAvailable = false;
  private hfCloudApiAvailable = true;
  private healthProbed = false;
  private hasUserAudioInteraction = false;
  private autoplayUnlockCleanup: (() => void) | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).sarvaAudioEngine = this;
      this.syncOnnxStatusFromEngine();
      subscribeBrowserOnnxStatus(() => {
        this.syncOnnxStatusFromEngine();
      });
      subscribeBrowserOnnxProgress((progress) => {
        if (progress.voice !== this.state.voice) return;
        this.syncOnnxStatusFromEngine(progress);
      });
      const schedulePassiveBootInit = (fn: () => void) => {
        const winAny = window as unknown as {
          requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
        };
        window.setTimeout(() => {
          if (typeof winAny.requestIdleCallback === 'function') {
            winAny.requestIdleCallback(() => fn(), { timeout: 2000 });
          } else {
            fn();
          }
        }, 4500);
      };

      if (!this.isTrueLocalPythonOrigin() && this.isCloudflareProxyEligibleOrigin()) {
        // On Cloudflare Pages origins, GitHub Actions (.github/workflows/hf-keepalive.yml)
        // keeps the HF Neural TTS Space awake server-side at 0 Worker cost.
        // Defer passive 33MB ONNX WASM/model download until after initial First Paint settles
        // (clicking Play or opening Fullscreen still triggers ONNX/Cloud TTS instantaneously!).
        this.pythonBackendAvailable = false;
        this.cloudflareApiProxyAvailable = true;
        this.hfCloudApiAvailable = true;
        this.healthProbed = true;
        if (isNeuralEngineMode(this.state.mode)) {
          schedulePassiveBootInit(() => {
            if (
              !isNeuralEngineMode(this.state.mode) ||
              this.state.isPlaying ||
              isBrowserOnnxReady(this.state.voice)
            ) {
              return;
            }
            void this.maybeWarmupBrowserOnnx(this.state.voice).then((ok) => {
              if (ok && this.pendingPrewarmVerses.length > 0 && !this.state.isPlaying) {
                this.triggerPrewarmQueue(this.pendingPrewarmVerses, 3);
              }
            });
          });
        }
      } else {
        schedulePassiveBootInit(() => {
          sendHfKeepAliveBeacon();
          this.probeBackendHealth();
        });
      }
    }
  }

  private isStaticHfHost(): boolean {
    if (typeof window === 'undefined') return false;
    const host = (window.location?.hostname || '').toLowerCase();
    return host.endsWith('.static.hf.space');
  }

  private isTrueLocalPythonOrigin(): boolean {
    if (typeof window === 'undefined') return false;
    const host = (window.location?.hostname || '').toLowerCase();
    return Boolean(TTS_API_BASE_URL) || host === 'localhost' || host === '127.0.0.1';
  }

  private isCloudflareProxyEligibleOrigin(): boolean {
    if (typeof window === 'undefined') return false;
    const host = (window.location?.hostname || '').toLowerCase();
    if (!host) return false;
    return !this.isStaticHfHost() && host !== 'localhost' && host !== '127.0.0.1';
  }

  private syncOnnxStatusFromEngine(incomingProgress?: BrowserOnnxLoadProgress): void {
    const voice = this.state.voice;
    const engineReady = this.pythonBackendAvailable || isBrowserOnnxReady(voice);
    const nextStatus: BrowserOnnxStatus = engineReady ? 'ready' : getBrowserOnnxStatus(voice);
    const baseProgress = incomingProgress ?? getBrowserOnnxProgress(voice);
    const nextProgress: BrowserOnnxLoadProgress = engineReady
      ? {
          ...baseProgress,
          voice,
          status: 'ready',
          phase: 'ready',
          percent: 100,
          error: null,
        }
      : { ...baseProgress, voice };

    const cur = this.state.onnxProgress;
    const progressChanged =
      !cur ||
      cur.voice !== nextProgress.voice ||
      cur.status !== nextProgress.status ||
      cur.phase !== nextProgress.phase ||
      cur.percent !== nextProgress.percent ||
      cur.loadedBytes !== nextProgress.loadedBytes ||
      cur.totalBytes !== nextProgress.totalBytes ||
      cur.fromCache !== nextProgress.fromCache;

    if (this.state.onnxStatus !== nextStatus || progressChanged) {
      this.state.onnxStatus = nextStatus;
      this.state.onnxProgress = nextProgress;
      this.notify();
    }
  }

  /**
   * Warm up the in-browser 48kHz ONNX Runtime Web VITS neural model (`sa.onnx` / `sa_female.onnx`)
   * in the background Dedicated Worker immediately on website entry and whenever switching voice/mode,
   * unless a local Python FastAPI TTS server is already serving on localhost.
   * While the model is still downloading/compiling, playback transparently uses the Cloud Neural API
   * and switches over to zero-latency local ONNX synthesis as soon as ready.
   */
  private maybeWarmupBrowserOnnx(voice: SanskritVoiceGender): Promise<boolean> {
    if (this.pythonBackendAvailable) {
      return Promise.resolve(false);
    }
    if (isBrowserOnnxReady(voice)) {
      this.syncOnnxStatusFromEngine();
      return Promise.resolve(true);
    }
    if (typeof window === 'undefined') {
      return Promise.resolve(false);
    }
    if (voice === this.state.voice && this.state.onnxStatus !== 'loading') {
      this.state.onnxStatus = 'loading';
      const curP = this.state.onnxProgress;
      if (!curP || curP.status === 'idle' || curP.status === 'error') {
        this.state.onnxProgress = {
          voice,
          status: 'loading',
          phase: 'runtime',
          loadedBytes: 0,
          totalBytes: 22_800_000,
          percent: Math.max(curP?.percent ?? 0, 2),
          fromCache: false,
          error: null,
        };
      }
      this.notify();
    }
    return Promise.resolve(warmupBrowserOnnxVits(voice)).then(
      (ok) => {
        const readyNow = Boolean(ok) || isBrowserOnnxReady(voice);
        if (voice === this.state.voice) {
          const nextStatus: BrowserOnnxStatus = readyNow
            ? 'ready'
            : getBrowserOnnxStatus(voice) === 'error'
              ? 'error'
              : 'idle';
          if (this.state.onnxStatus !== nextStatus || readyNow) {
            this.state.onnxStatus = nextStatus;
            this.syncOnnxStatusFromEngine();
            this.notify();
          }
        }
        return readyNow;
      },
      () => {
        if (voice === this.state.voice && !isBrowserOnnxReady(voice)) {
          this.state.onnxStatus = 'error';
          this.state.onnxProgress = {
            voice,
            status: 'error',
            phase: 'error',
            loadedBytes: this.state.onnxProgress?.loadedBytes ?? 0,
            totalBytes: this.state.onnxProgress?.totalBytes ?? 0,
            percent: this.state.onnxProgress?.percent ?? 0,
            error: 'ONNX load failed',
          };
          this.notify();
        }
        return false;
      }
    );
  }

  private programmaticVerseCache: Map<
    string,
    {
      audioBuffer: AudioBuffer;
      timings: PlaybackSyllableTiming[];
      totalDurationSec: number;
    }
  > = new Map();

  private state: PlaybackState = {
    isPlaying: false,
    isLoadingAudio: false,
    autoplayBlocked: false,
    completedNaturally: false,
    lastCompletedEntryId: null,
    error: null,
    currentEntryId: null,
    currentVerseIndex: null,
    currentSyllableIndex: null,
    currentSyllableInfo: null,
    currentSyllableClassicalZh: '',
    currentSyllableModernZh: '',
    syllableProgress: 0,
    verseProgress: 0,
    rate: 1.0,
    loopVerse: false,
    autoScroll: true,
    mode: 'neural-vits-48k',
    voice: 'male',
    omDroneActive: false,
    backendOnline: true,
    spriteCount: 612,
    activeModel: 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
    onnxStatus: 'idle',
    onnxProgress: {
      voice: 'male',
      status: 'idle',
      phase: 'idle',
      loadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      fromCache: false,
      error: null,
    },
    activePlaybackSource: null,
    articulationPreset: 'classical-siksha',
    articulation: { ...DEFAULT_SANSKRIT_ARTICULATION },
  };

  private listeners: Set<StateListener> = new Set();
  private metaListeners: Set<MetaListener> = new Set();
  private coarseMetaListeners: Set<MetaListener> = new Set();
  private progressListeners: Set<ProgressListener> = new Set();
  private metaSnapshot: PlaybackState = { ...this.state };
  private coarseMetaSnapshot: PlaybackState = { ...this.state };
  private progressSnapshot: PlaybackProgressSnapshot = {
    verseProgress: 0,
    syllableProgress: 0,
    currentVerseIndex: -1,
    currentEntryId: null,
  };
  private persistentCacheHost: unknown = null;
  private persistentCachePromise: Promise<Cache | null> | null = null;
  private activePlaybackQueue: {
    controller: AbortController;
    entryId: string | null;
    verses: DharaniVerse[];
  } | null = null;

  private openPersistentTtsCache(): Promise<Cache | null> {
    if (typeof caches === 'undefined' || typeof Response === 'undefined') {
      return Promise.resolve(null);
    }
    if (this.persistentCachePromise && this.persistentCacheHost === caches) {
      return this.persistentCachePromise;
    }
    this.persistentCacheHost = caches;
    this.persistentCachePromise = caches
      .open(PERSISTENT_TTS_CACHE_BUCKET)
      .catch(() => null);
    return this.persistentCachePromise;
  }

  private async readPersistentNeuralVerseCache(
    ctx: AudioContext | null,
    cacheKey: string,
    syllables: SyllableAnalysis[]
  ): Promise<CachedNeuralVerse | null> {
    if (typeof caches === 'undefined' || typeof Response === 'undefined') {
      return null;
    }
    try {
      const cache = await this.openPersistentTtsCache();
      if (!cache) return null;
      const url = buildPersistentTtsCacheUrl(cacheKey);
      const res = await cache.match(url);
      if (!res) return null;
      const ab = await res.arrayBuffer();
      const unpacked = unpackNeuralVerseBinary(cacheKey, ab);
      if (!unpacked) return null;

      let timings: PlaybackSyllableTiming[];
      const enriched = enrichSyllablesWithPhonetics(syllables);
      if (unpacked.spans.length === enriched.length && enriched.length > 0) {
        timings = new Array<PlaybackSyllableTiming>(enriched.length);
        for (let i = 0; i < enriched.length; i++) {
          const syl = enriched[i];
          const [startSec, endSec] = unpacked.spans[i];
          timings[i] = {
            syl,
            classicalZh: syl.classicalZh,
            modernZh: syl.modernZh,
            startSec,
            endSec,
          };
        }
      } else {
        timings = this.buildProportionalTimings(syllables, unpacked.totalDurationSec);
      }

      let audioBuffer: AudioBuffer | undefined;
      let pcm48k: Float32Array | undefined = unpacked.pcm48k;
      if (ctx) {
        audioBuffer = ctx.createBuffer(1, Math.max(480, unpacked.pcm48k.length), SAMPLE_RATE);
        audioBuffer.getChannelData(0).set(unpacked.pcm48k);
        pcm48k = undefined;
      }

      const entry: CachedNeuralVerse = {
        audioBuffer,
        pcm48k,
        timings,
        totalDurationSec: unpacked.totalDurationSec,
        model: unpacked.model,
      };
      this.storeInNeuralVerseCache(cacheKey, entry);
      return entry;
    } catch {
      return null;
    }
  }

  private async writePersistentNeuralVerseCache(
    cacheKey: string,
    pcm48k: Float32Array | null | undefined,
    entry: CachedNeuralVerse
  ): Promise<void> {
    if (typeof caches === 'undefined' || typeof Response === 'undefined') {
      return;
    }
    try {
      // Defer Int16 PCM packing and CacheStorage I/O slightly so hardware audio playback start
      // and rAF frame transitions never compete with synchronous persistence work.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 120);
        if (typeof (timer as unknown as { unref?: () => void })?.unref === 'function') {
          (timer as unknown as { unref: () => void }).unref();
        }
      });

      const sourcePcm =
        pcm48k ??
        entry.pcm48k ??
        (entry.audioBuffer && entry.audioBuffer.sampleRate === SAMPLE_RATE
          ? entry.audioBuffer.getChannelData(0)
          : null);
      if (!sourcePcm || sourcePcm.length < 480) return;

      const packed = packNeuralVerseBinary(
        cacheKey,
        sourcePcm,
        entry.timings,
        entry.totalDurationSec,
        entry.model
      );
      if (!packed) return;

      const cache = await this.openPersistentTtsCache();
      if (!cache) return;
      const url = buildPersistentTtsCacheUrl(cacheKey);
      const body = packed.buffer.slice(
        packed.byteOffset,
        packed.byteOffset + packed.byteLength
      ) as ArrayBuffer;
      await cache.put(
        url,
        new Response(body, {
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      );

      // Trim oldest persisted entries periodically (every 8 writes) instead of scanning all keys on every verse
      this.persistentCacheWriteCount++;
      if (this.persistentCacheWriteCount % 8 === 0 && typeof cache.keys === 'function') {
        const allKeys = await cache.keys();
        if (allKeys.length > PERSISTENT_TTS_CACHE_MAX_ENTRIES) {
          const excess = allKeys.length - PERSISTENT_TTS_CACHE_MAX_ENTRIES;
          for (let i = 0; i < excess; i++) {
            await cache.delete(allKeys[i]);
          }
        }
      }
    } catch {
      // Ignore quota / private-mode storage errors
    }
  }

  private async probeBackendHealth() {
    const isTrueLocalTarget = this.isTrueLocalPythonOrigin();
    const isCfProxyOrigin = !isTrueLocalTarget && this.isCloudflareProxyEligibleOrigin();

    // Immediately load & compile the in-browser 48kHz ONNX VITS neural model on website entry
    // in the background Dedicated Worker (with CacheStorage persistence). While the model is
    // still loading, clicks transparently stream from the Neural TTS API and seamlessly switch
    // to zero-latency local ONNX synthesis the instant the model finishes initializing.
    if (!isTrueLocalTarget && isNeuralEngineMode(this.state.mode)) {
      void this.maybeWarmupBrowserOnnx(this.state.voice).then((ok) => {
        if (ok && this.pendingPrewarmVerses.length > 0 && !this.state.isPlaying) {
          this.triggerPrewarmQueue(this.pendingPrewarmVerses, 3);
        }
      });
    }

    const probeLocalPythonPromise = (async () => {
      if (!isTrueLocalTarget) {
        return false;
      }
      try {
        const ctrl = new AbortController();
        const timeoutId = setTimeout(() => ctrl.abort(), 1400);
        let res: Response;
        try {
          res = await fetch(AUDIO_API_ENDPOINTS.health, { signal: ctrl.signal });
        } finally {
          clearTimeout(timeoutId);
        }
        const ct = res.headers?.get?.('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const data = await res.json();
          if (data?.status === 'ok') {
            if (typeof data?.spriteCount === 'number') {
              this.state.spriteCount = data.spriteCount;
            }
            return true;
          }
        }
      } catch {
        // Local FastAPI backend not reachable
      }
      return false;
    })();

    const probeCfProxyPromise = (async () => {
      if (!isCfProxyOrigin) {
        return false;
      }
      try {
        const ctrl = new AbortController();
        const timeoutId = setTimeout(() => ctrl.abort(), 4500);
        let res: Response;
        try {
          res = await fetch(AUDIO_API_ENDPOINTS.health, { signal: ctrl.signal });
        } finally {
          clearTimeout(timeoutId);
        }
        const ct = res.headers?.get?.('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const data = await res.json();
          if (data?.status === 'ok') {
            if (typeof data?.spriteCount === 'number') {
              this.state.spriteCount = data.spriteCount;
            }
            return true;
          }
        }
      } catch {
        // Cloudflare /api proxy not reachable
      }
      return false;
    })();

    const probeHfCloudPromise = (async () => {
      if (!HF_TTS_API_BASE_URL || isCfProxyOrigin) {
        return true;
      }
      try {
        const ctrl = new AbortController();
        const timeoutId = setTimeout(() => ctrl.abort(), 8000);
        let res: Response;
        try {
          res = await fetch(HF_AUDIO_API_ENDPOINTS.health, {
            mode: 'cors',
            signal: ctrl.signal,
          });
        } finally {
          clearTimeout(timeoutId);
        }
        const ct = res.headers?.get?.('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const data = await res.json();
          return data?.status === 'ok';
        }
      } catch {
        // Will retry HF API on demand if local ONNX is still downloading
      }
      return false;
    })();

    const [localPythonOk, cfProxyOk, hfOk] = await Promise.all([
      probeLocalPythonPromise,
      probeCfProxyPromise,
      probeHfCloudPromise,
    ]);
    this.pythonBackendAvailable = localPythonOk;
    this.cloudflareApiProxyAvailable = cfProxyOk;
    this.hfCloudApiAvailable = localPythonOk || cfProxyOk || hfOk;
    this.healthProbed = true;
    this.state.backendOnline = true;
    this.syncOnnxStatusFromEngine();
    this.notify();

    // On localhost without a running local Python server, also start loading browser ONNX right away
    if (isTrueLocalTarget && !localPythonOk && isNeuralEngineMode(this.state.mode)) {
      void this.maybeWarmupBrowserOnnx(this.state.voice).then((ok) => {
        if (ok && this.pendingPrewarmVerses.length > 0 && !this.state.isPlaying) {
          this.triggerPrewarmQueue(this.pendingPrewarmVerses, 3);
        }
      });
    }

    if (
      (localPythonOk || isBrowserOnnxReady(this.state.voice)) &&
      this.pendingPrewarmVerses.length > 0 &&
      !this.state.isPlaying
    ) {
      this.triggerPrewarmQueue(this.pendingPrewarmVerses, 3);
    }
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener({ ...this.state });
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Subscribe ONLY to non-progress playback metadata changes (safe for React `useSyncExternalStore`).
   * Never fires on 50ms `verseProgress` / `syllableProgress` ticks!
   */
  public subscribePlaybackMeta(listener: MetaListener): () => void {
    this.metaListeners.add(listener);
    return () => {
      this.metaListeners.delete(listener);
    };
  }

  /**
   * Referentially stable `PlaybackState` snapshot updated ONLY when non-progress metadata changes.
   */
  public getPlaybackMetaSnapshot(): PlaybackState {
    return this.metaSnapshot;
  }

  /**
   * Subscribe ONLY to coarse playback metadata (`isPlaying`, `isLoadingAudio`, `currentVerseIndex`,
   * `mode`, `voice`, `rate`, `onnxStatus`, etc.) — NEVER fires on 5-10Hz per-syllable ticks!
   */
  public subscribePlaybackCoarseMeta(listener: MetaListener): () => void {
    this.coarseMetaListeners.add(listener);
    return () => {
      this.coarseMetaListeners.delete(listener);
    };
  }

  /**
   * Referentially stable coarse `PlaybackState` snapshot updated ONLY on coarse state transitions.
   */
  public getPlaybackCoarseMetaSnapshot(): PlaybackState {
    return this.coarseMetaSnapshot;
  }

  /**
   * Returns current playback state snapshot (used by background indexers & cache writers to yield during audio chanting).
   */
  public getState(): PlaybackState {
    return this.coarseMetaSnapshot;
  }

  /**
   * Subscribe to continuous playback progress ticks (`verseProgress`, `syllableProgress`,
   * `currentVerseIndex`, `currentEntryId`) for direct DOM progress-bar updates without React commits.
   */
  public subscribePlaybackProgress(listener: ProgressListener): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  /**
   * Current continuous playback progress snapshot.
   */
  public getPlaybackProgress(): PlaybackProgressSnapshot {
    return this.progressSnapshot;
  }

  public setCurrentEntryId(entryId: string | null): void {
    if (this.state.currentEntryId !== entryId) {
      this.state.currentEntryId = entryId;
      this.notify();
    }
  }

  private hasCoarseMetaChanged(): boolean {
    const a = this.coarseMetaSnapshot;
    const b = this.state;
    return (
      a.isPlaying !== b.isPlaying ||
      a.isLoadingAudio !== b.isLoadingAudio ||
      a.autoplayBlocked !== b.autoplayBlocked ||
      a.completedNaturally !== b.completedNaturally ||
      a.lastCompletedEntryId !== b.lastCompletedEntryId ||
      a.error !== b.error ||
      a.currentEntryId !== b.currentEntryId ||
      a.currentVerseIndex !== b.currentVerseIndex ||
      a.rate !== b.rate ||
      a.loopVerse !== b.loopVerse ||
      a.autoScroll !== b.autoScroll ||
      a.mode !== b.mode ||
      a.voice !== b.voice ||
      a.omDroneActive !== b.omDroneActive ||
      a.backendOnline !== b.backendOnline ||
      a.spriteCount !== b.spriteCount ||
      a.activeModel !== b.activeModel ||
      a.onnxStatus !== b.onnxStatus ||
      a.activePlaybackSource !== b.activePlaybackSource ||
      a.onnxProgress?.percent !== b.onnxProgress?.percent ||
      a.onnxProgress?.phase !== b.onnxProgress?.phase ||
      a.onnxProgress?.status !== b.onnxProgress?.status ||
      a.onnxProgress?.loadedBytes !== b.onnxProgress?.loadedBytes ||
      a.onnxProgress?.totalBytes !== b.onnxProgress?.totalBytes ||
      a.articulationPreset !== b.articulationPreset ||
      a.articulation !== b.articulation
    );
  }

  private hasMetaChanged(): boolean {
    const a = this.metaSnapshot;
    const b = this.state;
    return (
      a.isPlaying !== b.isPlaying ||
      a.isLoadingAudio !== b.isLoadingAudio ||
      a.autoplayBlocked !== b.autoplayBlocked ||
      a.completedNaturally !== b.completedNaturally ||
      a.lastCompletedEntryId !== b.lastCompletedEntryId ||
      a.error !== b.error ||
      a.currentEntryId !== b.currentEntryId ||
      a.currentVerseIndex !== b.currentVerseIndex ||
      a.currentSyllableIndex !== b.currentSyllableIndex ||
      a.currentSyllableInfo !== b.currentSyllableInfo ||
      a.currentSyllableClassicalZh !== b.currentSyllableClassicalZh ||
      a.currentSyllableModernZh !== b.currentSyllableModernZh ||
      a.rate !== b.rate ||
      a.loopVerse !== b.loopVerse ||
      a.autoScroll !== b.autoScroll ||
      a.mode !== b.mode ||
      a.voice !== b.voice ||
      a.omDroneActive !== b.omDroneActive ||
      a.backendOnline !== b.backendOnline ||
      a.spriteCount !== b.spriteCount ||
      a.activeModel !== b.activeModel ||
      a.onnxStatus !== b.onnxStatus ||
      a.activePlaybackSource !== b.activePlaybackSource ||
      a.onnxProgress?.percent !== b.onnxProgress?.percent ||
      a.onnxProgress?.phase !== b.onnxProgress?.phase ||
      a.onnxProgress?.status !== b.onnxProgress?.status ||
      a.onnxProgress?.loadedBytes !== b.onnxProgress?.loadedBytes ||
      a.onnxProgress?.totalBytes !== b.onnxProgress?.totalBytes ||
      a.articulationPreset !== b.articulationPreset ||
      a.articulation !== b.articulation
    );
  }

  private syncAndEmitProgress(): void {
    const nextVerseIdx = this.state.currentVerseIndex ?? -1;
    const nextEntryId = this.state.currentEntryId ?? null;
    const prev = this.progressSnapshot;
    if (
      prev.verseProgress !== this.state.verseProgress ||
      prev.syllableProgress !== this.state.syllableProgress ||
      prev.currentVerseIndex !== nextVerseIdx ||
      prev.currentEntryId !== nextEntryId
    ) {
      this.progressSnapshot = {
        verseProgress: this.state.verseProgress,
        syllableProgress: this.state.syllableProgress,
        currentVerseIndex: nextVerseIdx,
        currentEntryId: nextEntryId,
      };
      if (this.progressListeners.size > 0) {
        const snap = this.progressSnapshot;
        this.progressListeners.forEach((l) => l(snap));
      }
    }
  }

  private notify() {
    if (this.hasCoarseMetaChanged()) {
      this.coarseMetaSnapshot = { ...this.state };
      if (this.coarseMetaListeners.size > 0) {
        this.coarseMetaListeners.forEach((l) => l());
      }
    }
    if (this.hasMetaChanged()) {
      this.metaSnapshot = { ...this.state };
      if (this.metaListeners.size > 0) {
        this.metaListeners.forEach((l) => l());
      }
    }
    this.syncAndEmitProgress();
    if (this.listeners.size > 0) {
      const snapshot = { ...this.state };
      this.listeners.forEach((l) => l(snapshot));
    }
  }

  private notifyProgress() {
    this.syncAndEmitProgress();
    if (this.listeners.size > 0) {
      const snapshot = { ...this.state };
      this.listeners.forEach((l) => l(snapshot));
    }
  }

  private mediaSessionUnlocked = false;
  private preferTibetanPronunciation = false;

  /**
   * Switches iOS Safari into Media Playback audio session so 48kHz Web Audio plays audibly
   * even when the iPhone side Ring/Silent switch is ON (matching native Douyin/YouTube behavior).
   */
  private activateMobilePlaybackAudioSession(isUserGesture = false): void {
    try {
      const nav =
        typeof navigator !== 'undefined'
          ? (navigator as Navigator & { audioSession?: { type?: string } })
          : null;
      if (nav?.audioSession && nav.audioSession.type !== 'playback') {
        nav.audioSession.type = 'playback';
      }
    } catch {
      // Ignore browsers without AudioSession API
    }

    if (isUserGesture && !this.mediaSessionUnlocked && typeof Audio !== 'undefined') {
      this.mediaSessionUnlocked = true;
      try {
        // 1-sample silent 8kHz PCM WAV unlocks iOS 15/16 media playback channel on first tap
        const silentWav =
          'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        const el = new Audio(silentWav);
        el.setAttribute('playsinline', 'true');
        el.volume = 0.01;
        const p = el.play();
        if (p && typeof p.catch === 'function') {
          void p.catch(() => {
            this.mediaSessionUnlocked = false;
          });
        }
      } catch {
        this.mediaSessionUnlocked = false;
      }
    }
  }

  /**
   * Synchronously unlocks Web Audio & iOS Media Playback audio session inside a user tap/swipe
   * handler BEFORE any async fetch or transition runs.
   */
  public unlockFromUserGesture(): void {
    this.hasUserAudioInteraction = true;
    this.activateMobilePlaybackAudioSession(true);
    try {
      const ctx = this.getAudioContext();
      if ((ctx.state as string) !== 'running') {
        void ctx.resume();
        try {
          const tinyBuf = ctx.createBuffer(1, 1, ctx.sampleRate || SAMPLE_RATE);
          const src = ctx.createBufferSource();
          src.buffer = tinyBuf;
          src.connect(ctx.destination);
          src.start(0);
        } catch {
          // ignore
        }
      }
    } catch {
      // Ignore if AudioContext unavailable
    }
  }

  private getAudioContext(): AudioContext {
    this.activateMobilePlaybackAudioSession(false);
    if (!this.audioCtx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API unavailable');
      }
      try {
        this.audioCtx = new AudioCtx({ sampleRate: SAMPLE_RATE });
      } catch {
        this.audioCtx = new AudioCtx();
      }
    }
    if (this.audioCtx.state === 'suspended' || (this.audioCtx.state as string) === 'interrupted') {
      try {
        void this.audioCtx.resume();
      } catch {
        // Ignore browser autoplay rejection until user gesture
      }
    }
    return this.audioCtx;
  }

  /**
   * Ensures the hardware AudioContext is actively running (`state === 'running'`) before
   * scheduling WebAudio BufferSources so QR-code / cold-load autoplay can never stall silently
   * on a suspended `ctx.currentTime === 0` clock.
   */
  private async ensureAudioContextRunning(
    ctx: AudioContext,
    signal?: AbortSignal
  ): Promise<boolean> {
    const isRunning = (): boolean => (ctx.state as AudioContextState) === 'running';
    if (isRunning()) {
      return true;
    }
    if (signal?.aborted) {
      return false;
    }
    try {
      const resumePromise = ctx.resume();
      if (isRunning()) {
        return true;
      }
      await Promise.race([
        resumePromise.catch(() => {}),
        new Promise<void>((resolve) => {
          const cleanup = () => {
            clearTimeout(timer);
            ctx.removeEventListener?.('statechange', onStateChange);
          };
          const onStateChange = () => {
            if (isRunning()) {
              cleanup();
              resolve();
            }
          };
          const timer = setTimeout(() => {
            cleanup();
            resolve();
          }, 260);
          ctx.addEventListener?.('statechange', onStateChange);
          signal?.addEventListener(
            'abort',
            () => {
              cleanup();
              resolve();
            },
            { once: true }
          );
        }),
      ]);
    } catch {
      // Blocked by browser autoplay policy
    }
    return isRunning();
  }

  private clearAutoplayUnlockListener() {
    if (this.autoplayUnlockCleanup) {
      this.autoplayUnlockCleanup();
      this.autoplayUnlockCleanup = null;
    }
  }

  private registerAutoplayUnlockListener(
    verses: DharaniVerse[],
    startIdx: number,
    singleVerseOnly: boolean
  ) {
    this.clearAutoplayUnlockListener();
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }

    let triggered = false;
    const triggerFromGesture = (ev?: Event) => {
      if (triggered || !this.state.autoplayBlocked) return;
      const target = ev?.target as HTMLElement | null;

      // Always allow user to dismiss banner or interact with explicit buttons/links/inputs without hijack
      if (
        target &&
        typeof target.closest === 'function' &&
        target.closest(
          '.qr-listen-close-btn, #audio-bar-stop-btn, #hero-stop-chant-btn, button, a, input, select, textarea, summary, [role="tab"]'
        )
      ) {
        // Synchronously unlock AudioContext on any non-close tap so explicit Play buttons start instantly
        if (!target.closest('.qr-listen-close-btn, #audio-bar-stop-btn, #hero-stop-chant-btn')) {
          try {
            void this.audioCtx?.resume();
          } catch {
            // ignore
          }
        }
        return;
      }

      triggered = true;
      this.clearAutoplayUnlockListener();
      try {
        void this.getAudioContext().resume();
      } catch {
        // ignore
      }
      void this.playVerses(verses, startIdx, singleVerseOnly);
    };

    const triggerFromWeixinBridge = () => {
      if (triggered || !this.state.autoplayBlocked) return;
      triggered = true;
      this.clearAutoplayUnlockListener();
      try {
        void this.getAudioContext().resume();
      } catch {
        // ignore
      }
      void this.playVerses(verses, startIdx, singleVerseOnly, { fromAutoplay: true });
    };

    const docAny = document as Document & {
      addEventListener?: Document['addEventListener'];
      removeEventListener?: Document['removeEventListener'];
    };
    if (typeof docAny.addEventListener !== 'function') {
      return;
    }

    docAny.addEventListener('pointerdown', triggerFromGesture, { capture: true, passive: true });
    docAny.addEventListener('touchstart', triggerFromGesture, { capture: true, passive: true });
    docAny.addEventListener('click', triggerFromGesture, { capture: true, passive: true });
    docAny.addEventListener('keydown', triggerFromGesture, { capture: true });
    docAny.addEventListener('WeixinJSBridgeReady', triggerFromWeixinBridge, { once: true });

    this.autoplayUnlockCleanup = () => {
      docAny.removeEventListener?.('pointerdown', triggerFromGesture, { capture: true });
      docAny.removeEventListener?.('touchstart', triggerFromGesture, { capture: true });
      docAny.removeEventListener?.('click', triggerFromGesture, { capture: true });
      docAny.removeEventListener?.('keydown', triggerFromGesture, { capture: true });
      docAny.removeEventListener?.('WeixinJSBridgeReady', triggerFromWeixinBridge);
    };
  }

  public setRate(rate: number) {
    const nextRate = Math.max(0.5, Math.min(2.0, rate));
    if (Math.abs(nextRate - this.state.rate) > 1e-4) {
      this.state.rate = nextRate;
      this.lastPrewarmSignature = '';
      cancelLowPriorityBrowserOnnxTasks();
      this.notify();
      if (this.pendingPrewarmVerses.length > 0 && !this.state.isPlaying) {
        this.prewarmVerses(this.pendingPrewarmVerses, 3);
      }
    }
  }

  public setLoopVerse(loop: boolean) {
    this.state.loopVerse = loop;
    this.notify();
  }

  public setAutoScroll(autoScroll: boolean) {
    this.state.autoScroll = autoScroll;
    this.notify();
  }

  private formatActiveNeuralModelLabel(baseModel: string, mode: AudioEngineMode): string {
    if (mode === 'neural-resonance-hall') {
      return `${baseModel} + ${SA_FUNDAMENTAL_HZ}Hz 殿堂共鸣声场`;
    }
    if (mode === 'neural-vedic-chant') {
      return `${baseModel} + ${SA_FUNDAMENTAL_HZ}Hz 定调梵呗PSOLA`;
    }
    return baseModel;
  }

  private formatActiveProgrammaticLabel(mode: AudioEngineMode): string {
    const voiceTag = this.state.voice === 'female' ? '女声' : '男声';
    if (mode === 'programmatic-sanskrit-vedic') {
      return `Matcha-NSF-BigVGAN v5 48kHz (${voiceTag} · 原生${SA_FUNDAMENTAL_HZ}Hz梵呗定调)`;
    }
    if (mode === 'programmatic-sanskrit-hall') {
      return `Matcha-NSF-BigVGAN v5 48kHz (${voiceTag} · ${SA_FUNDAMENTAL_HZ}Hz殿堂共鸣)`;
    }
    return `Matcha-NSF-BigVGAN v5 48kHz (${voiceTag} · 零下载纯正梵音)`;
  }

  private getArticulationCacheSig(): string {
    const a = this.state.articulation ?? DEFAULT_SANSKRIT_ARTICULATION;
    return [
      a.vowelLengthRatio.toFixed(2),
      a.inherentAClarity.toFixed(2),
      a.retroflexDepth.toFixed(2),
      a.aspirationStrength.toFixed(2),
      a.breathyStrength.toFixed(2),
      a.visargaEcho.toFixed(2),
      a.anusvaraResonance.toFixed(2),
      a.sibilantClarity.toFixed(2),
      a.jnaStyle,
      a.timbreBrightness.toFixed(2),
      a.tonicHz ?? 'auto',
    ].join(',');
  }

  public getArticulation(): SanskritArticulationConfig {
    return { ...(this.state.articulation ?? DEFAULT_SANSKRIT_ARTICULATION) };
  }

  public setArticulationPreset(presetId: ProgrammaticArticulationPresetId): void {
    const preset = ARTICULATION_PRESETS[presetId];
    if (!preset) return;
    this.state.articulationPreset = presetId;
    this.state.articulation = { ...preset.config };
    this.programmaticVerseCache.clear();
    this.singleSyllableCache.clear();
    this.exportedPcmCache.clear();
    this.notify();
  }

  public updateArticulation(patch: Partial<SanskritArticulationConfig>): void {
    const cur = this.state.articulation ?? DEFAULT_SANSKRIT_ARTICULATION;
    this.state.articulation = { ...cur, ...patch };
    this.programmaticVerseCache.clear();
    this.singleSyllableCache.clear();
    this.exportedPcmCache.clear();
    this.notify();
  }

  public resetArticulation(): void {
    this.setArticulationPreset('classical-siksha');
  }

  public setMode(mode: AudioEngineMode) {
    this.stop();
    this.state.mode = mode;
    if (isProgrammaticEngineMode(mode)) {
      this.state.activeModel = this.formatActiveProgrammaticLabel(mode);
      warmupProgrammaticSanskritWorker();
      if (this.pendingPrewarmVerses.length > 0 && typeof window !== 'undefined') {
        try {
          const ctx = this.audioCtx;
          if (ctx) {
            this.prefetchProgrammaticVerses(
              ctx,
              this.pendingPrewarmVerses.slice(0, 1),
              this.state.voice,
              this.state.rate,
              mode
            );
          }
        } catch {
          // ignore prewarm errors
        }
      }
    } else if (isNeuralEngineMode(mode)) {
      const baseModel =
        this.state.voice === 'female'
          ? 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa_female.onnx'
          : 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx';
      this.state.activeModel = this.formatActiveNeuralModelLabel(baseModel, mode);
      this.syncOnnxStatusFromEngine();
      if (!this.pythonBackendAvailable) {
        void this.maybeWarmupBrowserOnnx(this.state.voice).then((ok) => {
          if (ok && this.pendingPrewarmVerses.length > 0 && !this.state.isPlaying) {
            this.triggerPrewarmQueue(this.pendingPrewarmVerses, 3);
          }
        });
      }
      if (this.pendingPrewarmVerses.length > 0) {
        this.lastPrewarmSignature = '';
        this.prewarmVerses(this.pendingPrewarmVerses, 3);
      }
    } else if (mode === 'studio-vocal-chant') {
      this.state.activeModel = 'Rosenberg Sadja Formant + 612-Syllable Sprite';
    } else if (mode === 'mandarin-phonetic-guide') {
      this.state.activeModel = 'WebSpeech zh-CN 现代梵音拼读';
    } else {
      this.state.activeModel = 'WebSpeech sa-IN / hi-IN 天城文';
    }
    this.notify();
  }

  public setVoice(voice: SanskritVoiceGender) {
    const changed = this.state.voice !== voice;
    this.state.voice = voice;
    if (isProgrammaticEngineMode(this.state.mode)) {
      this.state.activeModel = this.formatActiveProgrammaticLabel(this.state.mode);
      if (changed) {
        cancelQueuedProgrammaticPrefetches();
      }
      warmupProgrammaticSanskritWorker();
    } else if (isNeuralEngineMode(this.state.mode)) {
      const baseModel =
        voice === 'female'
          ? 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa_female.onnx'
          : 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx';
      this.state.activeModel = this.formatActiveNeuralModelLabel(baseModel, this.state.mode);
      this.syncOnnxStatusFromEngine();
      if (changed) {
        this.lastPrewarmSignature = '';
        cancelLowPriorityBrowserOnnxTasks();
      }
      if (!this.pythonBackendAvailable) {
        void this.maybeWarmupBrowserOnnx(voice).then((ok) => {
          if (ok && this.pendingPrewarmVerses.length > 0 && !this.state.isPlaying) {
            this.triggerPrewarmQueue(this.pendingPrewarmVerses, 3);
          }
        });
      }
      if (changed && this.pendingPrewarmVerses.length > 0 && !this.state.isPlaying) {
        this.prewarmVerses(this.pendingPrewarmVerses, 3);
      }
    }
    this.notify();
  }

  public getVoice(): SanskritVoiceGender {
    return this.state.voice;
  }

  public isOmDroneActive(): boolean {
    return this.state.omDroneActive;
  }

  /**
   * Toggle continuous Sadja (Om) + 204.15Hz Pa + 272.2Hz Sa' background resonance field
   */
  public toggleOmDrone(): boolean {
    if (this.state.omDroneActive) {
      this.stopOmDrone();
      return false;
    }
    const ctx = this.getAudioContext();
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.001, ctx.currentTime);
    masterGain.gain.exponentialRampToValueAtTime(0.055, ctx.currentTime + 0.8);
    masterGain.connect(ctx.destination);

    const freqs = [
      { hz: SA_FUNDAMENTAL_HZ, gain: 0.55, type: 'sine' as OscillatorType },
      { hz: SA_FUNDAMENTAL_HZ * 1.5, gain: 0.28, type: 'sine' as OscillatorType }, // 204.15 Hz Pa
      { hz: SA_FUNDAMENTAL_HZ * 2.0, gain: 0.17, type: 'triangle' as OscillatorType }, // 272.2 Hz Sa'
    ];

    const oscs: OscillatorNode[] = [];
    const subGains: GainNode[] = [];
    for (const f of freqs) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = f.type;
      osc.frequency.setValueAtTime(f.hz, ctx.currentTime);
      g.gain.setValueAtTime(f.gain, ctx.currentTime);
      osc.connect(g);
      g.connect(masterGain);
      osc.start();
      oscs.push(osc);
      subGains.push(g);
    }

    this.droneGainNode = masterGain;
    this.droneSubGains = subGains;
    this.droneOscillators = oscs;
    this.state.omDroneActive = true;
    this.notify();
    return true;
  }

  public stopOmDrone() {
    const masterGainToDisconnect = this.droneGainNode;
    const subGainsToDisconnect = [...this.droneSubGains];
    const oscsToStop = [...this.droneOscillators];

    if (masterGainToDisconnect && this.audioCtx) {
      try {
        masterGainToDisconnect.gain.setValueAtTime(
          Math.max(0.001, masterGainToDisconnect.gain.value),
          this.audioCtx.currentTime
        );
        masterGainToDisconnect.gain.exponentialRampToValueAtTime(
          0.0001,
          this.audioCtx.currentTime + 0.25
        );
      } catch {
        // ignore
      }
    }
    setTimeout(() => {
      for (const osc of oscsToStop) {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          // ignore
        }
      }
      for (const g of subGainsToDisconnect) {
        try {
          g.disconnect();
        } catch {
          // ignore
        }
      }
      if (masterGainToDisconnect) {
        try {
          masterGainToDisconnect.disconnect();
        } catch {
          // ignore
        }
      }
    }, 260);
    this.droneOscillators = [];
    this.droneSubGains = [];
    this.droneGainNode = null;
    this.state.omDroneActive = false;
    this.notify();
  }

  private stopSingleSyllableSource() {
    if (this.singleSyllableAbortController) {
      this.singleSyllableAbortController.abort();
      this.singleSyllableAbortController = null;
    }
    if (this.activeSingleSyllableSource) {
      try {
        this.activeSingleSyllableSource.onended = null;
        this.activeSingleSyllableSource.stop();
        this.activeSingleSyllableSource.disconnect();
      } catch {
        // ignore if already stopped
      }
      this.activeSingleSyllableSource = null;
    }
  }

  private playTrackedSingleSource(ctx: AudioContext, buffer: AudioBuffer) {
    this.stopSingleSyllableSource();
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    this.activeSingleSyllableSource = src;
    src.onended = () => {
      src.onended = null;
      try {
        src.disconnect();
      } catch {
        // ignore
      }
      if (this.activeSingleSyllableSource === src) {
        this.activeSingleSyllableSource = null;
      }
    };
    src.start();
  }

  private cacheSingleSyllableBuffer(key: string, buffer: AudioBuffer) {
    if (this.singleSyllableCache.size >= 256) {
      const oldest = this.singleSyllableCache.keys().next().value;
      if (oldest) this.singleSyllableCache.delete(oldest);
    }
    this.singleSyllableCache.set(key, buffer);
  }

  public stop(
    preserveError: string | null = null,
    completedMeta?: { completedNaturally: boolean; entryId: string | null }
  ) {
    this.clearAutoplayUnlockListener();
    this.singleSyllableRequestId++;
    this.stopSingleSyllableSource();
    cancelQueuedProgrammaticPrefetches();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.activeSourceNode) {
      try {
        this.activeSourceNode.onended = null;
        this.activeSourceNode.stop();
        this.activeSourceNode.disconnect();
      } catch {
        // ignore if already stopped
      }
      this.activeSourceNode = null;
    }
    if (this.scheduledStreamingSources.size > 0) {
      for (const src of this.scheduledStreamingSources) {
        try {
          src.onended = null;
          src.stop();
          src.disconnect();
        } catch {
          // ignore
        }
      }
      this.scheduledStreamingSources.clear();
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.activePlaybackQueue = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.state.isPlaying = false;
    this.state.isLoadingAudio = false;
    this.state.autoplayBlocked = false;
    this.state.activePlaybackSource = null;
    this.state.completedNaturally = Boolean(completedMeta?.completedNaturally);
    this.state.lastCompletedEntryId = completedMeta?.completedNaturally
      ? (completedMeta.entryId ?? null)
      : null;
    this.state.error = preserveError;
    this.state.currentEntryId = null;
    this.state.currentVerseIndex = null;
    this.state.currentSyllableIndex = null;
    this.state.currentSyllableInfo = null;
    this.state.currentSyllableClassicalZh = '';
    this.state.currentSyllableModernZh = '';
    this.state.syllableProgress = 0;
    this.state.verseProgress = 0;
    this.notify();
  }

  private materializeAudioBuffer(ctx: AudioContext, entry: CachedNeuralVerse): AudioBuffer {
    if (entry.audioBuffer) {
      return entry.audioBuffer;
    }
    const pcm = entry.pcm48k || new Float32Array(480);
    const buf = ctx.createBuffer(1, Math.max(480, pcm.length), SAMPLE_RATE);
    buf.getChannelData(0).set(pcm);
    entry.audioBuffer = buf;
    entry.pcm48k = undefined;
    return buf;
  }

  private materializeVersePlaybackBuffer(
    ctx: AudioContext,
    entry: CachedNeuralVerse,
    options?: {
      isStreamingSegment?: boolean;
      segIndex?: number;
      segCount?: number;
      voiceOverride?: SanskritVoiceGender;
    }
  ): { buffer: AudioBuffer; durationSec: number } {
    const dryBuf = this.materializeAudioBuffer(ctx, entry);
    const variant = getNeuralResonanceVariant(this.state.mode);
    if (!variant) {
      return { buffer: dryBuf, durationSec: entry.totalDurationSec };
    }

    const isStreamingSeg = Boolean(options?.isStreamingSegment);
    if (!isStreamingSeg && entry.resonantBuffers?.[variant]) {
      return entry.resonantBuffers[variant]!;
    }

    const dryPcm = dryBuf.getChannelData(0);
    const bufSampleRate = dryBuf.sampleRate || SAMPLE_RATE;
    const effVoice = options?.voiceOverride ?? this.state.voice;
    const includeOpeningBell = isStreamingSeg ? (options?.segIndex ?? 0) === 0 : true;
    const isFinalSeg =
      !isStreamingSeg || (options?.segIndex ?? 0) >= Math.max(1, options?.segCount ?? 1) - 1;
    const tailSec = isFinalSeg ? 0.22 : 0.08;

    const rendered = renderNeuralResonanceStereoPcm(dryPcm, {
      sampleRate: bufSampleRate,
      voice: effVoice,
      variant,
      timings: entry.timings,
      includeOpeningBell,
      tailSec,
    });

    const stereoBuf = ctx.createBuffer(2, Math.max(480, rendered.left.length), bufSampleRate);
    stereoBuf.getChannelData(0).set(rendered.left);
    stereoBuf.getChannelData(1).set(rendered.right);

    const out = { buffer: stereoBuf, durationSec: rendered.durationSec };
    if (!isStreamingSeg) {
      if (!entry.resonantBuffers) {
        entry.resonantBuffers = {};
      }
      entry.resonantBuffers[variant] = out;
    }
    return out;
  }

  private renderSingleSyllableModeBuffer(
    ctx: AudioContext,
    dryBuf: AudioBuffer,
    syllables: SyllableAnalysis[],
    voiceOverride?: SanskritVoiceGender
  ): AudioBuffer {
    const variant = getNeuralResonanceVariant(this.state.mode);
    if (!variant) {
      return dryBuf;
    }
    const dryPcm = dryBuf.getChannelData(0);
    const bufSampleRate = dryBuf.sampleRate || SAMPLE_RATE;
    const timings = this.buildProportionalTimings(syllables, dryBuf.duration);
    const rendered = renderNeuralResonanceStereoPcm(dryPcm, {
      sampleRate: bufSampleRate,
      voice: voiceOverride ?? this.state.voice,
      variant,
      timings,
      includeOpeningBell: false,
      tailSec: 0.14,
    });
    const stereoBuf = ctx.createBuffer(2, Math.max(480, rendered.left.length), bufSampleRate);
    stereoBuf.getChannelData(0).set(rendered.left);
    stereoBuf.getChannelData(1).set(rendered.right);
    return stereoBuf;
  }

  private decode16BitPcmWavToFloat32(wavBuf: ArrayBuffer): {
    pcm: Float32Array;
    sampleRate: number;
  } | null {
    if (wavBuf.byteLength < 44) return null;
    const view = new DataView(wavBuf);
    // 'RIFF' (0x46464952 LE) and 'WAVE' (0x45564157 LE)
    if (view.getUint32(0, true) !== 0x46464952 || view.getUint32(8, true) !== 0x45564157) {
      return null;
    }
    let offset = 12;
    let audioFormat = 0;
    let numChannels = 1;
    let sampleRate = SAMPLE_RATE;
    let bitsPerSample = 16;
    let dataOffset = -1;
    let dataByteLength = 0;

    while (offset + 8 <= wavBuf.byteLength) {
      const chunkId = view.getUint32(offset, true);
      const chunkSize = view.getUint32(offset + 4, true);
      if (chunkId === 0x20746d66 && offset + 24 <= wavBuf.byteLength) {
        // 'fmt '
        audioFormat = view.getUint16(offset + 8, true);
        numChannels = view.getUint16(offset + 10, true);
        sampleRate = view.getUint32(offset + 12, true);
        bitsPerSample = view.getUint16(offset + 22, true);
      } else if (chunkId === 0x61746164) {
        // 'data'
        dataOffset = offset + 8;
        dataByteLength = Math.min(chunkSize, wavBuf.byteLength - dataOffset);
        break;
      }
      offset += 8 + chunkSize + (chunkSize & 1);
    }

    if (
      audioFormat !== 1 ||
      bitsPerSample !== 16 ||
      numChannels < 1 ||
      sampleRate !== SAMPLE_RATE ||
      dataOffset < 0 ||
      dataByteLength < 2
    ) {
      return null;
    }

    const bytesPerFrame = numChannels * 2;
    const numFrames = Math.floor(dataByteLength / bytesPerFrame);
    const pcm = new Float32Array(numFrames);
    const inv = 1 / 32768;
    let bytePtr = dataOffset;
    if (numChannels === 1) {
      for (let i = 0; i < numFrames; i++) {
        pcm[i] = view.getInt16(bytePtr, true) * inv;
        bytePtr += 2;
      }
    } else {
      const chInv = inv / numChannels;
      for (let i = 0; i < numFrames; i++) {
        let sum = 0;
        for (let c = 0; c < numChannels; c++) {
          sum += view.getInt16(bytePtr, true);
          bytePtr += 2;
        }
        pcm[i] = sum * chInv;
      }
    }
    return { pcm, sampleRate };
  }

  /**
   * Proactively pre-synthesizes the first `maxCount` verses of the currently displayed Dhāraṇī
   * in the background Worker (without touching AudioContext prior to user gesture) so clicking
   * "Start" begins playback in < 5ms with zero cold-synthesis lag.
   */
  public prewarmVerses(
    verses: DharaniVerse[],
    maxCount = 3,
    options?: { preferTibetan?: boolean }
  ) {
    if (options && 'preferTibetan' in options) {
      this.preferTibetanPronunciation = Boolean(options.preferTibetan);
    }
    this.pendingPrewarmVerses = verses;
    if (
      typeof window === 'undefined' ||
      !isNeuralEngineMode(this.state.mode) ||
      this.state.isPlaying ||
      verses.length === 0
    ) {
      return;
    }

    const onnxReady = isBrowserOnnxReady(this.state.voice);
    if (!this.pythonBackendAvailable && !onnxReady) {
      // Ensure the in-browser ONNX neural model is loading immediately on entry;
      // once ready, prewarm verses locally in the Worker with zero remote API calls.
      void this.maybeWarmupBrowserOnnx(this.state.voice).then((ok) => {
        if (ok && !this.state.isPlaying && this.pendingPrewarmVerses === verses) {
          this.triggerPrewarmQueue(verses, maxCount);
        }
      });
      // Do not fire unsolicited remote /api/tts fetches on passive page load before user audio interaction.
      if (!this.hasUserAudioInteraction || !this.hfCloudApiAvailable) {
        return;
      }
    }

    if (this.prewarmDebounceTimer) {
      clearTimeout(this.prewarmDebounceTimer);
    }
    this.prewarmDebounceTimer = setTimeout(() => {
      this.prewarmDebounceTimer = null;
      if (!this.state.isPlaying && isNeuralEngineMode(this.state.mode)) {
        this.triggerPrewarmQueue(verses, maxCount);
      }
    }, 65);
  }

  /**
   * Pre-synthesizes an individual verse (e.g. on button hover/focus) for instant single-verse start.
   * Uses local Worker ONNX when ready, or Hugging Face Neural TTS API while ONNX is caching in background.
   */
  public prewarmSingleVerse(
    verse: DharaniVerse,
    options?: { preferTibetan?: boolean }
  ) {
    if (
      typeof window === 'undefined' ||
      !isNeuralEngineMode(this.state.mode) ||
      (!this.pythonBackendAvailable &&
        !this.hfCloudApiAvailable &&
        !isBrowserOnnxReady(this.state.voice))
    ) {
      return;
    }
    const useTib =
      options && 'preferTibetan' in options
        ? Boolean(options.preferTibetan)
        : this.preferTibetanPronunciation;
    const speakIast = getVerseSpeakableIast(verse, useTib);
    const cacheKey = `${speakIast}|${this.state.voice}|${this.state.rate.toFixed(2)}`;
    if (this.neuralVerseCache.has(cacheKey) || this.neuralInflightRequests.has(cacheKey)) {
      return;
    }
    const syls = analyzeSanskritProsody(speakIast);
    if (syls.length === 0) return;
    void this.fetchNeuralVitsVerseBuffer(this.audioCtx, speakIast, syls, undefined, 'low').catch(
      () => {}
    );
  }

  private abortPrewarmRequests(preserveKeys?: Set<string>) {
    if (this.prewarmDebounceTimer) {
      clearTimeout(this.prewarmDebounceTimer);
      this.prewarmDebounceTimer = null;
    }
    if (this.prewarmAbortController) {
      this.prewarmAbortController.abort();
      this.prewarmAbortController = null;
    }
    for (const [key, ctrl] of this.prewarmVerseControllers.entries()) {
      if (preserveKeys?.has(key)) {
        continue;
      }
      ctrl.abort();
      this.prewarmVerseControllers.delete(key);
    }
  }

  private triggerPrewarmQueue(verses: DharaniVerse[], maxCount: number) {
    const onnxReady = isBrowserOnnxReady(this.state.voice);
    if (!this.pythonBackendAvailable && !onnxReady) {
      void this.maybeWarmupBrowserOnnx(this.state.voice).then((ok) => {
        if (ok && !this.state.isPlaying && this.pendingPrewarmVerses === verses) {
          this.triggerPrewarmQueue(verses, maxCount);
        }
      });
      if (!this.hasUserAudioInteraction || !this.hfCloudApiAvailable) {
        return;
      }
    }

    // Once local ONNX / local FastAPI is ready, prewarm up to 4 verses locally so Play starts
    // with a deep RAM cushion and parallel workers stay ahead of real-time playback.
    // While ONNX is still loading after user audio interaction, prewarm up to 2 verses via API.
    const targetLocalCount = maxCount >= 3 ? Math.max(maxCount, 4) : maxCount;
    const effectiveCount =
      this.pythonBackendAvailable || onnxReady ? targetLocalCount : Math.min(maxCount, 2);
    const slice = verses.slice(0, effectiveCount);
    if (slice.length === 0) return;

    const voice = this.state.voice;
    const rate = this.state.rate;
    const sig = `${slice.map((v) => getVerseSpeakableIast(v, this.preferTibetanPronunciation)).join('||')}|${voice}|${rate.toFixed(2)}`;
    if (sig === this.lastPrewarmSignature) {
      return;
    }
    this.lastPrewarmSignature = sig;

    const keepKeys = new Set(slice.map((v) => `${getVerseSpeakableIast(v, this.preferTibetanPronunciation)}|${voice}|${rate.toFixed(2)}`));
    this.abortPrewarmRequests(keepKeys);
    if (this.prewarmVerseControllers.size === 0) {
      cancelLowPriorityBrowserOnnxTasks();
    }

    const ctrl = new AbortController();
    this.prewarmAbortController = ctrl;

    // Warm secondary Dedicated ONNX Workers from CacheStorage (0 extra network bytes) so
    // prewarm and continuous playback run concurrently across CPU cores.
    if (onnxReady && !this.pythonBackendAvailable && slice.length > 1) {
      warmSecondaryOnnxWorkers(voice);
    }

    const poolCap = Math.max(1, getBrowserOnnxPoolCapacity());
    const concurrency = Math.min(slice.length, Math.max(2, poolCap));
    void (async () => {
      let cursor = 0;
      const runSlot = async () => {
        while (cursor < slice.length) {
          if (ctrl.signal.aborted || this.state.isPlaying) break;
          const v = slice[cursor++];
          const key = `${getVerseSpeakableIast(v, this.preferTibetanPronunciation)}|${voice}|${rate.toFixed(2)}`;
          if (this.neuralVerseCache.has(key) || this.neuralInflightRequests.has(key)) continue;
          const syls = analyzeSanskritProsody(getVerseSpeakableIast(v, this.preferTibetanPronunciation));
          if (syls.length === 0) continue;
          const verseCtrl = new AbortController();
          this.prewarmVerseControllers.set(key, verseCtrl);
          try {
            const entry = await this.fetchNeuralVitsVerseBuffer(
              this.audioCtx,
              getVerseSpeakableIast(v, this.preferTibetanPronunciation),
              syls,
              verseCtrl.signal,
              'low',
              rate,
              voice
            );
            if (!this.state.isPlaying && entry.model) {
              this.state.activeModel = entry.model;
            }
          } catch {
            if (ctrl.signal.aborted || verseCtrl.signal.aborted) break;
          } finally {
            if (this.prewarmVerseControllers.get(key) === verseCtrl) {
              this.prewarmVerseControllers.delete(key);
            }
          }
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => runSlot()));
    })();
  }

  private getOrderedNeuralApiEndpoints(): Array<{
    tts: string;
    syllable: string;
    isLocalPython: boolean;
    isCloudflareProxy: boolean;
  }> {
    const list: Array<{
      tts: string;
      syllable: string;
      isLocalPython: boolean;
      isCloudflareProxy: boolean;
    }> = [];
    if (this.pythonBackendAvailable) {
      list.push({
        tts: AUDIO_API_ENDPOINTS.tts,
        syllable: AUDIO_API_ENDPOINTS.syllable,
        isLocalPython: true,
        isCloudflareProxy: false,
      });
    } else if (
      this.isCloudflareProxyEligibleOrigin() &&
      (this.cloudflareApiProxyAvailable || !this.healthProbed)
    ) {
      list.push({
        tts: AUDIO_API_ENDPOINTS.tts,
        syllable: AUDIO_API_ENDPOINTS.syllable,
        isLocalPython: false,
        isCloudflareProxy: true,
      });
    }
    if (HF_TTS_API_BASE_URL && HF_AUDIO_API_ENDPOINTS.tts !== AUDIO_API_ENDPOINTS.tts) {
      list.push({
        tts: HF_AUDIO_API_ENDPOINTS.tts,
        syllable: HF_AUDIO_API_ENDPOINTS.syllable,
        isLocalPython: false,
        isCloudflareProxy: false,
      });
    }
    return list;
  }

  private async requestNeuralTtsJsonFromApi(
    text: string,
    voice: SanskritVoiceGender,
    rate: number,
    signal?: AbortSignal,
    timeoutMs = 22_000
  ): Promise<Record<string, unknown> | null> {
    const endpoints = this.getOrderedNeuralApiEndpoints();
    for (const ep of endpoints) {
      const reqCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const onOuterAbort = () => reqCtrl?.abort();
      if (signal && reqCtrl) {
        if (signal.aborted) {
          reqCtrl.abort();
        } else {
          signal.addEventListener('abort', onOuterAbort, { once: true });
        }
      }
      const timeoutId =
        reqCtrl && timeoutMs > 0
          ? setTimeout(() => {
              reqCtrl.abort();
            }, timeoutMs)
          : null;

      try {
        const res = await edgeFetch(
          ep.tts,
          {
            method: 'POST',
            mode: 'cors',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text,
              script: 'auto',
              voice,
              rate,
              response_format: 'json',
            }),
            signal: reqCtrl ? reqCtrl.signal : signal,
          },
          { timeoutMs }
        );
        const ct = res.headers?.get?.('content-type') || '';
        if (res.ok && ct.includes('application/json')) {
          const json = (await res.json()) as Record<string, unknown>;
          if (typeof json.audioBase64Wav === 'string' && json.audioBase64Wav.length > 100) {
            if (ep.isLocalPython) {
              this.pythonBackendAvailable = true;
            } else if (ep.isCloudflareProxy) {
              this.cloudflareApiProxyAvailable = true;
              this.hfCloudApiAvailable = true;
            } else {
              this.hfCloudApiAvailable = true;
            }
            return json;
          }
        }
        if (ep.isLocalPython) {
          this.pythonBackendAvailable = false;
        } else if (ep.isCloudflareProxy) {
          this.cloudflareApiProxyAvailable = false;
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        if (ep.isLocalPython) {
          this.pythonBackendAvailable = false;
        } else if (ep.isCloudflareProxy) {
          this.cloudflareApiProxyAvailable = false;
        } else {
          this.hfCloudApiAvailable = false;
        }
      } finally {
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
        }
        if (signal && reqCtrl) {
          signal.removeEventListener('abort', onOuterAbort);
        }
      }
    }
    return null;
  }

  private async requestNeuralSyllableBufferFromApi(
    ctx: AudioContext,
    sylIast: string,
    voice: SanskritVoiceGender,
    rate: number,
    signal?: AbortSignal,
    timeoutMs = 15_000
  ): Promise<{ buffer: AudioBuffer; model: string } | null> {
    const endpoints = this.getOrderedNeuralApiEndpoints();
    for (const ep of endpoints) {
      const reqCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const onOuterAbort = () => reqCtrl?.abort();
      if (signal && reqCtrl) {
        if (signal.aborted) {
          reqCtrl.abort();
        } else {
          signal.addEventListener('abort', onOuterAbort, { once: true });
        }
      }
      const timeoutId =
        reqCtrl && timeoutMs > 0
          ? setTimeout(() => {
              reqCtrl.abort();
            }, timeoutMs)
          : null;

      try {
        const url = `${ep.syllable}${encodeURIComponent(sylIast)}?voice=${voice}&rate=${rate}&format=wav`;
        const res = await edgeFetch(
          url,
          {
            mode: 'cors',
            signal: reqCtrl ? reqCtrl.signal : signal,
          },
          { timeoutMs }
        );
        if (!res.ok) {
          if (ep.isLocalPython) {
            this.pythonBackendAvailable = false;
          } else if (ep.isCloudflareProxy) {
            this.cloudflareApiProxyAvailable = false;
          }
          continue;
        }
        const ct = res.headers?.get?.('content-type') || '';
        let wavArr: ArrayBuffer | null = null;
        let apiModel =
          voice === 'female'
            ? 'gnumanth/ninada:onnx/sa_female.onnx'
            : 'gnumanth/ninada:onnx/sa.onnx';

        if (ct.includes('audio')) {
          wavArr = await res.arrayBuffer();
        } else if (ct.includes('application/json')) {
          const json = (await res.json()) as Record<string, unknown>;
          if (typeof json.audioBase64Wav === 'string' && json.audioBase64Wav.length > 64) {
            wavArr = this.base64ToArrayBuffer(json.audioBase64Wav);
            if (typeof json.model === 'string' && json.model) {
              apiModel = json.model;
            }
          }
        }

        if (wavArr && wavArr.byteLength > 44) {
          if (ep.isLocalPython) {
            this.pythonBackendAvailable = true;
          } else if (ep.isCloudflareProxy) {
            this.cloudflareApiProxyAvailable = true;
            this.hfCloudApiAvailable = true;
          } else {
            this.hfCloudApiAvailable = true;
          }
          const fastWav = this.decode16BitPcmWavToFloat32(wavArr);
          if (fastWav) {
            const trimmed = trimSilenceAndShiftTimings(fastWav.pcm, fastWav.sampleRate || SAMPLE_RATE, []);
            const outBuf = ctx.createBuffer(
              1,
              Math.max(480, trimmed.pcm.length),
              fastWav.sampleRate || SAMPLE_RATE
            );
            outBuf.getChannelData(0).set(trimmed.pcm);
            return { buffer: outBuf, model: apiModel };
          }
          const decoded = await ctx.decodeAudioData(wavArr.slice(0));
          return { buffer: decoded, model: apiModel };
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        if (ep.isLocalPython) {
          this.pythonBackendAvailable = false;
        } else if (ep.isCloudflareProxy) {
          this.cloudflareApiProxyAvailable = false;
        } else {
          this.hfCloudApiAvailable = false;
        }
      } finally {
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
        }
        if (signal && reqCtrl) {
          signal.removeEventListener('abort', onOuterAbort);
        }
      }
    }
    return null;
  }

  /**
   * Play a single Sanskrit syllable or word with 48,000 Hz Neural VITS (`sa.onnx` / `sa_female.onnx`).
   * In `'neural-vits-48k'` mode:
   * - Uses Hugging Face Neural TTS API immediately on first visit while local ONNX caches in background.
   * - Uses cached Dedicated Worker ONNX once ready.
   * - Never falls back to non-neural formant synthesis.
   */
  public async playSingleSyllable(iastSyllable: string) {
    const cleanText = (iastSyllable || '').trim();
    if (!cleanText) return;
    this.hasUserAudioInteraction = true;

    const reqId = ++this.singleSyllableRequestId;
    this.stopSingleSyllableSource();
    if (this.state.error) {
      this.state.error = null;
      this.notify();
    }

    const singleCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.singleSyllableAbortController = singleCtrl;

    const prosody = analyzeSanskritProsody(cleanText);
    const syl =
      prosody[0] || {
        index: 1,
        iast: cleanText,
        devanagari: iastToDevanagari(cleanText),
        siddham: '',
        ipa: '',
        vowel: 'a',
        weight: 'guru' as const,
        matraCount: 2 as const,
        weightReasonZh: '',
        features: [],
        formantHz: { f1: 680, f2: 1220 },
      };

    if (this.state.mode === 'mandarin-phonetic-guide') {
      const enriched = enrichSyllablesWithPhonetics(prosody);
      const spokenZh =
        enriched.length > 0
          ? enriched.map((s) => s.modernZh).join('')
          : mapSyllableToChinesePhonetics(syl.iast).modernZh;
      this.speakUtteranceOnce(spokenZh.replace(/—/g, ''), 'zh-CN');
      return;
    }

    if (this.state.mode === 'indic-devanagari-tts') {
      this.speakUtteranceOnce(
        prosody.length > 1 ? iastToDevanagari(cleanText) : syl.devanagari,
        'hi-IN'
      );
      return;
    }

    let ctx: AudioContext;
    try {
      ctx = this.getAudioContext();
    } catch {
      this.state.error = '当前浏览器不支持 Web Audio 音频播放';
      this.notify();
      return;
    }

    const voice = this.state.voice;
    const rate = this.state.rate;

    const playSingleAfterResume = async (buf: AudioBuffer) => {
      if (reqId !== this.singleSyllableRequestId) return;
      await this.ensureAudioContextRunning(ctx, singleCtrl?.signal);
      if (reqId !== this.singleSyllableRequestId) return;
      this.playTrackedSingleSource(ctx, buf);
    };

    if (isProgrammaticEngineMode(this.state.mode)) {
      const prosodyStyle = getProgrammaticProsodyStyle(this.state.mode) ?? 'natural';
      const articSig = this.getArticulationCacheSig();
      const singleKey = `prog|${cleanText}|${voice}|${rate.toFixed(2)}|${this.state.mode}|${articSig}`;
      const cachedBuf = this.singleSyllableCache.get(singleKey);
      if (cachedBuf) {
        this.state.activeModel = this.formatActiveProgrammaticLabel(this.state.mode);
        this.state.activePlaybackSource = 'programmatic';
        this.notify();
        await playSingleAfterResume(cachedBuf);
        return;
      }

      const synth = await synthesizeProgrammaticSanskritAsync(
        cleanText,
        {
          voice,
          rate,
          prosodyStyle,
          articulation: this.state.articulation,
          isSingleSyllable: true,
          syllables: prosody.length > 0 ? prosody : [syl],
          includeOpeningBell: false,
        },
        singleKey,
        'high'
      );
      const chCount = synth.channels.length;
      const frameLen = Math.max(480, synth.channels[0]?.length ?? 0);
      const outBuf = ctx.createBuffer(chCount, frameLen, SAMPLE_RATE);
      for (let c = 0; c < chCount; c++) {
        outBuf.getChannelData(c).set(synth.channels[c]);
      }
      this.cacheSingleSyllableBuffer(singleKey, outBuf);
      this.state.activeModel = this.formatActiveProgrammaticLabel(this.state.mode);
      this.state.activePlaybackSource = 'programmatic';
      this.notify();
      await playSingleAfterResume(outBuf);
      return;
    }

    if (isNeuralEngineMode(this.state.mode)) {
      const targetSyllaList = prosody.length > 0 ? prosody : [syl];
      const dryKey = `${cleanText}|${voice}|${rate.toFixed(2)}|dry`;
      const singleKey = `${cleanText}|${voice}|${rate.toFixed(2)}|${this.state.mode}`;
      const cachedBuf = this.singleSyllableCache.get(singleKey);
      if (cachedBuf) {
        await playSingleAfterResume(cachedBuf);
        return;
      }

      const cachedDryBuf = this.singleSyllableCache.get(dryKey);
      if (cachedDryBuf) {
        const modeBuf = this.renderSingleSyllableModeBuffer(ctx, cachedDryBuf, targetSyllaList, voice);
        this.cacheSingleSyllableBuffer(singleKey, modeBuf);
        await playSingleAfterResume(modeBuf);
        return;
      }

      const onnxReadyNow = isBrowserOnnxReady(voice);
      if (!onnxReadyNow && !this.pythonBackendAvailable) {
        void this.maybeWarmupBrowserOnnx(voice);
      }

      let showedLoading = false;
      if (!onnxReadyNow && !this.state.isPlaying) {
        showedLoading = true;
        this.state.isLoadingAudio = true;
        this.notify();
      }

      try {
        // Multi-syllable word/phrase: delegate to fetchNeuralVitsVerseBuffer (HF API first if !onnxReady, Worker ONNX if ready)
        if (prosody.length > 1) {
          const neural = await this.fetchNeuralVitsVerseBuffer(
            ctx,
            cleanText,
            prosody,
            singleCtrl?.signal,
            'high',
            rate,
            voice
          );
          if (reqId !== this.singleSyllableRequestId) return;
          this.state.activeModel = this.formatActiveNeuralModelLabel(neural.model, this.state.mode);
          const dryBuf = this.materializeAudioBuffer(ctx, neural);
          this.cacheSingleSyllableBuffer(dryKey, dryBuf);
          const modeBuf = this.renderSingleSyllableModeBuffer(ctx, dryBuf, targetSyllaList, voice);
          this.cacheSingleSyllableBuffer(singleKey, modeBuf);
          await playSingleAfterResume(modeBuf);
          return;
        }

        const rawDevaKey = /[\u0900-\u097F]/.test(cleanText)
          ? cleanText.normalize('NFC')
          : (iastToDevanagari(cleanText) || cleanText).normalize('NFC');
        const apiQueryKey = /^(?:र\u094d[\u0915-\u0939]|[ङञण]\u094d[\u0915-\u0928])/u.test(rawDevaKey)
          ? `अ${rawDevaKey}`
          : rawDevaKey;

        // Use Cloud API ONLY while the local browser ONNX neural model is still loading
        // (or when connected to a true local Python backend); switch to local ONNX once ready.
        const preferApi = this.pythonBackendAvailable || !onnxReadyNow;
        if (preferApi) {
          const apiOut = await this.requestNeuralSyllableBufferFromApi(
            ctx,
            apiQueryKey,
            voice,
            rate,
            singleCtrl?.signal
          );
          if (apiOut) {
            if (reqId !== this.singleSyllableRequestId) return;
            this.state.activeModel = this.formatActiveNeuralModelLabel(
              apiOut.model,
              this.state.mode
            );
            this.cacheSingleSyllableBuffer(dryKey, apiOut.buffer);
            const modeBuf = this.renderSingleSyllableModeBuffer(
              ctx,
              apiOut.buffer,
              targetSyllaList,
              voice
            );
            this.cacheSingleSyllableBuffer(singleKey, modeBuf);
            await playSingleAfterResume(modeBuf);
            return;
          }
        }

        const wasmOut = await synthesizeWithBrowserOnnxVits(
          ctx,
          cleanText,
          voice,
          rate,
          true,
          'high',
          singleCtrl?.signal
        );
        if (reqId !== this.singleSyllableRequestId) return;
        this.state.activeModel = this.formatActiveNeuralModelLabel(wasmOut.model, this.state.mode);
        const trimmedSingle = trimSilenceAndShiftTimings(wasmOut.pcm48k, SAMPLE_RATE, []);
        const outBuf = ctx.createBuffer(
          1,
          Math.max(480, trimmedSingle.pcm.length),
          SAMPLE_RATE
        );
        outBuf.getChannelData(0).set(trimmedSingle.pcm);
        this.cacheSingleSyllableBuffer(dryKey, outBuf);
        const modeBuf = this.renderSingleSyllableModeBuffer(ctx, outBuf, targetSyllaList, voice);
        this.cacheSingleSyllableBuffer(singleKey, modeBuf);
        await playSingleAfterResume(modeBuf);
        return;
      } catch {
        if (singleCtrl?.signal.aborted || reqId !== this.singleSyllableRequestId) {
          return;
        }
        // If local ONNX failed unexpectedly, attempt cloud HF Neural API before giving up
        try {
          const fallbackDeva = /[\u0900-\u097F]/.test(cleanText)
            ? cleanText.normalize('NFC')
            : (iastToDevanagari(cleanText) || cleanText).normalize('NFC');
          const fallbackApiKey = /^(?:र\u094d[\u0915-\u0939]|[ङञण]\u094d[\u0915-\u0928])/u.test(fallbackDeva)
            ? `अ${fallbackDeva}`
            : fallbackDeva;
          const backupApi = await this.requestNeuralSyllableBufferFromApi(
            ctx,
            fallbackApiKey,
            voice,
            rate,
            singleCtrl?.signal
          );
          if (backupApi && reqId === this.singleSyllableRequestId) {
            this.state.activeModel = this.formatActiveNeuralModelLabel(
              backupApi.model,
              this.state.mode
            );
            this.cacheSingleSyllableBuffer(dryKey, backupApi.buffer);
            const modeBuf = this.renderSingleSyllableModeBuffer(
              ctx,
              backupApi.buffer,
              targetSyllaList,
              voice
            );
            this.cacheSingleSyllableBuffer(singleKey, modeBuf);
            await playSingleAfterResume(modeBuf);
          } else if (reqId === this.singleSyllableRequestId) {
            this.state.error = '单音节神经发音暂不可用，请稍后重试';
            this.notify();
          }
        } catch {
          if (reqId === this.singleSyllableRequestId && !singleCtrl?.signal.aborted) {
            this.state.error = '单音节神经发音暂不可用，请稍后重试';
            this.notify();
          }
        }
      } finally {
        if (this.singleSyllableAbortController === singleCtrl) {
          this.singleSyllableAbortController = null;
        }
        if (showedLoading && reqId === this.singleSyllableRequestId && !this.state.isPlaying) {
          this.state.isLoadingAudio = false;
          this.notify();
        }
      }
      return;
    }

    if (reqId !== this.singleSyllableRequestId) return;
    const { audioBuffer } = this.synthesizeContinuousVerseBuffer(
      ctx,
      prosody.length > 0 ? prosody : [syl],
      1.0,
      false
    );
    await playSingleAfterResume(audioBuffer);
  }

  /**
   * Recognition -> Synthesis Mutual Synergy Audition:
   * Synthesizes a crystal-clear zero-wait demonstration of a syllable or short phrase
   * whose articulation parameters (retroflexion, aspiration, breathiness, vowel length)
   * are automatically emphasized according to diagnosed `PronunciationIssue[]`.
   */
  public async playCoachingAudition(
    iastText: string,
    issues: readonly PronunciationIssue[] = [],
    rateOverride = 0.85
  ): Promise<void> {
    const cleanText = (iastText || '').trim();
    if (!cleanText) return;
    this.hasUserAudioInteraction = true;
    const reqId = ++this.singleSyllableRequestId;
    this.stopSingleSyllableSource();

    let ctx: AudioContext;
    try {
      ctx = this.getAudioContext();
    } catch {
      return;
    }

    const coachingCfg = buildCoachingArticulationForIssues(issues, this.state.articulation);
    const prosody = analyzeSanskritProsody(cleanText);
    const synth = await synthesizeProgrammaticSanskritAsync(
      cleanText,
      {
        voice: this.state.voice,
        rate: Math.max(0.6, Math.min(1.2, rateOverride)),
        prosodyStyle: 'natural',
        articulation: coachingCfg,
        isSingleSyllable: prosody.length <= 1,
        syllables: prosody.length > 0 ? prosody : undefined,
        includeOpeningBell: false,
      },
      `coach|${cleanText}|${this.state.voice}|${rateOverride.toFixed(2)}|${reqId}`,
      'high'
    );
    const ch0 = synth.channels[0] ?? new Float32Array(480);
    const outBuf = ctx.createBuffer(1, Math.max(480, ch0.length), SAMPLE_RATE);
    outBuf.getChannelData(0).set(ch0);

    if (reqId !== this.singleSyllableRequestId) return;
    await this.ensureAudioContextRunning(ctx);
    if (reqId !== this.singleSyllableRequestId) return;
    this.playTrackedSingleSource(ctx, outBuf);
  }

  /**
   * Seamlessly extends the active playback queue in-place when progressive full-text hydration
   * (e.g. ultra-long GRETIL scriptures expanding from 60 opening clauses to 8,708 clauses)
   * completes while audio is already playing — zero stutter, zero cutoff at verse 60.
   */
  public extendActiveVerses(entryId: string, nextVerses: DharaniVerse[]): boolean {
    const queue = this.activePlaybackQueue;
    if (
      !queue ||
      !this.state.isPlaying ||
      !entryId ||
      queue.entryId !== entryId ||
      nextVerses.length <= queue.verses.length
    ) {
      return false;
    }
    queue.verses = nextVerses;
    return true;
  }

  /**
   * Play a sequence of verses with hardware-clock synchronized syllable tracking.
   * Synchronously unlocks WebAudio inside user gestures, gracefully handles browser autoplay
   * blocks on QR-code landings (keeping verse audio warm in RAM for < 5ms tap-to-play),
   * and maintains a natural chanting breath cadence between verses.
   */
  public async playVerses(
    verses: DharaniVerse[],
    startVerseArrayIdx = 0,
    singleVerseOnly = false,
    options?: { fromAutoplay?: boolean; entryId?: string | null; preferTibetan?: boolean }
  ) {
    if (!options?.fromAutoplay) {
      this.hasUserAudioInteraction = true;
      this.activateMobilePlaybackAudioSession(true);
    }
    this.stop();
    this.preferTibetanPronunciation = Boolean(options?.preferTibetan);

    // Synchronously initialize/resume AudioContext within the caller's gesture stack (critical for Safari/iOS/WeChat)
    if (
      typeof window !== 'undefined' &&
      this.state.mode !== 'mandarin-phonetic-guide' &&
      this.state.mode !== 'indic-devanagari-tts'
    ) {
      try {
        this.getAudioContext();
      } catch {
        // ignore if AudioContext unavailable
      }
    }

    const firstTarget = verses[startVerseArrayIdx];
    const preservePrewarmKeys = new Set<string>();
    if (firstTarget && isNeuralEngineMode(this.state.mode)) {
      const keepCount = singleVerseOnly ? 1 : 4;
      const keepEnd = Math.min(verses.length, startVerseArrayIdx + keepCount);
      for (let k = startVerseArrayIdx; k < keepEnd; k++) {
        preservePrewarmKeys.add(
          `${getVerseSpeakableIast(verses[k], this.preferTibetanPronunciation)}|${this.state.voice}|${this.state.rate.toFixed(2)}`
        );
      }
    }
    this.abortPrewarmRequests(preservePrewarmKeys);

    if (firstTarget && isNeuralEngineMode(this.state.mode)) {
      const firstKey = `${getVerseSpeakableIast(firstTarget, this.preferTibetanPronunciation)}|${this.state.voice}|${this.state.rate.toFixed(2)}`;
      const existingInflight = this.neuralInflightRequests.get(firstKey);
      if (existingInflight?.signal?.aborted) {
        this.neuralInflightRequests.delete(firstKey);
      }
      if (!this.neuralVerseCache.has(firstKey) && !this.neuralInflightRequests.has(firstKey)) {
        cancelLowPriorityBrowserOnnxTasks();
      }
      if (!singleVerseOnly && !this.pythonBackendAvailable && isBrowserOnnxReady(this.state.voice)) {
        warmSecondaryOnnxWorkers(this.state.voice);
      }
    }

    const controller = new AbortController();
    this.abortController = controller;
    const playbackEntryId = options?.entryId ?? null;
    this.activePlaybackQueue = {
      controller,
      entryId: playbackEntryId,
      verses,
    };
    const getLiveVerses = () =>
      this.activePlaybackQueue?.controller === controller ? this.activePlaybackQueue.verses : verses;

    this.state.isPlaying = true;
    this.state.autoplayBlocked = false;
    this.state.completedNaturally = false;
    this.state.lastCompletedEntryId = null;
    this.state.error = null;
    this.state.currentEntryId = playbackEntryId;
    this.notify();

    // During QR-code autoplay fetch/warmup, attach a lightweight passive pre-unlock listener so
    // any early user touch or WeixinJSBridgeReady event unlocks AudioContext before the WAV arrives.
    let earlyPreUnlockCleanup: (() => void) | null = null;
    if (options?.fromAutoplay && typeof document !== 'undefined') {
      const docAny = document as Document & {
        addEventListener?: Document['addEventListener'];
        removeEventListener?: Document['removeEventListener'];
      };
      if (typeof docAny.addEventListener === 'function') {
        const trySilentResume = () => {
          try {
            this.activateMobilePlaybackAudioSession(true);
            const ctx = this.audioCtx ?? this.getAudioContext();
            if (ctx.state !== 'running') {
              void ctx.resume();
            }
          } catch {
            // ignore
          }
        };
        docAny.addEventListener('pointerdown', trySilentResume, { capture: true, passive: true });
        docAny.addEventListener('touchstart', trySilentResume, { capture: true, passive: true });
        docAny.addEventListener('click', trySilentResume, { capture: true, passive: true });
        docAny.addEventListener('WeixinJSBridgeReady', trySilentResume, { once: true });
        earlyPreUnlockCleanup = () => {
          docAny.removeEventListener?.('pointerdown', trySilentResume, { capture: true });
          docAny.removeEventListener?.('touchstart', trySilentResume, { capture: true });
          docAny.removeEventListener?.('click', trySilentResume, { capture: true });
          docAny.removeEventListener?.('WeixinJSBridgeReady', trySilentResume);
        };
      }
    }

    let blockedAtIdx: number | null = null;
    let playbackErrorMsg: string | null = null;
    let playedAudibleCount = 0;
    let finishedLoopCleanly = false;

    try {
      let idx = startVerseArrayIdx;
      while (idx < getLiveVerses().length && !controller.signal.aborted) {
        const liveVerses = getLiveVerses();
        const verse = liveVerses[idx];
        const verseSyls = analyzeSanskritProsody(getVerseSpeakableIast(verse, this.preferTibetanPronunciation));
        if (verseSyls.length === 0) {
          // Never spin rapidly through silent/empty verses or trigger spurious auto-advance
          const hasNextPlayable = liveVerses
            .slice(idx + 1)
            .some((v) => analyzeSanskritProsody(getVerseSpeakableIast(v, this.preferTibetanPronunciation)).length > 0);
          if (!hasNextPlayable) {
            break;
          }
          idx++;
          continue;
        }

        this.state.currentVerseIndex = verse.index;
        this.state.currentSyllableIndex = null;
        this.state.syllableProgress = 0;
        this.state.verseProgress = 0;
        this.notify();

        const upcomingVerses = !singleVerseOnly ? liveVerses.slice(idx + 1, idx + 7) : [];

        if (this.state.mode === 'mandarin-phonetic-guide') {
          await this.playVerseSpeechSynced(verse, 'zh-CN', controller.signal);
        } else if (this.state.mode === 'indic-devanagari-tts') {
          await this.playVerseSpeechSynced(verse, 'hi-IN', controller.signal);
        } else if (isProgrammaticEngineMode(this.state.mode)) {
          await this.playVerseProgrammaticBuffer(verse, controller.signal, upcomingVerses);
        } else if (isNeuralEngineMode(this.state.mode)) {
          await this.playVerseNeuralVitsBuffer(verse, controller.signal, upcomingVerses);
        } else {
          await this.playVerseHardwareBuffer(verse, controller.signal);
        }

        if (controller.signal.aborted) break;
        playedAudibleCount++;

        if (this.state.loopVerse) {
          await this.sleep(Math.max(160, Math.round(240 / this.state.rate)), controller.signal);
          continue;
        }
        if (singleVerseOnly) {
          break;
        }

        const postVerses = getLiveVerses();
        if (idx + 1 < postVerses.length) {
          const naturalBreathMs = Math.max(170, Math.min(420, Math.round(270 / this.state.rate)));
          if (isNeuralEngineMode(this.state.mode)) {
            // Overlap lookahead prefetch with the natural chanting breath pause so upcoming verses
            // finish warming while the listener breathes between sentences.
            this.prefetchUpcomingVerses(postVerses.slice(idx + 1, idx + 7), controller.signal);
            const nextKey = `${getVerseSpeakableIast(postVerses[idx + 1], this.preferTibetanPronunciation)}|${this.state.voice}|${this.state.rate.toFixed(2)}`;
            if (this.neuralVerseCache.has(nextKey)) {
              await this.sleep(naturalBreathMs, controller.signal);
            } else {
              // Wait at least a gentle minimum breath so uncached fetches still transition cleanly
              await this.sleep(Math.min(180, naturalBreathMs), controller.signal);
            }
          } else {
            await this.sleep(Math.max(140, Math.round(220 / this.state.rate)), controller.signal);
          }
        }
        idx++;
      }
      if (
        !controller.signal.aborted &&
        !singleVerseOnly &&
        playedAudibleCount > 0 &&
        idx >= getLiveVerses().length
      ) {
        finishedLoopCleanly = true;
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AutoplayBlockedError') {
        const curVerseNum = this.state.currentVerseIndex;
        const liveVerses = getLiveVerses();
        const foundIdx =
          curVerseNum !== null ? liveVerses.findIndex((v) => v.index === curVerseNum) : -1;
        blockedAtIdx = foundIdx >= 0 ? foundIdx : startVerseArrayIdx;
      } else if (
        !controller.signal.aborted &&
        !(err instanceof Error && (err.name === 'AbortError' || err.message === 'Aborted'))
      ) {
        playbackErrorMsg = '梵音神经合成服务暂不可用，请检查网络或稍后重试';
      }
    } finally {
      earlyPreUnlockCleanup?.();
      earlyPreUnlockCleanup = null;
      if (this.abortController === controller) {
        const finalVerses = getLiveVerses();
        if (blockedAtIdx !== null) {
          this.abortController = null;
          this.activePlaybackQueue = null;
          this.state.isPlaying = false;
          this.state.isLoadingAudio = false;
          this.state.autoplayBlocked = true;
          this.state.completedNaturally = false;
          this.state.lastCompletedEntryId = null;
          this.state.error = null;
          this.state.currentVerseIndex = finalVerses[blockedAtIdx]?.index ?? null;
          this.state.syllableProgress = 0;
          this.state.verseProgress = 0;
          this.notify();
          this.registerAutoplayUnlockListener(finalVerses, blockedAtIdx, singleVerseOnly);
        } else {
          this.stop(
            playbackErrorMsg,
            finishedLoopCleanly && !playbackErrorMsg
              ? { completedNaturally: true, entryId: playbackEntryId }
              : undefined
          );
        }
      }
    }
  }

  private base64ToArrayBuffer(b64: string): ArrayBuffer {
    const binary = window.atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  private buildProportionalTimings(
    syllables: SyllableAnalysis[],
    totalDurationSec: number,
    chunkSpans?: AcousticChunkSpan[]
  ): PlaybackSyllableTiming[] {
    if (syllables.length === 0) return [];
    const enriched = enrichSyllablesWithPhonetics(syllables);

    // If per-word or per-chunk acoustic spans are available from Browser ONNX VITS durations,
    // lock syllables directly onto their exact spoken windows [speechStartSec, speechEndSec].
    if (chunkSpans && chunkSpans.length > 0) {
      // 1. Exact 1-to-1 word-group alignment when chunkSpans matches prosody word/subword groups
      const wordGroups: Array<typeof enriched> = [];
      let lastGroupKey = '';
      for (const s of enriched) {
        const key =
          s.wordIndex !== undefined
            ? `${s.wordIndex}:${s.subwordIndex ?? 0}`
            : `syl:${s.index}`;
        if (wordGroups.length === 0 || key !== lastGroupKey) {
          wordGroups.push([s]);
          lastGroupKey = key;
        } else {
          wordGroups[wordGroups.length - 1].push(s);
        }
      }

      if (wordGroups.length === chunkSpans.length) {
        const exactTimings: PlaybackSyllableTiming[] = [];
        for (let gIdx = 0; gIdx < wordGroups.length; gIdx++) {
          const group = wordGroups[gIdx];
          const span = chunkSpans[gIdx];
          const groupMatras =
            group.reduce((acc, s) => acc + (s.weight === 'guru' ? 1.75 : 1.0), 0) || 1;
          const activeSpanSec = Math.max(0.045, span.speechEndSec - span.speechStartSec);
          let cursor = span.speechStartSec;
          for (const syl of group) {
            const w = syl.weight === 'guru' ? 1.75 : 1.0;
            const dur = (w / groupMatras) * activeSpanSec;
            exactTimings.push({
              syl,
              classicalZh: syl.classicalZh,
              modernZh: syl.modernZh,
              startSec: cursor,
              endSec: cursor + dur,
            });
            cursor += dur;
          }
        }
        if (exactTimings.length === enriched.length) {
          return exactTimings;
        }
      }

      // 2. Proportional alignment across chunkSpans when counts differ slightly
      const timings: PlaybackSyllableTiming[] = [];
      const totalChars = chunkSpans.reduce((acc, c) => acc + Math.max(1, c.charCount), 0) || 1;
      let sylCursor = 0;

      for (let cIdx = 0; cIdx < chunkSpans.length; cIdx++) {
        const span = chunkSpans[cIdx];
        const isLast = cIdx === chunkSpans.length - 1;
        const targetCount = isLast
          ? enriched.length - sylCursor
          : Math.max(
              1,
              Math.min(
                enriched.length - sylCursor - (chunkSpans.length - 1 - cIdx),
                Math.round((span.charCount / totalChars) * enriched.length)
              )
            );
        const chunkSyls = enriched.slice(sylCursor, sylCursor + Math.max(0, targetCount));
        sylCursor += chunkSyls.length;

        if (chunkSyls.length === 0) continue;

        const chunkMatras =
          chunkSyls.reduce((acc, s) => acc + (s.weight === 'guru' ? 1.75 : 1.0), 0) || 1;
        const activeSpanSec = Math.max(0.06, span.speechEndSec - span.speechStartSec);
        let cursor = span.speechStartSec;

        for (const syl of chunkSyls) {
          const w = syl.weight === 'guru' ? 1.75 : 1.0;
          const dur = (w / chunkMatras) * activeSpanSec;
          timings.push({
            syl,
            classicalZh: syl.classicalZh,
            modernZh: syl.modernZh,
            startSec: cursor,
            endSec: cursor + dur,
          });
          cursor += dur;
        }
      }

      if (timings.length === enriched.length) {
        return timings;
      }
    }

    const timings: PlaybackSyllableTiming[] = [];
    const leadSec = Math.min(0.05, totalDurationSec * 0.04);
    const tailSec = Math.min(0.08, totalDurationSec * 0.06);
    const activeDurationSec = Math.max(0.1, totalDurationSec - leadSec - tailSec);
    const totalMatras =
      enriched.reduce((acc, s) => acc + (s.weight === 'guru' ? 1.75 : 1.0), 0) || 1;
    let cursor = leadSec;
    for (const syl of enriched) {
      const w = syl.weight === 'guru' ? 1.75 : 1.0;
      const dur = (w / totalMatras) * activeDurationSec;
      timings.push({
        syl,
        classicalZh: syl.classicalZh,
        modernZh: syl.modernZh,
        startSec: cursor,
        endSec: cursor + dur,
      });
      cursor += dur;
    }
    return timings;
  }

  /**
   * Splits an uncached multi-word verse into a fast 1–2 word initial micro-segment (~120ms synthesis)
   * followed by balanced breath-segments so audio starts virtually instantaneously while the Worker
   * synthesizes the rest of the verse in the background.
   */
  private splitVerseIntoStreamingSegments(
    iastText: string,
    syllables: SyllableAnalysis[]
  ): Array<{ text: string; syllables: SyllableAnalysis[] }> {
    if (syllables.length <= 5 || iastText.trim().length <= 24) {
      return [{ text: iastText.trim(), syllables }];
    }

    const tokens = iastText.trim().split(/\s+/).filter(Boolean);
    if (tokens.length <= 2) {
      return [{ text: iastText.trim(), syllables }];
    }

    const segments: Array<{ text: string; syllables: SyllableAnalysis[] }> = [];
    let curWords: string[] = [];
    let curSylCount = 0;
    let sylCursor = 0;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const tokSylLen = analyzeProsodyLight(tok).length;
      const isFirstSegment = segments.length === 0;
      const maxWords = isFirstSegment ? 2 : 4;
      const maxSyls = isFirstSegment ? 5 : 10;

      if (
        curWords.length >= maxWords ||
        (curWords.length > 0 && curSylCount + tokSylLen > maxSyls)
      ) {
        const segSyls = syllables.slice(sylCursor, sylCursor + curSylCount);
        if (segSyls.length > 0) {
          segments.push({
            text: curWords.join(' '),
            syllables: segSyls,
          });
          sylCursor += segSyls.length;
        }
        curWords = [tok];
        curSylCount = tokSylLen;
      } else {
        curWords.push(tok);
        curSylCount += tokSylLen;
      }
    }

    if (curWords.length > 0 || sylCursor < syllables.length) {
      const remainingSyls = syllables.slice(sylCursor);
      if (remainingSyls.length > 0) {
        segments.push({
          text: curWords.join(' ') || remainingSyls.map((s) => s.iast).join(' '),
          syllables: remainingSyls,
        });
      } else if (segments.length > 0 && curWords.length > 0) {
        segments[segments.length - 1].text += ' ' + curWords.join(' ');
      }
    }

    return segments.length > 0 ? segments : [{ text: iastText.trim(), syllables }];
  }

  /**
   * Fetches and decodes 48,000 Hz Native Classical Sanskrit Neural VITS audio (`sa.onnx` / `sa_female.onnx`):
   * - On first visit while local Browser ONNX is still caching in the background (`!isBrowserOnnxReady`),
   *   fetches immediately from the Hugging Face Neural TTS API (`POST /api/tts`).
   * - Once local Browser ONNX is cached and ready (`isBrowserOnnxReady`), synthesizes locally in the
   *   Dedicated Web Worker with 0ms network latency (falling over to HF Neural API only if Worker throws).
   */
  private async fetchNeuralVitsVerseBuffer(
    ctx: AudioContext | null,
    iastText: string,
    syllables: SyllableAnalysis[],
    signal?: AbortSignal,
    priority: 'high' | 'low' = 'high',
    rateOverride?: number,
    voiceOverride?: SanskritVoiceGender,
    skipPersistentWrite = false
  ): Promise<CachedNeuralVerse> {
    const voice = voiceOverride ?? this.state.voice;
    const rate = typeof rateOverride === 'number' && rateOverride > 0 ? rateOverride : this.state.rate;
    const cacheKey = `${iastText.trim()}|${voice}|${rate.toFixed(2)}`;

    const cached = this.neuralVerseCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const inflight = this.neuralInflightRequests.get(cacheKey);
    if (inflight) {
      if (inflight.signal?.aborted) {
        // Evict doomed aborted prewarm/stale request immediately so Play starts fresh!
        this.neuralInflightRequests.delete(cacheKey);
      } else {
        try {
          if (!signal) {
            return await inflight.promise;
          }
          return await new Promise<CachedNeuralVerse>((resolve, reject) => {
            if (signal.aborted) {
              reject(new Error('Aborted'));
              return;
            }
            const onCallerAbort = () => reject(new Error('Aborted'));
            signal.addEventListener('abort', onCallerAbort, { once: true });
            inflight.promise.then(
              (val) => {
                signal.removeEventListener('abort', onCallerAbort);
                resolve(val);
              },
              (err) => {
                signal.removeEventListener('abort', onCallerAbort);
                reject(err);
              }
            );
          });
        } catch (err) {
          if (signal?.aborted) {
            throw err;
          }
          // Shared prewarm request was aborted or failed while our caller is still active: fall through to fresh fetch
          if (this.neuralInflightRequests.get(cacheKey) === inflight) {
            this.neuralInflightRequests.delete(cacheKey);
          }
        }
      }
    }

    const promise = (async (): Promise<CachedNeuralVerse> => {
      // Check persistent CacheStorage (survives page reloads with <2ms latency, 0 network/ONNX cost)
      const persisted = await this.readPersistentNeuralVerseCache(ctx, cacheKey, syllables);
      if (persisted) {
        return persisted;
      }
      if (signal?.aborted) {
        throw new Error('Aborted');
      }

      const onnxReadyNow = isBrowserOnnxReady(voice);
      if (!onnxReadyNow && !this.pythonBackendAvailable) {
        void this.maybeWarmupBrowserOnnx(voice);
      }

      let data: Record<string, unknown> | null = null;
      let rawPcm48k: Float32Array | null = null;
      let decodedBuffer: AudioBuffer | undefined;
      let rawDurationSec = 0;
      let serverTimings: Array<{ index: number; startMs: number; endMs: number }> = [];
      let wasmChunkSpans: AcousticChunkSpan[] | undefined;
      let modelOverride: string | null = null;

      // Use Cloud API ONLY while the local browser ONNX neural model has not finished loading
      // (or when a true local Python server is running on localhost); once ready, run ONNX locally.
      const preferApiFirst = this.pythonBackendAvailable || !onnxReadyNow;
      if (preferApiFirst) {
        if (priority === 'high' && !this.pythonBackendAvailable) {
          this.state.activePlaybackSource = 'api';
          this.notify();
        }
        data = await this.requestNeuralTtsJsonFromApi(iastText, voice, rate, signal);
      }

      if (!data) {
        try {
          if (priority === 'high') {
            this.state.activePlaybackSource = 'local-onnx';
            this.notify();
          }
          const wasmRes = await synthesizePcmWithBrowserOnnxVits(
            iastText,
            voice,
            rate,
            syllables.length <= 1,
            priority,
            signal
          );
          rawPcm48k = wasmRes.pcm48k;
          rawDurationSec = wasmRes.durationSec;
          modelOverride = wasmRes.model;
          wasmChunkSpans = wasmRes.chunkSpans;
        } catch (wasmErr) {
          if (signal?.aborted) throw wasmErr;
          // If local Worker ONNX threw while ready, fall over to Hugging Face Neural API
          if (!preferApiFirst) {
            if (priority === 'high' && !this.pythonBackendAvailable) {
              this.state.activePlaybackSource = 'api';
              this.notify();
            }
            data = await this.requestNeuralTtsJsonFromApi(iastText, voice, rate, signal);
          }
          if (!data) {
            throw wasmErr;
          }
        }
      }

      if (data) {
        const b64 = String(data.audioBase64Wav || '');
        const wavArrayBuffer = this.base64ToArrayBuffer(b64);
        const fastWav = this.decode16BitPcmWavToFloat32(wavArrayBuffer);
        if (fastWav) {
          rawPcm48k = fastWav.pcm;
          rawDurationSec = rawPcm48k.length / (fastWav.sampleRate || SAMPLE_RATE);
        } else {
          const targetCtx = ctx || this.getAudioContext();
          decodedBuffer = await targetCtx.decodeAudioData(wavArrayBuffer.slice(0));
          rawDurationSec = decodedBuffer.duration || Number(data.durationSec) || 1.0;
          if (decodedBuffer.sampleRate === SAMPLE_RATE && decodedBuffer.numberOfChannels >= 1) {
            rawPcm48k = new Float32Array(decodedBuffer.getChannelData(0));
            decodedBuffer = undefined;
          }
        }
        if (Array.isArray(data.syllableTimings)) {
          serverTimings = data.syllableTimings as Array<{
            index: number;
            startMs: number;
            endMs: number;
          }>;
        }
      }

      let timings: PlaybackSyllableTiming[] = [];
      const enriched = enrichSyllablesWithPhonetics(syllables);
      const hasExternalTimings =
        (serverTimings.length > 0 && enriched.length > 0) ||
        Boolean(wasmChunkSpans && wasmChunkSpans.length > 0);

      if (serverTimings.length === enriched.length && enriched.length > 0) {
        for (let i = 0; i < enriched.length; i++) {
          const syl = enriched[i];
          const st = serverTimings[i];
          timings.push({
            syl,
            classicalZh: syl.classicalZh,
            modernZh: syl.modernZh,
            startSec: Math.max(0, (st.startMs || 0) / 1000),
            endSec: Math.min(rawDurationSec, Math.max(0.04, (st.endMs || 100) / 1000)),
          });
        }
      } else if (serverTimings.length > 0 && enriched.length > 0) {
        const firstStartSec = Math.max(0, (serverTimings[0].startMs || 0) / 1000);
        const lastEndSec = Math.min(
          rawDurationSec,
          Math.max(
            firstStartSec + 0.1,
            (serverTimings[serverTimings.length - 1].endMs || rawDurationSec * 1000) / 1000
          )
        );
        const activeSpanSec = Math.max(0.15, lastEndSec - firstStartSec);
        const totalMatras = enriched.reduce(
          (acc, s) => acc + (s.weight === 'guru' ? 1.85 : 1.0),
          0
        );

        let cursor = firstStartSec;
        for (let i = 0; i < enriched.length; i++) {
          const syl = enriched[i];
          const w = syl.weight === 'guru' ? 1.85 : 1.0;
          const dur = (w / totalMatras) * activeSpanSec;
          timings.push({
            syl,
            classicalZh: syl.classicalZh,
            modernZh: syl.modernZh,
            startSec: cursor,
            endSec: cursor + dur,
          });
          cursor += dur;
        }
      } else if (wasmChunkSpans && wasmChunkSpans.length > 0) {
        timings = this.buildProportionalTimings(syllables, rawDurationSec, wasmChunkSpans);
      }

      let finalPcm48k = rawPcm48k;
      let totalDurationSec = rawDurationSec;

      if (finalPcm48k) {
        const trimmed = trimSilenceAndShiftTimings(
          finalPcm48k,
          SAMPLE_RATE,
          hasExternalTimings ? timings : []
        );
        finalPcm48k = trimmed.pcm;
        totalDurationSec = trimmed.durationSec;
        timings = hasExternalTimings
          ? trimmed.timings
          : this.buildProportionalTimings(syllables, totalDurationSec);
      } else if (!hasExternalTimings) {
        timings = this.buildProportionalTimings(syllables, totalDurationSec);
      }

      const pcmForPersistence = finalPcm48k;
      let audioBuffer = decodedBuffer;
      if (!audioBuffer && ctx && finalPcm48k) {
        audioBuffer = ctx.createBuffer(1, Math.max(480, finalPcm48k.length), SAMPLE_RATE);
        audioBuffer.getChannelData(0).set(finalPcm48k);
        finalPcm48k = null;
      }

      const modelStr = String(
        data?.model ||
          modelOverride ||
          (voice === 'female'
            ? 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa_female.onnx'
            : 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx')
      );

      const entry: CachedNeuralVerse = {
        audioBuffer,
        pcm48k: finalPcm48k || undefined,
        timings,
        totalDurationSec,
        model: modelStr,
        source: data && !this.pythonBackendAvailable ? 'api' : 'local-onnx',
      };

      this.storeInNeuralVerseCache(cacheKey, entry);
      if (!skipPersistentWrite) {
        void this.writePersistentNeuralVerseCache(cacheKey, pcmForPersistence, entry);
      }
      return entry;
    })();

    const inflightEntry = { promise, signal };
    this.neuralInflightRequests.set(cacheKey, inflightEntry);
    try {
      return await promise;
    } finally {
      if (this.neuralInflightRequests.get(cacheKey) === inflightEntry) {
        this.neuralInflightRequests.delete(cacheKey);
      }
    }
  }

  private storeInNeuralVerseCache(cacheKey: string, entry: CachedNeuralVerse) {
    if (this.neuralVerseCache.size >= 120) {
      const oldestKey = this.neuralVerseCache.keys().next().value;
      if (oldestKey) this.neuralVerseCache.delete(oldestKey);
    }
    this.neuralVerseCache.set(cacheKey, entry);
  }

  /**
   * Sliding-window lookahead prefetch across Local Worker ONNX, Local FastAPI, and Hugging Face Neural TTS API!
   * Upcoming verses finish synthesizing well before the current verse ends, guaranteeing smooth transitions.
   */
  private prefetchUpcomingVerses(upcomingVerses: DharaniVerse[], signal?: AbortSignal) {
    if (!upcomingVerses || upcomingVerses.length === 0 || signal?.aborted) return;
    if (
      !this.pythonBackendAvailable &&
      !this.hfCloudApiAvailable &&
      !isBrowserOnnxReady(this.state.voice)
    ) {
      return;
    }

    const voice = this.state.voice;
    const rate = this.state.rate;
    const onnxReady = isBrowserOnnxReady(voice);
    if (onnxReady && !this.pythonBackendAvailable && upcomingVerses.length > 1) {
      warmSecondaryOnnxWorkers(voice);
    }
    const targets =
      this.pythonBackendAvailable || onnxReady
        ? upcomingVerses
        : upcomingVerses.slice(0, 4);
    const poolCap = Math.max(1, getBrowserOnnxPoolCapacity());
    const concurrency = this.pythonBackendAvailable
      ? 1
      : onnxReady
        ? Math.min(targets.length, poolCap)
        : Math.min(2, targets.length);

    void (async () => {
      let cursor = 0;
      const runSlot = async () => {
        while (cursor < targets.length) {
          if (signal?.aborted || !this.state.isPlaying) break;
          const nextVerse = targets[cursor++];
          const nextSpeakIast = getVerseSpeakableIast(nextVerse, this.preferTibetanPronunciation);
          if (!nextSpeakIast) continue;
          const fullKey = `${nextSpeakIast}|${voice}|${rate.toFixed(2)}`;
          if (this.neuralVerseCache.has(fullKey) || this.neuralInflightRequests.has(fullKey)) {
            continue;
          }
          const nextSyls = analyzeSanskritProsody(nextSpeakIast);
          if (nextSyls.length === 0) continue;
          try {
            await this.fetchNeuralVitsVerseBuffer(
              this.audioCtx,
              nextSpeakIast,
              nextSyls,
              signal,
              'low',
              rate,
              voice
            );
          } catch {
            if (signal?.aborted) break;
          }
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => runSlot()));
    })();
  }

  private createAutoplayBlockedError(): Error {
    const err = new Error('AudioContext suspended by browser autoplay policy');
    err.name = 'AutoplayBlockedError';
    return err;
  }

  /**
   * Plays an uncached multi-word verse via First-Clause Instant Streaming:
   * Synthesizes Segment 0 first with zero lock contention and begins hardware audio playback immediately
   * while pipelining remaining segments sequentially and scheduling them via `source.start(when)`.
   */
  private async playVerseNeuralStreaming(
    ctx: AudioContext,
    verse: DharaniVerse,
    segments: Array<{ text: string; syllables: SyllableAnalysis[] }>,
    signal: AbortSignal,
    upcomingVerses: DharaniVerse[]
  ): Promise<void> {
    // Snapshot voice & rate across all segments of this verse so mid-verse UI toggles
    // never stitch male + female segments into a corrupted cached entry.
    const streamVoice = this.state.voice;
    const streamRate = this.state.rate;

    this.state.isLoadingAudio = true;
    this.notify();

    let firstSeg: CachedNeuralVerse;
    try {
      firstSeg = await this.fetchNeuralVitsVerseBuffer(
        ctx,
        segments[0].text,
        segments[0].syllables,
        signal,
        'high',
        streamRate,
        streamVoice
      );
    } catch (err) {
      this.state.isLoadingAudio = false;
      this.notify();
      throw err;
    }

    this.state.isLoadingAudio = false;
    this.state.activeModel = this.formatActiveNeuralModelLabel(firstSeg.model, this.state.mode);
    this.state.activePlaybackSource =
      firstSeg.source ?? (isBrowserOnnxReady(streamVoice) ? 'local-onnx' : 'api');
    this.state.backendOnline = true;
    this.notify();

    if (signal.aborted) {
      throw new Error('Aborted');
    }

    const isRunning = await this.ensureAudioContextRunning(ctx, signal);
    if (signal.aborted) {
      throw new Error('Aborted');
    }
    if (!isRunning) {
      throw this.createAutoplayBlockedError();
    }

    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error('Aborted'));
        return;
      }

      let settled = false;
      let allSegmentsScheduled = false;
      let endTimer: ReturnType<typeof setTimeout> | null = null;
      let stallWatchdog: ReturnType<typeof setTimeout> | null = null;
      const resolvedSegments: Array<{
        entry: CachedNeuralVerse;
        offsetSec: number;
      }> = [];

      const liveTimings: PlaybackSyllableTiming[] = [];
      const initialCtxTime = ctx.currentTime;
      const verseStartTime = initialCtxTime + 0.006;
      const interSegGapSec = 0.06 / streamRate;
      let nextHardwareStartSec = verseStartTime;
      let liveTotalDurationSec = Math.max(
        firstSeg.totalDurationSec * segments.length * 0.85,
        firstSeg.totalDurationSec
      );
      let finalEndHardwareTime = verseStartTime + firstSeg.totalDurationSec;

      const scheduleSegment = (segEntry: CachedNeuralVerse, segIdx: number) => {
        const { buffer: buf, durationSec: segPlayDurSec } = this.materializeVersePlaybackBuffer(
          ctx,
          segEntry,
          {
            isStreamingSegment: true,
            segIndex: segIdx,
            segCount: segments.length,
            voiceOverride: streamVoice,
          }
        );
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        this.scheduledStreamingSources.add(src);
        this.activeSourceNode = src;

        const segStart = Math.max(ctx.currentTime + 0.004, nextHardwareStartSec);
        const offsetFromVerseStart = segStart - verseStartTime;

        for (const t of segEntry.timings) {
          liveTimings.push({
            ...t,
            startSec: offsetFromVerseStart + t.startSec,
            endSec: offsetFromVerseStart + t.endSec,
          });
        }
        resolvedSegments.push({ entry: segEntry, offsetSec: offsetFromVerseStart });

        const effectiveSegPlayDur = Math.max(buf.duration || 0, segPlayDurSec);
        finalEndHardwareTime = Math.max(finalEndHardwareTime, segStart + effectiveSegPlayDur);
        nextHardwareStartSec = segStart + segEntry.totalDurationSec + interSegGapSec;

        src.onended = () => {
          src.onended = null;
          try {
            src.disconnect();
          } catch {
            // ignore
          }
          this.scheduledStreamingSources.delete(src);
          if (this.activeSourceNode === src) {
            this.activeSourceNode = null;
          }
          if (allSegmentsScheduled && this.scheduledStreamingSources.size === 0) {
            finishCleanly();
          }
        };

        src.start(segStart);
      };

      const cleanup = () => {
        if (endTimer !== null) {
          clearTimeout(endTimer);
          endTimer = null;
        }
        if (stallWatchdog !== null) {
          clearTimeout(stallWatchdog);
          stallWatchdog = null;
        }
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        signal.removeEventListener('abort', onAbort);
      };

      if (firstSeg.totalDurationSec > 0.25) {
        stallWatchdog = setTimeout(() => {
          if (settled || signal.aborted) return;
          if (ctx.currentTime <= initialCtxTime + 0.001) {
            settled = true;
            cleanup();
            for (const s of this.scheduledStreamingSources) {
              try {
                s.onended = null;
                s.stop();
                s.disconnect();
              } catch {
                // ignore
              }
            }
            this.scheduledStreamingSources.clear();
            reject(this.createAutoplayBlockedError());
          }
        }, 750);
      }

      const cacheFullStitchedVerse = () => {
        if (resolvedSegments.length !== segments.length) return;
        const fullKey = `${getVerseSpeakableIast(verse, this.preferTibetanPronunciation)}|${streamVoice}|${streamRate.toFixed(2)}`;
        if (this.neuralVerseCache.has(fullKey)) return;

        // Stitch segments tightly with uniform interSegGapSec so cached replays never bake in network stalls
        const cleanOffsets: number[] = [];
        let cursorSec = 0;
        for (let i = 0; i < resolvedSegments.length; i++) {
          cleanOffsets.push(cursorSec);
          cursorSec += resolvedSegments[i].entry.totalDurationSec;
          if (i < resolvedSegments.length - 1) {
            cursorSec += interSegGapSec;
          }
        }
        const totalFrames = Math.max(480, Math.ceil(cursorSec * SAMPLE_RATE));
        const stitchedBuf = ctx.createBuffer(1, totalFrames, SAMPLE_RATE);
        const dst = stitchedBuf.getChannelData(0);
        const stitchedTimings: PlaybackSyllableTiming[] = [];

        for (let i = 0; i < resolvedSegments.length; i++) {
          const item = resolvedSegments[i];
          const segOffset = cleanOffsets[i];
          const b = this.materializeAudioBuffer(ctx, item.entry);
          const ch = b.getChannelData(0);
          const dstStart = Math.min(totalFrames, Math.max(0, Math.round(segOffset * SAMPLE_RATE)));
          const copyLen = Math.min(ch.length, totalFrames - dstStart);
          if (copyLen > 0) {
            dst.set(ch.subarray(0, copyLen), dstStart);
          }
          for (const t of item.entry.timings) {
            stitchedTimings.push({
              ...t,
              startSec: segOffset + t.startSec,
              endSec: segOffset + t.endSec,
            });
          }
        }
        const stitchedEntry: CachedNeuralVerse = {
          audioBuffer: stitchedBuf,
          timings: stitchedTimings,
          totalDurationSec: totalFrames / SAMPLE_RATE,
          model: firstSeg.model,
        };
        this.storeInNeuralVerseCache(fullKey, stitchedEntry);
        void this.writePersistentNeuralVerseCache(fullKey, dst, stitchedEntry);
      };

      const finishCleanly = () => {
        if (settled) return;
        settled = true;
        cleanup();
        cacheFullStitchedVerse();
        this.state.verseProgress = 1;
        this.notifyProgress();
        resolve();
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        for (const s of this.scheduledStreamingSources) {
          try {
            s.onended = null;
            s.stop();
            s.disconnect();
          } catch {
            // ignore
          }
        }
        this.scheduledStreamingSources.clear();
        reject(new Error('Aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });

      // Schedule Segment 0 immediately!
      scheduleSegment(firstSeg, 0);

      if (liveTimings.length > 0) {
        const first = liveTimings[0];
        this.state.currentSyllableIndex = first.syl.index;
        this.state.currentSyllableInfo = first.syl;
        this.state.currentSyllableClassicalZh = first.classicalZh;
        this.state.currentSyllableModernZh = first.modernZh;
        this.state.syllableProgress = 0;
        this.state.verseProgress = 0;
        this.notify();
      }

      // Pipeline Segments 1..K with concurrency=2 (with 1 retry) while scheduling strictly in order 1..K
      void (async () => {
        const remainingCount = segments.length - 1;
        if (remainingCount > 0) {
          const concurrency = Math.min(2, remainingCount);
          const readySegs = new Map<number, CachedNeuralVerse | null>();
          let nextToFetch = 1;
          let nextToSchedule = 1;

          const flushReadyInOrder = () => {
            while (!settled && !signal.aborted && readySegs.has(nextToSchedule)) {
              const segIdx = nextToSchedule++;
              const seg = readySegs.get(segIdx) ?? null;
              readySegs.delete(segIdx);
              if (!seg) continue;
              scheduleSegment(seg, segIdx);
              const doneFrac = (segIdx + 1) / segments.length;
              const currentSpan = finalEndHardwareTime - verseStartTime;
              liveTotalDurationSec = Math.max(currentSpan, currentSpan / doneFrac);
            }
          };

          const runSlot = async () => {
            while (!settled && !signal.aborted) {
              const segIdx = nextToFetch++;
              if (segIdx >= segments.length) break;
              let seg: CachedNeuralVerse | null = null;
              for (let attempt = 0; attempt < 2; attempt++) {
                try {
                  seg = await this.fetchNeuralVitsVerseBuffer(
                    ctx,
                    segments[segIdx].text,
                    segments[segIdx].syllables,
                    signal,
                    'high',
                    streamRate,
                    streamVoice
                  );
                  break;
                } catch {
                  if (settled || signal.aborted) return;
                }
              }
              if (settled || signal.aborted) return;
              readySegs.set(segIdx, seg);
              flushReadyInOrder();
            }
          };

          await Promise.all(Array.from({ length: concurrency }, () => runSlot()));
          flushReadyInOrder();
        }
        if (settled || signal.aborted) return;
        allSegmentsScheduled = true;
        this.prefetchUpcomingVerses(upcomingVerses, signal);
        liveTotalDurationSec = Math.max(0.05, finalEndHardwareTime - verseStartTime);
        const remainingMs = Math.max(0, (finalEndHardwareTime - ctx.currentTime) * 1000);
        endTimer = setTimeout(() => {
          if (ctx.state === 'running' && ctx.currentTime >= finalEndHardwareTime - 0.008) {
            finishCleanly();
          }
        }, Math.ceil(remainingMs) + 12);
        if (this.scheduledStreamingSources.size === 0 && ctx.currentTime >= finalEndHardwareTime) {
          finishCleanly();
        }
      })();

      let lastNotifyElapsed = -1;
      let timingCursor = 0;
      const updateFrame = () => {
        if (settled || signal.aborted) return;
        const elapsed = Math.max(0, ctx.currentTime - verseStartTime);
        const verseProg = Math.min(1, Math.max(0, elapsed / Math.max(0.1, liveTotalDurationSec)));

        // O(1) amortized advancing cursor over monotonically sorted liveTimings
        const tLen = liveTimings.length;
        let activeTiming: PlaybackSyllableTiming | undefined;
        if (tLen > 0) {
          if (timingCursor >= tLen) timingCursor = tLen - 1;
          while (timingCursor > 0 && elapsed < liveTimings[timingCursor].startSec) {
            timingCursor--;
          }
          while (timingCursor + 1 < tLen && elapsed > liveTimings[timingCursor].endSec) {
            if (elapsed < liveTimings[timingCursor + 1].startSec) {
              break;
            }
            timingCursor++;
          }
          activeTiming = liveTimings[timingCursor];
        }

        if (activeTiming) {
          const sylDur = Math.max(0.04, activeTiming.endSec - activeTiming.startSec);
          const sylProg = Math.min(1, Math.max(0, (elapsed - activeTiming.startSec) / sylDur));
          const changedSyl = this.state.currentSyllableIndex !== activeTiming.syl.index;

          this.state.currentSyllableIndex = activeTiming.syl.index;
          this.state.currentSyllableInfo = activeTiming.syl;
          this.state.currentSyllableClassicalZh = activeTiming.classicalZh;
          this.state.currentSyllableModernZh = activeTiming.modernZh;
          this.state.syllableProgress = sylProg;
          this.state.verseProgress = verseProg;

          if (changedSyl) {
            lastNotifyElapsed = elapsed;
            this.notify();
          } else if (elapsed - lastNotifyElapsed >= 0.05) {
            lastNotifyElapsed = elapsed;
            this.notifyProgress();
          }
        }

        if (allSegmentsScheduled && ctx.state === 'running' && ctx.currentTime >= finalEndHardwareTime) {
          finishCleanly();
          return;
        }

        this.rafId = requestAnimationFrame(updateFrame);
      };

      this.rafId = requestAnimationFrame(updateFrame);
    });
  }

  /**
   * Plays a verse using the real 48,000 Hz ONNX Neural VITS engine (dry or with Sa-tonic Hall / Vedic Chant resonance):
   * - Uses Hugging Face Neural TTS API (`POST /api/tts`) immediately on first visit while
   *   local Browser ONNX caches in the background.
   * - Uses Dedicated Worker ONNX locally once cached & ready.
   * - Zero fallback to non-neural formant synthesis!
   */
  private async playVerseNeuralVitsBuffer(
    verse: DharaniVerse,
    signal: AbortSignal,
    upcomingVerses: DharaniVerse[] = []
  ): Promise<void> {
    if (signal.aborted) {
      throw new Error('Aborted');
    }

    const syllables = analyzeSanskritProsody(getVerseSpeakableIast(verse, this.preferTibetanPronunciation));
    if (syllables.length === 0) {
      return;
    }

    // Immediately highlight the first syllable of the verse so the user sees exact focus right away
    const enriched = enrichSyllablesWithPhonetics(syllables);
    const firstSyl = enriched[0];
    if (firstSyl) {
      this.state.currentSyllableIndex = firstSyl.index;
      this.state.currentSyllableInfo = firstSyl;
      this.state.currentSyllableClassicalZh = firstSyl.classicalZh;
      this.state.currentSyllableModernZh = firstSyl.modernZh;
      this.state.syllableProgress = 0;
    }

    const ctx = this.getAudioContext();
    const voice = this.state.voice;
    const rate = this.state.rate;
    const cacheKey = `${getVerseSpeakableIast(verse, this.preferTibetanPronunciation)}|${voice}|${rate.toFixed(2)}`;

    // 1. Instant < 2ms playback if full verse is already cached in RAM or persistent CacheStorage
    const cachedVerse =
      this.neuralVerseCache.get(cacheKey) ??
      (await this.readPersistentNeuralVerseCache(ctx, cacheKey, syllables));
    if (signal.aborted) {
      throw new Error('Aborted');
    }
    if (cachedVerse) {
      const { buffer: buf, durationSec: playDurSec } = this.materializeVersePlaybackBuffer(
        ctx,
        cachedVerse,
        { voiceOverride: voice }
      );
      this.state.isLoadingAudio = false;
      this.state.activeModel = this.formatActiveNeuralModelLabel(
        cachedVerse.model,
        this.state.mode
      );
      this.state.activePlaybackSource =
        cachedVerse.source ?? (isBrowserOnnxReady(voice) ? 'local-onnx' : 'cache');
      this.state.backendOnline = true;
      this.notify();
      const isRunning = await this.ensureAudioContextRunning(ctx, signal);
      if (signal.aborted) throw new Error('Aborted');
      if (!isRunning) throw this.createAutoplayBlockedError();
      this.prefetchUpcomingVerses(upcomingVerses, signal);
      return this.playDecodedBufferWithSync(
        ctx,
        buf,
        cachedVerse.timings,
        playDurSec,
        signal
      );
    }

    // 2. Ensure background ONNX caching is running on desktop while first-visit audio is served via HF Neural API
    const onnxReadyNow = isBrowserOnnxReady(voice);
    if (!onnxReadyNow && !this.pythonBackendAvailable) {
      void this.maybeWarmupBrowserOnnx(voice);
    }

    // 3. Only enable First-Clause Instant Streaming when the verse is genuinely long AND local ONNX
    // can synthesize ahead of real-time (2+ ready workers or measured RTF < 0.78). Short/medium verses
    // (<= 22 syllables) synthesize in one seamless pass so users never hear mid-sentence silence gaps.
    // In resonance modes (Hall / Vedic Chant), prefer single continuous verse render up to 48 syllables
    // so the FDN reverb and Tanpura bed never reset mid-verse.
    const isResonanceMode = getNeuralResonanceVariant(this.state.mode) !== null;
    if (!this.neuralInflightRequests.has(cacheKey)) {
      const segments = this.splitVerseIntoStreamingSegments(getVerseSpeakableIast(verse, this.preferTibetanPronunciation), syllables);
      const readyOnnxWorkers = onnxReadyNow ? getReadyBrowserOnnxWorkerCount(voice) : 0;
      const observedRtf = onnxReadyNow ? getObservedBrowserOnnxRtf() : 0;
      const onnxCanStreamSmoothly =
        readyOnnxWorkers >= 2 || (observedRtf > 0 && observedRtf < 0.78);
      const shouldStream = isResonanceMode
        ? segments.length > 1 && syllables.length > 48
        : segments.length > 1 &&
          (syllables.length > 36 ||
            (onnxReadyNow && !this.pythonBackendAvailable
              ? syllables.length > 22 && onnxCanStreamSmoothly
              : syllables.length > 32));
      if (shouldStream) {
        return this.playVerseNeuralStreaming(ctx, verse, segments, signal, upcomingVerses);
      }
    }

    // 4. Fetch full neural verse buffer (via HF Neural API when !onnxReadyNow, or Worker ONNX when ready)
    let audioBuffer: AudioBuffer;
    let timings: PlaybackSyllableTiming[];
    let totalDurationSec: number;

    try {
      this.state.isLoadingAudio = true;
      this.notify();
      const neural = await this.fetchNeuralVitsVerseBuffer(
        ctx,
        getVerseSpeakableIast(verse, this.preferTibetanPronunciation),
        syllables,
        signal,
        'high',
        rate,
        voice
      );
      const materialized = this.materializeVersePlaybackBuffer(ctx, neural, {
        voiceOverride: voice,
      });
      audioBuffer = materialized.buffer;
      timings = neural.timings;
      totalDurationSec = materialized.durationSec;
      this.state.activeModel = this.formatActiveNeuralModelLabel(neural.model, this.state.mode);
      this.state.activePlaybackSource =
        neural.source ?? (isBrowserOnnxReady(voice) ? 'local-onnx' : 'api');
      this.state.backendOnline = true;
    } finally {
      this.state.isLoadingAudio = false;
      this.notify();
    }

    if (signal.aborted) {
      throw new Error('Aborted');
    }

    const isRunning = await this.ensureAudioContextRunning(ctx, signal);
    if (signal.aborted) {
      throw new Error('Aborted');
    }
    if (!isRunning) {
      throw this.createAutoplayBlockedError();
    }

    this.prefetchUpcomingVerses(upcomingVerses, signal);
    return this.playDecodedBufferWithSync(ctx, audioBuffer, timings, totalDurationSec, signal);
  }

  private getProgrammaticCacheKey(
    verseIast: string,
    voice: SanskritVoiceGender,
    rate: number,
    mode: AudioEngineMode
  ): string {
    return `${verseIast.trim()}|${voice}|${rate.toFixed(2)}|${mode}|${this.preferTibetanPronunciation ? 'tib' : 'skt'}|${this.getArticulationCacheSig()}`;
  }

  private async renderProgrammaticVerseEntryAsync(
    ctx: AudioContext,
    verseIast: string,
    syllables: SyllableAnalysis[],
    voice: SanskritVoiceGender,
    rate: number,
    mode: AudioEngineMode,
    priority: 'high' | 'low' = 'high'
  ): Promise<{
    audioBuffer: AudioBuffer;
    timings: PlaybackSyllableTiming[];
    totalDurationSec: number;
  }> {
    const cacheKey = this.getProgrammaticCacheKey(verseIast, voice, rate, mode);
    const hit = this.programmaticVerseCache.get(cacheKey);
    if (hit) return hit;

    const prosodyStyle = getProgrammaticProsodyStyle(mode) ?? 'natural';
    const synth = await synthesizeProgrammaticSanskritAsync(
      verseIast,
      {
        voice,
        rate,
        prosodyStyle,
        articulation: this.state.articulation,
        isSingleSyllable: false,
        syllables,
        includeOpeningBell: prosodyStyle === 'hall',
      },
      cacheKey,
      priority
    );

    const cachedAfterAwait = this.programmaticVerseCache.get(cacheKey);
    if (cachedAfterAwait) return cachedAfterAwait;

    const enriched = enrichSyllablesWithPhonetics(syllables);
    const timings: PlaybackSyllableTiming[] = [];
    let prevEnd = 0;
    for (let idx = 0; idx < enriched.length; idx++) {
      const syl = enriched[idx];
      const st = synth.syllableTimings[idx];
      const rawStart = st ? st.startSec : prevEnd;
      const startSec = Math.max(prevEnd, rawStart);
      const rawEnd = st ? st.endSec : Math.min(synth.durationSec, startSec + 0.12);
      const endSec = Math.max(startSec + 0.02, rawEnd);
      prevEnd = endSec;
      timings.push({
        syl,
        classicalZh: syl.classicalZh,
        modernZh: syl.modernZh,
        startSec,
        endSec,
      });
    }

    const chCount = synth.channels.length;
    const frameLen = Math.max(480, synth.channels[0]?.length ?? 0);
    const audioBuffer = ctx.createBuffer(chCount, frameLen, SAMPLE_RATE);
    for (let c = 0; c < chCount; c++) {
      audioBuffer.getChannelData(c).set(synth.channels[c]);
    }
    const entry = {
      audioBuffer,
      timings,
      totalDurationSec: synth.durationSec,
    };
    if (this.programmaticVerseCache.size >= 48) {
      const oldest = this.programmaticVerseCache.keys().next().value;
      if (oldest) this.programmaticVerseCache.delete(oldest);
    }
    this.programmaticVerseCache.set(cacheKey, entry);
    return entry;
  }

  private prefetchProgrammaticVerses(
    ctx: AudioContext,
    upcomingVerses: DharaniVerse[],
    voice: SanskritVoiceGender,
    rate: number,
    mode: AudioEngineMode,
    signal?: AbortSignal
  ): void {
    // Only pre-warm off-thread when Web Workers are available (never block the main UI thread!)
    if (typeof Worker === 'undefined' || typeof window === 'undefined') return;
    for (const nextVerse of upcomingVerses) {
      if (!nextVerse) continue;
      const nextSpeakIast = getVerseSpeakableIast(nextVerse, this.preferTibetanPronunciation);
      if (!nextSpeakIast) continue;
      if (signal?.aborted || this.state.mode !== mode) return;
      const cacheKey = this.getProgrammaticCacheKey(nextSpeakIast, voice, rate, mode);
      if (this.programmaticVerseCache.has(cacheKey)) continue;
      const nextSyls = analyzeSanskritProsody(nextSpeakIast);
      if (nextSyls.length === 0) continue;
      void this.renderProgrammaticVerseEntryAsync(
        ctx,
        nextSpeakIast,
        nextSyls,
        voice,
        rate,
        mode,
        'low'
      ).catch(() => {
        // ignore cancelled/background prefetch failure
      });
    }
  }

  /**
   * Zero-download Programmatic Classical Sanskrit playback with exact blueprint-aligned
   * 60fps karaoke highlighting and non-blocking off-thread Web Worker lookahead caching.
   */
  private async playVerseProgrammaticBuffer(
    verse: DharaniVerse,
    signal: AbortSignal,
    upcomingVerses: DharaniVerse[] = []
  ): Promise<void> {
    if (signal.aborted) {
      throw new Error('Aborted');
    }
    const syllables = analyzeSanskritProsody(getVerseSpeakableIast(verse, this.preferTibetanPronunciation));
    if (syllables.length === 0) {
      return;
    }

    const ctx = this.getAudioContext();
    const voice = this.state.voice;
    const rate = this.state.rate;
    const mode = this.state.mode;
    const cacheKey = this.getProgrammaticCacheKey(getVerseSpeakableIast(verse, this.preferTibetanPronunciation), voice, rate, mode);
    const wasCached = this.programmaticVerseCache.has(cacheKey);

    if (!wasCached) {
      this.state.isLoadingAudio = true;
      this.notify();
    }

    let rendered: {
      audioBuffer: AudioBuffer;
      timings: PlaybackSyllableTiming[];
      totalDurationSec: number;
    };
    try {
      rendered = await this.renderProgrammaticVerseEntryAsync(
        ctx,
        getVerseSpeakableIast(verse, this.preferTibetanPronunciation),
        syllables,
        voice,
        rate,
        mode,
        'high'
      );
    } finally {
      if (!wasCached && this.state.isLoadingAudio) {
        this.state.isLoadingAudio = false;
      }
    }

    if (signal.aborted) {
      throw new Error('Aborted');
    }

    this.state.activeModel = this.formatActiveProgrammaticLabel(mode);
    this.state.activePlaybackSource = 'programmatic';
    this.state.backendOnline = true;
    this.notify();

    const isRunning = await this.ensureAudioContextRunning(ctx, signal);
    if (signal.aborted) {
      throw new Error('Aborted');
    }
    if (!isRunning) {
      throw this.createAutoplayBlockedError();
    }

    // Off-thread Web Worker lookahead pre-warm of next 2 verses: 0ms main-thread block -> silky 60fps karaoke!
    if (upcomingVerses.length > 0) {
      this.prefetchProgrammaticVerses(ctx, upcomingVerses.slice(0, 2), voice, rate, mode, signal);
    }

    return this.playDecodedBufferWithSync(
      ctx,
      rendered.audioBuffer,
      rendered.timings,
      rendered.totalDurationSec,
      signal
    );
  }

  /**
   * Pre-renders the verse into a single continuous AudioBuffer and plays it
   * using hardware clock (`ctx.currentTime`) + `requestAnimationFrame` for 60fps zero-lag sync.
   */
  private async playVerseHardwareBuffer(verse: DharaniVerse, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      throw new Error('Aborted');
    }

    const syllables = analyzeSanskritProsody(getVerseSpeakableIast(verse, this.preferTibetanPronunciation));
    if (syllables.length === 0) {
      return;
    }

    const ctx = this.getAudioContext();
    const { audioBuffer, timings, totalDurationSec } = this.synthesizeContinuousVerseBuffer(
      ctx,
      syllables,
      this.state.rate,
      true
    );

    const isRunning = await this.ensureAudioContextRunning(ctx, signal);
    if (signal.aborted) {
      throw new Error('Aborted');
    }
    if (!isRunning) {
      throw this.createAutoplayBlockedError();
    }

    return this.playDecodedBufferWithSync(ctx, audioBuffer, timings, totalDurationSec, signal);
  }

  private playDecodedBufferWithSync(
    ctx: AudioContext,
    audioBuffer: AudioBuffer,
    timings: PlaybackSyllableTiming[],
    totalDurationSec: number,
    signal: AbortSignal
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error('Aborted'));
        return;
      }

      const effectiveDurationSec = Math.max(audioBuffer.duration || 0, totalDurationSec || 0, 0.08);
      let settled = false;
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);
      this.activeSourceNode = source;

      let startTime = ctx.currentTime;
      let lastNotifyElapsed = -1;
      let timingCursor = 0;
      let stallWatchdog: ReturnType<typeof setTimeout> | null = null;

      const clearAllTimers = () => {
        clearTimeout(endTimer);
        if (stallWatchdog !== null) {
          clearTimeout(stallWatchdog);
          stallWatchdog = null;
        }
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        signal.removeEventListener('abort', onAbort);
      };

      const cleanupAndFinish = () => {
        if (settled) return;
        settled = true;
        clearAllTimers();
        source.onended = null;
        try {
          source.disconnect();
        } catch {
          // ignore
        }
        if (this.activeSourceNode === source) {
          this.activeSourceNode = null;
        }
        this.state.verseProgress = 1;
        this.notifyProgress();
        resolve();
      };

      // High-precision timer fallback so background-tab throttling or delayed `onended` IPC
      // never adds sluggish dead air after the last sample has played
      const endTimer = setTimeout(() => {
        if (ctx.state === 'running' && ctx.currentTime - startTime >= effectiveDurationSec - 0.006) {
          cleanupAndFinish();
        }
      }, Math.max(0, Math.ceil(effectiveDurationSec * 1000) + 12));

      // Detect iOS Safari / WeChat / Chrome silent hardware clock freeze when OS audio session is autoplay-gated
      if (effectiveDurationSec > 0.25) {
        stallWatchdog = setTimeout(() => {
          if (settled || signal.aborted) return;
          if (ctx.currentTime <= startTime + 0.001) {
            settled = true;
            clearAllTimers();
            source.onended = null;
            try {
              source.stop();
              source.disconnect();
            } catch {
              // ignore
            }
            if (this.activeSourceNode === source) {
              this.activeSourceNode = null;
            }
            reject(this.createAutoplayBlockedError());
          }
        }, 750);
      }

      if (timings.length > 0) {
        const first = timings[0];
        this.state.currentSyllableIndex = first.syl.index;
        this.state.currentSyllableInfo = first.syl;
        this.state.currentSyllableClassicalZh = first.classicalZh;
        this.state.currentSyllableModernZh = first.modernZh;
        this.state.syllableProgress = 0;
        this.state.verseProgress = 0;
        this.notify();
      }

      const updateFrame = () => {
        if (settled || signal.aborted) return;
        const elapsed = Math.max(0, ctx.currentTime - startTime);
        const verseProg = Math.min(1, Math.max(0, elapsed / effectiveDurationSec));

        // O(1) amortized advancing cursor over monotonically sorted timings
        const tLen = timings.length;
        let activeTiming: PlaybackSyllableTiming | undefined;
        if (tLen > 0) {
          if (timingCursor >= tLen) timingCursor = tLen - 1;
          while (timingCursor > 0 && elapsed < timings[timingCursor].startSec) {
            timingCursor--;
          }
          while (timingCursor + 1 < tLen && elapsed > timings[timingCursor].endSec) {
            if (elapsed < timings[timingCursor + 1].startSec) {
              break;
            }
            timingCursor++;
          }
          activeTiming = timings[timingCursor];
        }

        if (activeTiming) {
          const sylDur = Math.max(0.04, activeTiming.endSec - activeTiming.startSec);
          const sylProg = Math.min(1, Math.max(0, (elapsed - activeTiming.startSec) / sylDur));
          const changedSyl = this.state.currentSyllableIndex !== activeTiming.syl.index;

          this.state.currentSyllableIndex = activeTiming.syl.index;
          this.state.currentSyllableInfo = activeTiming.syl;
          this.state.currentSyllableClassicalZh = activeTiming.classicalZh;
          this.state.currentSyllableModernZh = activeTiming.modernZh;
          this.state.syllableProgress = sylProg;
          this.state.verseProgress = verseProg;

          if (changedSyl) {
            lastNotifyElapsed = elapsed;
            this.notify();
          } else if (elapsed - lastNotifyElapsed >= 0.05) {
            lastNotifyElapsed = elapsed;
            this.notifyProgress();
          }
        }

        if (ctx.state === 'running' && elapsed >= effectiveDurationSec) {
          cleanupAndFinish();
          return;
        }

        this.rafId = requestAnimationFrame(updateFrame);
      };

      source.onended = () => {
        if (settled || signal.aborted) return;
        const elapsed = ctx.currentTime - startTime;
        const ctxState = ctx.state as string;
        if (
          ctxState !== 'running' &&
          effectiveDurationSec > 0.25 &&
          elapsed < Math.min(0.12, effectiveDurationSec * 0.4)
        ) {
          settled = true;
          clearAllTimers();
          source.onended = null;
          try {
            source.disconnect();
          } catch {
            // ignore
          }
          if (this.activeSourceNode === source) {
            this.activeSourceNode = null;
          }
          reject(this.createAutoplayBlockedError());
          return;
        }
        cleanupAndFinish();
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearAllTimers();
        source.onended = null;
        try {
          source.stop();
          source.disconnect();
        } catch {
          // ignore
        }
        if (this.activeSourceNode === source) {
          this.activeSourceNode = null;
        }
        reject(new Error('Aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });

      startTime = ctx.currentTime;
      source.start();
      this.rafId = requestAnimationFrame(updateFrame);
    });
  }

  /**
   * Synthesizes a continuous 44.1kHz stereo AudioBuffer for a sequence of Sanskrit syllables.
   * Uses a smooth Rosenberg glottal pulse + 3-formant vocal filter + consonant articulation + Tanpura drone.
   */
  private synthesizeContinuousVerseBuffer(
    ctx: BaseAudioContext,
    syllables: SyllableAnalysis[],
    rate: number,
    includeBellAndDrone: boolean
  ): {
    audioBuffer: AudioBuffer;
    timings: PlaybackSyllableTiming[];
    totalDurationSec: number;
  } {
    const timings: PlaybackSyllableTiming[] = [];
    let cursorSec = includeBellAndDrone ? 0.18 : 0.02;
    const enriched = enrichSyllablesWithPhonetics(syllables);

    // Comfortable human chanting pace: Laghu = 0.36s, Guru = 0.64s at 1.0x
    for (const syl of enriched) {
      const baseDur = syl.weight === 'guru' ? 0.62 : 0.36;
      const dur = baseDur / rate;
      timings.push({
        syl,
        classicalZh: syl.classicalZh,
        modernZh: syl.modernZh,
        startSec: cursorSec,
        endSec: cursorSec + dur,
      });
      cursorSec += dur + 0.035 / rate; // natural articulation transition
    }

    const totalDurationSec = cursorSec + (includeBellAndDrone ? 0.35 : 0.08);
    const totalSamples = Math.max(1024, Math.ceil(totalDurationSec * SAMPLE_RATE));
    const buffer = ctx.createBuffer(2, totalSamples, SAMPLE_RATE);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);

    // 1. Optional Temple Singing Bowl Chime & Tanpura Drone (Sa = SA_FUNDAMENTAL_HZ, Pa = 204.15 Hz)
    if (includeBellAndDrone) {
      for (let i = 0; i < totalSamples; i++) {
        const t = i / SAMPLE_RATE;
        // Temple bell chime at start
        const bellEnv = Math.exp(-t * 3.8) * Math.min(1, t / 0.01);
        const bell =
          bellEnv *
          0.09 *
          (Math.sin(2 * Math.PI * 544.4 * t) +
            0.4 * Math.sin(2 * Math.PI * 1088.8 * t) +
            0.2 * Math.sin(2 * Math.PI * 1633.2 * t));

        // Warm continuous Tanpura drone
        const droneFadeIn = Math.min(1, t / 0.15);
        const droneFadeOut = Math.min(1, Math.max(0, (totalDurationSec - t) / 0.25));
        const droneEnv = droneFadeIn * droneFadeOut * 0.035;
        const drone =
          droneEnv *
          (Math.sin(2 * Math.PI * SA_FUNDAMENTAL_HZ * t) +
            0.5 * Math.sin(2 * Math.PI * 204.15 * t) +
            0.25 * Math.sin(2 * Math.PI * 272.2 * t));

        left[i] += bell + drone * 1.05;
        right[i] += bell * 0.92 + drone * 0.95;
      }
    }

    // 2. Render each syllable with 2nd-order digital resonator filters (F1, F2, F3) + consonant onset
    for (let idx = 0; idx < timings.length; idx++) {
      const item = timings[idx];
      const { syl, startSec, endSec } = item;
      const dur = endSec - startSec;
      const startSample = Math.floor(startSec * SAMPLE_RATE);
      const endSample = Math.min(totalSamples - 1, Math.floor(endSec * SAMPLE_RATE));

      const hasSibilant = /[śṣs]/i.test(syl.iast);
      const hasAspiration = /(?:kh|gh|ch|jh|ṭh|ḍh|th|dh|ph|bh|h|ḥ)/i.test(syl.iast);
      const hasNasal = /[ṃṁmnṇñṅ]/i.test(syl.iast);

      // Vedic chanting pitch contour:
      // Male: Guru 148 Hz -> 137.5 Hz, Laghu SA_FUNDAMENTAL_HZ -> 134.5 Hz
      // Female: Guru 232 Hz -> 216 Hz, Laghu 216 Hz -> 208 Hz
      const isFemale = this.state.voice === 'female';
      const f0Start = isFemale
        ? syl.weight === 'guru'
          ? 232.0
          : 216.0
        : syl.weight === 'guru'
        ? 148.0
        : SA_FUNDAMENTAL_HZ;
      const f0End = isFemale
        ? syl.weight === 'guru'
          ? 216.0
          : 208.0
        : syl.weight === 'guru'
        ? 137.5
        : 134.5;

      const formantScale = isFemale ? 1.14 : 1.0;
      const f1 = syl.formantHz.f1 * formantScale;
      const f2 = syl.formantHz.f2 * formantScale;
      const f3 = 2650 * formantScale;

      // Biquad resonator state variables
      let y1_1 = 0, y1_2 = 0;
      let y2_1 = 0, y2_2 = 0;
      let y3_1 = 0, y3_2 = 0;

      const r1 = Math.exp((-Math.PI * 90) / SAMPLE_RATE);
      const a1_1 = -2 * r1 * Math.cos((2 * Math.PI * f1) / SAMPLE_RATE);
      const a1_2 = r1 * r1;

      const r2 = Math.exp((-Math.PI * 120) / SAMPLE_RATE);
      const a2_1 = -2 * r2 * Math.cos((2 * Math.PI * f2) / SAMPLE_RATE);
      const a2_2 = r2 * r2;

      const r3 = Math.exp((-Math.PI * 160) / SAMPLE_RATE);
      const a3_1 = -2 * r3 * Math.cos((2 * Math.PI * f3) / SAMPLE_RATE);
      const a3_2 = r3 * r3;

      let phase = 0;

      for (let n = startSample; n <= endSample; n++) {
        const localT = (n - startSample) / SAMPLE_RATE;
        const normT = localT / dur;

        // Smooth ADSR envelope avoiding any clicks
        const attack = Math.min(1, localT / 0.028);
        const release = Math.min(1, Math.max(0, (dur - localT) / 0.045));
        const env = attack * release * (syl.weight === 'guru' ? 0.34 : 0.28);

        // Pitch with subtle natural human vibrato
        const vibrato = Math.sin(2 * Math.PI * 5.2 * localT) * 1.1;
        const f0 = f0Start + (f0End - f0Start) * normT + vibrato;
        phase += f0 / SAMPLE_RATE;
        const p = phase - Math.floor(phase);

        // Rosenberg glottal pulse waveform (warm human vocal cord spectrum)
        let glottal = 0;
        if (p < 0.45) {
          glottal = 0.5 * (1 - Math.cos((Math.PI * p) / 0.45));
        } else if (p < 0.65) {
          glottal = Math.cos(((Math.PI * (p - 0.45)) / 0.2) * 0.5);
        }
        // Exact analytical mean over [0, 1]: 0.5*0.45 + 0.2*(2/pi) = 0.3523239544735163
        glottal -= 0.352324; // remove exact DC offset

        // Consonant sibilant / aspiration noise during first 15% of syllable
        let consonantNoise = 0;
        if (hasSibilant && normT < 0.16) {
          consonantNoise = (Math.random() * 2 - 1) * 0.14 * (1 - normT / 0.16);
        } else if (hasAspiration && (normT < 0.12 || normT > 0.85)) {
          consonantNoise = (Math.random() * 2 - 1) * 0.08;
        }

        const excitation = glottal + consonantNoise;

        // Pass through parallel formant resonators
        const out1 = excitation - a1_1 * y1_1 - a1_2 * y1_2;
        y1_2 = y1_1;
        y1_1 = out1;

        const out2 = excitation - a2_1 * y2_1 - a2_2 * y2_2;
        y2_2 = y2_1;
        y2_1 = out2;

        const out3 = excitation - a3_1 * y3_1 - a3_2 * y3_2;
        y3_2 = y3_1;
        y3_1 = out3;

        // Nasal murmur warmth during coda if syllable has anusvāra/nasal
        const nasalTone =
          hasNasal && normT > 0.55
            ? Math.sin(2 * Math.PI * f0 * localT) * 0.18 * ((normT - 0.55) / 0.45)
            : 0;

        const sampleVal =
          env * ((out1 * 0.022 + out2 * 0.014 + out3 * 0.005) + nasalTone + consonantNoise * 0.4);

        left[n] = Math.max(-0.95, Math.min(0.95, left[n] + sampleVal * 1.02));
        right[n] = Math.max(-0.95, Math.min(0.95, right[n] + sampleVal * 0.98));
      }
    }

    return {
      audioBuffer: buffer,
      timings,
      totalDurationSec,
    };
  }

  private createPurePcmContextShim(): BaseAudioContext {
    return {
      sampleRate: SAMPLE_RATE,
      createBuffer: (channels: number, length: number, sr: number) => {
        const chArrays = Array.from({ length: channels }, () => new Float32Array(length));
        return {
          numberOfChannels: channels,
          length,
          sampleRate: sr,
          duration: length / sr,
          getChannelData: (idx: number) => chArrays[idx],
        } as unknown as AudioBuffer;
      },
    } as unknown as BaseAudioContext;
  }

  private storeExportedPcmCache(
    key: string,
    value: {
      channels: Float32Array[];
      sampleRate: number;
      durationSec: number;
      model: string;
      timings?: PlaybackSyllableTiming[];
    }
  ) {
    if (this.exportedPcmCache.size >= 8) {
      const firstKey = this.exportedPcmCache.keys().next().value;
      if (firstKey) this.exportedPcmCache.delete(firstKey);
    }
    this.exportedPcmCache.set(key, value);
  }

  /**
   * Synthesizes all verses of a Dhāraṇī into 48,000 Hz PCM channels with:
   * - Instant reuse of `exportedPcmCache` (both exact-mode and cross-mode dry PCM reuse = 0ms)
   * - Instant reuse of `neuralVerseCache` & intra-export subclause deduplication
   * - Burst multi-core ONNX Worker pool (up to 8 parallel workers reading from CacheStorage with 0 extra network)
   * - Optional streaming MP3 pipeline (encodes chunks in Dedicated WASM Worker while synthesis runs)
   * - Off-main-thread Neural Resonance DSP for Hall & Vedic Chant modes
   */
  private async synthesizeVersesPcmChannels(
    verses: DharaniVerse[],
    rate = 1.0,
    onProgress?: (progress: AudioExportProgress) => void,
    signal?: AbortSignal,
    voiceOverride?: SanskritVoiceGender,
    modeOverride?: AudioEngineMode,
    streamingMp3?: StreamingMp3EncoderSession | null
  ): Promise<{
    channels: Float32Array[];
    sampleRate: number;
    durationSec: number;
    model: string;
    streamedMp3Bytes?: Uint8Array;
  }> {
    const effRate = Math.max(0.5, Math.min(2.0, rate || this.state.rate || 1.0));
    const voice = voiceOverride ?? this.state.voice;
    const effMode = modeOverride ?? this.state.mode;
    const useFormantChant = effMode === 'studio-vocal-chant';
    const useProgrammatic = isProgrammaticEngineMode(effMode);
    const resonanceVariant = getNeuralResonanceVariant(effMode);
    const modeBucket = useFormantChant
      ? 'chant'
      : useProgrammatic
        ? `${effMode}|${this.getArticulationCacheSig()}`
        : resonanceVariant === 'hall'
          ? 'neural-hall'
          : resonanceVariant === 'vedic-chant'
            ? 'neural-vedic'
            : 'neural';
    const versesSig = verses.map((v) => getVerseSpeakableIast(v, this.preferTibetanPronunciation)).join('||');
    const pcmCacheKey = `${modeBucket}|${voice}|${effRate.toFixed(2)}|${versesSig}`;
    const dryPcmCacheKey = `neural|${voice}|${effRate.toFixed(2)}|${versesSig}`;

    const cachedPcm = this.exportedPcmCache.get(pcmCacheKey);
    if (cachedPcm) {
      streamingMp3?.abort();
      onProgress?.({
        phase: 'synthesizing',
        completedChunks: 1,
        totalChunks: 1,
        percent: 90,
      });
      return cachedPcm;
    }

    if (useProgrammatic) {
      streamingMp3?.abort();
      const prosodyStyle = getProgrammaticProsodyStyle(effMode) ?? 'natural';
      const playableVerses = verses.filter((v) => analyzeSanskritProsody(getVerseSpeakableIast(v, this.preferTibetanPronunciation)).length > 0);
      const list = playableVerses.length > 0 ? playableVerses : [{ index: 1, iast: 'oṃ svāhā' } as DharaniVerse];
      const gapSamples = Math.round(Math.max(0.16, Math.min(0.38, 0.24 / effRate)) * SAMPLE_RATE);
      const verseResults: Float32Array[][] = [];
      let totalSamples = 0;

      for (let vi = 0; vi < list.length; vi++) {
        if (signal?.aborted) {
          throw new Error('Aborted');
        }
        const v = list[vi];
        const synth = await synthesizeProgrammaticSanskritAsync(
          getVerseSpeakableIast(v, this.preferTibetanPronunciation),
          {
            voice,
            rate: effRate,
            prosodyStyle,
            articulation: this.state.articulation,
            isSingleSyllable: false,
            includeOpeningBell: prosodyStyle === 'hall' && vi === 0,
          },
          `exp|${this.getProgrammaticCacheKey(getVerseSpeakableIast(v, this.preferTibetanPronunciation), voice, effRate, effMode)}|${vi === 0 ? 1 : 0}`,
          'high'
        );
        verseResults.push(synth.channels);
        totalSamples += synth.channels[0]?.length ?? 0;
        if (vi + 1 < list.length) totalSamples += gapSamples;
        onProgress?.({
          phase: 'synthesizing',
          completedChunks: vi + 1,
          totalChunks: list.length,
          percent: Math.min(90, Math.round(((vi + 1) / list.length) * 88)),
        });
      }

      const chCount = prosodyStyle === 'hall' ? 2 : 1;
      const stitched = Array.from({ length: chCount }, () => new Float32Array(Math.max(480, totalSamples)));
      let cursor = 0;
      for (let vi = 0; vi < verseResults.length; vi++) {
        const chs = verseResults[vi];
        const len = chs[0]?.length ?? 0;
        for (let c = 0; c < chCount; c++) {
          stitched[c].set(chs[Math.min(c, chs.length - 1)], cursor);
        }
        cursor += len + (vi + 1 < verseResults.length ? gapSamples : 0);
      }

      const res = {
        channels: stitched,
        sampleRate: SAMPLE_RATE,
        durationSec: stitched[0].length / SAMPLE_RATE,
        model: this.formatActiveProgrammaticLabel(effMode),
      };
      this.storeExportedPcmCache(pcmCacheKey, res);
      return res;
    }

    if (useFormantChant) {
      streamingMp3?.abort();
      const allSyllables: SyllableAnalysis[] = [];
      let runningIdx = 1;
      for (const v of verses) {
        const syls = analyzeSanskritProsody(getVerseSpeakableIast(v, this.preferTibetanPronunciation));
        for (const s of syls) {
          allSyllables.push({ ...s, index: runningIdx++ });
        }
      }
      if (allSyllables.length === 0) {
        for (const s of analyzeSanskritProsody('oṃ svāhā')) {
          allSyllables.push({ ...s, index: runningIdx++ });
        }
      }
      const shimCtx = this.createPurePcmContextShim();
      const { audioBuffer, totalDurationSec } = this.synthesizeContinuousVerseBuffer(
        shimCtx,
        allSyllables,
        effRate,
        true
      );
      const res = {
        channels: [
          new Float32Array(audioBuffer.getChannelData(0)),
          new Float32Array(audioBuffer.getChannelData(1)),
        ],
        sampleRate: SAMPLE_RATE,
        durationSec: totalDurationSec,
        model: 'Rosenberg Sadja Formant 48kHz',
      };
      this.storeExportedPcmCache(pcmCacheKey, res);
      onProgress?.({
        phase: 'synthesizing',
        completedChunks: 1,
        totalChunks: 1,
        percent: 90,
      });
      return res;
    }

    const exportMod = await loadAudioExportEncoder();

    // Cross-mode reuse: if dry stitched PCM for this exact (verses, voice, rate) is already cached,
    // skip 100% of neural synthesis and run only the fast off-main-thread resonance DSP!
    if (resonanceVariant) {
      const cachedDry = this.exportedPcmCache.get(dryPcmCacheKey);
      if (cachedDry && cachedDry.channels[0] && cachedDry.channels[0].length > 0) {
        streamingMp3?.abort();
        onProgress?.({
          phase: 'synthesizing',
          completedChunks: 1,
          totalChunks: 1,
          percent: 84,
        });
        const stereoRes = await exportMod.renderNeuralResonanceOffMainThread(
          cachedDry.channels[0],
          {
            sampleRate: cachedDry.sampleRate || SAMPLE_RATE,
            voice,
            variant: resonanceVariant,
            timings: cachedDry.timings,
            includeOpeningBell: true,
            tailSec: 0.42,
          },
          signal
        );
        const res = {
          channels: [stereoRes.left, stereoRes.right],
          sampleRate: SAMPLE_RATE,
          durationSec: stereoRes.durationSec,
          model: this.formatActiveNeuralModelLabel(cachedDry.model, effMode),
        };
        this.storeExportedPcmCache(pcmCacheKey, res);
        onProgress?.({
          phase: 'synthesizing',
          completedChunks: 1,
          totalChunks: 1,
          percent: 90,
        });
        return res;
      }
    }

    // Build bounded subclauses across all verses so no single TTS call ever stalls or times out
    const tasks: Array<{ text: string; syllables: SyllableAnalysis[]; pauseAfterMs: number }> = [];
    for (let vIdx = 0; vIdx < verses.length; vIdx++) {
      const rawIast = getVerseSpeakableIast(verses[vIdx], this.preferTibetanPronunciation);
      if (!rawIast) continue;
      const subclauses = exportMod.splitIastIntoExportSubclauses(rawIast, 220);
      for (let sIdx = 0; sIdx < subclauses.length; sIdx++) {
        const sc = subclauses[sIdx];
        const isVerseEnd = sIdx === subclauses.length - 1;
        tasks.push({
          text: sc,
          syllables: analyzeSanskritProsody(sc),
          pauseAfterMs: isVerseEnd ? 260 : 140,
        });
      }
    }

    if (tasks.length === 0) {
      tasks.push({
        text: 'oṃ svāhā',
        syllables: analyzeSanskritProsody('oṃ svāhā'),
        pauseAfterMs: 0,
      });
    }

    const totalChunks = tasks.length;
    let completedChunks = 0;
    onProgress?.({
      phase: 'synthesizing',
      completedChunks: 0,
      totalChunks,
      percent: 4,
    });

    this.hasUserAudioInteraction = true;
    const onnxReady = isBrowserOnnxReady(voice);
    let burstWorkersActivated = false;

    if (!this.pythonBackendAvailable) {
      if (onnxReady && totalChunks > 1) {
        // Immediately burst-warm all available CPU cores from Browser CacheStorage (0 network bytes)
        warmOnnxWorkersForExport(voice, Math.min(totalChunks, getBrowserOnnxExportPoolCapacity()));
        burstWorkersActivated = true;
      } else if (!onnxReady) {
        void this.maybeWarmupBrowserOnnx(voice).then((ok) => {
          if (ok && !signal?.aborted && totalChunks > 1) {
            warmOnnxWorkersForExport(
              voice,
              Math.min(totalChunks, getBrowserOnnxExportPoolCapacity())
            );
            burstWorkersActivated = true;
          }
        });
      }
    }

    // Saturate the full multi-core ONNX worker pool (2x workers in flight eliminates per-verse barriers!)
    // and pipeline up to 4 concurrent requests when using Cloud/Local HTTP TTS API.
    const exportWorkerCap = Math.max(1, getBrowserOnnxExportPoolCapacity());
    const concurrency =
      onnxReady && !this.pythonBackendAvailable
        ? Math.min(totalChunks, Math.max(4, exportWorkerCap * 2))
        : Math.min(4, totalChunks);

    const chunkResults = new Array<
      | {
          pcm: Float32Array;
          timings: PlaybackSyllableTiming[];
          model: string;
        }
      | undefined
    >(totalChunks);
    let nextTaskIndex = 0;

    // Intra-export deduplication: repeated mantra lines/refrains synthesize ONCE instead of N times
    const inExportDedup = new Map<string, Promise<CachedNeuralVerse>>();

    // Streaming MP3 pipeline: flush contiguous completed chunks in order while synthesis runs
    const activeStreamMp3 = !resonanceVariant ? streamingMp3 ?? null : null;
    if (resonanceVariant && streamingMp3) {
      streamingMp3.abort();
    }
    let nextStreamFlushIdx = 0;
    let streamMp3Failed = false;
    let streamPushChain: Promise<void> = Promise.resolve();

    const createExportAbortError = (): Error => {
      if (typeof DOMException !== 'undefined') {
        return new DOMException('Audio export aborted', 'AbortError');
      }
      const err = new Error('Audio export aborted');
      err.name = 'AbortError';
      return err;
    };

    const resampleMonoTo48k = (src: Float32Array, srcRate: number): Float32Array => {
      if (!srcRate || srcRate === SAMPLE_RATE || src.length === 0) {
        return new Float32Array(src);
      }
      const ratio = srcRate / SAMPLE_RATE;
      const outLen = Math.max(1, Math.round(src.length / ratio));
      const out = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const pos = i * ratio;
        const idx0 = Math.floor(pos);
        const idx1 = Math.min(src.length - 1, idx0 + 1);
        const frac = pos - idx0;
        out[i] = src[idx0] * (1 - frac) + src[idx1] * frac;
      }
      return out;
    };

    const flushReadyChunksToMp3Stream = () => {
      if (!activeStreamMp3 || streamMp3Failed) return;
      while (nextStreamFlushIdx < totalChunks && chunkResults[nextStreamFlushIdx]) {
        const idx = nextStreamFlushIdx++;
        const item = chunkResults[idx]!;
        const pauseSamps =
          idx < totalChunks - 1 && tasks[idx].pauseAfterMs > 0
            ? Math.round(((tasks[idx].pauseAfterMs / effRate) / 1000) * SAMPLE_RATE)
            : 0;
        let payload: Float32Array;
        if (pauseSamps > 0) {
          payload = new Float32Array(item.pcm.length + pauseSamps);
          payload.set(item.pcm, 0);
        } else {
          payload = item.pcm;
        }
        streamPushChain = streamPushChain
          .then(() => {
            if (streamMp3Failed || signal?.aborted) return;
            return activeStreamMp3.pushChunk([payload]);
          })
          .catch(() => {
            streamMp3Failed = true;
          });
      }
    };

    const runWorkerSlot = async () => {
      while (nextTaskIndex < totalChunks) {
        if (signal?.aborted) {
          throw createExportAbortError();
        }
        const currentIdx = nextTaskIndex++;
        const task = tasks[currentIdx];
        const dedupKey = task.text.trim();
        let versePromise = inExportDedup.get(dedupKey);
        if (!versePromise) {
          versePromise = this.fetchNeuralVitsVerseBuffer(
            null,
            task.text,
            task.syllables,
            signal,
            'high',
            effRate,
            voice,
            true // skip per-verse CacheStorage write thrashing during bulk export
          );
          inExportDedup.set(dedupKey, versePromise);
          versePromise.catch(() => {
            if (inExportDedup.get(dedupKey) === versePromise) {
              inExportDedup.delete(dedupKey);
            }
          });
        }
        const cachedVerse = await versePromise;
        const pcmSlice =
          cachedVerse.pcm48k ??
          (cachedVerse.audioBuffer
            ? resampleMonoTo48k(
                cachedVerse.audioBuffer.getChannelData(0),
                cachedVerse.audioBuffer.sampleRate || SAMPLE_RATE
              )
            : new Float32Array(480));

        chunkResults[currentIdx] = {
          pcm: pcmSlice,
          timings: cachedVerse.timings,
          model: cachedVerse.model,
        };
        flushReadyChunksToMp3Stream();

        completedChunks++;
        onProgress?.({
          phase: 'synthesizing',
          completedChunks,
          totalChunks,
          percent: Math.min(88, Math.max(6, Math.round((completedChunks / totalChunks) * 86))),
        });
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, () => runWorkerSlot()));
    } catch (err) {
      activeStreamMp3?.abort();
      throw err;
    } finally {
      if (burstWorkersActivated) {
        releaseBurstOnnxExportWorkers(15_000);
      }
    }

    flushReadyChunksToMp3Stream();

    const stitchedParts: Float32Array[] = [];
    const stitchedTimings: PlaybackSyllableTiming[] = [];
    let totalSamples = 0;
    let resolvedModel =
      voice === 'female'
        ? 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa_female.onnx'
        : 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx';

    for (let i = 0; i < chunkResults.length; i++) {
      const item = chunkResults[i];
      if (!item) continue;
      if (item.model) {
        resolvedModel = item.model;
      }
      const chunkStartSec = totalSamples / SAMPLE_RATE;
      for (const t of item.timings) {
        stitchedTimings.push({
          ...t,
          startSec: chunkStartSec + t.startSec,
          endSec: chunkStartSec + t.endSec,
        });
      }
      stitchedParts.push(item.pcm);
      totalSamples += item.pcm.length;

      if (i < chunkResults.length - 1 && tasks[i].pauseAfterMs > 0) {
        const pauseSamps = Math.round(((tasks[i].pauseAfterMs / effRate) / 1000) * SAMPLE_RATE);
        if (pauseSamps > 0) {
          const silence = new Float32Array(pauseSamps);
          stitchedParts.push(silence);
          totalSamples += pauseSamps;
        }
      }
    }

    const fullPcm = new Float32Array(Math.max(480, totalSamples));
    let writeOffset = 0;
    for (const part of stitchedParts) {
      fullPcm.set(part, writeOffset);
      writeOffset += part.length;
    }

    // Store dry stitched PCM + timings so switching between Dry / Hall / Vedic Chant reuses it in 0ms
    const dryEntry = {
      channels: [fullPcm],
      sampleRate: SAMPLE_RATE,
      durationSec: fullPcm.length / SAMPLE_RATE,
      model: resolvedModel,
      timings: stitchedTimings,
    };
    this.storeExportedPcmCache(dryPcmCacheKey, dryEntry);

    if (resonanceVariant) {
      onProgress?.({
        phase: 'synthesizing',
        completedChunks: totalChunks,
        totalChunks,
        percent: 89,
      });
      const stereoRes = await exportMod.renderNeuralResonanceOffMainThread(
        fullPcm,
        {
          sampleRate: SAMPLE_RATE,
          voice,
          variant: resonanceVariant,
          timings: stitchedTimings,
          includeOpeningBell: true,
          tailSec: 0.42,
        },
        signal
      );
      const res = {
        channels: [stereoRes.left, stereoRes.right],
        sampleRate: SAMPLE_RATE,
        durationSec: stereoRes.durationSec,
        model: this.formatActiveNeuralModelLabel(resolvedModel, effMode),
      };
      this.storeExportedPcmCache(pcmCacheKey, res);
      return res;
    }

    let streamedMp3Bytes: Uint8Array | undefined;
    if (activeStreamMp3) {
      try {
        await streamPushChain;
        if (!streamMp3Failed && !signal?.aborted && totalSamples >= 480) {
          streamedMp3Bytes = await activeStreamMp3.finalize();
        } else {
          activeStreamMp3.abort();
        }
      } catch (err) {
        activeStreamMp3.abort();
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw createExportAbortError();
        }
      }
    }

    return {
      channels: dryEntry.channels,
      sampleRate: dryEntry.sampleRate,
      durationSec: dryEntry.durationSec,
      model: dryEntry.model,
      streamedMp3Bytes,
    };
  }

  /**
   * Export an entire Dhāraṇī (all verses) into a downloadable 48kHz 16-bit PCM `.wav` Blob.
   */
  public renderVersesToWavBlob(verses: DharaniVerse[], rate = 1.0): {
    blob: Blob;
    url: string;
    durationSec: number;
  } {
    const allSyllables: SyllableAnalysis[] = [];
    let runningIdx = 1;
    for (const v of verses) {
      const syls = analyzeSanskritProsody(getVerseSpeakableIast(v, this.preferTibetanPronunciation));
      for (const s of syls) {
        allSyllables.push({ ...s, index: runningIdx++ });
      }
    }

    const shimCtx = this.createPurePcmContextShim();
    const { audioBuffer, totalDurationSec } = this.synthesizeContinuousVerseBuffer(
      shimCtx,
      allSyllables,
      rate,
      true
    );

    const wavBuffer = this.encodeAudioBufferToWav(audioBuffer);
    const blob = new Blob([wavBuffer], { type: 'audio/wav' });
    const url =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(blob)
        : '';
    return { blob, url, durationSec: totalDurationSec };
  }

  /**
   * Synthesize an entire Dhāraṇī into a downloadable 48,000 Hz `.mp3` (192 kbps) or `.wav` (16-bit PCM)
   * file named directly after the Dhāraṇī (`${dharaniTitle}.mp3` / `${dharaniTitle}.wav`).
   */
  public async exportDharaniAudio(options: {
    verses: DharaniVerse[];
    dharaniTitle: string;
    format?: AudioExportFormat;
    rate?: number;
    voice?: SanskritVoiceGender;
    mode?: AudioEngineMode;
    onProgress?: (progress: AudioExportProgress) => void;
    signal?: AbortSignal;
  }): Promise<ExportedDharaniAudio> {
    const exportMod = await loadAudioExportEncoder();
    const format: AudioExportFormat = options.format === 'wav' ? 'wav' : 'mp3';
    const effRate = options.rate ?? this.state.rate ?? 1.0;
    const effVoice = options.voice ?? this.state.voice;
    const effMode = options.mode ?? this.state.mode;

    // Spin up streaming WASM MP3 worker session up-front for uncached dry neural MP3 exports
    // so encoding runs in parallel WITH ONNX synthesis (near-0ms post-synthesis encoding wait!).
    const versesSig = options.verses.map((v) => getVerseSpeakableIast(v, this.preferTibetanPronunciation)).join('||');
    const dryPcmKey = `neural|${effVoice}|${Math.max(0.5, Math.min(2.0, effRate || 1.0)).toFixed(2)}|${versesSig}`;
    const canStreamDryMp3 =
      format === 'mp3' &&
      isNeuralEngineMode(effMode) &&
      getNeuralResonanceVariant(effMode) === null &&
      !this.exportedPcmCache.has(dryPcmKey);
    const streamingMp3 = canStreamDryMp3
      ? await exportMod.createStreamingMp3Encoder({
          channels: 1,
          sampleRate: SAMPLE_RATE,
          kbps: 192,
          signal: options.signal,
        })
      : null;

    let pcmRes: {
      channels: Float32Array[];
      sampleRate: number;
      durationSec: number;
      model: string;
      streamedMp3Bytes?: Uint8Array;
    };
    try {
      pcmRes = await this.synthesizeVersesPcmChannels(
        options.verses,
        effRate,
        options.onProgress,
        options.signal,
        effVoice,
        effMode,
        streamingMp3
      );
    } catch (err) {
      streamingMp3?.abort();
      throw err;
    }

    if (options.signal?.aborted) {
      if (typeof DOMException !== 'undefined') {
        throw new DOMException('Audio export aborted', 'AbortError');
      }
      const err = new Error('Audio export aborted');
      err.name = 'AbortError';
      throw err;
    }

    options.onProgress?.({
      phase: 'encoding',
      completedChunks: 1,
      totalChunks: 1,
      percent: 92,
    });

    let encodedBytes: Uint8Array;
    let mimeType: 'audio/mpeg' | 'audio/wav';

    if (format === 'mp3') {
      if (pcmRes.streamedMp3Bytes && pcmRes.streamedMp3Bytes.byteLength > 0) {
        encodedBytes = pcmRes.streamedMp3Bytes;
      } else {
        encodedBytes = await exportMod.encodePcmToMp3Bytes(
          pcmRes.channels,
          pcmRes.sampleRate,
          192,
          (ratio) => {
            options.onProgress?.({
              phase: 'encoding',
              completedChunks: 1,
              totalChunks: 1,
              percent: Math.min(99, 92 + Math.round(ratio * 7)),
            });
          },
          options.signal
        );
      }
      mimeType = 'audio/mpeg';
    } else {
      encodedBytes = exportMod.encodePcmToWavBytes(pcmRes.channels, pcmRes.sampleRate);
      mimeType = 'audio/wav';
    }

    const blob = exportMod.uint8ArrayToAudioBlob(encodedBytes, mimeType);
    const url =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(blob)
        : '';
    const fileName = exportMod.buildDharaniAudioFileName(options.dharaniTitle, format);

    options.onProgress?.({
      phase: 'encoding',
      completedChunks: 1,
      totalChunks: 1,
      percent: 100,
    });

    return {
      blob,
      url,
      format,
      mimeType,
      fileName,
      dharaniTitle: options.dharaniTitle,
      durationSec: pcmRes.durationSec,
      sampleRate: pcmRes.sampleRate,
      model: pcmRes.model,
    };
  }

  /**
   * Synthesize an entire Dhāraṇī into a downloadable 48,000 Hz 16-bit `.wav` Blob
   * using the real ONNX Neural VITS engine (`POST /api/tts` on HF/local API or Browser ONNX Worker).
   */
  public async renderVersesToNeuralWavBlob(
    verses: DharaniVerse[],
    rate = 1.0,
    dharaniTitle = '陀罗尼音频',
    onProgress?: (progress: AudioExportProgress) => void
  ): Promise<{
    blob: Blob;
    url: string;
    durationSec: number;
    model: string;
    fileName: string;
  }> {
    const exported = await this.exportDharaniAudio({
      verses,
      dharaniTitle,
      format: 'wav',
      rate,
      onProgress,
    });
    return {
      blob: exported.blob,
      url: exported.url,
      durationSec: exported.durationSec,
      model: exported.model,
      fileName: exported.fileName,
    };
  }

  private encodeAudioBufferToWav(buffer: AudioBuffer): ArrayBuffer {
    const numChannels = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const numFrames = buffer.length;
    const bytesPerSample = 2;
    const blockAlign = numChannels * bytesPerSample;
    const dataSize = numFrames * blockAlign;
    const arrayBuffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(arrayBuffer);

    const writeStr = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true);  // PCM format = 1
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true); // 16-bit
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    const left = buffer.getChannelData(0);
    const right = numChannels > 1 ? buffer.getChannelData(1) : left;
    let offset = 44;
    for (let i = 0; i < numFrames; i++) {
      const sL = Math.max(-1, Math.min(1, Number.isFinite(left[i]) ? left[i] : 0));
      const sR = Math.max(-1, Math.min(1, Number.isFinite(right[i]) ? right[i] : 0));
      view.setInt16(offset, sL < 0 ? Math.round(sL * 0x8000) : Math.round(sL * 0x7fff), true);
      offset += 2;
      if (numChannels > 1) {
        view.setInt16(offset, sR < 0 ? Math.round(sR * 0x8000) : Math.round(sR * 0x7fff), true);
        offset += 2;
      }
    }
    return arrayBuffer;
  }

  public hasIndicVoice(): boolean {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
    const voices = window.speechSynthesis.getVoices();
    return voices.some(
      (v) => v.lang.toLowerCase().startsWith('sa') || v.lang.toLowerCase().startsWith('hi')
    );
  }

  private speakUtteranceOnce(
    text: string,
    langPrefix: 'zh-CN' | 'hi-IN',
    signal?: AbortSignal,
    maxWaitMs?: number
  ): Promise<void> {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return Promise.resolve();
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    const matched =
      langPrefix === 'hi-IN'
        ? voices.find((v) => v.lang.toLowerCase().startsWith('sa')) ||
          voices.find((v) => v.lang.toLowerCase().startsWith('hi')) ||
          voices.find((v) => v.lang.toUpperCase().includes('-IN'))
        : voices.find((v) => v.lang.toLowerCase().startsWith('zh'));
    if (matched) utter.voice = matched;
    utter.lang = matched?.lang || langPrefix;
    utter.rate = this.state.rate * 0.88;

    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Aborted'));
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
        reject(new Error('Aborted'));
      };
      const timer =
        typeof maxWaitMs === 'number' && maxWaitMs > 0
          ? setTimeout(done, maxWaitMs)
          : null;
      signal?.addEventListener('abort', onAbort, { once: true });
      utter.onend = done;
      utter.onerror = done;
      window.speechSynthesis.speak(utter);
    });
  }

  private async playVerseSpeechSynced(
    verse: DharaniVerse,
    langMode: 'zh-CN' | 'hi-IN',
    signal: AbortSignal
  ) {
    const syllables = analyzeSanskritProsody(getVerseSpeakableIast(verse, this.preferTibetanPronunciation));
    if (syllables.length === 0) return;
    const enriched = enrichSyllablesWithPhonetics(syllables);

    // Speak syllable-by-phrase waiting for utterance end (capped so silent/unsupported voices never hang)
    for (let i = 0; i < enriched.length; i++) {
      if (signal.aborted) break;
      const syl = enriched[i];

      this.state.currentSyllableIndex = syl.index;
      this.state.currentSyllableInfo = syl;
      this.state.currentSyllableClassicalZh = syl.classicalZh;
      this.state.currentSyllableModernZh = syl.modernZh;
      this.state.syllableProgress = 0.5;
      this.state.verseProgress = (i + 1) / enriched.length;
      this.notify();

      const textToSpeak =
        langMode === 'zh-CN'
          ? syl.modernZh.replace(/[—₍₎]/g, '')
          : syl.devanagari;

      const minStepMs = (syl.weight === 'guru' ? 280 : 190) / this.state.rate;
      const maxCapMs = Math.max(900, (syl.weight === 'guru' ? 1600 : 1200) / this.state.rate);
      const t0 = Date.now();
      await this.speakUtteranceOnce(textToSpeak, langMode, signal, maxCapMs);
      const elapsed = Date.now() - t0;
      if (!signal.aborted && elapsed < minStepMs) {
        await this.sleep(minStepMs - elapsed, signal);
      }
    }
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Aborted'));
        return;
      }
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error('Aborted'));
        },
        { once: true }
      );
    });
  }
}

export const sanskritAudioEngine = new SanskritAudioEngine();
export default sanskritAudioEngine;

