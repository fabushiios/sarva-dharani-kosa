# Project: Sarva-Dhāraṇī-Kośa — Heirloom-Grade ("传世级、普世级") Multilingual Buddhist Scripture Translations

> **Single Source of Truth** maintained by Top-Level Project Orchestrator (`teamwork_preview_orchestrator_r3`, resumed from `r2`).
> **Original User Request**: `/home/antigravity/fabushiios/sarva-dharani-kosa/.agents/teamwork/ORIGINAL_REQUEST.md`
> **Base Commit**: `main` @ `4402af2` (3 consecutive green HF Staging CI runs; clean working tree).
> **Supersedes**: Prior Teamwork `PROJECT.md` (Tier 5 databases & v1.0.0 translation foundation, already landed on `main`).

---

## Non-Negotiable Hard Constraints (Red Lines)

1. **Git / Branch / Tag Safety**:
   - **NEVER** push to `production` branch (triggers `.github/workflows/deploy-cloudflare-prod.yml` → live `sarvakosa.com`).
   - **NEVER** create or push any `v*` / `V*` git tag (triggers `.github/workflows/deploy-cloudflare-prod.yml`).
   - **NEVER** create a GitHub Release tag matching an existing git branch name (`refs/heads/cdn-translations-v1` already exists as an orphan branch — creating tag `cdn-translations-v1` causes ambiguous ref resolution). Use distinct non-`v*` Release tag **`translations-cdn-v1`** (or explicit raw-branch mode when intended).
   - **ONLY** push code/manifest commits to `origin main` (triggers `.github/workflows/deploy-hf.yml` Staging CI) and non-`v*`, non-colliding Releases/branches.
   - **NEVER** commit `.agents/teamwork/` files to git.
2. **Colab Compute Hygiene**:
   - **ALWAYS** pass `--auth=adc` to every `colab` CLI command (`colab --auth=adc sessions|usage|status|new|exec|ssh|upload|download|stop`).
   - **NEVER** touch, inspect destructively, restart, or stop user's existing CPU session `m-s-usc1c5-1vxqultiuu49b`.
   - **ALWAYS** stop `trans-gpu` (`colab --auth=adc stop -s trans-gpu`) and EVERY other GPU session created during this run once GPU tasks complete, and verify via `colab --auth=adc sessions` that ZERO GPU sessions remain active and `m-s-usc1c5-1vxqultiuu49b` is intact.
3. **Philological & Structural Invariants (Xuanzang "Five Untranslatables" / 五不翻)**:
   - 100% byte-for-byte verbatim preservation of `kind === 'd'` (`ttext == stext`) and verbatim preservation of unmarked/raw-Latin dhāraṇī passthrough blocks (`raw_latin_dharani`, `unmarked_phonetic_dharani`).
   - Strict 1:1 `paraIndex` and `kind` (`'h' | 't' | 'd'`) alignment against CBETA source JSONs.
   - Zero leaked reasoning/thinking/chat-template tokens (`<think>`, `<|channel>thought...<channel|>`, `<thought>`, `<|turn>`, `<start_of_turn>`, etc.), zero foreign-script contamination, zero repetition loops, zero Abrahamic terminology substitutions, zero semi-classical Chinese laziness in `zh-modern`, and Cyrillic-only Mongolian (`mn`, never vertical `\u1800-\u18af`).
4. **Zero-Tolerance Integrity**:
   - All translations must be genuine LLM + authoritative scholarly phonetic/glossary outputs. Zero hardcoded outputs, zero dummy/facade implementations, zero fabricated QA logs.

---

## Architecture

### System Overview & Data Flow

