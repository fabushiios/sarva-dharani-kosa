/**
 * Tier 4 — Real-World End-User Application Scenarios (8 tests; target >= 7).
 *
 * Full headless Chromium end-to-end scholar/practitioner workflows covering all
 * 7 Gold-Standard scriptures, the exact /home/antigravity/image.png user journey,
 * CanonLibrary discovery & pure static translation DB switching, dist/ Staging build hygiene,
 * and a complete 30-mode language switcher sweep.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ALL_30_SCRIPTURE_MODES,
  BOUNDARY_SCRIPTURES,
  GOLD_SEVEN_SCRIPTURES,
  NEGATIVE_GENRE_SCRIPTURES,
  UNAVAILABLE_NOTICE_RE,
} from './helpers/gold_benchmark.mjs';
import {
  DIST_DIR,
  assertZeroLiveTranslateCalls,
  validateNoAbrahamicDistortion,
  validateScriptForLanguage,
} from './helpers/harness.mjs';

function assertNoForbiddenStrings(text, forbiddenList, label) {
  for (const needle of forbiddenList) {
    assert.ok(
      !text.includes(needle),
      `[${label}] Forbidden false-positive substring leaked into UI: '${needle}'`,
    );
  }
}

export const TIER4_TESTS = [
  {
    id: 'T4-E2E-01',
    tier: 4,
    timeoutMs: 60000,
    features: ['F-M1', 'F-M2', 'F-T1', 'F-T2', 'F-T4'],
    title: 'Exact /home/antigravity/image.png user journey on T20n1153 (大随求陀罗尼): merits audit -> jump -> 6-language switch',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();
      const spec = GOLD_SEVEN_SCRIPTURES.T20n1153;

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${spec.deepLink}`,
          title_contains: '大随求',
          timeout_ms: 10000,
        });

        // 1. Merits tab: >= 4 verified quotes, ZERO image.png #1-#6 序品, ZERO 回向偈, ZERO mantra, ZERO byline
        const merits = await client.call('inspect_merits_panel', { wait_ms: 5000 });
        assert.ok(merits.hasQuotesRegion, '原典功德利益原句汇总 region missing');
        assert.ok(merits.items.length >= 4, `Expected >= 4 verified T20n1153 quotes, got ${merits.items.length}`);
        const combinedQuotes = merits.items.map((i) => i.rawText).join('\n');
        assertNoForbiddenStrings(combinedQuotes, spec.forbiddenSubstrings, 'T20n1153 merits UI');
        assert.ok(!spec.translatorBylineRegex.test(combinedQuotes), 'Translator byline leaked into T20n1153 merits UI');
        assert.ok(spec.hallmarkRegex.test(combinedQuotes), 'T20n1153 merits UI missing canonical hallmark benefits');

        // 2. Click quote #1 -> jumps to full text & highlights
        const jump = await client.call('click_merit_quote', { index: 0 });
        assert.ok(jump.markCount >= 1, 'Expected inline highlight <mark> after jumping from quote #1');

        // 3. Switch language: lzh-Hans -> zh-modern -> en -> ja -> ar (RTL)
        await client.call('ensure_full_text_scope', { scope: 'inline' });
        const simp = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'lzh-Hans', wait_ms: 4000 });
        assert.ok(/[\u4E00-\u9FFF]{50,}/.test(simp.text), 'lzh-Hans failed to render Simplified Classical Chinese');

        const zhMod = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
        validateScriptForLanguage('zh-modern', zhMod.proseText || zhMod.text);
        assert.ok(zhMod.dharaniTexts.length >= 1, 'Dhāraṇī blocks lost in zh-modern view');

        const en = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 5000 });
        validateScriptForLanguage('en', en.proseText || en.text);
        validateNoAbrahamicDistortion(en.proseText || en.text, 'T4-E2E-01:en');

        const ja = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'ja', wait_ms: 5000 });
        validateScriptForLanguage('ja', ja.proseText || ja.text);

        const ar = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'ar', wait_ms: 5000 });
        assert.ok(ar.dir === 'rtl' || ar.hasRtlDescendant || ar.computedDir === 'rtl', 'Arabic mode must render RTL');
        validateScriptForLanguage('ar', ar.proseText || ar.text);

        const diag = await client.call('get_diagnostics');
        assert.equal(diag.pageErrors.length, 0, `Uncaught page errors: ${diag.pageErrors.join('; ')}`);
      });
    },
  },
  {
    id: 'T4-E2E-02',
    tier: 4,
    timeoutMs: 60000,
    features: ['F-M1', 'F-M2', 'F-T1', 'F-T2', 'F-T4'],
    title: 'T19n0967 (佛顶尊胜陀罗尼经) full study session: zero Ming/Tang prefaces + shadow/dust/Yama merits + zh-modern/en/bo/th',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();
      const spec = GOLD_SEVEN_SCRIPTURES.T19n0967;

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${spec.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });

        const merits = await client.call('inspect_merits_panel', { wait_ms: 5000 });
        assert.ok(merits.items.length >= 3, `Expected >= 3 verified T19n0967 quotes, got ${merits.items.length}`);
        const combined = merits.items.map((i) => i.rawText).join('\n');
        assertNoForbiddenStrings(combined, spec.forbiddenSubstrings, 'T19n0967 merits UI');
        assert.ok(spec.hallmarkRegex.test(combined), 'T19n0967 merits UI missing shadow/dust/Yama hallmarks');

        await client.call('click_merit_quote', { index: 0 });
        for (const lang of ['zh-modern', 'en', 'bo', 'th']) {
          const r = await client.call('select_lang_mode', { scope: 'inline', lang_code: lang, wait_ms: 5000 });
          validateScriptForLanguage(lang, r.proseText || r.text);
          assert.ok(r.dharaniTexts.length >= 1, `T19n0967 dhāraṇī blocks missing in '${lang}' view`);
        }
        const diag = await client.call('get_diagnostics');
        assert.equal(diag.pageErrors.length, 0, `Uncaught page errors: ${diag.pageErrors.join('; ')}`);
      });
    },
  },
  {
    id: 'T4-E2E-03',
    tier: 4,
    timeoutMs: 60000,
    features: ['F-M1', 'F-M2', 'F-T1', 'F-T2', 'F-T4'],
    title: 'T20n1060 (大悲心陀罗尼经) full study session: zero Ming preface + 15 bad deaths/15 good births + zh-modern bilingual & en',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();
      const spec = GOLD_SEVEN_SCRIPTURES.T20n1060;

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${spec.deepLink}`,
          title_contains: '大悲',
          timeout_ms: 10000,
        });

        const merits = await client.call('inspect_merits_panel', { wait_ms: 5000 });
        assert.ok(merits.items.length >= 3, `Expected >= 3 verified T20n1060 quotes, got ${merits.items.length}`);
        const combined = merits.items.map((i) => i.rawText).join('\n');
        assertNoForbiddenStrings(combined, spec.forbiddenSubstrings, 'T20n1060 merits UI');
        assert.ok(spec.hallmarkRegex.test(combined), 'T20n1060 merits UI missing 15 bad deaths / 15 good births / 84,000 diseases hallmarks');

        await client.call('click_merit_quote', { index: 0 });
        await client.call('ensure_full_text_scope', { scope: 'inline' });

        const zhMod = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
        validateScriptForLanguage('zh-modern', zhMod.proseText || zhMod.text);
        assert.ok(/十五|15/.test(zhMod.proseText || zhMod.text), 'T20n1060 zh-modern missing enumerated 15 items');

        const bi = await client.call('toggle_bilingual', { scope: 'inline' });
        assert.ok(bi.text.length > zhMod.text.length, 'T20n1060 bilingual mode did not expand with parallel original text');
        await client.call('toggle_bilingual', { scope: 'inline' });

        const en = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 5000 });
        validateScriptForLanguage('en', en.proseText || en.text);
        assert.ok(en.dharaniTexts.length >= 1, 'T20n1060 dhāraṇī blocks missing in English view');

        const diag = await client.call('get_diagnostics');
        assert.equal(diag.pageErrors.length, 0, `Uncaught page errors: ${diag.pageErrors.join('; ')}`);
      });
    },
  },
  {
    id: 'T4-E2E-04',
    tier: 4,
    timeoutMs: 60000,
    features: ['F-M1', 'F-M2', 'F-T1', 'F-T2', 'F-T4'],
    title: 'T14n0450 (药师经) & T08n0235 (金刚经) doctrinal precision journey: merits + zh-modern/en/de/fr (zero Abrahamic distortions)',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        for (const [id, extraLang] of [['T14n0450', 'de'], ['T08n0235', 'fr']]) {
          const spec = GOLD_SEVEN_SCRIPTURES[id];
          await client.call('goto', {
            url: `${srv.baseUrl}${spec.cbetaDeepLink}`,
            wait_for_fulltext: true,
            timeout_ms: 10000,
          });
          const merits = await client.call('inspect_merits_panel', { wait_ms: 5000 });
          assert.ok(merits.items.length >= 3, `Expected >= 3 verified ${id} quotes, got ${merits.items.length}`);
          const combined = merits.items.map((i) => i.rawText).join('\n');
          assertNoForbiddenStrings(combined, spec.forbiddenSubstrings, `${id} merits UI`);
          assert.ok(spec.hallmarkRegex.test(combined), `${id} merits UI missing doctrinal hallmarks`);

          await client.call('click_tab', { tab: 'original' });
          const mod = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 5000 });
          validateScriptForLanguage('zh-modern', mod.proseText || mod.text);

          const en = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 5000 });
          validateScriptForLanguage('en', en.proseText || en.text);
          validateNoAbrahamicDistortion(en.proseText || en.text, `T4-E2E-04:${id}:en`);

          const euro = await client.call('select_lang_mode', { scope: 'inline', lang_code: extraLang, wait_ms: 5000 });
          validateScriptForLanguage(extraLang, euro.proseText || euro.text);
        }
        const diag = await client.call('get_diagnostics');
        assert.equal(diag.pageErrors.length, 0, `Uncaught page errors: ${diag.pageErrors.join('; ')}`);
      });
    },
  },
  {
    id: 'T4-E2E-05',
    tier: 4,
    timeoutMs: 60000,
    features: ['F-M1', 'F-M2', 'F-T1', 'F-T2', 'F-T4'],
    title: 'T13n0412 (地藏经) & T09n0262 (法华经) long-sutra journey: zero curses/Ming prefaces + zh-modern/en/ko/vi',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        for (const [id, extraLang] of [['T13n0412', 'ko'], ['T09n0262', 'vi']]) {
          const spec = GOLD_SEVEN_SCRIPTURES[id];
          await client.call('goto', {
            url: `${srv.baseUrl}${spec.cbetaDeepLink}`,
            wait_for_fulltext: true,
            timeout_ms: 10000,
          });
          const merits = await client.call('inspect_merits_panel', { wait_ms: 5000 });
          assert.ok(merits.items.length >= 3, `Expected >= 3 verified ${id} quotes, got ${merits.items.length}`);
          const combined = merits.items.map((i) => i.rawText).join('\n');
          assertNoForbiddenStrings(combined, spec.forbiddenSubstrings, `${id} merits UI`);
          assert.ok(spec.hallmarkRegex.test(combined), `${id} merits UI missing canonical hallmarks`);

          await client.call('click_tab', { tab: 'original' });
          const mod = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'zh-modern', wait_ms: 6000 });
          validateScriptForLanguage('zh-modern', mod.proseText || mod.text);

          const en = await client.call('select_lang_mode', { scope: 'inline', lang_code: 'en', wait_ms: 6000 });
          validateScriptForLanguage('en', en.proseText || en.text);

          const asian = await client.call('select_lang_mode', { scope: 'inline', lang_code: extraLang, wait_ms: 6000 });
          validateScriptForLanguage(extraLang, asian.proseText || asian.text);
        }
        const diag = await client.call('get_diagnostics');
        assert.equal(diag.pageErrors.length, 0, `Uncaught page errors: ${diag.pageErrors.join('; ')}`);
      });
    },
  },
  {
    id: 'T4-E2E-06',
    tier: 4,
    timeoutMs: 60000,
    features: ['F-M1', 'F-M3', 'F-T3', 'F-T4', 'F-DB'],
    title: 'CanonLibrary discovery, merit filter precision, static DB modal switching, honest unavailable state on un-prebaked sutra & DharaniReader sync',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext(
        {
          routes: [
            // Force static DB 404 for long-tail T26n1536 to verify honest unavailable UI with zero live API calls
            { url_pattern: '**/translations/**/T26n1536.json.gz', status: 404, body: 'Not Found', content_type: 'text/plain' },
          ],
        },
        async (client) => {
          await client.call('goto', { url: `${srv.baseUrl}/`, timeout_ms: 10000 });
          await client.call('open_canon_library', { timeout_ms: 10000 });

          // Confirm all 4 negative-genre sutras excluded when filtering to '仅看有功德记载'
          for (const neg of NEGATIVE_GENRE_SCRIPTURES) {
            const check = await client.call('canon_filter_and_search', {
              merit_tag: '仅看有功德记载',
              query: neg.id,
            });
            assert.equal(check.rowCount, 0, `Negative-genre ${neg.id} falsely passed 仅看有功德记载 filter`);
          }

          await client.call('canon_filter_and_search', { merit_tag: '全部', query: '' });
          await client.call('open_canon_modal', { canon_id: 'T08n0251', timeout_ms: 10000 });
          const modZh = await client.call('select_lang_mode', { scope: 'canon_modal', lang_code: 'zh-modern', wait_ms: 5000 });
          validateScriptForLanguage('zh-modern', modZh.proseText || modZh.text);

          const modEn = await client.call('select_lang_mode', { scope: 'canon_modal', lang_code: 'en', wait_ms: 5000 });
          validateScriptForLanguage('en', modEn.proseText || modEn.text);

          const modAr = await client.call('select_lang_mode', { scope: 'canon_modal', lang_code: 'ar', wait_ms: 5000 });
          assert.ok(modAr.dir === 'rtl' || modAr.hasRtlDescendant || modAr.computedDir === 'rtl', 'Canon modal Arabic must render RTL');

          // Switch to DharaniReader on un-prebaked T26n1536 -> inherits 'ar' via localStorage, shows honest unavailable state, 0 /api/translate calls
          await client.call('goto', {
            url: `${srv.baseUrl}/?dharani=canon-scripture-T26n1536`,
            wait_for_fulltext: true,
            timeout_ms: 15000,
          });
          const syncedLs = await client.call('eval_js', { expr: "() => window.localStorage.getItem('sarva_scripture_lang_v1')" });
          assert.equal(syncedLs.value, 'ar', 'Language choice from CanonLibrary did not sync to DharaniReader');
          const panel = await client.call('inspect_fulltext_panel', { scope: 'inline' });
          assert.ok(panel.paraCount >= 10 && panel.text.length >= 50, 'Original text must remain readable on un-prebaked sutra');
          assert.ok(
            UNAVAILABLE_NOTICE_RE.test(panel.rootText || ''),
            `Expected genuine honest unavailable notice on un-prebaked T26n1536; got snippet: '${String(panel.rootText || '').slice(0, 240)}'`,
          );
          const diag = await client.call('get_diagnostics');
          assertZeroLiveTranslateCalls(diag.requests, 'T4-E2E-06');
          assert.equal(diag.pageErrors.length, 0, `Uncaught page errors: ${diag.pageErrors.join('; ')}`);
        },
      );
    },
  },
  {
    id: 'T4-E2E-07',
    tier: 4,
    timeoutMs: 45000,
    features: ['F-OPS', 'F-M1', 'F-M2', 'F-M3'],
    title: 'Production dist/ bundle integrity, Staging asset hygiene, and live Chromium multi-tab smoke with 0 errors',
    async run(ctx) {
      // 1. Audit dist/ artifacts
      assert.ok(fs.existsSync(path.join(DIST_DIR, 'index.html')), 'dist/index.html missing');
      assert.ok(fs.existsSync(path.join(DIST_DIR, '_headers')), 'dist/_headers missing');
      assert.ok(fs.existsSync(path.join(DIST_DIR, 'corpus', 'merits-index-v2.json.gz')), 'dist/corpus/merits-index-v2.json.gz missing');
      assert.ok(fs.existsSync(path.join(DIST_DIR, 'corpus', 'merits-catalog-patch.json.gz')), 'dist/corpus/merits-catalog-patch.json.gz missing');
      assert.equal(fs.existsSync(path.join(DIST_DIR, 'translations')), false, 'dist/translations/ must not exist');

      // 2. Live HTTP + Headless Chromium multi-tab smoke against zero-side-effect static server
      const srv = await ctx.getStaticServer();
      const indexResp = await fetch(`${srv.baseUrl}/index.html`);
      assert.equal(indexResp.status, 200, `GET /index.html returned ${indexResp.status}`);
      const meritsV2Resp = await fetch(`${srv.baseUrl}/corpus/merits-index-v2.json.gz`);
      assert.equal(meritsV2Resp.status, 200, `GET /corpus/merits-index-v2.json.gz returned ${meritsV2Resp.status}`);

      const pw = await ctx.getBrowser();
      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${GOLD_SEVEN_SCRIPTURES.T20n1153.deepLink}`,
          title_contains: '大随求',
          timeout_ms: 10000,
        });
        await client.call('click_tab', { tab: 'merits' });
        await client.call('click_tab', { tab: 'original' });
        await client.call('open_canon_library', { timeout_ms: 10000 });
        const diag = await client.call('get_diagnostics');
        assert.equal(diag.failedRequests.length, 0, `5xx responses during smoke test: ${JSON.stringify(diag.failedRequests)}`);
        assert.equal(diag.pageErrors.length, 0, `Uncaught page errors during smoke test: ${diag.pageErrors.join('; ')}`);
        // Distinguish benign expected CDN mirror-fallback 404 resource logs from genuine JS runtime console errors
        const jsRuntimeConsoleErrors = (diag.consoleErrors || []).filter(
          (msg) => !/Failed to load resource: the server responded with a status of 404/i.test(String(msg)),
        );
        assert.equal(
          jsRuntimeConsoleErrors.length,
          0,
          `JS runtime console errors during smoke test: ${jsRuntimeConsoleErrors.join('; ')}`,
        );
      });
    },
  },
  {
    id: 'T4-E2E-08',
    tier: 4,
    timeoutMs: 90000,
    features: ['F-T1', 'F-T2', 'F-T3', 'F-T4'],
    title: 'Complete 30-mode Language Switcher sweep on T08n0251 verifying script glyphs, RTL, dhāraṇī & zero runtime errors',
    async run(ctx) {
      const srv = await ctx.getStaticServer();
      const pw = await ctx.getBrowser();

      await pw.withContext({}, async (client) => {
        await client.call('goto', {
          url: `${srv.baseUrl}${BOUNDARY_SCRIPTURES.T08n0251.cbetaDeepLink}`,
          wait_for_fulltext: true,
          timeout_ms: 10000,
        });

        for (const mode of ALL_30_SCRIPTURE_MODES) {
          const res = await client.call('select_lang_mode', {
            scope: 'inline',
            lang_code: mode,
            wait_ms: 4000,
          });
          assert.ok(res.text && res.text.length >= 20, `[${mode}] Rendered empty/trivial text`);
          assert.ok(!res.text.includes('\uFFFD'), `[${mode}] Mojibake U+FFFD rendered in DOM`);

          if (mode === 'ar') {
            assert.ok(res.dir === 'rtl' || res.hasRtlDescendant || res.computedDir === 'rtl', `[ar] RTL not applied`);
          } else {
            assert.notEqual(res.computedDir, 'rtl', `[${mode}] Unexpected RTL applied to LTR language`);
          }

          if (mode !== 'original' && mode !== 'lzh-Hans') {
            validateScriptForLanguage(mode, res.proseText || res.text);
          }
          assert.ok(res.dharaniTexts.length >= 1, `[${mode}] T08n0251 dhāraṇī para[14] disappeared from DOM`);
        }

        const diag = await client.call('get_diagnostics');
        assertZeroLiveTranslateCalls(diag.requests, 'T4-E2E-08');
        assert.equal(diag.pageErrors.length, 0, `Uncaught page errors during 30-mode sweep: ${diag.pageErrors.join('; ')}`);
      });
    },
  },
];
