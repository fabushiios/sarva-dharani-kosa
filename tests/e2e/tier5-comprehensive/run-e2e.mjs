#!/usr/bin/env node
/**
 * tests/e2e/tier5-comprehensive/run-e2e.mjs
 *
 * Deterministic Node ESM CLI runner for Sarva-Dhāraṇī-Kośa Tier 5 + Category V Opaque-Box E2E Suite.
 *
 * Usage:
 *   node tests/e2e/tier5-comprehensive/run-e2e.mjs [options]
 *
 * Options:
 *   --tier=1|2|3|4|all   (or --tier <val>, --all) Filter by tier (default: all)
 *   --baseline-only      Run only baseline:true regression tests (M1–M4 + Tier 4 invariants)
 *   --root=<dir>         (or --root <dir>) Override project root (precedence over E2E_PROJECT_ROOT)
 *   --feature=<F1..F26>  Filter tests mapped to a specific feature ID
 *   --id=<testId>        Run a single test by exact ID
 *   --json               Emit machine-readable JSON report to stdout
 *   --validate-suite     Run static structural, coverage & anti-stub audit (no execution)
 *   --help, -h           Show usage help
 *
 * Exit Codes:
 *   0  All selected tests passed (total > 0 && failed === 0), or --validate-suite passed
 *   1  One or more tests failed (or 0 tests matched filters)
 *   2  Invalid CLI arguments or --validate-suite structural/integrity violation
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_FEATURE_IDS, createE2EContext, resolveProjectRoot } from './harness.mjs';
import { TIER1_TESTS } from './tier1-features.mjs';
import { TIER2_TESTS } from './tier2-boundaries.mjs';
import { TIER3_TESTS } from './tier3-cross-feature.mjs';
import { TIER4_TESTS } from './tier4-scenarios.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ALL_TESTS = [
  ...TIER1_TESTS,
  ...TIER2_TESTS,
  ...TIER3_TESTS,
  ...TIER4_TESTS,
];

const FEATURE_SET = new Set(ALL_FEATURE_IDS);

function printHelp() {
  console.log(`Sarva-Dhāraṇī-Kośa Tier 5 + Category V Opaque-Box E2E Runner

Usage:
  node tests/e2e/tier5-comprehensive/run-e2e.mjs [options]

Options:
  --tier=1|2|3|4|all    Filter by tier (also supports --tier <val> or --all; default: all)
  --baseline-only       Run only baseline:true regression tests (M1–M4 + Tier 4 contracts)
  --root=<dir>          Override target project root (default: E2E_PROJECT_ROOT or repo root)
  --feature=<F1..F26>   Filter tests covering a specific feature ID
  --id=<testId>         Run a single test case by exact ID
  --json                Emit structured JSON report
  --validate-suite      Static structural, F1–F26 coverage & anti-stub audit
  --help, -h            Show this help
`);
}

function parseCliArgs(argv) {
  const opts = {
    tier: 'all',
    baselineOnly: false,
    root: null,
    feature: null,
    id: null,
    json: false,
    validateSuite: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--all') {
      opts.tier = 'all';
    } else if (arg === '--baseline-only') {
      opts.baselineOnly = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--validate-suite') {
      opts.validateSuite = true;
    } else if (arg.startsWith('--tier=')) {
      opts.tier = arg.slice('--tier='.length).toLowerCase();
    } else if (arg === '--tier') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --tier');
      opts.tier = argv[++i].toLowerCase();
    } else if (arg.startsWith('--root=')) {
      opts.root = arg.slice('--root='.length);
    } else if (arg === '--root') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --root');
      opts.root = argv[++i];
    } else if (arg.startsWith('--feature=')) {
      opts.feature = arg.slice('--feature='.length).toUpperCase();
    } else if (arg === '--feature') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --feature');
      opts.feature = argv[++i].toUpperCase();
    } else if (arg.startsWith('--id=')) {
      opts.id = arg.slice('--id='.length);
    } else if (arg === '--id') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --id');
      opts.id = argv[++i];
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!['all', '1', '2', '3', '4'].includes(opts.tier)) {
    throw new Error(`Invalid --tier value "${opts.tier}" (expected 1|2|3|4|all)`);
  }
  if (opts.feature !== null && (opts.feature.trim() === '' || !FEATURE_SET.has(opts.feature))) {
    throw new Error(`Invalid --feature value "${opts.feature}" (expected F1..F26)`);
  }
  if (opts.id !== null && opts.id.trim() === '') {
    throw new Error('Invalid --id value "" (expected non-empty test ID)');
  }
  if (opts.root !== null && opts.root.trim() === '') {
    throw new Error('Invalid --root value "" (expected existing directory path)');
  }
  return opts;
}

const REGEX_PREV_KEYWORDS = new Set([
  'return', 'case', 'throw', 'typeof', 'void', 'delete',
  'in', 'instanceof', 'new', 'of', 'await', 'yield', 'else', 'do',
]);

/**
 * Strips JS/TS `//` and `/* ... *\/` comments while faithfully preserving string literals,
 * template literals, and regex literals (so `'https://...'` is never truncated at `//` and
 * quotes inside regex character classes like `/['"]/` never corrupt subsequent string parsing).
 */
