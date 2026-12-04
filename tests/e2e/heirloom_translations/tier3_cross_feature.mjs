/**
 * tests/e2e/heirloom_translations/tier3_cross_feature.mjs
 *
 * Tier 3 — Cross-Feature Pairwise Combination Opaque-Box E2E Tests (14 tests: T3-CF-01..14)
 *
 * Covers multi-stage, cross-boundary interactions across all 7 feature areas (A1–A7)
 * and 100% of PROJECT.md features (F01–F19) + Contracts 1–4.
 *
 * Strictly opaque-box & progressively testable:
 * - Zero mocking of target product internals; invokes real Python/Bash CLIs,
 *   real HTTP servers, live src/*.ts(x) via tsx/esbuild, Cloudflare Edge Function,
 *   and real headless Chromium.
 * - Zero weakened or conditionally skipped assertions on unimplemented contracts.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  LATIN_12_LANGS,
  REPO_ROOT,
  STATIC_28_LANGS,
  createFakeGhGitBin,
  createStubHfHubPackage,
  inspectTarGz,
  readGzipJson,
  runBash,
  runPythonExpr,
  runPythonScript,
  sha256File,
  writeGzipJson,
} from './lib/harness.mjs';
import {
  LANG_TRANSLATION_BANKS,
  buildCbetaFixtureDoc,
  makeValidDharaniPhoneticEntry,
  makeValidTranslationDoc,
  synthesizeParagraphTranslation,
  writeCbetaFixtureDir,
  writeTranslationsTree,
} from './lib/fixtures.mjs';
import { startMockLlmServer } from './lib/mock_llm_server.mjs';
import { startMockCdnServer } from './lib/mock_cdn_server.mjs';
import {
  findCssVarUsages,
  importSrcModule,
  inspectCssRules,
  invokeHfCdnFunction,
  makeCanonCatalogItem,
  makeDharaniEntryForCanon,
  makeUniversalLoadedSource,
  renderCanonTextView,
  renderInlineOriginalTextPanel,
  withBrowserGlobals,
} from './lib/frontend_runtime.mjs';

// ==============================================================================
// Local Opaque-Box CLI & Fixture Helpers
// ==============================================================================

function readGzipJsonl(filePath) {
  const raw = zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function prepareCorpusFixture(tmpDir, idsOrDocs) {
  const canonDir = path.join(tmpDir, 'canon');
  const prepDir = path.join(tmpDir, 'prep');
  const { cbetaDir, catalog, docs } = writeCbetaFixtureDir(canonDir, idsOrDocs);
  const res = await runPythonScript(
    'scripts/prepare_translation_corpus.py',
    ['--repo-root', REPO_ROOT, '--canon-dir', canonDir, '--out-dir', prepDir],
    { timeoutMs: 60000 },
  );
  assert.equal(
    res.code,
    0,
    `prepare_translation_corpus.py failed (code=${res.code}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
  );
  const inputJsonlGz = path.join(prepDir, 'translations-input-v1.jsonl.gz');
  const inputManifestPath = path.join(prepDir, 'translations-input-manifest.json');
  assert.ok(fs.existsSync(inputJsonlGz), 'Missing translations-input-v1.jsonl.gz');
  assert.ok(fs.existsSync(inputManifestPath), 'Missing translations-input-manifest.json');
  const inputManifest = JSON.parse(fs.readFileSync(inputManifestPath, 'utf8'));
  const records = readGzipJsonl(inputJsonlGz);
  return { canonDir, cbetaDir, prepDir, inputJsonlGz, inputManifest, records, catalog, docs };
}

async function runQaAudit(translationsDir, cbetaDir, tmpDir, extraArgs = []) {
  const reportPath = path.join(
    tmpDir,
    `qa-report-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.json`,
  );
  const res = await runPythonScript(
    'scripts/verify_translations_qa.py',
    [
      '--translations-dir',
      translationsDir,
      '--cbeta-dir',
      cbetaDir,
      '--report-json',
      reportPath,
      ...extraArgs,
    ],
    { timeoutMs: 35000 },
  );
  const report = fs.existsSync(reportPath)
    ? JSON.parse(fs.readFileSync(reportPath, 'utf8'))
    : null;
  return { res, report, reportPath };
}

function extractActiveMitraSource(promptText) {
  const marker = 'Here is a piece of text to translate:';
  const startIdx = promptText.lastIndexOf(marker);
  if (startIdx < 0) return promptText;
  let rest = promptText.slice(startIdx + marker.length);
  const endMatch = /\nProvide\s+(?:only\s+the\s+(?:plain-text|translation)|your\s+translation)/i.exec(rest);
  if (endMatch) rest = rest.slice(0, endMatch.index);
  return rest.trim();
}

function extractBalancedJsonFromEnd(text) {
  const lastClose = text.lastIndexOf('}');
  if (lastClose < 0) return null;
  let depth = 0;
  let inStr = false;
  for (let i = lastClose; i >= 0; i -= 1) {
    const ch = text[i];
    if (inStr) {
      if (ch === '"') {
        let bs = 0;
        for (let j = i - 1; j >= 0 && text[j] === '\\'; j -= 1) bs += 1;
        if (bs % 2 === 0) inStr = false;
      }
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '}') depth += 1;
    else if (ch === '{') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(i, lastClose + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function assertCleanBrowserDiagnostics(res, label = 'Browser') {
  assert.deepEqual(res.pageErrors, [], `${label} uncaught pageErrors: ${JSON.stringify(res.pageErrors)}`);
  const unexpectedConsole = (res.consoleErrors || []).filter(
    (msg) => !/Failed to load resource: the server responded with a status of (?:404|503)/.test(msg),
  );
  assert.deepEqual(unexpectedConsole, [], `${label} unexpected consoleErrors: ${JSON.stringify(unexpectedConsole)}`);
}

async function startHeirloomMockLlm(options = {}) {
  const userHandler = typeof options.handler === 'function' ? options.handler : null;
  const seqByLang = new Map();
  const nextIdx = (lang, key) => {
    let m = seqByLang.get(lang);
    if (!m) {
      m = new Map();
      seqByLang.set(lang, m);
    }
    if (!m.has(key)) m.set(key, m.size + 1);
    return m.get(key);
  };

  return startMockLlmServer({
    ...options,
    async handler(req, defaultRespond) {
      const smartDefault = () => {
        // 1. Ensure zh-modern-batch uses doctrinal samaya sentence[0] when source contains 三昧耶
        if (req.stage === 'zh-modern-batch') {
          const payload = extractBalancedJsonFromEnd(req.promptText);
          if (payload && Array.isArray(payload.items)) {
            const bank = LANG_TRANSLATION_BANKS['zh-modern'];
            const translations = {};
            for (const it of payload.items) {
              const src = String(it.text || '');
              const keyMatch = /^p?(\d+)(?::(\d+))?$/.exec(String(it.key || ''));
              const pIdx = src.includes('三昧耶')
                ? 0
                : keyMatch
                  ? Number(keyMatch[1]) + Number(keyMatch[2] || 0)
                  : nextIdx('zh-modern', `${it.key}:${src}`);
              translations[String(it.key)] = synthesizeParagraphTranslation('zh-modern', it.kind || 't', src, pIdx);
            }
            const resp = { translations };
            if (payload.translateMeta) {
              resp.title = bank.title;
              resp.byline = payload.bylineOriginal ? bank.byline : '';
            }
            return JSON.stringify(resp);
          }
        }

        // 2. Properly strip M1 Dharmamitra closing footer on stage==='mitra' so short paragraphs
        //    keep accurate proportional lengths, and pick sentence[0] (samaya) when source contains 三昧耶
        if (req.stage === 'mitra') {
          const lang = LANG_TRANSLATION_BANKS[req.detectedLang] ? req.detectedLang : 'en';
          const bank = LANG_TRANSLATION_BANKS[lang];
          const srcLzh = extractActiveMitraSource(req.promptText);
          const isHeading =
            req.promptText.includes('scripture title, fascicle heading') ||
            req.promptText.includes('This is a scripture title or heading');
          if (isHeading) {
            return srcLzh.includes('譯') && bank.byline ? bank.byline : bank.title;
          }
          const isGatha =
            req.promptText.includes('Buddhist verse (gāthā)') ||
            req.promptText.includes('诗偈（必须用换行符');
          if (isGatha) {
            const lineCount = Math.max(
              2,
              srcLzh
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean).length,
            );
            return Array.from({ length: lineCount }, (_, i) => bank.verses[i % bank.verses.length]).join('\n');
          }
          // Short prose cues (<= 16 chars like '爾時世尊而說偈言：') -> crisp short English/target cue
          if (srcLzh.length <= 16 && lang === 'en') {
            return 'Then the noble Bodhisattva spoke this sacred verse before the Buddha:';
          }
          const pIdx = srcLzh.includes('三昧耶') ? 0 : nextIdx(lang, srcLzh);
          return synthesizeParagraphTranslation(lang, 't', srcLzh, pIdx);
        }

        // 3. Pass 3 world26 & zh-modern-single: ensure 三昧耶 source picks doctrinal samaya sentence[0]
        if (req.stage === 'world26' || req.stage === 'zh-modern-single') {
          const lang = LANG_TRANSLATION_BANKS[req.detectedLang] ? req.detectedLang : 'zh-modern';
          const marker =
            req.stage === 'zh-modern-single' ? '原文：\n' : '[Original Classical Chinese]:\n';
          const idxM = req.promptText.lastIndexOf(marker);
          let srcLzh = idxM >= 0 ? req.promptText.slice(idxM + marker.length) : req.promptText;
          const endM = /\n\n(?:\[Reference |Correction required:|Output ONLY)/i.exec(srcLzh);
          if (endM) srcLzh = srcLzh.slice(0, endM.index);
          srcLzh = srcLzh.trim();
          if (srcLzh.includes('三昧耶')) {
            return synthesizeParagraphTranslation(lang, 't', srcLzh, 0);
          }
          if (lang === 'ja') {
            const mNum = /第(\d+)[品節段]/.exec(srcLzh);
            if (mNum) {
              return `第${mNum[1]}節の法門において、${defaultRespond()}`;
            }
          }
        }

        return defaultRespond();
      };

      if (userHandler) {
        return userHandler(req, smartDefault);
      }
      return smartDefault();
    },
  });
}

function buildGiantSutraDoc(baseId = 'T20n1153', extraParaCount = 32) {
  const base = buildCbetaFixtureDoc(baseId);
  const head = base.paragraphs.slice(0, 4); // p[0] catalog_ref, p[1] h, p[2] raw_latin_dharani, p[3] >2100c prose
  const tail = base.paragraphs.slice(4); // gatha cue, gatha, kind==='d', punctuation_only

  // Distinct ~640-char Classical Chinese Buddhist prose paragraphs so prepare_translation_corpus.py
  // assigns 1 chunk per paragraph (yielding >= 32 LLM units so the 25-unit .partial/ checkpoint triggers).
  const themes = [
    '施波羅蜜多與大悲願力',
    '持戒清淨與菩提律儀',
    '忍辱波羅蜜與寂靜三摩地',
    '精進修持與菩提道場',
    '禪定總持與法界光明',
    '般若智慧與五蘊皆空',
    '方便善巧與化導眾生',
    '供養三寶與塔廟功德',
    '觀想本尊與曼荼羅壇城',
    '護法善神與十方諸佛讚歎',
  ];
  const extraParas = [];
  for (let i = 0; i < extraParaCount; i += 1) {
    const theme = themes[i % themes.length];
    const num = i + 1;
    const body =
      `復次善男子，第${num}品廣明${theme}之甚深法要。爾時世尊住王舍城耆闍崛山清淨道場之中，為諸大菩薩摩訶薩、聲聞阿羅漢、四大天王、帝釋天主及天龍八部大眾演說大隨求陀羅尼神通妙用。` +
      `若有善男子、善女人發無上阿耨多羅三藐三菩提心，於清淨壇場燃燈散華、塗香供養十方三世一切諸佛如來，至誠受持讀誦此經第${num}段法門，所有過去無始大劫以來所造十惡、五逆及諸重罪業障悉皆消滅無有遺餘。` +
      `行者於日常修學之中，常懷慈悲喜捨四無量心，遠離無明煩惱與三惡道苦，於五蘊、六道、三界之中悉皆了達如幻如化，安住清淨無畏三摩地。` +
      `復次若有國王大臣長者居士受持書寫此第${num}段微妙法門，於佛塔廟前恭敬讚歎，一切藥叉、羅剎、惡龍毒害皆不能侵，國土安寧，風雨順時，五穀豐登，疾疫消散，人民咸獲安樂清淨。` +
      `諸天善神、金剛手菩薩與觀自在菩薩晝夜常隨擁護是人，令其世間出世間一切正願圓滿成就，命終之時正念分明，蒙阿彌陀佛及十方如來光明接引，速得往生西方極樂世界蓮華化生，永不退轉於無上菩提之道，廣利娑婆世界一切含靈有情，令正法久住世間，常作黑暗中之大明燈，是以大眾聞已歡喜信受奉行。`;
    extraParas.push(['t', body]);
  }

  return {
    ...base,
    paragraphs: [...head, ...extraParas, ...tail],
  };
}

// ==============================================================================
// Exported Tier 3 Cross-Feature Pairwise Tests (EXACTLY 14 Tests)
// ==============================================================================

export const TIER3_TESTS = [
  // ----------------------------------------------------------------------------
  // T3-CF-01: F01 x F08 x F15
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-01',
    tier: 3,
    area: 'A3',
    areas: ['A3', 'A4'],
    features: ['F01', 'F08', 'F15'],
    title:
      'Gemma-4 thinking leak -> inline sanitizer/retry recovery -> hardened offline QA strict-superset parity (Contract 2B)',
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-01');
      const { cbetaDir, inputJsonlGz } = await prepareCorpusFixture(tmp, ['T08n0251']);
      const outDir = path.join(tmp, 'out');
      const logDir = path.join(tmp, 'logs');
      const ctxDir = path.join(tmp, 'ctx');

      const llm = await startHeirloomMockLlm();
      ctx.registerCleanup(() => llm.close());

      // Fault 1: Gemma-4 channel thinking leak wrapping valid German translation
      llm.enqueueFault(
        (req) => req.stage === 'world26' && req.detectedLang === 'de',
        (_req, defaultRespond) =>
          `<|channel>thought\nLet me analyze the Classical Chinese syntax and Buddhist terms carefully.<channel|>${defaultRespond()}`,
      );
      // Fault 2: Bare `thought\n...<channel|>` + `<|turn>` contamination on Japanese prose (triggers sanitize/retry)
      llm.enqueueFault(
        (req) => req.stage === 'world26' && req.detectedLang === 'ja',
        () =>
          `thought\nStep-by-step reasoning in English before translating.<channel|><|turn>model\nBroken turn token leak`,
      );

      const batchRes = await runPythonScript(
        'colab/run_batch_scripture_translation.py',
        [
          '--input',
          inputJsonlGz,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0',
          '--log-dir',
          logDir,
          '--context-card-dir',
          ctxDir,
          '--repo-dir',
          REPO_ROOT,
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '1',
          '--stages',
          'zh-modern,en,world26',
          '--world-langs',
          'de,ja',
          '--sutra-ids',
          'T08n0251',
        ],
        { timeoutMs: 45000 },
      );
      assert.equal(
        batchRes.code,
        0,
        `Batch translator failed on Gemma-4 fault recovery (code=${batchRes.code}):\n${batchRes.stderr}`,
      );

      const specialLeakRe =
        /<\|channel>|<channel\||<thought>|<\/thought>|<\|turn>|<turn\|>|<start_of_turn>|<end_of_turn>|<\|eot_id\|>|<\|assistant\|>|<\|message\|>|^\s*thought\s*\n/im;

      for (const lang of ['zh-modern', 'en', 'de', 'ja']) {
        const doc = readGzipJson(path.join(outDir, lang, 'T', 'T08n0251.json.gz'));
        const joined = [doc.title, doc.byline || '', ...doc.paragraphs.map(([, t]) => t)].join('\n');
        assert.ok(
          !specialLeakRe.test(joined),
          `[F01/F08] Unstripped Gemma-4/special token leaked into ${lang}/T/T08n0251.json.gz:\n${joined}`,
        );
      }

      // Offline QA MUST pass on recovered outputs
      const { res: cleanQaRes, report: cleanReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '95.0',
      ]);
      assert.equal(
        cleanQaRes.code,
        0,
        `Recovered Gemma-4 translations failed offline QA:\n${cleanQaRes.stdout}\n${cleanQaRes.stderr}`,
      );
      assert.equal(cleanReport.failedFiles, 0);

      // Part B: Contract 2B strict-superset parity across ALL Gemma-4 & chat-template token leaks
      const leakPayloads = [
        { name: 'gemma4_channel', text: '<|channel>thought\nplanning<channel|>The Bodhisattva contemplated emptiness.' },
        { name: 'bare_thought_channel', text: 'thought\nStep 1 analyze<channel|>The Bodhisattva contemplated emptiness.' },
        { name: 'xml_thought', text: '<thought>internal plan</thought>The Bodhisattva contemplated emptiness.' },
        { name: 'turn_tokens', text: '<|turn>model\nThe Bodhisattva contemplated emptiness.<turn|>' },
        { name: 'start_end_turn', text: '<start_of_turn>model\nThe Bodhisattva contemplated emptiness.<end_of_turn>' },
        { name: 'eot_id', text: 'The Bodhisattva contemplated emptiness.<|eot_id|>' },
        { name: 'assistant_message', text: '<|assistant|><|message|>The Bodhisattva contemplated emptiness.' },
      ];

      const srcDoc = buildCbetaFixtureDoc('T08n0251');
      const leakOutDir = path.join(tmp, 'leak_parity_out');
      const leakCanonDir = path.join(tmp, 'leak_canon');
      const leakCbetaDocs = [];
      const leakDocsEn = [];
      for (let i = 0; i < leakPayloads.length; i += 1) {
        const cid = `T08n900${i}`;
        const cdoc = { ...srcDoc, id: cid };
        leakCbetaDocs.push(cdoc);
        const tdoc = makeValidTranslationDoc(cdoc, 'en');
        tdoc.paragraphs[2] = ['t', leakPayloads[i].text];
        leakDocsEn.push(tdoc);
      }
      const { cbetaDir: leakCbetaDir } = writeCbetaFixtureDir(leakCanonDir, leakCbetaDocs);
      writeTranslationsTree(leakOutDir, { version: '1.1.0', docsByLang: { en: leakDocsEn } });

      const { res: leakQaRes, report: leakQaReport } = await runQaAudit(
        leakOutDir,
        leakCbetaDir,
        tmp,
        ['--min-score', '95.0'],
      );
      assert.notEqual(
        leakQaRes.code,
        0,
        '[F01/F15 Contract 2B] Offline QA MUST exit non-zero on Gemma-4 / special-token leaks',
      );
      assert.equal(
        leakQaReport.failedFiles,
        leakPayloads.length,
        `[F01/F15 Contract 2B] Expected ALL ${leakPayloads.length} special-token leak files to fail offline QA, got ${leakQaReport.failedFiles}/${leakPayloads.length}: ${JSON.stringify(
          leakQaReport.results.map((r) => ({ id: r.id, status: r.status, hardErrors: r.hardErrors })),
        )}`,
      );

      // Verify inline fast_inline_qa_check parity (Contract 2B strict superset)
      const pyParity = await runPythonExpr(
        `
import json, sys
import run_batch_scripture_translation as m

payloads = json.loads(sys.stdin.read())
src = payloads["src"]
out = []
for item in payloads["cases"]:
    ok, reason = m.fast_inline_qa_check(src, item["text"], lang="en", kind="t")
    out.append({"name": item["name"], "ok": bool(ok), "reason": str(reason)})
print(json.dumps(out))
`,
        { inputJson: { src: srcDoc.paragraphs[2][1], cases: leakPayloads } },
      );
      assert.equal(pyParity.code, 0, `Inline QA parity probe failed: ${pyParity.stderr}`);
      const inlineRejected = pyParity.json.filter((r) => !r.ok);
      assert.equal(
        inlineRejected.length,
        leakPayloads.length,
        `[F01 Contract 2B] Inline QA failed to reject all Gemma-4/special-token leaks: ${JSON.stringify(pyParity.json)}`,
      );
      // Every case rejected inline MUST also have failed offline QA (strict superset!)
      for (let i = 0; i < leakPayloads.length; i += 1) {
        const offlineRes = leakQaReport.results.find((r) => r.id === `T08n900${i}`);
        assert.ok(
          offlineRes && offlineRes.status === 'FAIL',
          `[Contract 2B] Offline QA missed inline-rejected case '${leakPayloads[i].name}'`,
        );
      }
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-02: F02 x F07 x F10
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-02',
    tier: 3,
    area: 'A4',
    areas: ['A4'],
    features: ['F02', 'F07', 'F10'],
    title:
      'Low-VRAM T4 (15.36) Step 0 context scaling x conflicting Step 0 card overridden by Glossary v3.0 x chunk-relevance filtering & zero non-Latin summaryEn bleed',
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-02');
      // Include T20n1153 (>2,500 chars total) for T4 Step 0 digest cap AND T19n1002 for Glossary v3.0 conflict check
      const { inputJsonlGz } = await prepareCorpusFixture(tmp, ['T20n1153', 'T19n1002']);
      const outDir = path.join(tmp, 'out');
      const logDir = path.join(tmp, 'logs');
      const ctxDir = path.join(tmp, 'ctx');

      const SENTINEL_SUMMARY_EN = 'SENTINEL_SUMMARY_EN_BLEED_987654';
      const CONFLICT_SAMAYA_EN = 'WRONG_STEP0_SAMADHI_CONFLICT';
      const CONFLICT_MATRKA_ZH = '错误母亲陀罗尼冲突';
      const CONFLICT_MATRKA_EN = 'WRONG_STEP0_MOTHER_CONFLICT';
      const IRRELEVANT_TERM_LZH = '須彌山王金剛寶座';
      const IRRELEVANT_TERM_EN = 'IRRELEVANT_SUMERU_KING_TERM';

      const llm = await startHeirloomMockLlm({
        step0Card: {
          summaryZh: '本经宣说毗卢遮那如来大灌顶光真言的清净功德与持诵仪轨。',
          summaryEn: `${SENTINEL_SUMMARY_EN} Vairocana Tathagata expounds the Mantra of Light.`,
          tone: '庄严密教大乘经体',
          speakers: [{ lzh: '毘盧遮那', zh: '毗卢遮那', en: 'Vairocana', role: '主佛' }],
          glossary: [
            { lzh: '三昧耶', zh: '错误三昧冲突', en: CONFLICT_SAMAYA_EN },
            { lzh: '母陀羅尼', zh: CONFLICT_MATRKA_ZH, en: CONFLICT_MATRKA_EN },
            { lzh: IRRELEVANT_TERM_LZH, zh: '须弥山王金刚宝座', en: IRRELEVANT_TERM_EN },
          ],
        },
      });
      ctx.registerCleanup(() => llm.close());

      const batchRes = await runPythonScript(
        'colab/run_batch_scripture_translation.py',
        [
          '--input',
          inputJsonlGz,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0',
          '--log-dir',
          logDir,
          '--context-card-dir',
          ctxDir,
          '--repo-dir',
          REPO_ROOT,
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '1',
          '--vram-gb-override',
          '15.36',
          '--stages',
          'zh-modern,en,world26',
          '--world-langs',
          'bo,my',
          '--sutra-ids',
          'T20n1153,T19n1002',
        ],
        { timeoutMs: 45000 },
      );
      assert.equal(
        batchRes.code,
        0,
        `T4 low-VRAM batch run failed (code=${batchRes.code}):\n${batchRes.stderr}`,
      );

      // 1. F02: Low-VRAM T4 (15.36 GB) Step 0 digest budget scaling on >2,500-char T20n1153
      const step0Reqs = llm.requests.filter((r) => r.stage === 'step0');
      assert.ok(step0Reqs.length >= 2, `Expected >=2 Step 0 requests, got ${step0Reqs.length}`);
      const giantStep0 = step0Reqs.find((r) => r.promptText.includes('T20n1153') || r.promptText.includes('大隨求'));
      assert.ok(giantStep0, 'Expected Step 0 request for T20n1153');
      // On T4 per_slot_ctx=4096, F02 caps digest to <= int((4096-1500)*0.65) = 1687 chars,
      // so total Step 0 user prompt stays well under 3,200 chars (never the old 9,000-char T4 truncation!).
      assert.ok(
        giantStep0.promptText.length <= 3200,
        `[F02] T4 (15.36 GB) Step 0 prompt too large (${giantStep0.promptText.length} chars > 3200) — context-window digest scaling missing!`,
      );

      // 2. F07 x F10: Conflicting Step 0 glossary terms MUST be overridden by curated BUDDHIST_GLOSSARY
      const t191002EnReqs = llm.requests.filter((r) => {
        if (r.stage !== 'mitra' && r.detectedLang !== 'en') return false;
        const activeSrc = extractActiveMitraSource(r.promptText);
        return activeSrc.includes('三昧耶') || activeSrc.includes('母陀羅尼');
      });
      assert.ok(t191002EnReqs.length >= 1, 'Expected Pass 2 (en) prompt for T19n1002 doctrinal paragraph');
      for (const req of t191002EnReqs) {
        assert.ok(
          !req.promptText.includes(CONFLICT_SAMAYA_EN),
          `[F07/F10] Conflicting Step 0 term '${CONFLICT_SAMAYA_EN}' leaked into Pass 2 prompt instead of curated Glossary v3.0!`,
        );
        assert.ok(
          !req.promptText.includes(CONFLICT_MATRKA_EN),
          `[F07/F10] Conflicting Step 0 term '${CONFLICT_MATRKA_EN}' leaked into Pass 2 prompt instead of curated Glossary v3.0!`,
        );
        assert.ok(
          /samaya/i.test(req.promptText),
          `[F07/F10] Curated Glossary v3.0 'samaya' missing from T19n1002 Pass 2 prompt:\n${req.promptText.slice(0, 600)}`,
        );
      }

      const t191002ZhReqs = llm.requests.filter(
        (r) =>
          (r.stage === 'zh-modern-batch' || r.stage === 'zh-modern-single') &&
          (r.promptText.includes('三昧耶') || r.promptText.includes('母陀羅尼')),
      );
      assert.ok(t191002ZhReqs.length >= 1, 'Expected Pass 1 (zh-modern) prompt for T19n1002');
      for (const req of t191002ZhReqs) {
        assert.ok(
          !req.promptText.includes(CONFLICT_MATRKA_ZH),
          `[F07/F10] Conflicting Step 0 zh-modern gloss '${CONFLICT_MATRKA_ZH}' overrode curated Glossary v3.0!`,
        );
      }

      // 3. F10: Chunk-relevance filtering — Step 0 term absent from chunk MUST NOT be injected
      const allTranslationReqs = llm.requests.filter(
        (r) => r.stage !== 'step0' && r.stage !== 'dharani_reconstruct',
      );
      assert.ok(allTranslationReqs.length > 0);
      for (const req of allTranslationReqs) {
        assert.ok(
          !req.promptText.includes(IRRELEVANT_TERM_EN) && !req.promptText.includes(IRRELEVANT_TERM_LZH),
          `[F10] Chunk-irrelevant Step 0 glossary term '${IRRELEVANT_TERM_LZH}' was injected into ${req.stage}/${req.detectedLang} prompt!`,
        );
      }

      // 4. F10: Zero raw English summaryEn bleed into non-Latin (`bo`, `my`) prompts
      const nonLatinReqs = llm.requests.filter(
        (r) => r.stage === 'world26' && (r.detectedLang === 'bo' || r.detectedLang === 'my'),
      );
      assert.ok(nonLatinReqs.length >= 2, `Expected >=2 non-Latin (bo/my) requests, got ${nonLatinReqs.length}`);
      for (const req of nonLatinReqs) {
        assert.ok(
          !req.promptText.includes(SENTINEL_SUMMARY_EN),
          `[F10] Raw English summaryEn leaked into non-Latin (${req.detectedLang}) Pass 3 prompt!`,
        );
      }
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-03: F03 x F05 x F06
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-03',
    tier: 3,
    area: 'A2',
    areas: ['A2', 'A4'],
    features: ['F03', 'F05', 'F06'],
    title:
      'Parallel deduplicated sha256 phonetics cache x matcher overhaul (T21n1252a, T12n0366, T20n1081, T19n1005A) x all 28-lang transliterator fixes',
    timeoutMs: 90000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-03');
      const SHARED_NOVEL_DHARANI = '唵跋折囉薩埵阿吽蘇嚕蘇嚕摩訶悉地莎嚩訶';
      const customA = {
        id: 'T21n9991',
        collection: 'T',
        vol: 'T21',
        title: '測試甲陀羅尼經',
        byline: '唐沙門測試譯',
        dharani: 1,
        paragraphs: [
          ['h', '測試甲陀羅尼經'],
          ['t', '爾時世尊為大眾宣說清淨陀羅尼法門，令諸眾生悉皆解脫。'],
          ['d', SHARED_NOVEL_DHARANI],
        ],
      };
      const customB = {
        id: 'T21n9992',
        collection: 'T',
        vol: 'T21',
        title: '測試乙陀羅尼經',
        byline: '唐沙門測試譯',
        dharani: 1,
        paragraphs: [
          ['h', '測試乙陀羅尼經'],
          ['t', '若有善男子至心持誦此陀羅尼，一切業障皆得清淨消滅。'],
          ['d', SHARED_NOVEL_DHARANI],
        ],
      };

      const { inputJsonlGz } = await prepareCorpusFixture(tmp, [
        'T21n1252a',
        'T12n0366',
        'T20n1081',
        'T19n1005A',
        customA,
        customB,
      ]);

      const outDir = path.join(tmp, 'out');
      const logDir = path.join(tmp, 'logs');
      const ctxDir = path.join(tmp, 'ctx');

      const llm = await startHeirloomMockLlm();
      ctx.registerCleanup(() => llm.close());

      const batchRes = await runPythonScript(
        'colab/run_batch_scripture_translation.py',
        [
          '--input',
          inputJsonlGz,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0',
          '--log-dir',
          logDir,
          '--context-card-dir',
          ctxDir,
          '--repo-dir',
          REPO_ROOT,
          '--enable-dharani-phonetics',
          '--allow-llm-dharani-fallback',
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '2',
          '--stages',
          'zh-modern,en,world26',
          '--world-langs',
          'my,si,lo,ko,ja,bo,ar,ru,it',
          '--sutra-ids',
          'T21n1252a,T12n0366,T20n1081,T19n1005A,T21n9991,T21n9992',
        ],
        { timeoutMs: 75000 },
      );
      assert.equal(
        batchRes.code,
        0,
        `Batch phonetics/matcher run failed (code=${batchRes.code}):\n${batchRes.stderr}`,
      );

      // 1. F05: Verify authoritative non-provisional recovery on all 4 previously missed Wave 1 sutras
      const expectedAuthoritative = [
        { id: 'T21n1252a', paraIdx: '3', iastHint: /mah[āa]dev|parip[ūu]r[ṇn]a|buddh[āa]ya/i },
        { id: 'T12n0366', paraIdx: '3', iastHint: /amit[āa]bh|am[ṛr]todbhave/i },
        { id: 'T20n1081', paraIdx: '3', iastHint: /cakra|cint[āa]ma[ṇn]i|avalokite/i },
        { id: 'T19n1005A', paraIdx: '2', iastHint: /vipulagarbhe|sarva\s*tath[āa]gat/i },
      ];
      for (const spec of expectedAuthoritative) {
        const docEn = readGzipJson(path.join(outDir, 'en', 'T', `${spec.id}.json.gz`));
        const entry = docEn.dharaniPhonetics?.[spec.paraIdx];
        assert.ok(entry, `[F05] Missing dharaniPhonetics['${spec.paraIdx}'] on ${spec.id}`);
        assert.notEqual(
          entry.source,
          'llm_reconstructed_provisional',
          `[F05] ${spec.id} p[${spec.paraIdx}] fell back to provisional LLM instead of authoritative match: ${JSON.stringify(entry)}`,
        );
        assert.notEqual(
          entry.source,
          'unmatched_chinese_only',
          `[F05] ${spec.id} p[${spec.paraIdx}] remained unmatched: ${JSON.stringify(entry)}`,
        );
        assert.match(
          entry.sanskritIast,
          spec.iastHint,
          `[F05] ${spec.id} p[${spec.paraIdx}] matched wrong Sanskrit IAST: ${entry.sanskritIast}`,
        );
        assert.ok(entry.ipa && entry.localScript, `[F05] Empty ipa/localScript on ${spec.id}`);
      }

      // 2. F03: Cross-sutra sha256 deduplication cache — SHARED_NOVEL_DHARANI across T21n9991 & T21n9992
      //    MUST trigger ONLY 1 LLM reconstruction call total (not 2 across sutras or 22 across langs)!
      const novelReconstructReqs = llm.requests.filter(
        (r) => r.stage === 'dharani_reconstruct' && r.promptText.includes(SHARED_NOVEL_DHARANI),
      );
      assert.equal(
        novelReconstructReqs.length,
        1,
        `[F03] Expected exactly 1 deduplicated sha256 LLM reconstruction call for identical dhāraṇī across T21n9991 & T21n9992, got ${novelReconstructReqs.length}`,
      );
      for (const cid of ['T21n9991', 'T21n9992']) {
        const docBo = readGzipJson(path.join(outDir, 'bo', 'T', `${cid}.json.gz`));
        const entry = docBo.dharaniPhonetics?.['2'];
        assert.ok(
          entry && entry.sanskritIast && entry.localScript,
          `[F03] Cached provisional phonetics missing on bo/${cid} p[2]: ${JSON.stringify(entry)}`,
        );
      }

      // 3. F06: All 11 verified transliterator linguistic/Unicode fixes across all 28 languages
      const pyF06 = await runPythonExpr(
        `
import json, re
import dharani_phonetics as dp

latin_12 = ${JSON.stringify(LATIN_12_LANGS)}
latin_diacritic_re = re.compile(r"[ḍṭṇṝḷḹṣśṅñ]")
failures = []

# Bug 1: All 12 Latin langs zero unmapped retroflex/diacritics in [...] guide
for lang in latin_12:
    out = dp.transliterate_iast_for_lang("dṛḍha pīṭha ṝ ḷ ḹ", lang)
    m = re.search(r"\\[([^\\]]+)\\]", out)
    guide = m.group(1) if m else out
    if latin_diacritic_re.search(guide):
        failures.append(f"Latin({lang}) unmapped diacritic in guide: {guide}")

# Bug 2: Italian back-vowel-only c/j/ś (insert 'i' before back vowels a/o/u like cale->ciale, kṣa->kscia; NEVER before consonants/front vowels like śrī, jvāla, kṣmī, jñā, cinta, śiva)
it_out = dp.transliterate_iast_for_lang("śrī jvāla kṣmī jñā cinta śiva cale kṣa", "it")
it_guide = (re.search(r"\\[([^\\]]+)\\]", it_out) or [None, it_out])[1].lower()
for bad in ("scir", "giv", "kscim", "gign", "cii", "scii"):
    if bad in it_guide:
        failures.append(f"Italian invalid front-vowel/consonant i-insertion '{bad}': {it_guide}")
if "ciale" not in it_guide or "kscia" not in it_guide:
    failures.append(f"Italian missing back-vowel 'ciale'/'kscia': {it_guide}")

# Bug 3: Cyrillic iotated я/ю/е (ru, uk, mn)
for lang in ("ru", "uk", "mn"):
    cyr = dp.transliterate_iast_for_lang("pravartaya jñā yuga", lang).lower()
    if "йа" in cyr or "йу" in cyr:
        failures.append(f"Cyrillic({lang}) raw un-iotated йа/йу: {cyr}")
    if "я" not in cyr or "ю" not in cyr:
        failures.append(f"Cyrillic({lang}) missing iotated я/ю: {cyr}")

# Bug 4: Burmese medials/subjoined virama/tall-aa
my_out = dp.transliterate_iast_for_lang("svāhā jvāla mahāmudrā padma", "my")
if "သ်ဝာ" in my_out or "ဝာ" in my_out:
    failures.append(f"Burmese broken asat/tall-aa: {my_out}")
if not any(ch in my_out for ch in ("ွ", "ြ", "ျ", "္")):
    failures.append(f"Burmese missing medials/subjoined virama: {my_out}")

# Bug 5: Sinhala ZWJ rakaransaya/yansaya
si_out = dp.transliterate_iast_for_lang("mahāmudrā pravartaya bheṣajye", "si")
if "\\u200d" not in si_out:
    failures.append(f"Sinhala missing ZWJ (U+200D) for rakaransaya/yansaya: {si_out}")

# Bug 6: Lao syllable-preserving virama/hyphenation
lo_out = dp.transliterate_iast_for_lang("padma pravartaya mahāmudrā", "lo")
if "ປທມ" in lo_out or not ("\\u0eba" in lo_out or "-" in lo_out):
    failures.append(f"Lao cluster boundaries erased: {lo_out}")

# Bug 7: Korean ṛ->리, jñ->즈냐, trāṃ->ㅁ
ko_out = dp.transliterate_iast_for_lang("dṛḍha ṛṣi jñā trāṃ", "ko")
if "리" not in ko_out or "냐" not in ko_out or "트랑" in ko_out:
    failures.append(f"Korean transliteration defect: {ko_out}")

# Bug 8: Japanese y-glides + ッ geminates + hrīḥ
ja_out = dp.transliterate_iast_for_lang("bheṣajye tuttāre siddhi hrīḥ", "ja")
if "ッ" not in ja_out or "ジイェ" in ja_out or "ハリーハ" in ja_out:
    failures.append(f"Japanese transliteration defect: {ja_out}")

# Bug 9: Arabic short-a vowel retention
ar_out = dp.transliterate_iast_for_lang("padma pravartaya vairocana", "ar")
if "بدم " in ar_out or ar_out.startswith("بدم ") or ("\\u064e" not in ar_out and not any(w.endswith("ا") for w in ar_out.split())):
    failures.append(f"Arabic short-a vowel erasure: {ar_out}")

# Bug 10: Tibetan sarva stacked + word-boundary guard
bo_sarva = dp.transliterate_iast_for_lang("oṃ sarva padma hūṃ", "bo")
bo_bound = dp.transliterate_iast_for_lang("oṃ dharmāḥ", "bo")
if "ས་རྭ" in bo_sarva or ("སརྦ" not in bo_sarva and "སརྭ" not in bo_sarva):
    failures.append(f"Tibetan sarva not stacked: {bo_sarva}")
if not bo_bound.startswith("ཨོཾ"):
    failures.append(f"Tibetan word-boundary corruption on oṃ before dharmāḥ: {bo_bound}")

# Bug 11: Chinese nasal codas (cunde != 出恩爹) & ki != ke
zh_cunde = dp.transliterate_iast_for_lang("cunde", "zh-modern")
zh_ki = dp.transliterate_iast_for_lang("kīrti", "zh-modern")
zh_ke = dp.transliterate_iast_for_lang("kevala", "zh-modern")
if "出恩爹" in zh_cunde or "恩爹" in zh_cunde:
    failures.append(f"Chinese broken nasal coda for cunde: {zh_cunde}")
if zh_ki.split("（近似音：")[-1][:1] == zh_ke.split("（近似音：")[-1][:1]:
    failures.append(f"Chinese ki vs ke collision: ki={zh_ki} ke={zh_ke}")

print(json.dumps({"failures": failures}, ensure_ascii=False))
`,
        { timeoutMs: 25000 },
      );
      assert.equal(pyF06.code, 0, `F06 transliterator probe failed: ${pyF06.stderr}`);
      assert.deepEqual(
        pyF06.json.failures,
        [],
        `[F06] 28-language transliterator fixes failed:\n  - ${pyF06.json.failures.join('\n  - ')}`,
      );
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-04: F04 x F12 x F15
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-04',
    tier: 3,
    area: 'A1',
    areas: ['A1', 'A3', 'A4'],
    features: ['F04', 'F12', 'F15'],
    title:
      'Proportional sentence-snapped sub-chunk ref alignment x intra-sutra .partial/<lang>/<id>.jsonl crash/resume x 1:1 paraIndex QA verification',
    timeoutMs: 90000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-04');
      const giantDoc = buildGiantSutraDoc('T20n1153', 32);
      const { cbetaDir, inputJsonlGz, records } = await prepareCorpusFixture(tmp, [giantDoc]);

      const rec = records.find((r) => r.id === 'T20n1153');
      assert.ok(rec, 'Missing T20n1153 in prepared corpus');
      const subChunks = (rec.chunkPlan || []).filter(
        (c) => c.mode === 'sub_para' && c.paraIndex === 3,
      );
      assert.ok(
        subChunks.length >= 2,
        `Expected >=2 sub_para chunks for >2,100-char p[3], got ${subChunks.length}`,
      );
      assert.ok(
        (rec.chunkPlan || []).length >= 28,
        `Expected >=28 total chunks to cross 25-unit .partial/ checkpoint threshold, got ${(rec.chunkPlan || []).length}`,
      );

      const outDir = path.join(tmp, 'out');
      const logDir = path.join(tmp, 'logs');
      const ctxDir = path.join(tmp, 'ctx');

      // Distinctive sentence-bounded zh-modern markers prefixed onto full-length translations
      // for p[3] sub-chunks (keys '3:0', '3:1', '3:2') so Pass 1 succeeds on attempt #1 AND
      // Pass 3 (ja) proportional sentence-snapped ref slicing is deterministically observable!
      const SUB_MARKERS = [
        '第一部分启首句：薄伽梵在王舍城耆阇崛山宣说清净法门，令无量大众身心安乐。',
        '第二部分中段句：若有善男子与善女人于清净道场洗浴洁身，至心受持书写读诵并供养此陀罗尼。',
        '第三部分收尾句：世尊复告阿难陀与十方诸大菩萨摩诃萨，令一切众生于五蕴六道三界中安住无畏三摩地。',
      ];

      const llm = await startHeirloomMockLlm({
        handler(req, defaultRespond) {
          if (req.stage === 'zh-modern-batch') {
            const payload = extractBalancedJsonFromEnd(req.promptText);
            if (payload && Array.isArray(payload.items)) {
              const hasP3 = payload.items.some((it) => {
                const t = String(it.text || '');
                return (
                  t.includes('耆闍崛山中，與大苾芻眾萬二千人俱') ||
                  t.includes('曼荼羅壇場儀軌') ||
                  t.includes('恆河沙數諸大功德')
                );
              });
              if (hasP3) {
                const baseObj = JSON.parse(defaultRespond());
                for (const it of payload.items) {
                  const k = String(it.key);
                  const t = String(it.text || '');
                  if (!baseObj.translations?.[k]) continue;
                  if (t.includes('耆闍崛山中，與大苾芻眾萬二千人俱')) {
                    baseObj.translations[k] = `${SUB_MARKERS[0]}${baseObj.translations[k]}`;
                  } else if (t.includes('曼荼羅壇場儀軌')) {
                    baseObj.translations[k] = `${SUB_MARKERS[1]}${baseObj.translations[k]}`;
                  } else if (t.includes('恆河沙數諸大功德')) {
                    baseObj.translations[k] = `${baseObj.translations[k]}${SUB_MARKERS[2]}`;
                  }
                }
                return JSON.stringify(baseObj);
              }
            }
          }
          return defaultRespond();
        },
      });
      ctx.registerCleanup(() => llm.close());

      // Run 1 (Pass 1 crash after 26 zh-modern requests — must flush .partial/zh-modern/T20n1153.jsonl at unit 25!)
      llm.setCrashAfterRequests(26, { matchStages: ['zh-modern-batch', 'zh-modern-single'] });
      await runPythonScript(
        'colab/run_batch_scripture_translation.py',
        [
          '--input',
          inputJsonlGz,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0',
          '--log-dir',
          logDir,
          '--context-card-dir',
          ctxDir,
          '--repo-dir',
          REPO_ROOT,
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '1',
          '--stages',
          'zh-modern',
          '--sutra-ids',
          'T20n1153',
        ],
        { timeoutMs: 10000 },
      );

      const candidatePartials = [
        path.join(path.dirname(outDir), '.partial', 'zh-modern', 'T20n1153.jsonl'),
        path.join(outDir, '.partial', 'zh-modern', 'T20n1153.jsonl'),
      ];
      const partialFile = candidatePartials.find((p) => fs.existsSync(p));
      assert.ok(
        partialFile,
        `[F12] Intra-sutra checkpoint file missing after Pass 1 crash at 26 units: checked ${candidatePartials.join(', ')}`,
      );
      const partialLines = fs
        .readFileSync(partialFile, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      assert.ok(
        partialLines.length >= 25,
        `[F12] Expected >=25 checkpointed units in ${partialFile}, found ${partialLines.length}`,
      );

      // Run 2 (Resume cleanly with crash disabled)
      llm.setCrashAfterRequests(null);
      llm.resetRequests();
      const resumeRes = await runPythonScript(
        'colab/run_batch_scripture_translation.py',
        [
          '--input',
          inputJsonlGz,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0',
          '--log-dir',
          logDir,
          '--context-card-dir',
          ctxDir,
          '--repo-dir',
          REPO_ROOT,
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '1',
          '--stages',
          'zh-modern,en,world26',
          '--world-langs',
          'ja',
          '--sutra-ids',
          'T20n1153',
        ],
        { timeoutMs: 55000 },
      );
      assert.equal(
        resumeRes.code,
        0,
        `Resume run failed (code=${resumeRes.code}):\n${resumeRes.stderr}`,
      );

      // Verify Pass 1 skipped already-checkpointed units (fewer Pass 1 calls than total chunks!)
      const resumeZhReqs = llm.requests.filter(
        (r) => r.stage === 'zh-modern-batch' || r.stage === 'zh-modern-single',
      );
      assert.ok(
        resumeZhReqs.length < (rec.chunkPlan || []).length - 10,
        `[F12] Resume did not skip checkpointed Pass 1 units (made ${resumeZhReqs.length} zh-modern calls for ${(rec.chunkPlan || []).length} total chunks)`,
      );

      // Verify F04 proportional sentence-snapped ref slicing in Pass 3 (ja) prompts for p[3] sub-chunks.
      // Note: Pass 3 dispatches sub-chunks concurrently (`per_lang_workers >= 2`), so match each
      // sub-chunk deterministically by its `[Original Classical Chinese]` source text rather than
      // HTTP arrival order!
      const jaSubReqs = llm.requests.filter(
        (r) =>
          r.stage === 'world26' &&
          r.detectedLang === 'ja' &&
          r.promptText.includes('[Reference Modern Chinese]:'),
      );
      const jaSubWithP3 = jaSubReqs.filter(
        (r) =>
          r.promptText.includes('第一部分启首句') ||
          r.promptText.includes('第二部分中段句') ||
          r.promptText.includes('第三部分收尾句'),
      );
      assert.ok(
        jaSubWithP3.length >= 2,
        `[F04] Expected Pass 3 (ja) sub-chunk prompts carrying p[3] zh-modern ref slices, found ${jaSubWithP3.length}`,
      );
      const extractOrigAndRef = (promptText) => {
        const origM = /\[Original Classical Chinese\]:\n([\s\S]*?)(?:\n\n\[|$)/.exec(promptText);
        const refM = /\[Reference Modern Chinese\]:\n([\s\S]*?)(?:\n\n\[|\n\nOutput ONLY|$)/.exec(promptText);
        return { orig: origM ? origM[1] : '', ref: refM ? refM[1] : '' };
      };
      const jaSub0 = jaSubReqs.find((r) => extractOrigAndRef(r.promptText).orig.includes('耆闍崛山中，與大苾芻眾萬二千人俱'));
      const jaSubLast = jaSubReqs.find((r) => extractOrigAndRef(r.promptText).orig.includes('恆河沙數諸大功德'));
      assert.ok(jaSub0, '[F04] Missing Pass 3 (ja) request for p[3] opening sub-chunk');
      assert.ok(jaSubLast, '[F04] Missing Pass 3 (ja) request for p[3] closing sub-chunk');
      const ref0 = extractOrigAndRef(jaSub0.promptText).ref;
      const refLast = extractOrigAndRef(jaSubLast.promptText).ref;
      assert.ok(
        ref0.includes('第一部分启首句') && !ref0.includes('第三部分收尾句'),
        `[F04] Sub-chunk 0 Pass 3 ref slice missed opening sentence boundary or bled into closing slice:\n${ref0.slice(0, 600)}`,
      );
      assert.ok(
        refLast.includes('第三部分收尾句') && !refLast.includes('第一部分启首句'),
        `[F04] Final sub-chunk Pass 3 ref slice missed closing sentence boundary or bled into opening slice:\n${refLast.slice(0, 600)}`,
      );

      // Verify 1:1 paraIndex & verbatim passthroughs across zh-modern, en, ja
      for (const lang of ['zh-modern', 'en', 'ja']) {
        const doc = readGzipJson(path.join(outDir, lang, 'T', 'T20n1153.json.gz'));
        assert.equal(doc.paragraphs.length, giantDoc.paragraphs.length, `1:1 paraIndex mismatch in ${lang}`);
        assert.equal(doc.paragraphs[2][1], giantDoc.paragraphs[2][1], `raw_latin_dharani mutated in ${lang}`);
        const dIdx = giantDoc.paragraphs.findIndex(([k]) => k === 'd');
        assert.equal(doc.paragraphs[dIdx][1], giantDoc.paragraphs[dIdx][1], `kind==='d' mutated in ${lang}`);
      }

      // Hardened QA MUST pass 3/3
      const { res: qaRes, report: qaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '95.0',
      ]);
      assert.equal(
        qaRes.code,
        0,
        `Resumed giant sutra failed hardened QA:\n${qaRes.stdout}\n${qaRes.stderr}`,
      );
      assert.equal(qaReport.passedFiles, 3);
      assert.equal(qaReport.failedFiles, 0);
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-05: F03 x F05 x F15 x F17
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-05',
    tier: 3,
    area: 'A1',
    areas: ['A1', 'A2', 'A3', 'A6'],
    features: ['F03', 'F05', 'F15', 'F17'],
    title:
      "Lotus Ch. 26 (T09n0262) unmarked kind==='t' dharani full-stack cross-boundary: corpus prep -> phonetics -> QA verbatim enforcement -> both readers in Chromium",
    timeoutMs: 75000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-05');
      const { cbetaDir, inputJsonlGz, records, docs } = await prepareCorpusFixture(tmp, ['T09n0262']);
      const canonDoc = docs[0];
      const rec = records[0];

      // 1. Corpus prep classifies p[4] as unmarked_phonetic_dharani and NOT p[5] (numbered prose)
      const ptMap = rec.passthrough || rec.passthroughMap || {};
      assert.equal(
        ptMap['4'],
        'unmarked_phonetic_dharani',
        `[F13] Expected p[4] classified as unmarked_phonetic_dharani, got ${JSON.stringify(ptMap)}`,
      );
      assert.ok(
        !ptMap['5'],
        `[F13] Numbered prose p[5] MUST NOT be misclassified as passthrough: ${JSON.stringify(ptMap)}`,
      );

      // 2. Batch translation with --enable-dharani-phonetics --allow-llm-dharani-fallback
      const outDir = path.join(tmp, 'out');
      const logDir = path.join(tmp, 'logs');
      const ctxDir = path.join(tmp, 'ctx');
      const SEARCH_SENTINEL_TOKEN = 'anyemanyemamane';

      const llm = await startHeirloomMockLlm({
        handler(req, defaultRespond) {
          if (req.stage === 'dharani_reconstruct' && req.promptText.includes('安爾')) {
            return `oṃ ${SEARCH_SENTINEL_TOKEN} citte śānte mukte dhāraṇī svāhā`;
          }
          return defaultRespond();
        },
      });
      ctx.registerCleanup(() => llm.close());

      const batchRes = await runPythonScript(
        'colab/run_batch_scripture_translation.py',
        [
          '--input',
          inputJsonlGz,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0',
          '--log-dir',
          logDir,
          '--context-card-dir',
          ctxDir,
          '--repo-dir',
          REPO_ROOT,
          '--enable-dharani-phonetics',
          '--allow-llm-dharani-fallback',
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '1',
          '--stages',
          'zh-modern,en',
          '--sutra-ids',
          'T09n0262',
        ],
        { timeoutMs: 45000 },
      );
      assert.equal(
        batchRes.code,
        0,
        `Batch run on T09n0262 failed (code=${batchRes.code}):\n${batchRes.stderr}`,
      );

      const docEn = readGzipJson(path.join(outDir, 'en', 'T', 'T09n0262.json.gz'));
      assert.equal(
        docEn.paragraphs[4][0],
        't',
        'p[4] must preserve kind === "t"',
      );
      assert.equal(
        docEn.paragraphs[4][1].trim(),
        canonDoc.paragraphs[4][1].trim(),
        '[F03/A1] Unmarked kind==="t" dhāraṇī p[4] MUST remain verbatim!',
      );
      assert.notEqual(
        docEn.paragraphs[5][1].trim(),
        canonDoc.paragraphs[5][1].trim(),
        '[A1] Numbered prose p[5] MUST be translated, not passed through!',
      );

      const p4Phon = docEn.dharaniPhonetics?.['4'];
      assert.ok(
        p4Phon && p4Phon.paraIndex === 4 && p4Phon.sanskritIast && p4Phon.localScript,
        `[F03/F05] Missing or incomplete dharaniPhonetics['4'] on unmarked kind==='t' dhāraṇī: ${JSON.stringify(docEn.dharaniPhonetics)}`,
      );

      // 3. Hardened QA passes clean output AND rejects mutated unmarked dhāraṇī p[4]
      const { res: qaCleanRes } = await runQaAudit(outDir, cbetaDir, tmp, ['--min-score', '95.0']);
      assert.equal(qaCleanRes.code, 0, `Clean T09n0262 failed QA:\n${qaCleanRes.stdout}\n${qaCleanRes.stderr}`);

      const mutatedDir = path.join(tmp, 'mutated_out');
      const mutatedEn = structuredClone(docEn);
      mutatedEn.paragraphs[4] = ['t', 'This unmarked dharani was erroneously translated into English prose.'];
      writeTranslationsTree(mutatedDir, { version: '1.1.0', docsByLang: { en: [mutatedEn] } });
      const { res: qaMutRes, report: qaMutReport } = await runQaAudit(mutatedDir, cbetaDir, tmp, [
        '--min-score',
        '95.0',
      ]);
      assert.notEqual(
        qaMutRes.code,
        0,
        '[F15] Hardened QA MUST hard-fail when unmarked kind==="t" dhāraṇī p[4] is translated/mutated!',
      );
      assert.equal(qaMutReport.failedFiles, 1);

      // 4. Real Chromium UI: BOTH CanonTextView AND InlineOriginalTextPanel render phonetics card
      //    for unmarked kind==='t' p[4], match search on phonetic token, and include in 复制 copy!
      const manifest = readGzipJson(path.join(outDir, 'manifest.json.gz'));
      const searchToken = p4Phon.sanskritIast.split(/\s+/).find((w) => w.length >= 5) || SEARCH_SENTINEL_TOKEN;
      const browser = await ctx.getBrowserRuntime();

      const canonRes = await browser.renderComponentAndMeasure(
        'CanonTextView',
        {
          item: makeCanonCatalogItem(canonDoc),
          initialText: canonDoc,
          initialLanguage: 'en',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: docEn },
        },
        {
          searchQuery: searchToken,
        },
      );
      assertCleanBrowserDiagnostics(canonRes, 'CanonTextView');
      assert.ok(
        canonRes.phoneticsCards.some((c) => c.paraIndex === '4'),
        `[F17] CanonTextView failed to render dharaniPhonetics card for unmarked kind==='t' p[4] (and/or search '${searchToken}' filtered it out). Cards=${JSON.stringify(canonRes.phoneticsCards)}`,
      );

      const inlineSearchRes = await browser.renderComponentAndMeasure(
        'InlineOriginalTextPanel',
        {
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: 'en',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: docEn },
        },
        {
          searchQuery: searchToken,
        },
      );
      assertCleanBrowserDiagnostics(inlineSearchRes, 'InlineOriginalTextPanel');
      assert.ok(
        inlineSearchRes.phoneticsCards.some((c) => c.paraIndex === '4'),
        `[F17] InlineOriginalTextPanel failed to render/match unmarked kind==='t' p[4] phonetics for search '${searchToken}'`,
      );

      const inlineCopyRes = await browser.renderComponentAndMeasure(
        'InlineOriginalTextPanel',
        {
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: 'en',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: docEn },
        },
        {
          clickCopy: true,
        },
      );
      assert.ok(
        inlineCopyRes.clipboardLog.length >= 1,
        '[F17] Clicking 复制 in InlineOriginalTextPanel did not write to clipboard',
      );
      const copiedText = inlineCopyRes.clipboardLog[inlineCopyRes.clipboardLog.length - 1];
      assert.ok(
        copiedText.includes(p4Phon.sanskritIast) || copiedText.includes(p4Phon.localScript),
        `[F17] Clipboard copy output omitted unmarked kind==='t' dharaniPhonetics['4']:\n${copiedText.slice(0, 800)}`,
      );
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-06: F07 x F11 x F15
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-06',
    tier: 3,
    area: 'A3',
    areas: ['A3', 'A4'],
    features: ['F07', 'F11', 'F15'],
    title:
      'Doctrinal Glossary v3.0 x zh-modern vernacular purity (“...”, zero Trad/semi-classical/contradictions) x hardened QA doctrinal/Abrahamic regression catch',
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-06');

      // 1. F07: Public BUDDHIST_GLOSSARY & match_glossary_terms v3.0 verification
      const pyGlossary = await runPythonExpr(`
import json
import run_batch_scripture_translation as m

g = m.BUDDHIST_GLOSSARY
required_terms = [
    "金剛", "成就", "供養", "功德", "蓮華", "受持", "解脫", "合掌",
    "觀想", "念誦", "方便", "明王", "大悲", "道場", "本尊", "悉地",
    "五蘊", "六道", "三界", "恆河沙", "娑婆世界", "轉輪聖王",
    "三昧耶", "母陀羅尼", "阿難陀", "阿難",
]
present_keys = set()
zh_contradictions = []
for entry in g:
    if isinstance(entry, dict):
        k = entry.get("lzh") or entry.get("src") or ""
        present_keys.add(k)
    elif isinstance(entry, (tuple, list)) and len(entry) >= 2:
        k = entry[0]
        present_keys.add(k)
        # Check zh-modern gloss for parenthetical contradiction like "X（不要译为Y）" or duplicate glosses
        if isinstance(entry[1], dict):
            zm = str(entry[1].get("zh-modern", ""))
            if "不要译" in zm or "勿译" in zm or "不可译" in zm:
                zh_contradictions.append((k, zm))

missing = [t for t in required_terms if t not in present_keys]

# Longest-match & disambiguation checks via public match_glossary_terms
m_ananda = m.match_glossary_terms("爾時世尊告阿難陀言", "en")
m_samaya = m.match_glossary_terms("毘盧遮那如來為授母陀羅尼印三昧耶神通法品", "en")
m_samaya_zh = m.match_glossary_terms("毘盧遮那如來為授母陀羅尼印三昧耶神通法品", "zh-modern")
m_sichong_crime = m.match_glossary_terms("所有十惡、五逆、四重諸罪悉皆消滅", "en")
m_sichong_mandala = m.match_glossary_terms("依法繪製四重曼荼羅壇場", "en")
m_uk_abhis = m.match_glossary_terms("大灌頂光真言", "uk")
m_ar_abhis = m.match_glossary_terms("大灌頂光真言", "ar")
m_my_terms = m.match_glossary_terms("金剛菩薩解脫供養功德", "my")
m_vi_terms = m.match_glossary_terms("帝釋天主阿鼻地獄祇樹給孤獨園", "vi")

print(json.dumps({
    "count": len(g),
    "missing": missing,
    "zhContradictions": zh_contradictions,
    "mAnanda": m_ananda,
    "mSamaya": m_samaya,
    "mSamayaZh": m_samaya_zh,
    "mSichongCrime": m_sichong_crime,
    "mSichongMandala": m_sichong_mandala,
    "mUkAbhis": m_uk_abhis,
    "mArAbhis": m_ar_abhis,
    "mMyTerms": m_my_terms,
    "mViTerms": m_vi_terms,
}, ensure_ascii=False))
`);
      assert.equal(pyGlossary.code, 0, `Glossary v3.0 check failed: ${pyGlossary.stderr}`);
      const gRes = pyGlossary.json;
      assert.ok(gRes.count >= 170, `[F07] Expected Glossary v3.0 >=170 entries, got ${gRes.count}`);
      assert.deepEqual(gRes.missing, [], `[F07] Missing Wave 1 Glossary v3.0 terms: ${gRes.missing.join(', ')}`);
      assert.deepEqual(gRes.zhContradictions, [], `[F07] zh-modern glossary contradictions: ${JSON.stringify(gRes.zhContradictions)}`);
      // 阿難陀 must match before 阿難 (no duplicate partial 阿難 match)
      assert.ok(
        gRes.mAnanda.some(([src]) => src === '阿難陀') && !gRes.mAnanda.some(([src]) => src === '阿難'),
        `[F07] 阿難陀 must mask 阿難 via longest-match-first: ${JSON.stringify(gRes.mAnanda)}`,
      );
      // 三昧耶 -> samaya (NOT samādhi), 母陀羅尼 -> mātṛkā-dhāraṇī (NOT 母亲陀罗尼)
      assert.ok(
        gRes.mSamaya.some(([s, t]) => s === '三昧耶' && /samaya/i.test(t)),
        `[F07] 三昧耶 must map to samaya: ${JSON.stringify(gRes.mSamaya)}`,
      );
      assert.ok(
        !gRes.mSamaya.some(([s]) => s === '三昧'),
        `[F07] 三昧耶 span must mask shorter 三昧: ${JSON.stringify(gRes.mSamaya)}`,
      );
      assert.ok(
        !gRes.mSamayaZh.some(([, t]) => t.includes('母亲陀罗尼')),
        `[F07] 母陀羅尼 must never map to 母亲陀罗尼: ${JSON.stringify(gRes.mSamayaZh)}`,
      );
      // 四重 disambiguation: 四重曼荼羅 MUST NOT be glossed as pārājika/root offenses!
      assert.ok(
        !gRes.mSichongMandala.some(([, t]) => /p[āa]r[āa]jika|root offense|grave/i.test(t)),
        `[F07] 四重曼荼羅 falsely glossed as pārājika crime: ${JSON.stringify(gRes.mSichongMandala)}`,
      );
      assert.ok(
        gRes.mMyTerms.length >= 2,
        `[F07] Expected Burmese native canonical glossary terms populated, got ${JSON.stringify(gRes.mMyTerms)}`,
      );
      // Zero English phrase bleed in Vietnamese glossary
      for (const [, val] of gRes.mViTerms) {
        assert.ok(
          !/Lord of the Devas|Av[īi]ci hell|Jeta's Grove/i.test(val),
          `[F07] Raw English phrase leaked into Vietnamese glossary: ${val}`,
        );
      }

      // 2. End-to-end batch translation on T19n1002 into zh-modern, en, uk, ar + QA pass
      const { cbetaDir, inputJsonlGz, docs } = await prepareCorpusFixture(tmp, ['T19n1002']);
      const canonDoc = docs[0];
      const outDir = path.join(tmp, 'out');
      const llm = await startHeirloomMockLlm();
      ctx.registerCleanup(() => llm.close());

      const batchRes = await runPythonScript(
        'colab/run_batch_scripture_translation.py',
        [
          '--input',
          inputJsonlGz,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0',
          '--log-dir',
          path.join(tmp, 'logs'),
          '--repo-dir',
          REPO_ROOT,
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '1',
          '--stages',
          'zh-modern,en,world26',
          '--world-langs',
          'uk,ar',
          '--sutra-ids',
          'T19n1002',
        ],
        { timeoutMs: 45000 },
      );
      assert.equal(batchRes.code, 0, `Batch translation on T19n1002 failed:\n${batchRes.stderr}`);
      const { res: cleanQaRes } = await runQaAudit(outDir, cbetaDir, tmp, ['--min-score', '95.0']);
      assert.equal(cleanQaRes.code, 0, `Clean T19n1002 failed QA:\n${cleanQaRes.stdout}\n${cleanQaRes.stderr}`);

      // 3. F11 x F15: Hardened QA catches doctrinal, Abrahamic, and zh-modern vernacular regressions
      const badDir = path.join(tmp, 'bad_doctrinal');
      const badCanonDir = path.join(tmp, 'bad_canon');
      const cases = [
        {
          id: 'T19n9101',
          lang: 'en',
          mutate: (d) => {
            // 三昧耶 wrongly rendered as samādhi without samaya
            d.paragraphs[3] = [
              't',
              'The Tathagata Vairocana taught the supreme mātṛkā-dhāraṇī seal and samādhi spiritual method (from the Amoghapāśa Sūtra), extinguishing all ten unwholesome deeds, five heinous offenses, and four grave offenses (Tang gloss explaining ritual sand blessing).',
            ];
          },
          label: 'en 三昧耶->samādhi doctrinal error',
        },
        {
          id: 'T19n9102',
          lang: 'zh-modern',
          mutate: (d) => {
            // 母陀羅尼 wrongly rendered as 母亲陀罗尼
            d.paragraphs[3] = [
              't',
              '毗卢遮那如来为了传授母亲陀罗尼印与三昧耶神通法品而列为第一（原注：出自不空罥索经第二十八卷），能够彻底消除过去一切十恶、五逆与四重根本戒罪（原注：唐言小柏汁，如法加持土沙散在亡者尸骸上）。',
            ];
          },
          label: 'zh-modern 母陀羅尼->母亲陀罗尼 doctrinal error',
        },
        {
          id: 'T19n9103',
          lang: 'uk',
          mutate: (d) => {
            // Ukrainian Christian Помазання
            d.paragraphs[3] = ['t', `${d.paragraphs[3][1]} Помазання світлом очищує кармічні перешкоди.`];
          },
          label: 'uk Christian Помазання Abrahamic regression',
        },
        {
          id: 'T19n9104',
          lang: 'ar',
          mutate: (d) => {
            // Arabic Christian التكريس
            d.paragraphs[3] = ['t', `${d.paragraphs[3][1]} وبقوة التكريس النوراني تزول العوائق.`];
          },
          label: 'ar Christian التكريس Abrahamic regression',
        },
        {
          id: 'T19n9105',
          lang: 'zh-modern',
          mutate: (d) => {
            // Semi-classical echo + expanded Traditional-only characters (禪壇葉樹臺樓閣)
            d.paragraphs[3] = [
              't',
              '云何如是？是故当知，若复有人白佛言：何以故咸皆寻即便得禪壇葉樹臺樓閣清净功德（原注：出自密教经典）（原注：如法加持土沙散于亡者尸骸之上）。',
            ];
          },
          label: 'zh-modern semi-classical echo + Trad-only chars',
        },
      ];

      const badCanonDocs = cases.map((c) => ({ ...canonDoc, id: c.id }));
      const { cbetaDir: badCbetaDir } = writeCbetaFixtureDir(badCanonDir, badCanonDocs);
      const docsByLang = {};
      for (let i = 0; i < cases.length; i += 1) {
        const c = cases[i];
        const tdoc = makeValidTranslationDoc(badCanonDocs[i], c.lang);
        c.mutate(tdoc);
        if (!docsByLang[c.lang]) docsByLang[c.lang] = [];
        docsByLang[c.lang].push(tdoc);
      }
      writeTranslationsTree(badDir, { version: '1.1.0', docsByLang });

      const { res: badQaRes, report: badQaReport } = await runQaAudit(badDir, badCbetaDir, tmp, [
        '--min-score',
        '95.0',
      ]);
      assert.notEqual(badQaRes.code, 0, '[F11/F15] Hardened QA MUST reject doctrinal/Abrahamic/zh-modern regressions');
      for (const c of cases) {
        const r = badQaReport.results.find((x) => x.id === c.id && x.lang === c.lang);
        assert.ok(
          r && (r.status === 'FAIL' || r.qaScore < 95.0 || r.hardErrors.length > 0),
          `[F11/F15] Hardened QA missed regression '${c.label}': ${JSON.stringify(r)}`,
        );
      }
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-07: F08 x F12 x F15
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-07',
    tier: 3,
    area: 'A3',
    areas: ['A3', 'A4'],
    features: ['F08', 'F12', 'F15'],
    title:
      'Hard-fail-first queue ordering x --strip-safe-markdown-first zero-LLM cleaner x QA --write-scores re-certification',
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-07');
      const { cbetaDir, inputJsonlGz, docs } = await prepareCorpusFixture(tmp, [
        'T12n0366',
        'T19n1002',
        'T08n0251',
        'T13n0412',
      ]);
      const byId = Object.fromEntries(docs.map((d) => [d.id, d]));
      const outDir = path.join(tmp, 'out');

      // Seed 4 existing `en` files:
      // 1. T19n1002: Clean (qaScore: 100.0) -> MUST be untouched (0 LLM calls)
      const cleanT19n1002 = makeValidTranslationDoc(byId.T19n1002, 'en', { qaScore: 100.0 });
      // 2. T08n0251: Markdown-only defect (*prajñāpāramitā*, **bodhisattva**), ZERO non-markdown defects -> cleaned with 0 LLM calls!
      const mdOnlyT08n0251 = makeValidTranslationDoc(byId.T08n0251, 'en', { qaScore: 92.0 });
      mdOnlyT08n0251.paragraphs[2] = [
        't',
        mdOnlyT08n0251.paragraphs[2][1].replace('prajñāpāramitā', '*prajñāpāramitā*') +
          ' Thus **bodhisattva** wisdom is spotless.',
      ];
      // 3. T12n0366: Soft-warning file (score 86.0, needs retranslation AFTER hard-fail T13n0412 even though listed FIRST!)
      const softWarnT12n0366 = makeValidTranslationDoc(byId.T12n0366, 'en', { qaScore: 86.0 });
      // 4. T13n0412: Hard-failing file (score 74.0: sinners x3 + flattened gāthā + markdown) -> MUST be queued FIRST!
      const hardFailT13n0412 = makeValidTranslationDoc(byId.T13n0412, 'en', { qaScore: 74.0 });
      hardFailT13n0412.paragraphs[2] = [
        't',
        'Thus have I heard: all *sinners* and wicked *sinners* among sentient **sinners** heard the Buddha teaching in Trāyastriṃśa heaven.',
      ];
      hardFailT13n0412.paragraphs[4] = [
        't',
        'Now I praise Kṣitigarbha with immeasurable power and whoever hears his name attains liberation and extinguishes karmic obstacles.',
      ];

      writeTranslationsTree(outDir, {
        version: '1.0.0',
        docsByLang: { en: [softWarnT12n0366, cleanT19n1002, mdOnlyT08n0251, hardFailT13n0412] },
      });

      const llm = await startHeirloomMockLlm();
      ctx.registerCleanup(() => llm.close());

      // Deliberately list soft-warn T12n0366 FIRST and hard-fail T13n0412 LAST to prove hard-fail-first queue sorting!
      const batchRes = await runPythonScript(
        'colab/run_batch_scripture_translation.py',
        [
          '--input',
          inputJsonlGz,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0',
          '--log-dir',
          path.join(tmp, 'logs'),
          '--repo-dir',
          REPO_ROOT,
          '--retranslate-defects',
          '--min-existing-qa-score',
          '99.0',
          '--strip-safe-markdown-first',
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '1',
          '--stages',
          'en',
          '--sutra-ids',
          'T12n0366,T19n1002,T08n0251,T13n0412',
        ],
        { timeoutMs: 45000 },
      );
      assert.equal(
        batchRes.code,
        0,
        `[F12] --strip-safe-markdown-first + --retranslate-defects CLI failed (code=${batchRes.code}):\n${batchRes.stderr}`,
      );

      // 1. Clean T19n1002 untouched (0 LLM calls)
      const t191002Calls = llm.requests.filter(
        (r) => r.promptText.includes('大灌頂光真言') || r.promptText.includes('毘盧遮那如來為授母陀羅尼'),
      );
      assert.equal(t191002Calls.length, 0, `[F12] Clean en/T19n1002 should NOT be retranslated (got ${t191002Calls.length} LLM calls)`);

      // 2. Markdown-only T08n0251 cleaned deterministically with ZERO LLM calls!
      const t080251Calls = llm.requests.filter(
        (r) => r.promptText.includes('般若波羅蜜多心經') || r.promptText.includes('照見五蘊皆空'),
      );
      assert.equal(
        t080251Calls.length,
        0,
        `[F12] --strip-safe-markdown-first MUST clean markdown-only en/T08n0251 with 0 LLM calls, got ${t080251Calls.length}`,
      );
      const cleanedHeart = readGzipJson(path.join(outDir, 'en', 'T', 'T08n0251.json.gz'));
      assert.ok(
        !cleanedHeart.paragraphs[2][1].includes('*prajñāpāramitā*') &&
          !cleanedHeart.paragraphs[2][1].includes('**bodhisattva**'),
        `[F12] Markdown was not stripped from en/T08n0251: ${cleanedHeart.paragraphs[2][1]}`,
      );

      // 3. Hard-fail-first queue ordering: T13n0412 MUST arrive before soft-warn T12n0366!
      const firstT13Idx = llm.requests.findIndex(
        (r) => r.promptText.includes('地藏菩薩') || r.promptText.includes('忉利天'),
      );
      const firstT12Idx = llm.requests.findIndex(
        (r) => r.promptText.includes('舍衛國') || r.promptText.includes('阿彌陀經'),
      );
      assert.ok(firstT13Idx >= 0, '[F12] Hard-fail en/T13n0412 was not retranslated!');
      assert.ok(firstT12Idx >= 0, '[F12] Soft-warn en/T12n0366 was not retranslated!');
      assert.ok(
        firstT13Idx < firstT12Idx,
        `[F12] Hard-fail-first queue ordering violated: hard-fail T13n0412 first call (#${firstT13Idx}) came AFTER soft-warn T12n0366 (#${firstT12Idx})`,
      );

      // 4. Hardened QA --write-scores re-certifies all 4 files to PASS and persists qaScore!
      const { res: qaRes, report: qaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '95.0',
        '--write-scores',
      ]);
      assert.equal(qaRes.code, 0, `Post-repair QA --write-scores failed:\n${qaRes.stdout}\n${qaRes.stderr}`);
      assert.equal(qaReport.passedFiles, 4);
      assert.equal(qaReport.failedFiles, 0);
      for (const cid of ['T12n0366', 'T19n1002', 'T08n0251', 'T13n0412']) {
        const certified = readGzipJson(path.join(outDir, 'en', 'T', `${cid}.json.gz`));
        assert.ok(
          typeof certified.qaScore === 'number' && certified.qaScore >= 95.0,
          `[F15] --write-scores did not persist qaScore >= 95.0 on en/${cid}: got ${certified.qaScore}`,
        );
      }
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-08: F08 x F15 x F17
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-08',
    tier: 3,
    area: 'A3',
    areas: ['A3', 'A4', 'A6'],
    features: ['F08', 'F15', 'F17'],
    title:
      'Gatha isGatha=True single-unit routing x QA short-gatha (s_len>=20) & line-count ratio x real Chromium white-space: pre-line & multi-line height',
    timeoutMs: 75000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-08');
      const { cbetaDir, inputJsonlGz, docs } = await prepareCorpusFixture(tmp, ['T13n0412']);
      const canonDoc = docs[0];
      const outDir = path.join(tmp, 'out');

      const llm = await startHeirloomMockLlm();
      ctx.registerCleanup(() => llm.close());

      const batchRes = await runPythonScript(
        'colab/run_batch_scripture_translation.py',
        [
          '--input',
          inputJsonlGz,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0',
          '--log-dir',
          path.join(tmp, 'logs'),
          '--repo-dir',
          REPO_ROOT,
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '1',
          '--stages',
          'zh-modern,en',
          '--sutra-ids',
          'T13n0412',
        ],
        { timeoutMs: 45000 },
      );
      assert.equal(batchRes.code, 0, `Batch translation on T13n0412 failed:\n${batchRes.stderr}`);

      // 1. F08: Verify isGatha=True gāthā paragraph (p[4] in gathaIndices) bypassed zh-modern JSON batch
      //    and routed directly to single-unit mode!
      const batchCallsWithGatha = llm.requests.filter(
        (r) => r.stage === 'zh-modern-batch' && r.promptText.includes('我今說地藏'),
      );
      assert.equal(
        batchCallsWithGatha.length,
        0,
        `[F08] isGatha=True paragraph p[4] ('我今說地藏') was lumped into JSON zh-modern-batch instead of routing directly to single-unit mode!`,
      );
      const singleCallsWithGatha = llm.requests.filter(
        (r) => r.stage === 'zh-modern-single' && r.promptText.includes('我今說地藏'),
      );
      assert.ok(
        singleCallsWithGatha.length >= 1,
        `[F08] Expected >=1 zh-modern-single request for T13n0412 gāthā p[4], got ${singleCallsWithGatha.length}`,
      );

      const docEn = readGzipJson(path.join(outDir, 'en', 'T', 'T13n0412.json.gz'));
      assert.ok(docEn.paragraphs[4][1].split('\n').length >= 4, 'Translated 4-line gāthā p[4] lost line breaks');
      assert.ok(docEn.paragraphs[5][1].split('\n').length >= 2, 'Translated short 2-line gāthā p[5] lost line breaks');

      // 2. F15: Clean passes QA; flattened short 3-line gāthā (s_len=23 >= 20) & broken verse line-count ratio (2/6 lines) caught!
      const { res: cleanQaRes } = await runQaAudit(outDir, cbetaDir, tmp, ['--min-score', '95.0']);
      assert.equal(cleanQaRes.code, 0, `Clean gāthā output failed QA:\n${cleanQaRes.stdout}\n${cleanQaRes.stderr}`);

      const shortGathaCanon = {
        ...canonDoc,
        id: 'T13n9801',
        paragraphs: canonDoc.paragraphs.map((p, idx) =>
          idx === 5
            ? ['t', '地藏大悲心，\n誓度苦眾生，\n永離三惡道。'] // 3-line 20-char short gāthā (s_len >= 20)
            : idx === 4
              ? [
                  't',
                  '我今說地藏，威神不可測。\n若有善男子，聞名悉解脫。\n瞻禮及供養，罪障皆消滅。\n諸天常守護，永離諸惡道。\n常修慈悲心，廣度諸含靈。\n速證菩提果，利樂無量眾。\n十方諸佛讚，功德不可量。\n合掌生恭敬，永離三途苦。\n清淨持戒行，般若常現前。\n受持此真言，業障悉清淨。\n普願法界眾，同登解脫岸。\n信受而奉行，皆成無上道。',
                ] // 12-line gāthā for unambiguous line-count ratio check
              : [...p],
        ),
      };
      const ratioCanon = { ...shortGathaCanon, id: 'T13n9802' };
      const { cbetaDir: gathaCbetaDir } = writeCbetaFixtureDir(path.join(tmp, 'gatha_canon'), [
        shortGathaCanon,
        ratioCanon,
      ]);
      const flatShortDoc = makeValidTranslationDoc(shortGathaCanon, 'en');
      flatShortDoc.paragraphs[5] = ['t', flatShortDoc.paragraphs[5][1].replace(/\n+/g, ' ')]; // 1/3 lines flattened
      const badRatioDoc = makeValidTranslationDoc(ratioCanon, 'en');
      const lines12 = badRatioDoc.paragraphs[4][1].split('\n');
      badRatioDoc.paragraphs[4] = [
        't',
        `${lines12.slice(0, 6).join(' ')}\n${lines12.slice(6).join(' ')}`, // collapsed 12 lines -> 2 lines (ratio 0.167)
      ];

      const flatShortDir = path.join(tmp, 'flat_short');
      writeTranslationsTree(flatShortDir, {
        version: '1.1.0',
        docsByLang: { en: [flatShortDoc, badRatioDoc] },
      });
      const { report: flatShortReport } = await runQaAudit(flatShortDir, gathaCbetaDir, tmp, [
        '--min-score',
        '98.0',
      ]);
      const shortRes = flatShortReport.results.find((r) => r.id === 'T13n9801');
      const ratioRes = flatShortReport.results.find((r) => r.id === 'T13n9802');
      assert.ok(
        shortRes && (shortRes.warnings.some((w) => /GATHA/i.test(w)) || shortRes.hardErrors.some((e) => /GATHA/i.test(e))),
        `[F15] Hardened QA failed to flag flattened short gāthā (s_len>=20, 1/3 lines): ${JSON.stringify(shortRes)}`,
      );
      assert.ok(
        ratioRes && (ratioRes.warnings.some((w) => /GATHA/i.test(w)) || ratioRes.hardErrors.some((e) => /GATHA/i.test(e))),
        `[F15 Contract 2B #9] Hardened QA failed to flag collapsed verse line-count ratio (2/12 lines = 0.167): ${JSON.stringify(ratioRes)}`,
      );

      // 3. F17: Real Chromium CSS white-space: pre-line & multi-line gāthā height in Pure & Bilingual CanonTextView
      const manifest = readGzipJson(path.join(outDir, 'manifest.json.gz'));
      const browser = await ctx.getBrowserRuntime();

      const pureRes = await browser.renderComponentAndMeasure(
        'CanonTextView',
        {
          item: makeCanonCatalogItem(canonDoc),
          initialText: canonDoc,
          initialLanguage: 'en',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: docEn },
        },
        { measureSelectors: ['.canon-text-body p'] },
      );
      assertCleanBrowserDiagnostics(pureRes, 'CanonTextView pure');
      const pureParas = pureRes.measurements['.canon-text-body p'].items;
      const pureGatha = pureParas.find((p) => p.dataParaIdx === '4');
      const pureSingleLine = pureParas.find((p) => p.dataParaIdx === '3');
      assert.ok(pureGatha && pureSingleLine, 'Could not find p[4] gāthā and p[3] control in pure CanonTextView');
      assert.equal(
        pureGatha.whiteSpace,
        'pre-line',
        `[F17] Pure CanonTextView .canon-text-body p must compute white-space: pre-line, got '${pureGatha.whiteSpace}'`,
      );
      assert.ok(
        pureGatha.height >= pureSingleLine.height * 2.2,
        `[F17] Pure CanonTextView 4-line gāthā height (${pureGatha.height}px) did not render multi-line vs 1-line control (${pureSingleLine.height}px)`,
      );

      const biRes = await browser.renderComponentAndMeasure(
        'CanonTextView',
        {
          item: makeCanonCatalogItem(canonDoc),
          initialText: canonDoc,
          initialLanguage: 'en',
          initialBilingual: true,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: docEn },
        },
        { measureSelectors: ['.scripture-bilingual-col.is-orig p', '.scripture-bilingual-col.is-trans p'] },
      );
      assertCleanBrowserDiagnostics(biRes, 'CanonTextView bilingual');
      const origCols = biRes.measurements['.scripture-bilingual-col.is-orig p'].items;
      const transCols = biRes.measurements['.scripture-bilingual-col.is-trans p'].items;
      assert.ok(origCols.length >= 4 && transCols.length >= 4);
      for (const col of [...origCols, ...transCols]) {
        assert.equal(
          col.whiteSpace,
          'pre-line',
          `[F17] Bilingual .scripture-bilingual-col p must compute white-space: pre-line, got '${col.whiteSpace}'`,
        );
      }
      // Verify 4-line gāthā row renders visibly taller than 1-line cue row in bilingual trans column
      const biGathaTrans = transCols.find((p) => p.text.includes(docEn.paragraphs[4][1].split('\n')[0]));
      const biCueTrans = transCols.find((p) => p.text.includes(docEn.paragraphs[3][1].slice(0, 20)));
      assert.ok(biGathaTrans && biCueTrans, 'Missing gāthā/cue paragraphs in bilingual trans column');
      assert.ok(
        biGathaTrans.height >= biCueTrans.height * 2.0,
        `[F17] Bilingual 4-line gāthā height (${biGathaTrans.height}px) not multi-line vs 1-line control (${biCueTrans.height}px)`,
      );
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-09: F08 x F09 x F14
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-09',
    tier: 3,
    area: 'A4',
    areas: ['A4'],
    features: ['F08', 'F09', 'F14'],
    title:
      'Higher-tier GPU VRAM routing (15.36/24/40/80/96 GB avoiding Hy-MT3-Q4_K_M) x MITRA multi-target & Dharmamitra prompt alignment (_italic_ stripped) x sampling params (min_p:0.05, top_k:40, repeat_last_n:128)',
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-09');

      // 1. F14: Verify select_model_plan across T4/L4/A100-40/H100-80/G4-96 avoids Hy-MT3-Q4_K_M
      const pyPlans = await runPythonExpr(`
import json
import run_batch_scripture_translation as m

results = {}
for vram in (15.36, 24.0, 40.0, 80.0, 96.0):
    plan = m.select_model_plan(vram)
    summary = {}
    for k, cfg in plan.items():
        summary[k] = {
            "name": getattr(cfg, "name", str(cfg)),
            "gguf": getattr(cfg, "gguf_filename", getattr(cfg, "filename", "")),
            "repo": getattr(cfg, "hf_repo", getattr(cfg, "repo_id", "")),
        }
    results[str(vram)] = summary
print(json.dumps(results, ensure_ascii=False))
`);
      assert.equal(pyPlans.code, 0, `select_model_plan probe failed: ${pyPlans.stderr}`);
      for (const vram of ['15.36', '24.0', '40.0', '80.0', '96.0']) {
        const plan = pyPlans.json[vram];
        assert.ok(plan && plan.world26 && plan.en, `Missing stage configs for VRAM ${vram}`);
        const worldText = JSON.stringify(plan.world26);
        assert.ok(
          !/hy[-_]?mt3.*q4_k_m/i.test(worldText),
          `[F14] VRAM ${vram} GB Pass 3 routed to broken Hy-MT3-Q4_K_M: ${worldText}`,
        );
        assert.match(
          JSON.stringify(plan.en),
          /mitra.*q8_0/i,
          `[F09/F14] VRAM ${vram} GB Pass 2 must route to lossless Mitra Q8_0: ${JSON.stringify(plan.en)}`,
        );
      }

      // 2. F09: Verify MITRA multi-target CLI routing flag exists on --help
      const helpRes = await runPythonScript('colab/run_batch_scripture_translation.py', ['--help']);
      assert.equal(helpRes.code, 0);
      const mitraFlagMatch = /(--mitra-[a-z0-9-]+)/i.exec(helpRes.stdout);
      assert.ok(
        mitraFlagMatch,
        `[F09] Missing MITRA multi-target CLI routing flag (e.g. --mitra-world-langs / --mitra-langs) in run_batch_scripture_translation.py --help`,
      );
      const mitraFlag = mitraFlagMatch[1];
      const flagTakesArg = new RegExp(`${mitraFlag}\\s+[A-Z_]`, 'i').test(helpRes.stdout);

      // 3. F08 x F09: Live HTTP wire test for Dharmamitra prompt alignment, _italic_ stripping,
      //    Mitra multi-target routing (`ja,bo`), and sampling params (`min_p:0.05, top_k:40, repeat_last_n:128`)
      const { inputJsonlGz } = await prepareCorpusFixture(tmp, ['T08n0251']);
      const outDir = path.join(tmp, 'out');
      const llm = await startHeirloomMockLlm();
      ctx.registerCleanup(() => llm.close());

      // Inject _italic_ markdown on first Pass 2 (en) prose request to test F09 sanitizer stripping
      llm.enqueueFault(
        (req) => req.stage === 'mitra' && req.detectedLang === 'en' && req.promptText.includes('觀自在菩薩'),
        () =>
          'When Bodhisattva Avalokiteśvara deeply practiced _prajñāpāramitā_, he perceived that the *five aggregates* are completely empty and overcame every form of suffering and affliction.',
      );

      const cliArgs = [
        '--input',
        inputJsonlGz,
        '--out-dir',
        outDir,
        '--version',
        '1.1.0',
        '--log-dir',
        path.join(tmp, 'logs'),
        '--repo-dir',
        REPO_ROOT,
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '1',
        '--stages',
        'zh-modern,en,world26',
        '--world-langs',
        'ja,bo',
        '--sutra-ids',
        'T08n0251',
        mitraFlag,
        ...(flagTakesArg ? ['ja,bo'] : []),
      ];
      const batchRes = await runPythonScript('colab/run_batch_scripture_translation.py', cliArgs, {
        timeoutMs: 45000,
      });
      assert.equal(batchRes.code, 0, `MITRA multi-target batch run failed:\n${batchRes.stderr}`);

      // Verify Dharmamitra prompt format on Pass 2 (`en`)
      const enReqs = llm.requests.filter((r) => r.stage === 'mitra' && r.detectedLang === 'en');
      assert.ok(enReqs.length >= 1, 'Expected >=1 Mitra Pass 2 (en) request');
      assert.ok(
        enReqs.some((r) => /Means in English:|Here is a section of reference translations/i.test(r.promptText)),
        `[F09] Pass 2 (en) prompt not aligned to Dharmamitra reference format:\n${enReqs[0].promptText.slice(0, 600)}`,
      );

      // Verify _italic_ markdown stripped from en output
      const docEn = readGzipJson(path.join(outDir, 'en', 'T', 'T08n0251.json.gz'));
      assert.ok(
        !docEn.paragraphs[2][1].includes('_prajñāpāramitā_'),
        `[F09] Underscore italic markdown '_prajñāpāramitā_' was not stripped from Pass 2 output: ${docEn.paragraphs[2][1]}`,
      );

      // Verify Mitra multi-target routing sent ja/bo via Mitra prompt format
      const mitraMultiReqs = llm.requests.filter(
        (r) => r.stage === 'mitra' && (r.detectedLang === 'ja' || r.detectedLang === 'bo'),
      );
      assert.ok(
        mitraMultiReqs.length >= 2,
        `[F09] Expected ja/bo routed through Mitra prompt with ${mitraFlag}, got ${mitraMultiReqs.length} Mitra multi-target requests`,
      );

      // Verify F08 sampling parameters on translation payloads (`min_p: 0.05`, `top_k: 40`, `repeat_last_n: 128`)
      const transReqs = llm.requests.filter(
        (r) => r.stage !== 'step0' && r.stage !== 'dharani_reconstruct',
      );
      assert.ok(transReqs.length >= 4);
      for (const req of transReqs) {
        assert.equal(
          req.min_p,
          0.05,
          `[F08] Expected min_p=0.05 on ${req.stage}/${req.detectedLang}, got ${req.min_p}`,
        );
        assert.equal(
          req.top_k,
          40,
          `[F08] Expected top_k=40 on ${req.stage}/${req.detectedLang}, got ${req.top_k}`,
        );
        assert.equal(
          req.repeat_last_n,
          128,
          `[F08] Expected repeat_last_n=128 on ${req.stage}/${req.detectedLang}, got ${req.repeat_last_n}`,
        );
      }
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-10: F03 x F05 x F13
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-10',
    tier: 3,
    area: 'A1',
    areas: ['A1', 'A2', 'A5'],
    features: ['F03', 'F05', 'F13'],
    title:
      'Post-ce767a3 prepare_translation_corpus.py (real --repo-root) -> authoritative dharani index & matcher across Wave 1 curated sutras (T19n1002, T08n0251, T21n1252a, T12n0366)',
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-10');

      // Confirm deleted post-ce767a3 legacy files do NOT exist
      assert.ok(
        !fs.existsSync(path.join(REPO_ROOT, 'public/corpus/shard-curated.json')),
        'Unexpected legacy public/corpus/shard-curated.json',
      );
      assert.ok(
        !fs.existsSync(path.join(REPO_ROOT, 'src/data/kosa-generated/citationCheck.ts')),
        'Unexpected legacy src/data/kosa-generated/citationCheck.ts',
      );

      // Include 4 curated Wave 1 sutras + 1 non-Mikkyō dharani>0 sutra + 1 non-dharani sutra
      const nonMikkyoDharaniDoc = {
        id: 'T14n0998',
        collection: 'T',
        vol: 'T14',
        title: '測試非密教含咒經',
        byline: '唐譯',
        dharani: 1,
        paragraphs: [
          ['h', '測試非密教含咒經'],
          ['t', '爾時世尊說此清淨法門。'],
          ['d', '唵麼抳鉢訥銘吽'],
        ],
      };
      const plainSutraDoc = {
        id: 'T01n0098',
        collection: 'T',
        vol: 'T01',
        title: '測試普通阿含經',
        byline: '姚秦譯',
        dharani: 0,
        paragraphs: [
          ['h', '測試普通阿含經'],
          ['t', '如是我聞：一時佛住舍衛國，為諸比丘說四聖諦法。'],
        ],
      };

      const { prepDir, inputJsonlGz, inputManifest, records } = await prepareCorpusFixture(tmp, [
        plainSutraDoc,
        nonMikkyoDharaniDoc,
        'T19n1002',
        'T08n0251',
        'T21n1252a',
        'T12n0366',
      ]);

      // Safety invariant: prepare_translation_corpus.py MUST NEVER write manifest.json.gz
      assert.ok(
        !fs.existsSync(path.join(prepDir, 'manifest.json.gz')),
        '[F13] prepare_translation_corpus.py must NOT write manifest.json.gz into staging dir',
      );
      assert.equal(inputManifest.targetLanguages.length, 28, 'Expected exact 28 targetLanguages');
      assert.equal(
        inputManifest.outputSha256,
        sha256File(inputJsonlGz),
        'translations-input-manifest.json outputSha256 mismatch',
      );

      // Curated Wave 1 sutras MUST land in curated priority tiers (non-empty P1a/P1b) BEFORE plain T01n0098
      const recById = Object.fromEntries(records.map((r) => [r.id, r]));
      for (const cid of ['T19n1002', 'T08n0251', 'T21n1252a', 'T12n0366']) {
        assert.ok(recById[cid], `[F13] Curated Wave 1 sutra ${cid} missing from prepared corpus`);
      }
      assert.ok(recById.T14n0998, '[F13] Non-Mikkyō sutra with dharani>0 (T14n0998) must be selected');
      const hasCuratedTier = ['T19n1002', 'T08n0251', 'T21n1252a', 'T12n0366'].every(
        (cid) =>
          String(recById[cid].tier || '').startsWith('P1') ||
          String(recById[cid].tierBand || '').includes('curated') ||
          (recById[cid].priorityRank ?? 999) < (recById.T01n0098?.priorityRank ?? 9999),
      );
      assert.ok(
        hasCuratedTier,
        `[F13] Post-ce767a3 curated Wave 1 sutras were not prioritized from src/data/corpus/*.ts + firstScreenCorpus.ts: ${JSON.stringify(
          records.map((r) => ({ id: r.id, tier: r.tier, rank: r.priorityRank, reasons: r.selectionReasons })),
        )}`,
      );

      // Feed emitted translations-input-v1.jsonl.gz directly into authoritative dharani_phonetics index + matcher
      const pyMatch = await runPythonExpr(
        `
import gzip, json, pathlib, sys
import dharani_phonetics as dp

cfg = json.loads(sys.stdin.read())
repo = pathlib.Path(cfg["repo"])
jsonl_gz = pathlib.Path(cfg["jsonlGz"])
idx = dp.build_sanskrit_dharani_index(repo)

# Verify shard-tier5-silkroad-pali.json is indexed (F05)
idx_dump = json.dumps(idx, ensure_ascii=False, default=list)
has_silkroad = ("silkroad" in idx_dump) or ("db29-sc-" in idx_dump)

matched = {}
with gzip.open(jsonl_gz, "rt", encoding="utf-8") as fh:
    for line in fh:
        rec = json.loads(line)
        cid = rec["id"]
        if cid in ("T19n1002", "T08n0251", "T21n1252a", "T12n0366"):
            phon = dp.build_dharani_phonetics_for_doc(
                cid, rec["paragraphs"], "en", idx, title_zh=rec.get("title", "")
            )
            matched[cid] = phon

print(json.dumps({"hasSilkroadPali": has_silkroad, "matched": matched}, ensure_ascii=False))
`,
        { inputJson: { repo: REPO_ROOT, jsonlGz: inputJsonlGz }, timeoutMs: 30000 },
      );
      assert.equal(pyMatch.code, 0, `Authoritative index/match probe failed: ${pyMatch.stderr}`);
      assert.ok(
        pyMatch.json.hasSilkroadPali,
        '[F05] build_sanskrit_dharani_index() did not index public/corpus/shard-tier5-silkroad-pali.json!',
      );
      for (const cid of ['T19n1002', 'T08n0251', 'T21n1252a', 'T12n0366']) {
        const entries = Object.values(pyMatch.json.matched[cid] || {});
        assert.ok(entries.length >= 1, `[F05] Zero dharaniPhonetics emitted for ${cid}`);
        const first = entries[0];
        assert.ok(
          first.sanskritIast &&
            first.source !== 'unmatched_chinese_only' &&
            first.source !== 'llm_reconstructed_provisional',
          `[F05] ${cid} did not match authoritatively: ${JSON.stringify(first)}`,
        );
      }
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-11: F15 x F18 x F19
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-11',
    tier: 3,
    area: 'A3',
    areas: ['A3', 'A5', 'A7'],
    features: ['F15', 'F18', 'F19'],
    title:
      'Hardened QA --write-scores -> deterministic release packager (translations-cdn-v1, non-v*, branch-collision guarded) -> offline deploy-hf-and-cf.sh --sync-translations-only (idempotent skip & FORCE_SYNC_TRANSLATIONS=1)',
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-11');
      const canonDir = path.join(tmp, 'canon');
      const { cbetaDir, docs } = writeCbetaFixtureDir(canonDir, ['T19n1002', 'T08n0251']);

      const transDir = path.join(tmp, 'translations_v11');
      const docsByLang = {};
      for (const lang of ['zh-modern', 'en', 'bo', 'ar']) {
        docsByLang[lang] = docs.map((d) => makeValidTranslationDoc(d, lang));
      }
      writeTranslationsTree(transDir, { version: '1.1.0', docsByLang });

      // 1. Hardened QA --write-scores
      const { res: qaRes, report: qaReport } = await runQaAudit(transDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
        '--write-scores',
      ]);
      assert.equal(qaRes.code, 0, `Hardened QA --write-scores failed:\n${qaRes.stdout}\n${qaRes.stderr}`);
      assert.equal(qaReport.passedFiles, 8);
      assert.ok(qaReport.averageQaScore >= 98.0);

      // 2. Release packager safety guards (non-v* & remote branch-collision guard) + determinism
      const spy = createFakeGhGitBin(tmp, {
        remoteBranches: ['main', 'cdn-translations-v1', 'production'],
      });
      const pkgOut1 = path.join(tmp, 'pkg1');
      const pkgOut2 = path.join(tmp, 'pkg2');
      const descRel = path.join(tmp, 'release-desc.json');

      // 2a. Reject v* tag
      const badVTag = await runPythonScript(
        'scripts/package_translations_release.py',
        [
          '--translations-dir',
          transDir,
          '--out-dir',
          path.join(tmp, 'bad_v'),
          '--version',
          '1.1.0',
          '--release-tag',
          'v1.1.0',
        ],
        { env: spy.envWithPath() },
      );
      assert.notEqual(badVTag.code, 0, '[F18] Packager MUST reject v* release tag');

      // 2b. Reject branch-colliding tag `cdn-translations-v1` on --upload-gh-release
      const badCollide = await runPythonScript(
        'scripts/package_translations_release.py',
        [
          '--translations-dir',
          transDir,
          '--out-dir',
          path.join(tmp, 'bad_collide'),
          '--version',
          '1.1.0',
          '--release-tag',
          'cdn-translations-v1',
          '--upload-gh-release',
        ],
        { env: spy.envWithPath() },
      );
      assert.notEqual(
        badCollide.code,
        0,
        '[F18] Packager MUST reject --upload-gh-release when tag collides with existing remote branch cdn-translations-v1',
      );
      const preUploadGhCalls = spy
        .readLog()
        .filter((e) => e.tool === 'gh' && e.argv[0] === 'release' && ['create', 'upload'].includes(e.argv[1]));
      assert.equal(
        preUploadGhCalls.length,
        0,
        `[F18] Packager invoked gh release create/upload despite branch collision: ${JSON.stringify(preUploadGhCalls)}`,
      );

      // 2c. Succeed with distinct non-v* tag `translations-cdn-v1`
      const okPkg1 = await runPythonScript(
        'scripts/package_translations_release.py',
        [
          '--translations-dir',
          transDir,
          '--out-dir',
          pkgOut1,
          '--version',
          '1.1.0',
          '--rebuild-manifest',
          '--release-tag',
          'translations-cdn-v1',
          '--upload-gh-release',
          '--descriptor-out',
          descRel,
        ],
        { env: spy.envWithPath() },
      );
      assert.equal(okPkg1.code, 0, `Packager failed on translations-cdn-v1:\n${okPkg1.stderr}`);
      const relDesc = JSON.parse(fs.readFileSync(descRel, 'utf8'));
      assert.equal(relDesc.version, '1.1.0');
      assert.equal(
        relDesc.bundles[0].url,
        'https://github.com/fabushiios/sarva-dharani-kosa/releases/download/translations-cdn-v1/translations-v1.1.0-core.tar.gz',
      );

      // 2d. Second packaging into pkgOut2 with local CDN URL -> byte-identical tarball determinism
      const cdn = await startMockCdnServer({ rootDir: pkgOut2, stripPrefixes: [] });
      ctx.registerCleanup(() => cdn.close());
      const descLocal = path.join(tmp, 'local-release-desc.json');

      const okPkg2 = await runPythonScript(
        'scripts/package_translations_release.py',
        [
          '--translations-dir',
          transDir,
          '--out-dir',
          pkgOut2,
          '--version',
          '1.1.0',
          '--allow-local-url',
          '--base-url',
          cdn.baseUrl,
          '--descriptor-out',
          descLocal,
        ],
      );
      assert.equal(okPkg2.code, 0, `Local packager failed:\n${okPkg2.stderr}`);

      const tar1 = await inspectTarGz(path.join(pkgOut1, 'translations-v1.1.0-core.tar.gz'));
      const tar2 = await inspectTarGz(path.join(pkgOut2, 'translations-v1.1.0-core.tar.gz'));
      assert.equal(tar1.sha256, tar2.sha256, '[F18] Packager .tar.gz output is NOT byte-for-byte deterministic');
      assert.equal(tar1.gzipMtimeInt, 0, 'Gzip header mtime must be 0');
      assert.equal(tar1.memberNames[0], 'manifest.json.gz', 'manifest.json.gz must be member 0');
      for (const m of tar1.members) {
        assert.equal(m.mtime, 0);
        assert.equal(m.uid, 0);
        assert.equal(m.gid, 0);
        assert.equal(m.mode, 0o644);
      }

      // 3. Offline deploy-hf-and-cf.sh --sync-translations-only (upload -> idempotent skip -> FORCE_SYNC_TRANSLATIONS=1)
      const hfStub = createStubHfHubPackage(tmp);
      const isolatedTmp = path.join(tmp, 'deploy_tmp');
      fs.mkdirSync(isolatedTmp, { recursive: true });
      const deployEnv = {
        ...hfStub.envWithPythonPath(),
        HF_TOKEN: 'hf_e2e_dummy_token',
        HF_MODEL_ID: 'bhrum108/sarva-dharani-kosa-tts',
        TRANSLATIONS_RELEASE_FILE: descLocal,
        TMPDIR: isolatedTmp,
      };

      const sync1 = await runBash(
        'scripts/deploy-hf-and-cf.sh',
        ['--sync-translations-only'],
        { env: { ...deployEnv, FORCE_SYNC_TRANSLATIONS: '0' }, timeoutMs: 30000 },
      );
      assert.equal(sync1.code, 0, `deploy-hf-and-cf.sh run 1 failed:\n${sync1.stdout}\n${sync1.stderr}`);
      const uploads1 = hfStub.readLog().filter((e) => e.method === 'upload_folder');
      assert.equal(uploads1.length, 1, `Expected 1 HF upload_folder on initial sync, got ${uploads1.length}`);
      assert.equal(uploads1[0].repo_type, 'model');
      assert.equal(uploads1[0].path_in_repo, 'translations');

      // Run 2: idempotent skip when remote manifest already matches version 1.1.0
      const sync2 = await runBash(
        'scripts/deploy-hf-and-cf.sh',
        ['--sync-translations-only'],
        { env: { ...deployEnv, FORCE_SYNC_TRANSLATIONS: '0' }, timeoutMs: 30000 },
      );
      assert.equal(sync2.code, 0, `deploy-hf-and-cf.sh idempotent run 2 failed:\n${sync2.stderr}`);
      const uploads2 = hfStub.readLog().filter((e) => e.method === 'upload_folder');
      assert.equal(
        uploads2.length,
        1,
        `Expected idempotent skip (still 1 upload_folder total), got ${uploads2.length}`,
      );

      // Run 3: FORCE_SYNC_TRANSLATIONS=1 forces re-upload
      const sync3 = await runBash(
        'scripts/deploy-hf-and-cf.sh',
        ['--sync-translations-only'],
        { env: { ...deployEnv, FORCE_SYNC_TRANSLATIONS: '1' }, timeoutMs: 30000 },
      );
      assert.equal(sync3.code, 0, `deploy-hf-and-cf.sh FORCE_SYNC_TRANSLATIONS=1 failed:\n${sync3.stderr}`);
      const uploads3 = hfStub.readLog().filter((e) => e.method === 'upload_folder');
      assert.equal(
        uploads3.length,
        2,
        `Expected FORCE_SYNC_TRANSLATIONS=1 to trigger 2nd upload_folder, got ${uploads3.length}`,
      );
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-12: F16 x F18
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-12',
    tier: 3,
    area: 'A5',
    areas: ['A5', 'A6'],
    features: ['F16', 'F18'],
    title:
      'Release packager v1.0.0 -> v1.1.0 -> Edge function functions/hf-cdn/[[path]].js (manifest max-age=300 non-immutable vs versioned shard) -> real Chromium window.caches upgrade & stale eviction',
    timeoutMs: 75000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-12');
      const canonDoc = buildCbetaFixtureDoc('T19n1002');
      const v1Dir = path.join(tmp, 'v1_0_0');
      const v2Dir = path.join(tmp, 'v1_1_0');

      const docV1 = makeValidTranslationDoc(canonDoc, 'bo', { title: 'V100_OLD_TIBETAN_TITLE' });
      const docV2 = makeValidTranslationDoc(canonDoc, 'bo', { title: 'V110_HEIRLOOM_TIBETAN_TITLE' });
      writeTranslationsTree(v1Dir, { version: '1.0.0', docsByLang: { bo: [docV1] } });
      writeTranslationsTree(v2Dir, { version: '1.1.0', docsByLang: { bo: [docV2] } });

      // 1. Package both v1.0.0 and v1.1.0 through real release packager
      for (const [ver, srcDir] of [
        ['1.0.0', v1Dir],
        ['1.1.0', v2Dir],
      ]) {
        const pkgOut = path.join(tmp, `pkg_${ver}`);
        const res = await runPythonScript('scripts/package_translations_release.py', [
          '--translations-dir',
          srcDir,
          '--out-dir',
          pkgOut,
          '--version',
          ver,
        ]);
        assert.equal(res.code, 0, `Packaging v${ver} failed:\n${res.stderr}`);
        const info = await inspectTarGz(path.join(pkgOut, `translations-v${ver}-core.tar.gz`));
        assert.equal(info.manifestJson.version, ver);
      }

      // 2. Cloudflare Edge Function functions/hf-cdn/[[path]].js TTL differentiation
      const manifestResp = await invokeHfCdnFunction(
        'https://sarvakosa.com/hf-cdn/translations/manifest.json.gz',
        { paramsPath: ['translations', 'manifest.json.gz'] },
      );
      assert.equal(manifestResp.status, 200);
      assert.ok(
        manifestResp.upstreamCalls[0]?.init?.cf?.cacheTtl <= 300,
        `[F16] Edge worker manifest cf.cacheTtl must be <= 300, got ${manifestResp.upstreamCalls[0]?.init?.cf?.cacheTtl}`,
      );
      const manifestCc = manifestResp.headers['cache-control'] || '';
      assert.match(manifestCc, /max-age=300/i, `[F16] Manifest Cache-Control must have max-age=300, got '${manifestCc}'`);
      assert.ok(
        !/immutable/i.test(manifestCc),
        `[F16] Manifest Cache-Control MUST NOT be immutable: '${manifestCc}'`,
      );

      const shardResp = await invokeHfCdnFunction(
        'https://sarvakosa.com/hf-cdn/translations/bo/T/T19n1002.json.gz?v=1.1.0',
        { paramsPath: ['translations', 'bo', 'T', 'T19n1002.json.gz'] },
      );
      assert.equal(shardResp.status, 200);
      assert.ok(
        shardResp.upstreamCalls[0]?.url.endsWith('/translations/bo/T/T19n1002.json.gz?v=1.1.0'),
        `Edge worker failed to forward ?v=1.1.0 query string: ${shardResp.upstreamCalls[0]?.url}`,
      );
      assert.match(shardResp.headers['cache-control'] || '', /immutable/i);
      assert.equal(shardResp.upstreamCalls[0]?.init?.cf?.cacheTtl, 604800);

      // 3. Real Chromium window.caches v1.0.0 -> v1.1.0 upgrade & stale eviction
      const browser = await ctx.getBrowserRuntime();
      const cacheRes = await browser.runCacheUpgradeScenario({
        v1Dir,
        v2Dir,
        scriptureId: 'T19n1002',
        lang: 'bo',
        testOfflineAfterUpgrade: true,
      });
      assertCleanBrowserDiagnostics(cacheRes, 'runCacheUpgradeScenario');
      assert.equal(cacheRes.step1.bucket, 'sarva-scripture-translations-v1');
      assert.equal(cacheRes.step1.manifestVersion, '1.0.0');
      assert.equal(cacheRes.step1.result.data.title, 'V100_OLD_TIBETAN_TITLE');
      assert.ok(
        cacheRes.step1.cacheKeys.includes('/_translations_cache_v1/1.0.0/bo/T/T19n1002.json.gz'),
        `[F16] Step 1 missing version-scoped 1.0.0 cache key: ${JSON.stringify(cacheRes.step1.cacheKeys)}`,
      );

      assert.equal(cacheRes.step2.manifestVersion, '1.1.0');
      assert.equal(cacheRes.step2.result.data.title, 'V110_HEIRLOOM_TIBETAN_TITLE');
      assert.ok(
        cacheRes.step2Requests.some(
          (r) => r.pathname.endsWith('/bo/T/T19n1002.json.gz') && r.query.v === '1.1.0',
        ),
        `[F16] Step 2 shard request missing ?v=1.1.0 query param: ${JSON.stringify(cacheRes.step2Requests)}`,
      );
      assert.ok(
        cacheRes.step2.cacheKeys.includes('/_translations_cache_v1/1.1.0/bo/T/T19n1002.json.gz'),
        `[F16] Step 2 missing version-scoped 1.1.0 cache key: ${JSON.stringify(cacheRes.step2.cacheKeys)}`,
      );
      assert.ok(
        !cacheRes.step2.cacheKeys.some((k) => k.includes('/1.0.0/')),
        `[F16] Stale 1.0.0 cache keys were NOT evicted: ${JSON.stringify(cacheRes.step2.cacheKeys)}`,
      );
      assert.equal(cacheRes.step3Offline.result.status, 'ready');
      assert.equal(cacheRes.step3Offline.result.data.title, 'V110_HEIRLOOM_TIBETAN_TITLE');
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-13: F16 x F17
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-13',
    tier: 3,
    area: 'A1',
    areas: ['A1', 'A6'],
    features: ['F16', 'F17'],
    title:
      "3-mirror failover over HTML SPA trap + network-first upgrade x both readers rendering v1.1.0 provenance badge, localized provisional label (non-Chinese for en/ar), Arabic dir='rtl' & verbatim kind==='d' dir='ltr' isolation",
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-13');
      const canonDoc = buildCbetaFixtureDoc('T19n1002');
      const v11Dir = path.join(tmp, 'v11');

      const docEn = makeValidTranslationDoc(canonDoc, 'en', {
        dharaniPhonetics: {
          2: makeValidDharaniPhoneticEntry(2, 'en', { source: 'llm_reconstructed_provisional' }),
        },
      });
      const docAr = makeValidTranslationDoc(canonDoc, 'ar', {
        dharaniPhonetics: {
          2: makeValidDharaniPhoneticEntry(2, 'ar', { source: 'llm_reconstructed_provisional' }),
        },
      });
      const { manifest } = writeTranslationsTree(v11Dir, {
        version: '1.1.0',
        docsByLang: { en: [docEn], ar: [docAr] },
      });

      const cdn = await startMockCdnServer({ rootDir: v11Dir });
      ctx.registerCleanup(() => cdn.close());
      // Poison Mirror 0 (/hf-cdn/translations/*) with 200 OK HTML SPA fallback trap!
      cdn.setHtmlSpaTrap(/^\/hf-cdn\/translations\//);

      const svc = await importSrcModule('src/services/translations/scriptureTranslationService.ts', {
        fresh: true,
      });
      assert.equal(svc.TRANSLATIONS_CACHE_BUCKET, 'sarva-scripture-translations-v1');
      assert.deepEqual(Array.from(svc.TRANSLATION_BASES), [
        '/hf-cdn/translations',
        '/translations',
        'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations',
      ]);

      const fetchedUrls = [];
      const realFetch = globalThis.fetch;
      const staleV1Manifest = { ...manifest, version: '1.0.0' };

      const loaded = await withBrowserGlobals(
        {
          initialCaches: {
            'sarva-scripture-translations-v1': {
              '/_translations_cache_v1/manifest.json.gz': staleV1Manifest,
            },
          },
          fetchImpl: async (url, init) => {
            const s = String(url);
            fetchedUrls.push(s);
            if (s.startsWith('/')) {
              return realFetch(`${cdn.baseUrl}${s}`, init);
            }
            return new Response('mirror2 blocked in test', { status: 503 });
          },
        },
        async ({ cacheHarness }) => {
          svc.resetTranslationServiceState();
          const m = await svc.loadTranslationManifest();
          const enRes = await svc.loadScriptureTranslation('T19n1002', 'en');
          const arRes = await svc.loadScriptureTranslation('T19n1002', 'ar');
          return {
            m,
            enRes,
            arRes,
            cacheKeys: cacheHarness.getBucketKeys('sarva-scripture-translations-v1'),
          };
        },
      );

      assert.equal(loaded.m?.version, '1.1.0', '[F16] Network-first manifest failed to upgrade 1.0.0 -> 1.1.0 over HTML SPA trap');
      assert.equal(loaded.enRes.status, 'ready');
      assert.equal(loaded.arRes.status, 'ready');
      assert.ok(
        fetchedUrls.some((u) => u.startsWith('/hf-cdn/translations/manifest.json.gz')) &&
          fetchedUrls.some((u) => u.startsWith('/translations/manifest.json.gz')),
        `Expected failover from mirror 0 HTML trap to mirror 1: ${JSON.stringify(fetchedUrls)}`,
      );
      assert.ok(
        !fetchedUrls.some((u) => u.includes('/api/translate')),
        `Forbidden /api/translate request observed: ${JSON.stringify(fetchedUrls)}`,
      );

      // Render BOTH CanonTextView & InlineOriginalTextPanel for `en` and `ar`
      for (const [lang, transDoc] of [
        ['en', loaded.enRes.data],
        ['ar', loaded.arRes.data],
      ]) {
        const canonHtml = await renderCanonTextView({
          item: makeCanonCatalogItem(canonDoc),
          initialText: canonDoc,
          initialLanguage: lang,
          initialBilingual: false,
          initialManifest: loaded.m,
          initialTranslationResult: { status: 'ready', data: transDoc },
        });
        const inlineHtml = await renderInlineOriginalTextPanel({
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: lang,
          initialBilingual: false,
          initialManifest: loaded.m,
          initialTranslationResult: { status: 'ready', data: transDoc },
        });

        for (const [viewName, html] of [
          ['CanonTextView', canonHtml],
          ['InlineOriginalTextPanel', inlineHtml],
        ]) {
          assert.ok(
            html.includes('1.1.0'),
            `[F17] ${viewName} (${lang}) missing v1.1.0 dataset version badge in provenance`,
          );
          assert.ok(
            !html.includes('拟构待校'),
            `[F17] ${viewName} (${lang}) leaked hardcoded Chinese provisional label '拟构待校' into non-Chinese UI!`,
          );
          assert.ok(
            html.includes(canonDoc.paragraphs[2][1]),
            `[A1] ${viewName} (${lang}) failed to render verbatim kind==='d' block`,
          );
          if (lang === 'ar') {
            assert.match(html, /lang="ar"[^>]*dir="rtl"|dir="rtl"[^>]*lang="ar"/, `[F17] ${viewName} (ar) missing lang="ar" dir="rtl"`);
            assert.match(
              html,
              /<p[^>]*class="[^"]*(?:canon-dharani|inline-orig-dharani)[^"]*"[^>]*dir="ltr"|<p[^>]*dir="ltr"[^>]*class="[^"]*(?:canon-dharani|inline-orig-dharani)[^"]*"/,
              `[A1/F17] ${viewName} (ar) kind==='d' block MUST isolate dir="ltr"`,
            );
          }
        }
      }
    },
  },

  // ----------------------------------------------------------------------------
  // T3-CF-14: F06 x F15 x F17
  // ----------------------------------------------------------------------------
  {
    id: 'T3-CF-14',
    tier: 3,
    area: 'A1',
    areas: ['A1', 'A2', 'A3', 'A6'],
    features: ['F06', 'F15', 'F17'],
    title:
      'Live 28-lang dharani_phonetics.py output on T19n1002 + T20n1153 (raw_latin_dharani) -> hardened QA dharaniPhonetics semantic audit -> reader lang="sa-Latn" on Latin dharani & phonetics card rendering',
    timeoutMs: 75000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t3-cf-14');
      const canonDir = path.join(tmp, 'canon');
      const t19n1002 = buildCbetaFixtureDoc('T19n1002');
      const t20n1153 = buildCbetaFixtureDoc('T20n1153');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t19n1002, t20n1153]);

      // 1. Run LIVE colab/dharani_phonetics.py across ALL 28 languages on T19n1002 & T20n1153
      const pyLive = await runPythonExpr(
        `
import json, pathlib, sys
import dharani_phonetics as dp
import prepare_translation_corpus as prep

cfg = json.loads(sys.stdin.read())
idx = dp.build_sanskrit_dharani_index(pathlib.Path(cfg["repo"]))
langs = cfg["langs"]
out = {}

def is_unmarked(text: str) -> bool:
    ok, reason = prep.is_verbatim_passthrough_paragraph("t", text)
    return ok and reason in ("unmarked_phonetic_dharani", "raw_latin_dharani")

for doc in cfg["docs"]:
    cid = doc["id"]
    out[cid] = {}
    for lang in langs:
        out[cid][lang] = dp.build_dharani_phonetics_for_doc(
            cid,
            doc["paragraphs"],
            lang,
            idx,
            title_zh=doc["title"],
            unmarked_dharani_fn=is_unmarked,
        )
print(json.dumps(out, ensure_ascii=False))
`,
        {
          inputJson: { repo: REPO_ROOT, langs: STATIC_28_LANGS, docs: [t19n1002, t20n1153] },
          timeoutMs: 35000,
        },
      );
      assert.equal(pyLive.code, 0, `Live 28-lang dharani_phonetics.py run failed:\n${pyLive.stderr}`);

      // Attach live 28-lang dharaniPhonetics onto 56 translation files & run Hardened QA!
      const transDir = path.join(tmp, 'trans_28');
      const docsByLang = {};
      for (const lang of STATIC_28_LANGS) {
        const d1 = makeValidTranslationDoc(t19n1002, lang, {
          dharaniPhonetics: pyLive.json.T19n1002[lang],
        });
        const d2 = makeValidTranslationDoc(t20n1153, lang, {
          dharaniPhonetics: pyLive.json.T20n1153[lang],
        });
        assert.ok(
          d1.dharaniPhonetics['2'] && d1.dharaniPhonetics['2'].sanskritIast && d1.dharaniPhonetics['2'].localScript,
          `[F06] Live dharani_phonetics missing T19n1002['2'] for lang=${lang}`,
        );
        assert.ok(
          d2.dharaniPhonetics['2'] && d2.dharaniPhonetics['2'].sanskritIast,
          `[F06/A1] Live dharani_phonetics missing raw_latin_dharani T20n1153['2'] for lang=${lang}: ${JSON.stringify(d2.dharaniPhonetics)}`,
        );
        docsByLang[lang] = [d1, d2];
      }
      const { manifest } = writeTranslationsTree(transDir, { version: '1.1.0', docsByLang });

      const { res: qaRes, report: qaReport } = await runQaAudit(transDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
      ]);
      assert.equal(
        qaRes.code,
        0,
        `[F06/F15] Live 28-lang dharani_phonetics output failed hardened QA semantic audit:\n${qaRes.stdout}\n${qaRes.stderr}`,
      );
      assert.equal(qaReport.passedFiles, 56);
      assert.equal(qaReport.failedFiles, 0);

      // 2. Verify Reader lang="sa-Latn" on Latin kind==='d' (and Han kind==='d' keeps lang="zh-Hant")
      //    + non-transparent computed phonetics card background in light & dark themes + zero --bg-soft
      const latinDharaniCanon = {
        ...t20n1153,
        paragraphs: [
          ['h', t20n1153.title],
          ['d', 'oṃ maṇi padme hūṃ'], // Latin kind==='d' -> MUST render lang="sa-Latn"!
          ['d', t19n1002.paragraphs[2][1]], // Han kind==='d' -> MUST keep lang="zh-Hant"!
          ['t', t20n1153.paragraphs[2][1]], // raw_latin_dharani kind==='t'
        ],
      };
      const latinDharaniTrans = makeValidTranslationDoc(latinDharaniCanon, 'en', {
        dharaniPhonetics: {
          1: makeValidDharaniPhoneticEntry(1, 'en', { sanskritIast: 'oṃ maṇi padme hūṃ' }),
          2: pyLive.json.T19n1002.en['2'],
          3: pyLive.json.T20n1153.en['2'],
        },
      });

      const browser = await ctx.getBrowserRuntime();
      for (const compName of ['CanonTextView', 'InlineOriginalTextPanel']) {
        const props =
          compName === 'CanonTextView'
            ? {
                item: makeCanonCatalogItem(latinDharaniCanon),
                initialText: latinDharaniCanon,
                initialLanguage: 'en',
                initialBilingual: false,
                initialManifest: manifest,
                initialTranslationResult: { status: 'ready', data: latinDharaniTrans },
              }
            : {
                entry: makeDharaniEntryForCanon(latinDharaniCanon),
                initialLoadedSource: makeUniversalLoadedSource(latinDharaniCanon),
                initialLanguage: 'en',
                initialBilingual: false,
                initialManifest: manifest,
                initialTranslationResult: { status: 'ready', data: latinDharaniTrans },
              };

        const dharaniSel =
          compName === 'CanonTextView' ? 'p.canon-dharani' : 'p.inline-orig-dharani';
        const res = await browser.renderComponentAndMeasure(compName, props, {
          theme: 'light',
          measureSelectors: [dharaniSel, '.scripture-dharani-phonetics'],
          async afterMount({ evalJs, setTheme }) {
            const lightBg = await evalJs(
              `() => window.getComputedStyle(document.querySelector('.scripture-dharani-phonetics')).backgroundColor`,
            );
            await setTheme('dark');
            const darkBg = await evalJs(
              `() => window.getComputedStyle(document.querySelector('.scripture-dharani-phonetics')).backgroundColor`,
            );
            return { lightBg, darkBg };
          },
        });
        assertCleanBrowserDiagnostics(res, compName);

        const dBlocks = res.measurements[dharaniSel].items;
        const latinBlock = dBlocks.find((b) => b.text.includes('oṃ maṇi padme hūṃ'));
        const hanBlock = dBlocks.find((b) => b.text.includes('唵阿謨伽'));
        assert.ok(latinBlock && hanBlock, `Missing Latin or Han kind==='d' block in ${compName}`);
        assert.equal(
          latinBlock.lang,
          'sa-Latn',
          `[F17] ${compName} Latin kind==='d' block MUST have lang="sa-Latn", got '${latinBlock.lang}'`,
        );
        assert.equal(
          hanBlock.lang,
          'zh-Hant',
          `[F17] ${compName} Han kind==='d' block MUST retain lang="zh-Hant", got '${hanBlock.lang}'`,
        );
        assert.ok(
          res.phoneticsCards.length >= 3,
          `[F17] ${compName} expected >=3 phonetics cards (incl. unmarked raw_latin_dharani), got ${res.phoneticsCards.length}`,
        );
        assert.notEqual(res.customResult.lightBg, 'rgba(0, 0, 0, 0)', `${compName} phonetics card transparent in light theme`);
        assert.notEqual(res.customResult.darkBg, 'rgba(0, 0, 0, 0)', `${compName} phonetics card transparent in dark theme`);
      }

      // Zero undefined --bg-soft CSS usages across styles + pre-line verified in CSS
      assert.equal(findCssVarUsages('src/styles/originalReader.css', '--bg-soft').length, 0);
      assert.equal(findCssVarUsages('src/styles/components.css', '--bg-soft').length, 0);
      const compCss = inspectCssRules('src/styles/components.css');
      assert.ok(
        compCss.getPropertyValuesForSelector('.canon-text-body p', 'white-space').includes('pre-line'),
      );
    },
  },
];
