/**
 * src/services/chanting/programmaticChantingEngine.ts
 *
 * Zero-download, zero-wait programmatic chanting recognition engine ("程序识别"):
 *
 *   mic PCM (48 kHz / 44.1 kHz / 16 kHz)
 *     -> StreamingResampler16k (16 kHz)
 *     -> ProgrammaticPhoneRecognizer (embedded Int8-QAT Conv2d + Causal GRU + 6 ConvNeXt-GLU
 *        + 2-ch gain-invariant Kaldi Log-Mel + Silero-distilled Neural VAD + AcousticSpeechGate
 *        + multi-prototype ProgrammaticSpeakerGuard)
 *     -> FrontendChunk (calibrated 127-dim IPA log-posteriors + neural VAD on 20 ms frame grid)
 *     -> PhoneticChantSession (37-phone PanPhon WFST Viterbi + Gate-2 GOP + Bayesian style lock
 *        + post-line Sanskrit/Mandarin pronunciation scoring)
 *
 * The compact weights ship with the application. No external model fetch is needed.
 */

import {
  getMandarinPinyinsForChar,
  type ChantingLineTarget,
} from '../../core/chanting/chantingAlignmentEngine';
import {
  PhoneticChantSession,
  type ChantingNoiseDefenseMode,
  type ChantingPracticeMode,
} from '../../core/chanting/phonetic/phoneticChantSession';
import { ProgrammaticPhoneRecognizer } from '../../core/chanting/phonetic/programmaticPhoneRecognizer';
import type { PronunciationStandard } from '../../core/chanting/phonetic/pronunciationScorer';
import type { VisibleStyleSources } from '../../core/chanting/phonetic/readingStyleDetector';
import { SAMPLES_PER_OUTPUT_FRAME } from '../../core/chanting/phonetic/streamingFrontend';
import {
  StreamingResampler16k,
  chantingTargetToLexicon,
  type PhoneticEngineCallbacks,
  type PhoneticEngineOptions,
  type PhoneticLiveDiagnostics,
} from './phoneticChantingEngine';
import type { WorkerTelemetry } from './phoneRecognizer.worker';

/** Coalesce up to 40 ms (640 samples @ 16 kHz = 2 frames) per synchronous DSP step. */
const STEP_HOP_SAMPLES_16K = SAMPLES_PER_OUTPUT_FRAME * 2;

export class ProgrammaticChantingEngine {
  private session: PhoneticChantSession | null = null;
  private recognizer: ProgrammaticPhoneRecognizer | null = null;
  private resampler: StreamingResampler16k | null = null;
  private pendingSamples16k = 0;
  private standard: PronunciationStandard;
  private practiceMode: ChantingPracticeMode;
  private noiseDefense: ChantingNoiseDefenseMode;
  private visibleSources: VisibleStyleSources;
  private lastTelemetry: WorkerTelemetry | null = null;
  private active = false;
  private boundaryGen = 0;

  constructor(
    private readonly callbacks: PhoneticEngineCallbacks,
    standardOrOpts: PronunciationStandard | PhoneticEngineOptions = 'auto'
  ) {
    if (typeof standardOrOpts === 'string') {
      this.standard = standardOrOpts;
      this.practiceMode = 'flow';
      this.noiseDefense = 'auto';
      this.visibleSources = { iast: true, phonetic: true, classical: false };
    } else {
      this.standard = standardOrOpts.standard ?? 'auto';
      this.practiceMode = standardOrOpts.practiceMode ?? 'flow';
      this.noiseDefense = standardOrOpts.noiseDefense ?? 'auto';
      this.visibleSources = standardOrOpts.visibleSources ?? {
        iast: true,
        phonetic: true,
        classical: false,
      };
    }
  }

  /** Programmatic engine requires zero model download and is always ready immediately. */
  static isReady(): boolean {
    return true;
  }

  start(queue: readonly ChantingLineTarget[], inputSampleRate: number): boolean {
    this.dispose();
    this.resampler = new StreamingResampler16k(Math.max(8000, inputSampleRate || 48000));
    this.recognizer = new ProgrammaticPhoneRecognizer({
      noiseDefense: this.noiseDefense,
      enableSoftLeveler: true,
    });
    this.pendingSamples16k = 0;
    this.lastTelemetry = null;

    this.session = new PhoneticChantSession(
      queue.map(chantingTargetToLexicon),
      getMandarinPinyinsForChar,
      {
        onProgress: (p) => this.callbacks.onProgress(p),
        onLineCompleted: (e) => this.callbacks.onLineCompleted(e),
        onLineScored: (e) => this.callbacks.onLineScored(e),
        onStyleDetected: (snap) => this.callbacks.onStyleDetected?.(snap),
        onConfirmedSpeechSpan: (span) => {
          this.recognizer?.enrollConfirmedSpeechSpan(span.startFrame, span.endFrame);
        },
      },
      {
        standard: this.standard,
        practiceMode: this.practiceMode,
        noiseDefense: this.noiseDefense,
        visibleSources: this.visibleSources,
      },
      queue.map((t) => t.segmentKey)
    );
    this.active = true;
    return true;
  }

  get isActive(): boolean {
    return this.active;
  }

