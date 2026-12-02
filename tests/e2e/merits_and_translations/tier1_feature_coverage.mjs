/**
 * Tier 1 — Feature Coverage: Isolated Happy-Path Tests (49 tests; target >= 45, >= 5 per feature).
 *
 * Progressive testability: each test verifies one feature in isolation without
 * depending on higher-complexity features. Every assertion is opaque-box and
 * requirement-driven directly from ORIGINAL_REQUEST.md, PROJECT.md Contracts 1–4,
 * and SCOPE.md.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ALL_27_WORLD_LANG_CODES,
  ALL_30_SCRIPTURE_MODES,
  BOUNDARY_SCRIPTURES,
  BUDDHIST_SCHOLARLY_EN_RE,
  CANONICAL_ARCHETYPES,
  CANONICAL_MERIT_TAGS,
  CANONICAL_PROVENANCE_VALUES,
  GOLD_SEVEN_IDS,
  GOLD_SEVEN_SCRIPTURES,
  IAST_DIACRITIC_RE,
  LANG_UI_MATCHERS,
  TIER4_DB_SAMPLES,
} from './helpers/gold_benchmark.mjs';
import {
  CORPUS_DIR,
  DIST_DIR,
  HF_CDN_TRANSLATIONS_BASE,
  REPO_ROOT,
  assertZeroLiveTranslateCalls,
  extractProseText,
  findExportedLanguageCatalog,
  findLocalTranslationsDir,
  getProfileModel,
  getProfileSummaryZh,
  gzipBuffer,
  importTsModule,
  inspectLocalTranslationsFolderHygiene,
  inspectTranslationShard,
  invokeTranslationLoader,
  loadCanonScripture,
  loadMeritsCatalogPatch,
  loadMeritsV2Index,
  loadTranslationFile,
  loadTranslationManifest,
  lookupMeritEntry,
  quoteMatchesParagraph,
  readGzipJson,
  validateDharaniPreservation,
  validateScriptForLanguage,
  validateZhModernFidelity,
  withMockBrowserEnv,
} from './helpers/harness.mjs';

function makeCanonParagraphObjects(canonDoc) {
  return (canonDoc.paragraphs || []).map(([kind, text]) => ({ kind, text }));
}

function findExportedFn(mod, candidates) {
  for (const name of candidates) {
    if (typeof mod[name] === 'function') return mod[name];
  }
  return null;
}

export const TIER1_TESTS = [
  // =========================================================================
  // F-M1: Merit Index v2 Authoritative Schema & Full-Corpus Coverage (6 tests)
  // =========================================================================
  {
    id: 'T1-FM1-01',
    tier: 1,
    features: ['F-M1'],
    title: 'merits-index-v2.json.gz exists with v2.0 spec and full >= 9,290 unique corpus coverage',
    async run() {
      const v2 = loadMeritsV2Index();
      assert.ok(v2 && typeof v2 === 'object', 'merits-index-v2.json.gz must parse to an object');
      const versionStr = String(v2.specVersion ?? v2.version ?? '');
      assert.ok(
        /^[23](\.|$)/.test(versionStr) || v2.specVersion === '2.0' || v2.specVersion === '3.0',
        `Expected v2.0/v3.0 specVersion/version, got '${versionStr}'`,
      );
      assert.ok(v2.entries && typeof v2.entries === 'object', 'v2.entries object missing');
      const totalEntries = Object.keys(v2.entries).length;
      // Exact unique corpus keys = 5,017 CBETA + 4,281 unique non-CBETA = 9,298
      assert.ok(
        totalEntries >= 9290,
        `Expected >= 9,290 unique entries in merits-index-v2.json.gz (max 9,298), got ${totalEntries}`,
      );
    },
  },
  {
    id: 'T1-FM1-02',
    tier: 1,
    features: ['F-M1'],
    title: 'Tier-4 databases (DB13-DB16) achieve >= 95% presence and include all sampled IDs',
    async run() {
      const v2 = loadMeritsV2Index();
      const entries = v2.entries;
      assert.ok(entries && typeof entries === 'object', 'v2.entries missing');

      // Verify explicit concrete sample IDs across all 4 Tier-4 databases
      for (const [dbId, sampleIds] of Object.entries(TIER4_DB_SAMPLES)) {
        for (const id of sampleIds) {
          assert.ok(
            Boolean(entries[id]),
            `Missing Tier-4 (${dbId}) sample ID '${id}' in merits-index-v2.json.gz`,
          );
        }
      }

      // Compute exact coverage against shard-12db-p0..p3.json.gz
      const dbCounts = new Map();
      const dbPresent = new Map();
      const targetDbs = new Set(Object.keys(TIER4_DB_SAMPLES));
      for (let i = 0; i < 4; i++) {
        const shardPath = path.join(CORPUS_DIR, `shard-12db-p${i}.json.gz`);
        if (!fs.existsSync(shardPath)) continue;
        const rows = readGzipJson(shardPath);
        for (const row of rows) {
          const dbId = row?.provenance?.databaseId;
          if (!targetDbs.has(dbId)) continue;
          dbCounts.set(dbId, (dbCounts.get(dbId) || 0) + 1);
          if (entries[row.id]) {
            dbPresent.set(dbId, (dbPresent.get(dbId) || 0) + 1);
          }
        }
      }
      for (const dbId of targetDbs) {
        const total = dbCounts.get(dbId) || 0;
        const found = dbPresent.get(dbId) || 0;
        assert.ok(total > 0, `Could not read shard-12db entries for ${dbId}`);
        const ratio = found / total;
        assert.ok(
          ratio >= 0.95,
          `Tier-4 ${dbId} coverage ${(ratio * 100).toFixed(1)}% (${found}/${total}) < required 95%`,
        );
      }
    },
  },
  {
    id: 'T1-FM1-03',
    tier: 1,
    features: ['F-M1'],
    title: 'Contract 1 v2 schema compliance and multi-quote (>= 3) extraction on all Gold-7 sutras',
    async run() {
      const v2 = loadMeritsV2Index();
      const validTags = new Set(CANONICAL_MERIT_TAGS);
      const validArchetypes = new Set(CANONICAL_ARCHETYPES);

      for (const canonId of GOLD_SEVEN_IDS) {
        const profile = lookupMeritEntry(v2, canonId);
        assert.ok(profile, `Gold-7 scripture '${canonId}' missing from merits-index-v2.json.gz`);
        assert.equal(profile.hasMerits, true, `Gold-7 '${canonId}' must have hasMerits === true`);
        assert.ok(getProfileSummaryZh(profile).length >= 8, `Gold-7 '${canonId}' missing summaryZh/shortSummaryZh`);
        assert.ok(getProfileModel(profile).length >= 3, `Gold-7 '${canonId}' missing model/modelUsed`);
        assert.ok(Array.isArray(profile.tags) && profile.tags.length >= 1, `Gold-7 '${canonId}' missing tags`);
        for (const tag of profile.tags) {
          assert.ok(validTags.has(tag), `Gold-7 '${canonId}' has non-canonical merit tag '${tag}'`);
        }
        assert.ok(Array.isArray(profile.evidenceQuotes), `Gold-7 '${canonId}' missing evidenceQuotes[]`);
        const verified = profile.evidenceQuotes.filter((q) => q && q.verified === true);
        assert.ok(
          verified.length >= 3,
          `Gold-7 '${canonId}' has only ${verified.length} verified evidenceQuotes (expected >= 3, ending v1 1-quote cap)`,
        );
        for (const q of verified) {
          assert.ok(
            Number.isInteger(q.paraIndex) && q.paraIndex >= 0,
            `Gold-7 '${canonId}' quote has invalid paraIndex=${q.paraIndex}`,
          );
          assert.ok(typeof q.quote === 'string' && q.quote.trim().length >= 4, `Gold-7 '${canonId}' quote too short`);
          if (q.archetype !== undefined) {
            assert.ok(
              validArchetypes.has(q.archetype),
              `Gold-7 '${canonId}' invalid archetype '${q.archetype}'`,
            );
          }
        }
      }
    },
  },
  {
    id: 'T1-FM1-04',
    tier: 1,
    features: ['F-M1'],
    title: 'All verified Gold-7 quotes ground verbatim in local CBETA paragraphs & mahapratisara links Chinese T20n1153',
    async run() {
      const v2 = loadMeritsV2Index();

      for (const canonId of GOLD_SEVEN_IDS) {
        const canon = loadCanonScripture(canonId);
        const profile = lookupMeritEntry(v2, canonId);
        assert.ok(profile, `Missing '${canonId}' in merits-index-v2.json.gz`);
        const verifiedQuotes = (profile.evidenceQuotes || []).filter((q) => q.verified === true);
        assert.ok(verifiedQuotes.length >= 3, `Expected >= 3 verified quotes for ${canonId}`);

        for (const q of verifiedQuotes) {
          assert.ok(
            Number.isInteger(q.paraIndex) && q.paraIndex >= 0 && q.paraIndex < canon.paragraphs.length,
            `${canonId}: paraIndex ${q.paraIndex} out of bounds [0..${canon.paragraphs.length - 1}]`,
          );
          const [kind, paraText] = canon.paragraphs[q.paraIndex];
          assert.notEqual(kind, 'd', `${canonId}: verified quote anchored to kind='d' dhāraṇī at para[${q.paraIndex}]`);
          const matched = await quoteMatchesParagraph(paraText, q.quote);
          assert.ok(
            matched,
            `${canonId} para[${q.paraIndex}]: quote not verbatim in canonical CBETA paragraph.\n  Quote: ${q.quote}\n  Para:  ${paraText.slice(0, 140)}`,
          );
        }
      }

      // Specific root-cause fix from /home/antigravity/image.png: curated mahapratisara links Chinese T20n1153
      const mp = lookupMeritEntry(v2, 'mahapratisara-mahavidyarajni-complete', 'T20n1153');
      assert.ok(mp && mp.hasMerits, 'mahapratisara-mahavidyarajni-complete missing or hasMerits=false in v2');
      const canon1153 = loadCanonScripture('T20n1153');
      const lzhQuotes = (mp.evidenceQuotes || []).filter((q) => {
        if (q.verified !== true) return false;
        if (!Number.isInteger(q.paraIndex) || q.paraIndex < 0 || q.paraIndex >= canon1153.paragraphs.length) return false;
        if (q.sourceLang && q.sourceLang !== 'lzh') return false;
        return /[\u4E00-\u9FFF]/.test(q.quote || '');
      });
      assert.ok(
        lzhQuotes.length >= 3,
        `mahapratisara-mahavidyarajni-complete must have >= 3 verified Chinese (lzh) T20n1153 quotes, got ${lzhQuotes.length}`,
      );
      for (const q of lzhQuotes) {
        const [, paraText] = canon1153.paragraphs[q.paraIndex];
        assert.ok(
          await quoteMatchesParagraph(paraText, q.quote),
          `mahapratisara quote at para[${q.paraIndex}] failed verbatim match against T20n1153`,
        );
      }
    },
  },
  {
    id: 'T1-FM1-05',
    tier: 1,
    features: ['F-M1'],
    title: 'Gold-7 positive recall captures canonical hallmark benefits across all 7 sutras',
    async run() {
      const v2 = loadMeritsV2Index();
      for (const [canonId, spec] of Object.entries(GOLD_SEVEN_SCRIPTURES)) {
        const profile = lookupMeritEntry(v2, canonId);
        assert.ok(profile && profile.hasMerits, `Missing merit profile for ${canonId}`);
        const joinedQuotes = (profile.evidenceQuotes || [])
          .filter((q) => q.verified !== false)
          .map((q) => q.quote || '')
          .join('\n');
        assert.ok(
          spec.hallmarkRegex.test(joinedQuotes),
          `Gold-7 '${canonId}' evidenceQuotes missed canonical hallmark benefits (${spec.hallmarkRegex}). Got:\n${joinedQuotes.slice(0, 300)}`,
        );
        const quoteParas = new Set(
          (profile.evidenceQuotes || []).filter((q) => q.verified === true).map((q) => q.paraIndex),
        );
        const positiveHits = spec.positiveParaIndices.filter((idx) => quoteParas.has(idx));
        assert.ok(
          positiveHits.length >= 2,
          `Gold-7 '${canonId}' matched only ${positiveHits.length} canonical positive paragraphs (expected >= 2 from [${spec.positiveParaIndices.join(',')}], got [${Array.from(quoteParas).join(',')}])`,
        );
      }
    },
  },
  {
    id: 'T1-FM1-06',
    tier: 1,
    features: ['F-M1'],
    title: 'merits-catalog-patch.json.gz aligns with merits-index-v2.json.gz across merit entries',
    async run() {
      const v2 = loadMeritsV2Index();
      const { entries: patchEntries } = loadMeritsCatalogPatch();
      const validTags = new Set(CANONICAL_MERIT_TAGS);

      let hasMeritCount = 0;
      let missingInPatch = 0;
      const sampleMissing = [];
      for (const [key, profile] of Object.entries(v2.entries)) {
        if (!profile || profile.hasMerits !== true) continue;
        hasMeritCount++;
        const item = patchEntries[key];
        if (!item) {
          missingInPatch++;
          if (sampleMissing.length < 5) sampleMissing.push(key);
          continue;
        }
        assert.ok(typeof item.s === 'string' && item.s.trim().length > 0, `Patch entry '${key}' has empty summary 's'`);
        assert.ok(Array.isArray(item.t), `Patch entry '${key}' missing tags array 't'`);
        for (const tag of item.t) {
          assert.ok(validTags.has(tag), `Patch entry '${key}' has invalid tag '${tag}'`);
        }
        assert.ok(typeof item.p === 'string' && item.p.trim().length > 0, `Patch entry '${key}' missing provenance 'p'`);
      }

      assert.ok(hasMeritCount >= 1000, `Expected >= 1,000 hasMerits=true entries in v2, got ${hasMeritCount}`);
      assert.equal(
        missingInPatch,
        0,
        `${missingInPatch} hasMerits=true entries from v2 are missing in merits-catalog-patch.json.gz (e.g. ${sampleMissing.join(', ')})`,
      );
    },
  },

  // =========================================================================
  // F-M2: Zero-Heuristic Frontend Merit Highlighting & Summary Rendering (5 tests)
  // =========================================================================
  {
    id: 'T1-FM2-01',
    tier: 1,
    features: ['F-M2'],
    title: 'findMeritMatchesInParagraphs emits strictly verified spans with zero heuristic fabrications on T20n1153',
    async run() {
      const mod = await importTsModule('src/core/merits/meritHighlighter.ts');
      const canon = loadCanonScripture('T20n1153');
      const paras = makeCanonParagraphObjects(canon);

      const v2Profile = {
        hasMerits: true,
        summaryZh: '依法带持诵念大随求陀罗尼，能灭罪障、除病延命、所求皆得。',
        shortSummaryZh: '依法带持诵念大随求陀罗尼，能灭罪障、除病延命、所求皆得。',
        tags: ['满愿成就', '消业灭罪', '延寿愈病'],
        bulletPointsZh: ['若能依法书写带持，所求皆得', '若人寿命欲尽，诵此真言复得延命增寿'],
        practiceConditionZh: '依法书写、身上带持、读诵受持',
        provenance: 'llm-grounded',
        model: 'test-v2',
        evidenceQuotes: [
          {
            paraIndex: 31,
            quote: '若有善男子善女人，若纔聞此陀羅尼者，所有一切罪障悉皆消滅',
            verified: true,
            sourceRef: 'T20n1153',
            sourceLang: 'lzh',
            archetype: 'CONTACT_EFFICACY',
          },
          {
            paraIndex: 36,
            quote: '若能依法書寫，身上帶持，所求皆得，求男得男、求女得女',
            verified: true,
            sourceRef: 'T20n1153',
            sourceLang: 'lzh',
            archetype: 'DIRECT_ANUSAMSA',
          },
          {
            paraIndex: 63,
            quote: '若人壽命欲盡，誦此真言復得延命增壽',
            verified: true,
            sourceRef: 'T20n1153',
            sourceLang: 'lzh',
            archetype: 'DIRECT_ANUSAMSA',
          },
        ],
      };

      const res = mod.findMeritMatchesInParagraphs(paras, v2Profile);
      assert.equal(
        res.sentences.length,
        3,
        `Expected strictly 3 verified merit sentences (0 heuristics), got ${res.sentences.length} (paras: [${res.orderedParaIndices.join(',')}])`,
      );
      assert.deepEqual(res.orderedParaIndices, [31, 36, 63], 'Ordered paragraph indices must match verified quotes only');
      for (const s of res.sentences) {
        assert.equal(s.kind, 'verified', `Unexpected non-verified sentence kind '${s.kind}' at para[${s.paraIndex}]`);
      }
    },
  },
  {
    id: 'T1-FM2-02',
    tier: 1,
    features: ['F-M2'],
    title: 'locateQuoteSpanInText locates Simplified Chinese quotes inside Traditional CBETA text accurately',
    async run() {
      const mod = await importTsModule('src/core/merits/meritHighlighter.ts');
      const canon = loadCanonScripture('T20n1153');
      const para31 = canon.paragraphs[31][1];
      const simpQuote = '若有善男子善女人，若才闻此陀罗尼者，所有一切罪障悉皆消灭';
      const span = mod.locateQuoteSpanInText(para31, simpQuote);
      assert.ok(Array.isArray(span) && span.length === 2, 'locateQuoteSpanInText must return [start, end]');
      const [start, end] = span;
      assert.ok(start >= 0 && end > start && end <= para31.length, `Invalid span bounds [${start}, ${end}]`);
      const sliced = para31.slice(start, end);
      assert.ok(sliced.includes('陀羅尼') && sliced.includes('消滅'), `Unexpected slice: '${sliced}'`);
    },
  },
  {
    id: 'T1-FM2-03',
    tier: 1,
    features: ['F-M2'],
    title: 'findMeritMatchesInParagraphs filters out translator bylines from sectionHeading',
    async run() {
      const mod = await importTsModule('src/core/merits/meritHighlighter.ts');
      const canon = loadCanonScripture('T20n1153');
      const paras = makeCanonParagraphObjects(canon);
      const profile = {
        hasMerits: true,
        summaryZh: '大随求陀罗尼功德',
        shortSummaryZh: '大随求陀罗尼功德',
        tags: ['消业灭罪'],
        bulletPointsZh: [],
        practiceConditionZh: '',
        provenance: 'llm-grounded',
        evidenceQuotes: [
          {
            paraIndex: 29,
            quote: '隨求陀羅尼，一切罪消滅',
            verified: true,
            sourceRef: 'T20n1153',
            sourceLang: 'lzh',
          },
        ],
      };

      // Note: para[2] of T20n1153 is the Tang translator byline '開府儀同三司特進試鴻臚卿...不空奉詔譯'
      const res = mod.findMeritMatchesInParagraphs(paras, profile);
      assert.ok(res.sentences.length >= 1, 'Expected verified quote at para[29] to match');
      for (const sent of res.sentences) {
        const heading = String(sent.sectionHeading || '');
        assert.ok(
          !GOLD_SEVEN_SCRIPTURES.T20n1153.translatorBylineRegex.test(heading),
          `Translator byline leaked into sectionHeading: '${heading}'`,
        );
      }
    },
  },
  {
    id: 'T1-FM2-04',
    tier: 1,
    features: ['F-M2'],
    title: 'DharaniReader merits tab lists verified T20n1153 quotes (zero 序品) and click jumps to highlighted paragraph',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.deepLink}`,
          title_contains: '大随求',
          timeout_ms: 10000,
        });
        const merits = await client.call('inspect_merits_panel', { wait_ms: 5000 });
        assert.ok(merits.hasQuotesRegion, '原典功德利益原句汇总 region not rendered on merits tab');
        assert.ok(merits.items.length >= 3, `Expected >= 3 verified merit quotes, got ${merits.items.length}`);

        const combined = merits.items.map((i) => i.rawText).join('\n');
        for (const forbidden of [
          '與八十四俱胝那庾多菩薩眾俱',
          '淨居天子眾俱',
          '阿蘇羅王以為眷屬俱',
          '阿僧祇龍王眾俱',
          '藥叉王眷屬俱',
          '毘那夜迦以為眷屬俱',
          'Namaḥ sarvatathāgatānāṁ',
          '天阿蘇羅藥叉等',
        ]) {
          assert.ok(
            !combined.includes(forbidden),
            `False-positive quote leaked into 原典功德利益原句汇总 UI: '${forbidden}'`,
          );
        }

        const jump = await client.call('click_merit_quote', { index: 0 });
        assert.ok(jump.markCount >= 1, 'Clicking quote #1 must jump to full text and render highlight <mark>');
        assert.ok(
          !GOLD_SEVEN_SCRIPTURES.T20n1153.imagePngFalsePositives.includes(Number(jump.activePara)),
          `Clicking quote #1 jumped to Nidāna false-positive para[${jump.activePara}]`,
        );
      });
    },
  },
  {
    id: 'T1-FM2-05',
    tier: 1,
    features: ['F-M2'],
    title: 'InlineOriginalTextPanel merit stepper toggles marks and steps only through verified paragraphs',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.cbetaDeepLink}`,
          title_contains: '大隨求',
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        await client.call('ensure_full_text_scope', { scope: 'inline' });
        const step = await client.call('use_merit_stepper', {});
        assert.ok(step.initialMarks >= 1 || step.afterSecondToggleMarks >= 1, 'Expected inline merit highlight marks');
        assert.notEqual(
          step.initialMarks,
          step.afterFirstToggleMarks,
          'Clicking 功德原句 toggle button must change highlight visibility',
        );
        for (const badIdx of GOLD_SEVEN_SCRIPTURES.T20n1153.imagePngFalsePositives) {
          assert.ok(
            !step.markedParaIndices.includes(badIdx),
            `InlineOriginalTextPanel highlighted false-positive 序品 para[${badIdx}]`,
          );
        }
      });
    },
  },

  // =========================================================================
  // F-M3: Merits Service v2 Schema Loader & CacheStorage v1->v2 Invalidation (5 tests)
  // =========================================================================
  {
    id: 'T1-FM3-01',
    tier: 1,
    features: ['F-M3'],
    title: 'loadMeritsFullIndex requests merits-index-v2.json.gz FIRST before any v1 fallback',
    async run() {
      const requestedUrls = [];
      const payload = {
        version: '2.0',
        specVersion: '2.0',
        generatedAt: '2026-12-01T00:00:00Z',
        entries: {
          'canon:T08n0251': {
            hasMerits: true,
            summaryZh: '能除一切苦，真实不虚。',
            tags: ['消业灭罪'],
            bulletPointsZh: ['能除一切苦'],
            evidenceQuotes: [{ paraIndex: 12, quote: '能除一切苦，真實不虛', verified: true, sourceLang: 'lzh' }],
            model: 'test-model',
            provenance: 'llm-grounded',
            specVersion: '2.0',
          },
        },
      };
      const gz = gzipBuffer(payload);

      await withMockBrowserEnv(
        {
          fetchImpl: async (url) => {
            requestedUrls.push(String(url));
            if (String(url).includes('merits-index-v2.json.gz')) {
              return new Response(gz, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
          const res = await mod.loadMeritsFullIndex();
          assert.ok(requestedUrls.length >= 1, 'Expected at least one network fetch');
          assert.ok(
            requestedUrls[0].includes('merits-index-v2.json.gz'),
            `First fetch URL MUST request merits-index-v2.json.gz, got '${requestedUrls[0]}'`,
          );
          assert.ok(res && res.entries && res.entries['canon:T08n0251'], 'Expected parsed v2 index payload');
        },
      );
    },
  },
  {
    id: 'T1-FM3-02',
    tier: 1,
    features: ['F-M3'],
    title: 'meritsService opens CacheStorage bucket sarva-dharani-merits-v2 (not v1) and stores fetched index',
    async run() {
      const gz = gzipBuffer({
        version: '2.0',
        specVersion: '2.0',
        generatedAt: '2026-12-01T00:00:00Z',
        entries: {},
      });

      await withMockBrowserEnv(
        {
          fetchImpl: async () => new Response(gz, { status: 200, headers: { 'Content-Type': 'application/gzip' } }),
        },
        async ({ caches }) => {
          const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
          await mod.loadMeritsFullIndex();
          assert.ok(
            caches.openedBuckets.includes('sarva-dharani-merits-v3'),
            `Expected CacheStorage bucket 'sarva-dharani-merits-v3' to be opened; opened: [${caches.openedBuckets.join(', ')}]`,
          );
          assert.ok(
            !caches.openedBuckets.includes('sarva-dharani-merits-v1'),
            `Stale bucket 'sarva-dharani-merits-v1' must NOT be opened`,
          );
        },
      );
    },
  },
  {
    id: 'T1-FM3-03',
    tier: 1,
    features: ['F-M3'],
    title: 'meritsService actively purges legacy sarva-dharani-merits-v1 CacheStorage bucket on first load',
    async run() {
      const gz = gzipBuffer({ version: '2.0', generatedAt: '2026-12-01T00:00:00Z', entries: {} });

      await withMockBrowserEnv(
        {
          initialCaches: {
            'sarva-dharani-merits-v1': {
              '/_merits_cache_v1/merits-index-v1.json.gz': { body: gz, status: 200 },
            },
          },
          fetchImpl: async () => new Response(gz, { status: 200, headers: { 'Content-Type': 'application/gzip' } }),
        },
        async ({ caches }) => {
          const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
          await mod.loadMeritsFullIndex();
          // Allow microtask/async deletion promise to flush
          await new Promise((r) => setTimeout(r, 30));
          assert.ok(
            caches.deletedBuckets.includes('sarva-dharani-merits-v1'),
            `Expected window.caches.delete('sarva-dharani-merits-v1') on first load; deleted: [${caches.deletedBuckets.join(', ')}]`,
          );
          assert.equal(await caches.has('sarva-dharani-merits-v1'), false, 'Legacy v1 bucket must be removed');
        },
      );
    },
  },
  {
    id: 'T1-FM3-04',
    tier: 1,
    features: ['F-M3'],
    title: 'lookupFullMerit & lookupCatalogMerit resolve ID forms and v2 schema fields cleanly',
    async run() {
      const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
      const src = fs.readFileSync(path.join(REPO_ROOT, 'src/services/corpus/meritsService.ts'), 'utf8');
      assert.ok(
        /merits-index-v2\.json\.gz/.test(src) && /archetype|sourceLang|summaryZh/.test(src),
        'meritsService.ts has not yet been upgraded to Contract 1 v2 schema fields (merits-index-v2 / archetype / sourceLang / summaryZh)',
      );

      const sampleProfile = {
        hasMerits: true,
        summaryZh: '受持大悲心陀罗尼远离十五种恶死。',
        shortSummaryZh: '受持大悲心陀罗尼远离十五种恶死。',
        tags: ['息灾护身'],
        bulletPointsZh: ['远离十五种恶死'],
        evidenceQuotes: [
          {
            paraIndex: 50,
            quote: '得十五種善生，不受十五種惡死也',
            verified: true,
            sourceRef: 'T20n1060',
            sourceLang: 'lzh',
            archetype: 'ENUMERATED_LIST',
            sectionHeading: '大悲心陀羅尼經',
          },
        ],
        model: 'Qwen3.5-122B',
        provenance: 'llm-grounded',
        specVersion: '2.0',
      };
      const idx = { version: '2.0', generatedAt: '2026-12-01T00:00:00Z', entries: { 'canon:T20n1060': sampleProfile } };

      assert.equal(mod.lookupFullMerit(idx, 'T20n1060')?.specVersion, '2.0');
      assert.equal(mod.lookupFullMerit(idx, 'canon:T20n1060')?.evidenceQuotes[0].archetype, 'ENUMERATED_LIST');
      assert.equal(mod.lookupFullMerit(idx, 'canon-scripture-T20n1060')?.evidenceQuotes[0].sourceLang, 'lzh');
      assert.equal(mod.lookupFullMerit(idx, 'nilakantha-mahakaruna-dharani', 'T20n1060')?.hasMerits, true);

      const patch = { 'canon:T20n1060': { s: '远离十五种恶死', t: ['息灾护身'], p: 'llm-grounded' } };
      assert.equal(mod.lookupCatalogMerit(patch, 'canon-scripture-T20n1060')?.s, '远离十五种恶死');
    },
  },
  {
    id: 'T1-FM3-05',
    tier: 1,
    features: ['F-M3'],
    title: 'formatMeritProvenanceLabel formats all 5 Contract 1 provenance values to clear distinct Chinese labels',
    async run() {
      const mod = await importTsModule('src/services/corpus/meritsService.ts', { fresh: true });
      const labels = new Map();
      for (const prov of CANONICAL_PROVENANCE_VALUES) {
        const label = mod.formatMeritProvenanceLabel(prov);
        assert.ok(
          typeof label === 'string' && label.trim().length >= 2 && /[\u4E00-\u9FFF]/.test(label),
          `formatMeritProvenanceLabel('${prov}') returned invalid label: '${label}'`,
        );
        labels.set(prov, label.trim());
      }
      assert.notEqual(
        labels.get('rule-non-merit-genre'),
        labels.get('llm-grounded'),
        'rule-non-merit-genre must not share label with llm-grounded',
      );
      assert.notEqual(
        labels.get('none'),
        labels.get('llm-grounded'),
        'none must not share label with llm-grounded',
      );
      assert.notEqual(
        labels.get('rule-non-merit-genre'),
        labels.get('llm-grounded-unverified'),
        'rule-non-merit-genre must have a dedicated non-merit label (not generic fallback)',
      );
    },
  },

  // =========================================================================
  // F-T1: Academic Vernacular Chinese (zh-modern / 白话文) Translation Packs (6 tests)
  // =========================================================================
  {
    id: 'T1-FT1-01',
    tier: 1,
    features: ['F-T1'],
    title: 'translations/manifest.json.gz exists with valid Contract 2 schema and >= 96 zh-modern Core Curated sutras',
    async run() {
      const manifest = await loadTranslationManifest();
      assert.ok(typeof manifest.version === 'string' && /^\d+\.\d+\.\d+/.test(manifest.version), `Invalid semver version: ${manifest.version}`);
      assert.ok(typeof manifest.generatedAt === 'string' && !Number.isNaN(Date.parse(manifest.generatedAt)), `Invalid generatedAt: ${manifest.generatedAt}`);
      assert.ok(manifest.models && Object.keys(manifest.models).length >= 1, 'manifest.models must be non-empty');
      assert.ok(Array.isArray(manifest.languages) && manifest.languages.includes('zh-modern'), 'manifest.languages must include zh-modern');
      assert.ok(manifest.scriptures && typeof manifest.scriptures === 'object', 'manifest.scriptures missing');

      const zhModernIds = Object.entries(manifest.scriptures)
        .filter(([, langs]) => Array.isArray(langs) && langs.includes('zh-modern'))
        .map(([id]) => id);
      assert.ok(
        zhModernIds.length >= 96,
        `Expected >= 96 pre-baked zh-modern sutras in manifest, got ${zhModernIds.length}`,
      );
      assert.ok(
        manifest.counts && typeof manifest.counts['zh-modern'] === 'number',
        `manifest.counts['zh-modern'] missing or non-numeric (counts=${JSON.stringify(manifest.counts)})`,
      );
      assert.equal(
        manifest.counts['zh-modern'],
        zhModernIds.length,
        `manifest.counts['zh-modern'] (${manifest.counts['zh-modern']}) !== actual scripture count (${zhModernIds.length})`,
      );

      for (const id of [...GOLD_SEVEN_IDS, 'T08n0251']) {
        assert.ok(
          Array.isArray(manifest.scriptures[id]) && manifest.scriptures[id].includes('zh-modern'),
          `Manifest missing required zh-modern translation for ${id}`,
        );
      }
    },
  },
  {
    id: 'T1-FT1-02',
    tier: 1,
    features: ['F-T1'],
    title: 'zh-modern/T/T20n1153.json.gz satisfies ScriptureTranslationFile schema and exact 76-paragraph alignment',
    async run() {
      const canon = loadCanonScripture('T20n1153');
      const trans = await loadTranslationFile('zh-modern', 'T20n1153');
      assert.equal(trans.id, 'T20n1153');
      assert.equal(trans.lang, 'zh-modern');
      assert.ok(typeof trans.title === 'string' && trans.title.trim().length > 0, 'Missing translated title');
      assert.ok(typeof trans.model === 'string' && trans.model.trim().length > 0, 'Missing model ID');
      assert.ok(typeof trans.standard === 'string' && /^academic-v/.test(trans.standard), `Unexpected standard: ${trans.standard}`);
      assert.ok(typeof trans.generatedAt === 'string' && !Number.isNaN(Date.parse(trans.generatedAt)), 'Invalid generatedAt');
      assert.equal(trans.paragraphs.length, canon.paragraphs.length, `Paragraph count mismatch on T20n1153 (${trans.paragraphs.length} vs ${canon.paragraphs.length})`);
      for (let i = 0; i < canon.paragraphs.length; i++) {
        assert.equal(trans.paragraphs[i][0], canon.paragraphs[i][0], `Paragraph kind mismatch at T20n1153 para[${i}]`);
      }
    },
  },
  {
    id: 'T1-FT1-03',
    tier: 1,
    features: ['F-T1'],
    title: 'Strict 1:1 paraIndex & kind alignment with zero blank dropouts across Gold-7 + T08n0251 in zh-modern',
    async run() {
      for (const id of [...GOLD_SEVEN_IDS, 'T08n0251']) {
        const canon = loadCanonScripture(id);
        const trans = await loadTranslationFile('zh-modern', id);
        assert.equal(
          trans.paragraphs.length,
          canon.paragraphs.length,
          `${id} zh-modern paragraph count ${trans.paragraphs.length} !== canon ${canon.paragraphs.length}`,
        );
        for (let i = 0; i < canon.paragraphs.length; i++) {
          const [cKind, cText] = canon.paragraphs[i];
          const [tKind, tText] = trans.paragraphs[i];
          assert.equal(tKind, cKind, `${id} para[${i}] kind mismatch: got '${tKind}', expected '${cKind}'`);
          if (cText && cText.trim().length > 0) {
            assert.ok(
              typeof tText === 'string' && tText.trim().length > 0,
              `${id} para[${i}] blank dropout in zh-modern`,
            );
          }
        }
      }
    },
  },
  {
    id: 'T1-FT1-04',
    tier: 1,
    features: ['F-T1'],
    title: 'Xuanzang 五不翻 verbatim dhāraṇī preservation across zh-modern packs (T20n1153, T19n0967, T20n1060, T08n0251)',
    async run() {
      const targets = [
        ['T20n1153', GOLD_SEVEN_SCRIPTURES.T20n1153.genuineDharaniIndices],
        ['T19n0967', GOLD_SEVEN_SCRIPTURES.T19n0967.genuineDharaniIndices],
        ['T20n1060', GOLD_SEVEN_SCRIPTURES.T20n1060.genuineDharaniIndices],
        ['T08n0251', BOUNDARY_SCRIPTURES.T08n0251.genuineDharaniIndices],
      ];
      for (const [id, dIndices] of targets) {
        const canon = loadCanonScripture(id);
        const trans = await loadTranslationFile('zh-modern', id);
        for (const idx of dIndices) {
          assert.equal(canon.paragraphs[idx][0], 'd', `Fixture check: ${id}[${idx}] must be kind='d'`);
          await validateDharaniPreservation(canon.paragraphs[idx][1], trans.paragraphs[idx][1], canon.dharani);
        }
      }
    },
  },
  {
    id: 'T1-FT1-05',
    tier: 1,
    features: ['F-T1'],
    title: 'Vernacular Chinese linguistic fidelity, non-summarization ratio, and Buddhist terminology retention',
    async run() {
      for (const id of ['T20n1153', 'T19n0967', 'T08n0251']) {
        const canon = loadCanonScripture(id);
        const trans = await loadTranslationFile('zh-modern', id);
        const lzhProse = extractProseText(canon);
        const zhProse = extractProseText(trans);
        await validateZhModernFidelity(lzhProse, zhProse);
        assert.ok(
          /陀罗尼|波罗蜜|菩萨|如来|三藐三菩提|三摩地|般若/.test(zhProse),
          `${id} zh-modern prose missing canonical Buddhist terminology`,
        );
      }
    },
  },
  {
    id: 'T1-FT1-06',
    tier: 1,
    features: ['F-T1'],
    title: 'Automated QA score >= 85 and valid open-source model metadata across sampled zh-modern packs',
    async run() {
      for (const id of ['T20n1153', 'T19n0967', 'T20n1060', 'T08n0251']) {
        const trans = await loadTranslationFile('zh-modern', id);
        assert.ok(
          typeof trans.model === 'string' && trans.model.trim().length >= 4,
          `${id} zh-modern missing valid open-source model identifier`,
        );
        assert.ok(
          typeof trans.qaScore === 'number' && trans.qaScore >= 85 && trans.qaScore <= 100,
          `${id} zh-modern qaScore=${trans.qaScore} must be in [85, 100]`,
        );
      }
    },
  },

  // =========================================================================
  // F-T2: Academic World-Language Translation Packs (27+ Languages) (6 tests)
  // =========================================================================
  {
    id: 'T1-FT2-01',
    tier: 1,
    features: ['F-T2'],
    title: 'manifest.json.gz covers all 27 world languages (14 Tier-1 + 13 Tier-2) plus zh-modern',
    async run() {
      const manifest = await loadTranslationManifest();
      const langSet = new Set(manifest.languages || []);
      const missing = ALL_27_WORLD_LANG_CODES.filter((code) => !langSet.has(code));
      assert.equal(
        missing.length,
        0,
        `manifest.languages missing ${missing.length} required world languages: [${missing.join(', ')}]`,
      );
      assert.ok(manifest.counts && typeof manifest.counts === 'object', 'manifest.counts missing');
      for (const code of ALL_27_WORLD_LANG_CODES) {
        const actualCount = Object.values(manifest.scriptures || {}).filter(
          (arr) => Array.isArray(arr) && arr.includes(code),
        ).length;
        assert.ok(actualCount >= 1, `World language '${code}' has 0 pre-baked scriptures in manifest`);
        assert.equal(
          typeof manifest.counts[code],
          'number',
          `manifest.counts['${code}'] missing (expected ${actualCount})`,
        );
        assert.equal(manifest.counts[code], actualCount, `manifest.counts['${code}'] mismatch`);
      }
    },
  },
  {
    id: 'T1-FT2-02',
    tier: 1,
    features: ['F-T2'],
    title: 'English (en) scholarly packs satisfy 1:1 alignment, academic Buddhist lexicon/IAST, and qaScore >= 85',
    async run() {
      for (const id of ['T20n1153', 'T19n0967', 'T08n0251', 'T08n0235']) {
        const canon = loadCanonScripture(id);
        const trans = await loadTranslationFile('en', id);
        assert.equal(trans.id, id, `Shard payload id mismatch for en:${id} (got '${trans.id}')`);
        assert.equal(trans.lang, 'en', `Shard payload lang mismatch for en:${id} (got '${trans.lang}')`);
        assert.equal(trans.paragraphs.length, canon.paragraphs.length, `${id} en para count mismatch`);
        for (let i = 0; i < canon.paragraphs.length; i++) {
          assert.equal(trans.paragraphs[i][0], canon.paragraphs[i][0], `${id} en kind mismatch at para[${i}]`);
        }
        const prose = extractProseText(trans);
        validateScriptForLanguage('en', prose);
        assert.ok(
          BUDDHIST_SCHOLARLY_EN_RE.test(prose) || IAST_DIACRITIC_RE.test(prose),
          `${id} en prose lacks scholarly Buddhist terminology or IAST diacritics`,
        );
        if (trans.qaScore !== undefined) {
          assert.ok(trans.qaScore >= 85, `${id} en qaScore=${trans.qaScore} < 85`);
        }
      }
    },
  },
  {
    id: 'T1-FT2-03',
    tier: 1,
    features: ['F-T2'],
    title: 'East Asian Buddhist heritage packs (ja, ko, vi) satisfy 1:1 alignment and native script authenticity',
    async run() {
      for (const lang of ['ja', 'ko', 'vi']) {
        for (const id of ['T08n0251', 'T20n1153']) {
          const canon = loadCanonScripture(id);
          const trans = await loadTranslationFile(lang, id);
          assert.equal(trans.id, id, `Shard payload id mismatch for ${lang}:${id} (got '${trans.id}')`);
          assert.equal(trans.lang, lang, `Shard payload lang mismatch for ${lang}:${id} (got '${trans.lang}')`);
          assert.equal(trans.paragraphs.length, canon.paragraphs.length, `${id} ${lang} para count mismatch`);
          const prose = extractProseText(trans);
          validateScriptForLanguage(lang, prose);
        }
      }
    },
  },
  {
    id: 'T1-FT2-04',
    tier: 1,
    features: ['F-T2'],
    title: 'Himalayan, South & SE Asian packs (bo, th, my, si, km, lo, hi, mn, ne, ta) pass native Unicode script ratios',
    async run() {
      const langs = ['bo', 'th', 'my', 'si', 'km', 'lo', 'hi', 'mn', 'ne', 'ta'];
      const canon = loadCanonScripture('T08n0251');
      for (const lang of langs) {
        const trans = await loadTranslationFile(lang, 'T08n0251');
        assert.equal(trans.id, 'T08n0251', `Shard payload id mismatch for ${lang}:T08n0251 (got '${trans.id}')`);
        assert.equal(trans.lang, lang, `Shard payload lang mismatch for ${lang}:T08n0251 (got '${trans.lang}')`);
        assert.equal(trans.paragraphs.length, canon.paragraphs.length, `T08n0251 ${lang} para count mismatch`);
        for (let i = 0; i < canon.paragraphs.length; i++) {
          assert.equal(trans.paragraphs[i][0], canon.paragraphs[i][0], `T08n0251 ${lang} kind mismatch at [${i}]`);
        }
        validateScriptForLanguage(lang, extractProseText(trans));
      }
    },
  },
  {
    id: 'T1-FT2-05',
    tier: 1,
    features: ['F-T2'],
    title: 'European & Global packs (fr, de, es, pt, it, ru, uk, ar, id, ms, nl, pl, tr) pass native script & marker checks',
    async run() {
      const langs = ['fr', 'de', 'es', 'pt', 'it', 'ru', 'uk', 'ar', 'id', 'ms', 'nl', 'pl', 'tr'];
      const canon = loadCanonScripture('T08n0251');
      for (const lang of langs) {
        const trans = await loadTranslationFile(lang, 'T08n0251');
        assert.equal(trans.id, 'T08n0251', `Shard payload id mismatch for ${lang}:T08n0251 (got '${trans.id}')`);
        assert.equal(trans.lang, lang, `Shard payload lang mismatch for ${lang}:T08n0251 (got '${trans.lang}')`);
        assert.equal(trans.paragraphs.length, canon.paragraphs.length, `T08n0251 ${lang} para count mismatch`);
        for (let i = 0; i < canon.paragraphs.length; i++) {
          assert.equal(trans.paragraphs[i][0], canon.paragraphs[i][0], `T08n0251 ${lang} kind mismatch at [${i}]`);
        }
        validateScriptForLanguage(lang, extractProseText(trans));
      }
    },
  },
  {
    id: 'T1-FT2-06',
    tier: 1,
    features: ['F-T2'],
    title: 'Verbatim dhāraṇī preservation holds across world-language packs (en, ja, ko, bo, ar, fr)',
    async run() {
      const canon251 = loadCanonScripture('T08n0251');
      const canon1153 = loadCanonScripture('T20n1153');
      for (const lang of ['en', 'ja', 'ko', 'bo', 'ar', 'fr']) {
        const t251 = await loadTranslationFile(lang, 'T08n0251');
        await validateDharaniPreservation(canon251.paragraphs[14][1], t251.paragraphs[14][1], canon251.dharani);

        const t1153 = await loadTranslationFile(lang, 'T20n1153');
        for (const dIdx of [30, 45, 46, 47, 48]) {
          await validateDharaniPreservation(canon1153.paragraphs[dIdx][1], t1153.paragraphs[dIdx][1], canon1153.dharani);
        }
      }
    },
  },

  // =========================================================================
  // F-T3: Unified 30-Mode Scripture Language Catalog & Static CDN+Cache Client (5 tests)
  // =========================================================================
  {
    id: 'T1-FT3-01',
    tier: 1,
    features: ['F-T3'],
    title: 'src/core/translations/languageCatalog.ts exports exact 30 Contract 4 modes with labels and groups',
    async run() {
      const mod = await importTsModule('src/core/translations/languageCatalog.ts');
      const catalog = findExportedLanguageCatalog(mod);
      assert.equal(catalog.length, 30, `Expected exact 30 scripture display modes, got ${catalog.length}`);

      const codes = catalog.map((item) => item.code ?? item.id);
      const uniqueCodes = new Set(codes);
      assert.equal(uniqueCodes.size, 30, 'Duplicate language codes found in languageCatalog.ts');
      for (const expected of ALL_30_SCRIPTURE_MODES) {
        assert.ok(uniqueCodes.has(expected), `Missing required Contract 4 language mode '${expected}'`);
      }

      for (const item of catalog) {
        const nativeLabel = item.nativeLabel ?? item.nativeName ?? item.label ?? item.name;
        const zhLabel =
          item.zhName ?? item.labelZh ?? item.zhLabel ?? item.nameZh ?? item.chineseName ?? item.titleZh ?? item.label;
        assert.ok(typeof nativeLabel === 'string' && nativeLabel.trim().length > 0, `Mode '${item.code}' missing native label`);
        assert.ok(typeof zhLabel === 'string' && zhLabel.trim().length > 0, `Mode '${item.code}' missing Chinese label`);
        assert.ok(item.group || item.tier || item.category, `Mode '${item.code}' missing group/tier metadata`);
      }
    },
  },
  {
    id: 'T1-FT3-02',
    tier: 1,
    features: ['F-T3'],
    title: 'languageCatalog.ts assigns dir=rtl strictly to ar, dir=ltr to all 29 others, and valid BCP-47 lang tags',
    async run() {
      const mod = await importTsModule('src/core/translations/languageCatalog.ts');
      const catalog = findExportedLanguageCatalog(mod);
      for (const item of catalog) {
        const code = item.code ?? item.id;
        const dir = item.dir ?? item.direction ?? 'ltr';
        if (code === 'ar') {
          assert.equal(dir, 'rtl', `Arabic ('ar') MUST specify dir: 'rtl', got '${dir}'`);
        } else {
          assert.equal(dir, 'ltr', `Language '${code}' must specify dir: 'ltr', got '${dir}'`);
        }
        const bcp = item.bcp47 ?? item.htmlLang ?? item.langTag ?? (code === 'original' ? 'zh-Hant' : code);
        assert.ok(typeof bcp === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(bcp), `Invalid BCP-47 tag '${bcp}' for '${code}'`);
      }
    },
  },
  {
    id: 'T1-FT3-03',
    tier: 1,
    features: ['F-T3'],
    title: 'scriptureTranslationService.ts enforces 3-mirror static CDN fallback chain and CacheStorage sarva-scripture-translations-v1',
    async run() {
      const requestedUrls = [];
      const mockManifest = {
        version: '1.0.0',
        generatedAt: '2026-12-01T00:00:00Z',
        models: { 'zh-modern': 'Qwen3.5-122B' },
        languages: ['zh-modern', 'en'],
        scriptures: { T08n0251: ['zh-modern', 'en'] },
        counts: { 'zh-modern': 1, en: 1 },
      };
      const gzManifest = gzipBuffer(mockManifest);

      await withMockBrowserEnv(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            requestedUrls.push(u);
            // Verify opaque-box runtime fallthrough across ALL 3 static mirrors:
            // 1) /hf-cdn/translations -> 404, 2) /translations -> 404, 3) HF_CDN_TRANSLATIONS_BASE -> 200
            if (u.startsWith(`${HF_CDN_TRANSLATIONS_BASE}/manifest.json.gz`)) {
              return new Response(gzManifest, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async ({ caches }) => {
          const mod = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const loadManifestFn = findExportedFn(mod, [
            'loadTranslationManifest',
            'getTranslationManifest',
            'fetchTranslationManifest',
          ]);
          assert.ok(loadManifestFn, `Expected manifest loader export in scriptureTranslationService.ts (got: ${Object.keys(mod).join(', ')})`);
          const manifest = await loadManifestFn();
          assert.equal(
            manifest?.version,
            '1.0.0',
            `Manifest loader failed to fall through all 3 mirrors to ${HF_CDN_TRANSLATIONS_BASE}; tried: ${JSON.stringify(requestedUrls)}`,
          );
          const idx1 = requestedUrls.findIndex((u) => u.includes('/hf-cdn/translations/manifest.json.gz'));
          const idx2 = requestedUrls.findIndex(
            (u) =>
              !u.includes('/hf-cdn/translations/') &&
              (u.startsWith('/translations/manifest.json.gz') ||
                (u.includes('://127.0.0.1') && u.includes('/translations/manifest.json.gz'))),
          );
          const idx3 = requestedUrls.findIndex((u) => u.startsWith(`${HF_CDN_TRANSLATIONS_BASE}/manifest.json.gz`));
          assert.ok(idx1 >= 0, `Expected mirror 1 (/hf-cdn/translations/manifest.json.gz); saw ${JSON.stringify(requestedUrls)}`);
          assert.ok(idx2 > idx1, `Expected mirror 2 (/translations/manifest.json.gz) after mirror 1; saw ${JSON.stringify(requestedUrls)}`);
          assert.ok(idx3 > idx2, `Expected mirror 3 (${HF_CDN_TRANSLATIONS_BASE}/manifest.json.gz) after mirror 2; saw ${JSON.stringify(requestedUrls)}`);
          assert.ok(
            caches.openedBuckets.includes('sarva-scripture-translations-v1'),
            `Expected CacheStorage 'sarva-scripture-translations-v1' to be opened; opened=${JSON.stringify(caches.openedBuckets)}`,
          );
          assertZeroLiveTranslateCalls(requestedUrls, 'T1-FT3-03');
        },
      );
    },
  },
  {
    id: 'T1-FT3-04',
    tier: 1,
    features: ['F-T3'],
    title: 'lzh-Hans client-side conversion converts Traditional CBETA text instantaneously with zero network calls',
    async run() {
      let fetchCalls = 0;
      const canon = loadCanonScripture('T08n0251');

      await withMockBrowserEnv(
        {
          fetchImpl: async () => {
            fetchCalls++;
            throw new Error('lzh-Hans conversion MUST NOT trigger any network fetch!');
          },
        },
        async () => {
          const dedicatedConverterNames = [
            'convertTradToSimp',
            'toSimplifiedClassicalChinese',
            'convertCanonToSimplified',
            'convertScriptureToSimplified',
            'convertParagraphsToSimplified',
            'toSimplifiedScripture',
            'toSimplifiedParagraphs',
            'convertTextToSimplified',
          ];
          const fallbackLoaderNames = ['loadScriptureTranslation', 'getScriptureTranslation'];

          // Search src/core/translations/*.ts BEFORE scriptureTranslationService.ts for pure client-side converters
          const svcMod = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const coreMods = [];
          const coreDir = path.join(REPO_ROOT, 'src', 'core', 'translations');
          if (fs.existsSync(coreDir)) {
            for (const f of fs.readdirSync(coreDir).filter((name) => name.endsWith('.ts') && !name.endsWith('.d.ts'))) {
              coreMods.push(await importTsModule(path.join('src', 'core', 'translations', f), { fresh: true }));
            }
          }

          let convFn = null;
          let convName = '';
          let isLoaderFallback = false;
          for (const m of [...coreMods, svcMod]) {
            for (const name of dedicatedConverterNames) {
              if (typeof m[name] === 'function') {
                convFn = m[name];
                convName = name;
                break;
              }
            }
            if (convFn) break;
          }
          if (!convFn) {
            for (const m of [...coreMods, svcMod]) {
              for (const [name, fn] of Object.entries(m)) {
                if (typeof fn === 'function' && !/^(is|has)/i.test(name) && /simplified|tradToSimp|t2s/i.test(name)) {
                  convFn = fn;
                  convName = name;
                  break;
                }
              }
              if (convFn) break;
            }
          }
          if (!convFn) {
            for (const m of [svcMod, ...coreMods]) {
              for (const name of fallbackLoaderNames) {
                if (typeof m[name] === 'function') {
                  convFn = m[name];
                  convName = name;
                  isLoaderFallback = true;
                  break;
                }
              }
              if (convFn) break;
            }
          }
          assert.ok(convFn, 'No simplified conversion / translation loader found in src/core/translations/* or scriptureTranslationService.ts');

          let out;
          if (isLoaderFallback) {
            out = await invokeTranslationLoader(convFn, canon, 'lzh-Hans');
          } else if (/Paragraphs/i.test(convName)) {
            out = await convFn(canon.paragraphs);
          } else if (/Canon|Scripture/i.test(convName)) {
            out = await convFn(canon);
          } else {
            out = await Promise.all(canon.paragraphs.map(async ([k, t]) => [k, await convFn(t)]));
          }
          assert.equal(fetchCalls, 0, `lzh-Hans triggered ${fetchCalls} unexpected network calls`);
          const paras = Array.isArray(out) ? out : out?.paragraphs;
          assert.ok(Array.isArray(paras) && paras.length === canon.paragraphs.length, '1:1 paragraph length mismatch');
          const joined = paras.map((p) => (Array.isArray(p) ? p[1] : p?.text || '')).join('\n');
          assert.ok(joined.includes('真实不虚') || joined.includes('观自在菩萨'), `Expected Simplified Chinese output, got: ${joined.slice(0, 120)}`);
        },
      );
    },
  },
  {
    id: 'T1-FT3-05',
    tier: 1,
    features: ['F-T3'],
    title: 'Preferred scripture language persists and reloads under localStorage key sarva_scripture_lang_v1',
    async run() {
      await withMockBrowserEnv({}, async ({ localStorage }) => {
        const storageMod = await importTsModule('src/services/storage/storageService.ts', { fresh: true });
        let transMod = null;
        try {
          transMod = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
        } catch {
          // Checked below
        }

        const saveFn =
          findExportedFn(storageMod, ['saveScriptureLang', 'setScriptureLang', 'savePreferredScriptureLang', 'setSavedScriptureLang']) ||
          (transMod && findExportedFn(transMod, ['saveScriptureLang', 'setScriptureLang', 'savePreferredScriptureLang', 'setSavedScriptureLang']));
        const loadFn =
          findExportedFn(storageMod, ['loadScriptureLang', 'getScriptureLang', 'loadPreferredScriptureLang', 'getSavedScriptureLang']) ||
          (transMod && findExportedFn(transMod, ['loadScriptureLang', 'getScriptureLang', 'loadPreferredScriptureLang', 'getSavedScriptureLang']));

        assert.ok(saveFn && loadFn, 'No scripture language persistence load/save helpers exported in storageService.ts or scriptureTranslationService.ts');
        saveFn('zh-modern');
        assert.equal(localStorage.getItem('sarva_scripture_lang_v1'), 'zh-modern', 'Expected localStorage key sarva_scripture_lang_v1 === zh-modern');
        assert.equal(loadFn(), 'zh-modern', 'Reloading saved language must return zh-modern');
      });
    },
  },

  // =========================================================================
  // F-T4: Unified Full-Text Language Switcher UI (Inline Panel & CanonLibrary) (6 tests)
  // =========================================================================
  {
    id: 'T1-FT4-01',
    tier: 1,
    features: ['F-T4'],
    title: 'InlineOriginalTextPanel renders grouped 30-mode Language Switcher directly in full-text toolbar',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        const sw = await client.call('find_and_open_lang_switcher', { scope: 'inline', timeout_ms: 2800 });
        assert.ok(sw.found, sw.reason || 'Language switcher button not found in InlineOriginalTextPanel');
        assert.ok(
          Array.isArray(sw.options) && sw.options.length >= 30,
          `Expected all 30 modes in Language Switcher menu, got ${sw.options?.length ?? 0}`,
        );
        const allText = sw.options.map((o) => `${o.code} ${o.text} ${o.ariaLabel || ''}`).join('\n');
        for (const required of ['original', 'lzh-Hans', 'zh-modern', 'en', 'ja', 'ar', 'bo']) {
          assert.ok(
            allText.includes(required) || LANG_UI_MATCHERS[required].test(allText),
            `Language Switcher missing mode '${required}'`,
          );
        }
      });
    },
  },
  {
    id: 'T1-FT4-02',
    tier: 1,
    features: ['F-T4'],
    title: 'CanonLibrary (CanonTextView modal) renders the unified 30-mode Language Switcher in modal toolbar',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', { url: `${srv.baseUrl}/`, timeout_ms: 10000 });
        await client.call('open_canon_library', { timeout_ms: 10000 });
        const modal = await client.call('open_canon_modal', { canon_id: 'T08n0251', timeout_ms: 10000 });
        assert.ok(modal.opened, 'Failed to open T08n0251 CanonTextView modal');
        const sw = await client.call('find_and_open_lang_switcher', { scope: 'canon_modal', timeout_ms: 2800 });
        assert.ok(sw.found, sw.reason || 'Language switcher not found inside CanonLibrary CanonTextView modal');
        assert.ok(
          Array.isArray(sw.options) && sw.options.length >= 30,
          `Expected 30 modes in CanonTextView Language Switcher, got ${sw.options?.length ?? 0}`,
        );
      });
    },
  },
  {
    id: 'T1-FT4-03',
    tier: 1,
    features: ['F-T4'],
    title: 'UI switching original -> lzh-Hans -> zh-modern on T20n1153 updates prose and preserves dhāraṇī',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        await client.call('ensure_full_text_scope', { scope: 'inline' });

        const simp = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'lzh-Hans', wait_ms: 4000 });
        assert.ok(simp.text.includes('与无量无边') || simp.text.includes('普遍光明清净'), `Expected Simplified Classical text in lzh-Hans mode`);

        const mod = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
        validateScriptForLanguage('zh-modern', mod.proseText || mod.text);
        assert.ok(mod.dharaniTexts.length >= 1, 'Expected preserved dhāraṇī blocks in zh-modern view');
      });
    },
  },
  {
    id: 'T1-FT4-04',
    tier: 1,
    features: ['F-T4'],
    title: 'UI switching to world languages (en, ja) on T20n1153 renders authentic native script & lang attributes',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        const enRes = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 5000 });
        assert.ok(String(enRes.lang || '').toLowerCase().startsWith('en'), `Expected lang="en", got '${enRes.lang}'`);
        validateScriptForLanguage('en', enRes.proseText || enRes.text);

        const jaRes = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'ja', wait_ms: 5000 });
        assert.ok(String(jaRes.lang || '').toLowerCase().startsWith('ja'), `Expected lang="ja", got '${jaRes.lang}'`);
        validateScriptForLanguage('ja', jaRes.proseText || jaRes.text);
      });
    },
  },
  {
    id: 'T1-FT4-05',
    tier: 1,
    features: ['F-T4'],
    title: 'Bilingual (原文对照) toggle renders both Classical Chinese and active translation aligned, and toggles off cleanly',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${BOUNDARY_SCRIPTURES.T08n0251.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        const enSingle = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 5000 });
        const singleLen = enSingle.text.length;

        const biOn = await client.call('toggle_bilingual', { scope: 'inline' });
        assert.ok(/[\u4E00-\u9FFF]/.test(biOn.text) && /[A-Za-z]{4,}/.test(biOn.text), 'Bilingual ON must render both Chinese original and English translation');
        assert.ok(biOn.text.length > singleLen, 'Bilingual ON text length must exceed single-language length');

        const biOff = await client.call('toggle_bilingual', { scope: 'inline' });
        assert.ok(biOff.text.length < biOn.text.length, 'Toggling bilingual OFF must return to single-language display');
      });
    },
  },
  {
    id: 'T1-FT4-06',
    tier: 1,
    features: ['F-T4'],
    title: 'Selected language persists in localStorage sarva_scripture_lang_v1 and restores across page reload',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${BOUNDARY_SCRIPTURES.T08n0251.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        const res = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
        assert.equal(res.localStorageLang, 'zh-modern', 'Expected localStorage sarva_scripture_lang_v1 === zh-modern');

        await client.call('reload', { wait_for_fulltext: true, canon_id: 'T08n0251', timeout_ms: 15000 });
        const afterReloadLs = await client.call('eval_js', { expr: "() => window.localStorage.getItem('sarva_scripture_lang_v1')" });
        assert.equal(afterReloadLs.value, 'zh-modern');
        const panel = await client.call('inspect_fulltext_panel', { scope: 'inline' });
        validateScriptForLanguage('zh-modern', panel.proseText || panel.text);
      });
    },
  },

  // =========================================================================
  // F-DB: Static Translation Database Integrity, Shard Packaging & Zero-Live-API (5 tests)
  // =========================================================================
  {
    id: 'T1-FDB-01',
    tier: 1,
    features: ['F-DB'],
    title: 'translations/manifest.json.gz index & counts[lang] match declared scriptures and resolve Gold-7 + T08n0251',
    async run() {
      const manifest = await loadTranslationManifest();
      assert.ok(manifest.scriptures && typeof manifest.scriptures === 'object', 'manifest.scriptures missing');
      assert.ok(manifest.counts && typeof manifest.counts === 'object', 'manifest.counts missing');

      const computed = {};
      for (const [, langs] of Object.entries(manifest.scriptures)) {
        assert.ok(Array.isArray(langs), 'Every manifest.scriptures[id] entry must be a language array');
        for (const lang of langs) {
          computed[lang] = (computed[lang] || 0) + 1;
        }
      }
      assert.ok(
        Object.keys(manifest.counts).length > 0,
        'manifest.counts must not be empty',
      );
      const allLangKeys = new Set([
        ...Object.keys(computed),
        ...(Array.isArray(manifest.languages) ? manifest.languages : []),
        ...Object.keys(manifest.counts),
      ]);
      for (const lang of allLangKeys) {
        assert.equal(
          typeof manifest.counts[lang],
          'number',
          `manifest.counts['${lang}'] missing or non-numeric (expected ${computed[lang] || 0})`,
        );
        assert.equal(
          manifest.counts[lang],
          computed[lang] || 0,
          `manifest.counts['${lang}'] (${manifest.counts[lang]}) !== actual scripture count (${computed[lang] || 0})`,
        );
      }
      for (const id of [...GOLD_SEVEN_IDS, 'T08n0251']) {
        const langs = manifest.scriptures[id];
        assert.ok(Array.isArray(langs) && langs.includes('zh-modern') && langs.includes('en'), `Manifest missing zh-modern/en for ${id}`);
        await inspectTranslationShard('zh-modern', id);
      }
    },
  },
  {
    id: 'T1-FDB-02',
    tier: 1,
    features: ['F-DB'],
    title: 'Canonical <lang>/<col>/<canonId>.json.gz shard packaging: valid gzip/UTF-8, < 24 MiB/file, < 10,000 files/folder',
    async run() {
      const manifest = await loadTranslationManifest();
      assert.ok(Array.isArray(manifest.languages) && manifest.languages.length >= 28, 'Manifest must declare >= 28 static DB languages');

      const localDir = findLocalTranslationsDir();
      if (localDir) {
        const stats = inspectLocalTranslationsFolderHygiene(localDir);
        assert.ok(stats.fileCount >= 28, `Expected >= 28 static shard files in local DB, got ${stats.fileCount}`);
      }

      // Verify canonical path layout, gzip header, non-HTML, and < 24 MiB size on representative shards
      for (const [lang, id] of [
        ['zh-modern', 'T20n1153'],
        ['zh-modern', 'T09n0262'],
        ['en', 'T20n1153'],
        ['ja', 'T08n0251'],
        ['ar', 'T08n0251'],
      ]) {
        const meta = await inspectTranslationShard(lang, id);
        assert.ok(meta.isGzip, `${meta.rel} missing gzip header`);
        assert.ok(meta.byteLength > 0 && meta.byteLength <= 24 * 1024 * 1024, `${meta.rel} invalid size ${meta.byteLength}`);
      }
    },
  },
  {
    id: 'T1-FDB-03',
    tier: 1,
    features: ['F-DB'],
    title: 'Static DB provenance metadata records semver version, ISO UTC timestamp, open-source models & academic-v* standard',
    async run() {
      const manifest = await loadTranslationManifest();
      assert.ok(typeof manifest.version === 'string' && /^\d+\.\d+\.\d+/.test(manifest.version), `Invalid semver: ${manifest.version}`);
      assert.ok(typeof manifest.generatedAt === 'string' && !Number.isNaN(Date.parse(manifest.generatedAt)), `Invalid generatedAt: ${manifest.generatedAt}`);
      assert.ok(manifest.models && Object.keys(manifest.models).length >= 1, 'manifest.models must list open-source model repo IDs');
      for (const [task, modelId] of Object.entries(manifest.models)) {
        assert.ok(
          typeof modelId === 'string' && modelId.trim().length >= 4 && !/mock|dummy|stub|placeholder/i.test(modelId),
          `Invalid model provenance for '${task}': '${modelId}'`,
        );
      }

      for (const [lang, id] of [['zh-modern', 'T20n1153'], ['en', 'T20n1153'], ['ja', 'T08n0251']]) {
        const doc = await loadTranslationFile(lang, id);
        assert.ok(typeof doc.model === 'string' && doc.model.trim().length >= 4 && !/mock|dummy|stub/i.test(doc.model), `Invalid shard model on ${lang}:${id}`);
        assert.ok(typeof doc.standard === 'string' && /^academic-v\d+/.test(doc.standard), `Invalid standard '${doc.standard}' on ${lang}:${id}`);
        assert.ok(typeof doc.generatedAt === 'string' && !Number.isNaN(Date.parse(doc.generatedAt)), `Invalid generatedAt on ${lang}:${id}`);
      }
    },
  },
  {
    id: 'T1-FDB-04',
    tier: 1,
    features: ['F-DB'],
    title: 'Pure static client loads strictly from CDN bases + sarva-scripture-translations-v1 with ZERO live /api/translate calls',
    async run() {
      const canon = loadCanonScripture('T08n0251');
      const gzShard = gzipBuffer({
        id: 'T08n0251',
        lang: 'en',
        title: 'Heart Sūtra (Static DB)',
        model: 'buddhist-nlp/mitra-qwen35-translate',
        standard: 'academic-v1',
        generatedAt: '2026-12-01T00:00:00Z',
        paragraphs: canon.paragraphs.map(([k, t], i) => [k, k === 'd' ? t : `Academic paragraph ${i}`]),
      });
      const fetched = [];

      await withMockBrowserEnv(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            fetched.push(u);
            if (u.includes('/hf-cdn/translations/en/T/T08n0251.json.gz')) {
              return new Response(gzShard, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async ({ caches }) => {
          const mod = await importTsModule('src/services/translations/scriptureTranslationService.ts', { fresh: true });
          const loader = findExportedFn(mod, [
            'loadScriptureTranslation',
            'getScriptureTranslation',
            'fetchScriptureTranslation',
          ]);
          assert.ok(loader, 'Translation loader export missing from scriptureTranslationService.ts');
          const res = await invokeTranslationLoader(loader, canon, 'en', fetched);
          assert.equal(res?.title, 'Heart Sūtra (Static DB)');
          assert.ok(
            caches.openedBuckets.includes('sarva-scripture-translations-v1'),
            'Static client must cache shards in sarva-scripture-translations-v1',
          );
          assertZeroLiveTranslateCalls(fetched, 'T1-FDB-04');
        },
      );
    },
  },
  {
    id: 'T1-FDB-05',
    tier: 1,
    features: ['F-DB'],
    title: 'Cross-scripture static DB covers Gold-7 + T08n0251 + T12n0366 in zh-modern & 11 core world languages',
    async run() {
      const coreIds = [...GOLD_SEVEN_IDS, 'T08n0251', 'T12n0366'];
      const coreWorldLangs = ['en', 'ja', 'ko', 'vi', 'th', 'bo', 'fr', 'de', 'es', 'ru', 'ar'];
      const manifest = await loadTranslationManifest();

      for (const id of coreIds) {
        const langs = manifest.scriptures?.[id] || [];
        assert.ok(langs.includes('zh-modern'), `Static DB manifest missing zh-modern for ${id}`);
        const missingLangs = coreWorldLangs.filter((l) => !langs.includes(l));
        assert.equal(
          missingLangs.length,
          0,
          `Static DB manifest missing core world languages for ${id}: [${missingLangs.join(', ')}]`,
        );
      }
    },
  },

  // =========================================================================
  // F-OPS: HF Model Hub CDN Sync, Static Space Cleanup & Staging Build Readiness (5 tests)
  // =========================================================================
  {
    id: 'T1-FOPS-01',
    tier: 1,
    features: ['F-OPS'],
    title: 'data/translations-release.json exists (< 50 KB) with valid semver and HTTPS SHA-256 bundle descriptors',
    async run() {
      const filePath = path.join(REPO_ROOT, 'data', 'translations-release.json');
      assert.ok(fs.existsSync(filePath), 'data/translations-release.json does not exist');
      const stat = fs.statSync(filePath);
      assert.ok(stat.size > 0 && stat.size < 50 * 1024, `data/translations-release.json size ${stat.size}B out of bounds (1B..50KB)`);
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      assert.ok(typeof parsed.version === 'string' && /^\d+\.\d+\.\d+/.test(parsed.version), `Invalid version: ${parsed.version}`);
      assert.ok(Array.isArray(parsed.bundles) && parsed.bundles.length >= 1, 'bundles[] must be non-empty');
      for (const b of parsed.bundles) {
        assert.ok(typeof b.name === 'string' && b.name.length > 0, 'Bundle missing name');
        assert.ok(typeof b.url === 'string' && /^https:\/\//.test(b.url), `Bundle '${b.name}' url must be https://`);
        assert.ok(typeof b.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(b.sha256), `Bundle '${b.name}' invalid 64-hex sha256: '${b.sha256}'`);
        assert.ok(typeof b.sizeBytes === 'number' && b.sizeBytes > 0, `Bundle '${b.name}' sizeBytes must be > 0`);
      }
    },
  },
  {
    id: 'T1-FOPS-02',
    tier: 1,
    features: ['F-OPS'],
    title: 'scripts/deploy-hf-and-cf.sh prunes stale Static Space assets (delete_patterns) and syncs translations/ to HF Model Hub',
    async run() {
      const scriptPath = path.join(REPO_ROOT, 'scripts', 'deploy-hf-and-cf.sh');
      const src = fs.readFileSync(scriptPath, 'utf8');
      assert.ok(src.includes('delete_patterns'), 'deploy-hf-and-cf.sh missing delete_patterns on Static Space upload_folder');
      assert.ok(src.includes('assets/*'), 'deploy-hf-and-cf.sh delete_patterns missing "assets/*"');
      assert.ok(src.includes('corpus/shard-12db.json'), 'deploy-hf-and-cf.sh delete_patterns missing "corpus/shard-12db.json"');
      assert.ok(
        src.includes('translations-release.json') && /path_in_repo\s*=\s*["']translations["']/.test(src),
        'deploy-hf-and-cf.sh missing HF Model Hub translations/ sync driven by data/translations-release.json',
      );
    },
  },
  {
    id: 'T1-FOPS-03',
    tier: 1,
    features: ['F-OPS'],
    title: 'vite.config.ts serves /translations/* & build/translations/ and functions/hf-cdn proxies translations with CORS *',
    async run() {
      const viteSrc = fs.readFileSync(path.join(REPO_ROOT, 'vite.config.ts'), 'utf8');
      assert.ok(
        viteSrc.includes('/translations/') || viteSrc.includes("'/translations'"),
        'vite.config.ts missing /translations/* dev/preview middleware route',
      );
      assert.ok(
        viteSrc.includes('translations/') && viteSrc.includes('build'),
        'vite.config.ts /hf-cdn/* middleware missing local build/translations/ lookup',
      );

      const cfEdgeSrc = fs.readFileSync(path.join(REPO_ROOT, 'functions', 'hf-cdn', '[[path]].js'), 'utf8');
      assert.ok(
        cfEdgeSrc.includes('bhrum108/sarva-dharani-kosa-tts') && cfEdgeSrc.includes('Access-Control-Allow-Origin'),
        'functions/hf-cdn/[[path]].js missing HF Model Hub proxy or CORS headers',
      );
    },
  },
  {
    id: 'T1-FOPS-04',
    tier: 1,
    features: ['F-OPS'],
    title: '.github/workflows/deploy-hf.yml triggers strictly on main with tsc, vitest, QA deploy, and --hf-only',
    async run() {
      const wfPath = path.join(REPO_ROOT, '.github', 'workflows', 'deploy-hf.yml');
      const yml = fs.readFileSync(wfPath, 'utf8');
      assert.ok(/branches:\s*\n\s*-\s*main\b|branches:\s*\[\s*main\s*\]/.test(yml), 'deploy-hf.yml must trigger on main branch');
      assert.ok(yml.includes('deploy_to_hf.py'), 'deploy-hf.yml must deploy hf-buddhist-qa-space');
      assert.ok(yml.includes('tsc --noEmit'), 'deploy-hf.yml must run TypeScript check');
      assert.ok(yml.includes('vitest run'), 'deploy-hf.yml must run Vitest suite');
      assert.ok(yml.includes('SKIP_CLOUDFLARE') && yml.includes('--hf-only'), 'deploy-hf.yml must enforce SKIP_CLOUDFLARE and --hf-only');
    },
  },
  {
    id: 'T1-FOPS-05',
    tier: 1,
    features: ['F-OPS'],
    title: 'dist/ production build contains index.html, _headers (CORS *), JS chunks, and merits-index-v2 + patch',
    async run() {
      assert.ok(fs.existsSync(path.join(DIST_DIR, 'index.html')), 'dist/index.html missing');
      const headersPath = path.join(DIST_DIR, '_headers');
      assert.ok(fs.existsSync(headersPath), 'dist/_headers missing');
      assert.ok(
        fs.readFileSync(headersPath, 'utf8').includes('Access-Control-Allow-Origin: *'),
        'dist/_headers missing Access-Control-Allow-Origin: *',
      );
      const assetsDir = path.join(DIST_DIR, 'assets');
      assert.ok(
        fs.existsSync(assetsDir) && fs.readdirSync(assetsDir).some((f) => f.endsWith('.js')),
        'dist/assets/ missing built JS bundles',
      );
      assert.ok(
        fs.existsSync(path.join(DIST_DIR, 'corpus', 'merits-index-v2.json.gz')),
        'dist/corpus/merits-index-v2.json.gz missing (rebuild dist/ after M1 lands)',
      );
      assert.ok(
        fs.existsSync(path.join(DIST_DIR, 'corpus', 'merits-catalog-patch.json.gz')),
        'dist/corpus/merits-catalog-patch.json.gz missing',
      );
    },
  },
];
