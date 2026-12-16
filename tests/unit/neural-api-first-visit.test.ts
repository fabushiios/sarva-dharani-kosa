import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as browserOnnx from '../../src/services/audio/browserOnnxTtsEngine';
import {
  HF_AUDIO_API_ENDPOINTS,
  sanskritAudioEngine as primaryAudioEngine,
} from '../../src/services/audio/sanskritAudioEngine';
import { sanskritAudioEngine as secondaryAudioEngine } from '../../src/services/sanskritAudioEngine';

const ROOT_DIR = path.resolve(__dirname, '../..');

function buildMockWav48kBytes(numSamples = 4800): Uint8Array {
  const byteRate = 48000 * 2;
  const dataSize = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const writeAscii = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(off + i, str.charCodeAt(i));
    }
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, 48000, true); // 48kHz
  view.setUint32(28, byteRate, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 220 * i) / 48000) * 12000);
    view.setInt16(44 + i * 2, sample, true);
  }
  return new Uint8Array(buf);
}

function uint8ToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

class MockAudioBufferSourceNode {
  public buffer: AudioBuffer | null = null;
  public playbackRate = { value: 1, setValueAtTime: vi.fn() };
  public onended: (() => void) | null = null;
  public connect = vi.fn(() => this);
  public disconnect = vi.fn();
  public start = vi.fn(() => {
    setTimeout(() => {
      this.onended?.();
    }, 5);
  });
  public stop = vi.fn();
}

class MockAudioContext {
  public sampleRate = 48000;
  public currentTime = 0;
  public state: AudioContextState = 'running';
  public destination = {} as AudioDestinationNode;
  public resume = vi.fn(async () => {});
  public createBufferSource = vi.fn(
    () => new MockAudioBufferSourceNode() as unknown as AudioBufferSourceNode
  );
  public createGain = vi.fn(() => ({
    gain: {
      value: 1,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
  }));
  public createBuffer = vi.fn((channels: number, length: number, sampleRate: number) => {
    const data = new Float32Array(length);
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: () => data,
    } as unknown as AudioBuffer;
  });
  public decodeAudioData = vi.fn(async (ab: ArrayBuffer) => {
    const frames = Math.max(480, Math.floor(Math.max(0, ab.byteLength - 44) / 2));
    return this.createBuffer(1, frames, 48000);
  });
}

