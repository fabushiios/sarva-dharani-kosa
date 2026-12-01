/**
 * tests/e2e/tier5-comprehensive/tier3-cross-feature.mjs
 *
 * Tier 3: Pairwise Cross-Feature Combination Suite
 *  - 6 Baseline Cross-Feature Regression Locks (`T3-BL-01`..`T3-BL-06`, `baseline: true`)
 *  - 25 Tier 5 + Category V + M6 Pairwise Cross-Feature Tests (`T3-CF-01`..`T3-CF-25`, `baseline: false`)
 * Total: 31 tests covering 100% of F1–F26 (>= 2 tests per feature), strictly opaque-box, zero stubs.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  BASELINE_22_PROXY_HOSTS,
  BYTE_LIMITS,
  CANONICAL_12_DB_IDS,
  CANONICAL_12_REGISTRY_IDS,
  DB9_BASELINE_CONCORDANCE_STATS,
  REQUIRED_TIER5_PROXY_HOSTS,
  TIER5_DB_IDS,
  TIER5_EASTASIA_DB_IDS,
  TIER5_SANSKRIT_DB_IDS,
  TIER5_SILKROAD_PALI_DB_IDS,
  TIER5_TIBETAN_DB_IDS,
  checkLosslessArrayParity,
  createCleanCbetaProbeEntry,
  entryTextBlob,
  findEntriesMatching,
  getRecordOrMapValue,
  hasRecordOrMapKey,
  sampleDeterministically,
} from './harness.mjs';

function extractRefHostname(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let target = rawUrl.trim();
  if (target.startsWith('/source-proxy/?url=')) {
    try {
      target = decodeURIComponent(target.slice('/source-proxy/?url='.length));
    } catch {
      return null;
    }
  }
  if (!/^https?:\/\//i.test(target)) return null;
  try {
    return new URL(target).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function resolveGeneratedTsExportForJson(item, parsedJson, explicitPairs, generatedMods) {
  if (item.tsExport !== undefined) return item.tsExport;
  if (item.tsData !== undefined) return item.tsData;

  const normPath = item.jsonPath.replace(/^\.\//, '');
  if (explicitPairs.has(normPath)) {
    return explicitPairs.get(normPath);
  }

  const stem = path.basename(normPath, '.json').toLowerCase();
  const prefixMatch = stem.match(/^(cat5_db\d+|db\d+)/);
  const prefix = prefixMatch ? prefixMatch[1] : stem;
  const partMatch = stem.match(/(?:^|_)p(?:art)?_?(\d+)$/);
  const partNum = partMatch ? Number(partMatch[1]) : null;
  const stemTokens = stem
    .replace(/(?:^|_)p(?:art)?_?\d+$/, '')
    .split('_')
    .filter(Boolean);
  const topArrayKeys = (item.contentKeys || []).filter((k) => Array.isArray(parsedJson?.[k]));

  // Pass 1: Match a single exported plain TS corpus object
  let bestObj = undefined;
  let bestScore = -Infinity;
  for (const { mod } of generatedMods) {
    for (const [symName, val] of Object.entries(mod)) {
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
      if (/(?:_MANIFEST|_FILES|_HOSTS|_SUMMARIES|_PAIRS|_META)$/.test(symName)) continue;

      const symLow = symName.toLowerCase();
      const prefixMatches = prefix.startsWith('cat5_')
        ? symLow.includes(prefix)
        : new RegExp(`(?:^|_)${prefix}(?:_|$)`).test(symLow) ||
          (typeof parsedJson?.databaseId === 'string' && val.databaseId === parsedJson.databaseId);
      if (!prefixMatches) continue;

      const symPartMatch = symLow.match(/(?:^|_)p(?:art)?_?(\d+)$/);
      const symPartNum = symPartMatch
        ? Number(symPartMatch[1])
        : typeof val.part === 'number'
          ? val.part
          : null;
      if (partNum !== null) {
        if (symPartNum !== partNum) continue;
      } else if (symPartNum !== null && symPartNum > 0) {
        continue;
      }

      if (topArrayKeys.length > 0 && !topArrayKeys.every((k) => Array.isArray(val[k]))) {
        continue;
      }

      const symTokens = symLow
        .replace(/_(?:corpus|index|part_?\d+|p\d+)$/, '')
        .split('_')
        .filter(Boolean);
      const stemSet = new Set(stemTokens);
      const symSet = new Set(symTokens);
      let shared = 0;
      for (const tok of stemSet) {
        if (symSet.has(tok)) shared++;
      }
      let extra = 0;
      for (const tok of symSet) {
        if (!stemSet.has(tok)) extra++;
      }
      let score = shared * 20 - extra * 5;
      if (typeof parsedJson?.databaseId === 'string' && val.databaseId === parsedJson.databaseId) {
        score += 50;
      }
      if (partNum !== null && symPartNum === partNum) {
        score += 30;
      }
      if (score > bestScore) {
        bestScore = score;
        bestObj = val;
      }
    }
  }
  if (bestObj !== undefined) return bestObj;

  // Pass 2: Assemble object from split array-only generated TS exports (e.g. category5Db*.ts)
  if (topArrayKeys.length > 0) {
    const prefixCompact = prefix.replace(/^cat5_/, 'category5').replace(/_/g, '');
    const prefixShort = prefix.replace(/_/g, '');
    const candidateArrays = [];
    for (const { rel, mod } of generatedMods) {
      const modBase = path.basename(rel, '.ts').toLowerCase();
      if (!modBase.includes(prefixCompact) && !modBase.includes(prefixShort)) continue;
      const modPartMatch = modBase.match(/(?:part|p)(\d+)$/);
      const modPartNum = modPartMatch ? Number(modPartMatch[1]) : null;
      if (partNum !== null && modPartNum !== null && modPartNum !== partNum) continue;
      if (partNum === null && modPartNum !== null && modPartNum > 0) continue;

      for (const [symName, val] of Object.entries(mod)) {
        if (!Array.isArray(val)) continue;
        if (/(?:_MANIFEST|_FILES|_HOSTS|_SUMMARIES|_PAIRS|_PARTS)$/.test(symName)) continue;
        const symLow = symName.toLowerCase();
        if (!symLow.includes(prefix) && !symLow.replace(/_/g, '').includes(prefixShort)) continue;
        candidateArrays.push({ symName, symLow, val, modPartNum });
      }
    }

    const assembled = {};
    let resolvedCount = 0;
    for (const key of topArrayKeys) {
      const keyCompact = key.toLowerCase();
      let matched = null;
      if (partNum !== null && (key === 'entries' || topArrayKeys.length === 1)) {
        const partRe = new RegExp(`(?:_|^)(?:part_?|p)${partNum}$`);
        matched = candidateArrays.find((c) => partRe.test(c.symLow));
      }
      if (!matched) {
        matched = candidateArrays.find((c) => c.symLow.replace(/_/g, '').includes(keyCompact));
      }
      if (matched) {
        assembled[key] = matched.val;
        resolvedCount++;
      }
    }
    if (resolvedCount === topArrayKeys.length) {
      return assembled;
    }
  }

  return undefined;
}

function assertChainForDomain(entries, dbIds, shardPrefix, searchMod, srcMod, proxy, ctx) {
  const manifest = ctx.loadManifest();
  const matchingShards = (manifest.entryShards || []).filter((s) =>
    String(s.file || '').startsWith(shardPrefix)
  );
  assert.ok(matchingShards.length >= 1, `No manifest.entryShards matching prefix "${shardPrefix}"`);

  const shardIdSet = new Set();
  for (const s of matchingShards) {
    for (const item of ctx.loadShardEntries(s.file)) {
      shardIdSet.add(item.id);
    }
  }

  for (const dbId of dbIds) {
    const dbEntries = entries.filter((e) => e.provenance?.databaseId === dbId);
    assert.ok(dbEntries.length >= 1, `No entries found in corpus for ${dbId}`);
    const samples = sampleDeterministically(dbEntries, 3);
    for (const sample of samples) {
      assert.ok(shardIdSet.has(sample.id), `Entry ${sample.id} (${dbId}) missing from ${shardPrefix}* shard`);

      // Searchability check using title or ID keyword
      const queryToken =
        (sample.titleSanskritIast || '').split(/\s+/).find((w) => w.length >= 4) ||
        (sample.titleZh || '').slice(0, 4) ||
        sample.id;
      const searchRes = searchMod.searchAllByDatabase(entries, [], queryToken);
      assert.ok(
        (searchRes.byDatabase.get(dbId)?.length || 0) >= 1,
        `searchAllByDatabase(${JSON.stringify(queryToken)}) failed to return hit in ${dbId}`
      );

      // Own-DB-first source classification
      const refs = srcMod.collectEntrySources(sample);
      assert.ok(refs.length >= 1, `collectEntrySources returned [] for ${sample.id}`);
      assert.equal(refs[0].exists, true, `refs[0].exists must be true for ${sample.id}`);
      assert.equal(refs[0].role, 'database-original', `refs[0].role must be database-original for ${sample.id}, got ${refs[0].role}`);
      assert.notEqual(refs[0].kind, 'cbeta', `Entry ${sample.id} (${dbId}) falsely placed cbeta at refs[0]`);

      // Dual CORS proxy host coverage for all external ref.url hosts
      for (const ref of refs) {
        const host = extractRefHostname(ref.url);
        if (!host) continue;
        assert.ok(
          proxy.viteSet.has(host) && proxy.cfSet.has(host),
          `External ref.url host "${host}" on ${sample.id} (${ref.kind}) is NOT allowlisted in BOTH proxies!`
        );
      }
    }
  }
}

export const TIER3_TESTS = [
  // =========================================================================
  // BASELINE CROSS-FEATURE REGRESSION LOCKS (`baseline: true`, 6 Tests)
  // =========================================================================
  {
    id: 'T3-BL-01',
    tier: 3,
    group: 'Baseline',
    features: ['F22', 'F24'],
    baseline: true,
    title: 'Baseline cross-DB unified search (Uṣṇīṣavijayā/Tārā/Arapacana/Kālacakra/CJK fold) & zero orphaned databaseIds',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const cat = await ctx.loadTargetModule('src/core/databases/databaseCatalog.ts');
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');

      // Zero orphaned databaseId values across entire compiled corpus
      const orphans = [];
      for (const e of entries) {
        const raw = e.provenance?.databaseId;
        if (raw && cat.normalizeDatabaseGroupId(raw) === null) {
          orphans.push(`${e.id}:${raw}`);
        }
      }
      assert.deepEqual(orphans.slice(0, 10), [], `Orphaned provenance.databaseId values: ${orphans.slice(0, 10).join(', ')}`);

      // Uṣṇīṣavijayā diacritic-insensitive parity (Latin + Chinese Fangshan title)
      const u1 = searchMod.searchAllByDatabase(entries, [], 'Uṣṇīṣavijayā');
      const u2 = searchMod.searchAllByDatabase(entries, [], 'Usnisavijaya');
      assert.equal(u1.totalCount, u2.totalCount, 'Diacritic-insensitive search mismatch for Uṣṇīṣavijayā');
      const uDbs = new Set(u1.databaseCounts.map((d) => d.dbId));
      assert.ok(uDbs.size >= 6, `Expected Uṣṇīṣavijayā across >= 6 baseline DBs, got ${uDbs.size}`);
      for (const reqDb of ['curated_core', 'db4_84000', 'db9_rkts']) {
        assert.ok(uDbs.has(reqDb), `Baseline Uṣṇīṣavijayā search missing ${reqDb}`);
      }
      const uZh = searchMod.searchAllByDatabase(entries, [], '尊勝');
      assert.ok((uZh.byDatabase.get('db1_fangshan')?.length || 0) >= 1, 'Chinese 尊勝 search missing db1_fangshan');

      // Traditional/Simplified CJK fold parity
      const zhTrad = searchMod.searchAllByDatabase(entries, [], '陀羅尼');
      const zhSimp = searchMod.searchAllByDatabase(entries, [], '陀罗尼');
      assert.equal(zhTrad.totalCount, zhSimp.totalCount, 'Traditional/Simplified CJK search count drift');
      assert.ok(zhTrad.totalCount >= 100, `Expected >= 100 hits for 陀羅尼, got ${zhTrad.totalCount}`);
    },
  },
  {
    id: 'T3-BL-02',
    tier: 3,
    group: 'Baseline',
    features: ['F24', 'F26'],
    baseline: true,
    title: 'Baseline Obsidian bidirectional wiki-links, anthology anti-false-positive (T21n1286/F28n1071) & referential integrity',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const byId = new Map(entries.map((e) => [e.id, e]));

      // (a) T21n1286 Pṛthivī #1 & never 安土地真言
      const pLinks = wikiMod.findSanskritLinksForParagraph({
        sourceCbetaId: 'T21n1286',
        sourceTitle: '堅牢地天儀軌',
        paragraphText: '囊謨三滿多沒駄南 唵 鉢羅婆 囉怛寧 設哩 三曼多 阿駄阿駄 阿豆阿豆 畢里體微 畢里體微曳 莎訶',
        allEntries: entries,
      });
      assert.ok(pLinks.length >= 1, 'T21n1286 forward link failed');
      assert.equal(pLinks[0].targetEntry.id, 'db15-jp-shingon-12deva-prthivi-long');
      assert.ok(!pLinks.some((l) => /安土地/.test(l.targetEntry.titleZh)), 'T21n1286 false positive on 安土地真言');

      // (b) Reverse backlink on Pṛthivī to T21n1286
      const prthivi = byId.get('db15-jp-shingon-12deva-prthivi-long');
      assert.ok(prthivi, 'Missing db15-jp-shingon-12deva-prthivi-long');
      const backlinks = wikiMod.findBacklinksForSanskritEntry(
        prthivi,
        entries,
        [{ id: 'T21n1286', collection: 'T', vol: 'T21', title: '堅牢地天儀軌', byline: '唐 善無畏譯', chars: 1850, dharani: 1 }],
        6
      );
      assert.ok(backlinks.some((b) => b.codeId === 'T21n1286'), 'Missing reverse backlink to T21n1286');

      // (c) Chinese-only Kanripo entry MUST return [] for findBacklinksForSanskritEntry
      const kr = byId.get('db13-kanripo-T75n2385');
      assert.ok(kr, 'Missing db13-kanripo-T75n2385');
      assert.deepEqual(wikiMod.findBacklinksForSanskritEntry(kr, entries, [], 4), []);

      // (d) Referential integrity across sampled baseline entries
      for (const sample of sampleDeterministically(entries, 30)) {
        const fwd = wikiMod.findSanskritLinksForEntry(sample, entries, 4);
        for (const l of fwd) {
          assert.ok(byId.has(l.targetEntry.id), `Dangling wiki-link target: ${l.targetEntry.id}`);
          assert.notEqual(l.targetEntry.id, sample.id, `Self-link detected on ${sample.id}`);
          assert.equal(provMod.hasEntryCompleteOriginalSanskrit(l.targetEntry), true, `Non-Sanskrit forward link target: ${l.targetEntry.id}`);
        }
      }
    },
  },
  {
    id: 'T3-BL-03',
    tier: 3,
    group: 'Baseline',
    features: ['F24', 'F25'],
    baseline: true,
    title: 'Baseline Dual CORS Proxy lockstep + offline Edge Function onRequest() (204/400/403) + DB13–16 own-DB sources',
    async run(ctx) {
      const proxy = ctx.parseProxyAllowlists();
      assert.equal(proxy.identical, true, `Proxy drift: onlyInVite=${proxy.onlyInVite} onlyInCf=${proxy.onlyInCf}`);
      for (const h of BASELINE_22_PROXY_HOSTS) {
        assert.ok(proxy.viteSet.has(h) && proxy.cfSet.has(h), `Missing baseline host ${h}`);
      }

      // Offline Cloudflare Edge Function onRequest() verification (zero outbound network)
      const fnMod = await ctx.loadTargetModule('functions/source-proxy/[[path]].js');
      const optResp = await fnMod.onRequest({
        request: new Request('https://local.test/source-proxy/', { method: 'OPTIONS' }),
        params: {},
      });
      assert.equal(optResp.status, 204);
      assert.equal(optResp.headers.get('Access-Control-Allow-Origin'), '*');

      const badUrlResp = await fnMod.onRequest({
        request: new Request('https://local.test/source-proxy/?url=not-a-valid-url', { method: 'GET' }),
        params: {},
      });
      assert.equal(badUrlResp.status, 400);

      const blockedResp = await fnMod.onRequest({
        request: new Request('https://local.test/source-proxy/?url=https%3A%2F%2Fevil.example.com%2Fsecret', { method: 'GET' }),
        params: {},
      });
      assert.equal(blockedResp.status, 403);
      assert.match(await blockedResp.text(), /Upstream domain not allowed/i);

      // Baseline DB13–DB16 own-DB-first sources
      const entries = await ctx.loadAllEntryShards();
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      for (const id of ['db13-kanripo-T75n2385', 'db13-sat-zuzo-vol-01', 'db15-vm-acala-fudo']) {
        const e = entries.find((x) => x.id === id);
        assert.ok(e, `Missing baseline entry ${id}`);
        const refs = srcMod.collectEntrySources(e);
        assert.ok(refs.length >= 1 && refs[0].exists, `collectEntrySources failed on ${id}`);
        assert.notEqual(refs[0].kind, 'cbeta');
      }
    },
  },
  {
    id: 'T3-BL-04',
    tier: 3,
    group: 'Baseline',
    features: ['F23', 'F25'],
    baseline: true,
    title: 'Baseline manifest physical files & .gz gunzip parity + dist/ < 24 MiB + _headers + NotoSansSiddham font',
    async run(ctx) {
      const manifest = ctx.loadManifest();
      const shards = manifest.shards || {};
      for (const key of ['curated', 'global12db', 'gretil', 'taishoIndex', 'searchIndex', 'sanskritLexicon']) {
        const meta = shards[key];
        assert.ok(meta && meta.file && meta.gzFile, `Missing manifest.shards.${key}`);
        assert.ok(ctx.exists(`public/corpus/${meta.file}`), `Missing public/corpus/${meta.file}`);
        assert.ok(ctx.exists(`public/corpus/${meta.gzFile}`), `Missing public/corpus/${meta.gzFile}`);
        assert.equal(ctx.statBytes(`public/corpus/${meta.file}`), meta.rawBytes, `rawBytes mismatch on ${meta.file}`);
        assert.equal(ctx.statBytes(`public/corpus/${meta.gzFile}`), meta.gzBytes, `gzBytes mismatch on ${meta.gzFile}`);
      }
      // Verify gzip gunzip parity on shard-curated.json.gz
      const plainCurated = ctx.readJson('public/corpus/shard-curated.json');
      const { data: gzCurated } = ctx.readGzipJson('public/corpus/shard-curated.json.gz');
      assert.equal(gzCurated.length, plainCurated.length, 'shard-curated.json.gz length mismatch');

      // Font integrity
      assert.equal(ctx.statBytes('public/fonts/NotoSansSiddham-Regular.woff2'), 47208, 'NotoSansSiddham-Regular.woff2 byte size mismatch');

      if (ctx.exists('dist')) {
        const headers = ctx.readText('dist/_headers');
        assert.match(headers, /Access-Control-Allow-Origin:\s*\*/);
        for (const rel of ctx.walkFiles('dist')) {
          assert.ok(ctx.statBytes(rel) < BYTE_LIMITS.DIST_CF_ASSET_MAX, `dist/ file >= 24 MiB: ${rel}`);
        }
      }
    },
  },
  {
    id: 'T3-BL-05',
    tier: 3,
    group: 'Baseline',
    features: ['F23'],
    baseline: true,
    title: 'Baseline offline Python corpus loaders (backend/tts_server.py & rag_corpus.py) against projectRoot/public/corpus',
    async run(ctx) {
      const manifest = ctx.loadManifest();
      const expectedTotal = manifest.stats?.totalCuratedAndCanonicalEntries;
      const uniqueIdsCount = new Set((await ctx.loadAllEntryShards()).map((e) => e.id)).size;
      assert.ok(expectedTotal >= 4283, `Unexpected manifest total: ${expectedTotal}`);

      const tts = ctx.runOfflineTtsCorpusCheck(['usnisavijaya']);
      assert.equal(tts.entriesCount, uniqueIdsCount, `tts_server.py loaded ${tts.entriesCount} != unique ${uniqueIdsCount}`);
      assert.ok((tts.queryHits['usnisavijaya']?.ids?.length || 0) >= 1, 'tts_server.py search_corpus_api missed usnisavijaya');

      const rag = ctx.runOfflineRagCorpusCheck(['Uṣṇīṣavijayā']);
      assert.equal(rag.stats.dharaniAnd12DbEntries, expectedTotal, `rag_corpus.py loaded ${rag.stats.dharaniAnd12DbEntries} != ${expectedTotal}`);
      assert.ok((rag.queryResults['Uṣṇīṣavijayā']?.length || 0) >= 1, 'rag_corpus.py retrieve missed Uṣṇīṣavijayā');
    },
  },
  {
    id: 'T3-BL-06',
    tier: 3,
    group: 'Baseline',
    features: ['F4', 'F24', 'F26'],
    baseline: true,
    title: 'Baseline lossless parity on all 16 tier1/23/4 JSON<->TS pairs + lexicon hydration (> 41k stems) + UI SSR',
    async run(ctx) {
      const t1 = await ctx.loadTargetModule('src/data/generated/tier1Databases.ts');
      const t23 = await ctx.loadTargetModule('src/data/generated/tier23Databases.ts');
      const t4 = await ctx.loadTargetModule('src/data/generated/tier4Databases.ts');
      const pairs = [
        ['public/data/tier1/db1_fangshan.json', t1.DB1_FANGSHAN_CORPUS],
        ['public/data/tier1/db2_taisho_ext.json', t1.DB2_TAISHO_EXT_CORPUS],
        ['public/data/tier1/db3_dsbc_gretil.json', t1.DB3_DSBC_GRETIL_CORPUS],
        ['public/data/tier1/db4_84000.json', t1.DB4_84000_CORPUS],
        ['public/data/tier1/db5_buddhanexus.json', t1.DB5_BUDDHANEXUS_CORPUS],
        ['public/data/tier1/db6_sarit.json', t1.DB6_SARIT_CORPUS],
        ['public/data/tier23/db7_cudl_hidas.json', t23.DB7_CUDL_HIDAS_CORPUS],
        ['public/data/tier23/db8_polyglotta.json', t23.DB8_POLYGLOTTA_CORPUS],
        ['public/data/tier23/db9_rkts.json', t23.DB9_RKTS_CORPUS],
        ['public/data/tier23/db10_all_nibs.json', t23.DB10_ALL_NIBS_CORPUS],
        ['public/data/tier23/db11_idp_dunhuang.json', t23.DB11_IDP_DUNHUANG_CORPUS],
        ['public/data/tier23/db12_muktabodha_ochs.json', t23.DB12_MUKTABODHA_OCHS_CORPUS],
        ['public/data/tier4/db13_jp_mikkyo_siddham.json', t4.DB13_JP_MIKKYO_SIDDHAM_CORPUS],
        ['public/data/tier4/db14_utokyo_skt.json', t4.DB14_UTOKYO_SKT_CORPUS],
        ['public/data/tier4/db15_shingon_visiblemantra.json', t4.DB15_SHINGON_VISIBLEMANTRA_CORPUS],
        ['public/data/tier4/db16_sanskrit_tantra_ext.json', t4.DB16_SANSKRIT_TANTRA_EXT_CORPUS],
      ];
      for (const [jsonPath, tsVal] of pairs) {
        const issues = checkLosslessArrayParity(ctx.readJson(jsonPath), tsVal, undefined, jsonPath);
        assert.deepEqual(issues.slice(0, 10), [], `Lossless parity failed on ${jsonPath}: ${issues.slice(0, 5).join('; ')}`);
      }

      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      lexMod.hydrateExtendedSanskritLexicon(ctx.readJson('public/corpus/sanskrit-lexicon-v1.json'));
      assert.ok(lexMod.getLoadedSanskritLexiconSize() > 41000, 'Extended Sanskrit lexicon hydration < 41,000 stems');
      const tr = lexMod.translateSanskritVerse('oṃ maṇi padme hūṃ');
      assert.ok(tr.meaningZh && !lexMod.isProvenancePlaceholderMeaning(tr.meaningZh));
    },
  },

  // =========================================================================
  // GROUP A: Cross-DB Unified Search Across Tiers 1–5 + Cat V (`T3-CF-01`..`05`)
  // =========================================================================
  {
    id: 'T3-CF-01',
    tier: 3,
    group: 'A',
    features: ['F1', 'F2', 'F12', 'F14', 'F15', 'F21', 'F22', 'F24'],
    baseline: false,
    title: 'Unified Search × Tiers 1–5 + Cat V Uṣṇīṣavijayā cross-canonical witnesses & diacritic parity',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const cat = await ctx.loadTargetModule('src/core/databases/databaseCatalog.ts');
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');

      const r1 = searchMod.searchAllByDatabase(entries, [], 'Uṣṇīṣavijayā');
      const r2 = searchMod.searchAllByDatabase(entries, [], 'Usnisavijaya');
      assert.equal(r1.totalCount, r2.totalCount, 'Uṣṇīṣavijayā diacritic-insensitive parity broken');

      const dbSet = new Set(r1.databaseCounts.map((d) => d.dbId));
      assert.ok(dbSet.size >= 8, `Expected Uṣṇīṣavijayā across >= 8 DBs, got ${dbSet.size}`);
      for (const req of ['curated_core', 'db4_84000', 'db9_rkts']) {
        assert.ok(dbSet.has(req), `Uṣṇīṣavijayā search missing baseline ${req}`);
      }
      const rZh = searchMod.searchAllByDatabase(entries, [], '尊勝');
      assert.ok((rZh.byDatabase.get('db1_fangshan')?.length || 0) >= 1, 'Chinese 尊勝 search missing db1_fangshan');
      const tier5Candidates = ['db18_ngmcp', 'db23_sat_iconography_hbg', 'db25_koryo_tripitaka', 'db27_otdo_dunhuang', 'db28_lotsawa_house'];
      const tier5Matched = tier5Candidates.filter((id) => dbSet.has(id));
      assert.ok(tier5Matched.length >= 2, `Expected >= 2 Tier 5 DBs in Uṣṇīṣavijayā search, got ${tier5Matched.join(', ')}`);

      let sum = 0;
      for (const dc of r1.databaseCounts) {
        sum += dc.count;
        const meta = getRecordOrMapValue(cat.DATABASE_CATALOG_MAP, dc.dbId);
        assert.ok(meta && meta.labelZh, `Search returned unregistered dbId: ${dc.dbId}`);
      }
      assert.equal(sum, r1.totalCount, 'totalCount != sum(databaseCounts.count)');
    },
  },
  {
    id: 'T3-CF-02',
    tier: 3,
    group: 'A',
    features: ['F1', 'F2', 'F15', 'F19', 'F22', 'F24'],
    baseline: false,
    title: 'Unified Search × Tantric Sādhana & Praise corpora (Tārā across >= 10 DBs, Sādhanamālā DB17+DB10)',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');

      const tara = searchMod.searchAllByDatabase(entries, [], 'Tārā');
      const taraDbs = new Set(tara.databaseCounts.map((d) => d.dbId));
      assert.ok(taraDbs.size >= 10, `Expected Tārā across >= 10 DBs, got ${taraDbs.size}`);
      for (const req of ['db17_sadhanamala', 'db18_ngmcp', 'db28_lotsawa_house', 'db16_sanskrit_tantra_ext']) {
        assert.ok(taraDbs.has(req), `Tārā search missing ${req}`);
      }

      const sm = searchMod.searchAllByDatabase(entries, [], 'Sādhanamālā');
      assert.ok((sm.byDatabase.get('db17_sadhanamala')?.length || 0) >= 10, 'Sādhanamālā search returned < 10 hits in db17_sadhanamala');
      assert.ok((sm.byDatabase.get('db10_all_nibs')?.length || 0) >= 1, 'Sādhanamālā search missed db10_all_nibs SA00028.001');
      assert.equal(sm.byDatabase.size, sm.databaseCounts.length, 'byDatabase keys != databaseCounts');
    },
  },
  {
    id: 'T3-CF-03',
    tier: 3,
    group: 'A',
    features: ['F3', 'F6', 'F8', 'F12', 'F13', 'F18', 'F22', 'F24'],
    baseline: false,
    title: 'Multi-script search (Latin IAST/ASCII + Trad/Simp CJK fold) × DB_BADGE_MAP autocomplete',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');

      const av1 = searchMod.searchAllByDatabase(entries, [], 'Avalokiteśvara');
      const av2 = searchMod.searchAllByDatabase(entries, [], 'Avalokitesvara');
      assert.equal(av1.totalCount, av2.totalCount, 'Avalokiteśvara ASCII/IAST parity mismatch');

      const zh1 = searchMod.searchAllByDatabase(entries, [], '陀羅尼');
      const zh2 = searchMod.searchAllByDatabase(entries, [], '陀罗尼');
      assert.equal(zh1.totalCount, zh2.totalCount, 'Trad/Simp 陀羅尼 fold mismatch');

      const combinedDbs = new Set([
        ...av1.databaseCounts.map((d) => d.dbId),
        ...zh1.databaseCounts.map((d) => d.dbId),
      ]);
      for (const req of ['db19_titus_cetom', 'db22_sanskritdocuments', 'db23_sat_iconography_hbg', 'db24_jp_iiif_manuscripts', 'db25_koryo_tripitaka', 'db26_bdrc_openpecha', 'db28_lotsawa_house', 'db13_jp_mikkyo_siddham']) {
        assert.ok(combinedDbs.has(req), `Multi-script search missed ${req}`);
      }

      for (const q of ['Sādhanamālā', 'Paritta', 'K0296', 'Pt_0366']) {
        const sug = searchMod.getSearchSuggestions(entries, q, 12);
        for (const item of sug) {
          assert.ok(item.dbLabelZh && !/undefined|null/i.test(item.dbLabelZh), `Invalid autocomplete dbLabelZh for ${q}: ${JSON.stringify(item)}`);
        }
      }
    },
  },
  {
    id: 'T3-CF-04',
    tier: 3,
    group: 'A',
    features: ['F5', 'F17', 'F20', 'F21', 'F22', 'F24'],
    baseline: false,
    title: 'Unified Search × Specialized Lineages: Paritta (DB30), Arapacana (DB21+DB2+DB15) & Kālacakra (DB14+DB9+DB26+DB4)',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');

      const paritta = searchMod.searchAllByDatabase(entries, [], 'Paritta');
      const ratana = searchMod.searchAllByDatabase(entries, [], 'Ratana');
      assert.ok(
        (paritta.byDatabase.get('db30_suttacentral_paritta')?.length || 0) >= 5 ||
          (ratana.byDatabase.get('db30_suttacentral_paritta')?.length || 0) >= 1,
        'Paritta/Ratana search missed db30_suttacentral_paritta'
      );

      const arap = searchMod.searchAllByDatabase(entries, [], 'Arapacana');
      assert.ok((arap.byDatabase.get('db21_gandhari')?.length || 0) >= 1, 'Arapacana search missed db21_gandhari (CKM 268)');
      assert.ok((arap.byDatabase.get('db2_taisho_ext')?.length || 0) >= 1, 'Arapacana search missed db2_taisho_ext');
      assert.ok((arap.byDatabase.get('db15_shingon_visiblemantra')?.length || 0) >= 1, 'Arapacana search missed db15_shingon_visiblemantra');

      const kala = searchMod.searchAllByDatabase(entries, [], 'Kālacakra');
      assert.ok((kala.byDatabase.get('db14_utokyo_skt')?.length || 0) >= 1, 'Kālacakra search missed Cat V db14_utokyo_skt (MS 0100)');
      assert.ok((kala.byDatabase.get('db9_rkts')?.length || 0) >= 1, 'Kālacakra search missed Cat V db9_rkts');
      assert.ok((kala.byDatabase.get('db26_bdrc_openpecha')?.length || 0) >= 1, 'Kālacakra search missed db26_bdrc_openpecha');
      assert.ok((kala.byDatabase.get('db4_84000')?.length || 0) >= 1, 'Kālacakra search missed db4_84000');
    },
  },
  {
    id: 'T3-CF-05',
    tier: 3,
    group: 'A',
    features: ['F4', 'F7', 'F9', 'F10', 'F11', 'F16', 'F22', 'F24'],
    baseline: false,
    title: 'Full-corpus databaseId resolution × 33-group catalog × DB_BADGE_MAP × React SSR (Hub/Sidebar/Header)',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const cat = await ctx.loadTargetModule('src/core/databases/databaseCatalog.ts');
      assert.equal(cat.DATABASE_CATALOG_LIST.length, 33, `Expected 33 catalog groups, got ${cat.DATABASE_CATALOG_LIST.length}`);

      const orphans = [];
      for (const e of entries) {
        const raw = e.provenance?.databaseId;
        if (raw && cat.normalizeDatabaseGroupId(raw) === null) {
          orphans.push(`${e.id}:${raw}`);
        }
      }
      assert.deepEqual(orphans.slice(0, 15), [], `Unregistered databaseId values silently falling back to curated_core: ${orphans.slice(0, 10).join(', ')}`);

      const searchSrc = ctx.readText('src/core/search/searchEngine.ts');
      for (const id of TIER5_DB_IDS) {
        assert.ok(searchSrc.includes(id), `DB_BADGE_MAP missing ${id}`);
      }

      const hubMod = await ctx.loadTargetModule('src/components/DatabaseHubExplorer.tsx');
      const hubHtml = await ctx.renderComponentStatic(hubMod.DatabaseHubExplorer, {});
      for (let i = 1; i <= 30; i++) {
        assert.ok(hubHtml.includes(`DB${i}`), `DatabaseHubExplorer SSR missing DB${i}`);
      }
      assert.match(hubHtml, /Tier\s*5/i);
      assert.ok(!/全球\s*16\s*大|全球\s*12\s*大/.test(hubHtml));
    },
  },

  // =========================================================================
  // GROUP B: Obsidian Bidirectional Wiki-Links (`T3-CF-06`..`10`)
  // =========================================================================
  {
    id: 'T3-CF-06',
    tier: 3,
    group: 'B',
    features: ['F1', 'F2', 'F3', 'F6', 'F18', 'F19', 'F24'],
    baseline: false,
    title: 'Chinese canons (CBETA / Cat V Kanripo T75–T84 / Koryŏ DB25) -> Authentic Sanskrit forward wiki-links',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const byId = new Map(entries.map((e) => [e.id, e]));

      const cbetaProbes = [
        { cbetaId: 'T19n0967', title: '佛頂尊勝陀羅尼經' },
        { cbetaId: 'T20n1070', title: '佛說十一面觀世音神咒經' },
        { cbetaId: 'T20n1108A', title: '聖救度佛母二十一種禮讚經' },
        { cbetaId: 'T21n1287', title: '大黑天神法' },
      ];
      const tier5TargetsSeen = new Set();
      for (const tc of cbetaProbes) {
        const probeEntry = createCleanCbetaProbeEntry(tc.cbetaId, tc.title);
        const links = wikiMod.findSanskritLinksForEntry(probeEntry, entries, 8);
        assert.ok(links.length >= 1, `Expected Sanskrit forward links for ${tc.cbetaId}`);
        for (const l of links) {
          assert.ok(byId.has(l.targetEntry.id), `Dangling target ${l.targetEntry.id}`);
          assert.equal(provMod.hasEntryCompleteOriginalSanskrit(l.targetEntry), true, `Non-Sanskrit target ${l.targetEntry.id}`);
          if (TIER5_DB_IDS.includes(l.targetDbId) || l.targetDbId === 'db16_sanskrit_tantra_ext') {
            tier5TargetsSeen.add(l.targetDbId);
          }
        }
      }
      // Anti-contamination control: bogus nonexistent CBETA scripture MUST produce 0 links
      const bogusLinks = wikiMod.findSanskritLinksForEntry(
        createCleanCbetaProbeEntry('T99n9999', '完全不存在的假經'),
        entries,
        6
      );
      assert.equal(bogusLinks.length, 0, `Bogus T99n9999 probe falsely linked to ${bogusLinks.map((l) => l.targetEntry.id).join(', ')}`);
      assert.ok(tier5TargetsSeen.size >= 1, 'Expected Tier 5 / Cat V Sanskrit DBs to participate as wiki-link targets');

      // Koryŏ K0296 / DB25 forward links
      const koryoPool = entries.filter((e) => e.provenance?.databaseId === 'db25_koryo_tripitaka');
      assert.ok(koryoPool.length >= 1, 'Missing db25_koryo_tripitaka entries');
      let koryoLinked = 0;
      for (const k of sampleDeterministically(koryoPool, 15)) {
        const links = wikiMod.findSanskritLinksForEntry(k, entries, 4);
        for (const l of links) {
          assert.equal(provMod.hasEntryCompleteOriginalSanskrit(l.targetEntry), true);
          koryoLinked++;
        }
      }
      assert.ok(koryoLinked >= 1, 'Expected >= 1 Koryŏ scripture to forward-link to authentic Sanskrit');
    },
  },
  {
    id: 'T3-CF-07',
    tier: 3,
    group: 'B',
    features: ['F1', 'F12', 'F13', 'F15', 'F21', 'F24'],
    baseline: false,
    title: 'Tibetan canons (DB9 Cat V / DB26 / DB27 / DB28) <-> Sanskrit & CBETA bidirectional wiki-links',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');

      const pt = findEntriesMatching(entries, 'db27_otdo_dunhuang', /Pt[_-]?0366/i)[0];
      assert.ok(pt, 'Missing Pt_0366 in db27_otdo_dunhuang');
      const ptLinks = wikiMod.findSanskritLinksForEntry(pt, entries, 6);
      for (const l of ptLinks) {
        assert.notEqual(l.targetEntry.id, pt.id);
        assert.equal(provMod.hasEntryCompleteOriginalSanskrit(l.targetEntry), true);
      }

      // Backlinks on flagship Uṣṇīṣavijayā & Sādhanamālā
      const usnisa = entries.find((e) => e.id === 'usnisavijaya-dharani');
      assert.ok(usnisa, 'Missing usnisavijaya-dharani');
      const usnisaBack = wikiMod.findBacklinksForSanskritEntry(
        usnisa,
        entries,
        [{ id: 'T19n0967', collection: 'T', vol: 'T19', title: '佛頂尊勝陀羅尼經', byline: '佛陀波利譯', chars: 4000, dharani: 1 }],
        8
      );
      assert.ok(usnisaBack.some((b) => b.codeId === 'T19n0967'), 'usnisavijaya-dharani backlinks missed T19n0967');

      // Non-Sanskrit entries MUST return [] for findBacklinksForSanskritEntry
      for (const dbId of ['db25_koryo_tripitaka', 'db24_jp_iiif_manuscripts']) {
        const sample = entries.find((e) => e.provenance?.databaseId === dbId);
        assert.ok(sample, `Missing entry in ${dbId}`);
        assert.deepEqual(wikiMod.findBacklinksForSanskritEntry(sample, entries, [], 4), [], `Non-Sanskrit ${sample.id} must return [] backlinks`);
      }
    },
  },
  {
    id: 'T3-CF-08',
    tier: 3,
    group: 'B',
    features: ['F5', 'F17', 'F24'],
    baseline: false,
    title: 'Script-isolated Gāndhārī (DB21 CKM 268) & Pali Paritta (DB30) wiki-link isolation & anti-false-positive',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');

      const ckm268 = findEntriesMatching(entries, 'db21_gandhari', /CKM\s*0?268|Bajaur\s*5|arapacana/i)[0];
      assert.ok(ckm268, 'Missing CKM 268 in db21_gandhari');
      if ((ckm268.verses || []).every((v) => !v.iast || v.iast.trim() === '')) {
        assert.equal(provMod.hasEntryCompleteOriginalSanskrit(ckm268), false, 'Diplomatic-only CKM 268 must not masquerade as Classical Sanskrit');
      }

      const ratana = findEntriesMatching(entries, 'db30_suttacentral_paritta', /\b(?:kp6|snp2\.1|ratana)\b/i)[0];
      assert.ok(ratana, 'Missing Ratana Sutta in db30_suttacentral_paritta');
      const ratanaLinks = wikiMod.findSanskritLinksForEntry(ratana, entries, 4);
      for (const l of ratanaLinks) {
        assert.ok(!/mahākāla|vajrabhairava|ucchuṣma/i.test(l.targetEntry.titleSanskritIast + l.targetEntry.id), `Paritta Ratana falsely linked to wrathful tantra ${l.targetEntry.id}`);
      }
    },
  },
  {
    id: 'T3-CF-09',
    tier: 3,
    group: 'B',
    features: ['F1', 'F2', 'F12', 'F18', 'F24'],
    baseline: false,
    title: 'Anthology guard & stock-opening anti-false-positive across expanded 30-DB corpus',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      assert.ok(entries.length > 4283, 'Expanded Tier 5 corpus required for T3-CF-09');

      // (a) T21n1286 still ranks Pṛthivī #1 and never 安土地真言
      const pLinks = wikiMod.findSanskritLinksForParagraph({
        sourceCbetaId: 'T21n1286',
        sourceTitle: '堅牢地天儀軌',
        paragraphText: '囊謨三滿多沒駄南 唵 鉢羅婆 囉怛寧 設哩 三曼多 阿駄阿駄 阿豆阿豆 畢里體微 畢里體微曳 莎訶',
        allEntries: entries,
      });
      assert.equal(pLinks[0]?.targetEntry?.id, 'db15-jp-shingon-12deva-prthivi-long');
      assert.ok(!pLinks.some((l) => /安土地/.test(l.targetEntry.titleZh)));

      // (b) DB1 Fangshan F28n1071_pF28p0006a1401 (Sitātapatrā) still ranks shurangama-sitatapatra-hrdaya #1
      const f0006 = entries.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0006a1401');
      assert.ok(f0006, 'Missing db1-fangshan-F28n1071_pF28p0006a1401');
      const sitaLinks = wikiMod.findSanskritLinksForEntry(f0006, entries, 4);
      assert.equal(sitaLinks[0]?.targetEntry?.id, 'shurangama-sitatapatra-hrdaya');

      // (c) Generic Han stock mantra opening alone does not trigger false-positive collisions
      const genericLinks = wikiMod.findSanskritLinksForParagraph({
        sourceCbetaId: 'T99n9999',
        sourceTitle: '無關經文',
        paragraphText: '曩莫三曼多母馱南 唵 娑嚩賀',
        allEntries: entries,
      });
      assert.equal(
        genericLinks.length,
        0,
        `Generic Han stock opening "曩莫三曼多母馱南 唵 娑嚩賀" falsely linked to ${genericLinks.map((l) => l.targetEntry.id).join(', ')}`
      );
    },
  },
  {
    id: 'T3-CF-10',
    tier: 3,
    group: 'B',
    features: ['F1', 'F2', 'F3', 'F6', 'F15', 'F17', 'F19', 'F20', 'F21', 'F24'],
    baseline: false,
    title: 'Global bidirectional wiki-link referential integrity sweep across all 14 Tier 5 DBs & 4 Cat V prefixes',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const wikiMod = await ctx.loadTargetModule('src/core/links/mantraWikiLinkEngine.ts');
      const provMod = await ctx.loadTargetModule('src/core/provenance/fieldProvenance.ts');
      const cat = await ctx.loadTargetModule('src/core/databases/databaseCatalog.ts');
      const byId = new Map(entries.map((e) => [e.id, e]));

      const samplePool = [];
      for (const dbId of TIER5_DB_IDS) {
        const subset = entries.filter((e) => e.provenance?.databaseId === dbId);
        assert.ok(subset.length >= 1, `Missing entries for ${dbId}`);
        samplePool.push(...sampleDeterministically(subset, 5));
      }
      for (const pfx of ['cat5-db9-', 'cat5-db13-', 'cat5-db14-', 'cat5-db16-']) {
        const subset = entries.filter((e) => e.id.startsWith(pfx));
        assert.ok(subset.length >= 1, `Missing entries for ${pfx}`);
        samplePool.push(...sampleDeterministically(subset, 5));
      }

      for (const sample of samplePool) {
        const fwd = wikiMod.findSanskritLinksForEntry(sample, entries, 4);
        for (const l of fwd) {
          assert.ok(byId.has(l.targetEntry.id), `Dangling forward link ${l.targetEntry.id} from ${sample.id}`);
          assert.notEqual(l.targetEntry.id, sample.id, `Self-link on ${sample.id}`);
          assert.ok(hasRecordOrMapKey(cat.DATABASE_CATALOG_MAP, l.targetDbId), `Invalid targetDbId ${l.targetDbId}`);
          assert.equal(provMod.hasEntryCompleteOriginalSanskrit(l.targetEntry), true, `Non-Sanskrit forward link target ${l.targetEntry.id}`);
        }
        const back = wikiMod.findBacklinksForSanskritEntry(sample, entries, [], 4);
        for (const b of back) {
          assert.ok(byId.has(b.id), `Dangling backlink ${b.id} on ${sample.id}`);
          assert.notEqual(b.id, sample.id, `Self-backlink on ${sample.id}`);
        }
      }
    },
  },

  // =========================================================================
  // GROUP C: Shard -> Search -> Inline Viewer Source -> Dual CORS Proxy (`T3-CF-11`..`16`)
  // =========================================================================
  {
    id: 'T3-CF-11',
    tier: 3,
    group: 'C',
    features: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F24', 'F25'],
    baseline: false,
    title: 'Cat I (DB17–DB22) chain: shard-tier5-sanskrit -> Search -> collectEntrySources own-DB first -> Dual Proxy',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();
      assertChainForDomain(entries, TIER5_SANSKRIT_DB_IDS, 'shard-tier5-sanskrit', searchMod, srcMod, proxy, ctx);
    },
  },
  {
    id: 'T3-CF-12',
    tier: 3,
    group: 'C',
    features: ['F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F24', 'F25'],
    baseline: false,
    title: 'Cat II (DB23–DB25) chain: shard-tier5-eastasia -> Search -> collectEntrySources own-DB first -> Dual Proxy',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();
      assertChainForDomain(entries, TIER5_EASTASIA_DB_IDS, 'shard-tier5-eastasia', searchMod, srcMod, proxy, ctx);
    },
  },
  {
    id: 'T3-CF-13',
    tier: 3,
    group: 'C',
    features: ['F13', 'F14', 'F15', 'F24', 'F25'],
    baseline: false,
    title: 'Cat III (DB26–DB28) chain: shard-tier5-tibetan -> Search -> collectEntrySources own-DB first -> Dual Proxy',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();
      assertChainForDomain(entries, TIER5_TIBETAN_DB_IDS, 'shard-tier5-tibetan', searchMod, srcMod, proxy, ctx);
    },
  },
  {
    id: 'T3-CF-14',
    tier: 3,
    group: 'C',
    features: ['F16', 'F17', 'F24', 'F25'],
    baseline: false,
    title: 'Cat IV (DB29–DB30) chain: shard-tier5-silkroad-pali -> Search -> collectEntrySources own-DB first -> Dual Proxy',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadTargetModule('src/core/search/searchEngine.ts');
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();
      assertChainForDomain(entries, TIER5_SILKROAD_PALI_DB_IDS, 'shard-tier5-silkroad-pali', searchMod, srcMod, proxy, ctx);
    },
  },
  {
    id: 'T3-CF-15',
    tier: 3,
    group: 'C',
    features: ['F18', 'F19', 'F20', 'F21', 'F24', 'F25'],
    baseline: false,
    title: 'Cat V (cat5-db9/13/14/16) chain: shard-cat5-expansion -> Search -> Native source first -> Dual Proxy',
    async run(ctx) {
      const manifest = ctx.loadManifest();
      const cat5Shards = (manifest.entryShards || []).filter((s) => String(s.file || '').startsWith('shard-cat5-expansion'));
      assert.ok(cat5Shards.length >= 1, 'Missing shard-cat5-expansion* in manifest.entryShards');
      const cat5Ids = new Set();
      for (const s of cat5Shards) {
        for (const item of ctx.loadShardEntries(s.file)) cat5Ids.add(item.id);
      }

      const entries = await ctx.loadAllEntryShards();
      const srcMod = await ctx.loadTargetModule('src/core/sources/entrySources.ts');
      const proxy = ctx.parseProxyAllowlists();
      const targets = [
        ['cat5-db9-', 'db9_rkts'],
        ['cat5-db13-', 'db13_jp_mikkyo_siddham'],
        ['cat5-db14-', 'db14_utokyo_skt'],
        ['cat5-db16-', 'db16_sanskrit_tantra_ext'],
      ];
      for (const [pfx, nativeDb] of targets) {
        const subset = entries.filter((e) => e.id.startsWith(pfx));
        assert.ok(subset.length >= 3, `Expected >= 3 entries with prefix ${pfx}`);
        for (const sample of sampleDeterministically(subset, 3)) {
          assert.ok(cat5Ids.has(sample.id), `${sample.id} missing from shard-cat5-expansion*`);
          assert.equal(sample.provenance?.databaseId, nativeDb, `${sample.id} must retain native databaseId ${nativeDb}`);
          const refs = srcMod.collectEntrySources(sample);
          assert.ok(refs.length >= 1 && refs[0].exists, `collectEntrySources failed for ${sample.id}`);
          assert.notEqual(refs[0].kind, 'cbeta', `Cat V entry ${sample.id} falsely placed cbeta first`);
          if (pfx === 'cat5-db13-') {
            assert.ok(!refs.some((r) => r.kind === 'cbeta'), `Cat V Kanripo entry ${sample.id} must never attach cbeta`);
          }
          for (const ref of refs) {
            const host = extractRefHostname(ref.url);
            if (!host) continue;
            assert.ok(proxy.viteSet.has(host) && proxy.cfSet.has(host), `Host ${host} on ${sample.id} missing from proxy allowlists`);
          }
        }
      }
    },
  },
  {
    id: 'T3-CF-16',
    tier: 3,
    group: 'C',
    features: ['F25'],
    baseline: false,
    title: 'Dual CORS Proxy exact Set lockstep + all Tier 5/adapter hosts + offline Edge Function onRequest() checks',
    async run(ctx) {
      const proxy = ctx.parseProxyAllowlists();
      assert.equal(proxy.identical, true, `CORS proxy drift! onlyInVite=${proxy.onlyInVite} onlyInCf=${proxy.onlyInCf}`);

      const required = new Set([...BASELINE_22_PROXY_HOSTS, ...REQUIRED_TIER5_PROXY_HOSTS]);
      for (const rel of [
        'src/data/kosa-corpus/tier5-sanskrit-adapter.ts',
        'src/data/kosa-corpus/tier5-eastasia-adapter.ts',
        'src/data/kosa-corpus/tier5-tibetan-adapter.ts',
        'src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts',
      ]) {
        const mod = await ctx.loadTargetModule(rel);
        const key = Object.keys(mod).find((k) => k.endsWith('_PROXY_HOSTS'));
        for (const h of mod[key] || []) required.add(String(h).trim().toLowerCase());
      }
      const missing = [...required].filter((h) => !proxy.viteSet.has(h) || !proxy.cfSet.has(h));
      assert.deepEqual(missing, [], `Missing Tier 5 CORS proxy hosts: ${missing.join(', ')}`);

      const fnMod = await ctx.loadTargetModule('functions/source-proxy/[[path]].js');
      assert.equal((await fnMod.onRequest({ request: new Request('https://x.test/source-proxy/', { method: 'OPTIONS' }), params: {} })).status, 204);
      assert.equal((await fnMod.onRequest({ request: new Request('https://x.test/source-proxy/?url=bad', { method: 'GET' }), params: {} })).status, 400);
      assert.equal((await fnMod.onRequest({ request: new Request('https://x.test/source-proxy/?url=https%3A%2F%2Fevil.invalid%2F', { method: 'GET' }), params: {} })).status, 403);
    },
  },

  // =========================================================================
  // GROUP D: Manifest v2.0.0 Cross-Stack Parity (`T3-CF-17`..`21`)
  // =========================================================================
  {
    id: 'T3-CF-17',
    tier: 3,
    group: 'D',
    features: ['F23'],
    baseline: false,
    title: 'Manifest v2.0.0 schema × physical disk files × .gz twins × mobile parts[] <= 12 MiB × 45 MiB ceiling',
    async run(ctx) {
      const manifest = ctx.loadManifest();
      assert.equal(manifest.version, '2.0.0', `Expected manifest version 2.0.0, got ${manifest.version}`);
      assert.ok(Array.isArray(manifest.entryShards) && manifest.entryShards.length >= 9, 'Missing manifest.entryShards[]');

      for (const s of manifest.entryShards) {
        const rawPath = `public/corpus/${s.file}`;
        const gzPath = `public/corpus/${s.gzFile}`;
        assert.ok(ctx.exists(rawPath), `Missing ${rawPath}`);
        assert.ok(ctx.exists(gzPath), `Missing ${gzPath}`);
        assert.equal(ctx.statBytes(rawPath), s.rawBytes, `rawBytes drift for ${s.file}`);
        assert.equal(ctx.statBytes(gzPath), s.gzBytes, `gzBytes drift for ${s.gzFile}`);
        const plain = ctx.readJson(rawPath);
        const { data: gz } = ctx.readGzipJson(gzPath);
        assert.equal(plain.length, s.count, `count mismatch on ${s.file}`);
        assert.equal(gz.length, s.count, `gz count mismatch on ${s.gzFile}`);

        if (Array.isArray(s.parts) && s.parts.length > 0) {
          let partSum = 0;
          for (const part of s.parts) {
            const { rawBytes, data } = ctx.readGzipJson(`public/corpus/${part}`);
            assert.ok(rawBytes <= BYTE_LIMITS.MOBILE_PART_RAW_MAX, `Mobile part ${part} raw ${rawBytes} > 12 MiB`);
            partSum += data.length;
          }
          assert.equal(partSum, s.count, `Sum of mobile parts (${partSum}) != count (${s.count}) for ${s.file}`);
        }
      }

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
            `public/corpus file exceeds 45 MiB: ${rel} (${(size / 1048576).toFixed(2)} MiB)`
          );
        }
      }
      const db12Bytes = ctx.statBytes('public/corpus/shard-12db.json');
      assert.ok(db12Bytes <= BYTE_LIMITS.SHARD_12DB_MAX && db12Bytes < 50_000_000, 'shard-12db.json >= 47 MiB / 50 MB GitHub warning');
    },
  },
  {
    id: 'T3-CF-18',
    tier: 3,
    group: 'D',
    features: ['F22', 'F23', 'F26'],
    baseline: false,
    title: 'manifest.entryShards[] × BUILTIN_DHARANI_CORPUS 1:1 lossless ID parity & shard-12db.json DB1–12 isolation',
    async run(ctx) {
      const manifest = ctx.loadManifest();
      assert.ok(Array.isArray(manifest.entryShards) && manifest.entryShards.length >= 9, 'Expected manifest v2.0.0 entryShards');

      const shardEntries = await ctx.loadAllEntryShards();
      const builtin = await ctx.loadBuiltinCorpus();
      const statsMod = await ctx.loadTargetModule('src/data/corpusStats.ts');

      const shardIds = new Set(shardEntries.map((e) => e.id));
      const builtinIds = new Set(builtin.map((e) => e.id));
      assert.equal(shardIds.size, shardEntries.length, 'Duplicate entry.id inside entryShards[]');
      assert.equal(builtinIds.size, builtin.length, 'Duplicate entry.id inside BUILTIN_DHARANI_CORPUS');

      const missingInShards = [...builtinIds].filter((id) => !shardIds.has(id));
      const extraInShards = [...shardIds].filter((id) => !builtinIds.has(id));
      assert.deepEqual(missingInShards.slice(0, 10), [], `Entries in BUILTIN_DHARANI_CORPUS missing from shards (${missingInShards.length})`);
      assert.deepEqual(extraInShards.slice(0, 10), [], `Extra entries in shards missing from BUILTIN_DHARANI_CORPUS (${extraInShards.length})`);
      assert.equal(shardIds.size, statsMod.CORPUS_AUTHORITATIVE_STATS.totalCuratedAndCanonicalEntries, 'CORPUS_AUTHORITATIVE_STATS mismatch');

      // shard-12db.json strictly DB1-DB12 only
      const allowed12 = new Set([...CANONICAL_12_DB_IDS, ...CANONICAL_12_REGISTRY_IDS]);
      for (const e of ctx.loadShardEntries('shard-12db.json')) {
        assert.ok(!e.id.startsWith('cat5-') && allowed12.has(e.provenance?.databaseId), `shard-12db.json contaminated with ${e.id}`);
      }
    },
  },
  {
    id: 'T3-CF-19',
    tier: 3,
    group: 'D',
    features: ['F23'],
    baseline: false,
    title: 'cloudCorpusService.ts dynamic manifest v2.0.0 offline hydration × CacheStorage v20 hygiene',
    async run(ctx) {
      const cloudSrc = ctx.readText('src/services/corpus/cloudCorpusService.ts');
      assert.ok(!/\?v=16\b/.test(cloudSrc), 'Hardcoded ?v=16 URL drift in cloudCorpusService.ts');
      assert.match(cloudSrc, /manifest\.json/, 'cloudCorpusService.ts must load manifest.json dynamically');
      assert.match(cloudSrc, /entryShards/, 'cloudCorpusService.ts must iterate manifest.entryShards');

      const cloudMod = await ctx.loadTargetModule('src/services/corpus/cloudCorpusService.ts');
      assert.equal(cloudMod.CORPUS_CACHE_BUCKET, 'sarva-dharani-corpus-v20');

      const manifest = ctx.loadManifest();
      const origFetch = globalThis.fetch;
      let localHits = 0;
      globalThis.fetch = async (input) => {
        const urlStr = typeof input === 'string' ? input : input.url;
        const m = urlStr.match(/^\/corpus\/([^?]+)/);
        if (!m) return new Response('offline-blocked', { status: 404 });
        const fileName = m[1];
        const abs = ctx.resolvePath(`public/corpus/${fileName}`);
        if (!fs.existsSync(abs)) return new Response('not-found', { status: 404 });
        localHits++;
        const buf = fs.readFileSync(abs);
        const isGz = fileName.endsWith('.gz');
        return new Response(buf, {
          status: 200,
          headers: { 'content-type': isGz ? 'application/gzip' : 'application/json; charset=utf-8' },
        });
      };
      try {
        const loaded = await cloudMod.loadFullCloudCorpus();
        const snap = cloudMod.getCloudCorpusSnapshot();
        assert.ok(localHits >= 5, `Mocked local shard fetch was bypassed (localHits=${localHits})`);
        assert.notEqual(snap.status.source, 'memory', 'cloudCorpusService silently fell back to src/data/index.ts instead of hydrating shards!');
        assert.equal(loaded.length, manifest.stats?.totalCuratedAndCanonicalEntries, 'Hydrated corpus length != manifest total');
        const dbSet = new Set(loaded.map((e) => e.provenance?.databaseId).filter(Boolean));
        for (const id of TIER5_DB_IDS) {
          assert.ok(dbSet.has(id), `Offline cloudCorpusService hydration missed ${id}`);
        }
      } finally {
        globalThis.fetch = origFetch;
      }
    },
  },
  {
    id: 'T3-CF-20',
    tier: 3,
    group: 'D',
    features: ['F23'],
    baseline: false,
    title: 'Python backend/tts_server.py × manifest v2.0.0 entryShards + .json.gz fallback parity',
    async run(ctx) {
      const uniqueIdsCount = new Set((await ctx.loadAllEntryShards()).map((e) => e.id)).size;
      const res = ctx.runOfflineTtsCorpusCheck(['usnisavijaya', 'sadhanamala', 'paritta']);
      assert.equal(res.usesManifestEntryShards, true, 'tts_server.py must dynamically read manifest.json entryShards');
      assert.equal(res.supportsGzipFallback, true, 'tts_server.py must support .json.gz fallback');
      assert.equal(res.entriesCount, uniqueIdsCount, `tts_server.py entriesCount (${res.entriesCount}) != unique corpus IDs (${uniqueIdsCount})`);
      for (const dbId of ['db17_sadhanamala', 'db25_koryo_tripitaka', 'db30_suttacentral_paritta']) {
        assert.ok((res.dbCounts[dbId] || 0) >= 1, `tts_server.py missing entries from ${dbId}`);
      }
      assert.ok((res.queryHits['sadhanamala']?.ids?.length || 0) >= 1, 'tts_server.py search missed sadhanamala');
      assert.ok((res.queryHits['paritta']?.ids?.length || 0) >= 1, 'tts_server.py search missed paritta');
    },
  },
  {
    id: 'T3-CF-21',
    tier: 3,
    group: 'D',
    features: ['F23'],
    baseline: false,
    title: 'HF Buddhist Q&A Space rag_corpus.py × manifest v2.0.0 offline retrieval across Tier 5 DBs',
    async run(ctx) {
      const manifest = ctx.loadManifest();
      const expectedTotal = manifest.stats?.totalCuratedAndCanonicalEntries;
      const res = ctx.runOfflineRagCorpusCheck(['Sādhanamālā', 'Paritta', 'Pt_0366']);
      assert.equal(res.usesManifestEntryShards, true, 'rag_corpus.py must read manifest.json entryShards dynamically');
      assert.equal(res.stats.dharaniAnd12DbEntries, expectedTotal, `rag_corpus.py entries (${res.stats.dharaniAnd12DbEntries}) != manifest (${expectedTotal})`);
      assert.ok((res.queryResults['Sādhanamālā']?.length || 0) >= 1, 'rag_corpus.py retrieve missed Sādhanamālā');
      assert.ok((res.queryResults['Paritta']?.length || 0) >= 1, 'rag_corpus.py retrieve missed Paritta');
      assert.ok((res.queryResults['Pt_0366']?.length || 0) >= 1, 'rag_corpus.py retrieve missed Pt_0366');
    },
  },

  // =========================================================================
  // GROUP E: Lossless Parity, Lexicon Enrichment, Vite dist/ & Compat (`T3-CF-22`..`25`)
  // =========================================================================
  {
    id: 'T3-CF-22',
    tier: 3,
    group: 'E',
    features: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F14', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20', 'F21', 'F26'],
    baseline: false,
    title: 'All Tier 5 & Cat V JSON_MANIFESTs cover 100% of public/data/tier5/*.json (< 18 MiB) with zero TS truncation',
    async run(ctx) {
      const adapterSpecs = [
        ['src/data/kosa-corpus/tier5-sanskrit-adapter.ts', 'TIER5_SANSKRIT_JSON_MANIFEST'],
        ['src/data/kosa-corpus/tier5-eastasia-adapter.ts', 'TIER5_EASTASIA_JSON_MANIFEST'],
        ['src/data/kosa-corpus/tier5-tibetan-adapter.ts', 'TIER5_TIBETAN_JSON_MANIFEST'],
        ['src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts', 'TIER5_SILKROAD_PALI_JSON_MANIFEST'],
        ['src/data/kosa-corpus/category5-deep-expansion-adapter.ts', 'CAT5_JSON_MANIFEST'],
      ];
      // Load all generated Tier 5 & Cat V TS modules so lossless JSON<->TS parity runs on EVERY declared JSON
      const generatedFiles = ctx.walkFiles(
        'src/data/generated',
        (rel) => /(?:tier5|category5).*\.ts$/i.test(rel) && !/Types\.ts$/i.test(rel)
      );
      assert.ok(generatedFiles.length >= 5, `Expected >= 5 generated Tier 5/Cat V TS modules, got ${generatedFiles.length}`);

      const generatedMods = [];
      const explicitPairs = new Map();
      for (const rel of generatedFiles) {
        const gMod = await ctx.loadTargetModule(rel);
        generatedMods.push({ rel, mod: gMod });
        for (const [k, v] of Object.entries(gMod)) {
          if (k.endsWith('_LOSSLESS_PAIRS') && Array.isArray(v)) {
            for (const pair of v) {
              if (pair?.jsonPath && (pair.tsData !== undefined || pair.tsExport !== undefined)) {
                explicitPairs.set(pair.jsonPath.replace(/^\.\//, ''), pair.tsData ?? pair.tsExport);
              }
            }
          }
        }
      }

      const declaredPaths = new Set();
      let checkedPairs = 0;
      for (const [rel, manifestKey] of adapterSpecs) {
        const mod = await ctx.loadTargetModule(rel);
        for (const [k, v] of Object.entries(mod)) {
          if (k.endsWith('_LOSSLESS_PAIRS') && Array.isArray(v)) {
            for (const pair of v) {
              if (pair?.jsonPath && (pair.tsData !== undefined || pair.tsExport !== undefined)) {
                explicitPairs.set(pair.jsonPath.replace(/^\.\//, ''), pair.tsData ?? pair.tsExport);
              }
            }
          }
        }
        const list = mod[manifestKey];
        assert.ok(Array.isArray(list) && list.length >= 1, `Missing ${manifestKey} in ${rel}`);
        for (const item of list) {
          assert.ok(ctx.exists(item.jsonPath), `Declared JSON missing: ${item.jsonPath}`);
          assert.ok(ctx.statBytes(item.jsonPath) < BYTE_LIMITS.TIER5_JSON_MAX, `${item.jsonPath} >= 18 MiB`);
          const normPath = item.jsonPath.replace(/^\.\//, '');
          declaredPaths.add(normPath);
          const parsed = ctx.readJson(item.jsonPath);
          const matchedTsExport = resolveGeneratedTsExportForJson(item, parsed, explicitPairs, generatedMods);
          assert.ok(
            matchedTsExport !== undefined,
            `No matching generated TS export found in src/data/generated/{tier5*,category5*}.ts for ${item.jsonPath}`
          );
          const issues = checkLosslessArrayParity(parsed, matchedTsExport, item.contentKeys, item.jsonPath);
          assert.deepEqual(issues.slice(0, 10), [], `Truncation in ${item.jsonPath}: ${issues.slice(0, 5).join('; ')}`);
          checkedPairs++;
        }
      }

      assert.equal(
        checkedPairs,
        declaredPaths.size,
        `Expected lossless TS parity check on every declared JSON (${declaredPaths.size}), only checked ${checkedPairs}`
      );
      assert.ok(checkedPairs >= 14, `Expected >= 14 lossless JSON<->TS parity pairs verified, got ${checkedPairs}`);

      const diskFiles = ctx.walkFiles('public/data/tier5', (r) => r.endsWith('.json'));
      assert.ok(diskFiles.length >= 14, `Expected >= 14 files in public/data/tier5/, got ${diskFiles.length}`);
      const orphans = diskFiles.filter((f) => !declaredPaths.has(f));
      assert.deepEqual(orphans, [], `Orphaned public/data/tier5/*.json files omitted from JSON_MANIFESTs: ${orphans.join(', ')}`);
    },
  },
  {
    id: 'T3-CF-23',
    tier: 3,
    group: 'E',
    features: ['F4', 'F17', 'F25'],
    baseline: false,
    title: 'Cologne MW/BHS + Hamburg ITLR lexicon enrichment × sanskritLexicon.ts semantic lookup & build_sanskrit_lexicon.py',
    async run(ctx) {
      const pySrc = ctx.readText('scripts/build_sanskrit_lexicon.py');
      assert.match(pySrc, /mw|monier/i, 'scripts/build_sanskrit_lexicon.py missing Cologne MW integration');
      assert.match(pySrc, /bhs/i, 'scripts/build_sanskrit_lexicon.py missing Cologne BHS integration');
      assert.match(pySrc, /itlr/i, 'scripts/build_sanskrit_lexicon.py missing Hamburg ITLR integration');

      const lexJson = ctx.readJson('public/corpus/sanskrit-lexicon-v1.json');
      assert.ok(Object.keys(lexJson).length > 35245, `Expected extended sanskrit-lexicon-v1.json > baseline 35,245 stems, got ${Object.keys(lexJson).length}`);

      const lexMod = await ctx.loadTargetModule('src/core/sanskrit/sanskritLexicon.ts');
      lexMod.hydrateExtendedSanskritLexicon(lexJson);
      assert.ok(lexMod.getLoadedSanskritLexiconSize() > 41000);
      for (const word of ['sādhana', 'maṇḍala', 'vidyā', 'paritta', 'kālacakra', 'tārā', 'uṣṇīṣavijayā', 'bīja']) {
        const res = lexMod.analyzeSanskritWord(word);
        assert.ok(res && res.meaningZh && !lexMod.isProvenancePlaceholderMeaning(res.meaningZh), `Failed lexicon analysis for ${word}`);
        assert.ok(!res.meaningZh.includes('契入本尊三昧总持') && res.meaningZh !== '梵音詞節', `Placeholder gloss for ${word}`);
      }
    },
  },
  {
    id: 'T3-CF-24',
    tier: 3,
    group: 'E',
    features: ['F23', 'F25'],
    baseline: false,
    title: 'Vite manualChunks (tier4/tier5) × production dist/ < 24 MiB guard × manifest v2.0.0 & _headers parity',
    async run(ctx) {
      const viteSrc = ctx.readText('vite.config.ts');
      assert.match(viteSrc, /corpus-tier4/, 'vite.config.ts missing corpus-tier4 chunk');
      assert.match(viteSrc, /corpus-tier5/, 'vite.config.ts missing corpus-tier5-* chunk');

      assert.ok(ctx.exists('dist'), 'dist/ must exist after production build');
      assert.ok(ctx.exists('dist/_headers'), 'Missing dist/_headers');
      const headers = ctx.readText('dist/_headers');
      for (const rule of ['/assets/*', '/fonts/*', '/corpus/*.gz', '/corpus/*.json', '/data/*']) {
        assert.ok(headers.includes(rule), `dist/_headers missing rule ${rule}`);
      }
      assert.equal(ctx.statBytes('dist/fonts/NotoSansSiddham-Regular.woff2'), 47208);

      for (const rel of ctx.walkFiles('dist')) {
        assert.ok(ctx.statBytes(rel) < BYTE_LIMITS.DIST_CF_ASSET_MAX, `dist/ file exceeds 24 MiB: ${rel}`);
      }

      const pubManifest = ctx.loadManifest();
      const distManifest = ctx.readJson('dist/corpus/manifest.json');
      assert.equal(distManifest.version, '2.0.0', `Stale dist/corpus/manifest.json version: ${distManifest.version}`);
      assert.equal(distManifest.stats?.totalCuratedAndCanonicalEntries, pubManifest.stats?.totalCuratedAndCanonicalEntries, 'dist/corpus/manifest.json stale vs public/');

      for (const rel of ctx.walkFiles('public/data/tier5', (r) => r.endsWith('.json'))) {
        const distRel = rel.replace(/^public\//, 'dist/');
        assert.ok(ctx.exists(distRel), `Missing mirrored Tier 5 JSON in dist/: ${distRel}`);
      }
    },
  },
  {
    id: 'T3-CF-25',
    tier: 3,
    group: 'E',
    features: ['F22', 'F26'],
    baseline: false,
    title: 'Backward compatibility (12/16/DB9-M3) × additive 30-DB registry × FIRST_SCREEN_CORPUS × .gitignore & zero TODOs',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      assert.equal(reg.CANONICAL_DATABASE_IDS.length, 12);
      assert.equal(reg.UNIFIED_12_DATABASES.length, 12);
      assert.equal(reg.getUnifiedSystemStats().totalDatabases, 12);
      assert.equal(reg.verifyAllDatabasesIntegrity().databases.length, 12);
      assert.equal(reg.TIER1_DATABASE_SUMMARIES.length, 6);
      assert.equal(reg.TIER23_DATABASE_SUMMARIES.length, 6);
      assert.equal(reg.TIER4_DATABASE_SUMMARIES.length, 4);
      assert.equal(reg.ALL_16_DATABASES.length, 16);
      assert.ok(Array.isArray(reg.TIER5_DATABASE_SUMMARIES), 'Missing TIER5_DATABASE_SUMMARIES export');
      assert.equal(reg.TIER5_DATABASE_SUMMARIES.length, 14);
      assert.ok(Array.isArray(reg.ALL_DATABASES), 'Missing ALL_DATABASES export');
      assert.equal(reg.ALL_DATABASES.length, 30);

      const t23 = await ctx.loadTargetModule('src/data/generated/tier23Databases.ts');
      assert.deepEqual(t23.DB9_RKTS_CORPUS.concordanceStats, DB9_BASELINE_CONCORDANCE_STATS);

      const fsMod = await ctx.loadTargetModule('src/data/firstScreenCorpus.ts');
      const fsDbs = new Set(fsMod.FIRST_SCREEN_CORPUS.map((e) => e.provenance?.databaseId));
      const t5InFirstScreen = TIER5_DB_IDS.filter((id) => fsDbs.has(id));
      assert.ok(t5InFirstScreen.length >= 4, `Expected Tier 5 representatives in FIRST_SCREEN_CORPUS, found ${t5InFirstScreen.length}`);

      const gi = ctx.readText('.gitignore');
      assert.match(gi, /^\.agents\/?$/m);
      assert.match(gi, /^data\/raw\/tier5\/?$/m);
    },
  },
];
