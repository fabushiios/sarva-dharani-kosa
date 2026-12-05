import fs from 'node:fs';
import zlib from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  buildCanonCatalogSmartFacets,
  buildDirectorySmartFacets,
  filterSmartFacetTags,
} from '../../src/core/catalog/smartDirectoryFacets';
import {
  DATABASE_CATALOG_LIST,
  resolveEntryDatabaseId,
} from '../../src/core/databases/databaseCatalog';
import { SidebarFilter } from '../../src/components/layout/SidebarFilter';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import type { MeritsIndexPayload } from '../../src/services/corpus/meritsService';

const CORPUS_SHARDS = [
  'public/corpus/shard-12db.json',
  'public/corpus/shard-gretil.json',
  'public/corpus/shard-tier4.json',
  'public/corpus/shard-tier5-sanskrit.json',
  'public/corpus/shard-tier5-eastasia.json',
  'public/corpus/shard-tier5-tibetan-a.json',
  'public/corpus/shard-tier5-tibetan-b.json',
  'public/corpus/shard-tier5-silkroad-pali.json',
  'public/corpus/shard-cat5-expansion-a.json',
  'public/corpus/shard-cat5-expansion-b.json',
];

function loadAllCorpusEntries(): DharaniEntry[] {
  const seen = new Set<string>();
  const out: DharaniEntry[] = [];
  for (const p of CORPUS_SHARDS) {
    if (!fs.existsSync(p)) continue;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const list: DharaniEntry[] = Array.isArray(raw) ? raw : raw.entries || [];
    for (const e of list) {
      if (!seen.has(e.id)) {
        seen.add(e.id);
        out.push(e);
      }
    }
  }
  return out;
}

const ALL_ENTRIES = loadAllCorpusEntries();
const DB1_ENTRIES = ALL_ENTRIES.filter((e) => resolveEntryDatabaseId(e) === 'db1_fangshan');
const MERIT_INDEX = JSON.parse(
  zlib.gunzipSync(fs.readFileSync('public/corpus/merits-index-v2.json.gz')).toString('utf8')
) as MeritsIndexPayload;

