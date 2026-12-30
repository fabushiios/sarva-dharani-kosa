/**
 * src/core/chanting/phonetic/phoneticChantSession.ts
 *
 * One read-along session over an ordered window of chanting lines.
 *
 *   FrontendChunk (ZIPA token log-probs, 20 ms frames)
 *     -> 37-phone PanPhon soft-confusion posteriors
 *     -> StreamingRecitationTracker (text-constrained WFST with Disfluency self-repeat arcs
 *        and dynamic per-source reading-style cost biases)
 *     -> OnlineReadingStyleDetector (Bayesian 127-dim CTC likelihood over 梵音 / 拼读 / 古汉)
 *     -> progress / line-completed / style-detected events
 *     -> per-line Alignment-Free CTC-GOP + physical Sanskrit scoring once audio is final
 *
 * Pure TypeScript, no DOM: runs in the browser (main thread or worker) and in Node (eval harness).
 */

import { FrameMatrixStore } from './frameMatrixStore';
import {
  TRACK_PHONE_COUNT,
  ZIPA_VOCAB_SIZE,
  greedyDecodeTokens,
  tokenMatrixToTrackMatrix,
  type SoftConfusionMode,
} from './phoneInventory';
import {
  PRON_SOURCE_BIT,
  collectTrackVariants,
  compileSyllablePronunciation,
  extractTrailingIastCoda,
  type LexiconSyllableInput,
  type PinyinLookup,
  type SyllablePronunciation,
} from './pronunciationLexicon';
import {
  scoreLinePronunciation,
  selectVariants,
  type LineScore,
  type PronunciationStandard,
} from './pronunciationScorer';
import {
  OnlineReadingStyleDetector,
  type DetectedReadingStyle,
  type ReadingStyleSnapshot,
  type VisibleStyleSources,
} from './readingStyleDetector';
import { buildRecitationGraph, type DecoderSyllable } from './recitationGraph';
import type { FrontendChunk } from './streamingFrontend';
import {
  DEFAULT_TRACKER_PARAMS,
  StreamingRecitationTracker,
  type TrackerParams,
  type TrackerUpdate,
} from './streamingRecitationTracker';

export type ChantingPracticeMode = 'flow' | 'coach';
export type ChantingNoiseDefenseMode = 'auto' | 'quiet';

export interface PhoneticProgress {
  /** Line (index in the current window) the cursor is in */
  lineIdx: number;
  lineTag: string;
  /** Syllables of that line confidently completed */
  completedInLine: number;
  /** Karaoke fill [0,1) of the current syllable */
  activeFill: number;
  /** Syllables completed since the start of the window */
  globalCompleted: number;
  /** Tentative (unconfirmed) completed count of the best hypothesis */
  bestCompleted: number;
  /** Speech-like evidence in the last ~160 ms */
  isVoiced: boolean;
  /** Audio time (ms since session start) of this decision */
  audioMs: number;
  /** Online-inferred reading style (`sanskrit` | `modern` | `classical`) */
  detectedStyle?: DetectedReadingStyle;
  /** Posterior confidence (0..1) of the inferred reading style */
  styleConfidence?: number;
  /** True once acoustic evidence has confidently locked onto a reading style */
  styleLocked?: boolean;
}

export interface PhoneticLineCompleted {
  lineIdx: number;
  lineTag: string;
  /** Audio time (ms) at which completion was decided */
  audioMs: number;
  /** Number of lines finished by this update (>1 when the user skipped ahead) */
  advanceSteps: number;
}

export interface PhoneticLineScored {
  lineIdx: number;
  lineTag: string;
  score: LineScore;
}

export interface PhoneticSessionDiagnostics {
  style: ReadingStyleSnapshot;
  chatterFrames: number;
  chatterBreakerActive: boolean;
  userRefRms: number;
  confirmedGlobal: number;
  bestGlobal: number;
  recentIpa: string;
  practiceMode: ChantingPracticeMode;
  noiseDefense: ChantingNoiseDefenseMode;
  standard: PronunciationStandard;
}

