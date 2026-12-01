# Project: Sarva-Dhāraṇī-Kośa — Comprehensive Global Database Expansion (Tier 5 + Category V Deepening)

> **Single Source of Truth** synthesized from Step 0 Survey (`survey_codebase_1`, `survey_sources_west_2`, `survey_sources_east_3`) against `.agents/teamwork/ORIGINAL_REQUEST.md` at base commit `ff3cf78`.

---

# Project: Sarva-Dhāraṇī-Kośa — Authoritative Merit Extraction, Academic Multilingual Scripture Translations & Staging Deployment

> **Single Source of Truth** maintained by the Top-Level Project Orchestrator (`teamwork_preview_orchestrator_r1`).
> **Original User Request**: `/home/antigravity/fabushiios/sarva-dharani-kosa/.agents/teamwork/ORIGINAL_REQUEST.md`
> **User Screenshot Reference**: `/home/antigravity/image.png`
> **Branch / Deployment Policy**: Staging ONLY (`main` -> `.github/workflows/deploy-hf.yml` -> `https://bhrum108-sarva-dharani-kosa.static.hf.space`). **NEVER touch `production` branch (`sarvakosa.com`) or create `v*` git tags.**

---

## Architecture

### System Overview & Data Flow
`/home/antigravity/fabushiios/sarva-dharani-kosa` is a React 19 + TypeScript 5.6 + Vite 6 + Vitest 2.1 platform currently uniting 16 databases (DB1–DB12 canonical + Tier 4 DB13–DB16) + 3 base collections (`curated_core`, `cbeta_canon`, `gretil_canon`) = 4,283 entries.

This expansion adds **14 new Tier 5 databases (`db17_*`–`db30_*`, covering Categories I–IV)** and **deeply expands the 4 partially-ingested databases (Category V: DB13, DB16, DB14, DB9)**, bringing the platform to **30 International Buddhist Databases + 3 Base Collections = 33 Database Groups**, with bounded cloud shards, full UI/viewer/search/proxy/Obsidian integration, and 100% backward compatibility with existing M1–M4 and Tier 4 contracts.

```
Remote Primary Sources (GitHub CC0/CC-BY-SA, IIIF, TEI XML, REST JSON, HTML)
  │  scripts/fetch-tier5-{sanskrit,eastasia,tibetan,silkroad-pali}.mjs
  │  scripts/fetch-category5-deep-expansion.mjs
  ▼
1. Local Raw Cache (gitignored):  data/raw/tier5/{sanskrit,eastasia,tibetan,silkroad_pali,cat5}/
2. Compiled Database JSONs:       public/data/tier5/*.json   (STRICTLY < 18 MiB per file; auto-part split!)
3. Lossless TS Projections:       src/data/generated/tier5{Sanskrit,EastAsia,Tibetan,SilkRoadPali}Databases.ts
                                  src/data/generated/category5DeepExpansion.ts (split per-DB if needed)
4. Unified DharaniEntry Adapters: src/data/kosa-corpus/tier5-{sanskrit,eastasia,tibetan,silkroad-pali}-adapter.ts
                                  src/data/kosa-corpus/category5-deep-expansion-adapter.ts
  ▼
5. Central Integration (M6):      src/types/corpus.ts, src/data/unifiedCorpusRegistry.ts,
                                  src/core/databases/databaseCatalog.ts, src/data/index.ts,
                                  UI/Search/Viewer/Obsidian/Dual CORS Proxy/Lexicon
  ▼
6. Bounded Cloud Shards (M6):     scripts/build_cloud_corpus_shards.ts -> public/corpus/manifest.json (v2.0.0)
                                  - shard-12db.json (DB1-DB12 ONLY = 45.13 MiB < 50 MB GitHub warning!)
                                  - shard-tier4.json (+ .gz + <=12 MiB mobile .json.gz sub-shards)
                                  - shard-tier5-{sanskrit,eastasia,tibetan,silkroad-pali}.json (+ auto-split @ 35 MiB)
                                  - shard-cat5-expansion.json (+ auto-split @ 35 MiB)
                                  - HARD FAIL if any public/corpus/* file > 45 MiB or any public/data/** file > 20 MiB
```

---

### System Overview & Root-Cause Summary (from Step 0 Survey)
1. **Merit Extraction Overhaul (`MERIT-SPEC v2.0`)**:
   - **Root cause of `/home/antigravity/image.png`**: On `T20n1153` (`mahapratisara-mahavidyarajni-complete`), `prepare_merits_candidates.py` routed to GRETIL Sanskrit instead of CBETA Chinese, `run_dual_model_merits.py` emitted only **1** scalar `evidenceQuote` mis-tagged as `T20n1153`, so frontend `meritHighlighter.ts` fell back to `findHeuristicMeritSentences()` — matching `无量无边` and `供养+成就/解脱` across `序品` Nidāna assembly roll-calls (`#1–#6` in screenshot) and mantra lines (`#25`). Across the corpus, `merits-index-v1.json.gz` also had `464` synthetic `verse-meaning` quotes (`paraIndex=-1`), `171` unverified CBETA quotes due to missing Trad↔Simp folding, `33` Vinaya/Abhidharma/Yulu genre leaks, Ming Yongle `御製序` & post-fascicle `回向偈` leakage, and `665` missing Tier-4 (`DB13–DB16`) entries.
   - **Target Architecture**:
     - Offline full-scripture section-aware (`三分科經` + paratext gate) multi-quote extraction (`evidenceQuotes[]` array) on Colab G4 (`RTX PRO 6000 Blackwell 96 GB`) enforcing the `Condition × Benefit` Dual-Predicate Gate and 10-Class Exclusion Taxonomy (`EXC-01`..`EXC-10`), validated against the 7-scripture Gold-Standard Benchmark (`T20n1153`, `T19n0967`, `T20n1060`, `T14n0450`, `T08n0235`, `T13n0412`, `T09n0262`).
     - Zero-heuristic frontend rendering: `原典功德利益原句汇总` renders **strictly** LLM-extracted, verbatim-verified `evidenceQuotes[]` matching the active source ID & language; `findHeuristicMeritSentences()` and blind `0..160` char fallback are removed; `MERITS_CACHE_BUCKET` bumped to `v2` (evicting stale `v1`).
2. **Academic Vernacular Chinese (`白话文`) & Multilingual Scripture Translation Architecture (100% Static Pre-Built Database on HF Model Hub CDN — NO Live Runtime Translation)**:
   - **User Steering Directive (`2026-12-01T11:26:00Z`)**: Zero GPU compute spent on multi-model pilot bake-offs (`别拿算力去跑分`); NO live/on-demand runtime translation API (`不要实时，而是批量翻译出来做成数据库`); unified end-to-end verification once all databases & UI are assembled (`最后再统一验证`).
   - **Pre-Built Static Database on HF Model Hub CDN (`bhrum108/sarva-dharani-kosa-tts/translations/<lang>/<col>/<id>.json.gz` + `translations/manifest.json.gz`)**:
     - Generated offline in batch on Colab G4 using the single best open-source model per task selected directly from Survey research (NO multi-model bake-off!):
       - **Merits v2 (`M1`)**: Single best Chinese/CBETA model (`unsloth/GLM-4.5-Air-GGUF:UD-Q4_K_XL` or `unsloth/Qwen3.8-Flash-Next-GGUF:UD-Q4_K_XL`) + `christian-steinert/mitra-qwen35-it-GGUF:Q8_0` for Sanskrit/Tibetan -> straight into full 9,300-entry batch run.
       - **Vernacular Chinese (`zh-modern` / 白话文, `M3`)**: Single strongest model (`unsloth/Qwen3.8-Flash-Next-GGUF:UD-Q4_K_XL` / `primitive-ai/Qwen3.8-Flash-Next-NVFP4` or `unsloth/GLM-4.5-Air-GGUF:UD-Q4_K_XL`) following Xuanzang `五不翻` + academic standards, 1:1 `paraIndex`-aligned, verbatim dhāraṇī preservation.
       - **World Languages (`27` languages, `M3`)**: **`buddhist-nlp/mitra-qwen35-translate`** (9B BF16, WMT 2026 Buddhist SOTA) for scholarly English (`en`) anchor + **`tencent/Hy-MT3-30B-A3B-FP8`** (Nov 2026 SOTA 102-language 30B-A3B MoE, ~1,200–2,200 tok/s batched, IFMTBench 86.66 glossary+delimiter fidelity, `-74%` omissions; fallback `Qwen3.5-122B-A10B-UD-Q4_K_XL` only if wheel incompatible) using Dual-Source (`Classical + Verified Vernacular + MITRA English + Buddhist Glossary`) prompting across all 27 world languages (`en`, `ja`, `ko`, `vi`, `th`, `bo`, `my`, `si`, `km`, `lo`, `hi`, `mn`, `ne`, `ta`, `fr`, `de`, `es`, `pt`, `it`, `ru`, `ar`, `id`, `ms`, `nl`, `pl`, `tr`, `uk`).
     - Synced to HF Model Hub CDN via Staging CI (`data/translations-release.json` -> non-`v*` release/archive -> `HfApi.upload_folder` using `secrets.HF_TOKEN`) — **ZERO `.git` bloat and ZERO 1 GB Static Space bloat**.
   - **Unified Language Switcher UI**: Prominent, searchable, grouped Language Switcher button in **both** `InlineOriginalTextPanel.tsx` (used in `DharaniReader`, `OriginalFullTextModal`, `TaishoCanonExplorer`) and `CanonLibrary.tsx` (`CanonTextView`), loading purely from the static pre-built database (`manifest.json.gz` + per-scripture `.json.gz` + `CacheStorage` `sarva-scripture-translations-v1`) + instant client-side `lzh-Hans`, offering **30 display modes** (`原典原文`, `原典简体`, `现代汉语白话文`, + 14 Tier-1 Buddhist/global + 13 Tier-2 global languages), optional bilingual side-by-side/interlinear mode, proper `lang` & RTL `dir="rtl"` attributes, `localStorage` persistence, and honest empty/not-yet-indexed notice for scriptures outside the pre-built batch (ZERO live runtime translation calls!).
