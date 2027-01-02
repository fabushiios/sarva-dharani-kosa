import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import {
  hasWarmCorpusSearchIndex,
  searchAllByDatabase,
  streamSearchAllByDatabase,
} from '../../src/core/search/searchEngine';
import { resolveInitialBootTarget } from '../../src/TheaterFastBoot';

const ROOT = path.resolve(__dirname, '../..');

function makeEntry(overrides: Partial<DharaniEntry> & { id: string; titleZh: string }): DharaniEntry {
  return {
    titleSanskritIast: 'Namah Sarva Tathagatebhyah',
    titleEnglish: 'Synthetic Test Entry',
    categoryId: 'global-12db-canon',
    taishoNo: 'T21n1900',
    translatorZh: '唐 玄奘譯',
    sutraSourceZh: '合成測試經部',
    deityZh: '毘盧遮那佛',
    bijaIast: 'oṃ',
    meritsAndSummaryZh: '',
    recitationTipsZh: '',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db1_fangshan',
      databaseBadgeZh: 'DB1 · 房山石經',
      editionCitation: '',
      manuscriptNotesZh: '',
    },
    verses: [
      {
        id: `${overrides.id}-v1`,
        index: 1,
        iast: 'namo ratnatrayāya',
        classicalTranslitZh: '南無三寶',
        modernPhoneticZh: '南无三宝',
        meaningZh: '歸命三寶',
      },
    ],
    ...overrides,
  };
}

/**
 * Generates >= 220 unique entries (strictly > INVERTED_INDEX_MIN_DOCS = 200)
 * so both Cold Path and Warm InvertedGramIndex Path are exercised.
 */
