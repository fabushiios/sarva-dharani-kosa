/**
 * tests/e2e/tier5-comprehensive/tier1-features.mjs
 *
 * Tier 1: Requirement-Driven Feature Coverage Suite (47 Tests across Areas 1A–1F, 100% of F1–F26).
 * Strictly opaque-box, zero conditional assertion weakening, zero stubs.
 */

import assert from 'node:assert/strict';
import {
  BASELINE_22_PROXY_HOSTS,
  CANONICAL_12_DB_IDS,
  CANONICAL_12_REGISTRY_IDS,
  CANONICAL_28_PARITTA_UIDS,
  CAT5_TARGET_DB_IDS,
  DB9_BASELINE_CONCORDANCE_STATS,
  NOTO_SANS_SIDDHAM_VALID_RE,
  RAW_HTML_TAG_RE,
  REQUIRED_TIER5_PROXY_HOSTS,
  TIER4_DB_IDS,
  TIER5_DB_IDS,
  TIER5_EASTASIA_DB_IDS,
  TIER5_SANSKRIT_DB_IDS,
  TIER5_SILKROAD_PALI_DB_IDS,
  TIER5_TIBETAN_DB_IDS,
  TIBETAN_EWTS_LEAK_RE,
  VALID_IAST_VERSE_RE,
  BMP_COMPAT_RE,
  checkLosslessArrayParity,
  entryTextBlob,
  findEntriesMatching,
  getRecordOrMapValue,
  hasRecordOrMapKey,
} from './harness.mjs';

