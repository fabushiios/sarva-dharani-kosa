#!/usr/bin/env node
/**
 * Unified 4-Tier Opaque-Box E2E Test Runner for Sarva-Dhāraṇī-Kośa
 * (Authoritative Merit Extraction v2 & Academic Multilingual Scripture Translations).
 *
 * CLI:
 *   node tests/e2e/merits_and_translations/run_suite.mjs --tier 1|2|3|4|5
 *   node tests/e2e/merits_and_translations/run_suite.mjs --all
 *   node tests/e2e/merits_and_translations/run_suite.mjs --feature F-M1..F-OPS
 *   node tests/e2e/merits_and_translations/run_suite.mjs --id T1-FM1-01
 *   node tests/e2e/merits_and_translations/run_suite.mjs --json [outPath]
 *   node tests/e2e/merits_and_translations/run_suite.mjs --validate-suite [--json]
 *   node tests/e2e/merits_and_translations/run_suite.mjs --timeout 30000
 *
 * Exit code: 0 iff failed === 0 && total > 0 (or 0 validation errors on --validate-suite).
 */

import fs from 'node:fs';
import path from 'node:path';

import { RuntimeContext } from './helpers/harness.mjs';
import { TIER1_TESTS } from './tier1_feature_coverage.mjs';
import { TIER2_TESTS } from './tier2_boundary_corner.mjs';
import { TIER3_TESTS } from './tier3_cross_feature.mjs';
import { TIER4_TESTS } from './tier4_real_world.mjs';
import { TIER5_TESTS } from './tier5_adversarial.mjs';

const VALID_FEATURES = [
  'F-M1',
  'F-M2',
  'F-M3',
  'F-T1',
  'F-T2',
  'F-T3',
  'F-T4',
  'F-DB',
  'F-OPS',
];

const ALL_TESTS = [
  ...TIER1_TESTS,
  ...TIER2_TESTS,
  ...TIER3_TESTS,
  ...TIER4_TESTS,
  ...TIER5_TESTS,
];

