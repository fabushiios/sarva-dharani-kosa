/**
 * src/services/audio/hanSutraAudioEngine.ts
 *
 * Full-Featured Classical Chinese Buddhist Sutra Recitation Orchestrator.
 * Drives clause-by-clause streaming playback across any CBETA / Classical Chinese scripture:
 *  - Primary: 48,000 Hz `Kokoro-82M-v1.1-zh` Browser Neural ONNX (`neural-kokoro-48k`)
 *  - Hall Resonance: 48,000 Hz Neural + Stone-Sanctum FDN Hall DSP (`neural-kokoro-hall`)
 *  - Zero-Wait Fallback: Buddhist-homophone-corrected instant Web Speech (`instant-corrected-speech`)
 *
 * Features:
 *  - 2-clause lookahead background prefetch in Dedicated Web Worker (seamless transitions)
 *  - Live per-clause Buddhist G2P + 审音 highlight state for synchronized Ruby & auto-scroll UI
 *  - Mutual exclusion with `sanskritAudioEngine` so two audio tracks never collide
 *  - One-click 48 kHz WAV export of the current paragraph with exact Buddhist pronunciation
 */

import {
  analyzeBuddhistChineseG2p,
  buildSutraRecitationClauses,
  ensureUnihanPinyinLoaded,
  type BuddhistG2pResult,
  type SutraRecitationClause,
} from '../../core/chinese/buddhistG2p';
import {
  CHINESE_KOKORO_SAMPLE_RATE,
  getChineseKokoroProgress,
  subscribeChineseKokoroProgress,
  synthesizeChineseSutraClauseWithKokoro,
  warmupChineseKokoroEngine,
  type HanKokoroVoiceId,
  type KokoroLoadProgress,
} from './chineseKokoroOnnxEngine';
import { renderNeuralResonanceStereoPcm } from './neuralResonanceDsp';
import { encodePcmToWavBytes } from './audioExportEncoder';
import { sanskritAudioEngine } from './sanskritAudioEngine';

export type HanSutraAudioMode =
  | 'neural-kokoro-48k'
  | 'neural-kokoro-hall'
  | 'instant-corrected-speech';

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
  mode: HanSutraAudioMode;
  voice: HanKokoroVoiceId;
  rate: number;
  autoScroll: boolean;
  loopParagraph: boolean;
  activeParaIndex: number | null;
  activeClauseIndex: number | null;
  totalClauses: number;
  activeClauseText: string;
  activeG2p: BuddhistG2pResult | null;
  modelProgress: KokoroLoadProgress;
  error: string | null;
}

type StateListener = (state: HanSutraPlaybackState) => void;

const STORAGE_PREFIX = 'sarva_han_recite_';
const MAX_CLAUSE_AUDIO_CACHE = 64;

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

function isValidVoice(v: unknown): v is HanKokoroVoiceId {
  return v === 'zm_010' || v === 'zf_001' || v === 'zm_009' || v === 'zf_094';
}

function isValidMode(m: unknown): m is HanSutraAudioMode {
  return (
    m === 'neural-kokoro-48k' ||
    m === 'neural-kokoro-hall' ||
    m === 'instant-corrected-speech'
  );
}

interface CachedClauseAudio {
  pcm48k: Float32Array;
  g2p: BuddhistG2pResult;
  durationSec: number;
}

class HanSutraAudioEngine {
  private listeners = new Set<StateListener>();
  private clauses: SutraRecitationClause[] = [];
  private audioCtx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeAbort: AbortController | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private playSessionId = 0;
  private clauseCache = new Map<string, CachedClauseAudio>();
  private inflightSynth = new Map<string, Promise<CachedClauseAudio>>();

  private state: HanSutraPlaybackState;

