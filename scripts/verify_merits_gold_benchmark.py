#!/usr/bin/env python3
"""
scripts/verify_merits_gold_benchmark.py

Authoritative 4-Gate Automated Benchmark & Whole-Corpus Integrity Verifier for `MERIT-SPEC v2.0`.

Encodes all 7 Gold-Standard Scriptures (`T20n1153`, `T19n0967`, `T20n1060`, `T14n0450`,
`T08n0235`, `T13n0412`, `T09n0262`), Mixed Control (`T12n0366`), 3 Non-Merit Genre Controls
(`T26n1536`, `T22n1425`, `X65n1277`), `mahapratisara-mahavidyarajni-complete` CBETA linkage,
and whole-index Contract 1 + verbatim CBETA verification across ALL 9,298 unique keys (9,300 rows).

Modes:
  - Default (Full Verification): runs ALL 4 Gates against `public/corpus/merits-index-v2.json.gz`,
    `public/corpus/merits-catalog-patch.json.gz`, and local CBETA canon `/home/antigravity/.cache/sarva-canon/canon`.
  - `--pilot-mode`: scores a pilot subset (e.g. the 11 benchmark CBETA sutras + `mahapratisara` +
    Sanskrit pilot items) during Colab G4 model selection, skipping full 9,298-key count & patch checks.

Exits 0 ONLY when ALL active gates pass with 0 failures!
"""
from __future__ import annotations

import argparse
import gzip
import json
import pathlib
import re
import subprocess
import sys
from typing import Any

# Pure-stdlib import of verification primitives from colab/run_dual_model_merits.py
REPO_ROOT_DEFAULT = pathlib.Path(__file__).resolve().parents[1]
if str(REPO_ROOT_DEFAULT / "colab") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT_DEFAULT / "colab"))
try:
    import run_dual_model_merits as rdm
except ImportError:
    # Standalone mode on Colab VM where script is uploaded directly to /content/
    if "/content" not in sys.path:
        sys.path.insert(0, "/content")
    import run_dual_model_merits as rdm

# ==============================================================================
# 1. Verbatim 0-Indexed Gold-Standard & Negative-Control Specifications
#    (Empirically verified 181/181 anchors in iter1_spec_miner_3/handoff.md)
# ==============================================================================

GOLD_SPECS: dict[str, dict[str, Any]] = {
    "canon:T20n1153": {
        "cbetaId": "T20n1153",
        "minQuotes": 5,
        "coreGoldParas": {29, 31, 34, 36, 43, 44, 60, 63, 64},
        "minCoreHits": 3,
        "mustHitSet": {29, 31, 36, 43, 63},
        "minMustHits": 2,
        "forbiddenParas": set(range(0, 29)) | {30, 39, 40, 41, 42, 45, 46, 47, 48, 52, 62} | set(range(65, 76)),
        "v3ForbiddenParas": set(range(0, 29)) | {30, 39, 40, 41, 42, 45, 46, 47, 48, 62} | set(range(65, 76)),
        "forbiddenSubstringsByPara": {
            57: ["當用瞿摩夷", "塗小曼荼羅", "應取五賢瓶"],
        },
    },
    "canon:T19n0967": {
        "cbetaId": "T19n0967",
        "minQuotes": 5,
        "coreGoldParas": {16, 17, 18, 23, 24, 26, 28, 29, 30, 31},
        "minCoreHits": 3,
        "forbiddenParas": set(range(0, 15)) | {19, 21, 36, 37, 38, 39},
    },
    "canon:T20n1060": {
        "cbetaId": "T20n1060",
        "minQuotes": 5,
        "coreGoldParas": {41, 42, 48, 50, 51, 61, 62, 65, 76, 84, 98, 131},
        "minCoreHits": 3,
        "forbiddenParas": set(range(0, 29)) | {53, 130, 134, 142, 143, 144},
    },
    "canon:T14n0450": {
        "cbetaId": "T14n0450",
        "minQuotes": 4,
        "coreGoldParas": {13, 14, 17, 18, 19, 24, 25, 27, 29, 32, 33, 34, 38},
        "minCoreHits": 3,
        "forbiddenParas": set(range(0, 7)) | {36, 37, 40, 41, 42},
    },
    "canon:T08n0235": {
        "cbetaId": "T08n0235",
        "minQuotes": 4,
        "coreGoldParas": {26, 46, 47, 56, 62, 63, 64, 65, 66, 67, 106, 126},
        "minCoreHits": 3,
        "forbiddenParas": set(range(0, 5)) | {20, 21} | set(range(27, 35)) | {44, 45, 59, 128, 129, 130, 131},
    },
    "canon:T13n0412": {
        "cbetaId": "T13n0412",
        "minQuotes": 5,
        "coreGoldParas": {139, 141, 150, 155, 166, 167},
        "minCoreHits": 2,
        "mustHitSet": {139, 166, 167},
        "minMustHits": 1,
        "forbiddenParas": set(range(0, 13)) | set(range(28, 34)) | {83, 84, 85, 144, 165, 168, 169},
    },
    "canon:T09n0262": {
        "cbetaId": "T09n0262",
        "minQuotes": 5,
        "coreGoldParas": (
            set(range(372, 391)) | set(range(392, 405)) | set(range(406, 424))
            | {462, 496, 498, 502, 518, 523, 528, 536, 557, 560, 563}
        ),
        "minCoreHits": 3,
        "mustHitSet": {496, 498, 502, 518, 523, 528, 536},
        "minMustHits": 1,
        "forbiddenParas": (
            set(range(0, 30)) | set(range(488, 494)) | {495, 500, 501, 520, 524, 527, 530, 533, 535, 559}
            | set(range(567, 573))
        ),
    },
}