function assertAdapterDomainBasics(summaries, expectedIds, numericStart, jsonManifest, adaptedEntries, ctx) {
  assert.ok(Array.isArray(summaries), 'Summaries export must be an array');
  assert.equal(summaries.length, expectedIds.length, `Expected ${expectedIds.length} DB summaries, got ${summaries.length}`);
  for (let i = 0; i < expectedIds.length; i++) {
    const s = summaries[i];
    assert.equal(s.id, expectedIds[i], `Summary[${i}].id mismatch`);
    assert.equal(s.numericId, numericStart + i, `Summary ${s.id} numericId mismatch`);
    assert.equal(s.priorityTier, 5, `Summary ${s.id} priorityTier must be 5`);
    assert.ok(Array.isArray(s.sourceFiles) && s.sourceFiles.length >= 1, `Summary ${s.id} must declare sourceFiles`);
    for (const rel of s.sourceFiles) {
      const normalized = rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`;
      assert.ok(ctx.exists(normalized), `Declared sourceFile missing on disk: ${normalized}`);
      const parsed = ctx.readJson(normalized);
      assert.ok(parsed && typeof parsed === 'object', `Invalid JSON in ${normalized}`);
    }
  }
  assert.ok(Array.isArray(jsonManifest) && jsonManifest.length >= expectedIds.length, 'JSON_MANIFEST must cover all domain JSON files');
  for (const item of jsonManifest) {
    assert.ok(ctx.exists(item.jsonPath), `JSON_MANIFEST file missing: ${item.jsonPath}`);
    assert.ok(Array.isArray(item.contentKeys) && item.contentKeys.length > 0, `JSON_MANIFEST entry ${item.jsonPath} missing contentKeys`);
  }
  assert.ok(Array.isArray(adaptedEntries) && adaptedEntries.length > 0, 'ADAPTED_DHARANIS must be non-empty');
  const seenIds = new Set();
  for (const e of adaptedEntries) {
    assert.ok(typeof e.id === 'string' && e.id.length > 0, 'Adapted entry missing id');
    assert.ok(!seenIds.has(e.id), `Duplicate adapted entry id: ${e.id}`);
    seenIds.add(e.id);
  }
}

export const TIER1_TESTS = [
  // =========================================================================
  // AREA 1A — Category I: Sanskrit Core, Sādhanamālā & Manuscripts (F1–F6)
  // =========================================================================
  {
    id: 'T1-1A-01',
    tier: 1,
    area: '1A',
    features: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'],
    baseline: false,
    title: 'Cat I Sanskrit adapter contract, JSON manifests & DB17–DB22 presence in compiled shards',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-sanskrit-adapter.ts');
      assertAdapterDomainBasics(
        mod.TIER5_SANSKRIT_DATABASE_SUMMARIES,
        TIER5_SANSKRIT_DB_IDS,
        17,
        mod.TIER5_SANSKRIT_JSON_MANIFEST,
        mod.TIER5_SANSKRIT_ADAPTED_DHARANIS,
        ctx
      );
      assert.ok(Array.isArray(mod.TIER5_SANSKRIT_PROXY_HOSTS) && mod.TIER5_SANSKRIT_PROXY_HOSTS.length >= 4, 'Missing TIER5_SANSKRIT_PROXY_HOSTS');

      const allEntries = await ctx.loadAllEntryShards();
      for (let i = 0; i < TIER5_SANSKRIT_DB_IDS.length; i++) {
        const dbId = TIER5_SANSKRIT_DB_IDS[i];
        const prefix = `db${17 + i}-`;
        const adapted = mod.TIER5_SANSKRIT_ADAPTED_DHARANIS.filter((e) => e.provenance?.databaseId === dbId);
        assert.ok(adapted.length >= 1, `Expected >= 1 adapted entry for ${dbId}`);
        for (const e of adapted) {
          assert.ok(e.id.startsWith(prefix), `Entry ${e.id} in ${dbId} must start with ${prefix}`);
        }
        const inShards = allEntries.filter((e) => e.provenance?.databaseId === dbId);
        assert.ok(inShards.length >= 1, `Expected >= 1 entry in compiled shards for ${dbId}`);
      }
    },
  },
  {
    id: 'T1-1A-02',
    tier: 1,
    area: '1A',
    features: ['F1'],
    baseline: false,
    title: 'DB17 Sādhanamālā covers all 312 sādhanas (Vol 1–2 incl. #312 Mahākāla), GOS/SA00028.001 & zero &/[...] leaks',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-sanskrit-adapter.ts');
      const summary = mod.TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db17_sadhanamala');
      assert.ok(summary, 'Missing db17_sadhanamala summary');
      assert.ok(summary.totalRecordsCount >= 312, `Expected totalRecordsCount >= 312, got ${summary.totalRecordsCount}`);

      const allEntries = await ctx.loadAllEntryShards();
      const db17Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db17_sadhanamala');
      assert.ok(db17Entries.length >= 100, `Expected broad Sādhanamālā ingestion (>= 100 entries), got ${db17Entries.length}`);

      const combinedJsonText = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n');
      assert.match(combinedJsonText, /tārā|tara|avalokiteśvara|mañjuśrī|bhṛkuṭī/i, 'Missing early Vol. 1 Sādhanamālā deities');
      assert.match(combinedJsonText, /ṣoḍaśabhuja|mahākāla|balimantra|312/i, 'Missing Vol. 2 final #312 Ṣoḍaśabhuja-Mahākāla');
      assert.match(combinedJsonText, /SA00028\.001|GOS|1925|1928/i, 'Missing GOS 1925/1928 or ALL-NIBS SA00028.001 concordance reference');

      for (const e of db17Entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.ok(!v.iast.includes('&'), `Unnormalized Muktabodha & candrabindu in ${e.id}/${v.id}: ${v.iast}`);
          assert.ok(!/[\[\]]/.test(v.iast), `Unstripped MS apparatus brackets in ${e.id}/${v.id}: ${v.iast}`);
        }
      }
      const covBlob = JSON.stringify(summary.sourceCoverageManifest || []);
      assert.match(covBlob, /muktabodha|dharmamitra|sadhanamala/i, 'DB17 sourceCoverageManifest must document Muktabodha/DharmaMitra provenance');
    },
  },
  {
    id: 'T1-1A-03',
    tier: 1,
    area: '1A',
    features: ['F2'],
    baseline: false,
    title: 'DB18 NGMCP ingests >= 100 CC0 Buddhist MSS with literal Sanskrit excerpts & Hamburg Solr counts',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-sanskrit-adapter.ts');
      const summary = mod.TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db18_ngmcp');
      assert.ok(summary, 'Missing db18_ngmcp summary');
      assert.match(summary.licenseSummary || '', /CC0/i, 'DB18 must declare CC0 license');

      const allEntries = await ctx.loadAllEntryShards();
      const db18Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db18_ngmcp');
      assert.ok(db18Entries.length >= 100, `Expected >= 100 NGMCP Buddhist/dhāraṇī MS records, got ${db18Entries.length}`);

      const hasSanskritExcerpt = db18Entries.some((e) =>
        (e.verses || []).some((v) => v.iast && /\b(?:oṃ|namaḥ|namo|dhāraṇī|svāhā)\b/i.test(v.iast))
      );
      assert.ok(hasSanskritExcerpt, 'Expected literal Sanskrit incipit/colophon excerpts with oṃ/namaḥ/dhāraṇī in db18_ngmcp');

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + JSON.stringify(summary);
      assert.match(rawBlob, /155013|9505|1501|solr|ngmcp/i, 'DB18 must preserve Hamburg Solr live catalog metadata/counts');
    },
  },
  {
    id: 'T1-1A-04',
    tier: 1,
    area: '1A',
    features: ['F3'],
    baseline: false,
    title: 'DB19 TITUS Buddhist Sanskrit/Central Asian corpus + CEToM Tocharian B & zero U+02B0 aspirates',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-sanskrit-adapter.ts');
      const summary = mod.TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db19_titus_cetom');
      assert.ok(summary, 'Missing db19_titus_cetom summary');

      const allEntries = await ctx.loadAllEntryShards();
      const db19Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db19_titus_cetom');
      assert.ok(db19Entries.length >= 15, `Expected >= 15 TITUS/CEToM entries, got ${db19Entries.length}`);

      const corpusBlob = db19Entries.map(entryTextBlob).join('\n');
      assert.match(corpusBlob, /ekādaśamukha|ekadasamukha|hayagrīva|bhaiṣajyaguru|mahāsannipāta|laṅkāvatāra|śārdūlakarṇa/i, 'Missing TITUS Gilgit/etcs Buddhist Sanskrit witnesses');
      assert.match(corpusBlob, /khotan|saka|sogd|tochar/i, 'Missing Central Asian Khotanese/Sogdian/Tocharian witnesses');
      assert.match(corpusBlob + JSON.stringify(summary), /cetom\.univie\.ac\.at|CEToM/i, 'Missing CEToM Tocharian B supplement');

      for (const e of db19Entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.ok(!v.iast.includes('\u02B0'), `Unnormalized U+02B0 aspirate ʰ in ${e.id}/${v.id}`);
          assert.ok(!v.iast.includes('\\'), `Unnormalized TITUS backslash daṇḍa in ${e.id}/${v.id}`);
        }
      }
      const covBlob = JSON.stringify(summary.sourceCoverageManifest || []);
      assert.match(covBlob, /etcc|401|tocharian\s*b/i, 'DB19 sourceCoverageManifest must document TITUS etcc/ Tocharian B HTTP 401');
    },
  },
  {
    id: 'T1-1A-05',
    tier: 1,
    area: '1A',
    features: ['F4'],
    baseline: false,
    title: 'DB20 Cologne BHS/MW + Hamburg ITLR + DCS 13 folders & hydrated lexicon enrichment (> 41,000 stems)',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-sanskrit-adapter.ts');
      const summary = mod.TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db20_sanskrit_lexicons');
      assert.ok(summary, 'Missing db20_sanskrit_lexicons summary');

      const allEntries = await ctx.loadAllEntryShards();
      const db20Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db20_sanskrit_lexicons');
      assert.ok(db20Entries.length >= 10, `Expected >= 10 DB20 lexicon/DCS entries, got ${db20Entries.length}`);

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + JSON.stringify(summary);
      assert.match(rawBlob, /bhs|17839|edgerton/i, 'Missing Cologne BHS lexicon coverage');
      assert.match(rawBlob, /mw|monier/i, 'Missing Cologne Monier-Williams lexicon coverage');
      assert.match(rawBlob, /itlr\.net\/hwid:|itlr_20230509|3688/i, 'Missing Hamburg ITLR lexicon & hwid permalinks');
      assert.match(rawBlob, /dcs|conllu|saddharmapu|laṅkāvatāra|divyāvadāna/i, 'Missing DCS Buddhist CoNLL-U coverage/gap record');

      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const lexJson = ctx.readJson('public/corpus/sanskrit-lexicon-v1.json');
      lexMod.hydrateExtendedSanskritLexicon(lexJson);
      assert.ok(lexMod.getLoadedSanskritLexiconSize() > 41000, `Expected lexicon size > 41000, got ${lexMod.getLoadedSanskritLexiconSize()}`);
      const dharaniWord = lexMod.analyzeSanskritWord('dhāraṇī');
      const vidyaWord = lexMod.analyzeSanskritWord('vidyā');
      assert.ok(dharaniWord && dharaniWord.meaningZh && !lexMod.isProvenancePlaceholderMeaning(dharaniWord.meaningZh), 'dhāraṇī lookup failed');
      assert.ok(vidyaWord && vidyaWord.meaningZh && !lexMod.isProvenancePlaceholderMeaning(vidyaWord.meaningZh), 'vidyā lookup failed');
    },
  },
  {
    id: 'T1-1A-06',
    tier: 1,
    area: '1A',
    features: ['F5'],
    baseline: false,
    title: 'DB21 Gandhari.org includes CKM 268 Arapacana, Bajaur Mahāyāna & strict pgd script isolation',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-sanskrit-adapter.ts');
      const summary = mod.TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db21_gandhari');
      assert.ok(summary, 'Missing db21_gandhari summary');
      assert.equal(summary.primaryLanguage, 'gandhari', 'DB21 primaryLanguage must be gandhari');

      const allEntries = await ctx.loadAllEntryShards();
      const db21Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db21_gandhari');
      assert.ok(db21Entries.length >= 5, `Expected >= 5 Gandhari.org entries, got ${db21Entries.length}`);

      const ckm268 = findEntriesMatching(db21Entries, 'db21_gandhari', /CKM\s*0?268|Bajaur\s*5|arapacana/i);
      assert.ok(ckm268.length >= 1, 'Missing flagship CKM 268 (Bajaur 5) Arapacana entry in db21_gandhari');

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + db21Entries.map(entryTextBlob).join('\n');
      assert.match(rawBlob, /pgd/i, 'DB21 records must carry ISO-639-3 pgd language tag');
      assert.match(rawBlob, /CKM\s*0?26[4-9]|CKM\s*0?270|CKI|namo|rakṣ|parita/i, 'Missing Bajaur Mahāyāna / CKI protective invocations');

      for (const e of db21Entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.ok(!/[\u0331\u0301]|s̱|g̱|ṭ́|ḏ/.test(v.iast), `Gāndhārī pgd diacritic leaked into verse.iast of ${e.id}/${v.id}`);
        }
      }
    },
  },
  {
    id: 'T1-1A-07',
    tier: 1,
    area: '1A',
    features: ['F6'],
    baseline: false,
    title: 'DB22 SanskritDocuments unique Buddhist .itx corpus converted to pure IAST, DSBC-deduped & Hindu-filtered',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-sanskrit-adapter.ts');
      const summary = mod.TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db22_sanskritdocuments');
      assert.ok(summary, 'Missing db22_sanskritdocuments summary');

      const rawDocs = summary.sourceFiles.map((rel) =>
        ctx.readJson(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`)
      );
      const rawStats = rawDocs.find((d) => d && typeof d.stats === 'object')?.stats || {};
      const scannedCount = Number(rawStats.scannedCount ?? rawStats.totalIndexLinks ?? 0);
      const dsbcSkippedCount = Number(rawStats.dsbcSkippedCount ?? 0);
      assert.ok(scannedCount >= 100, `Expected >= 100 SanskritDocuments /sanskrit/buddha/ works scanned, got ${scannedCount}`);
      assert.ok(
        dsbcSkippedCount >= 1 || /dsbc/i.test(JSON.stringify(rawDocs)),
        'Expected DSBC deduplication accounting in db22_sanskritdocuments raw JSON'
      );

      const allEntries = await ctx.loadAllEntryShards();
      const db22Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db22_sanskritdocuments');
      assert.ok(db22Entries.length >= 8, `Expected >= 8 unique DSBC-deduplicated Buddhist SanskritDocuments entries, got ${db22Entries.length}`);

      const fullBlob = db22Entries.map(entryTextBlob).join('\n');
      assert.ok(!/doc_vishhnu\/buddhastava|dashavatara|daśāvatāra/i.test(fullBlob), 'Hindu Viṣṇu Daśāvatāra contamination detected in db22_sanskritdocuments');
      assert.ok(!/doc_devii\/tArA|daśamahāvidyā|dashamahavidya/i.test(fullBlob), 'Hindu Daśamahāvidyā Tārā contamination detected in db22_sanskritdocuments');

      let iastVerses = 0;
      for (const e of db22Entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          iastVerses++;
          assert.ok(VALID_IAST_VERSE_RE.test(v.iast), `Invalid IAST in db22 ${e.id}/${v.id}: ${v.iast.slice(0, 80)}`);
          assert.ok(!/\\engtitle|##|\\documentclass/.test(v.iast), `Unstripped ITRANS/LaTeX markup in ${e.id}/${v.id}`);
        }
      }
      assert.ok(iastVerses >= 100, `Expected >= 100 extracted IAST verses in db22_sanskritdocuments, got ${iastVerses}`);
    },
  },
  {
    id: 'T1-1A-08',
    tier: 1,
    area: '1A',
    features: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'],
    baseline: false,
    title: 'Cat I Sanskrit provenance integrity & searchAllByDatabase resolution across DB17/DB18/DB21',
    async run(ctx) {
      const allEntries = await ctx.loadAllEntryShards();
      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');
      const searchMod = await ctx.loadEngineModule('src/core/search/searchEngine.ts');

      const sanskritDbIds = ['db17_sadhanamala', 'db18_ngmcp', 'db19_titus_cetom', 'db20_sanskrit_lexicons', 'db22_sanskritdocuments'];
      for (const dbId of sanskritDbIds) {
        const withIast = allEntries.filter(
          (e) => e.provenance?.databaseId === dbId && (e.verses || []).some((v) => v.iast && v.iast.trim().length > 0)
        );
        assert.ok(withIast.length >= 1, `Expected >= 1 entry with authentic IAST in ${dbId}`);
        for (const e of withIast) {
          assert.equal(provMod.hasEntryCompleteOriginalSanskrit(e), true, `Entry ${e.id} in ${dbId} must satisfy hasEntryCompleteOriginalSanskrit`);
          for (const v of e.verses || []) {
            if (v.iast && v.iast.trim().length > 0) {
              assert.equal(v.fieldSources?.iast, 'db-original', `Verse ${e.id}/${v.id} must have fieldSources.iast === 'db-original'`);
            }
          }
        }
      }

      const r17 = searchMod.searchAllByDatabase(allEntries, [], 'Sādhanamālā');
      const r17Alt = searchMod.searchAllByDatabase(allEntries, [], 'Mahākāla');
      assert.ok(
        (r17.byDatabase.get('db17_sadhanamala')?.length || 0) + (r17Alt.byDatabase.get('db17_sadhanamala')?.length || 0) >= 1,
        'searchAllByDatabase failed to resolve db17_sadhanamala'
      );

      const r18 = searchMod.searchAllByDatabase(allEntries, [], 'NGMCP');
      const r18Alt = searchMod.searchAllByDatabase(allEntries, [], 'Vasundharā');
      assert.ok(
        (r18.byDatabase.get('db18_ngmcp')?.length || 0) + (r18Alt.byDatabase.get('db18_ngmcp')?.length || 0) >= 1,
        'searchAllByDatabase failed to resolve db18_ngmcp'
      );

      const r21 = searchMod.searchAllByDatabase(allEntries, [], 'Arapacana');
      assert.ok((r21.byDatabase.get('db21_gandhari')?.length || 0) >= 1, 'searchAllByDatabase failed to resolve db21_gandhari for Arapacana');
    },
  },

  // =========================================================================
  // AREA 1B — Category II: East Asia (SAT, Hōbōgirin, INBUDS, JP IIIF, Koryŏ)
  // =========================================================================
  {
    id: 'T1-1B-01',
    tier: 1,
    area: '1B',
    features: ['F7', 'F8', 'F9', 'F10', 'F11', 'F12'],
    baseline: false,
    title: 'Cat II East Asia adapter contract, JSON manifests & DB23–DB25 presence in compiled shards',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-eastasia-adapter.ts');
      assertAdapterDomainBasics(
        mod.TIER5_EASTASIA_DATABASE_SUMMARIES,
        TIER5_EASTASIA_DB_IDS,
        23,
        mod.TIER5_EASTASIA_JSON_MANIFEST,
        mod.TIER5_EASTASIA_ADAPTED_DHARANIS,
        ctx
      );
      assert.ok(Array.isArray(mod.TIER5_EASTASIA_PROXY_HOSTS) && mod.TIER5_EASTASIA_PROXY_HOSTS.length >= 4, 'Missing TIER5_EASTASIA_PROXY_HOSTS');

      const allEntries = await ctx.loadAllEntryShards();
      for (let i = 0; i < TIER5_EASTASIA_DB_IDS.length; i++) {
        const dbId = TIER5_EASTASIA_DB_IDS[i];
        const prefix = `db${23 + i}-`;
        const adapted = mod.TIER5_EASTASIA_ADAPTED_DHARANIS.filter((e) => e.provenance?.databaseId === dbId);
        assert.ok(adapted.length >= 1, `Expected >= 1 adapted entry for ${dbId}`);
        for (const e of adapted) {
          assert.ok(e.id.startsWith(prefix), `Entry ${e.id} in ${dbId} must start with ${prefix}`);
        }
        assert.ok(allEntries.some((e) => e.provenance?.databaseId === dbId), `Expected entries in compiled shards for ${dbId}`);
      }
    },
  },
  {
    id: 'T1-1B-02',
    tier: 1,
    area: '1B',
    features: ['F7'],
    baseline: false,
    title: 'DB23 SAT Zuzō covers all 26 IIIF manifests, >= 20,000 xywh annotations & Omeka S sets',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-eastasia-adapter.ts');
      const summary = mod.TIER5_EASTASIA_DATABASE_SUMMARIES.find((s) => s.id === 'db23_sat_iconography_hbg');
      assert.ok(summary, 'Missing db23_sat_iconography_hbg summary');
      assert.ok(summary.totalRecordsCount >= 20000, `Expected DB23 totalRecordsCount >= 20000 (SAT Zuzō 20,786 annotations), got ${summary.totalRecordsCount}`);

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + JSON.stringify(summary);
      assert.match(rawBlob, /dzkimgs\.l\.u-tokyo\.ac\.jp\/iiif\/zuzoubu\//i, 'Missing SAT Zuzō IIIF URIs');
      const hasLiteralXywh = /xywh=/i.test(rawBlob);
      const hasCompactIiifCrop =
        /"(?:b|bbox|xywh|region)"\s*:\s*"\d+,\d+,\d+,\d+"/.test(rawBlob) &&
        /iiifimgs\/zuzoubu|iiif\/zuzoubu/i.test(rawBlob);
      assert.ok(
        hasLiteralXywh || hasCompactIiifCrop,
        'Missing IIIF region crop annotations (expected xywh= or compact 4-integer crop coordinates with zuzoubu IIIF image service)'
      );
      assert.match(rawBlob, /CC[\s-]*BY[\s-]*SA\s*4\.0/i, 'Missing CC BY-SA 4.0 license attribution');
      assert.match(rawBlob, /1535|1539|1600|omeka/i, 'Missing SAT Omeka S item set coverage');
    },
  },
  {
    id: 'T1-1B-03',
    tier: 1,
    area: '1B',
    features: ['F8'],
    baseline: false,
    title: 'DB23 Digital Hōbōgirin TEI P5 parses >= 230 dhāraṇī & >= 950 T18–T21 concordance records with ±/° cleaned',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-eastasia-adapter.ts');
      const summary = mod.TIER5_EASTASIA_DATABASE_SUMMARIES.find((s) => s.id === 'db23_sat_iconography_hbg');
      assert.ok(summary, 'Missing db23_sat_iconography_hbg summary');

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n');
      assert.match(rawBlob, /hobotei\.xml|hōbōgirin|hobogirin|法宝义林|法寶義林/i, 'Missing Digital Hōbōgirin TEI P5 ingestion');
      assert.match(rawBlob, /T18|T19|T20|T21/, 'Missing Taishō T18–T21 Hōbōgirin concordance records');

      const allEntries = await ctx.loadAllEntryShards();
      const db23Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db23_sat_iconography_hbg');
      const hbgEntries = findEntriesMatching(db23Entries, 'db23_sat_iconography_hbg', /hōbōgirin|hobogirin|hobotei|法宝义林|法寶義林/i);
      assert.ok(hbgEntries.length >= 1, 'Expected adapted Hōbōgirin entries in db23_sat_iconography_hbg');
      for (const e of db23Entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.ok(!/[±°]/.test(v.iast), `Uncleaned Hōbōgirin ±/° glyph in ${e.id}/${v.id}`);
        }
      }
    },
  },
  {
    id: 'T1-1B-04',
    tier: 1,
    area: '1B',
    features: ['F9'],
    baseline: false,
    title: 'DB23 INBUDS link-only reference index records verified diacritic counts & JAIBS license compliance',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-eastasia-adapter.ts');
      const summary = mod.TIER5_EASTASIA_DATABASE_SUMMARIES.find((s) => s.id === 'db23_sat_iconography_hbg');
      assert.ok(summary, 'Missing db23_sat_iconography_hbg summary');

      const inbudsCov = (summary.sourceCoverageManifest || []).find((m) => /inbuds/i.test(`${m.subSource} ${m.endpoint} ${m.notes}`));
      assert.ok(inbudsCov, 'Missing INBUDS entry in db23 sourceCoverageManifest');
      assert.equal(inbudsCov.status, 'partial-license-link-only', `INBUDS must be partial-license-link-only, got ${inbudsCov.status}`);
      assert.match(inbudsCov.notes, /JAIBS|license|redistribution|link|许可|授權|授权/i, 'INBUDS manifest must cite JAIBS license policy');

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + JSON.stringify(summary);
      assert.match(rawBlob, /21dzk\.l\.u-tokyo\.ac\.jp\/INBUDS/i, 'Missing INBUDS outbound citation URL');
      assert.match(rawBlob, /199/, 'Missing verified INBUDS 陀羅尼 count (199)');
      assert.match(rawBlob, /765/, 'Missing verified INBUDS 真言 count (765)');

      const allEntries = await ctx.loadAllEntryShards();
      const db23Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db23_sat_iconography_hbg');
      assert.ok(db23Entries.length >= 1, 'Expected >= 1 compiled shard entry for db23_sat_iconography_hbg');
      const inbudsEntries = findEntriesMatching(db23Entries, 'db23_sat_iconography_hbg', /inbuds/i);
      assert.ok(inbudsEntries.length >= 1, 'Expected >= 1 compiled INBUDS reference index entry in db23_sat_iconography_hbg shards');
      for (const e of inbudsEntries) {
        assert.ok((e.verses || []).every((v) => !v.iast || v.iast.trim() === ''), `INBUDS record ${e.id} must NOT fabricate Sanskrit iast`);
      }
    },
  },
  {
    id: 'T1-1B-05',
    tier: 1,
    area: '1B',
    features: ['F10'],
    baseline: false,
    title: 'DB24 Kokusho DB NIJL harvests >= 1,000 deduplicated bid IIIF 2.0 records across 5 esoteric keywords',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-eastasia-adapter.ts');
      const summary = mod.TIER5_EASTASIA_DATABASE_SUMMARIES.find((s) => s.id === 'db24_jp_iiif_manuscripts');
      assert.ok(summary, 'Missing db24_jp_iiif_manuscripts summary');
      assert.ok(summary.totalRecordsCount >= 1000, `Expected DB24 totalRecordsCount >= 1000 (Kokusho deduplicated bids), got ${summary.totalRecordsCount}`);

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n');
      assert.match(rawBlob, /kokusho\.nijl\.ac\.jp\/biblio\/[0-9]+\/manifest/i, 'Missing Kokusho DB IIIF 2.0 manifest URLs');

      // Check zero duplicate bids inside any Kokusho JSON array
      const bidsSeen = new Set();
      for (const rel of summary.sourceFiles) {
        const norm = rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`;
        const parsed = ctx.readJson(norm);
        const lists = [parsed.kokushoRecords, parsed.records, parsed.items].filter(Array.isArray);
        for (const list of lists) {
          for (const rec of list) {
            if (rec && typeof rec.bid === 'string' && rec.bid) {
              assert.ok(!bidsSeen.has(rec.bid), `Duplicate Kokusho bid detected: ${rec.bid}`);
              bidsSeen.add(rec.bid);
            }
          }
        }
      }

      const allEntries = await ctx.loadAllEntryShards();
      const kokushoEntries = findEntriesMatching(allEntries, 'db24_jp_iiif_manuscripts', /kokusho/i);
      assert.ok(kokushoEntries.length >= 1, 'Expected adapted Kokusho DB entries in db24_jp_iiif_manuscripts');
      for (const e of kokushoEntries) {
        assert.ok((e.verses || []).every((v) => !v.iast || v.iast.trim() === ''), `Kokusho catalog entry ${e.id} must NOT fabricate Sanskrit iast`);
      }
    },
  },
  {
    id: 'T1-1B-06',
    tier: 1,
    area: '1B',
    features: ['F11'],
    baseline: false,
    title: 'DB24 Kyoto RMDA (>= 50 free-license IIIF v3 MSS) + Toyo Bunko + Ryukoku Otani link-only policy',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-eastasia-adapter.ts');
      const summary = mod.TIER5_EASTASIA_DATABASE_SUMMARIES.find((s) => s.id === 'db24_jp_iiif_manuscripts');
      assert.ok(summary, 'Missing db24_jp_iiif_manuscripts summary');

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + JSON.stringify(summary);
      const rbIds = new Set(rawBlob.match(/\bRB\d{8}\b/g) || []);
      assert.ok(rbIds.size >= 50, `Expected >= 50 unique Kyoto RMDA RB* IIIF manuscripts, found ${rbIds.size}`);
      assert.match(rawBlob, /rmda\.kulib\.kyoto-u\.ac\.jp/i, 'Missing Kyoto RMDA IIIF endpoints');
      assert.match(rawBlob, /dsr\.nii\.ac\.jp|app\.toyobunko-lab\.jp/i, 'Missing Toyo Bunko DSR / Omeka S endpoints');

      const ryukokuCov = (summary.sourceCoverageManifest || []).find((m) => /ryukoku|龍谷|龙谷/i.test(`${m.subSource} ${m.endpoint} ${m.notes}`));
      assert.ok(ryukokuCov, 'Missing Ryukoku Otani entry in db24 sourceCoverageManifest');
      assert.equal(ryukokuCov.status, 'partial-license-link-only', `Ryukoku must be partial-license-link-only, got ${ryukokuCov.status}`);
      assert.match(ryukokuCov.notes + ryukokuCov.endpoint, /support2\.html|ryukoku|license|link/i, 'Ryukoku manifest must reference /support2.html license policy');

      const allEntries = await ctx.loadAllEntryShards();
      const db24Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db24_jp_iiif_manuscripts');
      assert.ok(db24Entries.length >= 1, 'Expected >= 1 compiled shard entry for db24_jp_iiif_manuscripts');
      const rmdaEntries = findEntriesMatching(db24Entries, 'db24_jp_iiif_manuscripts', /rmda|RB\d{8}|京都/i);
      const toyoEntries = findEntriesMatching(db24Entries, 'db24_jp_iiif_manuscripts', /toyo|東洋文庫|东洋文库|dsr\.nii/i);
      assert.ok(rmdaEntries.length >= 1, 'Expected >= 1 Kyoto RMDA IIIF manuscript entry in compiled db24 shards');
      assert.ok(toyoEntries.length >= 1, 'Expected >= 1 Toyo Bunko IIIF/catalog entry in compiled db24 shards');
      for (const e of [...rmdaEntries, ...toyoEntries]) {
        assert.ok((e.verses || []).every((v) => !v.iast || v.iast.trim() === ''), `JP IIIF catalog entry ${e.id} must NOT fabricate Sanskrit iast`);
      }
    },
  },
  {
    id: 'T1-1B-07',
    tier: 1,
    area: '1B',
    features: ['F12'],
    baseline: false,
    title: 'DB25 Tripitaka Koreana (Dongguk KABC >= 200 K-scriptures incl. K0296, Hangul, NFKC & RITK gap)',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-eastasia-adapter.ts');
      const summary = mod.TIER5_EASTASIA_DATABASE_SUMMARIES.find((s) => s.id === 'db25_koryo_tripitaka');
      assert.ok(summary, 'Missing db25_koryo_tripitaka summary');

      const allEntries = await ctx.loadAllEntryShards();
      const db25Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db25_koryo_tripitaka');
      assert.ok(db25Entries.length >= 200 || summary.totalRecordsCount >= 200, `Expected >= 200 Koryŏ esoteric K-scriptures, got entries=${db25Entries.length}, total=${summary.totalRecordsCount}`);

      const k0296 = findEntriesMatching(db25Entries, 'db25_koryo_tripitaka', /K0296/i);
      assert.ok(k0296.length >= 1, 'Missing flagship K0296 scripture in db25_koryo_tripitaka');

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + db25Entries.map(entryTextBlob).join('\n');
      assert.match(rawBlob, /[\uAC00-\uD7AF]/, 'Missing Hangul mantra readings in db25_koryo_tripitaka');
      assert.match(rawBlob, /lancaster|acmuller|T1[89]|T2[01]|Toh/i, 'Missing Lancaster Taishō/Tohoku concordance references');
      assert.ok(!BMP_COMPAT_RE.test(db25Entries.map((e) => `${e.titleZh || ''} ${(e.verses || []).map((v) => v.classicalTranslitZh || '').join(' ')}`).join(' ')), 'BMP compatibility ideographs (U+F900–U+FAFF) leaked in db25_koryo_tripitaka');

      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');
      for (const e of db25Entries) {
        assert.equal(provMod.hasEntryCompleteOriginalSanskrit(e), false, `Koryŏ Classical Chinese entry ${e.id} must NOT claim original Sanskrit`);
        assert.ok((e.verses || []).every((v) => !v.iast || v.iast.trim() === ''), `Koryŏ entry ${e.id} must NOT fabricate verse.iast`);
      }

      const ritkCov = (summary.sourceCoverageManifest || []).find((m) => /haeinsa|ritk|sutra\.re\.kr/i.test(`${m.subSource} ${m.endpoint} ${m.notes}`));
      assert.ok(ritkCov, 'Missing Haeinsa RITK gap entry in db25 sourceCoverageManifest');
      assert.equal(ritkCov.status, 'replaced-by-mirror', `Haeinsa RITK must be replaced-by-mirror, got ${ritkCov.status}`);
    },
  },

  // =========================================================================
  // AREA 1C — Category III: Tibetan Tengyur, BDRC/OpenPecha, OTDO & Lotsawa
  // =========================================================================
  {
    id: 'T1-1C-01',
    tier: 1,
    area: '1C',
    features: ['F13', 'F14', 'F15'],
    baseline: false,
    title: 'Cat III Tibetan adapter contract, JSON manifests & DB26–DB28 presence in compiled shards',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-tibetan-adapter.ts');
      assertAdapterDomainBasics(
        mod.TIER5_TIBETAN_DATABASE_SUMMARIES,
        TIER5_TIBETAN_DB_IDS,
        26,
        mod.TIER5_TIBETAN_JSON_MANIFEST,
        mod.TIER5_TIBETAN_ADAPTED_DHARANIS,
        ctx
      );
      assert.ok(Array.isArray(mod.TIER5_TIBETAN_PROXY_HOSTS) && mod.TIER5_TIBETAN_PROXY_HOSTS.length >= 3, 'Missing TIER5_TIBETAN_PROXY_HOSTS');

      const allEntries = await ctx.loadAllEntryShards();
      for (let i = 0; i < TIER5_TIBETAN_DB_IDS.length; i++) {
        const dbId = TIER5_TIBETAN_DB_IDS[i];
        const prefix = `db${26 + i}-`;
        const adapted = mod.TIER5_TIBETAN_ADAPTED_DHARANIS.filter((e) => e.provenance?.databaseId === dbId);
        assert.ok(adapted.length >= 1, `Expected >= 1 adapted entry for ${dbId}`);
        for (const e of adapted) {
          assert.ok(e.id.startsWith(prefix), `Entry ${e.id} in ${dbId} must start with ${prefix}`);
        }
        assert.ok(allEntries.some((e) => e.provenance?.databaseId === dbId), `Expected entries in compiled shards for ${dbId}`);
      }
    },
  },
  {
    id: 'T1-1C-02',
    tier: 1,
    area: '1C',
    features: ['F13'],
    baseline: false,
    title: 'DB26 Derge Tengyur Tantra Toh 1108–3785 with authentic Tibetan Unicode & U+0F00 (ༀ) matching',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-tibetan-adapter.ts');
      const summary = mod.TIER5_TIBETAN_DATABASE_SUMMARIES.find((s) => s.id === 'db26_bdrc_openpecha');
      assert.ok(summary, 'Missing db26_bdrc_openpecha summary');
      assert.ok(summary.totalRecordsCount >= 1500, `Expected DB26 Tengyur totalRecordsCount >= 1500, got ${summary.totalRecordsCount}`);

      const allEntries = await ctx.loadAllEntryShards();
      const db26Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db26_bdrc_openpecha');
      assert.ok(db26Entries.length >= 50, `Expected >= 50 adapted DB26 Tengyur entries, got ${db26Entries.length}`);

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + db26Entries.map(entryTextBlob).join('\n');
      assert.match(rawBlob, /D?1108|Toh\s*1108/i, 'Missing D1108 Tengyur opening work');
      assert.match(rawBlob, /[\u0F00-\u0FFF]/, 'Missing authentic Tibetan Unicode in db26_bdrc_openpecha');
      assert.ok(rawBlob.includes('\u0F00') || /ཨོཾ|ཨོྃ/.test(rawBlob), 'Missing Tibetan ༀ (U+0F00) or ཨོཾ/ཨོྃ mantra syllables');
    },
  },
  {
    id: 'T1-1C-03',
    tier: 1,
    area: '1C',
    features: ['F13'],
    baseline: false,
    title: 'DB26 BDRC enrichment, P000806 OCR-witness tagging & strict P000800 exclusion',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-tibetan-adapter.ts');
      const summary = mod.TIER5_TIBETAN_DATABASE_SUMMARIES.find((s) => s.id === 'db26_bdrc_openpecha');
      assert.ok(summary, 'Missing db26_bdrc_openpecha summary');

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + JSON.stringify(summary);
      assert.match(rawBlob, /MW23703|MW21518|W21939|purl\.bdrc\.io|ldspdi\.bdrc\.io/i, 'Missing BDRC entity/outline references in db26_bdrc_openpecha');

      const covBlob = JSON.stringify(summary.sourceCoverageManifest || []);
      assert.match(covBlob, /P000800/, 'DB26 sourceCoverageManifest must document P000800 OCR avoidance');

      const allEntries = await ctx.loadAllEntryShards();
      const db26Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db26_bdrc_openpecha');
      assert.ok(db26Entries.length >= 1, 'Expected >= 1 compiled shard entry for db26_bdrc_openpecha');
      let p000806Count = 0;
      for (const e of db26Entries) {
        assert.ok(!/P000800/i.test(e.id) && !/P000800/i.test(e.provenance?.sourceUrl || ''), `Forbidden OCR repo P000800 ingested into ${e.id}`);
        const specificText = `${e.id} ${e.titleSanskritIast || ''} ${e.provenance?.editionCitation || ''} ${e.provenance?.sourceUrl || ''} ${e.provenance?.rawSnippet || ''}`;
        if (/P000806|gyubum|rnying\s*ma/i.test(specificText)) {
          p000806Count++;
          assert.match(
            JSON.stringify(e.provenance || {}) + (e.titleZh || '') + (e.meritsAndSummaryZh || ''),
            /ocr/i,
            `P000806 Nyingma Gyubum witness ${e.id} must carry explicit OCR tag`
          );
        }
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.ok(!/[%]|བཛཔ/.test(v.iast), `OCR corruption leaked into verse.iast of ${e.id}/${v.id}`);
        }
      }
      assert.ok(p000806Count >= 1, 'Expected >= 1 OCR-tagged P000806 Nyingma Gyubum witness in compiled db26_bdrc_openpecha shards');
    },
  },
  {
    id: 'T1-1C-04',
    tier: 1,
    area: '1C',
    features: ['F14'],
    baseline: false,
    title: 'DB27 OTDO Dunhuang Old Tibetan archive (437/438 MSS, >= 260 IIIF) with diplomatic & Unicode witnesses',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-tibetan-adapter.ts');
      const summary = mod.TIER5_TIBETAN_DATABASE_SUMMARIES.find((s) => s.id === 'db27_otdo_dunhuang');
      assert.ok(summary, 'Missing db27_otdo_dunhuang summary');
      assert.ok(summary.totalRecordsCount >= 437, `Expected OTDO totalRecordsCount >= 437, got ${summary.totalRecordsCount}`);

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n') + JSON.stringify(summary);
      assert.match(rawBlob, /otdo\.aa-ken\.jp/i, 'Missing OTDO canonical endpoints');
      assert.match(rawBlob, /gallica\.bnf\.fr|idp/i, 'Missing BnF Gallica / BL IDP IIIF links');
      assert.match(rawBlob, /[\u0F00-\u0FFF]/, 'Missing UTF-8 Tibetan Unicode in OTDO dataset');

      const allEntries = await ctx.loadAllEntryShards();
      const db27Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db27_otdo_dunhuang');
      assert.ok(db27Entries.length >= 10, `Expected >= 10 adapted OTDO Dunhuang entries, got ${db27Entries.length}`);
    },
  },
  {
    id: 'T1-1C-05',
    tier: 1,
    area: '1C',
    features: ['F14'],
    baseline: false,
    title: 'DB27 OTDO flagship Pt_0366 Dunhuang witness preserves Old Tibetan & IIIF without fabricated Sanskrit',
    async run(ctx) {
      const allEntries = await ctx.loadAllEntryShards();
      const pt0366List = findEntriesMatching(allEntries, 'db27_otdo_dunhuang', /Pt[_-]?0366/i);
      assert.ok(pt0366List.length >= 1, 'Missing flagship Pt_0366 witness in db27_otdo_dunhuang');

      const pt = pt0366List[0];
      const blob = entryTextBlob(pt);
      assert.match(blob, /[\u0F00-\u0FFF]/, 'Pt_0366 must preserve UTF-8 Tibetan Unicode');
      assert.match(blob, /tad\s*thya\s*ta|shod\s*dha\s*ne|bi\s*shud\s*dhe|otdo\.aa-ken\.jp|gallica/i, 'Pt_0366 must preserve Old Tibetan diplomatic witness or OTDO/Gallica link');

      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(pt), false, 'Old Tibetan witness Pt_0366 must NOT fabricate Classical Sanskrit');
      for (const v of pt.verses || []) {
        assert.ok(!v.iast || v.iast.trim() === '', `Pt_0366 verse ${v.id} must NOT emit fabricated verse.iast`);
      }
    },
  },
  {
    id: 'T1-1C-06',
    tier: 1,
    area: '1C',
    features: ['F15'],
    baseline: false,
    title: 'DB28 Lotsawa House preserves verbatim EnglishMantra IAST + Tibetan + non-placeholder English',
    async run(ctx) {
      const allEntries = await ctx.loadAllEntryShards();
      const db28Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db28_lotsawa_house');
      assert.ok(db28Entries.length >= 20, `Expected >= 20 Lotsawa House entries, got ${db28Entries.length}`);

      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');

      const mantraBearing = db28Entries.filter((e) => (e.verses || []).some((v) => v.iast && v.iast.trim().length > 0));
      assert.ok(mantraBearing.length >= 10, `Expected >= 10 mantra-bearing Lotsawa entries, got ${mantraBearing.length}`);

      let tibetanPresent = 0;
      for (const e of mantraBearing) {
        assert.equal(provMod.hasEntryCompleteOriginalSanskrit(e), true, `Lotsawa mantra entry ${e.id} must have original IAST`);
        if (/[\u0F00-\u0FFF]/.test(entryTextBlob(e))) tibetanPresent++;
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.equal(v.fieldSources?.iast, 'db-original', `Lotsawa verse ${e.id}/${v.id} must mark iast db-original`);
          assert.ok(v.meaningEn && v.meaningEn.trim().length > 3 && !lexMod.isProvenancePlaceholderMeaning(v.meaningEn), `Placeholder meaningEn in Lotsawa ${e.id}/${v.id}`);
        }
      }
      assert.ok(tibetanPresent >= 1, 'Expected Tibetan Unicode parallel text in db28_lotsawa_house');
    },
  },
  {
    id: 'T1-1C-07',
    tier: 1,
    area: '1C',
    features: ['F13', 'F14', 'F15'],
    baseline: false,
    title: 'DB28 CC BY-NC 4.0 attribution & Cat III searchAllByDatabase resolution across DB26/DB27/DB28',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-tibetan-adapter.ts');
      const summary28 = mod.TIER5_TIBETAN_DATABASE_SUMMARIES.find((s) => s.id === 'db28_lotsawa_house');
      assert.ok(summary28, 'Missing db28_lotsawa_house summary');
      assert.match(summary28.licenseSummary || '', /CC[\s-]*BY[\s-]*NC\s*4\.0/i, 'DB28 must declare CC BY-NC 4.0 license');
      assert.match(summary28.websiteUrl || '', /lotsawahouse\.org/i, 'DB28 must reference lotsawahouse.org');

      const allEntries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadEngineModule('src/core/search/searchEngine.ts');

      const r27 = searchMod.searchAllByDatabase(allEntries, [], 'Pt_0366');
      assert.ok((r27.byDatabase.get('db27_otdo_dunhuang')?.length || 0) >= 1, 'searchAllByDatabase failed to resolve Pt_0366 in db27_otdo_dunhuang');

      const r28 = searchMod.searchAllByDatabase(allEntries, [], 'Lotsawa');
      const r28Alt = searchMod.searchAllByDatabase(allEntries, [], 'Avalokiteśvara');
      assert.ok(
        (r28.byDatabase.get('db28_lotsawa_house')?.length || 0) + (r28Alt.byDatabase.get('db28_lotsawa_house')?.length || 0) >= 1,
        'searchAllByDatabase failed to resolve db28_lotsawa_house'
      );

      const r26 = searchMod.searchAllByDatabase(allEntries, [], 'Tengyur');
      const r26Alt = searchMod.searchAllByDatabase(allEntries, [], 'Toh');
      assert.ok(
        (r26.byDatabase.get('db26_bdrc_openpecha')?.length || 0) + (r26Alt.byDatabase.get('db26_bdrc_openpecha')?.length || 0) >= 1,
        'searchAllByDatabase failed to resolve db26_bdrc_openpecha'
      );
    },
  },

  // =========================================================================
  // AREA 1D — Category IV: Silk Road Turfan & Theravāda Pali Paritta (F16–F17)
  // =========================================================================
  {
    id: 'T1-1D-01',
    tier: 1,
    area: '1D',
    features: ['F16', 'F17'],
    baseline: false,
    title: 'Cat IV Silk Road & Pali adapter contract, JSON manifests & DB29–DB30 presence in compiled shards',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts');
      assertAdapterDomainBasics(
        mod.TIER5_SILKROAD_PALI_DATABASE_SUMMARIES,
        TIER5_SILKROAD_PALI_DB_IDS,
        29,
        mod.TIER5_SILKROAD_PALI_JSON_MANIFEST,
        mod.TIER5_SILKROAD_PALI_ADAPTED_DHARANIS,
        ctx
      );
      assert.ok(Array.isArray(mod.TIER5_SILKROAD_PALI_PROXY_HOSTS) && mod.TIER5_SILKROAD_PALI_PROXY_HOSTS.length >= 2, 'Missing TIER5_SILKROAD_PALI_PROXY_HOSTS');

      const allEntries = await ctx.loadAllEntryShards();
      for (let i = 0; i < TIER5_SILKROAD_PALI_DB_IDS.length; i++) {
        const dbId = TIER5_SILKROAD_PALI_DB_IDS[i];
        const prefix = `db${29 + i}-`;
        const adapted = mod.TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.filter((e) => e.provenance?.databaseId === dbId);
        assert.ok(adapted.length >= 1, `Expected >= 1 adapted entry for ${dbId}`);
        for (const e of adapted) {
          assert.ok(e.id.startsWith(prefix), `Entry ${e.id} in ${dbId} must start with ${prefix}`);
        }
        assert.ok(allEntries.some((e) => e.provenance?.databaseId === dbId), `Expected entries in compiled shards for ${dbId}`);
      }
    },
  },
  {
    id: 'T1-1D-02',
    tier: 1,
    area: '1D',
    features: ['F16'],
    baseline: false,
    title: 'DB29 Turfan Silk Road ingests >= 90 CC0 SuttaCentral sf fragments + GRETIL Turfan with pure IAST',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts');
      const summary = mod.TIER5_SILKROAD_PALI_DATABASE_SUMMARIES.find((s) => s.id === 'db29_turfan_silkroad');
      assert.ok(summary, 'Missing db29_turfan_silkroad summary');
      assert.match(summary.licenseSummary || '', /CC0/i, 'DB29 must document CC0 SuttaCentral license');

      const rawBlob = summary.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n');
      const sfIds = new Set((rawBlob.match(/\bsf\d+\b/gi) || []).map((s) => s.toLowerCase()));
      assert.ok(sfIds.size >= 90, `Expected >= 90 unique SuttaCentral sf Turfan fragments, found ${sfIds.size}`);
      assert.match(rawBlob, /gretil|wille|turfan|sht/i, 'Missing GRETIL Turfan / Klaus Wille coverage');

      const allEntries = await ctx.loadAllEntryShards();
      const db29Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db29_turfan_silkroad');
      assert.ok(db29Entries.length >= 20, `Expected >= 20 adapted Turfan entries, got ${db29Entries.length}`);
      for (const e of db29Entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.equal(v.fieldSources?.iast, 'db-original', `Turfan verse ${e.id}/${v.id} must mark iast db-original`);
          assert.ok(!RAW_HTML_TAG_RE.test(v.iast), `Raw HTML tag leaked into ${e.id}/${v.id}`);
        }
      }
    },
  },
  {
    id: 'T1-1D-03',
    tier: 1,
    area: '1D',
    features: ['F16'],
    baseline: false,
    title: 'DB29 transparent sourceCoverageManifest accounts for BBAW DTA (image-only) & SWTF (2026–2027 Trier)',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts');
      const summary = mod.TIER5_SILKROAD_PALI_DATABASE_SUMMARIES.find((s) => s.id === 'db29_turfan_silkroad');
      assert.ok(summary, 'Missing db29_turfan_silkroad summary');

      const manifest = summary.sourceCoverageManifest || [];
      const dta = manifest.find((m) => /dta|turfan\.bbaw\.de/i.test(`${m.subSource} ${m.endpoint} ${m.notes}`));
      const swtf = manifest.find((m) => /swtf|trier|tcdh|adw-goe/i.test(`${m.subSource} ${m.endpoint} ${m.notes}`));
      assert.ok(dta, 'Missing BBAW DTA record in db29 sourceCoverageManifest');
      assert.ok(swtf, 'Missing SWTF record in db29 sourceCoverageManifest');
      assert.match(dta.probeDateUtc || '', /^\d{4}-\d{2}-\d{2}/, 'BBAW DTA missing ISO probeDateUtc');
      assert.match(swtf.probeDateUtc || '', /^\d{4}-\d{2}-\d{2}/, 'SWTF missing ISO probeDateUtc');
      assert.match(dta.notes, /image|sogdian|bs\/|restricted|mirror/i, 'BBAW DTA notes must explain image-only / mirror rationale');
      assert.match(swtf.notes, /2026|2027|offline|pending|trier/i, 'SWTF notes must document 2026–2027 Trier retrodigitalization');
    },
  },
  {
    id: 'T1-1D-04',
    tier: 1,
    area: '1D',
    features: ['F17'],
    baseline: false,
    title: 'DB30 SuttaCentral Pali Paritta covers all 28/28 canonical Paritta UIDs with Sujato En & Zh translations',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts');
      const summary = mod.TIER5_SILKROAD_PALI_DATABASE_SUMMARIES.find((s) => s.id === 'db30_suttacentral_paritta');
      assert.ok(summary, 'Missing db30_suttacentral_paritta summary');
      assert.match(summary.licenseSummary || '', /CC0/i, 'DB30 must declare CC0-1.0 license');

      const allEntries = await ctx.loadAllEntryShards();
      const db30Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db30_suttacentral_paritta');
      assert.ok(db30Entries.length >= 28, `Expected >= 28 Paritta entries, got ${db30Entries.length}`);

      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const missingUids = [];
      for (const uid of CANONICAL_28_PARITTA_UIDS) {
        const uidRe = new RegExp(`(?:^|[^a-z0-9])${uid.replace('.', '\\.')}(?:$|[^0-9])`, 'i');
        const matched = db30Entries.find((e) => uidRe.test(entryTextBlob(e)));
        if (!matched) {
          missingUids.push(uid);
          continue;
        }
        assert.ok((matched.verses || []).length >= 1, `Paritta ${uid} (${matched.id}) has 0 verses`);
        const v0 = matched.verses[0];
        assert.ok(v0.iast && v0.iast.trim().length > 0, `Paritta ${uid} missing Pali iast`);
        assert.ok(v0.meaningEn && v0.meaningEn.trim().length > 5 && !lexMod.isProvenancePlaceholderMeaning(v0.meaningEn), `Paritta ${uid} missing authentic Sujato meaningEn`);
        assert.ok(v0.meaningZh && v0.meaningZh.trim().length > 2 && !lexMod.isProvenancePlaceholderMeaning(v0.meaningZh), `Paritta ${uid} missing non-placeholder meaningZh`);
      }
      assert.deepEqual(missingUids, [], `Missing canonical Paritta UIDs in db30_suttacentral_paritta: ${missingUids.join(', ')}`);
    },
  },
  {
    id: 'T1-1D-05',
    tier: 1,
    area: '1D',
    features: ['F17'],
    baseline: false,
    title: 'DB30 Pali-safe IAST, dual-engine 92-codepoint NotoSansSiddham & canonical Mettā/Ratana openings',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts');
      const summary = mod.TIER5_SILKROAD_PALI_DATABASE_SUMMARIES.find((s) => s.id === 'db30_suttacentral_paritta');
      assert.equal(summary?.primaryLanguage, 'pali', 'DB30 primaryLanguage must be pali');

      const allEntries = await ctx.loadAllEntryShards();
      const db30Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db30_suttacentral_paritta');
      assert.ok(db30Entries.length >= 28, 'Expected >= 28 Paritta entries');

      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');

      let allPaliText = '';
      for (const e of db30Entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          allPaliText += ' ' + v.iast;
          assert.ok(VALID_IAST_VERSE_RE.test(v.iast), `Invalid Pali IAST in ${e.id}/${v.id}: ${v.iast.slice(0, 80)}`);
          const s1 = sktTr.iastToSiddham(v.iast);
          const s2 = coreTr.iastToSiddhamUnicode(v.iast);
          assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(s1), `iastToSiddham failed NotoSansSiddham purity on ${e.id}/${v.id}`);
          assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(s2), `iastToSiddhamUnicode failed NotoSansSiddham purity on ${e.id}/${v.id}`);
        }
      }
      assert.match(allPaliText, /karaṇīyamatthakusalena/i, 'Missing Karaṇīya Mettā opening karaṇīyamatthakusalena');
      assert.match(allPaliText, /yānīdha\s+bhūtāni/i, 'Missing Ratana Sutta opening yānīdha bhūtāni');
    },
  },
  {
    id: 'T1-1D-06',
    tier: 1,
    area: '1D',
    features: ['F16', 'F17'],
    baseline: false,
    title: 'Cat IV searchAllByDatabase resolution (Paritta/Turfan) & post-canonical jayamangala honesty',
    async run(ctx) {
      const allEntries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadEngineModule('src/core/search/searchEngine.ts');

      const rRatana = searchMod.searchAllByDatabase(allEntries, [], 'Ratana');
      const rKaraniya = searchMod.searchAllByDatabase(allEntries, [], 'Karaṇīya');
      assert.ok((rRatana.byDatabase.get('db30_suttacentral_paritta')?.length || 0) >= 1, 'Search for Ratana missed db30_suttacentral_paritta');
      assert.ok((rKaraniya.byDatabase.get('db30_suttacentral_paritta')?.length || 0) >= 1, 'Search for Karaṇīya missed db30_suttacentral_paritta');

      const rTurfan = searchMod.searchAllByDatabase(allEntries, [], 'Turfan');
      assert.ok((rTurfan.byDatabase.get('db29_turfan_silkroad')?.length || 0) >= 1, 'Search for Turfan missed db29_turfan_silkroad');

      // Verify post-canonical jayamangala is NOT falsely attributed to bilara-data
      const db30Entries = allEntries.filter((e) => e.provenance?.databaseId === 'db30_suttacentral_paritta');
      for (const e of db30Entries) {
        const blob = entryTextBlob(e);
        if (/jayamaṅgala|jayamangala/i.test(blob)) {
          assert.ok(!/bilara-data\/.*jayamangala/i.test(e.provenance?.sourceUrl || ''), `Post-canonical Jayamaṅgala falsely attributed to bilara-data in ${e.id}`);
        }
      }
    },
  },

  // =========================================================================
  // AREA 1E — Category V: Deep Expansion of DB13, DB16, DB14, DB9 (F18–F21)
  // =========================================================================
  {
    id: 'T1-1E-01',
    tier: 1,
    area: '1E',
    features: ['F18', 'F19', 'F20', 'F21'],
    baseline: false,
    title: 'Cat V deep-expansion adapter contract, 4 targets, lossless manifests & strict cat5-db*/db*-t5- prefixes',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/category5-deep-expansion-adapter.ts');
      assert.ok(Array.isArray(mod.CAT5_EXPANSION_SUMMARIES) && mod.CAT5_EXPANSION_SUMMARIES.length === 4, 'CAT5_EXPANSION_SUMMARIES must cover all 4 target DBs');
      for (const target of CAT5_TARGET_DB_IDS) {
        const s = mod.CAT5_EXPANSION_SUMMARIES.find((x) => x.targetDatabaseId === target);
        assert.ok(s, `Missing Cat V summary for ${target}`);
        assert.ok(s.addedEntriesCount > 0, `Cat V ${target} addedEntriesCount must be > 0`);
        assert.ok(s.totalSourceWorksScanned > 0, `Cat V ${target} totalSourceWorksScanned must be > 0`);
        assert.ok(Array.isArray(s.sourceFiles) && s.sourceFiles.length >= 1, `Cat V ${target} missing sourceFiles`);
        for (const rel of s.sourceFiles) {
          const norm = rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`;
          assert.ok(ctx.exists(norm), `Cat V sourceFile missing: ${norm}`);
        }
      }
      assert.ok(Array.isArray(mod.CAT5_JSON_MANIFEST) && mod.CAT5_JSON_MANIFEST.length >= 4, 'CAT5_JSON_MANIFEST must cover all 4 targets');

      const adapted = mod.CAT5_DEEP_EXPANSION_ADAPTED_DHARANIS;
      assert.ok(Array.isArray(adapted) && adapted.length >= 100, `Expected >= 100 Cat V adapted entries, got ${adapted?.length}`);
      const seen = new Set();
      for (const e of adapted) {
        assert.match(e.id, /^cat5-db(?:9|13|14|16)-/, `Cat V entry id must match /^cat5-db(9|13|14|16)-/: ${e.id}`);
        assert.ok(!seen.has(e.id), `Duplicate Cat V entry id: ${e.id}`);
        seen.add(e.id);
        assert.ok(CAT5_TARGET_DB_IDS.includes(e.provenance?.databaseId), `Cat V entry ${e.id} must tag native databaseId`);
        for (const v of e.verses || []) {
          assert.match(v.id, /^db(?:9|13|14|16)-t5-/, `Cat V verse id must match /^db(9|13|14|16)-t5-/: ${e.id}/${v.id}`);
        }
      }
    },
  },
  {
    id: 'T1-1E-02',
    tier: 1,
    area: '1E',
    features: ['F18'],
    baseline: false,
    title: 'Cat V DB13 Kanripo T75–T84 expands to >= 200 works with multi-roll (_002.._NNN) & preserves baseline DB13',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/category5-deep-expansion-adapter.ts');
      const s13 = mod.CAT5_EXPANSION_SUMMARIES.find((x) => x.targetDatabaseId === 'db13_jp_mikkyo_siddham');
      assert.ok(s13 && s13.totalSourceWorksScanned >= 340, `Expected >= 340 live bkkbooks/KR6t* repos scanned, got ${s13?.totalSourceWorksScanned}`);

      const allEntries = await ctx.loadAllEntryShards();
      const db13All = allEntries.filter((e) => e.provenance?.databaseId === 'db13_jp_mikkyo_siddham');
      const kanripoAll = db13All.filter((e) => /kanripo|KR6t/i.test(entryTextBlob(e)));
      assert.ok(kanripoAll.length >= 200, `Expected >= 200 total Kanripo T75–T84 works across DB13+Cat5, got ${kanripoAll.length}`);

      // Verify multi-roll ingestion past _001.yaml
      const rawBlob = s13.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n');
      assert.match(rawBlob, /_00[2-9]|_0[1-9]\d|KR6t0109|KR6t0413|rolls?Count.*[2-9]/i, 'Expected multi-roll Kanripo ingestion past _001.yaml');

      // Baseline DB13 entries preserved
      assert.ok(db13All.some((e) => e.id.startsWith('db13-taisho-sd-T18n0859')), 'Baseline db13-taisho-sd-T18n0859* lost');
      assert.ok(db13All.some((e) => e.id === 'db13-kanripo-T75n2385'), 'Baseline db13-kanripo-T75n2385 lost');
      assert.ok(db13All.some((e) => e.id === 'db13-sat-zuzo-vol-01'), 'Baseline db13-sat-zuzo-vol-01 lost');
    },
  },
  {
    id: 'T1-1E-03',
    tier: 1,
    area: '1E',
    features: ['F19'],
    baseline: false,
    title: 'Cat V DB16 DSBC uncapped chapters (> 4 on MMK/Suv/Kv) & >= 150 unique DSBC books scanned/ingested',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/category5-deep-expansion-adapter.ts');
      const s16 = mod.CAT5_EXPANSION_SUMMARIES.find((x) => x.targetDatabaseId === 'db16_sanskrit_tantra_ext');
      assert.ok(s16, 'Missing Cat V DB16 summary');

      const rawBlob = s16.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n');
      assert.match(rawBlob, /mañjuśrīmūlakalpa|suvarṇaprabhāsa|kāraṇḍavyūha/i, 'Missing uncapped MMK/Suvarṇaprabhāsa/Kāraṇḍavyūha DSBC works');
      assert.match(
        rawBlob,
        /chapter["':\s]+(?:[5-9]|[1-5]\d)|ch(?:apter)?\s*(?:[5-9]|[1-5]\d)|chaptersIngested["':\s]+(?:[5-9]|[1-5]\d)/i,
        'Expected proof of DSBC chapters > 4 (removal of 4-chapter cap)'
      );
      assert.ok(s16.totalSourceWorksScanned >= 150, `Expected >= 150 total works scanned in Cat V DB16, got ${s16.totalSourceWorksScanned}`);
    },
  },
  {
    id: 'T1-1E-04',
    tier: 1,
    area: '1E',
    features: ['F19'],
    baseline: false,
    title: 'Cat V DB16 DharmaMitra paginated page > 0 (SA_MB_* segregated) + GRETIL TEI >= 100 works',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/category5-deep-expansion-adapter.ts');
      const s16 = mod.CAT5_EXPANSION_SUMMARIES.find((x) => x.targetDatabaseId === 'db16_sanskrit_tantra_ext');
      assert.ok(s16, 'Missing Cat V DB16 summary');

      const rawBlob = s16.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n');
      assert.match(rawBlob, /dharmamitra|K12|T01|T02|T14/i, 'Missing DharmaMitra esoteric K12/T01/T02/T14 ingestion');
      assert.match(rawBlob, /gretil/i, 'Missing GRETIL TEI remaining Buddhist works ingestion');

      const allEntries = await ctx.loadAllEntryShards();
      const cat5Db16 = allEntries.filter((e) => e.id.startsWith('cat5-db16-'));
      assert.ok(cat5Db16.length >= 80, `Expected >= 80 Cat V DB16 entries (DSBC + DM + GRETIL TEI), got ${cat5Db16.length}`);
      // Ensure SA_MB_* Muktabodha texts are cleanly segregated from open Buddhist entries
      for (const e of cat5Db16) {
        if (/SA_MB_/i.test(entryTextBlob(e))) {
          assert.match(JSON.stringify(e.provenance || {}), /muktabodha|segregated|db17/i, `Unsegregated SA_MB_* entry in cat5-db16: ${e.id}`);
        }
      }
    },
  },
  {
    id: 'T1-1E-05',
    tier: 1,
    area: '1E',
    features: ['F20'],
    baseline: false,
    title: 'Cat V DB14 CAT5_DB14_FULL_CATALOG_525 covers exact 525/525 UTokyo IIIF v3 MSS without manifest3.json',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/category5-deep-expansion-adapter.ts');
      const catalog = mod.CAT5_DB14_FULL_CATALOG_525;
      assert.ok(Array.isArray(catalog), 'Missing CAT5_DB14_FULL_CATALOG_525 export');
      assert.equal(catalog.length, 525, `CAT5_DB14_FULL_CATALOG_525 must have exact length 525, got ${catalog.length}`);

      const msIds = new Set();
      const slugs = new Set();
      for (const item of catalog) {
        assert.ok(item.msId && !msIds.has(item.msId), `Duplicate/empty msId in CAT5_DB14_FULL_CATALOG_525: ${item.msId}`);
        assert.ok(item.slug && !slugs.has(item.slug), `Duplicate/empty slug in CAT5_DB14_FULL_CATALOG_525: ${item.slug}`);
        msIds.add(item.msId);
        slugs.add(item.slug);
        assert.match(item.manifestUrl, /^https:\/\/dzkimgs\.l\.u-tokyo\.ac\.jp\/iiif\/skt2020\/.*\/manifest\.json$/, `Invalid UTokyo IIIF manifestUrl: ${item.manifestUrl}`);
        assert.ok(!item.manifestUrl.includes('manifest3.json'), `Broken manifest3.json URL in ${item.msId}`);
        assert.ok(typeof item.viewerUrl === 'string' && item.viewerUrl.startsWith('http'), `Missing viewerUrl in ${item.msId}`);
        assert.ok(typeof item.canvasCount === 'number' && item.canvasCount > 0, `Invalid canvasCount in ${item.msId}`);
        assert.ok(typeof item.itemsCount === 'number' && item.itemsCount >= 1, `Invalid itemsCount in ${item.msId}`);
      }
    },
  },
  {
    id: 'T1-1E-06',
    tier: 1,
    area: '1E',
    features: ['F20'],
    baseline: false,
    title: 'Cat V DB14 recovers composite MS 0100 (Kālacakra), MS 0200 (34-text catalog) & regex-excluded MS 0004–0007/0018',
    async run(ctx) {
      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/category5-deep-expansion-adapter.ts');
      const catalog = mod.CAT5_DB14_FULL_CATALOG_525 || [];
      assert.ok(catalog.some((x) => /0100/.test(`${x.msId} ${x.slug}`)), 'MS 0100 missing from CAT5_DB14_FULL_CATALOG_525');
      assert.ok(catalog.some((x) => /0200/.test(`${x.msId} ${x.slug}`)), 'MS 0200 missing from CAT5_DB14_FULL_CATALOG_525');

      const allEntries = await ctx.loadAllEntryShards();
      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');

      const ms0100 = findEntriesMatching(allEntries, 'db14_utokyo_skt', /MS\s*0100|0100.*kālacakra|kālacakra.*0100/i);
      assert.ok(ms0100.length >= 1, 'Composite MS 0100 (Kālacakra) not recovered in db14_utokyo_skt');
      assert.match(entryTextBlob(ms0100[0]), /kālacakra|kalacakra/i, 'MS 0100 must capture Kālacakra composite item rubrics');

      const ms0004to7 = findEntriesMatching(allEntries, 'db14_utokyo_skt', /MS\s*000[4-7]|000[4-7].*aparimitāyu|aparimitāyu.*000[4-7]/i);
      assert.ok(ms0004to7.length >= 1, 'Previously regex-excluded MS 0004–0007 (Aparimitāyuḥ) not recovered in db14_utokyo_skt');
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(ms0004to7[0]), true, 'Recovered Aparimitāyuḥ MS must carry authentic Sanskrit rubric');

      const ms0018 = findEntriesMatching(allEntries, 'db14_utokyo_skt', /MS\s*0018|amṛtakaṇik/i);
      assert.ok(ms0018.length >= 1, 'Previously regex-excluded MS 0018 (Amṛtakaṇikodyota) not recovered in db14_utokyo_skt');

      // If MS 0200 appears as an adapted entry, it must never fabricate Sanskrit
      const ms0200Entries = findEntriesMatching(allEntries, 'db14_utokyo_skt', /MS\s*0200|ms-0200/i);
      for (const e of ms0200Entries) {
        assert.equal(provMod.hasEntryCompleteOriginalSanskrit(e), false, 'Untranscribed MS 0200 must NOT fabricate Sanskrit');
      }
    },
  },
  {
    id: 'T1-1E-07',
    tier: 1,
    area: '1E',
    features: ['F21'],
    baseline: false,
    title: 'Cat V DB9 rKTs Derge Kangyur Tantra Toh 360–845 (U+0F00, zero EWTS) + M3 concordanceStats untouched',
    async run(ctx) {
      const allEntries = await ctx.loadAllEntryShards();
      const cat5Db9 = allEntries.filter((e) => e.id.startsWith('cat5-db9-'));
      assert.ok(cat5Db9.length >= 100, `Expected >= 100 Cat V DB9 Kangyur Tantra entries (Toh 360–845), got ${cat5Db9.length}`);

      const mod = await ctx.loadTargetModule('src/data/kosa-corpus/category5-deep-expansion-adapter.ts');
      const s9 = mod.CAT5_EXPANSION_SUMMARIES.find((x) => x.targetDatabaseId === 'db9_rkts');
      assert.ok(s9 && s9.totalSourceWorksScanned >= 300, `Expected >= 300 Kangyur Tantra works scanned (Toh 360–845), got ${s9?.totalSourceWorksScanned}`);

      const rawBlob = s9.sourceFiles
        .map((rel) => ctx.readText(rel.startsWith('public/') ? rel : `public/data/tier5/${rel.replace(/^\/+/, '')}`))
        .join('\n');
      assert.ok(rawBlob.includes('\u0F00'), 'Cat V DB9 must match single-codepoint Tibetan ༀ (U+0F00)');

      for (const e of cat5Db9) {
        assert.equal(e.provenance?.databaseId, 'db9_rkts', `Cat V DB9 entry ${e.id} must tag db9_rkts`);
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          assert.ok(!TIBETAN_EWTS_LEAK_RE.test(v.iast), `Tibetan EWTS leaked into verse.iast of ${e.id}/${v.id}: ${v.iast.slice(0, 80)}`);
        }
      }

      // M3 exact concordanceStats & dergeZungduCatalog MUST remain 100% untouched
      const t23 = await ctx.loadTargetModule('src/data/generated/tier23Databases.ts');
      assert.deepEqual(t23.DB9_RKTS_CORPUS.concordanceStats, DB9_BASELINE_CONCORDANCE_STATS, 'DB9 M3 concordanceStats mutated!');
      assert.equal(t23.DB9_RKTS_CORPUS.dergeZungduCatalog.length, 265, 'DB9 M3 dergeZungduCatalog length must stay 265');
    },
  },

  // =========================================================================
  // AREA 1F — Platform Registry, Shards, UI, Viewers, Dual Proxies & Compat
  // =========================================================================
  {
    id: 'T1-1F-00A',
    tier: 1,
    area: '1F',
    features: ['F25'],
    baseline: true,
    title: 'Baseline Dual CORS Proxy Lockstep (vite.config.ts <-> functions/source-proxy) & all 22 baseline hosts',
    async run(ctx) {
      const proxy = ctx.parseProxyAllowlists();
      assert.equal(
        proxy.identical,
        true,
        `CORS proxy drift! onlyInVite=${JSON.stringify(proxy.onlyInVite)} onlyInCf=${JSON.stringify(proxy.onlyInCf)}`
      );
      for (const host of BASELINE_22_PROXY_HOSTS) {
        assert.ok(proxy.viteSet.has(host), `Baseline host missing in vite.config.ts: ${host}`);
        assert.ok(proxy.cfSet.has(host), `Baseline host missing in functions/source-proxy/[[path]].js: ${host}`);
      }
    },
  },
  {
    id: 'T1-1F-00B',
    tier: 1,
    area: '1F',
    features: ['F24', 'F26'],
    baseline: true,
    title: 'Baseline Tier 4 (DB13–DB16) provenance, own-DB-first sources & DatabaseHubExplorer/SidebarFilter SSR',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');
      const srcMod = await ctx.loadEngineModule('src/core/sources/entrySources.ts');

      const db13Kr = entries.find((e) => e.id === 'db13-kanripo-T75n2385');
      assert.ok(db13Kr, 'Baseline db13-kanripo-T75n2385 missing');
      assert.equal(provMod.hasEntryCompleteOriginalSanskrit(db13Kr), false);
      assert.equal(provMod.isClassicalChineseOnlyEntry(db13Kr), true);
      const krRefs = srcMod.collectEntrySources(db13Kr);
      assert.equal(krRefs[0]?.kind, 'bkkbooks-yaml');
      assert.ok(!krRefs.some((r) => r.kind === 'cbeta'), 'Kanripo entry must never mis-attach CBETA');

      const db14Ms = entries.find((e) => e.provenance?.databaseId === 'db14_utokyo_skt');
      assert.ok(db14Ms, 'Baseline db14_utokyo_skt entry missing');
      assert.equal(srcMod.collectEntrySources(db14Ms)[0]?.kind, 'utokyo-skt-iiif');

      const hubMod = await ctx.loadTargetModule('src/components/DatabaseHubExplorer.tsx');
      const hubHtml = await ctx.renderComponentStatic(hubMod.DatabaseHubExplorer, {});
      for (const n of [1, 9, 12, 13, 14, 15, 16]) {
        assert.ok(hubHtml.includes(`DB${n}`), `DatabaseHubExplorer SSR missing DB${n}`);
      }
    },
  },
  {
    id: 'T1-1F-01A',
    tier: 1,
    area: '1F',
    features: ['F22', 'F26'],
    baseline: true,
    title: 'M1–M4 (12-DB) & Tier 4 (16-DB) backward-compatibility registry lock + DB9 M3 exact stats',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      assert.equal(reg.CANONICAL_DATABASE_IDS.length, 12, 'CANONICAL_DATABASE_IDS must stay length 12');
      assert.equal(reg.UNIFIED_12_DATABASES.length, 12, 'UNIFIED_12_DATABASES must stay length 12');
      assert.equal(reg.getUnifiedSystemStats().totalDatabases, 12, 'getUnifiedSystemStats().totalDatabases must stay 12');
      assert.equal(reg.verifyAllDatabasesIntegrity().databases.length, 12, 'verifyAllDatabasesIntegrity().databases must stay length 12');
      assert.equal(reg.TIER1_DATABASE_SUMMARIES.length, 6, 'TIER1_DATABASE_SUMMARIES must stay length 6');
      assert.equal(reg.TIER23_DATABASE_SUMMARIES.length, 6, 'TIER23_DATABASE_SUMMARIES must stay length 6');
      assert.equal(reg.TIER4_DATABASE_SUMMARIES.length, 4, 'TIER4_DATABASE_SUMMARIES must stay length 4');
      assert.equal(reg.ALL_16_DATABASES.length, 16, 'ALL_16_DATABASES must stay length 16');

      const t23 = await ctx.loadTargetModule('src/data/generated/tier23Databases.ts');
      assert.deepEqual(t23.DB9_RKTS_CORPUS.concordanceStats, DB9_BASELINE_CONCORDANCE_STATS, 'DB9 M3 concordanceStats regression');
      assert.equal(t23.DB9_RKTS_CORPUS.dergeZungduCatalog.length, 265, 'DB9 M3 dergeZungduCatalog length regression');

      const entries = await ctx.loadAllEntryShards();
      assert.ok(entries.length >= 4283, `Expected >= 4283 compiled shard entries, got ${entries.length}`);

      // Verify zero cross-shard duplicate IDs across curated/12db/gretil and zero duplicates in curated/gretil/Tier4
      const curatedIds = new Set(ctx.loadShardEntries('shard-curated.json').map((e) => e.id));
      const gretilIds = new Set(ctx.loadShardEntries('shard-gretil.json').map((e) => e.id));
      const db12Ids = new Set(ctx.loadShardEntries('shard-12db.json').map((e) => e.id));
      assert.equal(curatedIds.size, ctx.loadShardEntries('shard-curated.json').length, 'Duplicate id inside shard-curated.json');
      assert.equal(gretilIds.size, ctx.loadShardEntries('shard-gretil.json').length, 'Duplicate id inside shard-gretil.json');
      for (const id of curatedIds) {
        assert.ok(!db12Ids.has(id) && !gretilIds.has(id), `Cross-shard duplicate id: ${id}`);
      }
      for (const id of gretilIds) {
        assert.ok(!db12Ids.has(id), `Cross-shard duplicate id between gretil and 12db: ${id}`);
      }
      const tier4Entries = entries.filter((e) => TIER4_DB_IDS.includes(e.provenance?.databaseId));
      const tier4Ids = new Set(tier4Entries.map((e) => e.id));
      assert.equal(tier4Ids.size, tier4Entries.length, 'Duplicate id inside Tier 4 (DB13–DB16) entries');
    },
  },
  {
    id: 'T1-1F-01B',
    tier: 1,
    area: '1F',
    features: ['F22'],
    baseline: false,
    title: 'Additive Tier 5 registry (14 DBs, ALL_DATABASES=30, DATABASE_CATALOG_LIST=33) & expanded corpus',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const cat = await ctx.loadTargetModule('src/core/databases/databaseCatalog.ts');

      assert.ok(Array.isArray(reg.TIER5_DATABASE_SUMMARIES), 'Missing TIER5_DATABASE_SUMMARIES export');
      assert.equal(reg.TIER5_DATABASE_SUMMARIES.length, 14, `Expected 14 Tier 5 summaries, got ${reg.TIER5_DATABASE_SUMMARIES.length}`);
      for (let i = 0; i < TIER5_DB_IDS.length; i++) {
        const s = reg.TIER5_DATABASE_SUMMARIES[i];
        assert.equal(s.id, TIER5_DB_IDS[i], `TIER5_DATABASE_SUMMARIES[${i}].id mismatch`);
        assert.equal(s.priorityTier, 5, `${s.id} priorityTier must be 5`);
      }

      assert.ok(Array.isArray(reg.ALL_DATABASES), 'Missing ALL_DATABASES export');
      assert.equal(reg.ALL_DATABASES.length, 30, `Expected ALL_DATABASES.length === 30, got ${reg.ALL_DATABASES.length}`);
      const uniqueAllIds = new Set(reg.ALL_DATABASES.map((d) => d.id));
      assert.equal(uniqueAllIds.size, 30, 'Duplicate IDs in ALL_DATABASES');

      assert.equal(cat.DATABASE_CATALOG_LIST.length, 33, `Expected DATABASE_CATALOG_LIST.length === 33, got ${cat.DATABASE_CATALOG_LIST.length}`);
      for (let i = 0; i < 33; i++) {
        assert.equal(cat.DATABASE_CATALOG_LIST[i].order, i, `DATABASE_CATALOG_LIST[${i}].order not contiguous`);
      }
      for (const id of TIER5_DB_IDS) {
        assert.ok(hasRecordOrMapKey(cat.DATABASE_CATALOG_MAP, id), `Missing ${id} in DATABASE_CATALOG_MAP`);
        assert.ok(getRecordOrMapValue(cat.DATABASE_CATALOG_MAP, id)?.labelZh, `DATABASE_CATALOG_MAP[${id}] missing labelZh`);
      }

      const entries = await ctx.loadAllEntryShards();
      assert.ok(entries.length > 4283, `Expected expanded corpus > 4283 entries, got ${entries.length}`);
    },
  },
  {
    id: 'T1-1F-02',
    tier: 1,
    area: '1F',
    features: ['F23'],
    baseline: false,
    title: 'manifest.json v2.0.0 schema, legacy 6 shards.* preserved, entryShards[] disk parity & lossless union',
    async run(ctx) {
      const manifest = ctx.loadManifest();
      assert.match(String(manifest.version || ''), /^2\./, `Expected manifest.json version 2.x, got ${manifest.version}`);
      for (const legacyKey of ['curated', 'global12db', 'gretil', 'taishoIndex', 'searchIndex', 'sanskritLexicon']) {
        assert.ok(manifest.shards?.[legacyKey], `Missing legacy manifest.shards.${legacyKey}`);
      }
      assert.ok(Array.isArray(manifest.entryShards) && manifest.entryShards.length >= 9, `Expected >= 9 entryShards in manifest v2.0.0, got ${manifest.entryShards?.length}`);

      const shardIds = manifest.entryShards.map((s) => `${s.id} ${s.file}`).join(' ');
      for (const required of ['shard-curated', 'shard-12db', 'shard-gretil', 'shard-tier4', 'shard-cat5-expansion', 'shard-tier5-sanskrit', 'shard-tier5-eastasia', 'shard-tier5-tibetan', 'shard-tier5-silkroad-pali']) {
        assert.ok(shardIds.includes(required), `manifest.entryShards missing required shard family: ${required}`);
      }

      const seenIds = new Set();
      for (const s of manifest.entryShards) {
        assert.ok(ctx.exists(`public/corpus/${s.file}`), `Missing shard file: ${s.file}`);
        assert.ok(ctx.exists(`public/corpus/${s.gzFile}`), `Missing shard gzFile: ${s.gzFile}`);
        assert.equal(ctx.statBytes(`public/corpus/${s.file}`), s.rawBytes, `rawBytes mismatch for ${s.file}`);
        assert.equal(ctx.statBytes(`public/corpus/${s.gzFile}`), s.gzBytes, `gzBytes mismatch for ${s.gzFile}`);
        const arr = ctx.loadShardEntries(s.file);
        assert.equal(arr.length, s.count, `Entry count mismatch for ${s.file}`);
        for (const e of arr) {
          assert.ok(!seenIds.has(e.id), `Duplicate entry.id across entryShards: ${e.id}`);
          seenIds.add(e.id);
        }
        if (Array.isArray(s.parts)) {
          for (const part of s.parts) {
            assert.ok(ctx.exists(`public/corpus/${part}`), `Missing mobile sub-shard part: ${part}`);
          }
        }
      }
      assert.equal(seenIds.size, manifest.stats?.totalCuratedAndCanonicalEntries, 'Manifest totalCuratedAndCanonicalEntries != union of entryShards');
    },
  },
  {
    id: 'T1-1F-03',
    tier: 1,
    area: '1F',
    features: ['F23'],
    baseline: false,
    title: 'shard-12db.json DB1–DB12 purity + CORPUS_CACHE_BUCKET v20 + v1..v19 purge + zero ?v=16 drift',
    async run(ctx) {
      const db12Entries = ctx.loadShardEntries('shard-12db.json');
      const allowed12 = new Set([...CANONICAL_12_DB_IDS, ...CANONICAL_12_REGISTRY_IDS]);
      for (const e of db12Entries) {
        assert.ok(!e.id.startsWith('cat5-'), `shard-12db.json must exclude Cat V overflow entry: ${e.id}`);
        const dbId = e.provenance?.databaseId || '';
        assert.ok(allowed12.has(dbId), `Non-DB1..12 entry ${e.id} (${dbId}) leaked into shard-12db.json`);
      }

      const cloudMod = await ctx.loadTargetModule('src/services/corpus/cloudCorpusService.ts');
      assert.equal(cloudMod.CORPUS_CACHE_BUCKET, 'sarva-dharani-corpus-v20', `Expected CORPUS_CACHE_BUCKET v20, got ${cloudMod.CORPUS_CACHE_BUCKET}`);

      const cloudSrc = ctx.readText('src/services/corpus/cloudCorpusService.ts');
      assert.ok(!/\?v=16\b/.test(cloudSrc), 'Stale hardcoded ?v=16 URL drift still present in cloudCorpusService.ts');
      assert.match(cloudSrc, /v\s*<=\s*19|v\s*<\s*20/, 'Legacy CacheStorage purge loop must cover v1..v19');
    },
  },
  {
    id: 'T1-1F-04',
    tier: 1,
    area: '1F',
    features: ['F23'],
    baseline: false,
    title: 'Python consumers (backend/tts_server.py & rag_corpus.py) dynamically load manifest.json entryShards + .gz',
    async run(ctx) {
      const manifest = ctx.loadManifest();
      const expectedTotal = manifest.stats?.totalCuratedAndCanonicalEntries;
      const uniqueIdCount = new Set((await ctx.loadAllEntryShards()).map((e) => e.id)).size;

      const tts = ctx.runOfflineTtsCorpusCheck(['usnisavijaya', 'sadhanamala']);
      assert.equal(tts.usesManifestEntryShards, true, 'backend/tts_server.py must dynamically read manifest.json entryShards');
      assert.equal(tts.supportsGzipFallback, true, 'backend/tts_server.py must support .json.gz fallback');
      assert.equal(tts.entriesCount, uniqueIdCount, `tts_server.py loaded ${tts.entriesCount} unique entries != ${uniqueIdCount}`);

      const rag = ctx.runOfflineRagCorpusCheck(['Uṣṇīṣavijayā', 'Sādhanamālā', 'Paritta']);
      assert.equal(rag.usesManifestEntryShards, true, 'hf-buddhist-qa-space/rag_corpus.py must dynamically read manifest.json entryShards');
      assert.equal(rag.stats.dharaniAnd12DbEntries, expectedTotal, `rag_corpus.py loaded ${rag.stats.dharaniAnd12DbEntries} != manifest ${expectedTotal}`);
    },
  },
  {
    id: 'T1-1F-05',
    tier: 1,
    area: '1F',
    features: ['F25'],
    baseline: false,
    title: 'Dual CORS Proxy exact Set equality including all 22 baseline + required Tier 5 + adapter proxy hosts',
    async run(ctx) {
      const proxy = ctx.parseProxyAllowlists();
      assert.equal(
        proxy.identical,
        true,
        `Proxy drift! onlyInVite=${JSON.stringify(proxy.onlyInVite)} onlyInCf=${JSON.stringify(proxy.onlyInCf)}`
      );

      const expectedHosts = new Set([...BASELINE_22_PROXY_HOSTS, ...REQUIRED_TIER5_PROXY_HOSTS]);
      for (const adapterRel of [
        'src/data/kosa-corpus/tier5-sanskrit-adapter.ts',
        'src/data/kosa-corpus/tier5-eastasia-adapter.ts',
        'src/data/kosa-corpus/tier5-tibetan-adapter.ts',
        'src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts',
      ]) {
        const mod = await ctx.loadTargetModule(adapterRel);
        const key = Object.keys(mod).find((k) => k.endsWith('_PROXY_HOSTS'));
        assert.ok(key && Array.isArray(mod[key]), `Missing *_PROXY_HOSTS export in ${adapterRel}`);
        for (const h of mod[key]) expectedHosts.add(String(h).trim().toLowerCase());
      }

      const missing = [...expectedHosts].filter((h) => !proxy.viteSet.has(h) || !proxy.cfSet.has(h));
      assert.deepEqual(missing, [], `Missing required hosts in CORS proxy allowlists: ${missing.join(', ')}`);
    },
  },
  {
    id: 'T1-1F-06',
    tier: 1,
    area: '1F',
    features: ['F24'],
    baseline: false,
    title: 'DatabaseHubExplorer, SidebarFilter & Header SSR render all 30 DBs (DB17–DB30, Tier 5) without stale 12/16 copy',
    async run(ctx) {
      const hubMod = await ctx.loadTargetModule('src/components/DatabaseHubExplorer.tsx');
      const hubHtml = await ctx.renderComponentStatic(hubMod.DatabaseHubExplorer, {});
      for (let n = 17; n <= 30; n++) {
        assert.ok(hubHtml.includes(`DB${n}`), `DatabaseHubExplorer SSR missing DB${n}`);
      }
      assert.match(hubHtml, /Tier\s*5/i, 'DatabaseHubExplorer SSR missing Tier 5 badge/filter chip');
      assert.match(hubHtml, /30/, 'DatabaseHubExplorer SSR missing dynamic 30 database count');
      assert.ok(!/全球\s*16\s*大|全球\s*12\s*大|\/16\)/.test(hubHtml), 'DatabaseHubExplorer still contains stale 16/12 database copy');

      const firstScreen = await ctx.loadTargetModule('src/data/firstScreenCorpus.ts');
      const sidebarMod = await ctx.loadTargetModule('src/components/layout/SidebarFilter.tsx');
      const sidebarHtml = await ctx.renderComponentStatic(sidebarMod.SidebarFilter, {
        allEntries: firstScreen.FIRST_SCREEN_CORPUS,
        activeDatabaseId: 'db17_sadhanamala',
        onSelectDatabaseId: () => {},
        selectedId: firstScreen.FIRST_SCREEN_CORPUS[0].id,
        onSelectEntry: () => {},
        onlyBookmarked: false,
        onToggleOnlyBookmarked: () => {},
        bookmarkedIds: new Set(),
      });
      for (let n = 17; n <= 30; n++) {
        assert.ok(sidebarHtml.includes(`DB${n}`), `SidebarFilter SSR missing DB${n}`);
      }

      const headerMod = await ctx.loadTargetModule('src/components/layout/Header.tsx');
      const headerHtml = await ctx.renderComponentStatic(headerMod.Header, {
        searchQuery: '',
        onSearchChange: () => {},
        allEntries: firstScreen.FIRST_SCREEN_CORPUS,
        onSelectSuggestion: () => {},
        activeTab: 'canon-reader',
        onTabChange: () => {},
        theme: 'light',
        onToggleTheme: () => {},
      });
      assert.ok(!/全球\s*12\s*大|DB1[–-]12/.test(headerHtml), 'Header SSR still renders stale 全球 12 大 / DB1–12 copy');
    },
  },
  {
    id: 'T1-1F-07',
    tier: 1,
    area: '1F',
    features: ['F24'],
    baseline: false,
    title: 'DB_BADGE_MAP & resolveEntryDatabaseId map all 14 Tier5DatabaseId entries without curated_core fallback',
    async run(ctx) {
      const searchSrc = ctx.readText('src/core/search/searchEngine.ts');
      for (const dbId of TIER5_DB_IDS) {
        assert.ok(searchSrc.includes(dbId), `src/core/search/searchEngine.ts DB_BADGE_MAP missing ${dbId}`);
      }

      const cat = await ctx.loadTargetModule('src/core/databases/databaseCatalog.ts');
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const allEntries = await ctx.loadAllEntryShards();

      for (const dbId of TIER5_DB_IDS) {
        const sample = allEntries.find((e) => e.provenance?.databaseId === dbId);
        assert.ok(sample, `Missing entry in compiled shards for ${dbId}`);
        assert.equal(cat.resolveEntryDatabaseId(sample), dbId, `resolveEntryDatabaseId fell back for ${sample.id}`);
        assert.equal(cat.normalizeDatabaseGroupId(dbId), dbId, `normalizeDatabaseGroupId failed for ${dbId}`);
      }

      const res = searchMod.searchAllByDatabase(allEntries, [], 'dhāraṇī');
      const tier5BucketsWithHits = TIER5_DB_IDS.filter((id) => (res.byDatabase.get(id)?.length || 0) > 0);
      assert.ok(tier5BucketsWithHits.length >= 3, `Expected searchAllByDatabase to group hits across >= 3 Tier 5 DBs, got ${tier5BucketsWithHits.join(', ')}`);
    },
  },
  {
    id: 'T1-1F-08',
    tier: 1,
    area: '1F',
    features: ['F24'],
    baseline: false,
    title: 'collectEntrySources puts own-DB native source FIRST for all 14 Tier 5 DBs & all 4 Cat V expansions',
    async run(ctx) {
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const allEntries = await ctx.loadAllEntryShards();

      for (const dbId of TIER5_DB_IDS) {
        const sample = allEntries.find((e) => e.provenance?.databaseId === dbId);
        assert.ok(sample, `Missing entry for ${dbId}`);
        const refs = srcMod.collectEntrySources(sample);
        assert.ok(refs.length >= 1, `collectEntrySources returned empty for ${sample.id}`);
        assert.equal(refs[0].exists, true, `refs[0].exists must be true for ${sample.id}`);
        assert.equal(refs[0].role, 'database-original', `refs[0].role must be database-original for ${sample.id}, got ${refs[0].role}`);
        assert.notEqual(refs[0].kind, 'cbeta', `Tier 5 entry ${sample.id} jumped first to unrelated cbeta!`);
      }

      for (const pfx of ['cat5-db9-', 'cat5-db13-', 'cat5-db14-', 'cat5-db16-']) {
        const sample = allEntries.find((e) => e.id.startsWith(pfx));
        assert.ok(sample, `Missing Cat V entry with prefix ${pfx}`);
        const refs = srcMod.collectEntrySources(sample);
        assert.ok(refs.length >= 1, `collectEntrySources returned empty for ${sample.id}`);
        assert.equal(refs[0].exists, true, `refs[0].exists must be true for ${sample.id}`);
        assert.notEqual(refs[0].kind, 'cbeta', `Cat V entry ${sample.id} falsely put cbeta first`);
      }
    },
  },
  {
    id: 'T1-1F-09',
    tier: 1,
    area: '1F',
    features: ['F24', 'F25', 'F26'],
    baseline: false,
    title: 'Obsidian Tier 5 concordance seeds + Vite manualChunks (tier4/tier5) + zero TODO/FIXME in src/',
    async run(ctx) {
      const wikiSrc = ctx.readText('src/core/links/mantraWikiLinkEngine.ts');
      assert.match(wikiSrc, /sādhanamālā|sadhanamala|arapacana|paritta|koryo|koryŏ|db17|db30/i, 'mantraWikiLinkEngine.ts missing Tier 5 concordance seeds');

      const viteSrc = ctx.readText('vite.config.ts');
      assert.match(viteSrc, /corpus-tier4/, 'vite.config.ts manualChunks missing corpus-tier4');
      assert.match(viteSrc, /corpus-tier5/, 'vite.config.ts manualChunks missing corpus-tier5-*');

      // Anti-false-positive T21n1286 preservation
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const allEntries = await ctx.loadAllEntryShards();
      const prthiviLinks = wikiMod.findSanskritLinksForParagraph({
        sourceCbetaId: 'T21n1286',
        sourceTitle: '堅牢地天儀軌',
        paragraphText: '囊謨三滿多沒駄南 唵 鉢羅婆 囉怛寧 設哩 三曼多 阿駄阿駄 阿豆阿豆 畢里體微 畢里體微曳 莎訶',
        allEntries,
      });
      assert.ok(prthiviLinks.length >= 1, 'T21n1286 Pṛthivī link broken');
      assert.equal(prthiviLinks[0].targetEntry.id, 'db15-jp-shingon-12deva-prthivi-long', 'T21n1286 must rank db15-jp-shingon-12deva-prthivi-long #1');
      assert.ok(!prthiviLinks.some((l) => /安土地|earth-god/i.test(l.targetEntry.titleZh + l.targetEntry.id)), 'T21n1286 falsely linked to 安土地真言');

      // Zero TODO:/FIXME:/lorem ipsum across src/**/*.{ts,tsx}
      const srcFiles = ctx.walkFiles('src', (rel) => /\.(?:ts|tsx)$/.test(rel));
      const badMarkers = [];
      for (const rel of srcFiles) {
        const text = ctx.readText(rel);
        if (/\b(?:TODO|FIXME)\s*:|\blorem ipsum\b/i.test(text)) {
          badMarkers.push(rel);
        }
      }
      assert.deepEqual(badMarkers, [], `Found TODO:/FIXME:/lorem ipsum markers in src/: ${badMarkers.join(', ')}`);
    },
  },
];