3. **Static Space Health**: Fix `scripts/deploy-hf-and-cf.sh` `upload_folder` with `delete_patterns` to prune `633` stale Vite chunks + legacy `41 MB` `shard-12db.json`, reclaiming ~240 MB of the 1 GB HF Static Space cap.

### Code Layout
- `src/types/` — `corpus.ts` (`DatabaseId` [12], `Tier4DatabaseId` [4], additive `Tier5DatabaseId` [14], `AnyDatabaseId`, `ExtendedDatabaseMetadataSummary`), `kosaTypes.ts` (`DharaniEntry`, `FieldOrigin`)
- `src/data/` — `index.ts` (`BUILTIN_DHARANI_CORPUS`), `unifiedCorpusRegistry.ts` (`UNIFIED_12_DATABASES` [12], `ALL_16_DATABASES` [16], additive `TIER5_DATABASE_SUMMARIES` [14], `ALL_DATABASES` [30]), `generated/`, `kosa-corpus/`
- `src/core/` — `databases/databaseCatalog.ts`, `provenance/fieldProvenance.ts`, `sanskrit/{transliterator,phoneticMapper,sanskritLexicon}.ts`, `search/searchEngine.ts`, `sources/entrySources.ts`, `links/mantraWikiLinkEngine.ts`
- `src/services/` — `corpus/cloudCorpusService.ts` (`CORPUS_CACHE_BUCKET = 'sarva-dharani-corpus-v20'`), `sources/universalSourceService.ts`
- `src/components/` — `DatabaseHubExplorer.tsx`, `layout/{SidebarFilter,Header}.tsx`, `search/CbetaSearchResultsView.tsx`, `reader/{InlineOriginalTextPanel,DharaniReader}.tsx`
- `functions/source-proxy/[[path]].js` & `vite.config.ts` — Dual-synced CORS proxy host allowlists & Vite `manualChunks`
- `backend/tts_server.py` & `hf-buddhist-qa-space/rag_corpus.py` — Manifest-driven Python corpus loaders
- `scripts/` — Ingestion (`fetch-tier5-*.mjs`, `fetch-category5-deep-expansion.mjs`), shard compiler (`build_cloud_corpus_shards.ts`), lexicon (`build_sanskrit_lexicon.py`), deployment (`deploy-hf-and-cf.sh`, `deploy-cf-prod.sh`)
- `public/data/tier5/` — Compiled Tier 5 & Category V deep-expansion JSONs (each strictly < 18 MiB; Cloudflare Pages deletes any `dist/` file > 24 MiB)
- `public/corpus/` — Compiled shards + `.gz` + mobile sub-shards + `manifest.json` (each strictly <= 45 MiB; GitHub warns at 50 MB and hard-rejects at 100 MB)
- `tests/unit/` — Vitest suites (existing 26 suites + per-milestone Tier 5 / Category V suites)
- `tests/e2e/tier5-comprehensive/` — Independent opaque-box E2E test suite (owned exclusively by E2E Testing Track)

### Non-Negotiable Data Hygiene & Provenance Invariants (MUST Hold for Every Emitted Record)
1. **Strict IAST Character Set**: Every non-empty `verse.iast` MUST match `/^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/`. Zero digits, brackets, slashes, `ṁ`, `ḻ`, `ġ`, `ņ`, `ç`, `ʰ` (`U+02B0`), `&`, `±`, `°`, Devanāgarī `।॥`, or Latin acute/circumflex accents.
2. **NotoSansSiddham 92-Codepoint Purity**: For every non-empty `verse.iast`, BOTH `iastToSiddham(v.iast)` and `iastToSiddhamUnicode(v.iast)` MUST match `/^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u`.
3. **Zero PUA, Lone Surrogates, BMP Compatibility Ideographs, Unresolved Gaiji**: Strip/NFKC-normalize `[\uF900-\uFAFF]`, zero `[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]`, zero lone UTF-16 surrogates, zero `#CB/#SD/#RJ` tags across ALL string fields.
4. **Zero Fabricated Sanskrit & Strict Provenance Separation**:
   - Every Tier 5 verse ID MUST begin with `db<N>-` (e.g., `db17-...`, `db25-...`) so `fieldProvenance.ts` enforces strict `fieldSources` checks.
   - Non-Sanskrit texts (Classical Chinese Kanripo/Koryŏ, Japanese catalogs/SAT Zuzō/IIIF indices, pure Tibetan/Old Tibetan without verified Sanskrit, Gāndhārī Prakrit diplomatic texts with non-IAST marks, OCR-only witnesses) MUST NEVER fabricate `iast`! Emit authentic script text in `classicalTranslitZh` / `tibetanText` / `diplomaticText` / `witnessSummary` with `iast: ''` or `verses: []` and accurate `fieldSources` (`'db-original'` vs `'derived-reference'`).
   - Zero Tibetan EWTS leaks (`ye ṅharmā`, `sarba`, `bidyā`, `badzra`, `oM`, `hU~M`) in `verse.iast`.
   - Zero English/German prose leaks, boilerplate/URL/JS leaks, encoding/siglum leaks (`.t`/`.d`/`~n`/`^n`/`+a`/`[A-Z]{2,}`), or banned generic fallback mantras.
   - Zero fanqie/tone commentary leaks (`[（(][^）)]*(?:切|反|去声|上声|平声|入声)[）)]`) in `classicalTranslitZh`.
5. **Zero Placeholder Glosses or Provenance-Only Verse Translations**: Every non-empty verse MUST pass `!isProvenancePlaceholderMeaning(v.meaningZh)` and `!isProvenancePlaceholderMeaning(v.meaningEn)` (via `translateSanskritVerse(iast)` for Sanskrit/Pali or authentic source/derived translation for CJK/Tibetan/English parallel texts), and every `WordGloss` MUST avoid `'契入本尊三昧总持'` / `'梵音詞節'`.
6. **Backward Compatibility**: `DatabaseId` (12), `CANONICAL_DATABASE_IDS` (12), `UNIFIED_12_DATABASES` (12), `getUnifiedSystemStats().totalDatabases === 12`, `verifyAllDatabasesIntegrity().databases.length === 12`, `TIER1_DATABASE_SUMMARIES` (6), `getTier23DatabaseSummaries()` (6), `TIER4_DATABASE_SUMMARIES` (4), `ALL_16_DATABASES` (16), and DB9 M3 `concordanceStats` MUST remain 100% intact.
7. **Transparent Unreachable / License-Gated Source Accounting**: Every source genuinely offline, image-only, pending release, or license-restricted (Haeinsa RITK parked IP `104.247.81.99` → Dongguk KABC; TITUS Tocharian B 401 → CEToM; BBAW DTA image-only & SWTF 2026–2027 → SuttaCentral `sf` + GRETIL Turfan; DCS incomplete dhāraṇī chapters; INBUDS & Ryukoku link-only per license; OpenPecha `P000800` OCR avoided & `P000806` OCR-tagged) MUST be explicitly recorded in structured `sourceCoverageManifest` metadata with probe date & verified evidence.

