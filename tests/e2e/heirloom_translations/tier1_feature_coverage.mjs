/**
 * tests/e2e/heirloom_translations/tier1_feature_coverage.mjs
 *
 * Tier 1 — Feature Coverage (Happy-Path Opaque-Box E2E Tests)
 * Exactly 42 tests: 6 per Feature Area (A1–A7), IDs T1-A1-01..06 .. T1-A7-01..06.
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
  LATIN_12_LANGS,
  REPO_ROOT,
  STATIC_28_LANGS,
  createFakeGhGitBin,
  createStubHfHubPackage,
  inspectTarGz,
  readGzipJson,
  runBash,
  runGit,
  runPythonExpr,
  runPythonScript,
  runSubprocess,
  semverGte,
  sha256File,
  writeGzipJson,
} from './lib/harness.mjs';
import {
  LANG_PHONETIC_LABELS,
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
  findCssVarUsages,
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
// Local Shared Helpers (Opaque-Box CLI / UI Drivers)
// ==============================================================================

const CONTRACT2_ALLOWED_PHONETIC_SOURCES = new Set([
  'curated',
  'shard-12db',
  'shard-tier4',
  'shard-gretil',
  'shard-tier5-sanskrit',
  'shard-tier5-eastasia',
  'shard-tier5-tibetan',
  'shard-tier5-silkroad-pali',
  'shard-cat5',
  'cross-sutra-bigram',
  'llm_reconstructed_provisional',
  'unmatched_chinese_only',
  'cbeta_embedded_iast',
]);

function isAllowedContract2PhoneticSource(source) {
  if (typeof source !== 'string' || !source) return false;
  if (CONTRACT2_ALLOWED_PHONETIC_SOURCES.has(source)) return true;
  return /^shard-[a-z0-9-]+$/i.test(source);
}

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
    models[l] =
      l === 'zh-modern'
        ? 'Qwen3-14B-UD-Q5_K_XL'
        : l === 'en'
          ? 'Mitra-Translate-Qwen3.5-9.0B-Q8_0'
          : 'gemma-4-26B-A4B-it-UD-IQ4_XS';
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
  const res = await runPythonScript('scripts/prepare_translation_corpus.py', [
    '--repo-root',
    repoRoot,
    '--canon-dir',
    canonDir,
    '--out-dir',
    outDir,
  ]);
  return res;
}

async function runQaCli(translationsDir, cbetaDir, extraArgs = []) {
  const res = await runPythonScript('scripts/verify_translations_qa.py', [
    '--translations-dir',
    translationsDir,
    '--cbeta-dir',
    cbetaDir,
    ...extraArgs,
  ]);
  return res;
}

function extractBracketPhonetics(localScript) {
  const m = /\[([^\]]+)\]/.exec(String(localScript || ''));
  return m ? m[1] : String(localScript || '');
}

const SCRIPT_EXPECTATION_BY_LANG = Object.freeze({
  'zh-modern': /[\u4e00-\u9fff]/,
  en: /[a-z]/i,
  ja: /[\u30a0-\u30ff]/,
  ko: /[\uac00-\ud7af]/,
  vi: /[a-z]/i,
  th: /[\u0e00-\u0e7f]/,
  bo: /[\u0f00-\u0fff]/,
  my: /[\u1000-\u109f]/,
  si: /[\u0d80-\u0dff]/,
  km: /[\u1780-\u17ff]/,
  lo: /[\u0e80-\u0eff]/,
  hi: /[\u0900-\u097f]/,
  ne: /[\u0900-\u097f]/,
  ta: /[\u0b80-\u0bff]/,
  mn: /[\u0400-\u04ff]/,
  ru: /[\u0400-\u04ff]/,
  uk: /[\u0400-\u04ff]/,
  ar: /[\u0600-\u06ff]/,
  fr: /[a-z]/i,
  de: /[a-z]/i,
  es: /[a-z]/i,
  pt: /[a-z]/i,
  it: /[a-z]/i,
  id: /[a-z]/i,
  ms: /[a-z]/i,
  nl: /[a-z]/i,
  pl: /[a-z]/i,
  tr: /[a-z]/i,
});

/**
 * Local wrapper over `startMockLlmServer` that adapts to M1's F09 Dharmamitra
 * prompt ending (`Provide only the translation, without any explanation...`)
 * and respects canonical `samaya`/`三昧耶` when source contains `三昧耶`.
 * (Tracked as a Stage 2B sync item for `lib/mock_llm_server.mjs`.)
 */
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
    if ((res.includes('三昧') || res.includes('三摩地')) && !res.includes('三昧耶')) {
      res = res.replace(/三昧|三摩地/g, '三昧耶');
    }
    if (res.includes('समाधि') && !res.includes('समय')) {
      res = res.replace(/समाधि/g, 'समय');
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
    const raw = fallbackDefault();
    if (req.stage === 'zh-modern-batch' && typeof raw === 'string' && req.promptText.includes('三昧耶')) {
      try {
        const obj = JSON.parse(raw);
        if (obj && obj.translations) {
          for (const k of Object.keys(obj.translations)) {
            obj.translations[k] = fixSamaya('三昧耶', obj.translations[k]);
          }
          return JSON.stringify(obj);
        }
      } catch {
        // Fall through
      }
    }
    return fixSamaya(req.promptText, raw);
  };

  const llm = await startMockLlmServer({
    ...baseOpts,
    handler: (req, fallbackDefault) => {
      const smartDefault = () => buildSmartDefault(req, fallbackDefault);
      if (userHandler) return userHandler(req, smartDefault);
      return smartDefault();
    },
  });

  const origSetHandler = llm.setHandler.bind(llm);
  llm.setHandler = (fn) => {
    userHandler = typeof fn === 'function' ? fn : null;
  };
  llm._origSetHandler = origSetHandler;
  return llm;
}

// ==============================================================================
// Exported Tier 1 Tests (42 Tests = 6 per Area A1–A7)
// ==============================================================================

