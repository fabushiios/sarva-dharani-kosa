/**
 * src/services/audio/hanSutraAudioEngine.ts
 *
 * Full-Featured Classical Chinese Buddhist Sutra Recitation Orchestrator.
 * Drives clause-by-clause streaming playback across all CBETA / Classical Chinese scriptures:
 *  - Primary: 48,000 Hz Fast 18.6 MB Chinese Neural VITS (`neural-vits-48k`, xiao_ya / chaowen)
 *  - Hall Resonance: 48,000 Hz Neural VITS + Stone-Sanctum FDN Hall DSP (`neural-vits-hall`)
 *  - Zero-Wait Fallback: Buddhist-homophone-corrected instant Web Speech (`instant-corrected-speech`)
 *
 * Features:
 *  - 2-clause lookahead background prefetch in Dedicated Web Worker (zero dead air)
 *  - Live per-character karaoke index (`activeCharIndex`) & clause progress (`progressFraction`)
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
  CHINESE_VITS_SAMPLE_RATE,
  getChineseVitsProgress,
  normalizeHanVitsVoiceId,
  subscribeChineseVitsProgress,
  synthesizeChineseSutraClauseWithVits,
  warmupChineseVitsEngine,
  type HanVitsLoadProgress,
  type HanVitsVoiceId,
} from './chineseVitsOnnxEngine';
import { renderNeuralResonanceStereoPcm } from './neuralResonanceDsp';
import { sanskritAudioEngine } from './sanskritAudioEngine';

export type HanSutraAudioMode =
  | 'neural-vits-48k'
  | 'neural-vits-hall'
  | 'instant-corrected-speech'
  // Legacy aliases accepted seamlessly by setMode()
  | 'neural-kokoro-48k'
  | 'neural-kokoro-hall';

export type CanonicalHanSutraAudioMode =
  | 'neural-vits-48k'
  | 'neural-vits-hall'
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
  mode: CanonicalHanSutraAudioMode;
  voice: HanVitsVoiceId;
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
  modelProgress: HanVitsLoadProgress;
  error: string | null;
}

type StateListener = (state: HanSutraPlaybackState) => void;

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

function normalizeMode(m: unknown): CanonicalHanSutraAudioMode {
  if (m === 'neural-vits-hall' || m === 'neural-kokoro-hall') return 'neural-vits-hall';
  if (m === 'instant-corrected-speech') return 'instant-corrected-speech';
  return 'neural-vits-48k';
}

interface CachedClauseAudio {
  pcm48k: Float32Array;
  g2p: BuddhistG2pResult;
  durationSec: number;
}

interface CharTimeSpan {
  tokenIdx: number;
  startRatio: number;
  endRatio: number;
}

function buildCharTimeSpans(g2p: BuddhistG2pResult): CharTimeSpan[] {
  const weights: Array<{ tokenIdx: number; weight: number }> = [];
  let total = 0;
  for (let i = 0; i < g2p.tokens.length; i++) {
    const tok = g2p.tokens[i];
    if (tok.isGloss) {
      if (tok.glossKind === 'verse-num') {
        total += 0.85;
      }
      continue;
    }
    if (tok.isHan) {
      const w = tok.isElongated ? 1.45 : tok.conjunctRole === 'lead' ? 0.68 : 1.0;
      weights.push({ tokenIdx: i, weight: w });
      total += w;
    } else if (/[。！？!?]/.test(tok.char)) {
      total += 1.6;
    } else if (/[，、；：,;:—…]/.test(tok.char)) {
      total += 0.9;
    }
  }
  if (weights.length === 0 || total <= 0) return [];

  const spans: CharTimeSpan[] = [];
  let cursor = 0;
  let wPos = 0;
  for (let i = 0; i < g2p.tokens.length; i++) {
    const tok = g2p.tokens[i];
    if (tok.isGloss) {
      if (tok.glossKind === 'verse-num') {
        cursor += 0.85;
      }
      continue;
    }
    if (tok.isHan && wPos < weights.length && weights[wPos].tokenIdx === i) {
      const w = weights[wPos].weight;
      const startRatio = cursor / total;
      cursor += w;
      const endRatio = cursor / total;
      spans.push({ tokenIdx: i, startRatio, endRatio });
      wPos++;
    } else if (/[。！？!?]/.test(tok.char)) {
      cursor += 1.6;
    } else if (/[，、；：,;:—…]/.test(tok.char)) {
      cursor += 0.9;
    }
  }
  return spans;
}

class HanSutraAudioEngine {
  private listeners = new Set<StateListener>();
  private clauses: SutraRecitationClause[] = [];
  private audioCtx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeAbort: AbortController | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private karaokeRafId: number | null = null;
  private onNaturalCompleteCb: (() => void) | null = null;
  private loopSingleClause = false;
  private playSessionId = 0;
  private clauseCache = new Map<string, CachedClauseAudio>();
  private inflightSynth = new Map<string, Promise<CachedClauseAudio>>();

  private state: HanSutraPlaybackState;

  constructor() {
    const savedMode = safeLoadPref<unknown>('mode', 'neural-vits-48k');
    const savedVoice = safeLoadPref<unknown>('voice', 'xiao_ya');
    const savedRate = Number(safeLoadPref<unknown>('rate', 1.0));
    const savedAutoScroll = Boolean(safeLoadPref<unknown>('autoScroll', true));

    this.state = {
      scriptureId: null,
      scriptureTitle: '',
      isPlaying: false,
      isLoadingClause: false,
      mode: normalizeMode(savedMode),
      voice: normalizeHanVitsVoiceId(savedVoice),
      rate: Number.isFinite(savedRate) ? Math.max(0.5, Math.min(2.0, savedRate)) : 1.0,
      autoScroll: savedAutoScroll,
      loopParagraph: false,
      activeParaIndex: null,
      activeClauseIndex: null,
      totalClauses: 0,
      activeClauseText: '',
      activeCharIndex: null,
      progressFraction: 0,
      activeG2p: null,
      modelProgress: getChineseVitsProgress(),
      error: null,
    };

    subscribeChineseVitsProgress((prog) => {
      this.patchState({ modelProgress: prog });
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

  private activatePlaybackAudioSession(): void {
    try {
      const nav = typeof navigator !== 'undefined'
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
        this.audioCtx = new Ctor({ sampleRate: CHINESE_VITS_SAMPLE_RATE });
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
    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({ mode: canonical, error: null });
    if (wasPlaying && this.clauses.length > 0) {
      void this.playFromClauseIndex(resumeIdx);
    }
  }

  public setVoice(voice: HanVitsVoiceId | string): void {
    const normalized = normalizeHanVitsVoiceId(voice);
    if (this.state.voice === normalized) return;
    safeSavePref('voice', normalized);
    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({ voice: normalized, error: null });
    if (wasPlaying && this.clauses.length > 0 && this.state.mode !== 'instant-corrected-speech') {
      void this.playFromClauseIndex(resumeIdx);
    }
  }

  public setRate(rate: number): void {
    const clamped = Math.max(0.5, Math.min(2.0, Number(rate) || 1.0));
    if (Math.abs(this.state.rate - clamped) < 0.005) return;
    safeSavePref('rate', clamped);
    const wasPlaying = this.state.isPlaying;
    const resumeIdx = this.state.activeClauseIndex ?? 0;
    this.patchState({ rate: clamped });
    if (wasPlaying && this.clauses.length > 0) {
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

  /**
   * Starts reciting a Chinese Buddhist scripture from the given paragraph index (default 0).
   */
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

  /**
   * Direct 1-to-1 clause playback used by the unified native Douyin Theater stage,
   * where each `DharaniVerse` corresponds to exactly one crisp single-line clause.
   */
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
        (c.kind === 'dharani' ? 210 : /[。！？]$/.test(c.text) ? 240 : 140),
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

    await this.playFromClauseIndex(startIdx);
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
  }

  private startKaraokeTicker(
    ctx: AudioContext,
    startCtxTime: number,
    durationSec: number,
    g2p: BuddhistG2pResult,
    sessionId: number
  ): void {
    this.stopKaraokeTicker();
    if (typeof window === 'undefined' || durationSec <= 0.05) return;
    const spans = buildCharTimeSpans(g2p);
    if (spans.length === 0) return;

    let lastCharIdx = -1;
    let lastProgressTick = 0;

    const tick = () => {
      if (sessionId !== this.playSessionId) return;
      const elapsed = Math.max(0, ctx.currentTime - startCtxTime);
      const frac = Math.min(1, elapsed / durationSec);
      let curCharIdx = spans[spans.length - 1].tokenIdx;
      for (let i = 0; i < spans.length; i++) {
        if (frac < spans[i].endRatio) {
          curCharIdx = spans[i].tokenIdx;
          break;
        }
      }
      const now = performance.now();
      if (curCharIdx !== lastCharIdx || now - lastProgressTick >= 90) {
        lastCharIdx = curCharIdx;
        lastProgressTick = now;
        this.patchState({
          activeCharIndex: curCharIdx,
          progressFraction: frac,
        });
      }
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

  private cacheKeyFor(
    text: string,
    voice: HanVitsVoiceId,
    rate: number,
    isMantra?: boolean
  ): string {
    return `${voice}|${rate.toFixed(2)}|${isMantra ? 'm' : 'a'}|${text}`;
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
    voice: HanVitsVoiceId,
    rate: number,
    signal?: AbortSignal
  ): Promise<CachedClauseAudio> {
    const isMantra = clause.kind === 'dharani' ? true : undefined;
    const key = this.cacheKeyFor(clause.text, voice, rate, isMantra);
    const cached = this.clauseCache.get(key);
    if (cached) return cached;

    const inflight = this.inflightSynth.get(key);
    if (inflight) return inflight;

    const p = synthesizeChineseSutraClauseWithVits(clause.text, {
      voice,
      speed: rate,
      isMantraContext: isMantra,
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

  /**
   * Pre-synthesizes a single clause silently in the background (e.g., on card focus)
   * when the 18.6 MB VITS model is ready, giving 0ms instant playback when user taps!
   */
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
      pauseAfterMs: kind === 'dharani' ? 210 : 140,
    };
    void this.getOrSynthesizeClause(dummy, this.state.voice, this.state.rate).catch(() => {});
  }

  private prefetchUpcoming(startIdx: number, sessionId: number): void {
    if (this.state.mode === 'instant-corrected-speech') return;
    const voice = this.state.voice;
    const rate = this.state.rate;
    void (async () => {
      for (let offset = 1; offset <= 3; offset++) {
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
      this.patchState({
        isPlaying: false,
        isLoadingClause: false,
        activeCharIndex: null,
        progressFraction: 0,
      });
      return;
    }

    const clause = this.clauses[startIdx];
    const g2pPreview = analyzeBuddhistChineseG2p(
      clause.text,
      clause.kind === 'dharani' ? { isMantraContext: true } : undefined
    );

    this.patchState({
      isPlaying: true,
      isLoadingClause: this.state.mode !== 'instant-corrected-speech',
      activeParaIndex: clause.paraIndex,
      activeClauseIndex: startIdx,
      activeClauseText: clause.text,
      activeCharIndex: g2pPreview.tokens.findIndex((t) => t.isHan),
      progressFraction: 0,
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

      this.prefetchUpcoming(startIdx, sessionId);

      if (synth.pcm48k.length === 0) {
        this.scheduleNextClause(startIdx, clause.pauseAfterMs, sessionId);
        return;
      }

      const audioBuffer = this.buildAudioBufferForMode(ctx, synth.pcm48k);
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
            error: '轻触屏幕开启古汉正音',
          });
          return;
        }
      }

      const src = ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(ctx.destination);
      this.activeSource = src;

      const startCtxTime = ctx.currentTime;
      this.startKaraokeTicker(ctx, startCtxTime, synth.durationSec, synth.g2p, sessionId);

      src.onended = () => {
        this.stopKaraokeTicker();
        if (this.activeSource === src) {
          this.activeSource = null;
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
        this.patchState({ progressFraction: 1 });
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
        activeCharIndex: null,
        error: `神经正音引擎加载受阻（${msg}）。可切换「系统即时语音」朗读，或重试加载。`,
      });
    }
  }

  private buildAudioBufferForMode(ctx: AudioContext, mono48k: Float32Array): AudioBuffer {
    if (this.state.mode === 'neural-vits-hall') {
      const isMale = this.state.voice === 'chaowen';
      const stereo = renderNeuralResonanceStereoPcm(mono48k, {
        sampleRate: CHINESE_VITS_SAMPLE_RATE,
        voice: isMale ? 'male' : 'female',
        variant: 'hall',
        includeOpeningBell: false,
        tailSec: 0.35,
      });
      const buf = ctx.createBuffer(2, stereo.left.length, CHINESE_VITS_SAMPLE_RATE);
      buf.copyToChannel(new Float32Array(stereo.left), 0);
      buf.copyToChannel(new Float32Array(stereo.right), 1);
      return buf;
    }

    const buf = ctx.createBuffer(1, mono48k.length, CHINESE_VITS_SAMPLE_RATE);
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

    const spokenText = (g2p.homophoneSafeText || '').trim();
    if (!spokenText || !g2p.tokens.some((t) => t.isHan)) {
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
        const wantMale = this.state.voice === 'chaowen';
        const preferred =
          zhVoices.find((v) =>
            wantMale
              ? /yunjian|yunxi|yunyang|kangkang|male|男/i.test(v.name)
              : /xiaoxiao|xiaoyi|yaoyao|ting-?ting|female|女/i.test(v.name)
          ) ?? zhVoices[0];
        utter.voice = preferred;
      }
    } catch {
      // ignore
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
      void this.playFromClauseIndex(nextIdx);
    }, Math.max(40, pauseMs));
  }

  public warmupNeuralModel(): Promise<{ backend: 'wasm'; modelRel: string; voiceId: HanVitsVoiceId }> {
    return warmupChineseVitsEngine(this.state.voice);
  }

  /**
   * Synthesizes and downloads the currently active (or specified) paragraph as a studio 48 kHz WAV file.
   */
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
      const synth = await this.getOrSynthesizeClause(c, this.state.voice, this.state.rate);
      if (synth.pcm48k.length > 0) {
        chunks.push(synth.pcm48k);
        totalSamples += synth.pcm48k.length;
        const gapSamples = Math.round((c.pauseAfterMs / 1000) * CHINESE_VITS_SAMPLE_RATE);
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
    if (this.state.mode === 'neural-vits-hall') {
      const stereo = renderNeuralResonanceStereoPcm(merged, {
        sampleRate: CHINESE_VITS_SAMPLE_RATE,
        voice: this.state.voice === 'chaowen' ? 'male' : 'female',
        variant: 'hall',
        includeOpeningBell: true,
        tailSec: 0.65,
      });
      wavBytes = encodePcmToWavBytes([stereo.left, stereo.right], CHINESE_VITS_SAMPLE_RATE);
    } else {
      wavBytes = encodePcmToWavBytes([merged], CHINESE_VITS_SAMPLE_RATE);
    }

    const safeTitle = (this.state.scriptureTitle || '汉文佛经')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 32);
    const filename = `${safeTitle}_第${targetPara + 1}段_48kHz正音诵读.wav`;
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

  /**
   * Synthesizes and downloads an explicit slice of Classical Chinese clauses as 48 kHz WAV
   * (used by the unified Douyin Theater acoustic popover even before playback starts).
   */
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
        c.pauseAfterMs ?? (c.kind === 'dharani' ? 210 : /[。！？]$/.test(c.text) ? 240 : 140);
      const clauseObj: SutraRecitationClause = {
        paraIndex: i,
        clauseIndex: i,
        globalIndex: i,
        text: c.text,
        kind: c.kind ?? 'text',
        isGatha: false,
        pauseAfterMs,
      };
      const synth = await this.getOrSynthesizeClause(clauseObj, this.state.voice, this.state.rate);
      if (synth.pcm48k.length > 0) {
        chunks.push(synth.pcm48k);
        totalSamples += synth.pcm48k.length;
        const gapSamples = Math.round((pauseAfterMs / 1000) * CHINESE_VITS_SAMPLE_RATE);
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
    if (this.state.mode === 'neural-vits-hall') {
      const stereo = renderNeuralResonanceStereoPcm(merged, {
        sampleRate: CHINESE_VITS_SAMPLE_RATE,
        voice: this.state.voice === 'chaowen' ? 'male' : 'female',
        variant: 'hall',
        includeOpeningBell: true,
        tailSec: 0.65,
      });
      wavBytes = encodePcmToWavBytes([stereo.left, stereo.right], CHINESE_VITS_SAMPLE_RATE);
    } else {
      wavBytes = encodePcmToWavBytes([merged], CHINESE_VITS_SAMPLE_RATE);
    }

    const safeTitle = (params.scriptureTitle || '汉文佛经')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 32);
    const suffix = params.label ? `_${params.label}` : '';
    const filename = `${safeTitle}${suffix}_48kHz正音诵读.wav`;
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
