import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  getSearchSuggestions,
  hydrateCanonCatalogForSearch,
  hydrateTaishoSearchIndex,
} from '../../src/core/search/searchEngine';
import { registerCatalogStubHint } from '../../src/core/corpus/catalogIndexTypes';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import type { TaishoMikkyoFileEntry } from '../../src/data/kosa-generated/taishoMikkyoIndex';
import type { DharaniEntry } from '../../src/types/kosaTypes';

const ROOT_DIR = path.resolve(__dirname, '../..');

const mkCanon = (id: string, title: string, byline: string, dharani = 0, chars = 10000): CanonCatalogItem => ({
  id,
  collection: id.match(/^[A-Z]+/)![0],
  vol: id.split('n')[0],
  title,
  byline,
  chars,
  dharani,
});

const CATALOG: CanonCatalogItem[] = [
  mkCanon('T14n0579', '無垢優婆夷問經', '後魏 瞿曇般若流支譯', 0, 1281),
  mkCanon('T19n1024', '無垢淨光大陀羅尼經', '唐 彌陀山譯', 6, 6465),
  mkCanon('T12n0339', '得無垢女經', '元魏 瞿曇般若流支譯', 0, 14227),
  mkCanon('T14n0475', '說無垢稱經', '唐 玄奘譯', 0, 48684),
  mkCanon('T19n0945', '大佛頂如來密因修證了義諸菩薩萬行首楞嚴經', '唐 般剌蜜帝譯', 1, 300000),
  mkCanon('T11n0310', '大寶積經', '唐 菩提流志譯', 20, 1060633),
  mkCanon('T19n1005A', '大寶廣博樓閣善住祕密陀羅尼經', '唐 不空譯', 12, 24058),
  mkCanon('T19n1006', '廣大寶樓閣善住祕密陀羅尼經', '唐 菩提流志譯', 10, 34262),
  mkCanon('T20n1060', '千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經', '唐 伽梵達磨譯', 1, 9120),
];

const SAMPLE_TAISHO: TaishoMikkyoFileEntry[] = [
  {
    id: 'T19n1005B',
    vol: 'T19',
    titleZh: '宝楼阁经梵字真言',
    translator: '唐 不空译',
    sampleDharanis: ['oṃ maṇi vajre hūṃ'],
  } as TaishoMikkyoFileEntry,
  {
    id: 'T19n1007',
    vol: 'T19',
    titleZh: '牟梨曼陀罗呪经',
    translator: '梁 失译',
    sampleDharanis: ['namaḥ sarvatathāgatānām'],
  } as TaishoMikkyoFileEntry,
];

function makeDbEntry(
  id: string,
  titleZh: string,
  taishoNo: string,
  overrides: Partial<DharaniEntry> = {}
): DharaniEntry {
  const base = FIRST_SCREEN_CORPUS[0];
  return {
    ...base,
    id,
    titleZh,
    taishoNo,
    provenance: {
      ...base.provenance,
      databaseId: 'db16_sanskrit_tantra_ext',
      cbetaId: taishoNo.split(/[\s/]/)[0],
    },
    ...overrides,
  };
}

