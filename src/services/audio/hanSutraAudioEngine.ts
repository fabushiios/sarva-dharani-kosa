/**
 * src/services/audio/hanSutraAudioEngine.ts
 *
 * Full-Featured Classical Chinese Buddhist Sutra Recitation Orchestrator.
 * Powered by the zero-ORT Native Matcha-OT-CFM + Vocos-16kHz WASM SIMD128 Model Engine
 * (`programmaticHanTts.ts` + `nativeHanMatchaEngine.ts` + `programmaticHanWorker.ts`):
 *  - Primary Model (default): `programmatic-han-48k` (`模型古汉播音 · 48kHz (Matcha-Vocos)`, studio female)
 *  - Solemn Model: `programmatic-han-solemn` (`模型庄严讽诵 · 沉稳持诵`)
 *  - Hall Model: `programmatic-han-hall` (`模型殿堂共鸣 · 石窟立体声场`)
 *  - Zero-Download Programmatic Speech: `instant-corrected-speech` (`⚡ 程序审音朗读（零下载秒开）`)
 *
 * Features:
 *  - Dedicated off-thread Web Worker with priority queue (high-priority active clause, low-priority lookahead)
 *  - White-box programmatic articulation controls (`broadcast-pure` / `solemn-chant` / `teaching-clear`
 *    presets + real-time `(引)` elongation, `(二合)` conjunct tightness, pause scale, steadiness & EQ)
 *  - Exact frame-synced per-character karaoke timings derived straight from Matcha neural durations
 *  - Live per-clause Buddhist G2P + 审音 highlight state for synchronized Ruby & auto-scroll UI
 *  - Mutual exclusion with `sanskritAudioEngine` so two audio tracks never collide
 *  - One-click 48 kHz WAV export of the active paragraph or scripture excerpt
 */

import {
  analyzeBuddhistChineseG2p,
  buildSutraRecitationClauses,
  ensureUnihanPinyinLoaded,
  type BuddhistG2pResult,
  type SutraRecitationClause,
} from '../../core/chinese/buddhistG2p';
import {
  DEFAULT_HAN_ARTICULATION,
  HAN_ARTICULATION_PRESETS,
  clampHanArticulationConfig,
  type HanArticulationConfig,
  type HanArticulationPresetId,
  type PlannedHanCharTiming,
} from '../../core/chinese/hanPhoneticBlueprint';
import {
  cancelQueuedProgrammaticHanPrefetches,
  getProgrammaticHanProgress,
  hasCachedProgrammaticHanModel,
  subscribeProgrammaticHanProgress,
  synthesizeProgrammaticHanAsync,
  warmupProgrammaticHanWorker,
  type ProgrammaticHanLoadProgress,
} from './programmaticHanClient';
import {
  PROGRAMMATIC_HAN_TARGET_SR,
  type ProgrammaticHanAudioStyle,
  type ProgrammaticHanSynthesisOptions,
} from './programmaticHanTts';
import { renderNeuralResonanceStereoPcm } from './neuralResonanceDsp';
import { sanskritAudioEngine } from './sanskritAudioEngine';

export const HAN_PROGRAMMATIC_SAMPLE_RATE = PROGRAMMATIC_HAN_TARGET_SR; // 48000

export type HanSutraAudioMode =
  | 'programmatic-han-48k'
  | 'programmatic-han-solemn'
  | 'programmatic-han-hall'
  | 'instant-corrected-speech'
  // Legacy aliases accepted seamlessly by setMode()
  | 'neural-vits-48k'
  | 'neural-vits-hall'
  | 'neural-kokoro-48k'
  | 'neural-kokoro-hall';

export type CanonicalHanSutraAudioMode =
  | 'programmatic-han-48k'
  | 'programmatic-han-solemn'
  | 'programmatic-han-hall'
  | 'instant-corrected-speech';

export type HanProgrammaticVoiceId = 'matcha-studio';

export interface HanModelProgressView {
  status: 'idle' | 'downloading' | 'compiling' | 'ready' | 'error';
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  backend: 'wasm';
  modelLabel: string;
  error?: string;
}

export interface HanSutraParagraphInput {
  index: number;
  text: string;
  kind: 'head' | 'text' | 'dharani';
}

export interface HanSutraPlaybackState {
  scriptureId: string | null;
  scriptureTitle: string;
  isPlaying: boolean;
  isLoadingClause: boolean;
  mode: CanonicalHanSutraAudioMode;
  voice: HanProgrammaticVoiceId;
  articulationPreset: HanArticulationPresetId;
  articulation: HanArticulationConfig;
  rate: number;
  autoScroll: boolean;
  loopParagraph: boolean;
  activeParaIndex: number | null;
  activeClauseIndex: number | null;
  totalClauses: number;
  activeClauseText: string;
  /** 0-based index into `activeG2p.tokens` of the character currently being recited */
  activeCharIndex: number | null;
  /** 0..1 intra-clause playback progress for hairline progress scrubbers */
  progressFraction: number;
  activeG2p: BuddhistG2pResult | null;
  modelProgress: HanModelProgressView;
  error: string | null;
}

export interface HanActiveCharSnapshot {
  scriptureId: string | null;
  activeClauseIndex: number | null;
  activeParaIndex: number | null;
  activeCharIndex: number | null;
  isPlaying: boolean;
}

export interface HanProgressSnapshot {
  scriptureId: string | null;
  activeClauseIndex: number | null;
  progressFraction: number;
  isPlaying: boolean;
}

type StateListener = (state: HanSutraPlaybackState) => void;
type StoreListener = () => void;
type ProgressListener = (snap: HanProgressSnapshot) => void;

const STORAGE_PREFIX = 'sarva_han_recite_';
const MAX_CLAUSE_AUDIO_CACHE = 96;