export interface PhoneticSessionCallbacks {
  onProgress?: (p: PhoneticProgress) => void;
  onLineCompleted?: (e: PhoneticLineCompleted) => void;
  onLineScored?: (e: PhoneticLineScored) => void;
  /** Fires on genuinely accepted chanting syllables to feed poison-proof CAM++ speaker enrollment */
  onConfirmedSpeechSpan?: (span: { startFrame: number; endFrame: number }) => void;
  /** Fires whenever online reading-style detection changes style or lock status */
  onStyleDetected?: (snap: ReadingStyleSnapshot) => void;
}

export interface PhoneticSessionOptions {
  standard?: PronunciationStandard;
  practiceMode?: ChantingPracticeMode;
  noiseDefense?: ChantingNoiseDefenseMode;
  visibleSources?: VisibleStyleSources;
  programmatic?: boolean;
  tracker?: Partial<TrackerParams>;
  /** Frames of audio before line entry included when scoring (default 14 = 280 ms) */
  scoreLeadFrames?: number;
  /** Frames after completion included when scoring (default 10 = 200 ms) */
  scoreTailFrames?: number;
  /** Disable scoring (eval of tracking only) */
  disableScoring?: boolean;
}

const FRAME_MS = 20;
/** Posterior history kept for re-decoding and scoring (~40 s) */
const HISTORY_FRAMES = 2000;

interface PendingScore {
  lineIdx: number;
  lineTag: string;
  syllables: SyllablePronunciation[];
  startFrame: number;
  endFrame: number;
}

export class PhoneticChantSession {
  lineCount = 0;
  lineStart: Int32Array = new Int32Array(1);
  pronunciations: SyllablePronunciation[] = [];
  private tags: string[] = [];
  private tracker!: StreamingRecitationTracker;
  private readonly tokens = new FrameMatrixStore(ZIPA_VOCAB_SIZE);
  private readonly speechProbs = new FrameMatrixStore(1);
  private readonly frameRms = new FrameMatrixStore(1);
  private readonly styleDetector: OnlineReadingStyleDetector;
  private currentLines: LexiconSyllableInput[][] = [];
  private readonly cb: PhoneticSessionCallbacks;
  private readonly lookup: PinyinLookup;
  private readonly trackerParams: TrackerParams;
  private readonly opts: {
    standard: PronunciationStandard;
    practiceMode: ChantingPracticeMode;
    noiseDefense: ChantingNoiseDefenseMode;
    scoreLeadFrames: number;
    scoreTailFrames: number;
    disableScoring: boolean;
  };
  private readonly pronCache = new Map<string, SyllablePronunciation[]>();
  private lineEntryFrame: number[] = [];
  private currentLine = 0;
  private committedFrame = 0;
  private lastCompleted = 0;
  private lastBestCompleted = 0;
  private lastEmittedStyleKey = '';
  private windowGen = 0;
  private pending: PendingScore[] = [];

  constructor(
    lines: LexiconSyllableInput[][],
    lookup: PinyinLookup,
    callbacks: PhoneticSessionCallbacks = {},
    options: PhoneticSessionOptions = {},
    tags?: string[]
  ) {
    this.cb = callbacks;
    this.lookup = lookup;
    this.opts = {
      standard: options.standard ?? 'any-column',
      practiceMode: options.practiceMode ?? 'flow',
      noiseDefense: options.noiseDefense ?? 'auto',
      scoreLeadFrames: options.scoreLeadFrames ?? 14,
      scoreTailFrames: options.scoreTailFrames ?? 10,
      disableScoring: options.disableScoring ?? false,
    };
    this.trackerParams = {
      ...DEFAULT_TRACKER_PARAMS,
      lookaheadSyllables: 40,
      mispronounceCost: 4.5,
      numClasses: TRACK_PHONE_COUNT,
      enableRepeatArcs: true,
      ...options.tracker,
    };
    this.styleDetector = new OnlineReadingStyleDetector(
      options.visibleSources ?? { iast: true, phonetic: true, classical: false }
    );
    this.installLines(lines, tags ?? lines.map((_, i) => String(i)), 0);
  }

  get line(): number {
    return this.currentLine;
  }

  get currentTag(): string {
    return this.tags[this.currentLine] ?? '';
  }

  get windowTags(): readonly string[] {
    return this.tags;
  }

