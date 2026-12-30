import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import {
  getSearchSuggestions,
  hasWarmCorpusSearchIndex,
  searchAllByDatabase,
  streamSearchAllByDatabase,
  type StreamingSearchProgress,
} from '../../src/core/search/searchEngine';
import {
  extractSearchResultSmartFacets,
  getCanonItemClickableSmartTags,
  getEntryClickableSmartTags,
  resolveSmartTagRecallForQuery,
  resolveSmartTagRecallForQueryAsync,
} from '../../src/core/theater/theaterSmartFacets';
import { TheaterSearchResultsView } from '../../src/components/theater/TheaterSearchResultsView';
import { CbetaSearchResultsView } from '../../src/components/search/CbetaSearchResultsView';

const ROOT = path.resolve(__dirname, '../..');

function buildSyntheticCorpus(baseCount = 260): {
  entries: DharaniEntry[];
  canonCatalog: CanonCatalogItem[];
} {
  const entries: DharaniEntry[] = FIRST_SCREEN_CORPUS.slice(0, 40).map((e) => ({ ...e }));

  // Add deterministic multi-database entries beyond INVERTED_INDEX_MIN_DOCS (200)
  for (let i = 0; i < baseCount; i++) {
    const isAvatamsaka = i % 37 === 0;
    const isPrajna = i % 11 === 0;
    const isDeepSand = i === 180;
    const isMantra = i % 29 === 0;
    entries.push({
      id: `stream-test-entry-${i}`,
      titleZh: isDeepSand
        ? '深沙大將軍陀羅尼經'
        : isAvatamsaka
          ? `大方廣佛華嚴經卷第${i + 1}陀羅尼`
          : isPrajna
            ? `般若波羅蜜多心要咒第${i + 1}`
            : `測試佛典真言第${i + 1}`,
      titleSanskritIast: isMantra
        ? `Om Mani Padme Hum Test ${i}`
        : isPrajna
          ? `Prajnaparamita Dharani ${i}`
          : `Test Dharani ${i}`,
      titleEnglish: isMantra ? `Six Syllable Mantra ${i}` : `Test Scripture ${i}`,
      categoryId: isPrajna ? 'wisdom' : 'protection',
      taishoNo: `T21n${String(1400 + i).padStart(4, '0')}`,
      translatorZh: i % 2 === 0 ? '唐 不空譯' : '唐 實叉難陀譯',
      sutraSourceZh: isAvatamsaka ? '大方廣佛華嚴經' : isPrajna ? '大般若波羅蜜多經' : '密教部',
      deityZh: isDeepSand ? '深沙大將' : isMantra ? '觀世音菩薩' : '毗盧遮那佛',
      bijaIast: 'oṃ',
      meritsAndSummaryZh: '',
      provenance: {
        sourceType: 'cbeta-taisho',
        databaseId: i % 3 === 0 ? 'db1_fangshan' : i % 3 === 1 ? 'gretil_canon' : 'db2_taisho_ancient',
        databaseBadgeZh: i % 3 === 0 ? 'DB1 房山石經' : i % 3 === 1 ? 'GRETIL 梵本' : 'DB2 大正古譯',
        cbetaId: `T21n${String(1400 + i).padStart(4, '0')}`,
        sourceUrl: '',
        editionCitation: '',
        verified: true,
      },
      verses: [
        {
          id: `v-${i}-1`,
          index: 1,
          iast: isMantra ? 'oṃ maṇi padme hūṃ' : 'namo ratnatrayāya',
          classicalTranslitZh: isPrajna ? '般若波羅蜜多神咒' : '南無三寶',
          modernPhoneticZh: isPrajna ? '波惹波罗蜜多' : '南无三宝',
          meaningZh: isAvatamsaka ? '華嚴法界無礙陀羅尼' : '歸命三寶',
        },
      ],
    });
  }

  const canonCatalog: CanonCatalogItem[] = [
    {
      id: 'T10n0279',
      collection: 'T',
      vol: 'T10',
      title: '大方廣佛華嚴經',
      byline: '唐 實叉難陀譯',
      juan: 80,
      chars: 600000,
      dharani: 5,
    },
    {
      id: 'T08n0251',
      collection: 'T',
      vol: 'T08',
      title: '般若波羅蜜多心經',
      byline: '唐 玄奘譯',
      juan: 1,
      chars: 260,
      dharani: 1,
    },
    {
      id: 'T19n0945',
      collection: 'T',
      vol: 'T19',
      title: '大佛頂如來密因修證了義諸菩薩萬行首楞嚴經',
      byline: '唐 般剌密諦譯',
      juan: 10,
      chars: 62000,
      dharani: 1,
    },
  ];
  for (let i = 0; i < 220; i++) {
    canonCatalog.push({
      id: `T14n${String(500 + i).padStart(4, '0')}`,
      collection: 'T',
      vol: 'T14',
      title: i % 25 === 0 ? `華嚴經隨疏演義鈔卷${i}` : `測試藏經第${i}經`,
      byline: '唐 澄觀述',
      juan: 1,
      chars: 3200,
      dharani: 0,
    });
  }

  return { entries, canonCatalog };
}