  constructor() {
    const savedMode = safeLoadPref<unknown>('mode', 'neural-kokoro-48k');
    const savedVoice = safeLoadPref<unknown>('voice', 'zm_010');
    const savedRate = Number(safeLoadPref<unknown>('rate', 0.92));
    const savedAutoScroll = Boolean(safeLoadPref<unknown>('autoScroll', true));

    this.state = {
      scriptureId: null,
      scriptureTitle: '',
      isPlaying: false,
      isLoadingClause: false,
      mode: isValidMode(savedMode) ? savedMode : 'neural-kokoro-48k',
      voice: isValidVoice(savedVoice) ? savedVoice : 'zm_010',
      rate: Number.isFinite(savedRate) ? Math.max(0.7, Math.min(1.35, savedRate)) : 0.92,
      autoScroll: savedAutoScroll,
      loopParagraph: false,
      activeParaIndex: null,
      activeClauseIndex: null,
      totalClauses: 0,
      activeClauseText: '',
      activeG2p: null,
      modelProgress: getChineseKokoroProgress(),
      error: null,
    };

    subscribeChineseKokoroProgress((prog) => {
      this.patchState({ modelProgress: prog });
    });

    // Listen for Sanskrit audio starting so both engines stay mutually exclusive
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

  private patchState(patch: Partial<HanSutraPlaybackState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      try {
        listener(this.state);
      } catch {
        // ignore listener errors
      }
    }
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioCtx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new Ctor({ sampleRate: CHINESE_KOKORO_SAMPLE_RATE });
    }
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  public setMode(mode: HanSutraAudioMode): void {
    if (this.state.mode === mode) return;
    safeSavePref('mode', mode);
    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({ mode, error: null });
    if (wasPlaying && this.clauses.length > 0) {
      void this.playFromClauseIndex(resumeIdx);
    }
  }

  public setVoice(voice: HanKokoroVoiceId): void {
    if (this.state.voice === voice) return;
    safeSavePref('voice', voice);
    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({ voice, error: null });
    if (wasPlaying && this.clauses.length > 0 && this.state.mode !== 'instant-corrected-speech') {
      void this.playFromClauseIndex(resumeIdx);
    }
  }

  public setRate(rate: number): void {
    const clamped = Math.max(0.7, Math.min(1.35, Number(rate) || 0.92));
    if (Math.abs(this.state.rate - clamped) < 0.005) return;
    safeSavePref('rate', clamped);
    this.patchState({ rate: clamped });
  }

  public toggleAutoScroll(): void {
    const next = !this.state.autoScroll;
    safeSavePref('autoScroll', next);
    this.patchState({ autoScroll: next });
  }

  public toggleLoopParagraph(): void {
    this.patchState({ loopParagraph: !this.state.loopParagraph });
  }

