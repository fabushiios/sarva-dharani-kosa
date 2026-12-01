# E2E Test Infrastructure (`TEST_INFRA.md`) — Sarva-Dhāraṇī-Kośa (Tier 5 + Category V Comprehensive Expansion)

> **Authoritative E2E Blueprint** for **Sarva-Dhāraṇī-Kośa** (`F27` E2E Testing Track), independently specified against `.agents/teamwork/ORIGINAL_REQUEST.md` and `PROJECT.md` (base commit `ff3cf78`).
> **Coexistence Note**: The legacy M1–M4 E2E suite (`tests/e2e/run-e2e-suite.mjs`, covering `F1`–`F16` / DB1–DB12) remains completely intact and runnable. This document and `tests/e2e/tier5-comprehensive/` define the authoritative **Tier 5 (DB17–DB30) + Category V Deep Expansion (DB13, DB16, DB14, DB9) + M6 Platform Integration** 4-Tier E2E test suite (**137 tests across 100% of `F1`–`F26`**).

---

## 1. Overview, Scope & Opaque-Box Design Philosophy

This suite verifies the expansion of **Sarva-Dhāraṇī-Kośa** from 16 databases (4,283 entries) to **30 International Buddhist Databases + 3 Base Collections = 33 Database Groups**, spanning:
- **Category I (`DB17`–`DB22`, M1)**: *Sādhanamālā* (312 sādhanas), NGMCP, TITUS + CEToM, Cologne MW/BHS + ITLR + DCS, Gandhari.org (`CKM 268` *Arapacana*), SanskritDocuments.org Buddhist section.
- **Category II (`DB23`–`DB25`, M2)**: SAT Zuzō (20,786 `xywh` annotations) + Digital Hōbōgirin TEI + INBUDS (link-only), Kokusho DB + Kyoto RMDA + Toyo Bunko + Ryukoku Otani (link-only), Tripitaka Koreana (Dongguk KABC 260 esoteric K-scriptures + Lancaster concordance).
- **Category III (`DB26`–`DB28`, M3)**: BDRC/BUDA + OpenPecha/Esukhia Derge Tengyur (`Toh 1108–3785`) & OCR-tagged Nyingma Gyubum (`P000806`; `P000800` excluded), OTDO Dunhuang Old Tibetan (437/438 MSS, `Pt_0366`, 265 IIIF), Lotsawa House parallel Bo–IAST–En.
- **Category IV (`DB29`–`DB30`, M4)**: Silk Road Turfan Sanskrit fragments (93 CC0 SuttaCentral `sf` + GRETIL Turfan + transparent DTA/SWTF gap manifest), SuttaCentral Pali *Paritta* (all 28/28 canonical suttas).
- **Category V (`cat5-db13/16/14/9`, M5)**: Deep expansion of DB13 Kanripo T75–T84 (348 live `bkkbooks/KR6t*` multi-roll), DB16 DSBC uncapped chapters + DharmaMitra paginated + GRETIL TEI, DB14 UTokyo all 525 IIIF v3 MSS + composite `MS 0100`/`MS 0200` & `MS 0004–0007`/`MS 0018` recovery, DB9 rKTs Derge Kangyur Tantra `Toh 360–845`.
- **Platform Integration (M6)**: Additive 30-DB registry & 33-group taxonomy preserving 100% M1–M4/Tier 4 backward compatibility, Manifest v2.0.0 bounded cloud shards (`<= 45 MiB`, mobile parts `<= 12 MiB` raw, CacheStorage `v20`), UI SSR (`DatabaseHubExplorer`/`SidebarFilter`/`Header`), unified search & Obsidian bidirectional wiki-links, dual CORS proxy lockstep (`vite.config.ts` ↔ `functions/source-proxy/[[path]].js`), Vite `manualChunks` & Cloudflare `< 24 MiB` `dist/` guard, Cologne/ITLR lexicon enrichment, and offline Python corpus/RAG loaders (`backend/tts_server.py`, `hf-buddhist-qa-space/rag_corpus.py`).

