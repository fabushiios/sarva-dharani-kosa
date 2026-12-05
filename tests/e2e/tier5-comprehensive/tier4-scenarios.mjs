/**
 * tests/e2e/tier5-comprehensive/tier4-scenarios.mjs
 *
 * Tier 4: Real-World End-to-End Scholarly Application Scenarios
 *  - `T4-RW-00` (`baseline: true`): Flagship Baseline Scholarly Workflow
 *  - `T4-RW-01`..`T4-RW-12` (`baseline: false`): 12 Comprehensive Tier 5 + Cat V Scholarly Workflows
 * Total: 13 multi-step offline workflows covering 100% of F1–F26, zero stubs.
 */

import assert from 'node:assert/strict';
import {
  BMP_COMPAT_RE,
  BYTE_LIMITS,
  CANONICAL_28_PARITTA_UIDS,
  DB9_BASELINE_CONCORDANCE_STATS,
  FANQIE_TONE_LEAK_RE,
  NOTO_SANS_SIDDHAM_VALID_RE,
  TIBETAN_EWTS_LEAK_RE,
  TIER5_PROVENANCE_PLACEHOLDER_RE,
  VALID_IAST_VERSE_RE,
  createCleanCbetaProbeEntry,
  entryTextBlob,
  findEntriesMatching,
} from './harness.mjs';

function assertPureSanskritAndSiddham(entry, sktTr, coreTr, lexMod) {
  let verifiedVerses = 0;
  for (const v of entry.verses || []) {
    if (!v.iast || v.iast.trim().length === 0) continue;
    verifiedVerses++;
    assert.ok(VALID_IAST_VERSE_RE.test(v.iast), `Invalid IAST in ${entry.id}/${v.id}: ${v.iast.slice(0, 70)}`);
    const s1 = sktTr.iastToSiddham(v.iast);
    const s2 = coreTr.iastToSiddhamUnicode(v.iast);
    assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(s1), `iastToSiddham failed on ${entry.id}/${v.id}`);
    assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(s2), `iastToSiddhamUnicode failed on ${entry.id}/${v.id}`);
    assert.ok(!lexMod.isProvenancePlaceholderMeaning(v.meaningZh || '') && !TIER5_PROVENANCE_PLACEHOLDER_RE.test(v.meaningZh || ''), `Placeholder meaningZh on ${entry.id}/${v.id}`);
    assert.ok(!lexMod.isProvenancePlaceholderMeaning(v.meaningEn || '') && !TIER5_PROVENANCE_PLACEHOLDER_RE.test(v.meaningEn || ''), `Placeholder meaningEn on ${entry.id}/${v.id}`);
  }
  assert.ok(verifiedVerses >= 1, `Expected >= 1 verified Sanskrit verse in ${entry.id}`);
}

function assertHostsAllowed(hosts, proxy, contextLabel) {
  for (const h of hosts) {
    assert.ok(
      proxy.viteSet.has(h) && proxy.cfSet.has(h),
      `[${contextLabel}] Required viewer host "${h}" missing from dual CORS proxy allowlists`
    );
  }
}

