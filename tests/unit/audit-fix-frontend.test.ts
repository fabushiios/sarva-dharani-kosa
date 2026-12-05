import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  filterDharanis,
  filterEntriesInDatabaseDirectory,
  getSearchSuggestions,
  normalizeLiteralSearchText,
  searchAllByDatabase,
  searchEntriesByTab,
} from '../../src/core/search/searchEngine';
import {
  analyzeCustomShareUrlFit,
  buildDharaniShareUrl,
  MAX_QR_SHARE_URL_BYTES,
} from '../../src/core/share/shareUrlCodec';
import {
  drawRoundedRectPath,
  encodeQrMatrix,
} from '../../src/core/share/qrCodeEncoder';
import { htmlToText } from '../../src/core/sources/htmlText';
import { decodeXmlEntities } from '../../src/services/sources/universalSourceService';
import {
  loadBookmarks,
  loadCustomDharanis,
  loadScriptConfig,
} from '../../src/services/storage/storageService';
import { FALLBACK_ENTRY_SHARD_DESCRIPTORS } from '../../src/services/corpus/cloudCorpusService';
import { buildDirectorySmartFacets } from '../../src/core/catalog/smartDirectoryFacets';
import { CONCORDANCE_CLUSTERS } from '../../src/core/concordanceEngine';
import { CustomDharaniCompiler } from '../../src/components/extensibility/CustomDharaniCompiler';
import { AudioPlayerBar } from '../../src/components/audio/AudioPlayerBar';
import { ErrorBoundary } from '../../src/components/common/ErrorBoundary';
import { DatabaseHubExplorer } from '../../src/components/DatabaseHubExplorer';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';

const ROOT_DIR = path.resolve(__dirname, '../..');

function makePlaybackState(overrides: Partial<PlaybackState & { error?: string | null }> = {}): PlaybackState & { error?: string | null } {
  return {
    isPlaying: false,
    currentVerseIndex: null,
    currentSyllableIndex: null,
    currentSyllableInfo: null,
    currentSyllableClassicalZh: '',
    currentSyllableModernZh: '',
    syllableProgress: 0,
    verseProgress: 0,
    rate: 1.0,
    loopVerse: false,
    autoScroll: true,
    mode: 'neural-vits-48k',
    voice: 'male',
    omDroneActive: false,
    backendOnline: true,
    spriteCount: 612,
    ...overrides,
  };
}

