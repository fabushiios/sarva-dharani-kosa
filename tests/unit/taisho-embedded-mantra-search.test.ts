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
import {
  collectAllSutraMantras,
  extractSutraChapters,
} from '../../src/core/theater/sutraChapters';
import { extractRawMantraSpans } from '../../src/core/theater/sutraChapterMantras';
import type { TaishoMikkyoFileEntry } from '../../src/data/kosa-generated/taishoMikkyoIndex';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

function makeVerse(
  idx: number,
  text: string,
  kind: 'text' | 'dharani' | 'head' = 'text'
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
      makeVerse(0, '如意寶珠轉輪祕密現身成佛金輪呪王經', 'head'),
      makeVerse(1, '如是我聞，一時佛住金剛寶殿，為大眾宣說甚深密法。', 'text'),
      makeVerse(2, '與大菩薩摩訶薩眾俱，皆得無礙辯才三昧。', 'text'),
      makeVerse(3, '爾時祕密手菩薩從座而起，偏袒右肩，右膝著地。', 'text'),
      makeVerse(4, '合掌恭敬白佛言：世尊，願為未來一切有情演說密法。', 'text'),
      makeVerse(5, '爾時佛世尊說根本陀羅尼曰：', 'text'),
      makeVerse(6, '娜謨曷羅怛那多羅夜耶南無阿利耶波盧吉帝濕波囉耶', 'dharani'),
      makeVerse(7, '菩提薩跢波耶摩訶薩跢波耶莎訶', 'dharani'),
      makeVerse(8, '爾時大眾聞已歡喜，復請世尊宣說成佛真言。', 'text'),
      makeVerse(9, '若有善男子善女人，受持讀誦此如意寶珠金輪呪王。', 'text'),
      makeVerse(10, '一切重罪悉皆消滅，現身證得無上菩提。', 'text'),
      makeVerse(11, '諸佛如來常加護念，一切魔障不能為害。', 'text'),
      makeVerse(12, '佛入一切佛發心覺悟法界平等性者修行菩提大涅槃常住金剛三昧，說有情決定成佛真言曰：', 'text'),
      makeVerse(13, '唵阿鑁覽坎佉摩尼鉢頭迷吽', 'dharani'),
      makeVerse(14, '說是真言已，一切大地六種震動。', 'text'),
      makeVerse(15, '天雨寶華繽紛而下，十方諸佛同聲讚歎。', 'text'),
      makeVerse(16, '復有金剛密印，能成辦一切世間出世間悉地。', 'text'),
      makeVerse(17, '復說第三神秘金輪印，亦名金輪王一字馱都明，即說呪曰：', 'text'),
      makeVerse(18, '唵振多摩尼馱都吽娑婆訶', 'dharani'),
      makeVerse(19, '爾時世尊說此經已，祕密手菩薩及諸大眾聞佛所說。', 'text'),
      makeVerse(20, '一切天龍八部、人非人等，皆大歡喜，禮佛而退。', 'text'),
      makeVerse(21, '若有受持讀誦書寫流通此經者，現世得無量福德。', 'text'),
      makeVerse(22, '臨命終時，諸佛現前授手接引，往生安樂淨土。', 'text'),
      makeVerse(23, '速證阿耨多羅三藐三菩提，永不退轉。', 'text'),
      makeVerse(24, '皆大歡喜，信受奉行。', 'text'),
      makeVerse(25, '如意寶珠轉輪祕密現身成佛金輪呪王經終。', 'text'),
    ];
    const chapters = extractSutraChapters(verses, {
      sutraTitle: '如意寶珠轉輪祕密現身成佛金輪呪王經',
    });

    // Verify chapter mantra title preserves leading 「有」 in 「有情決定成佛真言」 (not truncated to 「情決定成佛真言」)
    const rawMantraTitles = extractRawMantraSpans(verses).map((m) => m.title);
    expect(rawMantraTitles.length).toBeGreaterThanOrEqual(3);
    expect(rawMantraTitles.some((t) => t.includes('有情決定成佛真言'))).toBe(true);
    expect(rawMantraTitles.some((t) => t === '情決定成佛真言')).toBe(false);

    const flattenedTitles = collectAllSutraMantras(chapters).map((m) => m.title);
    expect(flattenedTitles.some((t) => t.includes('有情決定成佛真言'))).toBe(true);
    expect(flattenedTitles.some((t) => t === '情決定成佛真言')).toBe(false);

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
    expect(locWithIncipit.verseIdx).toBe(13);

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
    expect(locIntroOnly.verseIdx).toBe(18);
  });

  it('guards against focus-reset clearing pendingInitialVerseIdxRef before han-sutra autoplay starts at the jumped mantra', () => {
    const theaterSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    expect(theaterSrc).toContain('pendingAutoplayEntryIdRef.current !== currentEntry.id');
    expect(theaterSrc).toContain('startClauseIndex: startIdx');
  });
});
