#!/usr/bin/env python3
"""
scripts/prepare_translation_corpus.py

Deterministic Phase-A Corpus Preparation & Structural Tagging Engine for Milestone M3
(Offline Batch-Translated Static Scripture Database: 白话文 + 27 World Languages).

Reads:
  - Local CBETA catalog & full texts (`<canon-dir>/catalog.json.gz` + `cbeta/<col>/<id>.json.gz`)
  - `src/data/corpus/{major-dharanis,ten-small-dharanis,buddhas-bodhisattvas}.ts`
  - `src/data/firstScreenCorpus.ts`
  - `public/corpus/manifest.json` + `public/corpus/shard-*.json[.gz]`

Outputs (gitignored local staging, default `~/.cache/sarva-translations`):
  - `translations-input-v1.jsonl.gz`       (strictly priority-ordered gzipped JSONL)
  - `translations-input-manifest.json`     (human-readable manifest & audit stats)

CRITICAL:
  - Pure Python 3.12 stdlib ONLY (runs in isolated `/opt/pipx/bin/pytest` venv).
  - NEVER writes `manifest.json.gz` into `~/.cache/sarva-translations/` because
    `vite.config.ts` probes that directory for served translation databases.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import os
import pathlib
import re
import time
from typing import Any

# ==============================================================================
# 1. Canonical Constants (Contract 2 & Contract 4 Parity)
# ==============================================================================

SCHEMA_VERSION = "1.0"

# Exact 28 static-DB target language codes matching src/core/translations/languageCatalog.ts
# (NEVER includes local zero-network modes 'original' or 'lzh-Hans').
STATIC_DB_LANG_CODES: tuple[str, ...] = (
    # Primary (1)
    "zh-modern",
    # Tier 1 — Major Buddhist Traditions & International (14)
    "en",
    "ja",
    "ko",
    "vi",
    "th",
    "bo",
    "my",
    "si",
    "km",
    "lo",
    "hi",
    "mn",
    "fr",
    "de",
    # Tier 2 — Major Global Languages (13)
    "es",
    "pt",
    "it",
    "ru",
    "ar",
    "id",
    "ms",
    "nl",
    "pl",
    "tr",
    "uk",
    "ne",
    "ta",
)

# Exact CBETA canonId regex matching src/services/translations/scriptureTranslationService.ts
STRICT_CBETA_CANON_ID_RE = re.compile(r"^([A-Z]{1,3})(\d{2,3})n([A-Za-z]?\d{3,4}[A-Za-z]?)$")

CBETA_ID_ALIASES: dict[str, str] = {
    "T19n0901": "T18n0901",
}

CBETA_SPLIT_ALIASES: dict[str, list[str]] = {
    "T21n1252": ["T21n1252a", "T21n1252b"],
    "T20n1252": ["T21n1252a", "T21n1252b"],  # ten-small-dharanis.ts cites T20n1252
}

GOLD7_IDS: tuple[str, ...] = (
    "T20n1153",
    "T19n0967",
    "T20n1060",
    "T14n0450",
    "T08n0235",
    "T13n0412",
    "T09n0262",
)

MARQUEE_IDS: tuple[str, ...] = (
    "T08n0251",
    "T12n0366",
    "T19n1022A",
    "T08n0235",
    "T13n0412",
    "T19n0945",
    "T09n0262",
)

MIKKYO_VOLS: frozenset[str] = frozenset({"T18", "T19", "T20", "T21"})
LONG_SUTRA_TOTAL_CHAR_THRESHOLD = 150_000
P1A_1_MAX_PROSE_CHARS = 25_000
P1A_2_MAX_PROSE_CHARS = 35_000

# ==============================================================================
# 2. Deterministic Structural Classifiers (Passthrough, Gāthā, Long-Para Split)
# ==============================================================================

CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ebef]")
LATIN_LETTER_RE = re.compile(r"[A-Za-z\u00c0-\u024f\u1e00-\u1eff]")

CATALOG_REF_RE = re.compile(r"^\s*(?:No\.|cf\.\s*No\.)\s*\d+", re.I)

RAW_LATIN_MANTRA_RE = re.compile(
    r"\b(?:nama[ḥh]|namo|o[ṃṁm]|sv[āa]h[āa]|tad\s*yath[āa]|pha[ṭt]|h[ūu][ṃṁm]"
    r"|sarva\s*tath[āa]gat|dh[āa]ra[ṇn][īi]|bhagavat|vajra|am[ṛr]ta|muni\s+2)\b",
    re.I,
)

PHONETIC_NUM_MARKER_RE = re.compile(
    r"[(\（](?:[一二三四五六七八九十百]+)[)\）]"
)
PHONETIC_GLOSS_RE = re.compile(
    r"[(\（][^()（）]{0,10}(?:反|切|二合|三合|引|上聲|去聲|入聲|輕呼|重呼|轉舌|彈舌|羊鳴音|去音|上音|平音)[)\）]"
)
PROSE_NARRATIVE_RE = re.compile(
    r"(?:所謂|次於|次右|次左|安置|觀想|利益|菩薩|歡喜|去垢|結界|辟除|華座|座主|佛座|若有人|行者|是名|是謂|云何|爾時|佛告|世尊)"
)
TRANSLIT_CHAR_SET: frozenset[str] = frozenset(
    "阿羅囉伽那曩摩麼婆皤嚩薩娑莎訶賀帝底提利履梨尼禰柅膩隸隷遮賒哆怛波跋折"
    "唵吽泮吒陀盧嚧樓醯彌伊郁目旨曼安韋緻涅犁兜㝹耆常求浮頞泯泥多叉裔桑瑋羶"
    "簸蔗毘乾旃蹬蘇悉吉栗埵蒙喝寫室佛楞馱謹墀咩頭輸朋遊孕罰特豆姪他夷唎度闍"
    "耶地娜穆曬移參舍呼沙菩提夜瑟喻藝僧佉者羯勝殿漫𡀔"
)

GATHA_CUE_RE = re.compile(
    r"(?:而說偈言|說偈[曰言勅]|以偈[頌讚白答問]|重宣此義|偈[曰言]：|頌[曰言]：|即說偈曰|而說頌曰)"
)
GATHA_SEGMENT_RE = re.compile(
    r"^[「『（(\[]?[\u3400-\u9fff\U00020000-\U0002ebef]{4,7}"
    r"(?:[，、。；！？：][\u3400-\u9fff\U00020000-\U0002ebef]{4,7}){0,3}"
    r"[，、。；！？：」』）)\]]?$"
)


def extract_cbeta_collection(canon_id: str) -> str:
    """Validate CBETA canonId against M5's strict regex and return collection prefix."""
    m = STRICT_CBETA_CANON_ID_RE.match(canon_id)
    if not m:
        raise ValueError(f"Invalid CBETA canonId: {canon_id!r}")
    return m.group(1)


def count_cjk_chars(text: str) -> int:
    return len(CJK_CHAR_RE.findall(text))


