/**
 * Tier 3 — Cross-Feature Pairwise Combinations (14 tests; target >= 12).
 *
 * Tests pairwise interactions between Merit Extraction (F-M1..F-M3),
 * Vernacular/Multilingual Static Translation Database (F-T1..F-T4, F-DB),
 * and CDN/Deploy Config (F-OPS) with ZERO live runtime /api/translate calls.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  BOUNDARY_SCRIPTURES,
  GOLD_SEVEN_IDS,
  GOLD_SEVEN_SCRIPTURES,
  NEGATIVE_GENRE_SCRIPTURES,
  UNAVAILABLE_NOTICE_RE,
} from './helpers/gold_benchmark.mjs';
import {
  REPO_ROOT,
  assertZeroLiveTranslateCalls,
  loadCanonScripture,
  loadMeritsV2Index,
  loadTranslationFile,
  lookupMeritEntry,
  toSimplified,
  validateScriptForLanguage,
} from './helpers/harness.mjs';

export const TIER3_TESTS = [
  {
    id: 'T3-PAIR-01',
    tier: 3,
    features: ['F-M2', 'F-T4'],
    title: 'Merit quote jump-to-paragraph works cleanly while scripture full-text is switched to zh-modern',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.deepLink}`,
          title_contains: '大随求',
          timeout_ms: 10000,
        });
        await client.call('click_tab', { tab: 'original' });
        await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
        await client.call('click_tab', { tab: 'merits' });
        const merits = await client.call('inspect_merits_panel', { wait_ms: 4000 });
        assert.ok(merits.items.length >= 3, 'Expected verified merit quotes on T20n1153');

        const jump = await client.call('click_merit_quote', { index: 0 });
        assert.ok(jump.activePara !== null || jump.markCount >= 1, 'Expected jump to focus/highlight target paragraph');
        const diag = await client.call('get_diagnostics');
        assert.equal(diag.pageErrors.length, 0, `Page errors on merit-jump in zh-modern: ${diag.pageErrors.join('; ')}`);
      });
    },
  },
  {
    id: 'T3-PAIR-02',
    tier: 3,
    features: ['F-M2', 'F-T4'],
    title: 'Bilingual (原文对照) mode preserves verified merit highlights aligned with English translation',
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
        await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 5000 });
        const bi = await client.call('toggle_bilingual', { scope: 'inline' });
        assert.ok(/[\u4E00-\u9FFF]/.test(bi.text) && /[A-Za-z]{4,}/.test(bi.text), 'Expected both original Chinese and English panes');
        assert.ok(bi.markCount >= 1, `Expected verified merit <mark> highlights to remain visible in bilingual mode (got ${bi.markCount})`);
      });
    },
  },
  {
    id: 'T3-PAIR-03',
    tier: 3,
    features: ['F-T4'],
    title: 'In-text search filters translated paragraphs cleanly in zh-modern and en and restores on clear',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1060.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        await client.call('ensure_full_text_scope', { scope: 'inline' });
        const modAll = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
        const zhFiltered = await client.call('inline_search', { query: '观世音' });
        assert.ok(
          zhFiltered.visibleParaCount >= 1 && zhFiltered.visibleParaCount < modAll.paraCount,
          `Expected zh-modern search to narrow paragraphs (all=${modAll.paraCount}, filtered=${zhFiltered.visibleParaCount})`,
        );

        await client.call('inline_search', { query: '' });
        const enAll = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 5000 });
        const enFiltered = await client.call('inline_search', { query: 'Bodhisattva' });
        assert.ok(
          enFiltered.visibleParaCount >= 1 && enFiltered.visibleParaCount < enAll.paraCount,
          `Expected en search to narrow paragraphs (all=${enAll.paraCount}, filtered=${enFiltered.visibleParaCount})`,
        );

        const restored = await client.call('inline_search', { query: '' });
        assert.equal(restored.visibleParaCount, enAll.paraCount, 'Clearing search must restore full paragraph list');
      });
    },
  },
  {
    id: 'T3-PAIR-04',
    tier: 3,
    features: ['F-T4', 'F-T3'],
    title: 'Selecting ja in DharaniReader syncs via localStorage sarva_scripture_lang_v1 to CanonLibrary modal',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        const jaRes = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'ja', wait_ms: 5000 });
        assert.equal(jaRes.localStorageLang, 'ja');

        await client.call('open_canon_library', { timeout_ms: 10000 });
        await client.call('open_canon_modal', { canon_id: 'T20n1153', timeout_ms: 10000 });
        const modalPanel = await client.call('inspect_fulltext_panel', { scope: 'canon_modal' });
        assert.ok(
          String(modalPanel.lang || '').toLowerCase().startsWith('ja'),
          `CanonTextView modal did not inherit 'ja' from localStorage (got lang='${modalPanel.lang}')`,
        );
        validateScriptForLanguage('ja', modalPanel.proseText || modalPanel.text);
      });
    },
  },
  {
    id: 'T3-PAIR-05',
    tier: 3,
    features: ['F-T4'],
    title: 'Copy button in zh-modern & bilingual mode copies valid translated prose + preserved dhāraṇī without artifacts',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T19n0967.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
        const copied = await client.call('click_copy_button', { scope: 'inline' });
        assert.ok(typeof copied.copiedText === 'string' && copied.copiedText.length >= 100, 'Copied zh-modern text too short or null');
        assert.ok(!copied.copiedText.includes('undefined') && !copied.copiedText.includes('[object Object]'), 'Copied text contains serialization artifacts');
        validateScriptForLanguage('zh-modern', copied.copiedText);
      });
    },
  },
  {
    id: 'T3-PAIR-06',
    tier: 3,
    features: ['F-T1', 'F-T2', 'F-T3', 'F-DB'],
    title: 'Pure static DB session: pre-baked T20n1153 loads & caches cleanly, then un-prebaked sutra shows honest unavailable state with ZERO /api/translate calls',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext(
        {
          routes: [
            // Force static DB 404 on long-tail T26n1536 so unavailable handling is verified deterministically
            { url_pattern: '**/translations/**/T26n1536.json.gz', status: 404, body: 'Not Found', content_type: 'text/plain' },
          ],
        },
        async (client) => {
          // Step 1: Pre-baked T20n1153 in zh-modern -> served from static DB & cached in sarva-scripture-translations-v1
          await client.call('goto', {
            url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.cbetaDeepLink}`,
            wait_for_fulltext: true,
            timeout_ms: 10000,
          });
          const mod = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
          validateScriptForLanguage('zh-modern', mod.proseText || mod.text);
          const cacheKeys = await client.call('eval_js', { expr: 'async () => await window.caches.keys()' });
          assert.ok(
            (cacheKeys.value || []).includes('sarva-scripture-translations-v1'),
            `Expected sarva-scripture-translations-v1 CacheStorage populated; keys=${JSON.stringify(cacheKeys.value)}`,
          );

          // Step 2: Un-prebaked CBETA sutra T26n1536 -> honest unavailable state, original readable, ZERO /api/translate requests
          await client.call('goto', {
            url: `${srv.baseUrl}/?dharani=canon-scripture-T26n1536`,
            wait_for_fulltext: true,
            timeout_ms: 15000,
          });
          const unavail = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 4000 });
          assert.ok(unavail.paraCount >= 10 && unavail.text.length >= 50, 'Original text must remain readable on un-prebaked sutra');
          assert.ok(
            UNAVAILABLE_NOTICE_RE.test(unavail.rootText || ''),
            `Expected genuine honest unavailable notice on un-prebaked T26n1536; got snippet: '${String(unavail.rootText || '').slice(0, 240)}'`,
          );

          const diag = await client.call('get_diagnostics');
          assertZeroLiveTranslateCalls(diag.requests, 'T3-PAIR-06');
          assert.equal(diag.pageErrors.length, 0, `Uncaught page errors in T3-PAIR-06: ${diag.pageErrors.join('; ')}`);
        },
      );
    },
  },
  {
    id: 'T3-PAIR-07',
    tier: 3,
    features: ['F-M3', 'F-M2'],
    title: 'Live browser CacheStorage v1->v2 migration evicts poisoned v1 merits bucket and renders clean v2 T20n1153 quotes',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      const poisonedPayload = JSON.stringify({
        version: '1.0',
        generatedAt: '2026-01-01T00:00:00Z',
        entries: {
          'mahapratisara-mahavidyarajni-complete': {
            hasMerits: true,
            shortSummaryZh: 'POISONED_V1_CACHE_ENTRY',
            tags: ['满愿成就'],
            bulletPointsZh: [],
            practiceConditionZh: '',
            provenance: 'llm-grounded',
            evidenceQuotes: [{ paraIndex: 375, quote: 'POISONED_SANSKRIT_QUOTE', verified: false, sourceRef: 'T20n1153' }],
          },
        },
      });

      await pw.withContext(
        {
          preseed_origin: srv.baseUrl,
          preseed_caches: [
            {
              bucket: 'sarva-dharani-merits-v1',
              key: '/_merits_cache_v1/merits-index-v1.json.gz',
              body: poisonedPayload,
              contentType: 'application/json',
            },
          ],
        },
        async (client) => {
          await client.call('goto', {
            url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.deepLink}`,
            title_contains: '大随求',
            timeout_ms: 10000,
          });
          const merits = await client.call('inspect_merits_panel', { wait_ms: 5000 });
          const cacheKeys = await client.call('eval_js', { expr: 'async () => await window.caches.keys()' });
          const keys = cacheKeys.value || [];
          assert.ok(keys.includes('sarva-dharani-merits-v2'), `Expected sarva-dharani-merits-v2 bucket; got ${JSON.stringify(keys)}`);
          assert.ok(!keys.includes('sarva-dharani-merits-v1'), `Poisoned sarva-dharani-merits-v1 was NOT evicted; got ${JSON.stringify(keys)}`);
          assert.ok(!merits.summaryText.includes('POISONED_V1_CACHE_ENTRY'), 'UI rendered stale poisoned v1 cache!');
          const combined = merits.items.map((i) => i.rawText).join('\n');
          assert.ok(!combined.includes('與八十四俱胝那庾多菩薩眾俱'), '序品 roll-call leaked after v1->v2 migration');
        },
      );
    },
  },
  {
    id: 'T3-PAIR-08',
    tier: 3,
    features: ['F-T3', 'F-T4'],
    title: 'Repeat-visit CacheStorage offline replay serves cached fr translation after blocking all translation routes',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T19n0967.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        const frFirst = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'fr', wait_ms: 5000 });
        validateScriptForLanguage('fr', frFirst.proseText || frFirst.text);

        // Now block ALL static translation CDN routes and reload to prove pure CacheStorage offline replay
        await client.call('add_route', { url_pattern: '**/translations/**', abort: true });
        await client.call('reload', { wait_for_fulltext: true, canon_id: 'T19n0967', timeout_ms: 15000 });
        const frOffline = await client.call('inspect_fulltext_panel', { scope: 'inline' });
        validateScriptForLanguage('fr', frOffline.proseText || frOffline.text);
        const diag = await client.call('get_diagnostics');
        assertZeroLiveTranslateCalls(diag.requests, 'T3-PAIR-08');
      });
    },
  },
  {
    id: 'T3-PAIR-09',
    tier: 3,
    features: ['F-M1', 'F-M3', 'F-M2'],
    title: 'CanonLibrary merit filter excludes all 4 negative-genre sutras and T19n0967 modal excludes Ming 御製序',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', { url: `${srv.baseUrl}/`, timeout_ms: 10000 });
        await client.call('open_canon_library', { timeout_ms: 10000 });

        // Filter to '仅看有功德记载' and search ALL 4 negative-genre IDs (catches leaks under any merit tag)
        for (const neg of NEGATIVE_GENRE_SCRIPTURES) {
          const res = await client.call('canon_filter_and_search', {
            merit_tag: '仅看有功德记载',
            query: neg.id,
          });
          assert.equal(
            res.rowCount,
            0,
            `Negative-genre ${neg.id} (${neg.genre}) falsely appeared under merit filter 仅看有功德记载`,
          );
        }

        // Reset filter to '全部' and open T19n0967 modal
        await client.call('canon_filter_and_search', { merit_tag: '全部', query: '' });
        const modal = await client.call('open_canon_modal', { canon_id: 'T19n0967', timeout_ms: 10000 });
        assert.ok(modal.opened, 'Failed to open T19n0967 CanonTextView modal');
        const meritText = `${modal.meritCardText}\n${modal.meritDetailsText}`;
        assert.ok(!meritText.includes('朕惟') && !meritText.includes('御製'), `Ming Yongle preface leaked into T19n0967 modal merits: ${meritText.slice(0, 200)}`);
      });
    },
  },
  {
    id: 'T3-PAIR-10',
    tier: 3,
    features: ['F-T4'],
    title: 'Arabic (ar) RTL combined with bilingual 原文对照 renders RTL Arabic alongside LTR Chinese & intact dhāraṇī',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        await client.call('select_lang_mode', { scope: 'inline', lang_code: 'ar', wait_ms: 5000 });
        const bi = await client.call('toggle_bilingual', { scope: 'inline' });
        assert.ok(bi.hasRtlPane || bi.dir === 'rtl' || bi.computedDir === 'rtl', 'Arabic translation pane must remain RTL in bilingual mode');
        assert.ok(/[\u0600-\u06FF]{20,}/.test(bi.text), 'Arabic script missing in bilingual view');
        assert.ok(/[\u4E00-\u9FFF]{20,}/.test(bi.text), 'Original Chinese missing in bilingual view');
        assert.ok(bi.dharaniTexts.length >= 1, 'Dhāraṇī blocks missing in Arabic bilingual view');
      });
    },
  },
  {
    id: 'T3-PAIR-11',
    tier: 3,
    features: ['F-T3', 'F-DB', 'F-OPS'],
    title: 'Browser static CDN mirror fallback: /hf-cdn/translations 404 falls back to /translations, renders & caches with 0 /api/translate calls',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext(
        {
          routes: [
            // Force primary /hf-cdn/translations/** mirror to 404 so client must fall back to /translations/**
            { url_pattern: '**/hf-cdn/translations/**', status: 404, body: 'Mirror 1 Miss', content_type: 'text/plain' },
          ],
        },
        async (client) => {
          await client.call('goto', {
            url: `${srv.baseUrl}${BOUNDARY_SCRIPTURES.T08n0251.cbetaDeepLink}`,
            wait_for_fulltext: true,
            timeout_ms: 10000,
          });
          const enRes = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 5000 });
          validateScriptForLanguage('en', enRes.proseText || enRes.text);

          const cacheKeys = await client.call('eval_js', { expr: 'async () => await window.caches.keys()' });
          assert.ok(
            (cacheKeys.value || []).includes('sarva-scripture-translations-v1'),
            'Fallback mirror load must persist into sarva-scripture-translations-v1',
          );
          const diag = await client.call('get_diagnostics');
          const triedFallback = (diag.requests || []).some((r) => r.url.includes('/translations/'));
          assert.ok(triedFallback, 'Expected browser client to fall back to /translations/ mirror');
          assertZeroLiveTranslateCalls(diag.requests, 'T3-PAIR-11');
        },
      );
    },
  },
  {
    id: 'T3-PAIR-12',
    tier: 3,
    features: ['F-M1', 'F-T1'],
    title: 'Cross-artifact alignment: every verified merit paraIndex across Gold-7 maps to valid non-empty zh-modern prose',
    async run() {
      const v2 = loadMeritsV2Index();
      for (const canonId of GOLD_SEVEN_IDS) {
        const canon = loadCanonScripture(canonId);
        const profile = lookupMeritEntry(v2, canonId);
        assert.ok(profile && profile.hasMerits, `Missing v2 merits for ${canonId}`);
        const trans = await loadTranslationFile('zh-modern', canonId);
        assert.equal(trans.paragraphs.length, canon.paragraphs.length, `${canonId} zh-modern length mismatch`);

        const verified = (profile.evidenceQuotes || []).filter((q) => q.verified === true);
        assert.ok(verified.length >= 3, `${canonId} expected >= 3 verified quotes`);
        for (const q of verified) {
          const entry = trans.paragraphs[q.paraIndex];
          assert.ok(entry, `${canonId}: merit paraIndex ${q.paraIndex} missing in zh-modern`);
          assert.equal(entry[0], 't', `${canonId}: merit paraIndex ${q.paraIndex} in zh-modern is kind='${entry[0]}' instead of 't'`);
          assert.ok(entry[1].trim().length >= 8, `${canonId}: zh-modern para[${q.paraIndex}] too short`);
          const origSimp = (await toSimplified(canon.paragraphs[q.paraIndex][1])).replace(/\s+/g, '');
          const modSimp = (await toSimplified(entry[1])).replace(/\s+/g, '');
          assert.notEqual(
            modSimp,
            origSimp,
            `${canonId}: zh-modern para[${q.paraIndex}] is identical to Classical Chinese copy`,
          );
        }
      }
    },
  },
  {
    id: 'T3-PAIR-13',
    tier: 3,
    features: ['F-T4'],
    title: 'Fullscreen modal (OriginalFullTextModal) inherits active zh-modern language and exposes switcher & bilingual controls',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });
        await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
        const modal = await client.call('open_fullscreen_modal', {});
        assert.ok(modal.found, 'Fullscreen modal did not open');
        validateScriptForLanguage('zh-modern', modal.proseText || modal.text);
        const sw = await client.call('find_and_open_lang_switcher', { scope: 'fullscreen_modal', timeout_ms: 2800 });
        assert.ok(sw.found, 'Language switcher not accessible inside fullscreen OriginalFullTextModal');
      });
    },
  },
  {
    id: 'T3-PAIR-14',
    tier: 3,
    features: ['F-T3', 'F-OPS'],
    title: '5-file CDN/deploy contract alignment on bhrum108/sarva-dharani-kosa-tts and translations subpath',
    async run() {
      const requiredFiles = [
        'data/translations-release.json',
        'scripts/deploy-hf-and-cf.sh',
        'vite.config.ts',
        'functions/hf-cdn/[[path]].js',
        'src/services/translations/scriptureTranslationService.ts',
      ];
      for (const rel of requiredFiles) {
        assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `Required contract file missing: ${rel}`);
      }
      const repoId = 'bhrum108/sarva-dharani-kosa-tts';
      const deploySrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts/deploy-hf-and-cf.sh'), 'utf8');
      const viteSrc = fs.readFileSync(path.join(REPO_ROOT, 'vite.config.ts'), 'utf8');
      const cfSrc = fs.readFileSync(path.join(REPO_ROOT, 'functions/hf-cdn/[[path]].js'), 'utf8');
      const svcSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/services/translations/scriptureTranslationService.ts'), 'utf8');
      const relJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/translations-release.json'), 'utf8'));

      for (const [label, src] of [
        ['deploy-hf-and-cf.sh', deploySrc],
        ['vite.config.ts', viteSrc],
        ['functions/hf-cdn/[[path]].js', cfSrc],
        ['scriptureTranslationService.ts', svcSrc],
      ]) {
        const hasCanonicalRepo =
          src.includes(repoId) ||
          (src.includes('sarva-dharani-kosa-tts') && src.includes('bhrum108')) ||
          (label === 'scriptureTranslationService.ts' && src.includes('HF_CORPUS_CDN_BASE'));
        assert.ok(hasCanonicalRepo, `${label} missing canonical HF Model Hub repo '${repoId}' (or HF_CORPUS_CDN_BASE derivation)`);
      }
      assert.ok(
        deploySrc.includes('translations') && viteSrc.includes('translations') && svcSrc.includes('translations'),
        'Subpath translations inconsistent across configs',
      );
      assert.ok(Array.isArray(relJson.bundles) && relJson.bundles.length >= 1, 'translations-release.json bundles[] empty');
    },
  },
];
