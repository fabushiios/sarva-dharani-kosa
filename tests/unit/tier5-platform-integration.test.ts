import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import {
  ALL_16_DATABASES,
  ALL_DATABASES,
  CANONICAL_DATABASE_IDS,
  TIER4_DATABASE_SUMMARIES,
  TIER5_DATABASE_SUMMARIES,
  UNIFIED_12_DATABASES,
  getUnifiedSystemStats,
  verifyAllDatabasesIntegrity,
} from '../../src/data/unifiedCorpusRegistry';
import {
  DATABASE_CATALOG_LIST,
  DATABASE_CATALOG_MAP,
  normalizeDatabaseGroupId,
  resolveEntryDatabaseId,
} from '../../src/core/databases/databaseCatalog';
import { BUILTIN_DHARANI_CORPUS } from '../../src/data/index';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import { CORPUS_CACHE_BUCKET } from '../../src/services/corpus/cloudCorpusService';
import { collectEntrySources } from '../../src/core/sources/entrySources';
import { searchAllByDatabase } from '../../src/core/search/searchEngine';
import {
  findSanskritLinksForEntry,
  findSanskritLinksForParagraph,
} from '../../src/core/links/mantraWikiLinkEngine';
import { loadUniversalOriginalSource } from '../../src/services/sources/universalSourceService';
import { DatabaseHubExplorer } from '../../src/components/DatabaseHubExplorer';
import { SidebarFilter } from '../../src/components/layout/SidebarFilter';
import { Header } from '../../src/components/layout/Header';

const TIER5_IDS = [
  'db17_sadhanamala',
  'db18_ngmcp',
  'db19_titus_cetom',
  'db20_sanskrit_lexicons',
  'db21_gandhari',
  'db22_sanskritdocuments',
  'db23_sat_iconography_hbg',
  'db24_jp_iiif_manuscripts',
  'db25_koryo_tripitaka',
  'db26_bdrc_openpecha',
  'db27_otdo_dunhuang',
  'db28_lotsawa_house',
  'db29_turfan_silkroad',
  'db30_suttacentral_paritta',
] as const;