---

## Feature Inventory

Every Survey & `ORIGINAL_REQUEST.md` feature is assigned a Milestone (ZERO unassigned):

| # | Feature | Description | Target DB / Module | Milestone | Source |
|---|---|---|---|---|---|
| F1 | Sādhanamālā (All 312 Sādhanas) | Full 312-sādhana mantra/bīja/colophon extraction via DharmaMitra `SA_MB_sadhanamala1IHK` (67p) & `SA_MB_saadhanamaalaa-IIHK` (49p), normalizing `&`→`ṃ` & stripping `[...]` apparatus, cross-referenced to GOS 1925/1928 & ALL-NIBS `SA00028.001` | `db17_sadhanamala` | **M1** | ORIGINAL_REQUEST Cat I + survey_west |
| F2 | NGMCP Manuscript Catalogue & Excerpts | CC0 `INDOLOGY/NGMCP-Descriptive-Catalogue` (15,834 HTMLs → all Buddhist/dhāraṇī/mantra/sādhana/tantra/stotra MSS with literal Sanskrit `Beginning`/`End`/`Colophon`) + Live Hamburg Solr JSON (`155,013` docs / `9,505` Buddhist / `1,501` Dhāraṇī) | `db18_ngmcp` | **M1** | ORIGINAL_REQUEST Cat I + survey_west |
| F3 | TITUS Buddhist Corpus + CEToM Tocharian B | All 13 open `etcs/` Buddhist Skt works (incl. 7 Gilgit texts) + Khotanese Saka + Sogdian + Tocharian A (`U+02B0` `ʰ`→`h` normalized) + open CEToM Tocharian B supplement (TITUS `etcc/` 401 documented) | `db19_titus_cetom` | **M1** | ORIGINAL_REQUEST Cat I + survey_west |
| F4 | DCS + Cologne Lexicons (CDSL) + Hamburg ITLR | Cologne `csl-orig` CC-BY-SA-4.0 (`bhs.txt` 17,839 entries + `mw.txt` dhāraṇī/mantra/bīja/tantra entries) + Hamburg ITLR `itlr_20230509.json` (3,688 Skt-Tib-En entries, `itlr.net/hwid:<id>`) + DCS 13 Buddhist CoNLL-U folders (with documented chapter gaps) | `db20_sanskrit_lexicons` | **M1** | ORIGINAL_REQUEST Cat I + survey_west |
| F5 | Gandhari.org Early Buddhist & Arapacana Corpus | Live sitemap + JSON search + READ viewer (`CKM 268` Bajaur 5 Arapacana, Bajaur Mahāyāna `CKM 264–270`, BL/Schøyen protective/namo/rakṣ texts & CKI invocations), `pgd` diacritics strictly isolated from Sanskrit script engines | `db21_gandhari` | **M1** | ORIGINAL_REQUEST Cat I + survey_west |
| F6 | SanskritDocuments.org Buddhist Section | Live `/sanskrit/buddha/` (120 `.itx` via Chrome `Accept` headers), DSBC-deduplicated & Hindu-filtered unique Buddhist stotra/dhāraṇī/mantra texts converted ITRANS→pure IAST with attribution | `db22_sanskritdocuments` | **M1** | ORIGINAL_REQUEST Cat I + survey_west |
| F7 | SAT Iconography DB (20,786 Annotations) + Omeka S | All 26 IIIF manifests (12 main + 14 extra plates) → all 3,776 static `sc:AnnotationList` JSONs (20,786 deity/mandala/mudrā/bīja annotations + `xywh` crop URIs, CC BY-SA 4.0) + SAT Omeka S sets | `db23_sat_iconography_hbg` | **M2** | ORIGINAL_REQUEST Cat II + survey_east |
| F8 | Digital Hōbōgirin TEI P5 Authority DB | Single 4.38 MB `tripitaka.l.u-tokyo.ac.jp/hbgrn/hobotei.xml` (CC BY-SA 4.0): all 239 dhāraṇī + 968 Taishō T18–T21 Sanskrit–Zh–Ja–Fr concordance `<bibl>` records (`±`/`°` cleaned) | `db23_sat_iconography_hbg` | **M2** | ORIGINAL_REQUEST Cat II + survey_east |
| F9 | INBUDS Bibliographic Reference Index | Verified live exact-diacritic bibliographic counts & outbound citation index (`陀羅尼` 199, `悉曇` 54, `真言` 765, `dhāraṇī` 23, `mantra` 11, `siddham` 2), link-only respecting JAIBS redistribution notice | `db23_sat_iconography_hbg` | **M2** | ORIGINAL_REQUEST Cat II + survey_east |
| F10 | Kokusho DB (NIJL) Esoteric & Siddhaṃ MSS | Cracked SPA JSON API (`/api/biblioSimpleSearch`, `/api/biblioDetail/{bid}`, IIIF 2.0) across `陀羅尼`/`真言`/`悉曇`/`梵字`/`儀軌` (~3,251 raw hits deduplicated by `bid` with IIIF manifests) | `db24_jp_iiif_manuscripts` | **M2** | ORIGINAL_REQUEST Cat II + survey_east |
| F11 | Kyoto RMDA + Toyo Bunko + Ryukoku Otani IIIF | Kyoto RMDA (`?keys=` + open IIIF v3 `free-license` ~100 Siddhaṃ/dhāraṇī MSS) + Toyo Bunko (NII DSR + Omeka S Manuscript Kanjur + OAI-PMH) + Ryukoku Otani OPAC outbound links (respecting `/support2.html`) | `db24_jp_iiif_manuscripts` | **M2** | ORIGINAL_REQUEST Cat II + survey_east |
| F12 | Tripitaka Koreana (Dongguk KABC + Lancaster) | Live Dongguk KABC (`kabc.dongguk.edu`, TLS intermediate-cert handling) all 260 esoteric/dhāraṇī K-scriptures (Classical Chinese woodblock + `원주` phonetic glosses + Hangul readings + NFKC compat fix + Lancaster Taishō/Tohoku concordance; Haeinsa RITK parked IP documented) | `db25_koryo_tripitaka` | **M2** | ORIGINAL_REQUEST Cat II + survey_east |
| F13 | BDRC / BUDA + OpenPecha / Esukhia Tengyur & Nyingma Gyubum | CC0 `tokushige-koyasan/tibetan-corpus` (2,690 Derge Tengyur Tantra `D1109–D3785`) + `Esukhia/derge-tengyur` (`D1108` + Stotras) + BDRC `ldspdi.bdrc.io`/`purl.bdrc.io` JSON enrichment + strictly sanitized OCR-witness `OpenPecha-Data/P000806` Nyingma Gyubum + `MW21518` outline (avoiding OCR `P000800`) | `db26_bdrc_openpecha` | **M3** | ORIGINAL_REQUEST Cat III + survey_east |
| F14 | OTDO Dunhuang Old Tibetan Corpus | All 437/438 Dunhuang 7th–12th c. Old Tibetan MSS (`otdo.aa-ken.jp/archives?p=` & `/tibetan/archives?p=`) + 265 BnF Gallica & BL IDP IIIF links, extracting all Old Tibetan dhāraṇī/mantra witnesses (incl. `Pt_0366`) | `db27_otdo_dunhuang` | **M3** | ORIGINAL_REQUEST Cat III + survey_east |
| F15 | Lotsawa House Parallel Tibetan–IAST–English | Live `lotsawahouse.org` (`/topics/dharani/`, `/topics/mantra/`, `/words-of-the-buddha/`, key deity/sādhana topics + `/bo/` mirror) + `WeBuddhist/LotsawaHouseData` JSON; verbatim `<p class="EnglishMantra">` + Tibetan + English + CC BY-NC 4.0 attribution | `db28_lotsawa_house` | **M3** | ORIGINAL_REQUEST Cat III + survey_east |
| F16 | Silk Road Turfan Sanskrit Fragments (SHT Mirrors + DTA/SWTF Evidence) | CC0 `suttacentral/sc-data/html_text/san/sutta/sf/` (93 Turfan/Central Asian Sanskrit fragments) & `bilara-data/root/san/sutta/sf/` + GRETIL Turfan Klaus Wille editions; transparent live-probe record for BBAW DTA image-only & SWTF 2026–2027 TCDH Trier retrodigitalization | `db29_turfan_silkroad` | **M4** | ORIGINAL_REQUEST Cat IV + survey_west |
| F17 | SuttaCentral Pali Paritta (All 28 Canonical Suttas) | CC0 `suttacentral/bilara-data` (`published` branch) all 28/28 canonical Paritta suttas (Pali Mahāsaṅgīti + Bhikkhu Sujato English) + `sc-data` Chinese translations + Pali-safe IAST/Siddham compliance | `db30_suttacentral_paritta` | **M4** | ORIGINAL_REQUEST Cat IV + survey_west |
| F18 | DB13 Deep Expansion — Kanripo T75–T84 Full Multi-Roll | Parse `kanripo/KR-Catalog/KR/KR6t.txt` (360 T75–T84 works) → crawl all 348 live `bkkbooks/KR6t*` repos on `main` via `{id}.manifest.yaml` iterating ALL rolls `_001.._NNN.yaml` (all 166 T75–T79 Mikkyō + 52 T84 Siddhaṃ/Shōmyō + mantra-bearing T80–T83) | `cat5_db13_kanripo_ext` → `db13_jp_mikkyo_siddham` | **M5** | ORIGINAL_REQUEST Cat V.1 + survey_east |
| F19 | DB16 Deep Expansion — Full DSBC + DharmaMitra + GRETIL TEI | Remove DSBC 4-ch cap (fix 55-ch MMK, 21-ch Suv, 24-ch Kv) & crawl all 434 remaining DSBC books; paginate DharmaMitra `0..total_pages-1` across all ~632 esoteric `K12/T01/T02/T14` + Buddhist texts (segregating `SA_MB_*`); crawl all 207 remaining GRETIL TEI Buddhist works | `cat5_db16_sanskrit_ext` → `db16_sanskrit_tantra_ext` | **M5** | ORIGINAL_REQUEST Cat V.2 + survey_west |
| F20 | DB14 Deep Expansion — All 525 UTokyo Sanskrit MSS | Remove title regex filter to fetch all 525 IIIF v3 `manifest.json` files; fix composite `item\d+_(title\|rubric\|finalRubric\|explicit)` bug (`MS 0100`, `MS 0200`, `MS 0004–0007`, `MS 0018`); emit full Sanskrit rubric entries + complete 525-MSS IIIF catalog index | `cat5_db14_utokyo_ext` → `db14_utokyo_skt` | **M5** | ORIGINAL_REQUEST Cat V.3 + survey_west |
| F21 | DB9 Deep Expansion — rKTs Derge Kangyur Tantra (`Toh 360–845`) | Full 501–762 Derge Kangyur Tantra works (`D360–D845`) via CC0 `tokushige-koyasan/tibetan-corpus` + rKTs `standard.xml`/`D.xml`, matching `ༀ` (`U+0F00`) + zero EWTS leaks, preserving M3 exact `concordanceStats` | `cat5_db9_rkts_tantra_ext` → `db9_rkts` | **M5** | ORIGINAL_REQUEST Cat V.4 + survey_east |
| F22 | Additive Registry, Taxonomy & Backward Compatibility | `Tier5DatabaseId` (14), `TIER5_DATABASE_SUMMARIES`, `ALL_DATABASES` (30), `DATABASE_CATALOG_LIST` (33), `DB_BADGE_MAP`, keeping M1–M4 (12) & Tier 4 (16) exports untouched | `src/types/`, `src/data/`, `src/core/` | **M6** | ORIGINAL_REQUEST + survey_codebase |
| F23 | Bounded Cloud Shards, Manifest v2.0.0 & CacheStorage v20 | Trim `shard-12db.json` to DB1–DB12 (45.13 MiB); emit bounded `shard-tier4.json`, `shard-tier5-*.json`, `shard-cat5-expansion.json` (auto-split @ 35 MiB, hard fail > 45 MiB, mobile <= 12 MiB `.json.gz`); Cloudflare < 20 MiB guard on `public/data/**`; `CORPUS_CACHE_BUCKET = 'sarva-dharani-corpus-v20'` + fix `?v=16` drift; manifest-driven `cloudCorpusService.ts`, `backend/tts_server.py`, `hf-buddhist-qa-space/rag_corpus.py` | `scripts/build_cloud_corpus_shards.ts`, `src/services/corpus/`, `backend/`, `hf-buddhist-qa-space/` | **M6** | ORIGINAL_REQUEST + survey_codebase |
| F24 | UI, Search, Inline Viewers & Obsidian Cross-DB Wiki-Links | `DatabaseHubExplorer` (Tier 5 filter/badges, dynamic count), `SidebarFilter`, `Header`, `CbetaSearchResultsView`, `entrySources.ts` + `universalSourceService.ts` (new Tier 5 source kinds + viewers), `mantraWikiLinkEngine.ts` (new Sādhanamālā/Arapacana/Paritta/Koryŏ concordance seeds) | `src/components/`, `src/core/sources/`, `src/services/sources/`, `src/core/links/` | **M6** | ORIGINAL_REQUEST + survey_codebase |
| F25 | Dual CORS Proxy Lockstep, Vite `manualChunks`, Lexicon & `.gitignore` | Lockstep host allowlist update in BOTH `vite.config.ts` & `functions/source-proxy/[[path]].js`; Vite `manualChunks` for `corpus-tier4` & `corpus-tier5-*`; Cologne MW/BHS + ITLR integration in `build_sanskrit_lexicon.py`; add `data/raw/tier5/` to `.gitignore`; `package.json` fetch scripts | `vite.config.ts`, `functions/source-proxy/`, `scripts/`, `.gitignore`, `package.json` | **M6** | ORIGINAL_REQUEST + survey_codebase |
| F26 | Comprehensive Unit Test Integration | Update shard-scanning & count tests (`bundle-lossless`, `siddham-accuracy`, `sanskrit-lexicon-translation`, `field-provenance`, `sanskrit-phonetics`, `tier4-jp-sanskrit-databases`) + `tier5-platform-integration.test.ts`; ALL Vitest suites + `tsc --noEmit -p .` + `vite build` pass | `tests/unit/*.test.ts` | **M6** | ORIGINAL_REQUEST + survey_codebase |
| F27 | Independent Opaque-Box E2E Test Suite (Tiers 1–4) | Requirement-driven E2E harness & test cases across all 28 features (`TEST_INFRA.md`, Tiers 1–4, `TEST_READY.md`), testing data invariants, shard limits, UI/search/viewer/proxy/Obsidian, and live corpus completeness | `tests/e2e/tier5-comprehensive/`, `TEST_INFRA.md`, `TEST_READY.md` | **E2E Track** | Project Pattern Dual Track |
| F28 | Final Verification, Adversarial Tier 5 Hardening & Staging Deployment | Phase 1: 100% pass on E2E Tiers 1–4; Phase 2: white-box Tier 5 adversarial Challenger → Worker → Reviewer hardening; Whole-Project Forensic Audit; clean git commit/push to `main` (`.agents/` strictly excluded) & verify `.github/workflows/deploy-hf.yml` | Whole repo + GitHub/HF CI | **M7** | ORIGINAL_REQUEST + Project Pattern |

