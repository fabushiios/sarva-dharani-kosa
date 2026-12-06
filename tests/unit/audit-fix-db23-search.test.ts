import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DB23_HOBOGIRIN_CORPUS } from '../../src/data/generated/tier5EastAsiaDb23Hobogirin';
import { DB25_KORYO_TRIPITAKA_CORPUS } from '../../src/data/generated/tier5EastAsiaDb25';
import { DB26_BDRC_OPENPECHA_PART_1 } from '../../src/data/generated/tier5TibetanDb26Part1';
import { DB26_BDRC_OPENPECHA_PART_2 } from '../../src/data/generated/tier5TibetanDb26Part2';
import { DB28_LOTSAWA_HOUSE_PART_0 } from '../../src/data/generated/tier5TibetanDb28';
import { DB29_TURFAN_SF_PART_1 } from '../../src/data/generated/tier5SilkRoadPaliDb29PartSf1';
import { TIER5_EASTASIA_ADAPTED_DHARANIS } from '../../src/data/kosa-corpus/tier5-eastasia-adapter';
import { TIER5_TIBETAN_ADAPTED_DHARANIS } from '../../src/data/kosa-corpus/tier5-tibetan-adapter';
import { foldCjkVariant } from '../../src/core/search/cjkFold';
import { isSoleScriptureEntry } from '../../src/core/taishoEntryMatch';
import {
  resolveCanonIdBulei,
  resolveEntryBulei,
} from '../../src/core/canon/cbetaBulei';
import {
  CANONICAL_SEARCH_CLUSTERS,
  normalizeConcordanceLiteral,
} from '../../src/core/search/canonicalConcordance';
import {
  CONCORDANCE_CLUSTERS,
  resolveCanonicalConcordance,
} from '../../src/core/concordanceEngine';
import {
  buildCanonCatalogSmartFacets,
  buildDirectorySmartFacets,
} from '../../src/core/catalog/smartDirectoryFacets';
import {
  filterDharanis,
  getSearchSuggestions,
  hydrateCloudSearchIndex,
  normalizeLiteralSearchText,
  normalizeSearchText,
  searchAllByDatabase,
} from '../../src/core/search/searchEngine';
import { searchAllDatabases as legacySearchAllDatabases } from '../../src/core/searchEngine';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import type { DharaniEntry } from '../../src/types/kosaTypes';

function loadCorpusForSearchTests(): DharaniEntry[] {
  const prebuiltShards = [
    'public/corpus/shard-gretil.json',
    'public/corpus/shard-12db.json',
    'public/corpus/shard-tier4.json',
    'public/corpus/shard-cat5-expansion-a.json',
    'public/corpus/shard-cat5-expansion-b.json',
    'public/corpus/shard-tier5-sanskrit.json',
    'public/corpus/shard-tier5-silkroad-pali.json',
  ];
  const out: DharaniEntry[] = [];
  for (const p of prebuiltShards) {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const list: DharaniEntry[] = Array.isArray(raw) ? raw : raw.entries || [];
    out.push(...list);
  }
  out.push(...TIER5_EASTASIA_ADAPTED_DHARANIS, ...TIER5_TIBETAN_ADAPTED_DHARANIS);
  return out;
}

const ALL_CORPUS_ENTRIES = loadCorpusForSearchTests();