  /**
   * Starts reciting a Chinese Buddhist scripture from the given paragraph index (default 0).
   */
  public async playScripture(params: {
    scriptureId: string;
    scriptureTitle: string;
    paragraphs: ReadonlyArray<HanSutraParagraphInput>;
    startParaIndex?: number;
  }): Promise<void> {
    // Stop Sanskrit engine first for clean single-track playback
    try {
      sanskritAudioEngine.stop();
    } catch {
      // ignore
    }

    await ensureUnihanPinyinLoaded();

    const clauses = buildSutraRecitationClauses(params.paragraphs);
    if (clauses.length === 0) {
      this.patchState({ error: '当前经文未检测到可朗读的汉文段落。', isPlaying: false });
      return;
    }

    this.clauses = clauses;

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

  /**
   * Steps to previous or next paragraph while playing (or starts from that paragraph).
   */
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
      void this.playFromClauseIndex(targetClauseIdx);
    }
  }

  public stop(): void {
    this.playSessionId++;
    this.cancelActiveAudio();
    this.patchState({
      isPlaying: false,
      isLoadingClause: false,
      error: null,
    });
  }

  private cancelActiveAudio(): void {
    if (this.pauseTimer !== null) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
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

  private cacheKeyFor(text: string, voice: HanKokoroVoiceId, rate: number): string {
    return `${voice}|${rate.toFixed(2)}|${text}`;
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
    voice: HanKokoroVoiceId,
    rate: number,
    signal?: AbortSignal
  ): Promise<CachedClauseAudio> {
    const key = this.cacheKeyFor(clause.text, voice, rate);
    const cached = this.clauseCache.get(key);
    if (cached) return cached;

    const inflight = this.inflightSynth.get(key);
    if (inflight) return inflight;

    const p = synthesizeChineseSutraClauseWithKokoro(clause.text, {
      voice,
      speed: rate,
      signal,
    })
      .then((res) => {
        const entry: CachedClauseAudio = {
          pcm48k: res.pcm48k,
          g2p: res.g2p,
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
    return p;
  }

  private prefetchUpcoming(startIdx: number, sessionId: number): void {
    if (this.state.mode === 'instant-corrected-speech') return;
    const voice = this.state.voice;
    const rate = this.state.rate;
    // Prefetch next 2 clauses sequentially so neural playback has 0ms dead air
    void (async () => {
      for (let offset = 1; offset <= 2; offset++) {
        if (sessionId !== this.playSessionId) return;
        const target = this.clauses[startIdx + offset];
        if (!target) return;
        try {
          await this.getOrSynthesizeClause(target, voice, rate);
        } catch {
          return;
        }
      }
    })();
  }

  private async playFromClauseIndex(startIdx: number): Promise<void> {
    this.cancelActiveAudio();
    const sessionId = ++this.playSessionId;

    if (startIdx < 0 || startIdx >= this.clauses.length) {
      this.patchState({ isPlaying: false, isLoadingClause: false });
      return;
    }

    const clause = this.clauses[startIdx];
    const g2pPreview = analyzeBuddhistChineseG2p(clause.text);

    this.patchState({
      isPlaying: true,
      isLoadingClause: this.state.mode !== 'instant-corrected-speech',
      activeParaIndex: clause.paraIndex,
      activeClauseIndex: startIdx,
      activeClauseText: clause.text,
      activeG2p: g2pPreview,
      error: null,
    });

    if (this.state.mode === 'instant-corrected-speech') {
      this.playClauseWithCorrectedSpeech(startIdx, clause, g2pPreview, sessionId);
      return;
    }

    const abortCtrl = new AbortController();
    this.activeAbort = abortCtrl;

    try {
      const ctx = this.ensureAudioContext();
      const synth = await this.getOrSynthesizeClause(
        clause,
        this.state.voice,
        this.state.rate,
        abortCtrl.signal
      );
      if (sessionId !== this.playSessionId) return;

      this.patchState({
        isLoadingClause: false,
        activeG2p: synth.g2p,
      });

      // Kick off lookahead prefetch for the next 2 clauses immediately
      this.prefetchUpcoming(startIdx, sessionId);

      if (synth.pcm48k.length === 0) {
        this.scheduleNextClause(startIdx, clause.pauseAfterMs, sessionId);
        return;
      }

      const audioBuffer = this.buildAudioBufferForMode(ctx, synth.pcm48k);
      if (sessionId !== this.playSessionId) return;

      const src = ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(ctx.destination);
      this.activeSource = src;

      src.onended = () => {
        if (this.activeSource === src) {
          this.activeSource = null;
        }
        if (sessionId !== this.playSessionId) return;
        this.scheduleNextClause(startIdx, clause.pauseAfterMs, sessionId);
      };

      src.start(0);
    } catch (err) {
      if (sessionId !== this.playSessionId) return;
      if ((err as Error)?.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : String(err);
      this.patchState({
        isLoadingClause: false,
        isPlaying: false,
        error: `神经正音引擎加载受阻（${msg}）。可切换「极速审音语音」即时朗读，或重试加载。`,
      });
    }
  }

  private buildAudioBufferForMode(ctx: AudioContext, mono48k: Float32Array): AudioBuffer {
    if (this.state.mode === 'neural-kokoro-hall') {
      const isMale = this.state.voice.startsWith('zm_');
      const stereo = renderNeuralResonanceStereoPcm(mono48k, {
        sampleRate: CHINESE_KOKORO_SAMPLE_RATE,
        voice: isMale ? 'male' : 'female',
        variant: 'hall',
        includeOpeningBell: false,
        tailSec: 0.35,
      });
      const buf = ctx.createBuffer(2, stereo.left.length, CHINESE_KOKORO_SAMPLE_RATE);
      buf.copyToChannel(new Float32Array(stereo.left), 0);
      buf.copyToChannel(new Float32Array(stereo.right), 1);
      return buf;
    }

    const buf = ctx.createBuffer(1, mono48k.length, CHINESE_KOKORO_SAMPLE_RATE);
    buf.copyToChannel(new Float32Array(mono48k), 0);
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
        error: '当前浏览器不支持系统语音合成，请使用 48kHz 神经正音引擎。',
      });
      return;
    }

    const utter = new SpeechSynthesisUtterance(g2p.homophoneSafeText || clause.text);
    utter.lang = 'zh-CN';
    utter.rate = this.state.rate;

    // Pick best zh-CN voice if available
    try {
      const voices = window.speechSynthesis.getVoices();
      const zhVoices = voices.filter((v) => /^zh[-_](CN|TW|HK)/i.test(v.lang));
      if (zhVoices.length > 0) {
        const wantMale = this.state.voice.startsWith('zm_');
        const preferred =
          zhVoices.find((v) =>
            wantMale
              ? /yunjian|yunxi|yunyang|kangkang|male|男/i.test(v.name)
              : /xiaoxiao|xiaoyi|yaoyao|ting-?ting|female|女/i.test(v.name)
          ) ?? zhVoices[0];
        utter.voice = preferred;
      }
    } catch {
      // ignore voice lookup issues
    }

    utter.onend = () => {
      if (sessionId !== this.playSessionId) return;
      this.scheduleNextClause(idx, clause.pauseAfterMs, sessionId);
    };
    utter.onerror = (ev) => {
      if (sessionId !== this.playSessionId) return;
      if (ev.error === 'interrupted' || ev.error === 'canceled') return;
      this.patchState({
        isPlaying: false,
        error: '系统语音播放中断，建议切换至 48kHz 神经正音引擎。',
      });
    };

    this.patchState({ isLoadingClause: false });
    window.speechSynthesis.speak(utter);
  }

  private scheduleNextClause(currentIdx: number, pauseMs: number, sessionId: number): void {
    const currentClause = this.clauses[currentIdx];
    let nextIdx = currentIdx + 1;

    if (this.state.loopParagraph && currentClause) {
      const nextClause = this.clauses[nextIdx];
      if (!nextClause || nextClause.paraIndex !== currentClause.paraIndex) {
        // Loop back to the first clause of the current paragraph
        nextIdx = this.clauses.findIndex((c) => c.paraIndex === currentClause.paraIndex);
      }
    }

    if (nextIdx < 0 || nextIdx >= this.clauses.length) {
      this.patchState({ isPlaying: false, isLoadingClause: false });
      return;
    }

    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      if (sessionId !== this.playSessionId) return;
      void this.playFromClauseIndex(nextIdx);
    }, Math.max(40, pauseMs));
  }

  /**
   * Triggers background warmup of the Kokoro neural model without blocking playback.
   */
  public warmupNeuralModel(): Promise<{ backend: 'webgpu' | 'wasm'; modelRel: string }> {
    return warmupChineseKokoroEngine(this.state.voice);
  }

  /**
   * Synthesizes and downloads the currently active (or specified) paragraph as a studio 48 kHz WAV file.
   */
  public async exportParagraphWav(paraIndex?: number): Promise<void> {
    await ensureUnihanPinyinLoaded();
    const targetPara = paraIndex ?? this.state.activeParaIndex ?? this.clauses[0]?.paraIndex;
    if (targetPara === undefined || targetPara === null) return;

    const paraClauses = this.clauses.filter((c) => c.paraIndex === targetPara);
    if (paraClauses.length === 0) return;

    const chunks: Float32Array[] = [];
    let totalSamples = 0;
    for (const c of paraClauses) {
      const synth = await this.getOrSynthesizeClause(c, this.state.voice, this.state.rate);
      if (synth.pcm48k.length > 0) {
        chunks.push(synth.pcm48k);
        totalSamples += synth.pcm48k.length;
        const gapSamples = Math.round((c.pauseAfterMs / 1000) * CHINESE_KOKORO_SAMPLE_RATE);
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

    let wavBytes: Uint8Array;
    if (this.state.mode === 'neural-kokoro-hall') {
      const stereo = renderNeuralResonanceStereoPcm(merged, {
        sampleRate: CHINESE_KOKORO_SAMPLE_RATE,
        voice: this.state.voice.startsWith('zm_') ? 'male' : 'female',
        variant: 'hall',
        includeOpeningBell: true,
        tailSec: 0.65,
      });
      wavBytes = encodePcmToWavBytes([stereo.left, stereo.right], CHINESE_KOKORO_SAMPLE_RATE);
    } else {
      wavBytes = encodePcmToWavBytes([merged], CHINESE_KOKORO_SAMPLE_RATE);
    }

    const safeTitle = (this.state.scriptureTitle || '汉文佛经')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 32);
    const filename = `${safeTitle}_第${targetPara + 1}段_正音诵读_48kHz.wav`;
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