---

Every Survey feature (Survey 1, Survey 2, Survey 3) is assigned a milestone below (zero unassigned):

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| F1 | Structural Section Pre-Classifier (`三分科經` + Paratext Gate) | Partition every CBETA scripture into canonical zones excluding `PARATEXT_PREFACE` (Ming Yongle `御製序`/Tang `經序`/catalog lines), `NIDANA_ASSEMBLY` (`序品`/`如是我聞` `與……俱` roll-calls), `DHARANI_BLOCK` (`d`), and `PARATEXT_COLOPHON` (`信受奉行`+`回向偈`/collation notes). | M1 | Survey 1, Survey 2 |
| F2 | Dual-Predicate Authoritative Multi-Quote Merit Extractor (`MERIT-SPEC v2.0`) | Redesign `prepare_merits_candidates.py` & `run_dual_model_merits.py`: remove synthetic `verse-meaning` (`paraIndex=-1`) & blind `passages[0][:90]` fake fallback; fix `mahapratisara` CBETA `T20n1153` source linkage; full-scripture chunked recall; select single best open-source model directly from Survey (NO GPU bake-off: `GLM-4.5-Air-UD-Q4_K_XL` or `Qwen3.8-Flash-Next-UD-Q4_K_XL` + `MITRA-Qwen3.5-9B` for Sanskrit/Tibetan); enforce `Condition × Benefit` Gate + 6 archetypes + `EXC-01`..`EXC-10` exclusions; OpenCC Trad↔Simp verification; extract unbounded `evidenceQuotes[]` across ALL `9,300` entries (closing `+665` DB13–DB16 gap). | M1 | Survey 1, Survey 2, Survey 3 |
| F3 | 7-Scripture Gold-Standard Merit Benchmark & Colab G4 Batch Execution | Run full 9,300-entry merits extraction directly on Colab G4 (NO multi-model bake-off; strict `colab stop` + GDrive backup), verify against 7-scripture Gold-Standard Benchmark (`T20n1153`, `T19n0967`, `T20n1060`, `T14n0450`, `T08n0235`, `T13n0412`, `T09n0262`) achieving 0% false-positive leakage on `EXC-01`..`EXC-10` and high positive recall, and import `public/corpus/merits-index-v2.json.gz` & `merits-catalog-patch.json.gz`. | M1 | Survey 2, Survey 3 |
| F4 | Zero-Heuristic Frontend Merit Highlighter & Summary Rendering | Remove `findHeuristicMeritSentences()`, `STRONG_MERIT_PHRASE_RE` (`无量无边`), `LATIN_MERIT_RE` mantra matches, and blind `0..160` fallback from `src/core/merits/meritHighlighter.ts`. Render strictly verified `evidenceQuotes[]` matching active source ID/language in `DharaniReader.tsx`, `InlineOriginalTextPanel.tsx`, `CanonLibrary.tsx`, `CbetaSearchResultsView.tsx`; filter translator bylines from `sectionHeading`. | M2 | Survey 1, Survey 2 |
| F5 | Merits Service v2 Schema & CacheStorage Bust | Upgrade `src/services/corpus/meritsService.ts` to load `merits-index-v2.json.gz`, support v2 multi-quote fields (`sourceLang`, `archetype`, `sectionHeading`), bump `MERITS_CACHE_BUCKET` to `'sarva-dharani-merits-v2'`, and actively purge stale `'sarva-dharani-merits-v1'` caches. Add negative-case precision tests to `tests/unit/merits-column.test.ts`. | M2 | Survey 1 |
| F6 | Academic Vernacular Chinese (`白话文`) Batch Translation Database | Build `scripts/prepare_translation_corpus.py`, `colab/run_batch_scripture_translation.py`, and `scripts/verify_translations_qa.py` enforcing 1:1 `paraIndex` alignment, Xuanzang `五不翻` verbatim `d` dhāraṇī preservation, gāthā verse formatting, doctrinal glossary, zero omission/hallucination, and automated QA checks. Execute Colab G4 batch run directly with single best model (NO GPU bake-off; strict `colab stop` + GDrive backup) building the pre-built static `zh-modern` database covering all Core Curated CBETA sutras (`100+` sutras) + Taishō Mikkyō `T18–T21` & major dhāraṇī sutras within budget. | M3 | Survey 1, Survey 2, Survey 3, Follow-up |
| F7 | Academic World-Language Batch Translation Database (27 Languages) | Execute dual-source (`Classical + Verified Vernacular + MITRA English Anchor + Buddhist Glossary`) Colab G4 batch translation directly with single best model stack (`buddhist-nlp/mitra-qwen35-translate` for `en` + `tencent/Hy-MT3-30B-A3B-FP8` for all 26 other world languages; NO GPU bake-off!) across all 27 world languages (`en`, `ja`, `ko`, `vi`, `th`, `bo`, `my`, `si`, `km`, `lo`, `hi`, `mn`, `ne`, `ta`, `fr`, `de`, `es`, `pt`, `it`, `ru`, `ar`, `id`, `ms`, `nl`, `pl`, `tr`, `uk`) for the Core Curated CBETA sutras (`96–100+` sutras), packaged into static versioned `.json.gz` database bundles + `manifest.json.gz` (backed up to GDrive & non-`v*` release asset). | M3 | Survey 1, Survey 2, Survey 3, Follow-up |
| F8 | *(Dropped per 2026-12-01T11:26:00Z User Directive — replaced by 100% Static Pre-Built Database in F6/F7/F9)* | Live `/api/translate` runtime translation removed; `hf-buddhist-qa-space/` left untouched on its existing Buddhist QA endpoints. | M4 (Dropped) | Follow-up `11:26Z` |
| F9 | Static Translation Database HF Model Hub CDN Sync & Static Space Stale Asset Cleanup | Update `scripts/deploy-hf-and-cf.sh` and `vite.config.ts` to: (a) sync versioned static `translations/` database bundles (via `data/translations-release.json` with SHA-256 verification) directly to HF Model Hub CDN `bhrum108/sarva-dharani-kosa-tts/translations/` using `secrets.HF_TOKEN` (zero git/Static-Space bloat), (b) proxy `/translations/*` in local dev/preview, and (c) add `delete_patterns=["assets/*", "corpus/shard-12db.json"]` on HF Static Space upload to reclaim ~240 MB of the 1 GB Space cap. | M4 | Survey 1, Survey 3, Follow-up |
| F10 | Unified 30-Mode Scripture Language Catalog & Static CDN Database Client | Create `src/core/translations/languageCatalog.ts` (30 modes: `original`, `lzh-Hans`, `zh-modern`, 14 Tier-1 + 13 Tier-2 languages, native labels, script/RTL metadata) and `src/services/translations/scriptureTranslationService.ts` loading **purely from the static pre-built translation database** (`translations/manifest.json.gz` + `translations/<lang>/<col>/<id>.json.gz` from `/hf-cdn/translations` -> `/translations` -> direct HF CDN fallback + `CacheStorage` `sarva-scripture-translations-v1`, ZERO live runtime translation API calls!). | M5 | Survey 1, Survey 2, Follow-up |
| F11 | Scripture Full-Text Language Switcher UI (Inline Panel + CanonLibrary) | Build accessible, searchable, grouped `ScriptureLanguageSwitcher` component + optional bilingual original/translation display toggle + RTL support (`dir="rtl"` for `ar`) + `localStorage` persistence + merit-highlight compatibility + honest availability badges from static `manifest.json.gz`, and integrate into **both** `src/components/reader/InlineOriginalTextPanel.tsx` AND `src/components/catalog/CanonLibrary.tsx` (`CanonTextView`) with full unit test coverage. | M5 | Survey 1, Survey 2, Follow-up |
| F12 | Opaque-Box E2E Testing Track (Tiers 1–4) & `TEST_READY.md` | Independently build requirement-driven 4-tier E2E test suite (`TEST_INFRA.md` + `tests/e2e/merits_and_translations/` + `TEST_READY.md`) testing all static merits v2, static pre-built vernacular & world-language databases, 30-mode Language Switcher UI, dhāraṇī preservation, and CDN/build/preview verification (zero live `/api/translate` tests). | E2E Track | `ORIGINAL_REQUEST.md`, Follow-up |
| F13 | Final Milestone: Unified End-to-End Verification (E2E Tiers 1–4 + Tier 5 Adversarial Hardening) & Staging Deploy/Verify | Once ALL databases (`merits-index-v2`, static `translations/` database) & UI (`M2` + `M5`) & CDN sync (`M4`) are assembled, run unified E2E Tiers 1–4 -> Tier 5 Adversarial Hardening -> `npx tsc --noEmit -p .`, `npx vitest run`, `npm run build` -> Whole-Project Forensic Audit -> push to Staging (`git push origin main`, NEVER `production`), verify `.github/workflows/deploy-hf.yml` green, and verify live Staging (`https://bhrum108-sarva-dharani-kosa.static.hf.space`) end-to-end. | M6 (Final) | `ORIGINAL_REQUEST.md`, Follow-up |