export const TIER4_TESTS = [
  // =========================================================================
  // BASELINE FLAGSHIP WORKFLOW (`T4-RW-00`, `baseline: true`)
  // =========================================================================
  {
    id: 'T4-RW-00',
    tier: 4,
    features: ['F22', 'F23', 'F24', 'F25', 'F26'],
    baseline: true,
    title: 'Baseline Flagship Scholarly Workflow: Uṣṇīṣavijayā + Tārā + Arapacana end-to-end across shards, Siddhaṃ, wiki-links, sources, SSR & proxies',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const hubMod = await ctx.loadTargetModule('src/components/DatabaseHubExplorer.tsx');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: Cross-DB baseline search across Uṣṇīṣavijayā, Tārā, Arapacana
      const uRes = searchMod.searchAllByDatabase(entries, [], 'Uṣṇīṣavijayā');
      assert.ok(uRes.databaseCounts.length >= 6, `Expected Uṣṇīṣavijayā across >= 6 DBs, got ${uRes.databaseCounts.length}`);
      const tRes = searchMod.searchAllByDatabase(entries, [], 'Tārā');
      assert.ok(tRes.databaseCounts.length >= 8, `Expected Tārā across >= 8 DBs, got ${tRes.databaseCounts.length}`);
      const aRes = searchMod.searchAllByDatabase(entries, [], 'Arapacana');
      assert.ok((aRes.byDatabase.get('db2_taisho_ext')?.length || 0) >= 1 && (aRes.byDatabase.get('db15_shingon_visiblemantra')?.length || 0) >= 1);

      // Step 2: Siddhaṃ + provenance + non-placeholder translations on authoritative DB13 Uṣṇīṣavijayā
      const usnisa = entries.find((e) => e.id === 'db13-taisho-sd-T19n0974B_tt_1');
      assert.ok(usnisa, 'Missing authoritative db13-taisho-sd-T19n0974B_tt_1');
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(usnisa), true);
      assertPureSanskritAndSiddham(usnisa, sktTr, coreTr, lexMod);

      // Step 3: Obsidian bidirectional link between Fangshan & Sanskrit Uṣṇīṣavijayā
      const fangshan = entries.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0019a1301');
      assert.ok(fangshan, 'Missing db1-fangshan-F28n1071_pF28p0019a1301');
      const fwd = wikiMod.findSanskritLinksForEntry(fangshan, entries, 6);
      assert.ok(fwd.length >= 1 && fwd.every((l) => provMod.hasEntryCompleteOriginalSanskrit(l.targetEntry)));

      // Step 4: Own-DB source classification & dual CORS proxy lockstep
      const refs = srcMod.collectEntrySources(fangshan);
      assert.ok(refs.length >= 1 && refs[0].exists);
      assert.equal(proxy.identical, true, 'CORS proxy allowlist drift');

      // Step 5: DatabaseHubExplorer SSR
      const html = await ctx.renderComponentStatic(hubMod.DatabaseHubExplorer, {});
      assert.ok(html.includes('DB1') && html.includes('DB16'));
    },
  },

  // =========================================================================
  // 12 TIER 5 + CATEGORY V REAL-WORLD SCHOLARLY WORKFLOWS (`T4-RW-01`..`12`)
  // =========================================================================
  {
    id: 'T4-RW-01',
    tier: 4,
    features: ['F1', 'F2', 'F8', 'F12', 'F14', 'F15', 'F21', 'F24'],
    baseline: false,
    title: 'Comparative Philologist — Uṣṇīṣavijayā Cross-Canonical Study (Fangshan/DB13/DB16/DB9/NGMCP/OTDO Pt_0366/Lotsawa/Koryŏ/Hōbōgirin)',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: Cross-tier search
      const res = searchMod.searchAllByDatabase(entries, [], 'Uṣṇīṣavijayā');
      const dbs = new Set(res.databaseCounts.map((d) => d.dbId));
      assert.ok(dbs.size >= 8, `Expected Uṣṇīṣavijayā across >= 8 DBs, got ${dbs.size}`);
      for (const req of ['db4_84000', 'db9_rkts']) {
        assert.ok(dbs.has(req), `Missing ${req} in Uṣṇīṣavijayā search`);
      }
      assert.ok((searchMod.searchAllByDatabase(entries, [], '尊勝').byDatabase.get('db1_fangshan')?.length || 0) >= 1, 'Missing db1_fangshan 尊勝 witness');

      // Step 2: Multi-script provenance & purity across Sanskrit, Old Tibetan Pt_0366, and Koryŏ
      const usnisa = entries.find((e) => e.id === 'db13-taisho-sd-T19n0974B_tt_1');
      assert.ok(usnisa);
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(usnisa), true);
      assertPureSanskritAndSiddham(usnisa, sktTr, coreTr, lexMod);

      const pt0366 = findEntriesMatching(entries, 'db27_otdo_dunhuang', /Pt[_-]?0366/i)[0];
      assert.ok(pt0366, 'Missing OTDO Pt_0366 Uṣṇīṣavijayā/Durgatipariśodhana witness');
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(pt0366), false);
      assert.ok((pt0366.verses || []).every((v) => !v.iast || !TIBETAN_EWTS_LEAK_RE.test(v.iast)));

      const koryo = entries.find((e) => e.provenance?.databaseId === 'db25_koryo_tripitaka');
      assert.ok(koryo, 'Missing db25_koryo_tripitaka witness');
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(koryo), false);

      const ngmcp = entries.find((e) => e.provenance?.databaseId === 'db18_ngmcp' && (e.verses || []).some((v) => v.iast));
      assert.ok(ngmcp, 'Missing db18_ngmcp Sanskrit witness');
      assertPureSanskritAndSiddham(ngmcp, sktTr, coreTr, lexMod);

      // Step 3: Native sources & dual proxy hosts
      for (const w of [pt0366, koryo, ngmcp]) {
        const refs = srcMod.collectEntrySources(w);
        assert.ok(refs.length >= 1 && refs[0].exists && refs[0].role === 'database-original');
      }
      assertHostsAllowed(['catalogue.ngmcp.uni-hamburg.de', 'otdo.aa-ken.jp', 'www.lotsawahouse.org', 'kabc.dongguk.edu'], proxy, 'T4-RW-01');

      // Step 4: Bidirectional Obsidian graph backlink to T19n0967
      const back = wikiMod.findBacklinksForSanskritEntry(
        usnisa,
        entries,
        [{ id: 'T19n0967', collection: 'T', vol: 'T19', title: '佛頂尊勝陀羅尼經', byline: '佛陀波利譯', chars: 4000, dharani: 1 }],
        8
      );
      assert.ok(back.some((b) => b.codeId === 'T19n0967'), 'Uṣṇīṣavijayā backlinks missing T19n0967');
    },
  },
  {
    id: 'T4-RW-02',
    tier: 4,
    features: ['F3', 'F15', 'F18', 'F20', 'F21', 'F24'],
    baseline: false,
    title: 'Silk Road Manuscript Specialist — Aparimitāyuḥ Manuscript & Silk Road Trail (UTokyo MS 0004–0007 + TITUS + Lotsawa + rKTs + Kanripo)',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const cat5Mod = await ctx.loadTargetModule('src/data/kosa-corpus/category5-deep-expansion-adapter.ts');
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: Cat V DB14 UTokyo regex fix recovered MS 0004–0007
      const catalog525 = cat5Mod.CAT5_DB14_FULL_CATALOG_525 || [];
      assert.equal(catalog525.length, 525, 'CAT5_DB14_FULL_CATALOG_525 must be 525');
      for (const num of ['0004', '0005', '0006', '0007']) {
        assert.ok(catalog525.some((c) => `${c.msId} ${c.slug}`.includes(num)), `MS ${num} missing from 525 catalog`);
      }
      const aparMs = findEntriesMatching(entries, 'db14_utokyo_skt', /MS\s*000[4-7]|000[4-7].*aparimitāyu/i)[0];
      assert.ok(aparMs, 'Recovered Aparimitāyuḥ MS 0004–0007 missing from compiled shards');
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(aparMs), true);
      assertPureSanskritAndSiddham(aparMs, sktTr, coreTr, lexMod);
      assert.equal(srcMod.collectEntrySources(aparMs)[0]?.kind, 'utokyo-skt-iiif');

      // Step 2: TITUS witness hygiene (zero U+02B0 ʰ or backslash daṇḍa)
      const db19 = entries.filter((e) => e.provenance?.databaseId === 'db19_titus_cetom');
      assert.ok(db19.length >= 10, 'Missing db19_titus_cetom witnesses');
      for (const e of db19) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.ok(!v.iast.includes('\u02B0') && !v.iast.includes('\\'), `Uncleaned TITUS glyph in ${e.id}/${v.id}`);
        }
      }

      // Step 3: Lotsawa House + rKTs + Cat V Kanripo
      const lotsawa = entries.filter((e) => e.provenance?.databaseId === 'db28_lotsawa_house');
      assert.ok(lotsawa.length >= 10, 'Missing db28_lotsawa_house entries');
      assert.ok(entries.some((e) => e.id.startsWith('cat5-db9-')), 'Missing Cat V DB9 entries');
      const cat5Kr = entries.find((e) => e.id.startsWith('cat5-db13-'));
      assert.ok(cat5Kr && !provMod.hasEntryCompleteOriginalSanskrit(cat5Kr), 'Cat V DB13 Kanripo must be strictly Chinese-only');

      // Step 4: Cross-tradition search & proxy hosts
      const res = searchMod.searchAllByDatabase(entries, [], 'Aparimitāyuḥ');
      assert.ok(res.databaseCounts.length >= 4, `Expected Aparimitāyuḥ across >= 4 DBs, got ${res.databaseCounts.length}`);
      assertHostsAllowed(['dzkimgs.l.u-tokyo.ac.jp', 'titus.uni-frankfurt.de', 'www.lotsawahouse.org', 'raw.githubusercontent.com'], proxy, 'T4-RW-02');
    },
  },
  {
    id: 'T4-RW-03',
    tier: 4,
    features: ['F1', 'F2', 'F7', 'F15', 'F19', 'F24'],
    baseline: false,
    title: 'Vajrayāna Ritualist — Tārā Tantric Sādhana & Praise Comparative Study (Sādhanamālā + Lotsawa + NGMCP + Cat V DB16 + SAT Zuzō)',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: Unified search across >= 10 DBs
      const taraSearch = searchMod.searchAllByDatabase(entries, [], 'Tārā');
      const dbs = new Set(taraSearch.databaseCounts.map((d) => d.dbId));
      assert.ok(dbs.size >= 10, `Expected Tārā across >= 10 DBs, got ${dbs.size}`);
      for (const req of ['db17_sadhanamala', 'db28_lotsawa_house', 'db18_ngmcp', 'db16_sanskrit_tantra_ext']) {
        assert.ok(dbs.has(req), `Tārā search missing ${req}`);
      }
      assert.ok((taraSearch.byDatabase.get('db16_sanskrit_tantra_ext')?.length || 0) >= 2, 'Cat V DB16 Tārā expansion expected');

      // Step 2: Sādhanamālā & Lotsawa hygiene
      const smTara = findEntriesMatching(entries, 'db17_sadhanamala', /tārā|tara/i)[0];
      assert.ok(smTara, 'Missing Tārā sādhana in db17_sadhanamala');
      assertPureSanskritAndSiddham(smTara, sktTr, coreTr, lexMod);
      for (const v of smTara.verses || []) {
        assert.ok(!/[&\[\]]/.test(v.iast || ''), `Uncleaned Sādhanamālā glyph in ${smTara.id}/${v.id}`);
      }

      const lotsawaTara = findEntriesMatching(entries, 'db28_lotsawa_house', /tārā|tara/i)[0];
      assert.ok(lotsawaTara, 'Missing Tārā entry in db28_lotsawa_house');
      assert.match(entryTextBlob(lotsawaTara), /[\u0F00-\u0FFF]/, 'Lotsawa Tārā missing Tibetan Unicode');

      // Step 3: SAT Zuzō zero fabricated Sanskrit + NGMCP witness
      const satZuzo = entries.find(
        (e) =>
          e.provenance?.databaseId === 'db23_sat_iconography_hbg' &&
          !/(?:^|-)hbg(?:-|$)|hobogirin|hōbōgirin|hobotei/i.test(e.id) &&
          /(?:zuzo|圖像|图像)/i.test(`${e.id} ${e.titleZh || ''} ${e.sutraSourceZh || ''}`)
      );
      assert.ok(satZuzo, 'Missing SAT Zuzō entry in db23_sat_iconography_hbg');
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(satZuzo), false);

      // Step 4: T20n1108A forward wiki-links + native sources + proxy
      const probe = createCleanCbetaProbeEntry('T20n1108A', '聖救度佛母二十一種禮讚經');
      const links = wikiMod.findSanskritLinksForEntry(probe, entries, 6);
      assert.ok(links.length >= 1 && links.every((l) => provMod.hasEntryCompleteOriginalSanskrit(l.targetEntry)));
      for (const w of [smTara, lotsawaTara, satZuzo]) {
        assert.equal(srcMod.collectEntrySources(w)[0]?.role, 'database-original');
      }
      assertHostsAllowed(['www.lotsawahouse.org', 'catalogue.ngmcp.uni-hamburg.de', 'dzkimgs.l.u-tokyo.ac.jp'], proxy, 'T4-RW-03');
    },
  },
  {
    id: 'T4-RW-04',
    tier: 4,
    features: ['F3', 'F6', 'F8', 'F12', 'F13', 'F24'],
    baseline: false,
    title: 'Transmission Historian — Avalokiteśvara / Hayagrīva / Ekādaśamukha Gilgit-to-East-Asia Lineage (TITUS + SanskritDocuments + Tengyur + Koryŏ + Hōbōgirin)',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: TITUS Gilgit Ekādaśamukha / Hayagrīvavidyā
      const titusGilgit = findEntriesMatching(entries, 'db19_titus_cetom', /ekādaśamukha|ekadasa|hayagrīva|hayagriv/i);
      assert.ok(titusGilgit.length >= 1, 'Missing TITUS Gilgit Ekādaśamukha / Hayagrīvavidyā witness');
      assertPureSanskritAndSiddham(titusGilgit[0], sktTr, coreTr, lexMod);
      for (const v of titusGilgit[0].verses || []) {
        assert.ok(!/[\u02B0\\]/.test(v.iast || ''), 'TITUS aspirate or backslash leak');
      }

      // Step 2: SanskritDocuments deduplicated & Hindu-filtered
      const sdEntries = entries.filter((e) => e.provenance?.databaseId === 'db22_sanskritdocuments');
      assert.ok(sdEntries.length >= 8, `Expected >= 8 unique DSBC-deduplicated db22_sanskritdocuments entries, got ${sdEntries.length}`);
      const sdIastVerses = sdEntries.reduce(
        (sum, e) => sum + (e.verses || []).filter((v) => v.iast && v.iast.trim().length > 0).length,
        0
      );
      assert.ok(sdIastVerses >= 100, `Expected >= 100 extracted IAST verses in db22_sanskritdocuments, got ${sdIastVerses}`);
      const sdSample = sdEntries.find((e) => (e.verses || []).some((v) => v.iast));
      assert.ok(sdSample);
      assertPureSanskritAndSiddham(sdSample, sktTr, coreTr, lexMod);

      // Step 3: Tengyur, Koryŏ & Hōbōgirin witnesses
      assert.ok(entries.some((e) => e.provenance?.databaseId === 'db26_bdrc_openpecha'), 'Missing db26 Tengyur');
      const koryo = entries.find((e) => e.provenance?.databaseId === 'db25_koryo_tripitaka');
      assert.ok(koryo && !provMod.hasEntryCompleteOriginalSanskrit(koryo));
      assert.ok(findEntriesMatching(entries, 'db23_sat_iconography_hbg', /hobogirin|hōbōgirin|hobotei|法宝义林|法寶義林/i).length >= 1);

      // Step 4: T20n1070 forward link + dual proxy hosts
      const t1070 = createCleanCbetaProbeEntry('T20n1070', '佛說十一面觀世音神咒經');
      const links = wikiMod.findSanskritLinksForEntry(t1070, entries, 6);
      assert.ok(links.length >= 1 && links.every((l) => provMod.hasEntryCompleteOriginalSanskrit(l.targetEntry)));
      assertHostsAllowed(['titus.uni-frankfurt.de', 'sanskritdocuments.org', 'kabc.dongguk.edu', 'tripitaka.l.u-tokyo.ac.jp'], proxy, 'T4-RW-04');
    },
  },
  {
    id: 'T4-RW-05',
    tier: 4,
    features: ['F5', 'F24'],
    baseline: false,
    title: 'Early Buddhist Epigrapher — Arapacana Early Gāndhārī CKM 268 & Script-Isolation Verification',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: Locate CKM 268 Bajaur 5 Arapacana
      const db21 = entries.filter((e) => e.provenance?.databaseId === 'db21_gandhari');
      assert.ok(db21.length >= 5, 'Missing db21_gandhari entries');
      const ckm268 = findEntriesMatching(db21, 'db21_gandhari', /CKM\s*0?268|Bajaur\s*5|arapacana/i)[0];
      assert.ok(ckm268, 'Missing flagship CKM 268 Arapacana witness');

      // Step 2: Strict pgd script-isolation audit across ALL db21 entries
      for (const e of db21) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.ok(!/[\u0331\u0301]|s̱|g̱|ṭ́|ḏ|\(\*|\[\.\.\.\]/.test(v.iast), `Gāndhārī pgd diacritic leaked into verse.iast of ${e.id}/${v.id}`);
        }
        if ((e.verses || []).every((v) => !v.iast || v.iast.trim() === '')) {
          assert.equal(provMod.hasEntryCompleteOriginalSanskrit(e), false);
        }
      }

      // Step 3: Cross-canonical Arapacana search unites DB21 + DB2 + DB15 + Curated
      const res = searchMod.searchAllByDatabase(entries, [], 'Arapacana');
      assert.ok((res.byDatabase.get('db21_gandhari')?.length || 0) >= 1, 'Arapacana search missed db21_gandhari');
      assert.ok((res.byDatabase.get('db2_taisho_ext')?.length || 0) >= 1, 'Arapacana search missed db2_taisho_ext');
      assert.ok((res.byDatabase.get('db15_shingon_visiblemantra')?.length || 0) >= 1, 'Arapacana search missed db15_shingon_visiblemantra');

      // Step 4: Native viewer source & proxy
      const refs = srcMod.collectEntrySources(ckm268);
      assert.ok(refs.length >= 1 && refs[0].role === 'database-original');
      assertHostsAllowed(['gandhari.org'], proxy, 'T4-RW-05');
    },
  },
  {
    id: 'T4-RW-06',
    tier: 4,
    features: ['F17', 'F23', 'F24'],
    baseline: false,
    title: 'Theravāda Liturgist — Ratana (kp6/snp2.1) & Karaṇīya Mettā (kp9/snp1.8) 28/28 Pali Paritta Recitation Study',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: All 28/28 canonical Parittas present
      const db30 = entries.filter((e) => e.provenance?.databaseId === 'db30_suttacentral_paritta');
      assert.ok(db30.length >= 28, `Expected >= 28 Parittas, got ${db30.length}`);
      for (const uid of CANONICAL_28_PARITTA_UIDS) {
        const re = new RegExp(`(?:^|[^a-z0-9])${uid.replace('.', '\\.')}(?:$|[^0-9])`, 'i');
        assert.ok(db30.some((e) => re.test(entryTextBlob(e))), `Missing canonical Paritta UID ${uid}`);
      }

      // Step 2: Deep check Ratana (kp6/snp2.1) & Karaṇīya Mettā (kp9/snp1.8)
      const ratana = findEntriesMatching(db30, 'db30_suttacentral_paritta', /\b(?:kp6|snp2\.1|yānīdha\s+bhūtāni)\b/i)[0];
      const metta = findEntriesMatching(db30, 'db30_suttacentral_paritta', /\b(?:kp9|snp1\.8|karaṇīyamatthakusalena)\b/i)[0];
      assert.ok(ratana, 'Missing Ratana Sutta (kp6/snp2.1)');
      assert.ok(metta, 'Missing Karaṇīya Mettā Sutta (kp9/snp1.8)');

      // Step 3: Pali-safe IAST + dual-engine 92-codepoint NotoSansSiddham + authentic Sujato En & Zh
      for (const sutta of [ratana, metta]) {
        assertPureSanskritAndSiddham(sutta, sktTr, coreTr, lexMod);
        assert.equal(sutta.verses[0].fieldSources?.iast, 'db-original');
      }

      // Step 4: Search, native source & dual proxy
      for (const q of ['Paritta', 'Ratana', 'Karaṇīya']) {
        const res = searchMod.searchAllByDatabase(entries, [], q);
        assert.ok((res.byDatabase.get('db30_suttacentral_paritta')?.length || 0) >= 1, `Search ${q} missed db30`);
      }
      assert.equal(srcMod.collectEntrySources(ratana)[0]?.role, 'database-original');
      assertHostsAllowed(['suttacentral.net', 'raw.githubusercontent.com'], proxy, 'T4-RW-06');
    },
  },
  {
    id: 'T4-RW-07',
    tier: 4,
    features: ['F13', 'F20', 'F21', 'F24'],
    baseline: false,
    title: 'Tibetan Tantric Scholar — Kālacakra Composite Manuscript (MS 0100/MS 0200) & Kangyur/Tengyur Tantric Study',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const cat5Mod = await ctx.loadTargetModule('src/data/kosa-corpus/category5-deep-expansion-adapter.ts');
      const t23 = await ctx.loadTargetModule('src/data/generated/tier23Databases.ts');
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: Cat V DB14 composite MS 0100 & MS 0200 + 525 catalog
      assert.equal(cat5Mod.CAT5_DB14_FULL_CATALOG_525?.length, 525);
      const ms0100 = findEntriesMatching(entries, 'db14_utokyo_skt', /MS\s*0100|0100.*kālacakra|kālacakra.*0100/i)[0];
      assert.ok(ms0100, 'Composite MS 0100 Kālacakra not recovered');
      assert.equal(srcMod.collectEntrySources(ms0100)[0]?.kind, 'utokyo-skt-iiif');

      // Step 2: Cat V DB9 Kangyur Tantra Toh 360–845 + zero EWTS + M3 untouched
      const cat5Db9 = entries.filter((e) => e.id.startsWith('cat5-db9-'));
      assert.ok(cat5Db9.length >= 100, 'Missing Cat V DB9 Kangyur Tantra entries');
      for (const e of cat5Db9) {
        for (const v of e.verses || []) {
          assert.ok(!v.iast || !TIBETAN_EWTS_LEAK_RE.test(v.iast), `EWTS leak in ${e.id}/${v.id}`);
        }
      }
      assert.deepEqual(t23.DB9_RKTS_CORPUS.concordanceStats, DB9_BASELINE_CONCORDANCE_STATS);

      // Step 3: Tier 5 DB26 Derge Tengyur Toh 1108–3785 + BDRC + P000800 exclusion
      const db26 = entries.filter((e) => e.provenance?.databaseId === 'db26_bdrc_openpecha');
      assert.ok(db26.length >= 50, 'Missing DB26 Derge Tengyur corpus');
      for (const e of db26) {
        assert.ok(!/P000800/i.test(e.id + (e.provenance?.sourceUrl || '')), 'Forbidden P000800 OCR repo leaked into DB26');
      }

      // Step 4: Cross-DB Kālacakra search & BDRC/UTokyo proxy hosts
      const res = searchMod.searchAllByDatabase(entries, [], 'Kālacakra');
      for (const dbId of ['db4_84000', 'db9_rkts', 'db14_utokyo_skt', 'db26_bdrc_openpecha']) {
        assert.ok((res.byDatabase.get(dbId)?.length || 0) >= 1, `Kālacakra search missed ${dbId}`);
      }
      assertHostsAllowed(['ldspdi.bdrc.io', 'purl.bdrc.io', 'iiifpres.bdrc.io', 'dzkimgs.l.u-tokyo.ac.jp'], proxy, 'T4-RW-07');
    },
  },
  {
    id: 'T4-RW-08',
    tier: 4,
    features: ['F1', 'F24'],
    baseline: false,
    title: 'Vajrayāna Textual Critic — Sādhanamālā Complete 312-Sādhana Audit (#1 through #312 Ṣoḍaśabhuja-Mahākāla)',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const { attachLazyWordsToVerse } = await ctx.loadEngineModule('src/data/firstScreenCorpus.ts');

      // Step 1: Full Sādhanamālā arc incl. #312 Ṣoḍaśabhuja-Mahākāla
      const db17 = entries.filter((e) => e.provenance?.databaseId === 'db17_sadhanamala');
      assert.ok(db17.length >= 100, `Expected >= 100 Sādhanamālā entries, got ${db17.length}`);
      const mahakala312 = findEntriesMatching(db17, 'db17_sadhanamala', /ṣoḍaśabhuja|mahākāla|312|balimantra/i);
      assert.ok(mahakala312.length >= 1, 'Missing Vol. 2 final #312 Ṣoḍaśabhuja-Mahākāla');

      // Step 2 & 3: 100% hygiene sweep across all DB17 verses (zero &, [...], copyright, placeholders, banned glosses)
      for (const e of db17) {
        for (const v of e.verses || []) {
          assert.match(v.id, /^db17-/, `DB17 verse.id must start with db17-: ${v.id}`);
          if (!v.iast) continue;
          assert.equal(v.fieldSources?.iast, 'db-original');
          assert.ok(!/[&\[\]]/.test(v.iast), `Uncleaned & or [...] in ${e.id}/${v.id}`);
          assert.ok(!/All Rights Reserved|MUKTABODHA/i.test(v.iast), `Copyright footer leaked into ${e.id}/${v.id}`);
          assert.ok(VALID_IAST_VERSE_RE.test(v.iast));
          assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(sktTr.iastToSiddham(v.iast)));
          assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(coreTr.iastToSiddhamUnicode(v.iast)));
          assert.ok(!lexMod.isProvenancePlaceholderMeaning(v.meaningZh || '') && !TIER5_PROVENANCE_PLACEHOLDER_RE.test(v.meaningZh || ''));
          assert.ok(!lexMod.isProvenancePlaceholderMeaning(v.meaningEn || '') && !TIER5_PROVENANCE_PLACEHOLDER_RE.test(v.meaningEn || ''));
        }
      }
      // Sampled WordGloss audit on #312
      const firstVerse312 = mahakala312[0].verses?.[0]
        ? attachLazyWordsToVerse({ ...mahakala312[0].verses[0] })
        : null;
      for (const w of firstVerse312?.words || []) {
        assert.ok(w.meaningZh && !w.meaningZh.includes('契入本尊三昧总持') && w.meaningZh !== '梵音詞節');
      }

      // Step 4: Search & native source
      const res = searchMod.searchAllByDatabase(entries, [], 'Sādhanamālā');
      assert.ok((res.byDatabase.get('db17_sadhanamala')?.length || 0) >= 10);
      assert.ok((res.byDatabase.get('db10_all_nibs')?.length || 0) >= 1);
      assert.equal(srcMod.collectEntrySources(mahakala312[0])[0]?.role, 'database-original');
    },
  },
  {
    id: 'T4-RW-09',
    tier: 4,
    features: ['F14', 'F24', 'F25'],
    baseline: false,
    title: 'Dunhuang Tibetologist — Old Tibetan Pt_0366 Diplomatic Witness & Gallica/IDP IIIF Workflow',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: OTDO summary (437/438 MSS) & Pt_0366 retrieval
      const sum27 = (reg.TIER5_DATABASE_SUMMARIES || []).find((s) => s.id === 'db27_otdo_dunhuang');
      assert.ok(sum27 && sum27.totalRecordsCount >= 437, 'DB27 summary must record >= 437 OTDO Dunhuang MSS');
      const pt0366 = findEntriesMatching(entries, 'db27_otdo_dunhuang', /Pt[_-]?0366/i)[0];
      assert.ok(pt0366, 'Missing Pt_0366 in db27_otdo_dunhuang');

      // Step 2: Diplomatic + Tibetan Unicode fidelity, zero EWTS/fabricated Sanskrit
      const blob = entryTextBlob(pt0366);
      assert.match(blob, /[\u0F00-\u0FFF]/, 'Pt_0366 missing Tibetan Unicode');
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(pt0366), false);
      for (const v of pt0366.verses || []) {
        assert.ok(!v.iast || v.iast.trim() === '', 'Pt_0366 must not emit fabricated verse.iast');
      }

      // Step 3: Native OTDO source + proxy allowlist
      const refs = srcMod.collectEntrySources(pt0366);
      assert.ok(refs.length >= 1 && refs[0].role === 'database-original');
      assertHostsAllowed(['otdo.aa-ken.jp'], proxy, 'T4-RW-09');

      // Step 4: Cross-DB Dunhuang search unites DB27 + DB11 + DB8
      const dRes = searchMod.searchAllByDatabase(entries, [], 'Dunhuang');
      assert.ok((dRes.byDatabase.get('db27_otdo_dunhuang')?.length || 0) >= 1);
      assert.ok((dRes.byDatabase.get('db11_idp_dunhuang')?.length || 0) >= 1);
    },
  },
  {
    id: 'T4-RW-10',
    tier: 4,
    features: ['F12', 'F24', 'F25'],
    baseline: false,
    title: 'Korean Buddhist Canon Scholar — K0296 Tripitaka Koreana Woodblock, Hangul Phonetics & RITK Mirror Workflow',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: K0296 retrieval
      const k0296 = findEntriesMatching(entries, 'db25_koryo_tripitaka', /K0296/i)[0];
      assert.ok(k0296, 'Missing K0296 in db25_koryo_tripitaka');

      // Step 2: Woodblock hygiene, NFKC, zero fanqie, zero fabricated Sanskrit
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(k0296), false);
      assert.ok(!BMP_COMPAT_RE.test(entryTextBlob(k0296)), 'BMP compat glyph leaked in K0296');
      for (const v of k0296.verses || []) {
        assert.ok(!v.iast || v.iast.trim() === '', 'K0296 must not fabricate verse.iast');
        if (v.classicalTranslitZh) {
          assert.equal(v.fieldSources?.classicalTranslitZh, 'db-original');
          assert.ok(!FANQIE_TONE_LEAK_RE.test(v.classicalTranslitZh), 'Fanqie leak in K0296 classicalTranslitZh');
        }
      }

      // Step 3: Obsidian forward link to authentic Sanskrit
      const links = wikiMod.findSanskritLinksForEntry(k0296, entries, 6);
      assert.ok(links.length >= 1, 'K0296 should forward-link via Lancaster/Taishō concordance to authentic Sanskrit');
      for (const l of links) {
        assert.equal(provMod.hasEntryCompleteOriginalSanskrit(l.targetEntry), true);
      }

      // Step 4: Haeinsa RITK gap accounting & KABC proxy allowlist
      const sum25 = (reg.TIER5_DATABASE_SUMMARIES || []).find((s) => s.id === 'db25_koryo_tripitaka');
      assert.match(JSON.stringify(sum25?.sourceCoverageManifest || []), /haeinsa|ritk|104\.247\.81\.99/i);
      assertHostsAllowed(['kabc.dongguk.edu'], proxy, 'T4-RW-10');
    },
  },
  {
    id: 'T4-RW-11',
    tier: 4,
    features: ['F7', 'F8', 'F9', 'F10', 'F11', 'F18', 'F24', 'F25'],
    baseline: false,
    title: 'Japanese Mikkyō & Iconography Researcher — Kanripo T75–T84 Multi-Roll + SAT Zuzō 20k + Hōbōgirin + Kokusho/Kyoto/Toyo Bunko + INBUDS/Ryukoku License Discipline',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: Cat V DB13 Kanripo multi-roll expansion
      const cat5Db13 = entries.filter((e) => e.id.startsWith('cat5-db13-'));
      assert.ok(cat5Db13.length >= 100, `Expected >= 100 Cat V DB13 Kanripo works, got ${cat5Db13.length}`);
      const krSample = cat5Db13[0];
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(krSample), false);
      const krRefs = srcMod.collectEntrySources(krSample);
      assert.ok(krRefs[0]?.kind === 'bkkbooks-yaml' || krRefs[0]?.role === 'database-original');
      assert.ok(!krRefs.some((r) => r.kind === 'cbeta'), 'Cat V Kanripo must never attach cbeta');

      // Step 2: DB23 SAT Zuzō 20k + Hōbōgirin + INBUDS link-only
      const sum23 = (reg.TIER5_DATABASE_SUMMARIES || []).find((s) => s.id === 'db23_sat_iconography_hbg');
      assert.ok(sum23 && sum23.totalRecordsCount >= 20000);
      assert.ok((sum23.sourceCoverageManifest || []).some((m) => /inbuds/i.test(m.subSource + m.endpoint) && m.status === 'partial-license-link-only'));

      // Step 3: DB24 Kokusho + Kyoto RMDA + Toyo Bunko + Ryukoku link-only
      const sum24 = (reg.TIER5_DATABASE_SUMMARIES || []).find((s) => s.id === 'db24_jp_iiif_manuscripts');
      assert.ok(sum24 && sum24.totalRecordsCount >= 1000);
      assert.ok((sum24.sourceCoverageManifest || []).some((m) => /ryukoku|龍谷|龙谷/i.test(m.subSource + m.endpoint) && m.status === 'partial-license-link-only'));

      // Step 4: Dual CORS proxy hosts for all JP IIIF & iconographic archives
      assertHostsAllowed(
        [
          'dzkimgs.l.u-tokyo.ac.jp',
          'tripitaka.l.u-tokyo.ac.jp',
          'kokusho.nijl.ac.jp',
          'rmda.kulib.kyoto-u.ac.jp',
          'dsr.nii.ac.jp',
          'app.toyobunko-lab.jp',
        ],
        proxy,
        'T4-RW-11'
      );
    },
  },
  {
    id: 'T4-RW-12',
    tier: 4,
    features: ['F4', 'F16', 'F22', 'F23', 'F24', 'F25', 'F26'],
    baseline: false,
    title: 'Silk Road Philologist & Release Auditor — Turfan, Cologne/ITLR Lexicons & Full 30-DB Platform Production Readiness Gate',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const hubMod = await ctx.loadTargetModule('src/components/DatabaseHubExplorer.tsx');
      const headerMod = await ctx.loadTargetModule('src/components/layout/Header.tsx');
      const fsMod = await ctx.loadTargetModule('src/data/firstScreenCorpus.ts');
      const cloudMod = await ctx.loadTargetModule('src/services/corpus/cloudCorpusService.ts');
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const proxy = ctx.parseProxyAllowlists();

      // Step 1: DB29 Turfan Silk Road + DTA/SWTF transparent gap manifest
      const sum29 = (reg.TIER5_DATABASE_SUMMARIES || []).find((s) => s.id === 'db29_turfan_silkroad');
      assert.ok(sum29, 'Missing db29_turfan_silkroad summary');
      const cov29 = JSON.stringify(sum29.sourceCoverageManifest || []);
      assert.match(cov29, /dta|turfan\.bbaw\.de/i);
      assert.match(cov29, /swtf|2026|2027|trier/i);

      // Step 2: DB20 Cologne MW/BHS + ITLR + DCS + hydrated lexicon
      const sum20 = (reg.TIER5_DATABASE_SUMMARIES || []).find((s) => s.id === 'db20_sanskrit_lexicons');
      assert.ok(sum20, 'Missing db20_sanskrit_lexicons summary');
      lexMod.hydrateExtendedSanskritLexicon(ctx.readJson('public/corpus/sanskrit-lexicon-v1.json'));
      assert.ok(lexMod.getLoadedSanskritLexiconSize() > 41000);

      // Step 3: Full 30-DB UI SSR render (zero stale 12/16 copy)
      const hubHtml = await ctx.renderComponentStatic(hubMod.DatabaseHubExplorer, {});
      assert.ok(hubHtml.includes('DB1') && hubHtml.includes('DB17') && hubHtml.includes('DB30') && /Tier\s*5/i.test(hubHtml));
      assert.ok(!/全球\s*16\s*大|全球\s*12\s*大/.test(hubHtml));
      const headerHtml = await ctx.renderComponentStatic(headerMod.Header, {
        searchQuery: '',
        onSearchChange: () => {},
        allEntries: fsMod.FIRST_SCREEN_CORPUS,
        onSelectSuggestion: () => {},
        activeTab: 'canon-reader',
        onTabChange: () => {},
        theme: 'light',
        onToggleTheme: () => {},
      });
      assert.ok(!/全球\s*12\s*大|DB1[–-]12/.test(headerHtml));

      // Step 4: End-to-end Release Readiness Gate (Manifest v2.0.0, size caps, v20 cache, Python parity, proxies, dist/)
      const manifest = ctx.loadManifest();
      assert.equal(manifest.version, '2.0.0');
      assert.equal(entries.length, manifest.stats?.totalCuratedAndCanonicalEntries);
      assert.equal(cloudMod.CORPUS_CACHE_BUCKET, 'sarva-dharani-corpus-v24');
      assert.equal(proxy.identical, true);
      for (const rel of ctx.walkFiles('public/corpus')) {
        const size = ctx.statBytes(rel);
        if (rel === 'public/corpus/shard-12db.json') {
          assert.ok(
            size <= BYTE_LIMITS.SHARD_12DB_MAX && size < 50_000_000,
            `shard-12db.json exceeds 47 MiB / 50 MB GitHub warning: ${rel} (${(size / 1048576).toFixed(2)} MiB)`
          );
        } else {
          assert.ok(
            size <= BYTE_LIMITS.CORPUS_FILE_MAX,
            `public/corpus file > 45 MiB: ${rel} (${(size / 1048576).toFixed(2)} MiB)`
          );
        }
      }
      for (const rel of ctx.walkFiles('public/data/tier5', (r) => r.endsWith('.json'))) {
        assert.ok(ctx.statBytes(rel) < BYTE_LIMITS.TIER5_JSON_MAX, `public/data/tier5 file >= 18 MiB: ${rel}`);
      }
      const tts = ctx.runOfflineTtsCorpusCheck(['usnisavijaya']);
      const rag = ctx.runOfflineRagCorpusCheck(['Uṣṇīṣavijayā']);
      const uniqueIdsCount = new Set(entries.map((e) => e.id)).size;
      assert.equal(tts.entriesCount, uniqueIdsCount);
      assert.equal(rag.stats.dharaniAnd12DbEntries, entries.length);
      assert.ok(ctx.exists('dist/_headers'));
      for (const rel of ctx.walkFiles('dist')) {
        assert.ok(ctx.statBytes(rel) < BYTE_LIMITS.DIST_CF_ASSET_MAX, `dist/ file >= 24 MiB: ${rel}`);
      }
    },
  },
];
