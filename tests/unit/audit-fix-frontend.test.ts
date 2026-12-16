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
      expect(css).toContain('.audio-onnx-ready-dot');
      expect(css).toContain('.audio-select.is-onnx-ready');
    });

    it('renders green loaded badge on the neural model selector list only when onnxStatus is ready', () => {
      const loadingHtml = renderToStaticMarkup(
        React.createElement(AudioPlayerBar, {
          entryId: 'test-entry',
          dharaniTitleZh: '大悲心陀罗尼',
          verses: FIRST_SCREEN_CORPUS[0].verses,
          playbackState: makePlaybackState({ onnxStatus: 'loading' }),
          onPlayAll: () => {},
          onStop: () => {},
          onToggleLoop: () => {},
          onToggleAutoScroll: () => {},
          onChangeRate: () => {},
          onChangeMode: () => {},
          onSharePoster: () => {},
        })
      );
      expect(loadingHtml).not.toContain('audio-onnx-ready-dot');
      expect(loadingHtml).not.toContain('is-onnx-ready');
      expect(loadingHtml).not.toContain('🟢 48kHz 神经VITS (sa.onnx)');

      const readyHtml = renderToStaticMarkup(
        React.createElement(AudioPlayerBar, {
          entryId: 'test-entry',
          dharaniTitleZh: '大悲心陀罗尼',
          verses: FIRST_SCREEN_CORPUS[0].verses,
          playbackState: makePlaybackState({ onnxStatus: 'ready' }),
          onPlayAll: () => {},
          onStop: () => {},
          onToggleLoop: () => {},
          onToggleAutoScroll: () => {},
          onChangeRate: () => {},
          onChangeMode: () => {},
          onSharePoster: () => {},
        })
      );
      expect(readyHtml).toContain('audio-onnx-ready-dot');
      expect(readyHtml).toContain('is-onnx-ready');
      expect(readyHtml).toContain('🟢 48kHz 神经VITS (sa.onnx)');
      expect(readyHtml).toContain('🟢 48kHz 神经共振 · 殿堂共鸣 (136.1Hz)');
      expect(readyHtml).toContain('🟢 48kHz 神经共振 · 定调梵呗 (136.1Hz)');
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

  describe('7. Phase 2A Frontend Audit Fixes — CSS Tokens, Dark Contrast, Share/ZIP/Filename Security, Scholarly Copy & Component Invariants', () => {
    it('eliminates all undefined CSS vars (--bg-card, --border-color, --bg-hover, --font-sans, --accent-cinnabar) and adds @media print & non-CJK Noto Sans rules', () => {
      const cssFiles = [
        'src/styles/tokens.css',
        'src/styles/base.css',
        'src/styles/components.css',
        'src/styles/originalReader.css',
        'src/styles/shareModal.css',
      ];
      const combinedCss = cssFiles
        .map((rel) => fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8'))
        .join('\n');

      expect(combinedCss).not.toContain('var(--bg-card');
      expect(combinedCss).not.toContain('var(--border-color');
      expect(combinedCss).not.toContain('var(--bg-hover');
      expect(combinedCss).not.toContain('var(--font-sans');
      expect(combinedCss).toContain('@media print');
      expect(combinedCss).toContain('--accent-violet:');
      expect(combinedCss).toContain("[data-theme='dark'] .cbeta-search-tab.active");
      expect(combinedCss).toContain(
        ".scripture-translated-body[data-scripture-lang]:not([data-scripture-lang='original'])"
      );

      const legacyAudioSrc = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/AudioPlayerBar.tsx'),
        'utf8'
      );
      expect(legacyAudioSrc).not.toContain('--accent-cinnabar');

      const hubSrc = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/DatabaseHubExplorer.tsx'),
        'utf8'
      );
      expect(hubSrc).toContain('var(--accent-violet)');
      expect(hubSrc).not.toContain("'#7c3aed'");
    });

    it('blocks javascript: protocol injection, preserves internal danda verses via newline delimiter, and marks derived share fields accurately in shareUrlCodec', async () => {
      const {
        parseShareDeepLinkFromSearch,
        synthesizeEntryFromCustomDeepLink,
        OFFICIAL_SITE_BASE_URL,
      } = await import('../../src/core/share/shareUrlCodec');

      const multiVerseEntry: DharaniEntry = {
        id: 'local-draft-multi',
        categoryId: 'custom',
        titleZh: '双句测试咒',
        titleSanskritIast: 'tadyathā | oṃ gate gate ||',
        taishoNo: 'LOCAL',
        sutraSourceZh: '自订',
        translatorZh: '本地',
        deityZh: '自订本尊',
        meritsAndSummaryZh: '',
        recitationTipsZh: '',
        provenance: {
          sourceType: 'LOCAL-USER-DRAFT',
          editionCitation: 'Local',
          manuscriptNotesZh: '',
        },
        verses: [
          {
            id: 'v1',
            index: 1,
            iast: 'tadyathā | oṃ gate gate ||',
            classicalTranslitZh: '',
            modernPhoneticZh: '',
            meaningZh: '',
            meaningEn: '',
            words: [],
          },
          {
            id: 'v2',
            index: 2,
            iast: 'pāragate svāhā ||',
            classicalTranslitZh: '',
            modernPhoneticZh: '',
            meaningZh: '',
            meaningEn: '',
            words: [],
          },
        ],
      };

      // Rejects javascript: base URLs and falls back to safe https base
      const blocked = analyzeCustomShareUrlFit({
        baseUrl: 'javascript:alert(1)',
        entry: multiVerseEntry,
      });
      expect(blocked.url.startsWith(OFFICIAL_SITE_BASE_URL)).toBe(true);
      expect(blocked.url.toLowerCase()).not.toContain('javascript:');

      // Round-trips 2 verses with internal `|` without splitting into 3 verses
      const fit = analyzeCustomShareUrlFit({
        baseUrl: 'https://sarvakosa.com/',
        entry: multiVerseEntry,
      });
      const parsed = parseShareDeepLinkFromSearch(new URL(fit.url).search);
      expect(parsed).not.toBeNull();
      const synth = synthesizeEntryFromCustomDeepLink(parsed!);
      expect(synth?.verses).toHaveLength(2);
      expect(synth?.verses[0].iast).toBe('tadyathā | oṃ gate gate ||');
      expect(synth?.verses[1].iast).toBe('pāragate svāhā ||');
      expect(synth?.verses[0].siddhamOriginal).toBeUndefined();
      expect(synth?.verses[0].fieldSources?.siddham).toBe('derived-reference');
      expect(synth?.verses[0].fieldSources?.devanagari).toBe('derived-reference');

      // Backwards-compatible decoding for legacy pipe-delimited links
      const legacyParsed = parseShareDeepLinkFromSearch(
        '?dharani=legacy-1&ci=o%E1%B9%83+ma%E1%B9%87i+%7C+padme+h%C5%AB%E1%B9%83'
      );
      const legacySynth = synthesizeEntryFromCustomDeepLink(legacyParsed!);
      expect(legacySynth?.verses).toHaveLength(2);
      expect(legacySynth?.verses[0].iast).toBe('oṃ maṇi');
      expect(legacySynth?.verses[1].iast).toBe('padme hūṃ');
    });

    it('sanitizes path traversal & deduplicates entries in zipArchive, and strips BiDi spoofing & guards Windows reserved names in filenameSanitizer', async () => {
      const { buildStoreZip } = await import('../../src/core/share/zipArchive');
      const { sanitizePosterFileBaseName } = await import('../../src/core/share/filenameSanitizer');

      const zipBytes = buildStoreZip([
        { name: '../evil/../../poster.png', data: new Uint8Array([1, 2, 3]) },
        { name: 'evil/poster.png', data: new Uint8Array([4, 5, 6]) },
        { name: '/../../', data: new Uint8Array([7]) },
      ]);
      const decoded = new TextDecoder().decode(zipBytes);
      expect(decoded).not.toContain('../');
      expect(decoded).toContain('evil/poster.png');
      expect(decoded).toContain('evil/poster_2.png');
      expect(decoded).toContain('file.bin');

      expect(sanitizePosterFileBaseName('test\u202Egpj.exe')).toBe('testgpj.exe');
      expect(sanitizePosterFileBaseName('CON')).toBe('CON_');
      expect(sanitizePosterFileBaseName('nul.txt')).toBe('nul.txt_');
    });

    it('derives dynamic institution link labels in AuthoritativeSourceModal instead of hardcoding CBETA/GRETIL', async () => {
      const { formatProvenanceExternalLinkLabel } = await import(
        '../../src/components/reader/AuthoritativeSourceModal'
      );

      expect(
        formatProvenanceExternalLinkLabel('https://cudl.lib.cam.ac.uk/view/MS-ADD-01326/1', 'online')
      ).toContain('CUDL');
      expect(
        formatProvenanceExternalLinkLabel('https://cudl.lib.cam.ac.uk/view/MS-ADD-01326/1', 'online')
      ).not.toContain('CBETA');
      expect(
        formatProvenanceExternalLinkLabel('https://suttacentral.net/dn32', 'raw')
      ).toContain('SuttaCentral');
      expect(
        formatProvenanceExternalLinkLabel('https://suttacentral.net/dn32', 'raw')
      ).not.toContain('GRETIL');
      expect(
        formatProvenanceExternalLinkLabel('https://cbetaonline.dila.edu.tw/zh/T20n1060', 'online', {
          cbetaId: 'T20n1060',
        })
      ).toContain('CBETA Online');
    });

    it('matches exact Taisho IDs in CanonLibrary entriesFromText without prefix collision (T19n0974 vs T19n0974A)', async () => {
      const { entriesFromText } = await import('../../src/components/catalog/CanonLibrary');
      const mk = (id: string, cbetaId: string, taishoNo: string): DharaniEntry => ({
        ...FIRST_SCREEN_CORPUS[0],
        id,
        taishoNo,
        provenance: { ...FIRST_SCREEN_CORPUS[0].provenance, cbetaId },
      });
      const pool = [
        mk('e-974', 'T19n0974', 'T19n0974'),
        mk('e-974a', 'T19n0974A', 'T19n0974A'),
        mk('e-974b', 'T19n0974B', 'T19n0974B'),
      ];
      expect(entriesFromText(pool, 'T19n0974').map((e) => e.id)).toEqual(['e-974']);
      expect(entriesFromText(pool, 'T19n0974A').map((e) => e.id)).toEqual(['e-974a']);
    });

    it('renders CustomDharaniCompiler spotlight modernZh via PhoneticText without raw subscript parentheses and fixes White Tara label', () => {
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
            currentSyllableModernZh: '阿₍赫₎',
            currentSyllableInfo: {
              index: 0,
              iast: 'āḥ',
              siddham: '𑖁𑖾',
              devanagari: 'आः',
              ipa: 'ɑːh',
              weight: 'guru',
              modernZh: '阿₍赫₎',
            } as unknown as PlaybackState['currentSyllableInfo'],
          }),
          onPlayVerses: () => {},
          onStopPlayback: () => {},
          onPlaySyllable: () => {},
        })
      );

      expect(html).toContain('<sub class="phon-sub">赫</sub>');
      expect(html).not.toContain('阿₍赫₎');
      expect(html).toContain('白度母增寿福慧心咒');
      expect(html).not.toContain('⌣');
    });

    it('enforces scholarly copy, provenance, modal cancel, lightbox dedup, and StrictMode purity invariants across components', () => {
      const phonAcademy = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/guide/SanskritPhoneticsAcademy.tsx'),
        'utf8'
      );
      expect(phonAcademy).toContain('T18n0880');
      expect(phonAcademy).not.toContain('大孔雀明王经·学念梵音法');
      expect(phonAcademy).not.toContain('声学共振峰发音');

      const bijaAcademy = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/SiddhamBijaAcademy.tsx'),
        'utf8'
      );
      expect(bijaAcademy).toContain('傳統密教字書釋義');
      expect(bijaAcademy).not.toContain('空海《T84n2701》釋義');
      expect(bijaAcademy).not.toContain('siddhamTreatises.slice(0, 6)');

      const fangshanStudio = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/FangshanTaishoInterlinearStudio.tsx'),
        'utf8'
      );
      expect(fangshanStudio).not.toContain("|| '𑖀'");
      const cbetaView = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/reader/CbetaSiddhamInterlinearView.tsx'),
        'utf8'
      );
      expect(cbetaView).not.toContain("|| '𑖀'");

      const shareModal = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/share/DharaniShareModal.tsx'),
        'utf8'
      );
      expect(shareModal).toContain('isMountedRef');
      expect(shareModal).not.toContain('if (!batchCancelledRef.current) {\n        setBatchProgress(null);');

      const inlinePanel = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/reader/InlineOriginalTextPanel.tsx'),
        'utf8'
      );
      expect(inlinePanel.match(/window\.addEventListener\('keydown'/g)).toHaveLength(1);
      expect(inlinePanel).toContain('setLightboxFailedUrls({})');

      const appSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8');
      expect(appSrc).toContain('canonCatalogSettled');
      expect(appSrc).toContain('wikiLinkHistoryRef');
      expect(appSrc).not.toContain('const [canonTextId');
      expect(appSrc).toContain('meta[name="theme-color"]');

      const taishoSrc = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/catalog/TaishoCanonExplorer.tsx'),
        'utf8'
      );
      expect(taishoSrc).toContain('e.verses.length > 0');
      expect(taishoSrc).toContain("e.provenance.databaseId !== 'db23_sat_iconography_hbg'");

      const sidebarSrc = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/layout/SidebarFilter.tsx'),
        'utf8'
      );
      expect(sidebarSrc).toContain('canChantDharaniEntry(resolvedCurrentEntry)');

      const qaSrc = fs.readFileSync(
        path.join(ROOT_DIR, 'src/components/ai/BuddhistAiQaStudio.tsx'),
        'utf8'
      );
      expect(qaSrc).not.toContain('十二大库对勘');
      expect(qaSrc).not.toContain('27部类');
      expect(qaSrc).toContain('healthReqIdRef');
    });
  });
});