describe('Hugging Face Neural TTS First-Visit API + Background ONNX Caching & Zero Recitation Fallback', () => {
  it('exposes live Hugging Face Neural TTS Space endpoints and preserves codebase invariants', () => {
    expect(browserOnnx.HF_TTS_API_BASE_URL).toBe(
      'https://bhrum108-sarva-dharani-kosa-tts-api.hf.space'
    );
    expect(HF_AUDIO_API_ENDPOINTS.tts).toBe(
      'https://bhrum108-sarva-dharani-kosa-tts-api.hf.space/api/tts'
    );
    expect(HF_AUDIO_API_ENDPOINTS.syllable).toBe(
      'https://bhrum108-sarva-dharani-kosa-tts-api.hf.space/api/syllable/'
    );
    expect(HF_AUDIO_API_ENDPOINTS.health).toBe(
      'https://bhrum108-sarva-dharani-kosa-tts-api.hf.space/api/health'
    );

    const primarySrc = fs.readFileSync(
      path.join(ROOT_DIR, 'src/services/audio/sanskritAudioEngine.ts'),
      'utf8'
    );
    expect(primarySrc).not.toContain('136.1');

    const rootHtml = fs.readFileSync(path.join(ROOT_DIR, 'sanskrit_phonetic_engine.html'), 'utf8');
    const pubHtml = fs.readFileSync(
      path.join(ROOT_DIR, 'public/sanskrit_phonetic_engine.html'),
      'utf8'
    );
    expect(rootHtml).toBe(pubHtml);
    expect(rootHtml).toContain('https://bhrum108-sarva-dharani-kosa-tts-api.hf.space');
    expect(rootHtml).not.toContain('136.1');
    expect(rootHtml).not.toContain('sawtooth');
  });

  describe('Runtime First-Visit Cloud API vs Warm Local ONNX & Zero Fallback Verification', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDocument = (globalThis as Record<string, unknown>).document;
    const origFetch = globalThis.fetch;
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;

    beforeEach(() => {
      const mockWin: Record<string, unknown> = {
        AudioContext: MockAudioContext,
        location: { protocol: 'https:', hostname: 'bhrum108-sarva-dharani-kosa.static.hf.space' },
        atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
        btoa: (bin: string) => Buffer.from(bin, 'binary').toString('base64'),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      };
      (globalThis as Record<string, unknown>).window = mockWin;
      (globalThis as Record<string, unknown>).document = {
        head: {},
        visibilityState: 'visible',
        createElement: () => ({}),
      };
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
        setTimeout(() => cb(0), 16) as unknown as number) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) =>
        clearTimeout(id as unknown as ReturnType<typeof setTimeout>)) as typeof cancelAnimationFrame;

      primaryAudioEngine.stop();
      primaryAudioEngine.setMode('neural-vits-48k');
      (primaryAudioEngine as unknown as { neuralVerseCache: Map<string, unknown> }).neuralVerseCache.clear();
      (primaryAudioEngine as unknown as { singleSyllableCache: Map<string, unknown> }).singleSyllableCache.clear();
      (primaryAudioEngine as unknown as { pythonBackendAvailable: boolean }).pythonBackendAvailable = false;
    });

    afterEach(() => {
      primaryAudioEngine.stop();
      secondaryAudioEngine.stop();
      vi.restoreAllMocks();
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
      globalThis.fetch = origFetch;
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    });

    it('immediately calls Hugging Face Neural TTS API on first visit when local ONNX is not ready while caching ONNX in background', async () => {
      const wavBytes = buildMockWav48kBytes(4800);
      const wavB64 = uint8ToBase64(wavBytes);
      const calledUrls: string[] = [];

      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(false);
      const warmupSpy = vi
        .spyOn(browserOnnx, 'warmupBrowserOnnxVits')
        .mockResolvedValue(true);
      const localSynthSpy = vi.spyOn(browserOnnx, 'synthesizePcmWithBrowserOnnxVits');

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.includes('/api/syllable/')) {
          return {
            ok: true,
            status: 200,
            headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'audio/wav' : '') },
            arrayBuffer: async () => wavBytes.buffer.slice(0),
          } as unknown as Response;
        }
        if (url.includes('/api/tts')) {
          return {
            ok: true,
            status: 200,
            headers: {
              get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : ''),
            },
            json: async () => ({
              sampleRate: 48000,
              durationSec: 0.1,
              model: 'ninada-sa-studio-male-hf-api',
              audioBase64Wav: wavB64,
              syllableTimings: [
                { index: 0, slp1: 'oM', startMs: 0, endMs: 50, durationMs: 50 },
                { index: 1, slp1: 'hUM', startMs: 50, endMs: 100, durationMs: 50 },
              ],
            }),
          } as unknown as Response;
        }
        return { ok: false, status: 404, headers: { get: () => '' } } as unknown as Response;
      }) as typeof fetch;

      await primaryAudioEngine.playSingleSyllable('oṃ');
      expect(
        calledUrls.some((u) =>
          u.startsWith('https://bhrum108-sarva-dharani-kosa-tts-api.hf.space/api/syllable/')
        )
      ).toBe(true);
      expect(warmupSpy).toHaveBeenCalledWith('male');

      await primaryAudioEngine.playVerses(
        [{ index: 1, iast: 'oṃ hūṃ', chineseMeaning: '唵吽' }],
        0
      );
      expect(
        calledUrls.some(
          (u) => u === 'https://bhrum108-sarva-dharani-kosa-tts-api.hf.space/api/tts'
        )
      ).toBe(true);
      expect(localSynthSpy).not.toHaveBeenCalled();
    });

    it('switches to local Browser ONNX Worker synthesis once cached and ready without hitting remote API', async () => {
      const calledUrls: string[] = [];
      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(true);
      const localSynthSpy = vi
        .spyOn(browserOnnx, 'synthesizePcmWithBrowserOnnxVits')
        .mockResolvedValue({
          pcm48k: new Float32Array(4800).fill(0.05),
          sampleRate: 48000,
          durationSec: 0.1,
          model: 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
          chunkSpans: [{ wordCount: 2, startSample: 0, endSample: 4800 }],
        });

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        calledUrls.push(String(input));
        return { ok: false, status: 500, headers: { get: () => '' } } as unknown as Response;
      }) as typeof fetch;

      await primaryAudioEngine.playVerses(
        [{ index: 1, iast: 'gate gate', chineseMeaning: '去吧去吧' }],
        0
      );

      expect(localSynthSpy).toHaveBeenCalledTimes(1);
      expect(calledUrls.filter((u) => u.includes('/api/tts'))).toHaveLength(0);
    });

    it('never falls back to the hardware formant synthesizer or speechSynthesis when neural model and API both fail', async () => {
      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(false);
      vi.spyOn(browserOnnx, 'warmupBrowserOnnxVits').mockResolvedValue(false);
      vi.spyOn(browserOnnx, 'synthesizePcmWithBrowserOnnxVits').mockRejectedValue(
        new Error('ONNX unavailable')
      );
      vi.spyOn(browserOnnx, 'synthesizeWithBrowserOnnxVits').mockRejectedValue(
        new Error('ONNX unavailable')
      );

      globalThis.fetch = vi.fn(async () => {
        throw new Error('Network offline');
      }) as typeof fetch;

      const hwBufferSpy = vi.spyOn(
        primaryAudioEngine as unknown as {
          playVerseHardwareBuffer: (...args: unknown[]) => Promise<void>;
        },
        'playVerseHardwareBuffer'
      );
      const contSynthSpy = vi.spyOn(
        primaryAudioEngine as unknown as {
          synthesizeContinuousVerseBuffer: (...args: unknown[]) => unknown;
        },
        'synthesizeContinuousVerseBuffer'
      );

      await primaryAudioEngine.playVerses(
        [{ index: 1, iast: 'svāhā', chineseMeaning: '圆满成就' }],
        0
      );

      expect(hwBufferSpy).not.toHaveBeenCalled();
      expect(contSynthSpy).not.toHaveBeenCalled();

      const secRes = await secondaryAudioEngine.speakText('oṃ maṇi padme hūṃ', {
        mode: 'neural-tts',
      });
      expect(secRes.mode).toBe('neural-tts');
      expect(secRes.durationSec).toBe(0);
    });

    it('eagerly loads browser ONNX on Cloudflare Pages entry before any click, uses /api/* while loading, and switches to local ONNX for both syllables and verses once ready', async () => {
      const wavBytes = buildMockWav48kBytes(4800);
      const wavB64 = uint8ToBase64(wavBytes);
      const calledUrls: string[] = [];

      // Simulate beta.sarva-dharani-kosa.pages.dev (Cloudflare Pages origin)
      (globalThis as Record<string, unknown>).window = {
        AudioContext: MockAudioContext,
        location: {
          protocol: 'https:',
          hostname: 'beta.sarva-dharani-kosa.pages.dev',
          origin: 'https://beta.sarva-dharani-kosa.pages.dev',
        },
        atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
        btoa: (bin: string) => Buffer.from(bin, 'binary').toString('base64'),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      };

      let onnxReady = false;
      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockImplementation(() => onnxReady);
      let resolveWarmup!: (ok: boolean) => void;
      const warmupPromise = new Promise<boolean>((resolve) => {
        resolveWarmup = resolve;
      });
      const warmupSpy = vi
        .spyOn(browserOnnx, 'warmupBrowserOnnxVits')
        .mockReturnValue(warmupPromise);

      const localPcmSpy = vi
        .spyOn(browserOnnx, 'synthesizePcmWithBrowserOnnxVits')
        .mockResolvedValue({
          pcm48k: new Float32Array(4800).fill(0.05),
          durationSec: 0.1,
          model: 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
          chunkSpans: [{ speechStartSec: 0, speechEndSec: 0.1, charCount: 4 }],
        });

      const localBufSpy = vi
        .spyOn(browserOnnx, 'synthesizeWithBrowserOnnxVits')
        .mockImplementation(async (ctx) => {
          const pcm = new Float32Array(4800).fill(0.05);
          const buf = ctx.createBuffer(1, pcm.length, 48000);
          buf.getChannelData(0).set(pcm);
          return {
            audioBuffer: buf,
            pcm48k: pcm,
            durationSec: 0.1,
            model: 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
            chunkSpans: [{ speechStartSec: 0, speechEndSec: 0.1, charCount: 1 }],
          };
        });

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.includes('/api/health')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              status: 'ok',
              engine: 'ninada-vits-sanskrit-48khz',
              sampleRate: 48000,
            }),
          } as unknown as Response;
        }
        if (url.includes('/api/syllable/')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'audio/wav' },
            arrayBuffer: async () => wavBytes.buffer.slice(0),
          } as unknown as Response;
        }
        if (url.includes('/api/tts')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              sampleRate: 48000,
              durationSec: 0.1,
              model: 'sa_studio_male',
              audioBase64Wav: wavB64,
              syllableTimings: [],
            }),
          } as unknown as Response;
        }
        return { ok: false, status: 404, headers: { get: () => '' } } as unknown as Response;
      }) as typeof fetch;

      const engineAny = primaryAudioEngine as unknown as {
        pythonBackendAvailable: boolean;
        cloudflareApiProxyAvailable: boolean;
        hasUserAudioInteraction: boolean;
        healthProbed: boolean;
        probeBackendHealth: () => Promise<void>;
        getPlaybackMetaSnapshot: () => { onnxStatus?: string };
      };
      engineAny.pythonBackendAvailable = false;
      engineAny.cloudflareApiProxyAvailable = false;
      engineAny.hasUserAudioInteraction = false;
      engineAny.healthProbed = false;

      // 1. Page entry: probeBackendHealth MUST trigger ONNX warmup immediately (before any user click),
      //    and Cloudflare /api/health 200 OK must NOT set pythonBackendAvailable = true!
      await engineAny.probeBackendHealth();
      expect(warmupSpy).toHaveBeenCalledWith('male');
      expect(engineAny.pythonBackendAvailable).toBe(false);
      expect(engineAny.cloudflareApiProxyAvailable).toBe(true);
      expect(engineAny.getPlaybackMetaSnapshot().onnxStatus).toBe('loading');

      // 2. While ONNX is still loading: single syllable & verse playback immediately use same-origin /api/*
      await primaryAudioEngine.playSingleSyllable('ka');
      expect(calledUrls.some((u) => u.startsWith('/api/syllable/'))).toBe(true);
      expect(engineAny.pythonBackendAvailable).toBe(false);

      await primaryAudioEngine.playVerses(
        [{ id: 'cf-1', index: 1, iast: 'namaḥ buddhāya', classicalTranslitZh: '', modernPhoneticZh: '', meaningZh: '', meaningEn: '', words: [] }],
        0,
        true
      );
      expect(calledUrls.some((u) => u === '/api/tts')).toBe(true);
      expect(engineAny.pythonBackendAvailable).toBe(false);
      expect(localBufSpy).not.toHaveBeenCalled();
      expect(localPcmSpy).not.toHaveBeenCalled();

      // 3. Once ONNX finishes loading: BOTH single-syllable AND verse synthesis switch 100% to local Browser ONNX with 0 API calls!
      onnxReady = true;
      resolveWarmup(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(engineAny.getPlaybackMetaSnapshot().onnxStatus).toBe('ready');

      calledUrls.length = 0;
      await primaryAudioEngine.playSingleSyllable('ga');
      expect(localBufSpy).toHaveBeenCalledTimes(1);
      expect(calledUrls.filter((u) => u.includes('/api/syllable/'))).toHaveLength(0);

      await primaryAudioEngine.playVerses(
        [{ id: 'cf-2', index: 2, iast: 'oṃ tāre tuttāre', classicalTranslitZh: '', modernPhoneticZh: '', meaningZh: '', meaningEn: '', words: [] }],
        0,
        true
      );
      expect(localPcmSpy).toHaveBeenCalledTimes(1);
      expect(calledUrls.filter((u) => u.includes('/api/tts'))).toHaveLength(0);
    });

    it('keeps compatibility sanskritAudioEngine localApiOnline=false on Cloudflare Pages and switches to local ONNX once ready', async () => {
      const calledUrls: string[] = [];
      (globalThis as Record<string, unknown>).window = {
        AudioContext: MockAudioContext,
        location: {
          protocol: 'https:',
          hostname: 'beta.sarva-dharani-kosa.pages.dev',
          origin: 'https://beta.sarva-dharani-kosa.pages.dev',
        },
        atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
        btoa: (bin: string) => Buffer.from(bin, 'binary').toString('base64'),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      };

      const warmupSpy = vi
        .spyOn(browserOnnx, 'warmupBrowserOnnxVits')
        .mockResolvedValue(true);
      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(true);
      const localSynthSpy = vi
        .spyOn(browserOnnx, 'synthesizeWithBrowserOnnxVits')
        .mockImplementation(async (ctx) => {
          const pcm = new Float32Array(4800).fill(0.05);
          const buf = ctx.createBuffer(1, pcm.length, 48000);
          buf.getChannelData(0).set(pcm);
          return {
            audioBuffer: buf,
            pcm48k: pcm,
            durationSec: 0.1,
            model: 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
            chunkSpans: [],
          };
        });

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.includes('/api/health')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({ status: 'ok', sampleRate: 48000 }),
          } as unknown as Response;
        }
        return { ok: false, status: 500, headers: { get: () => '' } } as unknown as Response;
      }) as typeof fetch;

      const secAny = secondaryAudioEngine as unknown as {
        loadingPromise: Promise<void> | null;
        localApiOnline: boolean;
        cloudflareProxyOnline: boolean;
        syllableBufferCache: Map<string, unknown>;
      };
      secAny.loadingPromise = null;
      secAny.localApiOnline = false;
      secAny.cloudflareProxyOnline = false;
      secAny.syllableBufferCache.clear();

      await secondaryAudioEngine.init();
      expect(warmupSpy).toHaveBeenCalledWith('male');
      expect(secAny.localApiOnline).toBe(false);
      expect(secAny.cloudflareProxyOnline).toBe(true);

      calledUrls.length = 0;
      const sylRes = await secondaryAudioEngine.playSyllable('oṃ', { mode: 'neural-tts' });
      expect(sylRes.durationSec).toBeGreaterThan(0);
      expect(localSynthSpy).toHaveBeenCalledTimes(1);
      expect(calledUrls.filter((u) => u.includes('/api/syllable/'))).toHaveLength(0);
    });

    it('preserves in-flight prewarm for target verse on Play and avoids mid-sentence streaming splits on normal verses under local ONNX', async () => {
      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(true);
      vi.spyOn(browserOnnx, 'getReadyBrowserOnnxWorkerCount').mockReturnValue(1);
      vi.spyOn(browserOnnx, 'getObservedBrowserOnnxRtf').mockReturnValue(1.6);

      let resolveFirstInfer!: (val: {
        pcm48k: Float32Array;
        durationSec: number;
        model: string;
        chunkSpans: browserOnnx.AcousticChunkSpan[];
      }) => void;
      const synthSignals: Array<AbortSignal | undefined> = [];
      const synthTexts: string[] = [];

      const localPcmSpy = vi
        .spyOn(browserOnnx, 'synthesizePcmWithBrowserOnnxVits')
        .mockImplementation((text, _voice, _rate, _isSingle, _priority, signal) => {
          synthTexts.push(text);
          synthSignals.push(signal);
          if (synthTexts.length === 1) {
            return new Promise((resolve) => {
              resolveFirstInfer = resolve;
            });
          }
          return Promise.resolve({
            pcm48k: new Float32Array(4800).fill(0.05),
            durationSec: 0.1,
            model: 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
            chunkSpans: [{ speechStartSec: 0, speechEndSec: 0.1, charCount: text.length }],
          });
        });

      const v1 = {
        id: 'smooth-v1',
        index: 1,
        iast: 'namaḥ sarva-buddha-bodhisattvebhyaḥ',
        classicalTranslitZh: '曩莫薩嚩沒䭾冐地薩怛吠毗藥',
        modernPhoneticZh: '',
        meaningZh: '',
        meaningEn: '',
        words: [],
      };

      // 1. Trigger prewarm queue for v1, then immediately click Play while v1 prewarm is still running
      const engAny = primaryAudioEngine as unknown as {
        lastPrewarmSignature: string;
        triggerPrewarmQueue: (verses: (typeof v1)[], maxCount: number) => void;
      };
      engAny.lastPrewarmSignature = '';
      engAny.triggerPrewarmQueue([v1], 1);
      await Promise.resolve();
      await Promise.resolve();
      expect(localPcmSpy).toHaveBeenCalledTimes(1);

      const playPromise = primaryAudioEngine.playVerses([v1], 0, true);
      await Promise.resolve();
      // Prewarm request for v1 MUST NOT be aborted when clicking Play!
      expect(synthSignals[0]?.aborted).toBe(false);
      // getState() must reflect active playback so background indexers/IDB writers yield
      expect(primaryAudioEngine.getState().isPlaying).toBe(true);

      resolveFirstInfer({
        pcm48k: new Float32Array(4800).fill(0.05),
        durationSec: 0.1,
        model: 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
        chunkSpans: [{ speechStartSec: 0, speechEndSec: 0.1, charCount: 20 }],
      });
      await playPromise;
      // Still only 1 synthesis call total (reused prewarm with 0 wasted inference!)
      expect(localPcmSpy).toHaveBeenCalledTimes(1);

      // 2. Uncached 11-syllable verse on local ONNX must synthesize in 1 whole pass (zero mid-sentence split!)
      const v2 = {
        ...v1,
        id: 'smooth-v2',
        index: 2,
        iast: 'namaḥ saptānāṃ samyak-saṃbuddha koṭīnāṃ',
      };
      await primaryAudioEngine.playVerses([v2], 0, true);
      expect(localPcmSpy).toHaveBeenCalledTimes(2);
      expect(synthTexts[1]).toBe(v2.iast);
    });

    it('scales ONNX worker pool capacity safely by hardwareConcurrency/deviceMemory and never triggers lazy verse prototype getters during search indexing', async () => {
      // Test pool capacity scaling with mock Worker + navigator
      const origWorker = (globalThis as Record<string, unknown>).Worker;
      const origNavigator = globalThis.navigator;
      try {
        (globalThis as Record<string, unknown>).Worker = function MockWorker() {};
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: { hardwareConcurrency: 4, deviceMemory: 8, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' },
        });
        expect(browserOnnx.getBrowserOnnxPoolCapacity()).toBe(2);

        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: { hardwareConcurrency: 8, deviceMemory: 16, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' },
        });
        expect(browserOnnx.getBrowserOnnxPoolCapacity()).toBe(3);

        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: { hardwareConcurrency: 8, deviceMemory: 8, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile' },
        });
        expect(browserOnnx.getBrowserOnnxPoolCapacity()).toBe(1);
      } finally {
        (globalThis as Record<string, unknown>).Worker = origWorker;
        Object.defineProperty(globalThis, 'navigator', {
          configurable: true,
          value: origNavigator,
        });
      }

      // Test that searchEngine indexing does NOT invoke prototype lazy getters on attached verses
      const { searchAllByDatabase } = await import('../../src/core/search/searchEngine');
      let getterHits = 0;
      const lazyProto = {};
      Object.defineProperty(lazyProto, 'modernPhoneticZh', {
        enumerable: true,
        configurable: true,
        get() {
          getterHits++;
          return '昂 玛尼';
        },
      });
      Object.defineProperty(lazyProto, 'classicalTranslitZh', {
        enumerable: true,
        configurable: true,
        get() {
          getterHits++;
          return '唵嘛呢';
        },
      });
      const lazyVerse = Object.assign(Object.create(lazyProto), {
        id: 'lazy-proto-v1',
        index: 1,
        iast: 'oṃ maṇi padme hūṃ',
        meaningZh: '六字大明',
        meaningEn: 'Six syllables',
        words: [],
      });
      const entry = {
        id: 'lazy-proto-entry',
        titleZh: '原型惰性测试真言',
        titleSanskritIast: 'Lazy Proto Test',
        titleEnglish: 'Lazy Proto Test',
        categoryId: 'heart-mantras' as const,
        taishoNo: 'T20n1050',
        translatorZh: '测试',
        sutraSourceZh: '测试',
        deityZh: '观自在',
        meritsAndSummaryZh: '测试功德',
        recitationTipsZh: '',
        provenance: {
          sourceType: 'CBETA-TAISHO' as const,
          editionCitation: 'T20n1050',
          manuscriptNotesZh: '',
        },
        verses: [lazyVerse],
      };

      const res = searchAllByDatabase([entry], [], '原型惰性测试');
      expect(res.totalCount).toBe(1);
      expect(getterHits).toBe(0);
    });
  });
});
