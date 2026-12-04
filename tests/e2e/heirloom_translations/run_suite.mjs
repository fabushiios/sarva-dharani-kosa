#!/usr/bin/env node
/**
 * tests/e2e/heirloom_translations/run_suite.mjs
 *
 * Unified opaque-box E2E CLI runner for Sarva-Dhāraṇī-Kośa Heirloom-Grade
 * Multilingual Buddhist Scripture Translations (`F20`, 106 tests across Tiers 1–4
 * + Tier 5 adversarial hook).
 *
 * CLI Contract (`TEST_INFRA.md` §3):
 *   --all                    Run all loaded tiers (Tiers 1–4 + Tier 5 if populated)
 *   --tier <1..5>            Filter by tier (supports `--tier 1` or `--tier=1`, repeatable)
 *   --area <A1..A7>          Filter by feature area (repeatable)
 *   --feature <F01..F19>     Filter by PROJECT.md feature ID (repeatable)
 *   --id <testId>            Filter by exact test ID (repeatable)
 *   --filter <str>           Filter by case-insensitive substring or /regex/
 *   --list                   List matching tests and exit 0
 *   --validate-suite         Audit 106-test counts, A1–A7 balance, F01–F19 coverage, anti-stub check
 *   --json [path]            Emit machine-readable JSON report (to file if path given, else stdout)
 *   --timeout <ms>           Override per-test timeout (default HEIRLOOM_E2E_TIMEOUT_MS or 45000)
 *   --help, -h               Print usage and exit 0
 *
 * Exit codes:
 *   0 — All executed tests passed (total > 0 && failed === 0), or `--list` / `--validate-suite` OK
 *   1 — One or more executed tests failed
 *   2 — Invalid CLI args, zero matching tests when running, or `--validate-suite` error
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALL_FEATURES,
  FEATURE_AREAS,
  RuntimeContext,
  killAllActiveSubprocesses,
} from './lib/harness.mjs';
import {
  closeSharedBrowserRuntime,
  forceKillSharedBrowserRuntimeSync,
  getSharedBrowserRuntime,
} from './lib/browser_runtime.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TIER_SPECS = Object.freeze([
  { tier: 1, file: 'tier1_feature_coverage.mjs', exportName: 'TIER1_TESTS', expectedCount: 42 },
  { tier: 2, file: 'tier2_boundary_corner.mjs', exportName: 'TIER2_TESTS', expectedCount: 42 },
  { tier: 3, file: 'tier3_cross_feature.mjs', exportName: 'TIER3_TESTS', expectedCount: 14 },
  { tier: 4, file: 'tier4_real_world.mjs', exportName: 'TIER4_TESTS', expectedCount: 8 },
  { tier: 5, file: 'tier5_adversarial.mjs', exportName: 'TIER5_TESTS', expectedCount: null },
]);

const VALID_AREAS = new Set(Object.keys(FEATURE_AREAS));
const VALID_FEATURES = new Set(ALL_FEATURES);
const FORMULA_FLOOR_N7 = 82; // 11 * 7 + max(5, ceil(7 / 2))

function printUsage() {
  console.log(`Usage: node tests/e2e/heirloom_translations/run_suite.mjs [options]

Options:
  --all                    Run all Tiers 1-4 (and Tier 5 if populated)
  --tier <1..5>            Run/list only specified tier(s) (repeatable or comma-separated)
  --area <A1..A7>          Filter by area ID (repeatable or comma-separated)
  --feature <F01..F19>     Filter by feature ID (repeatable or comma-separated)
  --id <testId>            Filter by exact test ID (repeatable or comma-separated)
  --filter <pattern>       Case-insensitive substring or regex match on id/title/area/features
  --list                   Print matching tests and exit 0
  --validate-suite         Validate suite counts (42+42+14+8=106), F01-F19 coverage, anti-stub rules
  --json [outPath]         Write JSON report to outPath (or stdout if omitted)
  --timeout <ms>           Per-test timeout in milliseconds (default: 45000)
  --help, -h               Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    all: false,
    tiers: [],
    areas: [],
    features: [],
    ids: [],
    filter: null,
    list: false,
    validateSuite: false,
    jsonEnabled: false,
    jsonPath: null,
    timeoutMs: Number(process.env.HEIRLOOM_E2E_TIMEOUT_MS || 45000),
    help: false,
    error: null,
  };

  const splitValues = (val) =>
    String(val)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === '--help' || raw === '-h') {
      opts.help = true;
      continue;
    }
    if (raw === '--all') {
      opts.all = true;
      continue;
    }
    if (raw === '--list') {
      opts.list = true;
      continue;
    }
    if (raw === '--validate-suite') {
      opts.validateSuite = true;
      continue;
    }

    const eqIdx = raw.indexOf('=');
    const flag = eqIdx >= 0 ? raw.slice(0, eqIdx) : raw;
    const inlineVal = eqIdx >= 0 ? raw.slice(eqIdx + 1) : null;

    const takeValue = () => {
      if (inlineVal !== null) return inlineVal;
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        return null;
      }
      i += 1;
      return argv[i];
    };

    if (flag === '--json') {
      opts.jsonEnabled = true;
      if (inlineVal !== null) {
        if (!inlineVal.trim()) {
          opts.error = '--json= requires a non-empty path';
          return opts;
        }
        opts.jsonPath = inlineVal.trim();
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        i += 1;
        opts.jsonPath = argv[i];
      }
      continue;
    }

    if (flag === '--tier') {
      const val = takeValue();
      if (!val) {
        opts.error = 'Missing value for --tier (expected 1..5)';
        return opts;
      }
      for (const tok of splitValues(val)) {
        const num = Number(tok);
        if (!Number.isInteger(num) || num < 1 || num > 5) {
          opts.error = `Invalid --tier value: ${JSON.stringify(tok)} (expected integer 1..5)`;
          return opts;
        }
        if (!opts.tiers.includes(num)) opts.tiers.push(num);
      }
      continue;
    }

    if (flag === '--area') {
      const val = takeValue();
      if (!val) {
        opts.error = 'Missing value for --area (expected A1..A7)';
        return opts;
      }
      for (const tok of splitValues(val)) {
        const up = tok.toUpperCase();
        if (!VALID_AREAS.has(up)) {
          opts.error = `Invalid --area value: ${JSON.stringify(tok)} (expected one of ${Array.from(VALID_AREAS).join(', ')})`;
          return opts;
        }
        if (!opts.areas.includes(up)) opts.areas.push(up);
      }
      continue;
    }

    if (flag === '--feature') {
      const val = takeValue();
      if (!val) {
        opts.error = 'Missing value for --feature (expected F01..F19)';
        return opts;
      }
      for (const tok of splitValues(val)) {
        const up = tok.toUpperCase();
        if (!VALID_FEATURES.has(up)) {
          opts.error = `Invalid --feature value: ${JSON.stringify(tok)} (expected F01..F19)`;
          return opts;
        }
        if (!opts.features.includes(up)) opts.features.push(up);
      }
      continue;
    }

    if (flag === '--id') {
      const val = takeValue();
      if (!val) {
        opts.error = 'Missing value for --id';
        return opts;
      }
      for (const tok of splitValues(val)) {
        if (!opts.ids.includes(tok)) opts.ids.push(tok);
      }
      continue;
    }

    if (flag === '--filter') {
      const val = takeValue();
      if (!val) {
        opts.error = 'Missing value for --filter';
        return opts;
      }
      opts.filter = val;
      continue;
    }

    if (flag === '--timeout') {
      const val = takeValue();
      const num = Number(val);
      if (!val || !Number.isFinite(num) || num <= 0) {
        opts.error = `Invalid --timeout value: ${JSON.stringify(val)} (expected positive milliseconds)`;
        return opts;
      }
      opts.timeoutMs = Math.round(num);
      continue;
    }

    opts.error = `Unknown CLI argument: ${JSON.stringify(raw)}`;
    return opts;
  }

  return opts;
}

function normalizeTestDef(raw, fallbackTier) {
  const areas = [];
  if (typeof raw?.area === 'string' && raw.area.trim()) {
    areas.push(raw.area.trim().toUpperCase());
  }
  if (Array.isArray(raw?.areas)) {
    for (const a of raw.areas) {
      const up = String(a || '').trim().toUpperCase();
      if (up && !areas.includes(up)) areas.push(up);
    }
  }
  const primaryArea = areas[0] || '';
  const features = Array.isArray(raw?.features)
    ? raw.features.map((f) => String(f || '').trim().toUpperCase()).filter(Boolean)
    : [];

  return {
    id: typeof raw?.id === 'string' ? raw.id.trim() : '',
    tier: typeof raw?.tier === 'number' ? raw.tier : fallbackTier,
    area: primaryArea,
    areas,
    features,
    title: typeof raw?.title === 'string' ? raw.title.trim() : '',
    timeoutMs:
      typeof raw?.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
        ? raw.timeoutMs
        : null,
    run: raw?.run,
    _raw: raw,
  };
}

async function loadTierModules(requestedTiers = null) {
  const loadedByTier = new Map();
  const loadErrors = [];

  for (const spec of TIER_SPECS) {
    if (requestedTiers && requestedTiers.length > 0 && !requestedTiers.includes(spec.tier)) {
      continue;
    }
    const absPath = path.join(__dirname, spec.file);
    if (!fs.existsSync(absPath)) {
      loadErrors.push(`Missing tier module: tests/e2e/heirloom_translations/${spec.file}`);
      loadedByTier.set(spec.tier, null);
      continue;
    }
    try {
      const mod = await import(pathToFileURL(absPath).href);
      const arr = mod[spec.exportName];
      if (!Array.isArray(arr)) {
        loadErrors.push(`${spec.file} must export an array named '${spec.exportName}'`);
        loadedByTier.set(spec.tier, null);
        continue;
      }
      loadedByTier.set(
        spec.tier,
        arr.map((t) => normalizeTestDef(t, spec.tier)),
      );
    } catch (err) {
      loadErrors.push(`Failed to load ${spec.file}: ${err instanceof Error ? err.message : String(err)}`);
      loadedByTier.set(spec.tier, null);
    }
  }

  return { loadedByTier, loadErrors };
}

function isTrivialStubFn(fn) {
  if (typeof fn !== 'function') return 'run is not a function';
  const src = fn.toString();
  const bodyMatch = /\{([\s\S]*)\}\s*$/.exec(src);
  const body = (bodyMatch ? bodyMatch[1] : src)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .trim();

  if (body.length < 35) {
    return `run body too short (${body.length} chars) — looks like a stub`;
  }
  const compact = body.replace(/\s+/g, '');
  if (
    compact === 'returntrue;' ||
    compact === 'return;' ||
    compact === 'assert.ok(true);' ||
    compact === 'assert.strictEqual(true,true);' ||
    /^assert\.ok\(true(?:,[^)]*)?\);?$/.test(compact)
  ) {
    return 'run body is a hardcoded tautology/stub';
  }
  return null;
}

function validateSuite(loadedByTier, loadErrors) {
  const errors = [...loadErrors];
  const seenIds = new Set();
  const tierCounts = {};
  const t1ByArea = Object.fromEntries(Array.from(VALID_AREAS).map((a) => [a, 0]));
  const t2ByArea = Object.fromEntries(Array.from(VALID_AREAS).map((a) => [a, 0]));
  const t3AreasSeen = new Set();
  const t4AreasSeen = new Set();
  const featuresCovered = new Set();
  let totalT1toT4 = 0;

  for (const spec of TIER_SPECS) {
    const tests = loadedByTier.get(spec.tier);
    if (!Array.isArray(tests)) continue;
    tierCounts[`tier${spec.tier}`] = tests.length;

    if (spec.expectedCount !== null && tests.length !== spec.expectedCount) {
      errors.push(
        `Tier ${spec.tier} (${spec.file}) expected exactly ${spec.expectedCount} tests, found ${tests.length}`,
      );
    }
    if (spec.tier <= 4) {
      totalT1toT4 += tests.length;
    }

    for (let idx = 0; idx < tests.length; idx += 1) {
      const t = tests[idx];
      const label = `${spec.file}[${idx}] (${t.id || 'missing-id'})`;

      if (!t.id) {
        errors.push(`${label}: missing non-empty string 'id'`);
      } else if (seenIds.has(t.id)) {
        errors.push(`Duplicate test id: ${t.id}`);
      } else {
        seenIds.add(t.id);
      }

      if (t.tier !== spec.tier) {
        errors.push(`${label}: test.tier=${t.tier} does not match Tier ${spec.tier}`);
      }
      if (!t.title) {
        errors.push(`${label}: missing non-empty string 'title'`);
      }
      if (t.areas.length === 0) {
        errors.push(`${label}: must declare valid 'area' or 'areas' in A1..A7`);
      } else {
        for (const a of t.areas) {
          if (!VALID_AREAS.has(a)) {
            errors.push(`${label}: invalid area ${JSON.stringify(a)} (must be A1..A7)`);
          }
        }
      }
      if (t.features.length === 0) {
        errors.push(`${label}: must declare non-empty 'features' array in F01..F19`);
      } else {
        for (const f of t.features) {
          if (!VALID_FEATURES.has(f)) {
            errors.push(`${label}: invalid feature ${JSON.stringify(f)} (must be F01..F19)`);
          } else {
            featuresCovered.add(f);
          }
        }
      }

      const stubErr = isTrivialStubFn(t.run);
      if (stubErr) {
        errors.push(`${label}: anti-stub check failed (${stubErr})`);
      }

      if (spec.tier === 1 && VALID_AREAS.has(t.area)) {
        t1ByArea[t.area] += 1;
      } else if (spec.tier === 2 && VALID_AREAS.has(t.area)) {
        t2ByArea[t.area] += 1;
      } else if (spec.tier === 3) {
        for (const a of t.areas) t3AreasSeen.add(a);
      } else if (spec.tier === 4) {
        for (const a of t.areas) t4AreasSeen.add(a);
      }
    }
  }

  if (totalT1toT4 < FORMULA_FLOOR_N7) {
    errors.push(`Total Tiers 1-4 tests (${totalT1toT4}) below formula floor (${FORMULA_FLOOR_N7})`);
  }
  if (totalT1toT4 !== 106) {
    errors.push(`Total Tiers 1-4 tests must equal 106 (42+42+14+8), found ${totalT1toT4}`);
  }

  for (const area of VALID_AREAS) {
    if (t1ByArea[area] !== 6) {
      errors.push(`Area ${area} Tier 1 count must be 6, found ${t1ByArea[area]}`);
    }
    if (t2ByArea[area] !== 6) {
      errors.push(`Area ${area} Tier 2 count must be 6, found ${t2ByArea[area]}`);
    }
    if (!t3AreasSeen.has(area)) {
      errors.push(`Area ${area} has zero participation in Tier 3`);
    }
    if (!t4AreasSeen.has(area)) {
      errors.push(`Area ${area} has zero participation in Tier 4`);
    }
  }

  const missingFeatures = ALL_FEATURES.filter((f) => !featuresCovered.has(f));
  if (missingFeatures.length > 0) {
    errors.push(`Missing PROJECT.md feature coverage: ${missingFeatures.join(', ')}`);
  }

  return {
    valid: errors.length === 0,
    totalT1toT4,
    tierCounts,
    t1ByArea,
    t2ByArea,
    featuresCoveredCount: featuresCovered.size,
    missingFeatures,
    errors,
  };
}

function selectTests(allTests, opts) {
  let filterRegex = null;
  let filterSub = null;
  if (opts.filter) {
    const m = /^\/(.+)\/([gimsuy]*)$/.exec(opts.filter);
    if (m) {
      filterRegex = new RegExp(m[1], m[2] || 'i');
    } else {
      filterSub = opts.filter.toLowerCase();
    }
  }

  return allTests.filter((t) => {
    if (opts.tiers.length > 0 && !opts.tiers.includes(t.tier)) return false;
    if (opts.areas.length > 0 && !opts.areas.some((a) => t.areas.includes(a))) return false;
    if (opts.features.length > 0 && !opts.features.some((f) => t.features.includes(f))) return false;
    if (opts.ids.length > 0 && !opts.ids.includes(t.id)) return false;
    if (filterRegex || filterSub) {
      const hay = `${t.id} ${t.title} ${t.areas.join(' ')} ${t.features.join(' ')}`;
      if (filterRegex && !filterRegex.test(hay)) return false;
      if (filterSub && !hay.toLowerCase().includes(filterSub)) return false;
    }
    return true;
  });
}

async function runSingleTest(test, suiteCtx, defaultTimeoutMs) {
  const testCtx = suiteCtx.createTestScope();
  const timeoutMs = Math.max(test.timeoutMs || 0, defaultTimeoutMs);
  const startMs = Date.now();
  let timer = null;
  let timedOut = false;

  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        killAllActiveSubprocesses('SIGKILL');
        reject(new Error(`Test '${test.id}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      Promise.resolve()
        .then(() => test.run(testCtx))
        .then(resolve, reject);
    });
    return {
      id: test.id,
      tier: test.tier,
      area: test.area,
      areas: test.areas,
      features: test.features,
      title: test.title,
      status: 'PASS',
      durationMs: Date.now() - startMs,
      error: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error && err.stack ? err.stack : '';
    return {
      id: test.id,
      tier: test.tier,
      area: test.area,
      areas: test.areas,
      features: test.features,
      title: test.title,
      status: 'FAIL',
      durationMs: Date.now() - startMs,
      error: msg,
      stack: stack.split('\n').slice(0, 8).join('\n'),
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (timedOut) {
      await closeSharedBrowserRuntime().catch(() => {});
    }
    await testCtx.cleanup();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) {
    console.error(`[run_suite] CLI Error: ${opts.error}`);
    process.exit(2);
  }
  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  // --validate-suite loads ALL 5 tier files strictly
  if (opts.validateSuite) {
    const { loadedByTier, loadErrors } = await loadTierModules(null);
    const report = validateSuite(loadedByTier, loadErrors);
    if (opts.jsonEnabled) {
      const serialized = JSON.stringify(report, null, 2);
      if (opts.jsonPath) {
        fs.mkdirSync(path.dirname(path.resolve(opts.jsonPath)), { recursive: true });
        fs.writeFileSync(opts.jsonPath, serialized + '\n', 'utf8');
      } else {
        console.log(serialized);
      }
    }
    if (!opts.jsonEnabled || opts.jsonPath) {
      console.log(
        `[validate-suite] valid=${report.valid} | totalT1toT4=${report.totalT1toT4} | ` +
          `features=${report.featuresCoveredCount}/${ALL_FEATURES.length} | errors=${report.errors.length}`,
      );
      for (const e of report.errors) {
        console.error(`  [ERROR] ${e}`);
      }
    }
    process.exit(report.valid ? 0 : 2);
  }

  const hasExplicitSelector =
    opts.all ||
    opts.tiers.length > 0 ||
    opts.areas.length > 0 ||
    opts.features.length > 0 ||
    opts.ids.length > 0 ||
    opts.filter !== null ||
    opts.list;

  if (!hasExplicitSelector) {
    console.error('[run_suite] Specify --all, --tier, --area, --feature, --id, --filter, --list, or --validate-suite.');
    printUsage();
    process.exit(2);
  }

  const tiersToLoad = opts.tiers.length > 0 ? opts.tiers : null;
  const { loadedByTier, loadErrors } = await loadTierModules(tiersToLoad);
  if (loadErrors.length > 0) {
    for (const e of loadErrors) {
      console.error(`[run_suite] Load error: ${e}`);
    }
    process.exit(2);
  }

  const allTests = [];
  for (const spec of TIER_SPECS) {
    const arr = loadedByTier.get(spec.tier);
    if (Array.isArray(arr)) allTests.push(...arr);
  }

  const selected = selectTests(allTests, opts);

  if (opts.list) {
    if (opts.jsonEnabled && !opts.jsonPath) {
      console.log(
        JSON.stringify(
          selected.map(({ run: _r, _raw: _rawObj, ...meta }) => meta),
          null,
          2,
        ),
      );
      process.exit(0);
    }
    for (const t of selected) {
      console.log(
        `${t.id.padEnd(11)} | T${t.tier} | ${t.areas.join(',').padEnd(8)} | ${t.features.join(',').padEnd(16)} | ${t.title}`,
      );
    }
    console.log(`\nTotal listed: ${selected.length}`);
    if (opts.jsonEnabled && opts.jsonPath) {
      fs.mkdirSync(path.dirname(path.resolve(opts.jsonPath)), { recursive: true });
      fs.writeFileSync(
        opts.jsonPath,
        JSON.stringify(
          selected.map(({ run: _r, _raw: _rawObj, ...meta }) => meta),
          null,
          2,
        ) + '\n',
        'utf8',
      );
    }
    process.exit(0);
  }

  if (selected.length === 0) {
    console.error('[run_suite] Zero matching tests for the supplied filters.');
    process.exit(2);
  }

  const suiteCtx = new RuntimeContext({
    browserRuntimeProvider: async () => {
      const rt = getSharedBrowserRuntime();
      await rt.ensureStarted();
      return rt;
    },
  });
  process.on('exit', forceKillSharedBrowserRuntimeSync);
  suiteCtx.installSignalHandlers(async () => {
    killAllActiveSubprocesses('SIGKILL');
    await closeSharedBrowserRuntime();
  });

  const suiteStartMs = Date.now();
  const results = [];
  let passed = 0;
  let failed = 0;
  const quietHuman = opts.jsonEnabled && !opts.jsonPath;

  try {
    for (const test of selected) {
      const res = await runSingleTest(test, suiteCtx, opts.timeoutMs);
      results.push(res);
      if (res.status === 'PASS') {
        passed += 1;
        if (!quietHuman) {
          console.log(`PASS  ${res.id.padEnd(11)} (${res.durationMs}ms)  ${res.title}`);
        }
      } else {
        failed += 1;
        if (!quietHuman) {
          console.error(`FAIL  ${res.id.padEnd(11)} (${res.durationMs}ms)  ${res.title}`);
          console.error(`      ${res.error}`);
        }
      }
    }
  } finally {
    killAllActiveSubprocesses('SIGKILL');
    await closeSharedBrowserRuntime().catch(() => {});
    await suiteCtx.cleanupAll().catch(() => {});
    suiteCtx.removeSignalHandlers();
    process.removeListener('exit', forceKillSharedBrowserRuntimeSync);
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed,
    failed,
    durationMs: Date.now() - suiteStartMs,
    results,
  };

  if (opts.jsonEnabled) {
    const serialized = JSON.stringify(summary, null, 2);
    if (opts.jsonPath) {
      fs.mkdirSync(path.dirname(path.resolve(opts.jsonPath)), { recursive: true });
      fs.writeFileSync(opts.jsonPath, serialized + '\n', 'utf8');
    } else {
      console.log(serialized);
    }
  }

  if (!quietHuman) {
    console.log(
      `\n[heirloom_translations E2E] passed=${passed}/${summary.total} | failed=${failed} | duration=${summary.durationMs}ms`,
    );
  }

  process.exit(failed === 0 && summary.total > 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error('[run_suite] Fatal runner error:', err);
  await closeSharedBrowserRuntime().catch(() => {});
  process.exit(2);
});