---

## Milestones

| # | Name | Scope | Dependencies | Exclusive Write Ownership | Status | Sub-Orch Conv ID |
|---|---|---|---|---|---|---|
| **M1** | Category I: Sanskrit Core, Sādhanamālā & Manuscripts (`DB17`–`DB22`) | F1–F6 | none | `scripts/fetch-tier5-sanskrit.mjs`, `public/data/tier5/db17_*.json`..`db22_*.json`, `src/data/generated/tier5Sanskrit*.ts`, `src/data/kosa-corpus/tier5-sanskrit-adapter.ts`, `tests/unit/tier5-sanskrit-databases.test.ts` | IN_PROGRESS | `bf4ba9e8db98843df0486f606cb57897` |
| **M2** | Category II: Japan Mikkyō, SAT Iconography/Hōbōgirin/INBUDS, IIIF MSS & Koryŏ (`DB23`–`DB25`) | F7–F12 | none | `scripts/fetch-tier5-eastasia.mjs`, `public/data/tier5/db23_*.json`..`db25_*.json`, `src/data/generated/tier5EastAsia*.ts`, `src/data/kosa-corpus/tier5-eastasia-adapter.ts`, `tests/unit/tier5-eastasia-databases.test.ts` | IN_PROGRESS | `480ed85f4a5497e14e4fd117575ae3e3` |
| **M3** | Category III: Tibetan Tengyur, BDRC/OpenPecha, OTDO Dunhuang & Lotsawa (`DB26`–`DB28`) | F13–F15 | none | `scripts/fetch-tier5-tibetan.mjs`, `public/data/tier5/db26_*.json`..`db28_*.json`, `src/data/generated/tier5Tibetan*.ts`, `src/data/kosa-corpus/tier5-tibetan-adapter.ts`, `tests/unit/tier5-tibetan-databases.test.ts` | IN_PROGRESS | `86130db36753ca78736e888ab76e70b3` |
| **M4** | Category IV: Silk Road Turfan & SuttaCentral Pali Paritta (`DB29`–`DB30`) | F16–F17 | none | `scripts/fetch-tier5-silkroad-pali.mjs`, `public/data/tier5/db29_*.json`..`db30_*.json`, `src/data/generated/tier5SilkRoadPali*.ts`, `src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts`, `tests/unit/tier5-silkroad-pali-databases.test.ts` | IN_PROGRESS | `eac0ca8365981005efdfb3de6e8533d1` |
| **M5** | Category V: Deep Expansion of DB13, DB16, DB14 & DB9 | F18–F21 | none | `scripts/fetch-category5-deep-expansion.mjs`, `public/data/tier5/cat5_*.json`, `src/data/generated/category5*.ts`, `src/data/kosa-corpus/category5-deep-expansion-adapter.ts`, `tests/unit/category5-deep-expansion.test.ts` | IN_PROGRESS | `7294523a925c9b997d9f1fb76d36e15c` |
| **E2E** | E2E Testing Track (Parallel Opaque-Box Suite) | F27 | none | `TEST_INFRA.md`, `TEST_READY.md`, `tests/e2e/tier5-comprehensive/**` | IN_PROGRESS | `82e1a88ef24271f53eac4504b8f4bedd` |
| **M6** | Platform Integration, Bounded Shards, Proxies, UI, Lexicon & Unit Tests | F22–F26 | M1, M2, M3, M4, M5 | `src/types/corpus.ts`, `src/data/{index,unifiedCorpusRegistry}.ts`, `src/core/{databases,search,sources,links}/**`, `src/services/{corpus,sources}/**`, `src/components/**`, `src/App.tsx`, `vite.config.ts`, `functions/source-proxy/[[path]].js`, `scripts/{build_cloud_corpus_shards.ts,build_sanskrit_lexicon.py,prepare_merits_candidates.py}`, `backend/tts_server.py`, `hf-buddhist-qa-space/rag_corpus.py`, `public/corpus/**`, `.gitignore`, `package.json`, `tests/unit/*.test.ts` | PLANNED | TBD |
| **M7** | Final Milestone: E2E Tiers 1–4 Pass + Tier 5 Adversarial Hardening + Deploy | F28 | M6, E2E (`TEST_READY.md`) | Whole-repo bugfixes & hardening as needed after M6; git commit/push & CI verification | PLANNED | TBD |