```
CBETA Source Canon (HF CDN / build/canon/: 5,017 sutras, 937 w/ dhāraṇī, 614 T18–T21 Mikkyō)
  + Authoritative Sanskrit Dhāraṇī Index (src/data/corpus/*.ts + 10 public/corpus/shard-*.json)
  │
  ▼ [scripts/prepare_translation_corpus.py] (repaired post-ce767a3 priority tiers)
  │   Wave 1 Target: 40 Core Sutras (618,198 chars, 5,707 paras, 837 d-blocks)
  │   - Positions 1–15 (36,961 chars): ALL 28 languages (11 v1.0.0 repair + 4 pilot expansion)
  │   - Positions 16–40 (581,237 chars): zh-modern + en (all repairs + missing T16n0665/T19n0945 en)
  │
  ▼ [colab/dharani_phonetics.py] (overhauled matcher + 28-lang linguistic transliterator)
  ▼ [colab/run_batch_scripture_translation.py] (Colab GPU 3-Pass Pipeline, intra-sutra checkpoints)
  │   - Step 0: Context Cards (ctx-safe digest, glossary-precedence validated, chunk-filtered)
  │   - Pass 1: zh-modern (Qwen3-14B-Q5_K_XL on T4, or Qwen3.5-27B/35B/122B on L4/A100/H100/G4)
  │   - Pass 2: en (Mitra-Translate-Qwen3.5-9.0B-Q8_0, lossless Buddhist SOTA; + A/B validated core targets)
  │   - Pass 3: world26 (gemma-4-26B-A4B-it-UD-IQ4_XS on T4 / Q4_K_XL+ or gemma-4-31B on L4/A100/H100/G4;
  │             min_p=0.05, top_k=40, Gemma-4 channel stripping, ctx-safe parallel refs)
  │   - Hard-Fail-First Queue Ordering + Parallel Deduplicated Dhāraṇī Phonetics Refresh
  │
  ▼ [scripts/verify_translations_qa.py] (Hardened Heirloom Academic QA Engine — Contract 2B)
  │   - 0 Hard Fails, 100% pass rate, avg qaScore >= 98.0, full dharaniPhonetics semantic audit
  │   - Plus Deep Human-Grade 28-Language Spot-Check across all 28 languages
  │
  ▼ [scripts/package_translations_release.py] (Deterministic Direct-Root Tarball + Ref-Collision Guard)
  │   - Releases tarball `translations-v1.1.0-core.tar.gz` → GitHub Release `translations-cdn-v1` (non-v*)
  │   - Updates `data/translations-release.json` (version "1.1.0") → push to `origin main`
  │
  ▼ [.github/workflows/deploy-hf.yml → scripts/deploy-hf-and-cf.sh --hf-only]
  │   - Verifies sizeBytes + sha256 → syncs `translations/` to HF Model Hub `bhrum108/sarva-dharani-kosa-tts`
  │   - Deploys Staging Static Space `bhrum108-sarva-dharani-kosa.static.hf.space`
  │
  ▼ [Frontend: scriptureTranslationService.ts + functions/hf-cdn/[[path]].js + CanonLibrary.tsx + InlineOriginalTextPanel.tsx]
      - Network-first manifest.json.gz (short non-immutable Edge TTL <= 300s)
      - Version-scoped CacheStorage keys inside preserved `sarva-scripture-translations-v1` bucket + `?v=<ver>`
      - Preserved gāthā `white-space: pre-line`, unmarked `kind==='t'` dharaniPhonetics rendering, search & copy
```

### Code Layout & Exclusive Milestone Write Ownership

| Directory / Files | Owner Milestone | Purpose |
|---|---|---|
| `colab/run_batch_scripture_translation.py`, `colab/dharani_phonetics.py`, `colab/build_translation_notebook.py`, `colab/sarva_dharani_translations_batch.ipynb`, `scripts/prepare_translation_corpus.py`, `tests/unit/test_translation_pipeline.py` | **M1** | 3-pass batch translator, Doctrinal Glossary v3.0, 28-language dhāraṇī phonetics engine, notebook sync, corpus tiering, pipeline unit tests |
| `scripts/verify_translations_qa.py`, `tests/unit/test_qa_heirloom.py` | **M2** | Hardened Heirloom Academic QA engine & comprehensive negative/regression QA tests |
| `src/services/translations/scriptureTranslationService.ts`, `functions/hf-cdn/[[path]].js`, `src/components/catalog/CanonLibrary.tsx`, `src/components/reader/InlineOriginalTextPanel.tsx`, `src/styles/components.css`, `src/styles/originalReader.css`, `scripts/package_translations_release.py`, `tests/unit/scripture-translations.test.ts`, `tests/unit/test_translation_backend.py` | **M3** | Frontend version-aware cache & Edge TTL, heirloom gāthā typography & dhāraṇī phonetics UI parity, ref-collision-safe release packager |
| `data/translations-release.json`, Colab remote `/content/sarva_trans_v2/` & Wave scripts (never committed `.agents/teamwork/`), GitHub Release `translations-cdn-v1` | **M4** | GPU Wave execution, QA certification, deep 28-lang spot-check, v1.1.0 release & Staging CI sync, mandatory GPU teardown |
| `TEST_INFRA.md`, `TEST_READY.md`, `tests/e2e/heirloom_translations/**` | **E2E Track** | Independent opaque-box Tiers 1–4 E2E test suite covering every Feature Inventory item |
| Final verification fixes (only if E2E/Tier-5 exposes real bugs), Tier-5 adversarial tests in `tests/e2e/heirloom_translations/` | **M5** | Phase 1 (Tiers 1–4 100% pass + all repo tests/builds), Phase 2 (Tier 5 adversarial hardening), Final Whole-Project Forensic Audit |