describe('Streaming Search Engine & Zero-Freeze Architecture', () => {
  it('streams progressive cold updates and matches sync searchAllByDatabase with 100% recall parity', async () => {
    const queries = ['华严经', '般若', 'om mani', '深沙大将咒', 'xyzzy99999'];

    for (const q of queries) {
      // Fresh array reference per query so the streaming call runs on the cold path
      const { entries, canonCatalog } = buildSyntheticCorpus(260);
      expect(hasWarmCorpusSearchIndex(entries)).toBe(false);

      const updates: Array<{ count: number; progress: StreamingSearchProgress }> = [];
      const streamed = await streamSearchAllByDatabase(entries, canonCatalog, q, {
        limitPerDb: 250,
        sliceBudgetMs: 1,
        emitIntervalMs: 0,
        onUpdate: (res, prog) => {
          updates.push({ count: res.allHits.length, progress: prog });
        },
      });

      expect(updates.length).toBeGreaterThanOrEqual(1);
      expect(updates[updates.length - 1].progress.isComplete).toBe(true);
      if (q === '华严经' || q === '般若') {
        expect(updates.length).toBeGreaterThanOrEqual(2);
        expect(updates[0].count).toBeGreaterThan(0);
      }

      const syncRes = searchAllByDatabase(entries, canonCatalog, q, 250);
      expect(streamed.totalCount).toBe(syncRes.totalCount);
      expect(streamed.allHits.map((h) => h.key).sort()).toEqual(
        syncRes.allHits.map((h) => h.key).sort()
      );
      expect(streamed.databaseCounts.map((d) => `${d.dbId}:${d.count}`)).toEqual(
        syncRes.databaseCounts.map((d) => `${d.dbId}:${d.count}`)
      );
    }
  });

  it('cancels promptly via AbortController without emitting updates after abort', async () => {
    const { entries, canonCatalog } = buildSyntheticCorpus(260);
    const ac = new AbortController();
    let emitAfterAbort = false;
    let totalEmits = 0;

    await streamSearchAllByDatabase(entries, canonCatalog, '般若', {
      limitPerDb: 250,
      sliceBudgetMs: 0.5,
      emitIntervalMs: 0,
      signal: ac.signal,
      onUpdate: () => {
        if (ac.signal.aborted) {
          emitAfterAbort = true;
        }
        totalEmits++;
        ac.abort();
      },
    });

    expect(totalEmits).toBeLessThanOrEqual(2);
    expect(emitAfterAbort).toBe(false);
  });

  it('reuses warm CorpusSearchIndex across array clones and <=256 partial entry hydrations losslessly', () => {
    const { entries, canonCatalog } = buildSyntheticCorpus(260);

    // Build warm index
    const warmBase = searchAllByDatabase(entries, canonCatalog, '华严经', 250);
    expect(warmBase.totalCount).toBeGreaterThan(0);
    expect(hasWarmCorpusSearchIndex(entries)).toBe(true);

    // Pure array clone should reuse warm index in O(N) pointer check (<1ms)
    const cloned = entries.slice();
    expect(hasWarmCorpusSearchIndex(cloned)).toBe(true);
    const cloneRes = searchAllByDatabase(cloned, canonCatalog, '华严经', 250);
    expect(cloneRes.totalCount).toBe(warmBase.totalCount);

    // Partial hydration of 5 entries (like ensureEntriesHydrated) must reuse index & find newly hydrated verse text!
    const patched = entries.slice();
    const targetIdx = 120;
    const orig = patched[targetIdx];
    patched[targetIdx] = {
      ...orig,
      verses: [
        ...orig.verses,
        {
          id: 'hydrated-unique-verse',
          index: 2,
          iast: 'sarva-kosa-delta-probe-mantra',
          classicalTranslitZh: '增补独有密咒探针句',
          modernPhoneticZh: '增补独有密咒探针句',
          meaningZh: '增量水合测试',
        },
      ],
    };

    expect(hasWarmCorpusSearchIndex(patched)).toBe(true);
    const deltaRes = searchAllByDatabase(patched, canonCatalog, '增补独有密咒探针句', 250);
    expect(deltaRes.allHits.some((h) => h.entry?.id === orig.id)).toBe(true);
  });

  it('supports non-blocking fastColdFallback autocomplete without building the full inverted index', () => {
    const { entries } = buildSyntheticCorpus(260);
    expect(hasWarmCorpusSearchIndex(entries)).toBe(false);

    const sugs = getSearchSuggestions(entries, '华严经', 8, 'all', {
      preferDharaniDatabase: true,
      fastColdFallback: true,
    });
    expect(sugs.length).toBeGreaterThan(0);
    expect(sugs.some((s) => s.titleZh.includes('華嚴') || s.titleZh.includes('华严'))).toBe(true);
    // Must NOT have synchronously built the heavy full inverted index!
    expect(hasWarmCorpusSearchIndex(entries)).toBe(false);
  });

  it('computes O(1) fast single-card smart tags and async smart-tag recall matching sync output', async () => {
    const { entries, canonCatalog } = buildSyntheticCorpus(220);

    const sampleEntry = entries.find((e) => e.titleZh.includes('華嚴')) || entries[0];
    const fastTags = getEntryClickableSmartTags({
      entry: sampleEntry,
      allEntries: entries,
      canonCatalog,
      maxTags: 2,
      fastIfCold: true,
    });
    expect(Array.isArray(fastTags)).toBe(true);

    const fastCanonTags = getCanonItemClickableSmartTags({
      item: canonCatalog[0],
      allEntries: entries,
      canonCatalog,
      maxTags: 2,
      fastIfCold: true,
    });
    expect(Array.isArray(fastCanonTags)).toBe(true);

    const syncHits = searchAllByDatabase(entries, canonCatalog, '华严经', 250).allHits;
    const fastChips = extractSearchResultSmartFacets({
      hits: syncHits,
      allEntries: entries,
      canonCatalog,
      maxChips: 8,
      fastIfCold: true,
    });
    expect(Array.isArray(fastChips)).toBe(true);

    const syncRecall = resolveSmartTagRecallForQuery({
      query: '华严经',
      allEntries: entries,
      canonCatalog,
    });
    const asyncRecall = await resolveSmartTagRecallForQueryAsync({
      query: '华严经',
      allEntries: entries,
      canonCatalog,
    });
    expect(asyncRecall.matchedTag?.id).toBe(syncRecall.matchedTag?.id);
    expect(asyncRecall.entries.map((e) => e.id).sort()).toEqual(
      syncRecall.entries.map((e) => e.id).sort()
    );
    expect(asyncRecall.canonItems.map((c) => c.id).sort()).toEqual(
      syncRecall.canonItems.map((c) => c.id).sort()
    );
  });

  it('keeps lightweight canonCatalogSearchService decoupled from heavy 466KB sanskritLexicon', () => {
    const serviceSrc = fs.readFileSync(
      path.join(ROOT, 'src/services/canon/canonCatalogSearchService.ts'),
      'utf8'
    );
    expect(serviceSrc).not.toMatch(/\bfrom\s+['"][^'"]*sanskritLexicon/);
    expect(serviceSrc).not.toMatch(/\bfrom\s+['"][^'"]*phoneticMapper/);
    expect(serviceSrc).not.toMatch(/\bfrom\s+['"][^'"]*cbetaLiveService/);
    expect(serviceSrc).not.toMatch(/\bfrom\s+['"][^'"]*cloudCorpusService/);

    const theaterSearchSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/TheaterSearchResultsView.tsx'),
      'utf8'
    );
    expect(theaterSearchSrc).not.toMatch(/\bfrom\s+['"][^'"]*canonLibraryService/);

    const classicSearchSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/search/CbetaSearchResultsView.tsx'),
      'utf8'
    );
    expect(classicSearchSrc).not.toMatch(/\bfrom\s+['"][^'"]*canonLibraryService/);

    const theaterSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    expect(theaterSrc).toContain('canonCatalogSearchService');
    expect(theaterSrc).not.toContain('正在检索全库 32 大权威佛典与大藏经…');
  });

  it('preserves synchronous SSR rendering for both TheaterSearchResultsView and CbetaSearchResultsView', () => {
    const { entries, canonCatalog } = buildSyntheticCorpus(80);

    const theaterHtml = renderToStaticMarkup(
      React.createElement(TheaterSearchResultsView, {
        query: '华严经',
        allEntries: entries,
        canonCatalog,
        bookmarkedIds: new Set<string>(),
        onToggleBookmark: () => {},
        onQueryChange: () => {},
        onOpenEntryFullscreen: () => {},
        onOpenCanonScripture: () => {},
        onExitSearch: () => {},
      })
    );
    expect(theaterHtml).toContain('th-search-stream-bar');
    expect(theaterHtml).toContain('華嚴');

    const classicHtml = renderToStaticMarkup(
      React.createElement(CbetaSearchResultsView, {
        query: '华严经',
        allEntries: entries,
        canonCatalog,
        onQueryChange: () => {},
        onCloseSearchView: () => {},
        onOpenEntry: () => {},
        onOpenCanonItem: () => {},
        onAskAi: () => {},
      })
    );
    expect(classicHtml).toContain('cbeta-search-page');
    expect(classicHtml).toContain('華嚴');
  });
});