function parseArgs(argv) {
  const opts = {
    tier: null,
    all: false,
    feature: null,
    id: null,
    jsonStdout: false,
    jsonPath: null,
    validateSuite: false,
    timeoutMs: 45000,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all') {
      opts.all = true;
    } else if (arg === '--validate-suite') {
      opts.validateSuite = true;
    } else if (arg === '--tier') {
      const next = argv[++i];
      if (!next || !/^[1-5]$/.test(next)) {
        throw new Error(`Invalid --tier value '${next}'; expected 1|2|3|4|5`);
      }
      opts.tier = Number(next);
    } else if (arg.startsWith('--tier=')) {
      const val = arg.slice('--tier='.length);
      if (!/^[1-5]$/.test(val)) {
        throw new Error(`Invalid --tier value '${val}'; expected 1|2|3|4|5`);
      }
      opts.tier = Number(val);
    } else if (arg === '--feature') {
      opts.feature = argv[++i];
      if (!opts.feature) throw new Error('Missing value for --feature');
    } else if (arg.startsWith('--feature=')) {
      opts.feature = arg.slice('--feature='.length);
    } else if (arg === '--id') {
      opts.id = argv[++i];
      if (!opts.id) throw new Error('Missing value for --id');
    } else if (arg.startsWith('--id=')) {
      opts.id = arg.slice('--id='.length);
    } else if (arg === '--timeout') {
      const val = Number(argv[++i]);
      if (!Number.isFinite(val) || val < 1000) throw new Error('Invalid --timeout value');
      opts.timeoutMs = val;
    } else if (arg.startsWith('--timeout=')) {
      const val = Number(arg.slice('--timeout='.length));
      if (!Number.isFinite(val) || val < 1000) throw new Error('Invalid --timeout value');
      opts.timeoutMs = val;
    } else if (arg === '--json') {
      const peek = argv[i + 1];
      if (peek && !peek.startsWith('--')) {
        opts.jsonPath = argv[++i];
      } else {
        opts.jsonStdout = true;
      }
    } else if (arg.startsWith('--json=')) {
      const val = arg.slice('--json='.length);
      if (val) opts.jsonPath = val;
      else opts.jsonStdout = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: node tests/e2e/merits_and_translations/run_suite.mjs [options]',
          '  --tier 1|2|3|4|5       Run a specific tier',
          '  --all                  Run all tiers (1–4, plus Tier 5 if populated)',
          '  --feature <F-M1..F-OPS> Filter tests by feature area (F-M1..F-M3, F-T1..F-T4, F-DB, F-OPS)',
          '  --id <testId>          Run a single test by ID',
          '  --json [filePath]      Emit structured JSON to stdout or write to filePath',
          '  --validate-suite       Validate suite structure, counts, and anti-stub rules',
          '  --timeout <ms>         Default per-test timeout in ms (default: 45000)',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (opts.feature && !VALID_FEATURES.includes(opts.feature)) {
    throw new Error(`Unknown --feature '${opts.feature}'. Valid: ${VALID_FEATURES.join(', ')}`);
  }

  return opts;
}

function validateSuiteStructure() {
  const errors = [];
  const seenIds = new Set();
  const byTier = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const tier1ByFeature = Object.fromEntries(VALID_FEATURES.map((f) => [f, 0]));
  const tier2ByFeature = Object.fromEntries(VALID_FEATURES.map((f) => [f, 0]));

  const ASSERTION_SIGNAL_RE =
    /\b(assert\.|validateScriptForLanguage|validateDharaniPreservation|validateZhModernFidelity|validateNoAbrahamicDistortion|assertNoForbiddenStrings)\b/;
  const TAUTOLOGY_STUB_RE =
    /assert(\.ok)?\(\s*true\s*[,)]|assert\.(strict)?[Ee]qual\(\s*(1\s*,\s*1|true\s*,\s*true|'ok'\s*,\s*'ok')\s*\)/;

  for (const t of ALL_TESTS) {
    if (!t || typeof t !== 'object') {
      errors.push('Encountered non-object test definition');
      continue;
    }
    if (!t.id || typeof t.id !== 'string') {
      errors.push('Test missing valid string id');
    } else if (seenIds.has(t.id)) {
      errors.push(`Duplicate test ID: ${t.id}`);
    } else {
      seenIds.add(t.id);
    }

    if (!t.title || typeof t.title !== 'string' || t.title.trim().length < 8) {
      errors.push(`Test ${t.id} has missing/too-short title`);
    }
    if (![1, 2, 3, 4, 5].includes(t.tier)) {
      errors.push(`Test ${t.id} has invalid tier: ${t.tier}`);
    } else {
      byTier[t.tier]++;
    }

    const feats = Array.isArray(t.features) ? t.features : [];
    if (feats.length === 0) {
      errors.push(`Test ${t.id} has empty features[]`);
    }
    for (const f of feats) {
      if (!VALID_FEATURES.includes(f)) {
        errors.push(`Test ${t.id} references unknown feature '${f}'`);
      } else {
        if (t.tier === 1) tier1ByFeature[f]++;
        if (t.tier === 2) tier2ByFeature[f]++;
      }
    }

    if (typeof t.run !== 'function') {
      errors.push(`Test ${t.id} missing async run() function`);
    } else {
      const fnSrc = t.run.toString();
      if (fnSrc.length < 60) {
        errors.push(`Test ${t.id} run() body suspiciously short (${fnSrc.length} chars)`);
      }
      if (!ASSERTION_SIGNAL_RE.test(fnSrc)) {
        errors.push(`Test ${t.id} run() lacks executable assertion or validator call`);
      }
      if (TAUTOLOGY_STUB_RE.test(fnSrc)) {
        errors.push(`Test ${t.id} run() contains tautological stub assertion`);
      }
    }
  }

  // Quantitative requirements from SCOPE.md & PROJECT.md
  if (byTier[1] < 45) errors.push(`Tier 1 count ${byTier[1]} < required minimum 45`);
  if (byTier[2] < 45) errors.push(`Tier 2 count ${byTier[2]} < required minimum 45`);
  if (byTier[3] < 12) errors.push(`Tier 3 count ${byTier[3]} < required minimum 12`);
  if (byTier[4] < 7) errors.push(`Tier 4 count ${byTier[4]} < required minimum 7`);
  const total1to4 = byTier[1] + byTier[2] + byTier[3] + byTier[4];
  if (total1to4 < 110) errors.push(`Total Tier 1-4 test count ${total1to4} < target minimum 110`);

  for (const f of VALID_FEATURES) {
    if (tier1ByFeature[f] < 5) errors.push(`Feature ${f} has only ${tier1ByFeature[f]} Tier 1 tests (required >= 5)`);
    if (tier2ByFeature[f] < 5) errors.push(`Feature ${f} has only ${tier2ByFeature[f]} Tier 2 tests (required >= 5)`);
  }

  return {
    valid: errors.length === 0,
    total: ALL_TESTS.length,
    byTier,
    tier1ByFeature,
    tier2ByFeature,
    errors,
  };
}

function selectTests(opts) {
  let list = [...ALL_TESTS];
  if (opts.id) {
    list = list.filter((t) => t.id === opts.id);
  } else {
    if (opts.tier !== null) {
      list = list.filter((t) => t.tier === opts.tier);
    }
    if (opts.feature) {
      list = list.filter((t) => (t.features || []).includes(opts.feature));
    }
  }
  return list;
}

async function runSingleTest(test, ctx, defaultTimeoutMs) {
  const limitMs = Math.max(defaultTimeoutMs, Number(test.timeoutMs || 0));
  const t0 = Date.now();
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(() => test.run(ctx)),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Test timed out after ${limitMs}ms`));
        }, limitMs);
      }),
    ]);
    clearTimeout(timer);
    return {
      id: test.id,
      tier: test.tier,
      features: test.features,
      title: test.title,
      status: 'PASS',
      durationMs: Date.now() - t0,
      error: null,
    };
  } catch (err) {
    clearTimeout(timer);
    const msg = err instanceof Error ? err.message : String(err);
    // If a Playwright timeout/crash occurred, reset worker cleanly for subsequent tests
    if (/Playwright|timed out/i.test(msg) && ctx.playwright) {
      await ctx.playwright.forceKill();
    }
    return {
      id: test.id,
      tier: test.tier,
      features: test.features,
      title: test.title,
      status: 'FAIL',
      durationMs: Date.now() - t0,
      error: msg,
    };
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    process.exit(2);
  }

  if (opts.validateSuite) {
    const report = validateSuiteStructure();
    if (opts.jsonStdout || opts.jsonPath) {
      const jsonStr = JSON.stringify(report, null, 2);
      if (opts.jsonPath) {
        fs.mkdirSync(path.dirname(path.resolve(opts.jsonPath)), { recursive: true });
        fs.writeFileSync(opts.jsonPath, jsonStr + '\n', 'utf8');
      }
      if (opts.jsonStdout) {
        console.log(jsonStr);
      } else {
        console.log(`Suite validation: ${report.valid ? 'VALID' : 'INVALID'} (total=${report.total}, errors=${report.errors.length}) -> ${opts.jsonPath}`);
      }
    } else {
      console.log(`=== E2E Suite Validation (merits_and_translations) ===`);
      console.log(`Total tests: ${report.total} | By tier: T1=${report.byTier[1]}, T2=${report.byTier[2]}, T3=${report.byTier[3]}, T4=${report.byTier[4]}, T5=${report.byTier[5]}`);
      console.log(`Tier 1 by feature: ${JSON.stringify(report.tier1ByFeature)}`);
      console.log(`Tier 2 by feature: ${JSON.stringify(report.tier2ByFeature)}`);
      if (report.errors.length > 0) {
        console.error(`Validation FAILED with ${report.errors.length} error(s):`);
        for (const e of report.errors) console.error(`  - ${e}`);
      } else {
        console.log('Validation PASSED (0 errors).');
      }
    }
    process.exit(report.valid ? 0 : 1);
  }

  const selected = selectTests(opts);
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const ctx = new RuntimeContext();

  const onSignal = async (sig) => {
    await ctx.cleanup();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', () => void onSignal('SIGINT'));
  process.once('SIGTERM', () => void onSignal('SIGTERM'));
  process.once('SIGHUP', () => void onSignal('SIGHUP'));

  const results = [];
  try {
    for (const test of selected) {
      const res = await runSingleTest(test, ctx, opts.timeoutMs);
      results.push(res);
      if (!opts.jsonStdout) {
        const tag = res.status === 'PASS' ? '[PASS]' : '[FAIL]';
        console.log(`${tag} ${res.id} (${res.durationMs}ms) ${res.title}`);
        if (res.status === 'FAIL' && res.error) {
          const singleLine = res.error.replace(/\s+/g, ' ').slice(0, 260);
          console.log(`       -> ${singleLine}`);
        }
      }
    }
  } finally {
    await ctx.cleanup();
  }

  const finishedAt = new Date().toISOString();
  const durationMs = Date.now() - startMs;
  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const total = results.length;
  const passRate = total > 0 ? `${((passed / total) * 100).toFixed(2)}%` : '0.00%';

  const byTier = {};
  const byFeature = {};
  for (const r of results) {
    const tk = String(r.tier);
    byTier[tk] ??= { passed: 0, failed: 0, total: 0 };
    byTier[tk].total++;
    if (r.status === 'PASS') byTier[tk].passed++;
    else byTier[tk].failed++;

    for (const f of r.features || []) {
      byFeature[f] ??= { passed: 0, failed: 0, total: 0 };
      byFeature[f].total++;
      if (r.status === 'PASS') byFeature[f].passed++;
      else byFeature[f].failed++;
    }
  }

  const summary = {
    suite: 'merits_and_translations',
    startedAt,
    finishedAt,
    durationMs,
    selection: { tier: opts.tier, feature: opts.feature, id: opts.id, all: opts.all },
    passed,
    failed,
    total,
    passRate,
    byTier,
    byFeature,
    results,
  };

  if (opts.jsonPath) {
    fs.mkdirSync(path.dirname(path.resolve(opts.jsonPath)), { recursive: true });
    fs.writeFileSync(opts.jsonPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  }

  if (opts.jsonStdout) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log('');
    console.log(
      `=== Summary: ${passed}/${total} passed (${passRate}), ${failed} failed in ${(durationMs / 1000).toFixed(2)}s ===`,
    );
    if (opts.jsonPath) {
      console.log(`Structured JSON report written to: ${opts.jsonPath}`);
    }
    if (total === 0) {
      console.log('Warning: 0 tests matched the requested filter.');
    }
  }

  process.exit(failed === 0 && total > 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`[RUNNER FATAL] ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exit(1);
});