describe('Universal Smart Canonical Sutra & Similarity Tagging Engine', () => {
  it('identifies all 64 authentic 《不空羂索神变真言经》 dhāraṇīs inside DB1 房山石经 with zero boundary bleed', () => {
    const facets = buildDirectorySmartFacets({
      entries: DB1_ENTRIES,
      activeDatabaseId: 'db1_fangshan',
      meritIndex: MERIT_INDEX,
    });

    const sutraTags = facets.tags.filter((t) => t.kind === 'sutra');
    expect(sutraTags.length).toBeGreaterThanOrEqual(30);

    // Flagship tag #1 in DB1 房山石经 is 不空羂索神变真言经 (64 entries!)
    const amoghaTag = facets.tagById.get('sutra:amoghapasa');
    expect(amoghaTag).toBeDefined();
    expect(amoghaTag!.labelZh).toBe('不空羂索神变真言经');
    expect(amoghaTag!.count).toBe(64);
    expect(sutraTags[0].id).toBe('sutra:amoghapasa');

    const amoghaIds = facets.entryIdsByTag.get('sutra:amoghapasa')!;
    // Both explicit roll-14 & roll-16..19 T20n1092 dhāraṇīs are captured:
    const mustIncludeCoords = [
      '0113a19', // 不空羂索三世最勝無能障礙大心陁羅尼
      '0116b19', // 不空羂索心陁羅尼
      '0116b24', // 不空羂索心中心陁羅尼
      '0117a05', // 觀世音菩薩不空羂索身印陁羅尼
      '0125a14', // 廣大不空摩尼寶陁羅尼
      '0131a04', // 吉祥蓮花陁羅尼 (sub-mantra without 不空 in title!)
      '0132a19', // 不思議觀陁羅尼
      '0134b24', // 布施波羅蜜多真言 (T20n1092 六波羅蜜真言)
      '0136a08', // 根本蓮花頂陁羅尼
      '0139a11', // 一字真言 (T20n1092 一字至十字真言)
      '0139b06', // 十字真言
      '0148b17', // 清淨蓮花明王央俱捨陁羅尼
      '0150a13', // 不空大灌頂光真言 (光明真言)
      '0150a21', // 不空摩尼供養真言
      '0150a25', // 明王加持陁羅尼
    ];
    for (const coord of mustIncludeCoords) {
      const match = DB1_ENTRIES.find((e) => e.id.includes(coord) || e.taishoNo.includes(coord));
      expect(match, `expected DB1 entry at ${coord}`).toBeDefined();
      expect(amoghaIds.has(match!.id), `expected ${coord} (${match!.titleZh}) in sutra:amoghapasa`).toBe(true);
    }

    // Neighboring non-T20n1092 dhāraṇīs must NOT bleed into 不空羂索神变真言经
    const mustExcludeCoords = [
      '0117a09', // 聖觀自在菩薩千轉滅罪陁羅尼 (千轉經)
      '0117b02', // 聖觀自在阿末𪘨菩薩陁羅尼
      '0117b19', // 如意輪陁羅尼
      '0150b02', // 觀自在菩薩說一髻大羅剎尊陁羅尼 (一髻尊經)
    ];
    for (const coord of mustExcludeCoords) {
      const match = DB1_ENTRIES.find((e) => e.id.includes(coord) || e.taishoNo.includes(coord));
      expect(match, `expected DB1 entry at ${coord}`).toBeDefined();
      expect(amoghaIds.has(match!.id), `${coord} must not falsely join sutra:amoghapasa`).toBe(false);
    }

    // Other major DB1 classics accurately grouped
    expect(facets.tagById.get('sutra:saddharmapundarika')?.count).toBe(6); // Lotus Sutra 6 dhāraṇīs
    expect(facets.tagById.get('sutra:vimalosnisa')?.count).toBe(6); // 无垢净光大陀罗尼经 6 dhāraṇīs
    expect(facets.tagById.get('sutra:mahapratisara')?.count).toBe(10); // 大随求陀罗尼经
    expect(facets.tagById.get('sutra:kundali')?.count).toBeGreaterThanOrEqual(23); // 甘露军吒利明王法
    expect(facets.tagById.get('sutra:acala_vidyaraja')?.count).toBeGreaterThanOrEqual(17); // 圣无动尊不动明王
    expect(facets.tagById.get('sutra:ekaksara_usnisa')?.count).toBeGreaterThanOrEqual(18); // 一字佛顶轮王经
  });

  it('produces meaningful, selective smart tags for EVERY SINGLE database across all 31 corpus databases + all', () => {
    for (const db of DATABASE_CATALOG_LIST) {
      if (db.id === 'cbeta_canon') continue;
      const pool = ALL_ENTRIES.filter((e) => resolveEntryDatabaseId(e) === db.id);
      expect(pool.length, `expected entries for ${db.id}`).toBeGreaterThan(0);

      const res = buildDirectorySmartFacets({
        entries: pool,
        activeDatabaseId: db.id,
        meritIndex: MERIT_INDEX,
      });

      expect(res.tags.length, `expected smart tags in ${db.id}`).toBeGreaterThan(0);
      // Every tag must be selective (strictly fewer than total entries when pool > 1 and multiple tags exist)
      if (pool.length > 1 && res.tags.length > 1) {
        for (const t of res.tags) {
          expect(t.count, `non-selective tag ${t.id} in ${db.id}`).toBeLessThan(pool.length);
          expect(t.count).toBeGreaterThan(0);
        }
      }
    }

    // Spot-check cross-database canonical sutra unification (e.g. DB4 84000 TOH686 -> 不空羂索神变真言经)
    const db4Pool = ALL_ENTRIES.filter((e) => resolveEntryDatabaseId(e) === 'db4_84000');
    const db4Facets = buildDirectorySmartFacets({ entries: db4Pool, activeDatabaseId: 'db4_84000' });
    expect(db4Facets.tagById.get('sutra:amoghapasa')?.count).toBeGreaterThanOrEqual(120);

    // Spot-check DB2 Taisho Ext (no duplicate 合部金光明經 separate from 金光明最胜王经)
    const db2Pool = ALL_ENTRIES.filter((e) => resolveEntryDatabaseId(e) === 'db2_taisho_ext');
    const db2Facets = buildDirectorySmartFacets({ entries: db2Pool, activeDatabaseId: 'db2_taisho_ext' });
    expect(db2Facets.tagById.get('sutra:dharani_zaji')?.count).toBeGreaterThanOrEqual(270);
    expect(db2Facets.tagById.get('sutra:mahasamghata')?.count).toBeGreaterThanOrEqual(115);
    expect(db2Facets.tagById.get('sutra:suvarnaprabhasa')?.count).toBeGreaterThanOrEqual(60);
    expect(db2Facets.tags.some((t) => t.labelZh === '合部金光明經')).toBe(false);

    // Spot-check Unified 'all' database mode
    const allFacets = buildDirectorySmartFacets({
      entries: ALL_ENTRIES,
      activeDatabaseId: 'all',
    });
    expect(allFacets.tagById.get('sutra:amoghapasa')?.count).toBeGreaterThanOrEqual(250);
  });

  it('builds smart classic & dharani-bearing facets for CBETA Full Canon catalog', () => {
    const sampleCanon: CanonCatalogItem[] = [
      { id: 'T20n1092', collection: 'T', vol: 'T20', title: '不空羂索神變真言經', byline: '唐 菩提流志譯', chars: 289766, dharani: 42 },
      { id: 'T20n1093', collection: 'T', vol: 'T20', title: '不空羂索呪經', byline: '隋 闍那崛多譯', chars: 12000, dharani: 3 },
      { id: 'T20n1060', collection: 'T', vol: 'T20', title: '千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經', byline: '唐 伽梵達磨譯', chars: 9120, dharani: 1 },
      { id: 'T08n0251', collection: 'T', vol: 'T08', title: '般若波羅蜜多心經', byline: '唐 玄奘譯', chars: 260, dharani: 1 },
      { id: 'T09n0262', collection: 'T', vol: 'T09', title: '妙法蓮華經', byline: '姚秦 鳩摩羅什譯', chars: 69000, dharani: 6 },
      { id: 'T01n0001', collection: 'T', vol: 'T01', title: '長阿含經', byline: '後秦 佛陀耶舍譯', chars: 200000, dharani: 0 },
    ];
    const canonFacets = buildCanonCatalogSmartFacets(sampleCanon);
    expect(canonFacets.tagById.get('collection:cbeta-has-dharani')?.count).toBe(5);
    expect(canonFacets.tagById.get('sutra:amoghapasa')?.count).toBe(2);
    expect(canonFacets.tagById.get('family:canon-mikkyo')?.count).toBe(3);
  });

  it('supports Simplified/Traditional/colloquial/Sanskrit tag search via filterSmartFacetTags', () => {
    const facets = buildDirectorySmartFacets({
      entries: DB1_ENTRIES,
      activeDatabaseId: 'db1_fangshan',
    });

    expect(filterSmartFacetTags(facets.tags, '不空神变').some((t) => t.id === 'sutra:amoghapasa')).toBe(true);
    expect(filterSmartFacetTags(facets.tags, '不空羂索').some((t) => t.id === 'sutra:amoghapasa')).toBe(true);
    expect(filterSmartFacetTags(facets.tags, 'amoghapasa').some((t) => t.id === 'sutra:amoghapasa')).toBe(true);
    expect(filterSmartFacetTags(facets.tags, 'T20n1092').some((t) => t.id === 'sutra:amoghapasa')).toBe(true);
    expect(filterSmartFacetTags(facets.tags, '法华').some((t) => t.id === 'sutra:saddharmapundarika')).toBe(true);
    expect(filterSmartFacetTags(facets.tags, '大悲咒').some((t) => t.id === 'sutra:nilakantha_great_compassion')).toBe(true);
  });

  it('renders smart classic filter controls, 不空羂索神变真言经 pill, and per-row classic badges inside SidebarFilter', () => {
    const activeAmogha = DB1_ENTRIES.find((e) => e.id.includes('0116b19'))!;
    const html = renderToStaticMarkup(
      React.createElement(SidebarFilter, {
        allEntries: DB1_ENTRIES,
        canonCatalog: [],
        meritIndex: MERIT_INDEX,
        activeDatabaseId: 'db1_fangshan',
        onSelectDatabaseId: () => {},
        selectedId: activeAmogha.id,
        activeEntry: activeAmogha,
        onSelectEntry: () => {},
        onlyBookmarked: false,
        onToggleOnlyBookmarked: () => {},
        bookmarkedIds: new Set(),
        sidebarMode: 'catalog',
      })
    );

    expect(html).toContain('sidebar-smart-filter-section');
    expect(html).toContain('智能筛选');
    expect(html).toContain('不空羂索神变真言经');
    expect(html).toContain('sidebar-smart-tags-expand-btn');
    expect(html).toContain('catalog-smart-origin-pill');
    // Must never reintroduce legacy bulei grid or segmented scope clutter
    expect(html).not.toContain('bulei-item-all');
    expect(html).not.toContain('sidebar-scope-segmented');
  });
});