describe('Phase 2A Audit Fixes — DB23–DB30, Search Engine, Concordances, Bulei & Facets', () => {
  it('1. Siddhaṃ and Devanāgarī queries return full corpus hits via OR-group transcoding', () => {
    const omRes = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], '𑖌𑖼', 10);
    expect(omRes.totalCount).toBeGreaterThan(50);

    const gateRes = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], '𑖐𑖝𑖸', 10);
    expect(gateRes.totalCount).toBeGreaterThan(10);

    const prajnaRes = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], 'प्रज्ञापारमिता', 10);
    expect(prajnaRes.totalCount).toBeGreaterThan(100);

    const dharaniRes = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], 'धारणी', 10);
    expect(dharaniRes.totalCount).toBeGreaterThan(500);

    expect(getSearchSuggestions(ALL_CORPUS_ENTRIES, '𑖐𑖝𑖸', 8).length).toBeGreaterThan(0);
    expect(getSearchSuggestions(ALL_CORPUS_ENTRIES, 'प्रज्ञापारमिता', 8).length).toBeGreaterThan(0);
  });

  it('2. Short Taishō lookup (T251/T1060/T945), numeric boundary (Toh 507), runaway letter guard, karaṇīyametta, specialized12DbRecords & empty-verse deprioritization', () => {
    const t251 = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], 'T251', 20);
    expect(t251.totalCount).toBeGreaterThan(0);
    expect(t251.allHits.some((h) => /T08n0251/i.test(h.codeId) || /T08n0251/i.test(h.entry?.provenance.cbetaId || ''))).toBe(true);
    expect(t251.allHits.some((h) => /T79n251\d/i.test(h.codeId))).toBe(false);

    const t251Sug = getSearchSuggestions(ALL_CORPUS_ENTRIES, 'T251', 8, 'all', { preferDharaniDatabase: true });
    expect(t251Sug.some((s) => /T08n0251/i.test(s.taishoNo))).toBe(true);
    expect(t251Sug.some((s) => /T79n251\d/i.test(s.taishoNo))).toBe(false);

    const t1060 = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], 'T1060', 20);
    expect(t1060.allHits.some((h) => h.entry?.id === 'db25-K0294' || /T20n1060/i.test(h.codeId))).toBe(true);
    expect(t1060.totalCount).toBeGreaterThanOrEqual(2);

    const t945 = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], 'T945', 20);
    expect(t945.allHits.some((h) => h.entry?.provenance.databaseId === 'db25_koryo_tripitaka')).toBe(true);

    // Toh 507 must not match Toh 3507 / Toh 1507 via partial numeric substring
    const toh507 = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], 'Toh 507', 20);
    expect(toh507.allHits.some((h) => /507/.test(h.codeId))).toBe(true);
    expect(toh507.allHits.some((h) => /3507|1507/.test(h.codeId))).toBe(false);

    // Degenerate 5000-char run must NOT collapse to 'a' and match the entire corpus
    const runaway = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], 'a'.repeat(5000), 10);
    expect(runaway.totalCount).toBe(0);

    // Repeated-token DoS guard (T2-QRY-02): 480 duplicate tokens must deduplicate to 4 unique tokens and complete << 500ms
    const repeatedQuery = 'oṃ maṇi padme hūṃ '.repeat(120);
    const shortRes = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], 'oṃ maṇi padme hūṃ', 10);
    const tRepStart = performance.now();
    const repRes = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], repeatedQuery, 10);
    const repFiltered = filterDharanis(ALL_CORPUS_ENTRIES, {
      query: repeatedQuery,
      scope: 'all',
      categoryId: 'all',
      onlyBookmarked: false,
      bookmarkedIds: new Set(),
      sourceFilter: 'all',
    });
    const repMs = performance.now() - tRepStart;
    expect(repRes.totalCount).toBe(shortRes.totalCount);
    expect(repRes.totalCount).toBeGreaterThan(0);
    expect(repFiltered.length).toBe(shortRes.totalCount);
    expect(repMs).toBeLessThan(500);

    // Pāli Karaṇīyamettasutta colloquial search recalls kp9 / snp1.8
    const metta = searchAllByDatabase(ALL_CORPUS_ENTRIES, [], 'karaṇīyametta', 10);
    expect(metta.allHits.some((h) => h.entry?.id === 'db30-sc-kp9' || h.entry?.id === 'db30-sc-snp1_8')).toBe(true);

    // getSearchSuggestions('观音') does not crowd slots with empty-verse SAT-Zuzō pointers
    const guanyinSug = getSearchSuggestions(ALL_CORPUS_ENTRIES, '观音', 8, 'all', { preferDharaniDatabase: true });
    expect(guanyinSug.filter((s) => s.taishoNo.startsWith('SAT-Zuzō')).length).toBe(0);

    // specialized12DbRecords works for CJK literal queries both with litHay and with phonetic-only normHay fallback
    hydrateCloudSearchIndex({
      specialized12DbRecords: [
        {
          id: 'spec-test-phon-only',
          dbId: 'db1_fangshan',
          databaseNumber: 1,
          title: '独有冷门古咒甲',
          subtitle: 'phonetic-only legacy record',
          snippet: '独有冷门古咒甲',
          normHay: normalizeSearchText('独有冷门古咒甲'),
        },
        {
          id: 'spec-test-with-lit',
          dbId: 'db2_taisho_ext',
          databaseNumber: 2,
          title: '独有冷门古咒乙',
          subtitle: 'litHay record',
          snippet: '独有冷门古咒乙',
          normHay: normalizeSearchText('独有冷门古咒乙'),
          litHay: normalizeLiteralSearchText('独有冷门古咒乙'),
        },
      ],
    });
    const sugPhon = getSearchSuggestions([], '独有冷门古咒甲', 8);
    expect(sugPhon.some((s) => s.titleZh === '独有冷门古咒甲')).toBe(true);
    const sugLit = getSearchSuggestions([], '独有冷门古咒乙', 8);
    expect(sugLit.some((s) => s.titleZh === '独有冷门古咒乙')).toBe(true);
    hydrateCloudSearchIndex({ specialized12DbRecords: [] });
  });

  it('3. isSoleScriptureEntry rejects empty-verse pointers and matches Taishō suffixes case-insensitively', () => {
    const emptyPtr = {
      taishoNo: 'T18n0854',
      provenance: { cbetaId: 'T18n0854' },
      verses: [],
    } as unknown as DharaniEntry;
    expect(isSoleScriptureEntry(emptyPtr, 'T18n0854')).toBe(false);

    const withVerse = {
      taishoNo: 'T20n1057a',
      provenance: { cbetaId: 'T20n1057a' },
      verses: [{ id: 'v1' }],
    } as unknown as DharaniEntry;
    expect(isSoleScriptureEntry(withVerse, 'T20n1057A')).toBe(true);
    expect(isSoleScriptureEntry(withVerse, 'T20n1057a')).toBe(true);

    // Every DB23 Hōbōgirin pointer has verses: [] and must never hijack TaishoCanonExplorer
    const hbg854 = TIER5_EASTASIA_ADAPTED_DHARANIS.find((e) => e.id === 'db23-hbg-T854');
    expect(hbg854).toBeDefined();
    expect(isSoleScriptureEntry(hbg854!, 'T18n0854')).toBe(false);
  });

  it('4. DB25 Koryo Tripitaka Taishō IDs, translators, K0438 primaryTaisho & JSON↔TS parity', () => {
    const rawJson = JSON.parse(fs.readFileSync('public/data/tier5/db25_koryo_tripitaka.json', 'utf8'));
    expect(DB25_KORYO_TRIPITAKA_CORPUS).toEqual(rawJson);

    const byK = new Map(DB25_KORYO_TRIPITAKA_CORPUS.records.map((r) => [r.kId, r]));
    expect(byK.get('K0319')?.taishoIds[0]).toBe('T19n0971');
    expect(byK.get('K0321')?.taishoIds[0]).toBe('T19n0968');
    expect(byK.get('K0323')?.taishoIds[0]).toBe('T19n0967');
    expect(byK.get('K1160')?.taishoIds[0]).toBe('T20n1036');
    expect(byK.get('K0438')?.taishoIds[0]).toBe('T21n1393');
    expect(byK.get('K0448')?.translatorZh).toContain('玄奘');
    expect(byK.get('K1212')?.translatorZh).toContain('法賢');
    expect(DB25_KORYO_TRIPITAKA_CORPUS.records.filter((r) => r.translatorZh.includes('宋新'))).toHaveLength(0);

    const k321Entry = TIER5_EASTASIA_ADAPTED_DHARANIS.find((e) => e.id === 'db25-K0321')!;
    expect(k321Entry.provenance.cbetaId).toBe('T19n0968');
    expect(resolveEntryBulei(k321Entry)).toBe('mikkyo');

    const k1160Entry = TIER5_EASTASIA_ADAPTED_DHARANIS.find((e) => e.id === 'db25-K1160')!;
    expect(k1160Entry.provenance.cbetaId).toBe('T20n1036');
  });

  it('5. DB23 Hōbōgirin 12 restored titles, T1113app/T1361app canonicalization & JSON↔TS parity', () => {
    const rawJson = JSON.parse(fs.readFileSync('public/data/tier5/db23_hobogirin.json', 'utf8'));
    expect(DB23_HOBOGIRIN_CORPUS).toEqual(rawJson);

    const byId = new Map(DB23_HOBOGIRIN_CORPUS.records.map((r) => [r.id, r]));
    expect(byId.get('T1159A')?.titleZh).toBe('地藏大道心驅策法');
    expect(byId.get('T1330')?.titleZh).toBe('囉嚩拏説救療小兒疾病經');
    expect(byId.get('T2399')?.titleZh).toBe('三密抄料簡');
    expect(byId.get('T2440')?.titleZh).toBe('大經要義抄註解');
    expect(byId.get('T175')?.titleZh).toBe('睒子經');
    expect(byId.get('T214')?.titleZh).toBe('猘狗經');
    expect(byId.get('T1547')?.titleZh).toBe('鞞婆沙論');
    expect(byId.get('T1683')?.titleZh).toBe('揵穉梵讃');
    expect(byId.get('T2205')?.titleZh).toBe('華嚴演義鈔纂釋');
    expect(byId.get('T2214')?.titleZh).toBe('大日經疏妙印鈔口傳');
    expect(byId.get('T2283')?.titleZh).toBe('起信論鈔出');
    expect(byId.get('T2620')?.titleZh).toBe('選擇密要決');

    const app1 = TIER5_EASTASIA_ADAPTED_DHARANIS.find((e) => e.id === 'db23-hbg-T1113app')!;
    const app2 = TIER5_EASTASIA_ADAPTED_DHARANIS.find((e) => e.id === 'db23-hbg-T1361app')!;
    expect(app1.provenance.cbetaId).toBe('T20n1113app');
    expect(app2.provenance.cbetaId).toBe('T21n1361app');
  });

  it('6. DB26/DB27/DB28/DB29 clean Tibetan Unicode, Kangyur D1108 label, Unicode bīja lookarounds, DB27 URL encoding, DB29 sf68 spacing & JSON↔TS parity', () => {
    expect(DB26_BDRC_OPENPECHA_PART_1).toEqual(
      JSON.parse(fs.readFileSync('public/data/tier5/db26_bdrc_openpecha_p1.json', 'utf8'))
    );
    expect(DB26_BDRC_OPENPECHA_PART_2).toEqual(
      JSON.parse(fs.readFileSync('public/data/tier5/db26_bdrc_openpecha_p2.json', 'utf8'))
    );
    expect(DB28_LOTSAWA_HOUSE_PART_0).toEqual(
      JSON.parse(fs.readFileSync('public/data/tier5/db28_lotsawa_house.json', 'utf8'))
    );

    // Kangyur D1108 accurately labeled Kangyur (not Tengyur)
    const d1108 = TIER5_TIBETAN_ADAPTED_DHARANIS.find((e) => e.id === 'db26-tengyur-D1108')!;
    expect(d1108.titleZh).toContain('德格甘珠尔');
    expect(d1108.titleEnglish).toContain('Derge Kangyur');
    expect(d1108.titleZh).not.toContain('丹珠尔');

    // Unicode lookaround bīja inference works for hūṃ & hrīḥ (no longer stuck on 'oṃ')
    const db26Bijas = new Set(
      TIER5_TIBETAN_ADAPTED_DHARANIS
        .filter((e) => e.provenance.databaseId === 'db26_bdrc_openpecha' && e.bijaIast)
        .map((e) => e.bijaIast)
    );
    expect(db26Bijas.has('hūṃ')).toBe(true);
    expect(db26Bijas.has('hrīḥ')).toBe(true);

    // Zero malformed Tibetan Unicode stacks in DB26 & DB28
    const badTibRe = /[A-Za-z0-9_*][\u0F71-\u0F84]|་[\u0F71-\u0F84]|([\u0F72\u0F74\u0F7B\u0F7D\u0F7E\u0F80\u0F82\u0F83])\1|དང་ཿ/;
    for (const e of TIER5_TIBETAN_ADAPTED_DHARANIS) {
      if (e.provenance.databaseId === 'db26_bdrc_openpecha' || e.provenance.databaseId === 'db28_lotsawa_house') {
        expect(badTibRe.test(e.provenance.rawSnippet || ''), `malformed Tibetan in ${e.id} rawSnippet`).toBe(false);
        for (const v of e.verses) {
          expect(badTibRe.test(v.diplomaticOriginal || ''), `malformed Tibetan in ${e.id} ${v.id}`).toBe(false);
        }
      }
    }

    // DB27 apostrophe percent-encoded
    const bis2 = TIER5_TIBETAN_ADAPTED_DHARANIS.find((e) => e.id === 'db27-otdo-insc__Bis2')!;
    expect(bis2.provenance.cbetaOnlineUrl).toContain('%27');
    expect(bis2.provenance.cbetaOnlineUrl).not.toContain("'");
    expect(bis2.provenance.gretilRawUrl).toContain('%27');
    expect(bis2.provenance.gretilRawUrl).not.toContain("'");

    // DB29 sf68 spacing fixed in BOTH JSON and TS PartSf1
    const rawDb29 = JSON.parse(fs.readFileSync('public/data/tier5/db29_turfan_silkroad.json', 'utf8'));
    const sf68Json = rawDb29.turfanSfRecords.find((r: { id: string }) => r.id === 'db29-sc-sf68');
    const sf68Ts = DB29_TURFAN_SF_PART_1.find((r) => r.id === 'db29-sc-sf68')!;
    expect(sf68Ts).toEqual(sf68Json);
    const sf68All = sf68Ts.verses.map((v) => v.iast).join(' ');
    expect(sf68All).not.toContain('prāptavyaṃprāpnuyāt');
    expect(sf68All).not.toContain('prāptavyanprāpnuyāt');
    expect(sf68All).not.toContain('ārabdhavīryeṇaprāptavyaṃ');
    expect(sf68All).toContain('prāptavyaṃ prāpnuyāt');
  });

  it('7. Canonical concordance, concordanceEngine & smartDirectoryFacets scholarly accuracy', () => {
    // canonicalConcordance.ts
    const byId = new Map(CANONICAL_SEARCH_CLUSTERS.map((c) => [c.id, c]));
    expect(byId.get('vajravidarana')?.canonIds).toEqual(['T21n1417']);
    expect(byId.get('kurukulla')?.canonIds).toEqual([]);
    expect(byId.get('saptabuddha_miezui')?.canonIds).toEqual(['T21n1339']);
    expect(byId.get('sitatapatra_surangama')?.entryIds).not.toContain('db1-fangshan-F28n1071_pF28p0006a1301');
    expect(normalizeConcordanceLiteral('(大悲咒)')).toBe('大悲咒');
    expect(normalizeConcordanceLiteral('【心经】')).toBe('心经');
    expect(normalizeConcordanceLiteral('《金刚经》')).toBe('金刚经');

    // concordanceEngine.ts
    expect(resolveCanonicalConcordance('T18n0901').matchedClusters.map((c) => c.clusterId)).toContain('cluster_01_prajnaparamitahrdaya');
    expect(resolveCanonicalConcordance('T19n0901').status).toBe('not_found');
    expect(resolveCanonicalConcordance('Toh 522').matchedClusters.map((c) => c.clusterId)).toContain('cluster_13_jnanolka_d848');
    expect(resolveCanonicalConcordance('Toh 521').matchedClusters.map((c) => c.clusterId)).not.toContain('cluster_13_jnanolka_d848');
    expect(resolveCanonicalConcordance('Toh 691').matchedClusters.map((c) => c.clusterId)).toContain('cluster_07_nilakantha');
    expect(resolveCanonicalConcordance('Toh 686').matchedClusters.map((c) => c.clusterId)).not.toContain('cluster_07_nilakantha');
    expect(resolveCanonicalConcordance('Toh 988').matchedClusters.map((c) => c.clusterId)).toContain('cluster_10_marici');
    expect(resolveCanonicalConcordance('Toh 965').matchedClusters.map((c) => c.clusterId)).not.toContain('cluster_10_marici');
    expect(resolveCanonicalConcordance('Toh 959').matchedClusters.map((c) => c.clusterId)).not.toContain('cluster_04_vasudhara');
    expect(resolveCanonicalConcordance('Toh 563').matchedClusters.map((c) => c.clusterId)).toContain('cluster_12_pancaraksha_mahapratisara');
    expect(resolveCanonicalConcordance('a').status).toBe('not_found');
    expect(resolveCanonicalConcordance('1').status).toBe('not_found');
    const c15 = CONCORDANCE_CLUSTERS.find((c) => c.clusterId === 'cluster_15_suvarnaprabhasottama')!;
    expect(c15.witnessSummary.some((w) => w.recordId === 'T16n0665' && w.label.includes('金光明最勝王經'))).toBe(true);

    // smartDirectoryFacets.ts: DB30 Jātaka tags + DB23/26 labels + CANON_BULEI_FAMILY_META
    const db30Pool = ALL_CORPUS_ENTRIES.filter((e) => e.provenance.databaseId === 'db30_suttacentral_paritta');
    const db30Facets = buildDirectorySmartFacets({ entries: db30Pool, activeDatabaseId: 'db30_suttacentral_paritta' });
    expect(db30Facets.tagsByEntryId.get('db30-sc-ja35')?.some((t) => t.id === 'collection:db30-ja')).toBe(true);
    expect(db30Facets.tagsByEntryId.get('db30-sc-ja159')?.some((t) => t.id === 'collection:db30-ja')).toBe(true);

    const db23Pool = TIER5_EASTASIA_ADAPTED_DHARANIS.filter((e) => e.provenance.databaseId === 'db23_sat_iconography_hbg');
    const db23Facets = buildDirectorySmartFacets({ entries: db23Pool, activeDatabaseId: 'db23_sat_iconography_hbg' });
    expect(db23Facets.tagById.get('collection:db23-zuzo')?.subLabel).toContain('20,691');

    const db26Pool = TIER5_TIBETAN_ADAPTED_DHARANIS.filter((e) => e.provenance.databaseId === 'db26_bdrc_openpecha');
    const db26Facets = buildDirectorySmartFacets({ entries: db26Pool, activeDatabaseId: 'db26_bdrc_openpecha' });
    expect(db26Facets.tagById.get('collection:db26-tengyur')?.subLabel).toBe('D1109–D3785');
    expect(db26Facets.tagsByEntryId.get('db26-tengyur-D1108')?.some((t) => t.id === 'collection:db26-kangyur-1108')).toBe(true);

    // CANON_BULEI_FAMILY_META preserves dunhuang-extra and abhidharma
    const sampleCanon: CanonCatalogItem[] = [
      { id: 'T85n2880', collection: 'T', vol: 'T85', title: '千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經', byline: '敦煌古逸', chars: 3000, dharani: 1 },
      { id: 'T29n1558', collection: 'T', vol: 'T29', title: '阿毘達磨俱舍論', byline: '唐 玄奘譯', chars: 200000, dharani: 0 },
      { id: 'T32n1666', collection: 'T', vol: 'T32', title: '大乘起信論', byline: '梁 真諦譯', chars: 12000, dharani: 0 },
    ];
    const canonFacets = buildCanonCatalogSmartFacets(sampleCanon);
    expect(canonFacets.tagById.get('family:canon-dunhuang-extra')?.count).toBe(1);
    expect(canonFacets.tagById.get('family:canon-abhidharma')?.count).toBe(1);
    expect(canonFacets.tagById.get('family:canon-sastra-samnipata')?.count).toBe(1);
  });

  it('8. cbetaBulei.ts, cjkFold.ts variants, and legacy src/core/searchEngine.ts CJK folding', () => {
    // cjkFold.ts 4 extra Buddhist variant pairs
    expect(foldCjkVariant('蔵')).toBe(foldCjkVariant('藏'));
    expect(foldCjkVariant('徳')).toBe(foldCjkVariant('德'));
    expect(foldCjkVariant('錄')).toBe(foldCjkVariant('录'));
    expect(foldCjkVariant('罥')).toBe(foldCjkVariant('羂'));

    // cbetaBulei.ts Simplified-Chinese + Vol 84/55/33-46/80-83 + dead branch fix
    expect(resolveCanonIdBulei('GRETIL-bsu054', '圣大护明陀罗尼经梵本')).toBe('mikkyo');
    expect(resolveCanonIdBulei('T84n2682', '往生要集')).toBe('pureland');
    expect(resolveCanonIdBulei('T84n2688', '立正安國論')).toBe('lotus');
    expect(resolveCanonIdBulei('T84n2701', '梵字悉曇字母釋義')).toBe('encyclopedia');
    expect(resolveCanonIdBulei('T55n2145', '出三藏記集')).toBe('history');
    expect(resolveCanonIdBulei('T82n2582', '正法眼藏')).toBe('chan');
    expect(resolveCanonIdBulei('T83n2608', '選擇本願念佛集')).toBe('pureland');
    expect(resolveCanonIdBulei('X99n0001', '勝鬘經寶窟')).toBe('ratnakuta');

    // All 28 DB30 Pāli Paritta entries classified cleanly (ja35/ja159 -> jataka, other 26 -> agama)
    const db30Entries = ALL_CORPUS_ENTRIES.filter((e) => e.provenance.databaseId === 'db30_suttacentral_paritta');
    expect(db30Entries).toHaveLength(28);
    for (const e of db30Entries) {
      const b = resolveEntryBulei(e);
      if (e.id === 'db30-sc-ja35' || e.id === 'db30-sc-ja159') {
        expect(b, e.id).toBe('jataka');
      } else {
        expect(b, e.id).toBe('agama');
      }
    }

    // Legacy src/core/searchEngine.ts folds Simplified <-> Traditional CJK
    const legacySimp = legacySearchAllDatabases('观音', { limit: 20 });
    const legacyTrad = legacySearchAllDatabases('觀音', { limit: 20 });
    expect(legacySimp.length).toBeGreaterThan(0);
    expect(legacySimp.length).toBe(legacyTrad.length);
  });
});
