import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  buildDharaniAudioFileName,
  createStreamingMp3Encoder,
  encodePcmToMp3Bytes,
  encodePcmToWavBytes,
  sanitizeDharaniFileBaseName,
  splitIastIntoExportSubclauses,
} from '../../src/services/audio/audioExportEncoder';
import * as browserOnnx from '../../src/services/audio/browserOnnxTtsEngine';
import { sanskritAudioEngine } from '../../src/services/audio/sanskritAudioEngine';
import { dharaniAudioExportStore } from '../../src/services/audio/dharaniAudioExportStore';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import { App } from '../../src/App';

function buildSineWaveWav48kBytes(numSamples = 9600, freqHz = 440): Uint8Array {
  const sampleRate = 48000;
  const pcm = new Float32Array(numSamples);
  for (let i = 0; i < numSamples; i++) {
    pcm[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 0.5;
  }
  return encodePcmToWavBytes([pcm], sampleRate);
}

describe('Dharani MP3 / WAV Audio Export, Exact Dharani Naming & Dual UI Entry Points', () => {
  describe('1. Dharani-Name Filename Builder & Sanitizer', () => {
    it('names exported MP3 and WAV files identically to the Dharani title', () => {
      const mahaTitle = '千手千眼观世音菩萨广大圆满无碍大悲心陀罗尼（大悲咒全本）';
      expect(buildDharaniAudioFileName(mahaTitle, 'mp3')).toBe(`${mahaTitle}.mp3`);
      expect(buildDharaniAudioFileName(mahaTitle, 'wav')).toBe(`${mahaTitle}.wav`);

      const heartTitle = '般若波罗蜜多心经根本真言';
      expect(buildDharaniAudioFileName(heartTitle)).toBe(`${heartTitle}.mp3`);
    });

    it('preserves all first-screen corpus Dharani names and replaces only OS-illegal path characters', () => {
      expect(FIRST_SCREEN_CORPUS.length).toBeGreaterThan(0);
      for (const entry of FIRST_SCREEN_CORPUS) {
        const mp3Name = buildDharaniAudioFileName(entry.titleZh, 'mp3');
        expect(mp3Name.endsWith('.mp3')).toBe(true);
        expect(mp3Name).not.toMatch(/[\\/:*?"<>|]/);
        expect(new TextEncoder().encode(mp3Name).byteLength).toBeLessThanOrEqual(255);
        if (
          !/[\\/:*?"<>|]/.test(entry.titleZh) &&
          new TextEncoder().encode(entry.titleZh.trim()).byteLength <= 248
        ) {
          expect(mp3Name).toBe(`${entry.titleZh.trim()}.mp3`);
        }
      }

      const titleWithSlash = '佛顶尊胜陀罗尼 / Uṣṇīṣavijayā: 心真言';
      expect(buildDharaniAudioFileName(titleWithSlash, 'mp3')).toBe(
        '佛顶尊胜陀罗尼 · Uṣṇīṣavijayā· 心真言.mp3'
      );
    });

    it('enforces <= 248 UTF-8 bytes on ultra-long titles (<= 252 bytes with .mp3) without splitting multi-byte characters', () => {
      const veryLongTitle = '佛说大吉祥陀罗尼'.repeat(20);
      const base = sanitizeDharaniFileBaseName(veryLongTitle);
      const byteLen = new TextEncoder().encode(base).byteLength;
      expect(byteLen).toBeLessThanOrEqual(248);
      expect(byteLen).toBeGreaterThan(200);
      expect(base.includes('\uFFFD')).toBe(false);
    });
  });

  describe('2. Long-Verse Clause Splitting & 48,000 Hz MP3 / WAV Encoding', () => {
    it('splits long multi-clause Sanskrit verses along daṇḍas and words to prevent TTS gateway timeouts', () => {
      const longVerse = Array.from(
        { length: 12 },
        (_, idx) => `namo ratnatrayāya namaḥ āryāvalokiteśvarāya bodhisattvāya ${idx + 1} ।`
      ).join(' ');
      expect(longVerse.length).toBeGreaterThan(600);

      const subclauses = splitIastIntoExportSubclauses(longVerse, 220);
      expect(subclauses.length).toBeGreaterThanOrEqual(3);
      for (const clause of subclauses) {
        expect(clause.length).toBeLessThanOrEqual(220);
        expect(clause.length).toBeGreaterThan(0);
      }
    });

    it('encodes 48,000 Hz mono and stereo PCM into valid MPEG-1 Layer III (.mp3) verified by ffprobe', async () => {
      const sampleRate = 48000;
      const numSamples = 24000; // 0.5 sec at 48kHz
      const left = new Float32Array(numSamples);
      const right = new Float32Array(numSamples);
      for (let i = 0; i < numSamples; i++) {
        left[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.6;
        right[i] = Math.sin((2 * Math.PI * 554.37 * i) / sampleRate) * 0.5;
      }

      const mp3Mono = await encodePcmToMp3Bytes([left], sampleRate, 192);
      expect(mp3Mono.byteLength).toBeGreaterThan(4000);

      const mp3Stereo = await encodePcmToMp3Bytes([left, right], sampleRate, 192);
      expect(mp3Stereo.byteLength).toBeGreaterThan(4000);

      if (fs.existsSync('/usr/bin/ffprobe')) {
        const tmpFile = path.join(os.tmpdir(), `sarva-test-${Date.now()}.mp3`);
        fs.writeFileSync(tmpFile, mp3Mono);
        try {
          const out = execFileSync(
            '/usr/bin/ffprobe',
            [
              '-v',
              'error',
              '-show_entries',
              'stream=codec_name,sample_rate,channels',
              '-of',
              'json',
              tmpFile,
            ],
            { encoding: 'utf8' }
          );
          const parsed = JSON.parse(out) as {
            streams: Array<{ codec_name: string; sample_rate: string; channels: number }>;
          };
          expect(parsed.streams[0]?.codec_name).toBe('mp3');
          expect(parsed.streams[0]?.sample_rate).toBe('48000');
          expect(parsed.streams[0]?.channels).toBe(1);
        } finally {
          fs.rmSync(tmpFile, { force: true });
        }
      }
    });
  });

  describe('3. End-to-End Engine Synthesis, PCM Cache Reuse & Browser Download Trigger', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDocument = (globalThis as Record<string, unknown>).document;
    const origFetch = globalThis.fetch;

    let clickedDownloads: Array<{ download: string; href: string }> = [];

    beforeEach(() => {
      clickedDownloads = [];

      const mockDoc = {
        head: {},
        body: {
          appendChild: vi.fn(),
          removeChild: vi.fn(),
        },
        visibilityState: 'visible',
        createElement: vi.fn((tag: string) => {
          if (tag === 'a') {
            const anchor = {
              href: '',
              download: '',
              rel: '',
              style: {} as Record<string, string>,
              parentNode: null as unknown,
              click: vi.fn(() => {
                clickedDownloads.push({
                  download: anchor.download,
                  href: anchor.href,
                });
              }),
            };
            return anchor;
          }
          return {};
        }),
      };

      (globalThis as Record<string, unknown>).window = {
        location: { protocol: 'https:', hostname: 'bhrum108-sarva-dharani-kosa.static.hf.space' },
        atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
        btoa: (bin: string) => Buffer.from(bin, 'binary').toString('base64'),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      };
      (globalThis as Record<string, unknown>).document = mockDoc;

      sanskritAudioEngine.stop();
      sanskritAudioEngine.setMode('neural-vits-48k');
      (sanskritAudioEngine as unknown as { neuralVerseCache: Map<string, unknown> }).neuralVerseCache.clear();
      (sanskritAudioEngine as unknown as { exportedPcmCache: Map<string, unknown> }).exportedPcmCache.clear();
      (sanskritAudioEngine as unknown as { pythonBackendAvailable: boolean }).pythonBackendAvailable = false;
    });

    afterEach(() => {
      sanskritAudioEngine.stop();
      vi.restoreAllMocks();
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
      globalThis.fetch = origFetch;
    });

    it('synthesizes multi-verse Dharani into MP3 named after the Dharani, triggers browser download, and reuses PCM cache for WAV & repeat clicks', async () => {
      const mockWav = buildSineWaveWav48kBytes(9600, 396);
      const mockWavB64 = Buffer.from(mockWav).toString('base64');
      let ttsCallCount = 0;

      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(false);
      vi.spyOn(browserOnnx, 'warmupBrowserOnnxVits').mockResolvedValue();

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/tts')) {
          ttsCallCount++;
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({
              sampleRate: 48000,
              durationSec: 0.2,
              voice: 'male',
              model: 'sa_studio_male',
              audioBase64Wav: mockWavB64,
              syllableTimings: [],
            }),
          } as unknown as Response;
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const targetEntry = FIRST_SCREEN_CORPUS[0];
      const expectedMp3Name = buildDharaniAudioFileName(targetEntry.titleZh, 'mp3');
      const expectedWavName = buildDharaniAudioFileName(targetEntry.titleZh, 'wav');
      const progressPercents: number[] = [];

      const mp3Export = await sanskritAudioEngine.exportDharaniAudio({
        verses: targetEntry.verses.slice(0, 2),
        dharaniTitle: targetEntry.titleZh,
        format: 'mp3',
        rate: 1.0,
        onProgress: (p) => progressPercents.push(p.percent),
      });

      expect(mp3Export.format).toBe('mp3');
      expect(mp3Export.mimeType).toBe('audio/mpeg');
      expect(mp3Export.fileName).toBe(expectedMp3Name);
      expect(mp3Export.blob.size).toBeGreaterThan(2000);
      expect(progressPercents.length).toBeGreaterThanOrEqual(2);
      expect(progressPercents[progressPercents.length - 1]).toBe(100);
      expect(ttsCallCount).toBeGreaterThanOrEqual(1);

      // Exporting WAV for the same verses/voice/rate reuses exportedPcmCache with ZERO extra TTS requests
      const callsBeforeWav = ttsCallCount;
      const wavExport = await sanskritAudioEngine.exportDharaniAudio({
        verses: targetEntry.verses.slice(0, 2),
        dharaniTitle: targetEntry.titleZh,
        format: 'wav',
        rate: 1.0,
      });
      expect(ttsCallCount).toBe(callsBeforeWav);
      expect(wavExport.format).toBe('wav');
      expect(wavExport.mimeType).toBe('audio/wav');
      expect(wavExport.fileName).toBe(expectedWavName);

      // Store coordinator triggers anchor download with exact Dharani filename on first and cached second click
      const storeResult1 = await dharaniAudioExportStore.downloadAudio({
        entryId: `test-${targetEntry.id}`,
        dharaniTitle: targetEntry.titleZh,
        verses: targetEntry.verses.slice(0, 2),
        format: 'mp3',
        rate: 1.0,
        voice: 'male',
        mode: 'neural-vits-48k',
      });
      expect(storeResult1?.fileName).toBe(expectedMp3Name);
      expect(clickedDownloads).toHaveLength(1);
      expect(clickedDownloads[0]?.download).toBe(expectedMp3Name);

      const storeResult2 = await dharaniAudioExportStore.downloadAudio({
        entryId: `test-${targetEntry.id}`,
        dharaniTitle: targetEntry.titleZh,
        verses: targetEntry.verses.slice(0, 2),
        format: 'mp3',
        rate: 1.0,
        voice: 'male',
        mode: 'neural-vits-48k',
      });
      expect(storeResult2?.fileName).toBe(expectedMp3Name);
      expect(clickedDownloads).toHaveLength(2);
      expect(clickedDownloads[1]?.download).toBe(expectedMp3Name);
    });
  });

  describe('4. SSR UI Verification of Reader Hero & Bottom Recitation Bar Download Entry Points', () => {
    it('renders MP3 and WAV download buttons in both DharaniReader and sticky bottom AudioPlayerBar', () => {
      const html = renderToStaticMarkup(React.createElement(App));
      const activeTitle = FIRST_SCREEN_CORPUS[0].titleZh;
      const expectedMp3Name = buildDharaniAudioFileName(activeTitle, 'mp3');

      // Top DharaniReader hero download entry points
      expect(html).toContain('id="hero-export-mp3-btn"');
      expect(html).toContain('下载 MP3 音频');
      expect(html).toContain('id="hero-export-wav-btn"');

      // Sticky bottom recitation bar (AudioPlayerBar) download entry points
      expect(html).toContain('id="audio-bar-download-mp3-btn"');
      expect(html).toContain('下载音频 (MP3)');
      expect(html).toContain('id="audio-bar-download-wav-btn"');

      // Exact Dharani filename surfaced in button titles
      expect(html).toContain(expectedMp3Name);
    });
  });

  describe('5. High-Speed Parallel ONNX Export Pool, Dedup, Streaming WASM MP3 & Persistent Cache', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDocument = (globalThis as Record<string, unknown>).document;
    const origWorker = (globalThis as Record<string, unknown>).Worker;
    const origCaches = (globalThis as Record<string, unknown>).caches;
    const origNavigator = globalThis.navigator;

    beforeEach(() => {
      sanskritAudioEngine.stop();
      (sanskritAudioEngine as unknown as { neuralVerseCache: Map<string, unknown> }).neuralVerseCache.clear();
      (sanskritAudioEngine as unknown as { exportedPcmCache: Map<string, unknown> }).exportedPcmCache.clear();
      (sanskritAudioEngine as unknown as { neuralInflightRequests: Map<string, unknown> }).neuralInflightRequests.clear();
    });

    afterEach(() => {
      sanskritAudioEngine.stop();
      vi.restoreAllMocks();
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
      (globalThis as Record<string, unknown>).Worker = origWorker;
      (globalThis as Record<string, unknown>).caches = origCaches;
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: origNavigator,
      });
    });

    it('scales getBrowserOnnxExportPoolCapacity up to 8 workers on high-core desktops without altering playback pool capacity', () => {
      (globalThis as Record<string, unknown>).window = { location: { hostname: 'sarvakosa.com' } };
      (globalThis as Record<string, unknown>).Worker = function MockWorker() {};

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { hardwareConcurrency: 16, deviceMemory: 16, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)' },
      });
      expect(browserOnnx.getBrowserOnnxPoolCapacity()).toBe(3);
      expect(browserOnnx.getBrowserOnnxExportPoolCapacity()).toBe(8);

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { hardwareConcurrency: 8, deviceMemory: 8, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' },
      });
      expect(browserOnnx.getBrowserOnnxPoolCapacity()).toBe(3);
      expect(browserOnnx.getBrowserOnnxExportPoolCapacity()).toBe(6);

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { hardwareConcurrency: 8, deviceMemory: 6, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile' },
      });
      expect(browserOnnx.getBrowserOnnxPoolCapacity()).toBe(1);
      expect(browserOnnx.getBrowserOnnxExportPoolCapacity()).toBe(2);

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { hardwareConcurrency: 4, deviceMemory: 2, userAgent: 'Mozilla/5.0 (Linux; Android 13) Mobile' },
      });
      expect(browserOnnx.getBrowserOnnxExportPoolCapacity()).toBe(1);
    });

    it('saturates local ONNX concurrency (>1 in-flight), warms burst workers, deduplicates identical verses, and streams valid MP3', async () => {
      (sanskritAudioEngine as unknown as { neuralVerseCache: Map<string, unknown> }).neuralVerseCache.clear();
      (sanskritAudioEngine as unknown as { exportedPcmCache: Map<string, unknown> }).exportedPcmCache.clear();
      (sanskritAudioEngine as unknown as { pythonBackendAvailable: boolean }).pythonBackendAvailable = false;

      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(true);
      vi.spyOn(browserOnnx, 'getBrowserOnnxExportPoolCapacity').mockReturnValue(4);
      const warmExportSpy = vi.spyOn(browserOnnx, 'warmOnnxWorkersForExport').mockReturnValue(4);
      const releaseExportSpy = vi.spyOn(browserOnnx, 'releaseBurstOnnxExportWorkers').mockImplementation(() => {});

      let inFlight = 0;
      let maxInFlight = 0;
      const synthCalls: string[] = [];

      vi.spyOn(browserOnnx, 'synthesizePcmWithBrowserOnnxVits').mockImplementation(async (text: string) => {
        synthCalls.push(text);
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 15));
        inFlight--;
        const pcm48k = new Float32Array(9600);
        for (let i = 0; i < pcm48k.length; i++) {
          pcm48k[i] = Math.sin((2 * Math.PI * 330 * i) / 48000) * 0.45;
        }
        return {
          pcm48k,
          durationSec: 0.2,
          model: 'bhrum108/sarva-dharani-kosa-tts:onnx_mobile/sa.onnx',
          chunkSpans: [{ speechStartSec: 0, speechEndSec: 0.2, charCount: text.length }],
        };
      });

      const base = FIRST_SCREEN_CORPUS[0].verses[0];
      const verses = [
        { ...base, index: 1, iast: 'oṃ maṇi padme hūṃ' },
        { ...base, index: 2, iast: 'gate gate pāragate' },
        { ...base, index: 3, iast: 'oṃ maṇi padme hūṃ' }, // exact duplicate -> must dedup!
        { ...base, index: 4, iast: 'pārasaṃgate bodhi svāhā' },
        { ...base, index: 5, iast: 'namo ratnatrayāya' },
        { ...base, index: 6, iast: 'oṃ maṇi padme hūṃ' }, // exact duplicate -> must dedup!
      ];

      const mp3 = await sanskritAudioEngine.exportDharaniAudio({
        verses,
        dharaniTitle: '并发测试陀罗尼',
        format: 'mp3',
        rate: 1.0,
        voice: 'male',
        mode: 'neural-vits-48k',
      });

      expect(warmExportSpy).toHaveBeenCalledWith('male', 4);
      expect(releaseExportSpy).toHaveBeenCalled();
      // Must dispatch multiple verses concurrently (NOT serialized at concurrency=1!)
      expect(maxInFlight).toBeGreaterThanOrEqual(3);
      // 6 verses with only 4 unique texts -> synthesized strictly 4 times!
      expect(synthCalls).toHaveLength(4);
      // Valid MPEG-1 Layer III bytes (0xFF 0xFB sync header)
      const bytes = new Uint8Array(await mp3.blob.arrayBuffer());
      expect(bytes.byteLength).toBeGreaterThan(4000);
      expect(bytes[0]).toBe(0xff);
      expect((bytes[1] & 0xe0)).toBe(0xe0);

      // Switching to Hall mode reuses the dry stitched PCM with ZERO additional synthesis calls!
      const hallWav = await sanskritAudioEngine.exportDharaniAudio({
        verses,
        dharaniTitle: '并发测试陀罗尼',
        format: 'wav',
        rate: 1.0,
        voice: 'male',
        mode: 'neural-resonance-hall',
      });
      expect(synthCalls).toHaveLength(4);
      expect(hallWav.blob.size).toBeGreaterThan(100_000);
    });

    it('streams valid MPEG-1 Layer III via createStreamingMp3Encoder and persists exports in CacheStorage across reloads', async () => {
      const stream = await createStreamingMp3Encoder({ channels: 1, sampleRate: 48000, kbps: 192 });
      expect(stream).not.toBeNull();
      const chunk = new Float32Array(12000);
      for (let i = 0; i < chunk.length; i++) {
        chunk[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
      }
      await stream!.pushChunk([chunk]);
      await stream!.pushChunk([chunk]);
      const mp3Bytes = await stream!.finalize();
      expect(mp3Bytes.byteLength).toBeGreaterThan(4000);
      expect(mp3Bytes[0]).toBe(0xff);
      expect(mp3Bytes[1] & 0xe0).toBe(0xe0);

      // Verify persistent CacheStorage hit survives in-memory cache eviction (page reload)
      const backingMap = new Map<string, Response>();
      const fakeCache = {
        match: vi.fn(async (url: string) => backingMap.get(url)?.clone()),
        put: vi.fn(async (url: string, res: Response) => {
          backingMap.set(url, res.clone());
        }),
        keys: vi.fn(async () => Array.from(backingMap.keys())),
        delete: vi.fn(async (url: string) => backingMap.delete(url)),
      };
      (globalThis as Record<string, unknown>).caches = {
        open: vi.fn(async () => fakeCache),
      };

      const exportSpy = vi.spyOn(sanskritAudioEngine, 'exportDharaniAudio').mockResolvedValue({
        blob: new Blob([mp3Bytes], { type: 'audio/mpeg' }),
        url: 'blob:mock-persisted',
        format: 'mp3',
        mimeType: 'audio/mpeg',
        fileName: '持久缓存测试.mp3',
        dharaniTitle: '持久缓存测试',
        durationSec: 0.5,
        sampleRate: 48000,
        model: 'mock-onnx',
      });

      const sampleVerses = FIRST_SCREEN_CORPUS[0].verses.slice(0, 1);
      const req = {
        entryId: 'persist-test-entry',
        dharaniTitle: '持久缓存测试',
        verses: sampleVerses,
        format: 'mp3' as const,
        rate: 1.0,
        voice: 'male',
        mode: 'neural-vits-48k',
      };

      const first = await dharaniAudioExportStore.downloadAudio(req);
      expect(first?.fileName).toBe('持久缓存测试.mp3');
      expect(exportSpy).toHaveBeenCalledTimes(1);

      // Wait a tick for async CacheStorage write, then clear RAM cache to simulate full page reload
      await new Promise((r) => setTimeout(r, 20));
      (dharaniAudioExportStore as unknown as { cacheBySignature: Map<string, unknown> }).cacheBySignature.clear();

      const afterReload = await dharaniAudioExportStore.downloadAudio(req);
      expect(afterReload?.fileName).toBe('持久缓存测试.mp3');
      expect(afterReload?.blob.size).toBe(mp3Bytes.byteLength);
      // Zero synthesis calls after reload — served directly from persistent CacheStorage!
      expect(exportSpy).toHaveBeenCalledTimes(1);
    });
  });
});