### Five Non-Negotiable Principles
1. **Strictly Opaque-Box**: Exercises public TS/TSX module exports, compiled `public/corpus/` & `public/data/tier5/` artifacts, Cloudflare Edge Function `onRequest()`, React SSR (`renderToStaticMarkup`), and Python corpus/RAG loaders — zero coupling to private scraper internals.
2. **100% Offline & Deterministic**: Zero outbound live internet fetches; remote-facing transports (`cloudCorpusService.ts`, `functions/source-proxy/[[path]].js`, `hf-buddhist-qa-space/rag_corpus.py`) are exercised offline with local fixture mocks and isolated temp caches (`SARVA_CORPUS_CDN_BASE=http://127.0.0.1:1`).
3. **Zero Root-Vitest / TypeScript Interference**: Root `tsconfig.json` includes only `["src"]`, and root `npx vitest run` defaults to `**/*.{test,spec}.?(c|m)[jt]s?(x)`. All files in `tests/e2e/tier5-comprehensive/` use `.mjs`, `vitest.e2e.config.ts`, and `*.e2e.ts` so root `npx vitest run`, `npx tsc --noEmit -p .`, and `npm run build` are 100% unaffected.
4. **Tamper-Proof `--root=<dir>` / `E2E_PROJECT_ROOT` Isolation**: `ctx.loadTargetModule(rel)` and all filesystem/Python/proxy checks resolve strictly against `ctx.projectRoot` (failing loudly if missing or mutated — never falling back to repo root); `ctx.loadEngineModule(rel)` falls back to repo root ONLY for pure verifier utilities when an external lightweight data-only tamper fixture omits `src/`.
5. **Zero Conditional Assertion Weakening**: Every test declares `baseline: true | false` with **zero** `if (baselineOnly)` branches inside `run(ctx)`. Every `baseline: true` test asserts an invariant that holds both on `ff3cf78` and post-M6; every `baseline: false` test strictly asserts a Tier 5 / Category V / M6 contract that genuinely fails until implemented.

---

## 2. Complete Feature Inventory (`F1`–`F26`, Mapped 1:1 to `ORIGINAL_REQUEST.md` & `PROJECT.md`)

