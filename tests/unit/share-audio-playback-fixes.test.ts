import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  normalizeRareCharsForOsFilename,
  sanitizePosterFileBaseName,
} from '../../src/core/share/filenameSanitizer';
import { extractReaderDisplayTitle } from '../../src/core/reader/readingPresentation';
import { computeSeoHeadState } from '../../src/core/seo/useSeoHead';
import {
  buildPosterPageFileName,
  extractEntrySiddhamBlocks,
  fitAdaptivePosterTitle,
  planDharaniSharePosterPages,
  type PosterLayerSelection,
  type TextMeasureContext,
} from '../../src/services/share/sharePosterRenderer';
import { buildDharaniAudioFileName } from '../../src/services/audio/audioExportEncoder';
import {
  sanskritAudioEngine,
  trimSilenceAndShiftTimings,
  type PlaybackState,
  type PlaybackSyllableTiming,
} from '../../src/services/audio/sanskritAudioEngine';
import * as browserOnnx from '../../src/services/audio/browserOnnxTtsEngine';
import { analyzeSanskritProsody } from '../../src/core/sanskrit/prosody';
import {
  alignClassicalTranslitToSyllables,
  alignSiddhamAksharasToSyllables,
  alignWhitespaceTokensToSyllables,
  buildSiddhamSyllableTokens,
} from '../../src/core/sanskrit/translitPlaybackAlign';
import { VerseBlock } from '../../src/components/reader/VerseBlock';
import type { DharaniEntry, DharaniVerse, ScriptLayerConfig } from '../../src/types/kosaTypes';

function createMockMeasureContext(): TextMeasureContext {
  return {
    font: '24px sans-serif',
    measureText(text: string): TextMetrics {
      const m = this.font.match(/(\d+(?:\.\d+)?)px/);
      const fontSize = m ? Number(m[1]) : 24;
      let width = 0;
      for (const ch of Array.from(text)) {
        const cp = ch.codePointAt(0) ?? 0x20;
        if (ch === ' ') {
          width += fontSize * 0.32;
        } else if (
          (cp >= 0x4e00 && cp <= 0x9fff) ||
          (cp >= 0x3400 && cp <= 0x4dbf) ||
          (cp >= 0x20000 && cp <= 0x323af) ||
          (cp >= 0x11580 && cp <= 0x115ff) ||
          (cp >= 0x0900 && cp <= 0x097f)
        ) {
          width += fontSize * 0.98;
        } else {
          width += fontSize * 0.56;
        }
      }
      return { width } as TextMetrics;
    },
  };
}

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
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 48000, true);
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

const ALL_LAYERS_ON: PosterLayerSelection = {
  showSiddham: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showIast: true,
  showDevanagari: true,
  showClassicalZh: true,
  showMeaningZh: true,
  showMeaningEn: false,
  showIpa: false,
  showBijaSeal: true,
  showHeaderMeta: true,
};