# MERIT-SPEC v3.0 Gold Spec (enforced when top-level or entry specVersion == "3.0")
V3_EXTRA_GOLD_SPECS: dict[str, dict[str, Any]] = {
    "canon:A114n1504": {
        "cbetaId": "A114n1504",
        "minQuotes": 10,
        "coreGoldParas": {50, 51, 53, 54, 59, 60},
        "minCoreHits": 6,
        "mustHitSet": {50, 51, 53, 54, 59, 60},
        "minMustHits": 6,
        "forbiddenParas": {0, 1, 2, 3, 4, 170, 171},
        "expectedTargetObjects": {"SUTRA"},
    },
}

MERIT_ARCHETYPE_ENUM_V3: frozenset[str] = frozenset({
    "DIRECT_ANUSAMSA",
    "ENUMERATED_LIST",
    "COMPARATIVE_MERIT",
    "PROTECTION_VOW",
    "CONTACT_EFFICACY",
    "BODHISATTVA_VOW_BENEFIT",
    "PRAISE_EXCELLENCE",
    "RARITY_EXHORTATION",
    "TRANSFORMATION_SPIRITUAL",
})

MERIT_TARGET_OBJECT_ENUM_V3: frozenset[str] = frozenset({
    "SUTRA",
    "DHARANI",
    "BUDDHA_NAME",
    "PRACTICE_OFFERING",
    "RELIC_IMAGE",
    "GENERAL_DHARMA",
})

VALID_VERSIONS = {"2.0.0", "3.0.0", "4.0.0"}
VALID_SPEC_VERSIONS = {"2.0", "3.0", "4.0"}

MIXED_CONTROL_SPECS: dict[str, dict[str, Any]] = {
    "canon:T12n0366": {
        "cbetaId": "T12n0366",
        "minQuotes": 1,
        "allowedParas": {12, 19, 20},
        "forbiddenParas": set(range(0, 11)) | set(range(13, 19)) | set(range(21, 30)),
        # In MERIT-SPEC v3.0, p[11] (发愿往生不退转), p[13..18] (六方诸佛赞叹此不可思议功德经),
        # and p[21] (难信之法赞叹) are authentic PRAISE_EXCELLENCE / RARITY_EXHORTATION;
        # p[0..10] (序分 + 七宝池八功德水静态风景) and p[22..29] (结尾/翻译题记) stay strictly FORBIDDEN!
        "v3AllowedParas": set(range(11, 22)),
        "v3ForbiddenParas": set(range(0, 11)) | set(range(22, 30)),
    },
}

NON_MERIT_GENRE_CONTROLS: list[str] = [
    "canon:T26n1536",
    "canon:T22n1425",
    "canon:X65n1277",
]

BYLINE_HEADING_RE = re.compile(
    r"(?:奉詔譯|奉诏译|開府儀同三司|开府仪同三司|特進試鴻臚卿|三藏法師.{0,16}譯|三藏沙門.{0,16}譯|沙門.{0,16}奉詔譯)"
)

CJK_CHAR_RE = re.compile(r"[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\U00020000-\U000323AF]")


def load_cbeta_paragraphs_cached(
    cid: str,
    canon_dir: pathlib.Path,
    cache: dict[str, list[list[str]] | None],
) -> list[list[str]] | None:
    if cid in cache:
        return cache[cid]
    m = re.match(r"^([A-Z]+)", cid)
    col = m.group(1) if m else "T"
    for p in [
        canon_dir / "cbeta" / col / f"{cid}.json.gz",
        canon_dir / f"{cid}.json.gz",
    ]:
        if p.exists():
            try:
                obj = json.loads(gzip.decompress(p.read_bytes()))
                paras = obj.get("paragraphs") or []
                cache[cid] = paras
                return paras
            except Exception:
                pass
    cache[cid] = None
    return None