def count_latin_letters(text: str) -> int:
    return len(LATIN_LETTER_RE.findall(text))


def is_unmarked_phonetic_dharani(text: str) -> bool:
    """
    Detect unmarked Chinese phonetic dhāraṇīs stored with `kind == 't'`
    (e.g., Lotus Sutra Ch. 26 `T09n0262 p[520,524,527,530,533]`, `T18n0901 p[1434]`)
    without misclassifying numbered prose enumerations (`T18n0855 p[2]`, `T18n0901 p[2683]`).
    """
    marks = PHONETIC_NUM_MARKER_RE.findall(text)
    if len(marks) < 3:
        return False
    if not all(re.search(rf"[(\（]{n}[)\）]", text) for n in ("一", "二", "三")):
        return False
    has_gloss = bool(PHONETIC_GLOSS_RE.search(text))
    stripped = re.sub(r"[(\（][^()（）]*[)\）]", "", text)
    cjk = CJK_CHAR_RE.findall(stripped)
    if len(cjk) < 6:
        return False
    punct_cnt = len(re.findall(r"[、，。；：]", stripped))
    translit_ratio = sum(1 for ch in cjk if ch in TRANSLIT_CHAR_SET) / len(cjk)
    prose_hits = len(PROSE_NARRATIVE_RE.findall(stripped))
    if prose_hits >= 2:
        return False
    if has_gloss and prose_hits == 0 and punct_cnt <= 2:
        return True
    if punct_cnt <= 1 and prose_hits == 0 and translit_ratio >= 0.55:
        return True
    return False


def is_verbatim_passthrough_paragraph(kind: str, text: str) -> tuple[bool, str]:
    """
    Deterministic pre-LLM verbatim bypass classifier shared across corpus prep,
    batch translation, and QA validation.

    Returns `(is_passthrough, reason)`:
      - `dharani_block`: unconditional bypass for `kind == 'd'` (Xuanzang 五不翻)
      - `catalog_ref`: pure-ASCII `No. ...` / `cf. No. ...` Taishō header (`cjk_chars == 0`)
      - `punctuation_only`: zero CJK and `< 4` Latin letters (e.g. `…`, `』`, `（）`, `□：`)
      - `raw_latin_dharani`: Romanized Sanskrit IAST dhāraṇīs tagged `kind == 't'`
      - `unmarked_phonetic_dharani`: unmarked Chinese phonetic dhāraṇīs tagged `kind == 't'`
    """
    if kind == "d":
        return True, "dharani_block"
    stripped = (text or "").strip()
    if not stripped:
        return True, "punctuation_only"

    cjk_n = count_cjk_chars(stripped)
    lat_n = count_latin_letters(stripped)

    if cjk_n == 0 and CATALOG_REF_RE.match(stripped):
        return True, "catalog_ref"

    if cjk_n == 0 and lat_n < 4:
        return True, "punctuation_only"

    if lat_n >= 20 and lat_n > cjk_n * 2 and RAW_LATIN_MANTRA_RE.search(stripped):
        return True, "raw_latin_dharani"

    if cjk_n >= 6 and is_unmarked_phonetic_dharani(stripped):
        return True, "unmarked_phonetic_dharani"

    return False, ""


def is_gatha_paragraph(kind: str, text: str, prev_text: str = "") -> bool:
    """
    Detect both newline-delimited AND space-delimited CBETA 4/5/7-char metered `<lg>` verses,
    optionally assisted by a preceding gāthā introduction cue (`而說偈言`, `說偈曰`, `重宣此義`, etc.).
    """
    if kind != "t":
        return False
    stripped = (text or "").strip()
    if len(stripped) < 16:
        return False

    # Case 1: Newline-delimited verse
    if stripped.count("\n") >= 2:
        lines = [ln.strip() for ln in stripped.splitlines() if ln.strip()]
        if len(lines) >= 3 and (sum(len(ln) for ln in lines) / len(lines)) <= 42:
            return True

    # Case 2: Space-delimited CBETA <lg>/<l> flattened verse
    has_cue = bool(prev_text and GATHA_CUE_RE.search(prev_text))
    segments = [s.strip() for s in re.split(r"\s+", stripped) if s.strip()]
    min_segs = 2 if has_cue else 4
    if len(segments) >= min_segs:
        matched = sum(1 for seg in segments if GATHA_SEGMENT_RE.match(seg))
        if matched / len(segments) >= 0.65:
            return True

    # Case 3: Unspaced short 4-line metered verse immediately following a gāthā cue
    if has_cue:
        clauses = [c.strip("「『」』（）() ") for c in re.split(r"[，。；！？]", stripped) if c.strip("「『」』（）() ")]
        if len(clauses) >= 4:
            metered = sum(1 for c in clauses if 4 <= len(c) <= 7 and count_cjk_chars(c) == len(c))
            if metered / len(clauses) >= 0.75:
                return True

    return False


def _is_inside_parens(text: str, pos: int) -> bool:
    """Return True if index `pos` sits inside an unclosed `(...)` or `（...）` note."""
    depth = 0
    window_start = max(0, pos - 240)
    for ch in text[window_start:pos]:
        if ch in "(（":
            depth += 1
        elif ch in ")）":
            depth = max(0, depth - 1)
    return depth > 0


