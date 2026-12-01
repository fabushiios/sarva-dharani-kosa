# Project: Sarva-Dhāraṇī-Kośa — Comprehensive Global Database Expansion (Tier 5 + Category V Deepening)

> **Single Source of Truth** synthesized from Step 0 Survey (`survey_codebase_1`, `survey_sources_west_2`, `survey_sources_east_3`) against `.agents/teamwork/ORIGINAL_REQUEST.md` at base commit `ff3cf78`.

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