  /** Frame at which the cursor's current line is assumed to have started */
  get currentLineEntryFrame(): number {
    return Math.max(0, this.lineEntryFrame[this.currentLine] ?? 0);
  }

  /** One past the newest frame with posteriors */
  get latestFrame(): number {
    return this.tokens.length;
  }

  getStyleSnapshot(): ReadingStyleSnapshot {
    return this.styleDetector.getSnapshot();
  }

  getDiagnostics(): PhoneticSessionDiagnostics {
    const latest = this.tokens.length;
    const from = Math.max(this.tokens.firstFrame, latest - 40);
    let recentIpa = '';
    if (latest > from) {
      const sl = this.tokens.slice(from, latest);
      recentIpa = greedyDecodeTokens(sl.data, 0, sl.numFrames);
    }
    return {
      style: this.styleDetector.getSnapshot(),
      chatterFrames: this.tracker ? this.tracker.currentChatterFrames : 0,
      chatterBreakerActive: this.tracker ? this.tracker.isChatterBreakerActive : false,
      userRefRms: this.tracker ? this.tracker.primarySpeakerRefRms : 0,
      confirmedGlobal: this.lastCompleted,
      bestGlobal: this.lastBestCompleted,
      recentIpa,
      practiceMode: this.opts.practiceMode,
      noiseDefense: this.opts.noiseDefense,
      standard: this.opts.standard,
    };
  }

  private softModeForTracking(): SoftConfusionMode {
    if (this.opts.practiceMode === 'coach' || this.opts.standard === 'sanskrit-strict') {
      return 'balanced';
    }
    return 'flow';
  }

  private hasMultiplePronSources(): boolean {
    let mask = 0;
    for (let i = 0; i < this.pronunciations.length; i++) {
      const bySrc = this.pronunciations[i].variantsBySource;
      if (bySrc) {
        if (bySrc.iast.length > 0) mask |= 1;
        if (bySrc.phonetic.length > 0) mask |= 2;
        if (bySrc.classical.length > 0) mask |= 4;
      }
      if (mask !== 0 && (mask & (mask - 1)) !== 0) return true;
    }
    return false;
  }

  private applyTrackerDynamicControls(): void {
    if (!this.tracker) return;
    this.tracker.setNoiseDefense(this.opts.noiseDefense);
    this.tracker.setPracticeMode(this.opts.practiceMode);
    if (this.opts.standard === 'auto' && this.hasMultiplePronSources()) {
      this.tracker.setStyleBiases(this.styleDetector.getStyleCostBias());
    } else {
      this.tracker.setStyleBiases(null);
    }
  }

  setPracticeMode(mode: ChantingPracticeMode): void {
    if (this.opts.practiceMode === mode) return;
    this.opts.practiceMode = mode;
    this.applyTrackerDynamicControls();
  }

  setNoiseDefense(mode: ChantingNoiseDefenseMode): void {
    if (this.opts.noiseDefense === mode) return;
    this.opts.noiseDefense = mode;
    this.applyTrackerDynamicControls();
  }

  setVisibleSources(sources: VisibleStyleSources): void {
    this.styleDetector.setVisibleSources(sources);
    this.applyTrackerDynamicControls();
  }

  setStandard(standard: PronunciationStandard): void {
    if (this.opts.standard === standard) return;
    this.opts.standard = standard;
    if (this.lineCount > 0 && this.currentLines.length === this.lineCount) {
      const savedLine = this.currentLine;
      const savedInLine = Math.max(0, this.lastCompleted - this.lineStart[savedLine]);
      const anchor = this.tokens.length;
      this.installLines(this.currentLines, this.tags, anchor);
      this.currentLine = Math.min(savedLine, this.lineCount - 1);
      const lineLen = this.lineStart[this.currentLine + 1] - this.lineStart[this.currentLine];
      const clampedInLine = Math.max(0, Math.min(lineLen, savedInLine));
      const globalSyl = this.lineStart[this.currentLine] + clampedInLine;
      this.tracker.resetAt(globalSyl, anchor);
      this.lastCompleted = globalSyl;
      this.lineEntryFrame[this.currentLine] = anchor;
    }
  }

