import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUILTIN_DHARANI_CORPUS } from '../../src/data';
import {
  filterEntriesInDatabaseDirectory,
  getSearchSuggestions,
  hydrateCanonCatalogForSearch,
  searchAllByDatabase,
} from '../../src/core/search/searchEngine';
import { filterCatalog } from '../../src/services/canon/canonLibraryService';
import {
  lookupCanonicalClustersForQuery,
  normalizeConcordanceLiteral,
} from '../../src/core/search/canonicalConcordance';
import { CbetaSearchResultsView } from '../../src/components/search/CbetaSearchResultsView';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import type { DharaniEntry } from '../../src/types/kosaTypes';

const mkCanon = (id: string, title: string, byline: string, dharani = 1, chars = 10000): CanonCatalogItem => ({
  id,
  collection: id.match(/^[A-Z]+/)![0],
  vol: id.split('n')[0],
  title,
  byline,
  chars,
  dharani,
});

const REPRESENTATIVE_CBETA_CATALOG: CanonCatalogItem[] = [
  mkCanon('X13n0283', '楞嚴妙指', '明 釋弘演撰', 0, 222883),
  mkCanon('X14n0292', '楞嚴經四依解', '明 釋觀衡述', 0, 381426),
  mkCanon('X16n0314', '楞嚴經妙心疏', '民國 守培疏', 0, 410570),
  mkCanon('X16n0315', '楞嚴經觀音圓通章講章', '清 續法述', 0, 125000),
  mkCanon('T19n0945', '大佛頂如來密因修證了義諸菩薩萬行首楞嚴經', '唐 般剌密帝譯', 2, 62140),
  mkCanon('T19n0944A', '大佛頂如來放光悉怛多鉢怛囉陀羅尼', '唐 不空譯', 1, 2810),
  mkCanon('T19n0944B', '大佛頂大陀羅尼', '失譯', 1, 1450),
  mkCanon('T19n0947', '大佛頂如來放光悉怛多般怛羅大神力都攝一切呪王陀羅尼經大威德最勝金輪三昧呪品', '唐 不空譯', 4, 8200),
  mkCanon('T19n0976', '佛頂大白傘蓋陀羅尼經', '元 沙囉巴譯', 1, 5120),
  mkCanon('T19n0977', '佛說大白傘蓋總持陀羅尼經', '元 俊辯等譯', 1, 4980),
  mkCanon('F27n1048', '一切如來白傘蓋大佛頂陀羅尼', '房山石經', 1, 2100),
  mkCanon('T20n1060', '千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經', '唐 伽梵達磨譯', 1, 9120),
  mkCanon('T20n1113B', '青頸觀自在菩薩心陀羅尼經', '唐 不空譯', 1, 1980),
  mkCanon('T12n0368', '拔一切業障根本得生淨土陀羅尼', '劉宋 求那跋陀羅譯', 1, 420),
  mkCanon('T19n0930', '無量壽如來觀行供養儀軌', '唐 不空譯', 12, 8500),
  mkCanon('T20n1075', '佛說七俱胝佛母心大準提陀羅尼經', '唐 地婆訶羅譯', 1, 1800),
  mkCanon('T20n1076', '七俱胝佛母所說准提陀羅尼經', '唐 不空譯', 3, 4600),
  mkCanon('T20n1077', '佛說七俱胝佛母准提大明陀羅尼經', '唐 金剛智譯', 2, 5100),
  mkCanon('T19n0967', '佛頂尊勝陀羅尼經', '唐 佛陀波利譯', 1, 3200),
  mkCanon('T14n0450', '藥師琉璃光如來本願功德經', '唐 玄奘譯', 1, 7200),
  mkCanon('T14n0451', '藥師琉璃光七佛本願功德經', '唐 義淨譯', 4, 14200),
  mkCanon('T19n0922', '藥師琉璃光如來消災除難念誦儀軌', '唐 一行撰', 5, 5100),
  mkCanon('T19n1022A', '一切如來心秘密全身舍利寶篋印陀羅尼經', '唐 不空譯', 1, 3400),
  mkCanon('T20n1153', '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經', '唐 不空譯', 4, 15200),
  mkCanon('T20n1050', '佛說大乘莊嚴寶王經', '宋 天息災譯', 1, 32000),
  mkCanon('T19n0963', '佛說熾盛光大威德消災吉祥陀羅尼經', '唐 不空譯', 1, 1100),
  mkCanon('T20n1080', '如意輪陀羅尼經', '唐 菩提流志譯', 6, 9800),
  mkCanon('T19n0936', '佛說大乘聖無量壽決定光明王如來陀羅尼經', '宋 法天譯', 1, 3900),
  mkCanon('T21n1252a', '佛說大吉祥天女十二名號經', '唐 不空譯', 1, 900),
  mkCanon('T16n0665', '金光明最勝王經', '唐 義淨譯', 10, 68000),
  mkCanon('T21n1227', '穢跡金剛說神通大滿陀羅尼法術靈要門', '唐 阿質達霰譯', 1, 2100),
  mkCanon('T19n1002', '不空羂索毘盧遮那佛大灌頂光真言', '唐 不空譯', 1, 680),
  mkCanon('T08n0235', '金剛般若波羅蜜經', '姚秦 鳩摩羅什譯', 0, 5200),
  mkCanon('X24n0460', '金剛經註解', '明 洪蓮註', 0, 12000),
  mkCanon('T08n0251', '般若波羅蜜多心經', '唐 玄奘譯', 1, 260),
  mkCanon('T09n0262', '妙法蓮華經', '姚秦 鳩摩羅什譯', 6, 69000),
  mkCanon('T13n0412', '地藏菩薩本願經', '唐 實叉難陀譯', 0, 21000),
  mkCanon('T17n0842', '大方廣圓覺修多羅了義經', '唐 佛陀多羅譯', 0, 14000),
  mkCanon('T14n0475', '維摩詰所說經', '姚秦 鳩摩羅什譯', 0, 24000),
  mkCanon('T18n0848', '大毘盧遮那成佛神變加持經', '唐 善無畏譯', 45, 55000),
  mkCanon('X01n0001', '大日經疏', '唐 一行記', 0, 180000),
  mkCanon('T18n0865', '金剛頂一切如來真實攝大乘現證大教王經', '唐 不空譯', 40, 32000),
  mkCanon('T18n0893a', '蘇悉地羯羅經', '唐 輸波迦羅譯', 15, 29000),
  mkCanon('T08n0243', '大樂金剛不空真實三麼耶經', '唐 不空譯', 12, 3600),
  mkCanon('T12n0353', '勝鬘師子吼一乘大方便方廣經', '劉宋 求那跋陀羅譯', 0, 13000),
  mkCanon('T48n2008', '六祖大師法寶壇經', '元 宗寶編', 0, 22000),
  mkCanon('T12n0389', '佛垂般涅槃略說教誡經', '姚秦 鳩摩羅什譯', 0, 2800),
  mkCanon('T21n1290', '深沙大將儀軌', '唐 不空譯', 2, 1100),
  mkCanon('T21n1280', '摩醯首羅大自在天王神通化生伎藝天女念誦法', '唐 不空譯', 3, 2400),
  mkCanon('T21n1239', '阿吒薄俱元帥大將上佛陀羅尼經修行儀軌', '唐 善無畏譯', 5, 9500),
];