---

## Feature Inventory

Every Survey (`survey_1`, `survey_2`, `survey_3`) and `ORIGINAL_REQUEST.md` feature is assigned a Milestone (ZERO unassigned):

| # | Feature | Description | Milestone | Source |
|---|---|---|---|---|
| F01 | Gemma-4 Thinking-Channel & Special-Token Guard (`OPT-01`) | Strip & hard-reject `<\|channel>thought.*?<channel\|>`, bare `^thought\s*\n.*?<channel\|>`, `<thought>.*?</thought>`, `<\|turn>`, `<turn\|>`, `<start_of_turn>`, `<end_of_turn>`, `<\|eot_id\|>`, `<\|assistant\|>`, `<\|message\|>` in both inline sanitizer and offline QA | **M1, M2** | survey_1, survey_2 |
| F02 | Context-Window-Safe Budget Scaling (`OPT-02`, S3-1) | Fix live Step 0 T4 `4096` truncation (`max_digest_chars <= min(9000, max(1500, int((per_slot_ctx - 1500) * 0.65)))` + `[Step0-WARN]` logging on `None` parse); make Pass 3 T4/low-VRAM context-safe (`slots=2, per_slot_ctx=4096` with `q4_0` KV or `slots=1, per_slot_ctx=6144` + token-budget-aware ref trimming); cap meta/heading `max_tok` | **M1** | survey_1, survey_3 |
| F03 | Parallel, Deduplicated, Budget-Safe Dhāraṇī Pre-Reconstruction (`OPT-03`) | In-memory + content-hash (`sha256(clean_zh)`) cross-sutra cache flushed periodically; parallelize across GPU slots; cap budget or defer after Pass 1 so `zh-modern` never starves; wire `unmarked_dharani_fn` in pre-pass and post-pass refresh | **M1** | survey_1 |
| F04 | Proportional Sentence-Snapped Sub-Chunk Reference Alignment (`OPT-04`) | Replace uniform `sub_index / sub_total ± 80` slicing in `_slice_ref_for_subchunk` with source `startChar/endChar` ratio snapped to sentence/newline boundaries | **M1** | survey_1 |
| F05 | Authoritative Dhāraṇī Indexer & Matcher Overhaul (`OPT-05`) | Base Taishō number normalization (`1252A`→`1252`), index `shard-tier5-silkroad-pali.json`, index individual curated verses/sub-mantras, cross-sutra CJK character-bigram Jaccard fallback (`>=0.45`) recovering Ten Small Mantras (`T21n1252a`, `T12n0366`, `T20n1081`, `T19n1005A`), replace unigram overlap with bigram Jaccard + length parity + 1-to-1 sutra uniqueness blocking `T19n0976 p[22]` false positive | **M1** | survey_1 |
| F06 | 28-Language Phonetic Transliterator Linguistic & Unicode Fixes (`OPT-06`) | Fix all 11 verified transliterator bugs: `ḍh`/`ṭh`/`ṝ`/`ḷ`/`ḹ` across all 12 Latin langs; Italian back-vowel-only `c`/`j`/`ś`; Cyrillic iotated `я`/`е`/`ю` (`ru`/`uk`/`mn`); Burmese `္`/medials `ြ`/`ျ`/`ွ`/tall `ါ`; Sinhala ZWJ `්\u200dර`/`්\u200dය`; Lao syllable-preserving virama/hyphenation; Korean `ṛ`→`리`, `jñ`→`즈냐`, `trāṃ`→`ㅁ`; Japanese `j`/`c`/`d`/`t` y-glides + `ッ` geminates; Arabic vowel retention; Tibetan word-boundary guard + `sarva` `སརྦ`/`སརྭ`; Chinese nasal codas (`cunde`→`准爹`) | **M1** | survey_1 |
| F07 | Full 28-Language Doctrinal Glossary v3.0 (`OPT-07`) | Expand 124 → ~180+ entries adding 35+ ultra-high-freq Wave 1 terms (`金剛`, `成就`, `供養`, `功德`, `蓮華`, `受持`, `解脫`, `合掌`, `觀想`, `念誦`, `方便`, `明王`, `大悲`, `道場`, `本尊`, `悉地`, `如是我聞`, `信受奉行`, `五蘊`, `六道`, `三界`, `恆河沙`, `大劫`, `娑婆世界`, `轉輪聖王`, CBETA variants `毗盧遮那`/`準胝`/`曼茶羅`/`夜叉`/`明咒`); populate native canonical terms for ALL 28 languages (fixing `my`/`si`/`km`/`lo`/`ta`/`ar`/`th`/`uk`/`ne`/`ja`/`ko`/`vi`/European asymmetry); stop raw-IAST & English-phrase bleed in `vi`/European; remove 8 `zh-modern` parenthetical contradictions; disambiguate `四重` (maṇḍala vs `四重罪/戒/禁`); order `阿難陀` before `阿難` | **M1** | survey_1 |
| F08 | Sampling & Retry Hardening (`OPT-08`) | Add `min_p: 0.05`, `top_k: 40`, `repeat_last_n: 128`; best-candidate defect-severity selection across retries; pass `_reason` from `_run_zh_chunk` batch fallback into single-unit retry; validate `zh-modern` title/byline via inline QA; route `isGatha=True` directly to single-unit mode; ban unsolicited editorial notes (`（注：…）`, `[Note:]`, `[မှတ်ချက်]`, `[குறிப்பு]`) in titles/headings | **M1** | survey_1 |
| F09 | MITRA-Qwen3.5-9B Prompt Alignment & Buddhist-Core Multi-Target Routing (`OPT-09`) | Align Pass 2 prompt to Dharmamitra format, span-mask Step 0 against `BUDDHIST_GLOSSARY`, strip `_italic_` & `>180`-char markdown; add CLI/routing flag for lossless `Mitra-Translate-Qwen3.5-9.0B-Q8_0` on `ja`/`ko`/`de`/`fr`/`bo` (validated empirically in M4 before full Pass 3) | **M1, M4** | survey_1 |
| F10 | Step 0 Context Card Precedence & Relevance Filtering (`OPT-10`) | Enforce curated `BUDDHIST_GLOSSARY` precedence over Step 0 conflicts; inject only chunk-relevant Step 0 terms; avoid raw English `summaryEn` bleed into non-Latin prompts | **M1** | survey_1 |
| F11 | Strict `zh-modern` Vernacular Purity & Expanded Traditional Guard (`OPT-11`) | Expand `TRADITIONAL_ONLY_CHARS` (~130 → 500+ Buddhist Trad-only chars); expand `ZH_SEMICLASSICAL_MARKER_RE` (add `云何`/`是故`/`如是`/`若复`/`当知`/`白佛言`/`何以故`/`咸皆`/`寻即`/`便得`) with tighter `>=2` threshold; T2S-folded echo detection; Simplified Chinese `“...”` double-quote normalization | **M1, M2** | survey_1, survey_2 |
| F12 | Intra-Sutra Checkpointing, Hard-Fail-First Queueing & Deterministic Formatting Cleaner (`OPT-14`, S3-2) | Save `.partial/<lang>/<id>.jsonl` every 25 units for giant sutras; sort hard-failing files (`status == FAIL`) BEFORE soft-warning files; add `--strip-safe-markdown-first` deterministic formatting pre-cleaner (ONLY for files with zero non-markdown defects under hardened QA) | **M1** | survey_1, survey_3 |
| F13 | Repair `scripts/prepare_translation_corpus.py` Post-`ce767a3` (`OPT-15`) | Replace deleted `shard-curated.json` and `citationCheck.ts` loaders with `src/data/corpus/*.ts` + `src/data/firstScreenCorpus.ts` + `public/corpus/manifest.json` + CBETA `dharani > 0` for clean Wave 2+ prioritization | **M1** | survey_1 |
| F14 | Higher-Tier Colab GPU Model Routing (`OPT-16`) | Upgrade `select_model_plan` for L4/A100/H100/G4 to avoid `Hy-MT3-Q4_K_M`'s Brahmic/Tibetan failure rate (prefer `gemma-4-26B-A4B-Q4_K_XL`+ / `gemma-4-31B` / `Qwen3.5` + `Mitra-9B-Q8_0` + `min_p=0.05`) | **M1, M4** | survey_1, survey_3 |
| F15 | Hardened Heirloom Academic QA Engine (`F-QA1`, `OPT-12`, S2 Bugs 1–2 + 18 Blind Spots) | Fix `NE_STOPWORDS_RE`/`HI_STOPWORDS_RE` Devanagari word boundaries; fix `detect_repetition_loop` for periods 1–200; enforce verbatim `raw_latin_dharani` & `unmarked_phonetic_dharani`; enforce 0-CJK in non-CJK & stray-Latin guard in non-Latin; full Gemma-4/Llama special-token, preamble, markdown, HTML, escape, encoding (`U+FFFD`/PUA/vertical Mongolian/CBETA gaiji/CJK-punct) guards; omission/truncation floors (`s_len >= 20`); philologically vetted 28-lang Abrahamic & doctrinal error checks (`三昧耶`≠`samādhi`, `母陀羅尼`≠`母亲陀罗尼`, `Помазання`, `التكريس`); short gāthā (`s_len >= 20`) + verse line-count ratio; full `dharaniPhonetics` semantic/script/length/`paraIndex` validation; title/byline checks + editorial-note ban; `es`/`pt` & `id`/`ms` differentiation; per-paragraph language switch; adjacent duplicate/shifted `paraIndex`; inline-note count parity + dedicated pytest suite | **M2** | survey_1, survey_2 |
| F16 | Version-Aware Browser CacheStorage & Edge TTL (`F-FE1`, S3-4) | Keep bucket `'sarva-scripture-translations-v1'` & 3-mirror order; fetch `manifest.json.gz` network-first; scope shard cache keys & `?v=` query params by `manifest.version` with stale-version eviction; update `functions/hf-cdn/[[path]].js` to serve `manifest.json.gz` with short non-`immutable` TTL (`max-age=300`) while keeping versioned shards cacheable | **M3** | survey_2, survey_3 |
| F17 | Heirloom Reader Typography & Dhāraṇī Phonetics UI Parity (`F-FE2`, `OPT-13`) | Add `white-space: pre-line` to `.canon-text-body p` & `.scripture-bilingual-col p`; render `dharaniPhonetics[String(idx)]` whenever present (covering unmarked `kind === 't'` dhāraṇīs); include `dharaniPhonetics` in in-text search & clipboard copy; replace undefined `--bg-soft` CSS token; localize provisional label; show dataset version badge; accurate `lang` on Latin `kind === 'd'` blocks | **M3** | survey_1, survey_2 |
| F18 | Ref-Collision-Safe Release Packager (`F-REL1`, S3-3) | Add remote branch-collision guard in `scripts/package_translations_release.py` (refuse creating a Release tag matching an existing git branch like `refs/heads/cdn-translations-v1` unless explicitly using raw-branch `--base-url`), support default non-`v*` Release tag `translations-cdn-v1` | **M3** | survey_2, survey_3 |
| F19 | Colab GPU Wave Production, Hardened QA Certification, Deep 28-Lang Spot-Check, v1.1.0 Publish & GPU Teardown | Commit/push M1–M3 to `origin main` (CI green); probe higher-tier Colab GPU (or reuse `trans-gpu`), stop stalled PID `21845`, deploy M1/M2 code; run empirical Mitra vs Gemma-4 spot-check on `bo`/`ja`/`ko`/`de`/`fr`; execute Wave 1 (all 40 sutras `zh-modern`+`en` + all 15 sutras full 28 langs + `dharaniPhonetics` refresh; expand Wave 2 if high-tier GPU unlocks); certify 0 hard fails / 100% pass / avg ≥ 98.0 under hardened M2 QA; execute deep human-grade spot-check across ALL 28 languages & repair any flaws; package & publish v1.1.0 to Release `translations-cdn-v1`, update `data/translations-release.json`, push `origin main`, verify Staging CI green & live HF CDN v1.1.0; execute `colab --auth=adc stop -s trans-gpu` (+ all other started GPU sessions) & verify zero GPU sessions running and `m-s-usc1c5-1vxqultiuu49b` untouched | **M4** | ORIGINAL_REQUEST, survey_1, survey_2, survey_3 |
| F20 | Independent Opaque-Box E2E Suite (Tiers 1–4) + Final Pass + Tier 5 Adversarial Hardening + Whole-Project Audit | Create `TEST_INFRA.md` + `tests/e2e/heirloom_translations/` (Tiers 1–4 covering F01–F19) + `TEST_READY.md`; pass 100% Tiers 1–4 + existing repo builds/unit/E2E suites; run Tier 5 adversarial Challenger → Worker → Reviewer loop until zero remaining gaps; pass whole-project Forensic Audit | **E2E Track, M5** | ORIGINAL_REQUEST, Project Pattern |

