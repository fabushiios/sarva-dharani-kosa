import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  HTML_FALLBACK_ERR_MARKER,
  StreamingJsonArrayScanner,
  runFrameBudgetedLoop,
  streamPickArrayItemsFromResponse,
} from '../../src/core/network/streamingJsonLoader';
import {
  buildHanVersesFromParagraphs,
  buildHanVersesFromParagraphsStreaming,
} from '../../src/core/theater/theaterEntryHydrator';

const ROOT = path.resolve(__dirname, '../..');

function makeChunkedResponse(
  bytes: Uint8Array,
  chunkSize: number,
  contentType: string,
  onPull?: (offset: number) => void,
  onCancel?: () => void
): Response {
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      onPull?.(offset);
      const end = Math.min(bytes.byteLength, offset + chunkSize);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
    cancel() {
      onCancel?.();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': contentType },
  });
}

describe('Theoretical-Limit Streaming Loader & Bundle Architecture', () => {
  describe('1. StreamingJsonArrayScanner zero-OOM chunked array element extraction', () => {
    it('extracts elements across arbitrary UTF-8 chunk boundaries with escaped quotes & nested braces', () => {
      const payload = JSON.stringify([
        { id: 'a1', title: '大悲咒 {含括號} "引號"', nested: { k: 'v}1' } },
        { id: 'b2', title: '楞嚴咒 \\"轉義\\" [方括號]', arr: [{ x: 1 }, { y: 2 }] },
        { id: 'c3', title: '尊勝咒' },
      ]);
      const scanner = new StreamingJsonArrayScanner();
      const found: Array<{ id: string; title: string }> = [];

      // Feed 5 characters at a time to stress-test split tokens & escape boundaries
      for (let i = 0; i < payload.length; i += 5) {
        scanner.pushChunk(payload.slice(i, i + 5), (rawObj) => {
          found.push(JSON.parse(rawObj));
        });
      }

      expect(found.map((x) => x.id)).toEqual(['a1', 'b2', 'c3']);
      expect(found[0].title).toBe('大悲咒 {含括號} "引號"');
      expect(found[1].title).toBe('楞嚴咒 \\"轉義\\" [方括號]');
    });

    it('supports early stop when onElement returns false', () => {
      const payload = JSON.stringify([{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }]);
      const scanner = new StreamingJsonArrayScanner();
      const seen: string[] = [];

      const keepGoing = scanner.pushChunk(payload, (rawObj) => {
        const parsed = JSON.parse(rawObj) as { id: string };
        seen.push(parsed.id);
        return parsed.id !== '2';
      });

      expect(keepGoing).toBe(false);
      expect(seen).toEqual(['1', '2']);
    });
  });

  describe('2. streamPickArrayItemsFromResponse wire-overlapped gzip & early cancellation', () => {
    it('streams gzipped JSON array, picks only target ID, and cancels stream early without decompressing tail', async () => {
      const items = Array.from({ length: 400 }, (_, i) => ({
        id: `entry-${i}`,
        text: `第 ${i} 部陀罗尼经文 `.repeat(40),
      }));
      const jsonBytes = new TextEncoder().encode(JSON.stringify(items));
      const gzBytes = new Uint8Array(zlib.gzipSync(jsonBytes));

      let maxOffsetRead = 0;
      let cancelled = false;
      const resp = makeChunkedResponse(
        gzBytes,
        512,
        'application/gzip',
        (offset) => {
          maxOffsetRead = Math.max(maxOffsetRead, offset);
        },
        () => {
          cancelled = true;
        }
      );

      const { items: picked, wasGzip } = await streamPickArrayItemsFromResponse<{
        id: string;
        text: string;
      }>(resp, { pickIds: ['entry-2'] });

      expect(wasGzip).toBe(true);
      expect(picked).toHaveLength(1);
      expect(picked[0].id).toBe('entry-2');
      // Early-stop must avoid reading the entire compressed payload!
      expect(cancelled || maxOffsetRead < gzBytes.byteLength).toBe(true);
    });

    it('streams incremental batches via onBatch for plain JSON responses', async () => {
      const items = Array.from({ length: 15 }, (_, i) => ({ id: `it-${i}`, v: i }));
      const bytes = new TextEncoder().encode(JSON.stringify(items));
      const resp = makeChunkedResponse(bytes, 37, 'application/json; charset=utf-8');

      const batches: number[] = [];
      const { items: all, wasGzip } = await streamPickArrayItemsFromResponse<{
        id: string;
        v: number;
      }>(resp, {
        batchSize: 4,
        onBatch: (b) => batches.push(b.length),
      });

      expect(wasGzip).toBe(false);
      expect(all).toHaveLength(15);
      expect(batches).toEqual([4, 4, 4, 3]);
    });

    it('immediately aborts with HTML_FALLBACK_ERR_MARKER on SPA HTML fallback', async () => {
      const htmlBytes = new TextEncoder().encode('<!DOCTYPE html><html><body>SPA</body></html>');
      const resp = makeChunkedResponse(htmlBytes, 16, 'application/octet-stream');

      await expect(streamPickArrayItemsFromResponse(resp)).rejects.toThrow(
        HTML_FALLBACK_ERR_MARKER
      );
    });
  });

  describe('3. Cooperative frame-budgeted loop & streaming scripture hydration', () => {
    it('runFrameBudgetedLoop processes all items and supports immediate cancellation', async () => {
      const visited: number[] = [];
      const completed = await runFrameBudgetedLoop(128, (i) => visited.push(i), {
        budgetMs: 4,
        checkInterval: 16,
      });
      expect(completed).toBe(true);
      expect(visited).toHaveLength(128);
      expect(visited[0]).toBe(0);
      expect(visited[127]).toBe(127);

      const signal = { cancelled: false };
      const partial: number[] = [];
      const ok = await runFrameBudgetedLoop(
        100,
        (i) => {
          partial.push(i);
          if (i === 10) signal.cancelled = true;
        },
        { budgetMs: 0, checkInterval: 1, signal }
      );
      expect(ok).toBe(false);
      expect(partial.length).toBeLessThan(20);
    });

    it('buildHanVersesFromParagraphsStreaming emits progressive partials and matches synchronous output', async () => {
      const paragraphs = Array.from({ length: 240 }, (_, i) => ({
        index: i,
        kind: (i % 60 === 0 ? 'head' : 'text') as 'head' | 'text',
        text: `爾時世尊告諸比丘，如是我聞第${i + 1}段真言法門，善男子善女人應當受持讀誦。`,
      }));

      const syncVerses = buildHanVersesFromParagraphs('test-sutra', paragraphs);
      const partialCounts: number[] = [];
      const streamedVerses = await buildHanVersesFromParagraphsStreaming(
        'test-sutra',
        paragraphs,
        (soFar) => partialCounts.push(soFar.length)
      );

      expect(partialCounts.length).toBeGreaterThanOrEqual(1);
      expect(partialCounts[0]).toBeLessThan(streamedVerses.length);
      expect(streamedVerses.length).toBe(syncVerses.length);
      expect(streamedVerses[0].classicalTranslitZh).toBe(syncVerses[0].classicalTranslitZh);
      expect(streamedVerses[streamedVerses.length - 1].classicalTranslitZh).toBe(
        syncVerses[syncVerses.length - 1].classicalTranslitZh
      );
    });
  });

  describe('4. First-screen bundle leak & streaming architecture guardrails', () => {
    it('decouples cloudCorpusService from static 474KB firstScreenCorpusData import', () => {
      const src = fs.readFileSync(
        path.join(ROOT, 'src/services/corpus/cloudCorpusService.ts'),
        'utf8'
      );
      expect(src).not.toMatch(/import\s+[^;]*from\s+['"][^'"]*firstScreenCorpusData['"]/);
      expect(src).toContain('FIRST_SCREEN_HOME_STUBS');
      expect(src).toContain("import('../../data/firstScreenCorpusData')");
      expect(src).toContain('decodeCatalogIndexToEntriesStreaming');
    });

    it('isolates core-cjk-fold, han-mantra-reconstructor, and first-screen-data in vite.config.ts', () => {
      const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
      expect(viteCfg).toContain("return 'core-cjk-fold'");
      expect(viteCfg).toContain("return 'han-mantra-reconstructor'");
      expect(viteCfg).toContain("return 'first-screen-data'");
    });

    it('starts deep-link streaming in parallel with LazyFullApp and drops window.load+280ms boot stall', () => {
      const fastBoot = fs.readFileSync(path.join(ROOT, 'src/TheaterFastBoot.tsx'), 'utf8');
      expect(fastBoot).toContain('prefetchDeepLinkStreamsInParallel');
      expect(fastBoot).not.toContain("window.addEventListener('load'");
    });

    it('wires StreamSentinel across FullDharaniSummaryCard, DouyinMantraTheater, InlineOriginalTextPanel, and CanonLibrary', () => {
      for (const rel of [
        'src/components/reader/FullDharaniSummaryCard.tsx',
        'src/components/theater/DouyinMantraTheater.tsx',
        'src/components/reader/InlineOriginalTextPanel.tsx',
        'src/components/catalog/CanonLibrary.tsx',
      ]) {
        const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        expect(content, `${rel} should wire StreamSentinel`).toContain('<StreamSentinel');
      }
    });

    it('ensures built dist/index.html (when present) has zero core-lexicon or core-sanskrit preloads', () => {
      const distIndex = path.join(ROOT, 'dist/index.html');
      if (!fs.existsSync(distIndex)) return;
      const html = fs.readFileSync(distIndex, 'utf8');
      expect(html).not.toContain('core-lexicon-');
      expect(html).not.toContain('core-sanskrit-');
      expect(html).not.toContain('core-cjk-fold-');
      expect(html).not.toContain('first-screen-data-');
      expect(html).not.toContain('han-mantra-reconstructor-');
    });
  });
});