function safeLoadPref<T>(key: string, fallback: T): T {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${key}`);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeSavePref(key: string, value: unknown): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function isHanModelMode(mode: HanSutraAudioMode | string): boolean {
  return (
    mode === 'programmatic-han-48k' ||
    mode === 'programmatic-han-solemn' ||
    mode === 'programmatic-han-hall' ||
    mode === 'neural-vits-48k' ||
    mode === 'neural-vits-hall' ||
    mode === 'neural-kokoro-48k' ||
    mode === 'neural-kokoro-hall'
  );
}

/** @deprecated Use `isHanModelMode` — retained for backward compatibility with existing callers & tests. */
export const isProgrammaticHanMode = isHanModelMode;

function normalizeMode(m: unknown): CanonicalHanSutraAudioMode {
  if (m === 'programmatic-han-hall' || m === 'neural-vits-hall' || m === 'neural-kokoro-hall') {
    return 'programmatic-han-hall';
  }
  if (m === 'programmatic-han-solemn') {
    return 'programmatic-han-solemn';
  }
  if (m === 'instant-corrected-speech') {
    return 'instant-corrected-speech';
  }
  return 'programmatic-han-48k';
}

function normalizePreset(p: unknown): HanArticulationPresetId {
  if (p === 'solemn-chant' || p === 'teaching-clear' || p === 'broadcast-pure') {
    return p;
  }
  return 'broadcast-pure';
}

function toModelProgressView(p: ProgrammaticHanLoadProgress): HanModelProgressView {
  const percent =
    p.status === 'ready'
      ? 100
      : p.totalBytes > 0
        ? Math.min(99, Math.max(0, Math.round((p.loadedBytes / p.totalBytes) * 100)))
        : 0;
  return {
    status: p.status,
    loadedBytes: p.loadedBytes,
    totalBytes: p.totalBytes,
    percent,
    backend: p.backend,
    modelLabel: p.modelLabel,
    error: p.error,
  };
}

function styleForMode(mode: CanonicalHanSutraAudioMode): ProgrammaticHanAudioStyle {
  if (mode === 'programmatic-han-hall') return 'hall-resonance';
  if (mode === 'programmatic-han-solemn') return 'solemn-chant';
  return 'broadcast-pure';
}

interface CachedClauseAudio {
  channels: Float32Array[];
  pcm48k: Float32Array;
  g2p: BuddhistG2pResult;
  charTimings: PlannedHanCharTiming[];
  durationSec: number;
}

interface CharTimeSpan {
  tokenIdx: number;
  startSec: number;
  endSec: number;
}

function buildFallbackCharSpans(g2p: BuddhistG2pResult, durationSec: number): CharTimeSpan[] {
  const weights: Array<{ tokenIdx: number; weight: number }> = [];
  let total = 0;
  for (let i = 0; i < g2p.tokens.length; i++) {
    const tok = g2p.tokens[i];
    if (tok.isGloss) {
      if (tok.glossKind === 'verse-num') total += 0.85;
      continue;
    }
    if (tok.isHan) {
      const w = tok.isElongated ? 1.45 : tok.conjunctRole === 'lead' ? 0.72 : 1.0;
      weights.push({ tokenIdx: i, weight: w });
      total += w;
    } else if (/[。！？!?]/.test(tok.char)) {
      total += 1.5;
    } else if (/[，、；：,;:—…]/.test(tok.char)) {
      total += 0.85;
    }
  }
  if (weights.length === 0 || total <= 0) return [];
  const spans: CharTimeSpan[] = [];
  let cursor = 0;
  let wPos = 0;
  for (let i = 0; i < g2p.tokens.length; i++) {
    const tok = g2p.tokens[i];
    if (tok.isGloss) {
      if (tok.glossKind === 'verse-num') cursor += 0.85;
      continue;
    }
    if (tok.isHan && wPos < weights.length && weights[wPos].tokenIdx === i) {
      const w = weights[wPos].weight;
      spans.push({
        tokenIdx: i,
        startSec: (cursor / total) * durationSec,
        endSec: ((cursor + w) / total) * durationSec,
      });
      cursor += w;
      wPos++;
    } else if (/[。！？!?]/.test(tok.char)) {
      cursor += 1.5;
    } else if (/[，、；：,;:—…]/.test(tok.char)) {
      cursor += 0.85;
    }
  }
  return spans;
}

class HanSutraAudioEngine {
  private listeners = new Set<StateListener>();
  private coarseMetaListeners = new Set<StoreListener>();
  private charMetaListeners = new Set<StoreListener>();
  private progressListeners = new Set<ProgressListener>();
  private clauses: SutraRecitationClause[] = [];
  private audioCtx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeAbort: AbortController | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private speechFallbackTimer: ReturnType<typeof setInterval> | null = null;
  private karaokeRafId: number | null = null;
  private onNaturalCompleteCb: (() => void) | null = null;
  private loopSingleClause = false;
  private playSessionId = 0;
  private clauseCache = new Map<string, CachedClauseAudio>();
  private inflightSynth = new Map<string, Promise<CachedClauseAudio>>();

  private state: HanSutraPlaybackState;
  private coarseMetaSnapshot: HanSutraPlaybackState;
  private charMetaSnapshot: HanActiveCharSnapshot;
  private progressSnapshot: HanProgressSnapshot;

  constructor() {
    const savedMode = safeLoadPref<unknown>('mode', 'programmatic-han-48k');
    const savedPreset = normalizePreset(safeLoadPref<unknown>('articulationPreset', 'broadcast-pure'));
    const savedArtic = safeLoadPref<Partial<HanArticulationConfig> | null>('articulation', null);
    const savedRate = Number(safeLoadPref<unknown>('rate', 1.0));
    const savedAutoScroll = Boolean(safeLoadPref<unknown>('autoScroll', true));

    const effectiveArtic = clampHanArticulationConfig({
      ...HAN_ARTICULATION_PRESETS[savedPreset].config,
      ...(savedArtic ?? {}),
    });

    this.state = {
      scriptureId: null,
      scriptureTitle: '',
      isPlaying: false,
      isLoadingClause: false,
      mode: normalizeMode(savedMode),
      voice: 'matcha-studio',
      articulationPreset: savedPreset,
      articulation: effectiveArtic,
      rate: Number.isFinite(savedRate) ? Math.max(0.55, Math.min(1.85, savedRate)) : 1.0,
      autoScroll: savedAutoScroll,
      loopParagraph: false,
      activeParaIndex: null,
      activeClauseIndex: null,
      totalClauses: 0,
      activeClauseText: '',
      activeCharIndex: null,
      progressFraction: 0,
      activeG2p: null,
      modelProgress: toModelProgressView(getProgrammaticHanProgress()),
      error: null,
    };
    this.coarseMetaSnapshot = this.state;
    this.charMetaSnapshot = {
      scriptureId: null,
      activeClauseIndex: null,
      activeParaIndex: null,
      activeCharIndex: null,
      isPlaying: false,
    };
    this.progressSnapshot = {
      scriptureId: null,
      activeClauseIndex: null,
      progressFraction: 0,
      isPlaying: false,
    };

    subscribeProgrammaticHanProgress((prog) => {
      this.patchState({ modelProgress: toModelProgressView(prog) });
    });

    if (typeof window !== 'undefined') {
      sanskritAudioEngine.subscribe((sktState) => {
        if (sktState.isPlaying && this.state.isPlaying) {
          this.stop();
        }
      });
    }
  }

  public getState(): HanSutraPlaybackState {
    return this.state;
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Coarse metadata subscription for `useSyncExternalStore`:
   * NEVER fires on intra-clause `activeCharIndex` or `progressFraction` ticks!
   */
  public subscribeCoarseMeta(listener: StoreListener): () => void {
    this.coarseMetaListeners.add(listener);
    return () => {
      this.coarseMetaListeners.delete(listener);
    };
  }

  public getCoarseMetaSnapshot(): HanSutraPlaybackState {
    return this.coarseMetaSnapshot;
  }

  /**
   * Leaf-only active-character subscription for `useSyncExternalStore`:
   * Fires ONLY when `activeCharIndex` (or active clause/playing status) changes.
   */
  public subscribeCharMeta(listener: StoreListener): () => void {
    this.charMetaListeners.add(listener);
    return () => {
      this.charMetaListeners.delete(listener);
    };
  }

  public getCharMetaSnapshot(): HanActiveCharSnapshot {
    return this.charMetaSnapshot;
  }

  /**
   * Zero-re-render 60fps progress stream for GPU `scaleX` scrubbers.
   */
  public subscribeProgress(listener: ProgressListener): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  public getProgressSnapshot(): HanProgressSnapshot {
    return this.progressSnapshot;
  }

  private isCoarseEqual(a: HanSutraPlaybackState, b: HanSutraPlaybackState): boolean {
    return (
      a.scriptureId === b.scriptureId &&
      a.scriptureTitle === b.scriptureTitle &&
      a.isPlaying === b.isPlaying &&
      a.isLoadingClause === b.isLoadingClause &&
      a.mode === b.mode &&
      a.voice === b.voice &&
      a.articulationPreset === b.articulationPreset &&
      a.articulation === b.articulation &&
      a.rate === b.rate &&
      a.autoScroll === b.autoScroll &&
      a.loopParagraph === b.loopParagraph &&
      a.activeParaIndex === b.activeParaIndex &&
      a.activeClauseIndex === b.activeClauseIndex &&
      a.totalClauses === b.totalClauses &&
      a.activeClauseText === b.activeClauseText &&
      a.activeG2p === b.activeG2p &&
      a.modelProgress === b.modelProgress &&
      a.error === b.error
    );
  }

  private emitProgressOnly(progressFraction: number): void {
    const prev = this.progressSnapshot;
    const clamped = Math.max(0, Math.min(1, progressFraction));
    this.state.progressFraction = clamped;
    if (
      prev.scriptureId === this.state.scriptureId &&
      prev.activeClauseIndex === this.state.activeClauseIndex &&
      prev.isPlaying === this.state.isPlaying &&
      Math.abs(prev.progressFraction - clamped) < 0.0015
    ) {
      return;
    }
    const nextSnap: HanProgressSnapshot = {
      scriptureId: this.state.scriptureId,
      activeClauseIndex: this.state.activeClauseIndex,
      progressFraction: clamped,
      isPlaying: this.state.isPlaying,
    };
    this.progressSnapshot = nextSnap;
    for (const listener of this.progressListeners) {
      try {
        listener(nextSnap);
      } catch {
        // ignore listener errors
      }
    }
  }

  /**
   * High-frequency hot-path update called by the RAF karaoke ticker:
   * - Updates GPU progress bars directly (0 React renders)
   * - Notifies ONLY leaf character listeners when `activeCharIndex` actually changes
   * - NEVER triggers coarse-meta parent re-renders (`DouyinMantraTheater` stays at 0 renders/clause!)
   */
  private emitLiveKaraokeTick(charIdx: number | null, progressFraction: number): void {
    const charChanged = this.state.activeCharIndex !== charIdx;
    this.emitProgressOnly(progressFraction);
    if (!charChanged) return;

    this.state = {
      ...this.state,
      activeCharIndex: charIdx,
      progressFraction: this.progressSnapshot.progressFraction,
    };
    this.charMetaSnapshot = {
      scriptureId: this.state.scriptureId,
      activeClauseIndex: this.state.activeClauseIndex,
      activeParaIndex: this.state.activeParaIndex,
      activeCharIndex: charIdx,
      isPlaying: this.state.isPlaying,
    };
    for (const listener of this.charMetaListeners) {
      try {
        listener();
      } catch {
        // ignore
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch {
        // ignore
      }
    }
  }

  private patchState(patch: Partial<HanSutraPlaybackState>): void {
    const prev = this.state;
    const next = { ...prev, ...patch };
    this.state = next;

    const coarseChanged = !this.isCoarseEqual(this.coarseMetaSnapshot, next);
    if (coarseChanged) {
      this.coarseMetaSnapshot = next;
    }

    const charChanged =
      this.charMetaSnapshot.scriptureId !== next.scriptureId ||
      this.charMetaSnapshot.activeClauseIndex !== next.activeClauseIndex ||
      this.charMetaSnapshot.activeParaIndex !== next.activeParaIndex ||
      this.charMetaSnapshot.activeCharIndex !== next.activeCharIndex ||
      this.charMetaSnapshot.isPlaying !== next.isPlaying;
    if (charChanged) {
      this.charMetaSnapshot = {
        scriptureId: next.scriptureId,
        activeClauseIndex: next.activeClauseIndex,
        activeParaIndex: next.activeParaIndex,
        activeCharIndex: next.activeCharIndex,
        isPlaying: next.isPlaying,
      };
    }

    const progChanged =
      this.progressSnapshot.scriptureId !== next.scriptureId ||
      this.progressSnapshot.activeClauseIndex !== next.activeClauseIndex ||
      this.progressSnapshot.isPlaying !== next.isPlaying ||
      Math.abs(this.progressSnapshot.progressFraction - next.progressFraction) >= 0.0015;
    if (progChanged) {
      this.progressSnapshot = {
        scriptureId: next.scriptureId,
        activeClauseIndex: next.activeClauseIndex,
        progressFraction: next.progressFraction,
        isPlaying: next.isPlaying,
      };
    }

    if (coarseChanged) {
      for (const listener of this.coarseMetaListeners) {
        try {
          listener();
        } catch {
          // ignore
        }
      }
    }
    if (charChanged) {
      for (const listener of this.charMetaListeners) {
        try {
          listener();
        } catch {
          // ignore
        }
      }
    }
    if (progChanged) {
      for (const listener of this.progressListeners) {
        try {
          listener(this.progressSnapshot);
        } catch {
          // ignore
        }
      }
    }
    if (coarseChanged || charChanged) {
      for (const listener of this.listeners) {
        try {
          listener(this.state);
        } catch {
          // ignore listener errors
        }
      }
    }
  }

  private activatePlaybackAudioSession(): void {
    try {
      const nav =
        typeof navigator !== 'undefined'
          ? (navigator as Navigator & { audioSession?: { type?: string } })
          : null;
      if (nav?.audioSession && nav.audioSession.type !== 'playback') {
        nav.audioSession.type = 'playback';
      }
    } catch {
      // Ignore unsupported audioSession API
    }
  }

  public unlockFromUserGesture(): void {
    this.activatePlaybackAudioSession();
    try {
      this.ensureAudioContext();
    } catch {
      // Ignore if Web Audio unavailable
    }
  }

  private ensureAudioContext(): AudioContext {
    this.activatePlaybackAudioSession();
    if (!this.audioCtx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      try {
        this.audioCtx = new Ctor({ sampleRate: HAN_PROGRAMMATIC_SAMPLE_RATE });
      } catch {
        this.audioCtx = new Ctor();
      }
    }
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  public setMode(mode: HanSutraAudioMode): void {
    const canonical = normalizeMode(mode);
    if (this.state.mode === canonical) return;
    safeSavePref('mode', canonical);

    // Sync default preset smoothly when switching between broadcast & solemn modes
    let nextPreset = this.state.articulationPreset;
    let nextArtic = this.state.articulation;
    if (canonical === 'programmatic-han-solemn' && nextPreset === 'broadcast-pure') {
      nextPreset = 'solemn-chant';
      nextArtic = { ...HAN_ARTICULATION_PRESETS['solemn-chant'].config };
      safeSavePref('articulationPreset', nextPreset);
      safeSavePref('articulation', nextArtic);
    } else if (canonical === 'programmatic-han-48k' && nextPreset === 'solemn-chant') {
      nextPreset = 'broadcast-pure';
      nextArtic = { ...HAN_ARTICULATION_PRESETS['broadcast-pure'].config };
      safeSavePref('articulationPreset', nextPreset);
      safeSavePref('articulation', nextArtic);
    }

    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({
      mode: canonical,
      articulationPreset: nextPreset,
      articulation: nextArtic,
      error: null,
    });
    if (wasPlaying && this.clauses.length > 0) {
      cancelQueuedProgrammaticHanPrefetches();
      void this.playFromClauseIndex(resumeIdx);
    }
  }

  /**
   * Retained for backward compatibility; all Chinese programmatic recitation uses the
   * single highest-quality Matcha-Vocos studio broadcast model (`matcha-studio`).
   */
  public setVoice(_voice: string): void {
    if (this.state.voice !== 'matcha-studio') {
      this.patchState({ voice: 'matcha-studio' });
    }
  }

  public setArticulationPreset(presetId: HanArticulationPresetId): void {
    const preset = normalizePreset(presetId);
    const cfg = { ...HAN_ARTICULATION_PRESETS[preset].config };
    safeSavePref('articulationPreset', preset);
    safeSavePref('articulation', cfg);
    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({
      articulationPreset: preset,
      articulation: cfg,
      error: null,
    });
    if (wasPlaying && this.clauses.length > 0 && this.state.mode !== 'instant-corrected-speech') {
      cancelQueuedProgrammaticHanPrefetches();
      void this.playFromClauseIndex(resumeIdx);
    }
  }

  public updateArticulation(patch: Partial<HanArticulationConfig>): void {
    const next = clampHanArticulationConfig({ ...this.state.articulation, ...patch });
    safeSavePref('articulation', next);
    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({ articulation: next, error: null });
    if (wasPlaying && this.clauses.length > 0 && this.state.mode !== 'instant-corrected-speech') {
      cancelQueuedProgrammaticHanPrefetches();
      void this.playFromClauseIndex(resumeIdx);
    }
  }

  public resetArticulation(): void {
    const preset = this.state.articulationPreset;
    const cfg = { ...(HAN_ARTICULATION_PRESETS[preset]?.config ?? DEFAULT_HAN_ARTICULATION) };
    safeSavePref('articulation', cfg);
    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({ articulation: cfg, error: null });
    if (wasPlaying && this.clauses.length > 0 && this.state.mode !== 'instant-corrected-speech') {
      cancelQueuedProgrammaticHanPrefetches();
      void this.playFromClauseIndex(resumeIdx);
    }
  }

  public setRate(rate: number): void {
    const clamped = Math.max(0.55, Math.min(1.85, Number(rate) || 1.0));
    if (Math.abs(this.state.rate - clamped) < 0.005) return;
    safeSavePref('rate', clamped);
    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({ rate: clamped });
    if (wasPlaying && this.clauses.length > 0) {
      cancelQueuedProgrammaticHanPrefetches();
      void this.playFromClauseIndex(resumeIdx);
    }
  }

  public toggleAutoScroll(): void {
    const next = !this.state.autoScroll;
    safeSavePref('autoScroll', next);
    this.patchState({ autoScroll: next });
  }

  public toggleLoopParagraph(): void {
    const next = !this.state.loopParagraph;
    this.loopSingleClause = next;
    this.patchState({ loopParagraph: next });
  }

  public setLoopClause(loop: boolean): void {
    this.loopSingleClause = loop;
    this.patchState({ loopParagraph: loop });
  }

  public async playScripture(params: {
    scriptureId: string;
    scriptureTitle: string;
    paragraphs: ReadonlyArray<HanSutraParagraphInput>;
    startParaIndex?: number;
    onNaturalComplete?: () => void;
  }): Promise<void> {
    this.cancelActiveAudio();
    const requestSession = ++this.playSessionId;
    try {
      sanskritAudioEngine.stop();
    } catch {
      // ignore
    }

    await ensureUnihanPinyinLoaded();
    if (requestSession !== this.playSessionId) return;

    const clauses = buildSutraRecitationClauses(params.paragraphs);
    if (clauses.length === 0) {
      this.patchState({ error: '当前经文未检测到可朗读的汉文段落。', isPlaying: false });
      return;
    }

    this.clauses = clauses;
    this.onNaturalCompleteCb = params.onNaturalComplete ?? null;
    this.loopSingleClause = this.state.loopParagraph;

    let startClauseIdx = 0;
    if (typeof params.startParaIndex === 'number') {
      const found = clauses.findIndex((c) => c.paraIndex >= params.startParaIndex!);
      if (found >= 0) startClauseIdx = found;
    }

    this.patchState({
      scriptureId: params.scriptureId,
      scriptureTitle: params.scriptureTitle,
      totalClauses: clauses.length,
      error: null,
    });

    await this.playFromClauseIndex(startClauseIdx);
  }

  public async playClauses(params: {
    scriptureId: string;
    scriptureTitle: string;
    clauses: ReadonlyArray<{
      text: string;
      kind?: 'head' | 'text' | 'dharani';
      pauseAfterMs?: number;
      paraIndex?: number;
    }>;
    startClauseIndex?: number;
    loopSingleClause?: boolean;
    onNaturalComplete?: () => void;
  }): Promise<void> {
    this.cancelActiveAudio();
    const requestSession = ++this.playSessionId;
    try {
      sanskritAudioEngine.stop();
    } catch {
      // ignore
    }

    await ensureUnihanPinyinLoaded();
    if (requestSession !== this.playSessionId) return;

    const normalized: SutraRecitationClause[] = params.clauses.map((c, idx) => ({
      paraIndex: c.paraIndex ?? idx,
      clauseIndex: idx,
      globalIndex: idx,
      text: c.text,
      kind: c.kind ?? 'text',
      isGatha: false,
      pauseAfterMs:
        c.pauseAfterMs ??
        (c.kind === 'dharani' ? 110 : /[。！？]$/.test(c.text) ? 180 : 100),
    }));

    if (normalized.length === 0) {
      this.patchState({ isPlaying: false, error: null });
      return;
    }

    this.clauses = normalized;
    this.onNaturalCompleteCb = params.onNaturalComplete ?? null;
    if (typeof params.loopSingleClause === 'boolean') {
      this.loopSingleClause = params.loopSingleClause;
    }

    const startIdx = Math.max(
      0,
      Math.min(normalized.length - 1, params.startClauseIndex ?? 0)
    );

    this.patchState({
      scriptureId: params.scriptureId,
      scriptureTitle: params.scriptureTitle,
      totalClauses: normalized.length,
      error: null,
    });

    await this.playFromClauseIndex(startIdx, false);
  }

  public stepParagraph(delta: -1 | 1): void {
    if (this.clauses.length === 0) return;
    const currentPara = this.state.activeParaIndex ?? this.clauses[0].paraIndex;
    const distinctParas: number[] = [];
    for (const c of this.clauses) {
      if (distinctParas[distinctParas.length - 1] !== c.paraIndex) {
        distinctParas.push(c.paraIndex);
      }
    }
    const pos = distinctParas.indexOf(currentPara);
    const nextPos = Math.max(0, Math.min(distinctParas.length - 1, (pos < 0 ? 0 : pos) + delta));
    const targetPara = distinctParas[nextPos];
    const targetClauseIdx = this.clauses.findIndex((c) => c.paraIndex === targetPara);
    if (targetClauseIdx >= 0) {
      void this.playFromClauseIndex(targetClauseIdx, false);
    }
  }

  public stop(): void {
    this.playSessionId++;
    cancelQueuedProgrammaticHanPrefetches();
    this.cancelActiveAudio();
    this.patchState({
      isPlaying: false,
      isLoadingClause: false,
      activeCharIndex: null,
      progressFraction: 0,
      error: null,
    });
  }

  private stopKaraokeTicker(): void {
    if (this.karaokeRafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.karaokeRafId);
      this.karaokeRafId = null;
    }
    if (this.speechFallbackTimer !== null) {
      clearInterval(this.speechFallbackTimer);
      this.speechFallbackTimer = null;
    }
  }

  private resolveOutputLatencySec(ctx: AudioContext): number {
    const ext = ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
    const outLat =
      typeof ext.outputLatency === 'number' && Number.isFinite(ext.outputLatency)
        ? ext.outputLatency
        : 0;
    const baseLat =
      typeof ext.baseLatency === 'number' && Number.isFinite(ext.baseLatency)
        ? ext.baseLatency
        : 0;
    return Math.max(0, Math.min(0.22, outLat + baseLat));
  }

  private startKaraokeTicker(
    ctx: AudioContext,
    startCtxTime: number,
    durationSec: number,
    g2p: BuddhistG2pResult,
    charTimings: PlannedHanCharTiming[],
    sessionId: number
  ): void {
    this.stopKaraokeTicker();
    if (typeof window === 'undefined' || durationSec <= 0.05) return;
    const spans: CharTimeSpan[] =
      charTimings.length > 0 ? charTimings : buildFallbackCharSpans(g2p, durationSec);
    if (spans.length === 0) return;

    const spanCount = spans.length;
    const outputDelaySec = this.resolveOutputLatencySec(ctx);
    // Subtle 16ms perceptual attack anticipation so visual highlight lands right on consonant onset
    const VISUAL_ATTACK_LEAD_SEC = 0.016;
    let cursor = 0;

    // Immediately lock onto first spoken character
    this.emitLiveKaraokeTick(spans[0].tokenIdx, 0);

    const tick = () => {
      if (sessionId !== this.playSessionId) return;
      const heardElapsed = Math.max(0, ctx.currentTime - startCtxTime - outputDelaySec);
      const frac = Math.min(1, heardElapsed / durationSec);
      const visualTime = heardElapsed + VISUAL_ATTACK_LEAD_SEC;

      // O(1) advancing cursor that HOLDS cleanly during inter-phrase comma pauses instead of jumping early
      while (cursor > 0 && visualTime < spans[cursor].startSec) {
        cursor--;
      }
      while (cursor + 1 < spanCount && visualTime >= spans[cursor + 1].startSec) {
        cursor++;
      }

      this.emitLiveKaraokeTick(spans[cursor].tokenIdx, frac);

      if (frac < 1) {
        this.karaokeRafId = window.requestAnimationFrame(tick);
      } else {
        this.karaokeRafId = null;
      }
    };

    this.karaokeRafId = window.requestAnimationFrame(tick);
  }

  private cancelActiveAudio(): void {
    this.stopKaraokeTicker();
    if (this.pauseTimer !== null) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    if (this.endTimer !== null) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
    if (this.activeAbort) {
      try {
        this.activeAbort.abort();
      } catch {
        // ignore
      }
      this.activeAbort = null;
    }
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // ignore
      }
      this.activeSource = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  private buildSynthOpts(
    clause: SutraRecitationClause,
    mode: CanonicalHanSutraAudioMode,
    rate: number,
    preset: HanArticulationPresetId,
    articulation: HanArticulationConfig
  ): { key: string; opts: ProgrammaticHanSynthesisOptions } {
    const style = styleForMode(mode);
    const isMantra = clause.kind === 'dharani' ? true : undefined;
    const aKey = [
      articulation.syllablePacing.toFixed(2),
      articulation.elongationRatio.toFixed(2),
      articulation.conjunctTightness.toFixed(2),
      articulation.pauseScale.toFixed(2),
      articulation.timbreSteadiness.toFixed(2),
      articulation.warmthDb.toFixed(1),
      articulation.presenceDb.toFixed(1),
    ].join(',');
    const key = `matcha|${style}|${preset}|${rate.toFixed(2)}|${isMantra ? 'm' : 'a'}|${aKey}|${clause.text}`;
    return {
      key,
      opts: {
        rate,
        isMantraContext: isMantra,
        style,
        preset,
        articulation,
      },
    };
  }

  private putClauseCache(key: string, value: CachedClauseAudio): void {
    if (this.clauseCache.size >= MAX_CLAUSE_AUDIO_CACHE) {
      const oldest = this.clauseCache.keys().next().value;
      if (oldest !== undefined) this.clauseCache.delete(oldest);
    }
    this.clauseCache.set(key, value);
  }

  private async getOrSynthesizeClause(
    clause: SutraRecitationClause,
    priority: 'high' | 'low' = 'high',
    signal?: AbortSignal
  ): Promise<CachedClauseAudio> {
    const { key, opts } = this.buildSynthOpts(
      clause,
      this.state.mode,
      this.state.rate,
      this.state.articulationPreset,
      this.state.articulation
    );
    const cached = this.clauseCache.get(key);
    if (cached) return cached;

    const inflight = this.inflightSynth.get(key);
    if (inflight) return inflight;

    const p = synthesizeProgrammaticHanAsync(clause.text, opts, key, priority)
      .then((res) => {
        const entry: CachedClauseAudio = {
          channels: res.channels,
          pcm48k: res.pcm48k,
          g2p: res.g2p,
          charTimings: res.charTimings,
          durationSec: res.durationSec,
        };
        if (entry.pcm48k.length > 0) {
          this.putClauseCache(key, entry);
        }
        return entry;
      })
      .finally(() => {
        this.inflightSynth.delete(key);
      });

    this.inflightSynth.set(key, p);

    if (signal) {
      return await new Promise<CachedClauseAudio>((resolve, reject) => {
        if (signal.aborted) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        const onAbort = () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        p.then(
          (val) => {
            signal.removeEventListener('abort', onAbort);
            resolve(val);
          },
          (err) => {
            signal.removeEventListener('abort', onAbort);
            reject(err);
          }
        );
      });
    }
    return p;
  }

  public prewarmClause(
    clauseText: string,
    kind: 'head' | 'text' | 'dharani' = 'text'
  ): void {
    if (!clauseText.trim() || this.state.mode === 'instant-corrected-speech') return;
    if (this.state.modelProgress.status !== 'ready') return;
    const dummy: SutraRecitationClause = {
      paraIndex: 0,
      clauseIndex: 0,
      globalIndex: 0,
      text: clauseText,
      kind,
      isGatha: false,
      pauseAfterMs: kind === 'dharani' ? 110 : 100,
    };
    void this.getOrSynthesizeClause(dummy, 'low').catch(() => {});
  }

  private prefetchUpcoming(startIdx: number, sessionId: number): void {
    if (this.state.mode === 'instant-corrected-speech') return;
    void (async () => {
      for (let offset = 1; offset <= 4; offset++) {
        if (sessionId !== this.playSessionId) return;
        const target = this.clauses[startIdx + offset];
        if (!target) return;
        try {
          await this.getOrSynthesizeClause(target, 'low');
        } catch {
          return;
        }
      }
    })();
  }

  private async playFromClauseIndex(startIdx: number, isAutoAdvance = false): Promise<void> {
    this.cancelActiveAudio();
    // Preserve background worker prefetches during natural clause-to-clause auto-advance
    // so upcoming verses stay warm in cache with 0ms gap!
    if (!isAutoAdvance) {
      cancelQueuedProgrammaticHanPrefetches();
    }
    const sessionId = ++this.playSessionId;

    if (startIdx < 0 || startIdx >= this.clauses.length) {
      this.patchState({
        isPlaying: false,
        isLoadingClause: false,
        activeCharIndex: null,
        progressFraction: 0,
      });
      return;
    }

    const clause = this.clauses[startIdx];
    const isNeural = this.state.mode !== 'instant-corrected-speech';
    const { key: cacheKey } = this.buildSynthOpts(
      clause,
      this.state.mode,
      this.state.rate,
      this.state.articulationPreset,
      this.state.articulation
    );
    const cachedImmediate = isNeural ? this.clauseCache.get(cacheKey) : undefined;
    const g2pPreview =
      cachedImmediate?.g2p ??
      analyzeBuddhistChineseG2p(
        clause.text,
        clause.kind === 'dharani' ? { isMantraContext: true } : undefined
      );
    const firstHanIdx = g2pPreview.tokens.findIndex((t) => t.isHan);

    this.patchState({
      isPlaying: true,
      isLoadingClause: isNeural && !cachedImmediate,
      activeParaIndex: clause.paraIndex,
      activeClauseIndex: startIdx,
      activeClauseText: clause.text,
      activeCharIndex: firstHanIdx >= 0 ? firstHanIdx : null,
      progressFraction: 0,
      activeG2p: g2pPreview,
      error: null,
    });

    if (!isNeural) {
      this.playClauseWithCorrectedSpeech(startIdx, clause, g2pPreview, sessionId);
      return;
    }

    const abortCtrl = new AbortController();
    this.activeAbort = abortCtrl;

    try {
      const ctx = this.ensureAudioContext();
      const synth =
        cachedImmediate ??
        (await this.getOrSynthesizeClause(clause, 'high', abortCtrl.signal));
      if (sessionId !== this.playSessionId) return;

      if (this.state.isLoadingClause || this.state.activeG2p !== synth.g2p) {
        this.patchState({
          isLoadingClause: false,
          activeG2p: synth.g2p,
        });
      }

      this.prefetchUpcoming(startIdx, sessionId);

      if (synth.pcm48k.length === 0) {
        this.scheduleNextClause(startIdx, clause.pauseAfterMs, sessionId);
        return;
      }

      const audioBuffer = this.buildAudioBuffer(ctx, synth.channels);
      if (sessionId !== this.playSessionId) return;

      if ((ctx.state as string) !== 'running') {
        try {
          await Promise.race([
            ctx.resume().catch(() => {}),
            new Promise<void>((r) => setTimeout(r, 260)),
          ]);
        } catch {
          // ignore
        }
        if (sessionId !== this.playSessionId) return;
        if ((ctx.state as string) !== 'running') {
          this.patchState({
            isLoadingClause: false,
            isPlaying: false,
            error: '轻触屏幕开启古汉播音模型',
          });
          return;
        }
      }

      const src = ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(ctx.destination);
      this.activeSource = src;

      // Schedule slightly ahead on the hardware audio clock so `startCtxTime` and
      // `src.start(startCtxTime)` are phase-locked with zero JS scheduling jitter.
      const startCtxTime = ctx.currentTime + 0.012;
      let finished = false;
      const finishClause = () => {
        if (finished) return;
        finished = true;
        this.stopKaraokeTicker();
        if (this.endTimer !== null) {
          clearTimeout(this.endTimer);
          this.endTimer = null;
        }
        if (this.activeSource === src) {
          this.activeSource = null;
        }
        src.onended = null;
        try {
          src.disconnect();
        } catch {
          // ignore
        }
        if (sessionId !== this.playSessionId) return;
        const elapsed = ctx.currentTime - startCtxTime;
        if (
          (ctx.state as string) !== 'running' &&
          synth.durationSec > 0.25 &&
          elapsed < Math.min(0.12, synth.durationSec * 0.4)
        ) {
          this.patchState({
            isPlaying: false,
            error: '音频播放被系统暂停，轻触继续',
          });
          return;
        }
        this.emitProgressOnly(1);
        this.scheduleNextClause(startIdx, clause.pauseAfterMs, sessionId);
      };

      src.onended = finishClause;
      // High-precision timer fallback so sluggish `onended` IPC never adds dead air
      this.endTimer = setTimeout(
        () => {
          if (
            !finished &&
            sessionId === this.playSessionId &&
            (ctx.state as string) === 'running' &&
            ctx.currentTime - startCtxTime >= synth.durationSec - 0.01
          ) {
            finishClause();
          }
        },
        Math.max(40, Math.ceil((synth.durationSec + 0.03) * 1000))
      );

      src.start(startCtxTime);
      this.startKaraokeTicker(
        ctx,
        startCtxTime,
        synth.durationSec,
        synth.g2p,
        synth.charTimings,
        sessionId
      );
    } catch (err) {
      if (sessionId !== this.playSessionId) return;
      if ((err as Error)?.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : String(err);
      this.patchState({
        isLoadingClause: false,
        isPlaying: false,
        activeCharIndex: null,
        error: `古汉播音模型加载受阻（${msg}）。可切换「⚡ 程序审音朗读（零下载）」，或重试加载。`,
      });
    }
  }

  private buildAudioBuffer(ctx: AudioContext, channels: Float32Array[]): AudioBuffer {
    const chCount = Math.max(1, channels.length);
    const len = channels[0]?.length ?? 0;
    const buf = ctx.createBuffer(chCount, len, HAN_PROGRAMMATIC_SAMPLE_RATE);
    for (let c = 0; c < chCount; c++) {
      const ch = channels[c];
      if (ch.buffer instanceof ArrayBuffer) {
        buf.copyToChannel(ch, c);
      } else {
        buf.copyToChannel(new Float32Array(ch), c);
      }
    }
    return buf;
  }

  private playClauseWithCorrectedSpeech(
    idx: number,
    clause: SutraRecitationClause,
    g2p: BuddhistG2pResult,
    sessionId: number
  ): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.patchState({
        isPlaying: false,
        error: '当前浏览器不支持系统语音合成，请使用 48kHz 古汉播音模型。',
      });
      return;
    }

    const spokenText = (g2p.homophoneSafeText || '').trim();
    const hanTokenIndices: number[] = [];
    for (let i = 0; i < g2p.tokens.length; i++) {
      if (g2p.tokens[i].isHan) hanTokenIndices.push(i);
    }
    if (!spokenText || hanTokenIndices.length === 0) {
      this.patchState({ isLoadingClause: false });
      this.scheduleNextClause(idx, clause.pauseAfterMs, sessionId);
      return;
    }

    const utter = new SpeechSynthesisUtterance(spokenText);
    utter.lang = 'zh-CN';
    utter.rate = this.state.rate;

    try {
      const voices = window.speechSynthesis.getVoices();
      const zhVoices = voices.filter((v) => /^zh[-_](CN|TW|HK)/i.test(v.lang));
      if (zhVoices.length > 0) {
        const preferred =
          zhVoices.find((v) => /xiaoxiao|xiaoyi|yaoyao|ting-?ting|female|女/i.test(v.name)) ??
          zhVoices[0];
        utter.voice = preferred;
      }
    } catch {
      // ignore
    }

    let gotNativeBoundary = false;
    const spokenChars = Array.from(spokenText);
    const spokenHanPositions: number[] = [];
    let utf16Pos = 0;
    for (const ch of spokenChars) {
      if (/[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u.test(ch)) {
        spokenHanPositions.push(utf16Pos);
      }
      utf16Pos += ch.length;
    }

    utter.onboundary = (ev) => {
      if (sessionId !== this.playSessionId) return;
      if (typeof ev.charIndex !== 'number') return;
      gotNativeBoundary = true;
      let hanOrd = 0;
      for (let k = 0; k < spokenHanPositions.length; k++) {
        if (spokenHanPositions[k] <= ev.charIndex) hanOrd = k;
        else break;
      }
      const mappedIdx = hanTokenIndices[Math.min(hanTokenIndices.length - 1, hanOrd)];
      const frac = Math.min(1, (hanOrd + 1) / Math.max(1, hanTokenIndices.length));
      this.emitLiveKaraokeTick(mappedIdx, frac);
    };

    const estDurMs = Math.max(350, (hanTokenIndices.length * 225) / Math.max(0.55, this.state.rate));
    const startedAt = performance.now();
    this.speechFallbackTimer = setInterval(() => {
      if (sessionId !== this.playSessionId || gotNativeBoundary) return;
      const frac = Math.min(0.98, (performance.now() - startedAt) / estDurMs);
      const pos = Math.min(hanTokenIndices.length - 1, Math.floor(frac * hanTokenIndices.length));
      this.emitLiveKaraokeTick(hanTokenIndices[pos], frac);
    }, 65);

    utter.onend = () => {
      this.stopKaraokeTicker();
      if (sessionId !== this.playSessionId) return;
      this.emitProgressOnly(1);
      this.scheduleNextClause(idx, clause.pauseAfterMs, sessionId);
    };
    utter.onerror = (ev) => {
      this.stopKaraokeTicker();
      if (sessionId !== this.playSessionId) return;
      if (ev.error === 'interrupted' || ev.error === 'canceled') return;
      this.patchState({
        isPlaying: false,
        error: '系统语音播放中断，建议切换至 48kHz 古汉播音模型。',
      });
    };

    this.patchState({ isLoadingClause: false });
    window.speechSynthesis.speak(utter);
  }

  private scheduleNextClause(currentIdx: number, pauseMs: number, sessionId: number): void {
    const currentClause = this.clauses[currentIdx];
    let nextIdx = currentIdx + 1;

    if (this.loopSingleClause && currentClause) {
      const nextClause = this.clauses[nextIdx];
      if (!nextClause || nextClause.paraIndex !== currentClause.paraIndex) {
        nextIdx = this.clauses.findIndex((c) => c.paraIndex === currentClause.paraIndex);
      }
    }

    if (nextIdx < 0 || nextIdx >= this.clauses.length) {
      this.patchState({
        isPlaying: false,
        isLoadingClause: false,
        activeCharIndex: null,
        progressFraction: 0,
      });
      const cb = this.onNaturalCompleteCb;
      if (cb) {
        try {
          cb();
        } catch {
          // ignore
        }
      }
      return;
    }

    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      if (sessionId !== this.playSessionId) return;
      void this.playFromClauseIndex(nextIdx, true);
    }, Math.max(35, pauseMs));
  }

  public async warmupNeuralModel(): Promise<{
    backend: 'wasm';
    modelRel: string;
    voiceId: HanProgrammaticVoiceId;
  }> {
    warmupProgrammaticHanWorker();
    return {
      backend: 'wasm',
      modelRel: '/audio/prog-han-matcha.bin',
      voiceId: 'matcha-studio',
    };
  }

  public hasCachedModel(): Promise<boolean> {
    return hasCachedProgrammaticHanModel();
  }

  public async exportParagraphWav(paraIndex?: number): Promise<void> {
    await ensureUnihanPinyinLoaded();
    const targetPara = paraIndex ?? this.state.activeParaIndex ?? this.clauses[0]?.paraIndex;
    if (targetPara === undefined || targetPara === null) return;

    const paraClauses = this.clauses.filter((c) => c.paraIndex === targetPara);
    const targetClauses = paraClauses.length > 0 ? paraClauses : this.clauses.slice(0, 12);
    if (targetClauses.length === 0) return;

    const chunks: Float32Array[] = [];
    let totalSamples = 0;
    for (const c of targetClauses) {
      const synth = await this.getOrSynthesizeClause(c, 'high');
      if (synth.pcm48k.length > 0) {
        chunks.push(synth.pcm48k);
        totalSamples += synth.pcm48k.length;
        const gapSamples = Math.round((c.pauseAfterMs / 1000) * HAN_PROGRAMMATIC_SAMPLE_RATE);
        chunks.push(new Float32Array(gapSamples));
        totalSamples += gapSamples;
      }
    }

    if (totalSamples === 0) return;
    const merged = new Float32Array(totalSamples);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    const { encodePcmToWavBytes } = await import('./audioExportEncoder');
    let wavBytes: Uint8Array;
    if (this.state.mode === 'programmatic-han-hall') {
      const stereo = renderNeuralResonanceStereoPcm(merged, {
        sampleRate: HAN_PROGRAMMATIC_SAMPLE_RATE,
        voice: 'female',
        variant: 'hall',
        includeOpeningBell: true,
        tailSec: 0.65,
      });
      wavBytes = encodePcmToWavBytes([stereo.left, stereo.right], HAN_PROGRAMMATIC_SAMPLE_RATE);
    } else {
      wavBytes = encodePcmToWavBytes([merged], HAN_PROGRAMMATIC_SAMPLE_RATE);
    }

    const safeTitle = (this.state.scriptureTitle || '汉文佛经')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 32);
    const filename = `${safeTitle}_第${targetPara + 1}段_48kHz古汉播音模型.wav`;
    const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  public async exportClausesWav(params: {
    scriptureTitle: string;
    clauses: ReadonlyArray<{
      text: string;
      kind?: 'head' | 'text' | 'dharani';
      pauseAfterMs?: number;
    }>;
    label?: string;
  }): Promise<void> {
    await ensureUnihanPinyinLoaded();
    const list = params.clauses
      .filter((c) => c && typeof c.text === 'string' && c.text.trim().length > 0)
      .slice(0, 16);
    if (list.length === 0) return;

    const chunks: Float32Array[] = [];
    let totalSamples = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const pauseAfterMs =
        c.pauseAfterMs ?? (c.kind === 'dharani' ? 200 : /[。！？]$/.test(c.text) ? 240 : 140);
      const clauseObj: SutraRecitationClause = {
        paraIndex: i,
        clauseIndex: i,
        globalIndex: i,
        text: c.text,
        kind: c.kind ?? 'text',
        isGatha: false,
        pauseAfterMs,
      };
      const synth = await this.getOrSynthesizeClause(clauseObj, 'high');
      if (synth.pcm48k.length > 0) {
        chunks.push(synth.pcm48k);
        totalSamples += synth.pcm48k.length;
        const gapSamples = Math.round((pauseAfterMs / 1000) * HAN_PROGRAMMATIC_SAMPLE_RATE);
        chunks.push(new Float32Array(gapSamples));
        totalSamples += gapSamples;
      }
    }

    if (totalSamples === 0) return;
    const merged = new Float32Array(totalSamples);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    const { encodePcmToWavBytes } = await import('./audioExportEncoder');
    let wavBytes: Uint8Array;
    if (this.state.mode === 'programmatic-han-hall') {
      const stereo = renderNeuralResonanceStereoPcm(merged, {
        sampleRate: HAN_PROGRAMMATIC_SAMPLE_RATE,
        voice: 'female',
        variant: 'hall',
        includeOpeningBell: true,
        tailSec: 0.65,
      });
      wavBytes = encodePcmToWavBytes([stereo.left, stereo.right], HAN_PROGRAMMATIC_SAMPLE_RATE);
    } else {
      wavBytes = encodePcmToWavBytes([merged], HAN_PROGRAMMATIC_SAMPLE_RATE);
    }

    const safeTitle = (params.scriptureTitle || '汉文佛经')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 32);
    const suffix = params.label ? `_${params.label}` : '';
    const filename = `${safeTitle}${suffix}_48kHz古汉播音模型.wav`;
    const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}

export const hanSutraAudioEngine = new HanSutraAudioEngine();