---

## Milestones

| # | Name | Scope | Dependencies | Status | Sub-Orch Conv ID |
|---|---|---|---|---|---|
| **M1** | Pipeline, Glossary v3.0 & 28-Lang Dhāraṇī Phonetics | `F01`–`F14` (pipeline/phonetics/corpus/notebook side) + `tests/unit/test_translation_pipeline.py` | none | `IN_PROGRESS` | `09f38a9f61367ebf0a2a0fc1c484e538` |
| **M2** | Hardened Heirloom Academic QA Engine | `F01`, `F11`, `F15` (`scripts/verify_translations_qa.py` + `tests/unit/test_qa_heirloom.py`) | none | `IN_PROGRESS` | `0fcd48ce5a8c4f9a70a007f6ac250a86` |
| **M3** | Frontend Cache/Typography/Phonetics & Ref-Safe Packager | `F16`, `F17`, `F18` + `tests/unit/scripture-translations.test.ts` + `tests/unit/test_translation_backend.py` | none | `IN_PROGRESS` | `2ef9a6f2992147af8a91ecc700abc6bf` |
| **E2E** | E2E Testing Track (Opaque-Box Tiers 1–4) | `F20` (test design, `TEST_INFRA.md`, `tests/e2e/heirloom_translations/`, `TEST_READY.md`) | none | `IN_PROGRESS` | `11325da7c9068546efe021a7514bef1e` |
| **M4** | Colab GPU Execution, Deep QA/28-Lang Spot-Check, v1.1.0 Publish & GPU Teardown | `F09` (A/B), `F14` (probe), `F19` (end-to-end GPU waves, 28-lang spot-check, Release `translations-cdn-v1`, `origin main`, Staging CI, `colab stop`) | **M1, M2, M3** | `PLANNED` | — |
| **M5** | Final Milestone (Tiers 1–4 E2E Pass + Tier 5 Adversarial Hardening + Whole-Project Audit) | `F20` (Phase 1 Tiers 1–4 + existing suites; Phase 2 Tier 5 loop; Final Whole-Project Forensic Audit + final teardown/git/CI check) | **M4, E2E** | `PLANNED` | — |

