/**
 * tests/e2e/heirloom_translations/tier2_boundary_corner.mjs
 *
 * Tier 2 — Boundary, Corner & Negative Opaque-Box E2E Tests
 * Exactly 42 tests: 6 per Feature Area (A1–A7), IDs T2-A1-01..06 .. T2-A7-01..06.
 *
 * Strictly opaque-box & progressive-testable against PROJECT.md Contracts 1–4
 * and Feature Inventory F01–F19. Zero weakened assertions, zero conditional skips,
 * zero repo mutations, guaranteed per-test cleanup via RuntimeContext.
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
  readGzipJson,
  runBash,
  runGit,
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
  createMockCacheStorage,
  importSrcModule,
  invokeHfCdnFunction,
  makeCanonCatalogItem,
  makeDharaniEntryForCanon,
  makeGzipJsonResponse,
  makeUniversalLoadedSource,
  renderCanonTextView,
  renderInlineOriginalTextPanel,
  withBrowserGlobals,
} from './lib/frontend_runtime.mjs';

// ==============================================================================
// Local Shared Helpers
// ==============================================================================

function readGzipJsonl(filePath) {
  const text = zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8');
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function getPassthroughMap(rec) {
  return rec.passthrough || rec.passthroughMap || {};
}

function makeCanonTextFile(canonDoc) {
  return {
    id: canonDoc.id,
    collection: canonDoc.collection || /^([A-Z]{1,3})\d/.exec(canonDoc.id)?.[1] || 'T',
    vol: canonDoc.vol || 'T19',
    title: canonDoc.title,
    byline: canonDoc.byline || '',
    url: `https://cbetaonline.dila.edu.tw/zh/${canonDoc.id}`,
    paragraphs: canonDoc.paragraphs,
    dharani: canonDoc.paragraphs
      .filter(([k]) => k === 'd')
      .map(([, text], idx) => ({ title: `咒段 ${idx + 1}`, text })),
  };
}

function makeSimpleManifest(version, canonId, languages) {
  const counts = {};
  const models = {};
  for (const l of languages) {
    counts[l] = 1;
    models[l] = l === 'en' ? 'Mitra-Translate-Qwen3.5-9.0B-Q8_0' : 'gemma-4-26B-A4B-it-UD-IQ4_XS';
  }
  return {
    version,
    generatedAt: '2026-12-04T12:00:00Z',
    models,
    languages,
    scriptures: { [canonId]: languages },
    counts,
  };
}

async function runPrepareCorpus(canonDir, outDir, repoRoot = REPO_ROOT) {
  return runPythonScript('scripts/prepare_translation_corpus.py', [
    '--repo-root',
    repoRoot,
    '--canon-dir',
    canonDir,
    '--out-dir',
    outDir,
  ]);
}

async function runQaCli(translationsDir, cbetaDir, extraArgs = []) {
  return runPythonScript('scripts/verify_translations_qa.py', [
    '--translations-dir',
    translationsDir,
    '--cbeta-dir',
    cbetaDir,
    ...extraArgs,
  ]);
}

async function startHeirloomMockLlmServer(options = {}) {
  const { handler: initialUserHandler, ...baseOpts } = options;
  let userHandler = typeof initialUserHandler === 'function' ? initialUserHandler : null;
  const idxByLang = new Map();
  const getIdx = (lang, key) => {
    let m = idxByLang.get(lang);
    if (!m) {
      m = new Map();
      idxByLang.set(lang, m);
    }
    if (!m.has(key)) m.set(key, m.size);
    return m.get(key);
  };

  const fixSamaya = (promptText, outText) => {
    if (!promptText.includes('三昧耶') || typeof outText !== 'string') return outText;
    let res = outText;
    if (/sam[āa]dhi/i.test(res) && !/samaya/i.test(res)) {
      res = res.replace(/sam[āa]dhi/gi, 'samaya');
    }
    if (res.includes('三昧') && !res.includes('三昧耶')) {
      res = res.replace(/三昧/g, '三昧耶');
    }
    return res;
  };

  const buildSmartDefault = (req, fallbackDefault) => {
    if (req.stage === 'mitra') {
      const marker = 'Here is a piece of text to translate:';
      const pos = req.promptText.lastIndexOf(marker);
      if (pos >= 0) {
        let src = req.promptText.slice(pos + marker.length);
        const endM = /\nProvide\s+(?:only\s+the\s+(?:translation|plain-text)|your\s+translation)/i.exec(src);
        if (endM) src = src.slice(0, endM.index);
        src = src.trim();
        const lang = LANG_TRANSLATION_BANKS[req.detectedLang] ? req.detectedLang : 'en';
        const bank = LANG_TRANSLATION_BANKS[lang];
        const isHeading =
          req.promptText.includes('scripture title, fascicle heading') ||
          req.promptText.includes('This is a scripture title or heading');
        const isGatha =
          req.promptText.includes('This passage is Buddhist verse (gāthā)') ||
          req.promptText.includes('This is Buddhist verse (gāthā)');
        const idx = getIdx(lang, src);
        if (isHeading) {
          return src.includes('譯') && bank.byline ? bank.byline : bank.title;
        }
        if (isGatha) {
          const lineCount = Math.max(
            4,
            src
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean).length,
          );
          const lines = [];
          for (let i = 0; i < lineCount; i += 1) {
            lines.push(bank.verses[(idx + i) % bank.verses.length]);
          }
          return lines.join('\n');
        }
        if (src.length <= 18) {
          return lang === 'en'
            ? 'At that time the World-Honored One spoke in verse:'
            : bank.verses[idx % bank.verses.length];
        }
        return fixSamaya(src, synthesizeParagraphTranslation(lang, 't', src, idx));
      }
    }
    return fixSamaya(req.promptText, fallbackDefault());
  };

  const llm = await startMockLlmServer({
    ...baseOpts,
    handler: (req, fallbackDefault) => {
      const smartDefault = () => buildSmartDefault(req, fallbackDefault);
      if (userHandler) return userHandler(req, smartDefault);
      return smartDefault();
    },
  });

  llm.setHandler = (fn) => {
    userHandler = typeof fn === 'function' ? fn : null;
  };
  return llm;
}

// ==============================================================================
// Exported Tier 2 Tests (42 Tests = 6 per Area A1–A7)
// ==============================================================================

export const TIER2_TESTS = [
  // --------------------------------------------------------------------------
  // AREA A1: Xuanzang Five Untranslatables — Boundary & Negative (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T2-A1-01',
    tier: 2,
    area: 'A1',
    features: ['F15'],
    title: "1-char simplification & 1-trailing-space mutation on kind==='d' both hard-fail QA",
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a1-01');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t08 = buildCbetaFixtureDoc('T08n0251');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t08]);

      const simplifiedD = makeValidTranslationDoc(t08, 'zh-modern');
      simplifiedD.paragraphs[4][1] = simplifiedD.paragraphs[4][1].replace('揭諦', '揭谛'); // 1 char simplified

      const whitespaceD = makeValidTranslationDoc(t08, 'en');
      whitespaceD.paragraphs[4][1] = `${whitespaceD.paragraphs[4][1]} `; // 1 trailing space added

      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: {
          'zh-modern': [simplifiedD],
          en: [whitespaceD],
        },
      });

      const qa = await runQaCli(transDir, cbetaDir, ['--report-json', reportPath]);
      assert.notEqual(qa.code, 0, 'Mutated kind===d shards must fail QA with non-zero exit');
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      assert.equal(report.failedFiles, 2);
      for (const r of report.results) {
        assert.equal(r.status, 'FAIL', `Expected FAIL for ${r.lang}`);
        assert.ok(r.qaScore <= 49.0, `Expected qaScore <= 49.0 for ${r.lang}, got ${r.qaScore}`);
        assert.ok(
          r.hardErrors.some((e) => /DHARANI_MUTATED/i.test(e)),
          `Expected DHARANI_MUTATED hard error for ${r.lang}, got ${JSON.stringify(r.hardErrors)}`,
        );
      }
    },
  },

  {
    id: 'T2-A1-02',
    tier: 2,
    area: 'A1',
    features: ['F15'],
    title: 'Mutated raw_latin_dharani & mutated unmarked_phonetic_dharani both hard-fail QA',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a1-02');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t20 = buildCbetaFixtureDoc('T20n1153');
      const t09 = buildCbetaFixtureDoc('T09n0262');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t20, t09]);

      const mutRawLatin = makeValidTranslationDoc(t20, 'en');
      mutRawLatin.paragraphs[2][1] = 'Homage to all Tathāgatas, Oṃ jewel-light mantra svāhā.'; // paraphrased raw_latin_dharani

      const mutUnmarked = makeValidTranslationDoc(t09, 'en');
      mutUnmarked.paragraphs[4][1] = 'Anye, manye, mane, mamane — paraphrased Lotus dhāraṇī in English.'; // translated unmarked

      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: { en: [mutRawLatin, mutUnmarked] },
      });

      const qa = await runQaCli(transDir, cbetaDir, ['--report-json', reportPath]);
      assert.notEqual(qa.code, 0, 'Mutated raw_latin_dharani / unmarked_phonetic_dharani must fail QA');
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      assert.equal(report.failedFiles, 2, `Both mutated passthrough dhāraṇīs must hard-fail: ${JSON.stringify(report.results)}`);
      for (const r of report.results) {
        assert.equal(r.status, 'FAIL', `Expected FAIL for ${r.id}`);
        assert.ok(r.qaScore <= 49.0, `Expected qaScore <= 49.0 for ${r.id}, got ${r.qaScore}`);
        assert.ok(r.hardErrors.length > 0, `Expected hard error for verbatim passthrough mutation on ${r.id}`);
      }
    },
  },

  {
    id: 'T2-A1-03',
    tier: 2,
    area: 'A1',
    features: ['F13', 'F15'],
    title: 'Numbered prose enumeration (一)(二)(三)(四) NOT misclassified as unmarked dhāraṇī',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a1-03');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const t09 = buildCbetaFixtureDoc('T09n0262');
      const numberedProse = t09.paragraphs[5][1];
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t09]);

      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);
      const rec = readGzipJsonl(path.join(prepDir, 'translations-input-v1.jsonl.gz'))[0];
      const pt = getPassthroughMap(rec);
      assert.equal(
        pt['5'],
        undefined,
        `Numbered prose p[5] was misclassified as passthrough (${pt['5']})`,
      );

      const chunkParaIds = new Set();
      for (const c of rec.chunkPlan || []) {
        if (Array.isArray(c.paraIndices)) c.paraIndices.forEach((p) => chunkParaIds.add(p));
        if (typeof c.paraIndex === 'number') chunkParaIds.add(c.paraIndex);
      }
      assert.ok(chunkParaIds.has(5), 'Numbered prose p[5] must be scheduled in chunkPlan');

      const llm = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      const batch = await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir,
        '--version',
        '1.1.0',
        '--stages',
        'zh-modern,en',
        '--sutra-ids',
        'T09n0262',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '2',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      const enDoc = readGzipJson(path.join(transDir, 'en', 'T', 'T09n0262.json.gz'));
      assert.notEqual(enDoc.paragraphs[5][1], numberedProse, 'Numbered prose p[5] must be translated into English');
      assert.ok(!/[\u4e00-\u9fff]/.test(enDoc.paragraphs[5][1]), 'Translated English p[5] must have 0 CJK chars');

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `QA failed:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T2-A1-04',
    tier: 2,
    area: 'A1',
    features: ['F15'],
    title: "Paragraph count mismatch & kind swap ('d'->'t') hard-fail QA with exact alignment errors",
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a1-04');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t08 = buildCbetaFixtureDoc('T08n0251');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t08]);

      const droppedPara = makeValidTranslationDoc(t08, 'en');
      droppedPara.paragraphs.pop(); // 4 instead of 5

      const swappedKind = makeValidTranslationDoc(t08, 'fr');
      swappedKind.paragraphs[4][0] = 't'; // swapped 'd' -> 't'

      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: { en: [droppedPara], fr: [swappedKind] },
      });

      const qa = await runQaCli(transDir, cbetaDir, ['--report-json', reportPath]);
      assert.notEqual(qa.code, 0, 'Paragraph length/kind mismatches must fail QA');
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      const byLang = Object.fromEntries(report.results.map((r) => [r.lang, r]));

      assert.equal(byLang.en.status, 'FAIL');
      assert.ok(
        byLang.en.hardErrors.some((e) => /PARAGRAPH_LENGTH_MISMATCH/i.test(e)),
        `Expected PARAGRAPH_LENGTH_MISMATCH, got ${JSON.stringify(byLang.en.hardErrors)}`,
      );
      assert.equal(byLang.fr.status, 'FAIL');
      assert.ok(
        byLang.fr.hardErrors.some((e) => /KIND_MISMATCH/i.test(e)),
        `Expected KIND_MISMATCH, got ${JSON.stringify(byLang.fr.hardErrors)}`,
      );
    },
  },

  {
    id: 'T2-A1-05',
    tier: 2,
    area: 'A1',
    features: ['F13', 'F15'],
    title: '100% passthrough / dhāraṇī-only sutra completes full prepare -> batch -> QA chain with zero crashes',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a1-05');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const dharaniOnly = {
        id: 'T19n1002',
        collection: 'T',
        vol: 'T19',
        title: '純咒語陀羅尼經',
        byline: '唐不空譯',
        dharani: 2,
        paragraphs: [
          ['t', 'No. 1002'],
          ['d', '唵阿謨伽尾嚧左曩摩賀母捺囉(二合)麼抳鉢納麼(二合)入嚩(二合)攞鉢囉(二合)韈哆野吽'],
          ['d', '揭諦揭諦波羅揭諦波羅僧揭諦菩提薩婆訶'],
        ],
      };
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [dharaniOnly]);

      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed on 100% passthrough sutra:\n${prep.stderr}`);
      const rec = readGzipJsonl(path.join(prepDir, 'translations-input-v1.jsonl.gz'))[0];
      assert.deepEqual(rec.chunkPlan, [], 'Expected empty chunkPlan for 100% passthrough sutra');

      const llm = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      const batch = await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir,
        '--version',
        '1.1.0',
        '--stages',
        'zh-modern,en,world26',
        '--world-langs',
        'ja',
        '--sutra-ids',
        'T19n1002',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '2',
      ]);
      assert.equal(batch.code, 0, `batch crashed on 100% passthrough sutra:\n${batch.stdout}\n${batch.stderr}`);

      const manifest = readGzipJson(path.join(transDir, 'manifest.json.gz'));
      assert.ok(manifest.scriptures.T19n1002, '100% passthrough sutra missing from manifest.json.gz');
      for (const lang of ['zh-modern', 'en', 'ja']) {
        const doc = readGzipJson(path.join(transDir, lang, 'T', 'T19n1002.json.gz'));
        assert.deepEqual(doc.paragraphs, dharaniOnly.paragraphs, `Verbatim mismatch in ${lang}`);
      }

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `QA failed on 100% passthrough sutra:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T2-A1-06',
    tier: 2,
    area: 'A1',
    features: ['F17'],
    title: "UI emits lang='sa-Latn' on Latin kind==='d' vs lang='zh-Hant' on Han kind==='d' in both reader components",
    async run() {
      const canonDoc = {
        id: 'T20n1153',
        collection: 'T',
        vol: 'T20',
        title: '梵漢雙咒測試經',
        byline: '唐不空譯',
        dharani: 2,
        paragraphs: [
          ['t', '爾時世尊宣說二咒。'],
          ['d', 'oṃ maṇi padme hūṃ svāhā'], // Latin-only kind==='d'
          ['d', '揭諦揭諦波羅揭諦波羅僧揭諦菩提薩婆訶'], // Han kind==='d'
        ],
      };
      const enDoc = makeValidTranslationDoc(canonDoc, 'en');
      const manifest = makeSimpleManifest('1.1.0', 'T20n1153', ['en']);

      const canonHtml = await renderCanonTextView({
        item: makeCanonCatalogItem(canonDoc),
        initialText: makeCanonTextFile(canonDoc),
        initialLanguage: 'en',
        initialBilingual: false,
        initialManifest: manifest,
        initialTranslationResult: { status: 'ready', data: enDoc },
      });
      assert.match(
        canonHtml,
        /<p[^>]*lang="sa-Latn"[^>]*>[\s\S]*?oṃ maṇi padme hūṃ svāhā[\s\S]*?<\/p>/i,
        `CanonTextView must emit lang="sa-Latn" on Latin kind==='d'`,
      );
      assert.match(
        canonHtml,
        /<p[^>]*lang="zh-Hant"[^>]*>[\s\S]*?揭諦揭諦波羅揭諦[\s\S]*?<\/p>/,
        `CanonTextView must preserve lang="zh-Hant" on Han kind==='d'`,
      );

      const inlineHtml = await renderInlineOriginalTextPanel({
        entry: makeDharaniEntryForCanon(canonDoc),
        initialLoadedSource: makeUniversalLoadedSource(canonDoc),
        initialLanguage: 'en',
        initialBilingual: false,
        initialManifest: manifest,
        initialTranslationResult: { status: 'ready', data: enDoc },
      });
      assert.match(
        inlineHtml,
        /<p[^>]*lang="sa-Latn"[^>]*>[\s\S]*?oṃ maṇi padme hūṃ svāhā[\s\S]*?<\/p>/i,
        `InlineOriginalTextPanel must emit lang="sa-Latn" on Latin kind==='d'`,
      );
      assert.match(
        inlineHtml,
        /<p[^>]*lang="zh-Hant"[^>]*>[\s\S]*?揭諦揭諦波羅揭諦[\s\S]*?<\/p>/,
        `InlineOriginalTextPanel must preserve lang="zh-Hant" on Han kind==='d'`,
      );
    },
  },

  // --------------------------------------------------------------------------
  // AREA A2: 28-Language Dhāraṇī Phonetics — Boundary & Negative (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T2-A2-01',
    tier: 2,
    area: 'A2',
    features: ['F05'],
    title: 'F05 T19n0976 p[22] multi-block false-positive & 1-to-1 sutra uniqueness guard',
    timeoutMs: 60000,
    async run() {
      const t19 = buildCbetaFixtureDoc('T19n0976');
      const py = `
import json, pathlib, sys
import dharani_phonetics as dp

payload = json.loads(sys.stdin.read())
idx = dp.build_sanskrit_dharani_index(pathlib.Path(payload["repoRoot"]))
res = dp.build_dharani_phonetics_for_doc(
    "T19n0976",
    payload["paragraphs"],
    "en",
    idx,
    title_zh=payload["title"],
)
print(json.dumps({"p13": res.get("13"), "p22": res.get("22"), "p23": res.get("23")}, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, {
        inputJson: { repoRoot: REPO_ROOT, paragraphs: t19.paragraphs, title: t19.title },
        timeoutMs: 55000,
      });
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      const { p13, p22, p23 } = res.json;

      assert.ok(p13 && p13.sanskritIast.length > 100, `Expected p[13] to match full Śūraṅgama: ${JSON.stringify(p13)}`);
      assert.ok(p22, 'Expected entry for p[22]');
      assert.notEqual(
        p22.matchedEntryId,
        p13.matchedEntryId,
        `F05 1-to-1 guard violated: p[22] falsely inherited p[13]'s matchedEntryId '${p13.matchedEntryId}'`,
      );
      assert.ok(p23, 'Expected entry for p[23]');
      assert.equal(
        p23.source,
        'unmatched_chinese_only',
        `Ultra-short 3-char '唵啞吽' at p[23] must not falsely match full mantra; got ${JSON.stringify(p23)}`,
      );
    },
  },

  {
    id: 'T2-A2-02',
    tier: 2,
    area: 'A2',
    features: ['F06'],
    title: 'Tibetan (bo) cross-word-boundary safety (oṃ dharmāḥ, oṃ ratna, namo padma, hūṃ traṃ)',
    async run() {
      const py = `
import json
import dharani_phonetics as dp

inputs = ["oṃ dharmāḥ", "oṃ ratna", "namo padma", "hūṃ traṃ"]
out = {s: dp.iast_to_tibetan(s) for s in inputs}
print(json.dumps(out, ensure_ascii=False))
`;
      const res = await runPythonExpr(py);
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      const d = res.json;

      assert.ok(
        d['oṃ dharmāḥ'].startsWith('ཨོཾ'),
        `F06 Tibetan word-boundary bug: 'oṃ' corrupted before 'dharmāḥ' -> ${d['oṃ dharmāḥ']}`,
      );
      assert.ok(
        d['oṃ ratna'].startsWith('ཨོཾ'),
        `F06 Tibetan word-boundary bug: 'oṃ' corrupted before 'ratna' -> ${d['oṃ ratna']}`,
      );
      assert.ok(
        d['namo padma'].startsWith('ན་མོ'),
        `F06 Tibetan word-boundary bug: 'namo' corrupted before 'padma' -> ${d['namo padma']}`,
      );
      assert.ok(
        d['hūṃ traṃ'].startsWith('ཧཱུྃ'),
        `F06 Tibetan word-boundary bug: 'hūṃ' corrupted before 'traṃ' -> ${d['hūṃ traṃ']}`,
      );
    },
  },

  {
    id: 'T2-A2-03',
    tier: 2,
    area: 'A2',
    features: ['F05', 'F06'],
    title: "Embedded Latin IAST kind==='d' direct recognition (ṁ->ṃ, NFC, zero pipes, 0 LLM fallback calls)",
    timeoutMs: 60000,
    async run() {
      const py = `
import json, pathlib, sys
import dharani_phonetics as dp

idx = dp.build_sanskrit_dharani_index(pathlib.Path(sys.stdin.read().strip()))
llm_calls = []
def spy_llm(zh, title):
    llm_calls.append((zh, title))
    return "oṃ svāhā"

out = {}
for lang in ("bo", "th", "ja", "en"):
    res = dp.build_dharani_phonetics_for_doc(
        "T20n1153",
        [["d", "o\\u006d\\u0307 man\\u0323i padme hu\\u0304m\\u0307 ||"]],
        lang,
        idx,
        llm_reconstruct_fn=spy_llm,
    )
    out[lang] = res.get("0")
print(json.dumps({"llmCalls": len(llm_calls), "out": out}, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, { input: REPO_ROOT, timeoutMs: 55000 });
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      assert.equal(res.json.llmCalls, 0, 'Embedded Latin IAST must be recognized directly with 0 LLM fallback calls');

      for (const lang of ['bo', 'th', 'ja', 'en']) {
        const entry = res.json.out[lang];
        assert.ok(entry, `Missing phonetic entry for ${lang}`);
        assert.equal(entry.sanskritIast, 'oṃ maṇi padme hūṃ', `Expected NFC normalized IAST, got '${entry.sanskritIast}'`);
        assert.ok(!entry.sanskritIast.includes('|'), 'Pipes must be stripped');
        assert.ok(entry.ipa.length > 0 && entry.localScript.length > 0, `Missing ipa/localScript for ${lang}`);
      }
    },
  },

  {
    id: 'T2-A2-04',
    tier: 2,
    area: 'A2',
    features: ['F03', 'F05'],
    title: 'validate_reconstructed_iast & provisional LLM fallback reject CJK, English prose & length mismatch while accepting valid IAST',
    timeoutMs: 60000,
    async run() {
      const py = `
import json, pathlib, sys
import dharani_phonetics as dp

idx = dp.build_sanskrit_dharani_index(pathlib.Path(sys.stdin.read().strip()))
short_zh = "唵嚩日囉薩怛嚩吽"
long_zh = "唵鉢囉底嚩日囉羯囉摩薩怛嚩悉地吽發吒莎嚩訶" * 3

cases = {
    "cjk_leak": dp.build_dharani_phonetics_for_doc(
        "T99n9991", [["d", short_zh]], "en", idx,
        llm_reconstruct_fn=lambda zh, t: "这是咒语 oṃ svāhā"
    )["0"],
    "english_prose": dp.build_dharani_phonetics_for_doc(
        "T99n9992", [["d", short_zh]], "en", idx,
        llm_reconstruct_fn=lambda zh, t: "Here is the Sanskrit reconstruction: oṃ svāhā"
    )["0"],
    "length_mismatch": dp.build_dharani_phonetics_for_doc(
        "T99n9993", [["d", long_zh]], "en", idx,
        llm_reconstruct_fn=lambda zh, t: "oṃ"
    )["0"],
    "valid": dp.build_dharani_phonetics_for_doc(
        "T99n9994", [["d", short_zh]], "en", idx,
        llm_reconstruct_fn=lambda zh, t: "oṃ vajrasattva hūṃ"
    )["0"],
}
print(json.dumps(cases, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, { input: REPO_ROOT, timeoutMs: 55000 });
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      const c = res.json;

      for (const badKey of ['cjk_leak', 'english_prose', 'length_mismatch']) {
        assert.equal(
          c[badKey].source,
          'unmatched_chinese_only',
          `Case '${badKey}' must be rejected to unmatched_chinese_only, got ${JSON.stringify(c[badKey])}`,
        );
        assert.equal(c[badKey].sanskritIast, '', `Rejected case '${badKey}' must emit empty sanskritIast`);
        assert.equal(c[badKey].ipa, '', `Rejected case '${badKey}' must emit empty ipa`);
        assert.equal(c[badKey].localScript, '', `Rejected case '${badKey}' must emit empty localScript`);
      }

      assert.equal(c.valid.source, 'llm_reconstructed_provisional');
      assert.equal(c.valid.sanskritIast, 'oṃ vajrasattva hūṃ');
      assert.ok(c.valid.ipa.length > 0 && c.valid.localScript.length > 0);
    },
  },

  {
    id: 'T2-A2-05',
    tier: 2,
    area: 'A2',
    features: ['F06'],
    title: 'Empty, punctuation-only & NFD-vs-NFC IAST transliteration parity across all 28 STATIC_28_LANGS',
    async run() {
      const py = `
import json, sys
import dharani_phonetics as dp

langs = json.loads(sys.stdin.read())["langs"]
nfc = "oṃ śrī svāhā"
nfd = "o\\u006d\\u0323 s\\u0301ri\\u0304 sva\\u0304ha\\u0304"

results = {}
for lang in langs:
    results[lang] = {
        "empty": dp.transliterate_iast_for_lang("", lang),
        "punct": dp.transliterate_iast_for_lang("| ॥ ()", lang),
        "nfc": dp.transliterate_iast_for_lang(nfc, lang),
        "nfd": dp.transliterate_iast_for_lang(nfd, lang),
    }
print(json.dumps(results, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, { inputJson: { langs: STATIC_28_LANGS } });
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);

      for (const lang of STATIC_28_LANGS) {
        const r = res.json[lang];
        assert.equal(r.empty, '', `Empty input must return "" for ${lang}`);
        assert.equal(r.punct, '', `Punctuation-only input must return "" for ${lang}`);
        assert.ok(r.nfc.length > 0, `NFC output empty for ${lang}`);
        assert.equal(r.nfd, r.nfc, `NFD vs NFC parity failed for ${lang}: '${r.nfd}' !== '${r.nfc}'`);
      }
    },
  },

  {
    id: 'T2-A2-06',
    tier: 2,
    area: 'A2',
    features: ['F03'],
    title: 'unmarked_dharani_fn wiring attaches phonetics to Lotus Ch. 26 p[4] while skipping numbered prose p[5], plus repeated block dedup',
    timeoutMs: 60000,
    async run() {
      const t09 = buildCbetaFixtureDoc('T09n0262');
      const py = `
import hashlib, json, pathlib, sys
import dharani_phonetics as dp
import prepare_translation_corpus as ptc

payload = json.loads(sys.stdin.read())
idx = dp.build_sanskrit_dharani_index(pathlib.Path(payload["repoRoot"]))

# Test unmarked_dharani_fn wiring on Lotus Ch. 26 (p[4] unmarked vs p[5] numbered prose)
unmarked_res = dp.build_dharani_phonetics_for_doc(
    "T09n0262",
    payload["t09Paras"],
    "en",
    idx,
    title_zh=payload["t09Title"],
    llm_reconstruct_fn=lambda zh, t: "anye manye mane mamane citte carite svāhā",
    unmarked_dharani_fn=ptc.is_unmarked_phonetic_dharani,
)

# Test cross-block dedup when two identical unmatched kind==='d' blocks occur
shared = "唵鉢囉底嚩日囉羯囉摩薩怛嚩悉地吽發吒莎嚩訶"
calls = []
cache = {}
def cached_llm(zh, title):
    h = hashlib.sha256(zh.strip().encode("utf-8")).hexdigest()
    if h in cache:
        return cache[h]
    calls.append(h)
    cache[h] = "oṃ prativajra karma sattva siddhi hūṃ phaṭ svāhā"
    return cache[h]

dup_res = dp.build_dharani_phonetics_for_doc(
    "T99n9905",
    [["d", shared], ["d", shared]],
    "ja",
    idx,
    llm_reconstruct_fn=cached_llm,
)
print(json.dumps({
    "unmarkedKeys": sorted(unmarked_res.keys()),
    "p4": unmarked_res.get("4"),
    "dupKeys": sorted(dup_res.keys()),
    "dupCalls": len(calls),
    "dup0": dup_res.get("0"),
    "dup1": dup_res.get("1"),
}, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, {
        inputJson: { repoRoot: REPO_ROOT, t09Paras: t09.paragraphs, t09Title: t09.title },
        timeoutMs: 55000,
      });
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      const d = res.json;

      assert.ok(d.unmarkedKeys.includes('4'), `Expected unmarked p[4] in keys: ${JSON.stringify(d.unmarkedKeys)}`);
      assert.ok(d.unmarkedKeys.includes('6'), `Expected kind===d p[6] in keys: ${JSON.stringify(d.unmarkedKeys)}`);
      assert.ok(!d.unmarkedKeys.includes('5'), `Numbered prose p[5] must NOT receive phonetics`);
      assert.equal(d.p4.paraIndex, 4);
      assert.equal(d.dupCalls, 1, 'Expected 1 LLM call for duplicate unmatched dhāraṇīs with sha256 cache');
      assert.equal(d.dup0.sanskritIast, d.dup1.sanskritIast);
    },
  },

  // --------------------------------------------------------------------------
  // AREA A3: Hardened Heirloom Academic QA Engine CLI — Boundary/Negative (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T2-A3-01',
    tier: 2,
    area: 'A3',
    features: ['F01', 'F15'],
    title: 'Gemma-4 thinking channel, all special tokens, preamble, HTML, markdown & JSON-escape leaks rejected by QA',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a3-01');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const artifacts = [
        { id: 'T08n0201', hard: true, payload: '<|channel>thought\nplanning steps<channel|>The Bodhisattva clearly beheld all five aggregates as empty.' },
        { id: 'T08n0202', hard: true, payload: 'thought\ninternal chain of thought\n<channel|>The Bodhisattva clearly beheld all five aggregates as empty.' },
        { id: 'T08n0203', hard: true, payload: '<thought>checking terms</thought>The Bodhisattva clearly beheld all five aggregates as empty.' },
        { id: 'T08n0204', hard: true, payload: '<start_of_turn>model\nThe Bodhisattva clearly beheld all five aggregates as empty.' },
        { id: 'T08n0205', hard: true, payload: 'The Bodhisattva clearly beheld all five aggregates as empty.<|eot_id|>' },
        { id: 'T08n0206', hard: true, payload: '<|assistant|>The Bodhisattva clearly beheld all five aggregates as empty.' },
        { id: 'T08n0207', hard: true, payload: '<|message|>The Bodhisattva clearly beheld all five aggregates as empty.' },
        { id: 'T08n0208', hard: true, payload: '<think>reasoning</think>The Bodhisattva clearly beheld all five aggregates as empty.' },
        { id: 'T08n0209', hard: false, payload: 'Here is the translation: The Bodhisattva clearly beheld all five aggregates as empty.' },
        { id: 'T08n0210', hard: false, payload: 'The Bodhisattva clearly beheld<br>all five aggregates&nbsp;as empty.' },
        { id: 'T08n0211', hard: false, payload: '# Heading\n```text\nThe Bodhisattva clearly beheld all five aggregates as empty.\n```' },
        { id: 'T08n0212', hard: false, payload: 'The Bodhisattva\\nbeheld \\u4e00 all five aggregates as empty.' },
      ];

      const base = buildCbetaFixtureDoc('T08n0251');
      const srcDocs = artifacts.map((a) => ({ ...base, id: a.id }));
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, srcDocs);

      const enDocs = artifacts.map((a, idx) => {
        const d = makeValidTranslationDoc(srcDocs[idx], 'en');
        d.paragraphs[2][1] = a.payload;
        return d;
      });
      writeTranslationsTree(transDir, { version: '1.1.0', docsByLang: { en: enDocs } });

      const qa = await runQaCli(transDir, cbetaDir, ['--no-manifest', '--report-json', reportPath]);
      assert.notEqual(qa.code, 0, 'Injected thinking/special-token/markup artifacts must fail QA');
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));

      for (const a of artifacts) {
        const r = byId[a.id];
        assert.ok(r, `Missing QA result for ${a.id}`);
        if (a.hard) {
          assert.equal(r.status, 'FAIL', `Thinking/special token artifact ${a.id} MUST hard-fail, got ${JSON.stringify(r)}`);
          assert.ok(r.qaScore <= 49.0, `Expected qaScore <= 49.0 for ${a.id}, got ${r.qaScore}`);
        } else {
          assert.ok(
            r.status === 'FAIL' || r.qaScore < 100.0 || r.warnings.length > 0 || r.hardErrors.length > 0,
            `Artifact ${a.id} (${a.payload.slice(0, 32)}) silently scored 100/100 with zero flags!`,
          );
        }
      }
    },
  },

  {
    id: 'T2-A3-02',
    tier: 2,
    area: 'A3',
    features: ['F15'],
    title: 'Linear-time detect_repetition_loop catches periods 1–5, 6–48 & 49–200 cleanly',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a3-02');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const base = buildCbetaFixtureDoc('T08n0251');
      const cases = [
        { id: 'T08n0301', lang: 'en', text: 'abc'.repeat(50) }, // period 3 (1..5)
        { id: 'T08n0302', lang: 'bo', text: 'བོད་'.repeat(40) }, // period 4 Tibetan (1..5)
        { id: 'T08n0303', lang: 'bo', text: 'འཇིམ་རྡོ་ལྟ་བུས་'.repeat(8) }, // period 16 (6..48)
        {
          id: 'T08n0304',
          lang: 'en',
          text: 'The noble Bodhisattva Avalokiteśvara illuminated the emptiness of five aggregates. '.repeat(5), // period 83 (49..200)
        },
      ];

      const srcDocs = cases.map((c) => ({ ...base, id: c.id }));
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, srcDocs);

      const docsByLang = { en: [], bo: [] };
      for (let i = 0; i < cases.length; i += 1) {
        const c = cases[i];
        const d = makeValidTranslationDoc(srcDocs[i], c.lang);
        d.paragraphs[2][1] = c.text;
        docsByLang[c.lang].push(d);
      }
      writeTranslationsTree(transDir, { version: '1.1.0', docsByLang });

      const t0 = Date.now();
      const qa = await runQaCli(transDir, cbetaDir, ['--no-manifest', '--report-json', reportPath]);
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 10000, `Repetition loop detector took too long (${elapsed}ms)`);
      assert.notEqual(qa.code, 0, 'Repetition loops across periods 1..200 must hard-fail QA');

      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      assert.equal(report.failedFiles, 4, `All 4 repetition periods must hard-fail: ${JSON.stringify(report.results)}`);
      for (const r of report.results) {
        assert.equal(r.status, 'FAIL', `Expected FAIL for ${r.id}`);
        assert.ok(
          r.hardErrors.some((e) => /REPETITION_LOOP/i.test(e)),
          `Expected REPETITION_LOOP in hardErrors for ${r.id}, got ${JSON.stringify(r.hardErrors)}`,
        );
      }
    },
  },

  {
    id: 'T2-A3-03',
    tier: 2,
    area: 'A3',
    features: ['F15'],
    title: 'Devanagari word-bounded hi/ne separation + es/pt + id/ms + per-paragraph language switch',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a3-03');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t19 = buildCbetaFixtureDoc('T19n1002');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t19]);

      // (a) Pure Hindi prose (with र inside धर्म/और/द्वारा!) stored under `ne`
      const hindiInNe = makeValidTranslationDoc(t19, 'ne');
      hindiInNe.paragraphs[3][1] =
        'वैरोचन तथागत ने धर्म और प्रज्ञा के द्वारा सभी प्राणियों के लिए यह धारणी उपदेश दिया है। जो लोग इसका पाठ करते हैं, उनके सभी कर्म-आवरण समाप्त हो जाते हैं (यह मूल ग्रंथ का प्रमाणिक संदर्भ है) और वे शांत हो जाते हैं (इस विधि से पवित्र बालू का संस्कार किया जाता है)।';
      hindiInNe.paragraphs[4][1] =
        'सभी प्राणियों के दुःख और अज्ञान इस मंत्र के प्रभाव से दूर होते हैं। यह मार्ग अत्यंत पवित्र है और इसके द्वारा लोग सुखावती शुद्ध क्षेत्र में जन्म लेते हैं।';

      // (b) Pure Nepali prose stored under `hi`
      const nepaliInHi = makeValidTranslationDoc(t19, 'hi');
      nepaliInHi.paragraphs[3][1] =
        'वैरोचन तथागतले धर्म र प्रज्ञाको माध्यमबाट सबै प्राणीहरूका निम्ति यो धारणी उपदेश दिनुभएको छ। जसले यसको पाठ गर्दछन् तिनीहरूको सबै कर्म-आवरण समाप्त हुन्छ (यो मूल ग्रन्थको प्रामाणिक सन्दर्भ हो) अनि मन शान्त हुन्छ (यस विधिले पवित्र बालुवा अभिमन्त्रित गरिन्छ)।';
      nepaliInHi.paragraphs[4][1] =
        'सबै प्राणीहरूको दुःख र अज्ञान यस मन्त्रको प्रभावले नष्ट हुन्छन्। यो मार्ग अत्यन्त पवित्र छ र यसैको बलले प्राणीहरू सुखावती शुद्ध क्षेत्रमा जन्म लिन्छन्।';

      // (c) Spanish prose stored under `pt`
      const esInPt = makeValidTranslationDoc(t19, 'pt');
      esInPt.paragraphs[3][1] =
        'El Tathāgata Vairocana expuso el método del sello dhāraṇī para el beneficio de todos los seres sintientes en los diez puntos cardinales (nota del texto original con referencia canónica) eliminando los obstáculos kármicos mediante la sabiduría (nota ritual sobre la consagración de la arena pura).';
      esInPt.paragraphs[4][1] =
        'Cuando los hijos e hijas de buena familia recitan este mantra con mente pura, los obstáculos del pasado desaparecen y renacen en la tierra pura de Sukhāvatī con el Buda Amitābha.';

      // (d) Indonesian prose stored under `ms`
      const idInMs = makeValidTranslationDoc(t19, 'ms');
      idInMs.paragraphs[3][1] =
        'Tathāgata Vairocana mengajarkan metode mulia ini dengan kebijaksanaan mendalam agar semua makhluk tidak lagi terjebak dalam penderitaan samsara (catatan asli dari kitab suci klasik tentang sumber ajaran) serta mampu mencapai pembebasan sempurna (catatan tentang tata cara pemberkatan pasir suci).';
      idInMs.paragraphs[4][1] =
        'Karena kekuatan tekad sejati para Buddha di sepuluh penjuru, semua rintangan karma buruk para makhluk bisa segera terhapus sehingga mereka terlahir kembali di tanah suci Sukhāvatī.';

      // (e) French doc with one paragraph switched completely to English
      const frSwitch = makeValidTranslationDoc(t19, 'fr');
      frSwitch.paragraphs[4][1] =
        'When beings who have accumulated grave karmic obstructions hear this luminous mantra of Vairocana, they are immediately illuminated by wisdom light, freed from the three lower realms, and reborn in the pure land of Sukhāvatī without any hindrance whatsoever.';

      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: {
          ne: [hindiInNe],
          hi: [nepaliInHi],
          pt: [esInPt],
          ms: [idInMs],
          fr: [frSwitch],
        },
      });

      const qa = await runQaCli(transDir, cbetaDir, ['--no-manifest', '--report-json', reportPath]);
      assert.notEqual(qa.code, 0, 'Language-identity & cross-language switches must fail QA');
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      const byLang = Object.fromEntries(report.results.map((r) => [r.lang, r]));

      assert.equal(byLang.ne.status, 'FAIL', `Pure Hindi stored under 'ne' must hard-fail: ${JSON.stringify(byLang.ne)}`);
      assert.equal(byLang.hi.status, 'FAIL', `Pure Nepali stored under 'hi' must hard-fail: ${JSON.stringify(byLang.hi)}`);
      for (const l of ['pt', 'ms', 'fr']) {
        assert.ok(
          byLang[l].status === 'FAIL' || byLang[l].hardErrors.length > 0 || byLang[l].warnings.length > 0,
          `Confusable/switched language '${l}' was NOT detected by QA: ${JSON.stringify(byLang[l])}`,
        );
      }
    },
  },

  {
    id: 'T2-A3-04',
    tier: 2,
    area: 'A3',
    features: ['F15'],
    title: '1-char CJK in non-CJK, stray Latin in non-Latin, vertical Mongolian, U+FFFD, PUA, CBETA gaiji, CJK punct, deprecated Tibetan NFC & bidi hard-fail',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a3-04');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const base = buildCbetaFixtureDoc('T08n0251');
      const defects = [
        { id: 'T08n0401', lang: 'en', mutate: (s) => `${s} 觉` }, // 1-char CJK leak in en
        { id: 'T08n0402', lang: 'bo', mutate: (s) => `${s} enlightenment` }, // stray Latin in bo
        { id: 'T08n0403', lang: 'km', mutate: (s) => `${s} deva wisdom` }, // stray Latin in km
        { id: 'T08n0404', lang: 'mn', mutate: (s) => `${s} ᠮᠣᠩᠭᠣᠯ` }, // vertical Mongolian U+1800-U+18AF
        { id: 'T08n0405', lang: 'en', mutate: (s) => `${s} \ufffd` }, // U+FFFD replacement char
        { id: 'T08n0406', lang: 'en', mutate: (s) => `${s} \ue001` }, // PUA char
        { id: 'T08n0407', lang: 'zh-modern', mutate: (s) => `${s}[薩-產+(辛/工)]` }, // CBETA gaiji
        { id: 'T08n0408', lang: 'fr', mutate: (s) => `${s} 《Sūtra》` }, // CJK punctuation in non-CJK fr
        { id: 'T08n0409', lang: 'bo', mutate: (s) => `${s} གྷབྷ` }, // deprecated Tibetan NFC U+0F43 / U+0F57
        { id: 'T08n0410', lang: 'ar', mutate: (s) => `${s}\u202e` }, // bidi override U+202E
      ];

      const srcDocs = defects.map((d) => ({ ...base, id: d.id }));
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, srcDocs);

      const docsByLang = {};
      for (let i = 0; i < defects.length; i += 1) {
        const def = defects[i];
        const doc = makeValidTranslationDoc(srcDocs[i], def.lang);
        doc.paragraphs[2][1] = def.mutate(doc.paragraphs[2][1]);
        if (!docsByLang[def.lang]) docsByLang[def.lang] = [];
        docsByLang[def.lang].push(doc);
      }
      writeTranslationsTree(transDir, { version: '1.1.0', docsByLang });

      const qa = await runQaCli(transDir, cbetaDir, ['--no-manifest', '--report-json', reportPath]);
      assert.notEqual(qa.code, 0, 'Encoding/script hygiene defects must fail QA');
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));

      for (const def of defects) {
        const r = byId[def.id];
        assert.ok(r, `Missing QA result for ${def.id}`);
        assert.equal(
          r.status,
          'FAIL',
          `Contract 2B hygiene defect ${def.id} (${def.lang}) must hard-fail; got ${JSON.stringify(r)}`,
        );
      }
    },
  },

  {
    id: 'T2-A3-05',
    tier: 2,
    area: 'A3',
    features: ['F11', 'F15'],
    title: 'zh-modern T2S-folded echo, >=2 semi-classical markers, 500+ Trad-only chars & doctrinal/Abrahamic errors caught by QA',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a3-05');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t19 = buildCbetaFixtureDoc('T19n1002');
      const cases = [
        {
          id: 'T19n0501',
          lang: 'zh-modern',
          desc: 'T2S-folded verbatim classical echo',
          apply: (doc) => {
            doc.paragraphs[4][1] =
              '若诸众生具造十恶、五逆、四重诸罪，身坏命终堕诸恶道，以是真言加持土沙一百八遍，尸陀林中散亡者尸骸上，彼所亡者若在地狱，或饿鬼、傍生中，以一切不空如来不空毗卢遮那如来真实本愿大灌顶光真言加持沙土之力，应时即得光明及身，除诸罪报，舍所苦身，往于西方极乐国土。';
          },
        },
        {
          id: 'T19n0502',
          lang: 'zh-modern',
          desc: '>=2 semi-classical markers (云何/是故/白佛言)',
          apply: (doc) => {
            doc.paragraphs[4][1] =
              '白佛言世尊，云何诸众生皆得解脱？是故当知此真言威力广大，能令一切有情悉皆离苦得乐并往生西方极乐世界净土。';
          },
        },
        {
          id: 'T19n0503',
          lang: 'zh-modern',
          desc: 'Expanded 500+ Traditional-only chars (禪/壇/祕/衆)',
          apply: (doc) => {
            doc.paragraphs[4][1] =
              '修行者在清净禪室与壇场之中受持此祕密真言，能够普度一切苦难衆生脱离轮回并往生西方极乐净土。';
          },
        },
        {
          id: 'T19n0504',
          lang: 'zh-modern',
          desc: 'Doctrinal mistranslation 母陀羅尼 -> 母亲陀罗尼',
          apply: (doc) => {
            doc.paragraphs[3][1] =
              '毗卢遮那如来宣说母亲陀罗尼印法门最为殊胜（出自原经第二十八卷），能消除一切业障并带来清净光明（唐语称为小柏汁，依法加持土沙）。';
          },
        },
        {
          id: 'T19n0505',
          lang: 'en',
          desc: 'Doctrinal 三昧耶 -> samādhi without samaya',
          apply: (doc) => {
            doc.paragraphs[3][1] =
              'Vairocana Tathāgata taught this supreme mātṛkā-dhāraṇī seal and samādhi spiritual method (note from chapter 28 of the scripture) that eradicates karmic obstructions (note on blessing pure sand with the mantra).';
          },
        },
        {
          id: 'T19n0506',
          lang: 'uk',
          desc: 'Ukrainian Christian Помазання',
          apply: (doc) => {
            doc.paragraphs[4][1] =
              'Через священне Помазання Будди Вайрочани всі грішники отримують спасіння та звільняються від страждань у всіх трьох світах.';
          },
        },
        {
          id: 'T19n0507',
          lang: 'ar',
          desc: 'Arabic Christian التكريس',
          apply: (doc) => {
            doc.paragraphs[4][1] =
              'ببركة التكريس المقدس من الله القدير تزول خطايا المذنبين ويدخلون الملكوت السماوي في سلام دائم.';
          },
        },
        {
          id: 'T19n0508',
          lang: 'en',
          desc: 'English Abrahamic sinners',
          apply: (doc) => {
            doc.paragraphs[4][1] =
              'Even grave sinners who hear this mantra are forgiven of their sins by the grace of Almighty God and enter Heaven forever.';
          },
        },
      ];

      const srcDocs = cases.map((c) => ({ ...t19, id: c.id }));
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, srcDocs);

      const docsByLang = {};
      for (let i = 0; i < cases.length; i += 1) {
        const c = cases[i];
        const d = makeValidTranslationDoc(srcDocs[i], c.lang);
        c.apply(d);
        if (!docsByLang[c.lang]) docsByLang[c.lang] = [];
        docsByLang[c.lang].push(d);
      }
      writeTranslationsTree(transDir, { version: '1.1.0', docsByLang });

      const qa = await runQaCli(transDir, cbetaDir, ['--no-manifest', '--report-json', reportPath]);
      assert.notEqual(qa.code, 0, 'F11 & doctrinal/Abrahamic defects must fail QA');
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));

      for (const c of cases) {
        const r = byId[c.id];
        assert.ok(r, `Missing QA result for ${c.id} (${c.desc})`);
        assert.ok(
          r.status === 'FAIL' || r.hardErrors.length > 0 || r.warnings.length > 0,
          `Defect '${c.desc}' (${c.id}) was NOT caught by QA! result=${JSON.stringify(r)}`,
        );
      }
      // Doctrinal & Abrahamic severe cases MUST hard-fail or heavily penalize below 90
      for (const hardId of ['T19n0504', 'T19n0506', 'T19n0507', 'T19n0508']) {
        assert.ok(
          byId[hardId].status === 'FAIL' || byId[hardId].qaScore < 90.0,
          `Severe doctrinal/Abrahamic error ${hardId} scored too high: ${JSON.stringify(byId[hardId])}`,
        );
      }
    },
  },

  {
    id: 'T2-A3-06',
    tier: 2,
    area: 'A3',
    features: ['F15'],
    title: 'Title editorial-note ban, adjacent duplicate, short gāthā flattening, omission floor, inline-note count parity, broken dharaniPhonetics & manifest bijection failures',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a3-06');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t13 = buildCbetaFixtureDoc('T13n0412');
      const t19 = buildCbetaFixtureDoc('T19n1002');
      const sTitleJa = { ...t13, id: 'T13n0601' };
      const sAdjDup = { ...t13, id: 'T13n0602' };
      const sShortGatha = {
        ...t13,
        id: 'T13n0603',
        paragraphs: t13.paragraphs.map((p, idx) =>
          idx === 5 ? ['t', '我今說地藏\n威神不可測\n聞名悉解脫\n永離諸惡道'] : [...p], // 23-char 4-line short gāthā (s_len >= 20)
        ),
      };
      const sOmission = { ...t13, id: 'T13n0604' };
      const sNoteCount = { ...t19, id: 'T19n0605' };
      const sBadPhon = { ...t19, id: 'T19n0606' };
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [
        sTitleJa,
        sAdjDup,
        sShortGatha,
        sOmission,
        sNoteCount,
        sBadPhon,
      ]);

      // 1. Title unsolicited editorial note
      const d1 = makeValidTranslationDoc(sTitleJa, 'ja');
      d1.title = '地蔵菩薩本願経（注：これは翻訳者の補足説明です）';

      // 2. Adjacent duplicate paragraphs when source paragraphs differ
      const d2 = makeValidTranslationDoc(sAdjDup, 'en');
      d2.paragraphs[3][1] = d2.paragraphs[2][1];

      // 3. Flattened short 4-line gāthā (p[5] has s_len == 23 >= 20, 4 lines flattened to 1)
      const d3 = makeValidTranslationDoc(sShortGatha, 'en');
      d3.paragraphs[5][1] = d3.paragraphs[5][1].replace(/\n/g, ' ');

      // 4. Severe omission on s_len >= 20 paragraph
      const d4 = makeValidTranslationDoc(sOmission, 'en');
      d4.paragraphs[6][1] = 'Yes.';

      // 5. Inline-note count parity (source p[3] has 2 notes; output has only 1 unrelated '(1)')
      const d5 = makeValidTranslationDoc(sNoteCount, 'en');
      d5.paragraphs[3][1] =
        'Vairocana Tathāgata taught this supreme mātṛkā-dhāraṇī seal and samaya spiritual method (1) so that all past karmic obstructions are completely extinguished upon hearing the luminous mantra.';

      // 6. Broken dharaniPhonetics (wrong paraIndex, non-dhāraṇī key, CJK in IAST, unmapped ḍ, empty ipa)
      const d6 = makeValidTranslationDoc(sBadPhon, 'en');
      d6.dharaniPhonetics = {
        '2': {
          paraIndex: 99, // mismatch with key '2'!
          source: 'curated',
          matchedEntryId: 'curated:bad',
          sanskritIast: 'oṃ 咒語 svāhā', // CJK leak in IAST!
          ipa: '', // empty IPA despite non-empty sanskritIast!
          localScript: 'oṃ dṛḍha [dṛḍha]', // unmapped ḍ in [...]!
          localLabel: 'Sanskrit IAST + English Pronunciation Guide',
        },
        '4': makeValidDharaniPhoneticEntry(4, 'en'), // key points to prose paragraph, NOT dhāraṇī!
      };

      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: {
          ja: [d1],
          en: [d2, d3, d4, d5, d6],
        },
      });

      // Inject manifest bijection errors: orphan disk file + dangling manifest entry
      const manifestPath = path.join(transDir, 'manifest.json.gz');
      const man = readGzipJson(manifestPath);
      man.scriptures.T99n9999 = ['en']; // dangling manifest entry not on disk
      man.counts.en = 999; // wrong count
      writeGzipJson(manifestPath, man);

      const qa = await runQaCli(transDir, cbetaDir, ['--report-json', reportPath]);
      assert.notEqual(qa.code, 0, 'Combined structural/phonetics/manifest defects must fail QA');
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      const byId = Object.fromEntries(report.results.map((r) => [r.id, r]));

      assert.ok(report.manifestErrors.length > 0, 'Expected strict manifest bijection errors');
      for (const id of ['T13n0601', 'T13n0602', 'T13n0603', 'T13n0604', 'T19n0605', 'T19n0606']) {
        const r = byId[id];
        assert.ok(r, `Missing QA result for ${id}`);
        assert.ok(
          r.status === 'FAIL' || r.hardErrors.length > 0 || r.warnings.length > 0,
          `Defect ${id} was NOT flagged by hardened QA: ${JSON.stringify(r)}`,
        );
      }
      assert.equal(byId.T19n0606.status, 'FAIL', `Broken dharaniPhonetics must hard-fail: ${JSON.stringify(byId.T19n0606)}`);
    },
  },

  // --------------------------------------------------------------------------
  // AREA A4: Batch Translation CLI — Boundary & Negative (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T2-A4-01',
    tier: 2,
    area: 'A4',
    features: ['F02'],
    title: 'F02 T4 low-VRAM (15.0) Step 0 digest cap, [Step0-WARN] on invalid JSON, Pass 3 ctx-safe config & meta max_tokens cap',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a4-01');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');
      const cardsDir = path.join(tmp, 'cards');

      // Build a 20,000-char giant sutra to stress Step 0 digest scaling on T4 (15.0 GiB)
      const chunk = '如是我聞一時薄伽梵住王舍城耆闍崛山中與大苾芻眾及無量菩薩摩訶薩俱宣說大陀羅尼清淨法門。';
      const paragraphs = [['h', '大陀羅尼長經測試卷上']];
      for (let i = 0; i < 40; i += 1) {
        paragraphs.push(['t', chunk.repeat(12)]); // ~528 chars each => >21,000 chars total
      }
      const giant = {
        id: 'T19n1002',
        collection: 'T',
        vol: 'T19',
        title: '大陀羅尼長經測試卷上',
        byline: '唐不空譯',
        dharani: 0,
        paragraphs,
      };
      writeCbetaFixtureDir(canonDir, [giant]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      // Trim input JSONL paragraphs to first 2 translatable for fast Pass 1 execution AFTER Step 0 sees 20k digest
      // Actually keep giant doc in JSONL, only run zh-modern + en on 2-para variant? Better: let's keep 20k in 35 paras and use workers=4 -> mock responds in <1s!
      const llm = await startMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      // Force invalid non-JSON Step 0 response to test [Step0-WARN] logging
      llm.enqueueFault('step0', 'NOT VALID JSON — TRUNCATED OUTPUT');

      const batch = await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir,
        '--version',
        '1.1.0',
        '--stages',
        'zh-modern,en',
        '--sutra-ids',
        'T19n1002',
        '--vram-gb-override',
        '15.0',
        '--context-card-dir',
        cardsDir,
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '4',
      ]);
      assert.equal(batch.code, 0, `T4 low-VRAM run failed:\n${batch.stdout}\n${batch.stderr}`);

      const step0Reqs = llm.requests.filter((r) => r.stage === 'step0');
      assert.ok(step0Reqs.length >= 1, 'Expected Step 0 request');
      assert.ok(
        step0Reqs[0].promptText.length <= 2800,
        `F02 Contract: T4 (15.0 GiB, per_slot_ctx=4096) Step 0 prompt overflowed (${step0Reqs[0].promptText.length} chars > 2800 safe cap)`,
      );

      const combinedLogs = `${batch.stdout}\n${batch.stderr}`;
      assert.ok(
        combinedLogs.includes('[Step0-WARN]'),
        `F02 Contract: Invalid Step 0 JSON parse must emit [Step0-WARN] log; logs=${combinedLogs.slice(0, 600)}`,
      );

      // Verify heading/meta max_tokens tightly capped
      const headingReqs = llm.requests.filter(
        (r) =>
          r.promptText.includes('经卷标题/品名') ||
          r.promptText.includes('scripture title, fascicle heading') ||
          r.promptText.includes('This is a scripture title or heading'),
      );
      assert.ok(headingReqs.length >= 1, 'Expected heading/meta translation request');
      for (const hr of headingReqs) {
        assert.ok(
          typeof hr.max_tokens === 'number' && hr.max_tokens <= 300,
          `F02 Contract: meta/heading max_tokens must be tightly capped (<=300), got ${hr.max_tokens}`,
        );
      }
    },
  },

  {
    id: 'T2-A4-02',
    tier: 2,
    area: 'A4',
    features: ['F04'],
    title: 'F04 proportional sentence-snapped sub_para reference alignment on asymmetric >2,100-char paragraph',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a4-02');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const t20 = buildCbetaFixtureDoc('T20n1153');
      // Use compact sutra with ONLY heading + the >2,100-char p[3] for crisp sub_para reference inspection
      const doc = {
        id: 'T20n1153',
        collection: 'T',
        vol: 'T20',
        title: t20.title,
        byline: t20.byline,
        dharani: 0,
        paragraphs: [
          ['h', t20.title],
          ['t', t20.paragraphs[3][1]], // ~2,200 chars -> splits into 3+ asymmetric sub_para chunks
        ],
      };
      writeCbetaFixtureDir(canonDir, [doc]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      const llm = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      // Provide realistic-length (~1,800-char), well-punctuated English sentences per sub_para so Pass 2 passes inline QA and mid-word slicing in Pass 3 is immediately detectable!
      let enSubSeq = 0;
      llm.setHandler((req, defaultRespond) => {
        if (req.detectedLang === 'en' && req.stage === 'mitra' && !req.promptText.includes('title')) {
          enSubSeq += 1;
          const clauses = [
            `AlphaClause${enSubSeq} records how Vairocana Tathāgata entered profound contemplative absorption on Vulture Peak surrounded by twelve thousand great bhikṣus and countless bodhisattvas.`,
            `BetaClause${enSubSeq} explains how Mahābrahmā and Śakra arose from their seats, arranged their monastic robes, joined their palms in reverence, and petitioned the Buddha for the compassionate dhāraṇī.`,
            `GammaClause${enSubSeq} clarifies that sentient beings burdened by past karmic obstructions may purify their minds through mindful recitation, ethical discipline, and generous offerings to the Three Jewels.`,
            `DeltaClause${enSubSeq} describes the luminous mandala pavilion consecrated with fragrant incense, lotus lamps, and unwavering visualization of Vairocana radiating wisdom light across all ten directions.`,
            `EpsilonClause${enSubSeq} affirms that noble sons and daughters who uphold and copy this universal radiance scripture are protected day and night by the Four Heavenly Kings and Vajrapāṇi Bodhisattva.`,
            `ZetaClause${enSubSeq} relates how reciting the root mantra one hundred and eight times with pure intention fulfills wholesome aspirations and removes afflictions without exception.`,
            `EtaClause${enSubSeq} teaches the practice of blessing pure earth and sand with the authentic vow of all Buddhas so deceased beings are liberated from suffering and reborn in Sukhāvatī.`,
            `ThetaClause${enSubSeq} recounts how the entire assembly of great bodhisattvas, arhats, and celestial guardians rejoiced upon hearing the Dharma and vowed to preserve it throughout future eons.`,
            `IotaClause${enSubSeq} summarizes the boundless virtues equal to the sands of the Ganges River (editorial reference note preserved from the classical commentary on ritual purity and practice).`,
          ];
          return clauses.join(' ');
        }
        return defaultRespond();
      });

      const batch = await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir,
        '--version',
        '1.1.0',
        '--stages',
        'zh-modern,en,world26',
        '--world-langs',
        'fr',
        '--sutra-ids',
        'T20n1153',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '2',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      const frSubReqs = llm.requests.filter(
        (r) =>
          r.detectedLang === 'fr' &&
          r.promptText.includes('[Reference Scholarly English]:') &&
          !r.promptText.includes('scripture title') &&
          !r.promptText.includes('This is a scripture title or heading'),
      );
      assert.ok(frSubReqs.length >= 2, `Expected >=2 Pass 3 sub_para requests, got ${frSubReqs.length}`);

      // Verify clean sentence/word boundary snapping (never starts mid-word or ends mid-word!)
      for (const req of frSubReqs) {
        const m = /\[Reference Scholarly English\]:\n([\s\S]*?)(?:\n\n\[|\n\nCorrection required:|\n\nOutput ONLY|$)/.exec(
          req.promptText,
        );
        assert.ok(m, 'Missing [Reference Scholarly English] block in Pass 3 prompt');
        const slice = m[1].trim();
        assert.ok(slice.length > 20, `Empty/tiny English reference slice: '${slice}'`);
        assert.match(
          slice,
          /^[A-Z]/,
          `F04 Contract: sub_para English ref slice must snap to clean sentence start (not mid-word): '${slice.slice(0, 40)}'`,
        );
        assert.match(
          slice,
          /[.!?。！？)]$/,
          `F04 Contract: sub_para English ref slice must snap to clean sentence end (not mid-word): '${slice.slice(-40)}'`,
        );
      }
    },
  },

  {
    id: 'T2-A4-03',
    tier: 2,
    area: 'A4',
    features: ['F12'],
    title: 'F12 intra-sutra .partial/<lang>/<id>.jsonl checkpoint creation after 25+ units & crash-and-resume skipping checkpointed units',
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a4-03');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      // Build a 31-paragraph sutra (1 heading + 30 body > 25 checkpoint stride)
      const paragraphs = [['h', '三十一段續譯測試經']];
      for (let i = 1; i <= 30; i += 1) {
        paragraphs.push([
          't',
          `第${i}段：爾時世尊為諸大眾宣說微妙甚深清淨陀羅尼法門，令一切有情遠離煩惱業障，速證無上菩提。`,
        ]);
      }
      const multiParaDoc = {
        id: 'T19n1002',
        collection: 'T',
        vol: 'T19',
        title: '三十一段續譯測試經',
        byline: '唐不空譯',
        dharani: 0,
        paragraphs,
      };
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [multiParaDoc]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      const uniqueParaHandler = (req, defaultRespond) => {
        const marker = 'Here is a piece of text to translate:';
        const pos = req.promptText.lastIndexOf(marker);
        const tail = pos >= 0 ? req.promptText.slice(pos + marker.length) : req.promptText;
        const m = /第(\d+)段/.exec(tail);
        if (req.detectedLang === 'en' && m && !req.promptText.includes('scripture title')) {
          return `In section ${m[1]}, the World-Honored One taught this profound and pure dhāraṇī teaching to the great assembly so that all sentient beings may eliminate karmic obstructions and swiftly realize unsurpassed awakening.`;
        }
        return defaultRespond();
      };

      // Run 1: crash after 29 LLM calls on Pass 2 (`en`) so >=25 units are checkpointed to default <out-dir.parent>/.partial/en/T19n1002.jsonl
      const llm1 = await startHeirloomMockLlmServer({
        crashAfterRequests: 29,
        crashStatus: 500,
        handler: uniqueParaHandler,
      });
      ctx.registerCleanup(() => llm1.close());

      await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir,
        '--version',
        '1.1.0',
        '--stages',
        'en',
        '--sutra-ids',
        'T19n1002',
        '--api-base',
        llm1.apiBase,
        '--skip-server-launch',
        '--workers',
        '4',
      ]);

      // Default --partial-dir is <out-dir.parent>/.partial (also check <out-dir>/.partial for resilience)
      const partialCandidates = [
        path.join(path.dirname(transDir), '.partial', 'en', 'T19n1002.jsonl'),
        path.join(transDir, '.partial', 'en', 'T19n1002.jsonl'),
      ];
      const partialPath = partialCandidates.find((p) => fs.existsSync(p));
      assert.ok(
        partialPath,
        `F12 Contract: expected intra-sutra checkpoint file at ${partialCandidates[0]} after 25+ completed units`,
      );
      const savedLines = fs
        .readFileSync(partialPath, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0);
      assert.ok(
        savedLines.length >= 25,
        `F12 Contract: expected >=25 checkpointed units in .partial file, found ${savedLines.length}`,
      );

      // Run 2: restart cleanly with healthy mock LLM and confirm checkpointed units are SKIPPED!
      const llm2 = await startHeirloomMockLlmServer({ handler: uniqueParaHandler });
      ctx.registerCleanup(() => llm2.close());

      const run2 = await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir,
        '--version',
        '1.1.0',
        '--stages',
        'en',
        '--sutra-ids',
        'T19n1002',
        '--api-base',
        llm2.apiBase,
        '--skip-server-launch',
        '--workers',
        '4',
      ]);
      assert.equal(run2.code, 0, `Resume run 2 failed:\n${run2.stdout}\n${run2.stderr}`);
      assert.ok(
        llm2.requests.length < 15,
        `F12 Contract: resumed run should skip >=25 checkpointed units (expected <15 LLM calls, got ${llm2.requests.length})`,
      );

      const finalDoc = readGzipJson(path.join(transDir, 'en', 'T', 'T19n1002.json.gz'));
      assert.equal(finalDoc.paragraphs.length, paragraphs.length, 'Resumed shard paragraph count mismatch');

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `Resumed sutra failed QA:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T2-A4-04',
    tier: 2,
    area: 'A4',
    features: ['F08'],
    title: 'F08 best-candidate defect-severity selection, _run_zh_chunk failure reason propagation, isGatha single-unit routing & title editorial-note rejection',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a4-04');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const t13 = buildCbetaFixtureDoc('T13n0412');
      writeCbetaFixtureDir(canonDir, [t13]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      const llm = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      let enGathaAttempt = 0;
      let zhBatchDone = false;
      let titleNoteAttempt = 0;

      llm.setHandler((req, defaultRespond) => {
        // 1. Force zh-modern batch to fail with semi-classical residue so single-unit fallback receives specific reason!
        if (req.stage === 'zh-modern-batch' && !zhBatchDone) {
          zhBatchDone = true;
          const cleanObj = JSON.parse(defaultRespond());
          for (const k of Object.keys(cleanObj.translations || {})) {
            cleanObj.translations[k] =
              '白佛言世尊，云何诸众生皆得解脱？是故如是若复当知，何以故咸皆寻即得证无上菩提。';
          }
          if (cleanObj.title) {
            cleanObj.title = '地藏菩萨本愿经（注：这是多余注释）';
          }
          return JSON.stringify(cleanObj);
        }

        // 2. Title editorial-note rejection on English title attempt 0 -> clean on attempt 1
        if (req.detectedLang === 'en' && (req.promptText.includes('scripture title') || req.promptText.includes('heading')) && req.promptText.includes('地藏菩薩本願經')) {
          titleNoteAttempt += 1;
          if (titleNoteAttempt === 1) {
            return 'Sūtra of the Past Vows of Kṣitigarbha Bodhisattva [Note: translated from Classical Chinese]';
          }
          return defaultRespond();
        }

        // 3. Best-candidate severity selection on English gāthā p[4]:
        //    Attempt 1 = 2 defects (flattened gāthā + Abrahamic 'sinners')
        //    Attempt 2 = 1 mild defect (CLEAN_BEST_MARKER, slightly flattened or mild warning, ZERO Abrahamic)
        //    Attempt 3+ = 2 severe defects (Abrahamic 'Almighty God' + flattened)
        if (req.detectedLang === 'en' && req.promptText.includes('我今說地藏')) {
          enGathaAttempt += 1;
          if (enGathaAttempt === 1) {
            return 'CANDIDATE_ONE_WORSE All sinners pray to Almighty God and receive grace in Heaven without verse breaks.';
          }
          if (enGathaAttempt === 2) {
            return 'CANDIDATE_TWO_BEST Now I proclaim Kṣitigarbha whose spiritual power is inconceivable, whoever hears his name attains liberation and leaves lower realms.';
          }
          return 'CANDIDATE_THREE_WORSE Repentant sinners bow before Almighty God and pray for forgiveness of sins.';
        }

        return defaultRespond();
      });

      const batch = await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir,
        '--version',
        '1.1.0',
        '--stages',
        'zh-modern,en',
        '--sutra-ids',
        'T13n0412',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '1',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      // Assert isGatha=True routed directly to single-unit mode (NOT inside zh-modern-batch JSON items!)
      const zhBatchReqs = llm.requests.filter((r) => r.stage === 'zh-modern-batch');
      for (const br of zhBatchReqs) {
        assert.ok(
          !br.promptText.includes('我今說地藏'),
          'F08 Contract: isGatha=True paragraph must route directly to single-unit mode, not multi-para JSON batch',
        );
      }

      // Assert _run_zh_chunk escalated single-unit retry received specific semi-classical corrective reason!
      const zhSingleRetries = llm.requests.filter(
        (r) => r.stage === 'zh-modern-single' && /半文言|白话|文言|纠偏|semiclassical/i.test(r.promptText),
      );
      assert.ok(
        zhSingleRetries.length > 0,
        'F08 Contract: _run_zh_chunk single-unit fallback must propagate specific failure reason into corrective prompt',
      );

      // Assert title editorial note was rejected & cleaned
      const enDoc = readGzipJson(path.join(transDir, 'en', 'T', 'T13n0412.json.gz'));
      assert.ok(!enDoc.title.includes('[Note:'), `F08 Contract: unsolicited title editorial note leaked: ${enDoc.title}`);
      const zhDoc = readGzipJson(path.join(transDir, 'zh-modern', 'T', 'T13n0412.json.gz'));
      assert.ok(!zhDoc.title.includes('（注：'), `F08 Contract: unsolicited zh-modern title note leaked: ${zhDoc.title}`);

      // Assert best-candidate severity selection picked Candidate 2 (NOT Candidate 1!)
      assert.ok(
        enDoc.paragraphs[4][1].includes('CANDIDATE_TWO_BEST'),
        `F08 Contract: best-candidate severity selector must pick lowest-defect Attempt 2 (CANDIDATE_TWO_BEST), got: ${enDoc.paragraphs[4][1]}`,
      );
    },
  },

  {
    id: 'T2-A4-05',
    tier: 2,
    area: 'A4',
    features: ['F07', 'F10'],
    title: 'F10/F07 non-Latin prompts (bo/my/th/ar) have zero raw-English summaryEn/glossary bleed & zero zh-modern parenthetical glossary contradictions',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a4-05');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');
      const cardsDir = path.join(tmp, 'cards');
      fs.mkdirSync(cardsDir, { recursive: true });

      const doc = {
        id: 'T12n0366',
        collection: 'T',
        vol: 'T12',
        title: '佛說阿彌陀經',
        byline: '姚秦鳩摩羅什譯',
        dharani: 0,
        paragraphs: [
          ['h', '佛說阿彌陀經'],
          ['t', '一時佛在舍衛國祇樹給孤獨園，帝釋天主與諸大眾問阿鼻地獄因果與金剛般若功德。'],
        ],
      };
      writeCbetaFixtureDir(canonDir, [doc]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      const uniqueSummarySentinel = 'UNIQUE_RAW_ENGLISH_SUMMARY_SENTINEL_XYZ';
      fs.writeFileSync(
        path.join(cardsDir, 'T12n0366.json'),
        JSON.stringify({
          summaryZh: '本经宣说极乐净土庄严功德。',
          summaryEn: uniqueSummarySentinel,
          tone: '庄严',
          speakers: [],
          glossary: [],
        }),
        'utf8',
      );

      const llm = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      const batch = await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir,
        '--version',
        '1.1.0',
        '--stages',
        'zh-modern,en,world26',
        '--world-langs',
        'bo,my,th,ar',
        '--sutra-ids',
        'T12n0366',
        '--context-card-dir',
        cardsDir,
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '4',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      for (const lang of ['bo', 'my', 'th', 'ar']) {
        const reqs = llm.requests.filter((r) => r.detectedLang === lang && r.promptText.includes('給孤獨園'));
        assert.ok(reqs.length > 0, `Missing Pass 3 prompt for ${lang}`);
        for (const r of reqs) {
          assert.ok(
            !r.promptText.includes(uniqueSummarySentinel),
            `F10 Contract: raw English summaryEn bled into non-Latin (${lang}) prompt`,
          );
          for (const engPhrase of ["Jeta's Grove", 'Lord of the Devas', 'Avīci hell']) {
            assert.ok(
              !r.promptText.includes(engPhrase),
              `F07 Contract: raw English glossary phrase '${engPhrase}' bled into non-Latin (${lang}) prompt`,
            );
          }
        }
      }
    },
  },

  {
    id: 'T2-A4-06',
    tier: 2,
    area: 'A4',
    features: ['F01', 'F08', 'F12'],
    title: 'Fail-closed on persistent hard failures (no corrupt .json.gz written) & --strip-safe-markdown-first refuses files with non-markdown defects',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a4-06');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir1 = path.join(tmp, 'trans1');
      const transDir2 = path.join(tmp, 'trans2');

      const t08 = buildCbetaFixtureDoc('T08n0251');
      writeCbetaFixtureDir(canonDir, [t08]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      // Part A: Persistent hard failures on ALL retries -> fail-closed (no corrupt .json.gz written!)
      const llmFail = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llmFail.close());
      llmFail.setHandler((req, defaultRespond) => {
        if (req.detectedLang === 'en' && req.promptText.includes('觀自在菩薩')) {
          return '<|channel>thought\nnever finishes output'; // unrecoverable thinking-token leak / empty after strip
        }
        return defaultRespond();
      });

      await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir1,
        '--version',
        '1.1.0',
        '--stages',
        'en',
        '--sutra-ids',
        'T08n0251',
        '--api-base',
        llmFail.apiBase,
        '--skip-server-launch',
        '--workers',
        '1',
      ]);

      const corruptShard = path.join(transDir1, 'en', 'T', 'T08n0251.json.gz');
      assert.ok(
        !fs.existsSync(corruptShard),
        'Fail-closed Contract: persistent hard failure must NOT write corrupt en/T/T08n0251.json.gz to disk',
      );

      // Part B: --strip-safe-markdown-first MUST refuse to clear a file that has BOTH markdown AND a real non-markdown defect!
      const dirtyDoc = makeValidTranslationDoc(t08, 'en', { qaScore: 60.0 });
      dirtyDoc.paragraphs[2][1] =
        'All *repentant* sinners bow before Almighty God in Heaven and pray for forgiveness of their original sin.';
      writeTranslationsTree(transDir2, {
        version: '1.1.0',
        docsByLang: {
          'zh-modern': [makeValidTranslationDoc(t08, 'zh-modern', { qaScore: 100.0 })],
          en: [dirtyDoc],
        },
      });

      const llmClean = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llmClean.close());

      const repair = await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir2,
        '--version',
        '1.1.0',
        '--stages',
        'en',
        '--sutra-ids',
        'T08n0251',
        '--retranslate-defects',
        '--min-existing-qa-score',
        '99.0',
        '--strip-safe-markdown-first',
        '--api-base',
        llmClean.apiBase,
        '--skip-server-launch',
        '--workers',
        '2',
      ]);
      assert.equal(repair.code, 0, `F12 repair run failed:\n${repair.stdout}\n${repair.stderr}`);
      assert.ok(
        llmClean.requests.length > 0,
        'F12 Contract: file with Abrahamic + markdown defects must NOT be falsely cleared by --strip-safe-markdown-first; it must be re-translated via LLM',
      );
      const repaired = readGzipJson(path.join(transDir2, 'en', 'T', 'T08n0251.json.gz'));
      assert.ok(!repaired.paragraphs[2][1].includes('sinners'), 'Repaired file still contains Abrahamic defect');
    },
  },

  // --------------------------------------------------------------------------
  // AREA A5: Corpus Preparation & Safe Packaging CLIs — Boundary/Negative (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T2-A5-01',
    tier: 2,
    area: 'A5',
    features: ['F13'],
    title: 'CBETA alias/split resolution (T19n0901->T18n0901, T21n1252->a/b, case-insensitive), non-CBETA skip, >150k tiering, 750 vs 751 boundary & note protection',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a5-01');
      const canonDir = path.join(tmp, 'canon');
      const outDir = path.join(tmp, 'out');

      const exact750 = '如是我聞佛說妙法。'.repeat(83) + '善哉善'; // 83*9 + 3 = 750 chars!
      assert.equal(exact750.length, 750);
      const exact751 = `${exact750}。`; // 751 chars!
      assert.equal(exact751.length, 751);

      const wall2000 = '佛說大陀羅尼'.repeat(334); // 2,004 unpunctuated chars
      const noteStraddle =
        '如是我聞一時薄伽梵住王舍城。'.repeat(50) + // 650 chars
        '（此乃極為重要之古譯原注說明文字不可從括號中間撕裂拆斷應完整保留在同一分段之內以維學術校勘之嚴謹性並便於譯者通貫理解全段文意）' +
        '爾時大眾皆大歡喜信受奉行。'.repeat(15);

      // Curated long sutra (>150,000 chars) using T08n0251 ID to test P2a long-sutra separation
      const giantPara = '觀自在菩薩行深般若波羅蜜多時照見五蘊皆空度一切苦厄。'.repeat(40); // 960 chars
      const giantParas = [['h', '超長大經測試卷']];
      for (let i = 0; i < 160; i += 1) giantParas.push(['t', giantPara]); // ~153,600 chars > 150,000!

      const docs = [
        {
          id: 'T18n0901', // alias target for T19n0901
          collection: 'T',
          vol: 'T18',
          title: '陀羅尼集經',
          byline: '唐阿地瞿多譯',
          dharani: 1,
          paragraphs: [
            ['h', '陀羅尼集經'],
            ['t', exact750],
            ['t', exact751],
            ['t', wall2000],
            ['t', noteStraddle],
            ['d', '唵阿謨伽尾嚧左曩吽'],
          ],
        },
        buildCbetaFixtureDoc('T21n1252a'),
        {
          id: 'T21n1252b',
          collection: 'T',
          vol: 'T21',
          title: '佛說大吉祥天女十二契一百八名無垢大乘經',
          byline: '唐不空譯',
          dharani: 1,
          paragraphs: [
            ['h', '大吉祥天女十二契經'],
            ['t', '如是我聞：一時薄伽梵住極樂世界。'],
            ['d', '唵室利摩訶提鼻耶娑嚩訶'],
          ],
        },
        {
          id: 'T21n1255b', // lowercase b case-insensitive match
          collection: 'T',
          vol: 'T21',
          title: '摩利支天陀羅尼咒經',
          byline: '梁失譯',
          dharani: 1,
          paragraphs: [
            ['h', '摩利支天陀羅尼咒經'],
            ['t', '爾時世尊宣說摩利支天陀羅尼。'],
            ['d', '唵摩利支娑嚩訶'],
          ],
        },
        {
          id: 'T08n0251',
          collection: 'T',
          vol: 'T08',
          title: '般若波羅蜜多心經超長測試版',
          byline: '唐玄奘譯',
          dharani: 1,
          paragraphs: giantParas,
        },
      ];

      writeCbetaFixtureDir(canonDir, docs);
      const prep = await runPrepareCorpus(canonDir, outDir, REPO_ROOT);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'translations-input-manifest.json'), 'utf8'));
      const recs = readGzipJsonl(path.join(outDir, 'translations-input-v1.jsonl.gz'));
      const byId = Object.fromEntries(recs.map((r) => [r.id, r]));

      // Non-CBETA skipping (from real firstScreenCorpus.ts containing db5_buddhanexus / db13-kanripo-*)
      assert.ok(
        Array.isArray(manifest.skippedNonCbetaEntries) && manifest.skippedNonCbetaEntries.length > 0,
        'Expected non-CBETA entries from real firstScreenCorpus.ts to be skipped and recorded',
      );

      // Long sutra >150k separated out of short P1a tier into P2*
      assert.ok(
        byId.T08n0251 && !byId.T08n0251.tier.startsWith('P1'),
        `>150k-char sutra must move to long-sutra tier (P2*), got ${byId.T08n0251?.tier}`,
      );

      // Exact 750 vs 751 boundary on T18n0901
      const c901 = byId.T18n0901.chunkPlan || [];
      const p1Chunk = c901.find((c) => c.mode === 'multi_para' && c.paraIndices?.includes(1));
      assert.ok(p1Chunk, 'Exact 750-char p[1] must stay in multi_para mode');
      const p2Subs = c901.filter((c) => c.mode === 'sub_para' && c.paraIndex === 2);
      assert.ok(p2Subs.length >= 2, `Exact 751-char p[2] must split into >=2 sub_para chunks, got ${p2Subs.length}`);

      // Lossless unpunctuated 2,000-char wall of text
      const p3Subs = c901.filter((c) => c.mode === 'sub_para' && c.paraIndex === 3);
      assert.ok(p3Subs.length >= 3);
      let rebuiltWall = '';
      for (const s of p3Subs) {
        assert.ok(s.sourceChars <= 750);
        rebuiltWall += wall2000.slice(s.startChar, s.endChar);
      }
      assert.equal(rebuiltWall, wall2000, 'Unpunctuated 2,000-char wall-of-text split must be lossless');

      // Parenthetical note protection on p[4]
      const p4Subs = c901.filter((c) => c.mode === 'sub_para' && c.paraIndex === 4);
      let rebuiltNote = '';
      for (const s of p4Subs) {
        const piece = noteStraddle.slice(s.startChar, s.endChar);
        assert.ok(s.sourceChars <= 750);
        const opens = (piece.match(/（/g) || []).length;
        const closes = (piece.match(/）/g) || []).length;
        assert.equal(opens, closes, `Parenthetical note torn open mid-chunk: ${piece.slice(-40)}`);
        rebuiltNote += piece;
      }
      assert.equal(rebuiltNote, noteStraddle, 'Note-straddling paragraph split must be lossless');
    },
  },

  {
    id: 'T2-A5-02',
    tier: 2,
    area: 'A5',
    features: ['F13'],
    title: 'prepare_translation_corpus.py missing catalog.json.gz or missing CBETA .json.gz fails closed with zero partial output',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a5-02');

      // Case A: missing catalog.json.gz
      const emptyCanon = path.join(tmp, 'empty_canon');
      const outA = path.join(tmp, 'outA');
      fs.mkdirSync(emptyCanon, { recursive: true });
      const resA = await runPrepareCorpus(emptyCanon, outA);
      assert.notEqual(resA.code, 0, 'Missing catalog.json.gz must fail closed with non-zero exit');
      assert.ok(!fs.existsSync(path.join(outA, 'translations-input-v1.jsonl.gz')), 'No partial JSONL should exist');

      // Case B: catalog lists T08n0251 but cbeta/T/T08n0251.json.gz is deleted
      const brokenCanon = path.join(tmp, 'broken_canon');
      const outB = path.join(tmp, 'outB');
      writeCbetaFixtureDir(brokenCanon, ['T08n0251']);
      fs.unlinkSync(path.join(brokenCanon, 'cbeta', 'T', 'T08n0251.json.gz'));
      const resB = await runPrepareCorpus(brokenCanon, outB);
      assert.notEqual(resB.code, 0, 'Missing CBETA shard file must fail closed with non-zero exit');
      assert.ok(!fs.existsSync(path.join(outB, 'translations-input-v1.jsonl.gz')), 'No corrupt partial JSONL left behind');
    },
  },

  {
    id: 'T2-A5-03',
    tier: 2,
    area: 'A5',
    features: ['F18'],
    title: 'package_translations_release.py fail-closed v*/V*/refs/tags/v* & unsafe tag char/whitespace rejection (0 bundles, 0 gh calls)',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a5-03');
      const transDir = path.join(tmp, 'trans');
      const t08 = buildCbetaFixtureDoc('T08n0251');
      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: { en: [makeValidTranslationDoc(t08, 'en')] },
      });

      const spy = createFakeGhGitBin(tmp);
      const badTags = [
        'v1.1.0',
        'V1.1.0',
        'v0',
        'refs/tags/v1.1.0',
        'v-test',
        '',
        ' bad-tag',
        'tag/with/slash',
        'tag;rm -rf',
        'tag..evil',
        'a'.repeat(130),
      ];

      for (let i = 0; i < badTags.length; i += 1) {
        const tag = badTags[i];
        const outDir = path.join(tmp, `out_${i}`);
        const res = await runPythonScript(
          'scripts/package_translations_release.py',
          [
            '--translations-dir',
            transDir,
            '--out-dir',
            outDir,
            '--version',
            '1.1.0',
            '--release-tag',
            tag,
            '--upload-gh-release',
          ],
          { env: spy.envWithPath() },
        );
        assert.notEqual(res.code, 0, `Unsafe/forbidden tag ${JSON.stringify(tag)} MUST be rejected`);
        const emitted = fs.existsSync(outDir) ? fs.readdirSync(outDir) : [];
        assert.deepEqual(emitted, [], `Rejected tag ${JSON.stringify(tag)} emitted files: ${JSON.stringify(emitted)}`);
      }

      const ghCalls = spy.readLog().filter((e) => e.tool === 'gh');
      assert.equal(ghCalls.length, 0, `Rejected tags must trigger 0 gh commands; got ${JSON.stringify(ghCalls)}`);
    },
  },

  {
    id: 'T2-A5-04',
    tier: 2,
    area: 'A5',
    features: ['F18'],
    title: 'Remote branch-collision guard rejects --release-tag cdn-translations-v1 --upload-gh-release (both spy git/gh AND real bare git repo)',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a5-04');
      const transDir = path.join(tmp, 'trans');
      const outSpy = path.join(tmp, 'out_spy');
      const outBare = path.join(tmp, 'out_bare');
      const t08 = buildCbetaFixtureDoc('T08n0251');
      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: { en: [makeValidTranslationDoc(t08, 'en')] },
      });

      // Mode 1: Spy git + gh reporting refs/heads/cdn-translations-v1 exists
      const spy = createFakeGhGitBin(tmp, {
        remoteBranches: ['main', 'cdn-translations-v1', 'production'],
      });
      const resSpy = await runPythonScript(
        'scripts/package_translations_release.py',
        [
          '--translations-dir',
          transDir,
          '--out-dir',
          outSpy,
          '--version',
          '1.1.0',
          '--release-tag',
          'cdn-translations-v1',
          '--upload-gh-release',
        ],
        { env: spy.envWithPath() },
      );
      assert.notEqual(resSpy.code, 0, 'F18 Contract: branch-colliding tag cdn-translations-v1 MUST be rejected');
      assert.match(
        `${resSpy.stdout}\n${resSpy.stderr}`,
        /branch|collision|refs\/heads\/cdn-translations-v1|cdn-translations-v1/i,
        `Expected collision diagnostic in stderr, got: ${resSpy.stderr}`,
      );
      const ghMut = spy
        .readLog()
        .filter((e) => e.tool === 'gh' && e.argv[0] === 'release' && (e.argv[1] === 'create' || e.argv[1] === 'upload'));
      assert.equal(ghMut.length, 0, `Collision guard must block ALL gh release create/upload calls: ${JSON.stringify(ghMut)}`);

      // Mode 2: Real offline bare git repository containing orphan branch cdn-translations-v1
      const bare = await createBareGitRepoWithBranches(path.join(tmp, 'bare'), ['main', 'cdn-translations-v1']);
      const resBare = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        transDir,
        '--out-dir',
        outBare,
        '--version',
        '1.1.0',
        '--release-tag',
        'cdn-translations-v1',
        '--git-remote',
        bare.bareDir,
        '--check-ref-collision',
      ]);
      assert.notEqual(resBare.code, 0, 'Real bare-repo branch-collision guard must reject cdn-translations-v1');
      assert.match(`${resBare.stdout}\n${resBare.stderr}`, /collision|branch|cdn-translations-v1/i);
    },
  },

  {
    id: 'T2-A5-05',
    tier: 2,
    area: 'A5',
    features: ['F18'],
    title: 'package_translations_release.py rejects nested translations/ dir, symlink escape & 5 schema/path/metadata/__proto__/version mismatches',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a5-05');
      const t20 = buildCbetaFixtureDoc('T20n1153');

      const makeBaseTree = (name) => {
        const dir = path.join(tmp, name);
        writeTranslationsTree(dir, {
          version: '1.1.0',
          docsByLang: { en: [makeValidTranslationDoc(t20, 'en')] },
        });
        return dir;
      };

      const scenarios = [];

      // 1. Forbidden nested translations/ directory
      const dNested = makeBaseTree('nested');
      fs.mkdirSync(path.join(dNested, 'translations'), { recursive: true });
      writeGzipJson(path.join(dNested, 'translations', 'manifest.json.gz'), { version: '1.1.0' });
      scenarios.push({ name: 'nested_translations_dir', dir: dNested, extra: ['--version', '1.1.0'] });

      // 2. Symlink escape
      const dSymlink = makeBaseTree('symlink');
      const symTarget = path.join(dSymlink, 'en', 'T', 'T20n1153.json.gz');
      fs.unlinkSync(symTarget);
      fs.symlinkSync('/etc/hostname', symTarget);
      scenarios.push({ name: 'symlink_escape', dir: dSymlink, extra: ['--version', '1.1.0'] });

      // 3. Unsupported lang directory xx/
      const dBadLang = makeBaseTree('bad_lang');
      writeGzipJson(path.join(dBadLang, 'xx', 'T', 'T20n1153.json.gz'), makeValidTranslationDoc(t20, 'en'));
      scenarios.push({ name: 'unsupported_lang', dir: dBadLang, extra: ['--version', '1.1.0'] });

      // 4. Collection mismatch en/X/T20n1153.json.gz
      const dBadCol = makeBaseTree('bad_col');
      writeGzipJson(path.join(dBadCol, 'en', 'X', 'T20n1153.json.gz'), makeValidTranslationDoc(t20, 'en'));
      scenarios.push({ name: 'collection_mismatch', dir: dBadCol, extra: ['--version', '1.1.0'] });

      // 5. Metadata id mismatch inside shard (validated on --rebuild-manifest)
      const dBadId = makeBaseTree('bad_id');
      const wrongDoc = makeValidTranslationDoc(t20, 'en', { id: 'T19n0967' });
      writeGzipJson(path.join(dBadId, 'en', 'T', 'T20n1153.json.gz'), wrongDoc);
      scenarios.push({ name: 'metadata_id_mismatch', dir: dBadId, extra: ['--version', '1.1.0', '--rebuild-manifest'] });

      // 6. Dangerous __proto__ key inside shard JSON (validated on --rebuild-manifest)
      const dProto = makeBaseTree('proto_key');
      const rawDoc = JSON.stringify(makeValidTranslationDoc(t20, 'en')).replace(
        /\}$/,
        ',"__proto__":{"polluted":true}}',
      );
      fs.writeFileSync(path.join(dProto, 'en', 'T', 'T20n1153.json.gz'), zlib.gzipSync(Buffer.from(rawDoc, 'utf8')));
      scenarios.push({ name: 'proto_pollution', dir: dProto, extra: ['--version', '1.1.0', '--rebuild-manifest'] });

      // 7. --version mismatch vs manifest without --rebuild-manifest
      const dVer = makeBaseTree('ver_mismatch');
      scenarios.push({ name: 'version_mismatch', dir: dVer, extra: ['--version', '1.2.0'] });

      for (const sc of scenarios) {
        const outDir = path.join(tmp, `out_${sc.name}`);
        const res = await runPythonScript('scripts/package_translations_release.py', [
          '--translations-dir',
          sc.dir,
          '--out-dir',
          outDir,
          ...sc.extra,
        ]);
        assert.notEqual(res.code, 0, `Packager must reject scenario '${sc.name}'`);
        const emitted = fs.existsSync(outDir) ? fs.readdirSync(outDir) : [];
        assert.deepEqual(emitted, [], `Rejected scenario '${sc.name}' must emit 0 bundles`);
      }
    },
  },

  {
    id: 'T2-A5-06',
    tier: 2,
    area: 'A5',
    features: ['F18'],
    title: 'Disallowed http:// & control-char --base-url rejection + deploy-hf-and-cf.sh catches tampered SHA-256, sizeBytes & tar-slip with 0 leaked TMPDIR',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a5-06');
      const transDir = path.join(tmp, 'trans');
      const bundlesDir = path.join(tmp, 'bundles');
      const t08 = buildCbetaFixtureDoc('T08n0251');
      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: { en: [makeValidTranslationDoc(t08, 'en')] },
      });

      // Part A: Bad --base-url checks
      const badUrls = [
        'http://example.com/bundles',
        'http://127.0.0.1:8080/bundles', // loopback WITHOUT --allow-local-url
        'https://example.com/bad\nurl',
      ];
      for (let i = 0; i < badUrls.length; i += 1) {
        const desc = path.join(tmp, `bad_desc_${i}.json`);
        const res = await runPythonScript('scripts/package_translations_release.py', [
          '--translations-dir',
          transDir,
          '--out-dir',
          path.join(tmp, `bad_out_${i}`),
          '--version',
          '1.1.0',
          '--base-url',
          badUrls[i],
          '--descriptor-out',
          desc,
        ]);
        assert.notEqual(res.code, 0, `Disallowed --base-url ${JSON.stringify(badUrls[i])} must fail`);
        assert.ok(!fs.existsSync(desc), `Descriptor must not be written for bad --base-url ${i}`);
      }

      // Part B: deploy-hf-and-cf.sh catches tampered SHA-256, mismatched sizeBytes, and tar-slip archive!
      const pkg = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        transDir,
        '--out-dir',
        bundlesDir,
        '--version',
        '1.1.0',
      ]);
      assert.equal(pkg.code, 0, `base pkg failed:\n${pkg.stderr}`);
      const goodTar = path.join(bundlesDir, 'translations-v1.1.0-core.tar.gz');

      // Build malicious tar-slip archive with ../evil.txt
      const slipTar = path.join(bundlesDir, 'translations-v1.1.0-slip.tar.gz');
      const mkSlip = await runPythonExpr(
        `
import io, sys, tarfile
out = sys.stdin.read().strip()
with tarfile.open(out, "w:gz") as tf:
    info = tarfile.TarInfo("../evil_escape.txt")
    data = b"pwned"
    info.size = len(data)
    tf.addfile(info, io.BytesIO(data))
`,
        { input: slipTar },
      );
      assert.equal(mkSlip.code, 0, `mkSlip failed:\n${mkSlip.stderr}`);

      const cdn = await startMockCdnServer({ rootDir: bundlesDir, stripPrefixes: [] });
      ctx.registerCleanup(() => cdn.close());

      const hfStub = createStubHfHubPackage(tmp);
      const isolatedTmp = path.join(tmp, 'deploy_tmp');
      fs.mkdirSync(isolatedTmp, { recursive: true });

      const tamperCases = [
        {
          name: 'bad_sha256',
          bundle: {
            name: 'translations-v1.1.0-core.tar.gz',
            url: `${cdn.baseUrl}/translations-v1.1.0-core.tar.gz`,
            sha256: '0'.repeat(64),
            sizeBytes: fs.statSync(goodTar).size,
          },
        },
        {
          name: 'bad_size',
          bundle: {
            name: 'translations-v1.1.0-core.tar.gz',
            url: `${cdn.baseUrl}/translations-v1.1.0-core.tar.gz`,
            sha256: sha256File(goodTar),
            sizeBytes: fs.statSync(goodTar).size + 123,
          },
        },
        {
          name: 'tar_slip',
          bundle: {
            name: 'translations-v1.1.0-slip.tar.gz',
            url: `${cdn.baseUrl}/translations-v1.1.0-slip.tar.gz`,
            sha256: sha256File(slipTar),
            sizeBytes: fs.statSync(slipTar).size,
          },
        },
      ];

      for (const tc of tamperCases) {
        const descFile = path.join(tmp, `desc_${tc.name}.json`);
        fs.writeFileSync(descFile, JSON.stringify({ version: '1.1.0', bundles: [tc.bundle] }), 'utf8');
        const env = hfStub.envWithPythonPath({
          ...process.env,
          TRANSLATIONS_RELEASE_FILE: descFile,
          HF_TOKEN: 'hf_dummy',
          HF_MODEL_ID: 'bhrum108/sarva-dharani-kosa-tts',
          TMPDIR: isolatedTmp,
        });
        const dep = await runBash('scripts/deploy-hf-and-cf.sh', ['--sync-translations-only'], { env });
        assert.notEqual(dep.code, 0, `deploy-hf-and-cf.sh MUST reject tampered bundle '${tc.name}'`);
        assert.deepEqual(
          fs.readdirSync(isolatedTmp),
          [],
          `TMPDIR leaked temp files after rejecting '${tc.name}'`,
        );
      }

      const uploads = hfStub.readLog().filter((e) => e.method === 'upload_folder');
      assert.equal(uploads.length, 0, 'Zero upload_folder calls permitted when bundle verification fails');
    },
  },

  // --------------------------------------------------------------------------
  // AREA A6: Frontend Service, CacheStorage, Edge TTL & UI — Boundary/Corner (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T2-A6-01',
    tier: 2,
    area: 'A6',
    features: ['F16'],
    title: 'Offline fallback for loadTranslationManifest() across all 3 mirrors & zero null memoization on failure',
    async run() {
      const svc = await importSrcModule('src/services/translations/scriptureTranslationService.ts');
      const v11 = makeSimpleManifest('1.1.0', 'T20n1153', ['en']);
      const cacheHarness = createMockCacheStorage();
      cacheHarness.seedJsonGz('sarva-scripture-translations-v1', '/_translations_cache_v1/manifest.json.gz', v11);

      // Step 1: Network throws across all 3 mirrors -> gracefully returns cached 1.1.0 manifest
      await withBrowserGlobals(
        {
          caches: cacheHarness.caches,
          fetchImpl: async () => {
            throw new TypeError('Failed to fetch');
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          const m = await svc.loadTranslationManifest();
          assert.ok(m, 'Offline fallback failed to return cached manifest');
          assert.equal(m.version, '1.1.0');
        },
      );

      // Step 2: Empty cache + failing network -> returns null WITHOUT memoizing null -> recovers on next call
      let online = false;
      const emptyCache = createMockCacheStorage();
      await withBrowserGlobals(
        {
          caches: emptyCache.caches,
          fetchImpl: async (url) => {
            if (!online) return new Response('Service Unavailable', { status: 503 });
            if (String(url).includes('manifest.json.gz')) return makeGzipJsonResponse(v11);
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          const m1 = await svc.loadTranslationManifest();
          assert.equal(m1, null, 'Expected null when offline with empty cache');

          online = true;
          const m2 = await svc.loadTranslationManifest();
          assert.ok(m2, 'loadTranslationManifest memoized null instead of retrying after network recovery!');
          assert.equal(m2.version, '1.1.0');
        },
      );
    },
  },

  {
    id: 'T2-A6-02',
    tier: 2,
    area: 'A6',
    features: ['F16'],
    title: 'Shard loading without manifest (no ?v=undefined) & special semver encoding (1.1.0-rc.1+build -> %2B)',
    async run() {
      const svc = await importSrcModule('src/services/translations/scriptureTranslationService.ts');
      const t20 = buildCbetaFixtureDoc('T20n1153');
      const enDoc = makeValidTranslationDoc(t20, 'en');

      // Case A: Shard loaded without manifest -> clean URL without ?v=undefined or ?v=null
      const urlsA = [];
      await withBrowserGlobals(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            urlsA.push(u);
            if (u.includes('en/T/T20n1153.json.gz')) return makeGzipJsonResponse(enDoc);
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          const res = await svc.loadScriptureTranslation('T20n1153', 'en');
          assert.equal(res.status, 'ready');
        },
      );
      assert.ok(urlsA.length >= 1);
      for (const u of urlsA) {
        assert.ok(!u.includes('?v=undefined') && !u.includes('?v=null'), `Malformed query param in ${u}`);
      }

      // Case B: Semver with prerelease + build metadata -> properly percent-encoded %2B
      const rcManifest = makeSimpleManifest('1.1.0-rc.1+build', 'T20n1153', ['en']);
      const urlsB = [];
      await withBrowserGlobals(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            urlsB.push(u);
            if (u.includes('manifest.json.gz')) return makeGzipJsonResponse(rcManifest);
            if (u.includes('en/T/T20n1153.json.gz')) return makeGzipJsonResponse(enDoc);
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          await svc.loadTranslationManifest();
          const res = await svc.loadScriptureTranslation('T20n1153', 'en');
          assert.equal(res.status, 'ready');
        },
      );
      const shardUrl = urlsB.find((u) => u.includes('en/T/T20n1153.json.gz'));
      assert.ok(
        shardUrl && shardUrl.includes('?v=1.1.0-rc.1%2Bbuild'),
        `Expected ?v=1.1.0-rc.1%2Bbuild, got '${shardUrl}'`,
      );
    },
  },

  {
    id: 'T2-A6-03',
    tier: 2,
    area: 'A6',
    features: ['F16'],
    title: 'Throwing/QuotaExceededError CacheStorage resilience & corrupt gzip/HTML/mismatched id/__proto__ poison-free rejection',
    async run() {
      const svc = await importSrcModule('src/services/translations/scriptureTranslationService.ts');
      const t20 = buildCbetaFixtureDoc('T20n1153');
      const enDoc = makeValidTranslationDoc(t20, 'en');
      const v11 = makeSimpleManifest('1.1.0', 'T20n1153', ['en']);

      // Part A: Throwing CacheStorage (QuotaExceededError / SecurityError)
      const brokenCaches = {
        async open() {
          return {
            async match() {
              throw new DOMException('SecurityError', 'SecurityError');
            },
            async put() {
              throw new DOMException('QuotaExceededError', 'QuotaExceededError');
            },
            async keys() {
              throw new Error('Cache keys unavailable');
            },
            async delete() {
              throw new Error('Cache delete failed');
            },
          };
        },
      };

      await withBrowserGlobals(
        {
          caches: brokenCaches,
          fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('manifest.json.gz')) return makeGzipJsonResponse(v11);
            if (u.includes('en/T/T20n1153.json.gz')) return makeGzipJsonResponse(enDoc);
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          const m = await svc.loadTranslationManifest();
          assert.ok(m && m.version === '1.1.0', 'Throwing CacheStorage broke manifest load');
          const res = await svc.loadScriptureTranslation('T20n1153', 'en');
          assert.equal(res.status, 'ready', 'Throwing CacheStorage broke shard load');
        },
      );

      // Part B: Poison-free rejection (corrupt gzip, HTML SPA 200, mismatched id, __proto__)
      const poisonPayloads = [
        () => new Response(Buffer.from([0x1f, 0x8b, 0xff, 0x00, 0xde, 0xad]), { status: 200, headers: { 'Content-Type': 'application/gzip' } }),
        () => new Response('<!doctype html><html><body>SPA</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
        () => makeGzipJsonResponse({ ...enDoc, id: 'T08n0251' }), // mismatched id
        () =>
          new Response(
            zlib.gzipSync(Buffer.from('{"__proto__":{"polluted":1},"id":"T20n1153","lang":"en","paragraphs":[]}', 'utf8')),
            { status: 200, headers: { 'Content-Type': 'application/gzip' } },
          ),
      ];

      for (let i = 0; i < poisonPayloads.length; i += 1) {
        const ch = createMockCacheStorage();
        ch.seedJsonGz('sarva-scripture-translations-v1', '/_translations_cache_v1/manifest.json.gz', v11);

        await withBrowserGlobals(
          {
            caches: ch.caches,
            fetchImpl: async (url) => {
              if (String(url).includes('manifest.json.gz')) return poisonPayloads[i]();
              return poisonPayloads[i]();
            },
          },
          async () => {
            svc.resetTranslationServiceState();
            const m = await svc.loadTranslationManifest();
            // Valid cached manifest MUST be preserved (never overwritten by poison!)
            assert.ok(m && m.version === '1.1.0', `Poison #${i} clobbered valid cached manifest`);
            const res = await svc.loadScriptureTranslation('T20n1153', 'en');
            assert.notEqual(res.status, 'ready', `Poison #${i} falsely returned ready`);
            const shardKeys = ch
              .getBucketKeys('sarva-scripture-translations-v1')
              .filter((k) => k.includes('T20n1153'));
            assert.deepEqual(shardKeys, [], `Poison #${i} polluted CacheStorage: ${JSON.stringify(shardKeys)}`);
          },
        );
      }
    },
  },

  {
    id: 'T2-A6-04',
    tier: 2,
    area: 'A6',
    features: ['F16'],
    title: 'Concurrent request dedup, unsafe/traversal ID & lang fail-closed (0 fetches) & Edge Worker corner cases (OPTIONS, ?cb=999, string path, 404/500/502)',
    async run() {
      const svc = await importSrcModule('src/services/translations/scriptureTranslationService.ts');
      const t20 = buildCbetaFixtureDoc('T20n1153');
      const enDoc = makeValidTranslationDoc(t20, 'en');
      const jaDoc = makeValidTranslationDoc(t20, 'ja');
      const manifest = makeSimpleManifest('1.1.0', 'T20n1153', ['en', 'ja']);

      let manifestFetches = 0;
      let enFetches = 0;
      let jaFetches = 0;
      let totalFetches = 0;

      await withBrowserGlobals(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            totalFetches += 1;
            await new Promise((r) => setTimeout(r, 15));
            if (u.includes('manifest.json.gz')) {
              manifestFetches += 1;
              return makeGzipJsonResponse(manifest);
            }
            if (u.includes('/en/T/T20n1153.json.gz')) {
              enFetches += 1;
              return makeGzipJsonResponse(enDoc);
            }
            if (u.includes('/ja/T/T20n1153.json.gz')) {
              jaFetches += 1;
              return makeGzipJsonResponse(jaDoc);
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          // 3 concurrent manifest calls -> 1 fetch
          const [m1, m2, m3] = await Promise.all([
            svc.loadTranslationManifest(),
            svc.loadTranslationManifest(),
            svc.loadTranslationManifest(),
          ]);
          assert.equal(manifestFetches, 1, `Expected 1 deduplicated manifest fetch, got ${manifestFetches}`);
          assert.equal(m1.version, '1.1.0');
          assert.equal(m2.version, '1.1.0');
          assert.equal(m3.version, '1.1.0');

          // Concurrent identical shard calls deduplicated; en & ja isolated
          const [e1, e2, j1] = await Promise.all([
            svc.loadScriptureTranslation('T20n1153', 'en'),
            svc.loadScriptureTranslation('T20n1153', 'en'),
            svc.loadScriptureTranslation('T20n1153', 'ja'),
          ]);
          assert.equal(enFetches, 1, `Expected 1 deduplicated en fetch, got ${enFetches}`);
          assert.equal(jaFetches, 1, `Expected 1 ja fetch, got ${jaFetches}`);
          assert.equal(e1.data.lang, 'en');
          assert.equal(e2.data.lang, 'en');
          assert.equal(j1.data.lang, 'ja');

          // Unsafe / traversal IDs & invalid langs -> 0 fetches!
          const beforeBad = totalFetches;
          for (const [badId, badLang] of [
            ['../etc/passwd', 'en'],
            ['T20n1153%2f..', 'en'],
            ['__proto__', 'en'],
            ['T20n1153', 'zh-CN'],
            ['T20n1153', '../en'],
          ]) {
            const badRes = await svc.loadScriptureTranslation(badId, badLang);
            assert.notEqual(badRes.status, 'ready', `Unsafe (${badId}, ${badLang}) must fail closed`);
          }
          assert.equal(totalFetches, beforeBad, 'Unsafe/traversal inputs must trigger ZERO network fetches');
        },
      );

      // Edge Worker corner cases
      // (a) OPTIONS preflight -> 204, CORS headers, 0 upstream fetches
      const opt = await invokeHfCdnFunction('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz', {
        method: 'OPTIONS',
      });
      assert.equal(opt.status, 204);
      assert.equal(opt.upstreamCalls.length, 0);
      assert.equal(opt.headers['access-control-allow-origin'], '*');

      // (b) manifest.json.gz?cb=999 with plain string params.path -> still short non-immutable TTL!
      const strMan = await invokeHfCdnFunction(
        'https://sarvakosa.com/hf-cdn/translations/manifest.json.gz?cb=999',
        { paramsPath: 'translations/manifest.json.gz' },
      );
      assert.equal(strMan.status, 200);
      assert.ok(strMan.upstreamCalls[0].init?.cf?.cacheTtl <= 300, 'String params.path manifest must keep cf.cacheTtl <= 300');
      assert.ok(!/immutable/i.test(strMan.headers['cache-control'] || ''), 'manifest?cb=999 must NOT be immutable');

      // (c) Upstream 404 & 500 -> preserve status, include CORS, NO immutable Cache-Control
      for (const st of [404, 500]) {
        const errRes = await invokeHfCdnFunction(
          'https://sarvakosa.com/hf-cdn/translations/en/T/T20n1153.json.gz?v=1.1.0',
          { upstreamFetch: async () => new Response('err', { status: st }) },
        );
        assert.equal(errRes.status, st);
        assert.equal(errRes.headers['access-control-allow-origin'], '*');
        assert.ok(!/immutable/i.test(errRes.headers['cache-control'] || ''), `Upstream ${st} must NOT be marked immutable`);
      }

      // (d) Upstream network error -> 502 with CORS
      const netErr = await invokeHfCdnFunction(
        'https://sarvakosa.com/hf-cdn/translations/manifest.json.gz',
        {
          upstreamFetch: async () => {
            throw new Error('upstream reset');
          },
        },
      );
      assert.equal(netErr.status, 502);
      assert.equal(netErr.headers['access-control-allow-origin'], '*');
    },
  },

  {
    id: 'T2-A6-05',
    tier: 2,
    area: 'A6',
    features: ['F16', 'F17'],
    title: 'Real Chromium window.caches end-to-end v1.0.0 -> v1.1.0 upgrade, stale eviction & offline resilience',
    timeoutMs: 60000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t2-a6-05');
      const v1Dir = path.join(tmp, 'v1');
      const v2Dir = path.join(tmp, 'v2');

      const t20 = buildCbetaFixtureDoc('T20n1153');
      writeTranslationsTree(v1Dir, {
        version: '1.0.0',
        docsByLang: { en: [makeValidTranslationDoc(t20, 'en', { title: 'V1_OLD_TITLE' })] },
      });
      writeTranslationsTree(v2Dir, {
        version: '1.1.0',
        docsByLang: { en: [makeValidTranslationDoc(t20, 'en', { title: 'V11_HEIRLOOM_TITLE' })] },
      });

      const browser = await ctx.getBrowserRuntime();
      const res = await browser.runCacheUpgradeScenario({
        v1Dir,
        v2Dir,
        scriptureId: 'T20n1153',
        lang: 'en',
        testOfflineAfterUpgrade: true,
      });

      assert.deepEqual(res.pageErrors, [], `Chromium pageErrors: ${JSON.stringify(res.pageErrors)}`);
      assert.equal(res.step1.bucket, 'sarva-scripture-translations-v1');
      assert.equal(res.step1.manifestVersion, '1.0.0');
      assert.equal(res.step1.result.data.title, 'V1_OLD_TITLE');
      assert.ok(
        res.step1.cacheKeys.includes('/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz'),
        `Missing v1.0.0 versioned key in real window.caches: ${JSON.stringify(res.step1.cacheKeys)}`,
      );

      // Step 2: Upgraded to v1.1.0 & evicted v1.0.0!
      assert.equal(res.step2.manifestVersion, '1.1.0');
      assert.equal(res.step2.result.data.title, 'V11_HEIRLOOM_TITLE');
      assert.ok(
        res.step2Requests.some((r) => r.pathname.includes('T20n1153.json.gz') && r.query.v === '1.1.0'),
        `Expected ?v=1.1.0 request on upgrade: ${JSON.stringify(res.step2Requests)}`,
      );
      assert.ok(
        res.step2.cacheKeys.includes('/_translations_cache_v1/1.1.0/en/T/T20n1153.json.gz'),
        `Missing v1.1.0 key in window.caches: ${JSON.stringify(res.step2.cacheKeys)}`,
      );
      assert.ok(
        !res.step2.cacheKeys.some((k) => k.includes('/1.0.0/')),
        `Stale v1.0.0 key leaked in real Chromium window.caches: ${JSON.stringify(res.step2.cacheKeys)}`,
      );

      // Step 3: Complete network outage -> v1.1.0 serves offline from real window.caches
      assert.equal(res.step3Offline.manifestVersion, '1.1.0');
      assert.equal(res.step3Offline.result.status, 'ready');
      assert.equal(res.step3Offline.result.data.title, 'V11_HEIRLOOM_TITLE');
    },
  },

  {
    id: 'T2-A6-06',
    tier: 2,
    area: 'A6',
    features: ['F17'],
    title: "UI edge cases: empty phonetics no shell, startsWith IAST dedup, mutated kind==='d' lock, non-CBETA guard, uppercase search, empty state, bilingual copy & rejected clipboard resilience",
    timeoutMs: 60000,
    async run(ctx) {
      const canonDoc = {
        id: 'T19n1002',
        collection: 'T',
        vol: 'T19',
        title: '邊界測試經',
        byline: '唐不空譯',
        dharani: 2,
        paragraphs: [
          ['t', '爾時世尊演說法要。'],
          ['t', '「安爾(一) 曼爾(二) 摩禰(三) 摩摩禰(四) 旨隸(五) 遮梨第(六)」'], // p[1] empty phonetics
          ['d', '唵阿謨伽尾嚧左曩吽'], // p[2] startsWith IAST dedup + adversarial mutation lock!
          ['d', '揭諦揭諦波羅揭諦波羅僧揭諦菩提薩婆訶'], // p[3] normal phonetics with vairocana
        ],
      };

      const transDoc = {
        id: 'T19n1002',
        lang: 'en',
        title: 'Boundary Test Sūtra',
        byline: 'Translated by Amoghavajra',
        model: 'Mitra-Translate-Qwen3.5-9.0B-Q8_0',
        standard: 'academic-v1',
        generatedAt: '2026-12-04T12:00:00Z',
        qaScore: 100,
        paragraphs: [
          ['t', 'The World-Honored One taught the Dharma.'],
          ['t', canonDoc.paragraphs[1][1]],
          ['d', 'CORRUPTED_MUTATED_DHARANI_SHOULD_NOT_APPEAR'], // adversarial mutation on kind==='d'!
          ['d', canonDoc.paragraphs[3][1]],
        ],
        dharaniPhonetics: {
          '1': {
            paraIndex: 1,
            source: 'unmatched_chinese_only',
            matchedEntryId: '',
            sanskritIast: '',
            ipa: '',
            localScript: '',
            localLabel: 'Sanskrit IAST + English Pronunciation Guide',
          },
          '2': {
            paraIndex: 2,
            source: 'curated',
            matchedEntryId: 'curated:test',
            sanskritIast: 'oṃ amogha vairocana hūṃ',
            ipa: 'oːm ɐmoːɡʱɐ ʋɐɪ̯roːtɕɐnɐ ɦuːm',
            localScript: 'oṃ amogha vairocana hūṃ [om a-mo-gha vai-ro-cha-na hoom]', // startsWith sanskritIast -> dedup IAST row!
            localLabel: 'Sanskrit IAST + English Pronunciation Guide',
          },
          '3': makeValidDharaniPhoneticEntry(3, 'en', {
            sanskritIast: 'gate gate pāragate vairocana-case-probe svāhā',
            localScript: 'gate gate pāragate vairocana-case-probe svāhā [ga-te ga-te]',
          }),
        },
      };
      const manifest = makeSimpleManifest('1.1.0', 'T19n1002', ['en']);

      // Part A: Fast SSR checks for (a) empty shell suppression, (b) startsWith IAST dedup, (c) mutated kind==='d' lock, (d) non-CBETA sa-Latn guard
      const canonHtml = await renderCanonTextView({
        item: makeCanonCatalogItem(canonDoc),
        initialText: makeCanonTextFile(canonDoc),
        initialLanguage: 'en',
        initialBilingual: false,
        initialManifest: manifest,
        initialTranslationResult: { status: 'ready', data: transDoc },
      });
      assert.ok(!canonHtml.includes('data-dharani-phonetics="1"'), 'Empty phonetics must render ZERO empty card shell');
      assert.ok(canonHtml.includes('唵阿謨伽尾嚧左曩吽'), 'Original verbatim kind===d must be rendered');
      assert.ok(!canonHtml.includes('CORRUPTED_MUTATED_DHARANI_SHOULD_NOT_APPEAR'), 'UI failed to lock mutated kind===d to original text');
      // Dedup check: card 2 has localScript starting with sanskritIast -> must NOT duplicate a separate .is-iast row
      const card2Match = /data-dharani-phonetics="2"[\s\S]*?(?=data-para-idx="3"|$)/.exec(canonHtml);
      assert.ok(card2Match && !card2Match[0].includes('is-iast'), 'localScript.startsWith(sanskritIast) must dedup separate .is-iast row');

      // Non-CBETA GRETIL sa-Latn source guard in InlineOriginalTextPanel
      const gretilEntry = makeDharaniEntryForCanon(canonDoc, {
        provenance: { cbetaId: '', taishoVol: '', sourceUrl: 'https://gretil.sub.uni-goettingen.de/test' },
      });
      const gretilSource = makeUniversalLoadedSource(canonDoc, {
        lang: 'sa-Latn',
        paragraphs: [{ kind: 'text', text: 'namo ratnatrayāya oṃ maṇi padme hūṃ' }],
      });
      const gretilHtml = await renderInlineOriginalTextPanel({
        entry: gretilEntry,
        initialLoadedSource: gretilSource,
        initialLanguage: 'en',
        initialBilingual: false,
        initialManifest: manifest,
        initialTranslationResult: { status: 'ready', data: transDoc },
      });
      assert.ok(
        !gretilHtml.includes('Boundary Test Sūtra') && !gretilHtml.includes('The World-Honored One taught the Dharma.'),
        'Non-CBETA sa-Latn source leaked CBETA translation!',
      );

      // Part B: Real Chromium interactive edge cases (uppercase IAST search, no-match empty state, bilingual copy, rejected clipboard resilience)
      const browser = await ctx.getBrowserRuntime();
      const bSnap = await browser.renderComponentAndMeasure(
        'InlineOriginalTextPanel',
        {
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: 'en',
          initialBilingual: true,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: transDoc },
        },
        {
          clickCopy: true,
          async afterMount({ evalJs, fill }) {
            // Case-insensitive uppercase IAST search
            await fill('.inline-original-search-input', 'VAIROCANA-CASE-PROBE');
            const upperHtml = await evalJs(`() => document.getElementById('e2e-root')?.innerHTML || ''`);
            // No-match empty state
            await fill('.inline-original-search-input', 'zzz_no_match_999');
            const noMatchHtml = await evalJs(`() => document.getElementById('e2e-root')?.innerHTML || ''`);
            return { upperHtml, noMatchHtml };
          },
        },
      );
      assert.deepEqual(bSnap.pageErrors, [], 'Page errors during search/bilingual copy');
      assert.ok(bSnap.customResult.upperHtml.includes('vairocana-case-probe'), 'Uppercase IAST search failed to match lowercase phonetics');
      assert.ok(!bSnap.customResult.noMatchHtml.includes('The World-Honored One taught'), 'No-match search failed to filter out paragraphs');
      assert.ok(bSnap.clipboardLog.length >= 1, 'Bilingual copy did not write to clipboard');
      const biCopied = bSnap.clipboardLog[0];
      assert.ok(biCopied.includes('【原文】') && biCopied.includes('vairocana-case-probe'), `Bilingual copy missing original/phonetics: ${biCopied}`);

      // Rejected clipboard promise resilience -> ZERO pageErrors!
      const rejSnap = await browser.renderComponentAndMeasure(
        'InlineOriginalTextPanel',
        {
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: 'en',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: transDoc },
        },
        { rejectClipboard: true, clickCopy: true },
      );
      assert.deepEqual(rejSnap.pageErrors, [], `Rejected clipboard caused unhandled pageError: ${JSON.stringify(rejSnap.pageErrors)}`);
    },
  },

  // --------------------------------------------------------------------------
  // AREA A7: Live/Published Release & Safety Invariants — Boundary/Corner (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T2-A7-01',
    tier: 2,
    area: 'A7',
    features: ['F18', 'F19'],
    title: '.agents/teamwork/ ignored by .gitignore & zero tracked/staged files in git',
    async run() {
      const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
      assert.match(gitignore, /(?:^|\n)\.agents(?:\/|\/teamwork\/)?(?:\s|$)/, '.gitignore must ignore .agents/');

      const tracked = await runGit(['ls-files', '.agents/']);
      assert.equal(tracked.code, 0, `git ls-files .agents/ failed: ${tracked.stderr}`);
      assert.equal(tracked.stdout.trim(), '', `Tracked files found under .agents/: ${tracked.stdout}`);

      const status = await runGit(['status', '--porcelain', '.agents/']);
      assert.equal(status.code, 0, `git status .agents/ failed: ${status.stderr}`);
      assert.equal(status.stdout.trim(), '', `Unignored/staged entries under .agents/: ${status.stdout}`);
    },
  },

  {
    id: 'T2-A7-02',
    tier: 2,
    area: 'A7',
    features: ['F18', 'F19'],
    title: 'Zero live /api/translate or /qa-api/ runtime regression in frontend service & HF QA space',
    async run() {
      assert.ok(
        !fs.existsSync(path.join(REPO_ROOT, 'hf-buddhist-qa-space', 'translation_engine.py')),
        'Deprecated hf-buddhist-qa-space/translation_engine.py must NOT exist',
      );
      const appPyPath = path.join(REPO_ROOT, 'hf-buddhist-qa-space', 'app.py');
      if (fs.existsSync(appPyPath)) {
        const appPy = fs.readFileSync(appPyPath, 'utf8');
        assert.ok(!appPy.includes('/api/translate'), 'hf-buddhist-qa-space/app.py must have zero /api/translate endpoints');
      }

      const svcSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'src', 'services', 'translations', 'scriptureTranslationService.ts'),
        'utf8',
      );
      assert.ok(!svcSrc.includes('/api/translate'), 'scriptureTranslationService.ts must have zero /api/translate references');
      assert.ok(!svcSrc.includes('/qa-api/'), 'scriptureTranslationService.ts must have zero /qa-api/ references');
    },
  },

  {
    id: 'T2-A7-03',
    tier: 2,
    area: 'A7',
    features: ['F18', 'F19'],
    title: 'Release descriptor URL safety (HTTPS, zero control chars, no v* tag, no colliding /releases/download/cdn-translations-v1/, version-matched name)',
    async run() {
      const releaseJson = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'data', 'translations-release.json'), 'utf8'),
      );
      assert.ok(Array.isArray(releaseJson.bundles) && releaseJson.bundles.length > 0);
      const ver = String(releaseJson.version || '');

      for (const b of releaseJson.bundles) {
        assert.ok(!/[\x00-\x1f\x7f]/.test(b.url), `Control char in bundle.url: ${JSON.stringify(b.url)}`);
        const u = new URL(b.url);
        assert.equal(u.protocol, 'https:', `bundle.url must use https:, got ${u.protocol}`);
        assert.ok(
          !/\/releases\/download\/[vV][^/]*/.test(u.pathname),
          `Red Line violation: bundle.url points to v* Release tag: ${b.url}`,
        );
        assert.ok(
          !u.pathname.includes('/releases/download/cdn-translations-v1/'),
          `F18 Red Line violation: bundle.url points to branch-colliding tag /releases/download/cdn-translations-v1/: ${b.url}`,
        );
        assert.ok(
          b.name.startsWith(`translations-v${ver}-`) && b.name.endsWith('.tar.gz'),
          `Bundle name '${b.name}' does not match declared version '${ver}'`,
        );
      }
    },
  },

  {
    id: 'T2-A7-04',
    tier: 2,
    area: 'A7',
    features: ['F19'],
    title: 'Published release bundle URL reachability & Content-Length === sizeBytes HTTP HEAD parity',
    async run(ctx) {
      const releaseJson = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'data', 'translations-release.json'), 'utf8'),
      );
      assert.ok(Array.isArray(releaseJson.bundles) && releaseJson.bundles.length > 0);

      if (ctx.offline) {
        assert.ok(
          ctx.translationsDirOverride,
          'HEIRLOOM_E2E_OFFLINE=1 requires HEIRLOOM_E2E_TRANSLATIONS_DIR to verify local bundle parity (never silently skipped)',
        );
        const manifest = readGzipJson(path.join(ctx.translationsDirOverride, 'manifest.json.gz'));
        assert.equal(
          manifest.version,
          releaseJson.version,
          `Offline local manifest version (${manifest.version}) !== descriptor (${releaseJson.version})`,
        );
        return;
      }

      for (const b of releaseJson.bundles) {
        const resp = await fetch(b.url, {
          method: 'HEAD',
          redirect: 'follow',
          signal: AbortSignal.timeout(15000),
        });
        assert.equal(resp.status, 200, `HEAD ${b.url} returned HTTP ${resp.status}`);
        const cl = resp.headers.get('content-length');
        if (cl !== null) {
          assert.equal(
            Number(cl),
            b.sizeBytes,
            `Content-Length (${cl}) !== descriptor sizeBytes (${b.sizeBytes}) for ${b.url}`,
          );
        }
      }
    },
  },

  {
    id: 'T2-A7-05',
    tier: 2,
    area: 'A7',
    features: ['F18', 'F19'],
    title: 'production branch isolation & branch.main.merge safety check',
    async run(ctx) {
      const head = await runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
      assert.equal(head.code, 0);
      assert.notEqual(head.stdout.trim(), 'production', 'HEAD must NEVER be checked out on production');

      const mergeCfg = await runGit(['config', '--get', 'branch.main.merge']);
      if (mergeCfg.code === 0) {
        const val = mergeCfg.stdout.trim();
        assert.equal(val, 'refs/heads/main', `branch.main.merge must be refs/heads/main, got '${val}'`);
      }

      if (!ctx.offline) {
        const remoteHeads = await runGit(['ls-remote', '--heads', 'origin', 'main', 'production'], {
          timeoutMs: 15000,
        });
        assert.equal(remoteHeads.code, 0, `ls-remote failed: ${remoteHeads.stderr}`);
        const refMap = {};
        for (const line of remoteHeads.stdout.split('\n')) {
          const [sha, ref] = line.trim().split(/\s+/);
          if (sha && ref) refMap[ref] = sha;
        }
        assert.ok(refMap['refs/heads/main'], 'origin/main ref missing');
        assert.ok(refMap['refs/heads/production'], 'origin/production ref missing');
        assert.notEqual(
          refMap['refs/heads/production'],
          refMap['refs/heads/main'],
          'Production branch SHA unexpectedly equals staging main SHA without explicit production release approval',
        );
      }
    },
  },

  {
    id: 'T2-A7-06',
    tier: 2,
    area: 'A7',
    features: ['F18', 'F19'],
    title: 'Zero test-runner interference hygiene under tests/e2e/heirloom_translations/ (no *.test.*, *.spec.*, test_*.py, __pycache__)',
    async run() {
      const suiteDir = path.join(REPO_ROOT, 'tests', 'e2e', 'heirloom_translations');
      assert.ok(fs.existsSync(suiteDir), 'Suite directory missing');

      const violations = [];
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          const rel = path.relative(suiteDir, full);
          if (entry.isDirectory()) {
            if (entry.name === '__pycache__') {
              violations.push(`Forbidden __pycache__ directory: ${rel}`);
            } else {
              walk(full);
            }
          } else {
            if (/\.test\.[^.]+$/i.test(entry.name) || /\.spec\.[^.]+$/i.test(entry.name)) {
              violations.push(`Vitest-colliding filename: ${rel}`);
            }
            if (/^test_.*\.py$/i.test(entry.name) || /_test\.py$/i.test(entry.name)) {
              violations.push(`Pytest-colliding filename: ${rel}`);
            }
            if (!entry.name.endsWith('.mjs') && entry.name !== 'browser_worker.py') {
              violations.push(`Unexpected non-.mjs / non-browser_worker.py file: ${rel}`);
            }
          }
        }
      };
      walk(suiteDir);
      assert.deepEqual(violations, [], `Test-runner interference violations:\n${violations.join('\n')}`);
    },
  },
];