function buildParityCorpus(baseCount = 280): {
  entries: DharaniEntry[];
  canonCatalog: CanonCatalogItem[];
} {
  const entries: DharaniEntry[] = [];
  for (let i = 0; i < baseCount; i++) {
    entries.push(
      makeEntry({
        id: `parity-bg-${i}`,
        titleZh: `測試背景陀羅尼第${i + 1}`,
        taishoNo: `T21n${String(2000 + i).padStart(4, '0')}`,
        provenance: {
          sourceType: 'GLOBAL-12DB',
          databaseId: i % 3 === 0 ? 'db1_fangshan' : i % 3 === 1 ? 'db3_dsbc_gretil' : 'db4_84000',
          databaseBadgeZh: i % 3 === 0 ? 'DB1 · 房山石經' : i % 3 === 1 ? 'DB3 · 尼泊爾 DSBC' : 'DB4 · 84000 藏文',
          editionCitation: '',
          manuscriptNotesZh: '',
        },
      })
    );
  }

  // CJK prefix relaxation fixture for "不空供养" -> relaxed stem "不空":
  // 1) Title match
  entries[5] = makeEntry({
    id: 'parity-bukong-title',
    titleZh: '不空羂索神變真言經',
    taishoNo: 'T20n1092',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db1_fangshan',
      databaseBadgeZh: 'DB1 · 房山石經',
      editionCitation: '',
      manuscriptNotesZh: '',
    },
  });
  // 2) Metadata-only match (translatorZh contains 不空, NOT titleZh)
  entries[15] = makeEntry({
    id: 'parity-bukong-meta',
    titleZh: '金剛頂蓮華部心念誦儀軌',
    translatorZh: '唐 不空譯',
    taishoNo: 'T18n0873',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db3_dsbc_gretil',
      databaseBadgeZh: 'DB3 · 尼泊爾 DSBC',
      editionCitation: '',
      manuscriptNotesZh: '',
    },
  });
  // 3) Verse-only match (meaningZh contains 不空, NOT title/meta)
  entries[25] = makeEntry({
    id: 'parity-bukong-verse',
    titleZh: '廣大寶樓閣秘密陀羅尼',
    taishoNo: 'T19n1006',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db4_84000',
      databaseBadgeZh: 'DB4 · 84000 藏文',
      editionCitation: '',
      manuscriptNotesZh: '',
    },
    verses: [
      {
        id: 'parity-bukong-verse-v1',
        index: 1,
        iast: 'om amogha puja',
        classicalTranslitZh: '唵 阿謨伽',
        modernPhoneticZh: '嗡 阿摩伽',
        meaningZh: '禮敬不空成就如來',
      },
    ],
  });

  // Genre-suffix stripping fixture for "深沙大将咒" -> relaxed stem "深沙大将":
  entries[35] = makeEntry({
    id: 'parity-shensha-title',
    titleZh: '深沙大將護持真言',
    taishoNo: 'T21n1280',
  });
  entries[45] = makeEntry({
    id: 'parity-shensha-meta',
    titleZh: '護國神將密咒',
    deityZh: '深沙大將',
    taishoNo: 'T21n1281',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db3_dsbc_gretil',
      databaseBadgeZh: 'DB3 · 尼泊爾 DSBC',
      editionCitation: '',
      manuscriptNotesZh: '',
    },
  });
  entries[55] = makeEntry({
    id: 'parity-shensha-verse',
    titleZh: '西行護法儀軌',
    taishoNo: 'T21n1282',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db4_84000',
      databaseBadgeZh: 'DB4 · 84000 藏文',
      editionCitation: '',
      manuscriptNotesZh: '',
    },
    verses: [
      {
        id: 'parity-shensha-verse-v1',
        index: 1,
        iast: 'namo jinsadaisho',
        classicalTranslitZh: '歸命深沙大將',
        modernPhoneticZh: '归命深沙大将',
        meaningZh: '祈請護法',
      },
    ],
  });

  // Pass A hydrated-verse score & matchedVerseIndex fixture ("妙音法螺" in BOTH title and verse[1]):
  entries[65] = makeEntry({
    id: 'parity-pass-a-verse',
    titleZh: '妙音法螺讚頌陀羅尼',
    taishoNo: 'T21n1301',
    verses: [
      {
        id: 'parity-pass-a-v0',
        index: 1,
        iast: 'namo buddhaya',
        classicalTranslitZh: '南無佛陀',
        modernPhoneticZh: '南无佛陀',
        meaningZh: '禮敬佛陀',
      },
      {
        id: 'parity-pass-a-v1',
        index: 2,
        iast: 'divya sankha',
        classicalTranslitZh: '妙音法螺響十方',
        modernPhoneticZh: '妙音法螺响十方',
        meaningZh: '宣說妙音法螺',
      },
    ],
  });

  // Note-only hit fixture ("赤松供品" exists ONLY in manuscriptNotesZh; "赤松" exists in title/verse):
  entries[75] = makeEntry({
    id: 'parity-note-only',
    titleZh: '無關寫卷甲',
    taishoNo: 'T21n1310',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db1_fangshan',
      databaseBadgeZh: 'DB1 · 房山石經',
      editionCitation: '',
      manuscriptNotesZh: '卷尾附記赤松供品一則',
    },
  });
  entries[85] = makeEntry({
    id: 'parity-chisong-title',
    titleZh: '赤松護摩儀軌',
    taishoNo: 'T21n1311',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db3_dsbc_gretil',
      databaseBadgeZh: 'DB3 · 尼泊爾 DSBC',
      editionCitation: '',
      manuscriptNotesZh: '',
    },
  });

  const canonCatalog: CanonCatalogItem[] = [
    {
      id: 'T19n1002',
      collection: 'T',
      vol: 'T19',
      title: '不空羂索毘盧遮那佛大灌頂光真言',
      byline: '唐 不空譯',
      chars: 863,
      dharani: 1,
    },
    {
      id: 'T21n1283',
      collection: 'T',
      vol: 'T21',
      title: '深沙大將儀軌',
      byline: '唐 譯',
      chars: 1200,
      dharani: 1,
    },
  ];

  return { entries, canonCatalog };
}

async function runColdThenSyncThenWarm(
  entries: DharaniEntry[],
  canonCatalog: CanonCatalogItem[],
  query: string
) {
  expect(hasWarmCorpusSearchIndex(entries)).toBe(false);

  const cold = await streamSearchAllByDatabase(entries, canonCatalog, query, {
    limitPerDb: 250,
    sliceBudgetMs: 1,
    emitIntervalMs: 0,
    onUpdate: () => {},
  });
  const sync = searchAllByDatabase(entries, canonCatalog, query, 250);
  expect(hasWarmCorpusSearchIndex(entries)).toBe(true);
  const warm = await streamSearchAllByDatabase(entries, canonCatalog, query, {
    limitPerDb: 250,
    sliceBudgetMs: 1,
    emitIntervalMs: 0,
    onUpdate: () => {},
  });

  return { cold, sync, warm };
}

