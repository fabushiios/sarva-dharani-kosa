/**
 * tests/e2e/tier5-comprehensive/suite.e2e.ts
 *
 * Thin single-source-of-truth Vitest bridge executing the exact same TIER1..TIER4 definitions
 * used by `run-e2e.mjs`.
 *
 * Supported Environment Variables:
 *   E2E_TIER          = "1" | "2" | "3" | "4" | "all" (default: "all")
 *   E2E_BASELINE_ONLY = "1" | "true" (filter strictly to baseline:true tests)
 *   E2E_PROJECT_ROOT  = "/abs/path/to/root" (tamper-isolated target project root)
 *   E2E_FEATURE       = "F1".."F26"
 *   E2E_TEST_ID       = "<exact test ID>"
 */

import { describe, it } from 'vitest';
import { createE2EContext, resolveProjectRoot } from './harness.mjs';
import { TIER1_TESTS } from './tier1-features.mjs';
import { TIER2_TESTS } from './tier2-boundaries.mjs';
import { TIER3_TESTS } from './tier3-cross-feature.mjs';
import { TIER4_TESTS } from './tier4-scenarios.mjs';

interface E2ETestCase {
  id: string;
  tier: 1 | 2 | 3 | 4;
  features: string[];
  baseline: boolean;
  title: string;
  run: (ctx: ReturnType<typeof createE2EContext>) => Promise<void> | void;
}

const rawTier = (process.env.E2E_TIER || 'all').trim().toLowerCase();
const baselineOnly =
  process.env.E2E_BASELINE_ONLY === '1' ||
  (process.env.E2E_BASELINE_ONLY || '').trim().toLowerCase() === 'true';
const featureFilter = (process.env.E2E_FEATURE || '').trim().toUpperCase();
const idFilter = (process.env.E2E_TEST_ID || '').trim();

const ctx = createE2EContext({
  projectRoot: resolveProjectRoot(process.env.E2E_PROJECT_ROOT),
});

const TIER_GROUPS: Array<{ tierNum: number; name: string; tests: E2ETestCase[] }> = [
  { tierNum: 1, name: 'Tier 1 — Feature Coverage (F1–F26)', tests: TIER1_TESTS as E2ETestCase[] },
  { tierNum: 2, name: 'Tier 2 — Boundaries, Data Hygiene, Sizes & Coverage Manifest', tests: TIER2_TESTS as E2ETestCase[] },
  { tierNum: 3, name: 'Tier 3 — Cross-Feature Pairwise Combinations', tests: TIER3_TESTS as E2ETestCase[] },
  { tierNum: 4, name: 'Tier 4 — Real-World Scholarly Workflows', tests: TIER4_TESTS as E2ETestCase[] },
];

for (const group of TIER_GROUPS) {
  if (rawTier !== 'all' && Number(rawTier) !== group.tierNum) {
    continue;
  }
  const filtered = group.tests.filter((t) => {
    if (baselineOnly && !t.baseline) return false;
    if (featureFilter && !t.features.includes(featureFilter)) return false;
    if (idFilter && t.id !== idFilter) return false;
    return true;
  });
  if (filtered.length === 0) continue;

  describe(group.name, () => {
    for (const tc of filtered) {
      it(`${tc.id} [${tc.baseline ? 'baseline' : 'tier5'}]: ${tc.title}`, async () => {
        await tc.run(ctx);
      });
    }
  });
}
