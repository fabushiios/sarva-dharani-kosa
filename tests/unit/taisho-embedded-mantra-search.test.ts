import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import type { DharaniEntry, DharaniVerse } from '../../src/types/kosaTypes';
import {
  extractCleanTaishoMantraName,
  getSearchSuggestions,
  getTaishoSearchIndexVersion,
  hasLoadedTaishoSearchIndex,
  hydrateCanonCatalogForSearch,
  hydrateTaishoSearchIndex,
  searchAllByDatabase,
  streamSearchAllByDatabase,
  subscribeTaishoSearchIndex,
} from '../../src/core/search/searchEngine';
import {
  filterCatalog,
  searchCanonFullText,
} from '../../src/services/canon/canonCatalogSearchService';
import {
  filterAndSortTheaterSearchHits,
  formatHitDurationPill,
} from '../../src/core/theater/theaterSearch';
import { locateMantraVerseIndexInSutra } from '../../src/core/theater/sutraMantraConsolidation';
import { extractSutraChapters } from '../../src/core/theater/sutraChapters';
import type { TaishoMikkyoFileEntry } from '../../src/data/kosa-generated/taishoMikkyoIndex';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

function makeVerse(
  idx: number,
  text: string,
  kind: 'prose' | 'dharani' | 'heading' = 'prose'
): DharaniVerse {
  return {
    id: `t19n0961-v${idx}`,
    index: idx + 1,
    iast: '',
    classicalTranslitZh: text,
    modernPhoneticZh: '',
    meaningZh: '',
    meaningEn: '',
    hanClauseKind: kind,
    words: [],
  };
}

