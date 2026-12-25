/**
 * src/core/chanting/phonetic/phoneticChantSession.ts
 *
 * One read-along session over an ordered window of chanting lines.
 *
 *   FrontendChunk (ZIPA token log-probs, 20 ms frames)
 *     -> coarse phone-class posteriors
 *     -> StreamingRecitationTracker (text-constrained Viterbi over the line window)
 *     -> progress / line-completed events
 *     -> per-line forced alignment + GOP scoring once the line's audio is final
 *
 * The line window can be replaced at any time (`replaceLines`) — e.g. when the app rotates to the
 * next lines or the user jumps. Recent posteriors are kept, so the new window is re-decoded from an
 * anchor frame and no chanted syllable is lost across the switch.
 *
 * Pure TypeScript, no DOM: runs in the browser (main thread or worker) and in Node (eval harness).
 */

import { FrameMatrixStore } from './frameMatrixStore';
import { PHONE_CLASS_COUNT, ZIPA_VOCAB_SIZE, tokenMatrixToClassMatrix } from './phoneInventory';
import {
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
import { buildRecitationGraph, type DecoderSyllable } from './recitationGraph';
import type { FrontendChunk } from './streamingFrontend';
import {
  DEFAULT_TRACKER_PARAMS,
  StreamingRecitationTracker,
  type TrackerParams,
  type TrackerUpdate,
} from './streamingRecitationTracker';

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

export interface PhoneticSessionCallbacks {
  onProgress?: (p: PhoneticProgress) => void;
  onLineCompleted?: (e: PhoneticLineCompleted) => void;
  onLineScored?: (e: PhoneticLineScored) => void;
  /** Fires on genuinely accepted chanting syllables to feed poison-proof CAM++ speaker enrollment */
  onConfirmedSpeechSpan?: (span: { startFrame: number; endFrame: number }) => void;
}

export interface PhoneticSessionOptions {
  standard?: PronunciationStandard;
  tracker?: Partial<TrackerParams>;
  /** Frames of audio before line entry included when scoring (default 40 = 0.8 s) */
  scoreLeadFrames?: number;
  /** Frames after completion included when scoring (default 15 = 0.3 s) */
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
  private currentLines: LexiconSyllableInput[][] = [];
  private readonly cb: PhoneticSessionCallbacks;
  private readonly lookup: PinyinLookup;
  private readonly trackerParams: TrackerParams;
  private readonly opts: Required<Omit<PhoneticSessionOptions, 'tracker'>>;
  private readonly pronCache = new Map<string, SyllablePronunciation[]>();
  private lineEntryFrame: number[] = [];
  private currentLine = 0;
  private committedFrame = 0;
  private lastCompleted = 0;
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
      scoreLeadFrames: options.scoreLeadFrames ?? 40,
      scoreTailFrames: options.scoreTailFrames ?? 15,
      disableScoring: options.disableScoring ?? false,
    };
    this.trackerParams = { ...DEFAULT_TRACKER_PARAMS, ...options.tracker };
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
    return line.map((syl, i) => {
      const prevCoda =
        syl.prevIastCoda !== undefined
          ? syl.prevIastCoda
          : i > 0 && line[i - 1].iastRaw
            ? (extractTrailingIastCoda(line[i - 1].iastRaw) ?? undefined)
            : undefined;
      return compileSyllablePronunciation(
        prevCoda ? { ...syl, prevIastCoda: prevCoda } : syl,
        this.lookup
      );
    });
  }

  private compileLine(line: LexiconSyllableInput[], tag: string): SyllablePronunciation[] {
    const cached = this.pronCache.get(tag);
    if (cached && cached.length === line.length) return cached;
    const prons = this.compileLineSyllables(line);
    this.pronCache.set(tag, prons);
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

    const dec: DecoderSyllable[] = this.pronunciations.map((p) => {
      const selected = selectVariants(p, this.opts.standard);
      return {
        variants:
          selected.length > 0
            ? selected.map((v) => ({ classes: v.phones.map((ph) => ph.cls), cost: v.cost }))
            : // syllable with no readable phones (punctuation leftovers): allow pure skip
              [{ classes: [], cost: 0 }],
      };
    });
    const prevCal = preserveCalibration && this.tracker ? this.tracker.exportSpeakerCalibration() : null;
    const graph = buildRecitationGraph(dec, this.trackerParams);
    this.tracker = new StreamingRecitationTracker(graph, this.trackerParams, this.lineStart);
    this.tracker.resetAt(0, anchorFrame);
    if (prevCal && anchorFrame > 0) {
      this.tracker.importSpeakerCalibration(prevCal);
    }
    this.lineEntryFrame = new Array(lines.length).fill(-1);
    this.lineEntryFrame[0] = anchorFrame;
    this.currentLine = 0;
    this.lastCompleted = 0;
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
    const anchor = Math.max(this.tokens.firstFrame, Math.min(anchorFrame, this.tokens.length));
    this.installLines(lines, tags, anchor, preserveCalibration);
    if (this.lineCount === 0) return;
    const latest = this.tokens.length;
    if (latest > anchor) {
      const sl = this.tokens.slice(anchor, latest);
      const cls = tokenMatrixToClassMatrix(sl.data, sl.numFrames);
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
  }

  /** Re-anchors the cursor at the start of `lineIdx` (manual jump / app-driven navigation). */
  jumpToLine(lineIdx: number, frame = this.tokens.length): void {
    const li = Math.max(0, Math.min(this.lineCount - 1, lineIdx));
    this.currentLine = li;
    this.tracker.resetAt(this.lineStart[li], frame);
    this.lastCompleted = this.lineStart[li];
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
  }

  private lineOfSyllable(globalSyl: number): number {
    // binary search: largest i with lineStart[i] <= globalSyl, clamped to last line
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
    const classFrames =
      numFrames > 0 ? tokenMatrixToClassMatrix(tokenLogProbs, numFrames) : new Float32Array(PHONE_CLASS_COUNT * 0);
    const upd = this.tracker.ingest(startFrame, classFrames, numFrames, commitBefore, speechProbs, frameRms);
    this.handleUpdate(upd);
    this.flushScoring(false);
    const dropTo = Math.max(0, this.committedFrame - HISTORY_FRAMES);
    this.tokens.dropBefore(dropTo);
    this.speechProbs.dropBefore(dropTo);
    this.frameRms.dropBefore(dropTo);
  }

  private handleUpdate(upd: TrackerUpdate): void {
    const gen = this.windowGen;
    const audioMs = upd.frame * FRAME_MS;
    if (upd.lastAcceptedSpan) {
      this.cb.onConfirmedSpeechSpan?.(upd.lastAcceptedSpan);
    }
    if (upd.completed > this.lastCompleted) {
      const prevLine = this.currentLine;
      // A line counts as done once all its syllables are completed.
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
    this.cb.onProgress?.({
      lineIdx: li,
      lineTag: this.tags[li] ?? String(li),
      completedInLine: upd.completed - this.lineStart[li],
      activeFill: upd.activeFill,
      globalCompleted: upd.completed,
      bestCompleted: upd.bestCompleted,
      isVoiced: upd.isVoiced,
      audioMs,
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
      const score = scoreLinePronunciation({
        syllables: p.syllables,
        tokenLogProbs: slice.data,
        numFrames: slice.numFrames,
        standard: this.opts.standard,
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