describe('Cold/Warm/Sync search parity & refresh mode persistence', () => {
  it('matches Cold, Warm, and Sync results identically for CJK prefix relaxation (不空供养 -> 不空)', async () => {
    const { entries, canonCatalog } = buildParityCorpus(280);
    const { cold, sync, warm } = await runColdThenSyncThenWarm(entries, canonCatalog, '不空供养');

    expect(cold.expandedTerms).toEqual(['不空']);
    expect(sync.expandedTerms).toEqual(['不空']);
    expect(warm.expandedTerms).toEqual(['不空']);

    const expectedKeys = [
      'canon-T19n1002',
      'entry-parity-bukong-meta',
      'entry-parity-bukong-title',
      'entry-parity-bukong-verse',
    ];
    expect(cold.allHits.map((h) => h.key).sort()).toEqual(expectedKeys);
    expect(sync.allHits.map((h) => h.key).sort()).toEqual(expectedKeys);
    expect(warm.allHits.map((h) => h.key).sort()).toEqual(expectedKeys);

    expect(cold.totalCount).toBe(sync.totalCount);
    expect(warm.totalCount).toBe(sync.totalCount);
    expect(cold.databaseCounts).toEqual(sync.databaseCounts);
    expect(warm.databaseCounts).toEqual(sync.databaseCounts);
  });

  it('matches Cold, Warm, and Sync results identically for genre-suffix stripping (深沙大将咒 -> 深沙大将)', async () => {
    const { entries, canonCatalog } = buildParityCorpus(281);
    const { cold, sync, warm } = await runColdThenSyncThenWarm(entries, canonCatalog, '深沙大将咒');

    const expectedKeys = [
      'canon-T21n1283',
      'entry-parity-shensha-meta',
      'entry-parity-shensha-title',
      'entry-parity-shensha-verse',
    ];
    expect(cold.allHits.map((h) => h.key).sort()).toEqual(expectedKeys);
    expect(sync.allHits.map((h) => h.key).sort()).toEqual(expectedKeys);
    expect(warm.allHits.map((h) => h.key).sort()).toEqual(expectedKeys);
    expect(cold.databaseCounts).toEqual(sync.databaseCounts);
    expect(warm.databaseCounts).toEqual(sync.databaseCounts);
  });

  it('preserves Pass A hydrated-verse score, matchedVerseIndex, and snippets on Cold Path', async () => {
    const { entries, canonCatalog } = buildParityCorpus(282);
    const { cold, sync, warm } = await runColdThenSyncThenWarm(entries, canonCatalog, '妙音法螺');

    const coldHit = cold.allHits.find((h) => h.key === 'entry-parity-pass-a-verse');
    const syncHit = sync.allHits.find((h) => h.key === 'entry-parity-pass-a-verse');
    const warmHit = warm.allHits.find((h) => h.key === 'entry-parity-pass-a-verse');

    expect(coldHit).toBeDefined();
    expect(syncHit).toBeDefined();
    expect(warmHit).toBeDefined();
    expect(coldHit!.score).toBe(syncHit!.score);
    expect(warmHit!.score).toBe(syncHit!.score);
    expect(coldHit!.matchedVerseIndex).toBe(1);
    expect(syncHit!.matchedVerseIndex).toBe(1);
    expect(warmHit!.matchedVerseIndex).toBe(1);
    expect(coldHit!.snippets).toEqual(syncHit!.snippets);
  });

  it('does not let a cached note-only hit suppress CJK prefix relaxation on Cold Path', async () => {
    const { entries, canonCatalog } = buildParityCorpus(283);
    // Pre-warm ENTRY_INDEX_CACHE for the note-only entry (simulating earlier browsing/hydration)
    searchAllByDatabase([entries[75]], [], '赤松供品', 20);
    expect(hasWarmCorpusSearchIndex(entries)).toBe(false);

    const { cold, sync, warm } = await runColdThenSyncThenWarm(entries, canonCatalog, '赤松供品');

    expect(cold.expandedTerms).toEqual(['赤松']);
    expect(sync.expandedTerms).toEqual(['赤松']);
    expect(warm.expandedTerms).toEqual(['赤松']);
    expect(cold.allHits.map((h) => h.key).sort()).toEqual(
      sync.allHits.map((h) => h.key).sort()
    );
    expect(warm.allHits.map((h) => h.key).sort()).toEqual(
      sync.allHits.map((h) => h.key).sort()
    );
    expect(cold.allHits.some((h) => h.key === 'entry-parity-chisong-title')).toBe(true);
    expect(cold.allHits.some((h) => h.key === 'entry-parity-note-only')).toBe(true);
  });

  it('finds relaxed CJK prefix and suffix-stripped stems inside delta-reused extraDirtyDocIds', () => {
    const { entries, canonCatalog } = buildParityCorpus(284);
    // Warm index BEFORE hydrating the target entries
    searchAllByDatabase(entries, canonCatalog, '測試', 20);
    expect(hasWarmCorpusSearchIndex(entries)).toBe(true);

    const patched = entries.slice();
    patched[120] = makeEntry({
      id: 'parity-delta-prefix',
      titleZh: '虛空藏獨有密咒',
      taishoNo: 'T21n1420',
      verses: [
        {
          id: 'delta-v1',
          index: 1,
          iast: 'om akasa',
          classicalTranslitZh: '青蓮華光出現',
          modernPhoneticZh: '青莲华光出现',
          meaningZh: '水合測試青蓮華光',
        },
      ],
    });
    patched[121] = makeEntry({
      id: 'parity-delta-suffix',
      titleZh: '翠玉天女密軌',
      taishoNo: 'T21n1421',
    });

    expect(hasWarmCorpusSearchIndex(patched)).toBe(true);

    const prefixRes = searchAllByDatabase(patched, canonCatalog, '青蓮華光供品', 50);
    expect(prefixRes.allHits.some((h) => h.key === 'entry-parity-delta-prefix')).toBe(true);

    const suffixRes = searchAllByDatabase(patched, canonCatalog, '翠玉天女咒', 50);
    expect(suffixRes.allHits.some((h) => h.key === 'entry-parity-delta-suffix')).toBe(true);
  });

  it('keeps ?search= in theater mode when storedMode is theater and preserves ?search= across ?mode=theater', () => {
    expect(
      resolveInitialBootTarget({
        pathname: '/',
        search: '?search=不空供养',
        hasSsrBootstrap: false,
        storedMode: 'theater',
      })
    ).toEqual({ target: 'theater-search', searchQuery: '不空供养' });

    expect(
      resolveInitialBootTarget({
        pathname: '/',
        search: '?search=不空供养',
        hasSsrBootstrap: false,
        storedMode: 'scriptorium',
      })
    ).toEqual({ target: 'full-app' });

    expect(
      resolveInitialBootTarget({
        pathname: '/',
        search: '?mode=theater&search=不空供养',
        hasSsrBootstrap: false,
        storedMode: 'scriptorium',
      })
    ).toEqual({
      target: 'theater-search',
      searchQuery: '不空供养',
      replaceUrl: `/?search=${encodeURIComponent('不空供养')}`,
    });

    expect(
      resolveInitialBootTarget({
        pathname: '/',
        search: '?mode=scriptorium&search=不空供养',
        hasSsrBootstrap: false,
        storedMode: 'theater',
      })
    ).toEqual({ target: 'full-app' });

    for (const cfg of [
      { pathname: '/', search: '?dharani=foo', hasSsrBootstrap: false, storedMode: 'theater' as const },
      { pathname: '/dharani/foo', search: '', hasSsrBootstrap: false, storedMode: 'theater' as const },
      { pathname: '/sutra/T19n1002', search: '', hasSsrBootstrap: false, storedMode: 'theater' as const },
      { pathname: '/', search: '?tab=databases', hasSsrBootstrap: false, storedMode: 'theater' as const },
      { pathname: '/', search: '?ai=hello', hasSsrBootstrap: false, storedMode: 'theater' as const },
      { pathname: '/', search: '?search=不空供养', hasSsrBootstrap: true, storedMode: 'theater' as const },
    ]) {
      expect(resolveInitialBootTarget(cfg)).toEqual({ target: 'full-app' });
    }
  });

  it('wires parseSpaLocation in TheaterFullRuntime, handoff guards in App, and initial loadingCanonCatalog in DouyinMantraTheater', () => {
    const runtimeSrc = fs.readFileSync(path.join(ROOT, 'src/TheaterFullRuntime.tsx'), 'utf8');
    expect(runtimeSrc).toContain("parseSpaLocation(window.location.pathname || '/', search)");
    expect(runtimeSrc).not.toContain('parseSpaDeepLinkFromSearch');

    const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain('hasExplicitHandoff');
    expect(appSrc).toContain('initialViewMode={theaterStageState.viewMode}');
    expect(appSrc).toContain('initialSearchQuery={theaterStageState.searchQuery}');

    const theaterSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    expect(theaterSrc).toContain("Boolean(initialViewMode === 'search' && canonCatalog.length === 0)");
  });
});