---

## Interface Contracts

### Contract 1 — CBETA Source & Batch Corpus JSONL (`scripts/prepare_translation_corpus.py` ↔ `colab/run_batch_scripture_translation.py`)
- CBETA source shard (`<cbeta_dir>/<col>/<canonId>.json.gz`):
  `{ id: str, collection: str, vol: str, title: str, byline?: str, paragraphs: Array<["h"|"t"|"d", str]>, dharani?: int }`
- Priority corpus JSONL (`translations-input-*.jsonl.gz`):
  Each record retains full `paragraphs`, `passthroughMap` (keys: `dharani_block`, `raw_latin_dharani`, `unmarked_phonetic_dharani`, `catalog_ref`, `punctuation_only`), `gathaIndices`, and `subParagraphs` (`startChar`, `endChar`, `subIndex`, `subTotal`).

### Contract 2 — Static Pre-Built Translation Shard & `dharaniPhonetics` (`M1` ↔ `M2` ↔ `M3` ↔ `E2E`)
- Pure direct-root directory & tarball layout:
  - `manifest.json.gz`
  - `<lang>/<col>/<canonId>.json.gz`
- Exact 28 static-DB `lang` codes:
  `zh-modern`, `en`, `ja`, `ko`, `vi`, `th`, `bo`, `my`, `si`, `km`, `lo`, `hi`, `mn`, `fr`, `de`, `es`, `pt`, `it`, `ru`, `ar` (only RTL), `id`, `ms`, `nl`, `pl`, `tr`, `uk`, `ne`, `ta`.
