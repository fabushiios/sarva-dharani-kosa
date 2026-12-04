# E2E Test Infrastructure (`TEST_INFRA.md`) — Sarva-Dhāraṇī-Kośa (Heirloom-Grade Multilingual Translations)

> **Authoritative E2E Blueprint** for **Sarva-Dhāraṇī-Kośa** (`F20` E2E Testing Track — Heirloom-Grade "传世级、普世级" Multilingual Buddhist Scripture Translations), independently specified against `.agents/teamwork/ORIGINAL_REQUEST.md` and `PROJECT.md` (base commit `main` @ `4402af2`).
> **Coexistence Note**: Legacy E2E suites (`tests/e2e/run-e2e-suite.mjs`, `tests/e2e/tier5-comprehensive/run-e2e.mjs`, and `tests/e2e/merits_and_translations/run_suite.mjs`) remain completely intact and runnable. This document and `tests/e2e/heirloom_translations/` define the authoritative 4-Tier opaque-box E2E suite (**106 tests covering 100% of `F01`–`F19` across all 7 feature areas `A1`–`A7` and all 28 static-DB languages**), plus a Tier 5 hook reserved for M5 Phase 2 adversarial hardening.

---

## 1. Overview, Scope & Opaque-Box Principles

This suite independently validates the complete end-to-end multilingual Buddhist scripture translation system from CBETA source preparation through 28-language GPU-style batch translation, 28-language dhāraṇī phonetics indexing/transliteration, hardened academic QA verification, deterministic ref-collision-safe release packaging, HF CDN staging sync, Cloudflare Edge caching, version-aware browser `CacheStorage`, and heirloom reader UI rendering.

### Five Non-Negotiable Principles
1. **Strictly Opaque-Box & Requirement-Driven**: Every test derives strictly from `ORIGINAL_REQUEST.md` and `PROJECT.md` (`§ Feature Inventory` + `§ Interface Contracts 1–4`). Tests invoke real public CLI entrypoints as subprocesses (`python3 scripts/...`, `python3 colab/run_batch_scripture_translation.py`, `bash scripts/deploy-hf-and-cf.sh`), real HTTP endpoints (ephemeral `127.0.0.1:0` OpenAI-compatible mock server & static CDN server), real public module APIs (`colab/dharani_phonetics.py`, `src/services/translations/scriptureTranslationService.ts`, `functions/hf-cdn/[[path]].js`), and live rendered React components + repo CSS (SSR via `react-dom/server` plus pooled headless Chromium via in-memory `esbuild` bundle). Zero coupling to private `_helper` internals.
2. **100% Self-Contained & Deterministic**: Because `/home/antigravity/.cache/sarva-canon/` does not exist on clean devboxes/CI, tests construct authentic Wave 1 CBETA fixtures derived from real repository XML/corpus texts (`T19n1002`, `T08n0251`, `T13n0412`, `T21n1252a`, `T12n0366`, `T20n1081`, `T19n0976`, `T09n0262`, `T19n1005A`, `T20n1153`) inside per-test `os.tmpdir()` directories. Optional `HEIRLOOM_E2E_CBETA_DIR` / `HEIRLOOM_E2E_TRANSLATIONS_DIR` overrides allow M4/M5 to also audit live built datasets.
3. **Strict Zero Repo Mutation & Cleanup Hygiene**: Every test writes exclusively inside `fs.mkdtempSync(path.join(os.tmpdir(), 'heirloom-e2e-...'))`, cleans up temp directories and closes ephemeral `127.0.0.1:0` servers / pooled Chromium worker in `finally` and on `SIGINT`/`SIGTERM`/`SIGHUP`. Tracked files (`data/`, `public/`, `src/`, `colab/`, `scripts/`) are NEVER modified.
4. **Zero Interference with Existing Repo Tooling**: All JS files under `tests/e2e/heirloom_translations/` use `.mjs` (never `*.test.*` or `*.spec.*`), and the Chromium bridge is named `browser_worker.py` (never `test_*.py`). Therefore `npm test` (`vitest run`), `npm run build` (`tsc -b && vite build`), and `/opt/pipx/bin/pytest` remain 100% unaffected.
5. **Zero Weakened Assertions (Progressive Testability)**: During parallel development while M1, M2, M3, and M4 are in flight, assertions strictly enforce `PROJECT.md` target contracts — NEVER weakened or conditionally skipped to force green on pre-M1–M4 commit `4402af2`. Failing tests on unimplemented contracts provide genuine sensitivity proof; **100% pass across Tiers 1–4 is the mandatory M5 Phase 1 release gate**.