---

| # | Name | Scope (Features) | Dependencies | Exclusive Write Ownership | Sub-Orchestrator Conv ID | Status |
|---|------|------------------|--------------|---------------------------|--------------------------|--------|
| M1 | Authoritative Merit Extraction Pipeline v2 & Direct Colab G4 Batch Run (NO GPU Bake-off) | F1, F2, F3 | none | `scripts/prepare_merits_candidates.py`, `colab/run_dual_model_merits.py`, `scripts/import_merits_from_colab.py`, `scripts/verify_merits_gold_benchmark.py`, `public/corpus/merits-index-v2.json.gz`, `public/corpus/merits-catalog-patch.json.gz`, `tests/unit/test_merits_pipeline.py` *(+ exclusive Colab G4 GPU lock)* | `ebe36c5ee0889b660d97969c7f8b9e23` | IN_PROGRESS |
| M2 | Zero-Heuristic Merit Frontend Rendering & Cache v2 Invalidation | F4, F5 | none (uses locked Contract 1) | `src/core/merits/*`, `src/services/corpus/meritsService.ts`, `src/components/reader/DharaniReader.tsx`, `src/components/reader/InlineOriginalTextPanel.tsx` (merit sections only), `src/components/catalog/CanonLibrary.tsx` (merit sections only), `src/components/search/CbetaSearchResultsView.tsx`, `tests/unit/merits-column.test.ts` | `6ad60d1417b00facf4e089957195c7d7` | DONE (Iter 3 5/5 PASS; 30/30 unit, 0 FP across 5,017 CBETA) |
| M4 | Static Translation Database HF CDN Sync & Static Space Stale-Asset Cleanup *(Live `/api/translate` Dropped)* | F9 | none (uses locked Contract 2) | `scripts/deploy-hf-and-cf.sh`, `vite.config.ts`, `tests/unit/test_translation_backend.py` *(revert `hf-buddhist-qa-space/` cleanly to HEAD)* | `4be9b85894f47117b299a2d6a8d0ffbd` *(gen2)* | DONE (Iter 4 5/5 PASS; 50/50 pytest, 170+ probes, Space cleanup + CDN sync ready) |
| E2E | E2E Testing Track (Parallel Opaque-Box Suite — Static DB Contract) | F12 | none | `TEST_INFRA.md`, `TEST_READY.md`, `tests/e2e/merits_and_translations/*` | `67fb82662a4ab9a0bef1321337eaa42f` | IN_PROGRESS |
| M3 | Offline Batch-Translated Static Database (`白话文` + 27 World Languages on Colab G4, NO GPU Bake-off) | F6, F7 | M1 (Colab G4 GPU exclusivity), M4 (CDN release sync format) | `scripts/prepare_translation_corpus.py`, `colab/run_batch_scripture_translation.py`, `scripts/verify_translations_qa.py`, `scripts/package_translations_release.py`, `data/translations-release.json`, `tests/unit/test_translation_pipeline.py` *(+ Colab G4 GPU lock & GDrive/Release upload)* | `dbff9dc0f07423e4df46c10d32c4602f` | IN_PROGRESS (Phase A code/prep; Colab held until M1 stops) |
| M5 | Unified Scripture Full-Text Language Switcher UI (Pure Static Database: `原文`+`白话文`+27 World Languages) | F10, F11 | M2 (shared reader files), M4 (CDN/dev proxy contract) | `src/core/translations/*`, `src/services/translations/*`, `src/components/reader/ScriptureLanguageSwitcher.tsx`, `src/components/reader/InlineOriginalTextPanel.tsx`, `src/components/catalog/CanonLibrary.tsx`, `src/services/storage/storageService.ts`, `src/styles/originalReader.css`, `tests/unit/scripture-translations.test.ts` | `9e356c63518c96af0aa7d0cea8dba00a` | IN_PROGRESS |
| M6 | Final Milestone: Unified End-to-End Verification (E2E Tiers 1–4 + Tier 5 + Whole-Project Audit) & Staging Deploy/Verify | F13 | M1, M2, M3, M4, M5, E2E (`TEST_READY.md`) | Integration fixes across any module (sequential, single owner) + Staging push (`main`) & live Staging verification | `[TBD]` | PLANNED |

---

## Interface Contracts

### 1. Tier 5 Database ID Union (`Tier5DatabaseId` — 14 IDs)
```ts
export type Tier5DatabaseId =
  // Category I — Sanskrit Originals, Tantras & Manuscripts (M1)
  | 'db17_sadhanamala'
  | 'db18_ngmcp'
  | 'db19_titus_cetom'
  | 'db20_sanskrit_lexicons'
  | 'db21_gandhari'
  | 'db22_sanskritdocuments'
  // Category II — Japanese Mikkyō, IIIF MSS & Tripitaka Koreana (M2)
  | 'db23_sat_iconography_hbg'
  | 'db24_jp_iiif_manuscripts'
  | 'db25_koryo_tripitaka'
  // Category III — Tibetan Tantras, Tengyur, Dunhuang & Lotsawa (M3)
  | 'db26_bdrc_openpecha'
  | 'db27_otdo_dunhuang'
  | 'db28_lotsawa_house'
  // Category IV — Silk Road Turfan & Theravāda Pali Paritta (M4)
  | 'db29_turfan_silkroad'
  | 'db30_suttacentral_paritta';
```

### 2. Per-Milestone Adapter Export Contract (M1–M5 ↔ M6)
Each track adapter (`src/data/kosa-corpus/tier5-<domain>-adapter.ts` and `category5-deep-expansion-adapter.ts`) MUST compile cleanly against existing `src/types/kosaTypes.ts` and `src/types/corpus.ts` **without modifying shared files during M1–M5**, exporting:

```ts
export interface Tier5DatabaseSummaryContract {
  id: string; // one of Tier5DatabaseId (M1-M4)
  numericId: number; // 17..30
  priorityTier: 5;
  nameZh: string;
  nameEn: string;
  institution: string;
  websiteUrl: string;
  primaryLanguage: 'sanskrit' | 'chinese' | 'tibetan' | 'pali' | 'gandhari' | 'multilingual';
  licenseSummary: string;
  dataStatus: 'live-ingested' | 'live-catalog-iiif' | 'live-hybrid-with-gaps';
  totalRecordsCount: number;
  mantraEntriesCount: number;
  sourceFiles: string[]; // relative paths under public/data/tier5/
  sourceCoverageManifest: Array<{
    subSource: string;
    status: 'ingested' | 'partial-license-link-only' | 'replaced-by-mirror' | 'offline-or-pending';
    endpoint: string;
    probeDateUtc: string;
    recordCount: number;
    notes: string;
  }>;
}

// Required exports per M1-M4 adapter:
// - TIER5_<DOMAIN>_DATABASE_SUMMARIES: Tier5DatabaseSummaryContract[]
// - TIER5_<DOMAIN>_ADAPTED_DHARANIS: DharaniEntry[]
// - TIER5_<DOMAIN>_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }> (for bundle-lossless.test.ts!)
// - TIER5_<DOMAIN>_PROXY_HOSTS: string[] (hosts needed by inline viewers for M6 dual-proxy sync)

// Required exports for M5 adapter (src/data/kosa-corpus/category5-deep-expansion-adapter.ts):
// - CAT5_EXPANSION_SUMMARIES: Array<{ targetDatabaseId: 'db9_rkts' | 'db13_jp_mikkyo_siddham' | 'db14_utokyo_skt' | 'db16_sanskrit_tantra_ext'; addedEntriesCount: number; totalSourceWorksScanned: number; sourceFiles: string[]; notes: string }>
// - CAT5_DEEP_EXPANSION_ADAPTED_DHARANIS: DharaniEntry[] // entries tagged with their native databaseId (db9_rkts / db13 / db14 / db16), unique IDs prefixed `cat5-db9-*`, `cat5-db13-*`, `cat5-db14-*`, `cat5-db16-*` (and verse IDs `db9-t5-*`, `db13-t5-*`, `db14-t5-*`, `db16-t5-*`)!
// - CAT5_DB14_FULL_CATALOG_525: Array<{ msId: string; slug: string; title: string; manifestUrl: string; viewerUrl: string; canvasCount: number; hasSanskritRubric: boolean; itemsCount: number; itemTitles: string[] }>
// - CAT5_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }>
```

### 3. `DharaniEntry` Provenance & ID Contract (M1–M5 ↔ `fieldProvenance.ts` & Tests)
- `entry.id`: unique, deterministic, prefixed with `db17-`..`db30-` (M1–M4) or `cat5-db9-`/`cat5-db13-`/`cat5-db14-`/`cat5-db16-` (M5).
- `entry.provenance.databaseId`: exact `Tier5DatabaseId` (M1–M4) or native `'db9_rkts' | 'db13_jp_mikkyo_siddham' | 'db14_utokyo_skt' | 'db16_sanskrit_tantra_ext'` (M5).
- `verse.id`: MUST match `/^db\d+-/` (e.g., `db17-s001-v1`, `db9-t5-D0360-v1`, `db13-t5-T75n2386-v1`) so `fieldProvenance.ts:1235` enforces strict `fieldSources`.
- Every Sanskrit/Pali verse with authentic original text MUST set `fieldSources: { iast: 'db-original', siddham: 'derived-reference', devanagari: 'derived-reference', ... }` and populate `meaningZh` / `meaningEn` via `translateSanskritVerse(iast)` (or authentic parallel translation like Lotsawa House / SuttaCentral English+Chinese!) so zero placeholder meanings occur.
- Every Classical Chinese-only / Japanese-only / Tibetan-only / Old-Tibetan-only / Gāndhārī-only / IIIF-catalog-only entry MUST NOT fabricate `iast` (`iast: ''` or `verses: []`), preserving verbatim original text in `classicalTranslitZh` / `notes` / structured witness fields with `fieldSources` accurately marking `'db-original'`.
- **File Size Contract**: Every `public/data/tier5/*.json` file MUST be **strictly < 18 MiB** (auto-split into `*_p1.json`, `*_p2.json` at 15 MiB threshold). Every generated `.ts` file MUST be **strictly < 18 MiB** (split per-DB if needed).

### 4. Cloud Corpus Shard Manifest v2.0.0 Contract (`scripts/build_cloud_corpus_shards.ts` ↔ Consumers)
- `public/corpus/shard-12db.json` contains **ONLY DB1–DB12** (excluding `cat5-db9-*` overflow) → **45.13 MiB** (< GitHub 50 MB warning).
- New bounded entry shards (each auto-split at `35 MiB` raw, hard build error if ANY single emitted file in `public/corpus/` exceeds `45 MiB`, and mobile `.json.gz` sub-shards `<= 12 MiB` raw):
  - `shard-tier4.json` (+ `.gz` + `-p{0..k}.json.gz`) — DB13–DB16 baseline
  - `shard-cat5-expansion.json` (+ `.gz` + `-p{0..k}.json.gz`) — Category V deep expansions (DB9 Tantra, DB13 T75–T84, DB14 525 MSS, DB16 DSBC/DM/GRETIL)
  - `shard-tier5-sanskrit.json` (+ `.gz` + `-p{0..k}.json.gz`) — DB17–DB22
  - `shard-tier5-eastasia.json` (+ `.gz` + `-p{0..k}.json.gz`) — DB23–DB25
  - `shard-tier5-tibetan.json` (+ `.gz` + `-p{0..k}.json.gz`) — DB26–DB28
  - `shard-tier5-silkroad-pali.json` (+ `.gz` + `-p{0..k}.json.gz`) — DB29–DB30
- `public/corpus/manifest.json` keeps legacy `shards.{curated,global12db,gretil,taishoIndex,searchIndex,sanskritLexicon}` keys AND adds `entryShards: Array<{ id, file, gzFile, parts: string[], count, rawBytes, gzBytes }>`.
- `CORPUS_CACHE_BUCKET` bumped to `'sarva-dharani-corpus-v20'`; legacy purge covers `v1..v19`; URL query `?v=20` derived from bucket constant.
- `search-index-v1.json` guarded <= 35 MiB raw (or `.json.gz` + partitioned search index with `backend/tts_server.py` gzip support).

### 5. Dual CORS Proxy Allowlist Contract (`vite.config.ts` ↔ `functions/source-proxy/[[path]].js`)
Both files MUST stay byte-for-byte identical in their allowed host lists, adding all Tier 5 viewer/source hosts collected from `TIER5_*_PROXY_HOSTS` (NGMCP Hamburg, TITUS, CEToM, Gandhari.org, SanskritDocuments, ITLR, SAT/Hōbōgirin `tripitaka.l.u-tokyo.ac.jp`, Kokusho DB `kokusho.nijl.ac.jp`, Kyoto RMDA `rmda.kulib.kyoto-u.ac.jp`, Toyo Bunko `dsr.nii.ac.jp` & `app.toyobunko-lab.jp`, Ryukoku `da.library.ryukoku.ac.jp`, Dongguk KABC `kabc.dongguk.edu`, BDRC `ldspdi.bdrc.io`/`purl.bdrc.io`/`iiifpres.bdrc.io`, OTDO `otdo.aa-ken.jp`, Lotsawa House `www.lotsawahouse.org`, SuttaCentral `suttacentral.net`, GitHub raw/API).

---

### Contract 1: Offline Merits Index (`M1`) ↔ Frontend Merits Engine (`M2`)
- **Files**:
  - `public/corpus/merits-index-v2.json.gz` (canonical full index; `meritsService.ts` loads `merits-index-v2.json.gz` first, fallback `merits-index-v1.json.gz`).
  - `public/corpus/merits-catalog-patch.json.gz` (compact catalog patch `{ version, entries: Record<string, { s: string; t: MeritTag[]; p: string }> }`).