describe('Share Poster Adaptive Title, Filename Sanitization, QR Autoplay & Transliteration Highlighting', () => {
  describe('1. Adaptive Poster Title Sizing (Zero Ellipsis Truncation)', () => {
    it('shrinks long 97-char & 145-char titles adaptively and renders every character without ellipsis', () => {
      const ctx = createMockMeasureContext();
      const shortTitle = '般若波罗蜜多心经根本真言';
      const fangshanTitle = FIRST_SCREEN_CORPUS[0].titleZh;
      const ultraLongTitle =
        '【DB1·房山石经】大佛頂如來廣放光明聚現大白傘盖清淨無垢金剛密印十方一切如來心真言陀羅尼（唐開府儀同三司特進試鴻臚卿肅國公食邑三千戶賜紫贈司空諡大鑑正號大廣智大興善寺三藏沙門不空奉詔譯・房山石經第二十八冊珍本原刻校勘完整全本）';

      expect(Array.from(fangshanTitle).length).toBeGreaterThan(60);
      expect(Array.from(ultraLongTitle).length).toBeGreaterThan(Array.from(fangshanTitle).length);

      const titleOptions = {
        maxWidth: 900,
        tiers: [
          { maxLines: 2, maxFontSize: 40, minFontSize: 30 },
          { maxLines: 3, maxFontSize: 29, minFontSize: 22 },
          { maxLines: 5, maxFontSize: 21, minFontSize: 16 },
        ],
        buildFont: (fs: number) => `700 ${fs}px sans-serif`,
        lineHeightRatio: 1.28,
      };

      const shortFit = fitAdaptivePosterTitle(ctx, shortTitle, titleOptions);
      const fangshanFit = fitAdaptivePosterTitle(ctx, fangshanTitle, titleOptions);
      const ultraFit = fitAdaptivePosterTitle(ctx, ultraLongTitle, titleOptions);

      expect(shortFit.fontSize).toBe(40);
      expect(fangshanFit.fontSize).toBeLessThan(shortFit.fontSize);
      expect(ultraFit.fontSize).toBeLessThanOrEqual(fangshanFit.fontSize);

      for (const [raw, fit] of [
        [shortTitle, shortFit],
        [fangshanTitle, fangshanFit],
        [ultraLongTitle, ultraFit],
      ] as const) {
        const joined = fit.lines.join('');
        expect(joined).not.toContain('…');
        expect(joined.replace(/\s+/g, '')).toBe(raw.replace(/\s+/g, ''));
      }
    });

    it('renders full title on both Page 1 and continuation pages across 9:16, 3:4, and all layout styles', () => {
      const ctx = createMockMeasureContext();
      const baseEntry = FIRST_SCREEN_CORPUS[0];
      const entry: DharaniEntry = {
        ...baseEntry,
        verses: baseEntry.verses.slice(0, 18),
      };
      const indices = entry.verses.map((_, i) => i);
      const blocks = extractEntrySiddhamBlocks(entry, indices, false);

      for (const ratio of ['9:16', '3:4'] as const) {
        for (const layoutStyle of ['compact-interlinear', 'verse-rows', 'siddham-blocks'] as const) {
          const plan = planDharaniSharePosterPages(
            {
              entry,
              selectedVerseIndices: indices,
              selectedBlockIds: null,
              allBlocks: blocks,
              layers: ALL_LAYERS_ON,
              ratio,
              theme: 'xuan-light',
              layoutStyle,
              qrUrl: 'https://bhrum108-sarva-dharani-kosa.static.hf.space/?dharani=test&listen=1',
              voiceLabelZh: '古典男声',
              modeLabelZh: '48kHz 神经VITS',
            },
            ctx
          );

          const firstJoined = plan.firstHeader.titleLines.join('');
          const contJoined = plan.contHeader.titleLines.join('');
          expect(firstJoined).not.toContain('…');
          expect(contJoined).not.toContain('…');
          expect(firstJoined.replace(/\s+/g, '')).toBe(entry.titleZh.replace(/\s+/g, ''));
          expect(contJoined.replace(/\s+/g, '')).toBe(entry.titleZh.replace(/\s+/g, ''));
          expect(plan.contHeader.bottomY).toBeLessThan(plan.firstHeader.bottomY);

          if (plan.pages.length >= 2) {
            expect(plan.pages[1].availableBodyHeight).toBeGreaterThan(
              plan.pages[0].availableBodyHeight
            );
          }
          for (const page of plan.pages) {
            expect(page.usedBodyHeight).toBeLessThanOrEqual(page.availableBodyHeight);
          }
        }
      }
    });

    it('fills every non-final compact-interlinear page — no band-sized blank above the footer', () => {
      const ctx = createMockMeasureContext();
      const entry = FIRST_SCREEN_CORPUS[0];
      const indices = entry.verses.map((_, i) => i);
      const blocks = extractEntrySiddhamBlocks(entry, indices, false);
      const defaultLayers: PosterLayerSelection = {
        ...ALL_LAYERS_ON,
        showDevanagari: false,
        showClassicalZh: false,
        showMeaningZh: false,
        showMeaningEn: false,
        showIpa: false,
        showBijaSeal: false,
        showPhoneticIastBracket: false,
      };

      for (const ratio of ['9:16', '3:4'] as const) {
        const plan = planDharaniSharePosterPages(
          {
            entry,
            selectedVerseIndices: indices,
            selectedBlockIds: null,
            allBlocks: blocks,
            layers: defaultLayers,
            ratio,
            theme: 'xuan-light',
            layoutStyle: 'compact-interlinear',
            qrUrl: 'https://bhrum108-sarva-dharani-kosa.static.hf.space/?dharani=test&listen=1',
            voiceLabelZh: '古典男声',
            modeLabelZh: '48kHz 神经VITS',
          },
          ctx
        );
        expect(plan.pages.length).toBeGreaterThan(2);
        const footerTopY = plan.canvasHeight - plan.footer.bottomMargin - plan.footer.height;

        plan.pages.forEach((page, i) => {
          expect(page.usedBodyHeight).toBeLessThanOrEqual(page.availableBodyHeight);
          // Drawn body (10px top buffer) never collides with the footer hairline
          expect(page.headerBottomY + 10 + page.usedBodyHeight).toBeLessThanOrEqual(footerTopY);
          expect(Math.abs(page.compactBandGapAdjust ?? 0)).toBeLessThanOrEqual(6);

          const next = plan.pages[i + 1];
          if (next) {
            const leftover = page.availableBodyHeight - page.usedBodyHeight;
            expect(leftover).toBeLessThan(next.compactBands[0].bandHeight * 0.5);
          }
        });
      }
    });
  });

  describe('2. Exported Filename Rare-Glyph & Surrogate-Safe Sanitization (Zero "?" Garbling)', () => {
    it('maps rare Buddhist Ext-B gaiji like 𡰱 (U+21C31) to standard BMP CJK in poster & audio filenames', () => {
      const problematicTitle = '【DB1·房山石经】不空羂索三世最勝無能障礙大心陁羅𡰱';
      const sanitizedPosterBase = sanitizePosterFileBaseName(problematicTitle);
      expect(sanitizedPosterBase).toBe('【DB1·房山石经】不空羂索三世最勝無能障礙大心陁羅尼');
      expect(sanitizedPosterBase).not.toContain('?');
      expect(sanitizedPosterBase).not.toContain('\uFFFD');
      expect(sanitizedPosterBase).not.toMatch(/[\uD800-\uDFFF]/);

      const mp3Name = buildDharaniAudioFileName(problematicTitle, 'mp3');
      expect(mp3Name).toBe('【DB1·房山石经】不空羂索三世最勝無能障礙大心陁羅尼.mp3');
      expect(mp3Name).not.toContain('?');
      expect(mp3Name).not.toMatch(/[\uD800-\uDFFF]/);

      const amoghaTitle = '【DB1·房山石经】廣大不空摩𡰱寶陁羅𡰱';
      const displayInfo = extractReaderDisplayTitle(amoghaTitle);
      expect(displayInfo.shortTitle).toBe('廣大不空摩尼寶陁羅尼');
      expect(displayInfo.shortTitle).not.toContain('𡰱');

      const seoHead = computeSeoHeadState({
        activeTab: 'canon-reader',
        hasExplicitEntrySelection: true,
        activeEntry: {
          ...FIRST_SCREEN_CORPUS[0],
          id: 'db1-fangshan-F28n1071_pF28p0125a1401',
          titleZh: amoghaTitle,
          titleSanskritIast: 'Fangshan F28n1071 (Juan 16): 廣大不空摩𡰱寶陁羅𡰱',
        },
      });
      expect(seoHead.title).toContain('廣大不空摩尼寶陁羅尼');
      expect(seoHead.title).not.toContain('𡰱');
      expect(seoHead.title).not.toMatch(/[\uD800-\uDFFF\uFFFD]/);
    });

    it('normalizes all 19 corpus non-BMP gaiji and prevents surrogate-pair splitting at codepoint boundaries', () => {
      const all19 = '𡰱𢙣𦙘𦯧𭦟𱽧𪘨𤙖𤘽𠕀𡇪𤀎𦼮𧁨𧆛𧒗𨢘𭻥莽';
      const mapped = normalizeRareCharsForOsFilename(all19);
      expect(mapped).toBe('尼惡胝葉曼樞提吽拘盎唵澤芉蘇拘蠆醯癎莽');
      expect(mapped).not.toMatch(/[\uD800-\uDFFF]/);

      // Put an unmapped Ext-B char & a mapped Ext-B char right across UTF-16 index 31..32
      const boundaryInput = '一二三四五六七八九十十一十二三四五六七八九十十一十二三四五六七𡰱𠀀?\uFFFD\uE001';
      const clean = sanitizePosterFileBaseName(boundaryInput, 32);
      expect(clean).not.toContain('?');
      expect(clean).not.toContain('\uFFFD');
      expect(clean).not.toMatch(/[\uD800-\uDFFF]/);
      expect(Array.from(clean).length).toBeLessThanOrEqual(32);

      // Every entry in FIRST_SCREEN_CORPUS produces clean BMP filenames
      const ctx = createMockMeasureContext();
      for (const entry of FIRST_SCREEN_CORPUS) {
        const base = sanitizePosterFileBaseName(entry.titleZh);
        expect(base).not.toContain('?');
        expect(base).not.toContain('\uFFFD');
        expect(base).not.toMatch(/[\uD800-\uDFFF]/);
      }

      const samplePlan = planDharaniSharePosterPages(
        {
          entry: { ...FIRST_SCREEN_CORPUS[0], titleZh: '【DB1·房山石经】不空羂索三世最勝無能障礙大心陁羅𡰱', verses: FIRST_SCREEN_CORPUS[0].verses.slice(0, 1) },
          selectedVerseIndices: [0],
          selectedBlockIds: null,
          allBlocks: [],
          layers: ALL_LAYERS_ON,
          ratio: '9:16',
          theme: 'xuan-light',
          layoutStyle: 'verse-rows',
          qrUrl: 'https://bhrum108-sarva-dharani-kosa.static.hf.space/?dharani=x&listen=1',
          voiceLabelZh: '古典男声',
          modeLabelZh: '48kHz 神经VITS',
        },
        ctx
      );
      expect(buildPosterPageFileName(samplePlan, 0)).toBe(
        '【DB1·房山石经】不空羂索三世最勝無能障礙大心陁羅尼_梵音分享卡_9x16.png'
      );
    });
  });

  describe('3. QR Autoplay Suspended AudioContext & Natural Inter-Verse Transitions', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origDocument = (globalThis as Record<string, unknown>).document;
    const origFetch = globalThis.fetch;
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;

    let ctxStateMode: 'suspended-locked' | 'running' | 'frozen-clock' = 'suspended-locked';
    let lastMockCtx: {
      state: AudioContextState;
      currentTime: number;
      resume: ReturnType<typeof vi.fn>;
    } | null = null;

    class TestAudioBufferSourceNode {
      public buffer: AudioBuffer | null = null;
      public onended: (() => void) | null = null;
      public connect = vi.fn(() => this);
      public disconnect = vi.fn();
      public start = vi.fn(() => {
        if (ctxStateMode === 'running') {
          setTimeout(() => {
            if (lastMockCtx) {
              lastMockCtx.currentTime += this.buffer?.duration || 0.1;
            }
            this.onended?.();
          }, 15);
        }
        // In 'frozen-clock' mode, currentTime stays 0 and onended never fires (simulating iOS/WeChat stall)
      });
      public stop = vi.fn();
    }

    class TestAudioContext {
      public sampleRate = 48000;
      public currentTime = 0;
      public state: AudioContextState =
        ctxStateMode === 'suspended-locked' ? 'suspended' : 'running';
      public destination = {} as AudioDestinationNode;
      public addEventListener = vi.fn();
      public removeEventListener = vi.fn();
      public resume = vi.fn(async () => {
        if (ctxStateMode !== 'suspended-locked') {
          this.state = 'running';
        }
      });
      public createBufferSource = vi.fn(
        () => new TestAudioBufferSourceNode() as unknown as AudioBufferSourceNode
      );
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
      constructor() {
        lastMockCtx = this;
      }
    }

    beforeEach(() => {
      ctxStateMode = 'suspended-locked';
      lastMockCtx = null;
      const listeners = new Map<string, Set<EventListener>>();
      (globalThis as Record<string, unknown>).window = {
        AudioContext: TestAudioContext,
        location: { protocol: 'https:', hostname: 'bhrum108-sarva-dharani-kosa.static.hf.space' },
        atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
        btoa: (bin: string) => Buffer.from(bin, 'binary').toString('base64'),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      };
      (globalThis as Record<string, unknown>).document = {
        head: {},
        visibilityState: 'visible',
        addEventListener: (type: string, fn: EventListener) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: EventListener) => {
          listeners.get(type)?.delete(fn);
        },
      };
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
        setTimeout(() => cb(0), 16) as unknown as number) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) =>
        clearTimeout(id as unknown as ReturnType<typeof setTimeout>)) as typeof cancelAnimationFrame;

      sanskritAudioEngine.stop();
      sanskritAudioEngine.setMode('neural-vits-48k');
      sanskritAudioEngine.setRate(1.0);
      (sanskritAudioEngine as unknown as { audioCtx: AudioContext | null }).audioCtx = null;
      (sanskritAudioEngine as unknown as { neuralVerseCache: Map<string, unknown> }).neuralVerseCache.clear();
      (sanskritAudioEngine as unknown as { pythonBackendAvailable: boolean }).pythonBackendAvailable = false;
      (sanskritAudioEngine as unknown as { hfCloudApiAvailable: boolean }).hfCloudApiAvailable = true;
    });

    afterEach(() => {
      sanskritAudioEngine.stop();
      (sanskritAudioEngine as unknown as { audioCtx: AudioContext | null }).audioCtx = null;
      vi.restoreAllMocks();
      globalThis.fetch = origFetch;
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
    });

    it('detects autoplay-suspended AudioContext on QR landing without stalling, warms cache, and resumes cleanly on tap', async () => {
      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(false);
      vi.spyOn(browserOnnx, 'warmupBrowserOnnxVits').mockResolvedValue(false);

      const wavB64 = Buffer.from(buildMockWav48kBytes(19200)).toString('base64'); // 0.4s
      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : '') },
        json: async () => ({
          sampleRate: 48000,
          durationSec: 0.4,
          model: 'test-hf-vits',
          audioBase64Wav: wavB64,
        }),
      }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const readPlaybackState = (): PlaybackState => {
        let snap!: PlaybackState;
        const unsub = sanskritAudioEngine.subscribe((s) => {
          snap = s;
        });
        unsub();
        return snap;
      };

      const verse: DharaniVerse = {
        id: 'qr-v-1',
        index: 1,
        iast: 'namaḥ sarva-buddha-bodhisattvebhyaḥ',
        classicalTranslitZh: '曩莫薩嚩沒䭾冐地薩怛吠毗藥',
        modernPhoneticZh: '',
        meaningZh: '',
        meaningEn: '',
        words: [],
      };

      const t0 = Date.now();
      await sanskritAudioEngine.playVerses([verse], 0, true, { fromAutoplay: true });
      const elapsedMs = Date.now() - t0;

      // Must NOT stall forever; should settle cleanly within ~1.5s with autoplayBlocked=true & warm cache
      const blockedState = readPlaybackState();
      expect(elapsedMs).toBeLessThan(1500);
      expect(blockedState.isPlaying).toBe(false);
      expect(blockedState.autoplayBlocked).toBe(true);
      expect(blockedState.currentVerseIndex).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Now user taps to unlock AudioContext -> plays immediately from RAM cache with 0 extra fetches!
      ctxStateMode = 'running';
      if (lastMockCtx) {
        lastMockCtx.state = 'running';
      }
      await sanskritAudioEngine.playVerses([verse], 0, true);
      const finalState = readPlaybackState();
      expect(finalState.autoplayBlocked).toBe(false);
      expect(finalState.isPlaying).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('recovers from frozen hardware clock (iOS/WeChat silent stall) via watchdog into autoplayBlocked state', async () => {
      ctxStateMode = 'frozen-clock';
      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(false);
      vi.spyOn(browserOnnx, 'warmupBrowserOnnxVits').mockResolvedValue(false);

      const readPlaybackState = (): PlaybackState => {
        let snap!: PlaybackState;
        const unsub = sanskritAudioEngine.subscribe((s) => {
          snap = s;
        });
        unsub();
        return snap;
      };

      const wavB64 = Buffer.from(buildMockWav48kBytes(48000)).toString('base64'); // 1.0s
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : '') },
        json: async () => ({
          sampleRate: 48000,
          durationSec: 1.0,
          model: 'test-hf-vits',
          audioBase64Wav: wavB64,
        }),
      })) as unknown as typeof fetch;

      const verse: DharaniVerse = {
        id: 'stall-v-1',
        index: 1,
        iast: 'oṃ maṇi padme hūṃ',
        classicalTranslitZh: '唵嘛呢叭咪吽',
        modernPhoneticZh: '',
        meaningZh: '',
        meaningEn: '',
        words: [],
      };

      const t0 = Date.now();
      await sanskritAudioEngine.playVerses([verse], 0, true, { fromAutoplay: true });
      const elapsedMs = Date.now() - t0;
      const stallState = readPlaybackState();

      expect(elapsedMs).toBeGreaterThanOrEqual(650);
      expect(elapsedMs).toBeLessThan(2000);
      expect(stallState.autoplayBlocked).toBe(true);
      expect(stallState.isPlaying).toBe(false);
    });

    it('maintains natural meditative inter-verse pause and prevents silence trimming from collapsing syllable timings', async () => {
      ctxStateMode = 'running';
      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(false);
      vi.spyOn(browserOnnx, 'warmupBrowserOnnxVits').mockResolvedValue(false);

      const wavB64 = Buffer.from(buildMockWav48kBytes(9600)).toString('base64'); // 0.2s
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : '') },
        json: async () => ({
          sampleRate: 48000,
          durationSec: 0.2,
          model: 'test-hf-vits',
          audioBase64Wav: wavB64,
        }),
      })) as unknown as typeof fetch;

      const verses: DharaniVerse[] = [
        {
          id: 'gap-v-1',
          index: 1,
          iast: 'namo ratnatrayāya',
          classicalTranslitZh: '南無喝囉怛那哆囉夜耶',
          modernPhoneticZh: '',
          meaningZh: '',
          meaningEn: '',
          words: [],
        },
        {
          id: 'gap-v-2',
          index: 2,
          iast: 'oṃ tāre tuttāre ture svāhā',
          classicalTranslitZh: '唵達咧都達咧都咧莎訶',
          modernPhoneticZh: '',
          meaningZh: '',
          meaningEn: '',
          words: [],
        },
      ];

      const t0 = Date.now();
      await sanskritAudioEngine.playVerses(verses, 0, false, { entryId: 'test-natural-entry' });
      const elapsedMs = Date.now() - t0;
      // 2 verses (~15ms mock each) + natural inter-verse breath (~180–270ms)
      expect(elapsedMs).toBeGreaterThanOrEqual(150);
      let completedSnap!: PlaybackState;
      const unsubCompleted = sanskritAudioEngine.subscribe((s) => {
        completedSnap = s;
      });
      unsubCompleted();
      expect(completedSnap.completedNaturally).toBe(true);
      expect(completedSnap.lastCompletedEntryId).toBe('test-natural-entry');

      // Direct silence-trim timing test: 180ms lead silence + 1200ms active audio + 220ms trailing silence
      const sr = 48000;
      const totalSamples = Math.round(1.6 * sr);
      const pcm = new Float32Array(totalSamples);
      const activeStart = Math.round(0.18 * sr);
      const activeEnd = Math.round(1.38 * sr);
      for (let i = activeStart; i < activeEnd; i++) {
        pcm[i] = Math.sin((2 * Math.PI * 240 * i) / sr) * 0.45;
      }
      const syls = analyzeSanskritProsody('namaḥ sarva-buddha-bodhisattvebhyaḥ');
      const enginePriv = sanskritAudioEngine as unknown as {
        buildProportionalTimings: (s: typeof syls, dur: number) => PlaybackSyllableTiming[];
      };
      const rawTimings = enginePriv.buildProportionalTimings(syls, 1.6);
      const trimmed = trimSilenceAndShiftTimings(pcm, sr, rawTimings);

      expect(trimmed.durationSec).toBeGreaterThan(1.1);
      expect(trimmed.durationSec).toBeLessThan(1.35);
      expect(trimmed.timings).toHaveLength(syls.length);
      for (const t of trimmed.timings) {
        // No collapsed rapid-jump 32ms syllables!
        expect(t.endSec - t.startSec).toBeGreaterThanOrEqual(0.06);
        expect(t.endSec).toBeLessThanOrEqual(trimmed.durationSec + 0.005);
      }
    });

    it('never marks completedNaturally when autoplay is blocked or audio synthesis errors out', async () => {
      ctxStateMode = 'suspended-locked';
      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(false);
      vi.spyOn(browserOnnx, 'warmupBrowserOnnxVits').mockResolvedValue(false);

      const readState = (): PlaybackState => {
        let snap!: PlaybackState;
        const unsub = sanskritAudioEngine.subscribe((s) => {
          snap = s;
        });
        unsub();
        return snap;
      };

      const wavB64 = Buffer.from(buildMockWav48kBytes(9600)).toString('base64');
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : '') },
        json: async () => ({
          sampleRate: 48000,
          durationSec: 0.2,
          model: 'test-hf-vits',
          audioBase64Wav: wavB64,
        }),
      })) as unknown as typeof fetch;

      const verses: DharaniVerse[] = [
        {
          id: 'blk-v-1',
          index: 1,
          iast: 'oṃ maṇi padme hūṃ',
          classicalTranslitZh: '唵嘛呢叭咪吽',
          modernPhoneticZh: '',
          meaningZh: '',
          meaningEn: '',
          words: [],
        },
      ];

      await sanskritAudioEngine.playVerses(verses, 0, false, {
        fromAutoplay: true,
        entryId: 'blocked-entry',
      });
      const blocked = readState();
      expect(blocked.autoplayBlocked).toBe(true);
      expect(blocked.completedNaturally).toBe(false);
      expect(blocked.lastCompletedEntryId).toBeNull();
    });
  });

  describe('4. Real-Time Highlighting for Classical Chinese & Modern Phonetic Transliteration Layers', () => {
    it('aligns Classical Chinese transliteration accurately across Fangshan verses including conjuncts & non-BMP glyphs', () => {
      const cases = [
        { iast: 'namaḥ sarva-buddha-bodhisattvebhyaḥ', zh: '曩莫薩嚩沒䭾冐地薩怛吠毗藥' },
        { iast: 'namaḥ saptānāṃ', zh: '曩莫颯跢南' },
        { iast: 'samyak-saṃbuddha', zh: '三𦴭三沒䭾' },
        { iast: 'sa-śrāvaka-saṅghānāṃ', zh: '薩室囉嚩迦僧伽南' },
        { iast: 'sattvāya mahā', zh: '薩怛嚩（二合）野，摩訶' },
      ];

      for (const c of cases) {
        const syls = analyzeSanskritProsody(c.iast);
        const aligned = alignClassicalTranslitToSyllables(c.zh, syls);
        const tokenTexts = aligned.map((t) => t.text).join('');
        // Preserves every character including non-BMP 𦴭 and inline note （二合）
        expect(tokenTexts).toBe(c.zh);

        // Every syllable index 1..S must match at least one aligned token
        for (const syl of syls) {
          const matched = aligned.some(
            (t) => t.kind === 'token' && syl.index >= t.firstSylIndex && syl.index <= t.lastSylIndex
          );
          expect(matched).toBe(true);
        }
      }

      // Whitespace aligner for custom modern phonetics & original Siddham
      const wsSyls = analyzeSanskritProsody('oṃ maṇi padme hūṃ');
      const wsAligned = alignWhitespaceTokensToSyllables('嗡 嘛呢 叭咪 吽', wsSyls);
      expect(wsAligned.filter((t) => t.kind === 'token')).toHaveLength(4);
      expect(wsAligned[0].firstSylIndex).toBe(1);
    });

    it('highlights modern phonetic Zh, classical Zh, Devanagari, IAST, and Siddham rows on real DB1 Fangshan verse during playback', () => {
      const verse = FIRST_SCREEN_CORPUS[0].verses[0];
      const fullConfig: ScriptLayerConfig = {
        showSiddham: true,
        showDevanagari: true,
        showIast: true,
        showModernPhoneticZh: true,
        showPhoneticIastBracket: false,
        showClassicalZh: true,
        showIpa: false,
        showProsodyMeter: true,
        showMeaningZh: true,
        showMeaningEn: false,
        showWordGloss: false,
        hideDerivedReference: false,
      };

      const html = renderToStaticMarkup(
        React.createElement(VerseBlock, {
          verse,
          config: fullConfig,
          isVersePlaying: true,
          isLoadingAudio: false,
          activeSyllableIndex: 2,
          verseProgress: 0.25,
          autoScroll: true,
          onPlayVerse: () => {},
          onPlaySyllable: () => {},
        })
      );

      // Modern phonetic transliteration (`梵音拼读`) MUST highlight active syllable even when stored field has `(iast)` brackets
      expect(html).toMatch(
        /class="script-content-phonetic-zh inline-syl-strip"[\s\S]*?active-spoken/
      );
      // Classical Chinese transliteration (`古汉语音译`) MUST highlight active glyph(s)
      expect(html).toMatch(
        /class="script-content-classical-zh inline-syl-strip classical-inline-strip"[\s\S]*?active-spoken/
      );
      // Devanagari (`天城梵文`), IAST (`梵文 IAST`), and Siddham (`悉昙梵字`) MUST also highlight
      expect(html).toMatch(
        /class="script-content-devanagari inline-syl-strip"[\s\S]*?active-spoken/
      );
      expect(html).toMatch(
        /class="script-content-iast inline-syl-strip"[\s\S]*?active-spoken/
      );
      expect(html).toMatch(
        /class="script-content-siddham inline-syl-strip(?:\s+has-iast-ruby)?"[\s\S]*?active-spoken/
      );
      // Live spotlight bar includes active `古汉` chip
      expect(html).toContain('>古汉<');
    });

    it('highlights custom curated modernPhoneticZh and db-original Siddham/Devanagari fallback layers during playback', () => {
      const customVerse: DharaniVerse = {
        id: 'custom-orig-v1',
        index: 1,
        iast: 'oṃ maṇi padme hūṃ',
        siddham: '𑖌𑖼 𑖦𑖜𑖰 𑖢𑖟𑖿𑖦𑖸 𑖮𑖳𑖼',
        devanagari: 'ॐ मणि पद्मे हूँ',
        modernPhoneticZh: '嗡 嘛尼 叭德美 吽',
        classicalTranslitZh: '唵嘛呢叭咪吽',
        meaningZh: '观音六字大明咒',
        meaningEn: 'Six-syllable mantra',
        words: [],
        fieldProvenance: {
          siddham: 'db-original',
          devanagari: 'db-original',
          iast: 'db-original',
          classicalTranslitZh: 'db-original',
          modernPhoneticZh: 'derived-reference',
        },
      };

      const fullConfig: ScriptLayerConfig = {
        showSiddham: true,
        showDevanagari: true,
        showIast: true,
        showModernPhoneticZh: true,
        showPhoneticIastBracket: false,
        showClassicalZh: true,
        showIpa: false,
        showProsodyMeter: false,
        showMeaningZh: false,
        showMeaningEn: false,
        showWordGloss: false,
        hideDerivedReference: false,
      };

      const html = renderToStaticMarkup(
        React.createElement(VerseBlock, {
          verse: customVerse,
          config: fullConfig,
          isVersePlaying: true,
          isLoadingAudio: false,
          activeSyllableIndex: 3,
          verseProgress: 0.45,
          autoScroll: false,
          onPlayVerse: () => {},
          onPlaySyllable: () => {},
        })
      );

      expect(html).toMatch(
        /class="script-content-phonetic-zh inline-syl-strip"[\s\S]*?active-spoken/
      );
      expect(html).toMatch(
        /class="script-content-classical-zh inline-syl-strip classical-inline-strip"[\s\S]*?active-spoken/
      );
      expect(html).toMatch(
        /class="script-content-siddham inline-syl-strip(?:\s+has-iast-ruby)?"[\s\S]*?active-spoken/
      );
      expect(html).toMatch(
        /class="script-content-devanagari inline-syl-strip"[\s\S]*?active-spoken/
      );
    });

    it('aligns Siddham aksharas 1-to-1 with prosodic syllables across conjuncts, double halanta codas, vocalic ḷ, candrabindu & VerseBlock mixed provenance', () => {
      // 1. Derived Siddham: preserves stacked conjunct ligatures while mapping 1:1 to every syllable
      const syls = analyzeSanskritProsody(
        "duḥkha-samudaya-nirodha-mārgā na jñānaṃ na prāptir n'āprāptiḥ bodhisattvo kḷpta kṛts tāl̐"
      );
      const tokens = buildSiddhamSyllableTokens(syls);
      expect(tokens).toHaveLength(syls.length);
      expect(tokens.every((t, idx) => t.sylIndex === syls[idx].index && t.lastSylIndex === syls[idx].index)).toBe(true);

      // Verify exact aksharas for multi-syllable words & tricky conjuncts
      const mapBySyl = (iast: string) => tokens.find((t) => t.iast === iast)?.siddham;
      expect(mapBySyl('sa')).toBe('𑖭');
      expect(mapBySyl('mu')).toBe('𑖦𑖲');
      expect(mapBySyl('da')).toBe('𑖟');
      expect(mapBySyl('ya')).toBe('𑖧');
      expect(mapBySyl('mār')).toBe('𑖦𑖯');
      expect(mapBySyl('gā')).toBe('𑖨𑖿𑖐𑖯');
      expect(mapBySyl('prāp')).toBe('𑖢𑖿𑖨𑖯');
      expect(mapBySyl('tir')).toBe('𑖢𑖿𑖝𑖰𑖨𑖿');
      expect(mapBySyl('tvo')).toBe('𑖝𑖿𑖝𑖿𑖪𑖺');
      expect(mapBySyl('kḷp')).toBe('𑖎𑖿𑖩𑖴');
      expect(mapBySyl('kṛts')).toBe('𑖎𑖴𑖝𑖿𑖭𑖿');
      expect(mapBySyl('tāl\u0310')).toBe('𑖝𑖯𑖩𑖿𑖼');

      // 2. db-original Siddham with alternate-U glyph (`𑗜`): 1:1 akshara tokens preserving exact original string
      const origRaw = '𑖡𑖦𑖾 𑖭𑖨𑖿𑖪 𑖤𑗜𑖟𑖿𑖠 𑖤𑖺𑖠𑖰𑖭𑖝𑖿𑖝𑖿𑖪𑖸𑖥𑖿𑖧𑖾';
      const origSyls = analyzeSanskritProsody('namaḥ sarva buddha bodhisattvebhyaḥ');
      const alignedOrig = alignSiddhamAksharasToSyllables(origRaw, origSyls);
      expect(alignedOrig.map((t) => t.text).join('')).toBe(origRaw);
      const akTokens = alignedOrig.filter((t) => t.kind === 'token');
      expect(akTokens).toHaveLength(origSyls.length);
      expect(akTokens.map((t) => t.text)).toEqual([
        '𑖡', '𑖦𑖾', '𑖭', '𑖨𑖿𑖪', '𑖤𑗜', '𑖟𑖿𑖠', '𑖤𑖺', '𑖠𑖰', '𑖭', '𑖝𑖿𑖝𑖿𑖪𑖸', '𑖥𑖿𑖧𑖾',
      ]);

      // 3. VerseBlock highlights ONLY a single Siddham akshara (and keeps per-akshara mixed provenance + Pinyin IAST ruby intact)
      const mixedVerse: DharaniVerse = {
        id: 'test-mixed-sid-ak',
        index: 1,
        iast: 'mahā raśmi sandite',
        classicalTranslitZh: '摩訶囉濕弭散地帝',
        modernPhoneticZh: '',
        meaningZh: '',
        meaningEn: '',
        words: [],
        originalIastTokens: ['ndi'],
        fieldSources: {
          iast: 'derived-reference',
          siddham: 'mixed',
          devanagari: 'derived-reference',
          classicalTranslitZh: 'db-original',
          modernPhoneticZh: 'derived-reference',
        },
      };
      const mixedSyls = analyzeSanskritProsody(mixedVerse.iast);
      const diSyl = mixedSyls.find((s) => s.iast === 'di')!;
      const mixedHtml = renderToStaticMarkup(
        React.createElement(VerseBlock, {
          verse: mixedVerse,
          config: {
            showFullCombinedSummary: false,
            showSiddham: true,
            showDevanagari: false,
            showIast: true,
            showModernPhoneticZh: false,
            showPhoneticIastBracket: false,
            showClassicalZh: false,
            showIpa: false,
            showProsodyMeter: false,
            showMeaningZh: false,
            showMeaningEn: false,
            showWordGloss: false,
            hideDerivedReference: false,
          },
          isVersePlaying: true,
          isLoadingAudio: false,
          activeSyllableIndex: diSyl.index,
          verseProgress: 0.7,
          autoScroll: false,
          onPlayVerse: () => {},
          onPlaySyllable: () => {},
        })
      );
      // Only `𑖡𑖿𑖟𑖰` (`ndi`) is highlighted & tagged `prov-token-orig`, while `𑖭` (`sa`) stays `prov-token-ref`!
      expect(mixedHtml).toContain(
        'class="inline-syl-token prov-token-ref past-spoken"><ruby class="siddham-iast-ruby"><span class="siddham-ruby-base">𑖭</span><rt class="siddham-iast-rt">sa</rt></ruby></span>'
      );
      expect(mixedHtml).toContain(
        'class="inline-syl-token prov-token-orig active-spoken"><ruby class="siddham-iast-ruby"><span class="siddham-ruby-base">𑖡𑖿𑖟𑖰</span><rt class="siddham-iast-rt">ndi</rt></ruby></span>'
      );
      expect(mixedHtml).toContain(
        'class="inline-syl-token prov-token-ref "><ruby class="siddham-iast-ruby"><span class="siddham-ruby-base">𑖝𑖸</span><rt class="siddham-iast-rt">te</rt></ruby></span>'
      );
      expect(mixedHtml).toContain('class="inline-siddham-word"');
    });
  });
});