function stripJsCommentsPreserveStrings(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  let lastNonWs = '';
  let lastWord = '';

  while (i < n) {
    const ch = src[i];
    const next = i + 1 < n ? src[i + 1] : '';

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      out += ' ';
      continue;
    }
    // Single- or double-quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = src[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += src[i];
          i++;
        } else if (c === quote || c === '\n') {
          break;
        }
      }
      lastNonWs = quote;
      lastWord = '';
      continue;
    }
    // Template literal
    if (ch === '`') {
      out += ch;
      i++;
      while (i < n) {
        const c = src[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += src[i];
          i++;
        } else if (c === '`') {
          break;
        }
      }
      lastNonWs = '`';
      lastWord = '';
      continue;
    }
    // Regex literal vs division operator
    if (ch === '/') {
      const canStartRegex =
        lastNonWs === '' ||
        '([,{;:!=?&|^~+-*%<>\n'.includes(lastNonWs) ||
        REGEX_PREV_KEYWORDS.has(lastWord);
      if (canStartRegex) {
        out += ch;
        i++;
        let inClass = false;
        while (i < n) {
          const c = src[i];
          out += c;
          i++;
          if (c === '\\' && i < n) {
            out += src[i];
            i++;
          } else if (c === '[') {
            inClass = true;
          } else if (c === ']') {
            inClass = false;
          } else if ((c === '/' && !inClass) || c === '\n') {
            break;
          }
        }
        lastNonWs = '/';
        lastWord = '';
        continue;
      }
    }

    // Track identifier words for regex-after-keyword disambiguation
    if (/[A-Za-z_$]/.test(ch)) {
      let w = ch;
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) {
        w += src[j];
        j++;
      }
      out += w;
      lastWord = w;
      lastNonWs = w[w.length - 1];
      i = j;
      continue;
    }

    out += ch;
    if (ch === '\n' || !/\s/.test(ch)) {
      if (!/\s/.test(ch)) {
        lastNonWs = ch;
        lastWord = '';
      }
    }
    i++;
  }
  return out;
}