---

## 2. Runtime Prerequisites & Environment Variables

| Tool / Runtime | Required Version / Path | Role in E2E Suite |
|---|---|---|
| **Node.js** | `>= 22.0` (verified `v22.23.5`) | Unified runner (`run_suite.mjs`), native `fetch`, `DecompressionStream('gzip')`, `node:http`, `node:zlib`, `node:assert/strict`. |
| **Python 3** | `>= 3.12` (verified `3.12.16`, `/opt/pyenv/shims/python3`) | Stdlib-only execution of all 4 Python CLIs (`prepare_translation_corpus.py`, `run_batch_scripture_translation.py`, `verify_translations_qa.py`, `package_translations_release.py`) and `colab/dharani_phonetics.py` (zero `pytest` dependency in E2E runner). |
| **tsx / esbuild / react-dom** | Project `node_modules` (`tsx 4.x`, `esbuild`, `react 19`) | Direct live `src/*.ts(x)` loading (`tsx/esm/api` `tsImport`), React SSR (`renderToStaticMarkup`), and one-shot in-memory `esbuild.build({ write: false })` UI bundle. |
| **Playwright Chromium** | Python `playwright` + `/opt/ms-playwright` | Single pooled headless Chromium worker (`lib/browser_worker.py`) for real computed CSS (`white-space: pre-line`, multi-line gāthā height, light/dark themes), interactive `dharaniPhonetics` search, clipboard `复制`, and real `window.caches` upgrade/eviction. |
| **bash & git** | System `bash`, `git` | Offline `scripts/deploy-hf-and-cf.sh --sync-translations-only` verification, offline bare-repo ref-collision probes, read-only `git tag` / `git ls-remote` safety checks. |

### Optional Environment Variables
| Variable | Default | Purpose |
|---|---|---|
| `HEIRLOOM_E2E_TIMEOUT_MS` | `45000` | Per-test timeout in milliseconds. |
| `HEIRLOOM_E2E_CBETA_DIR` | *(unset — uses self-contained fixtures)* | Optional path to full local CBETA `cbeta/` directory for extended corpus checks. |
| `HEIRLOOM_E2E_TRANSLATIONS_DIR` | *(unset — uses self-contained fixtures / live HF CDN)* | Optional path to local v1.1.0 built static translations directory for live parity checks in M4/M5. |
| `HEIRLOOM_E2E_OFFLINE` | `0` | Set to `1` to disallow outbound live HF CDN / remote `git ls-remote` network calls (note: live CDN readiness test `T1-A7-05` then validates `HEIRLOOM_E2E_TRANSLATIONS_DIR` and fails if neither live CDN nor local v1.1.0 dir satisfies v1.1.0 contract — never silently skipped). |

---

## 3. Runner CLI Contract (`tests/e2e/heirloom_translations/run_suite.mjs`)

