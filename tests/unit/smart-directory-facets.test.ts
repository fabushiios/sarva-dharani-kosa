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
  it('identifies all 60 authentic 《不空羂索神变真言经》 dhāraṇīs inside DB1 房山石经 and cleanly separates T19n0946 《大佛顶广聚陀罗尼经》 with zero boundary bleed', () => {
    const facets = buildDirectorySmartFacets({
      entries: DB1_ENTRIES,
      activeDatabaseId: 'db1_fangshan',
      meritIndex: MERIT_INDEX,
    });

    const sutraTags = facets.tags.filter((t) => t.kind === 'sutra');
    expect(sutraTags.length).toBeGreaterThanOrEqual(30);

    // Flagship tag #1 in DB1 房山石经 is 不空羂索神变真言经 (60 authentic T20n1092 entries;
    // the 4 interpolated T19n0946 广聚佛顶 dhāraṇīs at 0141a23–0142a06 belong to sutra:guangju_usnisa!)
    const amoghaTag = facets.tagById.get('sutra:amoghapasa');
    expect(amoghaTag).toBeDefined();
    expect(amoghaTag!.labelZh).toBe('不空羂索神变真言经');
    expect(amoghaTag!.count).toBe(60);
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
      '0141a20', // 摩尼小心陁羅尼 (last T20n1092 entry before T19n0946 interpolation)
      '0142a09', // 溥遍解脫心陁羅尼 (first T20n1092 entry resuming after T19n0946 interpolation)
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

    // Neighboring non-T20n1092 dhāraṇīs and the 4 interpolated T19n0946 dhāraṇīs must NOT bleed into 不空羂索神变真言经
    const mustExcludeCoords = [
      '0117a09', // 聖觀自在菩薩千轉滅罪陁羅尼 (千轉經)
      '0117b02', // 聖觀自在阿末𪘨菩薩陁羅尼
      '0117b19', // 如意輪陁羅尼
      '0141a23', // 一切如來心真言 (T19n0946 大佛頂廣聚陀羅尼經)
      '0141b16', // 一切秘密廣聚光明心陁羅尼 (T19n0946)
      '0142a02', // 一切秘密廣聚光明心中心陁羅尼 (T19n0946)
      '0142a06', // 一切秘密廣聚光明隨心陁羅尼 (T19n0946)
      '0150b02', // 觀自在菩薩說一髻大羅剎尊陁羅尼 (一髻尊經)
    ];
    for (const coord of mustExcludeCoords) {
      const match = DB1_ENTRIES.find((e) => e.id.includes(coord) || e.taishoNo.includes(coord));
      expect(match, `expected DB1 entry at ${coord}`).toBeDefined();
      expect(amoghaIds.has(match!.id), `${coord} must not falsely join sutra:amoghapasa`).toBe(false);
    }

    // The 4 T19n0946 dhāraṇīs must be accurately grouped under sutra:guangju_usnisa
    const guangjuTag = facets.tagById.get('sutra:guangju_usnisa');
    expect(guangjuTag).toBeDefined();
    expect(guangjuTag!.count).toBe(4);
    const guangjuIds = facets.entryIdsByTag.get('sutra:guangju_usnisa')!;
    for (const coord of ['0141a23', '0141b16', '0142a02', '0142a06']) {
      const match = DB1_ENTRIES.find((e) => e.id.includes(coord) || e.taishoNo.includes(coord))!;
      expect(guangjuIds.has(match.id), `expected ${coord} in sutra:guangju_usnisa`).toBe(true);
    }

    // Verified DB1 span corrections across rolls 3–30 (zero neighbor bleed)
    const db1ByCoord = (coord: string) =>
      DB1_ENTRIES.find((e) => e.id.includes(coord) || e.taishoNo.includes(coord))!;
    const db1TagIds = (coord: string) =>
      new Set((facets.tagsByEntryId.get(db1ByCoord(coord).id) || []).map((t) => t.id));

    expect(db1TagIds('0022a10').has('sutra:fo_xin_jing')).toBe(false);
    expect(db1TagIds('0029b01').has('sutra:vajrasekhara')).toBe(true);
    expect(db1TagIds('0029b01').has('sutra:mahavairocana')).toBe(false);
    expect(db1TagIds('0043a02').has('sutra:heart_sutra')).toBe(true);
    expect(db1TagIds('0043a14').has('sutra:ekaksara_usnisa')).toBe(true);
    expect(db1TagIds('0062a04').has('sutra:akasagarbha_saptabuddha')).toBe(true);
    expect(db1TagIds('0062a04').has('sutra:qifo_bapusa')).toBe(false);
    expect(db1TagIds('0063b05').has('sutra:akasagarbha_saptabuddha')).toBe(true);
    expect(db1TagIds('0111b16').has('family:vajra_tantra')).toBe(false);
    expect(db1TagIds('0177a18').has('sutra:vajrajvala_zhifengyu')).toBe(true);
    expect(db1TagIds('0228a04').has('sutra:vajrajvala_zhifengyu')).toBe(true);
    expect(db1TagIds('0185a21').has('sutra:ekaksara_usnisa')).toBe(true);
    expect(db1TagIds('0186a10').has('sutra:ekaksara_usnisa')).toBe(true);
    expect(db1TagIds('0186b04').has('sutra:aparajita_vidyaraja')).toBe(false);
    expect(db1TagIds('0229b22').has('sutra:garuda_king')).toBe(false);
    expect(db1TagIds('0230a02').has('sutra:garuda_king')).toBe(false);
    expect(db1TagIds('0246b21').has('sutra:vaisravana')).toBe(true);
    expect(db1TagIds('0246b21').has('sutra:srimahadevi')).toBe(false);
    expect(db1TagIds('0248a05').has('sutra:vaisravana')).toBe(false);
    expect(db1TagIds('0248a05').has('sutra:jambhala_baozangshen')).toBe(false);
    expect(db1TagIds('0248a02').has('sutra:jambhala_baozangshen')).toBe(true);
    expect(db1TagIds('0248b10').has('sutra:jambhala_baozangshen')).toBe(true);
    expect(db1TagIds('0248b10').has('sutra:kundali')).toBe(false);
    expect(db1TagIds('0248b18').has('sutra:prthivi')).toBe(false);
    expect(db1TagIds('0250b08').has('sutra:ganapati')).toBe(false);

    // Other major DB1 classics accurately grouped
    expect(facets.tagById.get('sutra:saddharmapundarika')?.count).toBe(6); // Lotus Sutra 6 dhāraṇīs
    expect(facets.tagById.get('sutra:vimalosnisa')?.count).toBe(6); // 无垢净光大陀罗尼经 6 dhāraṇīs
    expect(facets.tagById.get('sutra:mahapratisara')?.count).toBe(10); // 大随求陀罗尼经
    expect(facets.tagById.get('sutra:kundali')?.count).toBe(23); // 甘露军吒利明王法
    expect(facets.tagById.get('sutra:acala_vidyaraja')?.count).toBe(17); // 圣无动尊不动明王
    expect(facets.tagById.get('sutra:ekaksara_usnisa')?.count).toBe(21); // 一字佛顶轮王经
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

  it('prevents cross-database misclassification, upstream bad ID bleed, and label corruption across all 32 databases', () => {
    const byDb = (dbId: string) => ALL_ENTRIES.filter((e) => resolveEntryDatabaseId(e) === dbId);
    const tagSet = (res: ReturnType<typeof buildDirectorySmartFacets>, entryId: string) =>
      new Set((res.tagsByEntryId.get(entryId) || []).map((t) => t.id));

    // 1. GRETIL: non-Buddhist Vedic/Śaiva/Vaiṣṇava/Jaina texts must NEVER receive Buddhist sutra/family tags
    const gretilRes = buildDirectorySmartFacets({ entries: byDb('gretil_canon'), activeDatabaseId: 'gretil_canon' });
    const vedicIds = gretilRes.entryIdsByTag.get('collection:gretil-vedic')!;
    expect(vedicIds.size).toBe(86);
    for (const id of vedicIds) {
      const nonCollection = (gretilRes.tagsByEntryId.get(id) || []).filter((t) => t.kind !== 'collection');
      expect(nonCollection, `GRETIL non-Buddhist entry ${id} leaked Buddhist tags`).toEqual([]);
    }
    // Upstream mislabeled GRETIL entries must resolve strictly to their true primary texts
    expect(tagSet(gretilRes, 'gretil-bsu054-u-htm').has('sutra:heart_sutra')).toBe(true);
    expect(tagSet(gretilRes, 'gretil-bsu054-u-htm').has('sutra:mahamantranusarini')).toBe(false);
    expect(tagSet(gretilRes, 'canonical-gretil-mahasitavati').has('sutra:mahapratisara')).toBe(false);
    expect(tagSet(gretilRes, 'canonical-gretil-mahamantranusarini').has('sutra:mahapratisara')).toBe(false);
    expect(tagSet(gretilRes, 'canonical-gretil-srimahadevi').has('sutra:suvarnaprabhasa')).toBe(false);

    // 2. DB3 DSBC/GRETIL: GRETIL entries separated from DSBC dhāraṇīs
    const db3Res = buildDirectorySmartFacets({ entries: byDb('db3_dsbc_gretil'), activeDatabaseId: 'db3_dsbc_gretil' });
    expect(db3Res.tagById.get('collection:db3-dsbc-dh')?.count).toBe(115);
    expect(db3Res.tagById.get('collection:db3-gretil')?.count).toBe(15);

    // 3. DB4 84000: corrupted scraped glossary fields must NOT falsely map Kriyātantra dhāraṇīs to Kālacakra / Mañjuśrīnāmasaṃgīti
    const db4Res = buildDirectorySmartFacets({ entries: byDb('db4_84000'), activeDatabaseId: 'db4_84000' });
    for (const id of [
      'db4-84000-UT22084-093-019-1', // TOH704
      'db4-84000-UT22084-090-028-1', // TOH584
      'db4-84000-UT22084-088-029-1', // TOH535
      'db4-84000-UT22084-088-030-1', // TOH536
    ]) {
      expect(tagSet(db4Res, id).has('sutra:kalacakra'), `${id} must not map to kalacakra`).toBe(false);
    }
    expect(tagSet(db4Res, 'db4-84000-UT22084-094-018-1').has('sutra:srimahadevi')).toBe(true);
    expect(tagSet(db4Res, 'db4-84000-UT22084-094-018-1').has('sutra:manjusri_namasamgiti')).toBe(false);

    // 4. DB8 Oslo Polyglotta: Lotus Sutra Ch.26 must NOT bleed into Hārītī
    const db8Res = buildDirectorySmartFacets({ entries: byDb('db8_polyglotta'), activeDatabaseId: 'db8_polyglotta' });
    expect(tagSet(db8Res, 'db8-polyglotta-vid-483').has('sutra:saddharmapundarika')).toBe(true);
    expect(tagSet(db8Res, 'db8-polyglotta-vid-483').has('sutra:hariti')).toBe(false);

    // 5. DB15 Shingon / VisibleMantra: comparative 参校 T18n0892 citations must NOT map Kurukullā / Vajrayoginī to Hevajra
    const db15Res = buildDirectorySmartFacets({ entries: byDb('db15_shingon_visiblemantra'), activeDatabaseId: 'db15_shingon_visiblemantra' });
    expect(db15Res.tagById.get('sutra:hevajra')).toBeUndefined();
    expect(tagSet(db15Res, 'db15-vm-kurukulla').has('sutra:kurukulla')).toBe(true);
    expect(tagSet(db15Res, 'db15-vm-kurukulla').has('sutra:hevajra')).toBe(false);
    expect(tagSet(db15Res, 'db15-vm-vajrayogini').has('sutra:vajrayogini')).toBe(true);
    expect(tagSet(db15Res, 'db15-vm-vajrayogini').has('sutra:hevajra')).toBe(false);

    // 6. DB16 Sanskrit Tantra / DharmaMitra: folder prefixes SA_K12_Āgama must NOT trigger family:agama_paritta; upstream bad IDs blocked
    const db16Pool = byDb('db16_sanskrit_tantra_ext');
    const db16Res = buildDirectorySmartFacets({ entries: db16Pool, activeDatabaseId: 'db16_sanskrit_tantra_ext' });
    expect(tagSet(db16Res, 'db16-dsbc-ext-730').has('sutra:durgatiparisodhana')).toBe(true);
    expect(tagSet(db16Res, 'db16-dsbc-ext-730').has('sutra:usnisavijaya')).toBe(false);
    expect(tagSet(db16Res, 'db16-dm-ext-SA_K12__gama_Vajravid_ra__dh_ra__').has('sutra:vajravidarana')).toBe(true);
    expect(tagSet(db16Res, 'db16-dm-ext-SA_K12__gama_Vajravid_ra__dh_ra__').has('sutra:vajrakumara')).toBe(false);
    expect(tagSet(db16Res, 'db16-dm-ext-SA_K12__gama_U____avijay_dh_ra___Yuyama').has('family:agama_paritta')).toBe(false);

    // 7. DB17 Sādhanamālā: Ucchuṣmajambhala belongs to jambhala_baozangshen, NOT Ucchuṣma Vidyārāja
    const db17Res = buildDirectorySmartFacets({ entries: byDb('db17_sadhanamala'), activeDatabaseId: 'db17_sadhanamala' });
    expect(tagSet(db17Res, 'db17-s292').has('sutra:jambhala_baozangshen')).toBe(true);
    expect(tagSet(db17Res, 'db17-s292').has('sutra:ucchusma')).toBe(false);
    expect(tagSet(db17Res, 'db17-s292').has('family:vidyaraja')).toBe(false);

    // 8. DB19 TITUS / CEToM: TITUS Sanskrit & Tocharian A cleanly separated from CEToM Tocharian B
    const db19Res = buildDirectorySmartFacets({ entries: byDb('db19_titus_cetom'), activeDatabaseId: 'db19_titus_cetom' });
    expect(db19Res.tagById.get('collection:db19-cetom')?.count).toBe(15);
    expect(db19Res.tagById.get('collection:db19-titus-skt')?.count).toBe(6);
    expect(db19Res.tagById.get('collection:db19-tocha')?.count).toBe(1);

    // 9. DB24 Japanese IIIF / Kyoto RMDA: bound-with colophons stripped; non-Buddhist Edo books & corrupt symbols excluded
    const db24Res = buildDirectorySmartFacets({ entries: byDb('db24_jp_iiif_manuscripts'), activeDatabaseId: 'db24_jp_iiif_manuscripts' });
    expect(tagSet(db24Res, 'db24-rmda-RB00016294').has('sutra:tara_devi')).toBe(false);
    expect(db24Res.tags.some((t) => /女訓孝|女训孝|弁慶状|弁庆状/.test(t.labelZh))).toBe(false);

    // 10. DB28 Lotsawa House: English "the vajra" must NOT trigger Hevajra; footnote Toh must NOT hijack Vasudhārā
    const db28Res = buildDirectorySmartFacets({ entries: byDb('db28_lotsawa_house'), activeDatabaseId: 'db28_lotsawa_house' });
    expect(db28Res.tagById.get('sutra:hevajra')).toBeUndefined();
    const vasuTags = tagSet(db28Res, 'db28-lotsawa-tibetan-masters__jamyang-khyentse-wangpo__daily-vasudhara');
    expect(vasuTags.has('sutra:vasudhara')).toBe(true);
    expect(vasuTags.has('sutra:saddharmapundarika')).toBe(false);

    // 11. DB30 SuttaCentral Pāli Paritta: zero Chinese Tantric sutra cross-bleed; selective Nikāya collections in single-DB view
    const db30Res = buildDirectorySmartFacets({ entries: byDb('db30_suttacentral_paritta'), activeDatabaseId: 'db30_suttacentral_paritta' });
    expect(db30Res.tags.some((t) => t.kind === 'sutra')).toBe(false);
    expect(tagSet(db30Res, 'db30-sc-ja159').has('sutra:mahamayuri')).toBe(false);
    expect(tagSet(db30Res, 'db30-sc-dn32').has('sutra:vaisravana')).toBe(false);
    expect(tagSet(db30Res, 'db30-sc-ja159').has('collection:db30-ja')).toBe(true);

    // 12. Global label-hygiene invariant across ALL 31 corpus DBs + 'all' + CBETA Taishō catalog
    const CORRUPT_LABEL_RE = /[◆◇□■?？\uFFFD]|系系|童只|种只|肆众|十捌/;
    for (const db of DATABASE_CATALOG_LIST) {
      if (db.id === 'cbeta_canon') continue;
      const res = buildDirectorySmartFacets({ entries: byDb(db.id), activeDatabaseId: db.id, meritIndex: MERIT_INDEX });
      for (const t of res.tags) {
        expect(CORRUPT_LABEL_RE.test(t.labelZh), `corrupt labelZh in ${db.id}: ${t.id} -> ${t.labelZh}`).toBe(false);
        expect(CORRUPT_LABEL_RE.test(t.shortLabelZh), `corrupt shortLabelZh in ${db.id}: ${t.id} -> ${t.shortLabelZh}`).toBe(false);
      }
    }
    const allRes = buildDirectorySmartFacets({ entries: ALL_ENTRIES, activeDatabaseId: 'all', meritIndex: MERIT_INDEX });
    for (const t of allRes.tags) {
      expect(CORRUPT_LABEL_RE.test(t.labelZh), `corrupt labelZh in all: ${t.id} -> ${t.labelZh}`).toBe(false);
      expect(CORRUPT_LABEL_RE.test(t.shortLabelZh), `corrupt shortLabelZh in all: ${t.id} -> ${t.shortLabelZh}`).toBe(false);
    }
    // Singletons & 100%-DB families pruned in single-DB views still resolve cleanly in unified 'all' view
    const db1_0186b04 = DB1_ENTRIES.find((e) => e.id.includes('0186b04') || e.taishoNo.includes('0186b04'))!;
    const db1_0248a05 = DB1_ENTRIES.find((e) => e.id.includes('0248a05') || e.taishoNo.includes('0248a05'))!;
    expect(tagSet(allRes, db1_0186b04.id).has('sutra:aparajitadhvaja')).toBe(true);
    expect(tagSet(allRes, db1_0248a05.id).has('sutra:manibhadra')).toBe(true);
    expect(tagSet(allRes, 'canonical-gretil-srimahadevi').has('sutra:srimahadevi')).toBe(true);
    expect(tagSet(allRes, 'db30-sc-ja159').has('family:agama_paritta')).toBe(true);

    // 13. CBETA Taishō real catalog audit: no cross-bleed on explicit IDs and zero double '系系' suffixes
    const rawT = JSON.parse(fs.readFileSync('public/data/baseline/cbeta/work-info-T.json', 'utf8')) as Record<
      string,
      { vol: string; title?: string; byline?: string; chars?: number; dharani?: number }
    >;
    const canonItems: CanonCatalogItem[] = Object.entries(rawT).map(([id, v]) => {
      const vol = v.vol || id.split('n')[0];
      const realId = id.includes('n') ? id : `${vol}n${id.slice(1)}`;
      return {
        id: realId,
        collection: vol.replace(/\d.*/, ''),
        vol,
        title: v.title || '',
        byline: v.byline || '',
        chars: v.chars || 0,
        dharani: v.dharani || 0,
      };
    });
    const cbetaRes = buildCanonCatalogSmartFacets(canonItems);
    for (const t of cbetaRes.tags) {
      expect(CORRUPT_LABEL_RE.test(t.labelZh), `corrupt CBETA label: ${t.id} -> ${t.labelZh}`).toBe(false);
    }
    // T20n1153 大随求 must not bleed into aparajita_vidyaraja; T20n1047 圣观自在莲华心 must not bleed into karandavyuha
    expect(cbetaRes.entryIdsByTag.get('sutra:aparajita_vidyaraja')?.has('canon-scripture-T20n1153')).toBeFalsy();
    expect(cbetaRes.entryIdsByTag.get('sutra:karandavyuha')?.has('canon-scripture-T20n1047')).toBeFalsy();
    // T19n0946 accurately grouped in guangju_usnisa, T21n1333 & T21n1334 in akasagarbha_saptabuddha, T20n1147 in akasagarbha
    expect(cbetaRes.entryIdsByTag.get('sutra:akasagarbha_saptabuddha')?.has('canon-scripture-T21n1333')).toBe(true);
    expect(cbetaRes.entryIdsByTag.get('sutra:akasagarbha_saptabuddha')?.has('canon-scripture-T21n1334')).toBe(true);
    expect(cbetaRes.entryIdsByTag.get('sutra:akasagarbha')?.has('canon-scripture-T20n1147')).toBe(true);
  });
});