describe('Tier 5 Platform Integration (M6: F22–F26)', () => {
  it('preserves M1–M4 (12) & Tier 4 (16) backward compatibility while exposing 30 databases & 33 catalog groups', () => {
    expect(CANONICAL_DATABASE_IDS).toHaveLength(12);
    expect(UNIFIED_12_DATABASES).toHaveLength(12);
    expect(getUnifiedSystemStats().totalDatabases).toBe(12);
    expect(verifyAllDatabasesIntegrity().databases).toHaveLength(12);
    expect(TIER4_DATABASE_SUMMARIES).toHaveLength(4);
    expect(ALL_16_DATABASES).toHaveLength(16);

    expect(TIER5_DATABASE_SUMMARIES).toHaveLength(14);
    expect(TIER5_DATABASE_SUMMARIES.map((s) => s.id)).toEqual([...TIER5_IDS]);
    for (const s of TIER5_DATABASE_SUMMARIES) {
      expect(s.priorityTier).toBe(5);
      expect(Array.isArray(s.sourceCoverageManifest) && s.sourceCoverageManifest.length > 0).toBe(true);
    }

    expect(ALL_DATABASES).toHaveLength(30);
    expect(new Set(ALL_DATABASES.map((d) => d.id)).size).toBe(30);

    expect(DATABASE_CATALOG_LIST).toHaveLength(32);
    expect(DATABASE_CATALOG_LIST[0].id).toBe('gretil_canon');
    DATABASE_CATALOG_LIST.forEach((item, i) => {
      expect(item.order).toBe(i);
      expect(DATABASE_CATALOG_MAP[item.id].labelZh.length).toBeGreaterThan(0);
    });
    for (const id of TIER5_IDS) {
      expect(normalizeDatabaseGroupId(id)).toBe(id);
    }
  });

  it('verifies Manifest v2.0.0 bounded shards, DB1–DB12 shard-12db.json purity (< 50 MB), and CacheStorage v26', () => {
    expect(CORPUS_CACHE_BUCKET).toBe('sarva-dharani-corpus-v26');

    const corpusDir = path.resolve(process.cwd(), 'public', 'corpus');
    const manifest = JSON.parse(fs.readFileSync(path.join(corpusDir, 'manifest.json'), 'utf8'));
    expect(manifest.version).toMatch(/^2\./);
    expect(manifest.shards.curated).toBeUndefined();
    for (const key of ['gretil', 'global12db', 'taishoIndex', 'searchIndex', 'sanskritLexicon']) {
      expect(manifest.shards[key]).toBeDefined();
    }
    expect(Array.isArray(manifest.entryShards)).toBe(true);
    expect(manifest.entryShards.length).toBeGreaterThanOrEqual(8);
    expect(manifest.entryShards[0].id).toBe('gretil');

    const shard12Size = fs.statSync(path.join(corpusDir, 'shard-12db.json')).size;
    expect(shard12Size).toBeLessThan(50_000_000);

    const seenIds = new Set<string>();
    for (const desc of manifest.entryShards) {
      const fullPath = path.join(corpusDir, desc.file);
      expect(fs.existsSync(fullPath)).toBe(true);
      expect(fs.statSync(fullPath).size).toBe(desc.rawBytes);
      const arr = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      expect(arr.length).toBe(desc.count);
      for (const e of arr) {
        expect(seenIds.has(e.id), `duplicate shard entry ${e.id}`).toBe(false);
        seenIds.add(e.id);
      }
    }
    expect(seenIds.size).toBe(BUILTIN_DHARANI_CORPUS.length);
  });

  it('keeps Vite & Cloudflare CORS proxy allowlists byte-for-byte identical', () => {
    const extractHosts = (filePath: string) => {
      const src = fs.readFileSync(path.resolve(process.cwd(), filePath), 'utf8');
      const m = src.match(/new Set(?:<string>)?\(\[([\s\S]*?)\]\)/);
      expect(m, `host Set not found in ${filePath}`).toBeTruthy();
      return [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
    };
    const viteHosts = extractHosts('vite.config.ts');
    const cfHosts = extractHosts('functions/source-proxy/[[path]].js');
    expect(viteHosts).toEqual(cfHosts);
    expect(viteHosts.length).toBeGreaterThanOrEqual(55);
  });

  it('renders all 30 DBs in DatabaseHubExplorer, SidebarFilter & Header and routes native sources first', () => {
    const hubHtml = renderToStaticMarkup(React.createElement(DatabaseHubExplorer));
    for (let n = 17; n <= 30; n++) {
      expect(hubHtml).toContain(`DB${n}`);
    }
    expect(hubHtml).toContain('Tier 5');
    expect(hubHtml).toContain('30');
    expect(hubHtml).not.toMatch(/全球\s*(?:12|16)\s*大/);

    const sidebarHtml = renderToStaticMarkup(
      React.createElement(SidebarFilter, {
        allEntries: FIRST_SCREEN_CORPUS,
        activeDatabaseId: 'db17_sadhanamala',
        onSelectDatabaseId: () => {},
        selectedId: FIRST_SCREEN_CORPUS[0].id,
        onSelectEntry: () => {},
        onlyBookmarked: false,
        onToggleOnlyBookmarked: () => {},
        bookmarkedIds: new Set(),
      })
    );
    for (let n = 17; n <= 30; n++) {
      expect(sidebarHtml).toContain(`DB${n}`);
    }

    const headerHtml = renderToStaticMarkup(
      React.createElement(Header, {
        searchQuery: '',
        onSearchChange: () => {},
        allEntries: FIRST_SCREEN_CORPUS,
        onSelectSuggestion: () => {},
        activeTab: 'canon-reader',
        onTabChange: () => {},
        theme: 'light',
        onToggleTheme: () => {},
      })
    );
    expect(headerHtml).not.toMatch(/全球\s*12\s*大|DB1[–-]12/);

    for (const dbId of TIER5_IDS) {
      const sample = BUILTIN_DHARANI_CORPUS.find((e) => e.provenance.databaseId === dbId);
      expect(sample, `missing corpus entry for ${dbId}`).toBeDefined();
      expect(resolveEntryDatabaseId(sample!)).toBe(dbId);
      const refs = collectEntrySources(sample!);
      expect(refs.length).toBeGreaterThanOrEqual(1);
      expect(refs[0].role).toBe('database-original');
      expect(refs[0].kind).not.toBe('cbeta');
    }

    const res = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, [], 'dhāraṇī');
    const hitBuckets = TIER5_IDS.filter((id) => (res.byDatabase.get(id)?.length || 0) > 0);
    expect(hitBuckets.length).toBeGreaterThanOrEqual(3);

    // T21n1286 anti-false-positive link check preserved across 30-DB corpus
    const prthiviLinks = findSanskritLinksForParagraph({
      sourceCbetaId: 'T21n1286',
      sourceTitle: '堅牢地天儀軌',
      paragraphText: '囊謨三滿多沒駄南 唵 鉢羅婆 囉怛寧 設哩 三曼多 阿駄阿駄 阿豆阿豆 畢里體微 畢里體微曳 莎訶',
      allEntries: BUILTIN_DHARANI_CORPUS,
    });
    expect(prthiviLinks[0]?.targetEntry.id).toBe('db15-jp-shingon-12deva-prthivi-long');
  });

  it('loads high-res IIIF folios, iconographic details & Sanskrit wiki-links for DB23 SAT Zuzō 地天 and rich archival records across DB18/DB23/DB25/DB27', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (urlStr.startsWith('/data/')) {
        const diskPath = path.join(process.cwd(), 'public', urlStr);
        if (fs.existsSync(diskPath)) {
          const body = fs.readFileSync(diskPath, 'utf8');
          return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
        }
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    try {
      const diten = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db23-zuzo-zuzo-09-r91');
      expect(diten, 'missing SAT Zuzō 地天 entry').toBeDefined();
      expect(diten!.provenance.manuscriptNotesZh || '').not.toContain('DB23_ALL_SAT_ZUZO_ANNOTATIONS');

      const ditenRef = collectEntrySources(diten!)[0];
      const loadedDiten = await loadUniversalOriginalSource(ditenRef, diten!);
      expect(loadedDiten.folios && loadedDiten.folios.length).toBeGreaterThanOrEqual(2);
      expect(loadedDiten.folios![0].imageUrl).toContain('09/0680.tif/1329,1446,4076,4193/400,/0/default.jpg');
      expect(loadedDiten.folios![0].fullImageUrl).toContain('/1200,/0/default.jpg');
      expect(loadedDiten.folios![1].imageUrl).toContain('09/0680.tif/full/480,/0/default.jpg');
      const ditenText = loadedDiten.paragraphs.map((p) => p.text).join('\n');
      expect(ditenText).toContain('山型宝冠');
      expect(ditenText).toContain('持物: 盛花');
      expect(ditenText).toContain('田所泰');

      // Iconography entry 地天 links to authentic DB15 Pṛthivī Sanskrit mantras
      const ditenWikiLinks = findSanskritLinksForEntry(diten!, BUILTIN_DHARANI_CORPUS, 4);
      expect(ditenWikiLinks.some((l) => l.targetEntry.id.startsWith('db15-jp-shingon-12deva-prthivi'))).toBe(true);

      // DB27 OTDO Dunhuang Pt_0366 loads Gallica IIIF folios + complete diplomatic & Tibetan Unicode text
      const pt366 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db27-otdo-Pt_0366');
      expect(pt366).toBeDefined();
      const loadedPt = await loadUniversalOriginalSource(collectEntrySources(pt366!)[0], pt366!);
      expect(loadedPt.folios && loadedPt.folios.length).toBeGreaterThanOrEqual(1);
      expect(loadedPt.folios![0].imageUrl).toContain('gallica.bnf.fr/iiif/');
      expect(loadedPt.paragraphs.some((p) => p.text.includes('古藏文 Unicode 原貌'))).toBe(true);

      // DB25 Koryŏ K0021 loads woodblock range + Hangul phonetic reading
      const k21 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db25-K0021');
      expect(k21).toBeDefined();
      const loadedK21 = await loadUniversalOriginalSource(collectEntrySources(k21!)[0], k21!);
      expect(loadedK21.paragraphs.some((p) => p.text.includes('韩国佛典谚文音读'))).toBe(true);

      // DB23 Hōbōgirin T1286 loads trilingual bibliographic notes & translators
      const hbg1286 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db23-hbg-T1286');
      expect(hbg1286).toBeDefined();
      const loadedHbg = await loadUniversalOriginalSource(collectEntrySources(hbg1286!)[0], hbg1286!);
      expect(loadedHbg.paragraphs.some((p) => p.text.includes('Hōbōgirin TEI'))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