export function validateSuiteStructure() {
  const errors = [];
  const seenIds = new Set();
  const byTierCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const byTierFeatures = { 1: new Set(), 2: new Set(), 3: new Set(), 4: new Set() };
  const tier1Areas = {};
  const tier2Categories = {};
  let baselineCount = 0;
  let tier5Count = 0;

  const stubPatterns = [
    { name: 'assert(true)', re: /\bassert\s*\(\s*true\s*(?:,|\))/ },
    { name: 'assert.ok(true)', re: /\bassert\.ok\s*\(\s*true\s*(?:,|\))/ },
    { name: 'expect(true).toBe(true)', re: /\bexpect\s*\(\s*true\s*\)\s*\.toBe\s*\(\s*true\s*\)/ },
    {
      name: 'tautological equal',
      re: /\bassert\.(?:strict)?[Ee]qual\s*\(\s*(?:true\s*,\s*true|1\s*,\s*1|0\s*,\s*0)\s*(?:,|\))/,
    },
    { name: '.skip(', re: /\b(?:test|it|describe)\.skip\s*\(/ },
    { name: 'baselineOnly conditional weakening', re: /\bbaselineOnly\b/ },
  ];

  for (const t of ALL_TESTS) {
    if (!t || typeof t !== 'object') {
      errors.push('Found non-object test definition');
      continue;
    }
    if (!t.id || typeof t.id !== 'string') {
      errors.push('Test missing string id');
      continue;
    }
    if (seenIds.has(t.id)) {
      errors.push(`Duplicate test id: ${t.id}`);
    }
    seenIds.add(t.id);

    if (![1, 2, 3, 4].includes(t.tier)) {
      errors.push(`${t.id}: invalid tier "${t.tier}"`);
    } else {
      byTierCounts[t.tier]++;
    }

    if (typeof t.title !== 'string' || t.title.trim().length < 8) {
      errors.push(`${t.id}: title must be >= 8 characters`);
    }
    if (typeof t.baseline !== 'boolean') {
      errors.push(`${t.id}: baseline must be a boolean`);
    } else if (t.baseline) {
      baselineCount++;
    } else {
      tier5Count++;
    }

    if (!Array.isArray(t.features) || t.features.length === 0) {
      errors.push(`${t.id}: missing non-empty features array`);
    } else {
      for (const f of t.features) {
        if (!FEATURE_SET.has(f)) {
          errors.push(`${t.id}: unknown feature "${f}"`);
        } else if (byTierFeatures[t.tier]) {
          byTierFeatures[t.tier].add(f);
        }
      }
    }

    if (t.tier === 1) {
      const area = t.area || 'UNASSIGNED';
      tier1Areas[area] = (tier1Areas[area] || 0) + 1;
    }
    if (t.tier === 2) {
      const cat = t.category || 'UNASSIGNED';
      tier2Categories[cat] = (tier2Categories[cat] || 0) + 1;
    }

    if (typeof t.run !== 'function') {
      errors.push(`${t.id}: missing run(ctx) function`);
    } else {
      const src = t.run.toString();
      const bodyMatch = src.match(/\{([\s\S]*)\}$/);
      const body = bodyMatch ? bodyMatch[1].trim() : '';
      if (body.length < 30 || /^return\s*;?$/.test(body)) {
        errors.push(`${t.id}: empty or trivial run() body`);
      }
      const hasRealAssertion =
        /\bassert\.(?:ok|equal|notEqual|deepEqual|match|doesNotMatch|throws|rejects)\s*\(/.test(src) ||
        /\bassert[A-Z]\w*\s*\(/.test(src);
      if (!hasRealAssertion) {
        errors.push(`${t.id}: run() contains no real assertion calls`);
      }
      for (const sp of stubPatterns) {
        if (sp.re.test(src)) {
          errors.push(`${t.id}: forbidden stub/weakening pattern detected (${sp.name})`);
        }
      }
    }
  }

  // Enforce 100% F1–F26 coverage in EVERY tier (1, 2, 3, and 4)
  for (const tierNum of [1, 2, 3, 4]) {
    const missing = ALL_FEATURE_IDS.filter((f) => !byTierFeatures[tierNum].has(f));
    if (missing.length > 0) {
      errors.push(`Tier ${tierNum} missing feature coverage: ${missing.join(', ')}`);
    }
  }

  // Enforce area & tier floors
  for (const area of ['1A', '1B', '1C', '1D', '1E', '1F']) {
    if ((tier1Areas[area] || 0) < 5) {
      errors.push(`Tier 1 area ${area} has ${tier1Areas[area] || 0} tests (< 5 floor)`);
    }
  }
  for (const cat of ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8']) {
    if ((tier2Categories[cat] || 0) < 5) {
      errors.push(`Tier 2 category ${cat} has ${tier2Categories[cat] || 0} tests (< 5 floor)`);
    }
  }
  if (byTierCounts[3] < 20) errors.push(`Tier 3 has ${byTierCounts[3]} tests (< 20 floor)`);
  if (byTierCounts[4] < 10) errors.push(`Tier 4 has ${byTierCounts[4]} tests (< 10 floor)`);

  // Enforce zero unmocked outbound HTTP client calls across all suite files
  const suiteFiles = fs
    .readdirSync(__dirname)
    .filter((f) => /\.(?:mjs|ts)$/.test(f))
    .sort();
  const outboundCallRe =
    /\b(?:fetch\s*\(\s*(?:new\s+URL\s*\(\s*)?['"\x60]https?:\/\/|https?\.(?:get|request)\s*\()/;
  for (const f of suiteFiles) {
    const raw = fs.readFileSync(path.join(__dirname, f), 'utf8');
    // Strip single-line and block comments while preserving string/template/regex literals
    const stripped = stripJsCommentsPreserveStrings(raw);
    if (outboundCallRe.test(stripped)) {
      errors.push(`${f}: contains direct outbound HTTP call (suite must be 100% offline!)`);
    }
  }

  return {
    valid: errors.length === 0,
    totalTests: ALL_TESTS.length,
    baselineTests: baselineCount,
    tier5Tests: tier5Count,
    byTierCounts,
    tier1Areas,
    tier2Categories,
    featuresCoveredByTier: {
      1: byTierFeatures[1].size,
      2: byTierFeatures[2].size,
      3: byTierFeatures[3].size,
      4: byTierFeatures[4].size,
    },
    suiteFilesChecked: suiteFiles,
    errors,
  };
}

export async function runSuite(opts) {
  const projectRoot = resolveProjectRoot(opts.root);
  const ctx = createE2EContext({ projectRoot });

  let selected = ALL_TESTS.slice();
  if (opts.tier !== 'all') {
    const tierNum = Number(opts.tier);
    selected = selected.filter((t) => t.tier === tierNum);
  }
  if (opts.baselineOnly) {
    selected = selected.filter((t) => t.baseline === true);
  }
  if (opts.feature) {
    selected = selected.filter((t) => t.features.includes(opts.feature));
  }
  if (opts.id) {
    selected = selected.filter((t) => t.id === opts.id);
  }

  const streamHuman = Boolean(opts.streamHuman);
  const mode = opts.baselineOnly ? 'baseline-only' : `tier-${opts.tier}`;
  if (streamHuman) {
    console.log(`\n========================================================================`);
    console.log(`Sarva-Dhāraṇī-Kośa Tier 5 + Category V E2E Suite (${mode})`);
    console.log(`Project Root: ${projectRoot}`);
    console.log(`========================================================================`);
  }

  const startedAt = Date.now();
  const results = [];
  const baselineSummary = { passed: 0, failed: 0, total: 0 };
  const tier5Summary = { passed: 0, failed: 0, total: 0 };
  const byTier = {
    1: { passed: 0, failed: 0, total: 0 },
    2: { passed: 0, failed: 0, total: 0 },
    3: { passed: 0, failed: 0, total: 0 },
    4: { passed: 0, failed: 0, total: 0 },
  };
  const byFeature = {};

  for (const t of selected) {
    const t0 = performance.now();
    let status = 'passed';
    let errorMessage = null;
    try {
      await t.run(ctx);
    } catch (err) {
      status = 'failed';
      errorMessage = err instanceof Error ? err.message : String(err);
    }
    const durationMs = Math.round(performance.now() - t0);
    const rec = {
      id: t.id,
      tier: t.tier,
      baseline: t.baseline,
      features: t.features,
      title: t.title,
      status,
      durationMs,
      error: errorMessage,
    };
    results.push(rec);

    if (streamHuman) {
      const tag = status === 'passed' ? 'PASS' : 'FAIL';
      const scopeTag = t.baseline ? 'BASE' : 'T5  ';
      console.log(`[${tag}] [${scopeTag}] ${t.id.padEnd(10)} (${String(durationMs).padStart(4)} ms) ${t.title}`);
      if (errorMessage) {
        console.log(`       -> ${errorMessage.split('\n')[0]}`);
      }
    }

    const bucket = t.baseline ? baselineSummary : tier5Summary;
    bucket.total++;
    if (status === 'passed') bucket.passed++;
    else bucket.failed++;

    byTier[t.tier].total++;
    if (status === 'passed') byTier[t.tier].passed++;
    else byTier[t.tier].failed++;

    for (const f of t.features) {
      if (!byFeature[f]) byFeature[f] = { passed: 0, failed: 0, total: 0 };
      byFeature[f].total++;
      if (status === 'passed') byFeature[f].passed++;
      else byFeature[f].failed++;
    }
  }

  const passed = baselineSummary.passed + tier5Summary.passed;
  const failed = baselineSummary.failed + tier5Summary.failed;
  const total = results.length;
  const passRate = total > 0 ? Number(((passed / total) * 100).toFixed(2)) : 0;

  return {
    projectRoot,
    mode,
    filters: {
      tier: opts.tier,
      baselineOnly: opts.baselineOnly,
      feature: opts.feature,
      id: opts.id,
    },
    durationMs: Date.now() - startedAt,
    passed,
    failed,
    total,
    passRate,
    baselineSummary,
    tier5Summary,
    byTier,
    byFeature,
    results,
  };
}

function printHumanSummary(report, headerAlreadyPrinted = false) {
  if (!headerAlreadyPrinted) {
    console.log(`\n========================================================================`);
    console.log(`Sarva-Dhāraṇī-Kośa Tier 5 + Category V E2E Suite (${report.mode})`);
    console.log(`Project Root: ${report.projectRoot}`);
    console.log(`========================================================================`);
    for (const r of report.results) {
      const tag = r.status === 'passed' ? 'PASS' : 'FAIL';
      const scopeTag = r.baseline ? 'BASE' : 'T5  ';
      console.log(`[${tag}] [${scopeTag}] ${r.id.padEnd(10)} (${String(r.durationMs).padStart(4)} ms) ${r.title}`);
      if (r.error) {
        const firstLine = r.error.split('\n')[0];
        console.log(`       -> ${firstLine}`);
      }
    }
  }
  console.log(`------------------------------------------------------------------------`);
  console.log(
    `Total: ${report.passed}/${report.total} passed (${report.passRate}%) | Failed: ${report.failed} | Duration: ${(report.durationMs / 1000).toFixed(2)}s`
  );
  console.log(
    `  Baseline locks : ${report.baselineSummary.passed}/${report.baselineSummary.total} passed (failed: ${report.baselineSummary.failed})`
  );
  console.log(
    `  Tier 5 / Cat V : ${report.tier5Summary.passed}/${report.tier5Summary.total} passed (failed: ${report.tier5Summary.failed})`
  );
  for (const tierNum of [1, 2, 3, 4]) {
    const bt = report.byTier[tierNum];
    if (bt.total > 0) {
      console.log(`  Tier ${tierNum}         : ${bt.passed}/${bt.total} passed (failed: ${bt.failed})`);
    }
  }
  console.log(`========================================================================\n`);
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`CLI Argument Error: ${err.message}`);
    process.exit(2);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.validateSuite) {
    const audit = validateSuiteStructure();
    if (opts.json) {
      console.log(JSON.stringify(audit, null, 2));
    } else {
      console.log(`Suite Validation: ${audit.valid ? 'PASSED' : 'FAILED'}`);
      console.log(
        `  Tests: ${audit.totalTests} (Baseline: ${audit.baselineTests}, Tier 5/Cat V: ${audit.tier5Tests})`
      );
      console.log(`  By Tier: ${JSON.stringify(audit.byTierCounts)}`);
      console.log(`  Tier 1 Areas: ${JSON.stringify(audit.tier1Areas)}`);
      console.log(`  Tier 2 Categories: ${JSON.stringify(audit.tier2Categories)}`);
      console.log(`  Features Covered by Tier: ${JSON.stringify(audit.featuresCoveredByTier)}`);
      if (audit.errors.length > 0) {
        console.error('Validation Errors:');
        for (const e of audit.errors) console.error(`  - ${e}`);
      }
    }
    process.exit(audit.valid ? 0 : 2);
  }

  const resolvedRoot = resolveProjectRoot(opts.root);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    console.error(`CLI Argument Error: --root directory does not exist: ${resolvedRoot}`);
    process.exit(2);
  }

  const report = await runSuite({ ...opts, root: resolvedRoot, streamHuman: !opts.json });
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHumanSummary(report, true);
  }
  process.exit(report.failed === 0 && report.total > 0 ? 0 : 1);
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectEntry) {
  main().catch((err) => {
    console.error('Unhandled E2E Runner Error:', err);
    process.exit(1);
  });
}