  private compileLineSyllables(line: LexiconSyllableInput[]): SyllablePronunciation[] {
    const isMultiSylLine = line.length >= 2;
    return line.map((syl, i) => {
      const prevCoda =
        syl.prevIastCoda !== undefined
          ? syl.prevIastCoda
          : i > 0 && line[i - 1].iastRaw
            ? (extractTrailingIastCoda(line[i - 1].iastRaw) ?? undefined)
            : undefined;
      return compileSyllablePronunciation(
        prevCoda ? { ...syl, prevIastCoda: prevCoda } : syl,
        this.lookup,
        {
          allowNonInitialZeroOnsetNasalDrop: isMultiSylLine && i > 0,
          allowMultiSylMedialNasalDrop: isMultiSylLine,
        }
      );
    });
  }

  private buildLineCacheKey(line: LexiconSyllableInput[], tag: string): string {
    let key = `${tag}#${line.length}`;
    for (let i = 0; i < line.length; i++) {
      const s = line[i];
      key += `|${s.iastRaw}\x1f${s.modernRaw ?? s.modernCoreChars.join('')}\x1f${s.modernSubChars.join('')}\x1f${s.classicalChars.join('')}\x1f${s.prevIastCoda ?? ''}`;
    }
    return key;
  }

  private compileLine(line: LexiconSyllableInput[], tag: string): SyllablePronunciation[] {
    const cacheKey = this.buildLineCacheKey(line, tag);
    const cached = this.pronCache.get(cacheKey);
    if (cached && cached.length === line.length) return cached;
    const prons = this.compileLineSyllables(line);
    this.pronCache.set(cacheKey, prons);
    if (this.pronCache.size > 64) {
      const first = this.pronCache.keys().next().value;
      if (first !== undefined) this.pronCache.delete(first);
    }
    return prons;
  }

  private installLines(
    lines: LexiconSyllableInput[][],
    tags: string[],
    anchorFrame: number,
    preserveCalibration = true
  ): void {
    this.windowGen += 1;
    this.currentLines = lines;
    this.lineCount = lines.length;
    this.tags = tags.slice(0, lines.length);
    this.lineStart = new Int32Array(lines.length + 1);
    this.pronunciations = [];
    lines.forEach((line, i) => {
      this.lineStart[i] = this.pronunciations.length;
      // untagged lines must not share cache entries
      const prons = tags[i] ? this.compileLine(line, tags[i]) : this.compileLineSyllables(line);
      this.pronunciations.push(...prons);
    });
    this.lineStart[lines.length] = this.pronunciations.length;

    const multiColumn = this.opts.standard === 'auto' || this.opts.standard === 'any-column';
    const dec: DecoderSyllable[] = this.pronunciations.map((p) => {
      const bySrc = p.variantsBySource;
      const srcMask =
        (bySrc?.iast.length ? 1 : 0) |
        (bySrc?.phonetic.length ? 2 : 0) |
        (bySrc?.classical.length ? 4 : 0);
      const isSingleSourceSyl = srcMask === 0 || (srcMask & (srcMask - 1)) === 0;
      if (multiColumn) {
        const trackVars = collectTrackVariants(p, 24);
        return {
          variants:
            trackVars.length > 0
              ? isSingleSourceSyl
                ? trackVars.map((v) => ({ classes: v.classes, cost: v.cost, sourceMask: 0 }))
                : trackVars
              : [{ classes: [], cost: 0 }],
        };
      }
      const selected = selectVariants(p, this.opts.standard);
      return {
        variants:
          selected.length > 0
            ? selected.map((v) => ({
                classes: v.phones.map((ph) => ph.track),
                cost: v.cost,
                sourceMask: isSingleSourceSyl ? 0 : PRON_SOURCE_BIT[v.source],
              }))
            : [{ classes: [], cost: 0 }],
      };
    });
    const prevCal = preserveCalibration && this.tracker ? this.tracker.exportSpeakerCalibration() : null;
    const graph = buildRecitationGraph(dec, {
      ...this.trackerParams,
      lineStarts: this.lineStart,
      enableLineRestartArcs: true,
    });
    this.tracker = new StreamingRecitationTracker(graph, this.trackerParams, this.lineStart);
    this.tracker.resetAt(0, anchorFrame);
    if (prevCal && anchorFrame > 0) {
      this.tracker.importSpeakerCalibration(prevCal);
    }
    this.applyTrackerDynamicControls();
    this.lineEntryFrame = new Array(lines.length).fill(-1);
    this.lineEntryFrame[0] = anchorFrame;
    this.currentLine = 0;
    this.lastCompleted = 0;
    this.lastBestCompleted = 0;
  }