describe('Pan-Buddhist Canonical Search Recall & Anti-Short-Circuit Regression Suite', () => {
  it('1. 楞严咒 / 楞嚴呪 / 首楞严咒 / 楞严咒全本 recall GRETIL, CBETA T19n0945/0944A/0944B/0976/0977, DB1 Fangshan 487-verse & 10+ DBs without DB24 pointer short-circuit', () => {
    for (const q of ['楞严咒', '楞嚴咒', '楞嚴呪', '首楞严咒', '楞严咒全本', '大白伞盖咒']) {
      const res = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, REPRESENTATIVE_CBETA_CATALOG, q);
      expect(res.mode, `query=${q}`).toBe('literal');
      expect(res.databaseCounts.length, `query=${q} should span >= 10 databases`).toBeGreaterThanOrEqual(10);

      // GRETIL Sitātapatrā recalled
      const gretilHits = res.byDatabase.get('gretil_canon') || [];
      expect(gretilHits.some((h) => h.entry?.id === 'canonical-gretil-sitatapatra'), `query=${q} missing GRETIL Sitātapatrā`).toBe(true);

      // CBETA T19n0945 + T19n0944A + T19n0944B + T19n0976 + T19n0977 recalled
      const cbetaIds = (res.byDatabase.get('cbeta_canon') || []).map((h) => h.codeId);
      expect(cbetaIds, `query=${q} missing T19n0945`).toContain('T19n0945');
      expect(cbetaIds, `query=${q} missing T19n0944A`).toContain('T19n0944A');
      expect(cbetaIds, `query=${q} missing T19n0944B`).toContain('T19n0944B');
      expect(cbetaIds, `query=${q} missing T19n0976`).toContain('T19n0976');
      expect(cbetaIds, `query=${q} missing T19n0977`).toContain('T19n0977');

      // DB1 Fangshan unified 487-verse full text (0006a1401, coalesced from 0006a13+0006a14) is recalled without the broken 0006a1301 fragment
      const db1Hits = res.byDatabase.get('db1_fangshan') || [];
      const hit14 = db1Hits.find((h) => h.entry?.id === 'db1-fangshan-F28n1071_pF28p0006a1401');
      const idx13 = db1Hits.findIndex((h) => h.entry?.id === 'db1-fangshan-F28n1071_pF28p0006a1301');
      expect(hit14, `query=${q} missing DB1 0006a14`).toBeDefined();
      expect(hit14?.entry?.verses.length).toBe(487);
      expect(idx13, `query=${q} should not resurrect split fragment 0006a1301`).toBe(-1);

      // DB24 copyright pointer (verses: []) must NEVER pollute top 20 results
      const top20Ids = res.allHits.slice(0, 20).map((h) => h.entry?.id || h.codeId);
      expect(top20Ids).not.toContain('db24-rmda-cseas-rights-reserved');
    }

    // Multi-token AND query: "房山石经 楞严咒" strictly targets DB1 Fangshan Sitātapatrā
    const multi = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, REPRESENTATIVE_CBETA_CATALOG, '房山石经 楞严咒');
    expect(multi.mode).toBe('literal');
    const db1Only = multi.byDatabase.get('db1_fangshan') || [];
    expect(db1Only.length).toBeGreaterThanOrEqual(2);
    expect(db1Only.length).toBeLessThan(20);
    expect(db1Only[0].entry?.id).toContain('0006a14');

    // In-directory sidebar filter inside DB1 Fangshan preserves sequential order for 楞严咒
    const db1Pool = BUILTIN_DHARANI_CORPUS.filter((e) => e.provenance.databaseId === 'db1_fangshan');
    const dirHits = filterEntriesInDatabaseDirectory(db1Pool, '楞严咒');
    const d14 = dirHits.findIndex((e) => e.id.includes('0006a1401'));
    expect(d14).toBeGreaterThanOrEqual(0);
    expect(dirHits.some((e) => e.id.includes('0006a1301'))).toBe(false);
    const poolIndices = dirHits.map((e) => db1Pool.findIndex((p) => p.id === e.id));
    for (let i = 1; i < poolIndices.length; i++) {
      expect(poolIndices[i]).toBeGreaterThan(poolIndices[i - 1]);
    }

    // Header autocomplete suggestions & SSR Search View
    hydrateCanonCatalogForSearch(REPRESENTATIVE_CBETA_CATALOG);
    const sug = getSearchSuggestions(BUILTIN_DHARANI_CORPUS, '楞严咒', 12);
    expect(sug.some((s) => s.taishoNo.includes('T19n0945') || s.entry?.id === 'canonical-gretil-sitatapatra')).toBe(true);
    for (const s of sug) {
      if (s.kind === 'canon-entry') expect(s.matchedVerseId).toBeUndefined();
    }

    const html = renderToStaticMarkup(
      React.createElement(CbetaSearchResultsView, {
        query: '楞严咒',
        allEntries: BUILTIN_DHARANI_CORPUS,
        canonCatalog: REPRESENTATIVE_CBETA_CATALOG,
        onQueryChange: () => {},
        onCloseSearchView: () => {},
        onOpenEntry: () => {},
        onOpenCanonItem: () => {},
        onAskAi: () => {},
      })
    );
    expect(html).toContain('GRETIL 梵本');
    expect(html).toContain('CBETA 藏经');
    expect(html).toContain('DB1 房山石经');
    expect(html).toContain('已自动关联原典经名');
    expect(html).toContain('T19n0945');
  });

  it('2. All major colloquial dhāraṇīs (大悲咒/往生咒/准提咒/尊胜咒/药师咒/宝箧印咒/大随求咒/六字大明咒/消灾吉祥神咒/如意轮咒/大吉祥天女咒/绿度母心咒/百字明/光明真言/秽迹金刚咒) recall authoritative multi-DB witnesses', () => {
    const cases: Array<{ query: string; expectedCanonId?: string; minDbs: number }> = [
      { query: '大悲咒', expectedCanonId: 'T20n1060', minDbs: 8 },
      { query: '往生咒', expectedCanonId: 'T12n0368', minDbs: 6 },
      { query: '准提咒', expectedCanonId: 'T20n1075', minDbs: 8 },
      { query: '尊胜咒', expectedCanonId: 'T19n0967', minDbs: 10 },
      { query: '药师咒', expectedCanonId: 'T14n0450', minDbs: 8 },
      { query: '宝箧印咒', expectedCanonId: 'T19n1022A', minDbs: 6 },
      { query: '大随求咒', expectedCanonId: 'T20n1153', minDbs: 10 },
      { query: '六字大明咒', expectedCanonId: 'T20n1050', minDbs: 6 },
      { query: '观音心咒', expectedCanonId: 'T20n1050', minDbs: 6 },
      { query: '消灾吉祥神咒', expectedCanonId: 'T19n0963', minDbs: 4 },
      { query: '如意轮咒', expectedCanonId: 'T20n1080', minDbs: 5 },
      { query: '大吉祥天女咒', expectedCanonId: 'T21n1252a', minDbs: 8 },
      { query: '善女天咒', expectedCanonId: 'T16n0665', minDbs: 8 },
      { query: '圣无量寿咒', expectedCanonId: 'T19n0936', minDbs: 7 },
      { query: '绿度母心咒', minDbs: 8 },
      { query: '白度母心咒', minDbs: 8 },
      { query: '百字明', expectedCanonId: 'T18n0865', minDbs: 8 },
      { query: '光明真言', expectedCanonId: 'T19n1002', minDbs: 8 },
      { query: '秽迹金刚咒', expectedCanonId: 'T21n1227', minDbs: 5 },
      { query: '不动明王咒', minDbs: 6 },
      { query: '地藏咒', expectedCanonId: 'T13n0412', minDbs: 5 },
      { query: '文殊心咒', minDbs: 10 },
      { query: '雨宝咒', minDbs: 8 },
      { query: '大孔雀明王咒', minDbs: 8 },
      { query: '白衣大士神咒', minDbs: 2 },
      { query: '缘起咒', minDbs: 1 },
    ];

    for (const tc of cases) {
      const res = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, REPRESENTATIVE_CBETA_CATALOG, tc.query);
      expect(res.mode, `${tc.query} should stay literal`).toBe('literal');
      expect(res.databaseCounts.length, `${tc.query} DB count`).toBeGreaterThanOrEqual(tc.minDbs);
      if (tc.expectedCanonId) {
        const cbetaIds = (res.byDatabase.get('cbeta_canon') || []).map((h) => h.codeId);
        expect(cbetaIds, `${tc.query} missing CBETA ${tc.expectedCanonId}`).toContain(tc.expectedCanonId);
      }
    }
  });

  it('3. Major Mahāyāna / Tantric sutras searched by popular short names (金刚经/法华经/地藏经/药师经/圆觉经/维摩诘经/大日经/金刚顶经/苏悉地经/理趣经/胜鬘经/六祖坛经/遗教经) put canonical Taishō sutras FIRST in both searchAllByDatabase and filterCatalog', () => {
    const sutraCases: Array<[string, string]> = [
      ['金刚经', 'T08n0235'],
      ['法华经', 'T09n0262'],
      ['普门品', 'T09n0262'],
      ['地藏经', 'T13n0412'],
      ['药师经', 'T14n0450'],
      ['圆觉经', 'T17n0842'],
      ['维摩诘经', 'T14n0475'],
      ['大日经', 'T18n0848'],
      ['金刚顶经', 'T18n0865'],
      ['苏悉地经', 'T18n0893a'],
      ['理趣经', 'T08n0243'],
      ['胜鬘经', 'T12n0353'],
      ['六祖坛经', 'T48n2008'],
      ['遗教经', 'T12n0389'],
      ['楞严咒', 'T19n0945'],
      ['往生咒', 'T12n0368'],
    ];

    for (const [query, expectedId] of sutraCases) {
      const res = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, REPRESENTATIVE_CBETA_CATALOG, query);
      const cbetaHits = res.byDatabase.get('cbeta_canon') || [];
      expect(cbetaHits.map((h) => h.codeId), `searchAllByDatabase(${query})`).toContain(expectedId);
      // Canonical Taishō sutra outranks commentaries like X24n0460
      if (query === '金刚经') {
        expect(cbetaHits[0].codeId).toBe('T08n0235');
      }

      const catHits = filterCatalog(REPRESENTATIVE_CBETA_CATALOG, query);
      expect(catHits.map((c) => c.id), `filterCatalog(${query})`).toContain(expectedId);
      if (query === '金刚经') {
        expect(catHits[0].id).toBe('T08n0235');
      }
    }

    // Precision guard: "大日经疏" must still strictly match X01n0001 and NOT expand to T18n0848
    expect(filterCatalog(REPRESENTATIVE_CBETA_CATALOG, '大日經疏').map((c) => c.id)).toEqual(['X01n0001']);

    // Short Taishō ID queries (without volume prefix, e.g. T0967 / T945 / T0235) must resolve cleanly
    expect(filterCatalog(REPRESENTATIVE_CBETA_CATALOG, 'T0967').map((c) => c.id)).toContain('T19n0967');
    expect(filterCatalog(REPRESENTATIVE_CBETA_CATALOG, 'T945').map((c) => c.id)).toContain('T19n0945');
    expect(
      (searchAllByDatabase(BUILTIN_DHARANI_CORPUS, REPRESENTATIVE_CBETA_CATALOG, 'T0967').byDatabase.get('cbeta_canon') || [])[0]?.codeId
    ).toBe('T19n0967');
    expect(
      (searchAllByDatabase(BUILTIN_DHARANI_CORPUS, REPRESENTATIVE_CBETA_CATALOG, 'T945').byDatabase.get('cbeta_canon') || [])[0]?.codeId
    ).toBe('T19n0945');
  });

  it('4. Generic long-tail Buddhist genre-suffix relaxation works in literal mode for uncatalogued queries (深沙大将咒 / 伎艺天女咒 / 大元帅明王咒) and resists note-only pointer traps', () => {
    const longTailCases: Array<[string, string, string]> = [
      ['深沙大将咒', 'db15-jp-shingon-deva-jinsya', 'T21n1290'],
      ['伎艺天女咒', 'db15-jp-shingon-deva-kigei', 'T21n1280'],
      ['大元帅明王咒', 'db15-jp-shingon-vidyaraja-atavaka', 'T21n1239'],
    ];

    for (const [query, expectedEntryId, expectedCanonId] of longTailCases) {
      const res = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, REPRESENTATIVE_CBETA_CATALOG, query);
      expect(res.mode, `${query} should resolve in literal stem mode, not noisy phonetic mode`).toBe('literal');
      expect(res.allHits.some((h) => h.entry?.id === expectedEntryId), `${query} missing ${expectedEntryId}`).toBe(true);
      expect(res.allHits.some((h) => h.codeId === expectedCanonId), `${query} missing ${expectedCanonId}`).toBe(true);
    }

    // Synthetic anti-short-circuit trap: a single verse-less pointer noting "虚构古尊咒" must NOT hide real "虚构古尊陀罗尼"
    const pointerTrap: DharaniEntry = {
      id: 'synthetic-pointer-trap',
      titleZh: '某馆版权保留外链目录',
      titleSanskritIast: '',
      titleEnglish: 'Pointer Only',
      categoryId: 'global-12db-canon',
      taishoNo: 'PTR-1',
      translatorZh: '',
      sutraSourceZh: '',
      deityZh: '',
      meritsAndSummaryZh: '',
      recitationTipsZh: '',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db24_jp_iiif_manuscripts',
        manuscriptNotesZh: '目录提及《虚构古尊咒》',
      },
      verses: [],
    };
    const realSutra: DharaniEntry = {
      ...pointerTrap,
      id: 'synthetic-real-dharani',
      titleZh: '佛说虚构古尊大陀罗尼经',
      taishoNo: 'T99n9999',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db1_fangshan',
      },
      verses: [
        {
          id: 'v1',
          index: 1,
          iast: 'oṃ svāhā',
          classicalTranslitZh: '唵娑嚩賀',
          modernPhoneticZh: '',
          meaningZh: '',
          meaningEn: '',
          words: [],
        },
      ],
    };

    const trapRes = searchAllByDatabase([pointerTrap, realSutra], [], '虚构古尊咒');
    expect(trapRes.mode).toBe('literal');
    expect(trapRes.allHits.map((h) => h.entry?.id)).toContain('synthetic-real-dharani');
    expect(trapRes.allHits[0].entry?.id).toBe('synthetic-real-dharani');
  });

  it('5. Word-boundary guard prevents short Sanskrit stems (tara) from matching unrelated words like anuttara', () => {
    const res = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, [], '绿度母心咒');
    const badHits = res.allHits.filter(
      (h) =>
        h.titleText.toLowerCase().includes('anuttara') &&
        !/(tārā|\btara\b|度母|多羅|多罗)/i.test(
          `${h.titleText} ${h.entry?.titleSanskritIast || ''} ${h.entry?.titleEnglish || ''}`
        )
    );
    expect(badHits).toHaveLength(0);
  });

  it('6. Short 2-char & partial-typing queries (楞严/大白伞/大悲/往生/准提/尊胜/药师/宝箧/法华/华严/地藏/圆觉/维摩/大日/度母/sitatap) immediately surface primary scriptures above late X-commentaries & monastery rituals in top-8 autocomplete', () => {
    hydrateCanonCatalogForSearch(REPRESENTATIVE_CBETA_CATALOG);

    // Exact reproduction of user typing just "楞严" into the search box!
    const top8 = getSearchSuggestions(BUILTIN_DHARANI_CORPUS, '楞严', 8, 'all');
    expect(top8.length).toBe(8);
    expect(top8[0].canonItem?.id).toBe('T19n0945');
    expect(top8.some((s) => s.entry?.id === 'canonical-gretil-sitatapatra')).toBe(true);
    expect(top8.some((s) => s.entry?.id === 'db1-fangshan-F28n1071_pF28p0006a1401')).toBe(true);
    // Late X commentaries (楞嚴妙指 / 楞嚴經四依解 / 楞嚴經妙心疏) and Tendai monastery rituals
    // (橫川首楞嚴院二十五三昧式 / 楞嚴解冤釋結道場儀) MUST NOT crowd out the top 8 primary scriptures!
    expect(top8.some((s) => /楞嚴妙指|楞嚴經四依解|楞嚴經妙心疏|橫川首楞嚴院|解冤釋結/.test(s.titleZh))).toBe(false);

    // Full search for "楞严" also puts T19n0945, GRETIL Sitātapatrā & DB1 0006a14 ahead of commentaries
    const fullShort = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, REPRESENTATIVE_CBETA_CATALOG, '楞严');
    expect(fullShort.databaseCounts.length).toBeGreaterThanOrEqual(10);
    const cbetaShort = fullShort.byDatabase.get('cbeta_canon') || [];
    expect(cbetaShort[0].codeId).toBe('T19n0945');
    const idxT945 = cbetaShort.findIndex((h) => h.codeId === 'T19n0945');
    const idxCommentary = cbetaShort.findIndex((h) => h.codeId === 'X13n0283');
    expect(idxT945).toBeGreaterThanOrEqual(0);
    expect(idxCommentary).toBeGreaterThan(idxT945);

    // Universal 2-char / partial prefix activation across major sutras, dhāraṇīs & Sanskrit prefixes
    const prefixExpectations: Array<[string, string]> = [
      ['楞严', 'sitatapatra_surangama'],
      ['首楞严', 'sitatapatra_surangama'],
      ['大白伞', 'sitatapatra_surangama'],
      ['大悲', 'nilakantha_great_compassion'],
      ['尊胜', 'usnisavijaya'],
      ['准提', 'cundi'],
      ['往生', 'sukhavati_wangsheng'],
      ['宝箧', 'karandamudra'],
      ['随求', 'mahapratisara'],
      ['药师', 'bhaisajyaguru'],
      ['法华', 'lotus_sutra'],
      ['华严', 'avatamsaka_sutra'],
      ['地藏', 'ksitigarbha'],
      ['圆觉', 'yuanjue_sutra'],
      ['维摩', 'vimalakirti_sutra'],
      ['大日', 'vairocana_sutra'],
      ['度母', 'tara_devi'],
      ['文殊', 'manjusri'],
      ['sitatap', 'sitatapatra_surangama'],
      ['shurang', 'sitatapatra_surangama'],
      ['nilakan', 'nilakantha_great_compassion'],
    ];
    for (const [partial, expectedClusterId] of prefixExpectations) {
      const cls = lookupCanonicalClustersForQuery(normalizeConcordanceLiteral(partial));
      expect(cls.map((c) => c.id), `prefix "${partial}"`).toContain(expectedClusterId);
    }

    // Precision guard: overly broad prefixes or explicit commentary queries MUST NOT over-expand
    for (const ambiguous of ['大日经疏', '金刚', '一切', '佛说', '如来', '菩萨', '地天', 'maha', 'vajra']) {
      expect(
        lookupCanonicalClustersForQuery(normalizeConcordanceLiteral(ambiguous)),
        `"${ambiguous}" must not over-expand`
      ).toHaveLength(0);
    }
  });
});
