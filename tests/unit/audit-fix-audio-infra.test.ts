import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEVA_CONSONANTS,
  HALFBAND_ODD_WEIGHTS,
} from '../../src/services/audio/browserOnnxTtsEngine';
import {
  applyVoicedTdPsola48k,
  estimatePitchTrack48k,
  renderNeuralResonanceStereoPcm,
} from '../../src/services/audio/neuralResonanceDsp';
import {
  encodePcmToMp3Bytes,
  encodePcmToWavBytes,
  sanitizeDharaniFileBaseName,
} from '../../src/services/audio/audioExportEncoder';
import { dharaniAudioExportStore } from '../../src/services/audio/dharaniAudioExportStore';
import { sanskritAudioEngine } from '../../src/services/audio/sanskritAudioEngine';
import * as browserOnnx from '../../src/services/audio/browserOnnxTtsEngine';
import {
  normalizeSpaceInputToBaseUrl,
  streamBuddhistQaChat,
} from '../../src/services/ai/buddhistQaService';
import { extractRagSubQueries } from '../../src/services/ai/sutraRagRetriever';
import { CORPUS_CACHE_BUCKET } from '../../src/services/corpus/cloudCorpusService';
import { reconstructIastFromChineseTranslit } from '../../src/services/cbeta/cbetaLiveService';
import { enumerateAllTier1Records } from '../../src/services/tier1CorpusService';
import {
  enumerateAllTier23Records,
  normalizeNewarToStandardSanskrit,
} from '../../src/services/tier23CorpusService';
import { encodeQrMatrix, renderQrToCanvas } from '../../src/core/share/qrCodeEncoder';
import { planDharaniSharePosterPagesAsync } from '../../src/services/share/sharePosterRenderer';

// Cloudflare Pages edge proxy functions
// @ts-expect-error plain ESM JS Cloudflare Pages Function
import { onRequest as ortCdnOnRequest } from '../../functions/ort-cdn/[[path]].js';
// @ts-expect-error plain ESM JS Cloudflare Pages Function
import { onRequest as sourceProxyOnRequest } from '../../functions/source-proxy/[[path]].js';
// @ts-expect-error plain ESM JS Cloudflare Pages Function
import { onRequest as hfCdnOnRequest } from '../../functions/hf-cdn/[[path]].js';
// @ts-expect-error plain ESM JS Cloudflare Pages Function
import { onRequest as apiProxyOnRequest } from '../../functions/api/[[path]].js';
// @ts-expect-error plain ESM JS Cloudflare Pages Function
import { onRequest as qaApiProxyOnRequest } from '../../functions/qa-api/[[path]].js';

const REPO_ROOT = process.cwd();

function buildSineWav48k(samples = 4800, freqHz = 220): Uint8Array {
  const pcm = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    pcm[i] = Math.sin((2 * Math.PI * freqHz * i) / 48000) * 0.45;
  }
  return encodePcmToWavBytes([pcm], 48000);
}