```bash
# Run complete Tiers 1–4 suite (and Tier 5 once populated in M5 Phase 2)
node tests/e2e/heirloom_translations/run_suite.mjs --all

# Run a single tier sequentially (as invoked in M5 Phase 1: Tiers 1 -> 2 -> 3 -> 4)
node tests/e2e/heirloom_translations/run_suite.mjs --tier 1
node tests/e2e/heirloom_translations/run_suite.mjs --tier 2
node tests/e2e/heirloom_translations/run_suite.mjs --tier 3
node tests/e2e/heirloom_translations/run_suite.mjs --tier 4

# Targeted filters & introspection
node tests/e2e/heirloom_translations/run_suite.mjs --area A3
node tests/e2e/heirloom_translations/run_suite.mjs --feature F15
node tests/e2e/heirloom_translations/run_suite.mjs --id T1-A1-01
node tests/e2e/heirloom_translations/run_suite.mjs --filter "dharani"
node tests/e2e/heirloom_translations/run_suite.mjs --list
node tests/e2e/heirloom_translations/run_suite.mjs --validate-suite
node tests/e2e/heirloom_translations/run_suite.mjs --all --json /tmp/e2e-report.json
```

### Exit Codes
- `0`: All selected tests passed (`total > 0 && failed === 0`), or `--list` / `--validate-suite` succeeded with zero errors.
- `1`: One or more executed tests failed.
- `2`: Invalid CLI flag/argument, zero matching tests, or `--validate-suite` structural/threshold failure.

---

## 4. Directory Layout (`tests/e2e/heirloom_translations/`)

```text
tests/e2e/heirloom_translations/
├── run_suite.mjs                 # Unified CLI runner (--all, --tier 1..5, --area, --feature, --id, --filter, --list, --json, --validate-suite, --timeout)
├── tier1_feature_coverage.mjs    # Tier 1: 42 tests (6 per area A1–A7, isolated happy paths)
├── tier2_boundary_corner.mjs     # Tier 2: 42 tests (6 per area A1–A7, boundary/corner/negative cases)
├── tier3_cross_feature.mjs       # Tier 3: 14 tests (T3-CF-01..14, cross-feature pairwise combinations)
├── tier4_real_world.mjs          # Tier 4: 8 tests  (T4-RW-01..08, full Wave 1 multi-scripture multilingual scenarios)
├── tier5_adversarial.mjs         # Tier 5: empty `export const TIER5_TESTS = [];` hook reserved for M5 Phase 2
└── lib/
    ├── harness.mjs               # RuntimeContext, per-test os.tmpdir() isolation, Python/bash/git subprocess helpers, tar/gzip/sha256 inspection, spy gh/git & stub huggingface_hub builders
    ├── fixtures.mjs              # Authentic Wave 1 CBETA builders (T19n1002, T08n0251, T13n0412, T21n1252a, T12n0366, T20n1081, T19n0976 incl. p[22], T09n0262 Lotus Ch. 26, T19n1005A, T20n1153) + clean 28-language doc factories
    ├── mock_llm_server.mjs       # Ephemeral 127.0.0.1:0 OpenAI-compatible HTTP server (Step 0, Pass 1/2/3 across all 28 langs, provisional dhāraṇī reconstruction, request/param capture, scripted fault injection & crash-after-N)
    ├── mock_cdn_server.mjs       # Ephemeral 127.0.0.1:0 static translation CDN & release bundle server (v1.0.0 -> v1.1.0 hot-swap, HTML SPA trap, mirror failure, request log)
    ├── frontend_runtime.mjs      # tsx/esm/api tsImport (cache-busted), browser-faithful CacheStorage mock (keys() -> Request[]), functions/hf-cdn/[[path]].js onRequest() driver, React SSR helpers, CSS rule inspector
    ├── browser_runtime.mjs       # Lazy one-shot in-memory esbuild bundler (write: false) + pooled JSON-RPC client to browser_worker.py
    └── browser_worker.py         # Pure Python Playwright headless Chromium worker (launched once on demand, torn down in finally/signals; NOT named test_*.py)
```

---

## 5. Seven Feature Areas (`N = 7`), Quantitative Thresholds & `F01`–`F19` Coverage Matrix

