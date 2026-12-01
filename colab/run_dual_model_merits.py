#!/usr/bin/env python3
"""
colab/run_dual_model_merits.py

Production Authoritative Multi-Quote Buddhist Merit Extractor (`MERIT-SPEC v2.0`)
designed for Google Colab G4 (RTX PRO 6000 Blackwell 96 GB VRAM) via `llama.cpp` CUDA 12.8.

Architecture (`MERIT-SPEC v2.0` + Contract 1):
  - Pure stdlib top-level imports (`httpx`, `huggingface_hub` lazy-imported only at GPU runtime)
    so local `/opt/pipx/bin/pytest tests/unit/test_merits_pipeline.py` runs 100% offline.
  - Zero-dependency embedded 10,023-char Unihan + OpenCC Trad<->Simp + Buddhist variant folding
    table (`BASE64_ZLIB_CJK_VARIANT_GROUPS`) with exact index-mapped canonical substring slicing
    (`raw_passage[raw_start:raw_end]`), inline Tang pronunciation-note tolerance, bounded head+tail
    anchoring, and hard `sourceLang` script-mismatch rejection (eliminating 100% of MITRA CJK
    prompt-bleeding).
  - Stage 2A (Per-Window Multi-Quote Extraction): Dual-Predicate Gate (`practitionerCondition` +
    `explicitBenefit` required BEFORE `archetype` + verbatim `quote`), 6 canonical archetypes,
    10-Class Exclusion Taxonomy (`EXC-01`..`EXC-10`), dedicated English prompt for non-Chinese
    (`sa-Latn`, `bo`, `en`) windows, ellipsis-splitting guard, ZERO fake `passages[0][:90]` fallback.
  - Stage 2B (Conditional Scripture-Level Synthesis): Runs ONLY on prose-backed entries with >=1
    verified verbatim quote (or curated non-prose entries with non-template `curatedHint`). Prose
    entries with 0 surviving verified quotes short-circuit to `hasMerits=False, provenance="none"`.
  - Exact Contract 1 v2 Output:
      * `merits-index-v2.json.gz` (`version: "2.0.0"`, `specVersion: "2.0"`)
      * `merits-catalog-patch.json.gz` (`{ version: "2.0.0", entries: { [id]: { s, t, p } } }`)
      * `merits-summary-table-v2.csv`, `merits-extracted-v2-checkpoint.jsonl.gz`,
        `merits-v2-checksums.sha256`
  - Supports `--pilot-compare`, `--pilot-ids`, `--model-preset`, `--sanskrit-preset`,
    `--dual-verify-curated`, and `--export-only` with automatic disk cleanup on 236 GB Colab overlay.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import csv
import gzip
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tarfile
import time
import unicodedata
import urllib.request
import zlib
from typing import Any

# ==============================================================================
# 1. Contract 1 Enums, Schemas & Model Presets
# ==============================================================================

MERIT_TAG_ENUM: list[str] = [
    "消业灭罪",
    "延寿愈病",
    "息灾护身",
    "增长福慧",
    "超度往生",
    "满愿成就",
    "伏魔除障",
    "开智证悟",
]

MERIT_ARCHETYPE_ENUM: list[str] = [
    "DIRECT_ANUSAMSA",
    "ENUMERATED_LIST",
    "COMPARATIVE_MERIT",
    "PROTECTION_VOW",
    "CONTACT_EFFICACY",
    "BODHISATTVA_VOW_BENEFIT",
]

PROVENANCE_ENUM: list[str] = [
    "llm-grounded",
    "llm-grounded-unverified",
    "curated-llm-refined",
    "rule-non-merit-genre",
    "none",
]

SOURCE_LANG_ENUM: list[str] = ["lzh", "sa-Latn", "bo", "en"]

DEFAULT_PILOT_IDS: list[str] = [
    "canon:T20n1153",
    "canon:T19n0967",
    "canon:T20n1060",
    "canon:T14n0450",
    "canon:T08n0235",
    "canon:T13n0412",
    "canon:T09n0262",
    "canon:T12n0366",
    "canon:T26n1536",
    "canon:T22n1425",
    "canon:X65n1277",
    "mahapratisara-mahavidyarajni-complete",
    "canonical-gretil-amoghapasa-hrdaya",
    "db3-dsbc-sec-1",
]

MODEL_PRESETS: dict[str, dict[str, Any]] = {
    "glm45-air": {
        "repo_id": "unsloth/GLM-4.5-Air-GGUF",
        "pattern": "UD-Q4_K_XL/*.gguf",
        "label": "GLM-4.5-Air-UD-Q4_K_XL",
        "alias": "glm45-air",
        "slots": 24,
        "per_slot_ctx": 6144,
        "extra_args": [],
        "min_host_ram_gb": 16,
    },
    "qwen35-122b": {
        "repo_id": "unsloth/Qwen3.5-122B-A10B-GGUF",
        "pattern": "UD-Q4_K_XL/*.gguf",
        "label": "Qwen3.5-122B-A10B-UD-Q4_K_XL",
        "alias": "qwen35-122b",
        "slots": 20,
        "per_slot_ctx": 6144,
        "extra_args": [],
        "min_host_ram_gb": 16,
    },
    "qwen38-flash-next": {
        "repo_id": "unsloth/Qwen3.8-Flash-Next-GGUF",
        "pattern": "UD-Q4_K_XL/*.gguf",
        "label": "Qwen3.8-Flash-Next-UD-Q4_K_XL",
        "alias": "qwen38-flash-next",
        "slots": 16,
        "per_slot_ctx": 6144,
        "extra_args": ["-ot", r"per_layer_token_embd\.weight=CPU"],
        "min_host_ram_gb": 48,
    },
    "qwen38-flash-next-iq4": {
        "repo_id": "unsloth/Qwen3.8-Flash-Next-GGUF",
        "pattern": "UD-IQ4_XS/*.gguf",
        "label": "Qwen3.8-Flash-Next-UD-IQ4_XS",
        "alias": "qwen38-flash-next-iq4",
        "slots": 24,
        "per_slot_ctx": 6144,
        "extra_args": ["-ot", r"per_layer_token_embd\.weight=CPU"],
        "min_host_ram_gb": 48,
    },
    "qwen35-35b-a3b": {
        "repo_id": "unsloth/Qwen3.5-35B-A3B-GGUF",
        "pattern": "Qwen3.5-35B-A3B-UD-Q6_K_XL.gguf",
        "label": "Qwen3.5-35B-A3B-UD-Q6_K_XL",
        "alias": "qwen35-35b-a3b",
        "slots": 24,
        "per_slot_ctx": 8192,
        "extra_args": [],
        "min_host_ram_gb": 16,
    },
    "qwen35-35b-a3b-q4": {
        "repo_id": "unsloth/Qwen3.5-35B-A3B-GGUF",
        "pattern": "Qwen3.5-35B-A3B-UD-Q4_K_XL.gguf",
        "label": "Qwen3.5-35B-A3B-UD-Q4_K_XL",
        "alias": "qwen35-35b-a3b-q4",
        "slots": 32,
        "per_slot_ctx": 8192,
        "extra_args": [],
        "min_host_ram_gb": 16,
    },
    "qwen38-27b": {
        "repo_id": "unsloth/Qwen3.8-27B-GGUF",
        "pattern": "Qwen3.8-27B-Q8_0.gguf",
        "label": "Qwen3.8-27B-Q8_0",
        "alias": "qwen38-27b",
        "slots": 12,
        "per_slot_ctx": 8192,
        "extra_args": [],
        "min_host_ram_gb": 16,
    },
    "glm47-flash": {
        "repo_id": "unsloth/GLM-4.7-Flash-GGUF",
        "pattern": "GLM-4.7-Flash-Q8_0.gguf",
        "label": "GLM-4.7-Flash-Q8_0",
        "alias": "glm47-flash",
        "slots": 16,
        "per_slot_ctx": 6144,
        "extra_args": [],
        "min_host_ram_gb": 16,
    },
    "mitra-9b": {
        "repo_id": "christian-steinert/mitra-qwen35-it-GGUF",
        "pattern": "Mitra-Qwen3.5-IT-9.0B-Q8_0.gguf",
        "label": "MITRA-Qwen3.5-9B-IT-Q8_0",
        "alias": "mitra-9b",
        "slots": 24,
        "per_slot_ctx": 6144,
        "extra_args": [],
        "min_host_ram_gb": 12,
    },
}

WINDOW_QUOTES_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "windowHasMerits": {"type": "boolean"},
        "quotes": {
            "type": "array",
            "maxItems": 20,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "paraIndex": {"type": "integer"},
                    "practitionerCondition": {"type": "string"},
                    "explicitBenefit": {"type": "string"},
                    "archetype": {"type": "string", "enum": MERIT_ARCHETYPE_ENUM},
                    "quote": {"type": "string"},
                },
                "required": [
                    "paraIndex",
                    "practitionerCondition",
                    "explicitBenefit",
                    "archetype",
                    "quote",
                ],
            },
        },
    },
    "required": ["windowHasMerits", "quotes"],
}

SYNTHESIS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "hasMerits": {"type": "boolean"},
        "summaryZh": {"type": "string"},
        "bulletPointsZh": {
            "type": "array",
            "items": {"type": "string"},
            "maxItems": 5,
        },
        "tags": {
            "type": "array",
            "items": {"type": "string", "enum": MERIT_TAG_ENUM},
            "maxItems": 3,
        },
        "practiceConditionZh": {"type": "string"},
    },
    "required": ["hasMerits", "summaryZh", "bulletPointsZh", "tags", "practiceConditionZh"],
}

# ==============================================================================
# 2. Embedded 10,023-Char Unihan + OpenCC Variant Folding & Canonical Slicing
# ==============================================================================

# Compressed (zlib level 9 + base64) union-find variant groups merged from:
#   src/core/search/generated/cjkVariantFold.ts
#   node_modules/opencc-js/dist/esm-lib/dict/{TSCharacters,CJK_Compatibility_Ideographs,HKVariants,TWVariants}.js
#   + CBETA Buddhist pure graphic variants (虗=虛, 儞=爾, 撝=麾, 呪=咒, 衆=眾=众, etc.)
BASE64_ZLIB_CJK_VARIANT_GROUPS: str = (
    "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"
    "s1Pvpj7E9RNgMyc1DaopgWYuetLXKxLLPKRmfbgqa8N9ejE7+9efYbIR9QTwbFw34l6TcsgmTcr2VCLP5kx+5y+RTrboz22VEVO2"
    "qmroJVszJ6SZbenImxf2ScfkK6YC8dmRtGf+BNizE/28eQ/6ZXZm4pCTXZlh2wztPGuVte52OkFfy55U1vqB6gHNNHtWWRab7MWf"
    "QFD2prM0wuxDB1kis6660V6yX4babmWFyFS5kMrt1RPx5yI6wYBcVD3t85jKJVVuonJH3Y7pzVlvbr7D9obCyKWV7cO5jMoRSi6r"
    "ciCYy4mVUa6g3J73yXmfgr+yj8vqTIvLVVVuoJ6IM1dTLiDlGl6cPpEbqSd9JTdWOfDKOeoJM7mFeoKvfb1UT2ovd9V9e3czIdSf"
    "e6i8HfyVO1DmQyofVvmoqTT8KczkY14XUeTjXpeukU+RJjLKZ7w20eSL0nx5K2DPV9QeSecbapI025S/onHZFS7f1NWsrja4Guj2"
    "UGrIKj+ULmTn2eNZl3PPduf8Um0KOjEww4fXAvT8ShXtlh0I8xZf1ob8Re1RTv5qikl/aie9mSZizj9UA0hz/pyKGAJo/q0a0FcI"
    "yuHofUCxEFa1Fe8Ao2AbDv4LCa8GjYWUeqGVAqcCPizk/RmiKBRVa6vbrOeFkirZUWXVovcUqqoY8jkjqUJd1el3hZYqkUmhq4ND"
    "HUr7M/gr9FSRxAt9VQG+wlhVaEmFuapmVZNyLKxNkIZZ2KlqWVXZJg1p44WjKkNb4aQKZ1UE7sJVFQtmPjVb1tDCXTXt9sd+9vA+"
    "dMvCUxWHhlOAKnxVEUiLMcnip2jPnSxfxZJqMFeR1SFhtrT/YlU1SLNYUy0KvVhXFTp5saHKOCs2VQntF9uqDh3FjqoTcHGgajfV"
    "RKas3kOQKM69gOWBdItLVSqZBbVcCqjG2cwojlJKlTLeh45YypsF8i81VYvmVGqrFniVuqpJCyj18MBcpRFO7eO5qvfMamv2CKS0"
    "UGWa5xBRl9bem95ROsoaKEsnvUbipZuqVv0FgijdvYc1b9Wa+g6ElSNebeatma+c9fpff7HwV6BSLqpqT+o1aQBuuaSaxFUuqwaN"
    "oFxRdXRcrqomgJTrqrEwG2YuN1WTIi93VAs9lAkb+ZT7qmYfOmZJ2ZSPqhbTIev/rGrMWQmqGsRX4iZCAVWSeg32lZQMazJEPJUC"
    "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"
)

_CJK_VARIANT_MAP: dict[str, str] | None = None

IGNORABLE_PUNCT_RE = re.compile(
    r"[\s\u3000，。、；：！？「」『』《》〈〉（）()\[\]【】〔〕…—\-·\"'‘’“”,.!?;:`~|／/\\]"
)
CJK_CHAR_RE = re.compile(r"[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\U00020000-\U000323AF]")
LATIN_LETTER_RE = re.compile(r"[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]")
TIBETAN_CHAR_RE = re.compile(r"[\u0F00-\u0FFF]")
TIBETAN_PUNCT_RE = re.compile(r"[་།༏༐༑༒༔\s]")
INLINE_NOTE_RE = re.compile(
    r"[(\（][一二三四五六七八九十引合去上入平輕重鼻聲短長轉切反音呼]{1,5}[)\）]"
)
ELLIPSIS_SPLIT_RE = re.compile(r"(?:……|\.{3,}|…+)")
TRAILING_CLOSE_PUNCT = set("。！？；」』.!?")

SECTION_BYLINE_RE = re.compile(
    r"(?:奉詔譯|奉诏译|詔譯|诏译|開府儀同三司|开府仪同三司|特進試鴻臚卿|大興善寺|大薦福寺|西天譯經"
    r"|三藏法師.{0,16}譯|三藏沙門.{0,16}譯|沙門.{0,16}譯|(?:譯|译|撰|述|編錄|編次|校勘)[）)]?$)"
)
EXCLUDED_ZONES = {
    "PARATEXT_PREFACE",
    "NIDANA_ASSEMBLY",
    "DHARANI_BLOCK",
    "RITUAL_KALPA",
    "PARATEXT_COLOPHON",
}

# General structural veto patterns for Stage-2A post-check (zero scripture-ID hardcoding!)
PURE_FRAMING_QUESTION_RE = re.compile(
    r"^(?:「)?(?:[^。！]{0,42}(?:得福多不|得幾種福利|以何因緣名|誰所放|云何名為)[？?]?|(?:甚多|如是)[，,\s]*世尊[！!。]?)(?:」)?$"
)
PURE_KALPA_CLAUSE_RE = re.compile(
    r"(?:當用瞿摩夷|塗小曼荼羅|應取五賢瓶|皆盛滿香水|以牛糞塗|取白芥子|五色線)"
)
PURE_CURSE_WARNING_RE = re.compile(
    r"(?:頭破作七分|當墮無間地獄|如殺父母罪|謗此呪者|謗無功德及利益事|犯此法師者.{0,12}殃)"
)
POSITIVE_BENEFIT_SAFETY_RE = re.compile(
    r"(?:消滅|除滅|銷滅|滅罪|滅諸罪|滅一切|增壽|延壽|延命|治病|愈病|除病|病悉得除|解脫|安樂|衛護|守護|擁護"
    r"|護念|往生|生天|不墮|不受|滿願|滿足|所求|求男|求女|福德|功德|利益|勝彼|勝前|百分不及一|正等無異"
    r"|成佛|菩提|不退轉|吉祥|成就|不能燒|不能害|不能中|不能傷|無復橫死|遠離|善生|四沙門果"
    r"|pu[ṇn]ya|p[āa]pa|rak[ṣs][āa]|vy[āa]dhi|[āa]yu|siddhi|sukh[āa]vat|merit|benefit|purif|protect|heal|longevity|rebirth|enlightenment)",
    re.I,
)


def get_cjk_variant_map() -> dict[str, str]:
    global _CJK_VARIANT_MAP
    if _CJK_VARIANT_MAP is not None:
        return _CJK_VARIANT_MAP

    vmap: dict[str, str] = {}
    b64 = BASE64_ZLIB_CJK_VARIANT_GROUPS.strip()
    if b64 and b64 != "__CJK_VARIANT_B64_PLACEHOLDER__":
        raw = zlib.decompress(base64.b64decode(b64)).decode("utf-8")
        for line in raw.splitlines():
            if len(line) >= 2:
                rep = line[0]
                for ch in line:
                    vmap[ch] = rep

    # Optionally merge repo's live `cjkVariantFold.ts` if present next to script
    try:
        ts_path = pathlib.Path(__file__).resolve().parents[1] / "src/core/search/generated/cjkVariantFold.ts"
        if ts_path.exists():
            ts_txt = ts_path.read_text("utf-8")
            m = re.search(r"export const CJK_VARIANT_GROUPS = '([^']+)';", ts_txt)
            if m:
                for line in m.group(1).replace("\\n", "\n").splitlines():
                    if len(line) >= 2:
                        rep = vmap.get(line[0], line[0])
                        for ch in line:
                            if ch not in vmap:
                                vmap[ch] = rep
    except Exception:
        pass

    _CJK_VARIANT_MAP = vmap
    return _CJK_VARIANT_MAP


def clean_section_heading(heading: str) -> str:
    h = re.sub(r"\s+", " ", heading or "").strip()
    if not h or len(h) > 36:
        return ""
    if SECTION_BYLINE_RE.search(h):
        return ""
    if re.match(r"^\[?No\.\s*[0-9A-Za-z]", h):
        return ""
    return h


def fold_text_with_map(
    raw: str,
    source_lang: str,
    skip_inline_notes: bool = False,
) -> tuple[str, list[int]]:
    """
    Index-mapped character folder (Python twin of `meritHighlighter.ts:buildNormalizedIndexMap`).
    Returns `(folded_str, to_raw_indices)` where `to_raw_indices[k]` is the raw index in `raw`
    corresponding to `folded_str[k]`.
    """
    vmap = get_cjk_variant_map() if source_lang == "lzh" else {}
    skip_mask: list[bool] | None = None
    if skip_inline_notes and source_lang == "lzh":
        skip_mask = [False] * len(raw)
        for m in INLINE_NOTE_RE.finditer(raw):
            for idx in range(m.start(), m.end()):
                skip_mask[idx] = True

    out_chars: list[str] = []
    to_raw: list[int] = []
    for i, ch in enumerate(raw):
        if skip_mask is not None and skip_mask[i]:
            continue
        if IGNORABLE_PUNCT_RE.match(ch):
            continue
        if source_lang == "lzh":
            nfkc = unicodedata.normalize("NFKC", ch)
            for c in nfkc:
                if IGNORABLE_PUNCT_RE.match(c):
                    continue
                out_chars.append(vmap.get(c, c).lower())
                to_raw.append(i)
        elif source_lang in ("sa-Latn", "en"):
            nfd = unicodedata.normalize("NFD", ch)
            for c in nfd:
                if unicodedata.category(c) == "Mn":
                    continue
                if IGNORABLE_PUNCT_RE.match(c):
                    continue
                out_chars.append(c.lower())
                to_raw.append(i)
        elif source_lang == "bo":
            if TIBETAN_PUNCT_RE.match(ch):
                continue
            nfkc = unicodedata.normalize("NFKC", ch)
            for c in nfkc:
                if IGNORABLE_PUNCT_RE.match(c) or TIBETAN_PUNCT_RE.match(c):
                    continue
                out_chars.append(c.lower())
                to_raw.append(i)
        else:
            out_chars.append(ch.lower())
            to_raw.append(i)

    return "".join(out_chars), to_raw


def check_source_lang_script(quote: str, source_lang: str) -> bool:
    """
    Hard language/script-bleeding guard:
      - `lzh`: requires >= 8 CJK chars AND >= 50% CJK ratio
      - `sa-Latn` / `en`: requires ZERO CJK chars, >= 18 core chars, >= 55% Latin ratio
      - `bo`: requires ZERO CJK chars, >= 8 core chars, >= 55% Tibetan/Wylie-Latin ratio
    """
    core = IGNORABLE_PUNCT_RE.sub("", quote or "")
    if not core:
        return False
    n_cjk = len(CJK_CHAR_RE.findall(core))
    n_lat = len(LATIN_LETTER_RE.findall(core))
    n_tib = len(TIBETAN_CHAR_RE.findall(core))

    if source_lang == "lzh":
        return n_cjk >= 8 and (n_cjk / len(core)) >= 0.50
    if source_lang in ("sa-Latn", "en"):
        return n_cjk == 0 and len(core) >= 18 and (n_lat / len(core)) >= 0.55
    if source_lang == "bo":
        return n_cjk == 0 and len(core) >= 8 and ((n_tib + n_lat) / len(core)) >= 0.55
    return len(core) >= 8


def locate_quote_in_passage(
    raw_passage: str,
    quote: str,
    source_lang: str,
) -> tuple[int, int] | None:
    """
    Locate exact verbatim span `[raw_start, raw_end]` inside `raw_passage` using:
      Pass 1: Exact folded substring match
      Pass 2 (`lzh` only): Tang pronunciation-note tolerant folded match
      Pass 3: Bounded head+tail anchor (ONLY if `len(q_norm) >= 24` and BOTH head & tail match
              within `int(len(q_norm) * 1.25) + 16` folded chars)
    """
    if not raw_passage or not quote:
        return None
    q_norm, _ = fold_text_with_map(quote, source_lang, skip_inline_notes=True)
    min_norm = 8 if source_lang in ("lzh", "bo") else 18
    if len(q_norm) < min_norm:
        return None

    def _find_span(p_norm: str, p_to_raw: list[int]) -> tuple[int, int] | None:
        if not p_norm:
            return None
        # Pass 1: Exact folded substring
        hit = p_norm.find(q_norm)
        if hit >= 0:
            return p_to_raw[hit], p_to_raw[hit + len(q_norm) - 1] + 1

        # Pass 3: Bounded BOTH head + tail anchor (NO blind 1-side prefix!)
        if len(q_norm) >= 24:
            h_len = 14 if source_lang == "lzh" else 20
            t_len = 12 if source_lang == "lzh" else 18
            head = q_norm[:h_len]
            tail = q_norm[-t_len:]
            max_span = int(len(q_norm) * 1.25) + 16
            search_pos = 0
            while True:
                h_hit = p_norm.find(head, search_pos)
                if h_hit < 0:
                    break
                t_hit = p_norm.find(tail, h_hit + max(4, h_len - 4))
                if t_hit >= 0 and (t_hit + t_len - h_hit) <= max_span:
                    return p_to_raw[h_hit], p_to_raw[t_hit + t_len - 1] + 1
                search_pos = h_hit + 1
        return None

    p_norm, p_to_raw = fold_text_with_map(raw_passage, source_lang, skip_inline_notes=False)
    span = _find_span(p_norm, p_to_raw)
    if span is None and source_lang == "lzh" and INLINE_NOTE_RE.search(raw_passage):
        p_norm2, p_to_raw2 = fold_text_with_map(raw_passage, source_lang, skip_inline_notes=True)
        span = _find_span(p_norm2, p_to_raw2)

    if span is None:
        return None

    raw_start, raw_end = span
    # Capture immediate trailing closing sentence punctuation if present
    while raw_end < len(raw_passage) and raw_passage[raw_end] in TRAILING_CLOSE_PUNCT:
        # Don't grab unmatched closing quote bracket if opening bracket wasn't included
        ch = raw_passage[raw_end]
        if ch == "」" and "「" not in raw_passage[raw_start:raw_end]:
            break
        if ch == "』" and "『" not in raw_passage[raw_start:raw_end]:
            break
        raw_end += 1
        if ch in "。！？.!?":
            break

    return raw_start, raw_end


def verify_quote_and_locate(
    quote: str,
    passages: list[dict[str, Any]],
    preferred_para_index: int | None = None,
) -> dict[str, Any] | None:
    """
    Strictly verify `quote` against canonical passages (`paraIndex >= 0`, `kind != 'd'`,
    zone not excluded, matching `sourceLang` script) and return exact canonical slice metadata.
    Returns `None` on ANY failure — NEVER fabricates or falls back to `passages[0][:90]`!
    """
    if not quote or not passages:
        return None

    valid_passages = [
        p
        for p in passages
        if isinstance(p.get("paraIndex"), int)
        and p["paraIndex"] >= 0
        and p.get("kind", "t") != "d"
        and p.get("zone", "BODY_EXPOSITION") not in EXCLUDED_ZONES
        and (p.get("text") or "").strip()
    ]
    if not valid_passages:
        return None

    ordered = valid_passages
    if isinstance(preferred_para_index, int) and preferred_para_index >= 0:
        pref = [p for p in valid_passages if p["paraIndex"] == preferred_para_index]
        rest = [p for p in valid_passages if p["paraIndex"] != preferred_para_index]
        ordered = pref + rest

    for p in ordered:
        s_lang = p.get("sourceLang") or "lzh"
        if s_lang not in SOURCE_LANG_ENUM:
            s_lang = "lzh"
        if not check_source_lang_script(quote, s_lang):
            continue
        raw_txt = p["text"]
        span = locate_quote_in_passage(raw_txt, quote, s_lang)
        if span is not None:
            s, e = span
            canonical = raw_txt[s:e].strip()
            if not check_source_lang_script(canonical, s_lang):
                continue
            return {
                "paraIndex": p["paraIndex"],
                "spanStart": s,
                "spanEnd": e,
                "quote": canonical,
                "verified": True,
                "sourceRef": p.get("sourceRef") or "",
                "sourceLang": s_lang,
                "sectionHeading": clean_section_heading(p.get("sectionHeading") or ""),
            }
    return None


def passes_general_quote_quality_guard(canonical_quote: str, source_lang: str) -> bool:
    """
    General Buddhist-philology guard (ZERO scripture-ID hardcoding!) blocking:
      - Pure rhetorical setup questions (`得福多不？甚多，世尊！`, `得幾種福利？`)
      - Pure `kalpa` ritual clauses without benefit predicates (`當用瞿摩夷，塗小曼荼羅...`)
      - Pure curses / hell warnings without benefit predicates (`頭破作七分`, `當墮無間地獄`, `謗此呪者`)
    """
    q = canonical_quote.strip()
    if source_lang == "lzh":
        if PURE_FRAMING_QUESTION_RE.match(q):
            return False
        if PURE_KALPA_CLAUSE_RE.search(q) and not POSITIVE_BENEFIT_SAFETY_RE.search(q):
            return False
        if PURE_CURSE_WARNING_RE.search(q) and not POSITIVE_BENEFIT_SAFETY_RE.search(q):
            return False
    return True


def expand_and_verify_quote(
    raw_q_obj: dict[str, Any],
    passages: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    Enforce Dual-Predicate Gate (`practitionerCondition` + `explicitBenefit`), valid archetype,
    ellipsis-splitting guard (`……`/`...`), strict canonical slicing, and general quality guard.
    """
    if not isinstance(raw_q_obj, dict):
        return []
    cond = (raw_q_obj.get("practitionerCondition") or "").strip()
    benefit = (raw_q_obj.get("explicitBenefit") or "").strip()
    archetype = (raw_q_obj.get("archetype") or "").strip()
    quote = (raw_q_obj.get("quote") or "").strip()
    pref_idx = raw_q_obj.get("paraIndex")
    if not isinstance(pref_idx, int) or pref_idx < 0:
        pref_idx = None

    if len(cond) < 3 or len(benefit) < 3 or archetype not in MERIT_ARCHETYPE_ENUM or not quote:
        return []

    # Ellipsis-splitting guard: never accept spliced phantom quotes joined by `...` or `……`
    segments = [seg.strip() for seg in ELLIPSIS_SPLIT_RE.split(quote) if seg.strip()]
    verified_hits: list[dict[str, Any]] = []
    for seg in segments:
        hit = verify_quote_and_locate(seg, passages, preferred_para_index=pref_idx)
        if hit is None:
            continue
        if not passes_general_quote_quality_guard(hit["quote"], hit["sourceLang"]):
            continue
        hit["archetype"] = archetype
        hit["practitionerCondition"] = cond[:60]
        hit["explicitBenefit"] = benefit[:80]
        verified_hits.append(hit)
    return verified_hits