  /**
   * Replaces the line window. Decoding restarts at the beginning of `lines[0]` from `anchorFrame`
   * (defaults to the newest frame); stored posteriors after the anchor are re-decoded immediately.
   */
  replaceLines(
    lines: LexiconSyllableInput[][],
    tags: string[],
    anchorFrame = this.tokens.length,
    preserveCalibration = true
  ): void {
    if (!preserveCalibration) {
      this.pending = [];
    }
    const prevSameLineInLine =
      preserveCalibration &&
      this.lineCount > 0 &&
      tags.length > 0 &&
      this.tags[this.currentLine] === tags[0]
        ? Math.max(0, this.lastCompleted - this.lineStart[this.currentLine])
        : 0;
    const anchorBeforeClamp = Math.min(anchorFrame, this.tokens.length);
    const anchorScrolledOut = prevSameLineInLine > 0 && anchorBeforeClamp < this.tokens.firstFrame;
    const anchor = Math.max(this.tokens.firstFrame, anchorBeforeClamp);
    this.installLines(lines, tags, anchor, preserveCalibration);
    if (this.lineCount === 0) return;
    const newLine0Len = this.lineStart[1] - this.lineStart[0];
    const minPreservedInLine = Math.min(newLine0Len, prevSameLineInLine);
    const latest = this.tokens.length;
    if (anchorScrolledOut && minPreservedInLine > 0) {
      this.tracker.resetAt(minPreservedInLine, latest);
      this.lastCompleted = minPreservedInLine;
      this.lastBestCompleted = minPreservedInLine;
      return;
    }
    if (latest > anchor) {
      const sl = this.tokens.slice(anchor, latest);
      const cls = tokenMatrixToTrackMatrix(sl.data, sl.numFrames, this.softModeForTracking());
      const spSl =
        this.speechProbs.length >= latest && this.speechProbs.firstFrame <= anchor
          ? this.speechProbs.slice(anchor, latest).data
          : undefined;
      const rmsSl =
        this.frameRms.length >= latest && this.frameRms.firstFrame <= anchor
          ? this.frameRms.slice(anchor, latest).data
          : undefined;
      const upd = this.tracker.ingest(
        anchor,
        cls,
        sl.numFrames,
        Math.min(this.committedFrame, latest),
        spSl,
        rmsSl
      );
      this.handleUpdate(upd);
    }
    // Seamless window rotation must NEVER rewind behind already-confirmed syllables on the active line
    if (minPreservedInLine > 0 && this.currentLine === 0 && this.lastCompleted < minPreservedInLine) {
      this.tracker.resetAt(minPreservedInLine, latest);
      this.lastCompleted = minPreservedInLine;
      this.lastBestCompleted = Math.max(this.lastBestCompleted, minPreservedInLine);
    }
  }

  /** Re-anchors the cursor at the start of `lineIdx` (manual jump / app-driven navigation). */
  jumpToLine(lineIdx: number, frame = this.tokens.length): void {
    const li = Math.max(0, Math.min(this.lineCount - 1, lineIdx));
    this.currentLine = li;
    this.tracker.resetAt(this.lineStart[li], frame);
    this.lastCompleted = this.lineStart[li];
    this.lastBestCompleted = this.lineStart[li];
    this.lineEntryFrame[li] = frame;
  }

  /** Re-anchors the cursor at `completedInLine` syllables into the current line (manual tap-to-sync). */
  jumpToSyllable(completedInLine: number, frame = this.tokens.length): void {
    if (this.lineCount === 0) return;
    const li = this.currentLine;
    const lineLen = this.lineStart[li + 1] - this.lineStart[li];
    const clamped = Math.max(0, Math.min(lineLen, Math.round(completedInLine)));
    const globalSyl = this.lineStart[li] + clamped;
    this.tracker.resetAt(globalSyl, frame);
    this.lastCompleted = globalSyl;
    this.lastBestCompleted = globalSyl;
  }