- `TranslationManifest`:
  `{ version: str, generatedAt: str, models: Record<str, str>, languages: str[], scriptures: Record<str, str[]>, counts: Record<str, int> }`
- `ScriptureTranslationFile`:
  `{ id: str, lang: str, title: str, byline?: str, model: str, standard: "academic-v1", generatedAt: str, qaScore?: float, paragraphs: Array<["h"|"t"|"d", str]>, dharaniPhonetics?: Record<str, DharaniPhoneticEntry> }`
- `DharaniPhoneticEntry`:
  `{ paraIndex: int, source: str, matchedEntryId: str, sanskritIast: str, ipa: str, localScript: str, localLabel: str }`
  - Allowed `source` values: `"curated"`, `"shard-12db"`, `"shard-tier4"`, `"shard-gretil"`, `"shard-tier5-sanskrit"`, `"shard-tier5-eastasia"`, `"shard-tier5-tibetan"`, `"shard-tier5-silkroad-pali"`, `"shard-cat5"`, `"cross-sutra-bigram"`, `"llm_reconstructed_provisional"`, `"unmatched_chinese_only"` (plus any `shard-*` prefix for forward compatibility).
  - `paraIndex == int(key)`; `0 <= paraIndex < len(paragraphs)`; `key` points to a `kind == "d"` or unmarked/raw-Latin dhāraṇī paragraph; when `sanskritIast` is non-empty, `ipa` and `localScript` MUST be non-empty, `sanskritIast` MUST contain zero CJK/special tokens/prose leaks, and `localScript` MUST contain zero foreign-script contamination or unmapped IAST retroflexes (`ḍ`/`ṭ` in Latin langs).