describe('Header search preview: 陀罗尼/真言 database entries first', () => {
  const corpus: DharaniEntry[] = [
    ...FIRST_SCREEN_CORPUS,
    makeDbEntry('db13-test-wugou', '【DB13・大正悉曇】無垢淨光大陀羅尼經・悉曇真言第1段', 'T19n1024-db13'),
    makeDbEntry('db25-test-wugou', '無垢淨光大陀羅尼經 (高麗大藏經 K0352)', 'K0352'),
    makeDbEntry('db16-test-dabao-1', '【DB16·GRETIL补编】廣大寶樓閣善住秘密陀羅尼經', 'T19n1006'),
    makeDbEntry('db2-test-dabao-2', '【DB2·大正古译】無上陀羅尼品第一之一（大寶積經）', 'T11n0310'),
    makeDbEntry('db2-test-dabao-3', '【DB2·大正古译】無邊莊嚴會·清淨陀羅尼品第三之二（大寶積經）', 'T11n0310'),
    makeDbEntry('db2-test-dabao-4', '【DB2·大正古译】無邊莊嚴會·出離陀羅尼品第二（大寶積經）', 'T11n0310'),
    makeDbEntry('db2-test-dabao-5', '【DB2·大正古译】清淨陀羅尼品第三之一（大寶積經）', 'T11n0310'),
    makeDbEntry('db2-test-dabao-6', '【DB2·大正古译】菩薩藏會第十二之四·陀羅尼章（大寶積經）', 'T11n0310'),
    makeDbEntry('db2-test-dabao-7', '【DB2·大正古译】菩薩藏會第十二之五·陀羅尼章（大寶積經）', 'T11n0310'),
    makeDbEntry('db1-test-dabao-8', '【DB1·房山石经】廣大寶樓閣善住秘密陁羅尼', 'F28n1071'),
    makeDbEntry('db23-empty-dabao-ptr', '大寶廣博樓閣善住祕密陀羅尼經（法宝义林 T1005A）', 'T19n1005A', {
      verses: [],
      provenance: {
        ...FIRST_SCREEN_CORPUS[0].provenance,
        databaseId: 'db23_sat_iconography_hbg',
        cbetaId: 'T19n1005A',
      },
    }),
  ];

  it('lists matching dharani DB entries ahead of CBETA canon sutras in preview mode', () => {
    hydrateCanonCatalogForSearch(CATALOG);
    hydrateTaishoSearchIndex([]);
    const items = getSearchSuggestions(corpus, '无垢', 8, 'all', { preferDharaniDatabase: true });
    expect(items.length).toBeGreaterThan(2);

    const firstCanonIdx = items.findIndex((it) => it.kind === 'canon-scripture');
    const dbIdxs = items
      .map((it, i) => (it.entry?.id === 'db13-test-wugou' || it.entry?.id === 'db25-test-wugou' ? i : -1))
      .filter((i) => i >= 0);
    expect(dbIdxs).toHaveLength(2);
    expect(items[0].kind).toBe('canon-entry');
    if (firstCanonIdx >= 0) {
      for (const i of dbIdxs) expect(i).toBeLessThan(firstCanonIdx);
    }
  });

  it('ranks dharani DB entries ahead of CBETA 藏经 and CBETA 大正藏 even for canonical concordance cluster queries like 大宝', () => {
    hydrateCanonCatalogForSearch(CATALOG);
    hydrateTaishoSearchIndex(SAMPLE_TAISHO);

    const items = getSearchSuggestions(corpus, '大宝', 8, 'all', { preferDharaniDatabase: true });
    expect(items).toHaveLength(8);
    // All 8 slots are filled by verse-bearing 梵音陀罗尼数据库 entries; neither CBETA 藏经 nor CBETA 大正藏 nor empty-verse pointers hijack them
    for (const item of items) {
      expect(item.kind).toBe('canon-entry');
      expect(item.dbId).not.toBe('cbeta_canon');
      expect(item.entry?.verses.length).toBeGreaterThan(0);
    }

    // When fewer than 8 dharani DB entries match, dharani DB entries still strictly precede CBETA 藏经 & CBETA 大正藏
    const smallCorpus = [
      makeDbEntry('db16-only-dabao', '【DB16·GRETIL补编】廣大寶樓閣善住秘密陀羅尼經', 'T19n1006'),
      makeDbEntry('db2-only-dabao', '【DB2·大正古译】無上陀羅尼品第一之一（大寶積經）', 'T11n0310'),
    ];
    const mixed = getSearchSuggestions(smallCorpus, '大宝', 8, 'all', { preferDharaniDatabase: true });
    expect(mixed.length).toBeGreaterThanOrEqual(4);
    expect(mixed[0].kind).toBe('canon-entry');
    expect(mixed[1].kind).toBe('canon-entry');
    const firstNonDharaniIdx = mixed.findIndex(
      (it) => it.kind === 'canon-scripture' || it.kind === 'taisho-scripture'
    );
    expect(firstNonDharaniIdx).toBe(2);

    hydrateTaishoSearchIndex([]);
  });

  it('preserves dharani DB priority on Stage-1 catalog stubs before full shards finish streaming', () => {
    hydrateCanonCatalogForSearch(CATALOG);
    hydrateTaishoSearchIndex([]);

    const stubEntry = makeDbEntry(
      'db16-stage1-stub-dabao',
      '【DB16·GRETIL补编】廣大寶樓閣善住秘密陀羅尼經',
      'T19n1006',
      { verses: [] }
    );
    registerCatalogStubHint(stubEntry, { verseCount: 19, hasSanskrit: true });

    const realEmptyPtr = makeDbEntry(
      'db23-stage1-empty-dabao',
      '大寶廣博樓閣善住祕密陀羅尼經（法宝义林 T1005A）',
      'T19n1005A',
      { verses: [] }
    );

    const items = getSearchSuggestions([realEmptyPtr, stubEntry], '大宝', 8, 'all', {
      preferDharaniDatabase: true,
    });
    expect(items[0].entry?.id).toBe('db16-stage1-stub-dabao');
    const firstCanonIdx = items.findIndex((it) => it.kind === 'canon-scripture');
    expect(firstCanonIdx).toBeGreaterThan(0);
  });

  it('still puts an explicitly typed canon ID first in preview mode', () => {
    hydrateCanonCatalogForSearch(CATALOG);
    hydrateTaishoSearchIndex([]);
    const items = getSearchSuggestions(corpus, 'T19n0945', 8, 'all', { preferDharaniDatabase: true });
    expect(items[0].canonItem?.id ?? items[0].taishoNo).toBe('T19n0945');
  });
});

describe('No 梵本心經 flash before the real entry renders', () => {
  it('index.html pre-mount shell is a neutral skeleton (no hard-coded scripture title)', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
    const body = html.slice(html.indexOf('<body'));
    expect(body).toContain('class="boot-th-shell" aria-busy="true"');
    expect(body).not.toMatch(/心經|心经|Prajñāpāramitāhṛdaya|prajnhsu|T08n0251/);
  });

  it('App hides the reader while a deep-linked entry is still loading', () => {
    const app = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8');
    expect(app).toContain('const isAwaitingDeepLinkEntry');
    expect(app).toMatch(/activeEntry &&\s*!isAwaitingDeepLinkEntry &&/);
  });
});