describe('Wave 2A Audio, DSP, Proxy Security, QA Streaming & Infra Fixes', () => {
  describe('1. Browser ONNX 24kHz -> 48kHz Half-Band FIR Upsampler (P0 Fix)', () => {
    it('has alternating tap signs, unity DC gain, flat speech passband, and >65 dB stopband rejection', () => {
      expect(HALFBAND_ODD_WEIGHTS.length).toBe(8);
      for (let k = 0; k < HALFBAND_ODD_WEIGHTS.length; k++) {
        if (k % 2 === 0) {
          expect(HALFBAND_ODD_WEIGHTS[k]).toBeGreaterThan(0);
        } else {
          expect(HALFBAND_ODD_WEIGHTS[k]).toBeLessThan(0);
        }
      }

      const dcSum = Array.from(HALFBAND_ODD_WEIGHTS).reduce((a, b) => a + b, 0) * 2;
      expect(dcSum).toBeCloseTo(1.0, 6);

      // Compute exact 31-tap full half-band impulse response magnitude at 48kHz:
      // h[0] = 0.5, h[+/-(2k+1)] = 0.5 * w[k] (normalized so DC = 1.0)
      const evalMagDb = (freqHz: number): number => {
        const omega = (2 * Math.PI * freqHz) / 48000;
        let re = 0.5;
        for (let k = 0; k < HALFBAND_ODD_WEIGHTS.length; k++) {
          re += HALFBAND_ODD_WEIGHTS[k] * Math.cos(omega * (2 * k + 1));
        }
        return 20 * Math.log10(Math.max(1e-12, Math.abs(re)));
      };

      // Speech passband 4kHz..8kHz stays flat within +/-0.15 dB (previously drooped -2.9 to -4.8 dB!)
      expect(Math.abs(evalMagDb(4000))).toBeLessThan(0.15);
      expect(Math.abs(evalMagDb(8000))).toBeLessThan(0.15);
      // Stopband imaging region 16kHz..20kHz achieves >65 dB rejection (previously only -7.7 dB!)
      expect(evalMagDb(16000)).toBeLessThan(-65);
      expect(evalMagDb(18000)).toBeLessThan(-65);
      expect(evalMagDb(20000)).toBeLessThan(-65);
    });
  });

  describe('2. Neural Resonance DSP: TD-PSOLA Unity OLA Gain & NaN/Low-SR Resilience', () => {
    it('preserves steady vowel RMS when pitching down (185 Hz -> 136.1 Hz) without periodic amplitude dips', () => {
      const sr = 48000;
      const n = Math.round(0.5 * sr);
      const pcm = new Float32Array(n);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        phase += 185 / sr;
        if (phase >= 1) phase -= 1;
        const w = 2 * Math.PI * phase;
        const env = Math.min(1, i / 1200) * Math.min(1, (n - 1 - i) / 1200);
        pcm[i] = env * 0.4 * (0.6 * Math.sin(w) + 0.35 * Math.sin(2 * w) + 0.25 * Math.sin(4 * w));
      }

      const res = applyVoicedTdPsola48k(pcm, sr, 'male', [
        { syl: { weight: 'laghu', iast: 'a', vowel: 'a' }, startSec: 0, endSec: 0.5 },
      ]);

      const rmsOf = (buf: Float32Array, s: number, e: number) => {
        let sum = 0;
        for (let i = s; i < e; i++) sum += buf[i] * buf[i];
        return Math.sqrt(sum / Math.max(1, e - s));
      };

      const dryRms = rmsOf(pcm, 7200, 16800);
      const outRms = rmsOf(res.pcm, 7200, 16800);
      // With unity-gain OLA normalization, output RMS stays close to dry RMS (within +/-15%)
      expect(outRms / dryRms).toBeGreaterThan(0.85);
      expect(outRms / dryRms).toBeLessThan(1.15);
    });

    it('sanitizes NaN/Infinity PCM samples without poisoning IIR/FDN output and handles low sample rates', () => {
      const dirty = new Float32Array(4800);
      for (let i = 0; i < dirty.length; i++) {
        dirty[i] = Math.sin((2 * Math.PI * 150 * i) / 48000) * 0.3;
      }
      dirty[100] = Number.NaN;
      dirty[500] = Number.POSITIVE_INFINITY;
      dirty[1200] = Number.NEGATIVE_INFINITY;

      const stereo = renderNeuralResonanceStereoPcm(dirty, {
        sampleRate: 48000,
        voice: 'male',
        variant: 'vedic-chant',
        includeOpeningBell: false,
        tailSec: 0.05,
      });

      for (let i = 0; i < stereo.left.length; i++) {
        expect(Number.isFinite(stereo.left[i])).toBe(true);
        expect(Number.isFinite(stereo.right[i])).toBe(true);
      }

      // Low sample-rate (<12kHz) guard does not throw or read out of bounds
      const lowSrPcm = new Float32Array(250);
      const track = estimatePitchTrack48k(lowSrPcm, 8000, 'male');
      expect(track.voiced.length).toBeGreaterThan(0);
    });
  });

  describe('3. Cloudflare Pages Edge Proxies Security & Hardening', () => {
    const origFetch = globalThis.fetch;

    afterEach(() => {
      globalThis.fetch = origFetch;
      vi.restoreAllMocks();
    });

    it('ort-cdn blocks path traversal, HTML files, and non-GET/HEAD methods, while allowing valid .wasm/.mjs assets', async () => {
      const fetchSpy = vi.fn(async () =>
        new Response('wasm-bytes', {
          status: 200,
          headers: { 'Set-Cookie': 'sid=evil', 'Content-Type': 'application/octet-stream' },
        })
      );
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      const badPaths = [
        ['..', '..', 'gh', 'attacker', 'repo', 'evil.html'],
        ['..%2f..%2fgh%2fevil.js'],
        ['evil.html'],
        ['sub', 'ort.min.js'],
      ];
      for (const segs of badPaths) {
        const req = new Request(`https://sarvakosa.com/ort-cdn/${segs.join('/')}`);
        const res = await ortCdnOnRequest({ request: req, params: { path: segs } });
        expect(res.status).toBe(400);
      }
      expect(fetchSpy).not.toHaveBeenCalled();

      const postRes = await ortCdnOnRequest({
        request: new Request('https://sarvakosa.com/ort-cdn/ort.min.js', { method: 'POST' }),
        params: { path: ['ort.min.js'] },
      });
      expect(postRes.status).toBe(405);
      expect(fetchSpy).not.toHaveBeenCalled();

      const okRes = await ortCdnOnRequest({
        request: new Request('https://sarvakosa.com/ort-cdn/ort-wasm-simd-threaded.wasm'),
        params: { path: ['ort-wasm-simd-threaded.wasm'] },
      });
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('content-type')).toBe('application/wasm');
      expect(okRes.headers.get('set-cookie')).toBeNull();
      expect(okRes.headers.get('x-content-type-options')).toBe('nosniff');
    });

    it('source-proxy blocks non-http protocols, credentials, non-standard ports, redirect SSRF bypasses, and enforces CSP sandbox', async () => {
      const fetchSpy = vi.fn(async (url: string) => {
        if (url.includes('redirect-evil')) {
          return new Response(null, {
            status: 302,
            headers: { Location: 'https://evil.internal.example/secret' },
          });
        }
        return new Response('<html><script>alert(1)</script></html>', {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Set-Cookie': 'session=hijack; Path=/',
          },
        });
      });
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      // Reject non-http protocol, credentials, and non-standard port before calling fetch
      const invalidCases = [
        ['ftp://github.com/test', 400],
        ['https://user:pass@github.com/test', 400],
        ['https://github.com:8443/test', 403],
        ['https://evil.example/test', 403],
      ] as const;
      for (const [target, expectedStatus] of invalidCases) {
        const res = await sourceProxyOnRequest({
          request: new Request(`https://sarvakosa.com/source-proxy/?url=${encodeURIComponent(target)}`),
          params: {},
        });
        expect(res.status).toBe(expectedStatus);
      }
      expect(fetchSpy).not.toHaveBeenCalled();

      // Reject redirect to disallowed host (SSRF allowlist bypass)
      const redirRes = await sourceProxyOnRequest({
        request: new Request(
          `https://sarvakosa.com/source-proxy/?url=${encodeURIComponent('https://github.com/redirect-evil')}`
        ),
        params: {},
      });
      expect(redirRes.status).toBe(403);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Valid allowlisted HTML response MUST have CSP sandbox + nosniff + stripped Set-Cookie
      const htmlRes = await sourceProxyOnRequest({
        request: new Request(
          `https://sarvakosa.com/source-proxy/?url=${encodeURIComponent('https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T08/T08n0251.xml')}`,
          { headers: { Range: 'bytes=0-100' } }
        ),
        params: {},
      });
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-security-policy')).toContain('sandbox');
      expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(htmlRes.headers.get('set-cookie')).toBeNull();
      const lastCallInit = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1]?.[1] as RequestInit;
      expect((lastCallInit?.headers as Record<string, string>)?.Range).toBe('bytes=0-100');
    });

    it('hf-cdn rejects POST with 405, sets cacheTtlByStatus (0 for 404/5xx), forwards Range, and strips Set-Cookie', async () => {
      const fetchSpy = vi.fn(async () =>
        new Response('ok', {
          status: 200,
          headers: { 'Set-Cookie': 'hf=leak' },
        })
      );
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      const postRes = await hfCdnOnRequest({
        request: new Request('https://sarvakosa.com/hf-cdn/corpus/manifest.json', { method: 'POST' }),
        params: { path: ['corpus', 'manifest.json'] },
      });
      expect(postRes.status).toBe(405);
      expect(fetchSpy).not.toHaveBeenCalled();

      const getRes = await hfCdnOnRequest({
        request: new Request('https://sarvakosa.com/hf-cdn/onnx_mobile/sa.onnx', {
          headers: { Range: 'bytes=0-511' },
        }),
        params: { path: ['onnx_mobile', 'sa.onnx'] },
      });
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('set-cookie')).toBeNull();
      expect(getRes.headers.get('x-content-type-options')).toBe('nosniff');
      const init = fetchSpy.mock.calls[0]?.[1] as {
        headers?: Headers;
        cf?: { cacheTtlByStatus?: Record<string, number> };
      };
      expect(init.headers?.get('range')).toBe('bytes=0-511');
      expect(init.cf?.cacheTtlByStatus?.['404']).toBe(0);
      expect(init.cf?.cacheTtlByStatus?.['500-599']).toBe(0);
    });

    it('qa-api forwards Authorization header, omits upstream URL on 502, and sets X-Accel-Buffering: no on SSE; api enforces methods & health no-store', async () => {
      const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
        const auth = (init?.headers as Headers)?.get('authorization');
        if (auth === 'Bearer fail-network') {
          throw new Error('network down');
        }
        return new Response('data: {"type":"done"}\n\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Set-Cookie': 'qa=leak',
          },
        });
      });
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      const okSse = await qaApiProxyOnRequest({
        request: new Request('https://sarvakosa.com/qa-api/api/qa/chat', {
          method: 'POST',
          headers: { Authorization: 'Bearer secret-token', 'Content-Type': 'application/json' },
          body: '{}',
        }),
        env: {},
      });
      expect(okSse.status).toBe(200);
      expect(okSse.headers.get('x-accel-buffering')).toBe('no');
      expect(okSse.headers.get('set-cookie')).toBeNull();
      const sentHeaders = (fetchSpy.mock.calls[0]?.[1] as RequestInit)?.headers as Headers;
      expect(sentHeaders.get('authorization')).toBe('Bearer secret-token');

      const err502 = await qaApiProxyOnRequest({
        request: new Request('https://sarvakosa.com/qa-api/api/qa/health', {
          method: 'GET',
          headers: { Authorization: 'Bearer fail-network' },
        }),
        env: { HF_QA_UPSTREAM: 'https://internal-secret-space.hf.space' },
      });
      expect(err502.status).toBe(502);
      const errBody = await err502.text();
      expect(errBody).not.toContain('internal-secret-space');

      const api405 = await apiProxyOnRequest({
        request: new Request('https://sarvakosa.com/api/tts', { method: 'DELETE' }),
      });
      expect(api405.status).toBe(405);

      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'tts=leak' },
        })
      ) as unknown as typeof fetch;
      const healthRes = await apiProxyOnRequest({
        request: new Request('https://sarvakosa.com/api/health'),
      });
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get('cache-control')).toBe('no-store');
      expect(healthRes.headers.get('set-cookie')).toBeNull();
    });
  });

  describe('4. Buddhist QA SSE Error Propagation, CRLF/EOF Framing & Citations', () => {
    const origFetch = globalThis.fetch;

    afterEach(() => {
      globalThis.fetch = origFetch;
      vi.restoreAllMocks();
    });

    it('propagates backend SSE error events instead of silently swallowing them inside JSON.parse catch', async () => {
      const encoder = new TextEncoder();
      const sseStream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"type":"error","error":"ZeroGPU quota exceeded"}\r\n\r\n')
          );
          controller.close();
        },
      });
      globalThis.fetch = vi.fn(async () =>
        new Response(sseStream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      ) as unknown as typeof fetch;

      await expect(
        streamBuddhistQaChat({
          history: [{ role: 'user', content: '金刚经核心义理' }],
          passages: [],
          activeScripture: null,
          temperature: 0.25,
          customApiBaseUrl: 'https://example-qa.hf.space',
          onToken: () => {},
        })
      ).rejects.toThrow('ZeroGPU quota exceeded');
    });

    it('parses CRLF frames, surfaces server citations from meta, and flushes trailing frame at EOF', async () => {
      const encoder = new TextEncoder();
      const sseStream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"type":"meta","model":"buddhist-nlp/mitra-qwen35-it","citations":[{"title":"金刚般若波罗蜜经","canonId":"T08n0235","snippet":"应无所住而生其心"}]}\r\n\r\n'
            )
          );
          controller.enqueue(encoder.encode('data: {"type":"delta","content":"如是我闻，"}\r\n\r\n'));
          // Final delta without trailing blank line before EOF
          controller.enqueue(encoder.encode('data: {"type":"delta","content":"应无所住而生其心。"}'));
          controller.close();
        },
      });
      globalThis.fetch = vi.fn(async () =>
        new Response(sseStream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      ) as unknown as typeof fetch;

      const receivedCitations: unknown[] = [];
      const tokens: string[] = [];
      const res = await streamBuddhistQaChat({
        history: [{ role: 'user', content: '金刚经' }],
        passages: [],
        activeScripture: null,
        temperature: 0.25,
        customApiBaseUrl: 'https://example-qa.hf.space',
        onToken: (d) => tokens.push(d),
        onCitations: (c) => receivedCitations.push(...c),
      });

      expect(res.isOfflineFallback).toBe(false);
      expect(res.content).toBe('如是我闻，应无所住而生其心。');
      expect(tokens).toEqual(['如是我闻，', '应无所住而生其心。']);
      expect(receivedCitations.length).toBe(1);
      expect(res.serverCitations?.[0]?.canonId).toBe('T08n0235');
    });
  });

  describe('5. Audio Engine Prewarm-vs-Play Race, Cloudflare /api Proxy Routing & Export Guards', () => {
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origFetch = globalThis.fetch;

    beforeEach(() => {
      sanskritAudioEngine.stop();
      (sanskritAudioEngine as unknown as { neuralVerseCache: Map<string, unknown> }).neuralVerseCache.clear();
      (sanskritAudioEngine as unknown as { neuralInflightRequests: Map<string, unknown> }).neuralInflightRequests.clear();
    });

    afterEach(() => {
      sanskritAudioEngine.stop();
      vi.restoreAllMocks();
      (globalThis as Record<string, unknown>).window = origWindow;
      globalThis.fetch = origFetch;
    });

    it('evicts doomed aborted prewarm promises from neuralInflightRequests so Play succeeds cleanly', async () => {
      const wavB64 = Buffer.from(buildSineWav48k(4800)).toString('base64');
      (globalThis as Record<string, unknown>).window = {
        location: { protocol: 'https:', hostname: 'sarvakosa.com', origin: 'https://sarvakosa.com' },
        atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      };

      vi.spyOn(browserOnnx, 'isBrowserOnnxReady').mockReturnValue(false);
      vi.spyOn(browserOnnx, 'warmupBrowserOnnxVits').mockResolvedValue(false);

      const calledUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        calledUrls.push(String(input));
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            sampleRate: 48000,
            durationSec: 0.1,
            voice: 'male',
            model: 'sa_studio_male',
            audioBase64Wav: wavB64,
            syllableTimings: [],
          }),
        } as unknown as Response;
      });

      const engineAny = sanskritAudioEngine as unknown as {
        neuralInflightRequests: Map<string, { promise: Promise<unknown>; signal?: AbortSignal }>;
        healthProbed: boolean;
        pythonBackendAvailable: boolean;
        fetchNeuralVitsVerseBuffer: (
          ctx: AudioContext | null,
          iastText: string,
          syllables: unknown[],
          signal?: AbortSignal,
          priority?: 'high' | 'low'
        ) => Promise<{ model: string; totalDurationSec: number }>;
      };

      // Simulate Cloudflare Pages origin before health probe finishes -> must prefer same-origin /api/tts!
      engineAny.healthProbed = false;
      engineAny.pythonBackendAvailable = false;

      // Plant an already-aborted prewarm inflight promise for 'oṃ maṇi padme hūṃ'
      const doomedCtrl = new AbortController();
      doomedCtrl.abort();
      const doomedPromise = Promise.reject(new Error('Aborted'));
      doomedPromise.catch(() => {}); // prevent unhandled rejection warning
      const key = 'oṃ maṇi padme hūṃ|male|1.00';
      engineAny.neuralInflightRequests.set(key, {
        promise: doomedPromise,
        signal: doomedCtrl.signal,
      });

      const playCtrl = new AbortController();
      const result = await engineAny.fetchNeuralVitsVerseBuffer(
        null,
        'oṃ maṇi padme hūṃ',
        [],
        playCtrl.signal,
        'high'
      );

      expect(result.model).toBe('sa_studio_male');
      expect(result.totalDurationSec).toBeGreaterThan(0);
      // Must route through Cloudflare Pages same-origin `/api/tts` FIRST on sarvakosa.com!
      expect(calledUrls[0]).toBe('/api/tts');
    });

    it('guards Windows reserved filenames, respects AbortSignal in MP3 encoder, and preserves M3 primary engine invariants', async () => {
      expect(sanitizeDharaniFileBaseName('CON')).toBe('CON_audio');
      expect(sanitizeDharaniFileBaseName('nul')).toBe('nul_audio');

      const abortedCtrl = new AbortController();
      abortedCtrl.abort();
      await expect(
        encodePcmToMp3Bytes([new Float32Array(4800)], 48000, 192, undefined, abortedCtrl.signal)
      ).rejects.toMatchObject({ name: 'AbortError' });

      // Ensure signature dedup distinguishes voice/mode/rate changes for same entryId
      const sigMale = dharaniAudioExportStore.buildSignature({
        entryId: 'heart-sutra',
        voice: 'male',
        rate: 1.0,
        mode: 'neural-vits-48k',
      });
      const sigFemale = dharaniAudioExportStore.buildSignature({
        entryId: 'heart-sutra',
        voice: 'female',
        rate: 1.0,
        mode: 'neural-vits-48k',
      });
      expect(sigMale).not.toBe(sigFemale);

      // Legacy audio engine must NEVER clobber window.sarvaAudioEngine
      const legacySrc = fs.readFileSync(
        path.join(REPO_ROOT, 'src/services/sanskritAudioEngine.ts'),
        'utf8'
      );
      expect(legacySrc).not.toContain('.sarvaAudioEngine = this');

      // Primary audio engine must still preserve M3 invariant (no literal '136.1')
      const primarySrc = fs.readFileSync(
        path.join(REPO_ROOT, 'src/services/audio/sanskritAudioEngine.ts'),
        'utf8'
      );
      expect(primarySrc).not.toContain('136.1');
    });
  });

  describe('6. Python QA/TTS Static Checks, Streaming <think> Filter & Deploy Pipeline Invariants', () => {
    it('compiles all backend & HF Space Python modules and verifies stateful <think> tag stripping', () => {
      const pyFiles = [
        'hf-buddhist-qa-space/app.py',
        'hf-buddhist-qa-space/rag_corpus.py',
        'backend/tts_server.py',
        'backend/sanskrit_tts_engine.py',
        'backend/hf_space_app.py',
      ];
      execFileSync('python3', ['-m', 'py_compile', ...pyFiles], { cwd: REPO_ROOT });

      // Verify `import re` and test the stateful _filter_think_stream & _strip_residual_think_tags logic
      const pyProbe = `
import ast, pathlib, re

src = pathlib.Path("hf-buddhist-qa-space/app.py").read_text(encoding="utf-8")
tree = ast.parse(src)
imports = set()
for node in ast.walk(tree):
    if isinstance(node, ast.Import):
        for a in node.names:
            imports.add(a.asname or a.name.split(".")[0])
assert "re" in imports, "hf-buddhist-qa-space/app.py must import re"

# Extract & execute only the pure-stdlib think-tag helpers without loading torch/gradio
ns = {"re": re, "Iterator": __import__("typing").Iterator}
helper_names = {"_strip_residual_think_tags", "_trailing_tag_prefix_len", "_filter_think_stream"}
for node in tree.body:
    if isinstance(node, ast.Assign):
        targets = [t.id for t in node.targets if isinstance(t, ast.Name)]
        if any(t in ("_THINK_OPEN", "_THINK_CLOSE") for t in targets):
            exec(compile(ast.Module(body=[node], type_ignores=[]), "<think>", "exec"), ns)
    elif isinstance(node, ast.FunctionDef) and node.name in helper_names:
        exec(compile(ast.Module(body=[node], type_ignores=[]), "<think>", "exec"), ns)

assert ns["_strip_residual_think_tags"]("<think>hidden</think>\\n佛说金刚经") == "佛说金刚经"
# Split opening and closing tags across BPE chunks
out1 = "".join(ns["_filter_think_stream"](iter(["<", "thi", "nk>", "secret ", "reasoning", "</th", "ink>", "\\n  ", "般若波罗蜜多"])))
assert out1 == "般若波罗蜜多", f"Got: {out1!r}"
# Single-chunk complete think block
out2 = "".join(ns["_filter_think_stream"](iter(["<think>internal</think>应无所住而生其心"])))
assert out2 == "应无所住而生其心", f"Got: {out2!r}"
# Legitimate angle bracket not forming <think>
out3 = "".join(ns["_filter_think_stream"](iter(["a <", " b"])))
assert out3 == "a < b", f"Got: {out3!r}"
print("OK")
`;
      const out = execFileSync('python3', ['-c', pyProbe], { cwd: REPO_ROOT, encoding: 'utf8' });
      expect(out.trim()).toBe('OK');
    });

    it('enforces backend TTS preload v3_plan1 alignment, strict cache regex, and zero-downtime deploy pipeline invariants', () => {
      const ttsSrc = fs.readFileSync(path.join(REPO_ROOT, 'backend/tts_server.py'), 'utf8');
      expect(ttsSrc).toContain('v3_plan1|oM|');
      expect(ttsSrc).not.toContain('v2_plan1|oM|');
      expect(ttsSrc).toContain('SAFE_CACHE_AUDIO_RE');
      expect(ttsSrc).toContain('MAX_TTS_TEXT_LEN');
      expect(ttsSrc).not.toContain('@app.on_event("startup")');

      const deploySh = fs.readFileSync(path.join(REPO_ROOT, 'scripts/deploy-hf-and-cf.sh'), 'utf8');
      expect(deploySh).toContain('delete_patterns=["*"]');
      expect(deploySh).toContain('corpus/shard-12db.json');
      expect(deploySh).toContain('assets/*');
      // Upload new dist BEFORE post-upload LFS pruning
      expect(deploySh.indexOf('_upload_dist()')).toBeLessThan(
        deploySh.indexOf('_prune_orphaned_lfs("post-upload")')
      );

      const deployHfYml = fs.readFileSync(
        path.join(REPO_ROOT, '.github/workflows/deploy-hf.yml'),
        'utf8'
      );
      expect(deployHfYml.indexOf('Verify before deploy')).toBeLessThan(
        deployHfYml.indexOf('deploy_to_hf.py')
      );
    });
  });

  describe('7. Phase 2A Audit Regression Suite (Edge Caches, ZeroGPU QA, TTS G2P, Services, Share QR & CI)', () => {
    const origFetch = globalThis.fetch;

    afterEach(() => {
      globalThis.fetch = origFetch;
      vi.restoreAllMocks();
    });

    it('hf-cdn rejects empty paths, uses 300s revalidating cache for mutable manifests/merits, and sanitizes 502 errors', async () => {
      const fetchSpy = vi.fn(async (url: string) => {
        if (url.includes('trigger-502')) {
          throw new Error('secret-internal-upstream-stacktrace');
        }
        return new Response('{"ok":true}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      // Empty /hf-cdn/ path must return 400 instead of proxying HF repo HTML
      const emptyRes = await hfCdnOnRequest({
        request: new Request('https://sarvakosa.com/hf-cdn/'),
        params: { path: [] },
      });
      expect(emptyRes.status).toBe(400);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Mutable manifests/catalogs/merits indexes must NEVER be cached immutable
      for (const segs of [
        ['corpus', 'manifest.json'],
        ['corpus', 'manifest.json.gz'],
        ['canon', 'catalog.json.gz'],
        ['corpus', 'merits-index-v2.json.gz'],
      ]) {
        const res = await hfCdnOnRequest({
          request: new Request(`https://sarvakosa.com/hf-cdn/${segs.join('/')}`),
          params: { path: segs },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe(
          'public, max-age=300, stale-while-revalidate=86400'
        );
        expect(res.headers.get('cache-control')).not.toContain('immutable');
      }

      const transManRes = await hfCdnOnRequest({
        request: new Request('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz'),
        params: { path: ['translations', 'manifest.json.gz'] },
      });
      expect(transManRes.status).toBe(200);
      expect(transManRes.headers.get('cache-control')).toBe('public, max-age=300, stale-while-revalidate=600');
      expect(transManRes.headers.get('cache-control')).not.toContain('immutable');

      // 502 response must never leak raw error stack/details
      const errRes = await hfCdnOnRequest({
        request: new Request('https://sarvakosa.com/hf-cdn/corpus/trigger-502.json'),
        params: { path: ['corpus', 'trigger-502.json'] },
      });
      expect(errRes.status).toBe(502);
      expect(await errRes.text()).not.toContain('secret-internal-upstream-stacktrace');
    });

    it('source-proxy cancels unconsumed redirect response bodies before opening the next hop', async () => {
      const cancelSpy = vi.fn(async () => {});
      let call = 0;
      globalThis.fetch = vi.fn(async () => {
        call++;
        if (call === 1) {
          const r = new Response(null, {
            status: 302,
            headers: { Location: 'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T08/T08n0251.xml' },
          });
          Object.defineProperty(r, 'body', {
            value: { cancel: cancelSpy },
          });
          return r;
        }
        return new Response('<TEI/>', { status: 200, headers: { 'Content-Type': 'application/xml' } });
      }) as unknown as typeof fetch;

      const res = await sourceProxyOnRequest({
        request: new Request(
          `https://sarvakosa.com/source-proxy/?url=${encodeURIComponent('https://github.com/cbeta-org/xml-p5')}`
        ),
        params: {},
      });
      expect(res.status).toBe(200);
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    });

    it('bumps CORPUS_CACHE_BUCKET to v27, fixes DEVA_CONSONANTS nukta leak, and hashes verses in audio export signatures', () => {
      expect(CORPUS_CACHE_BUCKET).toBe('sarva-dharani-corpus-v27');
      expect(DEVA_CONSONANTS.has('\u093c')).toBe(false);
      expect(DEVA_CONSONANTS.has('क')).toBe(true);
      expect(DEVA_CONSONANTS.has('ळ')).toBe(true);

      const sigA = dharaniAudioExportStore.buildSignature({
        entryId: 'custom-entry-1',
        voice: 'male',
        rate: 1.0,
        mode: 'neural-vits-48k',
        verses: [{ id: 'v1', index: 1, iast: 'oṃ maṇi padme hūṃ', classicalTranslitZh: '', modernPhoneticZh: '', meaningZh: '', meaningEn: '', words: [] }],
      });
      const sigB = dharaniAudioExportStore.buildSignature({
        entryId: 'custom-entry-1',
        voice: 'male',
        rate: 1.0,
        mode: 'neural-vits-48k',
        verses: [{ id: 'v1', index: 1, iast: 'gate gate pāragate', classicalTranslitZh: '', modernPhoneticZh: '', meaningZh: '', meaningEn: '', words: [] }],
      });
      expect(sigA).not.toBe(sigB);
    });

    it('sanitizes QA base URLs, extracts extended canonical IDs, fixes Tang translit & Newar pūrba, and snaps QR modules to uniform integers', () => {
      expect(normalizeSpaceInputToBaseUrl('javascript:alert(1)')).toBe('');
      expect(normalizeSpaceInputToBaseUrl('data:text/html,evil')).toBe('');
      expect(normalizeSpaceInputToBaseUrl('my-space.hf.space')).toBe('https://my-space.hf.space');
      expect(normalizeSpaceInputToBaseUrl('bhrum108/sarva-dharani-kosa-buddhist-qa')).toBe(
        'https://bhrum108-sarva-dharani-kosa-buddhist-qa.hf.space'
      );

      const subQ = extractRagSubQueries('请对比 Pt_0366、IOL_Tib_J_321、K0321 与 DN32');
      expect(subQ.some((q) => /Pt_0366/i.test(q))).toBe(true);
      expect(subQ.some((q) => /IOL_Tib_J_321/i.test(q))).toBe(true);
      expect(subQ.some((q) => /K0321/i.test(q))).toBe(true);
      expect(subQ.some((q) => /DN32/i.test(q))).toBe(true);

      // CBETA live parser must not emit 'a' for unmapped Han chars or 'oṃ' for candrabindu '𑖼'
      expect(reconstructIastFromChineseTranslit('唵 具 拏 室哩')).toBe('oṃ gu ṇa śrī');
      expect(reconstructIastFromChineseTranslit('未知罕見字')).toBe('');
      expect(reconstructIastFromChineseTranslit('𑖼')).toBe('');

      // Newar normalization actually replaces pūrb -> pūrv
      const newarRes = normalizeNewarToStandardSanskrit('pūrba sarba');
      expect(newarRes.normalizedIast).toBe('pūrva sarva');

      // Integer QR module rendering produces uniform widths >= 2px at 136px
      const matrix = encodeQrMatrix('https://sarvakosa.com/?dharani=surangama&listen=1&v=12');
      const rectWidths = new Set<number>();
      const mockCtx = {
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        arcTo() {},
        quadraticCurveTo() {},
        closePath() {},
        fill() {},
        fillStyle: '',
        fillRect(_x: number, _y: number, w: number, h: number) {
          expect(w).toBe(h);
          rectWidths.add(w);
        },
      } as unknown as CanvasRenderingContext2D;
      renderQrToCanvas(mockCtx, matrix, { x: 0, y: 0, size: 136, quietZoneModules: 4 });
      expect(rectWidths.size).toBe(1);
      expect([...rectWidths][0]).toBeGreaterThanOrEqual(2);
      expect(typeof planDharaniSharePosterPagesAsync).toBe('function');
    });

    it('enumerates 100% of DB1–DB12 specialized records directly without PROBE_SEEDS sampling loss', () => {
      const allTier1 = enumerateAllTier1Records();
      const allTier23 = enumerateAllTier23Records();
      const uniq = new Set([...allTier1, ...allTier23].map((r) => `${r.sourceDb}:${r.id}`));
      // Old PROBE_SEEDS dropped 326 records (only 2,771); direct enumeration recovers > 3,050 records!
      expect(uniq.size).toBeGreaterThan(3050);
    });

    it('verifies Python TTS G2P fixes (no Burmese U+1009, no santi/vasat/rama corruption, str halants), QA non-nested GPU & RAG Simp->Trad, and build/CI hardening', () => {
      const pyCheck = `
import sys, types
for mod in ("numpy", "onnxruntime", "scipy", "scipy.signal"):
    if mod not in sys.modules:
        m = types.ModuleType(mod)
        if mod == "numpy": m.ndarray = object
        elif mod == "onnxruntime": m.InferenceSession = object
        sys.modules[mod] = m
sys.modules["scipy"].signal = sys.modules["scipy.signal"]

import backend.sanskrit_tts_engine as ste
# 1. Zero Myanmar U+1009 in Tang transliteration for palatal anusvāra
for w in ("paṃca", "aṃśa", "kiṃcit", "maṃjuśrī"):
    syls = ste.syllabify_sanskrit_text(w)
    for s in syls:
        assert "\\u1009" not in s["t"], f"Myanmar U+1009 leaked in {w}: {s['t']!r}"
assert ste.syllabify_sanskrit_text("paṃca")[0]["t"] == "波若"

# 2. Authentic Sanskrit words not corrupted in default auto/smart mode
assert ste.normalize_sanskrit_siksha("santi")["slp1"] == "santi"
assert ste.normalize_sanskrit_siksha("vasat")["slp1"] == "vasat"
assert ste.normalize_sanskrit_siksha("rama")["slp1"] == "rama"

# 3. Multi-consonant bare virama keeps inner halants ('str' -> 'स्त्र ', not 'सत्र ')
assert ste.condition_single_syllable_slp1("str")["vitsQuery"] == "स्त्र\\u200a"

# 4. QA RAG Simp->Trad coverage & 2-letter Sanskrit bījas
sys.path.insert(0, "hf-buddhist-qa-space")
import rag_corpus
kws = rag_corpus.extract_search_keywords("请解释 唯识 禅宗 圆觉 弥勒 oṃ āḥ")
assert "唯識" in kws and "禪宗" in kws and "圓覺" in kws and "彌勒" in kws, f"Missing Trad variants: {kws}"
assert "om" in kws and "ah" in kws, f"Missing 2-letter bījas: {kws}"

# 5. QA app.py structural invariants: no nested @spaces.GPU, hmac.compare_digest, untrusted delimiters, top_p 0.85
import pathlib, re
app_src = pathlib.Path("hf-buddhist-qa-space/app.py").read_text(encoding="utf-8")
assert "hmac.compare_digest" in app_src
assert "<untrusted_reference_data>" in app_src
assert "def _generate_mitra_stream_impl(" in app_src
assert re.search(r"list\\(\\s*_generate_mitra_stream_impl\\(", app_src), "generate_mitra_sync must call _generate_mitra_stream_impl"
assert '"top_p": 0.85' in app_src or 'gen_kwargs["top_p"] = 0.85' in app_src
assert "float(temperature or 0.25)" not in app_src

# 6. tts_server.py thread-safe cache lock & short manifest TTL
tts_src = pathlib.Path("backend/tts_server.py").read_text(encoding="utf-8")
assert "_MEM_CACHE_LOCK" in tts_src
assert "public, max-age=300, must-revalidate" in tts_src
print("PY_PHASE2A_OK")
`;
      const out = execFileSync('python3', ['-c', pyCheck], { cwd: REPO_ROOT, encoding: 'utf8' });
      expect(out.trim()).toBe('PY_PHASE2A_OK');

      // Verify cleanup regex, Dockerfile NODE_OPTIONS, vite.config.ts response headers, and CI pytest
      const shardScript = fs.readFileSync(
        path.join(REPO_ROOT, 'scripts/build_cloud_corpus_shards.ts'),
        'utf8'
      );
      expect(shardScript).toContain('(?:-[a-z])?(?:-p\\d+)?');
      expect(shardScript).toContain('litHay: normalizeLiteralSearchText');

      const dockerfile = fs.readFileSync(path.join(REPO_ROOT, 'Dockerfile'), 'utf8');
      expect(dockerfile).toContain("--max-old-space-size=6144");

      const viteCfg = fs.readFileSync(path.join(REPO_ROOT, 'vite.config.ts'), 'utf8');
      expect(viteCfg).toContain('/corpus/manifest.json.gz');
      expect(viteCfg).toContain('validateDevSourceProxyUrl');

      const deployYml = fs.readFileSync(
        path.join(REPO_ROOT, '.github/workflows/deploy-hf.yml'),
        'utf8'
      );
      expect(deployYml).toContain('pytest -q');
      expect(deployYml).toContain('tests/unit/test_qa_heirloom.py');
    });
  });
});
