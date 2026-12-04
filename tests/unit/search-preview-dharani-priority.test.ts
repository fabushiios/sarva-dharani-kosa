import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  getSearchSuggestions,
  hydrateCanonCatalogForSearch,
} from '../../src/core/search/searchEngine';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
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
];

function makeDbEntry(id: string, titleZh: string, taishoNo: string): DharaniEntry {
  const base = FIRST_SCREEN_CORPUS[0];
  return { ...base, id, titleZh, taishoNo };
}

describe('Header search preview: 陀罗尼/真言 database entries first', () => {
  const corpus: DharaniEntry[] = [
    ...FIRST_SCREEN_CORPUS,
    makeDbEntry('db13-test-wugou', '【DB13・大正悉曇】無垢淨光大陀羅尼經・悉曇真言第1段', 'T19n1024-db13'),
    makeDbEntry('db25-test-wugou', '無垢淨光大陀羅尼經 (高麗大藏經 K0352)', 'K0352'),
  ];

  it('lists matching dharani DB entries ahead of CBETA canon sutras in preview mode', () => {
    hydrateCanonCatalogForSearch(CATALOG);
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

  it('still puts an explicitly typed canon ID first in preview mode', () => {
    hydrateCanonCatalogForSearch(CATALOG);
    const items = getSearchSuggestions(corpus, 'T19n0945', 8, 'all', { preferDharaniDatabase: true });
    expect(items[0].canonItem?.id ?? items[0].taishoNo).toBe('T19n0945');
  });
});

describe('No 梵本心經 flash before the real entry renders', () => {
  it('index.html pre-mount shell is a neutral skeleton (no hard-coded scripture title)', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
    const body = html.slice(html.indexOf('<body'));
    expect(body).toContain('id="reader-entry-title"');
    expect(body).not.toMatch(/心經|心经|Prajñāpāramitāhṛdaya|prajnhsu|T08n0251/);
  });

  it('App hides the reader while a deep-linked entry is still loading', () => {
    const app = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8');
    expect(app).toContain('const isAwaitingDeepLinkEntry');
    expect(app).toMatch(/activeEntry &&\s*!isAwaitingDeepLinkEntry &&/);
  });
});
