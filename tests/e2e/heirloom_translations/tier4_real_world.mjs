/**
 * tests/e2e/heirloom_translations/tier4_real_world.mjs
 *
 * Tier 4 — Real-World Application Scenario Opaque-Box E2E Tests (8 tests: T4-RW-01..08)
 *
 * Full multi-stage production & scholarly reading journeys spanning CBETA corpus prep,
 * 3-pass multilingual batch translation (up to all 28 languages), 28-language dhāraṇī
 * phonetics, hardened academic QA certification, ref-collision-safe release packaging,
 * offline HF Hub sync, Cloudflare Edge caching, real Chromium window.caches upgrade,
 * and heirloom Reader UI rendering.
 *
 * Strictly opaque-box & progressively testable:
 * - Zero mocking of product internals; zero weakened assertions on unimplemented contracts.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  REPO_ROOT,
  STATIC_28_LANGS,
  createBareGitRepoWithBranches,
  createFakeGhGitBin,
  createStubHfHubPackage,
  inspectTarGz,
  readGzipJson,
  runBash,
  runGit,
  runPythonScript,
  semverGte,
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
  importSrcModule,
  invokeHfCdnFunction,
  makeCanonCatalogItem,
  makeDharaniEntryForCanon,
  makeUniversalLoadedSource,
  renderCanonTextView,
  renderInlineOriginalTextPanel,
  withBrowserGlobals,
} from './lib/frontend_runtime.mjs';

// ==============================================================================
// Local Opaque-Box Multi-Stage Helpers
// ==============================================================================

function readGzipJsonl(filePath) {
  const raw = zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8');
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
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
  const records = readGzipJsonl(inputJsonlGz);
  return { canonDir, cbetaDir, prepDir, inputJsonlGz, records, catalog, docs };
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
    { timeoutMs: 45000 },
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
        if (req.stage === 'zh-modern-batch') {
          const payload = extractBalancedJsonFromEnd(req.promptText);
          if (payload && Array.isArray(payload.items)) {
            const bank = LANG_TRANSLATION_BANKS['zh-modern'];
            const translations = {};
            for (const it of payload.items) {
              const src = String(it.text || '');
              const keyMatch = /^p?(\d+)(?::(\d+))?$/.exec(String(it.key || ''));
              const secMatch = /第(\d+)節/.exec(src);
              const pIdx = src.includes('三昧耶')
                ? 0
                : keyMatch
                  ? Number(keyMatch[1]) + Number(keyMatch[2] || 0)
                  : secMatch
                    ? Number(secMatch[1])
                    : nextIdx('zh-modern', `${it.key}:${src}`);
              let out = synthesizeParagraphTranslation('zh-modern', it.kind || 't', src, pIdx);
              if (secMatch && !out.includes(`第${secMatch[1]}节`)) {
                out = `在第${secMatch[1]}节的法门里，${out}`;
              }
              translations[String(it.key)] = out;
            }
            const resp = { translations };
            if (payload.translateMeta) {
              resp.title = bank.title;
              resp.byline = payload.bylineOriginal ? bank.byline : '';
            }
            return JSON.stringify(resp);
          }
        }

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
          if (srcLzh.length <= 16 && lang === 'en') {
            return 'Then the noble Bodhisattva spoke this sacred verse before the Buddha:';
          }
          const pIdx = srcLzh.includes('三昧耶') ? 0 : nextIdx(lang, srcLzh);
          return synthesizeParagraphTranslation(lang, 't', srcLzh, pIdx);
        }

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
          if (lang === 'zh-modern') {
            const mNum = /第(\d+)[品節段]/.exec(srcLzh);
            if (mNum) {
              return `在第${mNum[1]}节的法门里，${defaultRespond()}`;
            }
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

function buildGiantT20n1153Doc(extraParaCount = 32) {
  const base = buildCbetaFixtureDoc('T20n1153');
  const head = base.paragraphs.slice(0, 4); // p[0] catalog_ref, p[1] h, p[2] raw_latin_dharani, p[3] >2100c prose
  const tail = base.paragraphs.slice(4); // gatha cue, gatha, kind==='d', punctuation_only

  const topics = [
    '大隨求陀羅尼神通威德與清淨護持',
    '持戒清淨與菩提道場供養',
    '般若波羅蜜多智慧照見五蘊皆空',
    '十方諸佛本願光明拔濟三惡道苦',
    '觀自在菩薩與金剛手菩薩晝夜守護',
    '阿彌陀佛西方極樂世界蓮華化生',
    '慈悲喜捨四無量心與法界眾生迴向',
    '清淨曼荼羅壇場儀軌與百八遍念誦',
  ];
  const extraParas = [];
  for (let i = 0; i < extraParaCount; i += 1) {
    const num = i + 1;
    const topic = topics[i % topics.length];
    const prose =
      `復次大梵天王，第${num}節廣說${topic}。爾時世尊住王舍城耆闍崛山中，與萬二千大苾芻眾、無量菩薩摩訶薩及天龍八部俱，從頂門放無量清淨智慧光明，普照十方三千大千世界一切佛土。` +
      `若有善男子、善女人於清淨道場洗浴潔身，至誠受持、書寫、讀誦、供養此普遍光明大隨求陀羅尼第${num}品法門，所有過去無始大劫以來所造十惡、五逆及諸重罪業障，應時悉皆消滅無有遺餘。` +
      `行者常修布施、持戒、忍辱、精進、禪定、般若六波羅蜜多，於五蘊、六道、三界之中悉皆了達如幻如化，安住清淨無畏三摩地。` +
      `復次若有國王大臣長者居士受持書寫此第${num}節微妙法門，於佛塔廟前恭敬讚歎，一切藥叉、羅剎、惡龍毒害皆不能侵，國土安寧，風雨順時，五穀豐登，疾疫消散，人民咸獲安樂清淨。` +
      `若有比丘、比丘尼、優婆塞、優婆夷每日三時焚香散華、至誠懺悔往昔一切不善業障，專心念誦此大明王陀羅尼二十一遍，即得心意明利、智慧增長、辯才無礙，十方諸佛常以清淨慧眼護念是人。` +
      `四大天王、帝釋天主與護法善神晝夜常隨擁護是人，命終之時正念現前，不墮地獄、餓鬼、傍生三惡道中，速得往生西方極樂淨土，廣利娑婆世界一切含靈，令正法久住世間，大眾聞說皆大歡喜信受奉行。`;
    extraParas.push(['t', prose]);
  }

  return {
    ...base,
    paragraphs: [...head, ...extraParas, ...tail],
  };
}

// ==============================================================================
// Exported Tier 4 Real-World Scenarios (EXACTLY 8 Tests)
// ==============================================================================

export const TIER4_TESTS = [
  // ----------------------------------------------------------------------------
  // T4-RW-01: Wave 1 Flagship Repair T19n1002 across 9 high-risk scripts
  // ----------------------------------------------------------------------------
  {
    id: 'T4-RW-01',
    tier: 4,
    area: 'A1',
    areas: ['A1', 'A2', 'A3', 'A4', 'A6'],
    features: ['F01', 'F06', 'F07', 'F15', 'F17'],
    title:
      'Wave 1 flagship repair T19n1002 (Mantra of Light) across 9 high-risk scripts (zh-modern, en, bo, my, lo, si, uk, ar, mn)',
    timeoutMs: 90000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t4-rw-01');
      const { cbetaDir, inputJsonlGz, docs } = await prepareCorpusFixture(tmp, ['T19n1002']);
      const canonDoc = docs[0];
      const outDir = path.join(tmp, 'out');
      const logDir = path.join(tmp, 'logs');
      const ctxDir = path.join(tmp, 'ctx');

      const NINE_LANGS = ['zh-modern', 'en', 'bo', 'my', 'lo', 'si', 'uk', 'ar', 'mn'];

      // Step 1: Seed historical v1.0.0 defects across all 9 high-risk scripts
      const brokenByLang = {};
      for (const lang of NINE_LANGS) {
        const broken = makeValidTranslationDoc(canonDoc, lang, { qaScore: 55.0 });
        if (lang === 'bo') {
          // Historical v1.0.0: 247x Tibetan repetition loop + deprecated Tibetan NFC གྷ (\u0f43)
          broken.paragraphs[3] = [
            't',
            `${'བོད་སྐད་ཆོས་ཀྱི་དོན་ཟབ་མོ། '.repeat(247)} གྷ བྷ`,
          ];
        } else if (lang === 'uk') {
          // Historical v1.0.0: Ukrainian Christian "Помазання"
          broken.paragraphs[3] = ['t', `${broken.paragraphs[3][1]} Помазання світлом очищує всі перешкоди.`];
        } else if (lang === 'ar') {
          // Historical v1.0.0: Arabic Christian "التكريس"
          broken.paragraphs[3] = ['t', `${broken.paragraphs[3][1]} وبقوة التكريس النوراني تزول العوائق.`];
        } else if (lang === 'mn') {
          // Historical v1.0.0: Vertical traditional Mongolian \u1800-\u18af
          broken.paragraphs[3] = ['t', `${broken.paragraphs[3][1]} ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ`];
        } else if (lang === 'my' || lang === 'lo' || lang === 'si') {
          // Cross-script CJK + Gemma-4 channel leak
          broken.paragraphs[3] = [
            't',
            `<|channel>thought\nplanning<channel|>${broken.paragraphs[3][1]} 重罪`,
          ];
        } else if (lang === 'zh-modern') {
          // Doctrinal error 母亲陀罗尼 + semi-classical echo
          broken.paragraphs[3] = [
            't',
            '云何如是？是故当知，若复有人白佛言：毗卢遮那传授母亲陀罗尼印（原注：出自不空罥索经）（原注：如法加持土沙）。',
          ];
        } else if (lang === 'en') {
          // Doctrinal samādhi for 三昧耶 + Abrahamic sinners
          broken.paragraphs[3] = [
            't',
            'Vairocana taught the mātṛkā-dhāraṇī seal and samādhi method for wicked sinners (from the Amoghapāśa Sūtra) to purify karmic deeds (Tang commentary on blessed sand).',
          ];
        }
        brokenByLang[lang] = [broken];
      }
      writeTranslationsTree(outDir, { version: '1.0.0', docsByLang: brokenByLang });

      // Step 2: Pre-QA MUST detect ALL 9 broken historical files
      const { res: preQaRes, report: preQaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
      ]);
      assert.notEqual(preQaRes.code, 0, '[F15] Pre-QA must fail on seeded historical v1.0.0 T19n1002 defects');
      assert.equal(
        preQaReport.failedFiles,
        9,
        `[F15] Expected all 9 defective v1.0.0 scripts to fail Pre-QA, got ${preQaReport.failedFiles}/9: ${JSON.stringify(
          preQaReport.results.map((r) => ({ lang: r.lang, status: r.status, score: r.qaScore, hard: r.hardErrors })),
        )}`,
      );

      // Step 3: Run 3-pass --retranslate-defects --enable-dharani-phonetics repair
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
          '--retranslate-defects',
          '--min-existing-qa-score',
          '98.0',
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '2',
          '--stages',
          'zh-modern,en,world26',
          '--world-langs',
          'bo,my,lo,si,uk,ar,mn',
          '--sutra-ids',
          'T19n1002',
        ],
        { timeoutMs: 65000 },
      );
      assert.equal(
        batchRes.code,
        0,
        `Wave 1 T19n1002 9-language repair failed (code=${batchRes.code}):\n${batchRes.stderr}`,
      );

      // Verify verbatim kind==='d' & authoritative Mantra of Light phonetics across all 9 scripts
      for (const lang of NINE_LANGS) {
        const doc = readGzipJson(path.join(outDir, lang, 'T', 'T19n1002.json.gz'));
        assert.equal(doc.paragraphs.length, canonDoc.paragraphs.length);
        assert.equal(
          doc.paragraphs[2][1],
          canonDoc.paragraphs[2][1],
          `[A1] kind==='d' mutated in repaired ${lang}/T19n1002`,
        );
        const phon = doc.dharaniPhonetics?.['2'];
        assert.ok(
          phon &&
            phon.source !== 'llm_reconstructed_provisional' &&
            phon.source !== 'unmatched_chinese_only' &&
            /vairocana/i.test(phon.sanskritIast) &&
            phon.ipa &&
            phon.localScript,
          `[F06] Invalid or non-authoritative Mantra of Light phonetics in ${lang}: ${JSON.stringify(phon)}`,
        );
      }

      // Step 4: Post-QA MUST pass 9/9 with avgQaScore >= 98.0 and 0 hard fails!
      const { res: postQaRes, report: postQaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
        '--write-scores',
      ]);
      assert.equal(
        postQaRes.code,
        0,
        `[F15] Post-repair QA failed on T19n1002:\n${postQaRes.stdout}\n${postQaRes.stderr}`,
      );
      assert.equal(postQaReport.passedFiles, 9);
      assert.equal(postQaReport.failedFiles, 0);
      assert.ok(
        postQaReport.averageQaScore >= 98.0,
        `Expected avgQaScore >= 98.0, got ${postQaReport.averageQaScore}`,
      );

      // Step 5: Render repaired Arabic (RTL) & Tibetan (LTR) in real Chromium InlineOriginalTextPanel
      const manifest = readGzipJson(path.join(outDir, 'manifest.json.gz'));
      const docAr = readGzipJson(path.join(outDir, 'ar', 'T', 'T19n1002.json.gz'));
      const docBo = readGzipJson(path.join(outDir, 'bo', 'T', 'T19n1002.json.gz'));
      const browser = await ctx.getBrowserRuntime();

      const arRes = await browser.renderComponentAndMeasure(
        'InlineOriginalTextPanel',
        {
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: 'ar',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: docAr },
        },
        { measureSelectors: ['p.inline-orig-dharani', '.scripture-dharani-phonetics'] },
      );
      assertCleanBrowserDiagnostics(arRes, 'InlineOriginalTextPanel ar');
      assert.equal(arRes.bodyAttrs?.lang, 'ar');
      assert.equal(arRes.bodyAttrs?.dir, 'rtl');
      assert.equal(arRes.measurements['p.inline-orig-dharani'].items[0]?.dir, 'ltr');
      assert.ok(arRes.provenanceText.includes('1.1.0'), `Missing v1.1.0 badge in ar provenance: ${arRes.provenanceText}`);
      assert.ok(arRes.phoneticsCards.some((c) => c.paraIndex === '2'));

      const boRes = await browser.renderComponentAndMeasure(
        'InlineOriginalTextPanel',
        {
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: 'bo',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: docBo },
        },
        { measureSelectors: ['.scripture-dharani-phonetics'] },
      );
      assertCleanBrowserDiagnostics(boRes, 'InlineOriginalTextPanel bo');
      assert.equal(boRes.bodyAttrs?.lang, 'bo');
      assert.equal(boRes.bodyAttrs?.dir, 'ltr');
      assert.ok(boRes.phoneticsCards.some((c) => c.paraIndex === '2'));
    },
  },

  // ----------------------------------------------------------------------------
  // T4-RW-02: Complete 28-Language Sweep on T08n0251 (Heart Sutra)
  // ----------------------------------------------------------------------------
  {
    id: 'T4-RW-02',
    tier: 4,
    area: 'A2',
    areas: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'],
    features: ['F05', 'F06', 'F15', 'F17', 'F18'],
    title:
      'Complete 28-language sweep on T08n0251 (Heart Sutra): prepare -> 3-pass all 28 langs -> QA >=98.0 -> deterministic .tar.gz -> CanonTextView across 8 scripts',
    timeoutMs: 120000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t4-rw-02');
      const { cbetaDir, inputJsonlGz, docs } = await prepareCorpusFixture(tmp, ['T08n0251']);
      const canonDoc = docs[0];
      const outDir = path.join(tmp, 'out_28');

      const llm = await startHeirloomMockLlm();
      ctx.registerCleanup(() => llm.close());

      // Full 3-pass across ALL 28 STATIC_28_LANGS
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
          '--context-card-dir',
          path.join(tmp, 'ctx'),
          '--repo-dir',
          REPO_ROOT,
          '--enable-dharani-phonetics',
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '4',
          '--stages',
          'zh-modern,en,world26',
          '--sutra-ids',
          'T08n0251',
        ],
        { timeoutMs: 90000 },
      );
      assert.equal(
        batchRes.code,
        0,
        `Full 28-language sweep on T08n0251 failed (code=${batchRes.code}):\n${batchRes.stderr}`,
      );

      const manifest = readGzipJson(path.join(outDir, 'manifest.json.gz'));
      assert.equal(manifest.version, '1.1.0');
      assert.equal(manifest.languages.length, 28, `Expected 28 languages in manifest, got ${manifest.languages.length}`);
      for (const lang of STATIC_28_LANGS) {
        const doc = readGzipJson(path.join(outDir, lang, 'T', 'T08n0251.json.gz'));
        assert.equal(doc.paragraphs.length, canonDoc.paragraphs.length, `1:1 paraIndex mismatch in ${lang}`);
        assert.equal(
          doc.paragraphs[4][1],
          canonDoc.paragraphs[4][1],
          `[A1] Heart Mantra kind==='d' mutated in ${lang}`,
        );
        const phon = doc.dharaniPhonetics?.['4'];
        assert.ok(
          phon &&
            phon.paraIndex === 4 &&
            /gate\s+gate/i.test(phon.sanskritIast) &&
            phon.source !== 'llm_reconstructed_provisional' &&
            phon.source !== 'unmatched_chinese_only' &&
            phon.ipa &&
            phon.localScript,
          `[F05/F06] Invalid Heart Mantra dharaniPhonetics in ${lang}: ${JSON.stringify(phon)}`,
        );
      }

      // Hardened QA --min-score 98.0 --write-scores: MUST pass 28/28, 0 hard fails, avg >= 98.0!
      const { res: qaRes, report: qaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
        '--write-scores',
      ]);
      assert.equal(
        qaRes.code,
        0,
        `[F15] 28-language Heart Sutra QA failed:\n${qaRes.stdout}\n${qaRes.stderr}`,
      );
      assert.equal(qaReport.passedFiles, 28);
      assert.equal(qaReport.failedFiles, 0);
      assert.equal(qaReport.manifestErrors.length, 0);
      assert.ok(
        qaReport.averageQaScore >= 98.0,
        `Expected 28-lang averageQaScore >= 98.0, got ${qaReport.averageQaScore}`,
      );

      // Deterministic .tar.gz via package_translations_release.py
      const pkgDir = path.join(tmp, 'pkg');
      const descPath = path.join(tmp, 'desc.json');
      const pkgRes = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        outDir,
        '--out-dir',
        pkgDir,
        '--version',
        '1.1.0',
        '--descriptor-out',
        descPath,
      ]);
      assert.equal(pkgRes.code, 0, `Release packaging failed:\n${pkgRes.stderr}`);
      const tarInfo = await inspectTarGz(path.join(pkgDir, 'translations-v1.1.0-core.tar.gz'));
      assert.equal(tarInfo.memberCount, 29, `Expected 29 tar members (manifest + 28 langs), got ${tarInfo.memberCount}`);
      assert.equal(tarInfo.memberNames[0], 'manifest.json.gz');
      assert.equal(tarInfo.gzipMtimeInt, 0);
      const desc = JSON.parse(fs.readFileSync(descPath, 'utf8'));
      assert.equal(desc.version, '1.1.0');
      assert.ok(
        desc.bundles[0].url.includes('/releases/download/translations-cdn-v1/'),
        `[F18] Default packager URL must use translations-cdn-v1: ${desc.bundles[0].url}`,
      );

      // Render 8 diverse scripts (zh-modern, en, bo, ar, ja, ko, my, si) in CanonTextView
      const EIGHT_LANGS = ['zh-modern', 'en', 'bo', 'ar', 'ja', 'ko', 'my', 'si'];
      for (const lang of EIGHT_LANGS) {
        const doc = readGzipJson(path.join(outDir, lang, 'T', 'T08n0251.json.gz'));
        const html = await renderCanonTextView({
          item: makeCanonCatalogItem(canonDoc),
          initialText: canonDoc,
          initialLanguage: lang,
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: doc },
        });
        assert.ok(html.includes(canonDoc.paragraphs[4][1]), `CanonTextView (${lang}) missing verbatim Heart Mantra`);
        assert.ok(html.includes('data-dharani-phonetics="4"'), `CanonTextView (${lang}) missing phonetics card`);
        assert.ok(html.includes('1.1.0'), `CanonTextView (${lang}) missing v1.1.0 badge`);
        if (lang === 'ar') {
          assert.match(html, /dir="rtl"/);
        }
      }

      // Live Chromium spot check on ar & si in CanonTextView
      const browser = await ctx.getBrowserRuntime();
      for (const lang of ['ar', 'si']) {
        const doc = readGzipJson(path.join(outDir, lang, 'T', 'T08n0251.json.gz'));
        const liveRes = await browser.renderComponentAndMeasure('CanonTextView', {
          item: makeCanonCatalogItem(canonDoc),
          initialText: canonDoc,
          initialLanguage: lang,
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: doc },
        });
        assertCleanBrowserDiagnostics(liveRes, `CanonTextView ${lang}`);
        assert.equal(liveRes.bodyAttrs?.dir, lang === 'ar' ? 'rtl' : 'ltr');
        assert.ok(liveRes.phoneticsCards.some((c) => c.paraIndex === '4'));
      }
    },
  },

  // ----------------------------------------------------------------------------
  // T4-RW-03: Hard-Fail en/T13n0412 Repair + Gatha Heirloom Typography
  // ----------------------------------------------------------------------------
  {
    id: 'T4-RW-03',
    tier: 4,
    area: 'A3',
    areas: ['A3', 'A4', 'A6'],
    features: ['F08', 'F11', 'F12', 'F15', 'F17'],
    title:
      'Hard-fail en/T13n0412 (Ksitigarbha Sutra) repair + gatha heirloom typography in Chromium pure & bilingual CanonTextView',
    timeoutMs: 90000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t4-rw-03');
      const { cbetaDir, inputJsonlGz, docs } = await prepareCorpusFixture(tmp, [
        'T08n0251',
        'T13n0412',
      ]);
      const byId = Object.fromEntries(docs.map((d) => [d.id, d]));
      const outDir = path.join(tmp, 'out');

      // Seed exact historical en/T13n0412 hard-fail profile (score=74.0: sinners x3, *markdown* x4, flattened gāthā x2)
      // + zh-modern semi-classical echo + soft-warning en/T08n0251 listed FIRST in --sutra-ids
      const badEnT13 = makeValidTranslationDoc(byId.T13n0412, 'en', { qaScore: 74.0 });
      badEnT13.paragraphs[2] = [
        't',
        'Thus have I heard: *sinners* and stubborn *sinners* among all *sinners* in the **five turbidities** gathered in Trāyastriṃśa heaven.',
      ];
      badEnT13.paragraphs[4] = [
        't',
        'Now I praise Kṣitigarbha of immeasurable power; whoever hears his name attains liberation and extinguishes karmic obstacles.',
      ];
      badEnT13.paragraphs[5] = [
        't',
        'Great compassion of Kṣitigarbha vows to liberate suffering beings and keep them away from the three lower realms.',
      ];

      const badZhT13 = makeValidTranslationDoc(byId.T13n0412, 'zh-modern', { qaScore: 68.0 });
      badZhT13.paragraphs[2] = [
        't',
        "云何如是？是故当知，若复有人白佛言：'何以故咸皆寻即便得禪壇葉樹臺樓閣大智慧神通之力。'",
      ];

      const softEnT08 = makeValidTranslationDoc(byId.T08n0251, 'en', { qaScore: 88.0 });

      writeTranslationsTree(outDir, {
        version: '1.0.0',
        docsByLang: {
          'zh-modern': [badZhT13, makeValidTranslationDoc(byId.T08n0251, 'zh-modern', { qaScore: 100.0 })],
          en: [softEnT08, badEnT13],
        },
      });

      // Step 1: Pre-QA MUST FAIL on en/T13n0412 & zh-modern/T13n0412
      const { res: preQaRes, report: preQaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
      ]);
      assert.notEqual(preQaRes.code, 0, 'Pre-QA must fail on historical T13n0412 defects');
      const enPre = preQaReport.results.find((r) => r.id === 'T13n0412' && r.lang === 'en');
      const zhPre = preQaReport.results.find((r) => r.id === 'T13n0412' && r.lang === 'zh-modern');
      assert.equal(enPre?.status, 'FAIL', `Historical en/T13n0412 should FAIL pre-QA: ${JSON.stringify(enPre)}`);
      assert.equal(zhPre?.status, 'FAIL', `Historical zh-modern/T13n0412 should FAIL pre-QA: ${JSON.stringify(zhPre)}`);

      // Step 2: Hard-fail-first retranslation (list T08n0251 first so hard-fail T13n0412 must jump ahead!)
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
          '--retranslate-defects',
          '--min-existing-qa-score',
          '98.0',
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '1',
          '--stages',
          'zh-modern,en',
          '--sutra-ids',
          'T08n0251,T13n0412',
        ],
        { timeoutMs: 55000 },
      );
      assert.equal(batchRes.code, 0, `T13n0412 retranslation failed:\n${batchRes.stderr}`);

      // Verify hard-fail en/T13n0412 was processed BEFORE soft-warn en/T08n0251
      const enReqs = llm.requests.filter((r) => r.stage === 'mitra' && r.detectedLang === 'en');
      const firstT13En = enReqs.findIndex(
        (r) => r.promptText.includes('地藏菩薩') || r.promptText.includes('忉利天'),
      );
      const firstT08En = enReqs.findIndex(
        (r) => r.promptText.includes('般若波羅蜜多') || r.promptText.includes('五蘊皆空'),
      );
      assert.ok(firstT13En >= 0, 'en/T13n0412 was not retranslated');
      assert.ok(
        firstT08En === -1 || firstT13En < firstT08En,
        `[F12] Hard-fail en/T13n0412 (#${firstT13En}) must be queued before soft-warn en/T08n0251 (#${firstT08En})`,
      );

      // Step 3: Post-QA 100% PASS
      const { res: postQaRes, report: postQaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
        '--write-scores',
      ]);
      assert.equal(postQaRes.code, 0, `Post-repair T13n0412 failed QA:\n${postQaRes.stdout}\n${postQaRes.stderr}`);
      assert.equal(postQaReport.failedFiles, 0);
      assert.ok(postQaReport.averageQaScore >= 98.0);

      const fixedEnT13 = readGzipJson(path.join(outDir, 'en', 'T', 'T13n0412.json.gz'));
      const enJoined = fixedEnT13.paragraphs.map(([, t]) => t).join('\n');
      assert.ok(!/\bsinners?\b/i.test(enJoined), 'Repaired en/T13n0412 still contains Abrahamic sinners');
      assert.ok(!/\*[^*\n]+\*/.test(enJoined), 'Repaired en/T13n0412 still contains markdown emphasis');
      assert.ok(fixedEnT13.paragraphs[4][1].split('\n').length >= 4, 'Repaired p[4] gāthā lost 4-line breaks');
      assert.ok(fixedEnT13.paragraphs[5][1].split('\n').length >= 2, 'Repaired p[5] short gāthā lost 2-line breaks');

      // Step 4: Real Chromium CanonTextView Pure & Bilingual gāthā typography
      const manifest = readGzipJson(path.join(outDir, 'manifest.json.gz'));
      const browser = await ctx.getBrowserRuntime();

      for (const bilingual of [false, true]) {
        const sel = bilingual ? '.scripture-bilingual-col p' : '.canon-text-body p';
        const res = await browser.renderComponentAndMeasure(
          'CanonTextView',
          {
            item: makeCanonCatalogItem(byId.T13n0412),
            initialText: byId.T13n0412,
            initialLanguage: 'en',
            initialBilingual: bilingual,
            initialManifest: manifest,
            initialTranslationResult: { status: 'ready', data: fixedEnT13 },
          },
          { measureSelectors: [sel] },
        );
        assertCleanBrowserDiagnostics(res, `CanonTextView bilingual=${bilingual}`);
        const items = res.measurements[sel].items;
        assert.ok(items.length >= 4);
        for (const p of items) {
          assert.equal(
            p.whiteSpace,
            'pre-line',
            `[F17] CanonTextView (bilingual=${bilingual}) ${sel} must have white-space: pre-line, got '${p.whiteSpace}'`,
          );
        }
        const gathaItem = items.find((p) => p.text.includes(fixedEnT13.paragraphs[4][1].split('\n')[0]));
        const cueItem = items.find((p) => p.text.includes(fixedEnT13.paragraphs[3][1].slice(0, 20)));
        assert.ok(gathaItem && cueItem);
        assert.ok(
          gathaItem.height >= cueItem.height * 2.0,
          `[F17] CanonTextView (bilingual=${bilingual}) 4-line gāthā (${gathaItem.height}px) not rendered multi-line vs 1-line cue (${cueItem.height}px)`,
        );
      }
    },
  },

  // ----------------------------------------------------------------------------
  // T4-RW-04: Ten Small Mantras & Multi-Mantra Recall + False-Positive Prevention
  // ----------------------------------------------------------------------------
  {
    id: 'T4-RW-04',
    tier: 4,
    area: 'A2',
    areas: ['A1', 'A2', 'A3', 'A4', 'A5'],
    features: ['F03', 'F05', 'F06', 'F13', 'F15'],
    title:
      'Ten Small Mantras & multi-mantra recall + false-positive prevention (T21n1252a, T12n0366, T20n1081, T19n1005A, T19n0976)',
    timeoutMs: 90000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t4-rw-04');
      const FIVE_IDS = ['T21n1252a', 'T12n0366', 'T20n1081', 'T19n1005A', 'T19n0976'];
      const { cbetaDir, inputJsonlGz, docs } = await prepareCorpusFixture(tmp, FIVE_IDS);
      const byId = Object.fromEntries(docs.map((d) => [d.id, d]));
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
          '--context-card-dir',
          path.join(tmp, 'ctx'),
          '--repo-dir',
          REPO_ROOT,
          '--enable-dharani-phonetics',
          '--api-base',
          llm.apiBase,
          '--skip-server-launch',
          '--workers',
          '2',
          '--stages',
          'zh-modern,en,world26',
          '--world-langs',
          'ja,bo,ko,my',
          '--sutra-ids',
          FIVE_IDS.join(','),
        ],
        { timeoutMs: 75000 },
      );
      assert.equal(batchRes.code, 0, `5-sutra multi-mantra batch run failed:\n${batchRes.stderr}`);

      // 1. Authoritative recovery on T21n1252a, T12n0366, T20n1081, T19n1005A
      const recallTargets = [
        { id: 'T21n1252a', idx: '3', re: /mah[āa]dev|parip[ūu]r[ṇn]a|buddh[āa]ya/i },
        { id: 'T12n0366', idx: '3', re: /amit[āa]bh|am[ṛr]todbhave/i },
        { id: 'T20n1081', idx: '3', re: /cakra|cint[āa]ma[ṇn]i|avalokite/i },
        { id: 'T19n1005A', idx: '2', re: /vipulagarbhe|sarva\s*tath[āa]gat/i },
      ];
      for (const t of recallTargets) {
        for (const lang of ['zh-modern', 'en', 'ja', 'bo', 'ko', 'my']) {
          const doc = readGzipJson(path.join(outDir, lang, 'T', `${t.id}.json.gz`));
          const phon = doc.dharaniPhonetics?.[t.idx];
          assert.ok(
            phon &&
              phon.source !== 'llm_reconstructed_provisional' &&
              phon.source !== 'unmatched_chinese_only' &&
              t.re.test(phon.sanskritIast) &&
              phon.ipa &&
              phon.localScript,
            `[F05] ${lang}/${t.id} p[${t.idx}] failed authoritative recovery: ${JSON.stringify(phon)}`,
          );
        }
      }

      // 2. False-positive prevention: T19n0976 p[22] MUST NOT match curated:surangama-dharani
      //    and MUST NOT duplicate p[13]'s matchedEntryId!
      const t0976En = readGzipJson(path.join(outDir, 'en', 'T', 'T19n0976.json.gz'));
      const p13 = t0976En.dharaniPhonetics?.['13'];
      const p22 = t0976En.dharaniPhonetics?.['22'];
      if (p22 && p22.matchedEntryId) {
        assert.ok(
          !String(p22.matchedEntryId).includes('surangama-dharani'),
          `[F05] FALSE POSITIVE: T19n0976 p[22] hijacked curated:surangama-dharani! p22=${JSON.stringify(p22)}`,
        );
        if (p13 && p13.matchedEntryId) {
          assert.notEqual(
            p22.matchedEntryId,
            p13.matchedEntryId,
            `[F05] 1-to-1 sutra uniqueness violated: T19n0976 p[22] inherited same matchedEntryId as p[13] (${p13.matchedEntryId})`,
          );
        }
      }

      // 3. Byte-for-byte kind==='d' preservation across all 30 files + Post-QA 30/30 PASS
      for (const cid of FIVE_IDS) {
        const src = byId[cid];
        for (const lang of ['zh-modern', 'en', 'ja', 'bo', 'ko', 'my']) {
          const doc = readGzipJson(path.join(outDir, lang, 'T', `${cid}.json.gz`));
          assert.equal(doc.paragraphs.length, src.paragraphs.length);
          for (let i = 0; i < src.paragraphs.length; i += 1) {
            if (src.paragraphs[i][0] === 'd') {
              assert.equal(doc.paragraphs[i][1], src.paragraphs[i][1], `[A1] ${lang}/${cid} p[${i}] kind==='d' mutated`);
            }
          }
        }
      }

      const { res: qaRes, report: qaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
      ]);
      assert.equal(qaRes.code, 0, `[F15] 5-sutra multi-mantra QA failed:\n${qaRes.stdout}\n${qaRes.stderr}`);
      assert.equal(qaReport.passedFiles, 30);
      assert.equal(qaReport.failedFiles, 0);
      assert.ok(qaReport.averageQaScore >= 98.0);
    },
  },

  // ----------------------------------------------------------------------------
  // T4-RW-05: Lotus Sutra Ch. 26 (T09n0262) Unmarked kind==='t' Dharani Journey
  // ----------------------------------------------------------------------------
  {
    id: 'T4-RW-05',
    tier: 4,
    area: 'A1',
    areas: ['A1', 'A2', 'A3', 'A4', 'A6'],
    features: ['F03', 'F05', 'F13', 'F15', 'F17'],
    title:
      "Lotus Sutra Ch. 26 (T09n0262) unmarked kind==='t' dharani full-stack journey (prepare -> 3-pass zh-modern,en,ja,bo -> QA -> Chromium both readers search & copy)",
    timeoutMs: 90000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t4-rw-05');
      const { cbetaDir, inputJsonlGz, records, docs } = await prepareCorpusFixture(tmp, ['T09n0262']);
      const canonDoc = docs[0];
      const ptMap = records[0].passthrough || records[0].passthroughMap || {};
      assert.equal(ptMap['4'], 'unmarked_phonetic_dharani');
      assert.ok(!ptMap['5'], 'Numbered prose p[5] must NOT be passthrough');
      assert.equal(ptMap['6'], 'dharani_block');

      const outDir = path.join(tmp, 'out');
      const LOTUS_SEARCH_TOKEN = 'lotusch26anyemanye';

      const llm = await startHeirloomMockLlm({
        handler(req, defaultRespond) {
          if (req.stage === 'dharani_reconstruct' && req.promptText.includes('安爾')) {
            return `oṃ ${LOTUS_SEARCH_TOKEN} citte śānte mukte dhāraṇī svāhā`;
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
          path.join(tmp, 'logs'),
          '--context-card-dir',
          path.join(tmp, 'ctx'),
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
          'ja,bo',
          '--sutra-ids',
          'T09n0262',
        ],
        { timeoutMs: 60000 },
      );
      assert.equal(batchRes.code, 0, `Lotus Ch. 26 3-pass run failed:\n${batchRes.stderr}`);

      // Verify across zh-modern, en, ja, bo: p[4] verbatim, p[5] translated, p[6] verbatim, phonetics on BOTH 4 & 6
      for (const lang of ['zh-modern', 'en', 'ja', 'bo']) {
        const doc = readGzipJson(path.join(outDir, lang, 'T', 'T09n0262.json.gz'));
        assert.equal(doc.paragraphs[4][0], 't');
        assert.equal(doc.paragraphs[4][1].trim(), canonDoc.paragraphs[4][1].trim(), `[A1] ${lang} mutated unmarked p[4]`);
        assert.notEqual(doc.paragraphs[5][1].trim(), canonDoc.paragraphs[5][1].trim(), `[A1] ${lang} failed to translate numbered prose p[5]`);
        assert.equal(doc.paragraphs[6][1], canonDoc.paragraphs[6][1], `[A1] ${lang} mutated kind==='d' p[6]`);
        assert.ok(
          doc.dharaniPhonetics?.['4']?.sanskritIast && doc.dharaniPhonetics?.['4']?.localScript,
          `[F03] Missing dharaniPhonetics['4'] on ${lang}/T09n0262`,
        );
        assert.ok(
          doc.dharaniPhonetics?.['6']?.sanskritIast && doc.dharaniPhonetics?.['6']?.localScript,
          `[F05] Missing dharaniPhonetics['6'] on ${lang}/T09n0262`,
        );
      }

      // QA passes 4/4 on clean output & fails when p[4] is translated
      const { res: qaRes, report: qaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
      ]);
      assert.equal(qaRes.code, 0, `Lotus Ch. 26 QA failed:\n${qaRes.stdout}\n${qaRes.stderr}`);
      assert.equal(qaReport.passedFiles, 4);
      assert.equal(qaReport.failedFiles, 0);

      const mutDir = path.join(tmp, 'mut_lotus');
      const docEn = readGzipJson(path.join(outDir, 'en', 'T', 'T09n0262.json.gz'));
      const mutDoc = structuredClone(docEn);
      mutDoc.paragraphs[4] = ['t', 'Erroneously translated Lotus chapter twenty six mantra into English prose.'];
      writeTranslationsTree(mutDir, { version: '1.1.0', docsByLang: { en: [mutDoc] } });
      const { res: mutQaRes } = await runQaAudit(mutDir, cbetaDir, tmp, ['--min-score', '95.0']);
      assert.notEqual(mutQaRes.code, 0, '[F15] QA must reject mutated unmarked kind==="t" dhāraṇī p[4]');

      // Real Chromium verification in BOTH CanonTextView & InlineOriginalTextPanel
      const manifest = readGzipJson(path.join(outDir, 'manifest.json.gz'));
      const p4Phon = docEn.dharaniPhonetics['4'];
      const searchTok = p4Phon.sanskritIast.split(/\s+/).find((w) => w.length >= 5) || LOTUS_SEARCH_TOKEN;
      const browser = await ctx.getBrowserRuntime();

      const canonViewRes = await browser.renderComponentAndMeasure(
        'CanonTextView',
        {
          item: makeCanonCatalogItem(canonDoc),
          initialText: canonDoc,
          initialLanguage: 'en',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: docEn },
        },
        { searchQuery: searchTok },
      );
      assertCleanBrowserDiagnostics(canonViewRes, 'CanonTextView T09n0262');
      assert.ok(
        canonViewRes.phoneticsCards.some((c) => c.paraIndex === '4'),
        `[F17] CanonTextView did not render/match unmarked kind==='t' p[4] phonetics on search '${searchTok}'`,
      );

      const inlineSearchRes = await browser.renderComponentAndMeasure(
        'InlineOriginalTextPanel',
        {
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: 'en',
          initialBilingual: true,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: docEn },
        },
        { searchQuery: searchTok },
      );
      assertCleanBrowserDiagnostics(inlineSearchRes, 'InlineOriginalTextPanel T09n0262');
      assert.ok(
        inlineSearchRes.phoneticsCards.some((c) => c.paraIndex === '4'),
        `[F17] InlineOriginalTextPanel (bilingual) did not render/match p[4] phonetics on search '${searchTok}'`,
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
        { clickCopy: true },
      );
      assert.ok(inlineCopyRes.clipboardLog.length >= 1, 'Clipboard copy failed in InlineOriginalTextPanel');
      const clip = inlineCopyRes.clipboardLog[inlineCopyRes.clipboardLog.length - 1];
      assert.ok(
        clip.includes(p4Phon.sanskritIast) || clip.includes(p4Phon.localScript),
        `[F17] Clipboard copy omitted unmarked kind==='t' p[4] phonetics:\n${clip.slice(0, 800)}`,
      );
    },
  },

  // ----------------------------------------------------------------------------
  // T4-RW-06: Giant Sutra Mid-Run Crash, .partial/ Resume & Proportional Sub-Chunking
  // ----------------------------------------------------------------------------
  {
    id: 'T4-RW-06',
    tier: 4,
    area: 'A4',
    areas: ['A1', 'A3', 'A4'],
    features: ['F02', 'F04', 'F12', 'F15'],
    title:
      'Giant sutra mid-run crash, .partial/ checkpoint resume & proportional sub-chunking (T20n1153 + 35+ paras + >2100c prose + raw_latin_dharani)',
    timeoutMs: 120000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t4-rw-06');
      const giantDoc = buildGiantT20n1153Doc(32); // 38 total paragraphs, 35+ translatable!
      const { cbetaDir, inputJsonlGz, records } = await prepareCorpusFixture(tmp, [giantDoc]);
      const rec = records[0];
      const totalChunks = (rec.chunkPlan || []).length;
      const p3Subs = (rec.chunkPlan || []).filter((c) => c.mode === 'sub_para' && c.paraIndex === 3);
      assert.ok(giantDoc.paragraphs.length >= 38, `Expected >=38 paragraphs, got ${giantDoc.paragraphs.length}`);
      assert.ok(p3Subs.length >= 2, `Expected >=2 sub_para chunks for >2,100c p[3], got ${p3Subs.length}`);
      assert.ok(totalChunks >= 30, `Expected >=30 chunks to cross 25-unit checkpoint, got ${totalChunks}`);

      const outDir = path.join(tmp, 'out');
      const logDir = path.join(tmp, 'logs');
      const ctxDir = path.join(tmp, 'ctx');

      const SUB_SLICE_SECTIONS = [
        '第一分节启首：薄伽梵安住王舍城耆阇崛山清净道场，从顶门放大智慧光明普照十方世界。',
        '第二分节中段：若有善男子与善女人洗浴洁身，至诚受持书写读诵并供养此陀罗尼。',
        '第三分节收尾：世尊复告阿难陀及十方诸大菩萨摩诃萨，令众生于五蕴六道三界中安住清净无畏三摩地。',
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
                    baseObj.translations[k] = `${SUB_SLICE_SECTIONS[0]}${baseObj.translations[k]}`;
                  } else if (t.includes('曼荼羅壇場儀軌')) {
                    baseObj.translations[k] = `${SUB_SLICE_SECTIONS[1]}${baseObj.translations[k]}`;
                  } else if (t.includes('恆河沙數諸大功德')) {
                    baseObj.translations[k] = `${baseObj.translations[k]}${SUB_SLICE_SECTIONS[2]}`;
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

      // Step 1: Pass 1 crashes via setCrashAfterRequests(26)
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
        `[F12] Expected intra-sutra checkpoint saved after 25+ units before HTTP 500 crash: checked ${candidatePartials.join(', ')}`,
      );
      const ckptCount = fs
        .readFileSync(partialFile, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean).length;
      assert.ok(ckptCount >= 25, `[F12] Expected >=25 checkpointed lines in ${partialFile}, found ${ckptCount}`);

      // Step 2: Resume skips checkpointed units and completes Pass 1 + Pass 2 + Pass 3 (ja)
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
        { timeoutMs: 70000 },
      );
      assert.equal(resumeRes.code, 0, `Resume after crash failed:\n${resumeRes.stderr}`);

      const resumeZhCalls = llm.requests.filter(
        (r) => r.stage === 'zh-modern-batch' || r.stage === 'zh-modern-single',
      ).length;
      assert.ok(
        resumeZhCalls < totalChunks - 15,
        `[F12] Resume failed to skip checkpointed Pass 1 units (made ${resumeZhCalls} calls for ${totalChunks} chunks)`,
      );

      // Step 3: Verify proportional sentence-snapped ref slices in Pass 3 (ja) prompts for p[3].
      // Match sub-chunks deterministically by `[Original Classical Chinese]` source text (Pass 3 runs concurrently).
      const jaReqs = llm.requests.filter(
        (r) =>
          r.stage === 'world26' &&
          r.detectedLang === 'ja' &&
          r.promptText.includes('[Reference Modern Chinese]:'),
      );
      const jaP3Reqs = jaReqs.filter(
        (r) =>
          r.promptText.includes('第一分节启首') ||
          r.promptText.includes('第二分节中段') ||
          r.promptText.includes('第三分节收尾'),
      );
      assert.ok(jaP3Reqs.length >= 2, `[F04] Expected >=2 Pass 3 sub-chunk ref requests for p[3], got ${jaP3Reqs.length}`);
      const extractOrigAndRef = (promptText) => {
        const origM = /\[Original Classical Chinese\]:\n([\s\S]*?)(?:\n\n\[|$)/.exec(promptText);
        const refM = /\[Reference Modern Chinese\]:\n([\s\S]*?)(?:\n\n\[|\n\nOutput ONLY|$)/.exec(promptText);
        return { orig: origM ? origM[1] : '', ref: refM ? refM[1] : '' };
      };
      const jaSub0 = jaReqs.find((r) => extractOrigAndRef(r.promptText).orig.includes('耆闍崛山中，與大苾芻眾萬二千人俱'));
      const jaSubLast = jaReqs.find((r) => extractOrigAndRef(r.promptText).orig.includes('恆河沙數諸大功德'));
      assert.ok(jaSub0, '[F04] Missing Pass 3 (ja) request for p[3] opening sub-chunk');
      assert.ok(jaSubLast, '[F04] Missing Pass 3 (ja) request for p[3] closing sub-chunk');
      const ref0 = extractOrigAndRef(jaSub0.promptText).ref;
      const refLast = extractOrigAndRef(jaSubLast.promptText).ref;
      assert.ok(
        ref0.includes('第一分节启首') && !ref0.includes('第三分节收尾'),
        `[F04] Sub-chunk 0 ref missed opening sentence or bled into closing slice:\n${ref0.slice(0, 600)}`,
      );
      assert.ok(
        refLast.includes('第三分节收尾') && !refLast.includes('第一分节启首'),
        `[F04] Final sub-chunk ref missed closing sentence or bled into opening slice:\n${refLast.slice(0, 600)}`,
      );

      // Step 4: Verify raw_latin_dharani byte-identical across all langs + lang="sa-Latn" rendering
      for (const lang of ['zh-modern', 'en', 'ja']) {
        const doc = readGzipJson(path.join(outDir, lang, 'T', 'T20n1153.json.gz'));
        assert.equal(doc.paragraphs.length, giantDoc.paragraphs.length);
        assert.equal(doc.paragraphs[2][1], giantDoc.paragraphs[2][1], `[A1] raw_latin_dharani mutated in ${lang}`);
      }

      const enDoc = readGzipJson(path.join(outDir, 'en', 'T', 'T20n1153.json.gz'));
      const manifest = readGzipJson(path.join(outDir, 'manifest.json.gz'));
      // Render raw-Latin dhāraṇī block as kind==='d' to verify Reader lang="sa-Latn" contract
      const latinDharaniDoc = {
        ...giantDoc,
        paragraphs: [giantDoc.paragraphs[1], ['d', giantDoc.paragraphs[2][1]]],
      };
      const latinTransDoc = {
        ...enDoc,
        paragraphs: [enDoc.paragraphs[1], ['d', enDoc.paragraphs[2][1]]],
      };
      const html = await renderCanonTextView({
        item: makeCanonCatalogItem(latinDharaniDoc),
        initialText: latinDharaniDoc,
        initialLanguage: 'en',
        initialBilingual: false,
        initialManifest: manifest,
        initialTranslationResult: { status: 'ready', data: latinTransDoc },
      });
      assert.match(
        html,
        /<p[^>]*class="[^"]*canon-dharani[^"]*"[^>]*lang="sa-Latn"|<p[^>]*lang="sa-Latn"[^>]*class="[^"]*canon-dharani[^"]*"/,
        '[A1/F17] Raw-Latin dhāraṇī block must render with lang="sa-Latn"',
      );

      // Step 5: Hardened QA passes 100/100 (0 hard fails, >= 98.0)
      const { res: qaRes, report: qaReport } = await runQaAudit(outDir, cbetaDir, tmp, [
        '--min-score',
        '98.0',
      ]);
      assert.equal(qaRes.code, 0, `Giant resumed sutra failed QA:\n${qaRes.stdout}\n${qaRes.stderr}`);
      assert.equal(qaReport.passedFiles, 3);
      assert.equal(qaReport.failedFiles, 0);
      assert.ok(qaReport.averageQaScore >= 98.0);
    },
  },

  // ----------------------------------------------------------------------------
  // T4-RW-07: End-to-End v1.0.0 -> v1.1.0 Release, Ref-Collision Protection, HF Sync & Chromium Upgrade
  // ----------------------------------------------------------------------------
  {
    id: 'T4-RW-07',
    tier: 4,
    area: 'A5',
    areas: ['A5', 'A6', 'A7'],
    features: ['F16', 'F17', 'F18', 'F19'],
    title:
      'End-to-end v1.0.0 -> v1.1.0 release, ref-collision protection, HF sync & zero-stale-cache Chromium upgrade',
    timeoutMs: 90000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t4-rw-07');
      const doc1002 = buildCbetaFixtureDoc('T19n1002');
      const doc0251 = buildCbetaFixtureDoc('T08n0251');

      const v1Dir = path.join(tmp, 'v1_0_0');
      const v2Dir = path.join(tmp, 'v1_1_0');
      writeTranslationsTree(v1Dir, {
        version: '1.0.0',
        docsByLang: {
          en: [makeValidTranslationDoc(doc1002, 'en', { title: 'V100_BASELINE_EN_TITLE' })],
          'zh-modern': [makeValidTranslationDoc(doc0251, 'zh-modern', { title: 'V100_旧版白话心经' })],
        },
      });
      writeTranslationsTree(v2Dir, {
        version: '1.1.0',
        docsByLang: {
          en: [makeValidTranslationDoc(doc1002, 'en', { title: 'V110_HEIRLOOM_EN_TITLE' })],
          'zh-modern': [makeValidTranslationDoc(doc0251, 'zh-modern', { title: 'V110_传世白话心经' })],
        },
      });

      // 1. Package v1.0.0 cleanly
      const pkgV1 = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        v1Dir,
        '--out-dir',
        path.join(tmp, 'pkg_v1'),
        '--version',
        '1.0.0',
      ]);
      assert.equal(pkgV1.code, 0, `v1.0.0 packaging failed:\n${pkgV1.stderr}`);

      // 2. Test v* rejection AND branch-collision rejection against BOTH offline bare git repo AND spy bin
      const bareRepo = await createBareGitRepoWithBranches(path.join(tmp, 'git_fixture'), [
        'main',
        'cdn-translations-v1',
      ]);
      const spy = createFakeGhGitBin(tmp, {
        remoteBranches: ['main', 'cdn-translations-v1', 'production'],
      });

      const vTagFail = await runPythonScript(
        'scripts/package_translations_release.py',
        [
          '--translations-dir',
          v2Dir,
          '--out-dir',
          path.join(tmp, 'pkg_bad_v'),
          '--version',
          '1.1.0',
          '--release-tag',
          'v1.1.0',
        ],
        { env: spy.envWithPath() },
      );
      assert.notEqual(vTagFail.code, 0, '[F18] v1.1.0 tag MUST be rejected');

      // Real offline bare-repo branch-collision guard test (uses real git ls-remote against local bareDir!)
      const bareCollisionFail = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        v2Dir,
        '--out-dir',
        path.join(tmp, 'pkg_bad_bare'),
        '--version',
        '1.1.0',
        '--release-tag',
        'cdn-translations-v1',
        '--git-remote',
        bareRepo.bareDir,
        '--check-ref-collision',
      ]);
      assert.notEqual(
        bareCollisionFail.code,
        0,
        '[F18] Packager MUST reject cdn-translations-v1 colliding with bare repo branch refs/heads/cdn-translations-v1',
      );

      // Spy --upload-gh-release branch-collision guard test (zero gh release create/upload!)
      const spyCollisionFail = await runPythonScript(
        'scripts/package_translations_release.py',
        [
          '--translations-dir',
          v2Dir,
          '--out-dir',
          path.join(tmp, 'pkg_bad_spy'),
          '--version',
          '1.1.0',
          '--release-tag',
          'cdn-translations-v1',
          '--upload-gh-release',
        ],
        { env: spy.envWithPath() },
      );
      assert.notEqual(spyCollisionFail.code, 0, '[F18] --upload-gh-release MUST fail on cdn-translations-v1 collision');
      assert.equal(
        spy.readLog().filter((e) => e.tool === 'gh' && e.argv[0] === 'release' && ['create', 'upload'].includes(e.argv[1]))
          .length,
        0,
        '[F18] Zero gh release mutations permitted when branch collision detected',
      );

      // Non-colliding `translations-cdn-v1` SUCCEEDS
      const pkgRelDir = path.join(tmp, 'pkg_v2_rel');
      const descRelPath = path.join(tmp, 'desc_rel.json');
      const okRel = await runPythonScript(
        'scripts/package_translations_release.py',
        [
          '--translations-dir',
          v2Dir,
          '--out-dir',
          pkgRelDir,
          '--version',
          '1.1.0',
          '--release-tag',
          'translations-cdn-v1',
          '--upload-gh-release',
          '--descriptor-out',
          descRelPath,
        ],
        { env: spy.envWithPath() },
      );
      assert.equal(okRel.code, 0, `translations-cdn-v1 release failed:\n${okRel.stderr}`);
      const descRel = JSON.parse(fs.readFileSync(descRelPath, 'utf8'));
      assert.equal(descRel.version, '1.1.0');
      assert.ok(descRel.bundles[0].url.includes('/releases/download/translations-cdn-v1/'));

      // 3. Offline deploy-hf-and-cf.sh --sync-translations-only
      const cdn = await startMockCdnServer({ rootDir: pkgRelDir, stripPrefixes: [] });
      ctx.registerCleanup(() => cdn.close());
      const descLocalPath = path.join(tmp, 'desc_local.json');
      const okLocal = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        v2Dir,
        '--out-dir',
        pkgRelDir,
        '--version',
        '1.1.0',
        '--allow-local-url',
        '--base-url',
        cdn.baseUrl,
        '--descriptor-out',
        descLocalPath,
      ]);
      assert.equal(okLocal.code, 0);

      const hfStub = createStubHfHubPackage(tmp);
      const deployTmp = path.join(tmp, 'deploy_tmp');
      fs.mkdirSync(deployTmp, { recursive: true });
      const syncRes = await runBash('scripts/deploy-hf-and-cf.sh', ['--sync-translations-only'], {
        env: {
          ...hfStub.envWithPythonPath(),
          HF_TOKEN: 'hf_e2e_dummy',
          HF_MODEL_ID: 'bhrum108/sarva-dharani-kosa-tts',
          TRANSLATIONS_RELEASE_FILE: descLocalPath,
          TMPDIR: deployTmp,
        },
        timeoutMs: 30000,
      });
      assert.equal(syncRes.code, 0, `Offline HF sync failed:\n${syncRes.stdout}\n${syncRes.stderr}`);
      const uploadedManifest = readGzipJson(path.join(hfStub.uploadedSnapshotDir, 'manifest.json.gz'));
      assert.equal(uploadedManifest.version, '1.1.0');

      // 4. Edge function manifest short non-immutable TTL
      const edgeManifest = await invokeHfCdnFunction(
        'https://sarvakosa.com/hf-cdn/translations/manifest.json.gz',
        { paramsPath: ['translations', 'manifest.json.gz'] },
      );
      assert.equal(edgeManifest.status, 200);
      assert.ok(edgeManifest.upstreamCalls[0]?.init?.cf?.cacheTtl <= 300);
      assert.ok(!/immutable/i.test(edgeManifest.headers['cache-control'] || ''));
      assert.match(edgeManifest.headers['cache-control'] || '', /max-age=300/i);

      // 5. Real Chromium window.caches v1.0.0 -> v1.1.0 upgrade, stale eviction & offline serving
      const browser = await ctx.getBrowserRuntime();
      const upRes = await browser.runCacheUpgradeScenario({
        v1Dir,
        v2Dir,
        scriptureId: 'T19n1002',
        lang: 'en',
        testOfflineAfterUpgrade: true,
      });
      assertCleanBrowserDiagnostics(upRes, 'runCacheUpgradeScenario T4-RW-07');
      assert.equal(upRes.step1.manifestVersion, '1.0.0');
      assert.equal(upRes.step1.result.data.title, 'V100_BASELINE_EN_TITLE');
      assert.equal(upRes.step2.manifestVersion, '1.1.0');
      assert.equal(upRes.step2.result.data.title, 'V110_HEIRLOOM_EN_TITLE');
      assert.ok(
        upRes.step2.cacheKeys.includes('/_translations_cache_v1/1.1.0/en/T/T19n1002.json.gz'),
        `Missing v1.1.0 cache key: ${JSON.stringify(upRes.step2.cacheKeys)}`,
      );
      assert.ok(
        !upRes.step2.cacheKeys.some((k) => k.includes('/1.0.0/')),
        `Stale v1.0.0 cache key not evicted: ${JSON.stringify(upRes.step2.cacheKeys)}`,
      );
      assert.equal(upRes.step3Offline.result.status, 'ready');
      assert.equal(upRes.step3Offline.result.data.title, 'V110_HEIRLOOM_EN_TITLE');
    },
  },

  // ----------------------------------------------------------------------------
  // T4-RW-08: Live Repository Production-Hygiene, Release Schema & Offline Degradation Audit
  // ----------------------------------------------------------------------------
  {
    id: 'T4-RW-08',
    tier: 4,
    area: 'A7',
    areas: ['A3', 'A6', 'A7'],
    features: ['F15', 'F16', 'F17', 'F18', 'F19'],
    title:
      'Live repository production-hygiene, release schema (v1.1.0 + translations-cdn-v1) & offline degradation audit',
    timeoutMs: 90000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t4-rw-08');

      // 1. Production workflow isolation (.github/workflows/deploy-cloudflare-prod.yml)
      const prodWfPath = path.join(REPO_ROOT, '.github/workflows/deploy-cloudflare-prod.yml');
      const hfWfPath = path.join(REPO_ROOT, '.github/workflows/deploy-hf.yml');
      assert.ok(fs.existsSync(prodWfPath), 'Missing .github/workflows/deploy-cloudflare-prod.yml');
      assert.ok(fs.existsSync(hfWfPath), 'Missing .github/workflows/deploy-hf.yml');
      const prodWf = fs.readFileSync(prodWfPath, 'utf8');
      assert.match(prodWf, /production/, 'deploy-cloudflare-prod.yml must gate on production branch');
      assert.match(prodWf, /v\*/, 'deploy-cloudflare-prod.yml must gate on v* tags');
      assert.ok(
        !prodWf.includes('translations-cdn-v1'),
        'deploy-cloudflare-prod.yml must remain strictly isolated from non-v* translations-cdn-v1',
      );

      // 2. Zero v*/V* local git tags & zero .agents/teamwork/ files tracked in git
      const tagRes = await runGit(['tag', '-l']);
      assert.equal(tagRes.code, 0, `git tag -l failed: ${tagRes.stderr}`);
      const vTags = tagRes.stdout
        .split('\n')
        .map((t) => t.trim())
        .filter((t) => /^[vV]/.test(t));
      assert.deepEqual(vTags, [], `[Red Line] Forbidden v*/V* git tags detected locally: ${vTags.join(', ')}`);

      const trackedAgents = await runGit(['ls-files', '.agents/']);
      assert.equal(trackedAgents.code, 0, `git ls-files .agents/ failed: ${trackedAgents.stderr}`);
      assert.equal(
        trackedAgents.stdout.trim(),
        '',
        `[Red Line] .agents/ files must NEVER be tracked in git:\n${trackedAgents.stdout}`,
      );

      // 3. Zero /api/translate runtime regression in frontend translation service
      const svcSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'src/services/translations/scriptureTranslationService.ts'),
        'utf8',
      );
      assert.ok(!svcSrc.includes('/api/translate'), 'Forbidden /api/translate runtime call in scriptureTranslationService.ts');
      assert.ok(!svcSrc.includes('/qa-api/'), 'Forbidden /qa-api/ runtime call in scriptureTranslationService.ts');

      // 4. Offline cached fallback + honest role="status" unavailable state for un-prebaked sutra in Reader UI
      const canonDoc = buildCbetaFixtureDoc('T08n0251');
      const cachedEn = makeValidTranslationDoc(canonDoc, 'en');
      const cachedManifest = {
        version: '1.1.0',
        generatedAt: '2026-12-04T12:00:00Z',
        models: { en: 'Mitra-Translate-Qwen3.5-9.0B-Q8_0' },
        languages: ['en'],
        scriptures: { T08n0251: ['en'] },
        counts: { en: 1 },
      };

      const svc = await importSrcModule('src/services/translations/scriptureTranslationService.ts', {
        fresh: true,
      });
      const offlineRes = await withBrowserGlobals(
        {
          initialCaches: {
            'sarva-scripture-translations-v1': {
              '/_translations_cache_v1/manifest.json.gz': cachedManifest,
              '/_translations_cache_v1/1.1.0/en/T/T08n0251.json.gz': cachedEn,
            },
          },
          fetchImpl: async () => {
            throw new TypeError('Simulated total offline network outage');
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          const m = await svc.loadTranslationManifest();
          const hit = await svc.loadScriptureTranslation('T08n0251', 'en');
          const unavailLangs = svc.getAvailableLanguagesForScripture(m, 'T99n9999');
          const miss = await svc.loadScriptureTranslation('T99n9999', 'en');
          return { m, hit, unavailLangs, miss };
        },
      );
      assert.equal(offlineRes.m?.version, '1.1.0', '[F16] Offline manifest fallback failed');
      assert.equal(offlineRes.hit.status, 'ready', '[F16] Offline cached shard fallback failed');
      assert.equal(offlineRes.hit.data.title, cachedEn.title);
      assert.deepEqual(offlineRes.unavailLangs, [], 'Un-prebaked sutra must have zero available languages in manifest');
      assert.notEqual(offlineRes.miss.status, 'ready', 'Offline un-prebaked sutra must NEVER fabricate a ready translation');

      // Render unavailable state in BOTH CanonTextView & InlineOriginalTextPanel -> honest role="status" & original zh-Hant preserved
      const unbakedDoc = buildCbetaFixtureDoc('T19n1002');
      const canonUnavailHtml = await renderCanonTextView({
        item: makeCanonCatalogItem(unbakedDoc),
        initialText: unbakedDoc,
        initialLanguage: 'en',
        initialBilingual: false,
        initialManifest: cachedManifest,
        initialTranslationResult: { status: 'unavailable', reason: 'not_in_manifest' },
      });
      const inlineUnavailHtml = await renderInlineOriginalTextPanel({
        entry: makeDharaniEntryForCanon(unbakedDoc),
        initialLoadedSource: makeUniversalLoadedSource(unbakedDoc),
        initialLanguage: 'en',
        initialBilingual: false,
        initialManifest: cachedManifest,
        initialTranslationResult: { status: 'unavailable', reason: 'not_in_manifest' },
      });
      for (const [name, html] of [
        ['CanonTextView', canonUnavailHtml],
        ['InlineOriginalTextPanel', inlineUnavailHtml],
      ]) {
        assert.match(html, /role="status"/, `[F17] ${name} unavailable state missing honest role="status" notice`);
        assert.ok(
          html.includes(unbakedDoc.paragraphs[2][1]),
          `[A1/F17] ${name} unavailable fallback must preserve original verbatim sutra text`,
        );
      }

      // 5. Optional live QA parity check when HEIRLOOM_E2E_TRANSLATIONS_DIR & HEIRLOOM_E2E_CBETA_DIR are provided
      if (ctx.translationsDirOverride && ctx.cbetaDirOverride) {
        const { res: liveQaRes, report: liveQaReport } = await runQaAudit(
          ctx.translationsDirOverride,
          ctx.cbetaDirOverride,
          tmp,
          ['--min-score', '98.0'],
        );
        assert.equal(
          liveQaRes.code,
          0,
          `[F15/F19] Live HEIRLOOM_E2E_TRANSLATIONS_DIR failed hardened QA:\n${liveQaRes.stdout}\n${liveQaRes.stderr}`,
        );
        assert.equal(liveQaReport.failedFiles, 0);
        assert.ok(liveQaReport.averageQaScore >= 98.0);
      }

      // 6. Live data/translations-release.json Contract 3 + >= 1.1.0 + translations-cdn-v1 (Progressive Testability!)
      const relPath = path.join(REPO_ROOT, 'data/translations-release.json');
      assert.ok(fs.existsSync(relPath), 'Missing data/translations-release.json');
      const desc = JSON.parse(fs.readFileSync(relPath, 'utf8'));
      assert.equal(typeof desc.version, 'string', 'data/translations-release.json missing string version');
      assert.ok(
        Array.isArray(desc.bundles) && desc.bundles.length > 0,
        'data/translations-release.json must declare non-empty bundles array',
      );
      for (const b of desc.bundles) {
        assert.equal(typeof b.name, 'string');
        assert.match(b.url, /^https:\/\//, `Bundle URL must use https://: ${b.url}`);
        assert.match(b.sha256, /^[0-9a-f]{64}$/, `Invalid sha256 in release descriptor: ${b.sha256}`);
        assert.ok(Number.isInteger(b.sizeBytes) && b.sizeBytes > 0, `Invalid sizeBytes: ${b.sizeBytes}`);
      }
      assert.ok(
        semverGte(desc.version, '1.1.0'),
        `[F19 Progressive Gate] data/translations-release.json version is '${desc.version}' (expected >= 1.1.0 once M4 ships heirloom v1.1.0 release)`,
      );
      for (const b of desc.bundles) {
        assert.ok(
          b.url.includes('/releases/download/translations-cdn-v1/'),
          `[F18/F19 Progressive Gate] Release bundle URL must point to non-v*, non-colliding GitHub Release 'translations-cdn-v1', got: ${b.url}`,
        );
        assert.ok(
          !/\/releases\/download\/[vV]/.test(b.url),
          `[Red Line] Release URL must NEVER reference a v* tag: ${b.url}`,
        );
      }
    },
  },
];