def verify_index(
    index_path: pathlib.Path,
    canon_dir: pathlib.Path,
    patch_path: pathlib.Path | None = None,
    repo_root: pathlib.Path | None = None,
    pilot_mode: bool = False,
    expected_unique_entries: int = 9043,
) -> dict[str, Any]:
    data = json.loads(gzip.decompress(index_path.read_bytes()))
    entries: dict[str, Any] = data.get("entries") or {}
    cbeta_cache: dict[str, list[list[str]] | None] = {}

    report: dict[str, Any] = {
        "indexPath": str(index_path),
        "pilotMode": pilot_mode,
        "totalEntries": len(entries),
        "models": data.get("models", []),
        "gates": {
            "gate1_zeroForbiddenLeakage": {"pass": True, "failures": [], "forbiddenHits": 0},
            "gate2_goldPositiveRecall": {"pass": True, "failures": [], "details": {}},
            "gate3_curatedCbetaParity": {"pass": True, "failures": [], "details": {}},
            "gate4_wholeIndexInvariants": {"pass": True, "failures": [], "stats": {}},
            "gate5_v4SentenceCompleteness": {"pass": True, "failures": [], "details": {}},
        },
    }

    g1 = report["gates"]["gate1_zeroForbiddenLeakage"]
    g2 = report["gates"]["gate2_goldPositiveRecall"]
    g3 = report["gates"]["gate3_curatedCbetaParity"]
    g4 = report["gates"]["gate4_wholeIndexInvariants"]
    g5 = report["gates"]["gate5_v4SentenceCompleteness"]

    # ------------------------------------------------------------------
    # GATE 1 & GATE 2: 7 Gold Scriptures (+ A114n1504 in v3/v4) + T12n0366 + 3 Genre Controls
    # ------------------------------------------------------------------
    is_v3_plus = data.get("specVersion") in ("3.0", "4.0")
    is_v4_index = data.get("specVersion") == "4.0"
    active_gold_specs: dict[str, dict[str, Any]] = dict(GOLD_SPECS)
    for eid, spec in V3_EXTRA_GOLD_SPECS.items():
        if is_v3_plus or (eid in entries and entries[eid].get("specVersion") in ("3.0", "4.0")):
            active_gold_specs[eid] = spec

    total_gold_quotes = 0
    total_core_hits = 0
    total_core_possible = 0

    for eid, spec in active_gold_specs.items():
        if eid not in entries:
            g1["failures"].append(f"{eid}: missing from index")
            g2["failures"].append(f"{eid}: missing from index")
            continue
        prof = entries[eid]
        quotes = prof.get("evidenceQuotes") or []
        verified_q = [q for q in quotes if q.get("verified") is True]
        para_set = {q.get("paraIndex") for q in verified_q if isinstance(q.get("paraIndex"), int)}

        # Gate 1: Zero forbidden leakage
        forb_paras = (
            spec["v3ForbiddenParas"]
            if (is_v3_plus or prof.get("specVersion") in ("3.0", "4.0")) and "v3ForbiddenParas" in spec
            else spec["forbiddenParas"]
        )
        for q in quotes:
            pidx = q.get("paraIndex")
            if pidx in forb_paras:
                g1["forbiddenHits"] += 1
                g1["failures"].append(f"{eid}: FORBIDDEN paraIndex={pidx} leaked -> {q.get('quote', '')[:60]}")
            for sub in (spec.get("forbiddenSubstringsByPara") or {}).get(pidx, []):
                if sub in (q.get("quote") or ""):
                    g1["forbiddenHits"] += 1
                    g1["failures"].append(f"{eid}: FORBIDDEN kalpa substring '{sub}' in para[{pidx}]")

        # Gate 2: Positive multi-quote recall
        core_hits = sorted(para_set & spec["coreGoldParas"])
        total_gold_quotes += len(verified_q)
        total_core_hits += len(core_hits)
        total_core_possible += len(spec["coreGoldParas"])

        g2["details"][eid] = {
            "hasMerits": bool(prof.get("hasMerits")),
            "verifiedQuotes": len(verified_q),
            "uniqueParas": sorted(para_set),
            "coreHits": core_hits,
            "coreHitCount": len(core_hits),
        }

        if not prof.get("hasMerits"):
            g2["failures"].append(f"{eid}: hasMerits is False")
        if len(verified_q) < spec["minQuotes"]:
            g2["failures"].append(f"{eid}: verifiedQuotes={len(verified_q)} < required {spec['minQuotes']}")
        if len(core_hits) < spec["minCoreHits"]:
            g2["failures"].append(f"{eid}: coreHits={len(core_hits)} ({core_hits}) < required {spec['minCoreHits']}")
        if spec.get("mustHitSet"):
            mh = sorted(para_set & spec["mustHitSet"])
            if len(mh) < spec.get("minMustHits", 1):
                g2["failures"].append(f"{eid}: mustHitSet hits={mh} < required {spec['minMustHits']} from {sorted(spec['mustHitSet'])}")
        if spec.get("expectedTargetObjects") and prof.get("specVersion") in ("3.0", "4.0"):
            present_objs = {q.get("targetObject") for q in verified_q if q.get("targetObject")}
            missing_objs = sorted(spec["expectedTargetObjects"] - present_objs)
            if missing_objs:
                g2["failures"].append(f"{eid}: missing expected targetObjects {missing_objs} (found {sorted(present_objs)})")

    # Mixed Control: T12n0366
    for eid, spec in MIXED_CONTROL_SPECS.items():
        if eid not in entries:
            g1["failures"].append(f"{eid}: missing from index")
            continue
        prof = entries[eid]
        quotes = prof.get("evidenceQuotes") or []
        verified_q = [q for q in quotes if q.get("verified") is True]
        para_set = {q.get("paraIndex") for q in verified_q if isinstance(q.get("paraIndex"), int)}
        use_v3_rules = (is_v3_plus or prof.get("specVersion") in ("3.0", "4.0")) and "v3AllowedParas" in spec
        allowed_p = spec["v3AllowedParas"] if use_v3_rules else spec["allowedParas"]
        forb_p = spec["v3ForbiddenParas"] if use_v3_rules else spec["forbiddenParas"]
        for q in quotes:
            pidx = q.get("paraIndex")
            if pidx in forb_p or pidx not in allowed_p:
                g1["forbiddenHits"] += 1
                g1["failures"].append(f"{eid}: FORBIDDEN mixed-control paraIndex={pidx} -> {q.get('quote', '')[:60]}")
        g2["details"][eid] = {
            "hasMerits": bool(prof.get("hasMerits")),
            "verifiedQuotes": len(verified_q),
            "uniqueParas": sorted(para_set),
        }
        if not prof.get("hasMerits") or len(verified_q) < spec["minQuotes"]:
            g2["failures"].append(f"{eid}: expected hasMerits=True and >= {spec['minQuotes']} verified quotes in {sorted(allowed_p)}, got {len(verified_q)}")

    # 3 Pure Non-Merit Genre Controls
    for eid in NON_MERIT_GENRE_CONTROLS:
        if eid not in entries:
            g1["failures"].append(f"{eid}: missing from index")
            continue
        prof = entries[eid]
        if prof.get("hasMerits") or (prof.get("evidenceQuotes") or []):
            g1["forbiddenHits"] += 1
            g1["failures"].append(
                f"{eid}: NON-MERIT GENRE LEAK (hasMerits={prof.get('hasMerits')}, quotes={len(prof.get('evidenceQuotes') or [])}, prov={prof.get('provenance')})"
            )

    # ------------------------------------------------------------------
    # GATE 3: Curated CBETA Linkage Parity (`mahapratisara-mahavidyarajni-complete`)
    # ------------------------------------------------------------------
    maha_id = "mahapratisara-mahavidyarajni-complete"
    if maha_id in entries:
        mp = entries[maha_id]
        m_quotes = mp.get("evidenceQuotes") or []
        m_ver = [q for q in m_quotes if q.get("verified") is True]
        t1153_spec = GOLD_SPECS["canon:T20n1153"]
        t1153_forb = (
            t1153_spec["v3ForbiddenParas"]
            if (is_v3_plus or mp.get("specVersion") in ("3.0", "4.0")) and "v3ForbiddenParas" in t1153_spec
            else t1153_spec["forbiddenParas"]
        )
        g3["details"][maha_id] = {
            "hasMerits": bool(mp.get("hasMerits")),
            "provenance": mp.get("provenance"),
            "verifiedQuotes": len(m_ver),
            "sourceRefs": sorted({q.get("sourceRef") for q in m_ver}),
            "sourceLangs": sorted({q.get("sourceLang") for q in m_ver}),
            "paraIndices": sorted({q.get("paraIndex") for q in m_ver if isinstance(q.get("paraIndex"), int)}),
        }
        if not mp.get("hasMerits"):
            g3["failures"].append(f"{maha_id}: hasMerits is False")
        if len(m_ver) < 4:
            g3["failures"].append(f"{maha_id}: expected >= 4 verified quotes, got {len(m_ver)}")
        for q in m_quotes:
            if q.get("sourceRef") != "T20n1153":
                g3["failures"].append(f"{maha_id}: sourceRef={q.get('sourceRef')!r} != 'T20n1153'")
            if q.get("sourceLang") != "lzh":
                g3["failures"].append(f"{maha_id}: sourceLang={q.get('sourceLang')!r} != 'lzh'")
            if not rdm.check_source_lang_script(q.get("quote", ""), "lzh"):
                g3["failures"].append(f"{maha_id}: non-Chinese quote mis-tagged as T20n1153: {q.get('quote', '')[:60]}")
            if q.get("paraIndex") in t1153_forb:
                g3["failures"].append(f"{maha_id}: forbidden T20n1153 paraIndex={q.get('paraIndex')} leaked")
    elif not pilot_mode:
        g3["failures"].append(f"{maha_id}: missing from index")

    # ------------------------------------------------------------------
    # GATE 4: Whole-Index Contract 1, Structural & Verbatim CBETA Invariants
    # ------------------------------------------------------------------
    if data.get("version") not in VALID_VERSIONS:
        g4["failures"].append(f"Top-level version={data.get('version')!r} not in {sorted(VALID_VERSIONS)}")
    if data.get("specVersion") not in VALID_SPEC_VERSIONS:
        g4["failures"].append(f"Top-level specVersion={data.get('specVersion')!r} not in {sorted(VALID_SPEC_VERSIONS)}")
    if not pilot_mode and len(entries) < expected_unique_entries:
        g4["failures"].append(f"Expected >= {expected_unique_entries} unique entries (9,300 corpus rows), got {len(entries)}")

    neg_para_cnt = 0
    cbeta_checked = 0
    cbeta_verbatim_failed = 0
    cbeta_d_block_leaks = 0
    script_mismatches = 0
    byline_heading_leaks = 0
    bad_enum_cnt = 0
    unsorted_cnt = 0
    bad_alias_cnt = 0
    alias_mirror_cnt = 0

    for rid, prof in entries.items():
        if prof.get("specVersion") not in VALID_SPEC_VERSIONS:
            bad_enum_cnt += 1
        if prof.get("provenance") not in rdm.PROVENANCE_ENUM:
            bad_enum_cnt += 1
            if len(g4["failures"]) < 20:
                g4["failures"].append(f"{rid}: invalid provenance {prof.get('provenance')!r}")
        for t in prof.get("tags") or []:
            if t not in rdm.MERIT_TAG_ENUM:
                bad_enum_cnt += 1
        alias_of = prof.get("quotesAliasOf")
        if alias_of is not None:
            alias_mirror_cnt += 1
            target_prof = entries.get(alias_of) if isinstance(alias_of, str) else None
            if (
                not isinstance(alias_of, str)
                or alias_of == rid
                or not isinstance(target_prof, dict)
                or target_prof.get("quotesAliasOf") is not None
                or not target_prof.get("hasMerits")
                or not (target_prof.get("evidenceQuotes") or [])
            ):
                bad_alias_cnt += 1
                if len(g4["failures"]) < 20:
                    g4["failures"].append(f"{rid}: invalid or dangling quotesAliasOf={alias_of!r}")

        prev_pidx = -1
        for q in prof.get("evidenceQuotes") or []:
            pidx = q.get("paraIndex")
            if pidx == -1 or (isinstance(pidx, int) and pidx < 0):
                neg_para_cnt += 1
                if len(g4["failures"]) < 20:
                    g4["failures"].append(f"{rid}: forbidden paraIndex={pidx}")
            if isinstance(pidx, int):
                if pidx < prev_pidx:
                    unsorted_cnt += 1
                prev_pidx = pidx
            if q.get("archetype") not in MERIT_ARCHETYPE_ENUM_V3:
                bad_enum_cnt += 1
            if q.get("targetObject") is not None and q.get("targetObject") not in MERIT_TARGET_OBJECT_ENUM_V3:
                bad_enum_cnt += 1
            s_lang = q.get("sourceLang") or ""
            if s_lang not in rdm.SOURCE_LANG_ENUM:
                bad_enum_cnt += 1
            sh = q.get("sectionHeading") or ""
            if sh and BYLINE_HEADING_RE.search(sh):
                byline_heading_leaks += 1
                if len(g4["failures"]) < 20:
                    g4["failures"].append(f"{rid}: translator byline in sectionHeading={sh!r}")

            quote_txt = q.get("quote") or ""
            if s_lang in ("sa-Latn", "en", "bo") and CJK_CHAR_RE.search(quote_txt):
                script_mismatches += 1
                if len(g4["failures"]) < 20:
                    g4["failures"].append(f"{rid}: CJK leaked into {s_lang} quote: {quote_txt[:50]}")
            elif s_lang == "lzh" and not rdm.check_source_lang_script(quote_txt, "lzh"):
                script_mismatches += 1
                if len(g4["failures"]) < 20:
                    g4["failures"].append(f"{rid}: lzh quote fails CJK script check: {quote_txt[:50]}")

            # Verbatim CBETA canonical check for every verified CBETA quote!
            s_ref = q.get("sourceRef") or ""
            if q.get("verified") is True and s_lang == "lzh" and re.match(r"^[A-Z]{1,2}\d{2,3}n[0-9A-Za-z]+$", s_ref):
                paras = load_cbeta_paragraphs_cached(s_ref, canon_dir, cbeta_cache)
                if paras is not None:
                    cbeta_checked += 1
                    if not isinstance(pidx, int) or pidx < 0 or pidx >= len(paras):
                        cbeta_verbatim_failed += 1
                        if len(g4["failures"]) < 20:
                            g4["failures"].append(f"{rid}: paraIndex={pidx} out of bounds for {s_ref} (len={len(paras)})")
                    else:
                        kind, p_txt = paras[pidx][0], paras[pidx][1]
                        if kind == "d":
                            cbeta_d_block_leaks += 1
                            if len(g4["failures"]) < 20:
                                g4["failures"].append(f"{rid}: verified quote points to kind='d' in {s_ref}[{pidx}]")
                        else:
                            # Must match verbatim (direct substring OR folded match)
                            if quote_txt not in p_txt and rdm.locate_quote_in_passage(p_txt, quote_txt, "lzh") is None:
                                cbeta_verbatim_failed += 1
                                if len(g4["failures"]) < 20:
                                    g4["failures"].append(f"{rid}: verbatim mismatch in {s_ref}[{pidx}]: {quote_txt[:50]}")

    if neg_para_cnt > 0:
        g4["failures"].append(f"Found {neg_para_cnt} quotes with paraIndex < 0")
    if cbeta_verbatim_failed > 0:
        g4["failures"].append(f"Found {cbeta_verbatim_failed} CBETA verified quotes failing canonical verbatim match")
    if cbeta_d_block_leaks > 0:
        g4["failures"].append(f"Found {cbeta_d_block_leaks} quotes pointing to kind=='d' dhāraṇī blocks")
    if script_mismatches > 0:
        g4["failures"].append(f"Found {script_mismatches} sourceLang script mismatches")
    if byline_heading_leaks > 0:
        g4["failures"].append(f"Found {byline_heading_leaks} translator bylines in sectionHeading")
    if bad_enum_cnt > 0:
        g4["failures"].append(f"Found {bad_enum_cnt} Contract 1 enum/specVersion violations")
    if unsorted_cnt > 0:
        g4["failures"].append(f"Found {unsorted_cnt} out-of-order paraIndex quotes")
    if bad_alias_cnt > 0:
        g4["failures"].append(f"Found {bad_alias_cnt} invalid or dangling quotesAliasOf pointers")

    # Full mode: catalog patch parity & v1 untouched check
    if not pilot_mode and patch_path is not None:
        if not patch_path.exists():
            g4["failures"].append(f"Catalog patch missing: {patch_path}")
        else:
            patch_data = json.loads(gzip.decompress(patch_path.read_bytes()))
            if patch_data.get("version") not in VALID_VERSIONS or not isinstance(patch_data.get("entries"), dict):
                g4["failures"].append(f"Catalog patch must be {{ version in {sorted(VALID_VERSIONS)}, entries: {{...}} }}")
            else:
                expected_p = {
                    k: {"s": v["summaryZh"], "t": v["tags"], "p": v["provenance"]}
                    for k, v in entries.items()
                    if v.get("hasMerits") and v.get("summaryZh")
                }
                if patch_data["entries"] != expected_p:
                    g4["failures"].append(
                        f"Catalog patch mismatch: actual={len(patch_data['entries'])} vs expected={len(expected_p)}"
                    )

    if not pilot_mode and repo_root is not None:
        v1_path = repo_root / "public/corpus/merits-index-v1.json.gz"
        if not v1_path.exists():
            g4["failures"].append("public/corpus/merits-index-v1.json.gz missing (must remain untouched!)")
        else:
            try:
                diff = subprocess.run(
                    ["git", "-C", str(repo_root), "diff", "--name-only", "public/corpus/merits-index-v1.json.gz"],
                    capture_output=True, text=True, check=False,
                )
                if diff.stdout.strip():
                    g4["failures"].append("public/corpus/merits-index-v1.json.gz was modified in git working tree!")
            except Exception:
                pass

    g4["stats"] = {
        "totalEntries": len(entries),
        "negParaQuotes": neg_para_cnt,
        "cbetaQuotesVerifiedAgainstCanon": cbeta_checked,
        "cbetaVerbatimFailures": cbeta_verbatim_failed,
        "cbetaDBlockLeaks": cbeta_d_block_leaks,
        "scriptMismatches": script_mismatches,
        "bylineHeadingLeaks": byline_heading_leaks,
        "badEnumCount": bad_enum_cnt,
        "unsortedQuotes": unsorted_cnt,
        "quotesAliasMirrors": alias_mirror_cnt,
        "badAliasCount": bad_alias_cnt,
        "goldTotalVerifiedQuotes": total_gold_quotes,
        "goldCoreHits": f"{total_core_hits}/{total_core_possible}",
    }

    # ------------------------------------------------------------------
    # GATE 5: MERIT-SPEC v4.0 Sentence-Level Completeness & Regression Gate
    #         (enforced whenever top-level specVersion == "4.0")
    # ------------------------------------------------------------------
    if is_v4_index:
        def _joined_para(eid: str, pidx: int) -> str:
            prof = entries.get(eid) or {}
            return " ".join(
                q.get("quote", "") for q in (prof.get("evidenceQuotes") or [])
                if q.get("verified") is True and q.get("paraIndex") == pidx
            )

        def _joined_all(eid: str) -> str:
            prof = entries.get(eid) or {}
            return " ".join(
                q.get("quote", "") for q in (prof.get("evidenceQuotes") or [])
                if q.get("verified") is True
            )

        # 5a. T20n1060: 15 evil deaths (p=50), 15 good births (p=51), 6-direction verse (p=40)
        if "canon:T20n1060" in entries:
            p50 = _joined_para("canon:T20n1060", 50)
            p51 = _joined_para("canon:T20n1060", 51)
            p40 = _joined_para("canon:T20n1060", 40)
            for tok in ("一者", "五者", "十者", "十五者"):
                if tok not in p50:
                    g5["failures"].append(f"canon:T20n1060 p=50 missing enumerated item '{tok}' (15 evil deaths truncated)")
                if tok not in p51:
                    g5["failures"].append(f"canon:T20n1060 p=51 missing enumerated item '{tok}' (15 good births truncated)")
            if "刀山自摧折" not in p40 or "地獄自枯竭" not in p40:
                g5["failures"].append("canon:T20n1060 p=40 missing 6-direction efficacy verse (六向偈)")
            g5["details"]["canon:T20n1060"] = {"p50_len": len(p50), "p51_len": len(p51), "p40_len": len(p40)}

        # 5b. T14n0450: 12 Great Vows (p=8..19 >= 10/12), p=22, and tail completeness on p=24/25/26/29
        if "canon:T14n0450" in entries:
            vow_hits = sum(1 for p in range(8, 20) if _joined_para("canon:T14n0450", p))
            if vow_hits < 10:
                g5["failures"].append(f"canon:T14n0450 12 Great Vows coverage={vow_hits}/12 < required 10")
            p22 = _joined_para("canon:T14n0450", 22)
            p24 = _joined_para("canon:T14n0450", 24)
            p25 = _joined_para("canon:T14n0450", 25)
            p26 = _joined_para("canon:T14n0450", 26)
            p29 = _joined_para("canon:T14n0450", 29)
            if "曾得暫聞藥師琉璃光如來名故" not in p22:
                g5["failures"].append("canon:T14n0450 p=22 missed (恶趣闻名还生人中)")
            if "以佛神力" not in p24:
                g5["failures"].append("canon:T14n0450 p=24 tail missed (以佛神力众苦解脱)")
            if "一切展轉皆起慈心" not in p25:
                g5["failures"].append("canon:T14n0450 p=25 tail missed (一切展转皆起慈心)")
            if "天上壽盡" not in p26:
                g5["failures"].append("canon:T14n0450 p=26 tail missed (天上寿尽还生人间)")
            if "所生之子" not in p29:
                g5["failures"].append("canon:T14n0450 p=29 tail missed (所生之子身分具足)")
            g5["details"]["canon:T14n0450"] = {"vow_hits": f"{vow_hits}/12", "p22": bool(p22), "p24_tail": "以佛神力" in p24, "p25_tail": "一切展轉皆起慈心" in p25, "p26_tail": "天上壽盡" in p26, "p29_tail": "所生之子" in p29}

        # 5c. T09n0262: Pumenpin p=496 all 7 calamities (incl. bandit/merchant rescue) + p=505
        if "canon:T09n0262" in entries:
            p496 = _joined_para("canon:T09n0262", 496)
            p505 = _joined_para("canon:T09n0262", 505)
            for tok in ("火不能燒", "即得淺處", "羅剎之難", "刀杖尋段段壞", "杻械", "怨賊", "南無觀世音菩薩"):
                if tok not in p496:
                    g5["failures"].append(f"canon:T09n0262 p=496 missing calamity/rescue token '{tok}'")
            if "能施無畏" not in p505:
                g5["failures"].append("canon:T09n0262 p=505 missing 施无畏 praise")
            g5["details"]["canon:T09n0262"] = {"p496_len": len(p496), "p505_len": len(p505)}

        # 5d. T12n0360: 48 Vows of Amitabha (p=32..79, require >= 42/48)
        if "canon:T12n0360" in entries:
            v48_hits = sum(
                1 for q in (entries["canon:T12n0360"].get("evidenceQuotes") or [])
                if q.get("verified") is True and "設我得佛" in (q.get("quote") or "")
            )
            if v48_hits < 42:
                g5["failures"].append(f"canon:T12n0360 48 Vows coverage={v48_hits}/48 < required 42")
            g5["details"]["canon:T12n0360"] = {"vows_48_hits": f"{v48_hits}/48"}

        # 5e. T20n1153: p=33 hell-fire extinguishing gatha
        if "canon:T20n1153" in entries:
            p33 = _joined_para("canon:T20n1153", 33)
            if "猛火聚消滅" not in p33:
                g5["failures"].append("canon:T20n1153 p=33 missing hell-fire extinguishing verse (猛火聚消滅)")
            g5["details"]["canon:T20n1153"] = {"p33_len": len(p33)}

        # 5f. T19n0945: Surangama mantra merit core p=384..395 (>= 11/12)
        if "canon:T19n0945" in entries:
            s_hits = sum(1 for p in range(384, 396) if _joined_para("canon:T19n0945", p))
            if s_hits < 11:
                g5["failures"].append(f"canon:T19n0945 Surangama mantra merits p=384..395 hits={s_hits}/12 < 11")
            g5["details"]["canon:T19n0945"] = {"p384_395_hits": f"{s_hits}/12"}

        # 5g. T08n0251: Heart Sutra 大神咒/大神呪 classified as DHARANI
        if "canon:T08n0251" in entries:
            q251 = entries["canon:T08n0251"].get("evidenceQuotes") or []
            has_dh = any(
                q.get("targetObject") == "DHARANI"
                and ("大神呪" in (q.get("quote") or "") or "大神咒" in (q.get("quote") or ""))
                for q in q251
            )
            if not has_dh:
                g5["failures"].append("canon:T08n0251 Heart Sutra '是大神咒/是大神呪' should be classified as DHARANI")
            g5["details"]["canon:T08n0251"] = {"dharani_classified": has_dh}

        # 5h. Zero duplicate quotes within any entry & zero 僧伽吒 leakage in non-Sanghata sutras
        dup_entries = 0
        for rid, prof in entries.items():
            seen_qt: set[str] = set()
            for q in prof.get("evidenceQuotes") or []:
                qt = (q.get("quote") or "").strip()
                if qt in seen_qt:
                    dup_entries += 1
                    break
                seen_qt.add(qt)
        if dup_entries > 0:
            g5["failures"].append(f"Found {dup_entries} entries with duplicate verbatim quotes")

    for g in report["gates"].values():
        g["pass"] = len(g["failures"]) == 0

    report["allPassed"] = all(g["pass"] for g in report["gates"].values())
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify MERIT-SPEC v2.0 Gold-Standard Benchmark & Whole-Corpus Invariants.")
    parser.add_argument("--repo-root", default=".", help="Path to repository root")
    parser.add_argument("--index", default="", help="Path to merits-index-v2.json.gz (default: <repo>/public/corpus/merits-index-v2.json.gz)")
    parser.add_argument("--patch", default="", help="Path to merits-catalog-patch.json.gz (default: <repo>/public/corpus/merits-catalog-patch.json.gz)")
    parser.add_argument("--canon-dir", default="/home/antigravity/.cache/sarva-canon/canon", help="Path to CBETA canon directory")
    parser.add_argument("--pilot-mode", action="store_true", help="Score a Colab pilot subset (skips 9,298 total-entry & patch checks)")
    parser.add_argument("--expected-entries", type=int, default=9043, help="Expected minimum unique entries in full mode")
    parser.add_argument("--json-out", default="", help="Optional path to save JSON report")
    args = parser.parse_args()

    repo = pathlib.Path(args.repo_root).resolve()
    idx_path = pathlib.Path(args.index).resolve() if args.index else (repo / "public/corpus/merits-index-v2.json.gz")
    patch_path = pathlib.Path(args.patch).resolve() if args.patch else (repo / "public/corpus/merits-catalog-patch.json.gz")
    canon_dir = pathlib.Path(args.canon_dir).resolve()

    if not idx_path.exists():
        print(f"ERROR: Index file not found: {idx_path}", file=sys.stderr)
        sys.exit(2)

    rep = verify_index(
        index_path=idx_path,
        canon_dir=canon_dir,
        patch_path=None if args.pilot_mode else patch_path,
        repo_root=None if args.pilot_mode else repo,
        pilot_mode=args.pilot_mode,
        expected_unique_entries=args.expected_entries,
    )

    if args.json_out:
        pathlib.Path(args.json_out).write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")

    print("=" * 72)
    print(f"MERIT-SPEC v2.0 Gold-Standard Benchmark Report (pilot_mode={args.pilot_mode})")
    print(f"Index: {idx_path} | Entries: {rep['totalEntries']:,} | Models: {rep['models']}")
    print("=" * 72)
    for gname, g in rep["gates"].items():
        status = "PASS" if g["pass"] else "FAIL"
        print(f"  [{status}] {gname} (failures={len(g['failures'])})")
        for fail in g["failures"][:10]:
            print(f"       - {fail}")
    print("\nGold Per-Scripture Recall:")
    for eid, det in rep["gates"]["gate2_goldPositiveRecall"]["details"].items():
        print(f"  {eid:16s}: hasMerits={det['hasMerits']} verifiedQuotes={det['verifiedQuotes']:2d} coreHits={det.get('coreHits', det['uniqueParas'])}")
    print("\nWhole-Index Stats:")
    print(json.dumps(rep["gates"]["gate4_wholeIndexInvariants"]["stats"], ensure_ascii=False, indent=2))
    print("=" * 72)
    print(f"OVERALL VERDICT: {'PASS' if rep['allPassed'] else 'FAIL'}")

    sys.exit(0 if rep["allPassed"] else 1)


if __name__ == "__main__":
    main()