describe('Audit Wave 2A — Frontend, Search, Share/QR, Compiler, Mobile & Storage Regression Fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('1. Search Engine — Bracketed Han Queries & Punctuation-Only Empty-Plan Guard', () => {
    it('does NOT return 100% of corpus for bracketed Han queries like （心经）, 【大白伞盖】, (大悲)', () => {
      const pairs: Array<[string, string]> = [
        ['（心经）', '心经'],
        ['【大白伞盖】', '大白伞盖'],
        ['(大悲)', '大悲'],
      ];
      for (const [bracketed, bare] of pairs) {
        const grouped = searchAllByDatabase(FIRST_SCREEN_CORPUS, [], bracketed);
        const bareGrouped = searchAllByDatabase(FIRST_SCREEN_CORPUS, [], bare);
        expect(grouped.totalCount).toBeGreaterThan(0);
        expect(grouped.totalCount).toBeLessThan(FIRST_SCREEN_CORPUS.length);
        expect(grouped.totalCount).toBe(bareGrouped.totalCount);

        const dirFiltered = filterEntriesInDatabaseDirectory(FIRST_SCREEN_CORPUS, bracketed);
        expect(dirFiltered.length).toBeGreaterThan(0);
        expect(dirFiltered.length).toBeLessThan(FIRST_SCREEN_CORPUS.length);
      }
    });

    it('returns 0 hits for punctuation-only queries that normalize to empty string', () => {
      for (const q of ['（）', '【】', '()', '《》']) {
        expect(searchAllByDatabase(FIRST_SCREEN_CORPUS, [], q).totalCount).toBe(0);
        expect(searchEntriesByTab(FIRST_SCREEN_CORPUS, q, 'dharani-sanskrit')).toHaveLength(0);
        expect(filterEntriesInDatabaseDirectory(FIRST_SCREEN_CORPUS, q)).toHaveLength(0);
        expect(getSearchSuggestions(FIRST_SCREEN_CORPUS, q, 8)).toHaveLength(0);
        const filtered = filterDharanis(FIRST_SCREEN_CORPUS, {
          query: q,
          categoryId: 'all',
          onlyBookmarked: false,
          bookmarkedIds: new Set(),
          sourceFilter: 'all',
        });
        expect(filtered).toHaveLength(0);
      }
    });

    it('still strips inline Tang pronunciation notes like (引), [二], [二合], and [切身，下同] cleanly', () => {
      expect(normalizeLiteralSearchText('南無(引)薩嚩(二合)')).toBe('南无萨嚩');
      expect(normalizeLiteralSearchText('（心经）')).toBe('心经');
      expect(normalizeLiteralSearchText('[二]')).toBe('');
      expect(normalizeLiteralSearchText('(二合)')).toBe('');
      expect(
        normalizeLiteralSearchText('「那莫室赞[二合]那曩[引]誐野[一] 怛他[引]誐多[引]野 [二] 阿啰曷')
      ).toBe('那莫室赞那曩哦野怛他哦多野阿啰曷');
    });
  });

  describe('2. Share URL Byte Budget, Extended QR Capacity & Safe drawRoundedRectPath', () => {
    const makeCustomEntry = (titleZh: string, iast: string): DharaniEntry => ({
      id: 'local-draft-qr-test',
      categoryId: 'custom',
      titleZh,
      titleSanskritIast: iast,
      titleDevanagari: '',
      titleSiddham: '',
      taishoNo: 'LOCAL',
      sutraSourceZh: '自订编译',
      translatorZh: '本地用户',
      deityZh: '自订本尊',
      meritsAndSummaryZh: '',
      recitationTipsZh: '',
      provenance: {
        sourceType: 'custom-user',
        databaseName: '本地编译草稿',
        verificationStatus: 'user-draft',
      },
      verses: [
        {
          id: 'v1',
          index: 1,
          iast,
          classicalTranslitZh: '',
          modernPhoneticZh: '',
          meaningZh: '',
          meaningEn: '',
          words: [],
        },
      ],
    });

    it('budgets custom share URLs strictly by UTF-8 bytes (<= MAX_QR_SHARE_URL_BYTES) and never overflows QR encoder', () => {
      const longTitle = '药师琉璃光如来本愿功德灌顶真言自订精校版二十八字标题测';
      const mediumIast =
        'namo bhagavate bhaiṣajyaguru vaiḍūryaprabharājāya tathāgatāya arhate samyaksaṃbuddhāya tadyathā oṃ bhaiṣajye svāhā';
      const entry = makeCustomEntry(longTitle, mediumIast);

      const fit = analyzeCustomShareUrlFit({
        baseUrl: 'https://sarvakosa.com/',
        entry,
        listen: true,
        voice: 'female',
      });

      expect(fit.urlByteLength).toBeLessThanOrEqual(MAX_QR_SHARE_URL_BYTES);
      expect(() => encodeQrMatrix(fit.url)).not.toThrow();

      // Very long custom mantra drops inline ci/ct and flags isLocalDraftTooLongForQr cleanly
      const hugeEntry = makeCustomEntry(
        longTitle,
        `${mediumIast} ${mediumIast} ${mediumIast} ${mediumIast}`
      );
      const hugeFit = analyzeCustomShareUrlFit({
        baseUrl: 'https://sarvakosa.com/',
        entry: hugeEntry,
        listen: true,
      });
      expect(hugeFit.isLocalDraftTooLongForQr).toBe(true);
      expect(hugeFit.embeddedCustomIast).toBe(false);
      expect(hugeFit.url).not.toContain('ci=');
      expect(() => encodeQrMatrix(hugeFit.url)).not.toThrow();
    });

    it('never bisects surrogate pairs when truncating custom titles in share URLs', () => {
      const rareSurrogateTitle = `${'\u{1158C}'.repeat(35)}`;
      const entry = makeCustomEntry(rareSurrogateTitle, 'oṃ maṇi padme hūṃ');
      const url = buildDharaniShareUrl({ baseUrl: 'https://sarvakosa.com/', entry });
      const parsed = new URL(url);
      const ct = parsed.searchParams.get('ct') || '';
      // Verify zero lone UTF-16 surrogates
      expect(/[\uD800-\uDFFF]/.test(ct.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))).toBe(false);
    });

    it('supports extended ECC-L V14–V18 QR payloads (> 362 bytes) without throwing', () => {
      const payload520 = `https://sarvakosa.com/?dharani=test&q=${'a'.repeat(480)}`;
      const qr = encodeQrMatrix(payload520);
      expect(qr.version).toBeGreaterThanOrEqual(15);
      expect(qr.size).toBe(17 + qr.version * 4);
      expect(qr.modules).toHaveLength(qr.size);
    });

    it('drawRoundedRectPath falls back cleanly to arcTo when ctx.roundRect is missing (Safari < 15.4)', () => {
      const moveTo = vi.fn();
      const lineTo = vi.fn();
      const arcTo = vi.fn();
      const closePath = vi.fn();
      const legacyCtx = {
        moveTo,
        lineTo,
        arcTo,
        closePath,
      } as unknown as CanvasRenderingContext2D;

      drawRoundedRectPath(legacyCtx, 10, 20, 100, 50, 8);
      expect(moveTo).toHaveBeenCalledTimes(1);
      expect(arcTo).toHaveBeenCalledTimes(4);
      expect(closePath).toHaveBeenCalledTimes(1);
    });
  });

  describe('3. HTML/XML Entity Decoding Bounds & &amp; Ordering', () => {
    it('htmlToText safely ignores out-of-range numeric entities without throwing RangeError', () => {
      expect(() => htmlToText('<p>test &#99999999; &#x99999999; ok</p>')).not.toThrow();
      expect(htmlToText('<p>A&#65;B &#x1158C; &apos;hi&apos; &amp;#65;</p>')).toBe(
        "AAB \u{1158C} 'hi' &#65;"
      );
    });

    it('decodeXmlEntities guards out-of-range codepoints and avoids double-decoding &amp;#65;', () => {
      expect(() => decodeXmlEntities('bad &#99999999; &#x110000;')).not.toThrow();
      expect(decodeXmlEntities('&amp;#65;')).toBe('&#65;');
      expect(decodeXmlEntities('&#65; &#x42; &apos;')).toBe("A B '");
    });
  });

  describe('4. CustomDharaniCompiler 1-Based Verse Sync, Medicine Buddha Preset & Mobile Responsive Grid', () => {
    it('highlights verse 1 cleanly when playbackState.currentVerseIndex is 1 (1-based) and uses responsive CSS grid class', () => {
      const html = renderToStaticMarkup(
        React.createElement(CustomDharaniCompiler, {
          customEntries: [],
          onAddCustomEntry: () => {},
          onDeleteCustomEntry: () => {},
          onClearAllCustomEntries: () => {},
          playbackState: makePlaybackState({
            isPlaying: true,
            currentVerseIndex: 1,
            currentSyllableIndex: 0,
          }),
          onPlayVerses: () => {},
          onStopPlayback: () => {},
          onPlaySyllable: () => {},
        })
      );

      expect(html).toContain('id="compiler-verse-card-1"');
      expect(html).toContain('class="verse-card playing"');
      expect(html).toContain('停止本句');
      expect(html).toContain('class="compiler-workbench-grid"');
      expect(html).not.toContain('grid-template-columns:minmax(min(100%, 330px)');
    });

    it('fixes Medicine Buddha preset orthography (vaiḍūrya and 薜琉璃)', () => {
      const src = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/extensibility/CustomDharaniCompiler.tsx'),
        'utf8'
      );
      expect(src).toContain('vaiḍūryaprabharājāya');
      expect(src).toContain('薜琉璃');
      expect(src).not.toContain('vaidūryaprabharājāya');
      expect(src).not.toContain('薛琉璃');
    });
  });

  describe('5. AudioPlayerBar Mobile 390px Layout & Error Surfacing', () => {
    it('renders compact mobile short label and surfaces transient playbackState.error with role="alert"', () => {
      const html = renderToStaticMarkup(
        React.createElement(AudioPlayerBar, {
          entryId: 'test-entry',
          dharaniTitleZh: '大悲心陀罗尼',
          verses: FIRST_SCREEN_CORPUS[0].verses,
          playbackState: makePlaybackState({ error: '音频解码失败，请切换合成模式重试' }),
          onPlayAll: () => {},
          onStop: () => {},
          onToggleLoop: () => {},
          onToggleAutoScroll: () => {},
          onChangeRate: () => {},
          onChangeMode: () => {},
          onSharePoster: () => {},
        })
      );

      expect(html).toContain('audio-label-short');
      expect(html).toContain('audio-mobile-expand-btn');
      expect(html).toContain('role="alert"');
      expect(html).toContain('音频解码失败，请切换合成模式重试');

      const css = fs.readFileSync(path.join(ROOT_DIR, 'src/styles/components.css'), 'utf8');
      expect(css).toContain('.compiler-workbench-grid');
      expect(css).toContain('@media (max-width: 640px)');
      expect(css).toContain('flex-wrap: wrap;');
      expect(css).toContain('margin-left: auto;');
    });
  });

  describe('6. Storage Resilience, Cloud Fallback Manifest Sync, Facet Pruning & ErrorBoundary', () => {
    it('survives corrupted/malformed localStorage JSON without throwing', () => {
      const store = new Map<string, string>([
        ['sarva_dharani_bookmarks_v1', '{"not":"an array"}'],
        ['sarva_dharani_custom_entries_v1', '[123, null, {"id":""}, {"id":"bad-no-verses","titleZh":"x"}]'],
        ['sarva_dharani_script_config_v1', '{invalid json'],
      ]);
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      });

      expect(loadBookmarks().size).toBe(0);
      expect(loadCustomDharanis()).toEqual([]);
      expect(loadScriptConfig().showIast).toBe(true);
    });

    it('keeps FALLBACK_ENTRY_SHARD_DESCRIPTORS 100% synced with public/corpus/manifest.json', () => {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(ROOT_DIR, 'public/corpus/manifest.json'), 'utf8')
      ) as {
        entryShards: Array<{ id: string; file: string; gzFile: string; parts: string[] }>;
      };
      const expectedRemaining = manifest.entryShards.filter(
        (s) => s.file !== 'shard-gretil.json' && s.file !== 'shard-curated.json'
      );

      expect(FALLBACK_ENTRY_SHARD_DESCRIPTORS.map((s) => s.file)).toEqual(
        expectedRemaining.map((s) => s.file)
      );
      for (let i = 0; i < expectedRemaining.length; i++) {
        expect(FALLBACK_ENTRY_SHARD_DESCRIPTORS[i].parts ?? []).toEqual(
          expectedRemaining[i].parts ?? []
        );
      }
    });

    it('deletes pruned empty entries from tagsByEntryId in buildDirectorySmartFacets', () => {
      const facets = buildDirectorySmartFacets({
        entries: FIRST_SCREEN_CORPUS,
        activeDatabaseId: 'all',
      });
      const activeIds = new Set(facets.tags.map((t) => t.id));
      for (const [, tags] of facets.tagsByEntryId.entries()) {
        expect(tags.length).toBeGreaterThan(0);
        for (const t of tags) {
          expect(activeIds.has(t.id)).toBe(true);
        }
      }
    });

    it('renders ErrorBoundary children normally and DatabaseHubExplorer without 69 MB unifiedCorpusRegistry', () => {
      const hubSource = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/DatabaseHubExplorer.tsx'),
        'utf8'
      );
      expect(hubSource).not.toContain('unifiedCorpusRegistry');

      const html = renderToStaticMarkup(
        React.createElement(
          ErrorBoundary,
          { scopeLabel: '测试模块' },
          React.createElement(DatabaseHubExplorer, { allEntries: FIRST_SCREEN_CORPUS })
        )
      );
      expect(html).toContain('DB1 · Tier 1');
      expect(html).toContain('DB30 · Tier 5');
    });

    it('fixes concordance incipits, favicon.svg, OG tags, and index.html CSS deduplication', () => {
      const allIncipits = CONCORDANCE_CLUSTERS.flatMap((c) =>
        c.witnessSummary.map((w) => w.sampleMantraOrIncipit)
      ).join('\n');
      expect(allIncipits).not.toContain('나');
      expect(allIncipits).not.toContain('बुद्धvilokite');

      expect(fs.existsSync(path.join(ROOT_DIR, 'public/favicon.svg'))).toBe(true);
      const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
      expect(indexHtml).toContain('href="/favicon.svg"');
      expect(indexHtml).toContain('property="og:title"');
      expect(indexHtml).toContain('sarva_dharani_theme_v1');
      expect(indexHtml).not.toContain('href="/src/styles/base.css"');
      expect(indexHtml).not.toContain('12大梵典库');
    });

    it('splits DharaniReader navigationRequest state updates from post-render pendingScrollTarget scrolling', () => {
      const readerSrc = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/reader/DharaniReader.tsx'),
        'utf8'
      );
      expect(readerSrc).toContain('pendingScrollTarget');
      expect(readerSrc).toContain('allEntries={allEntries}');
      expect(readerSrc).toContain('meritProfile={meritProfile}');
    });
  });
});