  private lineOfSyllable(globalSyl: number): number {
    let lo = 0;
    let hi = this.lineCount - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStart[mid] <= globalSyl) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  ingest(chunk: FrontendChunk): void {
    const { startFrame, numFrames, tokenLogProbs, commitBefore, speechProbs, frameRms } = chunk;
    if (numFrames > 0) {
      this.tokens.write(startFrame, tokenLogProbs, numFrames);
      const spBuf =
        speechProbs && speechProbs.length >= numFrames
          ? speechProbs.subarray(0, numFrames)
          : new Float32Array(numFrames).fill(1.0);
      this.speechProbs.write(startFrame, spBuf, numFrames);
      if (frameRms && frameRms.length >= numFrames) {
        this.frameRms.write(startFrame, frameRms.subarray(0, numFrames), numFrames);
      }
    }
    this.committedFrame = Math.max(this.committedFrame, Math.min(commitBefore, this.tokens.length));
    if (this.lineCount === 0) return;
    const trackFrames =
      numFrames > 0
        ? tokenMatrixToTrackMatrix(tokenLogProbs, numFrames, this.softModeForTracking())
        : new Float32Array(0);
    const upd = this.tracker.ingest(startFrame, trackFrames, numFrames, commitBefore, speechProbs, frameRms);
    this.handleUpdate(upd);
    this.flushScoring(false);
    const dropTo = Math.max(0, this.committedFrame - HISTORY_FRAMES);
    this.tokens.dropBefore(dropTo);
    this.speechProbs.dropBefore(dropTo);
    this.frameRms.dropBefore(dropTo);
  }

  private observeConfirmedStyle(confirmedRange: {
    prevCompleted: number;
    newCompleted: number;
    startFrame: number;
    endFrame: number;
  }): void {
    const { prevCompleted, newCompleted, startFrame, endFrame } = confirmedRange;
    const count = newCompleted - prevCompleted;
    if (count <= 0) return;
    const sF = Math.max(this.tokens.firstFrame, startFrame);
    const eF = Math.min(this.tokens.length, endFrame);
    if (eF - sF < 2) return;

    const sl = this.tokens.slice(sF, eF);
    const spanLen = sl.numFrames;
    const perSyl = spanLen / count;
    for (let i = 0; i < count; i++) {
      const sylIdx = prevCompleted + i;
      const pron = this.pronunciations[sylIdx];
      if (!pron) continue;
      let maxPrimaryPhones = 3;
      if (pron.variantsBySource) {
        for (const src of ['iast', 'phonetic', 'classical'] as const) {
          const v0 = pron.variantsBySource[src]?.[0];
          if (v0 && v0.phones.length > maxPrimaryPhones) {
            maxPrimaryPhones = v0.phones.length;
          }
        }
      }
      let localS = Math.max(0, Math.floor(i * perSyl) - 1);
      let localE = Math.min(spanLen, Math.ceil((i + 1) * perSyl) + 1);
      const minWin = Math.min(spanLen, maxPrimaryPhones + 2);
      if (localE - localS < minWin) {
        const extra = Math.ceil((minWin - (localE - localS)) / 2);
        localS = Math.max(0, localS - extra);
        localE = Math.min(spanLen, Math.max(localE + extra, localS + minWin));
        localS = Math.max(0, Math.min(localS, localE - minWin));
      }
      this.styleDetector.observeSyllable(pron, sl.data, localS, localE);
    }

    if (this.opts.standard === 'auto') {
      this.tracker.setStyleBiases(
        this.hasMultiplePronSources() ? this.styleDetector.getStyleCostBias() : null
      );
    }
    const snap = this.styleDetector.getSnapshot();
    const styleKey = `${snap.style}:${snap.locked ? 1 : 0}`;
    if (styleKey !== this.lastEmittedStyleKey) {
      this.lastEmittedStyleKey = styleKey;
      this.cb.onStyleDetected?.(snap);
    }
  }