- **Formula Floor (`N = 7`)**: `>= 11 * 7 + max(5, 7 / 2) = 82` tests; `>= 5` Tier 1 per area; `>= 5` Tier 2 per area; pairwise Tier 3; `>= 8` Tier 4.
- **Implemented Total**: **`106` tests** (`42 + 42 + 14 + 8`), exceeding every floor by `>= 20%`.

| Area | Feature Area Name | Mapped Features | Tier 1 | Tier 2 | Tier 3 | Tier 4 |
|---|---|---|---:|---:|---:|---:|
| **A1** | Xuanzang Five Untranslatables (`kind==='d'`, unmarked/raw-Latin dhāraṇī, 1:1 `paraIndex`) | `F03, F13, F15, F17` | 6 | 6 | 4 | 4 |
| **A2** | 28-Language Dhāraṇī Phonetics Indexing & Transliteration | `F03, F05, F06` | 6 | 6 | 4 | 4 |
| **A3** | Hardened Heirloom Academic QA Engine CLI (All 28 Languages, Contract 2B) | `F01, F11, F15` | 6 | 6 | 6 | 6 |
| **A4** | Batch Translation CLI via Mock OpenAI HTTP Server (Step 0, 3-Pass, Glossary v3.0, Checkpointing, Routing) | `F01, F02, F03, F04, F07, F08, F09, F10, F11, F12, F14` | 6 | 6 | 7 | 6 |
| **A5** | Corpus Preparation & Safe Packaging CLIs (`prepare_translation_corpus.py`, `package_translations_release.py`, `deploy-hf-and-cf.sh`) | `F13, F18` | 6 | 6 | 3 | 3 |
| **A6** | Frontend Service, Version-Aware `CacheStorage`, Edge TTL, Gāthā Typography & Unmarked Phonetics UI | `F16, F17` | 6 | 6 | 4 | 4 |
| **A7** | Live/Published Release & Safety Invariants (`data/translations-release.json`, non-`v*`, ref-collision, `production` isolation) | `F18, F19` | 6 | 6 | 2 | 2 |
| **Total** | **All 7 Areas / 100% of `F01`–`F19`** | **`F01`–`F19`** | **42** | **42** | **14** | **8** |

*(Note: Tier 3 and Tier 4 column counts per area reflect cross-area participation; unique test counts are 14 in Tier 3 and 8 in Tier 4, totaling **106 unique tests**.)*

---

## 6. Progressive Testability Schedule (Parallel M1–M3 vs Final M5 Gate)

Because milestones M1, M2, and M3 execute concurrently with this E2E Testing Track, and M4 executes GPU production & v1.1.0 publishing afterward:

| Milestone Landed | Expected E2E Convergence |
|---|---|
| **Base `4402af2` (Pre-M1–M4)** | Runner, `--validate-suite`, harness, isolation, and already-landed baseline invariants pass; new M1/M2/M3/M4 contract tests (`F01`–`F19` upgrades & v1.1.0 release checks) **fail cleanly with precise contract diagnostics** — proving non-tautological sensitivity. |
| **After M1** | `A1`, `A2` (F05/F06), `A4` (F01–F04, F07–F12, F14), and `A5` corpus prep (`F13`) turn green. |
| **After M2** | `A3` Hardened Academic QA Engine (`F01`, `F11`, `F15`, Contract 2B) turns green. |
| **After M3** | `A5` Ref-Collision-Safe Release Packager (`F18`) and `A6` Frontend Cache/Edge TTL/Reader UI (`F16`, `F17`) turn green. |
| **After M4** | `A7` Live v1.1.0 Release & HF CDN Readiness (`F19`) turns green. |
| **M5 Phase 1** | `node tests/e2e/heirloom_translations/run_suite.mjs --tier 1` → `--tier 2` → `--tier 3` → `--tier 4` → **`106/106` (100%) PASS**. |
| **M5 Phase 2** | Tier 5 Adversarial Hardening populates `tier5_adversarial.mjs` and passes `--all` 100%. |