- Verbatim & Alignment Invariants:
  - `len(paragraphs) == len(src.paragraphs)` and `paragraphs[i][0] == src.paragraphs[i][0]`.
  - For `kind == "d"`: strict byte-for-byte `ttext == stext`.
  - For `raw_latin_dharani` & `unmarked_phonetic_dharani` (`kind == "t"`): strict `ttext.strip() == stext.strip()`.

### Contract 2B — Heirloom QA Engine Parity (`colab/run_batch_scripture_translation.py` ↔ `scripts/verify_translations_qa.py`)
- Offline `verify_translations_qa.py` MUST be a **strict superset** of inline QA in `run_batch_scripture_translation.py` (nothing rejected inline may pass offline with 100/100).
- Both enforce:
  1. Special-token & Gemma-4 thinking-channel patterns (`<|channel>thought`, `<channel|>`, bare `^thought\s*\n`, `<thought>`, `<|turn>`, `<turn|>`, `<start_of_turn>`, `<end_of_turn>`, `<think>`, `<|thought|>`, `<|im_start|>`, `<|im_end|>`, `<|endoftext|>`, `<|eot_id|>`, `<|hy_Assistant|>`, `<|assistant|>`, `<|message|>`).
  2. Linear-time `detect_repetition_loop` covering periods `1..200` (NEVER overwriting `seen_pos` when `period < min_period`).
  3. Zero CJK characters (`>= 1`) in non-CJK languages (`lang not in {'zh-modern', 'ja', 'ko'}`).
  4. Stray Latin/English prose guard in pure non-Latin scripts (`bo, th, lo, my, km, si, hi, ne, ta, ar, ru, uk, mn`) when source has 0 Latin letters.
  5. Encoding & script hygiene: 19+ foreign script blocks PLUS vertical Mongolian (`\u1800-\u18af`), `U+FFFD`, PUA (`\ue000-\uf8ff`), CBETA gaiji `[...-...]`, CJK brackets/punctuation in non-CJK languages, deprecated Tibetan NFC (`གྷ`/`བྷ`/`དྷ`/`ཌྷ`/`ཛྷ`).
  6. `NE_STOPWORDS_RE` / `HI_STOPWORDS_RE` strictly Devanagari-word-bounded (`(?<![\u0900-\u097f])...(?![\u0900-\u097f])`).
  7. Philologically vetted Abrahamic terminology guards across all 28 languages (zero false positives on legitimate Buddhist terms: `भगवान्`, `Бурхан`, `deva-gods`/`gods`, `tội chướng`) + severe doctrinal error checks (`三昧耶`≠`samādhi`, `母陀羅尼`≠`母亲陀罗尼`, Ukrainian Christian `Помазання`, Arabic `التكريس`).
  8. `zh-modern` vernacular purity: T2S-folded verbatim echo detection, `ZH_SEMICLASSICAL_MARKER_RE` (`>= 2` markers on `>= 45` chars), expanded 500+ `TRADITIONAL_ONLY_CHARS`.
  9. Gāthā verse newline preservation for `s_len >= 20` + verse line-count ratio check; inline-note count parity; title/byline full validation + unsolicited editorial-note ban (`（注：`, `[Note:`, `[မှတ်ချက်`, `[குறிப்பு`); adjacent duplicate & shifted `paraIndex` detection; confusable language pairs (`es`/`pt`, `id`/`ms`) & per-paragraph language-switch detection.