def merge_and_dedup_verified_quotes(quotes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Deduplicate verified quotes across windows and within the same `paraIndex`:
      - Overlapping spans inside the same `paraIndex` keep the longer/more complete quote
        (preserving full enumerated lists).
      - Identical folded quotes across overlapping window boundaries are deduplicated.
      - Final order is strictly ascending by `(paraIndex, spanStart)`.
    """
    if not quotes:
        return []

    # Sort by paraIndex asc, spanStart asc, length desc (so longer span is considered first)
    sorted_q = sorted(
        quotes,
        key=lambda x: (x["paraIndex"], x.get("spanStart", 0), -(len(x["quote"]))),
    )

    kept: list[dict[str, Any]] = []
    seen_folded: set[tuple[str, str]] = set()

    for q in sorted_q:
        s_lang = q.get("sourceLang", "lzh")
        q_norm, _ = fold_text_with_map(q["quote"], s_lang, skip_inline_notes=True)
        key = (q.get("sourceRef", ""), q_norm)
        if key in seen_folded:
            continue

        s1 = q.get("spanStart", 0)
        e1 = q.get("spanEnd", s1 + len(q["quote"]))
        replaced_or_subsumed = False

        for i, prev in enumerate(kept):
            if prev["paraIndex"] != q["paraIndex"] or prev.get("sourceRef") != q.get("sourceRef"):
                continue
            s2 = prev.get("spanStart", 0)
            e2 = prev.get("spanEnd", s2 + len(prev["quote"]))
            overlap = max(0, min(e1, e2) - max(s1, s2))
            min_len = max(1, min(e1 - s1, e2 - s2))
            prev_norm, _ = fold_text_with_map(prev["quote"], s_lang, skip_inline_notes=True)
            if overlap / min_len >= 0.35 or q_norm in prev_norm or prev_norm in q_norm:
                # Keep the longer / more complete verified span
                if (e1 - s1) > (e2 - s2):
                    kept[i] = q
                replaced_or_subsumed = True
                break

        if not replaced_or_subsumed:
            kept.append(q)
            seen_folded.add(key)

    kept.sort(key=lambda x: (x["paraIndex"], x.get("spanStart", 0)))
    return kept


def to_contract1_quote(q: dict[str, Any]) -> dict[str, Any]:
    """Strip internal helper spans/fields to exact Contract 1 `MeritEvidenceQuote` shape."""
    out: dict[str, Any] = {
        "paraIndex": int(q["paraIndex"]),
        "quote": q["quote"],
        "verified": bool(q["verified"]),
        "sourceRef": q.get("sourceRef") or "",
        "sourceLang": q.get("sourceLang") or "lzh",
        "archetype": q["archetype"],
    }
    heading = clean_section_heading(q.get("sectionHeading") or "")
    if heading:
        out["sectionHeading"] = heading
    return out


# ==============================================================================
# 3. MERIT-SPEC v2.0 Prompts (Chinese & Dedicated English for Non-Chinese Sources)
# ==============================================================================

WINDOW_SYSTEM_PROMPT_ZH = """你是精通汉传大藏经（CBETA）与佛典文献学的权威功德利益抽取专家，严格执行《MERIT-SPEC v2.0》规范。
任务：从给定经文正文窗口中，逐字抽取真实权威的功德利益原句，输出**紧凑单行 JSON**（严禁换行缩进、严禁 Markdown 代码块）。

【双谓词门控（三项缺一不可）】
1. 佛说/圣众正文（非序跋、非咒文本体、非纯仪轨作法）。
2. 明确修持条件 `practitionerCondition`（6~18字简体）：众生修持者（善男子善女人/若有众生/人/持咒者）+ 修持行为（受持/读诵/书写/佩戴/才闻/一经于耳/称名/忆念/供养/礼拜/瞻礼/流布/安塔幢/造像/影映尘落等）。
3. 明确具体利益 `explicitBenefit`（6~24字简体）：灭罪消业/不堕恶道/延寿免横死/除病/息灾护身/天龙鬼神卫护/增福慧/校量胜福/满愿求子/往生净土生天/不退转成佛等。

【6 大规范类型 archetype】
- `DIRECT_ANUSAMSA`：直接因果功德。
- `ENUMERATED_LIST`：条列功德清单（如十五种善生、十种利益、二十八种利益、七种利益，整段完整摘录）。
- `COMPARATIVE_MERIT`：校量胜福（其福胜彼/百分不及一/正等无异；**只摘佛陀断语，不摘“得福多不？甚多，世尊！”设问**）。
- `PROTECTION_VOW`：天龙鬼神/诸佛菩萨护持誓愿（我常随逐守护/卫护是人/拥护受持者）。
- `CONTACT_EFFICACY`：见闻触影功效（一经于耳/安高幢影映尘落/散亡者骨生天/浴身水沾著）。
- `BODHISATTVA_VOW_BENEFIT`：本愿利益（**仅当愿文含明确众生触发条件如“闻我名已”“若闻我名”并得具体利益时抽取**）。

【十大严格排除类 EXC-01~10（遇之必拒，宁缺毋滥）】
- EXC-01 序分听众列举（与无量无边……众俱、十二药叉大将俱在会坐）
- EXC-02 佛菩萨自德/佛寿/净土庄严/放光瑞相（一生补处、彼佛寿命无量无边、八功德水、大功德光明云、大毫相光、密放神通光明照曜）
- EXC-03 御制序/经序/译者传记（朕惟、永乐某年、仪凤元年）
- EXC-04 回向偈/校勘记/流通结语（天阿苏罗药叉等、愿以此功德、皆大欢喜信受奉行）
- EXC-05 咒文本体（含编号咒音或梵文转写）
- EXC-06 纯仪轨作法 kalpa（涂小曼荼罗、瞿摩夷、五贤瓶、结印等；若同段混杂仪轨与利益，**只摘利益句，绝不摘仪轨步骤**）
- EXC-07 启请提问与叙事剧情（得福多不？甚多世尊、得几种福利？、国王瞋怒抓人等）
- EXC-08 恶业地狱与违咒诅咒罚责（当堕无间地狱、头破作七分、谤此咒者、谤无功德及利益事）
- EXC-09 纯哲学法义/律藏/论藏/语录/目录/音义（无法相亦无非法相、如筏喻者、菩萨为利益一切众生应如是布施）
- EXC-10 无修持条件的泛赞（甚大奇特、称赞不可思议功德一切诸佛所护念经）

【格式与数量纪律】
1. 严格单行输出：`{"windowHasMerits":true,"quotes":[{"paraIndex":31,"practitionerCondition":"听闻读诵此陀罗尼","explicitBenefit":"罪障悉灭、火刀毒不侵","archetype":"DIRECT_ANUSAMSA","quote":"原典逐字原句"}]}`。无功德则返回 `{"windowHasMerits":false,"quotes":[]}`。
2. `quote` 必须**100% 逐字复制**原典（保留原简繁体，严禁 `……` / `...` 拼接）。
3. **同一段连贯宣说多项功德的长偈或条列请合并为 1 条完整核心原句（通常 25~220 字，条列清单可至 420 字），切勿拆成碎片；每个窗口精选最多 5 条最具代表性的独立功德原句！**"""

WINDOW_SYSTEM_PROMPT_NON_ZH = """You are an authoritative Buddhist philologist applying MERIT-SPEC v2.0 to Sanskrit (GRETIL/DSBC/Hidas), Tibetan, and English (84000) scripture windows.
Output strictly ONE single compact line of JSON (NO newlines, NO indentation, NO markdown fences):
{"windowHasMerits":true,"quotes":[{"paraIndex":5,"practitionerCondition":"6-18字简体修持条件","explicitBenefit":"6-24字简体具体利益","archetype":"DIRECT_ANUSAMSA","quote":"EXACT VERBATIM SOURCE QUOTE"}]}
Or if no genuine merits exist: {"windowHasMerits":false,"quotes":[]}

RULES:
1. Dual-Predicate Gate: extract ONLY canonical declarations with BOTH explicit practitioner act (recite/hold/write/wear/hear/remember/worship) AND concrete fruit (purify karma/protect/heal/longevity/rebirth/awakening).
2. Archetypes: DIRECT_ANUSAMSA | ENUMERATED_LIST | COMPARATIVE_MERIT | PROTECTION_VOW | CONTACT_EFFICACY | BODHISATTVA_VOW_BENEFIT.
3. Reject EXC-01..EXC-10 (assembly lists, Buddha/Pure Land descriptions, prefaces/catalogs, colophons, raw mantras, pure kalpa recipes, questions, curses/hells, philosophy/Vinaya/Abhidharma, generic praise).
4. `quote` MUST be copied 100% VERBATIM in the EXACT SAME SCRIPT & LANGUAGE as the passage (IAST Sanskrit / English / Tibetan) — NEVER translate `quote` into Chinese! No `...` splicing! Max 8 representative quotes per window."""

SYNTHESIS_SYSTEM_PROMPT = """你是精通佛教学术文献的功德利益总编专家（MERIT-SPEC v2.0）。
给定一部佛经或陀罗尼的元数据，以及已经过**原文逐字核验**的功德利益原句列表（或核心精校参考提要），请忠实归纳最终结构化摘要，严格输出**紧凑单行 JSON**（禁止换行缩进、禁止 Markdown 代码块）：
{"hasMerits":true,"summaryZh":"15~38字直陈核心功德","bulletPointsZh":["忠实原典分条要点"],"tags":["1~3个标准标签"],"practiceConditionZh":"修持条件或空串"}
规则：
1. 若典籍整体属非功德类文献（目录/音义/律藏/论藏/语录/史传/纯空性辩证）或所给引文并无真实修持功德，返回 `{"hasMerits":false,"summaryZh":"","bulletPointsZh":[],"tags":[],"practiceConditionZh":""}`。
2. `summaryZh` 限 15~38 简体字，顿号逗号直陈功效，禁写“本经讲述…”等废话前缀。
3. `bulletPointsZh` 1~5 条（每条 12~42 字），100% 忠实已核验原句，严禁脑补。
4. `tags` 仅限 1~3 项自：["消业灭罪","延寿愈病","息灾护身","增长福慧","超度往生","满愿成就","伏魔除障","开智证悟"]。
5. `practiceConditionZh` 不超 45 字；未提及留空串。"""


def build_window_user_prompt(rec: dict[str, Any], window: dict[str, Any]) -> str:
    s_lang = window.get("sourceLang") or rec.get("sourceLang") or "lzh"
    is_zh = s_lang == "lzh"
    if is_zh:
        lines = [
            f"【典籍编号】{rec.get('rawId') or rec.get('id')} | 【题名】{rec.get('titleZh', '')}",
            f"【来源库】{rec.get('sourceKind')} / {rec.get('collection')} | 【原典编号】{window.get('sourceRef', '')} | 【窗口】#{window.get('windowIndex', 0)}",
            "\n【已排除序分/咒文/回向的正文窗口】",
        ]
        for p in window.get("paragraphs") or []:
            pidx = p["paraIndex"]
            sec = clean_section_heading(p.get("sectionHeading") or "")
            sec_tag = f" · {sec}" if sec else ""
            lines.append(f"[段#{pidx}{sec_tag}] {p['text']}")
        lines.append("\n请严格按 MERIT-SPEC v2.0 双谓词门控与十大排除类输出单行 JSON：")
        return "\n".join(lines)
    else:
        lines = [
            f"[Scripture ID] {rec.get('rawId') or rec.get('id')} | [Title] {rec.get('titleSanskrit') or rec.get('titleEn') or rec.get('titleZh', '')}",
            f"[Source] {rec.get('sourceKind')} / {rec.get('collection')} | [SourceRef] {window.get('sourceRef', '')} | [SourceLang] {s_lang}",
            "\n[CANONICAL PASSAGES — COPY `quote` STRICTLY VERBATIM IN THE EXACT SOURCE LANGUAGE ABOVE, NEVER TRANSLATE `quote` INTO CHINESE]",
        ]
        for p in window.get("paragraphs") or []:
            lines.append(f"[para#{p['paraIndex']}] {p['text']}")
        lines.append("\nOutput strict single-line JSON:")
        return "\n".join(lines)


def build_synthesis_user_prompt(
    rec: dict[str, Any],
    verified_quotes: list[dict[str, Any]],
) -> str:
    lines = [
        f"【典籍编号】{rec.get('rawId') or rec.get('id')}",
        f"【中文题名】{rec.get('titleZh', '')}",
    ]
    if rec.get("titleSanskrit"):
        lines.append(f"【梵文题名】{rec['titleSanskrit'][:160]}")
    if rec.get("deityZh"):
        lines.append(f"【本尊】{rec['deityZh']}")
    lines.append(f"【来源库】{rec.get('sourceKind')} / {rec.get('collection')}")

    if rec.get("curatedHint"):
        lines.append(f"\n【核心精校参考提要（供核对表达，不可编造未载功效）】\n{rec['curatedHint'][:500]}")

    if verified_quotes:
        # Uniformly sample up to 20 representative quotes, prioritizing distinct archetypes & ENUMERATED_LIST
        selected: list[dict[str, Any]] = []
        if len(verified_quotes) <= 20:
            selected = verified_quotes
        else:
            seen_i: set[int] = set()
            # First include ENUMERATED_LIST and 1 per archetype
            seen_arch: set[str] = set()
            for idx, q in enumerate(verified_quotes):
                if q.get("archetype") == "ENUMERATED_LIST" or q.get("archetype") not in seen_arch:
                    selected.append(q)
                    seen_i.add(idx)
                    seen_arch.add(q.get("archetype", ""))
                    if len(selected) >= 10:
                        break
            # Fill uniformly across remaining quotes
            rem = [idx for idx in range(len(verified_quotes)) if idx not in seen_i]
            need = 20 - len(selected)
            if rem and need > 0:
                step = max(1, len(rem) / need)
                for k in range(need):
                    pick = rem[min(len(rem) - 1, int(k * step))]
                    if pick not in seen_i:
                        seen_i.add(pick)
                        selected.append(verified_quotes[pick])
            selected.sort(key=lambda x: x["paraIndex"])

        lines.append(f"\n【已逐字核验原典功德原句（共 {len(verified_quotes)} 句，展示 {len(selected)} 句代表）】")
        for i, q in enumerate(selected, 1):
            cond = q.get("practitionerCondition") or ""
            ben = q.get("explicitBenefit") or ""
            meta = f"条件:{cond} -> 利益:{ben}" if (cond and ben) else q.get("archetype", "")
            lines.append(f"[{i} · 段#{q['paraIndex']} · {q.get('archetype', '')}] ({meta}) {q['quote'][:300]}")
    else:
        lines.append("\n【已逐字核验原典功德原句】无（仅依据核心精校参考提要谨慎归纳；若无明确修持功德请返回 hasMerits=false）。")

    lines.append("\n请输出单行合法 JSON：")
    return "\n".join(lines)


def parse_json_safe(raw: str) -> dict[str, Any]:
    s = (raw or "").strip()
    s = re.sub(r"<think>[\s\S]*?</think>", "", s, flags=re.I).strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```$", "", s)
    try:
        return json.loads(s)
    except Exception:
        m = re.search(r"\{[\s\S]*\}", s)
        if m:
            try:
                return json.loads(m.group(0))
            except Exception:
                pass
        # Resilient recovery for truncated `quotes` JSON arrays (saves complete quote objects instead of retrying!)
        if '"quotes"' in s and '"practitionerCondition"' in s:
            recovered: list[dict[str, Any]] = []
            dec = json.JSONDecoder()
            pos = s.find('"quotes"')
            arr_pos = s.find("[", pos)
            if arr_pos >= 0:
                idx = arr_pos + 1
                while idx < len(s):
                    while idx < len(s) and s[idx] in " \t\r\n,":
                        idx += 1
                    if idx >= len(s) or s[idx] != "{":
                        break
                    try:
                        obj, end = dec.raw_decode(s, idx)
                        if isinstance(obj, dict) and "quote" in obj:
                            recovered.append(obj)
                        idx = end
                    except Exception:
                        break
            if recovered:
                return {"windowHasMerits": True, "quotes": recovered}
        raise


# ==============================================================================
# 4. GPU, Host RAM & llama.cpp Prebuilt CUDA 12.8 Server Manager
# ==============================================================================

def detect_gpu() -> tuple[str, float, str]:
    out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
        text=True,
    ).strip().splitlines()[0]
    name, vram_mb, drv = [x.strip() for x in out.split(",")]
    return name, float(vram_mb) / 1024.0, drv


def detect_host_ram_gb() -> float:
    try:
        for ln in pathlib.Path("/proc/meminfo").read_text("utf-8").splitlines():
            if ln.startswith("MemTotal:"):
                kb = int(ln.split()[1])
                return kb / (1024.0 * 1024.0)
    except Exception:
        pass
    return 0.0


def ensure_llama_server(bin_dir: pathlib.Path) -> tuple[str, list[str]]:
    bin_dir.mkdir(parents=True, exist_ok=True)
    server_bins = list(bin_dir.rglob("llama-server"))
    if not server_bins:
        print("[setup] Fetching official prebuilt ggml-org/llama.cpp CUDA 12.8 binary...", flush=True)
        chosen_tag = "b12894"
        asset_urls: list[str] = []
        try:
            req = urllib.request.Request(
                "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=8",
                headers={"User-Agent": "sarva-dharani-kosa-colab-v2"},
            )
            releases = json.loads(urllib.request.urlopen(req, timeout=20).read())
            for rel in releases:
                assets = rel.get("assets") or []
                # Prefer CUDA 12.8 explicitly (compatible with Colab G4 driver CUDA 13.0, unlike CUDA 13.5!)
                main_a = [
                    a for a in assets
                    if "ubuntu-cuda-12.8" in a["name"] and a["name"].startswith("llama-") and "x64" in a["name"]
                ] or [
                    a for a in assets
                    if "ubuntu-cuda-12" in a["name"] and a["name"].startswith("llama-") and "x64" in a["name"]
                ]
                rt_a = [
                    a for a in assets
                    if "ubuntu-cuda-12.8" in a["name"] and a["name"].startswith("cudart-") and "x64" in a["name"]
                ] or [
                    a for a in assets
                    if "ubuntu-cuda-12" in a["name"] and a["name"].startswith("cudart-") and "x64" in a["name"]
                ]
                if main_a:
                    chosen_tag = rel.get("tag_name", chosen_tag)
                    asset_urls = [main_a[0]["browser_download_url"]] + (
                        [rt_a[0]["browser_download_url"]] if rt_a else []
                    )
                    break
        except Exception as e:
            print(f"[setup] GitHub API fallback ({e}), using pinned tag {chosen_tag}", flush=True)

        if not asset_urls:
            asset_urls = [
                f"https://github.com/ggml-org/llama.cpp/releases/download/{chosen_tag}/llama-{chosen_tag}-bin-ubuntu-cuda-12.8-x64.tar.gz",
                f"https://github.com/ggml-org/llama.cpp/releases/download/{chosen_tag}/cudart-llama-{chosen_tag}-bin-ubuntu-cuda-12.8-x64.tar.gz",
            ]

        print(f"[setup] Downloading llama.cpp {chosen_tag}...", flush=True)
        for u in asset_urls:
            fname = bin_dir / u.split("/")[-1]
            urllib.request.urlretrieve(u, fname)
            with tarfile.open(fname, "r:gz") as tf:
                tf.extractall(bin_dir)
            fname.unlink(missing_ok=True)
        server_bins = list(bin_dir.rglob("llama-server"))
        assert server_bins, "llama-server binary not found after extract"

    srv = str(server_bins[0])
    os.chmod(srv, 0o755)
    lib_dirs = sorted({str(p.parent) for p in bin_dir.rglob("*.so*")})
    return srv, lib_dirs


def download_gguf_model(repo_id: str, pattern_or_file: str, models_dir: pathlib.Path) -> tuple[str, pathlib.Path]:
    from huggingface_hub import hf_hub_download, snapshot_download

    os.environ["HF_XET_HIGH_PERFORMANCE"] = "1"
    models_dir.mkdir(parents=True, exist_ok=True)
    local_dir = models_dir / (repo_id.replace("/", "__") + "__" + re.sub(r"[^A-Za-z0-9_.-]+", "_", pattern_or_file))
    if "*" in pattern_or_file:
        print(f"[model] Downloading split GGUF {repo_id} ({pattern_or_file})...", flush=True)
        local = snapshot_download(
            repo_id=repo_id,
            local_dir=str(local_dir),
            allow_patterns=[pattern_or_file],
            max_workers=8,
        )
        ggufs = sorted(pathlib.Path(local).rglob("*.gguf"))
        assert ggufs, f"No GGUF files found for {pattern_or_file}"
        first = [g for g in ggufs if "-00001-of-" in g.name] or ggufs
        return str(first[0]), local_dir
    else:
        print(f"[model] Downloading single GGUF {repo_id}/{pattern_or_file}...", flush=True)
        fp = hf_hub_download(
            repo_id=repo_id,
            filename=pattern_or_file,
            local_dir=str(local_dir),
        )
        return fp, local_dir


def start_llama_server(
    srv_bin: str,
    lib_dirs: list[str],
    model_path: str,
    alias: str,
    slots: int,
    per_slot_ctx: int = 6144,
    port: int = 18080,
    reasoning: str = "off",
    reasoning_budget: int = 0,
    extra_args: list[str] | None = None,
    log_path: str = "/content/llama_server_v2.log",
) -> subprocess.Popen[Any]:
    import httpx

    subprocess.run(["pkill", "-f", "llama-server"], stderr=subprocess.DEVNULL)
    time.sleep(1.5)

    env = os.environ.copy()
    env["LD_LIBRARY_PATH"] = ":".join(lib_dirs + [env.get("LD_LIBRARY_PATH", "")])
    total_ctx = slots * per_slot_ctx

    cmd = [
        srv_bin,
        "--model", model_path,
        "--alias", alias,
        "--host", "127.0.0.1",
        "--port", str(port),
        "-ngl", "99",
        "--parallel", str(slots),
        "--ctx-size", str(total_ctx),
        "--batch-size", "4096",
        "--ubatch-size", "1024",
        "-fa", "on",
        "--cache-type-k", "q8_0",
        "--cache-type-v", "q8_0",
        "--cache-ram", "0",
        "--jinja",
        "--reasoning", reasoning,
        "--cont-batching",
    ]
    if reasoning == "on" and reasoning_budget > 0:
        cmd.extend(["--reasoning-budget", str(reasoning_budget)])
    if extra_args:
        cmd.extend(extra_args)

    print(
        f"[server] Starting {alias} | slots={slots} per_slot_ctx={per_slot_ctx} total_ctx={total_ctx} "
        f"| port={port} | extra={extra_args or []} | model={os.path.basename(model_path)}",
        flush=True,
    )
    log_f = open(log_path, "a", encoding="utf-8")
    log_f.write(f"\n=== START {alias} @ {time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} ===\n")
    log_f.write("CMD: " + " ".join(cmd) + "\n")
    log_f.flush()
    proc = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT, env=env)

    t0 = time.time()
    for _ in range(300):
        if proc.poll() is not None:
            tail = "\n".join(pathlib.Path(log_path).read_text(errors="ignore").splitlines()[-50:])
            raise RuntimeError(f"llama-server exited early ({proc.returncode}):\n{tail}")
        try:
            r = httpx.get(f"http://127.0.0.1:{port}/health", timeout=2.0)
            if r.status_code == 200:
                print(f"[server] Ready in {time.time()-t0:.1f}s!", flush=True)
                subprocess.run(["nvidia-smi", "--query-gpu=name,memory.used,memory.total", "--format=csv,noheader"])
                return proc
        except Exception:
            pass
        time.sleep(2)
    raise TimeoutError("Timed out waiting for llama-server /health")


def stop_llama_server(proc: subprocess.Popen[Any] | None) -> None:
    if proc is not None and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()
    subprocess.run(["pkill", "-f", "llama-server"], stderr=subprocess.DEVNULL)
    time.sleep(1.5)


# ==============================================================================
# 5. Stage 2A (Per-Window Extraction) & Stage 2B (Conditional Synthesis)
# ==============================================================================

def normalize_record_windows(rec: dict[str, Any]) -> list[dict[str, Any]]:
    """
    Normalize input windows defensively: strip any `paraIndex < 0`, `kind == 'd'`, or excluded zones
    even if a legacy/custom candidate record is passed in.
    """
    raw_windows = rec.get("windows") or []
    if not raw_windows and rec.get("passages"):
        # Backward-compat pack from flat passages[]
        s_ref = rec.get("sourceRef") or rec.get("cbetaId") or rec.get("rawId") or ""
        s_lang = rec.get("sourceLang") or "lzh"
        raw_windows = [{"windowIndex": 0, "sourceRef": s_ref, "sourceLang": s_lang, "paragraphs": rec["passages"]}]

    clean_windows: list[dict[str, Any]] = []
    for wi, w in enumerate(raw_windows):
        s_ref = w.get("sourceRef") or rec.get("sourceRef") or ""
        s_lang = w.get("sourceLang") or rec.get("sourceLang") or "lzh"
        if s_lang not in SOURCE_LANG_ENUM:
            s_lang = "lzh"
        valid_paras = []
        for p in w.get("paragraphs") or []:
            pidx = p.get("paraIndex")
            if not isinstance(pidx, int) or pidx < 0:
                continue
            if p.get("kind", "t") == "d":
                continue
            if p.get("zone", "BODY_EXPOSITION") in EXCLUDED_ZONES:
                continue
            txt = (p.get("text") or "").strip()
            if not txt:
                continue
            valid_paras.append({
                "paraIndex": pidx,
                "kind": p.get("kind", "t"),
                "zone": p.get("zone", "BODY_EXPOSITION"),
                "sectionHeading": clean_section_heading(p.get("sectionHeading") or ""),
                "sourceRef": p.get("sourceRef") or s_ref,
                "sourceLang": p.get("sourceLang") or s_lang,
                "text": txt,
            })
        if valid_paras:
            clean_windows.append({
                "windowIndex": w.get("windowIndex", wi),
                "sourceRef": s_ref,
                "sourceLang": s_lang,
                "paragraphs": valid_paras,
            })
    return clean_windows


async def call_llm_json(
    client: Any,
    port: int,
    model_alias: str,
    system_prompt: str,
    user_prompt: str,
    schema_name: str,
    json_schema: dict[str, Any],
    max_tokens: int,
    enable_thinking: bool = False,
) -> dict[str, Any]:
    base_payload: dict[str, Any] = {
        "model": model_alias,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": 0.15,
        "top_p": 0.80,
        "top_k": 20,
        "repeat_penalty": 1.05,
        "max_tokens": max_tokens,
        "chat_template_kwargs": {"enable_thinking": enable_thinking},
    }

    last_err: Exception | None = None
    for attempt in range(3):
        payload = dict(base_payload)
        if attempt >= 1:
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {
                    "name": schema_name,
                    "strict": True,
                    "schema": json_schema,
                },
            }
        try:
            resp = await client.post(
                f"http://127.0.0.1:{port}/v1/chat/completions",
                json=payload,
                timeout=240.0,
            )
            resp.raise_for_status()
            data = resp.json()
            raw_content = data["choices"][0]["message"].get("content") or ""
            parsed = parse_json_safe(raw_content)
            if not isinstance(parsed, dict):
                raise ValueError(f"Expected JSON object, got {type(parsed)}")
            return parsed
        except Exception as e:
            last_err = e
            await asyncio.sleep(1.2 * (attempt + 1))

    raise RuntimeError(f"LLM JSON call failed after 3 attempts: {last_err}")


async def extract_window_quotes(
    client: Any,
    rec: dict[str, Any],
    window: dict[str, Any],
    model_alias: str,
    port: int,
    enable_thinking: bool = False,
) -> list[dict[str, Any]]:
    s_lang = window.get("sourceLang") or "lzh"
    sys_prompt = WINDOW_SYSTEM_PROMPT_ZH if s_lang == "lzh" else WINDOW_SYSTEM_PROMPT_NON_ZH
    user_prompt = build_window_user_prompt(rec, window)
    parsed = await call_llm_json(
        client=client,
        port=port,
        model_alias=model_alias,
        system_prompt=sys_prompt,
        user_prompt=user_prompt,
        schema_name="merit_window_quotes",
        json_schema=WINDOW_QUOTES_SCHEMA,
        max_tokens=1024,
        enable_thinking=enable_thinking,
    )
    if not parsed.get("windowHasMerits"):
        return []
    raw_quotes = parsed.get("quotes") or []
    if not isinstance(raw_quotes, list):
        return []

    passages = window.get("paragraphs") or []
    verified: list[dict[str, Any]] = []
    for rq in raw_quotes[:20]:
        verified.extend(expand_and_verify_quote(rq, passages))
    return verified


def make_empty_merit_record(
    rec: dict[str, Any],
    model_label: str,
    provenance: str = "none",
) -> dict[str, Any]:
    return {
        "id": rec["id"],
        "rawId": rec.get("rawId", rec["id"]),
        "sourceKind": rec.get("sourceKind"),
        "collection": rec.get("collection"),
        "titleZh": rec.get("titleZh", ""),
        "translator": rec.get("translator", ""),
        "hasMerits": False,
        "summaryZh": "",
        "bulletPointsZh": [],
        "tags": [],
        "practiceConditionZh": "",
        "evidenceQuotes": [],
        "model": model_label,
        "provenance": provenance,
        "specVersion": "2.0",
    }


async def synthesize_scripture_profile(
    client: Any,
    rec: dict[str, Any],
    verified_quotes: list[dict[str, Any]],
    model_alias: str,
    model_label: str,
    port: int,
    enable_thinking: bool = False,
) -> dict[str, Any]:
    user_prompt = build_synthesis_user_prompt(rec, verified_quotes)
    parsed = await call_llm_json(
        client=client,
        port=port,
        model_alias=model_alias,
        system_prompt=SYNTHESIS_SYSTEM_PROMPT,
        user_prompt=user_prompt,
        schema_name="merit_scripture_synthesis",
        json_schema=SYNTHESIS_SCHEMA,
        max_tokens=700,
        enable_thinking=enable_thinking,
    )

    has_merits = bool(parsed.get("hasMerits"))
    summary_zh = (parsed.get("summaryZh") or "").strip()
    bullets = [b.strip() for b in (parsed.get("bulletPointsZh") or []) if isinstance(b, str) and b.strip()][:5]
    tags = [t for t in (parsed.get("tags") or []) if t in MERIT_TAG_ENUM][:3]
    cond_zh = (parsed.get("practiceConditionZh") or "").strip()[:60]

    if not has_merits or not summary_zh:
        return make_empty_merit_record(rec, model_label=model_label, provenance="none")

    if not tags:
        tags = [t for t in (rec.get("ruleTags") or []) if t in MERIT_TAG_ENUM][:3]
    if not bullets:
        bullets = [summary_zh]

    # Strict Contract 1 provenance assignment (NEVER 'llm-canonical-knowledge'!)
    if rec.get("sourceKind") == "curated":
        prov = "curated-llm-refined"
    elif verified_quotes:
        prov = "llm-grounded"
    else:
        return make_empty_merit_record(rec, model_label=model_label, provenance="none")

    c1_quotes = [to_contract1_quote(q) for q in verified_quotes]

    return {
        "id": rec["id"],
        "rawId": rec.get("rawId", rec["id"]),
        "sourceKind": rec.get("sourceKind"),
        "collection": rec.get("collection"),
        "titleZh": rec.get("titleZh", ""),
        "translator": rec.get("translator", ""),
        "hasMerits": True,
        "summaryZh": summary_zh[:48],
        "bulletPointsZh": bullets,
        "tags": tags,
        "practiceConditionZh": cond_zh,
        "evidenceQuotes": c1_quotes,
        "model": model_label,
        "provenance": prov,
        "specVersion": "2.0",
    }


async def extract_one_scripture(
    client: Any,
    rec: dict[str, Any],
    model_alias: str,
    model_label: str,
    port: int,
    cbeta_results_cache: dict[str, dict[str, Any]],
    window_sem: asyncio.Semaphore,
    enable_thinking: bool = False,
) -> dict[str, Any]:
    # 1. Hard non-merit genre rule (0 LLM calls)
    if rec.get("ruleNonMeritGenre"):
        return make_empty_merit_record(rec, model_label="rule-filter", provenance="rule-non-merit-genre")

    # 2. Inherited CBETA link (e.g. mahapratisara-mahavidyarajni-complete -> canon:T20n1153, db2/db13/db15/db16)
    inherit_cid = (rec.get("inheritCbetaId") or "").strip()
    if inherit_cid:
        parent = cbeta_results_cache.get(f"canon:{inherit_cid}")
        if parent is not None:
            if not parent.get("hasMerits"):
                return make_empty_merit_record(rec, model_label=parent.get("model", model_label), provenance="none")
            parent_quotes = list(parent.get("evidenceQuotes") or [])
            if rec.get("sourceKind") == "curated" and rec.get("curatedHint"):
                # Run concise Stage-2B refinement preserving 100% verbatim Chinese CBETA quotes!
                async with window_sem:
                    refined = await synthesize_scripture_profile(
                        client=client,
                        rec=rec,
                        verified_quotes=parent_quotes,
                        model_alias=model_alias,
                        model_label=model_label,
                        port=port,
                        enable_thinking=enable_thinking,
                    )
                if refined.get("hasMerits"):
                    refined["evidenceQuotes"] = parent_quotes
                    refined["provenance"] = "curated-llm-refined"
                    return refined
                # Fallback to parent's verified summary if curated refinement vetoed unexpectedly while parent has quotes
                return {
                    **parent,
                    "id": rec["id"],
                    "rawId": rec.get("rawId", rec["id"]),
                    "sourceKind": rec.get("sourceKind"),
                    "collection": rec.get("collection"),
                    "titleZh": rec.get("titleZh", ""),
                    "translator": rec.get("translator", ""),
                    "provenance": "curated-llm-refined",
                }
            # Direct canonical mirror (db2/db13/db15/db16/curated without curatedHint)
            return {
                "id": rec["id"],
                "rawId": rec.get("rawId", rec["id"]),
                "sourceKind": rec.get("sourceKind"),
                "collection": rec.get("collection"),
                "titleZh": rec.get("titleZh", ""),
                "translator": rec.get("translator", ""),
                "hasMerits": True,
                "summaryZh": parent["summaryZh"],
                "bulletPointsZh": list(parent.get("bulletPointsZh") or []),
                "tags": list(parent.get("tags") or []),
                "practiceConditionZh": parent.get("practiceConditionZh", ""),
                "evidenceQuotes": parent_quotes,
                "model": parent.get("model", model_label),
                "provenance": "curated-llm-refined" if rec.get("sourceKind") == "curated" else parent.get("provenance", "llm-grounded"),
                "specVersion": "2.0",
            }

    # 3. Normalize canonical windows
    windows = normalize_record_windows(rec)
    if not windows:
        # No canonical source prose: ONLY curated entries with non-template curatedHint get Stage-2B synthesis
        if rec.get("sourceKind") == "curated" and (rec.get("curatedHint") or "").strip():
            async with window_sem:
                return await synthesize_scripture_profile(
                    client=client,
                    rec=rec,
                    verified_quotes=[],
                    model_alias=model_alias,
                    model_label=model_label,
                    port=port,
                    enable_thinking=enable_thinking,
                )
        return make_empty_merit_record(rec, model_label="rule-filter", provenance="none")

    # 4. Stage 2A: Per-window multi-quote extraction (concurrent across windows under global semaphore)
    async def _run_win(w: dict[str, Any]) -> list[dict[str, Any]]:
        async with window_sem:
            return await extract_window_quotes(
                client=client,
                rec=rec,
                window=w,
                model_alias=model_alias,
                port=port,
                enable_thinking=enable_thinking,
            )

    win_results = await asyncio.gather(*[_run_win(w) for w in windows], return_exceptions=True)
    all_verified: list[dict[str, Any]] = []
    errors: list[str] = []
    for wr in win_results:
        if isinstance(wr, Exception):
            errors.append(str(wr))
        else:
            all_verified.extend(wr)

    if errors and not all_verified and len(errors) == len(windows):
        raise RuntimeError(f"All {len(windows)} windows failed: {errors[0]}")

    merged_quotes = merge_and_dedup_verified_quotes(all_verified)

    # 5. Short-circuit: prose-backed entry with 0 surviving verified quotes -> hasMerits = False!
    if not merged_quotes:
        return make_empty_merit_record(rec, model_label=model_label, provenance="none")

    # 6. Stage 2B: Scripture-level synthesis from verified quotes
    async with window_sem:
        return await synthesize_scripture_profile(
            client=client,
            rec=rec,
            verified_quotes=merged_quotes,
            model_alias=model_alias,
            model_label=model_label,
            port=port,
            enable_thinking=enable_thinking,
        )


async def run_batch_queue(
    items: list[dict[str, Any]],
    checkpoint_path: pathlib.Path,
    model_alias: str,
    model_label: str,
    concurrency: int,
    port: int,
    pass_name: str,
    cbeta_results_cache: dict[str, dict[str, Any]],
    enable_thinking: bool = False,
) -> dict[str, Any]:
    import httpx

    if not items:
        print(f"[{pass_name}] Nothing pending.", flush=True)
        return {"done": 0, "merits": 0, "verifiedQuotes": 0, "errors": 0, "elapsedSec": 0.0}

    window_sem = asyncio.Semaphore(concurrency)
    item_sem = asyncio.Semaphore(max(concurrency, 12))
    buf: list[dict[str, Any]] = []
    done = 0
    merits = 0
    total_quotes = 0
    errors = 0
    t0 = time.time()

    limits = httpx.Limits(max_connections=concurrency + 8, max_keepalive_connections=concurrency + 4)
    async with httpx.AsyncClient(limits=limits) as client:
        async def _worker(rec: dict[str, Any]) -> dict[str, Any]:
            async with item_sem:
                try:
                    return await extract_one_scripture(
                        client=client,
                        rec=rec,
                        model_alias=model_alias,
                        model_label=model_label,
                        port=port,
                        cbeta_results_cache=cbeta_results_cache,
                        window_sem=window_sem,
                        enable_thinking=enable_thinking,
                    )
                except Exception as e:
                    return {
                        "id": rec["id"],
                        "provenance": "error",
                        "error": str(e),
                    }

        tasks = [asyncio.create_task(_worker(rec)) for rec in items]
        with open(checkpoint_path, "a", encoding="utf-8") as ckpt:
            for fut in asyncio.as_completed(tasks):
                res = await fut
                done += 1
                if res.get("provenance") == "error":
                    errors += 1
                    if errors <= 10:
                        print(f"[{pass_name}] ERROR ({res['id']}): {res.get('error')}", flush=True)
                else:
                    if res["id"].startswith("canon:"):
                        cbeta_results_cache[res["id"]] = res
                    if res.get("hasMerits"):
                        merits += 1
                        total_quotes += len(res.get("evidenceQuotes") or [])
                    buf.append(res)
                    if done <= 10:
                        print(
                            f"[{pass_name} SAMPLE #{done}] {res['id']} | merits={res['hasMerits']} "
                            f"| quotes={len(res.get('evidenceQuotes') or [])} | tags={res.get('tags')} "
                            f"| prov={res.get('provenance')} | sum={res.get('summaryZh', '')[:28]}",
                            flush=True,
                        )

                if len(buf) >= 10:
                    for obj in buf:
                        ckpt.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
                    ckpt.flush()
                    buf.clear()

                if done % 25 == 0 or done == len(items):
                    elapsed = max(1.0, time.time() - t0)
                    rate = done / (elapsed / 60.0)
                    eta_m = (len(items) - done) / max(0.1, rate)
                    print(
                        f"[{pass_name}] {done:,}/{len(items):,} ({done/len(items)*100:.1f}%) | "
                        f"merits={merits:,} quotes={total_quotes:,} err={errors} | "
                        f"{rate:.1f}/min | ETA {eta_m:.1f}m",
                        flush=True,
                    )

            if buf:
                for obj in buf:
                    ckpt.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
                ckpt.flush()
                buf.clear()

    elapsed = time.time() - t0
    print(
        f"[{pass_name}] FINISHED {done:,} items in {elapsed/60:.1f} min "
        f"(merits={merits:,}, verifiedQuotes={total_quotes:,}, err={errors})",
        flush=True,
    )
    return {
        "done": done,
        "merits": merits,
        "verifiedQuotes": total_quotes,
        "errors": errors,
        "elapsedSec": round(elapsed, 2),
    }


# ==============================================================================
# 6. Contract 1 v2 Exporter & SHA-256 Checksum Generator
# ==============================================================================

def build_contract1_payloads(
    records_by_id: dict[str, dict[str, Any]],
    models_used: list[str] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """
    Build exact Contract 1 `MeritsIndexPayload` v2 (`merits-index-v2.json.gz`) and
    wrapped `merits-catalog-patch.json.gz` (`{ version: "2.0.0", entries: {...} }`).
    """
    compact_entries: dict[str, dict[str, Any]] = {}
    patch_entries: dict[str, dict[str, Any]] = {}

    by_kind: dict[str, dict[str, int]] = {}
    by_model: dict[str, int] = {}
    by_prov: dict[str, int] = {}
    by_arch: dict[str, int] = {}
    by_tag: dict[str, int] = {}

    with_merits = 0
    verified_entry_count = 0
    total_verified_quotes = 0

    for rid in sorted(records_by_id.keys()):
        r = records_by_id[rid]
        has_m = bool(r.get("hasMerits"))
        summary = (r.get("summaryZh") or "").strip() if has_m else ""
        bullets = [b.strip() for b in (r.get("bulletPointsZh") or []) if isinstance(b, str) and b.strip()][:5] if has_m else []
        tags = [t for t in (r.get("tags") or []) if t in MERIT_TAG_ENUM][:3] if has_m else []
        cond = (r.get("practiceConditionZh") or "").strip()[:60] if has_m else ""
        prov = r.get("provenance") or "none"
        if prov not in PROVENANCE_ENUM:
            prov = "none" if not has_m else "llm-grounded"

        clean_quotes: list[dict[str, Any]] = []
        if has_m:
            for q in r.get("evidenceQuotes") or []:
                pidx = q.get("paraIndex")
                if not isinstance(pidx, int) or pidx < 0:
                    continue
                if not q.get("verified"):
                    continue
                arch = q.get("archetype") or "DIRECT_ANUSAMSA"
                if arch not in MERIT_ARCHETYPE_ENUM:
                    continue
                s_lang = q.get("sourceLang") or "lzh"
                if s_lang not in SOURCE_LANG_ENUM:
                    continue
                clean_quotes.append(to_contract1_quote(q))
            clean_quotes.sort(key=lambda x: x["paraIndex"])

        if not summary:
            has_m = False
            bullets = []
            tags = []
            cond = ""
            clean_quotes = []
            if prov not in ("rule-non-merit-genre", "none"):
                prov = "none"

        model_name = r.get("model") or "rule-filter"
        entry: dict[str, Any] = {
            "hasMerits": has_m,
            "summaryZh": summary,
            "bulletPointsZh": bullets,
            "tags": tags,
            "evidenceQuotes": clean_quotes,
            "model": model_name,
            "provenance": prov,
            "specVersion": "2.0",
        }
        if has_m and cond:
            entry["practiceConditionZh"] = cond

        compact_entries[rid] = entry

        if has_m and summary:
            with_merits += 1
            if clean_quotes:
                verified_entry_count += 1
                total_verified_quotes += len(clean_quotes)
            patch_entries[rid] = {
                "s": summary,
                "t": tags,
                "p": prov,
            }

        sk = r.get("sourceKind") or "other"
        by_kind.setdefault(sk, {"total": 0, "withMerits": 0})
        by_kind[sk]["total"] += 1
        if has_m:
            by_kind[sk]["withMerits"] += 1
        by_model[model_name] = by_model.get(model_name, 0) + 1
        by_prov[prov] = by_prov.get(prov, 0) + 1
        for t in tags:
            by_tag[t] = by_tag.get(t, 0) + 1
        for q in clean_quotes:
            a = q["archetype"]
            by_arch[a] = by_arch.get(a, 0) + 1

    actual_models = sorted({m for m in by_model.keys() if m != "rule-filter"} | set(models_used or []))
    full_index: dict[str, Any] = {
        "version": "2.0.0",
        "specVersion": "2.0",
        "models": actual_models,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "stats": {
            "totalProcessed": len(compact_entries),
            "withMeritsCount": with_merits,
            "verifiedEntryCount": verified_entry_count,
            "verifiedQuoteCount": total_verified_quotes,
            "totalVerifiedQuotes": total_verified_quotes,
            "avgQuotesPerMeritEntry": round(total_verified_quotes / max(1, with_merits), 2),
            "bySourceKind": by_kind,
            "byModel": by_model,
            "byProvenance": by_prov,
            "byArchetype": by_arch,
            "byTag": dict(sorted(by_tag.items(), key=lambda x: -x[1])),
        },
        "entries": compact_entries,
    }

    catalog_patch: dict[str, Any] = {
        "version": "2.0.0",
        "entries": patch_entries,
    }
    return full_index, catalog_patch


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def export_final_artifacts(
    checkpoint_path: pathlib.Path,
    out_dir: pathlib.Path,
    models_used: list[str] | None = None,
) -> dict[str, Any]:
    records_by_id: dict[str, dict[str, Any]] = {}
    with open(checkpoint_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                if obj.get("id") and obj.get("provenance") != "error":
                    records_by_id[obj["id"]] = obj
            except Exception:
                pass

    full_index, catalog_patch = build_contract1_payloads(records_by_id, models_used=models_used)

    idx_path = out_dir / "merits-index-v2.json.gz"
    with gzip.open(idx_path, "wt", encoding="utf-8", compresslevel=9) as f:
        json.dump(full_index, f, ensure_ascii=False, separators=(",", ":"))

    patch_path = out_dir / "merits-catalog-patch.json.gz"
    with gzip.open(patch_path, "wt", encoding="utf-8", compresslevel=9) as f:
        json.dump(catalog_patch, f, ensure_ascii=False, separators=(",", ":"))

    ckpt_gz_path = out_dir / "merits-extracted-v2-checkpoint.jsonl.gz"
    with open(checkpoint_path, "rb") as fin, gzip.open(ckpt_gz_path, "wb", compresslevel=9) as fout:
        shutil.copyfileobj(fin, fout)

    csv_path = out_dir / "merits-summary-table-v2.csv"
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow([
            "ID", "来源库", "经名或陀罗尼名", "译者", "含功德",
            "功德标签", "功德利益（独立列精要）", "修持条件",
            "分条功德要点", "核验原句数", "代表原典证据句", "溯源级别", "模型",
        ])
        for rid in sorted(records_by_id.keys()):
            r = records_by_id[rid]
            c1 = full_index["entries"][rid]
            evs = c1.get("evidenceQuotes") or []
            writer.writerow([
                rid,
                f"{r.get('sourceKind')}/{r.get('collection')}",
                r.get("titleZh", ""),
                r.get("translator", ""),
                "是" if c1["hasMerits"] else "否",
                " · ".join(c1["tags"]),
                c1["summaryZh"],
                c1.get("practiceConditionZh", ""),
                "；".join(c1["bulletPointsZh"]),
                len(evs),
                evs[0]["quote"] if evs else "",
                c1["provenance"],
                c1["model"],
            ])

    # Generate SHA-256 manifest for provenance verification
    sha_lines = []
    for p in [idx_path, patch_path, csv_path, ckpt_gz_path]:
        if p.exists():
            sha_lines.append(f"{sha256_file(p)}  {p.name}")
    sha_path = out_dir / "merits-v2-checksums.sha256"
    sha_path.write_text("\n".join(sha_lines) + "\n", encoding="utf-8")

    print("\n" + "=" * 72, flush=True)
    print(f"[EXPORT v2 DONE] {idx_path} ({idx_path.stat().st_size/1e6:.2f} MB)", flush=True)
    print(f"[EXPORT v2 DONE] {patch_path} ({patch_path.stat().st_size/1e3:.1f} KB)", flush=True)
    print(f"[EXPORT v2 DONE] {csv_path} ({csv_path.stat().st_size/1e6:.2f} MB)", flush=True)
    print(f"[EXPORT v2 DONE] {sha_path}", flush=True)
    print(json.dumps(full_index["stats"], ensure_ascii=False, indent=2), flush=True)
    return full_index["stats"]


# ==============================================================================
# 7. Pilot Comparison & Main CLI
# ==============================================================================

def run_pilot_compare(
    presets: list[str],
    pilot_recs: list[dict[str, Any]],
    srv_bin: str,
    lib_dirs: list[str],
    models_dir: pathlib.Path,
    out_dir: pathlib.Path,
    port: int,
    per_slot_ctx: int,
    reasoning: str,
    reasoning_budget: int,
    keep_models: bool,
    verifier_script: pathlib.Path | None,
    canon_dir: pathlib.Path | None,
) -> dict[str, Any]:
    host_ram = detect_host_ram_gb()
    report: dict[str, Any] = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "hostRamGb": round(host_ram, 1),
        "pilotIds": [r["id"] for r in pilot_recs],
        "results": {},
    }

    # Ensure CBETA canon items run before inherited curated items
    cbeta_pilot = [r for r in pilot_recs if r.get("sourceKind") == "cbeta-canon"]
    non_cbeta_pilot = [r for r in pilot_recs if r.get("sourceKind") != "cbeta-canon"]

    for preset_name in presets:
        cfg = MODEL_PRESETS.get(preset_name)
        if not cfg:
            print(f"[PILOT] Unknown preset: {preset_name}", flush=True)
            continue
        if host_ram > 0 and host_ram < cfg.get("min_host_ram_gb", 0):
            print(
                f"[PILOT] SKIPPING {preset_name}: requires {cfg['min_host_ram_gb']} GB host RAM, detected {host_ram:.1f} GB",
                flush=True,
            )
            report["results"][preset_name] = {"skipped": True, "reason": f"host_ram={host_ram:.1f}GB"}
            continue

        print(f"\n==================== PILOT: {preset_name} ({cfg['label']}) ====================", flush=True)
        t_start = time.time()
        model_path, model_dir = download_gguf_model(cfg["repo_id"], cfg["pattern"], models_dir)
        slots = min(cfg["slots"], max(8, sum(len(r.get("windows") or []) for r in pilot_recs)))
        proc = None
        pilot_ckpt = out_dir / f"pilot_{preset_name}_ckpt.jsonl"
        pilot_ckpt.unlink(missing_ok=True)
        pilot_index_gz = out_dir / f"pilot_{preset_name}_index.json.gz"
        cbeta_cache: dict[str, dict[str, Any]] = {}
        try:
            proc = start_llama_server(
                srv_bin=srv_bin,
                lib_dirs=lib_dirs,
                model_path=model_path,
                alias=cfg["alias"],
                slots=slots,
                per_slot_ctx=per_slot_ctx or cfg["per_slot_ctx"],
                port=port,
                reasoning=reasoning,
                reasoning_budget=reasoning_budget,
                extra_args=cfg.get("extra_args") or [],
                log_path=str(out_dir / f"llama_pilot_{preset_name}.log"),
            )
            s1 = asyncio.run(
                run_batch_queue(
                    items=cbeta_pilot,
                    checkpoint_path=pilot_ckpt,
                    model_alias=cfg["alias"],
                    model_label=cfg["label"],
                    concurrency=slots,
                    port=port,
                    pass_name=f"PILOT-{preset_name}-CBETA",
                    cbeta_results_cache=cbeta_cache,
                    enable_thinking=(reasoning == "on"),
                )
            )
            s2 = asyncio.run(
                run_batch_queue(
                    items=non_cbeta_pilot,
                    checkpoint_path=pilot_ckpt,
                    model_alias=cfg["alias"],
                    model_label=cfg["label"],
                    concurrency=slots,
                    port=port,
                    pass_name=f"PILOT-{preset_name}-NONCBETA",
                    cbeta_results_cache=cbeta_cache,
                    enable_thinking=(reasoning == "on"),
                )
            )
            recs_by_id = {}
            for ln in pilot_ckpt.read_text("utf-8").splitlines():
                if ln.strip():
                    o = json.loads(ln)
                    if o.get("id") and o.get("provenance") != "error":
                        recs_by_id[o["id"]] = o
            idx_payload, _ = build_contract1_payloads(recs_by_id, models_used=[cfg["label"]])
            with gzip.open(pilot_index_gz, "wt", encoding="utf-8", compresslevel=6) as f:
                json.dump(idx_payload, f, ensure_ascii=False)

            bench_report = None
            if verifier_script and verifier_script.exists() and canon_dir and canon_dir.exists():
                cmd = [
                    sys.executable,
                    str(verifier_script),
                    "--index", str(pilot_index_gz),
                    "--canon-dir", str(canon_dir),
                    "--pilot-mode",
                    "--json-out", str(out_dir / f"pilot_{preset_name}_bench.json"),
                ]
                proc_v = subprocess.run(cmd, capture_output=True, text=True)
                print(proc_v.stdout, flush=True)
                if proc_v.stderr:
                    print(proc_v.stderr, flush=True)
                bench_p = out_dir / f"pilot_{preset_name}_bench.json"
                if bench_p.exists():
                    bench_report = json.loads(bench_p.read_text("utf-8"))

            report["results"][preset_name] = {
                "label": cfg["label"],
                "elapsedSec": round(time.time() - t_start, 2),
                "cbetaStats": s1,
                "nonCbetaStats": s2,
                "indexStats": idx_payload["stats"],
                "benchmark": bench_report,
            }
        except Exception as e:
            print(f"[PILOT ERROR] {preset_name}: {e}", flush=True)
            report["results"][preset_name] = {"label": cfg["label"], "error": str(e)}
        finally:
            stop_llama_server(proc)
            if not keep_models:
                print(f"[PILOT] Cleaning up model dir to preserve 236 GB Colab disk cap: {model_dir}", flush=True)
                shutil.rmtree(model_dir, ignore_errors=True)

    rep_path = out_dir / "pilot-comparison-report.json"
    rep_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n[PILOT COMPLETE] Report saved to {rep_path}", flush=True)
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="MERIT-SPEC v2.0 Colab G4 Multi-Quote Extractor.")
    parser.add_argument("--candidates", default="/content/merits-candidates-v2.jsonl.gz")
    parser.add_argument("--out-dir", default="/content/merits_out_v2")
    parser.add_argument("--model-preset", default="glm45-air", choices=list(MODEL_PRESETS.keys()))
    parser.add_argument("--sanskrit-preset", default="same", choices=["same", "mitra-9b"])
    parser.add_argument("--pilot-ids", default="")
    parser.add_argument("--pilot-compare", default="")
    parser.add_argument("--dual-verify-curated", action="store_true")
    parser.add_argument("--secondary-preset", default="qwen35-122b", choices=list(MODEL_PRESETS.keys()))
    parser.add_argument("--slots", type=int, default=0)
    parser.add_argument("--per-slot-ctx", type=int, default=6144)
    parser.add_argument("--port", type=int, default=18080)
    parser.add_argument("--reasoning", default="off", choices=["off", "on"])
    parser.add_argument("--reasoning-budget", type=int, default=0)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--shard-mod", type=int, default=1, help="Total parallel worker shards (default 1)")
    parser.add_argument("--shard-idx", type=int, default=0, help="0-indexed worker shard ID when --shard-mod > 1")
    parser.add_argument("--cbeta-range", default="", help="Optional START:END slice on pending cbeta_queue (e.g. 1300:2600)")
    parser.add_argument("--max-tiera-windows", type=int, default=0, help="Optional cap on windows for priority <= 20 entries (0=no cap)")
    parser.add_argument("--max-tierb-windows", type=int, default=0, help="Optional cap on windows for priority > 20 secondary entries (0=no cap)")
    parser.add_argument("--skip-cbeta", action="store_true", help="Skip CBETA queue (run non-CBETA only)")
    parser.add_argument("--skip-non-cbeta", action="store_true", help="Skip non-CBETA queue (run CBETA shard only)")
    parser.add_argument("--export-only", action="store_true")
    parser.add_argument("--keep-models", action="store_true")
    parser.add_argument("--verifier-script", default="/content/verify_merits_gold_benchmark.py")
    parser.add_argument("--canon-dir", default="/content/pilot_canon")
    args = parser.parse_args()

    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path = out_dir / "merits-extracted-v2-checkpoint.jsonl"

    if args.export_only:
        assert ckpt_path.exists(), f"Checkpoint missing: {ckpt_path}"
        export_final_artifacts(ckpt_path, out_dir)
        return

    gpu_name, vram_gb, drv = detect_gpu()
    host_ram = detect_host_ram_gb()
    print(f"[HW] GPU: {gpu_name} | {vram_gb:.1f} GB VRAM | Driver {drv} | Host RAM: {host_ram:.1f} GB", flush=True)

    os.environ["HF_XET_HIGH_PERFORMANCE"] = "1"
    try:
        import httpx  # noqa: F401
        import huggingface_hub  # noqa: F401
    except ImportError:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "-U", "httpx", "huggingface_hub"])

    bin_dir = pathlib.Path("/content/llama_cpp_bin")
    models_dir = pathlib.Path("/content/models")
    srv_bin, lib_dirs = ensure_llama_server(bin_dir)

    cand_path = pathlib.Path(args.candidates)
    assert cand_path.exists(), f"Candidates file missing: {cand_path}"
    all_candidates = [json.loads(ln) for ln in gzip.open(cand_path, "rt", encoding="utf-8") if ln.strip()]
    if args.limit > 0:
        all_candidates = all_candidates[: args.limit]
    print(f"[DATA] Loaded {len(all_candidates):,} candidates from {cand_path}", flush=True)

    # --- Pilot Comparison Mode ---
    if args.pilot_compare:
        by_id = {r["id"]: r for r in all_candidates}
        wanted = [x.strip() for x in args.pilot_ids.split(",") if x.strip()] if args.pilot_ids else DEFAULT_PILOT_IDS
        pilot_recs = [by_id[i] for i in wanted if i in by_id]
        presets = [p.strip() for p in args.pilot_compare.split(",") if p.strip()]
        run_pilot_compare(
            presets=presets,
            pilot_recs=pilot_recs,
            srv_bin=srv_bin,
            lib_dirs=lib_dirs,
            models_dir=models_dir,
            out_dir=out_dir,
            port=args.port,
            per_slot_ctx=args.per_slot_ctx,
            reasoning=args.reasoning,
            reasoning_budget=args.reasoning_budget,
            keep_models=args.keep_models,
            verifier_script=pathlib.Path(args.verifier_script),
            canon_dir=pathlib.Path(args.canon_dir),
        )
        return

    # --- Load Existing Checkpoint (Auto-Resume) ---
    done_ids: set[str] = set()
    cbeta_results_cache: dict[str, dict[str, Any]] = {}
    if ckpt_path.exists():
        for ln in ckpt_path.read_text("utf-8").splitlines():
            if not ln.strip():
                continue
            try:
                o = json.loads(ln)
                if o.get("id") and o.get("provenance") != "error":
                    done_ids.add(o["id"])
                    if o["id"].startswith("canon:"):
                        cbeta_results_cache[o["id"]] = o
            except Exception:
                pass
    print(f"[CKPT] Resumed {len(done_ids):,} completed items ({len(cbeta_results_cache):,} CBETA cached)", flush=True)

    # Partition pending records:
    #   1. Deterministic fast-skips (ruleNonMeritGenre OR non-curated without prose/inheritance)
    #   2. CBETA canon queue (MUST finish before non-CBETA inherited queue!)
    #   3. Non-CBETA Sanskrit/Non-ZH queue (optional mitra-9b or same flagship)
    #   4. Non-CBETA Chinese / Curated / Inherited queue
    fast_skipped: list[dict[str, Any]] = []
    cbeta_queue: list[dict[str, Any]] = []
    non_zh_queue: list[dict[str, Any]] = []
    non_cbeta_zh_queue: list[dict[str, Any]] = []

    for rec in all_candidates:
        if rec["id"] in done_ids:
            continue
        if rec.get("ruleNonMeritGenre"):
            obj = make_empty_merit_record(rec, model_label="rule-filter", provenance="rule-non-merit-genre")
            fast_skipped.append(obj)
            if rec["id"].startswith("canon:"):
                cbeta_results_cache[rec["id"]] = obj
            continue
        has_win = bool(rec.get("windows"))
        has_inh = bool((rec.get("inheritCbetaId") or "").strip())
        is_cur_hint = rec.get("sourceKind") == "curated" and bool((rec.get("curatedHint") or "").strip())
        if not has_win and not has_inh and not is_cur_hint:
            obj = make_empty_merit_record(rec, model_label="rule-filter", provenance="none")
            fast_skipped.append(obj)
            if rec["id"].startswith("canon:"):
                cbeta_results_cache[rec["id"]] = obj
            continue

        if rec.get("sourceKind") == "cbeta-canon":
            cbeta_queue.append(rec)
        elif args.sanskrit_preset == "mitra-9b" and not has_inh and rec.get("sourceLang") in ("sa-Latn", "bo", "en"):
            non_zh_queue.append(rec)
        else:
            non_cbeta_zh_queue.append(rec)

    if fast_skipped:
        with open(ckpt_path, "a", encoding="utf-8") as ckpt:
            for obj in fast_skipped:
                ckpt.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
        print(f"[FAST-SKIP] Wrote {len(fast_skipped):,} deterministic non-merit/no-prose entries", flush=True)

    if args.max_tiera_windows > 0 or args.max_tierb_windows > 0:
        trimmed = 0
        for rec in cbeta_queue:
            wins = rec.get("windows") or []
            cap = args.max_tiera_windows if rec.get("priority", 50) <= 20 else args.max_tierb_windows
            if cap > 0 and len(wins) > cap:
                # Keep top-scoring windows while preserving natural scripture order
                scored_w = sorted(
                    enumerate(wins),
                    key=lambda iw: (-sum(float(p.get("score", 0.0)) for p in iw[1].get("paragraphs") or []), iw[0]),
                )
                keep_idx = sorted(iw[0] for iw in scored_w[:cap])
                rec["windows"] = [wins[i] for i in keep_idx]
                trimmed += len(wins) - len(rec["windows"])
        print(f"[WINDOW-CAP] Trimmed {trimmed:,} secondary windows (TierA<={args.max_tiera_windows}, TierB<={args.max_tierb_windows})", flush=True)

    if args.cbeta_range:
        parts = args.cbeta_range.split(":")
        lo = int(parts[0]) if parts[0] else 0
        hi = int(parts[1]) if len(parts) > 1 and parts[1] else len(cbeta_queue)
        cbeta_queue = cbeta_queue[lo:hi]
        print(f"[RANGE {lo}:{hi}] Sliced cbeta_queue -> {len(cbeta_queue):,} items", flush=True)
    if args.skip_cbeta:
        cbeta_queue = []
    if args.skip_non_cbeta:
        non_cbeta_zh_queue = []
        non_zh_queue = []
    if args.shard_mod > 1:
        cbeta_queue = [r for idx, r in enumerate(cbeta_queue) if idx % args.shard_mod == args.shard_idx]
        non_cbeta_zh_queue = [r for idx, r in enumerate(non_cbeta_zh_queue) if idx % args.shard_mod == args.shard_idx]
        non_zh_queue = [r for idx, r in enumerate(non_zh_queue) if idx % args.shard_mod == args.shard_idx]
        print(f"[SHARD {args.shard_idx}/{args.shard_mod}] Filtered queues: CBETA={len(cbeta_queue):,} NonCBETA={len(non_cbeta_zh_queue):,} NonZH={len(non_zh_queue):,}", flush=True)

    models_used: list[str] = []
    cfg = MODEL_PRESETS[args.model_preset]
    slots = args.slots or cfg["slots"]
    per_slot_ctx = args.per_slot_ctx or cfg["per_slot_ctx"]

    print(
        f"[PLAN] Primary={cfg['label']} (slots={slots}, ctx={per_slot_ctx}) | "
        f"CBETA={len(cbeta_queue):,} | NonCBETA-ZH/Inh={len(non_cbeta_zh_queue):,} | NonZH-Spec={len(non_zh_queue):,}",
        flush=True,
    )

    # Pass 1: Optional MITRA-9B on non-ZH specialist queue
    if non_zh_queue:
        m_cfg = MODEL_PRESETS["mitra-9b"]
        m_path, m_dir = download_gguf_model(m_cfg["repo_id"], m_cfg["pattern"], models_dir)
        proc = start_llama_server(
            srv_bin=srv_bin, lib_dirs=lib_dirs, model_path=m_path, alias=m_cfg["alias"],
            slots=m_cfg["slots"], per_slot_ctx=m_cfg["per_slot_ctx"], port=args.port,
            reasoning=args.reasoning, reasoning_budget=args.reasoning_budget,
            log_path=str(out_dir / "llama_server_v2.log"),
        )
        try:
            asyncio.run(run_batch_queue(
                items=non_zh_queue, checkpoint_path=ckpt_path,
                model_alias=m_cfg["alias"], model_label=m_cfg["label"],
                concurrency=m_cfg["slots"], port=args.port,
                pass_name="PASS1-MITRA", cbeta_results_cache=cbeta_results_cache,
                enable_thinking=(args.reasoning == "on"),
            ))
            models_used.append(m_cfg["label"])
        finally:
            stop_llama_server(proc)
            if not args.keep_models:
                shutil.rmtree(m_dir, ignore_errors=True)

    # Pass 2: Primary Flagship Model (CBETA FIRST -> then Non-CBETA & Inherited!)
    if cbeta_queue or non_cbeta_zh_queue:
        f_path, _ = download_gguf_model(cfg["repo_id"], cfg["pattern"], models_dir)
        proc = start_llama_server(
            srv_bin=srv_bin, lib_dirs=lib_dirs, model_path=f_path, alias=cfg["alias"],
            slots=slots, per_slot_ctx=per_slot_ctx, port=args.port,
            reasoning=args.reasoning, reasoning_budget=args.reasoning_budget,
            extra_args=cfg.get("extra_args") or [],
            log_path=str(out_dir / "llama_server_v2.log"),
        )
        try:
            if cbeta_queue:
                asyncio.run(run_batch_queue(
                    items=cbeta_queue, checkpoint_path=ckpt_path,
                    model_alias=cfg["alias"], model_label=cfg["label"],
                    concurrency=slots, port=args.port,
                    pass_name="PASS2A-CBETA", cbeta_results_cache=cbeta_results_cache,
                    enable_thinking=(args.reasoning == "on"),
                ))
            if non_cbeta_zh_queue:
                asyncio.run(run_batch_queue(
                    items=non_cbeta_zh_queue, checkpoint_path=ckpt_path,
                    model_alias=cfg["alias"], model_label=cfg["label"],
                    concurrency=slots, port=args.port,
                    pass_name="PASS2B-CURATED-DB", cbeta_results_cache=cbeta_results_cache,
                    enable_thinking=(args.reasoning == "on"),
                ))
            models_used.append(cfg["label"])
        finally:
            stop_llama_server(proc)

    export_final_artifacts(ckpt_path, out_dir, models_used=models_used)


if __name__ == "__main__":
    main()