  get currentTag(): string {
    return this.session?.currentTag ?? '';
  }

  setStandard(standard: PronunciationStandard): void {
    this.standard = standard;
    this.session?.setStandard(standard);
  }

  setPracticeMode(mode: ChantingPracticeMode): void {
    this.practiceMode = mode;
    this.session?.setPracticeMode(mode);
  }

  setNoiseDefense(mode: ChantingNoiseDefenseMode): void {
    this.noiseDefense = mode;
    this.session?.setNoiseDefense(mode);
    this.recognizer?.setNoiseDefense(mode);
  }

  setVisibleSources(sources: VisibleStyleSources): void {
    this.visibleSources = { ...sources };
    this.session?.setVisibleSources(sources);
  }

  getDiagnostics(): PhoneticLiveDiagnostics | null {
    if (!this.session) return null;
    return {
      session: this.session.getDiagnostics(),
      worker: this.lastTelemetry,
    };
  }

  markAudioBoundary(): void {
    this.boundaryGen += 1;
    this.pendingSamples16k = 0;
    this.recognizer?.markBoundary();
  }

  setQueue(queue: readonly ChantingLineTarget[], restartLine = false): void {
    const s = this.session;
    if (!s || queue.length === 0) return;
    const keys = queue.map((t) => t.segmentKey);
    const cur = s.currentTag;
    const remainingInWindow = s.windowTags.length - s.line;
    const overlap = Math.min(keys.length, remainingInWindow);
    let prefixMatches = !restartLine && keys[0] === cur && overlap >= Math.min(keys.length, 4);
    if (prefixMatches) {
      for (let i = 0; i < overlap; i++) {
        if (s.windowTags[s.line + i] !== keys[i]) {
          prefixMatches = false;
          break;
        }
      }
    }
    if (prefixMatches) return;
    const isSeamlessRotation = !restartLine && keys[0] === cur;
    if (!isSeamlessRotation) {
      this.markAudioBoundary();
    }
    const anchor = isSeamlessRotation ? s.currentLineEntryFrame : s.latestFrame;
    s.replaceLines(queue.map(chantingTargetToLexicon), keys, anchor, isSeamlessRotation);
  }

  syncToSyllable(completedInLine: number): void {
    this.session?.jumpToSyllable(completedInLine);
  }

  private runStep(final: boolean): void {
    if (!this.active || !this.recognizer || !this.session) return;
    const chunk = this.recognizer.step(final);
    if (!chunk) return;
    const t = this.recognizer.telemetry;
    let spMean = 0;
    if (chunk.speechProbs && chunk.speechProbs.length > 0) {
      for (let i = 0; i < chunk.speechProbs.length; i++) spMean += chunk.speechProbs[i];
      spMean /= chunk.speechProbs.length;
    }
    this.lastTelemetry = {
      backend: 'programmatic',
      inferenceMs: t.inferenceMs,
      windowSec: 0.04,
      vadReady: true,
      svReady: true,
      svEnrolled: t.speakerEnrolled,
      svPrototypes: t.speakerEnrolled ? 1 : 0,
      svCosine: t.speakerGain,
      svGain: t.speakerGain,
      levelerGain: t.levelerGain,
      vadMean: spMean,
    };
    this.session.ingest(chunk);
    if (this.callbacks.onDiagnostics) {
      this.callbacks.onDiagnostics({
        session: this.session.getDiagnostics(),
        worker: this.lastTelemetry,
      });
    }
  }

  pushPcm(samples: Float32Array): void {
    if (!this.active || !this.resampler || !this.recognizer) return;
    const pcm16 = this.resampler.process(samples);
    if (pcm16.length === 0) return;
    // AudioWorklet and ScriptProcessor callbacks need not end on a 40 ms
    // boundary. Keep the remainder and decode every hop, even after a long
    // callback. A line callback can dispose, restart, or trigger an entry
    // boundary mid-buffer; abort immediately if the boundary generation changes.
    const recognizer = this.recognizer;
    const startBoundaryGen = this.boundaryGen;
    for (
      let offset = 0;
      offset < pcm16.length &&
      this.recognizer === recognizer &&
      this.boundaryGen === startBoundaryGen;
    ) {
      const size = Math.min(STEP_HOP_SAMPLES_16K - this.pendingSamples16k, pcm16.length - offset);
      recognizer.pushPcm(pcm16.subarray(offset, offset + size));
      offset += size;
      this.pendingSamples16k += size;
      if (this.pendingSamples16k < STEP_HOP_SAMPLES_16K) break;
      this.pendingSamples16k = 0;
      try {
        this.runStep(false);
      } catch (err) {
        this.callbacks.onError?.(err instanceof Error ? err.message : String(err));
        return;
      }
    }
  }

  async finish(): Promise<void> {
    if (!this.active) return;
    this.pendingSamples16k = 0;
    try {
      this.runStep(true);
    } catch {
      // ignore tail flush error
    }
    this.session?.finish();
  }

  dispose(): void {
    this.active = false;
    this.pendingSamples16k = 0;
    this.session = null;
    this.recognizer = null;
    this.resampler = null;
    this.lastTelemetry = null;
  }
}