- **Cache Bust**: `src/services/corpus/meritsService.ts` MUST bump `MERITS_CACHE_BUCKET = 'sarva-dharani-merits-v2'` and asynchronously delete `'sarva-dharani-merits-v1'` from `window.caches` on first load.
- **TypeScript / JSON Schema (`MeritsIndexPayload` v2)**:
  ```ts
  export type MeritArchetype =
    | 'DIRECT_ANUSAMSA'
    | 'ENUMERATED_LIST'
    | 'COMPARATIVE_MERIT'
    | 'PROTECTION_VOW'
    | 'CONTACT_EFFICACY'
    | 'BODHISATTVA_VOW_BENEFIT';

  export interface MeritEvidenceQuote {
    paraIndex: number | null;        // 0-indexed paragraph in canonical source; NEVER -1
    quote: string;                   // Exact verbatim substring from canonical body prose
    verified: boolean;               // True ONLY if verbatim matched (with Trad↔Simp folding) in canonical body prose
    sourceRef?: string;              // Canonical source ID (e.g. "T20n1153", "gretil:mahpratu")
    sourceLang?: 'lzh' | 'sa-Latn' | 'bo' | 'en';
    archetype?: MeritArchetype;
    sectionHeading?: string;         // Verified 品/section heading (never translator byline)
  }

  export interface ScriptureMeritProfile {
    hasMerits: boolean;
    summaryZh: string;
    bulletPointsZh: string[];
    tags: MeritTag[];                // Subset of MERIT_TAGS (8 canonical tags)
    evidenceQuotes: MeritEvidenceQuote[]; // Unbounded verified array ordered by paraIndex (typically 1..25+)
    model: string;
    provenance: 'llm-grounded' | 'llm-grounded-unverified' | 'curated-llm-refined' | 'rule-non-merit-genre' | 'none';
    specVersion?: '2.0';
  }
  ```
- **Hard Invariants**:
  1. `paraIndex !== -1` for every quote in `merits-index-v2.json.gz` (zero synthetic `verse-meaning`).
  2. Zero quotes from `EXC-01`..`EXC-10` (no `序品` assembly lists, no Ming `御製序`/Tang `經序`, no post-`信受奉行` `回向偈`, no `kind === 'd'` phonetic dhāraṇī lines, no curses/hell warnings, no Vinaya/Abhidharma/catalogs/yulu).
  3. Frontend `findMeritMatchesInParagraphs()` MUST ONLY emit verified quotes from `meritProfile.evidenceQuotes` whose `sourceRef`/`sourceLang` matches the currently displayed text (with Trad↔Simp-normalized substring lookup via `locateQuoteSpanInText`). **NO heuristic regex sentence fabrication (`findHeuristicMeritSentences`) and NO blind `0..160` char fallback.**

### Contract 2: Pre-Baked Static Translation Database (`M3`) ↔ CDN Sync (`M4`) ↔ Static Client (`M5`)
- **HF Model Hub CDN Layout** (`bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/`):
  - `translations/manifest.json.gz`:
    ```ts
    export interface TranslationManifest {
      version: string;                      // Semver e.g. "1.0.0"
      generatedAt: string;                  // ISO UTC
      models: Record<string, string>;       // Task/lang -> exact open-source model repo ID
      languages: string[];                  // Pre-baked language codes (e.g. ["zh-modern", "en", "ja", ...])
      scriptures: Record<string, string[]>; // canonId (e.g. "T20n1153") -> array of pre-baked lang codes
      counts: Record<string, number>;       // Pre-baked scripture count per language
    }
    ```
  - Per-scripture translation file: `translations/<lang>/<col>/<canonId>.json.gz` (e.g. `translations/zh-modern/T/T20n1153.json.gz`):
    ```ts
    export interface ScriptureTranslationFile {
      id: string;                           // e.g. "T20n1153"
      lang: string;                         // e.g. "zh-modern", "en", "ja", "bo", "ar"
      title: string;                        // Academic translated title
      byline?: string;                      // Academic translated attribution
      model: string;                        // Exact open-source model ID
      standard: string;                     // "academic-v1"
      generatedAt: string;                  // ISO UTC
      qaScore?: number;                     // 0–100 automated QA / MQM score
      paragraphs: Array<[kind: 'h' | 't' | 'd', text: string]>; // STRICT 1:1 paraIndex match with CanonTextFile.paragraphs!
    }
    ```
- **CDN Sync Descriptor (`data/translations-release.json`, git-tracked ~1 KB)**:
  ```json
  {
    "version": "1.0.0",
    "bundles": [
      {
        "name": "translations-v1-core.tar.gz",
        "url": "<HTTPS download URL — non-v* GitHub Release asset or verified archive>",
        "sha256": "<hex>",
        "sizeBytes": 0
      }
    ]
  }
  ```
- **Frontend Fetch Fallback Chain (100% Static Database — ZERO Live Runtime Translation Calls)**:
  `['/hf-cdn/translations', '/translations', 'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations']` + `CacheStorage` (`sarva-scripture-translations-v1`).

### Contract 3: *(Retired per 2026-12-01T11:26:00Z User Directive — No Live Runtime Translation API)*
- Live `/api/translate` is intentionally omitted. All translations are pre-built offline in batch (`M3`) into static `.json.gz` database files served over HF Model Hub CDN (`M4`, `M5`).

### Contract 4: Unified 30-Mode Scripture Language Catalog (`M5`)
- **Modes (`ScriptureLangCode`)**:
  - Primary / Original (3): `original` (原典原文), `lzh-Hans` (原典简体 · instant client-side mapping), `zh-modern` (现代汉语白话文)
  - Tier 1 — Major Buddhist & International (14): `en`, `ja`, `ko`, `vi`, `th`, `bo`, `my`, `si`, `km`, `lo`, `hi`, `mn`, `fr`, `de`
  - Tier 2 — Major Global Languages (13): `es`, `pt`, `it`, `ru`, `ar` (`dir: 'rtl'`), `id`, `ms`, `nl`, `pl`, `tr`, `uk`, `ne`, `ta`
- **UI Placement**: Prominent language-switcher button directly in the scripture full-text toolbar in **BOTH** `InlineOriginalTextPanel.tsx` AND `CanonLibrary.tsx` (`CanonTextView`), with optional bilingual (`原文对照`) toggle, search filter, `localStorage` persistence (`sarva_scripture_lang_v1`), availability indicators driven strictly by static `manifest.json.gz`, and clean honest empty/unavailable notice if a scripture+language pair is not in the pre-built database (ZERO live AI calls!).

---

## Code Layout

- `src/core/merits/` — Pure merit highlighter & verification logic (`meritHighlighter.ts`, no DOM)
- `src/core/translations/` — Pure language catalog, RTL/script metadata & alignment helpers (`languageCatalog.ts`)
- `src/services/corpus/` — Corpus & merits async loaders (`meritsService.ts`)
- `src/services/translations/` — CDN + CacheStorage + Live fallback scripture translation service (`scriptureTranslationService.ts`)
- `src/components/reader/` — Main reader (`DharaniReader.tsx`), full-text panel (`InlineOriginalTextPanel.tsx`), reusable switcher (`ScriptureLanguageSwitcher.tsx`)
- `src/components/catalog/` — CBETA canon browser & full-text modal (`CanonLibrary.tsx`)
- `src/styles/` — Modular CSS (`originalReader.css`, `reader.css`, `components.css`)
- `scripts/` — Local candidate preparation, QA verification, import, packaging & deploy scripts
- `colab/` — Google Colab G4 GPU batch inference scripts (merits v2 & academic translations)
- `hf-buddhist-qa-space/` — HuggingFace ZeroGPU FastAPI backend (`/api/qa/chat`, `/api/translate`)
- `public/corpus/` — Compact git-tracked `.json.gz` indexes/patches ONLY (`merits-index-v2.json.gz`, `merits-catalog-patch.json.gz`) — **NEVER place bulk multi-language translations here**
- `data/translations-release.json` — Compact (~1 KB) versioned descriptor synced to HF Model Hub CDN by Staging CI
- `tests/unit/` — Vitest (`*.test.ts`) and Pytest (`test_*.py`) unit test suites
- `tests/e2e/merits_and_translations/` — Requirement-driven opaque-box E2E test suites (owned by E2E Testing Track)
- `.agents/teamwork/` — Strictly agent coordination metadata ONLY (never source/tests/data, never committed to git)

---

## Authoritative Reference Artifacts (from Step 0 Survey)
- Survey 1 (Codebase & Root-Cause): `.agents/teamwork/explorer_survey_1/handoff.md`
- Survey 2 (`MERIT-SPEC v2.0`, 7-Scripture Gold Benchmark, Translation Rubrics, Late-2026 Models): `.agents/teamwork/spec_miner_survey_2/handoff.md`
- Survey 3 (Corpus Sizing Table, Colab G4 Forensics, GDrive & HF Space Hosting Constraints): `.agents/teamwork/explorer_survey_3/handoff.md`