  private handleUpdate(upd: TrackerUpdate): void {
    const gen = this.windowGen;
    const audioMs = upd.frame * FRAME_MS;
    this.lastBestCompleted = upd.bestCompleted;
    if (upd.lastAcceptedSpan) {
      this.cb.onConfirmedSpeechSpan?.(upd.lastAcceptedSpan);
    }
    if (upd.confirmedRange) {
      this.observeConfirmedStyle(upd.confirmedRange);
    }
    if (upd.completed > this.lastCompleted) {
      const prevLine = this.currentLine;
      let newLine = prevLine;
      while (newLine < this.lineCount && upd.completed >= this.lineStart[newLine + 1]) newLine++;
      for (let li = prevLine; li < newLine; li++) {
        if (!this.opts.disableScoring) {
          const entry = Math.max(0, (this.lineEntryFrame[li] ?? 0) - this.opts.scoreLeadFrames);
          this.pending.push({
            lineIdx: li,
            lineTag: this.tags[li] ?? String(li),
            syllables: this.pronunciations.slice(this.lineStart[li], this.lineStart[li + 1]),
            startFrame: entry,
            endFrame: upd.frame + this.opts.scoreTailFrames,
          });
        }
        if (li + 1 < this.lineCount) {
          const exactEntry = this.tracker.getLineEntryFrame(
            this.lineStart[li + 1],
            this.lineStart[li + 2]
          );
          const floorEntry = this.lineEntryFrame[li] ?? 0;
          this.lineEntryFrame[li + 1] =
            exactEntry >= 0
              ? Math.max(floorEntry, Math.min(exactEntry, upd.frame))
              : Math.max(floorEntry, upd.frame);
        }
      }
      this.lastCompleted = upd.completed;
      if (newLine > prevLine) {
        this.currentLine = Math.min(newLine, this.lineCount - 1);
        this.cb.onLineCompleted?.({
          lineIdx: prevLine,
          lineTag: this.tags[prevLine] ?? String(prevLine),
          audioMs,
          advanceSteps: newLine - prevLine,
        });
        if (this.windowGen !== gen) return;
      }
    }

    const li = Math.min(this.lineOfSyllable(upd.completed), this.lineCount - 1);
    const styleSnap = this.styleDetector.getSnapshot();
    this.cb.onProgress?.({
      lineIdx: li,
      lineTag: this.tags[li] ?? String(li),
      completedInLine: upd.completed - this.lineStart[li],
      activeFill: upd.activeFill,
      globalCompleted: upd.completed,
      bestCompleted: upd.bestCompleted,
      isVoiced: upd.isVoiced,
      audioMs,
      detectedStyle: styleSnap.style,
      styleConfidence: styleSnap.confidence,
      styleLocked: styleSnap.locked,
    });
  }

  /** Scores pending lines whose audio is final (or all of them when `force`). */
  private flushScoring(force: boolean): void {
    if (this.pending.length === 0) return;
    const remaining: PendingScore[] = [];
    for (const p of this.pending) {
      if (!force && p.endFrame > this.committedFrame) {
        remaining.push(p);
        continue;
      }
      const slice = this.tokens.slice(p.startFrame, p.endFrame);
      const rmsSlice =
        this.frameRms.length >= slice.startFrame + slice.numFrames &&
        this.frameRms.firstFrame <= slice.startFrame
          ? this.frameRms.slice(slice.startFrame, slice.startFrame + slice.numFrames).data
          : undefined;
      const styleSnap = this.styleDetector.getSnapshot();
      const score = scoreLinePronunciation({
        syllables: p.syllables,
        tokenLogProbs: slice.data,
        numFrames: slice.numFrames,
        standard: this.opts.standard,
        frameRms: rmsSlice,
        resolvedStyle: this.opts.standard === 'auto' ? styleSnap.style : undefined,
      });
      // make frames global
      for (const s of score.syllables) {
        s.startFrame += slice.startFrame;
        s.endFrame += slice.startFrame;
      }
      this.cb.onLineScored?.({ lineIdx: p.lineIdx, lineTag: p.lineTag, score });
    }
    this.pending = remaining;
  }

  /** Call when audio ends (stop button) to flush outstanding scoring. */
  finish(): void {
    this.flushScoring(true);
  }
}