- CLI exit semantics: exit `0` iff `failed == 0` AND `manifestErrors == 0` AND all files `>= min_score`; exit non-zero otherwise.

### Contract 3 — Release Packaging & Staging Sync (`scripts/package_translations_release.py` ↔ `data/translations-release.json` ↔ `scripts/deploy-hf-and-cf.sh`)
- `data/translations-release.json`: `{ version: str, bundles: Array<{ name: str, url: str, sha256: str, sizeBytes: int }> }`.
- `package_translations_release.py` MUST:
  - Reject any `v*`/`V*` tag (`validate_release_tag`).
  - Detect and reject ref-name collisions when uploading a GitHub Release whose tag matches an existing git branch (e.g., `refs/heads/cdn-translations-v1`).
  - Support distinct non-`v*` Release tag `translations-cdn-v1` (URL: `https://github.com/fabushiios/sarva-dharani-kosa/releases/download/translations-cdn-v1/<bundle>`).
  - Emit deterministic direct-root `.tar.gz` (`mtime=0, uid=0, gid=0, mode=0644`) verified by `scripts/deploy-hf-and-cf.sh --hf-only`.

### Contract 4 — Frontend Client, Versioned Caching & UI (`src/services/translations/` ↔ `functions/hf-cdn/[[path]].js` ↔ Reader UI)
- `TRANSLATIONS_CACHE_BUCKET` MUST remain `'sarva-scripture-translations-v1'` and `TRANSLATION_BASES` MUST preserve exact 3-mirror order:
  1. `'/hf-cdn/translations'`
  2. `'/translations'`
  3. `'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations'`
- `loadTranslationManifest()` fetches network-first (falling back to cached manifest on network error); `functions/hf-cdn/[[path]].js` serves `manifest.json.gz` with short non-`immutable` TTL (`Cache-Control: public, max-age=300, stale-while-revalidate=600`, `cacheTtl: 300`).
- `loadScriptureTranslation()` caches shards under version-scoped keys `/_translations_cache_v1/${version}/${relPath}`, appends `?v=${encodeURIComponent(version)}` to shard fetches (when version known), and evicts stale-version shard keys inside `'sarva-scripture-translations-v1'`.
- `CanonLibrary.tsx` & `InlineOriginalTextPanel.tsx`:
  - Preserve `\n` verse breaks via `white-space: pre-line` on `.canon-text-body p`, `.scripture-bilingual-col p`, and `.inline-orig-p`.
  - Render `dharaniPhonetics[String(idx)]` whenever present in `activeTranslation.dharaniPhonetics` (for BOTH `kind === 'd'` AND unmarked `kind === 't'` dhāraṇīs), include phonetics in in-text search & clipboard copy, fix `--bg-soft` CSS token, localize provisional suffix, and display dataset version provenance.