| Feature | Target DB / Module | Milestone | Core Requirement Summary |
|---|---|---|---|
| **F1** | `db17_sadhanamala` | M1 | Complete 312 *Sādhanamālā* sādhanas (Vol. 1–2 incl. #312 *Ṣoḍaśabhuja-Mahākāla*), `&`→`ṃ` & `[...]` apparatus stripped, GOS & `SA00028.001` concordance |
| **F2** | `db18_ngmcp` | M1 | CC0 `INDOLOGY/NGMCP-Descriptive-Catalogue` Buddhist/dhāraṇī MSS with literal Sanskrit excerpts + Hamburg Solr counts (`155,013` / `9,505` / `1,501`) |
| **F3** | `db19_titus_cetom` | M1 | TITUS open `etcs/` Buddhist Skt (incl. 7 Gilgit works) + Khotanese/Sogdian/Tocharian A (`U+02B0` `ʰ` normalized) + CEToM Tocharian B (TITUS `etcc/` 401 recorded) |
| **F4** | `db20_sanskrit_lexicons` | M1 | Cologne `csl-orig` CC-BY-SA-4.0 `bhs` (17,839) & `mw` + Hamburg ITLR (`itlr_20230509.json`, 3,688, `itlr.net/hwid:`) + DCS 13 Buddhist folders (gaps documented) |
| **F5** | `db21_gandhari` | M1 | Gandhari.org `CKM 268` (*Bajaur 5* Arapacana), Bajaur Mahāyāna `CKM 264–270`, BL/Schøyen/CKI invocations, strict `pgd` script isolation |
| **F6** | `db22_sanskritdocuments` | M1 | SanskritDocuments.org `/sanskrit/buddha/` unique `.itx` Buddhist stotras/dhāraṇīs converted ITRANS→IAST, DSBC-deduplicated & Hindu-filtered |
| **F7** | `db23_sat_iconography_hbg` | M2 | SAT Zuzō all 26 IIIF manifests → 3,776 AnnotationLists / 20,786 `xywh` deity/bīja annotations (CC BY-SA 4.0) + SAT Omeka S sets |
| **F8** | `db23_sat_iconography_hbg` | M2 | Digital Hōbōgirin TEI P5 (`hobotei.xml`, CC BY-SA 4.0): 239 dhāraṇī + 968 Taishō `T18–T21` Skt–Zh–Ja–Fr `<bibl>` records (`±`/`°` cleaned) |
| **F9** | `db23_sat_iconography_hbg` | M2 | INBUDS verified exact-diacritic counts (`陀羅尼: 199`, `真言: 765`, etc.) & outbound links ONLY (`partial-license-link-only` respecting JAIBS) |
| **F10** | `db24_jp_iiif_manuscripts` | M2 | Kokusho DB (NIJL) deduplicated `bid` + IIIF 2.0 manifests across `陀羅尼`/`真言`/`悉曇`/`梵字`/`儀軌` |
| **F11** | `db24_jp_iiif_manuscripts` | M2 | Kyoto RMDA (`free-license` IIIF v3 `RB*` MSS) + Toyo Bunko (NII DSR + Omeka S Kanjur) + Ryukoku Otani link-only (`/support2.html`) |
| **F12** | `db25_koryo_tripitaka` | M2 | Dongguk KABC 260 esoteric/dhāraṇī K-scriptures (incl. `K0296`, NFKC, `원주`, Hangul, Lancaster concordance; Haeinsa RITK `104.247.81.99` mirror-accounted) |
| **F13** | `db26_bdrc_openpecha` | M3 | Derge Tengyur Tantra `Toh 1108–3785` (CC0 `tibetan-corpus` + Esukhia) + BDRC enrichment + OCR-tagged `P000806` Gyubum (`P000800` excluded) |
| **F14** | `db27_otdo_dunhuang` | M3 | OTDO 437/438 Dunhuang 7th–12th c. Old Tibetan MSS + 265 Gallica/IDP IIIF links, incl. flagship `Pt_0366` (diplomatic + Tibetan Unicode) |
| **F15** | `db28_lotsawa_house` | M3 | Lotsawa House verbatim `<p class="EnglishMantra">` IAST + parallel Tibetan & English + CC BY-NC 4.0 attribution |
| **F16** | `db29_turfan_silkroad` | M4 | 93 CC0 SuttaCentral `sf` Turfan Sanskrit fragments + GRETIL Turfan Klaus Wille + transparent BBAW DTA & SWTF (`2026–2027`) manifest |
| **F17** | `db30_suttacentral_paritta` | M4 | All 28/28 canonical Pali *Paritta* suttas (`bilara-data` `published` + Bhikkhu Sujato En + `sc-data` Zh), Pali-safe IAST & Siddhaṃ |
| **F18** | `cat5_db13_kanripo_ext` | M5 | Kanripo T75–T84 full multi-roll (`_001.._NNN.yaml`) across 348 live `bkkbooks/KR6t*` repos (incl. `KR6t0109`/`KR6t0413`), baseline DB13 intact |
| **F19** | `cat5_db16_sanskrit_ext` | M5 | DSBC 4-chapter cap removed (`MMK`/`Suv`/`Kv`) + remaining books; DharmaMitra paginated `0..N-1` (`SA_MB_*` segregated); GRETIL TEI 207 works |
| **F20** | `cat5_db14_utokyo_ext` | M5 | All 525 UTokyo IIIF v3 MSS (`CAT5_DB14_FULL_CATALOG_525`), composite `MS 0100`/`MS 0200` bugfix, regex-excluded `MS 0004–0007` & `MS 0018` recovered |
| **F21** | `cat5_db9_rkts_tantra_ext` | M5 | rKTs Derge Kangyur Tantra `Toh 360–845` (`ༀ` `U+0F00` match, zero EWTS leaks), preserving M3 exact `concordanceStats` & 265 Zungdu |
| **F22** | Registry & Taxonomy | M6 | `Tier5DatabaseId` (14), `TIER5_DATABASE_SUMMARIES` (14), `ALL_DATABASES` (30), `DATABASE_CATALOG_LIST` (33), M1–M4 (12) & Tier 4 (16) intact |
| **F23** | Bounded Shards & Manifest v2.0.0 | M6 | `shard-12db.json` DB1–12 only (< 50 MB), bounded `shard-tier4`/`tier5-*`/`cat5-*` (`<= 45 MiB`), mobile parts `<= 12 MiB` raw, `v20` cache, TS + Python dynamic loaders |
| **F24** | UI, Search, Viewers & Wiki-Links | M6 | `DatabaseHubExplorer` (30 DBs, Tier 5), `SidebarFilter` (33), `Header`, `DB_BADGE_MAP`, `collectEntrySources()` own-DB-first, Tier 5 wiki-link seeds |
| **F25** | Proxies, Chunks, Lexicon & Git | M6 | Dual CORS proxy exact Set lockstep, Vite `manualChunks` (`corpus-tier4`/`tier5-*`), `dist/` `< 24 MiB`, Cologne/ITLR lexicon script, `data/raw/tier5/` in `.gitignore` |
| **F26** | Unit & Lossless Bundle Parity | M6 | Lossless JSON↔TS `TIER5_*_JSON_MANIFEST` + `CAT5_JSON_MANIFEST` parity, zero `TODO:`/`FIXME:`, `tsc` & `vite build` & unit suite harmony |

---

## 3. 4-Tier Architecture & 8-File Directory Layout

```text
/home/antigravity/fabushiios/sarva-dharani-kosa/
├── TEST_INFRA.md                                      # Authoritative E2E blueprint & F1–F26 traceability (this file)
├── TEST_READY.md                                      # Published ONLY after Verification Wave forensic audit passes
└── tests/e2e/tier5-comprehensive/                     # 8 files total; 100% isolated from root Vitest & tsc
    ├── harness.mjs                                    # 1. E2EContext (--root / E2E_PROJECT_ROOT), single tsx register(),
    │                                                  #    dual module loaders, memoized shard readers, CORS proxy Set parser,
    │                                                  #    React SSR helper, offline Python checks & golden regex invariants
    ├── tier1-features.mjs                             # 2. Tier 1: Feature Coverage (47 tests across Areas 1A–1F; 3 baseline + 44 Tier 5)
    ├── tier2-boundaries.mjs                           # 3. Tier 2: Boundaries, Hygiene, Sizes & Coverage (46 tests across B1–B8; 24 baseline + 22 Tier 5)
    ├── tier3-cross-feature.mjs                        # 4. Tier 3: Cross-Feature Pairwise Combinations (31 tests: T3-BL-01..06 + T3-CF-01..25)
    ├── tier4-scenarios.mjs                            # 5. Tier 4: Real-World Scholarly Workflows (13 tests: T4-RW-00 + T4-RW-01..12)
    ├── run-e2e.mjs                                    # 6. Primary Node ESM CLI runner (--tier, --baseline-only, --root, --feature, --id, --json, --validate-suite)
    ├── vitest.e2e.config.ts                           # 7. Standalone Vitest config (include: tests/e2e/tier5-comprehensive/**/*.e2e.ts)
    └── suite.e2e.ts                                   # 8. Thin single-source Vitest bridge honoring E2E_TIER / E2E_BASELINE_ONLY / E2E_PROJECT_ROOT
```

---

## 4. Complete `F1`–`F26` Traceability Matrix Across All 4 Tiers (`137` Tests)

| Feature | Tier 1 Test IDs (`47` total; `>= 6`/area) | Tier 2 Test IDs (`46` total; `>= 5`/cat) | Tier 3 Test IDs (`31` total) | Tier 4 Test IDs (`13` total) |
|---|---|---|---|---|
| **F1** | `T1-1A-01, T1-1A-02, T1-1A-08` | `T2-IAST-01, 02, 03, 05; T2-SID-01, 02, 05; T2-UNI-02, 05; T2-PROV-01; T2-LEAK-02, 03; T2-SIZE-03, 04; T2-COV-01` | `T3-CF-01, 02, 06, 07, 09, 10, 11, 22` | `T4-RW-01, 03, 08` |
| **F2** | `T1-1A-01, T1-1A-03, T1-1A-08` | `T2-IAST-01, 03; T2-SID-01; T2-UNI-05; T2-PROV-01; T2-LEAK-02; T2-COV-01` | `T3-CF-01, 02, 06, 09, 10, 11, 22` | `T4-RW-01, 03` |
| **F3** | `T1-1A-01, T1-1A-04, T1-1A-08` | `T2-IAST-01, 02, 03, 05; T2-SID-01, 02, 05; T2-UNI-05; T2-PROV-01; T2-LEAK-02, 03; T2-COV-01, 02, 05` | `T3-CF-03, 06, 10, 11, 22` | `T4-RW-02, 04` |
| **F4** | `T1-1A-01, T1-1A-05, T1-1A-08` | `T2-IAST-03; T2-PROV-01; T2-LEAK-05, 06; T2-COV-01, 03, 05` | `T3-BL-06; T3-CF-05, 11, 22, 23` | `T4-RW-12` |
| **F5** | `T1-1A-01, T1-1A-06, T1-1A-08` | `T2-IAST-02, 03; T2-SID-05; T2-PROV-01, 05; T2-COV-01` | `T3-CF-04, 08, 11, 22` | `T4-RW-05` |
| **F6** | `T1-1A-01, T1-1A-07, T1-1A-08` | `T2-IAST-01, 03; T2-SID-01; T2-UNI-05; T2-PROV-01; T2-LEAK-02, 03; T2-COV-01` | `T3-CF-03, 06, 10, 11, 22` | `T4-RW-04` |
| **F7** | `T1-1B-01, T1-1B-02` | `T2-IAST-03; T2-UNI-02, 05; T2-PROV-01, 03; T2-SIZE-03, 04; T2-COV-01` | `T3-CF-05, 12, 22` | `T4-RW-03, 11` |
| **F8** | `T1-1B-01, T1-1B-03` | `T2-IAST-02, 03; T2-SID-05; T2-UNI-05; T2-PROV-01; T2-COV-01` | `T3-CF-03, 12, 22` | `T4-RW-01, 04, 11` |
| **F9** | `T1-1B-01, T1-1B-04` | `T2-IAST-03; T2-PROV-01, 03; T2-COV-01, 03, 05` | `T3-CF-05, 12, 22` | `T4-RW-11` |
| **F10** | `T1-1B-01, T1-1B-05` | `T2-IAST-03; T2-UNI-05; T2-PROV-01, 03; T2-COV-01` | `T3-CF-05, 12, 22` | `T4-RW-11` |
| **F11** | `T1-1B-01, T1-1B-06` | `T2-IAST-03; T2-UNI-05; T2-PROV-01, 03; T2-COV-01, 03, 05` | `T3-CF-05, 12, 22` | `T4-RW-11` |
| **F12** | `T1-1B-01, T1-1B-07` | `T2-IAST-03; T2-UNI-03, 04, 05; T2-PROV-01, 02; T2-LEAK-04; T2-COV-01, 02, 05` | `T3-CF-01, 03, 07, 09, 12, 22` | `T4-RW-01, 04, 10` |
| **F13** | `T1-1C-01, 02, 03, 07` | `T2-IAST-03; T2-UNI-02, 05; T2-PROV-01, 04; T2-LEAK-01; T2-SIZE-03, 04; T2-COV-01, 04, 05` | `T3-CF-03, 07, 13, 22` | `T4-RW-04, 07` |
| **F14** | `T1-1C-01, 04, 05, 07` | `T2-IAST-03; T2-UNI-05; T2-PROV-01, 04; T2-LEAK-01; T2-COV-01` | `T3-CF-01, 13, 22` | `T4-RW-01, 09` |
| **F15** | `T1-1C-01, 06, 07` | `T2-IAST-01, 03; T2-SID-01; T2-UNI-05; T2-PROV-01; T2-LEAK-01, 02, 05; T2-COV-01` | `T3-CF-01, 02, 07, 10, 13, 22` | `T4-RW-01, 02, 03` |
| **F16** | `T1-1D-01, 02, 03, 06` | `T2-IAST-01, 02, 03; T2-SID-01; T2-UNI-02, 05; T2-PROV-01; T2-LEAK-02, 03; T2-SIZE-03, 04; T2-COV-01, 02, 05` | `T3-CF-05, 14, 22` | `T4-RW-12` |
| **F17** | `T1-1D-01, 04, 05, 06` | `T2-IAST-01, 02, 03, 04; T2-SID-01, 02, 04; T2-UNI-05; T2-PROV-01; T2-LEAK-05, 06; T2-COV-01` | `T3-CF-04, 08, 10, 14, 22, 23` | `T4-RW-06` |
| **F18** | `T1-1E-01, T1-1E-02` | `T2-IAST-03; T2-SID-03; T2-UNI-02, 03, 04, 05; T2-PROV-01, 02; T2-LEAK-04; T2-SIZE-03, 04` | `T3-CF-03, 06, 09, 15, 22` | `T4-RW-02, 11` |
| **F19** | `T1-1E-01, 03, 04` | `T2-IAST-01, 02, 03, 05; T2-SID-01; T2-UNI-05; T2-PROV-01; T2-LEAK-02, 03` | `T3-CF-02, 06, 10, 15, 22` | `T4-RW-03` |
| **F20** | `T1-1E-01, 05, 06` | `T2-IAST-01, 02, 03, 05; T2-SID-01; T2-UNI-05; T2-PROV-01, 03; T2-LEAK-03` | `T3-CF-04, 10, 15, 22` | `T4-RW-02, 07` |
| **F21** | `T1-1E-01, T1-1E-07` | `T2-IAST-01, 02, 03, 05; T2-SID-01; T2-UNI-05; T2-PROV-01; T2-LEAK-01` | `T3-CF-01, 04, 07, 10, 15, 22` | `T4-RW-01, 02, 07` |
| **F22** | `T1-1F-01A, T1-1F-01B` | `T2-UNI-01; T2-PROV-06; T2-QRY-05A, 05, 06; T2-COV-01, 05` | `T3-BL-01; T3-CF-01..05, 18, 25` | `T4-RW-00, 12` |
| **F23** | `T1-1F-02, 03, 04` | `T2-IAST-01; T2-UNI-01, 02, 04; T2-SIZE-01, 02, 03, 05` | `T3-BL-04, 05; T3-CF-17..21, 24` | `T4-RW-00, 06, 12` |
| **F24** | `T1-1F-00B, 06, 07, 08, 09` | `T2-SID-04; T2-QRY-01, 02, 03, 04, 05A, 05` | `T3-BL-01, 02, 03, 06; T3-CF-01..15` | `T4-RW-00..12` |
| **F25** | `T1-1F-00A, 05, 09` | `T2-SIZE-04, 05, 06A, 06` | `T3-BL-03, 04; T3-CF-11..16, 23, 24` | `T4-RW-00, 09..12` |
| **F26** | `T1-1F-00B, 01A, 09` | `T2-IAST-05; T2-SID-02, 03; T2-UNI-01, 03; T2-PROV-06; T2-LEAK-05, 06` | `T3-BL-02, 06; T3-CF-18, 22, 25` | `T4-RW-00, 12` |

---

## 5. Real-World Application Scenarios (Tier 4: `T4-RW-00` + `T4-RW-01`..`T4-RW-12`)

| ID | Baseline | Scholar Persona & End-to-End Multi-Step Workflow |
|---|---|---|
| `T4-RW-00` | `true` | **Baseline Flagship Workflow** — *Uṣṇīṣavijayā* + *Tārā* + *Arapacana* end-to-end across compiled shards, dual Siddhaṃ engines, Obsidian wiki-links, `collectEntrySources`, `DatabaseHubExplorer` SSR & dual CORS proxy lockstep |
| `T4-RW-01` | `false` | **Comparative Philologist** — *Uṣṇīṣavijayā* cross-canonical study across Curated, Fangshan, DB13, DB16, DB9, NGMCP, OTDO `Pt_0366`, Lotsawa, Koryŏ & Hōbōgirin T19 |
| `T4-RW-02` | `false` | **Silk Road Manuscript Specialist** — *Aparimitāyuḥ* trail uniting Cat V UTokyo `MS 0004–0007` (regex fix), TITUS, Lotsawa, rKTs & Cat V Kanripo |
| `T4-RW-03` | `false` | **Vajrayāna Ritualist** — *Tārā* comparative sādhana & praise study across Sādhanamālā, Lotsawa, NGMCP, Cat V DB16 & SAT Zuzō (`xywh` crops) + `T20n1108A` wiki-links |
| `T4-RW-04` | `false` | **Transmission Historian** — *Avalokiteśvara / Hayagrīva / Ekādaśamukha* Gilgit-to-East-Asia lineage (TITUS `U+02B0` clean, SanskritDocuments deduped, Tengyur, Koryŏ, Hōbōgirin, `T20n1070`) |
| `T4-RW-05` | `false` | **Early Buddhist Epigrapher** — *Arapacana* early Gāndhārī `CKM 268` (*Bajaur 5*) & strict `pgd` diacritic script-isolation verification |
| `T4-RW-06` | `false` | **Theravāda Liturgist** — *Ratana* (`kp6`/`snp2.1`) & *Karaṇīya Mettā* (`kp9`/`snp1.8`) 28/28 canonical Pali *Paritta* recitation, Sujato En + Zh & Pali-safe NotoSansSiddham |
| `T4-RW-07` | `false` | **Tibetan Tantric Scholar** — *Kālacakra* composite manuscript (`MS 0100`/`MS 0200`, 525-MSS catalog), Kangyur Tantra `Toh 360–845` (`U+0F00`) & Tengyur `Toh 1108–3785` (`P000800` excluded) |
| `T4-RW-08` | `false` | **Vajrayāna Textual Critic** — *Sādhanamālā* complete 312-sādhana audit (#1 through #312 *Ṣoḍaśabhuja-Mahākāla*), zero `&`/`[...]`/copyright/placeholder glosses |
| `T4-RW-09` | `false` | **Dunhuang Tibetologist** — Old Tibetan `Pt_0366` diplomatic + Unicode witness, zero EWTS/fabricated Sanskrit, Gallica/IDP IIIF & `otdo.aa-ken.jp` proxy |
| `T4-RW-10` | `false` | **Korean Buddhist Canon Scholar** — `K0296` Tripitaka Koreana woodblock NFKC, `원주`/Hangul phonetics, Lancaster concordance wiki-link & Haeinsa RITK mirror accounting |
| `T4-RW-11` | `false` | **Japanese Mikkyō & Iconography Researcher** — Kanripo T75–T84 multi-roll + SAT Zuzō 20k + Hōbōgirin + Kokusho/Kyoto RMDA/Toyo Bunko + license-respecting INBUDS/Ryukoku |
| `T4-RW-12` | `false` | **Silk Road Philologist & Release Auditor** — Turfan `sf` + DTA/SWTF manifest, Cologne/ITLR lexicons, 30-DB UI SSR, Manifest v2.0.0, CacheStorage `v20`, Python parity & Cloudflare `< 24 MiB` `dist/` release gate |

---

## 6. Data Hygiene, Provenance & File-Size Golden Invariants Reference

Defined authoritatively in `tests/e2e/tier5-comprehensive/harness.mjs`:

### Philological & Unicode Regexes
- **`VALID_IAST_VERSE_RE`**: `/^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/`
- **`NOTO_SANS_SIDDHAM_VALID_RE`**: `/^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u` (92 valid NotoSansSiddham codepoints, verified via **BOTH** `iastToSiddham` in `src/core/sanskrit/transliterator.ts` AND `iastToSiddhamUnicode` in `src/core/transliterator.ts`)
- **Non-Redundancy Proof (`T2-SID-05`)**: Because `iastToSiddham()` silently drops unrecognized glyphs (`"oṃ bhṛ&"` → `"𑖌𑖽 𑖥𑖴"`, `"bodʰi"` → `"𑖤𑖺𑖟𑖿 𑖂"`), `NOTO_SANS_SIDDHAM_VALID_RE` alone is insufficient; Tier 2 enforces `VALID_IAST_VERSE_RE` + `TIER5_CORRUPT_GLYPH_RE` (`/[&ʰ±°ṁṀḻġņç।॥0-9\[\]{}<>\/\\áàâäéèêëíìîïóòôöúùûüÁÀÂÄÉÈÊËÍÌÎÏÓÒÔÖÚÙÛÜ]|[\u0331\u0301]/`) on raw `verse.iast` alongside both Siddhaṃ engines.
- **Unicode Purity**: Zero `LONE_SURROGATE_RE`, zero `PUA_RE` (`U+E000..U+F8FF` & supplementary PUA), zero `BMP_COMPAT_RE` (`U+F900..U+FAFF`), zero `UNRESOLVED_GAIJI_RE` (`#CB/#SD/#RJ`), zero `RAW_HTML_TAG_RE`, zero `\u00AD` soft-hyphens or `\uFEFF` BOM.
- **Contamination & Placeholder Barriers**: Zero `TIBETAN_EWTS_LEAK_RE`, zero `ENGLISH_GERMAN_LEAK_RE`, zero `ENCODING_SIGLUM_LEAK_RE`, zero `BOILERPLATE_URL_JS_RE`, zero `BANNED_GENERIC_FALLBACK_RE`, zero `FANQIE_TONE_LEAK_RE` (both simplified & traditional tone markers), zero `isProvenancePlaceholderMeaning` / `TIER5_PROVENANCE_PLACEHOLDER_RE`, zero `'契入本尊三昧总持'` or `'梵音詞節'`.
- **Provenance ID Gate**: Every Tier 5 / Cat V `verse.id` MUST match `/^db\d+-/` so `fieldProvenance.ts:1235` strictly enforces explicit `fieldSources` (`'db-original' | 'derived-reference' | 'mixed'`).

### Hard File-Size Ceilings (`BYTE_LIMITS`)
| Artifact Scope | Hard Ceiling | Rationale |
|---|---|---|
| `public/data/tier5/*.json` | **< 18 MiB** (`18,874,368` B) | Auto-part split threshold (`PROJECT.md:192`) |
| `public/data/**` | **< 20 MiB** (`20,971,520` B) | Hard guard well below Cloudflare 24 MiB deletion |
| `src/data/generated/{tier5*,category5*}.ts` | **< 18 MiB** (`18,874,368` B) | Prevents `tsc`/Rollup OOM and > 24 MiB JS chunks |
| `public/corpus/*` (all except `shard-12db.json`) | **<= 45 MiB** (`47,185,920` B) | Below GitHub 50 MB warning & 100 MB hard reject |
| `public/corpus/shard-12db.json` | **<= 47 MiB** (`< 50,000,000` B) | DB1–DB12 ONLY (~45.15 MiB, strictly < GitHub 50 MB warning) |
| `public/corpus/*-p[0-9]*.json.gz` (raw) | **<= 12 MiB** (`12,582,912` B) | Mobile Chrome low-RAM GC budget |
| `public/corpus/search-index-v1.json` | **<= 35 MiB** (`36,700,160` B) | Raw search index ceiling (or `.json.gz`) |
| `dist/**` (every file recursively) | **< 24 MiB** (`25,165,824` B) | `scripts/deploy-cf-prod.sh:47` deletes any `dist/` file > 24 MiB |

---

## 7. CLI Commands, Coverage Thresholds, Known Baseline Bug & Challenger Tamper Hooks

### Primary CLI Commands (`run-e2e.mjs`)
| Command | Purpose | Exit Code |
|---|---|---|
| `node tests/e2e/tier5-comprehensive/run-e2e.mjs --validate-suite --json` | Static structural, `F1`–`F26` 4-tier coverage, area-floor, offline-only & anti-stub audit | `0` iff valid, else `2` |
| `node tests/e2e/tier5-comprehensive/run-e2e.mjs --baseline-only` | Executes all 34 `baseline: true` regression locks across Tiers 1–4 | `0` on commit `ff3cf78` & post-M6 |
| `node tests/e2e/tier5-comprehensive/run-e2e.mjs --tier=1 [--json]` | Tier 1: Feature Coverage (`47` tests) | `0` iff 100% pass, else `1` |
| `node tests/e2e/tier5-comprehensive/run-e2e.mjs --tier=2 [--json]` | Tier 2: Boundaries, Hygiene, Sizes & Coverage (`46` tests) | `0` iff 100% pass, else `1` |
| `node tests/e2e/tier5-comprehensive/run-e2e.mjs --tier=3 [--json]` | Tier 3: Cross-Feature Pairwise Combinations (`31` tests) | `0` iff 100% pass, else `1` |
| `node tests/e2e/tier5-comprehensive/run-e2e.mjs --tier=4 [--json]` | Tier 4: Real-World Scholarly Workflows (`13` tests) | `0` iff 100% pass, else `1` |
| `node tests/e2e/tier5-comprehensive/run-e2e.mjs --tier=all [--json]` | Full 4-Tier Gate (`137` tests) — Milestone M7 Phase 1 pass gate | `0` iff 100% pass, else `1` |
| `node tests/e2e/tier5-comprehensive/run-e2e.mjs --feature=F17` | Run all Tiers 1–4 tests mapped to a specific feature (`F1`–`F26`) | `0` iff 100% pass, else `1` |
| `node tests/e2e/tier5-comprehensive/run-e2e.mjs --id=T2-QRY-05 --json` | Execute single test case by exact ID | `0` iff pass, else `1` |

### Isolated Vitest Runner (Single Source of Truth)
```bash
# Baseline-only via Vitest (expected exit 0 on base commit ff3cf78)
E2E_BASELINE_ONLY=1 npx vitest run --config tests/e2e/tier5-comprehensive/vitest.e2e.config.ts

# Full 4-Tier E2E via Vitest (expected exit 0 post-M6)
npx vitest run --config tests/e2e/tier5-comprehensive/vitest.e2e.config.ts

# Filter by tier or external tamper root
E2E_TIER=3 E2E_PROJECT_ROOT=/tmp/tamper-root npx vitest run --config tests/e2e/tier5-comprehensive/vitest.e2e.config.ts
```

### Coverage Thresholds Enforced by `--validate-suite`
- **Unique IDs**, descriptive titles (`>= 8` chars), real assertion calls in every `run(ctx)`, zero stubs (`assert(true)`, `expect(true).toBe(true)`, `.skip`, `baselineOnly` conditionals), and zero direct outbound HTTP calls.
- **100% `F1`–`F26` feature coverage** in **every single tier** (Tier 1: `26/26`, Tier 2: `26/26`, Tier 3: `26/26`, Tier 4: `26/26`).
- **Area & Tier Floors**: `>= 5` tests in every Tier 1 area (`1A`..`1F`), `>= 5` tests in every Tier 2 category (`B1`..`B8`), `>= 20` Tier 3 tests (`31`), `>= 10` Tier 4 scenarios (`13`).

### Known Baseline Bug Caught by `T2-QRY-05`
On base commit `ff3cf78`, `src/services/tier1CorpusService.ts:110` indexes plain object literal `TIER1_ID_ALIASES[key]` without `Object.prototype.hasOwnProperty.call(...)`. Consequently, `resolveDatabaseId('__proto__')` returns `Object.prototype` and `resolveDatabaseId('constructor')` returns `[Function: Object]` instead of `null`. `T2-QRY-05` (`baseline: false`) strictly gates this fix for M6/M7 without blocking `--baseline-only` health checks (while `T2-QRY-05A` verifies safe invalid-ID rejection on baseline).

### Challenger Tamper-Verification Hooks (`--root=<dir>`)
Challengers can construct an isolated `mktemp -d` copy and inject synthetic faults without touching the workspace:
```bash
TMP=$(mktemp -d)
cp -r public vite.config.ts functions backend hf-buddhist-qa-space .gitignore "$TMP/"
# Optional: if copying src/components/*.tsx for TSX SSR tamper tests, symlink node_modules
# so Node ESM resolves `react` and `lucide-react` from the isolated temp root:
ln -s /home/antigravity/fabushiios/sarva-dharani-kosa/node_modules "$TMP/node_modules"

# Example tamper mutations (each MUST cause an immediate non-zero FAIL):
# 1. Remove 1 host from $TMP/functions/source-proxy/[[path]].js   -> T1-1F-00A & T3-BL-03 FAIL
# 2. Mutate rawBytes in $TMP/public/corpus/manifest.json           -> T3-BL-04 FAIL
# 3. Inject a PUA char U+E001 into $TMP/public/corpus/shard-curated.json -> T2-UNI-01 FAIL
# 4. Inject a corrupt '&' into verse.iast in shard-curated.json    -> T2-IAST-01 FAIL
# 5. Drop a shard file in $TMP/public/corpus/                      -> T3-BL-05 (Python) FAIL
node tests/e2e/tier5-comprehensive/run-e2e.mjs --root="$TMP" --baseline-only --json
rm -rf "$TMP"
```