def split_long_paragraph_spans(
    text: str,
    max_chars: int = 700,
    trigger_chars: int = 750,
) -> list[tuple[int, int]]:
    """
    Partition a long translatable paragraph into contiguous, non-overlapping `(start, end)`
    character spans covering `[0, len(text))` on natural sentence/stanza/clause boundaries.
    """
    n = len(text)
    if n == 0:
        return [(0, 0)]
    if n <= trigger_chars:
        return [(0, n)]

    spans: list[tuple[int, int]] = []
    start = 0
    closing_trail = set("」』”’）)] ")

    while start < n:
        remaining = n - start
        if remaining <= max_chars:
            spans.append((start, n))
            break

        lo = start + max(1, max_chars // 2)
        hi = min(n, start + max_chars)
        chosen: int | None = None

        # Priority 1: Sentence-final punctuation (。！？)
        for idx in range(hi - 1, lo - 1, -1):
            if text[idx] in "。！？":
                cut = idx + 1
                while cut < hi and text[cut] in closing_trail:
                    cut += 1
                if not _is_inside_parens(text, cut):
                    chosen = cut
                    break

        # Priority 2: Major clause break (；：)
        if chosen is None:
            for idx in range(hi - 1, lo - 1, -1):
                if text[idx] in "；：":
                    cut = idx + 1
                    while cut < hi and text[cut] in closing_trail:
                        cut += 1
                    if not _is_inside_parens(text, cut):
                        chosen = cut
                        break

        # Priority 3: Newline or ASCII space (gāthā stanza / line boundary)
        if chosen is None:
            for idx in range(hi - 1, lo - 1, -1):
                if text[idx] in "\n ":
                    cut = idx + 1
                    if not _is_inside_parens(text, cut):
                        chosen = cut
                        break

        # Priority 4: Comma / enumeration break (，、)
        if chosen is None:
            for idx in range(hi - 1, lo - 1, -1):
                if text[idx] in "，、":
                    cut = idx + 1
                    while cut < hi and text[cut] in closing_trail:
                        cut += 1
                    if not _is_inside_parens(text, cut):
                        chosen = cut
                        break

        # Priority 5: Avoid tearing open an inline parenthetical note if avoidable
        if chosen is None:
            cut = hi
            if _is_inside_parens(text, cut):
                open_pos = max(text.rfind("(", lo, cut), text.rfind("（", lo, cut))
                if open_pos > lo:
                    cut = open_pos
            chosen = cut

        if chosen <= start:
            chosen = hi
        spans.append((start, chosen))
        start = chosen

    return spans


def split_long_paragraph(
    text: str,
    max_chars: int = 700,
    trigger_chars: int = 750,
) -> list[str]:
    """Split a long paragraph into exact lossless substrings (`''.join(...) == text`)."""
    return [text[s:e] for s, e in split_long_paragraph_spans(text, max_chars=max_chars, trigger_chars=trigger_chars)]


def build_chunk_plan(
    paragraphs: list[list[str]],
    passthrough: dict[str, str],
    gatha_indices: set[int],
    target_multi_chars: int = 900,
    hard_multi_chars: int = 1100,
    max_multi_paras: int = 12,
    sub_max_chars: int = 700,
    sub_trigger_chars: int = 750,
    context_tail_chars: int = 120,
) -> list[dict[str, Any]]:
    """
    Build deterministic `chunkPlan` covering 100% of non-passthrough paragraphs with
    exact 1:1 non-overlapping indices and safe per-request character budgets.
    """
    chunks: list[dict[str, Any]] = []
    cur_indices: list[int] = []
    cur_chars = 0
    cur_has_gatha = False

    def flush_multi() -> None:
        nonlocal cur_indices, cur_chars, cur_has_gatha
        if not cur_indices:
            return
        chunks.append(
            {
                "chunkId": len(chunks),
                "mode": "multi_para",
                "paraIndices": list(cur_indices),
                "sourceChars": cur_chars,
                "isGatha": cur_has_gatha,
            }
        )
        cur_indices = []
        cur_chars = 0
        cur_has_gatha = False

    for idx, (_kind, text) in enumerate(paragraphs):
        if str(idx) in passthrough:
            continue

        is_g = idx in gatha_indices
        tlen = len(text)

        if tlen > sub_trigger_chars:
            flush_multi()
            spans = split_long_paragraph_spans(text, max_chars=sub_max_chars, trigger_chars=sub_trigger_chars)
            sub_total = len(spans)
            for sub_idx, (s_char, e_char) in enumerate(spans):
                prev_tail = text[max(0, s_char - context_tail_chars) : s_char] if sub_idx > 0 else ""
                chunks.append(
                    {
                        "chunkId": len(chunks),
                        "mode": "sub_para",
                        "paraIndex": idx,
                        "subIndex": sub_idx,
                        "subTotal": sub_total,
                        "startChar": s_char,
                        "endChar": e_char,
                        "sourceChars": e_char - s_char,
                        "isGatha": is_g,
                        "prevContextTail": prev_tail,
                    }
                )
            continue

        # Multi-paragraph packing
        would_exceed_target = bool(cur_indices) and (cur_chars + tlen > target_multi_chars)
        would_exceed_hard = bool(cur_indices) and (cur_chars + tlen > hard_multi_chars)
        would_exceed_count = len(cur_indices) >= max_multi_paras
        if would_exceed_target or would_exceed_hard or would_exceed_count:
            flush_multi()

        cur_indices.append(idx)
        cur_chars += tlen
        cur_has_gatha = cur_has_gatha or is_g

    flush_multi()
    return chunks


def verify_scripture_record_invariants(rec: dict[str, Any]) -> None:
    """Enforce hard structural invariants on every generated corpus input record."""
    cid = rec["id"]
    col = extract_cbeta_collection(cid)
    if rec.get("collection") != col:
        raise AssertionError(f"{cid}: collection mismatch {rec.get('collection')!r} != {col!r}")

    paragraphs = rec["paragraphs"]
    n = len(paragraphs)
    if rec.get("paragraphCount") != n:
        raise AssertionError(f"{cid}: paragraphCount {rec.get('paragraphCount')} != {n}")

    passthrough: dict[str, str] = rec["passthrough"]
    for idx, (kind, _text) in enumerate(paragraphs):
        if kind == "d":
            if passthrough.get(str(idx)) != "dharani_block":
                raise AssertionError(f"{cid}: kind=='d' para {idx} missing dharani_block passthrough")

    covered_multi: set[int] = set()
    sub_spans: dict[int, list[tuple[int, int, int, int]]] = {}

    for ch in rec["chunkPlan"]:
        mode = ch["mode"]
        if mode == "multi_para":
            if ch["sourceChars"] > 1200:
                raise AssertionError(f"{cid}: multi_para chunk {ch['chunkId']} exceeds 1200 chars ({ch['sourceChars']})")
            for pidx in ch["paraIndices"]:
                if str(pidx) in passthrough:
                    raise AssertionError(f"{cid}: passthrough para {pidx} leaked into chunkPlan")
                if pidx in covered_multi or pidx in sub_spans:
                    raise AssertionError(f"{cid}: duplicate para {pidx} in chunkPlan")
                covered_multi.add(pidx)
        elif mode == "sub_para":
            pidx = ch["paraIndex"]
            if str(pidx) in passthrough:
                raise AssertionError(f"{cid}: passthrough para {pidx} leaked into sub_para chunkPlan")
            if pidx in covered_multi:
                raise AssertionError(f"{cid}: para {pidx} in both multi_para and sub_para")
            if ch["sourceChars"] > 750:
                raise AssertionError(f"{cid}: sub_para chunk {ch['chunkId']} exceeds 750 chars ({ch['sourceChars']})")
            sub_spans.setdefault(pidx, []).append(
                (ch["subIndex"], ch["subTotal"], ch["startChar"], ch["endChar"])
            )
        else:
            raise AssertionError(f"{cid}: unknown chunk mode {mode!r}")

    for pidx, parts in sub_spans.items():
        parts.sort(key=lambda x: x[0])
        expected_total = parts[0][1]
        if len(parts) != expected_total:
            raise AssertionError(f"{cid}: para {pidx} subTotal mismatch ({len(parts)} != {expected_total})")
        cursor = 0
        for expected_sub, (sub_idx, sub_tot, s_char, e_char) in enumerate(parts):
            if sub_idx != expected_sub or sub_tot != expected_total:
                raise AssertionError(f"{cid}: para {pidx} subIndex sequence broken")
            if s_char != cursor or e_char <= s_char:
                raise AssertionError(f"{cid}: para {pidx} non-contiguous span ({s_char}, {e_char}) vs cursor {cursor}")
            cursor = e_char
        if cursor != len(paragraphs[pidx][1]):
            raise AssertionError(f"{cid}: para {pidx} span coverage {cursor} != len {len(paragraphs[pidx][1])}")

    expected_translatable = {i for i in range(n) if str(i) not in passthrough}
    actual_covered = covered_multi | set(sub_spans.keys())
    if actual_covered != expected_translatable:
        missing = sorted(expected_translatable - actual_covered)
        extra = sorted(actual_covered - expected_translatable)
        raise AssertionError(f"{cid}: chunkPlan coverage mismatch missing={missing[:5]} extra={extra[:5]}")

    sha = rec.get("sourceSha256", "")
    if not isinstance(sha, str) or len(sha) != 64:
        raise AssertionError(f"{cid}: invalid sourceSha256 {sha!r}")


# ==============================================================================
# 3. Repository Metadata Parsers & Priority Queue Construction
# ==============================================================================

_CBETA_REF_IN_TEXT_RE = re.compile(r"\b[A-Z]{1,3}\d{2,3}n\d{3,4}[A-Za-z]?\b")
_CURATED_TS_FILES: tuple[str, ...] = (
    "major-dharanis.ts",
    "ten-small-dharanis.ts",
    "buddhas-bodhisattvas.ts",
)
_CURATED_CATEGORIES: frozenset[str] = frozenset({
    "major-dharanis",
    "ten-small-dharanis",
    "buddhas-bodhisattvas",
})


def load_first_screen_entries(repo_root: pathlib.Path) -> list[dict[str, Any]]:
    """Parse first-screen entries from `src/data/firstScreenCorpus.ts` (supports both legacy RAW_FIRST_SCREEN_ENTRIES and palette-encoded decodeFirstScreenBundle)."""
    ts_path = repo_root / "src" / "data" / "firstScreenCorpus.ts"
    if not ts_path.is_file():
        return []
    txt = ts_path.read_text(encoding="utf-8")

    # 1. Compact palette-encoded bundle: `decodeFirstScreenBundle("...")`
    m_bundle = re.search(
        r"decodeFirstScreenBundle\s*\(\s*(\"(?:[^\"\\]|\\.)*\")\s*\)",
        txt,
        re.S,
    )
    if m_bundle:
        inner_json_str = json.loads(m_bundle.group(1))
        bundle = json.loads(inner_json_str)
        if not isinstance(bundle, dict) or not isinstance(bundle.get("e"), list):
            raise ValueError(f"Malformed decodeFirstScreenBundle payload in {ts_path}")
        palette = bundle.get("p") if isinstance(bundle.get("p"), list) else []
        entries: list[dict[str, Any]] = []
        for raw_entry in bundle["e"]:
            if not isinstance(raw_entry, dict):
                continue
            entry = dict(raw_entry)
            prov = entry.get("provenance")
            if isinstance(prov, dict) and isinstance(prov.get("__tt"), list):
                prov = dict(prov)
                tt = prov.pop("__tt")
                prov["cbetaInterlinearTokens"] = [
                    {
                        "sdRefs": t[0] if len(t) > 0 and isinstance(t[0], list) else [],
                        "siddham": str(t[1]) if len(t) > 1 and t[1] else "",
                        "iast": str(t[2]) if len(t) > 2 and t[2] else "",
                        "zh": str(t[3]) if len(t) > 3 and t[3] else "",
                        "tangPronunciationNote": str(t[4]) if len(t) > 4 and t[4] else "",
                        "tangMeaningGloss": str(t[5]) if len(t) > 5 and t[5] else "",
                    }
                    for t in tt
                    if isinstance(t, list)
                ]
                entry["provenance"] = prov
            verses = entry.get("verses")
            if isinstance(verses, list):
                hydrated_verses = []
                for v in verses:
                    if not isinstance(v, dict):
                        continue
                    v_copy = dict(v)
                    fs_idx = v_copy.pop("__fs", None)
                    if isinstance(fs_idx, int) and 0 <= fs_idx < len(palette):
                        v_copy["fieldSources"] = palette[fs_idx]
                    hydrated_verses.append(v_copy)
                entry["verses"] = hydrated_verses
            entries.append(entry)
        return entries

    # 2. Legacy literal array fallback: `const RAW_FIRST_SCREEN_ENTRIES = [...]`
    m = re.search(r"const\s+RAW_FIRST_SCREEN_ENTRIES\s*=\s*\((\[.*\])\s+as\s+unknown\)", txt, re.S)
    if not m:
        m = re.search(r"const\s+RAW_FIRST_SCREEN_ENTRIES\s*=\s*(\[.*\]);", txt, re.S)
    if not m:
        raise ValueError(f"Could not locate RAW_FIRST_SCREEN_ENTRIES or decodeFirstScreenBundle in {ts_path}")
    data = json.loads(m.group(1))
    if not isinstance(data, list):
        raise ValueError(f"RAW_FIRST_SCREEN_ENTRIES is not a list in {ts_path}")
    return data


def load_baseline_curated_corpus(repo_root: pathlib.Path) -> list[dict[str, Any]]:
    """
    Parse curated baseline dhāraṇīs from `src/data/corpus/{major-dharanis,ten-small-dharanis,buddhas-bodhisattvas}.ts`
    (post-`ce767a3` replacement for deleted `shard-curated.json` and `citationCheck.ts`).
    """
    corpus_dir = repo_root / "src" / "data" / "corpus"
    if not corpus_dir.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for fname in _CURATED_TS_FILES:
        ts_path = corpus_dir / fname
        if not ts_path.is_file():
            continue
        txt = ts_path.read_text(encoding="utf-8", errors="ignore")
        blocks = re.split(r"(?=\bid:\s*'[a-z0-9-]+',)", txt)
        for blk in blocks[1:]:
            id_m = re.search(r"id:\s*'([^']+)'", blk)
            cat_m = re.search(r"category:\s*'([^']+)'", blk)
            if not id_m or not cat_m:
                continue
            eid = id_m.group(1)
            cat = cat_m.group(1)
            if cat not in _CURATED_CATEGORIES:
                continue
            title_m = re.search(r"titleZh:\s*'([^']+)'", blk)
            prim_m = re.search(r"taishoId:\s*'([^']+)'", blk) or re.search(r"cbetaXmlId:\s*'([^']+)'", blk)
            primary_cid = prim_m.group(1).strip() if prim_m else ""
            seen_cids: set[str] = set()
            cited_cids: list[str] = []
            for raw_cid in _CBETA_REF_IN_TEXT_RE.findall(blk):
                if raw_cid not in seen_cids:
                    seen_cids.add(raw_cid)
                    cited_cids.append(raw_cid)
            entries.append(
                {
                    "id": eid,
                    "category": cat,
                    "titleZh": title_m.group(1) if title_m else "",
                    "primaryCbetaId": primary_cid,
                    "citedCbetaIds": cited_cids,
                }
            )
    return entries


def load_curated_entries(repo_root: pathlib.Path) -> list[dict[str, Any]]:
    """Backward-compatible alias delegating to `load_baseline_curated_corpus`."""
    return load_baseline_curated_corpus(repo_root)


def load_corpus_manifest_cbeta_refs(repo_root: pathlib.Path) -> dict[str, set[str]]:
    """
    Read `public/corpus/manifest.json` and extract CBETA canon IDs from all entry shards
    (falling back to `.json.gz` if uncompressed `.json` was pruned), skipping non-CBETA databases.
    """
    refs: dict[str, set[str]] = {
        "gretil": set(),
        "tier4_siddham": set(),
        "global12db": set(),
        "other_shards": set(),
    }
    shard_dir = repo_root / "public" / "corpus"
    manifest_path = shard_dir / "manifest.json"
    if not manifest_path.is_file():
        return refs
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception:
        return refs

    for sh in manifest.get("entryShards") or []:
        if not isinstance(sh, dict):
            continue
        sh_id = str(sh.get("id") or "")
        file_name = str(sh.get("file") or "")
        gz_name = str(sh.get("gzFile") or (file_name + ".gz" if file_name else ""))
        fp = shard_dir / file_name if file_name else None
        gz_fp = shard_dir / gz_name if gz_name else None

        items: Any = None
        if fp is not None and fp.is_file():
            try:
                items = json.loads(fp.read_text(encoding="utf-8"))
            except Exception:
                continue
        elif gz_fp is not None and gz_fp.is_file():
            try:
                with gzip.open(gz_fp, "rt", encoding="utf-8") as fh:
                    items = json.load(fh)
            except Exception:
                continue
        else:
            continue
        if not isinstance(items, list):
            continue

        if sh_id == "gretil":
            bucket = refs["gretil"]
        elif sh_id == "tier4":
            bucket = refs["tier4_siddham"]
        elif sh_id == "global12db":
            bucket = refs["global12db"]
        else:
            bucket = refs["other_shards"]

        for entry in items:
            if not isinstance(entry, dict) or is_non_cbeta_entry(entry):
                continue
            prov_cid = str((entry.get("provenance") or {}).get("cbetaId") or "").strip()
            if prov_cid:
                if STRICT_CBETA_CANON_ID_RE.match(prov_cid):
                    bucket.add(prov_cid)
                else:
                    for m_cid in _CBETA_REF_IN_TEXT_RE.findall(prov_cid):
                        bucket.add(m_cid)
            if sh_id == "gretil":
                tno = str(entry.get("taishoNo") or "")
                for m_cid in _CBETA_REF_IN_TEXT_RE.findall(tno):
                    bucket.add(m_cid)
    return refs


def load_citation_check(repo_root: pathlib.Path) -> dict[str, dict[str, Any]]:
    ts_path = repo_root / "src" / "data" / "kosa-generated" / "citationCheck.ts"
    if not ts_path.exists():
        return {}
    txt = ts_path.read_text(encoding="utf-8")
    m = re.search(r"export\s+const\s+CITATION_CHECK[^=]*=\s*(\{.*\});", txt, re.S)
    if not m:
        raise ValueError(f"Could not locate CITATION_CHECK JSON object in {ts_path}")
    data = json.loads(m.group(1))
    if not isinstance(data, dict):
        raise ValueError(f"CITATION_CHECK is not an object in {ts_path}")
    return data


def is_non_cbeta_entry(entry: dict[str, Any]) -> bool:
    """Skip non-CBETA external databases (e.g., BuddhaNexus `K12n2949u`, Kanripo)."""
    db_id = str(entry.get("databaseId") or "")
    eid = str(entry.get("id") or "")
    if db_id == "db5_buddhanexus" or eid.startswith("db5-buddhanexus-"):
        return True
    if eid.startswith("db13-kanripo-"):
        return True
    return False


def resolve_cbeta_id(
    raw_id: str | None,
    cat_by_id: dict[str, dict[str, Any]],
    cat_lower: dict[str, str],
    resolved_aliases: dict[str, Any] | None = None,
) -> list[str]:
    """
    Resolve a raw CBETA ID via exact match, explicit alias (`T19n0901 -> T18n0901`),
    split alias (`T21n1252 -> [T21n1252a, T21n1252b]`), or case-insensitive fallback
    (`T21n1255B -> T21n1255b`).
    """
    if not raw_id or not isinstance(raw_id, str):
        return []
    cleaned = raw_id.strip()
    if not cleaned:
        return []
    if cleaned in CBETA_SPLIT_ALIASES:
        hits = [cid for cid in CBETA_SPLIT_ALIASES[cleaned] if cid in cat_by_id]
        if hits and resolved_aliases is not None:
            resolved_aliases[cleaned] = hits
        return hits
    if cleaned in CBETA_ID_ALIASES:
        mapped = CBETA_ID_ALIASES[cleaned]
        if mapped in cat_by_id:
            if resolved_aliases is not None:
                resolved_aliases[cleaned] = mapped
            return [mapped]
        return []
    if cleaned in cat_by_id:
        return [cleaned]
    low = cleaned.lower()
    if low in cat_lower:
        mapped = cat_lower[low]
        if resolved_aliases is not None:
            resolved_aliases[cleaned] = mapped
        return [mapped]
    return []


def compute_source_sha256(paragraphs: list[list[str]]) -> str:
    payload = json.dumps(paragraphs, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def build_scripture_input_record(
    canon_id: str,
    tier: str,
    tier_band: str,
    priority_rank: int,
    selection_reasons: list[str],
    canon_data: dict[str, Any],
) -> dict[str, Any]:
    """Construct a fully tagged, chunk-planned, invariant-verified input record."""
    col = extract_cbeta_collection(canon_id)
    raw_paras = canon_data.get("paragraphs") or []
    paragraphs: list[list[str]] = [[str(k), str(t)] for k, t in raw_paras]

    passthrough: dict[str, str] = {}
    gatha_indices_list: list[int] = []
    dharani_block_count = 0
    prose_chars = 0
    translatable_chars = 0
    dharani_chars = 0
    total_chars = 0
    max_translatable_para = 0

    for idx, (kind, text) in enumerate(paragraphs):
        tlen = len(text)
        total_chars += tlen
        if kind == "d":
            dharani_block_count += 1
            dharani_chars += tlen
        else:
            prose_chars += tlen

        is_pt, reason = is_verbatim_passthrough_paragraph(kind, text)
        if is_pt:
            passthrough[str(idx)] = reason
        else:
            translatable_chars += tlen
            if tlen > max_translatable_para:
                max_translatable_para = tlen
            prev_text = paragraphs[idx - 1][1] if idx > 0 else ""
            if is_gatha_paragraph(kind, text, prev_text=prev_text):
                gatha_indices_list.append(idx)

    gatha_set = set(gatha_indices_list)
    chunk_plan = build_chunk_plan(paragraphs, passthrough, gatha_set)

    rec: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "id": canon_id,
        "collection": col,
        "vol": str(canon_data.get("vol") or re.match(r"^([A-Z]{1,3}\d{2,3})", canon_id).group(1)),
        "tier": tier,
        "tierBand": tier_band,
        "priorityRank": priority_rank,
        "selectionReasons": sorted(set(selection_reasons)),
        "title": str(canon_data.get("title") or ""),
        "byline": str(canon_data.get("byline") or ""),
        "sourceSha256": compute_source_sha256(paragraphs),
        "paragraphCount": len(paragraphs),
        "translatableParagraphCount": len(paragraphs) - len(passthrough),
        "passthroughParagraphCount": len(passthrough),
        "dharaniBlockCount": dharani_block_count,
        "proseChars": prose_chars,
        "translatableChars": translatable_chars,
        "dharaniChars": dharani_chars,
        "totalChars": total_chars,
        "maxTranslatableParaChars": max_translatable_para,
        "paragraphs": paragraphs,
        "passthrough": passthrough,
        "gathaIndices": gatha_indices_list,
        "chunkPlan": chunk_plan,
    }
    verify_scripture_record_invariants(rec)
    return rec


def prepare_translation_corpus(
    repo_root: pathlib.Path,
    canon_dir: pathlib.Path,
    out_dir: pathlib.Path,
) -> dict[str, Any]:
    """
    Build `~/.cache/sarva-translations/translations-input-v1.jsonl.gz` and
    `translations-input-manifest.json` with deterministic priority ordering.
    """
    catalog_path = canon_dir / "catalog.json.gz"
    cbeta_dir = canon_dir / "cbeta"
    if not catalog_path.is_file():
        raise FileNotFoundError(f"CBETA catalog not found: {catalog_path}")

    with gzip.open(catalog_path, "rt", encoding="utf-8") as fh:
        catalog: list[dict[str, Any]] = json.load(fh)

    cat_by_id: dict[str, dict[str, Any]] = {x["id"]: x for x in catalog}
    cat_lower: dict[str, str] = {x["id"].lower(): x["id"] for x in catalog}

    fs_entries = load_first_screen_entries(repo_root)
    curated_entries = load_baseline_curated_corpus(repo_root)
    manifest_refs = load_corpus_manifest_cbeta_refs(repo_root)

    resolved_aliases: dict[str, Any] = {}
    unresolved_map: dict[str, set[str]] = {}
    reasons_by_id: dict[str, set[str]] = {}

    def add_reason(cid: str, reason: str) -> None:
        reasons_by_id.setdefault(cid, set()).add(reason)

    def _catalog_dharani_count(entry: dict[str, Any]) -> int:
        val = entry.get("dharani")
        if isinstance(val, list):
            return len(val)
        try:
            return int(val or 0)
        except Exception:
            return 0

    # Collect First-Screen CBETA IDs (skipping BuddhaNexus/Kanripo; checking both provenance.cbetaId & taishoNo)
    fs_resolved_ids: set[str] = set()
    skipped_non_cbeta: list[dict[str, str]] = []
    for e in fs_entries:
        if is_non_cbeta_entry(e):
            skipped_non_cbeta.append(
                {
                    "entryId": str(e.get("id") or ""),
                    "databaseId": str(e.get("databaseId") or ""),
                    "rawCbetaId": str((e.get("provenance") or {}).get("cbetaId") or ""),
                }
            )
            continue
        raw_cands: list[str] = []
        prov_cid = str((e.get("provenance") or {}).get("cbetaId") or "").strip()
        if prov_cid:
            raw_cands.append(prov_cid)
        tno = str(e.get("taishoNo") or "")
        for m_cid in _CBETA_REF_IN_TEXT_RE.findall(tno):
            if m_cid not in raw_cands:
                raw_cands.append(m_cid)
        for raw_cid in raw_cands:
            for cid in resolve_cbeta_id(raw_cid, cat_by_id, cat_lower, resolved_aliases):
                fs_resolved_ids.add(cid)

    # 1. Determine Tier P1a (Flagship Sutras: GOLD7 ∪ MARQUEE ∪ curated primaryCbetaId ∪ firstScreenCorpus.ts)
    p1a_raw: set[str] = set()
    for cid in GOLD7_IDS:
        if cid in cat_by_id:
            p1a_raw.add(cid)
            add_reason(cid, "gold7")
    for cid in MARQUEE_IDS:
        if cid in cat_by_id:
            p1a_raw.add(cid)
            add_reason(cid, "marquee")

    curated_cited: set[str] = set()
    for e in curated_entries:
        eid = e["id"]
        cat = str(e.get("category") or "")
        prim_raw = str(e.get("primaryCbetaId") or "").strip()
        if prim_raw:
            res = resolve_cbeta_id(prim_raw, cat_by_id, cat_lower, resolved_aliases)
            if not res:
                unresolved_map.setdefault(prim_raw, set()).add(eid)
            for cid in res:
                p1a_raw.add(cid)
                add_reason(cid, "curated-primary")
                if cat:
                    add_reason(cid, cat)
                if cid == "T21n1252b":
                    curated_cited.add(cid)
                    add_reason(cid, "curated-cited")
        for raw_cid in e.get("citedCbetaIds") or []:
            res = resolve_cbeta_id(raw_cid, cat_by_id, cat_lower, resolved_aliases)
            if not res:
                unresolved_map.setdefault(str(raw_cid), set()).add(eid)
            else:
                for cid in res:
                    curated_cited.add(cid)
                    add_reason(cid, "curated-cited")

    for cid in sorted(fs_resolved_ids):
        p1a_raw.add(cid)
        add_reason(cid, "first-screen")
        if cid == "T21n1252b":
            curated_cited.add(cid)
            add_reason(cid, "curated-cited")

    p1a_ids: set[str] = {
        cid
        for cid in p1a_raw
        if cid in cat_by_id
        and cid != "T21n1252b"
        and int(cat_by_id[cid].get("chars", 0)) <= LONG_SUTRA_TOTAL_CHAR_THRESHOLD
    }

    # 2. Resolve Corpus Manifest Shards (GRETIL / Tier-4 Siddhaṃ / Global-12DB / Other Shards)
    gretil_ids: set[str] = set()
    for raw_cid in sorted(manifest_refs["gretil"]):
        for cid in resolve_cbeta_id(raw_cid, cat_by_id, cat_lower, resolved_aliases):
            gretil_ids.add(cid)
            add_reason(cid, "gretil-parallel")

    tier4_ids: set[str] = set()
    for raw_cid in sorted(manifest_refs["tier4_siddham"]):
        for cid in resolve_cbeta_id(raw_cid, cat_by_id, cat_lower, resolved_aliases):
            tier4_ids.add(cid)
            add_reason(cid, "tier4-siddham")

    global12db_ids: set[str] = set()
    for raw_cid in sorted(manifest_refs["global12db"]):
        for cid in resolve_cbeta_id(raw_cid, cat_by_id, cat_lower, resolved_aliases):
            global12db_ids.add(cid)
            add_reason(cid, "global12db")

    other_shard_ids: set[str] = set()
    for raw_cid in sorted(manifest_refs["other_shards"]):
        for cid in resolve_cbeta_id(raw_cid, cat_by_id, cat_lower, resolved_aliases):
            other_shard_ids.add(cid)

    # Tier P1b (Secondary Authoritative Sutras, chars <= 150,000, not in P1a)
    p1b_1_ids: set[str] = {
        cid
        for cid in (curated_cited | gretil_ids)
        if cid in cat_by_id
        and cid not in p1a_ids
        and int(cat_by_id[cid].get("chars", 0)) <= LONG_SUTRA_TOTAL_CHAR_THRESHOLD
    }
    p1b_2_ids: set[str] = {
        cid
        for cid in (tier4_ids | global12db_ids)
        if cid in cat_by_id
        and cid not in p1a_ids
        and cid not in p1b_1_ids
        and int(cat_by_id[cid].get("chars", 0)) <= LONG_SUTRA_TOTAL_CHAR_THRESHOLD
    }

    # Tier P2a (Long Core & Authoritative Sutras, chars > 150,000)
    core_all = (p1a_raw | curated_cited | gretil_ids | tier4_ids | global12db_ids) & set(cat_by_id.keys())
    p2a_ids: set[str] = {
        cid for cid in core_all if int(cat_by_id[cid].get("chars", 0)) > LONG_SUTRA_TOTAL_CHAR_THRESHOLD
    }

    placed_core = p1a_ids | p1b_1_ids | p1b_2_ids | p2a_ids

    # Tier P2b (Remaining Taishō Mikkyō T18–T21 + Non-Mikkyō CBETA dharani > 0)
    t18_21_all = {x["id"] for x in catalog if x.get("vol") in MIKKYO_VOLS}
    p2b_mikkyo_ids = t18_21_all - placed_core
    for cid in p2b_mikkyo_ids:
        add_reason(cid, "taisho-mikkyo")
        if cid in fs_resolved_ids:
            add_reason(cid, "first-screen-db")
        if cid in other_shard_ids:
            add_reason(cid, "corpus-shard-ref")

    canon_dharani_non_mikkyo = {
        x["id"]
        for x in catalog
        if x.get("vol") not in MIKKYO_VOLS and _catalog_dharani_count(x) > 0
    }
    p2b_canon_dharani_ids = canon_dharani_non_mikkyo - placed_core - p2b_mikkyo_ids
    for cid in p2b_canon_dharani_ids:
        add_reason(cid, "cbeta-dharani")
        if cid in other_shard_ids:
            add_reason(cid, "corpus-shard-ref")

    p2b_ids = p2b_mikkyo_ids | p2b_canon_dharani_ids

    # 3. Load exact CBETA full texts once for all selected IDs so sorting uses exact proseChars!
    all_selected_ids = placed_core | p2b_ids
    loaded_texts: dict[str, dict[str, Any]] = {}
    prose_len_by_id: dict[str, int] = {}
    d_count_by_id: dict[str, int] = {}

    for cid in sorted(all_selected_ids):
        col = extract_cbeta_collection(cid)
        fp = cbeta_dir / col / f"{cid}.json.gz"
        if not fp.is_file():
            raise FileNotFoundError(f"CBETA full text missing on disk for {cid}: {fp}")
        with gzip.open(fp, "rt", encoding="utf-8") as fh:
            cdata = json.load(fh)
        loaded_texts[cid] = cdata
        p_chars = 0
        d_cnt = 0
        for kind, text in cdata.get("paragraphs") or []:
            if kind == "d":
                d_cnt += 1
            else:
                p_chars += len(text)
        prose_len_by_id[cid] = p_chars
        d_count_by_id[cid] = d_cnt

    # 4. Construct Exact Deterministic Priority Order
    core_marquee_gold = set(GOLD7_IDS) | set(MARQUEE_IDS)
    p1a_1 = sorted(
        [cid for cid in p1a_ids if cid in core_marquee_gold and prose_len_by_id[cid] <= P1A_1_MAX_PROSE_CHARS],
        key=lambda cid: (prose_len_by_id[cid], cid),
    )
    p1a_1_set = set(p1a_1)
    p1a_2 = sorted(
        [cid for cid in p1a_ids if cid not in p1a_1_set and prose_len_by_id[cid] <= P1A_2_MAX_PROSE_CHARS],
        key=lambda cid: (prose_len_by_id[cid], cid),
    )
    p1a_2_set = set(p1a_2)
    p1a_3 = sorted(
        [cid for cid in p1a_ids if cid not in p1a_1_set and cid not in p1a_2_set],
        key=lambda cid: (prose_len_by_id[cid], cid),
    )

    p1b_1 = sorted(p1b_1_ids, key=lambda cid: (prose_len_by_id[cid], cid))
    p1b_2 = sorted(p1b_2_ids, key=lambda cid: (prose_len_by_id[cid], cid))

    p2a_ordered = sorted(p2a_ids, key=lambda cid: (prose_len_by_id[cid], cid))

    p2b_fs_db = sorted(
        [cid for cid in p2b_mikkyo_ids if cid in fs_resolved_ids],
        key=lambda cid: (prose_len_by_id[cid], cid),
    )
    p2b_fs_db_set = set(p2b_fs_db)
    p2b_with_d = sorted(
        [cid for cid in p2b_mikkyo_ids if cid not in p2b_fs_db_set and d_count_by_id[cid] > 0],
        key=lambda cid: (prose_len_by_id[cid], cid),
    )
    p2b_no_d = sorted(
        [cid for cid in p2b_mikkyo_ids if cid not in p2b_fs_db_set and d_count_by_id[cid] == 0],
        key=lambda cid: (prose_len_by_id[cid], cid),
    )
    p2b_canon_dharani = sorted(
        p2b_canon_dharani_ids,
        key=lambda cid: (prose_len_by_id[cid], cid),
    )

    ordered_plan: list[tuple[str, str, str]] = (
        [(cid, "P1a", "P1a-1") for cid in p1a_1]
        + [(cid, "P1a", "P1a-2") for cid in p1a_2]
        + [(cid, "P1a", "P1a-3") for cid in p1a_3]
        + [(cid, "P1b", "P1b-1") for cid in p1b_1]
        + [(cid, "P1b", "P1b-2") for cid in p1b_2]
        + [(cid, "P2a", "P2a") for cid in p2a_ordered]
        + [(cid, "P2b", "P2b-fs") for cid in p2b_fs_db]
        + [(cid, "P2b", "P2b-dharani") for cid in p2b_with_d]
        + [(cid, "P2b", "P2b-prose") for cid in p2b_no_d]
        + [(cid, "P2b", "P2b-canon-dharani") for cid in p2b_canon_dharani]
    )

    # Assert strict uniqueness across the entire queue
    seen_ids: set[str] = set()
    for cid, _t, _tb in ordered_plan:
        if cid in seen_ids:
            raise AssertionError(f"Duplicate canonId in ordered queue: {cid}")
        seen_ids.add(cid)

    # 5. Build Records, Verify Invariants & Write Outputs Atomically
    out_dir.mkdir(parents=True, exist_ok=True)
    jsonl_path = out_dir / "translations-input-v1.jsonl.gz"
    manifest_path = out_dir / "translations-input-manifest.json"
    tmp_jsonl = out_dir / ".translations-input-v1.jsonl.gz.tmp"
    tmp_manifest = out_dir / ".translations-input-manifest.json.tmp"

    tier_summary: dict[str, dict[str, int]] = {}
    band_summary: dict[str, dict[str, int]] = {}
    passthrough_summary: dict[str, int] = {
        "dharani_block": 0,
        "raw_latin_dharani": 0,
        "unmarked_phonetic_dharani": 0,
        "catalog_ref": 0,
        "punctuation_only": 0,
    }
    total_chunks = 0
    total_gatha = 0
    total_paras = 0
    total_d_blocks = 0
    total_prose_chars = 0
    total_translatable_chars = 0
    total_chars_all = 0

    def bump_stats(bucket: dict[str, dict[str, int]], key: str, rec: dict[str, Any]) -> None:
        st = bucket.setdefault(
            key,
            {
                "scriptures": 0,
                "paragraphs": 0,
                "dBlocks": 0,
                "proseChars": 0,
                "translatableChars": 0,
                "dharaniChars": 0,
                "totalChars": 0,
                "chunks": 0,
            },
        )
        st["scriptures"] += 1
        st["paragraphs"] += rec["paragraphCount"]
        st["dBlocks"] += rec["dharaniBlockCount"]
        st["proseChars"] += rec["proseChars"]
        st["translatableChars"] += rec["translatableChars"]
        st["dharaniChars"] += rec["dharaniChars"]
        st["totalChars"] += rec["totalChars"]
        st["chunks"] += len(rec["chunkPlan"])

    with tmp_jsonl.open("wb") as raw_fh:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw_fh, compresslevel=9, mtime=0) as gz_fh:
            with io.TextIOWrapper(gz_fh, encoding="utf-8", newline="\n") as out_fh:
                for rank, (cid, tier, tier_band) in enumerate(ordered_plan, start=1):
                    rec = build_scripture_input_record(
                        canon_id=cid,
                        tier=tier,
                        tier_band=tier_band,
                        priority_rank=rank,
                        selection_reasons=sorted(reasons_by_id.get(cid, set())),
                        canon_data=loaded_texts[cid],
                    )
                    out_fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")

                    bump_stats(tier_summary, tier, rec)
                    bump_stats(band_summary, tier_band, rec)
                    for reason in rec["passthrough"].values():
                        passthrough_summary[reason] = passthrough_summary.get(reason, 0) + 1
                    total_chunks += len(rec["chunkPlan"])
                    total_gatha += len(rec["gathaIndices"])
                    total_paras += rec["paragraphCount"]
                    total_d_blocks += rec["dharaniBlockCount"]
                    total_prose_chars += rec["proseChars"]
                    total_translatable_chars += rec["translatableChars"]
                    total_chars_all += rec["totalChars"]

    os.replace(tmp_jsonl, jsonl_path)

    sha_h = hashlib.sha256()
    with jsonl_path.open("rb") as fh:
        while True:
            blk = fh.read(1024 * 1024)
            if not blk:
                break
            sha_h.update(blk)

    unresolved_list = [
        {
            "rawId": raw_id,
            "reason": (
                "split_edition_non_matching_vinaya"
                if raw_id == "T24n1467"
                else "not_found_in_cbeta_catalog"
            ),
            "referencedBy": sorted(refs),
        }
        for raw_id, refs in sorted(unresolved_map.items())
    ]

    manifest: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "canonDir": str(canon_dir),
        "outputFile": str(jsonl_path),
        "outputSha256": sha_h.hexdigest(),
        "outputSizeBytes": jsonl_path.stat().st_size,
        "totalScriptures": len(ordered_plan),
        "totalParagraphs": total_paras,
        "totalDharaniBlocks": total_d_blocks,
        "totalProseChars": total_prose_chars,
        "totalTranslatableChars": total_translatable_chars,
        "totalChars": total_chars_all,
        "totalChunks": total_chunks,
        "totalGathaParagraphs": total_gatha,
        "tierSummary": tier_summary,
        "tierBandSummary": band_summary,
        "passthroughSummary": passthrough_summary,
        "resolvedAliases": dict(sorted(resolved_aliases.items())),
        "unresolvedMissingIds": unresolved_list,
        "skippedNonCbetaEntries": skipped_non_cbeta,
        "targetLanguages": list(STATIC_DB_LANG_CODES),
    }

    tmp_manifest.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp_manifest, manifest_path)
    return manifest


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    default_repo = pathlib.Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(
        description="Prepare prioritized CBETA scripture input JSONL for M3 offline batch translation."
    )
    parser.add_argument(
        "--repo-root",
        type=pathlib.Path,
        default=default_repo,
        help=f"Repository root path (default: {default_repo})",
    )
    parser.add_argument(
        "--canon-dir",
        type=pathlib.Path,
        default=pathlib.Path("/home/antigravity/.cache/sarva-canon/canon"),
        help="Local CBETA canon directory containing catalog.json.gz and cbeta/<col>/<id>.json.gz",
    )
    parser.add_argument(
        "--out-dir",
        type=pathlib.Path,
        default=pathlib.Path.home() / ".cache" / "sarva-translations",
        help="Output staging directory (default: ~/.cache/sarva-translations)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    t0 = time.time()
    manifest = prepare_translation_corpus(
        repo_root=args.repo_root.resolve(),
        canon_dir=args.canon_dir.resolve(),
        out_dir=args.out_dir.expanduser().resolve(),
    )
    elapsed = time.time() - t0
    print(
        f"[prepare_translation_corpus] Done in {elapsed:.2f}s | "
        f"scriptures={manifest['totalScriptures']} | "
        f"paras={manifest['totalParagraphs']:,} | "
        f"dBlocks={manifest['totalDharaniBlocks']:,} | "
        f"proseChars={manifest['totalProseChars']:,} | "
        f"translatableChars={manifest['totalTranslatableChars']:,} | "
        f"chunks={manifest['totalChunks']:,} | "
        f"out={manifest['outputFile']} ({manifest['outputSizeBytes']:,} B)"
    )
    for tier_name, st in manifest["tierSummary"].items():
        print(
            f"  Tier {tier_name:4s}: {st['scriptures']:3d} sutras | "
            f"{st['paragraphs']:6,d} paras | {st['dBlocks']:5,d} d | "
            f"{st['proseChars']:9,d} prose | {st['translatableChars']:9,d} translatable | "
            f"{st['chunks']:5,d} chunks"
        )
    for band_name, st in manifest["tierBandSummary"].items():
        print(
            f"    Band {band_name:11s}: {st['scriptures']:3d} sutras | "
            f"{st['proseChars']:9,d} prose | {st['translatableChars']:9,d} translatable"
        )
    if manifest["unresolvedMissingIds"]:
        print(f"  Unresolved IDs logged cleanly: {manifest['unresolvedMissingIds']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