describe('Taishō Mikkyō Embedded Mantra Search & Full-Sutra Deep-Jump', () => {
  let taishoIndex: TaishoMikkyoFileEntry[] = [];
  let canonCatalog: CanonCatalogItem[] = [];
  const minimalEntries: DharaniEntry[] = [];

  beforeAll(() => {
    const rawTaisho = fs.readFileSync(
      path.join(ROOT, 'public/corpus/shard-taisho-index.json'),
      'utf8'
    );
    taishoIndex = JSON.parse(rawTaisho) as TaishoMikkyoFileEntry[];
    const gzCanon = fs.readFileSync(path.join(ROOT, 'data/seo-canon-catalog.json.gz'));
    canonCatalog = JSON.parse(zlib.gunzipSync(gzCanon).toString('utf8')) as CanonCatalogItem[];

    hydrateCanonCatalogForSearch(canonCatalog);
    hydrateTaishoSearchIndex(taishoIndex);
  });

  it('extracts clean mantra names across diverse Taishō Mikkyō blockTitles', () => {
    expect(
      extractCleanTaishoMantraName(
        '佛入一切佛发心觉悟法界平等性者修行菩提大涅槃常住金刚三昧，说有情决定成佛真言曰：',
        2
      )
    ).toEqual({ name: '有情决定成佛真言', isNamed: true });

    expect(
      extractCleanTaishoMantraName(
        '印，亦名如意宝珠王成办一切大悉地印，亦有大陀罗尼名金轮王一字驮都明。」即说呪曰：',
        5
      )
    ).toEqual({ name: '金轮王一字驮都明', isNamed: true });

    expect(
      extractCleanTaishoMantraName(
        '如来眼又观真言曰：「南么三曼多勃驮喃怛他揭多斫吃刍尾也嚩路迦也莎诃」涂香真言曰：',
        11
      )
    ).toEqual({ name: '涂香真言', isNamed: true });
  });

  it('notifies subscribers whenever hydrateTaishoSearchIndex updates', () => {
    expect(hasLoadedTaishoSearchIndex()).toBe(true);
    const before = getTaishoSearchIndexVersion();
    let notified = 0;
    const unsub = subscribeTaishoSearchIndex(() => {
      notified += 1;
    });
    hydrateTaishoSearchIndex(taishoIndex);
    unsub();
    expect(notified).toBe(1);
    expect(getTaishoSearchIndexVersion()).toBeGreaterThan(before);
  });

  it('finds 有情决定成佛真言 (Simplified, Traditional, stem & mantra incipit) in searchAllByDatabase with exact deep-jump metadata', () => {
    const queries = [
      '有情决定成佛真言',
      '有情決定成佛真言',
      '有情决定成佛',
      '唵阿鑁览坎佉',
    ];

    for (const q of queries) {
      const res = searchAllByDatabase(minimalEntries, canonCatalog, q, 50);
      expect(res.totalCount, `query "${q}" should match T19n0961`).toBeGreaterThan(0);

      const hit = res.allHits.find((h) => h.codeId === 'T19n0961');
      expect(hit, `query "${q}" should return T19n0961 hit`).toBeDefined();
      expect(hit!.kind).toBe('canon-scripture');
      expect(hit!.canonItem?.id).toBe('T19n0961');
      expect(hit!.embeddedMantra).toBeDefined();
      expect(hit!.embeddedMantra!.mantraOrdinal).toBe(2);
      expect(hit!.embeddedMantra!.mantraLabelZh).toBe('有情决定成佛真言');
      expect(hit!.embeddedMantra!.snippetTexts.some((s) => s.includes('唵阿鑁览坎佉'))).toBe(true);
      expect(formatHitDurationPill(hit!)).toBe('第 2 咒');

      // Appears in 综合 (all), 经咒 (mantras), AND 大藏经 (canon) tabs
      for (const tab of ['all', 'mantras', 'canon'] as const) {
        const filtered = filterAndSortTheaterSearchHits({
          grouped: res,
          primaryTab: tab,
          selectedDb: 'all',
          contentFilter: 'all',
          sortOrder: 'relevance',
          bookmarkedIds: new Set(),
        });
        expect(
          filtered.some((h) => h.codeId === 'T19n0961' && h.embeddedMantra?.mantraOrdinal === 2),
          `query "${q}" should show T19n0961 embedded mantra in tab "${tab}"`
        ).toBe(true);
      }
    }
  });

  it('maintains 100% parity between streamSearchAllByDatabase and searchAllByDatabase across multiple embedded mantras', async () => {
    const cases = [
      { query: '有情决定成佛真言', expectedId: 'T19n0961', expectedOrdinal: 2 },
      { query: '金轮王一字驮都明', expectedId: 'T19n0962', expectedOrdinal: 5 },
      { query: '大力大护明妃', expectedId: 'T18n0848', expectedOrdinal: 5 },
      { query: '得大势真言', expectedId: 'T18n0848', expectedOrdinal: 26 },
      { query: '涂香真言', expectedId: 'T18n0848', expectedOrdinal: 11 },
    ];

    for (const tc of cases) {
      const syncRes = searchAllByDatabase(minimalEntries, canonCatalog, tc.query, 50);
      let latestStream = syncRes;
      await streamSearchAllByDatabase(minimalEntries, canonCatalog, tc.query, {
        limitPerDb: 50,
        onUpdate: (res) => {
          latestStream = res;
        },
      });

      const syncHit = syncRes.allHits.find(
        (h) => h.codeId === tc.expectedId && h.embeddedMantra?.mantraOrdinal === tc.expectedOrdinal
      );
      const streamHit = latestStream.allHits.find(
        (h) => h.codeId === tc.expectedId && h.embeddedMantra?.mantraOrdinal === tc.expectedOrdinal
      );
      expect(syncHit, `sync should find ${tc.query} in ${tc.expectedId}#${tc.expectedOrdinal}`).toBeDefined();
      expect(streamHit, `stream should find ${tc.query} in ${tc.expectedId}#${tc.expectedOrdinal}`).toBeDefined();
    }
  });

  it('surfaces 有情决定成佛真言 across getSearchSuggestions, filterCatalog, and searchCanonFullText', async () => {
    const sugAll = getSearchSuggestions(minimalEntries, '有情决定成佛真言', 8, 'all');
    const sugHit = sugAll.find((s) => s.taishoScriptureId === 'T19n0961');
    expect(sugHit).toBeDefined();
    expect(sugHit!.canonItem?.id).toBe('T19n0961');
    expect(sugHit!.embeddedMantra?.mantraOrdinal).toBe(2);
    expect(sugHit!.embeddedMantra?.mantraLabelZh).toBe('有情决定成佛真言');

    const sugDharani = getSearchSuggestions(minimalEntries, '有情决定成佛真言', 8, 'dharani');
    expect(sugDharani.some((s) => s.taishoScriptureId === 'T19n0961')).toBe(true);

    const catFiltered = filterCatalog(canonCatalog, '有情决定成佛真言');
    expect(catFiltered.some((c) => c.id === 'T19n0961')).toBe(true);

    const bodyHits = await searchCanonFullText('有情决定成佛真言', canonCatalog, 20);
    const bodyT961 = bodyHits.find((h) => h.item.id === 'T19n0961');
    expect(bodyT961).toBeDefined();
    expect(bodyT961!.embeddedMantra?.mantraOrdinal).toBe(2);
  });

  it('deep-jumps straight to the exact mantra verse inside the parent full sutra (both with sampleDharani and intro-only block >= 4)', () => {
    const verses: DharaniVerse[] = [
      makeVerse(0, '如意寶珠轉輪祕密現身成佛金輪呪王經', 'heading'),
      makeVerse(1, '如是我聞，一時佛住金剛寶殿，為大眾宣說甚深密法。', 'prose'),
      makeVerse(2, '爾時佛世尊說根本陀羅尼曰：', 'prose'),
      makeVerse(3, '娜謨曷羅怛那多羅夜耶南無阿利耶波盧吉帝濕波囉耶', 'dharani'),
      makeVerse(4, '菩提薩跢波耶摩訶薩跢波耶莎訶', 'dharani'),
      makeVerse(5, '爾時大眾聞已歡喜，復請世尊宣說成佛真言。', 'prose'),
      makeVerse(6, '佛入一切佛發心覺悟法界平等性者修行菩提大涅槃常住金剛三昧，說有情決定成佛真言曰：', 'prose'),
      makeVerse(7, '唵阿鑁覽坎佉摩尼鉢頭迷吽', 'dharani'),
      makeVerse(8, '說是真言已，一切大地六種震動。', 'prose'),
      makeVerse(9, '復說第三神秘金輪印，亦名金輪王一字馱都明，即說呪曰：', 'prose'),
      makeVerse(10, '唵振多摩尼馱都吽娑婆訶', 'dharani'),
      makeVerse(11, '爾時一切大眾信受奉行。', 'prose'),
    ];
    const chapters = extractSutraChapters(verses, {
      sutraTitle: '如意寶珠轉輪祕密現身成佛金輪呪王經',
    });

    // Case 1: With sampleDharani incipit (T19n0961 block 2)
    const locWithIncipit = locateMantraVerseIndexInSutra(verses, chapters, {
      parentEntryId: 'canon-scripture-T19n0961',
      mantraOrdinal: 2,
      mantraLabelZh: '有情决定成佛真言',
      snippetTexts: [
        '唵阿鑁览坎佉摩尼钵头迷吽',
        '有情决定成佛真言',
        '佛入一切佛发心觉悟法界平等性者修行菩提大涅槃常住金刚三昧，说有情决定成佛真言曰：',
      ],
      preferMantraOnly: true,
    });
    expect(locWithIncipit.verseIdx).toBe(7);

    // Case 2: Intro-only snippet (simulating block index >= 3 where sampleDharanis is absent)
    const locIntroOnly = locateMantraVerseIndexInSutra(verses, chapters, {
      parentEntryId: 'canon-scripture-T19n0961',
      mantraOrdinal: 3,
      mantraLabelZh: '金轮王一字驮都明',
      snippetTexts: [
        '金轮王一字驮都明',
        '复说第三神秘金轮印，亦名金轮王一字驮都明，即说呪曰：',
      ],
      preferMantraOnly: true,
    });
    expect(locIntroOnly.verseIdx).toBe(10);
  });
});