export const TIER1_TESTS = [
  // --------------------------------------------------------------------------
  // AREA A1: Xuanzang Five Untranslatables (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T1-A1-01',
    tier: 1,
    area: 'A1',
    features: ['F13', 'F15'],
    title: "Byte-for-byte kind==='d' preservation across zh-modern, en, ja, bo, ar, mn end-to-end",
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a1-01');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'qa.json');

      const dharaniExact = '揭諦揭諦 波羅揭諦 波羅僧揭諦 菩提薩婆訶';
      const srcDoc = buildCbetaFixtureDoc('T08n0251');
      srcDoc.paragraphs[4] = ['d', dharaniExact];
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [srcDoc]);

      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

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
        'ja,bo,ar,mn',
        '--sutra-ids',
        'T08n0251',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '4',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      // Verify LLM NEVER received kind==='d' text as a translation unit
      const translationReqs = llm.requests.filter(
        (r) => r.stage !== 'step0' && r.stage !== 'dharani_reconstruct',
      );
      assert.ok(translationReqs.length > 0, 'Expected translation LLM requests');
      for (const req of translationReqs) {
        assert.ok(
          !req.promptText.includes(dharaniExact),
          `kind==='d' dhāraṇī leaked into LLM translation prompt (${req.stage}/${req.detectedLang})`,
        );
      }

      const targetLangs = ['zh-modern', 'en', 'ja', 'bo', 'ar', 'mn'];
      for (const lang of targetLangs) {
        const outFile = path.join(transDir, lang, 'T', 'T08n0251.json.gz');
        assert.ok(fs.existsSync(outFile), `Missing translated shard for ${lang}`);
        const doc = readGzipJson(outFile);
        assert.equal(doc.paragraphs.length, srcDoc.paragraphs.length, `Length mismatch for ${lang}`);
        for (let i = 0; i < srcDoc.paragraphs.length; i += 1) {
          assert.equal(doc.paragraphs[i][0], srcDoc.paragraphs[i][0], `kind mismatch at ${i} (${lang})`);
        }
        assert.equal(
          doc.paragraphs[4][1],
          dharaniExact,
          `Byte-for-byte kind==='d' violation in ${lang}`,
        );
      }

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0', '--report-json', reportPath]);
      assert.equal(qa.code, 0, `QA failed:\n${qa.stdout}\n${qa.stderr}`);
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      assert.equal(report.overallStatus, 'PASS');
      assert.equal(report.passedFiles, 6);
    },
  },

  {
    id: 'T1-A1-02',
    tier: 1,
    area: 'A1',
    features: ['F13', 'F15'],
    title: "raw_latin_dharani (kind==='t') classified as passthrough and preserved verbatim end-to-end",
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a1-02');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const base = buildCbetaFixtureDoc('T20n1153');
      const rawLatin = base.paragraphs[2][1];
      const compactDoc = {
        ...base,
        paragraphs: [
          base.paragraphs[0],
          base.paragraphs[1],
          ['t', rawLatin],
          ['t', '爾時世尊入於甚深清淨三摩地，放無量百千光明，普照十方一切佛土，宣說大隨求陀羅尼法門。'],
          base.paragraphs[6],
        ],
      };
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [compactDoc]);

      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);
      const recs = readGzipJsonl(path.join(prepDir, 'translations-input-v1.jsonl.gz'));
      const rec = recs.find((r) => r.id === 'T20n1153');
      assert.ok(rec, 'T20n1153 missing from corpus JSONL');
      const pt = getPassthroughMap(rec);
      assert.equal(pt['2'], 'raw_latin_dharani', `Expected raw_latin_dharani at p[2], got ${pt['2']}`);

      const chunkParaIds = new Set();
      for (const ch of rec.chunkPlan || []) {
        if (Array.isArray(ch.paraIndices)) ch.paraIndices.forEach((p) => chunkParaIds.add(p));
        if (typeof ch.paraIndex === 'number') chunkParaIds.add(ch.paraIndex);
      }
      assert.ok(!chunkParaIds.has(2), 'raw_latin_dharani index 2 must NOT appear in chunkPlan');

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
        'ja,bo',
        '--sutra-ids',
        'T20n1153',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '4',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      for (const req of llm.requests) {
        if (req.stage !== 'step0' && req.stage !== 'dharani_reconstruct') {
          assert.ok(!req.promptText.includes('vipulagarbhe'), 'raw_latin_dharani should not be translated by LLM');
        }
      }

      for (const lang of ['zh-modern', 'en', 'ja', 'bo']) {
        const doc = readGzipJson(path.join(transDir, lang, 'T', 'T20n1153.json.gz'));
        assert.equal(doc.paragraphs[2][0], 't');
        assert.equal(doc.paragraphs[2][1], rawLatin, `raw_latin_dharani mutated in ${lang}`);
      }

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `QA failed:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T1-A1-03',
    tier: 1,
    area: 'A1',
    features: ['F03', 'F13', 'F15'],
    title: 'Lotus Ch. 26 unmarked_phonetic_dharani verbatim passthrough + dharaniPhonetics attachment',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a1-03');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');
      const cardsDir = path.join(tmp, 'cards');

      const srcDoc = buildCbetaFixtureDoc('T09n0262');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [srcDoc]);

      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);
      const recs = readGzipJsonl(path.join(prepDir, 'translations-input-v1.jsonl.gz'));
      const rec = recs.find((r) => r.id === 'T09n0262');
      assert.ok(rec, 'T09n0262 missing from JSONL');
      const pt = getPassthroughMap(rec);
      assert.equal(
        pt['4'],
        'unmarked_phonetic_dharani',
        `Expected unmarked_phonetic_dharani at p[4], got ${pt['4']}`,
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
        'zh-modern,en',
        '--sutra-ids',
        'T09n0262',
        '--context-card-dir',
        cardsDir,
        '--repo-dir',
        REPO_ROOT,
        '--enable-dharani-phonetics',
        '--allow-llm-dharani-fallback',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '2',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      for (const lang of ['zh-modern', 'en']) {
        const doc = readGzipJson(path.join(transDir, lang, 'T', 'T09n0262.json.gz'));
        assert.equal(
          doc.paragraphs[4][1].trim(),
          srcDoc.paragraphs[4][1].trim(),
          `unmarked_phonetic_dharani mutated in ${lang}`,
        );
        assert.ok(
          doc.dharaniPhonetics && doc.dharaniPhonetics['4'],
          `F03 Contract: unmarked_phonetic_dharani at p[4] must have dharaniPhonetics['4'] attached in ${lang}`,
        );
        assert.equal(doc.dharaniPhonetics['4'].paraIndex, 4);
      }

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `QA failed:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T1-A1-04',
    tier: 1,
    area: 'A1',
    features: ['F13', 'F15'],
    title: 'catalog_ref & punctuation_only passthrough while mixed-CJK catalog header is translated',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a1-04');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const mixedHeader = 'No. 450 [Nos. 449, 451; 灌頂經卷第十二]';
      const customDoc = {
        id: 'T14n0450',
        collection: 'T',
        vol: 'T14',
        title: '藥師琉璃光如來本願功德經',
        byline: '唐三藏法師玄奘譯',
        dharani: 0,
        paragraphs: [
          ['t', 'No. 450 [cf. No. 451]'],
          ['t', mixedHeader],
          ['t', '…'],
          ['h', '藥師琉璃光如來本願功德經'],
          ['t', '如是我聞：一時薄伽梵遊化諸國，至廣嚴城，住樂音樹下，與大苾芻眾八千人俱，菩薩摩訶薩三萬六千。'],
        ],
      };
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [customDoc]);

      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);
      const rec = readGzipJsonl(path.join(prepDir, 'translations-input-v1.jsonl.gz'))[0];
      const pt = getPassthroughMap(rec);
      assert.equal(pt['0'], 'catalog_ref');
      assert.equal(pt['2'], 'punctuation_only');
      assert.equal(pt['1'], undefined, 'Mixed-CJK header p[1] must NOT be marked as passthrough');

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
        'T14n0450',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '2',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      const enDoc = readGzipJson(path.join(transDir, 'en', 'T', 'T14n0450.json.gz'));
      assert.equal(enDoc.paragraphs[0][1], 'No. 450 [cf. No. 451]');
      assert.equal(enDoc.paragraphs[2][1], '…');
      assert.notEqual(enDoc.paragraphs[1][1], mixedHeader, 'Mixed-CJK header p[1] must be translated into English');
      assert.ok(!/[\u4e00-\u9fff]/.test(enDoc.paragraphs[1][1]), 'Translated English p[1] must contain 0 CJK chars');

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `QA failed:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T1-A1-05',
    tier: 1,
    area: 'A1',
    features: ['F13', 'F15'],
    title: '1:1 interleaved multi-block structural alignment (h/t/d/unmarked/raw-Latin/sub_para/gāthā)',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a1-05');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const t20 = buildCbetaFixtureDoc('T20n1153');
      const t09 = buildCbetaFixtureDoc('T09n0262');
      const longPara = t20.paragraphs[3][1].slice(0, 920); // > 750 chars -> triggers sub_para splitting!
      assert.ok(longPara.length > 750, 'Expected >750-char paragraph for sub_para test');

      const interleaved = {
        id: 'T20n1153',
        collection: 'T',
        vol: 'T20',
        title: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經',
        byline: '唐大興善寺三藏沙門大廣智不空奉詔譯',
        dharani: 2,
        paragraphs: [
          ['t', 'No. 1153'], // 0: catalog_ref
          ['h', '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經'], // 1: h
          ['t', '如是我聞：一時薄伽梵住王舍城耆闍崛山中，與大苾芻眾及無量菩薩摩訶薩俱。'], // 2: t
          ['d', '唵阿謨伽尾嚧左曩摩賀母捺囉(二合)麼抳鉢納麼(二合)入嚩(二合)攞鉢囉(二合)韈哆野吽'], // 3: d
          ['t', t09.paragraphs[4][1]], // 4: unmarked_phonetic_dharani
          ['t', t20.paragraphs[2][1]], // 5: raw_latin_dharani
          ['t', longPara], // 6: sub_para (>750 chars)
          ['t', '爾時世尊復說偈言：'], // 7: gāthā cue
          ['t', t20.paragraphs[5][1]], // 8: 4-line gāthā
          ['t', '時會中諸大菩薩聞佛所說，皆大歡喜，頂禮佛足，信受奉行。'], // 9: t
          ['d', '揭諦揭諦波羅揭諦波羅僧揭諦菩提薩婆訶'], // 10: d
          ['t', '…'], // 11: punctuation_only
        ],
      };
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [interleaved]);

      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);
      const rec = readGzipJsonl(path.join(prepDir, 'translations-input-v1.jsonl.gz'))[0];
      const subChunks = (rec.chunkPlan || []).filter((c) => c.mode === 'sub_para' && c.paraIndex === 6);
      assert.ok(subChunks.length >= 2, `Expected >=2 sub_para chunks for p[6], got ${subChunks.length}`);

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
        'fr',
        '--sutra-ids',
        'T20n1153',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '4',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      for (const lang of ['zh-modern', 'en', 'fr']) {
        const doc = readGzipJson(path.join(transDir, lang, 'T', 'T20n1153.json.gz'));
        assert.equal(doc.paragraphs.length, 12, `Expected 12 reassembled paragraphs in ${lang}`);
        for (let i = 0; i < 12; i += 1) {
          assert.equal(doc.paragraphs[i][0], interleaved.paragraphs[i][0], `kind mismatch at ${i} (${lang})`);
        }
        assert.equal(doc.paragraphs[0][1], interleaved.paragraphs[0][1]);
        assert.equal(doc.paragraphs[3][1], interleaved.paragraphs[3][1]);
        assert.equal(doc.paragraphs[4][1].trim(), interleaved.paragraphs[4][1].trim());
        assert.equal(doc.paragraphs[5][1], interleaved.paragraphs[5][1]);
        assert.ok(doc.paragraphs[6][1].length > 50, `Reassembled sub_para p[6] empty in ${lang}`);
        assert.ok(doc.paragraphs[8][1].includes('\n'), `Gāthā p[8] lost line breaks in ${lang}`);
        assert.equal(doc.paragraphs[10][1], interleaved.paragraphs[10][1]);
        assert.equal(doc.paragraphs[11][1], interleaved.paragraphs[11][1]);
      }

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `QA failed:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T1-A1-06',
    tier: 1,
    area: 'A1',
    features: ['F17'],
    title: "Frontend UI verbatim kind==='d' lock with RTL Arabic isolation in CanonTextView & InlineOriginalTextPanel",
    async run() {
      const canonDoc = buildCbetaFixtureDoc('T19n1002');
      const arDoc = makeValidTranslationDoc(canonDoc, 'ar');
      const manifest = makeSimpleManifest('1.1.0', 'T19n1002', ['ar']);
      const originalDharani = canonDoc.paragraphs[2][1];

      // Both pure and bilingual SSR rendering in CanonTextView
      for (const bilingual of [false, true]) {
        const html = await renderCanonTextView({
          item: makeCanonCatalogItem(canonDoc),
          initialText: makeCanonTextFile(canonDoc),
          initialLanguage: 'ar',
          initialBilingual: bilingual,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: arDoc },
        });
        assert.ok(html.includes(originalDharani), `CanonTextView (bilingual=${bilingual}) missing verbatim kind==='d'`);
        assert.ok(html.includes('lang="ar"'), `CanonTextView missing lang="ar"`);
        assert.ok(html.includes('dir="rtl"'), `CanonTextView missing dir="rtl" for Arabic`);
        assert.ok(html.includes('dir="ltr"'), `CanonTextView missing dir="ltr" isolation for verbatim dhāraṇī`);
        assert.ok(html.includes('data-dharani-phonetics="2"'), `CanonTextView missing phonetics card for p[2]`);
      }

      // Both pure and bilingual SSR rendering in InlineOriginalTextPanel
      for (const bilingual of [false, true]) {
        const html = await renderInlineOriginalTextPanel({
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: 'ar',
          initialBilingual: bilingual,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: arDoc },
        });
        assert.ok(
          html.includes(originalDharani),
          `InlineOriginalTextPanel (bilingual=${bilingual}) missing verbatim kind==='d'`,
        );
        assert.ok(html.includes('lang="ar"'), `InlineOriginalTextPanel missing lang="ar"`);
        assert.ok(html.includes('dir="rtl"'), `InlineOriginalTextPanel missing dir="rtl"`);
        assert.ok(html.includes('dir="ltr"'), `InlineOriginalTextPanel missing dir="ltr" isolation`);
        assert.ok(html.includes('data-dharani-phonetics="2"'), `InlineOriginalTextPanel missing phonetics card`);
      }
    },
  },

  // --------------------------------------------------------------------------
  // AREA A2: 28-Language Dhāraṇī Phonetics Indexing & Transliteration (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T1-A2-01',
    tier: 1,
    area: 'A2',
    features: ['F05', 'F06'],
    title: 'All 28 STATIC_28_LANGS complete transliteration & Contract 2 schema audit',
    timeoutMs: 60000,
    async run() {
      const t19 = buildCbetaFixtureDoc('T19n1002');
      const py = `
import json, pathlib, sys
import dharani_phonetics as dp

payload = json.loads(sys.stdin.read())
idx = dp.build_sanskrit_dharani_index(pathlib.Path(payload["repoRoot"]))
out = {}
for lang in payload["langs"]:
    res = dp.build_dharani_phonetics_for_doc(
        "T19n1002",
        [["d", payload["dharani"]]],
        lang,
        idx,
        title_zh=payload["title"],
    )
    out[lang] = res.get("0")
print(json.dumps({"labels": dp.LANG_PHONETIC_LABELS, "entries": out}, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, {
        inputJson: {
          repoRoot: REPO_ROOT,
          langs: STATIC_28_LANGS,
          dharani: t19.paragraphs[2][1],
          title: t19.title,
        },
        timeoutMs: 55000,
      });
      assert.equal(res.code, 0, `dharani_phonetics failed:\n${res.stderr}`);
      assert.ok(res.json, 'Expected JSON from python snippet');

      const { labels, entries } = res.json;
      assert.equal(Object.keys(labels).length, 28, 'LANG_PHONETIC_LABELS must have 28 entries');

      const requiredKeys = [
        'paraIndex',
        'source',
        'matchedEntryId',
        'sanskritIast',
        'ipa',
        'localScript',
        'localLabel',
      ];
      for (const lang of STATIC_28_LANGS) {
        const entry = entries[lang];
        assert.ok(entry, `Missing phonetic entry for ${lang}`);
        for (const k of requiredKeys) {
          assert.ok(k in entry, `Missing Contract 2 field '${k}' in ${lang}`);
        }
        assert.equal(entry.paraIndex, 0, `paraIndex mismatch in ${lang}`);
        assert.ok(
          isAllowedContract2PhoneticSource(entry.source),
          `Invalid Contract 2 source '${entry.source}' in ${lang}`,
        );
        assert.ok(entry.matchedEntryId.length > 0, `Empty matchedEntryId in ${lang}`);
        assert.ok(entry.sanskritIast.length >= 10, `Empty/short sanskritIast in ${lang}`);
        assert.ok(!entry.sanskritIast.includes('|'), `Pipe leaked into sanskritIast (${lang})`);
        assert.ok(!/[\u4e00-\u9fff]/.test(entry.sanskritIast), `CJK leaked into sanskritIast (${lang})`);
        assert.ok(entry.ipa.length >= 5, `Empty IPA in ${lang}`);
        assert.ok(entry.localScript.length >= 5, `Empty localScript in ${lang}`);
        assert.equal(
          entry.localLabel,
          LANG_PHONETIC_LABELS[lang],
          `localLabel mismatch for ${lang}`,
        );
        assert.match(
          entry.localScript,
          SCRIPT_EXPECTATION_BY_LANG[lang],
          `localScript for ${lang} does not contain expected target script: ${entry.localScript}`,
        );
      }
    },
  },

  {
    id: 'T1-A2-02',
    tier: 1,
    area: 'A2',
    features: ['F05'],
    title: 'F05 base-Taishō normalization recovery for T21n1252a (大吉祥天女咒)',
    timeoutMs: 60000,
    async run() {
      const doc = buildCbetaFixtureDoc('T21n1252a');
      const py = `
import json, pathlib, sys
import dharani_phonetics as dp

payload = json.loads(sys.stdin.read())
idx = dp.build_sanskrit_dharani_index(pathlib.Path(payload["repoRoot"]))
hit = dp.match_dharani_sanskrit_iast(
    "T21n1252a",
    payload["dharani"],
    idx,
    title_zh=payload["title"],
    total_dharani_blocks=1,
)
print(json.dumps({"hit": hit}, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, {
        inputJson: { repoRoot: REPO_ROOT, dharani: doc.paragraphs[3][1], title: doc.title },
        timeoutMs: 55000,
      });
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      const hit = res.json?.hit;
      assert.ok(hit, 'F05 Contract: T21n1252a must recover an authoritative Sanskrit match via base Taishō 1252');
      assert.notEqual(hit.source, 'unmatched_chinese_only');
      assert.ok(
        isAllowedContract2PhoneticSource(hit.source),
        `Unexpected Contract 2 source: ${hit.source}`,
      );
      assert.match(
        hit.sanskritIast.toLowerCase(),
        /parip[ūu]r[ṇn]a|mah[āa]dev|namo\s+buddh/,
        `Unexpected sanskritIast for T21n1252a: ${hit.sanskritIast}`,
      );
    },
  },

  {
    id: 'T1-A2-03',
    tier: 1,
    area: 'A2',
    features: ['F05'],
    title: 'F05 cross-sutra bigram Jaccard recovery for T12n0366 (往生咒) & T20n1081 (如意輪咒)',
    timeoutMs: 60000,
    async run() {
      const t12 = buildCbetaFixtureDoc('T12n0366');
      const t20 = buildCbetaFixtureDoc('T20n1081');
      const py = `
import json, pathlib, sys
import dharani_phonetics as dp

payload = json.loads(sys.stdin.read())
idx = dp.build_sanskrit_dharani_index(pathlib.Path(payload["repoRoot"]))
h1 = dp.match_dharani_sanskrit_iast("T12n0366", payload["d1"], idx, title_zh=payload["t1"], total_dharani_blocks=1)
h2 = dp.match_dharani_sanskrit_iast("T20n1081", payload["d2"], idx, title_zh=payload["t2"], total_dharani_blocks=3)
print(json.dumps({"t12": h1, "t20": h2}, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, {
        inputJson: {
          repoRoot: REPO_ROOT,
          d1: t12.paragraphs[3][1],
          t1: t12.title,
          d2: t20.paragraphs[3][1],
          t2: t20.title,
        },
        timeoutMs: 55000,
      });
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      const { t12: h1, t20: h2 } = res.json;

      assert.ok(h1, 'F05 Contract: T12n0366 (往生咒) must recover authoritative match via cross-sutra bigram');
      assert.match(
        h1.sanskritIast.toLowerCase(),
        /am[ṛr]todbhave|amit[āa]bh[āa]ya/,
        `Unexpected T12n0366 match: ${JSON.stringify(h1)}`,
      );
      assert.ok(
        isAllowedContract2PhoneticSource(h1.source),
        `Unexpected Contract 2 source for T12n0366: ${h1.source}`,
      );

      assert.ok(h2, 'F05 Contract: T20n1081 (如意輪咒) must recover authoritative match via cross-sutra bigram');
      assert.match(
        h2.sanskritIast.toLowerCase(),
        /cakra|cint[āa]ma[ṇn]i|avalokite/,
        `Unexpected T20n1081 match: ${JSON.stringify(h2)}`,
      );
      assert.ok(
        isAllowedContract2PhoneticSource(h2.source),
        `Unexpected Contract 2 source for T20n1081: ${h2.source}`,
      );
    },
  },

  {
    id: 'T1-A2-04',
    tier: 1,
    area: 'A2',
    features: ['F05'],
    title: 'F05 shard-tier5-silkroad-pali.json indexing & T19n1005A sub-mantra recovery',
    timeoutMs: 60000,
    async run() {
      const t19 = buildCbetaFixtureDoc('T19n1005A');
      const py = `
import json, pathlib, sys
import dharani_phonetics as dp

payload = json.loads(sys.stdin.read())
idx = dp.build_sanskrit_dharani_index(pathlib.Path(payload["repoRoot"]))
# Collect all indexed sources recursively across index buckets
sources = set()
def walk(obj):
    if isinstance(obj, dict):
        if "source" in obj and isinstance(obj["source"], str):
            sources.add(obj["source"])
        for v in obj.values():
            walk(v)
    elif isinstance(obj, (list, tuple)):
        for v in obj:
            walk(v)
walk(idx)

hit = dp.match_dharani_sanskrit_iast(
    "T19n1005A",
    payload["dharani"],
    idx,
    title_zh=payload["title"],
    total_dharani_blocks=3,
)
print(json.dumps({"sources": sorted(sources), "hit": hit}, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, {
        inputJson: { repoRoot: REPO_ROOT, dharani: t19.paragraphs[2][1], title: t19.title },
        timeoutMs: 55000,
      });
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      const { sources, hit } = res.json;

      assert.ok(
        sources.some((s) => s.includes('silkroad-pali')),
        `F05 Contract: shard-tier5-silkroad-pali.json must be indexed; found sources=${JSON.stringify(sources)}`,
      );
      assert.ok(
        hit,
        'F05 Contract: T19n1005A ~70-char fundamental mantra must match sub-mantra / base-Taishō 1005 entry',
      );
      assert.match(
        hit.sanskritIast.toLowerCase(),
        /vipula|sarva|tath[āa]gat/,
        `Unexpected T19n1005A IAST: ${hit.sanskritIast}`,
      );
      assert.ok(
        hit.sanskritIast.length <= 1200,
        `T19n1005A matched full oversized blob (${hit.sanskritIast.length} chars) instead of length-matched sub-mantra`,
      );
    },
  },

  {
    id: 'T1-A2-05',
    tier: 1,
    area: 'A2',
    features: ['F06'],
    title: 'F06 transliterator fixes group 1: 12 Latin retroflexes/vocalics, Italian c/j/ś, Cyrillic я/е/ю, Arabic vowels',
    async run() {
      const py = `
import json, sys
import dharani_phonetics as dp

langs = json.loads(sys.stdin.read())["latin12"]
res = {
    "latin12": {l: dp.transliterate_iast_for_lang("dṛḍha pīṭha ṝ ḷ ḹ", l) for l in langs},
    "it": dp.transliterate_iast_for_lang("śrī jvāla kṣi kṣa jñā cinta śiva cale", "it"),
    "cyr": {l: dp.transliterate_iast_for_lang("pravartaya jñā yuga", l) for l in ("ru", "uk", "mn")},
    "ar": dp.transliterate_iast_for_lang("padma pravartaya vairocana", "ar"),
}
print(json.dumps(res, ensure_ascii=False))
`;
      const res = await runPythonExpr(py, { inputJson: { latin12: LATIN_12_LANGS } });
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      const data = res.json;

      // 1. All 12 Latin languages: zero unmapped IAST retroflex/vocalic diacritics inside [...]
      const unmappedDiacriticsRe = /[ḍṭṇṝḷḹṣśṅñṛ]/;
      for (const lang of LATIN_12_LANGS) {
        const bracket = extractBracketPhonetics(data.latin12[lang]);
        assert.ok(bracket.length > 0, `Empty phonetic guide for ${lang}`);
        assert.ok(
          !unmappedDiacriticsRe.test(bracket),
          `F06 Latin-12 bug: unmapped IAST diacritic leaked in ${lang}: ${data.latin12[lang]}`,
        );
      }

      // 2. Italian: back-vowel-only i-insertion (no scir, giv, kscii, gign, cii, scii; cale -> ciale, kṣa -> kscia)
      const itBracket = extractBracketPhonetics(data.it).toLowerCase();
      for (const bad of ['scir', 'giv', 'kscii', 'gign', 'cii', 'scii']) {
        assert.ok(
          !itBracket.includes(bad),
          `F06 Italian bug: unexpected '${bad}' in ${data.it}`,
        );
      }
      assert.ok(
        itBracket.includes('ciale') && itBracket.includes('kscia'),
        `F06 Italian bug: back-vowel 'cale'/'kṣa' must render 'ciale'/'kscia' in ${data.it}`,
      );

      // 3. Cyrillic (ru, uk, mn): iotated я / ю (no raw йа / йу / ьа)
      for (const lang of ['ru', 'uk', 'mn']) {
        const out = data.cyr[lang].toLowerCase();
        assert.ok(out.includes('я') && out.includes('ю'), `F06 Cyrillic (${lang}) missing я/ю: ${out}`);
        assert.ok(!out.includes('йа') && !out.includes('йу'), `F06 Cyrillic (${lang}) raw йа/йу: ${out}`);
      }

      // 4. Arabic: vowel retention (fatha \u064e and/or final alif ا, not bare consonantal 'بدم')
      const arOut = data.ar;
      assert.ok(
        !/\bبدم\b/.test(arOut) && (/[\u064e\u064f\u0650]/.test(arOut) || /ا/.test(arOut)),
        `F06 Arabic bug: short vowels stripped to bare consonant skeleton: ${arOut}`,
      );
      // Specifically check 'padma' has vowel retention (e.g., بادما or بَدْما or بَدما — not 3-letter 'بدم')
      const firstWord = arOut.trim().split(/\s+/)[0];
      assert.ok(
        firstWord.length >= 4 && firstWord !== 'بدم',
        `F06 Arabic bug: 'padma' lost short-a / final-a vowel: '${firstWord}' in '${arOut}'`,
      );
    },
  },

  {
    id: 'T1-A2-06',
    tier: 1,
    area: 'A2',
    features: ['F06'],
    title: 'F06 transliterator fixes group 2: Burmese, Sinhala ZWJ, Lao, Korean, Japanese, Tibetan sarva, Chinese',
    async run() {
      const py = `
import json
import dharani_phonetics as dp

res = {
    "my": dp.transliterate_iast_for_lang("svāhā jvāla mahāmudrā padma", "my"),
    "si": dp.transliterate_iast_for_lang("mahāmudrā pravartaya bheṣajye", "si"),
    "lo": dp.transliterate_iast_for_lang("padma pravartaya mahāmudrā", "lo"),
    "ko": dp.transliterate_iast_for_lang("dṛḍha ṛṣi jñā trāṃ", "ko"),
    "ja": dp.transliterate_iast_for_lang("bheṣajye tuttāre siddhi hrīḥ", "ja"),
    "bo": dp.transliterate_iast_for_lang("oṃ sarva padma jvāla mudrā hūṃ", "bo"),
    "zh_cunde": dp.transliterate_iast_for_lang("cunde vairocana mahāmudrā padma", "zh-modern"),
    "zh_ki": dp.iast_to_zh_approx("kīrti"),
    "zh_ke": dp.iast_to_zh_approx("kevala"),
}
print(json.dumps(res, ensure_ascii=False))
`;
      const res = await runPythonExpr(py);
      assert.equal(res.code, 0, `python failed:\n${res.stderr}`);
      const d = res.json;

      // 5. Burmese: medials (ွ/ြ) & subjoined virama (္), no broken သ်ဝာ or ဝာ
      assert.ok(!d.my.includes('သ်ဝာ'), `F06 Burmese bug: broken asat cluster သ်ဝာ in ${d.my}`);
      assert.ok(!d.my.includes('ဝာ'), `F06 Burmese bug: invalid ဝာ (needs tall ါ or medial) in ${d.my}`);
      assert.ok(
        d.my.includes('သွ') && (d.my.includes('\u1039') || d.my.includes('\u103c')),
        `F06 Burmese bug: missing medials/subjoined virama in ${d.my}`,
      );

      // 6. Sinhala: ZWJ rakaransaya ්\u200dර and yansaya ්\u200dය
      assert.ok(
        d.si.includes('්\u200dර') && d.si.includes('්\u200dය'),
        `F06 Sinhala bug: missing ZWJ rakaransaya/yansaya in ${JSON.stringify(d.si)}`,
      );

      // 7. Lao: syllable-preserving virama (຺ U+0EBA) or hyphen/space (not bare collapsed ປທມ)
      assert.ok(!d.lo.includes('ປທມ'), `F06 Lao bug: collapsed bare consonant cluster ປທມ in ${d.lo}`);
      assert.ok(
        d.lo.includes('\u0eba') || d.lo.includes('-') || /ປ[ະັ]?[ທດ]/.test(d.lo),
        `F06 Lao bug: missing cluster boundary marker in ${d.lo}`,
      );

      // 8. Korean: ṛ -> 리, jñ -> 즈냐, trāṃ -> 트람 (ends with ㅁ, not 랑)
      assert.ok(d.ko.includes('리'), `F06 Korean bug: vocalic ṛ missing 리 in ${d.ko}`);
      assert.ok(d.ko.includes('즈냐') || d.ko.includes('냐'), `F06 Korean bug: jñā missing palatal 냐 in ${d.ko}`);
      assert.ok(
        d.ko.includes('트람') && !d.ko.includes('트랑'),
        `F06 Korean bug: trāṃ must end with ㅁ (트람), got ${d.ko}`,
      );

      // 9. Japanese: clean y-glides (no ジイェ), sokuon ッ geminates, hrīḥ not ハリーハ
      assert.ok(!d.ja.includes('ジイェ'), `F06 Japanese bug: awkward ジイェ in ${d.ja}`);
      assert.ok(d.ja.includes('ッ'), `F06 Japanese bug: missing sokuon ッ for geminates in ${d.ja}`);
      assert.ok(!d.ja.includes('ハリーハ'), `F06 Japanese bug: hrīḥ rendered as ハリーハ in ${d.ja}`);

      // 10. Tibetan: sarva stacked སརྦ or སརྭ (not split ས་རྭ)
      assert.ok(
        (d.bo.includes('སརྦ') || d.bo.includes('སརྭ')) && !d.bo.includes('ས་རྭ'),
        `F06 Tibetan bug: sarva must use canonical stacked སརྦ/སརྭ, got ${d.bo}`,
      );

      // 11. Modern Chinese: cunde -> 准德/春德 (not 准爹/出恩德/出恩爹), distinct ki vs ke
      assert.ok(
        !d.zh_cunde.includes('出恩德') && !d.zh_cunde.includes('出恩爹') && !d.zh_cunde.includes('准爹'),
        `F06 Chinese bug: cunde split or uses 爹 in ${d.zh_cunde}`,
      );
      assert.ok(
        d.zh_cunde.includes('准德') || d.zh_cunde.includes('春德'),
        `F06 Chinese bug: cunde must merge nasal coda naturally as 准德/春德: ${d.zh_cunde}`,
      );
      assert.notEqual(
        d.zh_ki.slice(0, 1),
        d.zh_ke.slice(0, 1),
        `F06 Chinese bug: 'ki' (${d.zh_ki}) and 'ke' (${d.zh_ke}) collided on same syllable`,
      );
    },
  },

  // --------------------------------------------------------------------------
  // AREA A3: Hardened Heirloom Academic QA Engine CLI (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T1-A3-01',
    tier: 1,
    area: 'A3',
    features: ['F15'],
    title: 'Full 28-language clean sutra corpus passes hardened QA at avgQaScore >= 98.0 + --write-scores + --report-json',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a3-01');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t19 = buildCbetaFixtureDoc('T19n1002');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t19]);

      const docsByLang = {};
      for (const lang of STATIC_28_LANGS) {
        docsByLang[lang] = [makeValidTranslationDoc(t19, lang)];
      }
      writeTranslationsTree(transDir, { version: '1.1.0', docsByLang });

      const qa = await runQaCli(transDir, cbetaDir, [
        '--min-score',
        '95.0',
        '--write-scores',
        '--report-json',
        reportPath,
      ]);
      assert.equal(qa.code, 0, `28-lang clean corpus failed QA:\n${qa.stdout}\n${qa.stderr}`);
      assert.ok(fs.existsSync(reportPath), '--report-json file not written');

      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      assert.equal(report.overallStatus, 'PASS');
      assert.equal(report.totalFiles, 28);
      assert.equal(report.passedFiles, 28);
      assert.equal(report.failedFiles, 0);
      assert.deepEqual(report.manifestErrors, []);
      assert.ok(
        report.averageQaScore >= 98.0,
        `Expected avgQaScore >= 98.0 across 28 clean langs, got ${report.averageQaScore}`,
      );

      // Verify --write-scores persisted numeric qaScore into every .json.gz
      for (const lang of STATIC_28_LANGS) {
        const persisted = readGzipJson(path.join(transDir, lang, 'T', 'T19n1002.json.gz'));
        assert.equal(typeof persisted.qaScore, 'number', `Missing persisted qaScore in ${lang}`);
        assert.ok(persisted.qaScore >= 95.0, `Persisted qaScore too low in ${lang}: ${persisted.qaScore}`);
      }
    },
  },

  {
    id: 'T1-A3-02',
    tier: 1,
    area: 'A3',
    features: ['F15'],
    title: 'Legitimate Buddhist terminology zero-false-positive audit (भगवान्, Бурхан, deva-gods, tội chướng, 佛母陀罗尼, 三昧耶)',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a3-02');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t19 = buildCbetaFixtureDoc('T19n1002');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t19]);

      const hiDoc = makeValidTranslationDoc(t19, 'hi');
      hiDoc.paragraphs[4][1] =
        'भगवान् वैरोचन तथागत ने इस महाअभिषेक-रश्मि-धारणी का उपदेश दिया है और इसके प्रभाव से सभी कर्म-आवरण तथा दुःख शीघ्र ही शांत हो जाते हैं और प्राणी सुखावती शुद्ध क्षेत्र में जन्म लेते हैं।';

      const neDoc = makeValidTranslationDoc(t19, 'ne');
      neDoc.paragraphs[4][1] =
        'भगवान् वैरोचन तथागतले यस महाअभिषेक-रश्मि-धारणीको उपदेश दिनुभएको छ र यसैको प्रभावले सबै कर्म-आवरण तथा दुःख चाँडै शान्त हुन्छन् अनि प्राणीहरू सुखावती शुद्ध क्षेत्रमा जन्म लिन्छन्।';

      const mnDoc = makeValidTranslationDoc(t19, 'mn');
      mnDoc.paragraphs[4][1] =
        'Бурхан багш Вайрочана татхагата энэхүү ариун тарнийг номлосон бөгөөд энэ адистидын хүчээр бүх муу үйлийн түйтгэр арилж, амьтад Сухаватийн ариун оронд төрөл авдаг билээ.';

      const enDoc = makeValidTranslationDoc(t19, 'en');
      enDoc.paragraphs[4][1] =
        'The celestial deva-gods, guardian gods, and the goddess Śrī Mahādevī protect practitioners who recite the Mantra of Light, removing all karmic obstructions so beings attain rebirth in Sukhāvatī.';

      const viDoc = makeValidTranslationDoc(t19, 'vi');
      viDoc.paragraphs[4][1] =
        'Nhờ oai lực chân ngôn đại quán đảnh quang minh của Đức Như Lai Tỳ-lô-giá-na, tất cả mọi tội chướng và nghiệp chướng sâu dày đều được tiêu trừ hoàn toàn, chúng sinh được vãng sinh về cõi Cực Lạc thanh tịnh.';

      const zhDoc = makeValidTranslationDoc(t19, 'zh-modern');
      zhDoc.paragraphs[3][1] =
        '毗卢遮那如来为了传授佛母陀罗尼印与三昧耶神通法品，将此法门列为最胜第一（出自《不空罥索经》第二十八卷），过去一切重罪都能彻底消除，凡是听闻此真言的人都能灭除业障（唐语称为小柏汁，依法加持土沙散在亡者骸骨上）。';

      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: {
          hi: [hiDoc],
          ne: [neDoc],
          mn: [mnDoc],
          en: [enDoc],
          vi: [viDoc],
          'zh-modern': [zhDoc],
        },
      });

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0', '--report-json', reportPath]);
      assert.equal(qa.code, 0, `Legitimate Buddhist terms falsely failed QA:\n${qa.stdout}\n${qa.stderr}`);
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      for (const r of report.results) {
        const allIssues = [...(r.hardErrors || []), ...(r.warnings || [])].join('; ');
        assert.ok(
          !/ABRAHAMIC|DOCTRIN|SAMADHI|MOTHER_DHARANI/i.test(allIssues),
          `False positive on legitimate Buddhist term in ${r.lang}: ${allIssues}`,
        );
      }
    },
  },

  {
    id: 'T1-A3-03',
    tier: 1,
    area: 'A3',
    features: ['F15'],
    title: "Valid dharaniPhonetics audit on both kind==='d' and unmarked_phonetic_dharani kind==='t'",
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a3-03');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t09 = buildCbetaFixtureDoc('T09n0262');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t09]);

      const langs = ['en', 'bo', 'ja', 'hi', 'zh-modern'];
      const docsByLang = {};
      for (const lang of langs) {
        const doc = makeValidTranslationDoc(t09, lang, { includeDharaniPhonetics: true });
        assert.ok(doc.dharaniPhonetics['4'], `Expected fixture phonetics at unmarked p[4] (${lang})`);
        assert.ok(doc.dharaniPhonetics['6'], `Expected fixture phonetics at kind==='d' p[6] (${lang})`);
        docsByLang[lang] = [doc];
      }
      writeTranslationsTree(transDir, { version: '1.1.0', docsByLang });

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '98.0', '--report-json', reportPath]);
      assert.equal(qa.code, 0, `Valid dharaniPhonetics failed QA:\n${qa.stdout}\n${qa.stderr}`);
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      assert.equal(report.passedFiles, langs.length);
      for (const r of report.results) {
        const allIssues = [...(r.hardErrors || []), ...(r.warnings || [])].join('; ');
        assert.ok(!/PHONETIC/i.test(allIssues), `Unexpected phonetic warning/error in ${r.lang}: ${allIssues}`);
      }
    },
  },

  {
    id: 'T1-A3-04',
    tier: 1,
    area: 'A3',
    features: ['F15'],
    title: 'Valid short (24-char) & long (48-char) gāthā line breaks and multi-inline-note count parity pass QA',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a3-04');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t13 = buildCbetaFixtureDoc('T13n0412');
      const t19 = buildCbetaFixtureDoc('T19n1002');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t13, t19]);

      const docsByLang = {};
      for (const lang of ['en', 'zh-modern', 'fr', 'ja']) {
        docsByLang[lang] = [makeValidTranslationDoc(t13, lang), makeValidTranslationDoc(t19, lang)];
      }
      writeTranslationsTree(transDir, { version: '1.1.0', docsByLang });

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '98.0', '--report-json', reportPath]);
      assert.equal(qa.code, 0, `Valid gāthā + inline-note docs failed QA:\n${qa.stdout}\n${qa.stderr}`);
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      assert.equal(report.passedFiles, 8);
      for (const r of report.results) {
        const allIssues = [...(r.hardErrors || []), ...(r.warnings || [])].join('; ');
        assert.ok(!/GATHA/i.test(allIssues), `False gāthā issue in ${r.lang}/${r.id}: ${allIssues}`);
        assert.ok(!/INLINE_NOTE/i.test(allIssues), `False inline-note issue in ${r.lang}/${r.id}: ${allIssues}`);
      }
    },
  },

  {
    id: 'T1-A3-05',
    tier: 1,
    area: 'A3',
    features: ['F15'],
    title: 'Strict manifest bijection PASS and --no-manifest opt-out PASS',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a3-05');
      const canonDir = path.join(tmp, 'canon');
      const transStrict = path.join(tmp, 'trans_strict');
      const transNoMan = path.join(tmp, 'trans_noman');
      const rep1 = path.join(tmp, 'rep1.json');
      const rep2 = path.join(tmp, 'rep2.json');

      const t08 = buildCbetaFixtureDoc('T08n0251');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t08]);

      const docsByLang = {
        'zh-modern': [makeValidTranslationDoc(t08, 'zh-modern')],
        en: [makeValidTranslationDoc(t08, 'en')],
      };
      writeTranslationsTree(transStrict, { version: '1.1.0', docsByLang });
      writeTranslationsTree(transNoMan, { version: '1.1.0', docsByLang });
      fs.unlinkSync(path.join(transNoMan, 'manifest.json.gz'));

      // (a) Strict bijection mode
      const qa1 = await runQaCli(transStrict, cbetaDir, ['--report-json', rep1]);
      assert.equal(qa1.code, 0, `Strict manifest QA failed:\n${qa1.stdout}\n${qa1.stderr}`);
      const r1 = JSON.parse(fs.readFileSync(rep1, 'utf8'));
      assert.equal(r1.strictManifest, true);
      assert.deepEqual(r1.manifestErrors, []);
      assert.equal(r1.passedFiles, 2);

      // (b) --no-manifest opt-out mode
      const qa2 = await runQaCli(transNoMan, cbetaDir, ['--no-manifest', '--report-json', rep2]);
      assert.equal(qa2.code, 0, `--no-manifest QA failed:\n${qa2.stdout}\n${qa2.stderr}`);
      const r2 = JSON.parse(fs.readFileSync(rep2, 'utf8'));
      assert.equal(r2.strictManifest, false);
      assert.equal(r2.passedFiles, 2);
    },
  },

  {
    id: 'T1-A3-06',
    tier: 1,
    area: 'A3',
    features: ['F11', 'F15'],
    title: 'zh-modern clean vernacular with Simplified Chinese “...” quotes passes hardened QA cleanly',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a3-06');
      const canonDir = path.join(tmp, 'canon');
      const transDir = path.join(tmp, 'trans');
      const reportPath = path.join(tmp, 'report.json');

      const t08 = buildCbetaFixtureDoc('T08n0251');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t08]);

      const zhDoc = makeValidTranslationDoc(t08, 'zh-modern');
      zhDoc.paragraphs[2][1] =
        '观自在菩萨深入修行般若波罗蜜多智慧时，如实照见五蕴本来都是空性，因此度脱了一切苦难与厄运。佛陀告诉舍利子说：“色法并不异于空性，空性也不异于色法，色法本身就是空性，空性本身也就是色法，受、想、行、识这四蕴也是同样的道理。”';
      zhDoc.paragraphs[3][1] =
        '过去、现在、未来三世一切诸佛，都因为依止般若波罗蜜多而证得无上正等正觉。因此可以知道，般若波罗蜜多是“大神咒、大明咒、无上咒、无等等咒”，能够真实不虚地消除一切痛苦。所以宣说般若波罗蜜多咒，紧接着诵出真言：';

      writeTranslationsTree(transDir, { version: '1.1.0', docsByLang: { 'zh-modern': [zhDoc] } });

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '98.0', '--report-json', reportPath]);
      assert.equal(qa.code, 0, `Clean zh-modern with “...” quotes failed QA:\n${qa.stdout}\n${qa.stderr}`);
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      assert.equal(report.passedFiles, 1);
      assert.ok(report.results[0].qaScore >= 98.0);
      assert.deepEqual(report.results[0].hardErrors, []);
    },
  },

  // --------------------------------------------------------------------------
  // AREA A4: Batch Translation CLI via Mock OpenAI HTTP Server (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T1-A4-01',
    tier: 1,
    area: 'A4',
    features: ['F01', 'F02', 'F03', 'F08', 'F11'],
    title: 'Full 3-pass zh-modern->en->world26 + Step 0 + phonetics + snapshot-tar + F08 sampling params + QA pass',
    timeoutMs: 90000,
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a4-01');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');
      const cardsDir = path.join(tmp, 'cards');
      const snapPath = path.join(tmp, 'snap.tar.gz');

      const { cbetaDir } = writeCbetaFixtureDir(canonDir, ['T08n0251', 'T19n1002']);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      const llm = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      const worldLangs = ['ja', 'ko', 'bo', 'ar', 'mn', 'fr', 'de', 'hi', 'ne', 'th'];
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
        worldLangs.join(','),
        '--sutra-ids',
        'T08n0251,T19n1002',
        '--context-card-dir',
        cardsDir,
        '--repo-dir',
        REPO_ROOT,
        '--enable-dharani-phonetics',
        '--snapshot-tar',
        snapPath,
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '4',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      // Step 0 context cards written
      assert.ok(fs.existsSync(path.join(cardsDir, 'T08n0251.json')), 'Missing Step 0 card T08n0251.json');
      assert.ok(fs.existsSync(path.join(cardsDir, 'T19n1002.json')), 'Missing Step 0 card T19n1002.json');

      // Direct-root manifest.json.gz
      const manifest = readGzipJson(path.join(transDir, 'manifest.json.gz'));
      assert.equal(manifest.version, '1.1.0');
      const expectedLangs = ['zh-modern', 'en', ...worldLangs];
      assert.equal(manifest.languages.length, expectedLangs.length);
      for (const l of expectedLangs) {
        assert.equal(manifest.counts[l], 2, `Expected 2 sutras for ${l}`);
        const d1 = readGzipJson(path.join(transDir, l, 'T', 'T19n1002.json.gz'));
        assert.ok(d1.dharaniPhonetics && d1.dharaniPhonetics['2'], `Missing dharaniPhonetics in ${l}/T19n1002`);
      }

      // Direct-root snapshot tar
      assert.ok(fs.existsSync(snapPath), 'Missing --snapshot-tar archive');
      const tarInfo = await inspectTarGz(snapPath);
      assert.equal(tarInfo.memberNames[0], 'manifest.json.gz');
      assert.ok(
        tarInfo.memberNames.every((m) => !m.startsWith('translations/')),
        'Snapshot tar must be direct-root (no translations/ prefix)',
      );

      // F08 Sampling parameters captured in OpenAI HTTP requests
      const transReqs = llm.requests.filter((r) => r.stage === 'world26' || r.stage === 'zh-modern-batch');
      assert.ok(transReqs.length > 0, 'Expected recorded translation requests');
      assert.ok(
        transReqs.some((r) => r.min_p === 0.05 && r.top_k === 40 && r.repeat_last_n === 128),
        `F08 Contract: expected sampling params {min_p: 0.05, top_k: 40, repeat_last_n: 128} in OpenAI payload; sample=${JSON.stringify({
          min_p: transReqs[0].min_p,
          top_k: transReqs[0].top_k,
          repeat_last_n: transReqs[0].repeat_last_n,
        })}`,
      );

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `Generated 12-lang output failed QA:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T1-A4-02',
    tier: 1,
    area: 'A4',
    features: ['F01', 'F08'],
    title: 'F01 Gemma-4 thinking-channel stripping & F08 retry self-healing on foreign-script/Abrahamic faults',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a4-02');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const { cbetaDir } = writeCbetaFixtureDir(canonDir, ['T08n0251']);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      const llm = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      // Fault 1 (en prose): Attempt 0 returns Abrahamic 'sinners'; Attempt 1 wraps clean translation in Gemma-4 thinking channel + markdown
      let enBodyCalls = 0;
      let boBodyCalls = 0;
      llm.setHandler((req, defaultRespond) => {
        const clean = defaultRespond();
        if (req.stage === 'zh-modern-batch') {
          return `<thought>思考过程：保持白话流畅</thought>\n${clean}`;
        }
        if (req.detectedLang === 'en' && req.promptText.includes('觀自在菩薩')) {
          enBodyCalls += 1;
          if (enBodyCalls === 1) {
            return 'All repentant sinners pray to Almighty God for salvation and forgiveness of original sin.';
          }
          return `<|channel>thought\nLet me remove Abrahamic bias and translate accurately.<channel|>*${clean.replace('Bodhisattva', '_Bodhisattva_')}*`;
        }
        if (req.detectedLang === 'bo' && req.promptText.includes('觀自在菩薩')) {
          boBodyCalls += 1;
          if (boBodyCalls === 1) {
            return `${clean}\u0b3e\u0b3e`; // Inject Oriya foreign script char!
          }
          return `thought\nFix Tibetan script purity\n<channel|>${clean}`;
        }
        return clean;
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
        'bo',
        '--sutra-ids',
        'T08n0251',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '2',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);
      assert.ok(enBodyCalls >= 2, `Expected English retry after Abrahamic fault (calls=${enBodyCalls})`);
      assert.ok(boBodyCalls >= 2, `Expected Tibetan retry after Oriya fault (calls=${boBodyCalls})`);

      const enDoc = readGzipJson(path.join(transDir, 'en', 'T', 'T08n0251.json.gz'));
      const boDoc = readGzipJson(path.join(transDir, 'bo', 'T', 'T08n0251.json.gz'));
      const enJoined = enDoc.paragraphs.map((p) => p[1]).join('\n');
      const boJoined = boDoc.paragraphs.map((p) => p[1]).join('\n');

      for (const forbidden of ['<|channel>', '<channel|>', '<thought>', 'sinners', '*', '_Bodhisattva_']) {
        assert.ok(!enJoined.includes(forbidden), `F01/F08 leak in en output: '${forbidden}'`);
      }
      for (const forbidden of ['<channel|>', 'thought\n', '\u0b3e']) {
        assert.ok(!boJoined.includes(forbidden), `F01/F08 leak in bo output: '${forbidden}'`);
      }

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `Self-healed docs failed QA:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T1-A4-03',
    tier: 1,
    area: 'A4',
    features: ['F07', 'F10'],
    title: 'F07 Glossary v3.0 (>=180 terms, 28-lang native, longest-match) & F10 Step 0 precedence + chunk relevance filtering',
    async run(ctx) {
      // Part A: Inspect public BUDDHIST_GLOSSARY & 28-lang coverage via Python
      const py = `
import json
import run_batch_scripture_translation as rbt

glossary = getattr(rbt, "BUDDHIST_GLOSSARY", ())
static_langs = list(rbt.STATIC_DB_LANG_CODES)
per_lang_counts = {l: 0 for l in static_langs}
zh_paren_contradictions = []
ordered_terms = []

if isinstance(glossary, dict):
    iterable = [(k, v.get("zh-modern", ""), v.get("en", ""), v) for k, v in glossary.items()]
else:
    iterable = []
    for item in glossary:
        if isinstance(item, (tuple, list)) and len(item) >= 4:
            iterable.append((item[0], item[1], item[2], item[3]))
        elif isinstance(item, (tuple, list)) and len(item) == 3:
            iterable.append((item[0], item[1], item[2], {}))

for src_term, zh_val, en_val, world_map in iterable:
    ordered_terms.append(src_term)
    if zh_val:
        per_lang_counts["zh-modern"] += 1
        if "（" in zh_val or "(" in zh_val:
            zh_paren_contradictions.append((src_term, zh_val))
    if en_val:
        per_lang_counts["en"] += 1
    if isinstance(world_map, dict):
        for l in static_langs:
            if l not in ("zh-modern", "en") and world_map.get(l):
                per_lang_counts[l] += 1

term_set = set(ordered_terms)
ananda_full_idx = ordered_terms.index("阿難陀") if "阿難陀" in ordered_terms else -1
ananda_short_idx = ordered_terms.index("阿難") if "阿難" in ordered_terms else -1

print(json.dumps({
    "totalTerms": len(ordered_terms),
    "hasKeyWave1Terms": all(t in term_set for t in ("金剛", "成就", "供養", "功德", "蓮華", "受持", "解脫", "三昧耶", "母陀羅尼", "阿難陀")),
    "anandaOrderOk": ananda_full_idx >= 0 and (ananda_short_idx < 0 or ananda_full_idx < ananda_short_idx),
    "perLangCounts": per_lang_counts,
    "zhParenContradictions": zh_paren_contradictions,
}, ensure_ascii=False))
`;
      const gRes = await runPythonExpr(py);
      assert.equal(gRes.code, 0, `Glossary audit failed:\n${gRes.stderr}`);
      const g = gRes.json;
      assert.ok(g.totalTerms >= 180, `F07 Contract: BUDDHIST_GLOSSARY must have >=180 terms, found ${g.totalTerms}`);
      assert.ok(g.hasKeyWave1Terms, 'F07 Contract: Missing ultra-high-frequency Wave 1 terms in BUDDHIST_GLOSSARY');
      assert.ok(g.anandaOrderOk, 'F07 Contract: 阿難陀 must appear before 阿難 for longest-match disambiguation');
      for (const lang of STATIC_28_LANGS) {
        assert.ok(
          g.perLangCounts[lang] >= 25,
          `F07 Contract: Language '${lang}' has only ${g.perLangCounts[lang]} native glossary entries (expected >=25 across all 28 langs)`,
        );
      }
      assert.equal(
        g.zhParenContradictions.length,
        0,
        `F07 Contract: Found zh-modern parenthetical glossary contradictions: ${JSON.stringify(g.zhParenContradictions)}`,
      );

      // Part B: Opaque-box CLI prompt inspection for F07 disambiguation + F10 precedence & relevance filtering
      const tmp = ctx.makeTempDir('t1-a4-03');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');
      const cardsDir = path.join(tmp, 'cards');
      fs.mkdirSync(cardsDir, { recursive: true });

      const customDoc = {
        id: 'T19n1002',
        collection: 'T',
        vol: 'T19',
        title: '不空羂索毘盧遮那佛大灌頂光真言',
        byline: '唐三藏沙門不空譯',
        dharani: 0,
        paragraphs: [
          ['h', '不空羂索毘盧遮那佛大灌頂光真言'],
          [
            't',
            '毘盧遮那如來告阿難陀言：此母陀羅尼與三昧耶神通法門，依法建立四重曼荼羅壇場，以金剛供養功德迴向一切有情。',
          ],
        ],
      };
      writeCbetaFixtureDir(canonDir, [customDoc]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      // Pre-seed conflicting Step 0 card (maps 三昧耶 -> samadhi AND includes irrelevant term 須彌山)
      fs.writeFileSync(
        path.join(cardsDir, 'T19n1002.json'),
        JSON.stringify({
          summaryZh: '测试全经摘要。',
          summaryEn: 'Test summary.',
          tone: '庄严',
          speakers: [{ lzh: '阿難陀', zh: '阿难陀', en: 'Ānanda', role: '听法尊者' }],
          glossary: [
            { lzh: '三昧耶', zh: '三昧', en: 'samadhi' },
            { lzh: '須彌山', zh: '须弥山', en: 'Mount Sumeru' },
          ],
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
        'my,vi,fr',
        '--sutra-ids',
        'T19n1002',
        '--context-card-dir',
        cardsDir,
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '2',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      const enBodyReq = llm.requests.find((r) => r.detectedLang === 'en' && r.promptText.includes('三昧耶'));
      assert.ok(enBodyReq, 'Missing English prompt for T19n1002 body');
      assert.ok(
        /samaya/i.test(enBodyReq.promptText),
        'F10/F07 Contract: Curated BUDDHIST_GLOSSARY (三昧耶 -> samaya) must override conflicting Step 0 card',
      );
      assert.ok(
        !/三昧耶\s*(?:=|->|→|Means in English:)\s*samadhi\b/i.test(enBodyReq.promptText),
        'F10 Contract: Conflicting Step 0 mapping 三昧耶->samadhi leaked into prompt',
      );
      assert.ok(
        !/p[āa]r[āa]jika/i.test(enBodyReq.promptText),
        'F07 Contract: 四重曼荼羅 must NOT falsely trigger 四重 -> pārājika gloss',
      );
      assert.ok(
        !enBodyReq.promptText.includes('Mount Sumeru') && !enBodyReq.promptText.includes('須彌山'),
        'F10 Contract: Irrelevant Step 0 term 須彌山 (absent from chunk) must be filtered out of chunk prompt',
      );

      const myBodyReq = llm.requests.find((r) => r.detectedLang === 'my' && r.promptText.includes('金剛'));
      assert.ok(myBodyReq, 'Missing Burmese prompt for T19n1002 body');
      assert.ok(
        /[\u1000-\u109f]/.test(myBodyReq.promptText),
        'F07 Contract: Burmese Pass 3 prompt must inject native Burmese glossary terms',
      );
    },
  },

  {
    id: 'T1-A4-04',
    tier: 1,
    area: 'A4',
    features: ['F03'],
    title: 'F03 parallel deduplicated LLM dhāraṇī fallback cache across 2 sutras sharing identical unmatched dhāraṇī',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a4-04');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');
      const cardsDir = path.join(tmp, 'cards');

      // Synthetic unmatched Chinese dhāraṇī NOT present in any repo Sanskrit database
      const sharedUnmatched = '唵鉢囉底嚩日囉羯囉摩薩怛嚩悉地吽發吒莎嚩訶';
      const s1 = {
        id: 'T21n1398',
        collection: 'T',
        vol: 'T21',
        title: '密教秘密總持測試經甲',
        byline: '唐三藏沙門不空譯',
        dharani: 1,
        paragraphs: [
          ['h', '密教秘密總持測試經甲'],
          ['t', '爾時世尊為諸大眾宣說微妙陀羅尼，令一切有情速離煩惱，成就清淨菩提。'],
          ['d', sharedUnmatched],
        ],
      };
      const s2 = {
        id: 'T21n1399',
        collection: 'T',
        vol: 'T21',
        title: '密教秘密總持測試經乙',
        byline: '唐三藏沙門不空譯',
        dharani: 1,
        paragraphs: [
          ['h', '密教秘密總持測試經乙'],
          ['t', '若有善男子、善女人於清淨道場受持讀誦此真言，一切宿世業障悉皆消滅。'],
          ['d', sharedUnmatched],
        ],
      };
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [s1, s2]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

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
        'T21n1398,T21n1399',
        '--context-card-dir',
        cardsDir,
        '--repo-dir',
        REPO_ROOT,
        '--enable-dharani-phonetics',
        '--allow-llm-dharani-fallback',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '4',
      ]);
      assert.equal(batch.code, 0, `batch failed:\n${batch.stdout}\n${batch.stderr}`);

      const reconCalls = llm.requests.filter(
        (r) => r.stage === 'dharani_reconstruct' && r.promptText.includes(sharedUnmatched),
      );
      assert.equal(
        reconCalls.length,
        1,
        `F03 Contract: cross-sutra sha256 dedup cache must invoke LLM reconstruction ONCE across 2 sutras & 3 passes, got ${reconCalls.length}`,
      );

      for (const sid of ['T21n1398', 'T21n1399']) {
        for (const lang of ['zh-modern', 'en', 'ja']) {
          const doc = readGzipJson(path.join(transDir, lang, 'T', `${sid}.json.gz`));
          const ph = doc.dharaniPhonetics?.['2'];
          assert.ok(ph, `Missing cached provisional dharaniPhonetics['2'] in ${lang}/${sid}`);
          assert.equal(ph.source, 'llm_reconstructed_provisional');
          assert.ok(ph.sanskritIast.length > 0 && ph.localScript.length > 0);
        }
      }

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `QA failed:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T1-A4-05',
    tier: 1,
    area: 'A4',
    features: ['F12'],
    title: 'F12 --strip-safe-markdown-first zero-LLM pre-cleaner & hard-fail-first queue ordering',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a4-05');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const t08 = buildCbetaFixtureDoc('T08n0251');
      const t12 = buildCbetaFixtureDoc('T12n0366');
      const t13 = buildCbetaFixtureDoc('T13n0412');
      const { cbetaDir } = writeCbetaFixtureDir(canonDir, [t08, t12, t13]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      // Seed existing en/T/ files:
      // File A (T08n0251): ONLY stray *markdown* italics (0 non-markdown defects!)
      const fileA = makeValidTranslationDoc(t08, 'en', { qaScore: 95.0 });
      fileA.paragraphs[2][1] = `When **Bodhisattva** *Avalokiteśvara* practiced the profound perfection of transcendent wisdom, he clearly beheld that all five aggregates are empty and overcame every suffering.`;

      // File B (T12n0366): Soft-warning only (e.g. qaScore 92.0, short prose warning)
      const fileB = makeValidTranslationDoc(t12, 'en', { qaScore: 92.0 });
      fileB.paragraphs[2][1] = 'Thus have I heard: the Buddha dwelt in Śrāvastī and taught the assembly about Sukhāvatī.';

      // File C (T13n0412): Hard-fail (repetition loop + Abrahamic term, qaScore 40.0)
      const fileC = makeValidTranslationDoc(t13, 'en', { qaScore: 40.0 });
      fileC.paragraphs[2][1] = `${'All sinners bow to Almighty God. '.repeat(12)}`;

      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: {
          'zh-modern': [
            makeValidTranslationDoc(t08, 'zh-modern', { qaScore: 100.0 }),
            makeValidTranslationDoc(t12, 'zh-modern', { qaScore: 100.0 }),
            makeValidTranslationDoc(t13, 'zh-modern', { qaScore: 100.0 }),
          ],
          en: [fileA, fileB, fileC],
        },
      });

      const llm = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      // Pass order in --sutra-ids puts File A, File B (soft) BEFORE File C (hard) to prove hard-fail-first re-sorting!
      const batch = await runPythonScript('colab/run_batch_scripture_translation.py', [
        '--input',
        path.join(prepDir, 'translations-input-v1.jsonl.gz'),
        '--out-dir',
        transDir,
        '--version',
        '1.1.0',
        '--stages',
        'en',
        '--sutra-ids',
        'T08n0251,T12n0366,T13n0412',
        '--retranslate-defects',
        '--min-existing-qa-score',
        '99.0',
        '--strip-safe-markdown-first',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '1',
      ]);
      assert.equal(batch.code, 0, `F12 --strip-safe-markdown-first batch failed:\n${batch.stdout}\n${batch.stderr}`);

      // File A must have markdown stripped with ZERO LLM calls for T08n0251
      const cleanedA = readGzipJson(path.join(transDir, 'en', 'T', 'T08n0251.json.gz'));
      assert.ok(!cleanedA.paragraphs[2][1].includes('*'), 'Markdown stars not stripped from File A');
      const callsForA = llm.requests.filter((r) => r.promptText.includes('觀自在菩薩行深般若'));
      assert.equal(
        callsForA.length,
        0,
        `F12 Contract: clean-except-markdown File A (T08n0251) must require 0 LLM calls, got ${callsForA.length}`,
      );

      // Hard-failing File C (T13n0412) must be translated BEFORE soft-warning File B (T12n0366)
      const firstCIdx = llm.requests.findIndex((r) => r.promptText.includes('忉利天') || r.promptText.includes('地藏'));
      const firstBIdx = llm.requests.findIndex((r) => r.promptText.includes('舍衛國') || r.promptText.includes('阿彌陀'));
      assert.ok(firstCIdx >= 0, 'Expected LLM requests for hard-failing File C (T13n0412)');
      assert.ok(firstBIdx >= 0, 'Expected LLM requests for soft-warning File B (T12n0366)');
      assert.ok(
        firstCIdx < firstBIdx,
        `F12 Contract: hard-failing File C (call #${firstCIdx}) must be queued BEFORE soft-warning File B (call #${firstBIdx})`,
      );

      const qa = await runQaCli(transDir, cbetaDir, ['--min-score', '95.0']);
      assert.equal(qa.code, 0, `Repaired files failed QA:\n${qa.stdout}\n${qa.stderr}`);
    },
  },

  {
    id: 'T1-A4-06',
    tier: 1,
    area: 'A4',
    features: ['F09', 'F14'],
    title: 'F09 MITRA Dharmamitra prompt alignment, _italic_ >180c stripping, multi-target routing & F14 higher-tier GPU select_model_plan',
    async run(ctx) {
      // Part A: Inspect F14 higher-tier GPU select_model_plan via Python
      const py = `
import json
import run_batch_scripture_translation as rbt

plans = {}
for vram in (15.0, 24.0, 40.0, 80.0, 95.6):
    p = rbt.select_model_plan(vram)
    def summarize(obj):
        if isinstance(obj, dict):
            return {k: summarize(v) for k, v in obj.items()}
        if hasattr(obj, "__dict__"):
            return {k: summarize(v) for k, v in obj.__dict__.items() if not k.startswith("_")}
        if isinstance(obj, (list, tuple)):
            return [summarize(x) for x in obj]
        return obj
    plans[str(vram)] = summarize(p)

print(json.dumps({"plans": plans}, ensure_ascii=False))
`;
      const planRes = await runPythonExpr(py);
      assert.equal(planRes.code, 0, `select_model_plan check failed:\n${planRes.stderr}`);
      const { plans } = planRes.json;

      for (const vram of ['24.0', '40.0', '80.0', '95.6']) {
        const serialized = JSON.stringify(plans[vram]);
        assert.ok(
          !serialized.includes('Hy-MT3-30B-A3B-Q4_K_M') && !serialized.includes('HY-MT3-30B-A3B-Q4_K_M'),
          `F14 Contract: ${vram} GiB GPU plan must avoid Hy-MT3-Q4_K_M; got ${serialized}`,
        );
      }

      // Part B: Opaque-box Pass 2 MITRA Dharmamitra prompt alignment, >180-char _italic_ stripping & live --mitra-extra-langs ja,bo multi-target routing
      const tmp = ctx.makeTempDir('t1-a4-06');
      const canonDir = path.join(tmp, 'canon');
      const prepDir = path.join(tmp, 'prep');
      const transDir = path.join(tmp, 'trans');

      const t08 = buildCbetaFixtureDoc('T08n0251');
      writeCbetaFixtureDir(canonDir, [t08]);
      const prep = await runPrepareCorpus(canonDir, prepDir);
      assert.equal(prep.code, 0, `prepare failed:\n${prep.stderr}`);

      const llm = await startHeirloomMockLlmServer();
      ctx.registerCleanup(() => llm.close());

      llm.setHandler((req, defaultRespond) => {
        if (req.detectedLang === 'en' && req.promptText.includes('觀自在菩薩')) {
          return (
            'When the noble _Bodhisattva Avalokiteśvara_ practiced the profound _prajñāpāramitā_ wisdom of transcendent insight, ' +
            'he illuminated and clearly beheld that all _five aggregates_ are intrinsically empty of inherent existence, ' +
            'thereby crossing completely beyond every form of suffering and affliction in cyclic existence.'
          );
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
        'en',
        '--mitra-extra-langs',
        'ja,bo',
        '--sutra-ids',
        'T08n0251',
        '--api-base',
        llm.apiBase,
        '--skip-server-launch',
        '--workers',
        '2',
      ]);
      assert.equal(batch.code, 0, `Pass 2 MITRA multi-target batch failed:\n${batch.stdout}\n${batch.stderr}`);

      const mitraEnReq = llm.requests.find((r) => r.detectedLang === 'en' && r.promptText.includes('觀自在菩薩'));
      assert.ok(mitraEnReq, 'Expected Pass 2 MITRA English request');
      assert.ok(
        mitraEnReq.promptText.includes('Here is a section of reference translations.') &&
          mitraEnReq.promptText.includes('Means in English:'),
        `F09 Contract: Pass 2 MITRA prompt must align to Dharmamitra reference format; got:\n${mitraEnReq.promptText.slice(0, 400)}`,
      );

      // Verify live Buddhist-core multi-target routing produced ja & bo via Pass 2 Mitra prompts
      const mitraJaReq = llm.requests.find((r) => r.stage === 'mitra' && r.detectedLang === 'ja');
      const mitraBoReq = llm.requests.find((r) => r.stage === 'mitra' && r.detectedLang === 'bo');
      assert.ok(mitraJaReq, 'F09 Contract: --mitra-extra-langs ja did not route through Pass 2 Mitra');
      assert.ok(mitraBoReq, 'F09 Contract: --mitra-extra-langs bo did not route through Pass 2 Mitra');
      assert.ok(fs.existsSync(path.join(transDir, 'ja', 'T', 'T08n0251.json.gz')), 'Missing Mitra-routed ja shard');
      assert.ok(fs.existsSync(path.join(transDir, 'bo', 'T', 'T08n0251.json.gz')), 'Missing Mitra-routed bo shard');

      const enDoc = readGzipJson(path.join(transDir, 'en', 'T', 'T08n0251.json.gz'));
      assert.ok(
        enDoc.paragraphs[2][1].length > 180,
        'Expected >180-char translated paragraph to test long-paragraph markdown stripping',
      );
      assert.ok(
        !enDoc.paragraphs[2][1].includes('_'),
        `F09 Contract: _italic_ markdown must be stripped even on >180-char paragraphs: ${enDoc.paragraphs[2][1]}`,
      );
    },
  },

  // --------------------------------------------------------------------------
  // AREA A5: Corpus Preparation & Safe Packaging CLIs (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T1-A5-01',
    tier: 1,
    area: 'A5',
    features: ['F13'],
    title: 'Post-ce767a3 prepare_translation_corpus.py against real repo + all 5 passthroughs + gāthā + lossless sub_para',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a5-01');
      const canonDir = path.join(tmp, 'canon');
      const outDir = path.join(tmp, 'out');

      // Confirm deleted pre-ce767a3 files are genuinely absent on disk
      assert.ok(!fs.existsSync(path.join(REPO_ROOT, 'public/corpus/shard-curated.json')));
      assert.ok(!fs.existsSync(path.join(REPO_ROOT, 'src/data/kosa-generated/citationCheck.ts')));

      // Build representative catalog covering curated TS, first-screen, Mikkyō, non-Mikkyō dharani>0, gāthā forms, sub_para
      const t08 = buildCbetaFixtureDoc('T08n0251');
      const t21 = buildCbetaFixtureDoc('T21n1252a');
      const t19 = buildCbetaFixtureDoc('T19n1002');
      const t09 = buildCbetaFixtureDoc('T09n0262');
      const t20 = buildCbetaFixtureDoc('T20n1153');
      // Add space-delimited & cue-assisted unspaced gāthā forms to T13n0412
      const t13 = buildCbetaFixtureDoc('T13n0412');
      t13.paragraphs.push(['t', '世尊大悲海 普度諸眾生 威神不可說 悉令證菩提']); // p[7]: space-delimited 5-char gāthā
      t13.paragraphs.push(['t', '爾時世尊復說偈言：']); // p[8]: cue
      t13.paragraphs.push(['t', '佛光普照耀，眾生悉離苦，常懷大悲心，永證菩提果。']); // p[9]: cue-assisted unspaced gāthā
      const nonMikk = {
        id: 'X02n0199',
        collection: 'X',
        vol: 'X02',
        title: '續藏陀羅尼測試經',
        byline: '唐譯',
        dharani: 1,
        paragraphs: [
          ['h', '續藏陀羅尼測試經'],
          ['t', '爾時世尊宣說清淨總持法門。'],
          ['d', '唵阿謨伽尾嚧左曩吽'],
        ],
      };

      writeCbetaFixtureDir(canonDir, [t08, t21, t19, t09, t20, t13, nonMikk]);
      const prep = await runPrepareCorpus(canonDir, outDir, REPO_ROOT);
      assert.equal(prep.code, 0, `prepare_translation_corpus.py failed:\n${prep.stdout}\n${prep.stderr}`);

      const manifestPath = path.join(outDir, 'translations-input-manifest.json');
      const jsonlPath = path.join(outDir, 'translations-input-v1.jsonl.gz');
      assert.ok(fs.existsSync(manifestPath), 'Missing translations-input-manifest.json');
      assert.ok(fs.existsSync(jsonlPath), 'Missing translations-input-v1.jsonl.gz');

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const recs = readGzipJsonl(jsonlPath);
      const byId = Object.fromEntries(recs.map((r) => [r.id, r]));

      // F13: curated priority tier P1a populated from real src/data/corpus/*.ts (T21n1252a must be P1a!)
      assert.ok(
        byId.T21n1252a && /^P1/.test(byId.T21n1252a.tier),
        `F13 Contract: curated T21n1252a must land in P1 tier from real TS corpus; got ${byId.T21n1252a?.tier}`,
      );
      assert.ok(byId.X02n0199, 'Non-Mikkyō dharani>0 sutra X02n0199 must be included');

      // All 5 passthrough classifications verified across T20n1153 + T09n0262
      const pt20 = getPassthroughMap(byId.T20n1153);
      const pt09 = getPassthroughMap(byId.T09n0262);
      assert.equal(pt20['0'], 'catalog_ref');
      assert.equal(pt20['2'], 'raw_latin_dharani');
      assert.equal(pt20['6'], 'dharani_block');
      assert.equal(pt20['7'], 'punctuation_only');
      assert.equal(pt09['4'], 'unmarked_phonetic_dharani');

      // Gāthā detection: newline-delimited (p[4]), space-delimited (p[7]), and cue-assisted unspaced (p[9])
      assert.ok(byId.T13n0412.gathaIndices.includes(4), 'Newline 4-line gāthā must be in gathaIndices');
      assert.ok(
        byId.T13n0412.gathaIndices.includes(7),
        `Space-delimited gāthā p[7] must be in gathaIndices; got ${JSON.stringify(byId.T13n0412.gathaIndices)}`,
      );
      assert.ok(
        byId.T13n0412.gathaIndices.includes(9),
        `Cue-assisted unspaced gāthā p[9] must be in gathaIndices; got ${JSON.stringify(byId.T13n0412.gathaIndices)}`,
      );
      assert.ok(!byId.T13n0412.gathaIndices.includes(2), 'Ordinary prose p[2] must not be in gathaIndices');

      // Lossless >750-char sub_para splitting on T20n1153 p[3]
      const subChunks = (byId.T20n1153.chunkPlan || []).filter((c) => c.mode === 'sub_para' && c.paraIndex === 3);
      const origP3 = t20.paragraphs[3][1];
      assert.ok(origP3.length > 750, `Expected >750-char p[3], got ${origP3.length}`);
      const minExpectedChunks = Math.ceil(origP3.length / 750);
      assert.ok(
        subChunks.length >= minExpectedChunks,
        `Expected >=${minExpectedChunks} sub_para chunks for ${origP3.length}-char p[3], got ${subChunks.length}`,
      );
      let rebuilt = '';
      for (let i = 0; i < subChunks.length; i += 1) {
        const c = subChunks[i];
        assert.equal(c.subIndex, i);
        assert.equal(c.subTotal, subChunks.length);
        assert.ok(c.sourceChars <= 750, `sub_para chunk ${i} exceeded 750 chars: ${c.sourceChars}`);
        rebuilt += origP3.slice(c.startChar, c.endChar);
      }
      assert.equal(rebuilt, origP3, 'sub_para startChar/endChar slices must losslessly reconstruct original paragraph');
      assert.match(byId.T20n1153.sourceSha256, /^[0-9a-f]{64}$/);
      assert.deepEqual(manifest.targetLanguages, [...STATIC_28_LANGS]);
    },
  },

  {
    id: 'T1-A5-02',
    tier: 1,
    area: 'A5',
    features: ['F13'],
    title: 'prepare_translation_corpus.py deterministic priority ordering (Curated > Mikkyō > Non-Mikkyō) & never writes manifest.json.gz',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a5-02');
      const canonDir = path.join(tmp, 'canon');
      const out1 = path.join(tmp, 'out1');
      const out2 = path.join(tmp, 'out2');

      const curated = buildCbetaFixtureDoc('T08n0251');
      const mikkyo = {
        id: 'T18n0899',
        collection: 'T',
        vol: 'T18',
        title: '密教一般儀軌經',
        byline: '唐譯',
        dharani: 1,
        paragraphs: [
          ['h', '密教一般儀軌經'],
          ['t', '爾時金剛薩埵宣說供養儀軌。'],
          ['d', '唵嚩日囉薩怛嚩吽'],
        ],
      };
      const nonMikkDharani = {
        id: 'X03n0211',
        collection: 'X',
        vol: 'X03',
        title: '續藏含咒測試經',
        byline: '唐譯',
        dharani: 1,
        paragraphs: [
          ['h', '續藏含咒測試經'],
          ['t', '此經含陀羅尼一段。'],
          ['d', '唵阿密哩帝吽'],
        ],
      };
      const proseOnly = {
        id: 'T01n0099',
        collection: 'T',
        vol: 'T01',
        title: '純散文測試經',
        byline: '宋譯',
        dharani: 0,
        paragraphs: [
          ['h', '純散文測試經'],
          ['t', '如是我聞：一時佛在舍衛國祇樹給孤獨園，為諸比丘宣說四聖諦法門。'],
        ],
      };

      writeCbetaFixtureDir(canonDir, [proseOnly, nonMikkDharani, mikkyo, curated]);

      const r1 = await runPrepareCorpus(canonDir, out1);
      const r2 = await runPrepareCorpus(canonDir, out2);
      assert.equal(r1.code, 0, `run 1 failed:\n${r1.stderr}`);
      assert.equal(r2.code, 0, `run 2 failed:\n${r2.stderr}`);

      // NEVER writes manifest.json.gz (Vite middleware collision guard)
      assert.ok(!fs.existsSync(path.join(out1, 'manifest.json.gz')), 'Must NEVER write manifest.json.gz');
      assert.ok(!fs.existsSync(path.join(out2, 'manifest.json.gz')), 'Must NEVER write manifest.json.gz');

      const recs1 = readGzipJsonl(path.join(out1, 'translations-input-v1.jsonl.gz'));
      const recs2 = readGzipJsonl(path.join(out2, 'translations-input-v1.jsonl.gz'));
      assert.deepEqual(recs1, recs2, 'JSONL records must be 100% deterministic across runs');

      const order = recs1.map((r) => r.id);
      assert.equal(new Set(order).size, order.length, 'Duplicate canonId emitted');
      assert.ok(order.indexOf('T08n0251') < order.indexOf('T18n0899'), `Curated must outrank general Mikkyō: ${order}`);
      assert.ok(order.indexOf('T18n0899') < order.indexOf('X03n0211'), `Mikkyō must outrank non-Mikkyō dharani: ${order}`);
      if (order.includes('T01n0099')) {
        assert.ok(order.indexOf('X03n0211') < order.indexOf('T01n0099'), `dharani>0 must outrank prose-only: ${order}`);
      }
    },
  },

  {
    id: 'T1-A5-03',
    tier: 1,
    area: 'A5',
    features: ['F18'],
    title: 'package_translations_release.py default packaging + --rebuild-manifest + default non-colliding translations-cdn-v1 tag',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a5-03');
      const transDir = path.join(tmp, 'trans');
      const outDir = path.join(tmp, 'bundles');
      const descPath = path.join(tmp, 'translations-release.json');

      const t20 = buildCbetaFixtureDoc('T20n1153');
      writeTranslationsTree(transDir, {
        version: '1.0.0',
        docsByLang: {
          'zh-modern': [makeValidTranslationDoc(t20, 'zh-modern')],
          en: [makeValidTranslationDoc(t20, 'en')],
        },
      });
      fs.unlinkSync(path.join(transDir, 'manifest.json.gz')); // force --rebuild-manifest

      // Deliberately omit --release-tag to verify Contract 3 default = translations-cdn-v1
      const pkg = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        transDir,
        '--out-dir',
        outDir,
        '--version',
        '1.1.0',
        '--rebuild-manifest',
        '--descriptor-out',
        descPath,
      ]);
      assert.equal(pkg.code, 0, `packager failed:\n${pkg.stdout}\n${pkg.stderr}`);

      const tarPath = path.join(outDir, 'translations-v1.1.0-core.tar.gz');
      assert.ok(fs.existsSync(tarPath), 'Missing translations-v1.1.0-core.tar.gz');
      assert.ok(fs.existsSync(descPath), 'Missing descriptor JSON');

      const desc = JSON.parse(fs.readFileSync(descPath, 'utf8'));
      assert.equal(desc.version, '1.1.0');
      assert.equal(desc.bundles.length, 1);
      const b0 = desc.bundles[0];
      assert.equal(b0.name, 'translations-v1.1.0-core.tar.gz');
      assert.equal(
        b0.url,
        'https://github.com/fabushiios/sarva-dharani-kosa/releases/download/translations-cdn-v1/translations-v1.1.0-core.tar.gz',
      );
      assert.equal(b0.sha256, sha256File(tarPath));
      assert.equal(b0.sizeBytes, fs.statSync(tarPath).size);

      // Rebuilt manifest matches 1.1.0
      const rebuiltManifest = readGzipJson(path.join(transDir, 'manifest.json.gz'));
      assert.equal(rebuiltManifest.version, '1.1.0');
      assert.deepEqual(rebuiltManifest.languages.sort(), ['en', 'zh-modern']);
    },
  },

  {
    id: 'T1-A5-04',
    tier: 1,
    area: 'A5',
    features: ['F18'],
    title: 'Deterministic direct-root .tar.gz invariants (mtime=0, uid=0, gid=0, mode=0644, gzip mtime=0, byte-identical SHA-256)',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a5-04');
      const transDir = path.join(tmp, 'trans');
      const out1 = path.join(tmp, 'out1');
      const out2 = path.join(tmp, 'out2');

      const t19 = buildCbetaFixtureDoc('T19n1002');
      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: {
          'zh-modern': [makeValidTranslationDoc(t19, 'zh-modern')],
          en: [makeValidTranslationDoc(t19, 'en')],
          ar: [makeValidTranslationDoc(t19, 'ar')],
        },
      });

      const r1 = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        transDir,
        '--out-dir',
        out1,
        '--version',
        '1.1.0',
      ]);
      assert.equal(r1.code, 0, `run 1 failed:\n${r1.stderr}`);

      // Mutate file mtimes between runs to prove true mtime=0 determinism
      const future = new Date(Date.now() + 86400 * 1000);
      fs.utimesSync(path.join(transDir, 'en', 'T', 'T19n1002.json.gz'), future, future);
      fs.utimesSync(path.join(transDir, 'manifest.json.gz'), future, future);

      const r2 = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        transDir,
        '--out-dir',
        out2,
        '--version',
        '1.1.0',
      ]);
      assert.equal(r2.code, 0, `run 2 failed:\n${r2.stderr}`);

      const info1 = await inspectTarGz(path.join(out1, 'translations-v1.1.0-core.tar.gz'));
      const info2 = await inspectTarGz(path.join(out2, 'translations-v1.1.0-core.tar.gz'));

      assert.equal(info1.sha256, info2.sha256, 'Two packaged archives must be byte-identical (SHA-256)');
      assert.equal(info1.gzipMtimeBytesHex, '00000000', 'Gzip header mtime bytes [4..7] must be 00000000');
      assert.equal(info1.memberNames[0], 'manifest.json.gz', 'manifest.json.gz must be strictly member 0');
      const rest = info1.memberNames.slice(1);
      assert.deepEqual(rest, [...rest].sort(), 'Remaining shard members must be lexicographically sorted');

      for (const m of info1.members) {
        assert.ok(!m.name.startsWith('translations/'), `Forbidden wrapper prefix in member: ${m.name}`);
        assert.equal(m.mtime, 0, `Member ${m.name} mtime != 0`);
        assert.equal(m.uid, 0, `Member ${m.name} uid != 0`);
        assert.equal(m.gid, 0, `Member ${m.name} gid != 0`);
        assert.equal(m.mode, 0o644, `Member ${m.name} mode != 0644 (${m.modeOctal})`);
        assert.equal(m.uname, '', `Member ${m.name} uname != ""`);
        assert.equal(m.gname, '', `Member ${m.name} gname != ""`);
      }
    },
  },

  {
    id: 'T1-A5-05',
    tier: 1,
    area: 'A5',
    features: ['F18'],
    title: 'Multi-part --max-bundle-bytes partitioning & explicit raw-branch --base-url allowed without --upload-gh-release',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a5-05');
      const transDir = path.join(tmp, 'trans');
      const outMulti = path.join(tmp, 'multi');
      const outRaw = path.join(tmp, 'raw');
      const descMulti = path.join(tmp, 'desc-multi.json');
      const descRaw = path.join(tmp, 'desc-raw.json');

      const t20 = buildCbetaFixtureDoc('T20n1153');
      const t19 = buildCbetaFixtureDoc('T19n1002');
      const { writtenFiles } = writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: {
          'zh-modern': [makeValidTranslationDoc(t20, 'zh-modern'), makeValidTranslationDoc(t19, 'zh-modern')],
          en: [makeValidTranslationDoc(t20, 'en'), makeValidTranslationDoc(t19, 'en')],
          fr: [makeValidTranslationDoc(t20, 'fr'), makeValidTranslationDoc(t19, 'fr')],
          bo: [makeValidTranslationDoc(t20, 'bo'), makeValidTranslationDoc(t19, 'bo')],
        },
      });

      // Part A: Multi-part split with small --max-bundle-bytes
      const multiRes = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        transDir,
        '--out-dir',
        outMulti,
        '--version',
        '1.1.0',
        '--max-bundle-bytes',
        '4096',
        '--release-tag',
        'translations-cdn-v1',
        '--descriptor-out',
        descMulti,
      ]);
      assert.equal(multiRes.code, 0, `multi-part failed:\n${multiRes.stderr}`);
      const dMulti = JSON.parse(fs.readFileSync(descMulti, 'utf8'));
      assert.ok(dMulti.bundles.length >= 2, `Expected >=2 multi-part bundles, got ${dMulti.bundles.length}`);

      const seenMembers = [];
      for (let i = 0; i < dMulti.bundles.length; i += 1) {
        const b = dMulti.bundles[i];
        assert.match(b.name, /^translations-v1\.1\.0-part\d+\.tar\.gz$/);
        assert.ok(b.url.includes('/releases/download/translations-cdn-v1/'));
        const info = await inspectTarGz(path.join(outMulti, b.name));
        assert.equal(b.sha256, info.sha256);
        assert.equal(b.sizeBytes, info.sizeBytes);
        if (i === 0) {
          assert.equal(info.memberNames[0], 'manifest.json.gz');
        }
        seenMembers.push(...info.memberNames);
      }
      assert.equal(new Set(seenMembers).size, seenMembers.length, 'Duplicate member across multi-part bundles');
      const expectedSet = new Set(['manifest.json.gz', ...writtenFiles]);
      assert.deepEqual(new Set(seenMembers), expectedSet, 'Union of multi-part bundles must match exact source set');

      // Part B: Explicit raw-branch --base-url allowed without --upload-gh-release
      const rawBase = 'https://raw.githubusercontent.com/fabushiios/sarva-dharani-kosa/cdn-translations-v1';
      const rawRes = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        transDir,
        '--out-dir',
        outRaw,
        '--version',
        '1.1.0',
        '--base-url',
        rawBase,
        '--descriptor-out',
        descRaw,
      ]);
      assert.equal(rawRes.code, 0, `raw-branch --base-url mode failed:\n${rawRes.stderr}`);
      const dRaw = JSON.parse(fs.readFileSync(descRaw, 'utf8'));
      assert.equal(dRaw.bundles[0].url, `${rawBase}/translations-v1.1.0-core.tar.gz`);
    },
  },

  {
    id: 'T1-A5-06',
    tier: 1,
    area: 'A5',
    features: ['F18'],
    title: 'Non-colliding --upload-gh-release (spy gh/git) & end-to-end deploy-hf-and-cf.sh --sync-translations-only w/ idempotent skip',
    async run(ctx) {
      const tmp = ctx.makeTempDir('t1-a5-06');
      const transDir = path.join(tmp, 'trans');
      const bundlesDir = path.join(tmp, 'bundles');
      const descPath = path.join(tmp, 'release.json');
      const localDescPath = path.join(tmp, 'release-local.json');
      const isolatedTmp = path.join(tmp, 'deploy_tmpdir');
      fs.mkdirSync(isolatedTmp, { recursive: true });

      const t08 = buildCbetaFixtureDoc('T08n0251');
      writeTranslationsTree(transDir, {
        version: '1.1.0',
        docsByLang: {
          'zh-modern': [makeValidTranslationDoc(t08, 'zh-modern')],
          en: [makeValidTranslationDoc(t08, 'en')],
        },
      });

      // Part A: Non-colliding --upload-gh-release with offline spy git & gh
      const spy = createFakeGhGitBin(tmp, {
        remoteBranches: ['main', 'cdn-translations-v1', 'production'],
        existingReleases: [],
      });
      const upRes = await runPythonScript(
        'scripts/package_translations_release.py',
        [
          '--translations-dir',
          transDir,
          '--out-dir',
          bundlesDir,
          '--version',
          '1.1.0',
          '--release-tag',
          'translations-cdn-v1',
          '--upload-gh-release',
          '--descriptor-out',
          descPath,
        ],
        { env: spy.envWithPath() },
      );
      assert.equal(upRes.code, 0, `Non-colliding --upload-gh-release failed:\n${upRes.stdout}\n${upRes.stderr}`);
      const spyLog = spy.readLog();
      assert.ok(
        spyLog.some((e) => e.tool === 'gh' && e.argv[0] === 'release' && e.argv[1] === 'create' && e.argv.includes('translations-cdn-v1')),
        `Expected spy 'gh release create translations-cdn-v1'; log=${JSON.stringify(spyLog)}`,
      );

      // Part B: End-to-end deploy-hf-and-cf.sh --sync-translations-only over mock CDN + stub huggingface_hub
      const cdn = await startMockCdnServer({ rootDir: bundlesDir, stripPrefixes: [] });
      ctx.registerCleanup(() => cdn.close());

      const localPkg = await runPythonScript('scripts/package_translations_release.py', [
        '--translations-dir',
        transDir,
        '--out-dir',
        bundlesDir,
        '--version',
        '1.1.0',
        '--allow-local-url',
        '--base-url',
        cdn.baseUrl,
        '--descriptor-out',
        localDescPath,
      ]);
      assert.equal(localPkg.code, 0, `local pkg failed:\n${localPkg.stderr}`);

      const hfStub = createStubHfHubPackage(tmp);
      const deployEnv = hfStub.envWithPythonPath({
        ...process.env,
        TRANSLATIONS_RELEASE_FILE: localDescPath,
        HF_TOKEN: 'hf_e2e_dummy_token',
        HF_MODEL_ID: 'bhrum108/sarva-dharani-kosa-tts',
        TMPDIR: isolatedTmp,
      });

      // Run 1: uploads v1.1.0 to HF Model Hub
      const dep1 = await runBash('scripts/deploy-hf-and-cf.sh', ['--sync-translations-only'], { env: deployEnv });
      assert.equal(dep1.code, 0, `deploy run 1 failed:\n${dep1.stdout}\n${dep1.stderr}`);
      const log1 = hfStub.readLog();
      const uploads1 = log1.filter((e) => e.method === 'upload_folder');
      assert.equal(uploads1.length, 1, `Expected 1 upload_folder call on initial sync, got ${uploads1.length}`);
      assert.equal(uploads1[0].repo_type, 'model');
      assert.equal(uploads1[0].path_in_repo, 'translations');
      assert.ok(uploads1[0].uploadedFiles.includes('manifest.json.gz'));
      assert.ok(uploads1[0].uploadedFiles.includes('en/T/T08n0251.json.gz'));
      assert.equal(readGzipJson(path.join(hfStub.uploadedSnapshotDir, 'manifest.json.gz')).version, '1.1.0');

      // Run 2: remote manifest is now v1.1.0 -> idempotent skip (0 extra upload_folder calls!)
      const dep2 = await runBash('scripts/deploy-hf-and-cf.sh', ['--sync-translations-only'], { env: deployEnv });
      assert.equal(dep2.code, 0, `deploy run 2 failed:\n${dep2.stdout}\n${dep2.stderr}`);
      const uploads2 = hfStub.readLog().filter((e) => e.method === 'upload_folder');
      assert.equal(uploads2.length, 1, `Expected idempotent skip on 2nd sync (total uploads=1), got ${uploads2.length}`);

      // Verify zero leaked temp subdirectories in isolatedTmp
      const leftovers = fs.readdirSync(isolatedTmp);
      assert.deepEqual(leftovers, [], `Leaked temp files in TMPDIR: ${JSON.stringify(leftovers)}`);
    },
  },

  // --------------------------------------------------------------------------
  // AREA A6: Frontend Service, CacheStorage, Edge TTL & Heirloom Reader UI (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T1-A6-01',
    tier: 1,
    area: 'A6',
    features: ['F16'],
    title: 'TRANSLATIONS_CACHE_BUCKET & 3-mirror TRANSLATION_BASES fallback over HTML SPA trap & 404 with ?v=1.1.0',
    async run() {
      const svc = await importSrcModule('src/services/translations/scriptureTranslationService.ts');
      assert.equal(svc.TRANSLATIONS_CACHE_BUCKET, 'sarva-scripture-translations-v1');
      assert.deepEqual([...svc.TRANSLATION_BASES], [
        '/hf-cdn/translations',
        '/translations',
        'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations',
      ]);

      const t20 = buildCbetaFixtureDoc('T20n1153');
      const enDoc = makeValidTranslationDoc(t20, 'en');
      const manifest = makeSimpleManifest('1.1.0', 'T20n1153', ['en']);
      const fetchedUrls = [];

      await withBrowserGlobals(
        {
          fetchImpl: async (url) => {
            const u = String(url);
            fetchedUrls.push(u);
            if (u.startsWith('/hf-cdn/translations/')) {
              return new Response('<!doctype html><html><body>SPA</body></html>', {
                status: 200,
                headers: { 'Content-Type': 'text/html' },
              });
            }
            if (u.startsWith('/translations/')) {
              return new Response('Not Found', { status: 404 });
            }
            if (u.includes('manifest.json.gz')) return makeGzipJsonResponse(manifest);
            if (u.includes('en/T/T20n1153.json.gz')) return makeGzipJsonResponse(enDoc);
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          const m = await svc.loadTranslationManifest();
          assert.ok(m, 'Manifest load via mirror 2 failed');
          assert.equal(m.version, '1.1.0');

          const res = await svc.loadScriptureTranslation('T20n1153', 'en');
          assert.equal(res.status, 'ready', `Expected ready, got ${JSON.stringify(res)}`);
          assert.equal(res.data.id, 'T20n1153');
        },
      );

      assert.ok(
        fetchedUrls.some((u) => u.includes('huggingface.co') && u.includes('en/T/T20n1153.json.gz?v=1.1.0')),
        `Expected mirror 2 fetch with ?v=1.1.0; fetched=${JSON.stringify(fetchedUrls)}`,
      );
      assert.ok(
        fetchedUrls.every((u) => !u.includes('/api/translate') && !u.includes('/qa-api/')),
        `Unexpected dynamic API fetch: ${JSON.stringify(fetchedUrls)}`,
      );
    },
  },

  {
    id: 'T1-A6-02',
    tier: 1,
    area: 'A6',
    features: ['F16'],
    title: 'Network-first loadTranslationManifest() upgrades stale cached v1.0.0 to v1.1.0',
    async run() {
      const svc = await importSrcModule('src/services/translations/scriptureTranslationService.ts');
      const v10 = makeSimpleManifest('1.0.0', 'T20n1153', ['en']);
      const v11 = makeSimpleManifest('1.1.0', 'T20n1153', ['en', 'ja']);

      const cacheHarness = createMockCacheStorage();
      cacheHarness.seedJsonGz('sarva-scripture-translations-v1', '/_translations_cache_v1/manifest.json.gz', v10);

      let networkCalls = 0;
      await withBrowserGlobals(
        {
          caches: cacheHarness.caches,
          fetchImpl: async (url) => {
            if (String(url).includes('manifest.json.gz')) {
              networkCalls += 1;
              return makeGzipJsonResponse(v11);
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          const m = await svc.loadTranslationManifest();
          assert.ok(m, 'loadTranslationManifest returned null');
          assert.equal(networkCalls, 1, 'Contract 4: loadTranslationManifest must fetch network-first');
          assert.equal(m.version, '1.1.0', 'Expected fresh network manifest v1.1.0 over cached v1.0.0');

          // Confirm CacheStorage itself was refreshed to v1.1.0
          const cache = await cacheHarness.caches.open('sarva-scripture-translations-v1');
          const cachedResp = await cache.match('/_translations_cache_v1/manifest.json.gz');
          assert.ok(cachedResp, 'Cached manifest missing after upgrade');
          const cachedJson = JSON.parse(zlib.gunzipSync(Buffer.from(await cachedResp.arrayBuffer())).toString('utf8'));
          assert.equal(cachedJson.version, '1.1.0', 'CacheStorage manifest was not updated to v1.1.0');
        },
      );
    },
  },

  {
    id: 'T1-A6-03',
    tier: 1,
    area: 'A6',
    features: ['F16'],
    title: 'Version-scoped /_translations_cache_v1/<ver>/<relPath>, ?v=<ver>, stale eviction & reload cache hit',
    async run() {
      const svc = await importSrcModule('src/services/translations/scriptureTranslationService.ts');
      const t20 = buildCbetaFixtureDoc('T20n1153');
      const oldDoc = makeValidTranslationDoc(t20, 'en', { title: 'OLD_V100_TITLE' });
      const newDoc = makeValidTranslationDoc(t20, 'en', { title: 'NEW_V110_TITLE' });
      const v11 = makeSimpleManifest('1.1.0', 'T20n1153', ['en']);

      const cacheHarness = createMockCacheStorage();
      cacheHarness.seedJsonGz('sarva-scripture-translations-v1', '/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz', oldDoc);
      cacheHarness.seedJsonGz('sarva-scripture-translations-v1', '/_translations_cache_v1/en/T/T20n1153.json.gz', oldDoc);

      const shardFetches = [];
      await withBrowserGlobals(
        {
          caches: cacheHarness.caches,
          fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes('manifest.json.gz')) return makeGzipJsonResponse(v11);
            if (u.includes('en/T/T20n1153.json.gz')) {
              shardFetches.push(u);
              return makeGzipJsonResponse(newDoc);
            }
            return new Response('Not Found', { status: 404 });
          },
        },
        async () => {
          svc.resetTranslationServiceState();
          await svc.loadTranslationManifest();
          const res1 = await svc.loadScriptureTranslation('T20n1153', 'en');
          assert.equal(res1.status, 'ready');
          assert.equal(res1.data.title, 'NEW_V110_TITLE', 'Served stale v1.0.0 instead of fetching v1.1.0');
          assert.equal(shardFetches.length, 1);
          assert.ok(shardFetches[0].includes('?v=1.1.0'), `Missing ?v=1.1.0 in ${shardFetches[0]}`);

          const keysAfterUpgrade = cacheHarness.getBucketKeys('sarva-scripture-translations-v1');
          assert.ok(
            keysAfterUpgrade.includes('/_translations_cache_v1/1.1.0/en/T/T20n1153.json.gz'),
            `Missing version-scoped cache key; keys=${JSON.stringify(keysAfterUpgrade)}`,
          );
          assert.ok(
            !keysAfterUpgrade.includes('/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz'),
            `Stale v1.0.0 key was not evicted; keys=${JSON.stringify(keysAfterUpgrade)}`,
          );
          assert.ok(
            !keysAfterUpgrade.includes('/_translations_cache_v1/en/T/T20n1153.json.gz'),
            `Legacy unversioned key was not evicted; keys=${JSON.stringify(keysAfterUpgrade)}`,
          );

          // Simulate page reload: reset in-memory state, reload manifest 1.1.0, load shard -> 0 shard fetches!
          shardFetches.length = 0;
          svc.resetTranslationServiceState();
          await svc.loadTranslationManifest();
          const res2 = await svc.loadScriptureTranslation('T20n1153', 'en');
          assert.equal(res2.status, 'ready');
          assert.equal(res2.data.title, 'NEW_V110_TITLE');
          assert.equal(shardFetches.length, 0, 'Expected 0 shard network fetches on warm v1.1.0 cache hit');
        },
      );
    },
  },

  {
    id: 'T1-A6-04',
    tier: 1,
    area: 'A6',
    features: ['F16'],
    title: 'Edge Worker functions/hf-cdn/[[path]].js short non-immutable TTL for manifest.json.gz vs 604800 immutable for shards',
    async run() {
      // Request 1: manifest.json.gz
      const rMan = await invokeHfCdnFunction('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz', {
        paramsPath: ['translations', 'manifest.json.gz'],
      });
      assert.equal(rMan.status, 200);
      assert.equal(rMan.upstreamCalls.length, 1);
      assert.equal(
        rMan.upstreamCalls[0].url,
        'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/manifest.json.gz',
      );
      assert.equal(rMan.upstreamCalls[0].init?.cf?.cacheTtl, 300, 'Expected cf.cacheTtl === 300 for manifest.json.gz');
      const manCc = rMan.headers['cache-control'] || '';
      assert.ok(manCc.includes('max-age=300'), `Expected max-age=300 on manifest, got '${manCc}'`);
      assert.ok(!/immutable/i.test(manCc), `manifest.json.gz MUST NOT be immutable, got '${manCc}'`);
      assert.equal(rMan.headers['access-control-allow-origin'], '*');

      // Request 2: versioned translation shard
      const rShard = await invokeHfCdnFunction(
        'https://sarvakosa.com/hf-cdn/translations/en/T/T20n1153.json.gz?v=1.1.0',
        { paramsPath: ['translations', 'en', 'T', 'T20n1153.json.gz'] },
      );
      assert.equal(rShard.status, 200);
      assert.equal(rShard.upstreamCalls.length, 1);
      assert.ok(rShard.upstreamCalls[0].url.endsWith('/translations/en/T/T20n1153.json.gz?v=1.1.0'));
      assert.equal(rShard.upstreamCalls[0].init?.cf?.cacheTtl, 604800);
      const shardCc = rShard.headers['cache-control'] || '';
      assert.ok(
        shardCc.includes('public') && shardCc.includes('max-age=604800') && shardCc.includes('immutable'),
        `Expected long immutable Cache-Control on shard, got '${shardCc}'`,
      );
    },
  },

  {
    id: 'T1-A6-05',
    tier: 1,
    area: 'A6',
    features: ['F17'],
    title: "Real Chromium white-space: pre-line, multi-line gāthā height (>=2.5x) & dharaniPhonetics on kind==='d' AND unmarked kind==='t' (pure+bilingual, both views)",
    timeoutMs: 60000,
    async run(ctx) {
      const browser = await ctx.getBrowserRuntime();
      const canonDoc = {
        id: 'T09n0262',
        collection: 'T',
        vol: 'T09',
        title: '妙法蓮華經陀羅尼品第二十六',
        byline: '姚秦龜茲國三藏法師鳩摩羅什譯',
        dharani: 1,
        paragraphs: [
          ['t', '爾時藥王菩薩即從座起，合掌向佛而白佛言：世尊，我今宣說陀羅尼。'], // p[0]: 1-line control prose (no phonetics)
          ['t', '隨求大明王，威德遍十方。\n受持清淨心，煩惱悉消亡。\n諸佛常加護，魔障不能傷。\n速登菩提岸，廣度諸含靈。'], // p[1]: 4-line gāthā
          ['t', '「安爾(一) 曼爾(二) 摩禰(三) 摩摩禰(四) 旨隸(五) 遮梨第(六)」'], // p[2]: unmarked kind==='t' dhāraṇī
          ['d', '唵阿謨伽尾嚧左曩摩賀母捺囉吽'], // p[3]: marked kind==='d' dhāraṇī
        ],
      };

      const transDoc = {
        id: 'T09n0262',
        lang: 'en',
        title: 'Lotus Sūtra Dhāraṇī Chapter',
        byline: 'Translated by Kumārajīva',
        model: 'Mitra-Translate-Qwen3.5-9.0B-Q8_0',
        standard: 'academic-v1',
        generatedAt: '2026-12-04T12:00:00Z',
        qaScore: 100,
        paragraphs: [
          ['t', 'Control single line.'],
          ['t', 'Line one of verse.\nLine two of verse.\nLine three of verse.\nLine four of verse.'],
          ['t', canonDoc.paragraphs[2][1]],
          ['d', canonDoc.paragraphs[3][1]],
        ],
        dharaniPhonetics: {
          '2': makeValidDharaniPhoneticEntry(2, 'en', {
            sanskritIast: 'anye manye mane mamane citte carite',
            localScript: 'anye manye mane mamane citte carite [an-ye man-ye ma-ne]',
          }),
          '3': makeValidDharaniPhoneticEntry(3, 'en'),
        },
      };
      const manifest = makeSimpleManifest('1.1.0', 'T09n0262', ['en']);

      for (const componentName of ['CanonTextView', 'InlineOriginalTextPanel']) {
        for (const bilingual of [false, true]) {
          const props =
            componentName === 'CanonTextView'
              ? {
                  item: makeCanonCatalogItem(canonDoc),
                  initialText: makeCanonTextFile(canonDoc),
                  initialLanguage: 'en',
                  initialBilingual: bilingual,
                  initialManifest: manifest,
                  initialTranslationResult: { status: 'ready', data: transDoc },
                }
              : {
                  entry: makeDharaniEntryForCanon(canonDoc),
                  initialLoadedSource: makeUniversalLoadedSource(canonDoc),
                  initialLanguage: 'en',
                  initialBilingual: bilingual,
                  initialManifest: manifest,
                  initialTranslationResult: { status: 'ready', data: transDoc },
                };

          const selector = bilingual
            ? '.scripture-bilingual-col.is-trans p'
            : componentName === 'CanonTextView'
              ? '.canon-text-body p'
              : '.inline-orig-p';

          const snap = await browser.renderComponentAndMeasure(componentName, props, {
            measureSelectors: [selector, '.scripture-bilingual-col.is-orig p'],
          });
          assert.deepEqual(snap.pageErrors, [], `Page errors in ${componentName} (bilingual=${bilingual})`);

          const items = snap.measurements[selector]?.items || [];
          const controlP = items.find((p) => p.text.includes('Control single line.'));
          const gathaP = items.find((p) => p.text.includes('Line one of verse.'));
          assert.ok(controlP, `Missing control <p> in ${componentName} (bilingual=${bilingual})`);
          assert.ok(gathaP, `Missing gāthā <p> in ${componentName} (bilingual=${bilingual})`);
          assert.equal(
            gathaP.whiteSpace,
            'pre-line',
            `Expected white-space: pre-line on ${componentName} (bilingual=${bilingual}), got '${gathaP.whiteSpace}'`,
          );
          assert.ok(
            gathaP.height >= controlP.height * 2.5,
            `4-line gāthā height (${gathaP.height}px) must be >= 2.5x 1-line control (${controlP.height}px) in ${componentName} (bilingual=${bilingual})`,
          );

          // dharaniPhonetics rendered for BOTH unmarked p[2] AND marked p[3], and NOT p[0]
          const cardIndices = snap.phoneticsCards.map((c) => c.paraIndex);
          assert.ok(
            cardIndices.includes('2'),
            `Missing unmarked kind==='t' phonetics card [2] in ${componentName} (bilingual=${bilingual}); got ${JSON.stringify(cardIndices)}`,
          );
          assert.ok(
            cardIndices.includes('3'),
            `Missing kind==='d' phonetics card [3] in ${componentName} (bilingual=${bilingual}); got ${JSON.stringify(cardIndices)}`,
          );
          assert.ok(
            !cardIndices.includes('0'),
            `Prose p[0] without phonetics must not render a card in ${componentName}`,
          );
        }
      }
    },
  },

  {
    id: 'T1-A6-06',
    tier: 1,
    area: 'A6',
    features: ['F17'],
    title: 'Real Chromium interactive search & clipboard copy of dharaniPhonetics, version badge, localized provisional label, zero --bg-soft, themes & RTL/Latin lang',
    timeoutMs: 60000,
    async run(ctx) {
      // Check zero unresolved var(--bg-soft) across all src/styles/*.css
      const stylesDir = path.join(REPO_ROOT, 'src', 'styles');
      for (const f of fs.readdirSync(stylesDir).filter((n) => n.endsWith('.css'))) {
        const hits = findCssVarUsages(path.join(stylesDir, f), '--bg-soft');
        assert.equal(hits.length, 0, `Undefined CSS token --bg-soft found in ${f}: ${JSON.stringify(hits)}`);
      }

      const browser = await ctx.getBrowserRuntime();
      const canonDoc = {
        id: 'T19n1002',
        collection: 'T',
        vol: 'T19',
        title: '不空羂索毘盧遮那佛大灌頂光真言',
        byline: '唐不空譯',
        dharani: 2,
        paragraphs: [
          ['t', '爾時世尊演說法要，普利有情。'],
          ['t', '「安爾(一) 曼爾(二) 摩禰(三) 摩摩禰(四) 旨隸(五) 遮梨第(六)」'], // unmarked kind==='t'
          ['d', 'oṃ maṇi padme hūṃ'], // Latin kind==='d' -> lang="sa-Latn"
          ['d', '唵阿謨伽尾嚧左曩摩賀母捺囉吽'], // Han kind==='d' -> lang="zh-Hant"
        ],
      };

      const enDoc = {
        id: 'T19n1002',
        lang: 'en',
        title: 'Mantra of Light Sūtra',
        byline: 'Translated by Amoghavajra',
        model: 'Mitra-Translate-Qwen3.5-9.0B-Q8_0',
        standard: 'academic-v1',
        generatedAt: '2026-12-04T12:00:00Z',
        qaScore: 99.5,
        paragraphs: [
          ['t', 'Ordinary English prose without phonetic token.'],
          ['t', canonDoc.paragraphs[1][1]],
          ['d', canonDoc.paragraphs[2][1]],
          ['d', canonDoc.paragraphs[3][1]],
        ],
        dharaniPhonetics: {
          '1': makeValidDharaniPhoneticEntry(1, 'en', {
            source: 'llm_reconstructed_provisional',
            sanskritIast: 'anye manye unique-unmarked-probe',
            localScript: 'anye manye unique-unmarked-probe [an-ye man-ye]',
          }),
          '3': makeValidDharaniPhoneticEntry(3, 'en', {
            source: 'llm_reconstructed_provisional',
            sanskritIast: 'oṃ amogha unique-marked-probe hūṃ',
            localScript: 'oṃ amogha unique-marked-probe hūṃ [om a-mo-gha]',
          }),
        },
      };
      const manifest = makeSimpleManifest('1.1.0', 'T19n1002', ['en', 'zh-modern', 'ar']);

      // 1. CanonTextView in Chromium: version badge, localized provisional label, themes light & dark, search on phonetics, Latin lang="sa-Latn"
      const canonSnap = await browser.renderComponentAndMeasure(
        'CanonTextView',
        {
          item: makeCanonCatalogItem(canonDoc),
          initialText: makeCanonTextFile(canonDoc),
          initialLanguage: 'en',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: enDoc },
        },
        {
          theme: 'light',
          measureSelectors: ['.scripture-dharani-phonetics', 'p.canon-dharani'],
          async afterMount({ evalJs, fill, setTheme }) {
            const lightBg = await evalJs(`() => {
              const el = document.querySelector('.scripture-dharani-phonetics');
              return el ? window.getComputedStyle(el).backgroundColor : null;
            }`);
            await setTheme('dark');
            const darkBg = await evalJs(`() => {
              const el = document.querySelector('.scripture-dharani-phonetics');
              return el ? window.getComputedStyle(el).backgroundColor : null;
            }`);
            await fill('.canon-text-search-input', 'unique-unmarked-probe');
            const filteredHtml = await evalJs(`() => document.getElementById('e2e-root')?.innerHTML || ''`);
            return { lightBg, darkBg, filteredHtml };
          },
        },
      );
      assert.deepEqual(canonSnap.pageErrors, [], 'Page errors in CanonTextView');
      assert.ok(canonSnap.provenanceText.includes('1.1.0'), `Missing dataset version badge 1.1.0: ${canonSnap.provenanceText}`);
      assert.ok(
        canonSnap.customResult.lightBg && canonSnap.customResult.lightBg !== 'rgba(0, 0, 0, 0)',
        `Invalid light theme phonetics bg: ${canonSnap.customResult.lightBg}`,
      );
      assert.ok(
        canonSnap.customResult.darkBg && canonSnap.customResult.darkBg !== 'rgba(0, 0, 0, 0)',
        `Invalid dark theme phonetics bg: ${canonSnap.customResult.darkBg}`,
      );
      // Search filtered to matching unmarked dhāraṇī & hid non-matching prose
      assert.ok(
        canonSnap.customResult.filteredHtml.includes('unique-unmarked-probe'),
        'CanonTextView search failed to match unmarked dharaniPhonetics',
      );
      assert.ok(
        !canonSnap.customResult.filteredHtml.includes('Ordinary English prose without phonetic token.'),
        'CanonTextView search did not filter out non-matching prose',
      );
      // Localized provisional label under en MUST NOT leak Chinese '拟构待校'
      const cardText = canonSnap.phoneticsCards.map((c) => c.text).join('\n');
      assert.ok(!cardText.includes('拟构待校'), `Hardcoded Chinese provisional label leaked into English UI: ${cardText}`);

      // 2. InlineOriginalTextPanel in Chromium: search + clipboard copy incl. dharaniPhonetics for BOTH unmarked kind==='t' & kind==='d'
      const inlineSnap = await browser.renderComponentAndMeasure(
        'InlineOriginalTextPanel',
        {
          entry: makeDharaniEntryForCanon(canonDoc),
          initialLoadedSource: makeUniversalLoadedSource(canonDoc),
          initialLanguage: 'en',
          initialBilingual: false,
          initialManifest: manifest,
          initialTranslationResult: { status: 'ready', data: enDoc },
        },
        {
          clickCopy: true,
          async afterMount({ evalJs, fill }) {
            await fill('.inline-original-search-input', 'unique-marked-probe');
            const searchHtml = await evalJs(`() => document.getElementById('e2e-root')?.innerHTML || ''`);
            return { searchHtml };
          },
        },
      );
      assert.deepEqual(inlineSnap.pageErrors, [], 'Page errors in InlineOriginalTextPanel');
      assert.ok(inlineSnap.provenanceText.includes('1.1.0'), 'InlineOriginalTextPanel missing 1.1.0 version badge');
      assert.ok(
        inlineSnap.customResult.searchHtml.includes('unique-marked-probe') &&
          !inlineSnap.customResult.searchHtml.includes('Ordinary English prose without phonetic token.'),
        'InlineOriginalTextPanel search did not match dharaniPhonetics accurately',
      );
      assert.ok(inlineSnap.clipboardLog.length >= 1, 'Expected clipboard copy payload after clicking 复制');
      const copied = inlineSnap.clipboardLog[0];
      assert.ok(copied.includes('Ordinary English prose'), 'Clipboard copy missing translated prose');
      assert.ok(copied.includes('unique-unmarked-probe'), 'Clipboard copy missing unmarked kind===t dharaniPhonetics');
      assert.ok(copied.includes('unique-marked-probe'), 'Clipboard copy missing kind===d dharaniPhonetics');

      // 3. Check zh-modern provisional label + Latin lang="sa-Latn" + Arabic dir="rtl" via fast SSR
      const zhDoc = makeValidTranslationDoc(canonDoc, 'zh-modern');
      zhDoc.dharaniPhonetics = {
        '3': makeValidDharaniPhoneticEntry(3, 'zh-modern', { source: 'llm_reconstructed_provisional' }),
      };
      const zhHtml = await renderCanonTextView({
        item: makeCanonCatalogItem(canonDoc),
        initialText: makeCanonTextFile(canonDoc),
        initialLanguage: 'zh-modern',
        initialBilingual: false,
        initialManifest: manifest,
        initialTranslationResult: { status: 'ready', data: zhDoc },
      });
      assert.ok(zhHtml.includes('lang="sa-Latn"'), 'Latin kind===d must emit lang="sa-Latn"');
      assert.ok(zhHtml.includes('lang="zh-Hant"'), 'Han kind===d must keep lang="zh-Hant"');
      assert.ok(/拟构|暂拟|待校/.test(zhHtml), 'zh-modern provisional label missing Chinese indicator');
    },
  },

  // --------------------------------------------------------------------------
  // AREA A7: Live/Published Release & Safety Invariants (6 tests)
  // --------------------------------------------------------------------------
  {
    id: 'T1-A7-01',
    tier: 1,
    area: 'A7',
    features: ['F18', 'F19'],
    title: 'data/translations-release.json Contract 3 schema, version >= 1.1.0 & translations-cdn-v1 Release URL',
    async run() {
      const releasePath = path.join(REPO_ROOT, 'data', 'translations-release.json');
      assert.ok(fs.existsSync(releasePath), 'Missing data/translations-release.json');
      const raw = fs.readFileSync(releasePath, 'utf8');
      assert.ok(!raw.includes('"__proto__"'), 'Dangerous key in translations-release.json');
      const data = JSON.parse(raw);

      assert.equal(typeof data.version, 'string');
      assert.ok(
        semverGte(data.version, '1.1.0'),
        `Contract 3 / F19: data/translations-release.json version must be >= 1.1.0 (currently '${data.version}')`,
      );
      assert.ok(Array.isArray(data.bundles) && data.bundles.length > 0, 'bundles must be a non-empty array');

      for (const b of data.bundles) {
        assert.equal(typeof b.name, 'string');
        assert.ok(b.name.endsWith('.tar.gz'), `Bundle name must end with .tar.gz: ${b.name}`);
        assert.match(b.sha256, /^[0-9a-f]{64}$/, `Invalid sha256: ${b.sha256}`);
        assert.ok(Number.isInteger(b.sizeBytes) && b.sizeBytes > 0, `Invalid sizeBytes: ${b.sizeBytes}`);
        assert.ok(
          typeof b.url === 'string' &&
            b.url.startsWith('https://github.com/fabushiios/sarva-dharani-kosa/releases/download/translations-cdn-v1/'),
          `Contract 3 / F18: bundle.url must use non-colliding GitHub Release tag translations-cdn-v1, got '${b.url}'`,
        );
      }
    },
  },

  {
    id: 'T1-A7-02',
    tier: 1,
    area: 'A7',
    features: ['F18', 'F19'],
    title: 'Zero v* / V* git tags locally and on origin (Cloudflare Production Deploy Red-Line Guard)',
    async run(ctx) {
      const localTags = await runGit(['tag', '-l']);
      assert.equal(localTags.code, 0, `git tag -l failed: ${localTags.stderr}`);
      const badLocal = localTags.stdout
        .split('\n')
        .map((s) => s.trim())
        .filter((t) => /^[vV]/.test(t));
      assert.deepEqual(badLocal, [], `Forbidden local v*/V* git tags detected: ${JSON.stringify(badLocal)}`);

      if (!ctx.offline) {
        const remoteTags = await runGit(['ls-remote', '--tags', 'origin'], { timeoutMs: 15000 });
        assert.equal(remoteTags.code, 0, `git ls-remote --tags origin failed: ${remoteTags.stderr}`);
        const badRemote = remoteTags.stdout
          .split('\n')
          .map((l) => l.trim().split(/\s+/)[1] || '')
          .filter((ref) => /^refs\/tags\/[vV]/.test(ref));
        assert.deepEqual(badRemote, [], `Forbidden remote v*/V* git tags detected on origin: ${JSON.stringify(badRemote)}`);
      }
    },
  },

  {
    id: 'T1-A7-03',
    tier: 1,
    area: 'A7',
    features: ['F18', 'F19'],
    title: 'Zero tag<->branch ref-name collisions on origin (refs/tags/cdn-translations-v1 strictly absent)',
    async run(ctx) {
      if (ctx.offline) {
        const refs = await runGit(['show-ref']);
        assert.equal(refs.code, 0, `git show-ref failed: ${refs.stderr}`);
        const heads = new Set();
        const tags = new Set();
        for (const line of refs.stdout.split('\n')) {
          const ref = line.trim().split(/\s+/)[1] || '';
          if (ref.startsWith('refs/heads/')) heads.add(ref.slice('refs/heads/'.length));
          if (ref.startsWith('refs/tags/')) tags.add(ref.slice('refs/tags/'.length));
        }
        assert.ok(!tags.has('cdn-translations-v1'), 'Forbidden local tag refs/tags/cdn-translations-v1 exists');
        const collisions = [...tags].filter((t) => heads.has(t));
        assert.deepEqual(collisions, [], `Local tag<->branch ref collisions: ${JSON.stringify(collisions)}`);
        return;
      }

      const [headsRes, tagsRes] = await Promise.all([
        runGit(['ls-remote', '--heads', 'origin'], { timeoutMs: 15000 }),
        runGit(['ls-remote', '--tags', 'origin'], { timeoutMs: 15000 }),
      ]);
      assert.equal(headsRes.code, 0, `ls-remote --heads failed: ${headsRes.stderr}`);
      assert.equal(tagsRes.code, 0, `ls-remote --tags failed: ${tagsRes.stderr}`);

      const heads = new Set(
        headsRes.stdout
          .split('\n')
          .map((l) => l.trim().split(/\s+/)[1] || '')
          .filter((r) => r.startsWith('refs/heads/'))
          .map((r) => r.slice('refs/heads/'.length)),
      );
      const tags = new Set(
        tagsRes.stdout
          .split('\n')
          .map((l) => l.trim().split(/\s+/)[1] || '')
          .filter((r) => r.startsWith('refs/tags/') && !r.endsWith('^{}'))
          .map((r) => r.slice('refs/tags/'.length)),
      );

      assert.ok(!tags.has('cdn-translations-v1'), 'Red Line violation: refs/tags/cdn-translations-v1 collides with branch');
      const collisions = [...tags].filter((t) => heads.has(t));
      assert.deepEqual(collisions, [], `Remote tag<->branch collisions on origin: ${JSON.stringify(collisions)}`);
    },
  },

  {
    id: 'T1-A7-04',
    tier: 1,
    area: 'A7',
    features: ['F18', 'F19'],
    title: 'CI workflow trigger isolation (deploy-cloudflare-prod.yml only production/v*, deploy-hf.yml --hf-only, HEAD !== production)',
    async run() {
      const prodYml = fs.readFileSync(
        path.join(REPO_ROOT, '.github', 'workflows', 'deploy-cloudflare-prod.yml'),
        'utf8',
      );
      const hfYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'deploy-hf.yml'), 'utf8');

      // Production workflow triggers strictly on production branch and v* tags
      assert.match(prodYml, /branches:\s*[\r\n]+\s*-\s*production\b|branches:\s*\[\s*production\s*\]/);
      assert.match(prodYml, /tags:\s*[\r\n]+\s*-\s*['"]?v\*['"]?|tags:\s*\[\s*['"]?v\*['"]?\s*\]/);
      assert.ok(
        !/branches:[\s\S]{0,60}\bmain\b/.test(prodYml),
        'deploy-cloudflare-prod.yml must NOT trigger on main branch',
      );
      assert.ok(!prodYml.includes('translations-cdn-v1'), 'deploy-cloudflare-prod.yml must NOT trigger on translations-cdn-v1');

      // Staging HF workflow triggers on main and stays strictly HF-only
      assert.match(hfYml, /branches:\s*[\r\n]+\s*-\s*main\b|branches:\s*\[\s*main\s*\]/);
      assert.ok(hfYml.includes('deploy-hf-and-cf.sh --hf-only'), 'deploy-hf.yml must run --hf-only');
      assert.ok(hfYml.includes('SKIP_CLOUDFLARE'), 'deploy-hf.yml must set SKIP_CLOUDFLARE');
      assert.ok(!hfYml.includes('wrangler pages deploy'), 'deploy-hf.yml must NEVER run wrangler pages deploy');

      const head = await runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
      assert.equal(head.code, 0);
      assert.notEqual(head.stdout.trim(), 'production', 'Current checked-out branch must NEVER be production');
    },
  },

  {
    id: 'T1-A7-05',
    tier: 1,
    area: 'A7',
    features: ['F19'],
    title: 'Live HF Model Hub CDN v1.1.0 manifest & Wave 1 coverage parity (>=40 scriptures, >=15 full-28-lang, >=470 shards)',
    async run(ctx) {
      const releaseJson = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'data', 'translations-release.json'), 'utf8'),
      );

      let manifest;
      if (ctx.offline || ctx.translationsDirOverride) {
        assert.ok(
          ctx.translationsDirOverride,
          'HEIRLOOM_E2E_OFFLINE=1 requires HEIRLOOM_E2E_TRANSLATIONS_DIR pointing to a v1.1.0 static translations dir (never silently skipped)',
        );
        const manPath = path.join(ctx.translationsDirOverride, 'manifest.json.gz');
        assert.ok(fs.existsSync(manPath), `Missing manifest.json.gz in HEIRLOOM_E2E_TRANSLATIONS_DIR: ${manPath}`);
        manifest = readGzipJson(manPath);
      } else {
        const url = 'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/manifest.json.gz';
        const resp = await fetch(url, {
          redirect: 'follow',
          signal: AbortSignal.timeout(15000),
        });
        assert.equal(resp.status, 200, `Live HF CDN manifest fetch returned HTTP ${resp.status}`);
        const buf = Buffer.from(await resp.arrayBuffer());
        assert.ok(buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b, 'Live HF CDN response is not valid gzip');
        manifest = JSON.parse(zlib.gunzipSync(buf).toString('utf8'));
      }

      assert.ok(
        semverGte(manifest.version, '1.1.0'),
        `F19 Wave 1 Gate: live CDN manifest.version must be >= 1.1.0 (currently '${manifest.version}')`,
      );
      assert.equal(
        manifest.version,
        releaseJson.version,
        `Live CDN version '${manifest.version}' !== data/translations-release.json '${releaseJson.version}'`,
      );
      assert.equal(manifest.languages.length, 28, `Expected 28 languages, got ${manifest.languages.length}`);
      for (const l of STATIC_28_LANGS) {
        assert.ok(manifest.languages.includes(l), `Missing language '${l}' in live manifest`);
      }

      const scriptureEntries = Object.entries(manifest.scriptures || {});
      assert.ok(
        scriptureEntries.length >= 40,
        `F19 Wave 1 Gate: expected >=40 scriptures in manifest, found ${scriptureEntries.length}`,
      );
      const full28Count = scriptureEntries.filter(([, langs]) => Array.isArray(langs) && langs.length === 28).length;
      assert.ok(
        full28Count >= 15,
        `F19 Wave 1 Gate: expected >=15 full-28-language sutras, found ${full28Count}`,
      );
      const totalShards = Object.values(manifest.counts || {}).reduce((acc, n) => acc + Number(n || 0), 0);
      assert.ok(
        totalShards >= 470,
        `F19 Wave 1 Gate: expected >=470 total translation shards, found ${totalShards}`,
      );
    },
  },

  {
    id: 'T1-A7-06',
    tier: 1,
    area: 'A7',
    features: ['F18', 'F19'],
    title: 'scripts/deploy-hf-and-cf.sh syntax (bash -n), unknown flag exit 2, and HF-model-only sync isolation',
    async run() {
      const scriptPath = path.join(REPO_ROOT, 'scripts', 'deploy-hf-and-cf.sh');
      const syntax = await runSubprocess('bash', ['-n', scriptPath]);
      assert.equal(syntax.code, 0, `bash -n failed:\n${syntax.stderr}`);

      const badFlag = await runBash(scriptPath, ['--bogus-unknown-flag']);
      assert.equal(badFlag.code, 2, `Unknown CLI flag must exit 2, got ${badFlag.code}`);

      const text = fs.readFileSync(scriptPath, 'utf8');
      assert.ok(text.includes('repo_type="model"') || text.includes("repo_type='model'"), 'Must sync to HF model repo');
      assert.ok(
        text.includes('path_in_repo="translations"') || text.includes("path_in_repo='translations'"),
        'Must sync under path_in_repo="translations"',
      );
      assert.ok(text.includes('--hf-only'), 'Must support --hf-only flag');
      assert.ok(text.includes('SKIP_CLOUDFLARE'), 'Must honor SKIP_CLOUDFLARE isolation');
    },
  },
];
