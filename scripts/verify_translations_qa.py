#!/usr/bin/env python3
"""
scripts/verify_translations_qa.py

Hardened Heirloom Academic Quality Assurance & Contract 2 / Contract 2B Verification Engine
(Offline Batch-Translated Static Scripture Database: 白话文 + 27 World Languages).

Verifies (strict superset of inline QA in `colab/run_batch_scripture_translation.py`):
  1. File hygiene (`<= 24 MiB` compressed, `<= 96 MiB` decompressed, zero duplicate JSON keys,
     zero prototype-pollution keys `__proto__` / `constructor` / `prototype`).
  2. Contract 2 schema & filename integrity (`id`, `lang`, `col`, `title`, non-null `byline` +
     missing-byline check, `model`, `standard == "academic-v1"`, ISO-8601 `generatedAt`,
     finite `qaScore` in `[0, 100]`, full semantic/script/length/`paraIndex` validation of
     optional `dharaniPhonetics`).
  3. Strict 1:1 `paraIndex` length & `kind` alignment against local CBETA source `.json.gz`,
     adjacent duplicate prose detection, and two-signal ±1 shifted `paraIndex` detection.
  4. Xuanzang "Five Untranslatables" (五不翻): 100% byte-for-byte verbatim equality for every
     `kind == 'd'` dhāraṇī paragraph, plus strict verbatim preservation of `raw_latin_dharani`
     and `unmarked_phonetic_dharani` passthrough blocks.
  5. Zero Gemma-4 / Llama / ChatML thinking-channel & special tokens (`<|channel>thought`,
     `<channel|>`, bare `thought\n`, `<thought>`, `<|turn>`, `<start_of_turn>`, `<think>`,
     etc.), zero prompt meta-leaks / translator preambles / unsolicited editorial notes, zero
     HTML/Markdown-heading/code-fence/link/literal-escape corruption, and O(N) repetition-loop
     detection across periods `1..200`.
  6. Zero-CJK tolerance (`>= 1` Hanzi hard fail) in non-CJK languages, stray-Latin guard
     (`>= 1` Latin letter when source has 0 Latin, after benign CBETA/Roman exemptions) in all
     13 pure non-Latin scripts, 31-block foreign-script contamination guard (incl. vertical
     Mongolian `\u1800-\u18af`, Greek, Hebrew, Armenian, Georgian, Ethiopic, Bopomofo, Halfwidth
     Katakana, Hangul Compat Jamo, Extended Myanmar/Arabic/Cyrillic), global Bidi-override guard
     across all 28 languages, `U+FFFD` / PUA / CBETA gaiji / CJK-punct / Unicode §13.4 deprecated
     Tibetan NFC / Arabic Persian-Urdu / Brahmic invalid-combining-sequence guards.
  7. `zh-modern` vernacular purity powered by a compact stdlib OpenCC+CBETA T2S folding table
     (including all 35 `languageCatalog.ts` CBETA Buddhist overrides): T2S-folded verbatim/near-verbatim
     classical echo detection, boundary-hardened `ZH_SEMICLASSICAL_MARKER_RE`, Traditional residue
     checked across all headings and prose (`trans_cjk >= 1`), straight single/double quote linter.
  8. Full 28-language target script & language-identity checks: danda-safe Devanagari
     word-bounded `ne` vs `hi` + Sanskrit-grammar drift & minimum Hindi/Nepali density gate,
     IAST-`ñ`-safe `es` vs `pt`, KBBI vs Kamus Dewan `id` vs `ms`, target-vs-English bleed ratio,
     Cyrillic `uk`/`ru`/`mn`, per-paragraph language switch, meta duplicate-token & canonical
     Buddhist numeral-parity guards.
  9. Calibrated multi-tier length bounds (`s_len >= 20`) across all 6 script families,
     28-script-safe abrupt truncation detector, O(N) sub-chunk seam duplication detector
     (`s_len > 750`), gāthā newline & verse line-count ratio check (`s_len >= 20`), and
     balanced top-level inline-note count parity.
 10. Philologically vetted 28-language two-tier Abrahamic terminology linter + severe
     doctrinal error checks (`三昧耶`≠`samādhi`, `母陀羅尼`≠`母亲陀罗尼`, `uk` `Помазання`,
     `ar` `التكريس`).
 11. Strict `manifest.json.gz` bijection audit (`--strict-manifest` default True).

Pure Python 3.12 stdlib ONLY (zero external pip dependencies).
"""
from __future__ import annotations

import argparse
import base64
import gzip
import json
import math
import os
import pathlib
import re
import sys
import time
import unicodedata
import zlib
from typing import Any

# ==============================================================================
# 1. Contract 2 / Contract 4 Canonical Constants
# ==============================================================================

STATIC_DB_LANG_CODES: tuple[str, ...] = (
    "zh-modern",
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
STATIC_DB_LANG_SET: frozenset[str] = frozenset(STATIC_DB_LANG_CODES)
CJK_ALLOWED_LANGS: frozenset[str] = frozenset({"zh-modern", "ja", "ko"})
PURE_NON_LATIN_LANGS: frozenset[str] = frozenset(
    {"bo", "th", "lo", "my", "km", "si", "hi", "ne", "ta", "ar", "ru", "uk", "mn"}
)
_NON_EN_LATIN_LANGS: frozenset[str] = frozenset(
    {"fr", "de", "es", "pt", "it", "nl", "pl", "tr", "id", "ms", "vi"}
)

STRICT_CBETA_CANON_ID_RE = re.compile(r"^([A-Z]{1,3})(\d{2,3})n([A-Za-z]?\d{3,4}[A-Za-z]?)$")
ISO_UTC_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$")
DANGEROUS_KEYS: frozenset[str] = frozenset({"__proto__", "constructor", "prototype"})

# File size ceilings (safely under Cloudflare Pages 25 MiB per-asset cap + gzip-bomb guard)
MAX_FILE_SIZE_BYTES: int = 24 * 1024 * 1024
MAX_GZIP_FILE_BYTES: int = MAX_FILE_SIZE_BYTES
MAX_DECOMPRESSED_CHARS: int = 96 * 1024 * 1024

# ==============================================================================
# 2. Shared Deterministic Passthrough & Gāthā Classifiers (Parity w/ Corpus Prep)
# ==============================================================================

CJK_CHAR_RE = re.compile(
    r"[\u2f00-\u2fdf\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ebef\U00030000-\U000323af]"
)
LATIN_LETTER_RE = re.compile(r"[A-Za-z\u00c0-\u024f\u1e00-\u1eff]")
CATALOG_REF_RE = re.compile(r"^\s*(?:No\.|cf\.\s*No\.)\s*\d+", re.I)
RAW_LATIN_MANTRA_RE = re.compile(
    r"\b(?:nama[ḥh]|namo|o[ṃṁm]|sv[āa]h[āa]|tad\s*yath[āa]|pha[ṭt]|h[ūu][ṃṁm]"
    r"|sarva\s*tath[āa]gat|dh[āa]ra[ṇn][īi]|bhagavat|vajra|am[ṛr]ta|muni\s+2)\b",
    re.I,
)
PHONETIC_NUM_MARKER_RE = re.compile(r"[(\（](?:[一二三四五六七八九十百]+)[)\）]")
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


def count_cjk_chars(text: str) -> int:
    return len(CJK_CHAR_RE.findall(text))


def count_latin_letters(text: str) -> int:
    return len(LATIN_LETTER_RE.findall(text))


def is_unmarked_phonetic_dharani(text: str) -> bool:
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
    if kind != "t":
        return False
    stripped = (text or "").strip()
    if len(stripped) < 16:
        return False
    if stripped.count("\n") >= 2:
        lines = [ln.strip() for ln in stripped.splitlines() if ln.strip()]
        if len(lines) >= 3 and (sum(len(ln) for ln in lines) / len(lines)) <= 42:
            return True
    has_cue = bool(prev_text and GATHA_CUE_RE.search(prev_text))
    segments = [s.strip() for s in re.split(r"\s+", stripped) if s.strip()]
    min_segs = 2 if has_cue else 4
    if len(segments) >= min_segs:
        matched = sum(1 for seg in segments if GATHA_SEGMENT_RE.match(seg))
        if matched / len(segments) >= 0.65:
            return True
    if has_cue:
        clauses = [
            c.strip("「『」』（）() ")
            for c in re.split(r"[，。；！？]", stripped)
            if c.strip("「『」』（）() ")
        ]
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
    character spans covering `[0, len(text))` on natural sentence/stanza/clause boundaries
    (exact parity with `scripts/prepare_translation_corpus.py`).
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

        for idx in range(hi - 1, lo - 1, -1):
            if text[idx] in "。！？":
                cut = idx + 1
                while cut < hi and text[cut] in closing_trail:
                    cut += 1
                if not _is_inside_parens(text, cut):
                    chosen = cut
                    break

        if chosen is None:
            for idx in range(hi - 1, lo - 1, -1):
                if text[idx] in "；：":
                    cut = idx + 1
                    while cut < hi and text[cut] in closing_trail:
                        cut += 1
                    if not _is_inside_parens(text, cut):
                        chosen = cut
                        break

        if chosen is None:
            for idx in range(hi - 1, lo - 1, -1):
                if text[idx] in "\n ":
                    cut = idx + 1
                    if not _is_inside_parens(text, cut):
                        chosen = cut
                        break

        if chosen is None:
            for idx in range(hi - 1, lo - 1, -1):
                if text[idx] in "，、":
                    cut = idx + 1
                    while cut < hi and text[cut] in closing_trail:
                        cut += 1
                    if not _is_inside_parens(text, cut):
                        chosen = cut
                        break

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


def count_gatha_verse_lines(text: str) -> int:
    """Count expected verse lines/half-lines in a CBETA gāthā paragraph."""
    stripped = (text or "").strip()
    if not stripped:
        return 0
    raw_lines = [ln.strip() for ln in stripped.splitlines() if ln.strip()]
    if len(raw_lines) >= 3:
        return len(raw_lines)
    segs = [s.strip() for s in re.split(r"[ \t\u3000\n]+", stripped) if s.strip()]
    clause_lines: list[str] = []
    for seg in segs:
        parts = [
            p.strip("「『」』（）()[] ")
            for p in re.split(r"[，、。；！？]", seg)
            if p.strip("「『」』（）()[] ")
        ]
        if parts:
            clause_lines.extend(parts)
    if len(clause_lines) >= 2:
        return len(clause_lines)
    return len(segs)


def count_bracketed_notes(text: str, min_inner_len: int = 6) -> int:
    """Count top-level balanced parenthetical/bracketed note spans of >= min_inner_len inner chars (strictly O(N))."""
    if not (
        ("(" in text and ")" in text)
        or ("（" in text and "）" in text)
        or ("[" in text and "]" in text)
        or ("【" in text and "】" in text)
    ):
        return 0
    open_to_close = {"(": ")", "（": "）", "[": "]", "【": "】"}
    close_to_open = {")": "(", "）": "（", "]": "[", "】": "【"}
    open_counts: dict[str, int] = {"(": 0, "（": 0, "[": 0, "【": 0}
    st_ch: list[str] = []
    st_idx: list[int] = []
    count = 0
    for idx, ch in enumerate(text):
        if ch in open_to_close:
            st_ch.append(ch)
            st_idx.append(idx)
            open_counts[ch] += 1
        elif ch in close_to_open and st_ch:
            expected_open = close_to_open[ch]
            if open_counts[expected_open] == 0:
                continue
            for k in range(len(st_ch) - 1, -1, -1):
                if st_ch[k] == expected_open:
                    start_idx = st_idx[k]
                    for popped_ch in st_ch[k:]:
                        open_counts[popped_ch] -= 1
                    del st_ch[k:]
                    del st_idx[k:]
                    if not st_ch and (idx - start_idx - 1) >= min_inner_len:
                        count += 1
                    break
    return count


# Benign catalog IDs & uppercase Roman numerals I..XXXIX (e.g. Russian "Свиток VIII", "T19n1002", "No. 251").
# Deliberately case-sensitive and requires period+digits on No./Nos./cf./Vol. so English "No way" is NEVER exempted,
# and restricts Roman numerals to I/V/X (1..39) so ALL-CAPS English words like "MILD"/"CIVIL" are NEVER exempted.
_BENIGN_LATIN_IN_NONLATIN_RE = re.compile(
    r"(?<![A-Za-z\u00c0-\u024f\u1e00-\u1eff])(?:"
    r"[A-Z]{1,3}\d{2,3}n[A-Za-z]?\d{3,4}[A-Za-z]?"
    r"|(?:Nos?|cf|Vol)\.\s*(?:No\.\s*)?\d+"
    r"|(?:X{1,3}(?:IX|IV|V?I{0,3})|IX|IV|V?I{1,3}|V)"
    r")(?![A-Za-z\u00c0-\u024f\u1e00-\u1eff])"
)


def count_stray_latin_in_nonlatin(text: str) -> int:
    """Count stray Latin letters in non-Latin text after stripping benign CBETA IDs & Roman numerals I..XXXIX."""
    cleaned = _BENIGN_LATIN_IN_NONLATIN_RE.sub(" ", text or "")
    return len(LATIN_LETTER_RE.findall(cleaned))


# ==============================================================================
# 3. Special Tokens, Preambles, Markup, Encoding Hygiene & O(N) Loop Detectors
# ==============================================================================

# Standalone bare `thought\n` / `thought: ...\n` line check (catches leading & mid-paragraph
# concatenated thinking lines while remaining 0-FP on English verse "pure thought\nof...")
BARE_THOUGHT_PREFIX_RE = re.compile(r"(?:\A|\n)[ \t]*thought(?:[ \t]*:[ \t]*[^\n]*|[ \t]*)\r?\n", re.I)

THINK_OR_SPECIAL_TOKEN_RE = re.compile(
    r"</?(?:think|thought)\b"
    r"|<\|/?thought\|?>"
    r"|<\|/?(?:response|im_start|im_end|endoftext|eot_id|eom_id|"
    r"start_header_id|end_header_id|begin_of_text|end_of_text|"
    r"assistant|user|system|message|end|return|call|"
    r"hy_Assistant|hy_User|hy_System)\|>"
    r"|<\|channel\|?>|<\|?channel\|>|<\|turn\|?>|<\|?turn\|>"
    r"|<(?:start|end)_of_turn>"
    r"|\[/?INST\]|<</?SYS>>",
    re.I,
)


def has_think_or_special_token(text: str) -> bool:
    """Return True if text contains any Gemma-4 / Llama / ChatML / thinking special token."""
    return bool(BARE_THOUGHT_PREFIX_RE.search(text) or THINK_OR_SPECIAL_TOKEN_RE.search(text))


STUB_OR_REFUSAL_RE = re.compile(
    r"(?-i:\b(?:TODO|TBD|FIXME|PLACEHOLDER)\b)"
    r"|\[(?:translation\s+omitted|untranslated|placeholder)\]"
    r"|As\s+an\s+AI\s+language\s+model"
    r"|I\s+cannot\s+translate"
    r"|I['’]m\s+sorry,\s+I\s+cannot"
    r"|```\s*json"
    r'|\"translations\"\s*:\s*\{',
    re.I,
)

PROMPT_META_LEAK_RE = re.compile(
    r"Эрдэмтэн\s+Загварын\s+Гарчиг"
    r"|Render\s+as\s+a\s+concise\s+academic\s+title"
    r"|Whole-Scripture\s+Context\s*&\s*Unified\s+Glossary"
    r"|DO\s+NOT\s+translate\s+this\s+(?:header|context)"
    r"|Read-only\s+(?:reference|preceding\s+context)"
    r"|Output\s+ONLY\s+the\s+(?:plain-text\s+)?[A-Za-z -]{2,32}\s+translation"
    r"|Sutra\s+(?:context|background)\s*\((?:background|context|reference)\s+only"
    r"|\[(?:Sutra\s+Context|Original\s+Classical\s+Chinese|Reference\s+Modern\s+Chinese|Reference\s+Scholarly\s+English)"
    r"|Preceding\s+context\s*\(reference\s+only"
    r"|Provide\s+only\s+the\s+plain-text\s+translation"
    r"|Provide\s+your\s+translation\s+in\s+English\s*:"
    r"|Here\s+is\s+a\s+piece\s+of\s+text\s+to\s+translate\s*:"
    r"|Here\s+is\s+a\s+section\s+of\s+canonical\s+Buddhist\s+glossary"
    r"|readOnlyPrevContextDoNotTranslate"
    r"|【全经宏观语境与统一术语卡"
    r"|上文语境（仅作参考"
    r"|本段规范佛学术语对照"
    r"|ကျမ်းခေါင်းစဉ်",
    re.I,
)

TRANSLATOR_PREAMBLE_RE = re.compile(
    r"\A\s*(?:"
    r"Here\s+is\s+the\s+(?:[A-Za-z-]{2,20}\s+){0,3}translation(?:\s+of\s+[^:\n]{1,40})?\s*:"
    r"|(?:(?:Modern\s+Chinese|English|Academic|Scholarly|Plain[- ]text|Final|Buddhist)\s+)?Translation\s*:"
    r"|Translator['’]s\s+note\s*:"
    r"|Voici\s+la\s+traduction(?:\s+[^:\n]{1,30})?\s*:|Traduction\s*:"
    r"|Hier\s+ist\s+die\s+Übersetzung(?:\s+[^:\n]{1,30})?\s*:|Übersetzung\s*:"
    r"|Aquí\s+está\s+la\s+traducción(?:\s+[^:\n]{1,30})?\s*:|Traducción\s*:"
    r"|Aqui\s+está\s+a\s+tradução(?:\s+[^:\n]{1,30})?\s*:|Tradução\s*:"
    r"|Ecco\s+la\s+traduzione(?:\s+[^:\n]{1,30})?\s*:|Traduzione\s*:"
    r"|Вот\s+перевод(?:\s+[^:\n]{1,30})?\s*:|Перевод\s*:"
    r"|(?:现代汉语(?:白话)?(?:翻译|译文)|白话(?:文)?(?:翻译|译文)|译文(?:如下)?|翻译如下|以下是(?:现代汉语|白话文?)?(?:翻译|译文))\s*[:：]"
    r"|(?:現代語訳|日本語訳|翻訳(?:は以下の通り)?)\s*[:：]"
    r"|(?:한국어\s*번역|번역(?:문)?)\s*[:：]"
    r")",
    re.I,
)

# Byline-safe preamble guard (avoids false-positiving a bare "Translation: Xuanzang" byline)
_BYLINE_PREAMBLE_RE = re.compile(
    r"\A\s*(?:"
    r"Here\s+is\s+the\s+(?:[A-Za-z-]{2,20}\s+){0,3}translation(?:\s+of\s+[^:\n]{1,40})?\s*:"
    r"|(?:Modern\s+Chinese|English|Academic|Scholarly|Plain[- ]text|Final|Buddhist)\s+Translation\s*:"
    r"|Translator['’]s\s+note\s*:"
    r"|Voici\s+la\s+traduction(?:\s+[^:\n]{1,30})?\s*:"
    r"|Hier\s+ist\s+die\s+Übersetzung(?:\s+[^:\n]{1,30})?\s*:"
    r"|Aquí\s+está\s+la\s+traducción(?:\s+[^:\n]{1,30})?\s*:"
    r"|Aqui\s+está\s+a\s+tradução(?:\s+[^:\n]{1,30})?\s*:"
    r"|Ecco\s+la\s+traduzione(?:\s+[^:\n]{1,30})?\s*:"
    r"|Вот\s+перевод(?:\s+[^:\n]{1,30})?\s*:"
    r"|(?:现代汉语(?:白话)?(?:翻译|译文)|白话(?:文)?(?:翻译|译文)|译文(?:如下)?|翻译如下|以下是(?:现代汉语|白话文?)?(?:翻译|译文))\s*[:：]"
    r"|(?:現代語訳|日本語訳|翻訳(?:は以下の通り)?)\s*[:：]"
    r"|(?:한국어\s*번역|번역(?:문)?)\s*[:：]"
    r")",
    re.I,
)

# Matches line-start OR unbracketed mid-sentence `Translator's note:` (preserves bracketed prose notes when source has parens)
TRANSLATOR_NOTE_LINE_RE = re.compile(
    r"(?:^|\n)[ \t]*Translator['’]s\s+note\s*:|(?<![\[\(（【])\bTranslator['’]s\s+note\s*:",
    re.I,
)
_IN_PARA_COLOPHON_SRC_RE = re.compile(r"[譯译]\s*[」』）)\]]*\s*$")

# Unsolicited editorial notes (does NOT match edition/subtitle parens like `（白话译本）` or `（卷上）`,
# nor ordinary Russian/German/Mongolian parenthetical words like `(Применение ...)`, `(Примерно ...)`,
# `(Anmut ...)`, `(Тайлбарласан ...)`)
UNSOLICITED_EDITORIAL_NOTE_RE = re.compile(
    r"(?:[\(\[（【]\s*(?:"
    r"(?:译者?|譯者?|编者?|編者?|原)?(?:注|註|按|备注|備註|说明|說明|译注|譯註|訳注|注記|註記|주|역주|참고)\s*[:：]"
    r"|(?:(?:Translator|Editor)['’]?s?\s+note|Editorial\s+Note|Note|NB|N\.B\.|Remark|Remarque|Commentary"
    r"|Note\s+du\s+traducteur|Anmerkung|Anm\.?(?:\s*d\.?\s*Übers\.?)?"
    r"|Nota(?:\s+del\s+traductor|\s+do\s+tradutor|\s+del\s+traduttore)?"
    r"|Примечание|Прим\.?(?:\s*перев\.?)?|Примітка|Тайлбар"
    r"|Ghi\s+chú|Chú\s+thích|Catatan|Uwaga|Opmerking|Noot|Not)\s*[:：]"
    r"|(?:Anm|Прим)\.(?!\w)"
    r"|(?:မှတ်ချက်|ဘာသာပြန်သူ၏\s*မှတ်ချက်|குறிப்பு|மொழிபெயர்ப்பாளர்\s*குறிப்பு"
    r"|หมายเหตุ|เชิงอรรถ|ໝາຍເຫດ|សម្គាល់|កំណត់សម្គាល់|ចំណាំ|සටහන"
    r"|नोट|टिप्पणी|द्रष्टव्य|མཆན|ཟུར་མཆན|ملاحظة|حاشية|تنبيه)\s*[:：]?"
    r")"
    r"|\[\s*(?:(?:Translator|Editor)['’]?s?\s+Note|Editorial\s+Note|Note|NB|N\.B\."
    r"|注|註|原注|译注|譯註|訳注|역주"
    r"|Anmerkung|Anm\.?|Remarque|Nota|Catatan|Uwaga|Not|Примечание|Прим\.?|Примітка|Тайлбар)"
    r"(?:\s*[:：]|(?=\s|\])))",
    re.I,
)
# Unbracketed editorial note markers checked specifically on `title`, `byline`, and `kind == 'h'`
_UNBRACKETED_EDITORIAL_NOTE_RE = re.compile(
    r"(?:^|[\s—–-])(?:Note|Translator['’]?s?\s+Note|Editorial\s+Note)\s*:",
    re.I,
)

# HARD FAIL structural/markup corruption
MARKDOWN_HEADING_RE = re.compile(r"(?:^|\n)[ \t]*#{1,6}[ \t]+\S")
CODE_FENCE_RE = re.compile(r"```")
MARKDOWN_LINK_RE = re.compile(r"\[[^\[\]\n]{1,120}\]\(https?://[^)\s]{1,240}\)")
HTML_TAG_RE = re.compile(
    r"</?(?:br|p|div|span|b|i|em|strong|h[1-6]|ul|ol|li|a|pre|code|blockquote|hr|sup|sub|table|tr|td|th)\b[^<>]{0,120}>",
    re.I,
)
HTML_ENTITY_RE = re.compile(
    r"&(?:nbsp|amp|lt|gt|quot|apos|mdash|ndash|hellip|#\d{1,7}|#x[0-9a-fA-F]{1,6});",
    re.I,
)
LITERAL_JSON_ESCAPE_RE = re.compile(r'\\(?:[nrt"]|u[0-9a-fA-F]{4})')

# SOFT WARNING inline formatting artifacts (consistent with F12 `--strip-safe-markdown-first`)
MARKDOWN_EMPHASIS_RE = re.compile(
    r"(?:\*\*(?!\s)[^*\n]{1,600}(?<!\s)\*\*"
    r"|(?<!\*)\*(?!\s)[^*\n]{1,600}(?<!\s)\*(?!\*)"
    r"|(?<!\w)__(?!\s)[^_\n]{1,600}(?<!\s)__(?!\w)"
    r"|(?<!\w)_(?!\s)[^_\n]{2,180}(?<!\s)_(?!\w))"
)
INLINE_BACKTICK_RE = re.compile(r"(?<!`)`[^`\n]{1,120}`(?!`)")

# Global encoding & script hygiene guards (ALL hard fail)
BIDI_OVERRIDE_RE = re.compile(r"[\u202a-\u202e\u2066-\u2069]")
REPLACEMENT_CHAR_RE = re.compile(r"\ufffd")
PUA_CHAR_RE = re.compile(r"[\ue000-\uf8ff\U000f0000-\U000ffffd\U00100000-\U0010fffd]")
# Strictly matches CBETA IDS gaiji compositions (e.g. [薩-產+(辛/工)], [口*薩], [少/兔], [口*鄰]);
# bounded lookahead + bounded quantifiers guarantee strictly O(N) runtime with 0 ReDoS,
# and 0 FP on [1], [2-5], [Note: anuttara-samyak-saṃbodhi], [Nos. 250, 252-255].
_GAIJI_CJK_CLASS = r"\u2e80-\u2fff\u3400-\u4dbf\u4e00-\u9fff\U00020000-\U000323af"
CBETA_GAIJI_RE = re.compile(
    rf"\[(?=[^\[\]\n]{{3,48}}\])"
    rf"(?=[{_GAIJI_CJK_CLASS}()\-+*/@?]{{3,48}}\])"
    rf"[{_GAIJI_CJK_CLASS}()\-+*/@?]{{0,45}}"
    rf"[{_GAIJI_CJK_CLASS})][\-+*/@]"
    rf"[{_GAIJI_CJK_CLASS}(]"
    rf"[{_GAIJI_CJK_CLASS}()\-+*/@?]{{0,45}}\]"
)
CJK_PUNCT_LEAK_RE = re.compile(r"[《》「」『』、。，；：！？【】〈〉〔〕（）]")
# Unicode §13.4 deprecated/discouraged precomposed Tibetan NFC codepoints (checked for `bo`)
DEPRECATED_TIBETAN_NFC_RE = re.compile(
    r"[\u0f43\u0f4d\u0f52\u0f57\u0f5c\u0f69\u0f73\u0f75-\u0f79\u0f81\u0f93\u0f9d\u0fa2\u0fa7\u0fac\u0fb9]"
)
# Hard error for Persian/Urdu-only codepoints in Arabic (Contract 2B parity with inline PERSIAN_IN_AR_RE)
AR_PERSIAN_URDU_RE = re.compile(r"[\u0679\u067e\u0686\u0688\u0691\u0698\u06a4\u06a9\u06af\u06ba\u06be\u06c1\u06cc\u06d2]")

# Invalid Brahmic / Tibetan combining-sequence guards (Contract 2B parity; catches dotted-circle tofu & visual-order bugs)
# Note: SI_BAD_VOWEL_RE is evaluated on NFC-normalized text so canonical NFD `ෙ+ා` (`ො`) passes while visual-order `ූ+ෙ` fails.
SI_BAD_VOWEL_RE = re.compile(r"(?<![\u0d9a-\u0dc6])[\u0dca-\u0ddf\u0df2\u0df3]")
KM_BAD_COENG_RE = re.compile(r"\u17d2(?![\u1780-\u17b3])")
DEV_BAD_MATRA_RE = re.compile(r"(?<![\u0915-\u0939\u093c\u0958-\u095f\u0978-\u097f])[\u093e-\u094d]")
MY_BAD_VIRAMA_RE = re.compile(r"\u1039(?![\u1000-\u1021])")
BO_BAD_SUB_RE = re.compile(r"(?<![\u0f40-\u0f6c\u0f90-\u0fbc])[\u0f90-\u0fbc]")


def find_invalid_brahmic_sequence(text: str, lang: str) -> str | None:
    """Detect malformed Brahmic/Tibetan combining sequences that render as dotted-circle tofu."""
    if not text:
        return None
    if lang == "si":
        norm = unicodedata.normalize("NFC", text)
        m = SI_BAD_VOWEL_RE.search(norm)
        if m:
            return f"si_bad_vowel(U+{ord(m.group(0)):04X})"
    elif lang == "km":
        m = KM_BAD_COENG_RE.search(text)
        if m:
            return "km_dangling_coeng(U+17D2)"
    elif lang in ("hi", "ne"):
        m = DEV_BAD_MATRA_RE.search(text)
        if m:
            return f"dev_bad_matra(U+{ord(m.group(0)):04X})"
    elif lang == "my":
        m = MY_BAD_VIRAMA_RE.search(text)
        if m:
            return "my_dangling_virama(U+1039)"
    elif lang == "bo":
        m = BO_BAD_SUB_RE.search(text)
        if m:
            return f"bo_orphan_subjoined(U+{ord(m.group(0)):04X})"
    return None


# Duplicated adjacent token detector for titles & bylines (e.g. `දේවපාල දේවපාල`, `အမောဃပါသအမောဃပါသ`, `ພະພະ`)
_META_DUP_SPACED_RE = re.compile(r"(?<!\w)([^\s,.;:!?()（）\[\]—–-]{4,})\s+\1(?!\w)", re.I)
_META_DUP_UNSPACED_RE = re.compile(r"([\u0e00-\u0e7f\u0e80-\u0eff\u0f40-\u0fbc\u1000-\u109f\u1780-\u17ff]{6,})\1")
_META_DUP_LO_PHA_RE = re.compile(r"ພະພະ")


def find_meta_duplicate_token(text: str, lang: str) -> str | None:
    """Detect stuttered/duplicated adjacent words or proper-noun stems in titles and bylines."""
    s = (text or "").strip()
    if not s:
        return None
    m = _META_DUP_SPACED_RE.search(s)
    if m:
        return m.group(0)
    if lang in ("th", "lo", "bo", "my", "km"):
        m2 = _META_DUP_UNSPACED_RE.search(s)
        if m2:
            return m2.group(0)
        if lang == "lo" and _META_DUP_LO_PHA_RE.search(s):
            return "ພະພະ"
    return None


# Canonical Buddhist numeral-parity guards (`四十二`=42, `一百八`=108, `一千八十`=1080, `千二百五十`=1250)
_SRC_NUM_42_RE = re.compile(r"四十二")
_SRC_NUM_42_EXEMPT_RE = re.compile(r"二十四|八十四|四十(?![一二三四五六七八九])")
_SRC_NUM_108_RE = re.compile(r"一百(?:零)?八(?!十)")
_SRC_NUM_180_RE = re.compile(r"一百八十")
_SRC_NUM_1080_RE = re.compile(r"一千(?:零)?八十")
_SRC_NUM_1800_RE = re.compile(r"一千八百")
_SRC_NUM_1250_RE = re.compile(r"千二百五十")
_SRC_NUM_1250_EXEMPT_RE = re.compile(r"千二百七十一|十萬|十万")

_BAD_42_BY_LANG: dict[str, re.Pattern[str]] = {
    "de": re.compile(r"\bvierundzwanzig\b", re.I),
    "nl": re.compile(r"\bvierentwintig\b", re.I),
    "my": re.compile(r"လေးဆယ်(?!\s*နှစ်)"),
    "si": re.compile(r"සතරස්සීති"),
    "hi": re.compile(r"चत्वारिंशत्यधिक"),
    "ne": re.compile(r"चत्वारिंशत्यधिक"),
}
_BAD_108_BY_LANG: dict[str, re.Pattern[str]] = {
    "it": re.compile(r"\bcento?ottanta\b", re.I),
    "nl": re.compile(r"\bhonderd(?:t)?achtig(?:maal)?\b", re.I),
    "pt": re.compile(r"\bcento\s+e\s+oitenta\b", re.I),
    "es": re.compile(r"\bciento\s+ochenta\b", re.I),
    "ar": re.compile(r"مائة\s+وثمان(?:ين|ون)|مائة\s+وثمانية\s+وثمان(?:ين|ون)"),
    "uk": re.compile(r"\bстовби\s+разів\b", re.I),
}
_BAD_1080_BY_LANG: dict[str, re.Pattern[str]] = {
    "es": re.compile(r"\bmil\s+ochocient[ao]s\b", re.I),
    "it": re.compile(r"\bmilleottocento\b", re.I),
    "pt": re.compile(r"\bmil\s+(?:e\s+)?oitocent[ao]s\b|\bcento\s+e\s+oitenta\b", re.I),
    "nl": re.compile(r"\bhonderd(?:t)?achtig(?:maal)?\b|\bduizend\s*achthonderd\b", re.I),
    "ar": re.compile(r"مائة\s+وثمان(?:ين|ون)|ألف\s+وثمانمائة"),
}
_BAD_1250_BY_LANG: dict[str, re.Pattern[str]] = {
    "hi": re.compile(r"एकसप्तति"),
    "ne": re.compile(r"एकसप्तति"),
    "si": re.compile(r"එක්ලක්ෂ"),
}


def check_canonical_numeral_parity(src: str, trans: str, lang: str) -> str | None:
    """Catch classic LLM digit-reversal/magnitude errors on canonical Buddhist numerals (42, 108, 1080, 1250)."""
    if not src or not trans:
        return None
    if _SRC_NUM_42_RE.search(src) and not _SRC_NUM_42_EXEMPT_RE.search(src):
        pat = _BAD_42_BY_LANG.get(lang)
        if pat and pat.search(trans):
            return f"num42_corrupt({pat.search(trans).group(0)})"  # type: ignore[union-attr]
        if re.search(r"\b(?:24|40|84)\b", trans) and not re.search(r"\b42\b", trans):
            return "num42_digit_corrupt"
    if _SRC_NUM_108_RE.search(src) and not _SRC_NUM_180_RE.search(src):
        pat = _BAD_108_BY_LANG.get(lang)
        if pat and pat.search(trans):
            return f"num108_corrupt({pat.search(trans).group(0)})"  # type: ignore[union-attr]
        if re.search(r"\b(?:180|188)\b", trans) and not re.search(r"\b108\b", trans):
            return "num108_digit_corrupt"
    if _SRC_NUM_1080_RE.search(src) and not _SRC_NUM_1800_RE.search(src) and not _SRC_NUM_180_RE.search(src):
        pat = _BAD_1080_BY_LANG.get(lang)
        if pat and pat.search(trans):
            return f"num1080_corrupt({pat.search(trans).group(0)})"  # type: ignore[union-attr]
        if re.search(r"\b1,?800\b", trans) and not re.search(r"\b1,?080\b", trans):
            return "num1080_digit_corrupt"
    if _SRC_NUM_1250_RE.search(src) and not _SRC_NUM_1250_EXEMPT_RE.search(src):
        pat = _BAD_1250_BY_LANG.get(lang)
        if pat and pat.search(trans):
            return f"num1250_corrupt({pat.search(trans).group(0)})"  # type: ignore[union-attr]
        if re.search(r"\b(?:1,?271|100,?250)\b", trans) and not re.search(r"\b1,?250\b", trans):
            return "num1250_digit_corrupt"
    return None

_LOOP_CONTENT_RE = re.compile(
    r"[A-Za-z0-9\u00c0-\u02af\u1e00-\u1eff\u0400-\u052f\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff"
    r"\u0900-\u109f\u1780-\u17ff\u2f00-\u2fdf\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af"
    r"\U00020000-\U0002ebef\U00030000-\U000323af]"
)


# Zero-backtracking fixed-length capture + greedy backreference regex for periods 1..5
_SHORT_LOOP_RE = re.compile(
    r"([^\s])\1{19,}"
    r"|(.{2})\2{11,}|(.{2})\3{10,}(?=.{1}$)"
    r"|(.{3})\4{7,}|(.{3})\5{6,}(?=.{1,2}$)"
    r"|(.{4})\6{5,}|(.{4})\7{4,}(?=.{1,3}$)"
    r"|(.{5})\8{5,}|(.{5})\9{4,}(?=.{1,4}$)",
    re.S,
)


def detect_repetition_loop(text: str) -> str | None:
    """
    Strictly O(N) detector for degenerate LLM repetition loops across periods 1..200:
      - Pass 1 (short periods 1..5): single-pass zero-backtracking C-regex scan with divider rewind
        (Contract 2B parity: p==1 >= 20 reps; p in 2..5 >= 6 reps & >= 24 chars; skips pure punctuation/spaces).
      - Pass 2 (periods 6..200): stride-6 C `str.find` window search with monotone-run collapsing,
        O(1) 3rd-copy + full-period pre-filter, backward expansion from `anchor` (catching nested internal
        repeats), per-period `checked_run_end` deduplication, and strict-EOF `trail_ws` adjustment.
    """
    s = (text or "").strip()
    n = len(s)
    if n < 20:
        return None

    # Pass 1: Short-period loops p in 1..5 (strictly O(N) C-regex scan with safe 4-char rewind on skipped dividers)
    pos_re = 0
    while pos_re < n:
        m = _SHORT_LOOP_RE.search(s, pos_re)
        if m is None:
            break
        g_idx = m.lastindex
        if g_idx is None:
            pos_re = m.end()
            continue
        unit = m.group(g_idx)
        p = len(unit)
        start, end = m.start(), m.end()
        run_len = end - start
        reps = run_len // p
        unit_rs = unit.rstrip()
        if end < n and unit_rs and (end + len(unit_rs) == n) and s[end:] == unit_rs:
            reps += 1
            run_len += len(unit_rs)
        min_reps = 20 if p == 1 else 6
        min_total = 20 if p == 1 else 24
        trail_ws = p - len(unit_rs)
        if reps >= min_reps and run_len >= (min_total - trail_ws):
            if _LOOP_CONTENT_RE.search(unit):
                return f"{reps}x({unit[:18]})"
        # Every _SHORT_LOOP_RE match is >= 20 chars, so `end - 4 >= start + 16` guarantees O(N)
        # while preventing a pure-space/punctuation divider from eating a following p=2..5 loop's leading delimiter.
        pos_re = max(start + 1, end - 4)

    # Pass 2: Medium & sentence-level loops 6..200 (strictly O(N) via stride-6 C str.find)
    if n < 35:
        return None
    min_period = 6
    max_period = 200
    key_len = 6
    checked_run_end: dict[int, int] = {}
    i = 0
    limit_i = n - 12
    last_anchor = -1
    while i < limit_i:
        anchor = i
        key = s[anchor : anchor + key_len]
        next_i = i + 6
        # Collapse low-entropy periodic runs (period 1, 2, or 3, e.g. `"a"*18 + u` or `"ab"*10 + u`)
        # to their single transition anchor `r - 1` so low-entropy text never triggers O(N * 140)
        # overlapping `str.find` visits inside repeated short runs.
        p_run = (
            1
            if key == key[0] * key_len
            else (2 if key[:2] * 3 == key else (3 if key[:3] * 2 == key else 0))
        )
        if p_run:
            r = anchor + key_len
            while r < n and s[r] == s[r - p_run]:
                r += 1
            if r >= n:
                break
            anchor = r - 1
            if anchor + key_len > n:
                break
            next_i = ((r + 5) // 6) * 6
            if anchor == last_anchor:
                i = next_i
                continue
            key = s[anchor : anchor + key_len]
        last_anchor = anchor
        if not _LOOP_CONTENT_RE.search(key):
            i = next_i
            continue
        win_end = min(n, anchor + max_period + key_len)
        j = s.find(key, anchor + min_period, win_end)
        while j != -1:
            period = j - anchor
            if j < checked_run_end.get(period, 0):
                j = s.find(key, j + 1, win_end)
                continue
            # O(1) lossless pre-filter: any genuine reps>=4 loop starting at start<=anchor MUST match
            # both the 3rd copy at j+period (whenever j+period+key_len <= n) AND the full period s[anchor:j] == s[j:j+period].
            if (
                (j + period + key_len <= n and s[j + period : j + period + key_len] != key)
                or j + period > n
                or s[anchor:j] != s[j : j + period]
            ):
                j = s.find(key, j + 1, win_end)
                continue
            # Backward expansion recovers exact run start on nested internal repeats (e.g. `(A*3 + B)*4`)
            start = anchor
            while start > 0 and s[start - 1] == s[start - 1 + period]:
                start -= 1
            unit = s[start : start + period]
            reps = 1
            pos = start + period
            while pos + period <= n and s[pos : pos + period] == unit:
                reps += 1
                pos += period
            # Account for stripped trailing whitespace on final repeat strictly at EOF
            # (prevents false positives on authentic mid-string 3x Buddhist homage gāthās).
            unit_rs = unit.rstrip()
            if pos < n and unit_rs and (pos + len(unit_rs) == n) and s[pos:] == unit_rs:
                reps += 1
                pos += len(unit_rs)
            req_reps = 5 if period < 25 else 4
            req_total = 40 if period < 25 else 100
            trail_ws = period - len(unit_rs)
            if reps >= req_reps and (pos - start) >= (req_total - trail_ws):
                if _LOOP_CONTENT_RE.search(unit):
                    return f"{reps}x({unit[:18]})"
            run_end = pos
            while run_end < n and s[run_end] == s[run_end - period]:
                run_end += 1
            if run_end > checked_run_end.get(period, 0):
                checked_run_end[period] = run_end
            j = s.find(key, j + 1, win_end)
        i = next_i
    return None


def _source_has_local_repeat(
    src: str, seam_pos: int, window: int = 160, seed_len: int = 4, max_gap: int = 80
) -> bool:
    """
    Return True if the source text itself locally repeats any >=seed_len-char CJK span (within <=max_gap CJK chars)
    inside `[seam_pos - window, seam_pos + window]` (legitimate liturgical refrain suppression).
    """
    frag = src[max(0, seam_pos - window) : min(len(src), seam_pos + window)]
    cjk_str = "".join(CJK_CHAR_RE.findall(frag))
    cn = len(cjk_str)
    if cn < seed_len * 2:
        return False
    seen: dict[str, int] = {}
    for j in range(0, cn - seed_len + 1):
        key = cjk_str[j : j + seed_len]
        prev = seen.get(key)
        if prev is not None:
            dist = j - prev
            if dist < seed_len:
                continue
            m_len = seed_len
            limit = min(dist, cn - j)
            while m_len < limit and cjk_str[prev + m_len] == cjk_str[j + m_len]:
                m_len += 1
            if (dist - m_len) <= max_gap:
                return True
        seen[key] = j
    return False


def detect_seam_duplication(
    src: str, trans: str, lang: str, spans: list[tuple[int, int]]
) -> tuple[str | None, bool]:
    """
    Strictly O(N) detector for 20-240 char (14-120 CJK) spans duplicated back-to-back across sub-chunk seams
    (gap <= 15 chars), suppressing legitimate liturgical refrains where source repeats locally near the seam.
    Returns `(hit_description, is_hard)`.
    """
    if len(spans) < 2:
        return None, False
    s_len, t_len = len(src), len(trans)
    is_cjk = lang in CJK_ALLOWED_LANGS
    min_span = 14 if is_cjk else 20
    max_span = 120 if is_cjk else 240
    hard_span = 30 if is_cjk else 60
    seed_len = 8 if is_cjk else 10
    max_gap = 15
    step = min_span - seed_len + 1
    max_dist = max_span + max_gap
    # Cap both windows to O(1) proportional to a single sub-chunk so total work across all seams is O(N);
    # tighten source refrain window around the actual seam to prevent distant proper-name repeats from masking seam bugs.
    half_win = min(2000, max(420, int(t_len / max(2, len(spans)) * 1.2)))
    src_half_win = min(220, max(120, int(s_len / max(2, len(spans)) * 0.28)))

    for _, seam_end in spans[:-1]:
        est = int(t_len * (seam_end / max(1, s_len)))
        win = " ".join(trans[max(0, est - half_win) : min(t_len, est + half_win)].split())
        wn = len(win)
        if wn < min_span * 2:
            continue
        best_len, best_gap, best_snip = 0, 999, ""
        find = win.find
        checked_end: dict[int, int] = {}
        for j in range(0, wn - min_span - seed_len + 1, step):
            key = win[j : j + seed_len]
            search_end = min(wn, j + max_dist + seed_len)
            k = find(key, j + min_span, search_end)
            while k != -1:
                dist = k - j
                if dist <= max_dist and j >= checked_end.get(dist, 0):
                    # Lossless Pigeonhole C-slice pre-filter: to achieve gap = dist - (b + f) <= max_gap,
                    # we need b + (f - seed_len) >= need, so at least one of b or (f - seed_len) must be >= ceil(need / 2).
                    need = dist - max_gap - seed_len
                    possible = True
                    if need > 0:
                        half_need = (need + 1) // 2
                        can_b = j >= half_need and win[j - half_need : j] == win[k - half_need : k]
                        can_f = (
                            not can_b
                            and (k + seed_len + half_need) <= wn
                            and win[j + seed_len : j + seed_len + half_need]
                            == win[k + seed_len : k + seed_len + half_need]
                        )
                        possible = can_b or can_f
                    if possible:
                        b = 0
                        max_b = min(j, dist - seed_len, max_span - seed_len)
                        while b < max_b and win[j - 1 - b] == win[k - 1 - b]:
                            b += 1
                        f = seed_len
                        max_f = min(wn - k, dist - b, max_span - b)
                        while f < max_f and win[j + f] == win[k + f]:
                            f += 1
                        if j + f > checked_end.get(dist, 0):
                            checked_end[dist] = j + f
                        m_len = b + f
                        gap = dist - m_len
                        if m_len >= min_span and 0 <= gap <= max_gap and m_len > best_len:
                            best_len, best_gap = m_len, gap
                            best_snip = win[j - b : j - b + min(30, m_len)]
                k = find(key, k + 1, search_end)
        if best_len >= min_span:
            is_hard_hit = best_len >= hard_span and best_gap <= 10
            req_src_seed = 6 if is_hard_hit else 4
            if _source_has_local_repeat(src, seam_end, window=src_half_win, seed_len=req_src_seed, max_gap=80):
                continue
            return f"len={best_len},gap={best_gap}({best_snip!r})", is_hard_hit
    return None, False


# ==============================================================================
# 4. 31-Block Foreign-Script Contamination & 28-Language Script Identity Tables
# ==============================================================================

_UNRELATED_INDIC_BLOCKS: dict[str, str] = {
    "devanagari": r"\u0900-\u097f",
    "bengali": r"\u0980-\u09ff",
    "gurmukhi": r"\u0a00-\u0a7f",
    "gujarati": r"\u0a80-\u0aff",
    "oriya": r"\u0b00-\u0b7f",
    "tamil": r"\u0b80-\u0bff",
    "telugu": r"\u0c00-\u0c7f",
    "kannada": r"\u0c80-\u0cff",
    "malayalam": r"\u0d00-\u0d7f",
    "sinhala": r"\u0d80-\u0dff",
    "thai": r"\u0e00-\u0e7f",
    "lao": r"\u0e80-\u0eff",
    "tibetan": r"\u0f00-\u0fff",
    "myanmar": r"\u1000-\u109f",
    "khmer": r"\u1780-\u17ff",
    "kana": r"\u3040-\u30ff",
    "hangul": r"\uac00-\ud7af",
    "cyrillic": r"\u0400-\u04ff",
    "arabic": r"\u0600-\u06ff",
    # 12 hardened contamination blocks (zero legitimate owners among all 28 static-DB languages)
    "vertical_mongolian": r"\u1800-\u18af",
    "greek": r"\u0370-\u03ff",
    "hebrew": r"\u0590-\u05ff",
    "armenian": r"\u0530-\u058f",
    "georgian": r"\u10a0-\u10ff\u2d00-\u2d2f\u1c90-\u1cbf",
    "ethiopic": r"\u1200-\u137f",
    "bopomofo": r"\u3100-\u312f\u31a0-\u31bf",
    "halfwidth_katakana": r"\uff65-\uff9f",
    "hangul_compat_jamo": r"\u3130-\u318f",
    "myanmar_ext": r"\uaa60-\uaa7f\ua9e0-\ua9ff",
    "arabic_ext": r"\u0750-\u077f\u08a0-\u08ff",
    "cyrillic_ext": r"\u0500-\u052f",
}
_OWN_INDIC_BLOCK: dict[str, str] = {
    "hi": "devanagari",
    "ne": "devanagari",
    "ta": "tamil",
    "si": "sinhala",
    "th": "thai",
    "lo": "lao",
    "bo": "tibetan",
    "my": "myanmar",
    "km": "khmer",
    "ja": "kana",
    "ko": "hangul",
    "ru": "cyrillic",
    "uk": "cyrillic",
    "mn": "cyrillic",
    "ar": "arabic",
}
FOREIGN_SCRIPT_CONTAM_BY_LANG: dict[str, re.Pattern[str]] = {
    _lg: re.compile(
        "[" + "".join(rng for blk, rng in _UNRELATED_INDIC_BLOCKS.items() if blk != _OWN_INDIC_BLOCK.get(_lg)) + "]"
    )
    for _lg in STATIC_DB_LANG_CODES
}
# Dedicated non-Latin / non-Greek script check for `dharaniPhonetics[k].ipa`
# (IPA legitimately contains Greek symbols like `θ`, `χ`, `β`, so `greek` MUST be excluded!)
_IPA_FOREIGN_SCRIPT_RE: re.Pattern[str] = re.compile(
    "[" + "".join(rng for blk, rng in _UNRELATED_INDIC_BLOCKS.items() if blk != "greek") + "]"
)

# Positive per-language Unicode script allowlist (defense-in-depth alongside the 31-block regex:
# catches Samaritan U+0802, Syriac, Thaana, Cherokee, UCAS, Tai Tham, Balinese, Yi, etc. with 0 blind spots).
_ALLOWED_UNICODE_SCRIPT_PREFIXES: dict[str, frozenset[str]] = {
    "zh-modern": frozenset({"CJK", "IDEOGRAPHIC", "FULLWIDTH", "HALFWIDTH", "KANGXI", "LATIN"}),
    "ja": frozenset({"CJK", "HIRAGANA", "KATAKANA", "KATAKANA-HIRAGANA", "IDEOGRAPHIC", "FULLWIDTH", "HALFWIDTH", "LATIN"}),
    "ko": frozenset({"HANGUL", "CJK", "IDEOGRAPHIC", "FULLWIDTH", "LATIN"}),
    "en": frozenset({"LATIN"}),
    "fr": frozenset({"LATIN"}),
    "de": frozenset({"LATIN"}),
    "es": frozenset({"LATIN"}),
    "pt": frozenset({"LATIN"}),
    "it": frozenset({"LATIN"}),
    "vi": frozenset({"LATIN"}),
    "id": frozenset({"LATIN"}),
    "ms": frozenset({"LATIN"}),
    "nl": frozenset({"LATIN"}),
    "pl": frozenset({"LATIN"}),
    "tr": frozenset({"LATIN"}),
    "ru": frozenset({"CYRILLIC", "LATIN"}),
    "uk": frozenset({"CYRILLIC", "LATIN"}),
    "mn": frozenset({"CYRILLIC", "LATIN"}),
    "ar": frozenset({"ARABIC", "LATIN"}),
    "th": frozenset({"THAI", "LATIN"}),
    "lo": frozenset({"LAO", "LATIN"}),
    "bo": frozenset({"TIBETAN", "LATIN"}),
    "my": frozenset({"MYANMAR", "LATIN"}),
    "si": frozenset({"SINHALA", "LATIN"}),
    "km": frozenset({"KHMER", "LATIN"}),
    "hi": frozenset({"DEVANAGARI", "LATIN"}),
    "ne": frozenset({"DEVANAGARI", "LATIN"}),
    "ta": frozenset({"TAMIL", "LATIN"}),
}


def find_foreign_script_codepoint(text: str, lang: str) -> str | None:
    """
    Return the first forbidden foreign-script codepoint (e.g. `'U+0802'`) using BOTH the
    compiled 31-block regex and a positive per-language Unicode script allowlist.
    Latin letters in pure non-Latin scripts are handled separately by `STRAY_LATIN_IN_NONLATIN`.
    """
    foreign_re = FOREIGN_SCRIPT_CONTAM_BY_LANG.get(lang)
    if foreign_re is not None:
        m = foreign_re.search(text)
        if m:
            return f"U+{ord(m.group(0)):04X}"
    allowed = _ALLOWED_UNICODE_SCRIPT_PREFIXES.get(lang)
    if allowed is None:
        return None
    for ch in text:
        if ord(ch) < 0x0370:
            continue
        cat = unicodedata.category(ch)
        if not cat.startswith(("L", "M")):
            continue
        name = unicodedata.name(ch, "")
        if not name:
            continue
        if cat == "Mn" and name.startswith("COMBINING "):
            continue
        first_tok = name.split()[0]
        if first_tok not in allowed:
            return f"U+{ord(ch):04X}"
    return None

# Letter-counting regex across all target & foreign scripts (excludes digits & punctuation)
ANY_LETTER_RE = re.compile(
    r"[A-Za-z\u00c0-\u024f\u1e00-\u1eff"
    r"\u0370-\u03ff"
    r"\u0400-\u052f\u0530-\u058f\u0590-\u05ff"
    r"\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff"
    r"\u0900-\u097f"
    r"\u0b80-\u0bff"
    r"\u0d80-\u0dff"
    r"\u0e00-\u0e7f"
    r"\u0e80-\u0eff"
    r"\u0f00-\u0fff"
    r"\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\uaa60-\uaa7f\ua9e0-\ua9ff"
    r"\u1780-\u17ff\u1800-\u18af\u19e0-\u19ff"
    r"\u3040-\u309f\u30a0-\u30ff\u3100-\u312f\u31a0-\u31bf\uff65-\uff9f"
    r"\uac00-\ud7af\u1100-\u11ff\u3130-\u318f"
    r"\u2f00-\u2fdf\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ebef\U00030000-\U000323af]"
)

KANA_RE = re.compile(r"[\u3040-\u309f\u30a0-\u30ff]")
# Strictly Hangul Syllables + Combining Jamo (excludes Compatibility Jamo \u3130-\u318f)
HANGUL_RE = re.compile(r"[\uac00-\ud7af\u1100-\u11ff]")
CYRILLIC_RE = re.compile(r"[\u0400-\u04ff]")
UK_SPECIFIC_RE = re.compile(r"[іїєґІЇЄҐ]")
RU_NON_UK_LETTERS_RE = re.compile(r"[ыэъёЫЭЪЁ]")
RU_ONLY_WORDS_RE = re.compile(
    r"(?<!\w)(?:если|которые|который|которая|которое|которых|которого|которой|"
    r"также|этого|этой|эту|этот|эта|эти|этих|все|всё|всех|всем|всеми|"
    r"существо|существа|существ|существам|будет|будут|был|была|были|быть|"
    r"сказал|через|после|перед|что|чтобы|потому|только|когда|тогда|поэтому|между|"
    r"как|или|его|для|при|под|без|они|она|своей|своих|своим|своего|"
    r"даже|лишь|очень|всегда|никогда|однако|хотя|ибо|ведь|может|могут|должен|должны)(?!\w)",
    re.I,
)
MN_CYRL_SPECIAL_RE = re.compile(r"[өүӨҮ]")
MN_WORD_RE = re.compile(
    r"(?<!\w)(?:нь|ба|бол|бүх|энэ|тэр|бурхан|бодьсадва|тарни|буян|хэмээн|тул|мөн|гэгээрэл|амьтан|бөгөөд|хэрэв|тиймээс|түүний)(?!\w)",
    re.I,
)
VI_DIACRITIC_RE = re.compile(
    r"[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]"
)
# Characters exclusive to Vietnamese (omits áéíóúàèìòùâêôãõ shared with Romance languages)
_VI_DISTINCT_CHARS_RE = re.compile(
    r"[ăđơưĂĐƠƯảạằắẳẵặầấẩẫậẻẽẹềếểễệỉĩịỏọồốổỗộờớởỡợủũụừứửữựỳýỷỹỵ]"
)
VI_STOPWORDS_RE = re.compile(
    r"\b(?:của|và|các|những|trong|cho|với|không|được|người|này|khi|nếu|thì|tất|cả|chúng|sinh|như|vậy|từ|đến|trên|dưới|bởi|vì)\b",
    re.I,
)
DEVANAGARI_RE = re.compile(r"[\u0900-\u097f]")

# Devanagari word-constituent characters (letters, combining matras/virama/anusvara, digits),
# explicitly EXCLUDING Devanagari punctuation U+0964 (।), U+0965 (॥), U+0970 (॰) so
# sentence-final copulas (`छ।`, `है।`, `हैं।`, `गर्दछ।`) and Abrahamic terms (`परमेश्वर।`) match!
_DEV_W = r"[\u0900-\u0963\u0966-\u096f\u0971-\u097f]"

# Live Bug 1 fix: Strictly Devanagari-word-bounded, disjoint Nepali vs Hindi stopwords.
# `'धर्म और द्वारा'` NEVER matches NE_STOPWORDS_RE!
NE_STOPWORDS_RE = re.compile(
    rf"(?<!{_DEV_W})(?:"
    r"छ|छन्|छैन|छैनन्|पनि|र|गर्ने|गर्न|गरे|गरेर|गर्दछ|गर्दछन्|गरेमा|गरिन्छ|गर्नुभयो|"
    r"हुने|हुन्छ|हुन्छन्|हुन|हुनुहुन्छ|भए|भएर|भएमा|भने|भनेर|भनी|भनिन्छ|भन्नुभयो|"
    r"थियो|थिए|यो|त्यो|यी|ती|तिनीहरू|उनी|सबै|कुनै|अनि|जसले|जसको|त्यसैले|किनभने|"
    r"सक्छ|सक्छन्|पाउँछ|पाउँछन्|रहेको|रहेका|रहेकी|मात्रै|यसरी|त्यसरी|देखि"
    rf")(?!{_DEV_W})"
)
HI_STOPWORDS_RE = re.compile(
    rf"(?<!{_DEV_W})(?:"
    r"है|हैं|था|थे|थी|थीं|में|और|से|ने|के|का|की|को|पर|यह|वह|ये|वे|इस|उस|इन|उन|"
    r"तो|भी|नहीं|द्वारा|होता|होती|होते|होगा|होगी|होंगे|करता|करती|करते|करने|करके|"
    r"किया|गया|गई|गए|हुआ|हुई|हुए|सभी|कोई|क्योंकि|इसलिए|जिसके|जिससे|"
    r"सकता|सकती|सकते|रहा|रही|रहे|लिए|साथ|कहा|जाता|जाती|जाते"
    rf")(?!{_DEV_W})"
)
# Unmistakably inflected Sanskrit verbs/pronouns/case-forms absent from natural Hindi/Nepali prose
SKT_IN_DEV_RE = re.compile(
    rf"(?<!{_DEV_W})(?:"
    r"अस्ति|सन्ति|आसन्|आसीत्|भवति|भवन्ति|भविष्यति|धारयति|पठति|शृणोति|श्रृणोति|"
    r"उवाच|अवोचत्|गच्छति|तिष्ठति|करोति|कुर्वन्ति|प्राप्नोति|ददाति|जानाति|वदति|"
    r"सिध्यति|सिद्धयति|पालयति|आचरति|नाशयति|लभते|प्रवदति|भाषते|नमस्करोति|"
    r"प्रवक्ति|उपाविशत्|अवदन्|कुरुवन्तु|प्राप्तवन्तः|वक्ष्यते|विद्यते|नास्ति|"
    r"तर्हि|चेत्|इमम्|इमं|अयम्|अयं|तस्य|तस्याः|तेषाम्|तेषां|सः|ते\s+सर्वे|"
    r"विद्यमानाः|महासंघेन|भिक्षुणाम्|भिक्षुणां|एकस्मिन्\s+समये|तस्मिन्\s+समये|"
    r"अपि\s+च|यतः|अत\s+एव|एवम्\s+मया\s+श्रुतम्|किमपि|सनिधेः|उत्थाय"
    rf")(?!{_DEV_W})"
)
# Strictly Hindi-only markers (omits `का/की/को/के/पर/कहा/द्वारा` which can appear standalone in formal Nepali)
HI_ONLY_STOPWORDS_RE = re.compile(
    rf"(?<!{_DEV_W})(?:"
    r"है|हैं|था|थे|थी|थीं|में|और|से|ने|यह|वह|ये|वे|इस|उस|इन|उन|"
    r"तो|भी|नहीं|होता|होती|होते|होगा|होगी|होंगे|करता|करती|करते|करने|करके|"
    r"किया|गया|गई|गए|हुआ|हुई|हुए|सभी|कोई|क्योंकि|इसलिए|जिसके|जिससे|"
    r"सकता|सकती|सकते|रहा|रही|रहे|लिए|साथ|जाता|जाती|जाते"
    rf")(?!{_DEV_W})"
)

TARGET_SCRIPT_PATTERNS: dict[str, tuple[re.Pattern[str], float]] = {
    "zh-modern": (CJK_CHAR_RE, 0.70),
    "ja": (re.compile(r"[\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff]"), 0.65),
    "ko": (HANGUL_RE, 0.60),
    "vi": (LATIN_LETTER_RE, 0.75),
    "th": (re.compile(r"[\u0e00-\u0e7f]"), 0.60),
    "bo": (re.compile(r"[\u0f00-\u0fff]"), 0.60),
    "my": (re.compile(r"[\u1000-\u109f]"), 0.60),
    "si": (re.compile(r"[\u0d80-\u0dff]"), 0.60),
    "km": (re.compile(r"[\u1780-\u17ff\u19e0-\u19ff]"), 0.60),
    "lo": (re.compile(r"[\u0e80-\u0eff]"), 0.60),
    "hi": (DEVANAGARI_RE, 0.60),
    "ne": (DEVANAGARI_RE, 0.60),
    "ta": (re.compile(r"[\u0b80-\u0bff]"), 0.60),
    "mn": (CYRILLIC_RE, 0.65),
    "ru": (CYRILLIC_RE, 0.65),
    "uk": (CYRILLIC_RE, 0.65),
    "ar": (re.compile(r"[\u0600-\u06ff]"), 0.60),
    "en": (LATIN_LETTER_RE, 0.75),
    "fr": (LATIN_LETTER_RE, 0.75),
    "de": (LATIN_LETTER_RE, 0.75),
    "es": (LATIN_LETTER_RE, 0.75),
    "pt": (LATIN_LETTER_RE, 0.75),
    "it": (LATIN_LETTER_RE, 0.75),
    "id": (LATIN_LETTER_RE, 0.75),
    "ms": (LATIN_LETTER_RE, 0.75),
    "nl": (LATIN_LETTER_RE, 0.75),
    "pl": (LATIN_LETTER_RE, 0.75),
    "tr": (LATIN_LETTER_RE, 0.75),
}

# Language-specific stopword/diacritic fingerprints for Latin-script languages
LATIN_LANG_FINGERPRINTS: dict[str, tuple[re.Pattern[str], re.Pattern[str] | None]] = {
    "en": (
        re.compile(
            r"\b(?:the|and|of|that|with|from|this|shall|will|all|who|have|their|upon|beings|thus|heard|blessed)\b",
            re.I,
        ),
        None,
    ),
    "fr": (
        re.compile(
            r"\b(?:les|des|une|dans|pour|avec|qui|que|sur|par|est|sont|tous|toutes|être|êtres|ainsi|cette|ceux|lorsque)\b",
            re.I,
        ),
        re.compile(r"[éèêëàâùûçœîïô]"),
    ),
    "de": (
        re.compile(
            r"\b(?:der|die|das|und|den|dem|des|ein|eine|einer|nicht|mit|von|für|auf|ist|sind|alle|wesen|wenn|durch|wird|werden)\b",
            re.I,
        ),
        re.compile(r"[äöüßÄÖÜ]"),
    ),
    "es": (
        re.compile(
            r"\b(?:los|las|una|del|por|para|con|que|como|todos|todas|seres|cuando|este|esta|estos|también|quien|así|entonces)\b",
            re.I,
        ),
        re.compile(r"[ñáéíóúü¿¡]"),
    ),
    "pt": (
        re.compile(
            r"\b(?:os|as|uma|dos|das|por|para|com|que|como|todos|todas|seres|quando|este|esta|também|quem|assim|então|não)\b",
            re.I,
        ),
        re.compile(r"[ãõçáéíóúâêô]"),
    ),
    "it": (
        re.compile(
            r"\b(?:gli|delle|degli|della|dello|una|per|con|che|come|tutti|tutte|esseri|quando|questo|questa|anche|così|allora|sono)\b",
            re.I,
        ),
        re.compile(r"[àèéìòù]"),
    ),
    "id": (
        re.compile(
            r"\b(?:yang|dan|dengan|untuk|dari|pada|dalam|tidak|semua|para|makhluk|apabila|jika|demikian|telah|akan|oleh|tersebut|atau)\b",
            re.I,
        ),
        None,
    ),
    "ms": (
        re.compile(
            r"\b(?:yang|dan|dengan|untuk|daripada|pada|dalam|tidak|semua|sekalian|makhluk|apabila|jika|demikian|telah|akan|oleh|tersebut|atau|bahawa)\b",
            re.I,
        ),
        None,
    ),
    "nl": (
        re.compile(
            r"\b(?:het|een|van|en|met|voor|dat|die|zijn|worden|alle|wezens|wanneer|deze|door|niet|ook|aldus|indien|hebben)\b",
            re.I,
        ),
        re.compile(r"\b(?:ij|oe|eu|ui)\w*"),
    ),
    "pl": (
        re.compile(
            r"\b(?:jest|oraz|przez|dla|który|która|które|wszystkie|wszystkich|istoty|istot|jeśli|gdy|ten|tego|tak|wtedy|nie|się)\b",
            re.I,
        ),
        re.compile(r"[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]"),
    ),
    "tr": (
        re.compile(
            r"\b(?:ve|bir|bu|ile|için|olan|olarak|tüm|bütün|varlıklar|eğer|zaman|böylece|tarafından|gibi|daha|çok|değil)\b",
            re.I,
        ),
        re.compile(r"[çğıöşüÇĞİÖŞÜ]"),
    ),
}

# Mutually exclusive Spanish vs Portuguese differentiators (IAST `ñ`-safe for prajñā/Mañjuśrī & enclitic-safe!)
ES_EXCLUSIVE_WORDS_RE = re.compile(
    r"(?<![\w-])(?:el|los|las|del|una|unas|unos|con|en|y|su|sus|cuando|también|quien|quienes"
    r"|así|entonces|según|hacia|mientras|pero|sino|aunque|hasta|son|están|tiene|tienen"
    r"|puede|pueden|dijo|aquellos|aquellas|cualquier|ningún|ninguno|ninguna|siempre"
    r"|muy|más|después|mismo|misma|mismos|ellos|ellas|hay|haya|sean|estos|esos|esas"
    r"|bien|sin|ni|yo|él)(?!\w)",
    re.I,
)
ES_EXCLUSIVE_CHARS_RE = re.compile(r"[¿¡]|(?<![jJcC])[ñÑ](?![jJcCāīūĀĪŪ])")

PT_EXCLUSIVE_WORDS_RE = re.compile(
    r"\b(?:não|também|você|vocês|através|então|pela|pelas|uma|umas|uns"
    r"|aos|às|nas|num|numa|neste|nesta|nesse|nessa|naquele|naquela|com|em"
    r"|seu|seus|sua|suas|quando|quem|assim|enquanto|porém|embora|até|são|estão"
    r"|tem|têm|pode|podem|disse|aquele|aquela|aqueles|aquelas|qualquer|nenhum|nenhuma"
    r"|sempre|muito|muita|muitos|muitas|mais|depois|mesmo|mesma|mesmos|eles|elas"
    r"|há|haja|sejam|estes|esses|essas|bem|sem|nem|eu|ele|ela|isso|isto|aquilo|pois|já|só|ainda|além|após)\b",
    re.I,
)
PT_EXCLUSIVE_CHARS_RE = re.compile(r"[ãõçÃÕÇ]")

# Orthographically orthogonal KBBI (id) vs Kamus Dewan (ms) lexicons (zero shared words!)
ID_EXCLUSIVE_RE = re.compile(
    r"\b(?:karena|dikarenakan|bahwa|saja|cuma|yaitu|justru"
    r"|surga|surgawi|rahasia|kerahasiaan|merahasiakan"
    r"|pikir|pikiran|berpikir|memikirkan|terpikir"
    r"|paham|pemahaman|dipahami"
    r"|putra|putri|istri|samudra|niscaya"
    r"|arti|berarti|mengartikan"
    r"|beda|berbeda|perbedaan|membedakan"
    r"|bagian|sebagian|pembagian|dibagi|membagi"
    r"|coba|mencoba|percobaan"
    r"|siksa|siksaan|menyiksa|tersiksa"
    r"|napas|bernapas|pernapasan"
    r"|obat|mengobati|pengobatan|sehat|kesehatan"
    r"|khawatir|kekhawatiran|karunia|berkah|derajat"
    r"|musik|fisik|uang|mau|berbicara"
    r"|bisa(?=\s+(?:men|ber|ter|di|mem|meng|meny|mel|mer|jadi|ada|melihat|mendengar|mencapai|memperoleh)))\b",
    re.I,
)
MS_EXCLUSIVE_RE = re.compile(
    r"\b(?:kerana|bahawa|sahaja|iaitu|justeru"
    r"|syurga|syurgawi|rahsia|kerahsiaan|merahsiakan"
    r"|fikir|fikiran|berfikir|memikirkan|terfikir"
    r"|faham|kefahaman|difahami|memfahami"
    r"|putera|puteri|isteri|samudera|nescaya"
    r"|erti|bererti|diertikan"
    r"|beza|berbeza|perbezaan|membezakan"
    r"|bahagian|sebahagian|pembahagian|dibahagi|membahagi|dibahagikan"
    r"|cuba|mencuba|percubaan"
    r"|seksa|seksaan|menyeksa|terseksa"
    r"|nafas|bernafas|pernafasan"
    r"|ubat|mengubati|perubatan|sihat|kesihatan"
    r"|khuatir|kekhuatiran|kurnia|kurniaan|dikurniakan|mengurniakan|darjat"
    r"|muzik|fizik|fizikal|wang|mahu|kemahuan|baharu"
    r"|memperolehi|diperolehi|walau\s+bagaimanapun|bercakap|selepas|mantera)\b",
    re.I,
)

# Collision-free English-exclusive stopwords across all 11 non-English Latin languages
# (deliberately omits cross-lingual cognates like was/had/has/not/still/also/will/even/been/most)
EN_EXCLUSIVE_STOPWORDS_RE = re.compile(
    r"\b(?:the|and|with|from|that|this|which|who|whom|whose|shall|would|should|could"
    r"|have|were|being|beings|their|they|them|there|these|those|upon|into|through"
    r"|because|therefore|however|without|within|between|among|every|when|where|while"
    r"|then|thus|only|other|about|before|under|above|again|always|never|anyone"
    r"|someone|everyone|sentient|blessed|heard"
    r"|now|out|its|our|any|cannot|does|did|your|such|both|each|much|many|very|just|here|must"
    r"|what|how|why|against|though|although|furthermore|moreover|everything|nothing|something|anything"
    r"|themselves|himself|herself|itself)\b",
    re.I,
)

# Mutually clean peer stopword regexes across all 11 non-English Latin languages
# (used for per-paragraph and whole-sutra cross-Latin switch detection; excludes `es`/`pt` and `id`/`ms`
# cross-comparisons, and strictly omits cross-lingual homographs like it/pt `disse/quando/sempre/sua`,
# it/es `del/una/tiene/sino`, nl/de `den/der/werden/wie`, fr/pt `mais`, fr/de `des`, fr/it `qui`,
# nl/en `over`, pl/de `nie`, tr/id `zaman/kadar`, id/es `para`, id/nl `dan`)
_LATIN_SWITCH_PEER_RES: dict[str, re.Pattern[str]] = {
    "fr": re.compile(
        r"\b(?:les|une|dans|pour|avec|sont|tous|toutes|être|êtres|ainsi|cette|ceux|lorsque|nous|vous|leurs|aux|cet|ces|elle|ils|elles|afin|tout|très|dont|sous|selon|alors|depuis|pendant|aussi|encore|toujours|jamais|chaque|aucun|aucune|autres)\b",
        re.I,
    ),
    "de": re.compile(
        r"\b(?:das|und|dem|ein|eine|einer|einem|einen|nicht|mit|von|für|auf|ist|sind|wesen|wenn|durch|wird|aber|oder|dass|auch|nach|aus|bei|zum|zur|sich|ihre|ihren|dieses|dieser|diese|sämtliche|vollständig|jedoch|welcher|welche|welches|während|obwohl|können|sollen)\b",
        re.I,
    ),
    "es": re.compile(
        r"\b(?:los|las|unas|unos|cuando|también|quien|quienes|así|entonces|según|hacia|mientras|pero|aunque|hasta|están|tienen|puede|pueden|dijo|aquellos|aquellas|siempre|muy|más|después|mismo|misma|ellos|ellas|estos|estas|esos|esas|todos|todas|este|esta|porque|cualquier|ningún|ninguna|serán|había|sobre|donde|ahora|además)\b",
        re.I,
    ),
    "pt": re.compile(
        r"\b(?:não|também|você|através|então|pela|pelas|pelos|uma|umas|aos|às|num|numa|neste|nesta|seu|seus|suas|quem|assim|enquanto|porém|embora|até|são|estão|tem|têm|pode|podem|aquele|aquela|aqueles|aquelas|muito|muita|muitos|muitas|depois|mesmo|mesma|eles|elas|bem|sem|nem|todos|todas|este|esta|serão|além|ainda|após|porque|qualquer|nenhum|nenhuma|isso|isto|aquilo|pois)\b",
        re.I,
    ),
    "it": re.compile(
        r"\b(?:gli|delle|degli|della|dello|dal|dai|dagli|agli|dalla|dallo|dalle|nella|nello|nelle|nel|nei|negli|sul|sulla|sulle|sui|sugli|che|tutti|tutte|esseri|questo|questa|questi|queste|anche|così|allora|sono|ogni|tutto|tutta|saranno|loro|senza|perché|poiché|attraverso|coloro|colui|quindi|inoltre|oppure|mediante|ciascuno|ciascuna)\b",
        re.I,
    ),
    "nl": re.compile(
        r"\b(?:het|een|van|voor|dat|zijn|worden|wezens|wanneer|deze|niet|ook|aldus|indien|hebben|hun|zich|maar|naar|uit|bij|zoals|onder|werd|wordt|zullen|volledig|echter|terwijl|hoewel|daarom|omdat|waarin|waarbij|elke|zonder|binnen|tussen|tegen|volgens)\b",
        re.I,
    ),
    "pl": re.compile(
        r"\b(?:jest|oraz|przez|dla|który|która|które|których|którzy|wszystkie|wszystkich|wszelkie|istoty|istot|jeśli|gdy|tego|tej|wtedy|się|zostaną|będzie|będą|lub|albo|lecz|ponieważ|zawsze|całkowicie|poprzez|między|przed|bowiem|również|jednak|kiedy|zatem|ponadto)\b",
        re.I,
    ),
    "tr": re.compile(
        r"\b(?:ve|bir|bu|ile|için|olan|olarak|tüm|bütün|varlıklar|eğer|böylece|tarafından|gibi|daha|çok|değil|sonra|önce|üzerinde|içinde|ancak|fakat|veya|tamamen|açıkça|şekilde|dolayı|çünkü|bunun|onlar|kendi|büyük|böyle|şimdi|burada)\b",
        re.I,
    ),
    "id": re.compile(
        r"\b(?:yang|dengan|untuk|dari|pada|dalam|tidak|semua|makhluk|apabila|jika|demikian|telah|akan|oleh|tersebut|atau|karena|bahwa|ketika|segala|secara|sehingga|seorang|beliau|mereka|ini|itu|juga|adalah|dapat|harus|tetapi|namun)\b",
        re.I,
    ),
    "ms": re.compile(
        r"\b(?:yang|dengan|untuk|daripada|pada|dalam|tidak|semua|sekalian|makhluk|apabila|jika|demikian|telah|akan|oleh|tersebut|atau|kerana|bahawa|baginda|segala|lalu|seseorang|mereka|ini|itu|juga|adalah|dapat|harus|tetapi|namun)\b",
        re.I,
    ),
    "vi": re.compile(
        r"\b(?:của|và|các|những|trong|cho|với|không|được|người|này|khi|nếu|thì|tất|cả|chúng|sinh|như|vậy|từ|đến|trên|dưới|bởi|vì|mọi|đều|hoàn|toàn)\b",
        re.I,
    ),
}
_EN_SWITCH_PEER_RES: tuple[tuple[str, re.Pattern[str]], ...] = tuple(_LATIN_SWITCH_PEER_RES.items())


# ==============================================================================
# 5. `zh-modern` Vernacular Purity & Stdlib OpenCC+CBETA T2S Folding Table
# ==============================================================================

# Deterministically generated from `node_modules/opencc-js/dist/esm-lib/dict/TSCharacters.js`
# (2,966 BMP 1-to-1 T->S primary pairs) + 22 CBETA Buddhist graphic variants = 2,987 pairs.
# Pure Python 3 stdlib (base64 + zlib), zero external runtime dependencies.
_BASE64_ZLIB_T2S_PAIRS: str = (
    "eNodlwey6joMQLdO7733XgMkIQkQ0ljMi9ouvu6fYTzCkaVjyUX+17X+dQf/uu6/bvlf9/2v8/3Xv0Al+TeZ/Zu0/i0K/2bWv0X7"
    "33z/b9P+ty79O5r/DpN/18W/y+3f1f137vy7vrC/SLNhmjmmeVN+rbT2SRvvtD5NG0Fan6WNMK1/08YvrYdpI0mbp7S5SVvPtHVP"
    "p9t02kgXmXRxTpdRumqmx3J6yqXHrvza6fGZHpP0NE9P7/S0Tk+f1MqkVjG1E3Hy6fOTOvv0GafOMnWy4s5SZyLuIfWq8jVTf536"
    "u9Q/wfedfhP4OmmQS7/PNJimwSQNVmkwS+NyGt3SuAJ+Po0HoFTx608/KeHymCajNOymif7dp8kHnpn0l01/+/SXIzdMf4M0UnmT"
    "Jpv0d0yjbfq70zkLmUwaHSFTSn9XyFTS3w0y1TTsQ6ae+gZkuml4h8wIvj5kbml0gozzr1uBbDWN1pDt/uvEkPXS5AzZV5qcIBun"
    "kQG5xr/OB3JdXNqQG6XRGXKTNFpBbgqHMuR2YL4h90jjPeQsyN4h56bRBnJeGs0h94JMALlPGh0gl0AmgXwOsiHki2lYhHw1jY+Q"
    "12leID9MwxLkV38e8zp97b9AVvWfMi9D/puGHyhk0tCAgsahBoVcmtyhUEiDHxQqaXKFQjX9PaDQgtwBCh3InaEwSH8nKAzTREdN"
    "wI6hsErjDRR0sjrKSKMJFBzIXaDwSX+q4//rqh0F1jaE3BEKUfq7QLEM5TcUG1DsQrEHhR8Ux1AcQfEMpSIUr6l/gFINSg0odTlf"
    "gJIB3xyUK1DOQLkJpRDKCyjPofyEsgWVI1RuUDGgsoFKBLUbVAtQeUC1DJUpVOtQrEO1BZUvVMdQuUN1DpUZVJdQPULVhGoHqh5U"
    "M1B9QWUO1Y/0HajlodKDWgEXD6iVoXqGWhUqE6jVoBJDrQGVH9SaUO1Crf2vf4RaF6o5qM3+DapQz0LNgfoQaheoT6G2hfoc6nWo"
    "Lzm/gPoKai7Ud1D7Qf0K9RnUn1DbQd39X+cFtSfUfagtoR5CIwONBzRO0LDwWYbGExomNLUzgKau8DY0v5g9QDOEpgfNGJoutKbQ"
    "akJrA60htA7QKkHrAa0GtBxoVaHlQWsP7Ty0c9AuQDsL7eL/sm6uOXR60DtAx4WOB503dDvQzUFnCF0Devopgu4U+lvoTmBQgO4Y"
    "Bj78XjBsy9iEYR86FgxX0O/CcP2/vIPBFkatf6MVjGYwOMDISP0zjG7QycPonn4HMNLpDGHkQH8N4xJ05zAuw/AO4xoMljBuQWcM"
    "4xl0FzC+wmAH4zf0BzApQfsLkyaMYpj0YWjBZADdIUxGMDzDZAz2EiYLGMxhcoX+GCYmDDYwUSQfJja0ddQL+n2Y+NDtwSSGoQfT"
    "LGbfMNXOCUxn/0Y1mC6ht4TpBvo9mB6hr/IJ+kOYWjB2YarMU5h6MPrA1IfOBaZfiPswy0BvDrMydFRuQH8Bs84fz0wHqjyFoQmz"
    "I/RimJ2gO4LZBXpTmJnQ6cJMjzUfZi6MEph5qX+E2RsmB5hnYPiAeRbGN5jnYLaHeRFKWZhXoNuHeRWGNswbXG/DvAuTJ8wNmD9h"
    "UYb5CxZ1mMewaMLcg0UP5g9Y9GFRgsUI5gksJjDfwSqE5RLWW1g9YG1LuQzrD+qa3xRhOYNNDVZX2Ixg5cFG1bTnJJM3bCywVeeJ"
    "tSNs1HgA2xosx7Ctc2MA2zasHNj2YD2B7RjfOdjOoLSD7Q6WK9geYD2F7Qts/fqFTRd26uUGuxFsB7BbwHIDOxM2Q9jZsJzDzoXl"
    "GnZvWFmwC2E3hV0CqxPsy39f93VYPWHf+rO570OrDvsJrHqwn8LiC/sZrEqwX/yvuYJlG/ZrWBVgv4FVEfbKs4D99S8CewO2qmnB"
    "3oR9APs37CPY+7CPwfrBYQOHNRx2uDvBQe8IPa4TOHzh2IFjDo5nOB7heIVjFo4GHAI43uE4gqMJxzocIzh/4bSEUwnOTTiP4XyC"
    "ow+XOVyecM3CpQDXE5zKcH3ApQjGGS4OGBacbmDY/3QBGBEYBhgxnCpwq/OuCLcxnAy4veB0hVsAFw9u4f/tD64u3DN/Y+95MB5w"
    "r8ClBPc6XF9wb8ClDPcp3J5w38KtB/cD3D9wV1MDuNtw9eDuw/UNjzxcJvCo/5sf4KGjKvC4wWMKDx8eJ3j84GGAaYJ5Ayvzt2as"
    "GZhLsHZgaXsCcwXWGcwsWFcwt2DdoDQF6w6mBvMF5gas95++XQa7BHYl9ftg18EKwW6C9QW7BVYE9gdsD54leNbg2QTbh2cfnnl4"
    "LuBZhecOnlt4HuCZg+cFnid43uG5AmcLpQq4Frg2uB44E3Df4MzBjcHdgtcELw9eF/UY8cbgjMGbam0A3g7cI3h3cGJ4dcCZwUu/"
    "ZuGV/Fsf4a3CEt4F8B7wLoMzgvcAXjN46/AcvDfgHuCtFvbwPoNbgPcF3Dy8TfBU9uE1gXcAjo6N4PmDdwyOC586OD/49MA9wWcA"
    "nyJ8RuBc4WPDx4LPF5oB6CHgF8G/ga+FjQt+B/w3/BVCGdCz9JsHvw3f/r9tC75j8CP4TsAP4bsGfwHfPfhZ+OpYE7538J/w/WhF"
    "BN+vVlCgdVR5A8ENgj6E2b/7IsxBawdhAVpXCCvQOkHYgiCCcMjNG4QzaF0gXELLhHANwRRCvWVyEG4h6EK4g2AN4R6+Pwh1uAFa"
    "GgUdCPVKKkIYwnwFUQ+iLkQD6NQgckErk+gFWttEH4gCiEt/97jWb5EepA3QuituQWSB1nLxEOLp3w2oxUa8Bi1y4hPEN5lrvwPx"
    "BeJfGs8haUCnBUkXkgIkq1Thkw0kQ9Bi5tCE5AVJFhI1HmK2hNkeZjeYMTB75EyIuSLmTphbYc7E3Asz+vct4w/mYigXML/V2wHz"
    "T8xGmHcwG2NejYRYmFPliYUF5u9YuGDuhgUPMyUsfDAbYCGBX4LFAm7GWKxjJovFJhY2WJxg/oLFKeYfWJz9364x62Nxj3kLi4c/"
    "O0UDMwUs3jCTw6LJ0y4WXcyp5huCEhaDf0cDixFWZlhM8O5gKQe/M5ZqmL9hqYOZBZa6UH5gqYeFE5ZGWFRZfZlYOmDhgKUb5iws"
    "mZjJY8kB08DSG34lLJcx62K5CsEAyw3M/LDcxLLKK+5NsbzGTITlPZa7WD78O8RYvmD2i2UH81csv7Hcw/IHMxks+5i7YzmAXxvL"
    "GrQzljUUXaxkMFvHShkrJawMsKLyGStjrFyxcseKjZUJakgrFlYcrLSx8saKXkYrbDaxXsfaHOszrEfYuGJziY0nNhxsJNhYY/PC"
    "lSY2b1g1sKn9F2w60PxgK4/VG7YKWNtiq/Tv3MbWGBsLbE2xscfWHBs5bG31BMN2But7bM+wesf2HJs7bJvYOGLbwk4BO2p8jZ0R"
    "dsvYGWNzj50zVlV+YTvBzhtrO+x2seVhV41H2FXlHHYtbMyw62Jtg13VWWM3wNoEuyG2AuxVsLnCXhsbJ+x1sNfFXh8bG+wt/51V"
    "XmNjhz2F9LF3xPoFezeszbDnYFW/utj+YS/EhlrQCCyx98PmFvtZrB+xX8CWi/0y1q/Yr0E5xH4dG/q1/++8xv4A60Xsz7BpYn+D"
    "jQP2t1i7Y3//N6/+HeuqY2G3gn0b62fsP7GTxb6DrQ/2PayqzQ/2VA6wW8K+Gl9hP8Kej/3439nGfoJVGwcF7BZxUMLeCwdtrO9w"
    "oH5POBhhr4CDKXYyOJhjL8DBAjvaLrGr/arWw8EeG3McHLBbw4GBHbWjSYlx2MLhFId9HM5wOGbviMMJtLXnhcMGDn0c2jjK4XCO"
    "ozxaUxyVcHjF0RBHfRzdcaTyB0cPHEVp0MJxDsdjHO9xvMNJGZplnGrPG6dVnNZxusRJhLMKToc4054RziY49nG2o2ERZzec5XBe"
    "wOkA51pml3BexskU56rZx3lbKzqc65AzzjeoJ8n8gpMY53ec9nDup98TLvJpNMPFmXV3LExcWLh8pv4CVx7WO7h+4aaI6+B/OcT1"
    "Ebc/XJZwN8BNBncTXJ1xt8TlFndrXD1w5+A+i/sCRHnc13Bfx/0IVxfcj3G1x/0aN9qz/fdo4f6MmwruHdyMcP/GXYKHNm43eHD+"
    "Pdp4rOHygsc+rm54vOB2h8dH6s/w+MJVFk8TWl/xpBeQgycDlyqbrGvmpH+LePrh9oDnOq4KeG7iysBzH5cbPB9w98PzGQ8qX/CQ"
    "xbOJBxPPLm4veH6jllXnCA9LvGRxe8WLvu47eCniaoWXLu6yeOnjMcLLFDdlvKxwtcPL7t/jgJc9bj54OeNJx97+PTy8qE0DLz4u"
    "VP7ipouXALcnvPzwcMNrBbdbvNZxe8TrGhcBXnd4eOD1hhcDjSwaVzSquI7RGOB2j8YCt2c01nieobHDfQaNPV4sNEzcRagVWttG"
    "w0XdU4aP6w0aIZ7neMvjeoG3Pl6/eJvhqYK3OW6qeFviYY23FV4jvGlGWnhTjCfeznje4O2CmwbeDFwd8aao2t7xVMbbkycjvLm4"
    "qeHNx5PaCfHyxLveLG28F/967pq1PN7beDjgvYcbvRRGeCrgfYX7HN5j6Z3w0dJ3Ez46eD/jY433Az62eN/hw9E6Bx+fvzWs1V3c"
    "w8cPzSyaEzTraK7Q7KF5QLOM5uXf00TzhuYMzQfkX2jq3z6aFppbNO1/zyuaDj4iNANcZtAMYe+iGf21VgatLFolND20JmiN0fqh"
    "9UI7R9UT2hW0tmg30C6jvUd7gPYN7R3ad7SvaLtoO2gn6M7x2fq/1Xpgi88ASi46PXS2qCVZyUE3C6UXuksMLPSu6BbQe+Pziy/9"
    "5fFdRjfBt75HZqiVWLmKWn3p/f6ZoWvg54h+Az8XKGfwcwW9/j4GOif8vNCv4eeN7xV+AnwV0Z/ie4/6ZC630d+hc0H/hO8t+nd8"
    "1dFP8NXFr5662q7wVcHvGd8N/Oor/oBBBZ0rBiMolzBYorPG4Ia+9pj4qmLg4nuHQYTfH4YFdM4YFin7wLCB7wOGLW4eMfyrhTC8"
    "o2NgaGG4wtBBf4zhB5qq4+Orh2GIrw6GCYYzDNXUFqMs+gOMahiUUY8d54DRDp9VjPb4XmN0R7+JkYPvC0Yv1Boj8tHvYPTDVwnj"
    "rOyaGHfRjTAeoJdFrcd0FvHsn1fHeI7xAuMDvk8YW/gaYGxjkMf4g+EY4x++N5hk8H3FpISvMiZlfC8x6aBTwERzccZkg34XkwO6"
    "MSYnDA1MNHdvTDQmTUye+MlgkvxzN/jL4quGvzy++vgr/HO3+Bv+xeo3QXeFvxkGWfzN/2qV3wJfQ/yt8dXCn7LN8Xf+5w7wd8Pw"
    "iD8b4yb+nhhe8BdgUMRfhG6AWrCFB9KiK5mTFoHhjrSc81uUKf9zfpSpohtSpo5OhTJtfLUpoy56lFHvPmU0m0fKrDEuU2aDcYky"
    "GhCPMmd0P5RRR13K2FrZUsbBuE6ZBJMFZfPo7ClbwHBD2S56PcoOMepTdoLhlbJLyrYpu/3nDim7x29CWU3xibK6MNaUvf7fxpRN"
    "KBekfkD5dvptUN6jfJ4KWxxvqFilXETFHuUWVJxSfk3FHTeGVDxSQdsr5U9UvFMuQ8Xnv3dMpSIVPSr1uHmm0phySyo9Kf+gkiO7"
    "FpXUUUzlLOUvVK5Q1qKy2h9RuUf5M5XV/o3KCypoz5o7Ryor6o/Kd937VH5Qfk5lZbtS+f3v/aZySKU2lSPK36mcUGFClSbls1Tp"
    "UK5KlTnlc1R5pIHKzt/sKvr7UCUBe0DVDAQ1qpZgN6XqhKpNqnpYe1E1puqLaiNunqg217OFajuq1ah2pmpA9QzV3lT/Uv1B9Zjq"
    "FWpMqW5T4021LzVCqjvUzFLNp2YeuiVqFqj+pGaR6iY1W/qip+aF6ndqGlS3qHmjRp6aJtWX1LSpvqLm81/QpKbDrQ81X9RoUfND"
    "NZV9KMbUDKj5oGZIDbUWkWahlaHGltoJtWzqPPVFQ52A2h3q/KjtULdOLZO6PWrNqLunToe6B+q+qXvl1pe6BrXm1HWo9aRelTpt"
    "6m2p06Lenlpd6p2o+6Hejdo29ax/eoz0bGpZ1HtRa0o9n7o+9WJqBdT7Ua9M/Rp1Iuq3qd2l/oB6LerPqN+jQYP6Fg2G1DdpsAJ7"
    "SYNdGpxpsP9rh8s0uNJwh9aQhjcahDTUFZ6j4et/+Q1xn0ZlGno0qkF7Q+Mpjas03kjRp3FCI48mORqPaFKnkUWTJo22NOnT2KDJ"
    "iiZjmmxpZNLkTKM1TVQo0cSh0YMmAU0mNAn/2mmORmOalmh8oWmZxjeaVmlSJC20ChWaTmi0oakON2i6pbFH0x2NezQ90GhE0yON"
    "yzRV+3eaXmm6oqkKe5qqix9N1WNCU5vGaudJE7Xs0FTbCDRKsyzNcjSb0Uxlm0ZPmvk0c2gW0OxJ8zwuLZovaD6m+YrmbZpvwY5p"
    "vqd5l+YHmk9ofobmjuYGN7e0WNFiTYsjLU60SNJoTMs2zG1aLmiZpeWKlh1aTWjRpNUizY5otaJVj1ZvWpVoFdGyS+uynnu07tPi"
    "TusZra60tmh9o20eF0/aLmibpe2BtiPaXmgzpq1FmxnthrCOaHel7ZB2D9pkaOfTZkG7gLYm7SLaZGkXp7kX7bu0ndJ+RpsR7Te0"
    "1Z497Ra0P9NuTnv19aZ9TNsx7ZM0X6RDgbYzOrRom6HDlHZNOpxo/aODQZuADjfaJHRQVG2ftAnpOKTzhI4/OhXo1KSjT6cWHS06"
    "DenYotOWjnnSyjPZ0smgU5FOJh0iOtl03NHpSccPnX50ztO5Qs+ILkW6tOhSoXOJLu1Uj8HLAvdPuqzplKGLSecmXZ50tumaYftD"
    "13JaXNO1QZc9XZt0tujakt2Irhs6J3Td0rVL1x2dY7pe6eLS9fa3x68Puq7IuJKxJMNALyLDpOuHDIuMLhkvMlpkvMl4kBGQcaRb"
    "gYwF3YpkNOlWJuNENz1F33SrkZGnm0G3Ed3074oeJboP6NGke50eZ7oP6eGlZYfMcuobZNbpHpDZpseStBhbPMjKcC1HVoH1RLKq"
    "9OiSVSfzTJYaicja0ONH1oHu+vVKjzlZLj1mZGfIPJHdJKtPdpf7XbJXZBpkb8nMkL0nS3tuZN7I/tJjQbqAHwnZCfgTeqopk54N"
    "enzpOUirB3pOyezTU41b9FyQeaHnmp5Zem7oHtHz8Df2eaW7tupiRM87WU96mmRe6elAJ0vOi5wDuVVyYnKX5GbJXZFjkHsmxyTX"
    "hvmOXIcc/eTR0yP3Tc6C3C8Fa3ITCjbkZSgwyMtRsCevQMGJvCIFO/JKFGzJK1NwJK9CwYW8KgU38uoUfMlrUuCS16EgJq9PQULe"
    "gAKLvCEFNnkjCiLyxhQ8yZtQYJI3pcAnb0Z6BnpzCj7kLSh4kLekwCNvS0FA3j1taL+J1RZ5NoUl8p4U5shzKMyS55Keyd6LgpC8"
    "L4VN8gIKM6RLKKyT96OwQ68MhQ165Sis0CsP0YleBQoL9CqmjS+9ShTW6NWicEyvDoV9eg0pXNJrTlohvJYUDui1onBFry2FC3rt"
    "KJzR60ThlF4XCnv0UqoRvZRqTS+9YXWsUs3p9f7fjlLt6J2lsEvvPIVbeqvHDb0rFF7oXaVwT+8Gab30blN4pHcnbUT07mKzRO8+"
    "hW16LyjUnhVFTXpvKPzRWxl8eu8pDOl9o0B77hS+6f2g0KO3ReGX3kqV0PtJgUNvh2L1rlQfensUZej9gvhKb58CHaWEAb01bia9"
    "Qwpj0gImtOmdUHijt8bwRR+NmEOfMkVZ+tTIO9OnTqFFn+4fz6dHoUEfpb3TZ0Dhkz5jivL0mVBUoM+U9C77zP44P0uKqvTRubTo"
    "s6FoQJ8t6Sn92VM0oc+JogZ9LhSN6HMlrd8+d4qK9LEoUMtPirr0cSiq0MejUO2/KWrT50tRmT4ha1H0iSiqkV/hzon8KkVT8msU"
    "7civU9QjX/NbJb9L0Z784f+ayrkif07RjDRx0YJ8ZVuTv6ZoTv4eWj/yz38rwb9RtCT/QdGWfJOiK/ka2xf5ynMm300bPvkeBQfy"
    "X6RrzH/T60P+h6Ih+Up4JD/GTEi+RvVK3/xfLr5Fim70LVFk0LdHkUVfjV6Zvspm0ndG0YO+uvaG9N3+rZPvjqI6fa8UuvQ1KJzQ"
    "90ZaS38f3DjTV6ls+loU6VebIoe+LkUeff1Ui7GvZrlFX90XqhlTdCAtg6MnfX9pUzd7WXZ7CioU3UkLQq1GAl2TD9IyzNPgtyna"
    "UNCn6ELBALVKDEZ/Mw00v7r1FhTpFPR1/KI4n/YvFFdgOae4QXGO4tb/sk3xjOKXGNrzoXhHiQpHSooUjykpkVb4SYWSLCV1rqmw"
    "p+RAiSqsKbmQ3lbJNf1WKXlzKaRfL/1u6Hej1pV+d/rN6Pel34R+Mf2mnLlz5swZkzM7zo5gsefsSsYhZy3ODjhrc9bgrAN7FVzO"
    "+Jx9cfbK2Tdnc5z9cLbB2S9nm5yNoHPnbPx/m3C2zrki5/JcKHI+y4UKF6pcmHP+xoU9DMpcuKY/kwv698mFL+czXGxxLuHiiPMX"
    "Lm658ObiiQtdLt449+Oiy4UZF33ObbiU52LMpSEXJ1yace7ApVXaXnJpw3md8pWLIZdizpe4lHChyaUfF/pcVgCfy00udLjc5lKX"
    "yxMu1rg847zB+nYotLm84cKAyzsuL7h8hOaZy5fU97gcQNvmit6DLa5UoOhxpZr6CVdqOD5zZST9gCsTOZW4OuXKk6sHruy5euKK"
    "zdUbV0KuaqfKH666XAuh0uT6mestbjhQ/HKzxs0St2oQFLg14kaLWztuzrilOnVuW9BscduD4MVtX99T3ClzvcGdGree3Lmnfpk7"
    "HjeX3Hlxy+NuFdpv7up76sHdAzdN7p64XuauxU2Lux9uHrjXwc6Ce31uRdwbcMvl3pB7Ge6tuFXkXsT1Jvcz3DS4XwL/wf06zUfc"
    "N7nlcN/iepb73t/YfszNBQ8G8NdOoJ3jwYp7DR7suVfnwZG7Tx6cuNHlwYObNx5muXnhYYl7ZR62uLnioXLeedjnms/DIbe0nXBz"
    "zsMd96o8vGqlykODawsePrhz5uGH+3seZXho86jCzTWPatzXtsG1MY+6cF7waMCDD4/UzpRHa269eXTiZodHV+5ceOSm/SGPvL8U"
    "jF5pv8+jL9cHPAq4ueGxTnzJY2W78njJ1YDHx7+4jQ0emTx+pP0Rjz0eejx+c73C4y8PIh4HPAh4kuHOjCcFHjo8KXHtxBPNVJsn"
    "tT/9SZ3rX57MeNznyYoHKuu7WL8+oGjzJOD+hic/7ix5WuJBjqdDOBR4OubpjKfz/9sFT9s8XUP7w9NzGqhs8fTO84DnT56HvBjy"
    "osSzOy+HPMvwck0NlU88TXh54emTlz4vxrwq8Nzl1YpnOV7tuHPglZmOR7wKeRnx6serDK9Vx+Z1hZcVXrd4deH1nqcmr9VgldcW"
    "zx1eOzy98frN8zavQ55leZPlWZ43RV6WeVPi6Y83TV62eNPhucebLi8T3gx4tuTNmhdb3ux5rl/VeJs3OoUab948G/Im5LnJ25K+"
    "Snhb40GXt31cWLwdQqfBW92zW97OQVfUdgklh7erP3m34q3Juw8cvryv8a7I+7aUG7xf8PbI+yXvtWf7f08MlTcfynBo8kH/Vvgw"
    "4V2JDw7vD3xweb/jg8+HOR/CVPfdscz7Ix+r/7dt3ll8HPGuwEe1uefjhvclPupAj48G7xZ8vGNXexT4zkeHdw8+6qchnyq48flU"
    "53OWTy0+5/nU5nOBT30+F/k04nOJTxM+l/m05XOdT0c+N/l04nOLT1dafvlkpIHDpzufa3yy+Nzmk8PnDp8+fO7yKeBzlU8xnyt8"
    "+vG5wecMn3N89vi84vObzzrE5/OJL1k2N3zJsbnjS57NPV8qbG75UmPT4kuDzTNfWmxe+NJhU/V7bD750mfzwZchmwZfRmze+DLG"
    "6oQvEzZtvszZ/PJlyeabL2s2I77sUr1TLnvWx8LlyOaHL1c2Q74YbP748mAz4cuTTZ8vHltVvrzZyvMlYKvGlxBd9R6xleVrlq0c"
    "X0ts1fmqVC++dtiq8LXHVo+vA7bafB2yPkauI7Y6fB2zVebrhK0WX+dsFfm6YqvJ1w30VHPL1pWvO7Z2fFW2PV9PbA35emVrzPrO"
    "ss58vbO15uuDrS1fTbY2fLXZmvD1ydaSrw5bR766bJ34+mJrwVflnPL1x9aIjQJbAzaKbM3ZUOY+G7rSfDYa8Buz0WTzwEaXLZcN"
    "5X+zoeQrNpT2ycaMLZMNpX2wsWFrxobS3thQzjsbB7YsNo5s2Wwo84uNC1sOGwZbHhv3/1ub7SwbSpiw8Wa7zMaXrZiNiO0aGxpw"
    "tfljO8+3HNsFvhXYLvGtzHaFb1W2fnyrs/XhW5OtA9/abH35prQR33psF/mmeQ/4NmY7x7c52xm+Ldhu8m3J9opvK7aXfNuyfeSb"
    "RvjCtwPbA76d2J7z7cx2h283ttt8e7A95JsJPdXRNeDyzWV7yjdlbvDtw2bMN58tn28B2zO+Kf+IbwlbAd/1BV3ne5btHt91Fn2+"
    "F9io8V1j3uB7je0W31tsL/jeYfvM9wHrY/M+YnvLdyU/8H3K9onvsz/Ou65bh+/Kv+P7hu0937f/txe213xXWoPvd7bvfFfmG99d"
    "Nj2+f9m+8D1h+8qPLPTH/Kj+rdWH+nX40WbzyA/1aPJDM1vih3q0+KEeH/zQiD35sYapwQ+1/+LHA//GWmx1+WGzqaM8tj1+fLB2"
    "4IfGQTU1iVV+JH8MZoatkM0i21U2a9DWDahbQzddI13oFmvJfMOm5mvMpu5Z7RmyrWaV583mjF8rNpVBdTRfGvYfBgY/K+Dk+Nki"
    "TfGzk/o2Pwd/FYu+mhv69c1Pk50m1X12+tS4sTNNl1N2luwt2Vmxt2Jnzd6GnQ17a3a27O3Y2bG3ZefMnupf2Duzc2Xvyo7BnsHO"
    "jT2LnTt7e3Ys9tS+zZ7LjsOvDDsuezY7Hnsvdt7s3dn5pF/t8dn7sBOw92YnZO/LTsSex07MXsjOjz2f3Qx7AbtZ9hx2c/zKsZvn"
    "V5bdAns/dov8KrJb5leB3Qp7Cbs19iJ2u/yqsNvjV43dPujp5A75VWZ3yq8euxq3KrsLfnXYXfGrze6GXwN2t/zqs6szPbC7h+aI"
    "3QN7T3ZP/Kqze+bXkF2d74XdG7+a7Op8T+w++NVg105Xas3jl4568WvMbsCvGbshv6bs6rwe7Mb8mrOb8GvBnvLrNJV/wp7ya8Ar"
    "/NKA1/5y6tX5pelo8kuD3+aXInX4VWKvz688ewN+ddkb8avF3vh/zTm/9uwt/r6+7vwy+K3zffNb5/vi94XfdX47/H7yZ8u/L/sd"
    "/rzYtyWTsBbGfo2/Df4U+Dvkj8/f9Z/Od8OfEX/3/O3x98C+wd+APx8Ocvx5c1Dlt89Bjf0GB3XWp2jQ5E+eg1a63nHQZd/ioMef"
    "FQd99u8cDFkzHsz48+Vgy98uB0f+/jg4cbBgXbRaBQV2Gvc5zHBgcVjj+MRhneMzhw2OLxw2oTTnsMuxwWGP4yuHA45vHM45fnC4"
    "5lhHHTj+cHjj2OfQ4fjJoc+xx+GX4xeHAccBhyHHDocRx28OE44jjvKc5DkqcpLjqMxJlqMKJxmOqhzHHClJwlGPkwJHfWxoz4CT"
    "IkdDjkOO5pyUOFpw0uJoyUmVoxXrgy5ac9Lk6MhJjaMTJ2WOrpxUODI4Njm6c9LgyOKky5HLSZsjn5M+RyEnHY4iTnocJZyMOfpx"
    "pcRx5q8nzqHennGBkxHHSqsAJU4mHCvnneMmJ1OOWxz/OFbCGccaE5vjLScaqB3HGgSNj7o7QU0hH5xoa3Jy40RJFM+B0oJ/HsxX"
    "khlCUpDMlH9Tyez5pz1P6F4k4/BvLtka+r7o8/DXkWyLf2XRZ2aSSHbIv6Vkp5I9SnYhmZroOzTTk+yGfwvJbjGwJHuVTE6yamct"
    "2be+9EVfoL+sZH3JVCUbSHYsWY1ALLks/yqSK/BvIrky/66Sq3HylVxbMqHkOpI5SX4t+bbkX5IzpVCSfF8K1fS7lUJPcl8pDCR3"
    "l8JI8mcpnCWnXx+S70rBllwoBUfyvhQ8yQVSeEu+I4VAcksplqWYk2JF8if5e6U2pDSS4lJKi9TvSmn1v7zmXltKe3JHUrpBI5TS"
    "XYpPKT2leJJyRoo/KWd5W5RyXoqJlItSjKVcl3JNyh1oTaTck55+7UuvJOWB9MpSHkqvIeWx9FRnIr2qlKfS0yFL6VWkvJdeX8oH"
    "6XWkfMLqXspnUYbyVXo9Kb+kN5byR3pNKX+lN5RyIL2WlJP0GEglIz1LKlnp3aSSl95EKgXpPaRSlN5RKhXpzaRSld5GKk3pLaXS"
    "kt5VKh3pHaTSld5eKkrblYpyrqSinKZUVtI7S2UrvbVUlG0qlaP07lI5SW8uFWUzpGJKvyEVW/oVqbjSe0vFk35eKsrpScWX3lcq"
    "X+k3paK0tlRi6flSSaSfkcpPej+pKnki1SJ8LlItSS+UakX6NalWpV+Val36Zak2pV+Xalf6Oakq20eqGkNXqjPpl6Q6l35Rqkob"
    "SHUnvZdUD3+zqyqnI9W79CKpPqQXS9WVwU2qb+m3pepL35ZqIP2eVEPp36X6k74htYz031LLS9+VWlH6C6mp95nU1Ptean3pX6Q2"
    "kv5OahPpP6SmDDepKcNJ9PG7HUhtI/2u1PbS/0jtKP2n1E7SX0vtIv2X1K7SP0rNkP5QajfpW1K7S78jtaf0V1JTQpU/MshI7SuD"
    "itRCGai1SAZVqWelv5R6XgY9qRdl0JB6WXpbqTekf5B6W/pjqfdkUJf6VPqh1JcyqEl9LYO+1JVnIvWDDApSP8ogL/WTDAZSv8ig"
    "LHWlUh2lCqT++GOoa2ZHUrdkUJK6LYOc1JUwlvpbBk2p+zKwpB5JbyeNrAxW0ihAPJRGSQYjaZT/4tyoyOAqDaUaSKMjg6M0lE11"
    "hjJYS2Mig4M0pjJ4SkNjaEpjLoO5NJT2Lo2NDB7S2MpgIQ3Nqeoo7UkaSjuTxlUGG2ncZLCVhikDZVDOqTSc/xk0hrY03ry9SEOz"
    "HEkjkmFLmhkZLKWptBdpagwNaRb/9ktTV91AmsrsSVOZXWnWKBdJsy6DojSbMsxIcyCDjzQ141tpzqQ3kqbShtJUzliaGlVfmhpV"
    "R5rKNpHmXQZfaWrcEmm+ZGBKU+P2lmYgg7E0o7/93kz+dlYrJ8OstAoy+EmrLMOitGoy7EqrIUNbWgMZDqU1koHqTGRYldbsL26t"
    "uQwr0trKMC8tjc9FWnvWddU6ybAtrbP0N9LSnF6lZcggktZdhh1pPWRYlpb5f2vLsCctR4Z1abkybErrJcO+tN7yG0jLl2FDWr+/"
    "uLXzMlxJu4zjurR1bybSVraStDUyU2l3ZLiRdleGS2mPpf+Ttmb2Je2FDMfSXspwIu2VDOfSXkvfkbYyL6S9k+FI2gcZ5qStaVKb"
    "yjOT9kv6Z2l/ZHiQ9leGhrSD9BhLO/7bCx3dlVPp6JngSUf97qXTk/5XOn0ZnqSjsdpKZ/IX1c5UhjfpqPeddDYyvEjnmJ6K0tFV"
    "1JLOWQZt6VxkWJDO7W+mHfMv2h0rPeWlozGxpKMxeUhHebLSecvQlI6uJR2rJ8ZcOhqZp3QL0velq/m6S1djMpBuV6qedHv/t8rj"
    "SFdX+1m6GgHt0ZOhIN29DF3pHmV4lK5mRL/af6d09ynDl3TV+1u6GoGadDUCV+nq3t9LN/47G7uJ1Ezp/qCsh2f2b3a93F8Gh6r/"
    "k1FGxhcZ5WR8lVFexoaMSjK+yagi47uMqjJ+yKgOUUZGDRm/ZdSSsSujtoxtGXVl7Mio93/bl7Eno4GMXzKayNiX0VYmORntZZKV"
    "0QE6FRkdZaJ2LjIOZHSVcSyjm0zyMrrLpCSjh4wTGT1lUpSR83/7lklNRl+ZVGUUyqQlo0gmbRnFMmnKKJGJ2vzJRMHyMlGMEi5/"
    "Mi7jbCxj5X/KuCYTRarLZCjjhkwUuCmTsow7MlGdnkwUVcl11EAmIxkPZTKVsQqWjMdQdGW8+L9dyWQm441MVFnn1ZHxjpO1jA8y"
    "mcv4KONIphOZVmW6lOlQpivQw2Gqc3/J1JaJJ1NXphWZ+jItyVT5XZmp8llmSriWWUsmb5npwIvM5jItykyFtswMmV5lZsn0JLOn"
    "zDoyU1NlmfkyU/0Q2obM6zKLZT5iNTufgm60+VzmbZkvcJkTLdv8rcx3dAplvpdZInMnDboyD0l33KKLTiKLnSy2sjjLXOVYFln5"
    "G+jKsiCLhyxL0C7LskLZlyyr0C7JcibLviwXspzKcinLgSxPXIxkeZHlUVZt+FxltaTwKasTneuyimXVk3WWIlvWeVl1ZV0CPU7X"
    "VVlZsq7L+iTrhqzPsm7K+iLrvqyvsp7K2pD1QtZ3WS9l5ch6JeubrENZv2T9A60QNlnZvmSTk+1bNnnZfmRTlO1XNiXZBrIpy9aX"
    "TUW2oWxqso1k05BdTjYt2WVk05ZdXjYd2RVk05VtLJue7LKy6cv2J5ux7MqymciuJJuF7Bqy2cquKpuD7DqyOcmuLZsHHDzZmLLr"
    "ycaWXU02juzqsvFkN5TNR3YD2fiyq8jmK7u+bELZdWUT/8nbkuzGslWeiWybslvKVqlmslWqhWyVZCrbvuzmouXBX88ECz/ZTmW3"
    "le1cdhvZrugZynYnu7Vsj7LbyfYs20S2N9kdZHuX3VG2Fk60R9lOsn3KToPjym4lWyU8y+4ie3X6kL0GwZR9V3aW7NX1E/Ro3bmg"
    "pdruLXvF8GWvGIHsFS+U/Uh2keyHss/Ifiz7guwnsi/Jfir7iuxnsp/LfiX7jRz3st/J8Sj7vRwPsj/K8ST7qxzVtSFHQ/Y3Od5k"
    "/5DjXfaWHBXmKfuz7B05KpInR0/2kRwd2cdy1E+JHG3Z/+ToyiEvWsceCnL05VCUYySHCrlNOVTl+JFDDYqhHBpyfMmhJcevHNpy"
    "1J6u6O1w6MkpK4e+HH9yGMopJ4eRHBM5TNJ4KocZ5zw5zOVUkMNC9IQ/rORoyWEreiMcLnIqyeFObk0OT3LLcnDleJbDC/QgPbzl"
    "VJXDR07aH8ipJQflv8ohkVNbDj851eSYlZOC5eXUlGNRTj05VuTUkWNVTopXk5OC1eVUkWNDTgM5dv9ieFS1txw14Bc5LuSgY1dy"
    "qstxJyedwl2udzk95PqQkwklS05PuZpycuVqy8mTq/Z85erIOStXV84duYZy7so1lnNPrl85D+T6kvNQromcJ2Jk5DyVqy/nuVzf"
    "cl7KNZLzWq4fOW/FyMl5J0ZFzg8xynK2xcjL+SlGSc6+GC05/8RoyyUrRl0uOTGacimK0ZdLQ4yBXJpi9OTSEqMrl7YYHbmMxJjL"
    "ZSrGWC4HMaZyOadWQS43MVZyUS8TuZhiLOVis76eLm+5BnL5iDGTi3pcyyURYyvXDGtdfVW/C7mq35Fc82Js5FoQYyfXolw1LDUx"
    "VFASnaySaECUYS/XoRgFuY7FaMh1hvmaXHXuP7muxTjIVYdrGJXtLNejGEe5nsRQX4YYqqmcVTEs1lfnrS23otx6XFBhkMZ9uQ3l"
    "1pDbSG51uZmgxc9db6tE7k3Ob+U++zuj7ju59+V+xNFY7mcZf+V+Ab3971eZ1OVu/N9vykR7npLPyl0V3vJoyaMqj4k8yvKYyTOS"
    "x1yesTx28kzkcREnIw9LnKw8PHFy8vjI8yePQJyCmFlximLmxSmJWROnIWZdnKqYTXHaYrbEKYvZEacjZlecppg9cepi9sWpiTkT"
    "pyfmQpyJmEtxVmKuxBmKuU+dtZgncUZiGuIMxLyJMxfzIU5XTFOchZiuOH0x3+IYYirJUqyMOGexlGcjVlmcq1hVcQ5iKdVFLPV7"
    "F2sgTijWUBxLrJE4D7HGf36tuTgfsZTBE2srzlOsnTgvsQ7iOGKdxXHF0jj4YimPKZby2GLZ4rzF0pgEYn3EzYgVi3MT6ye6r+2s"
    "uBWxc+KMxc6LmxO7lCqbXREnFrsquuvtRupsxW6KWxS7LXqT2h1xC2L3xC2J3Rc3L/Zc3KzYC3F7Yq/F7Yq9Ebcu9l6co9hHcdti"
    "n1NnJ/ZF3JbYV3E7Yj9EzzHb/H/sU/6+OuI2xHbF7Yv9Enci9keck9hfcfZiawy/YofiKm0k7lzsRNyBPHPiVuVZFHcqz4q4Q3kq"
    "+UieSriW50DcpTxH4i7kORZ3Jc+JaO6eGslInmtxWvLciKNj9+Lu5XkQdyvPs7i6tDSeP3lqTnXJWeJu5Pn5m/vTF6ciT+XZinsU"
    "X6d8hvJN3Kv4OvH7/7IjvppyoaytJ74af4u/EzdJvb54JfGv4pXFv4hXFf8kXk98W7yh+C/x5uK74i3Fd8TT2sYUby3+U7y9+IZ4"
    "J/Et8S7iP8SzxPfFs8X/iqdeQvE+qRrxQvF/4v3Ej+WVTb2BvHLiB/LKix/JqyPfjLy68s3Lqyffkrz68s3KayHfiryW8i3KayPf"
    "gry28q3Ky5BvQ153+bblZcq3Iy9Lvi152TIfysuRb01eH/n25ZXItynvQuqN5K2zu8m7Kt+uvGvy7clbvdTlPZLvVN4T+Q7lPZPv"
    "WN7qRfWP8p3L+yrfhbyN1NP+u/hneVvcCuStXtby9uR7kPdXvht5B/LdyjuU70TekXz38v7JdyafzP9tVr47+eTku5JP4a8+/FRT"
    "byIfJVnKR0nO8lGSo3zG4ms7Ff8jH+W5yEdz+pbPSb6GfG7yHchH53uVjzLc5OPKtywf7//Wl+9dPspjy0d5HvKJxddE5P7pxP2y"
    "fDVBtdRT4w35PsVvy1cXhmZZp6YRUE31qAmdy9cVXyOvadKMaxhfoM/n7xd66kIta09Eu6d8Y5p3JBinmtngQLpzg6MEJwmuEvgS"
    "GLLcSXD7v7Vw7kjg/d++/u+JUs1vEP+1YV7CgoQNCasSrij3lfACxZmEjoSGhJ4stP8t4VbCj4RXCWMJEwl/EtUlyknUkKgqUVOi"
    "IZTuEnkSfSWuSdyRuI6jusQtfjUlbkvclbgn8U/igSQZiYeSZCUeS5ITLUKSosQLScoSryXJS7yRpCTxVpKCxHsoBxKfJKlIfAZ9"
    "acaGJOriLklVYkcS9fLm4kPijyQNSZqSqMEWtDqSdCBYSdJN36Yk6ncmifqdS6K+1vLLpouD/Pry6/0H1Ldxlw=="
)

# 16 valid Simplified Chinese characters that appear as OpenCC T->S keys for legacy/alternate senses
# (must be excluded from TRADITIONAL_ONLY_CHARS so e.g. `乾闼婆`, `哪吒`, `宫商角徵羽` have 0 FP).
_T2S_SIMP_VALID_EXCLUSIONS: frozenset[str] = frozenset("乾吒夥徵拚捱摺於榘菸薹袷醣麴麽昇")


# 18 CBETA Buddhist Traditional variants from `languageCatalog.ts` (`CBETA_BUDDHIST_T2S_OVERRIDES`)
# plus `緫` (`总`) that do not appear in stock OpenCC TSCharacters — synced 1:1 with TS & inline QA!
_CBETA_BUDDHIST_T2S_EXTRAS: dict[str, str] = {
    "婬": "淫",
    "勅": "敕",
    "勑": "敕",
    "瑠": "琉",
    "菓": "果",
    "竝": "并",
    "挍": "校",
    "陁": "陀",
    "懴": "忏",
    "襍": "杂",
    "癈": "废",
    "粧": "妆",
    "燄": "焰",
    "敍": "叙",
    "尠": "鲜",
    "嬾": "懒",
    "皷": "鼓",
    "詶": "酬",
    "緫": "总",
}


def _load_t2s_map() -> dict[str, str]:
    raw = zlib.decompress(base64.b64decode(_BASE64_ZLIB_T2S_PAIRS)).decode("utf-8")
    mp = {raw[i]: raw[i + 1] for i in range(0, len(raw) - 1, 2)}
    mp.update(_CBETA_BUDDHIST_T2S_EXTRAS)
    return mp


_T2S_MAP: dict[str, str] = _load_t2s_map()
_T2S_TRANS_TABLE: dict[int, int] = str.maketrans(_T2S_MAP)

# 2,990 strictly Traditional-only characters (ZERO Simplified-valid leakage; preserves all
# 157 original chars + all 33 survey_1 chars + all 35 languageCatalog.ts CBETA overrides + `後`).
TRADITIONAL_ONLY_CHARS: frozenset[str] = frozenset(
    k for k in _T2S_MAP if k not in _T2S_SIMP_VALID_EXCLUSIONS
)

# Vernacular Chinese function words (absent/rare in raw Classical Chinese)
ZH_MODERN_VERNACULAR_RE = re.compile(
    r"(?:的|了|这个|那个|如果|这些|那些|他们|人们|所有|因为|所以|能够|已经|并且|就是|"
    r"应该|可以|自己|时候|于是|这时|此时|非常|而且|或者|以及|这样|那样|没有|不是|"
    r"为了|通过|当中|之中|不仅|只要|就能|都会|一切的|大家|各种|完全|彻底)"
)

# Boundary-hardened semi-classical Chinese markers (0 FP on `应当知道`, `真如是`,
# `方便得到`, `立即得到`, `佛陀告诉阿难关于这个真言`, `不是故意`/`这是故事`)
ZH_SEMICLASSICAL_MARKER_RE = re.compile(
    r"(?:"
    r"(?<![倘假宛])若有(?!若无)"
    r"|(?<![倘假])若[复復]"
    r"|悉皆|咸皆|爾時|尔时|復次|复次|身壞命終|身坏命终|具造|斯世界|彼所"
    r"|云何|何以故|白佛言"
    r"|(?<![不这正就乃亦])是故(?![意事乡人土旧])"
    r"|(?<![真譬犹比假如一])如是"
    r"|(?<![应相正應])(?:当知|當知)(?![道晓识名曉識])"
    r"|(?<![立随当])即得(?!到)"
    r"|(?<![立随当])即入"
    r"|(?<![方随顺轻简])便得(?!到)"
    r"|(?<!找)[寻尋]即(?![将將])"
    r"|(?<!因)此(?:真言|陀羅尼|陀罗尼)"
    r"|(?<![劝宣通祷])告(?![诉知诫白示])[^，。、；：“”的了]{1,8}(?<![真密名语发恶妄微良妙实谛誓格箴])言(?=[：，。！？“「]|$)"
    r")"
)
ZH_STRAIGHT_SINGLE_QUOTE_RE = re.compile(r"'[\u4e00-\u9fff][^'\n]{0,120}'")
ZH_STRAIGHT_DOUBLE_QUOTE_RE = re.compile(r'"[\u4e00-\u9fff][^"\n]{0,200}"')

_ZH_ECHO_PUNCT_RE = re.compile(
    r"[\s\u3000，。、；：！？「」『』《》〈〉（）()\[\]【】“”‘’\"',.!?;:—…·]"
)
_ZH_HOMAGE_LITANY_TOKEN_RE = re.compile(
    r"(?:南无|敬礼|归命|菩萨|如来|摩诃萨|大士|尊者|天王|龙王|明王|天女|佛)"
)
_ZH_HOMAGE_HEAD_RE = re.compile(r"(?:南无|敬礼|归命)")
_ZH_HOMAGE_TITLE_RE = re.compile(r"(?:佛|如来|菩萨|摩诃萨|大士|尊者|天王|龙王|明王|天女)")
_ZH_CLASSICAL_NARRATIVE_CUE_RE = re.compile(
    r"(?:[之于乎哉矣焉]|(?<!尊)(?<!施无畏)(?<!成就)(?<!持明)者|若有|尔时|佛告|世尊告|复次|云何|悉皆|是故|何以故|白佛言)"
)


def fold_zh_t2s_for_echo(text: str) -> str:
    """Fold Traditional Chinese characters to Simplified and strip punctuation/spaces for echo detection."""
    return _ZH_ECHO_PUNCT_RE.sub("", (text or "").translate(_T2S_TRANS_TABLE))


def _zh_bigram_jaccard(a: str, b: str) -> float:
    if len(a) < 2 or len(b) < 2:
        return 1.0 if a == b else 0.0
    sa = {a[i : i + 2] for i in range(len(a) - 1)}
    sb = {b[i : i + 2] for i in range(len(b) - 1)}
    return len(sa & sb) / max(1, len(sa | sb))


def _is_pure_buddha_homage_litany(s_fold: str) -> bool:
    if _ZH_CLASSICAL_NARRATIVE_CUE_RE.search(s_fold):
        return False
    homage_chars = sum(len(m.group(0)) for m in _ZH_HOMAGE_LITANY_TOKEN_RE.finditer(s_fold))
    n = max(1, len(s_fold))
    if homage_chars >= 0.45 * n:
        return True
    return (
        homage_chars >= 0.25 * n
        and len(_ZH_HOMAGE_HEAD_RE.findall(s_fold)) >= 3
        and len(_ZH_HOMAGE_TITLE_RE.findall(s_fold)) >= 3
    )


# ==============================================================================
# 6. Calibrated Multi-Tier Length Ratio Bounds & 28-Script Abrupt Truncation
# ==============================================================================

# Tiered bounds: (soft_min, soft_max, hard_min, hard_max) across all 6 script families
_LENGTH_BOUNDS_TABLE: dict[str, dict[str, tuple[float, float, float, float]]] = {
    "zh-modern": {
        "short_20": (0.75, 4.5, 0.35, 7.5),   # 20 <= s_len < 40
        "med_40": (0.85, 4.2, 0.40, 6.5),     # 40 <= s_len < 80
        "long_80": (0.95, 3.8, 0.65, 5.5),    # s_len >= 80
        "agg_120": (0.95, 3.8, 0.75, 4.5),    # aggregate total_non_pt_src_chars >= 120
    },
    "cjk_non_zh": {  # ja, ko
        "short_20": (0.65, 4.8, 0.35, 8.0),
        "med_40": (0.75, 4.5, 0.45, 7.0),
        "long_80": (0.80, 4.2, 0.55, 6.0),
        "agg_120": (0.80, 4.2, 0.65, 5.0),
    },
    "latin": {  # en, fr, de, es, pt, it, nl, pl, tr, id, ms, vi
        "short_20": (1.50, 12.0, 0.85, 18.0),
        "med_40": (1.70, 11.5, 1.05, 16.0),
        "long_80": (1.85, 11.0, 1.35, 14.0),
        "agg_120": (1.85, 11.0, 1.50, 13.0),
    },
    "cyrillic": {  # ru, uk, mn
        "short_20": (1.40, 12.0, 0.80, 18.0),
        "med_40": (1.60, 11.5, 1.00, 16.0),
        "long_80": (1.75, 11.0, 1.25, 14.0),
        "agg_120": (1.75, 11.0, 1.40, 13.0),
    },
    "arabic": {  # ar
        "short_20": (1.20, 11.0, 0.70, 17.0),
        "med_40": (1.35, 10.5, 0.85, 15.0),
        "long_80": (1.50, 10.0, 1.10, 13.5),
        "agg_120": (1.50, 10.0, 1.25, 12.5),
    },
    "brahmic_tibetan": {  # th, bo, my, si, km, lo, hi, ne, ta
        "short_20": (1.10, 12.0, 0.65, 18.0),
        "med_40": (1.20, 11.5, 0.80, 16.0),
        "long_80": (1.35, 11.0, 1.00, 15.0),
        "agg_120": (1.35, 11.0, 1.15, 14.0),
    },
}


def _script_family_for_lang(lang: str) -> str:
    if lang == "zh-modern":
        return "zh-modern"
    if lang in ("ja", "ko"):
        return "cjk_non_zh"
    if lang in ("ru", "uk", "mn"):
        return "cyrillic"
    if lang == "ar":
        return "arabic"
    if lang in ("th", "bo", "my", "si", "km", "lo", "hi", "ne", "ta"):
        return "brahmic_tibetan"
    return "latin"


def _length_bounds_for_lang(lang: str) -> tuple[float, float, float, float]:
    """Return canonical `(soft_min, soft_max, hard_min, hard_max)` for long prose (`s_len >= 80`)."""
    return _LENGTH_BOUNDS_TABLE[_script_family_for_lang(lang)]["long_80"]


def _length_bounds_for_tier(lang: str, s_len: int) -> tuple[float, float, float, float]:
    fam = _script_family_for_lang(lang)
    tier = "long_80" if s_len >= 80 else ("med_40" if s_len >= 40 else "short_20")
    return _LENGTH_BOUNDS_TABLE[fam][tier]


def _length_bounds_for_aggregate(lang: str) -> tuple[float, float, float, float]:
    return _LENGTH_BOUNDS_TABLE[_script_family_for_lang(lang)]["agg_120"]


_SRC_SENTENCE_END_RE = re.compile(r"[。！？][」』”）\"'’”]*\s*$")
_OPEN_DELIM_TAIL_SET: frozenset[str] = frozenset("([（【「『《“‘«„‚")
# Deliberately excludes `:` / `：` (valid before gāthā/dhāraṇī) and Burmese `။` (full stop)
_DANGLING_CLAUSE_PUNCT_SET: frozenset[str] = frozenset(",;，、；،؛၊—–-")
_MANDATORY_TERMINAL_PUNCT_LANGS: frozenset[str] = frozenset(
    {
        "zh-modern",
        "ja",
        "ko",
        "en",
        "fr",
        "de",
        "es",
        "pt",
        "it",
        "nl",
        "pl",
        "tr",
        "id",
        "ms",
        "vi",
        "ru",
        "uk",
    }
)
_TERMINAL_END_SET: frozenset[str] = frozenset(".!?。！？…:：\"'”’»)」』）]}")

_DANGLING_TAIL_WORD_RE: dict[str, re.Pattern[str]] = {
    "en": re.compile(
        r"(?:^|\s)(?:the|a|an|and|or|but|of|to|in|for|with|from|by|at|into|upon|which|that|who|whom|whose|"
        r"because|although|if|when|while|as|is|are|was|were|be|been|have|has|had|shall|will|would|should|can|could|may|might)$",
        re.I,
    ),
    "fr": re.compile(
        r"(?:^|\s)(?:le|la|les|un|une|des|du|de|et|ou|mais|dans|pour|avec|par|sur|qui|que|dont|lorsque|si|comme|est|sont)$",
        re.I,
    ),
    "de": re.compile(
        r"(?:^|\s)(?:der|die|das|den|dem|des|ein|eine|einen|einem|einer|und|oder|aber|mit|von|für|auf|in|an|zu|durch|weil|wenn|dass|ist|sind|wird|werden)$",
        re.I,
    ),
    "es": re.compile(
        r"(?:^|\s)(?:el|la|los|las|un|una|del|de|y|o|pero|en|por|para|con|que|quien|cuando|como|es|son)$",
        re.I,
    ),
    "pt": re.compile(
        r"(?:^|\s)(?:o|a|os|as|um|uma|do|da|dos|das|de|e|ou|mas|em|por|para|com|que|quem|quando|como|é|são)$",
        re.I,
    ),
    "it": re.compile(
        r"(?:^|\s)(?:il|lo|la|i|gli|le|un|uno|una|del|della|di|e|o|ma|in|per|con|che|chi|quando|come|è|sono)$",
        re.I,
    ),
    "nl": re.compile(
        r"(?:^|\s)(?:de|het|een|en|of|maar|van|in|op|voor|met|door|dat|die|omdat|wanneer|als|is|zijn|wordt|worden)$",
        re.I,
    ),
    "pl": re.compile(
        r"(?:^|\s)(?:i|oraz|lub|ale|lecz|w|we|na|z|ze|do|od|dla|przez|przy|o|że|który|która|które|jeśli|gdy|jak)$",
        re.I,
    ),
    "id": re.compile(
        r"(?:^|\s)(?:yang|dan|atau|tetapi|namun|dari|untuk|dengan|pada|dalam|oleh|jika|apabila|karena|bahwa)$",
        re.I,
    ),
    "ms": re.compile(
        r"(?:^|\s)(?:yang|dan|atau|tetapi|namun|daripada|untuk|dengan|pada|dalam|oleh|jika|apabila|kerana|bahawa)$",
        re.I,
    ),
    "vi": re.compile(
        r"(?:^|\s)(?:và|hoặc|nhưng|của|cho|với|từ|trong|tại|nếu|khi|vì|rằng|mà|là|được|các|những)$",
        re.I,
    ),
    "ru": re.compile(
        r"(?:^|\s)(?:и|или|но|а|в|во|на|с|со|к|по|из|от|до|для|при|о|об|что|чтобы|который|которая|которое|которые|если|когда|как)$",
        re.I,
    ),
    "uk": re.compile(
        r"(?:^|\s)(?:і|й|та|або|але|в|у|на|з|із|зі|до|від|для|при|про|що|щоб|який|яка|яке|які|якщо|коли|як)$",
        re.I,
    ),
}


def _is_matched_closing_quote(t_strip: str) -> bool:
    """Return True if `t_strip` ends with a matched German/Polish low-9 (`„...“` / `‚...‘`) or chevron (`»...«`) closing quote."""
    if not t_strip:
        return False
    last_ch = t_strip[-1]
    if last_ch == "\u201c":  # “ closing „...“
        return (
            "\u201e" in t_strip
            and t_strip.count("\u201e") == t_strip.count("\u201c")
            and t_strip.rfind("\u201e") < len(t_strip) - 1
        )
    if last_ch == "\u2018":  # ‘ closing ‚...‘
        return (
            "\u201a" in t_strip
            and t_strip.count("\u201a") == t_strip.count("\u2018")
            and t_strip.rfind("\u201a") < len(t_strip) - 1
        )
    if last_ch == "\u00ab":  # « closing »...«
        return (
            "\u00bb" in t_strip
            and t_strip.count("\u00bb") == t_strip.count("\u00ab")
            and t_strip.rfind("\u00bb") < len(t_strip) - 1
        )
    return False


_DANGLING_VIRAMA_OR_PREVOWEL_RE = re.compile(
    r"[\u094d\u0bcd\u0dca\u1039\u17d2\u0e40-\u0e44\u0ec0-\u0ec4]\s*$"
)
_HARD_SCRIPT_TERMINAL_END_BY_LANG: dict[str, re.Pattern[str]] = {
    "bo": re.compile(r"[།༎?!\"'”’“‘»）)\]]\s*$"),
    "my": re.compile(r"[။?!\"'”’“‘）)\]]\s*$"),
    "km": re.compile(r"[។៕?!\"'”’“‘）)\]:;—–]\s*$"),
    "hi": re.compile(r"[।॥.!?\"'”’“‘）)\]:;—–-]\s*$"),
    "ne": re.compile(r"[।॥.!?\"'”’“‘）)\]:;—–-]\s*$"),
    "si": re.compile(r"[.!?\"'”’“‘）)\]:;—–]\s*$"),
    "ta": re.compile(r"[.!?\"'”’“‘）)\]:;—–]\s*$"),
    "ar": re.compile(r"[.!?؟؛:»\"'”’“‘）)\]\u06d4—–]\s*$"),
    "mn": re.compile(r"[.!?…»\"'”’“‘）)\]:;—–]\s*$"),
}


def _check_abrupt_truncation(s_strip: str, t_strip: str, lang: str, s_len: int) -> tuple[str | None, bool]:
    """
    28-script-safe abrupt mid-sentence truncation detector.
    Returns `(reason, is_hard)` or `(None, False)`.
    """
    if s_len < 40 or not t_strip or not _SRC_SENTENCE_END_RE.search(s_strip):
        return None, False
    last_ch = t_strip[-1]
    matched_closing_quote = _is_matched_closing_quote(t_strip)
    if last_ch in _OPEN_DELIM_TAIL_SET and not matched_closing_quote and s_strip[-1] not in _OPEN_DELIM_TAIL_SET:
        return f"trailing_open_delim({last_ch!r})", True
    if last_ch in _DANGLING_CLAUSE_PUNCT_SET:
        return f"dangling_clause_punct({last_ch!r})", True
    if _DANGLING_VIRAMA_OR_PREVOWEL_RE.search(t_strip):
        return f"dangling_virama_or_prevowel({t_strip[-4:]!r})", True
    for open_c, close_c in (("(", ")"), ("（", "）"), ("[", "]")):
        if (
            s_strip.count(open_c) == s_strip.count(close_c)
            and t_strip.count(open_c) > t_strip.count(close_c)
            and t_strip.rfind(open_c) > t_strip.rfind(close_c)
            and (len(t_strip) - t_strip.rfind(open_c)) <= 140
        ):
            return f"unclosed_trailing_bracket({open_c!r})", True
    if lang == "bo" and t_strip.endswith("་"):
        return "trailing_tibetan_tsheg", True
    hard_term_re = _HARD_SCRIPT_TERMINAL_END_BY_LANG.get(lang)
    if hard_term_re is not None and not hard_term_re.search(t_strip) and not matched_closing_quote:
        return f"missing_script_terminal_punct({t_strip[-12:]!r})", True
    # For Lao (`lo`), traditional prose may omit periods, but mid-word max_tokens cutoffs
    # drop the ratio well below Lao's natural ~5.2x expansion while lacking sentence-end punctuation.
    if lang == "lo" and s_len >= 60 and not re.search(r"[.!?ຯ\"'”’“‘）)\]:;—–]\s*$", t_strip):
        if (len(t_strip) / max(1, s_len)) < 3.4:
            return f"lao_underlength_truncation({t_strip[-12:]!r})", True
    if last_ch not in _TERMINAL_END_SET and not matched_closing_quote:
        tail_re = _DANGLING_TAIL_WORD_RE.get(lang)
        if tail_re is not None:
            m = tail_re.search(t_strip)
            if m:
                return f"dangling_tail_word({m.group(0).strip()!r})", True
        if lang in _MANDATORY_TERMINAL_PUNCT_LANGS and s_len >= 50:
            return f"missing_terminal_punct({t_strip[-12:]!r})", False
    return None, False


# ==============================================================================
# 7. Philologically Vetted 28-Language Abrahamic & Severe Doctrinal Error Guards
# ==============================================================================

# Two-tier Abrahamic terminology guard across ALL 28 languages.
# Verified 0 FP on authentic Buddhist vocabulary: भगवान्, Бурхан, lowercase god/gods/deva-gods/goddess,
# tội chướng, 忉利天主, พระเจ้าจักรพรรดิ, དཀོན་མཆོག་གསུམ, မြတ်စွာဘုရား, දේවදූත, dosa, Budist rahip, etc.
# Devanagari `hi`/`ne` use danda-safe `_DEV_W` so sentence-final `परमेश्वर।` matches accurately.
ABRAHAMIC_STANDARD_PATTERNS: dict[str, list[re.Pattern[str]]] = {
    "zh-modern": [re.compile(r"(?:灵魂|天使|牧师|神父|天主教|洗礼|受洗|教堂|圣经|福音书|十诫)")],
    "en": [
        re.compile(
            r"\b(?:sins?|sinners?|sinful|sinning|souls?|soulful|angels?|angelic|hellfire|commandments?|churches?|church|baptis[em]\w*|anointing|crucifix\w*|gospel|messiah)\b",
            re.I,
        ),
        re.compile(r"(?<!\w)God(?:'s|’s)?(?!\w)"),
    ],
    "ja": [
        re.compile(
            r"(?:神様|唯一神|全能の神|主なる神|原罪|霊魂|天使|教会|洗礼|聖書|福音書|(?<![一二三四五六七八九百千〇零０-９0-9])十戒|牧師|神父)"
        )
    ],
    "ko": [re.compile(r"(?:영혼|천사|원죄|교회|성당|세례|침례|성경|성서|복음서|십계명|목사|신부님|기독교)")],
    "vi": [
        re.compile(
            r"\b(?:linh\s+hồn(?:\s+bất\s+tử)?|tội\s+tổ\s+tông|nguyên\s+tội|thiên\s+sứ|nhà\s+thờ|rửa\s+tội|kinh\s+thánh|phúc\s+âm|mười\s+điều\s+răn|mục\s+sư|linh\s+mục)\b",
            re.I,
        )
    ],
    "th": [
        re.compile(
            r"(?:พระผู้เป็นเจ้า|พระเป็นเจ้า|พระเจ้าผู้(?:ทรง)?สร้าง|พระบิดาบนสวรรค์|บาปกำเนิด|ทูตสวรรค์|คริสตจักร|บัพติศมา|คัมภีร์ไบเบิล|บัญญัติสิบประการ|ศิษยาภิบาล)"
        )
    ],
    "bo": [re.compile(r"(?:དཀོན་མཆོག་གཅིག་པུ|གནམ་གྱི་ཡབ|ཀུན་དབང་དཀོན་མཆོག|ཡེ་ཤུའི་ཆོས་ལུགས|ཆོས་ཚོགས་ཁང)")],
    "my": [
        re.compile(
            r"(?:ဘုရားသခင်|ထာဝရဘုရား|ကောင်းကင်ဘုံရှင်|ကောင်းကင်တမန်|မူလအပြစ်|နှစ်ခြင်းမင်္ဂလာ|သမ္မာကျမ်းစာ|ခရစ်ယာန်ဘုရားကျောင်း|သင်းအုပ်ဆရာ)"
        )
    ],
    "si": [
        re.compile(
            r"(?:දෙවියන්\s+වහන්සේ|සර්වබලධාරී\s+දෙවි|මැවුම්කාර\s+දෙවි|ස්වර්ගීය\s+පියාණන්|මුල්\s+පාපය|අමරණීය\s+ආත්මය|බෞතීස්මය|ශුද්ධ\s+බයිබලය|බයිබලය|පල්ලිය)"
        )
    ],
    "km": [
        re.compile(
            r"(?:ព្រះជាម្ចាស់|ព្រះវរបិតា(?:នៅ|គង់នៅ)ស្ថានសួគ៌|បាបកំណើត|បុណ្យជ្រមុជទឹក|ព្រះគម្ពីរប៊ីប|ព្រះវិហារគ្រិស្ត|គ្រូគង្វាល)"
        )
    ],
    "lo": [
        re.compile(
            r"(?:ພະເຈົ້າຜູ້ສ້າງ|ພຣະເຈົ້າຜູ້ສ້າງ|ພະຜູ້ເປັນເຈົ້າ|ພຣະຜູ້ເປັນເຈົ້າ|ພະບິດາໃນສະຫວັນ|ບາບກຳເນີດ|ທູດສະຫວັນ|ຄຣິສຕະຈັກ|ພິທີບັບຕິສະມາ|ຄຳພີໄບເບິນ)"
        )
    ],
    "hi": [
        re.compile(
            rf"(?<!{_DEV_W})(?:परमेश्वर|सर्वशक्तिमान\s+ईश्वर|सृष्टिकर्ता\s+ईश्वर|अमर\s+आत्मा|मूल\s+पाप|फ़रिश्त[ाे]|फरिश्त[ाे]|गिरजाघर|चर्च|बपतिस्मा|बाइब[िल]ल?|दस\s+आज्ञाएँ|पादरी|ईसाई)(?!{_DEV_W})"
        )
    ],
    "mn": [
        re.compile(
            r"(?<!\w)(?:Ертөнцийн\s+Эзэн|Түгээмэл\s+Эзэн|Тэнгэрлэг\s+Эцэг|анхны\s+нүгэл|мөнхийн\s+сүнс|тэнгэрийн\s+элч(?:нар)?|Библи|баптисм|Арван\s+зарлиг|пастор|загалмайтан)(?!\w)",
            re.I,
        )
    ],
    "fr": [
        re.compile(
            r"\b(?:péchés?|pécheurs?|pécheresses?|âmes?|anges?|angélique|baptêmes?|églises?|commandements?|évangiles?|messie)\b",
            re.I,
        ),
        re.compile(r"(?<!\w)Dieu(?!\w)"),
    ],
    "de": [
        re.compile(
            r"\b(?:Sünden?|Sündern?|sündig\w*|Seelen?|Engeln?|Kirchen?|Taufen?|Zehn\s+Gebote[ns]?|Evangelien?|Evangelium|Messias|Höllenfeuer)\b"
        ),
        re.compile(r"\btaufen?\b", re.I),
        re.compile(r"(?<!\w)Gott(?:es)?(?!\w)"),
    ],
    "es": [
        re.compile(
            r"\b(?:pecados?|pecador(?:es|as?)?|pecaminos[oa]s?|almas?|ángel(?:es)?|iglesias?|bautismos?|mandamientos?|evangelios?|mesías)\b",
            re.I,
        ),
        re.compile(r"(?<!\w)Dios(?!\w)"),
    ],
    "pt": [
        re.compile(
            r"\b(?:pecados?|pecador(?:es|as?)?|pecaminos[oa]s?|almas?|anjos?|igrejas?|batismos?|mandamentos?|evangelhos?|messias)\b",
            re.I,
        ),
        re.compile(r"(?<!\w)Deus(?!\w)"),
    ],
    "it": [
        re.compile(
            r"\b(?:peccat[oi]|peccator[ei]|peccatric[ei]|anim[ae]|angel[oi]|chiesa|(?:le|delle|alle|nelle|sulle|dalle|queste|molte|tante|varie|alcune|sue|loro)\s+chiese|battesim[oi]|comandament[oi]|vangel[oi]|messia)\b",
            re.I,
        ),
        re.compile(r"(?<!\w)Dio(?!\w)"),
    ],
    "ru": [
        re.compile(
            r"(?<!\w)(?:грех[а-яё]*|грешн[а-яё]*|душ(?:а|е|и|у|ой|ою)|ангел[а-яё]*|церк[а-яё]+|крещени[еяюи]|помазани(?:ем|ями|ях|ям|й|[еяюи])|десять\s+заповедей|евангели[еяюи]|месси[яию])(?!\w)",
            re.I,
        ),
        re.compile(r"(?<!\w)Бог(?:а|е|у|ом)?(?!\w)"),
        re.compile(r"(?<!\w)Господ(?:ь|а|у|ом|е|и)(?!\w)"),
    ],
    "ar": [
        re.compile(
            r"(?:خطيئة|الخطيئة|الخطايا|خطايا|روح\s+خالدة|الأرواح\s+الخالدة|الملائكة|الكنيسة|المعمودية|الإنجيل|التوراة|الوصايا\s+العشر|جهنم)"
        )
    ],
    "id": [
        re.compile(
            r"\b(?:Tuhan(?:\s+Yang\s+Maha\s+Esa)?|dosa\s+asal|roh\s+abadi|jiwa\s+abadi|malaikat|gereja|baptis(?:an)?|Alkitab|Injil|pendeta|pastor)\b",
            re.I,
        )
    ],
    "ms": [
        re.compile(
            r"\b(?:Tuhan(?:\s+Yang\s+Maha\s+Esa)?|dosa\s+asal|roh\s+abadi|jiwa\s+abadi|malaikat|gereja|baptis(?:an)?|Alkitab|Injil|paderi|pastor)\b",
            re.I,
        )
    ],
    "nl": [
        re.compile(
            r"\b(?:zonden?|zondaars?|zondig\w*|ziel(?:en)?|engel(?:en)?|kerk(?:en)?|doopsel|tien\s+geboden|evangeli[eë]n?|messias|hellevuur)\b",
            re.I,
        ),
        re.compile(r"(?<!\w)Gods?(?!\w)"),
    ],
    "pl": [
        re.compile(
            r"(?<!\w)(?:grzech[a-ząćęłńóśźż]*|grzeszn[a-ząćęłńóśźż]*|dusz(?:a|y|ę|ą|o|e|om|ami|ach)|anioł[a-ząćęłńóśźż]*|kościoł[a-ząćęłńóśźż]*|kościół|chrz(?:est|tu|tem|cie)|ewangeli[a-ząćęłńóśźż]*|mesjasz[a-ząćęłńóśźż]*)(?!\w)",
            re.I,
        ),
        re.compile(r"(?<!\w)(?:Bóg|Boga|Bogu|Bogiem|Boże)(?!\w)"),
    ],
    "tr": [
        re.compile(
            r"(?<!\w)(?:günah[a-zçğıöşü]*|ölümsüz\s+ruh|melek(?:ler\w*)?|kilise\w*|vaftiz\w*|Tevrat\w*|On\s+Emir|papaz\w*)(?!\w)",
            re.I,
        ),
        re.compile(r"(?<!\w)(?:Tanrı(?:'(?:n[ıi]|y[aı]|d[ae]n?))?|İncil(?:'(?:in|i|e|de|den))?)(?!\w)"),
    ],
    "uk": [
        re.compile(
            r"(?<!\w)(?:гріх[а-яіїєґ']*|грішн[а-яіїєґ']*|душ(?:а|е|і|у|ею|ою)|ангел[а-яіїєґ']*|церк[а-яіїєґ']+|хрещенн[яію]|євангелі[єяї]|месі[яїю])(?!\w)",
            re.I,
        ),
        re.compile(r"(?<!\w)Бог(?:а|ові|у|ом)?(?!\w)"),
        re.compile(r"(?<!\w)Господ(?:ь|а|у|ові|ом|е|і)(?!\w)"),
    ],
    "ne": [
        re.compile(
            rf"(?<!{_DEV_W})(?:परमेश्वर|सर्वशक्तिमान\s+ईश्वर|सृष्टिकर्ता\s+ईश्वर|अमर\s+आत्मा|मूल\s+पाप|स्वर्गदूत(?:हरू)?|चर्च|गिरजाघर|बप्तिस्मा|बाइब[िल]ल?|दश\s+आज्ञा|पास्टर|ईसाई)"
            rf"(?:ले|को|का|की|लाई|मा|बाट|सँग|द्वारा|हरू|हरूले|हरूको|हरूलाई)?(?!{_DEV_W})"
        )
    ],
    "ta": [
        re.compile(
            r"(?<![\u0b80-\u0bff])(?:கடவுள்|சர்வவல்லமையுள்ள\s+(?:கடவுள்|இறைவன்)|பரமபிதா|படைப்பாளன்|ஜென்ம\s+பாவம்|அழியாத\s+ஆன்மா|தேவதூதர்(?:கள்)?|திருச்சபை|ஞானஸ்நானம்|பைபிள்|விவிலியம்|பத்து\s+கட்டளைகள்)(?![\u0b80-\u0bff])"
        )
    ],
}

ABRAHAMIC_SEVERE_PATTERNS: dict[str, list[re.Pattern[str]]] = {
    "zh-modern": [re.compile(r"(?:上帝|真主|耶和华|耶稣|基督|圣灵|原罪|撒旦|路西法|古兰经|弥赛亚)")],
    "en": [
        re.compile(
            r"\b(?:heavenly\s+father|almighty\s+(?:god|creator|lord)|creator\s+god|lord\s+god|jesus(?:\s+christ)?|christ|jehovah|yahweh|allah|satan|lucifer|original\s+sin|holy\s+spirit|holy\s+ghost|bible|quran|koran)\b",
            re.I,
        )
    ],
    "ja": [re.compile(r"(?:ヤハウェ|エホバ|イエス・キリスト|イエス|キリスト|アッラー|サタン|ルシファー|クルアーン|コーラン|メシア)")],
    "ko": [
        re.compile(
            r"(?:하나님|하느님|여호와|야훼|예수\s*그리스도|예수|그리스도|"
            r"(?<![가-힣])알라(?:(?:신|님)(?:께서는|께서|께|이|을|의|은|도|만|에게서|에게|으로부터|와|과|여)?|"
            r"(?:께서는|께서|께|의|를|에게서|에게|로부터|여|와|과|는|가|도|만)(?![가-힣]))|"
            r"사탄|루시퍼|성령|쿠란|코란|메시아)"
        )
    ],
    "vi": [
        re.compile(
            r"\b(?:Chúa\s+Trời|Đức\s+Chúa\s+Trời|Thượng\s+Đế|Đức\s+Chúa|Thiên\s+Chúa|Đấng\s+Tạo\s+Hóa|Giê-?su|Ki-tô|Chúa\s+Thánh\s+Thần|Thánh\s+Linh|Sa-?tan|Allah|Kinh\s+Koran|Kinh\s+Qur['’]?an)\b",
            re.I,
        )
    ],
    "th": [re.compile(r"(?:พระเยซู|พระคริสต์|คริสต์|พระวิญญาณบริสุทธิ์|พระยะโฮวา|อัลลอฮ์|อัลเลาะห์|ซาตาน|ลูซิเฟอร์|อัลกุรอาน)")],
    "bo": [re.compile(r"(?:ཡེ་ཤུ་མཱ་ཤི་ཀ|ཡེ་ཤུ|མཱ་ཤི་ཀ|ཡ་ཧོ་ཝཱ?|ཨལ་ལཱཧ?|ཨ་ལཱ|སཱ་ཏན|དམ་པའི་ཐུགས་ཉིད|ཁུར་ཨན)")],
    "my": [re.compile(r"(?:ယေရှုခရစ်|ယေရှု|ခရစ်တော်|သန့်ရှင်းသောဝိညာဉ်တော်|ယေဟောဝါ|အလ္လာဟ်|စာတန်|ကုရ်အာန်)")],
    "si": [re.compile(r"(?:යේසුස්\s+ක්‍රිස්තුස්|යේසුස්|ක්‍රිස්තුස්(?:\s+වහන්සේ)?|ශුද්ධාත්මයාණන්|යෙහෝවා|අල්ලාහ්|සාතන්|කුර්ආනය)")],
    "km": [re.compile(r"(?:ព្រះយេស៊ូវ?|ព្រះគ្រិស្ត|គ្រិស្ត|ព្រះវិញ្ញាណបរិសុទ្ធ|ព្រះយេហូវ៉ា|ព្រះអល់ឡោះ|អល់ឡោះ|សាតាំង|គម្ពីរកូរ៉ាន)")],
    "lo": [re.compile(r"(?:ພ[ະຣ]ະ?ເຢຊູ|ພ[ະຣ]ະ?ຄຣິສ|ຄຣິດ|ພ[ະຣ]ະ?ວິນຍານບໍລິສຸດ|ພ[ະຣ]ະ?ເຢໂ[ຫຮ]ວາ|ອັ[ລນ]ເລາະ|ອັນລໍ|ຊາຕານ|ຄຳພີກຸຣອານ)")],
    "hi": [
        re.compile(
            rf"(?<!{_DEV_W})(?:अल्लाह|ख़ुदा|खुदा|यहोवा|यीशु(?:\s+मसीह)?|ईसा\s+मसीह|पवित्र\s+आत्मा|शैतान|इबलीस|क़ुरआन|कुरआन|कुरान)(?!{_DEV_W})"
        )
    ],
    "mn": [
        re.compile(
            r"(?<!\w)(?:Есүс\s+Христ|Есүс|Христ|Ариун\s+Сүнс|Ехова|Яхве|Аллах|Сатан|Люцифер|Коран)(?!\w)",
            re.I,
        )
    ],
    "fr": [
        re.compile(
            r"\b(?:Père\s+céleste|Dieu\s+Tout-Puissant|Dieu\s+créateur|Jésus-Christ|Jésus|Christ|Jéhovah|Yahvé|Allah|Satan|Lucifer|Saint-Esprit|péché\s+originel|Bible|Coran)\b",
            re.I,
        )
    ],
    "de": [
        re.compile(
            r"\b(?:Himmlische[rn]?\s+Vater|Allmächtige[rn]?\s+Gott|Schöpfergott|Jesus(?:\s+Christus)?|Christus|Jehova|Jahwe|Allah|Satan|Luzifer|Heilige[rn]?\s+Geist|Erbsünde|Bibel|Koran)\b",
            re.I,
        )
    ],
    "es": [
        re.compile(
            r"\b(?:Padre\s+celestial|Dios\s+Todopoderoso|Dios\s+creador|Jesucristo|Jesús|Cristo|Jehová|Yahvé|Alá|Allah|Satanás|Satán|Lucifer|Espíritu\s+Santo|pecado\s+original|Biblia|Corán)\b",
            re.I,
        )
    ],
    "pt": [
        re.compile(
            r"\b(?:Pai\s+celestial|Deus\s+Todo-Poderoso|Deus\s+criador|Jesus(?:\s+Cristo)?|Cristo|Jeová|Javé|Alá|Allah|Satanás|Satã|Lúcifer|Espírito\s+Santo|pecado\s+original|Bíblia|Alcorão)\b",
            re.I,
        )
    ],
    "it": [
        re.compile(
            r"\b(?:Padre\s+celeste|Dio\s+Onnipotente|Dio\s+creatore|Gesù(?:\s+Cristo)?|Cristo|Geova|Jahvè|Allah|Satana|Lucifero|Spirito\s+Santo|peccato\s+originale|Bibbia|Corano)\b",
            re.I,
        )
    ],
    "ru": [
        re.compile(
            r"(?<!\w)(?:Небесн(?:ый|ого|ому)\s+Отец|Всевышн(?:ий|его)\s+Бог|Всемогущ(?:ий|его)\s+Бог|Иисус[а-яё]*(?:\s+Христ[а-яё]*)?|Христ[а-яё]*|Иегова|Яхве|Аллах[а-яё]*|Сатан[а-яё]*|Люцифер[а-яё]*|Святой\s+Дух|первородн\w+\s+грех\w*|Библи[яиюей]|Коран[аеу]?)(?!\w)",
            re.I,
        )
    ],
    "ar": [
        re.compile(
            r"(?:الله|اللّٰه|اللهم|رب\s+العالمين|الرب\s+القدير|الآب\s+السماوي|الروح\s+القدس|يسوع(?:\s+المسيح)?|المسيح|الشيطان|إبليس|القرآن|الكتاب\s+المقدس)"
        )
    ],
    "id": [
        re.compile(
            r"\b(?:Allah|Allāh|Yesus\s+Kristus|Yesus|Kristus|Roh\s+Kudus|Yehuwa|Setan|Iblis|Al-?Qur['’]?an|Bapa\s+di\s+surga)\b",
            re.I,
        )
    ],
    "ms": [
        re.compile(
            r"\b(?:Allah|Allāh|Yesus(?:\s+Kristus)?|Kristus|Nabi\s+Isa|Roh\s+Kudus|Yehuwa|Syaitan|Iblis|Al-?Qur['’]?an|Bapa\s+di\s+syurga)\b",
            re.I,
        )
    ],
    "nl": [
        re.compile(
            r"\b(?:Hemelse\s+Vader|Almachtige\s+God|Scheppergod|Jezus(?:\s+Christus)?|Christus|Jehova|Jahweh|Allah|Satan|Lucifer|Heilige\s+Geest|erfzonde|Bijbel|Koran)\b",
            re.I,
        )
    ],
    "pl": [
        re.compile(
            r"(?<!\w)(?:Ojciec\s+Niebieski|Bóg\s+Wszechmogący|Jezus[a-z]*(?:\s+Chrystus[a-z]*)?|Chrystus[a-z]*|Jehowa|Jahwe|Allah[a-z]*|Szatan[a-ząćęłńóśźż]*|Lucyfer[a-z]*|Duch\s+Święty|grzech\s+pierworodny|Bibli[aąęi]|Koran[a-z]*)(?!\w)",
            re.I,
        )
    ],
    "tr": [
        re.compile(
            r"(?<!\w)(?:Allah[a-zçğıöşü']*|Yüce\s+Allah|Yüce\s+Tanrı|Göklerdeki\s+Baba|İsa\s+Mesih|Yehova|Şeytan[a-zçğıöşü]*|İblis|Kutsal\s+Ruh|ilk\s+günah|Kutsal\s+Kitap|Kur['’]?an[a-zçğıöşü']*)(?!\w)",
            re.I,
        )
    ],
    "uk": [
        re.compile(
            r"(?<!\w)(?:Небесн(?:ий|ого)\s+Отець|Всемогутн(?:ій|ього)\s+Бог|Ісус[а-яіїєґ]*(?:\s+Христ[а-яіїєґ]*)?|Христ[а-яіїєґ]*|Єгова|Ягве|Аллах[а-яіїєґ]*|Сатан[а-яіїєґ]*|Люцифер[а-яіїєґ]*|Святий\s+Дух|первородн\w+\s+гріх\w*|Біблі[яїюєю]|Коран[ауі]?)(?!\w)",
            re.I,
        )
    ],
    "ne": [
        re.compile(
            rf"(?<!{_DEV_W})(?:अल्लाह|खुदा|यहोवा|येशू(?:\s+ख्रीष्ट)?|ख्रीष्ट|ईसा\s+मसीह|पवित्र\s+आत्मा|शैतान|सैतान|कुरान|क़ुरआन)"
            rf"(?:ले|को|का|की|लाई|मा|बाट|सँग|द्वारा|हरू|हरूले|हरूको|हरूलाई)?(?!{_DEV_W})"
        )
    ],
    "ta": [
        re.compile(
            r"(?<![\u0b80-\u0bff])(?:இயேசு(?:\s+கிறிஸ்து)?|கிறிஸ்து|பரிசுத்த\s+ஆவி|யெகோவா|அல்லாஹ்|சாத்தான்|குர்ஆன்)(?![\u0b80-\u0bff])"
        )
    ],
}

# Preserve backward-compatible `ABRAHAMIC_PATTERNS` as the full 28-language union
ABRAHAMIC_PATTERNS: dict[str, list[re.Pattern[str]]] = {
    _lg: ABRAHAMIC_STANDARD_PATTERNS[_lg] + ABRAHAMIC_SEVERE_PATTERNS[_lg]
    for _lg in STATIC_DB_LANG_CODES
}

# Monotheistic deity terms that escalate to HARD FAIL at >= 2 occurrences across a scripture
_MONOTHEISTIC_DEITY_RE_BY_LANG: dict[str, re.Pattern[str]] = {
    "en": re.compile(r"(?<!\w)God(?:'s|’s)?(?!\w)"),
    "fr": re.compile(r"(?<!\w)Dieu(?!\w)"),
    "de": re.compile(r"(?<!\w)Gott(?:es)?(?!\w)"),
    "es": re.compile(r"(?<!\w)Dios(?!\w)"),
    "pt": re.compile(r"(?<!\w)Deus(?!\w)"),
    "it": re.compile(r"(?<!\w)Dio(?!\w)"),
    "nl": re.compile(r"(?<!\w)Gods?(?!\w)"),
    "pl": re.compile(r"(?<!\w)(?:Bóg|Boga|Bogu|Bogiem|Boże)(?!\w)"),
    "ru": re.compile(r"(?<!\w)(?:Бог(?:а|е|у|ом)?|Господ(?:ь|а|у|ом|е|и))(?!\w)"),
    "uk": re.compile(r"(?<!\w)(?:Бог(?:а|ові|у|ом)?|Господ(?:ь|а|у|ові|ом|е|і))(?!\w)"),
    "tr": re.compile(r"(?<!\w)Tanrı(?:'(?:n[ıi]|y[aı]|d[ae]n?))?(?!\w)"),
    "id": re.compile(r"\bTuhan(?:\s+Yang\s+Maha\s+Esa)?\b", re.I),
    "ms": re.compile(r"\bTuhan(?:\s+Yang\s+Maha\s+Esa)?\b", re.I),
    "th": re.compile(r"(?:พระผู้เป็นเจ้า|พระเป็นเจ้า|พระเจ้าผู้(?:ทรง)?สร้าง)"),
    "ta": re.compile(r"(?<![\u0b80-\u0bff])கடவுள்(?![\u0b80-\u0bff])"),
    "hi": re.compile(rf"(?<!{_DEV_W})परमेश्वर(?!{_DEV_W})"),
    "ne": re.compile(
        rf"(?<!{_DEV_W})परमेश्वर(?:ले|को|का|की|लाई|मा|बाट|सँग|द्वारा|हरू|हरूले|हरूको|हरूलाई)?(?!{_DEV_W})"
    ),
    "my": re.compile(r"(?:ဘုရားသခင်|ထာဝရဘုရား)"),
    "si": re.compile(r"දෙවියන්\s+වහන්සේ"),
    "km": re.compile(r"ព្រះជាម្ចាស់"),
    "lo": re.compile(r"(?:ພະຜູ້ເປັນເຈົ້າ|ພຣະຜູ້ເປັນເຈົ້າ)"),
    "ja": re.compile(r"(?:神様|唯一神|全能の神|主なる神)"),
    "mn": re.compile(r"(?<!\w)(?:Ертөнцийн\s+Эзэн|Түгээмэл\s+Эзэн)(?!\w)", re.I),
}

# Severe doctrinal error regexes
_SAMAYA_WRONG_LATIN_RE = re.compile(r"\b(?:mah[āa]-?)?sam[āa]dhis?\b", re.I)
_SAMAYA_VALID_LATIN_RE = re.compile(r"\bsamaya\b", re.I)
_SAMAYA_WRONG_ZH_JA_RE = re.compile(r"三昧(?!耶)|三摩地")
_SAMAYA_WRONG_KO_RE = re.compile(r"삼매(?!야)|삼마지")
_SAMAYA_WRONG_VI_RE = re.compile(r"\btam[\s-]muội(?!\s*[-]?\s*da)\b", re.I)
_SAMAYA_VALID_VI_RE = re.compile(r"tam[\s-]muội[\s-]da|samaya", re.I)
_SAMAYA_WRONG_CYRL_RE = re.compile(r"(?<!\w)самад[гх]?[иі]\w*(?!\w)", re.I)
_SAMAYA_VALID_CYRL_RE = re.compile(r"(?<!\w)(?:сама[яї]|тангараг)", re.I)
_SAMAYA_WRONG_AR_RE = re.compile(r"(?:السامادي|سامادي)")

_MATRIKA_WRONG_ZH_RE = re.compile(r"(?:母亲|妈妈)(?:的)?陀罗尼")
_MATRIKA_WRONG_EN_RE = re.compile(
    r"(?:(?<!buddha[- ])\bmother(?:'s|’s)?\s+dh[āa]ra[ṇn][īi]\b|\bdh[āa]ra[ṇn][īi]\s+of\s+the\s+mother\b)",
    re.I,
)
_MATRIKA_VALID_EN_RE = re.compile(r"\b(?:m[āa]t[ṛr]k[āa]|matrix)\b", re.I)
_MATRIKA_WRONG_EURO_RE = re.compile(
    r"(?:dh[āa]ra[ṇn][īi]\s+de\s+la\s+m[èe]re"
    r"|(?<!Buddha-)Mutter-?Dh[āa]ra[ṇn][īi]"
    r"|dh[āa]ra[ṇn][īi]\s+(?:de\s+la\s+madre|da\s+m[ãa]e|della\s+madre)"
    r"|материнск\w+\s+д[гх]аран[иі])",
    re.I,
)
_UK_POMAZANNYA_RE = re.compile(r"(?<!\w)помазанн(?:я(?:ми|х|м)?|і|ю)(?!\w)", re.I)
_RU_POMAZANIE_RE = re.compile(r"(?<!\w)помазани(?:ем|ями|ях|ям|й|[еяюи])(?!\w)", re.I)
_EN_ANOINTING_RE = re.compile(r"\banointing\b", re.I)
_AR_TAKRIS_RE = re.compile(r"(?:التكريس|تكريس)")


def _check_severe_doctrinal_errors(s_strip: str, t_strip: str, lang: str) -> list[tuple[str, bool]]:
    """
    Check source-aligned and target-side severe Buddhist doctrinal errors.
    Returns list of `(error_tag, is_hard)`.
    """
    found: list[tuple[str, bool]] = []

    # 1. `三昧耶` (samaya) drifted to `samādhi` / `三昧`
    if "三昧耶" in s_strip:
        s_without_samaya = s_strip.replace("三昧耶", "")
        if "三昧" not in s_without_samaya and "三摩地" not in s_without_samaya:
            drifted = False
            if lang in ("zh-modern", "ja"):
                drifted = bool(_SAMAYA_WRONG_ZH_JA_RE.search(t_strip)) and ("三昧耶" not in t_strip)
            elif lang == "ko":
                drifted = bool(_SAMAYA_WRONG_KO_RE.search(t_strip)) and ("삼매야" not in t_strip)
            elif lang == "vi":
                drifted = bool(_SAMAYA_WRONG_VI_RE.search(t_strip)) and not bool(_SAMAYA_VALID_VI_RE.search(t_strip))
            elif lang in ("en", "fr", "de", "es", "pt", "it", "nl", "pl", "tr", "id", "ms"):
                drifted = bool(_SAMAYA_WRONG_LATIN_RE.search(t_strip)) and not bool(
                    _SAMAYA_VALID_LATIN_RE.search(t_strip)
                )
            elif lang in ("ru", "uk", "mn"):
                drifted = bool(_SAMAYA_WRONG_CYRL_RE.search(t_strip)) and not bool(_SAMAYA_VALID_CYRL_RE.search(t_strip))
            elif lang in ("hi", "ne"):
                drifted = ("समाधि" in t_strip) and ("समय" not in t_strip)
            elif lang == "bo":
                drifted = ("ཏིང་ངེ་འཛིན" in t_strip) and ("དམ་ཚིག" not in t_strip)
            elif lang == "th":
                drifted = ("สมาธิ" in t_strip) and ("สมย" not in t_strip)
            elif lang == "ar":
                drifted = bool(_SAMAYA_WRONG_AR_RE.search(t_strip)) and ("سامايا" not in t_strip)
            if drifted:
                found.append(("DOCTRINAL_SAMAYA_SAMADHI_DRIFT", True))

    # 2. `母陀羅尼` (mātṛkā-dhāraṇī) mistranslated as literal "mother's dhāraṇī" / `母亲陀罗尼`
    if "母陀羅尼" in s_strip or "母陀罗尼" in s_strip:
        if lang == "zh-modern" and _MATRIKA_WRONG_ZH_RE.search(t_strip):
            found.append(("DOCTRINAL_MATRIKA_MISTRANSLATION", True))
        elif lang == "en" and _MATRIKA_WRONG_EN_RE.search(t_strip) and not _MATRIKA_VALID_EN_RE.search(t_strip):
            found.append(("DOCTRINAL_MATRIKA_MISTRANSLATION", True))
        elif lang in ("fr", "de", "es", "pt", "it", "ru", "uk") and _MATRIKA_WRONG_EURO_RE.search(t_strip):
            found.append(("DOCTRINAL_MATRIKA_MISTRANSLATION", True))

    is_abhisheka = ("灌頂" in s_strip) or ("灌顶" in s_strip)

    # 3. Ukrainian Christian `Помазання` (anointing) for `灌頂` (abhiṣeka)
    if lang == "uk" and _UK_POMAZANNYA_RE.search(t_strip):
        found.append(("DOCTRINAL_UK_POMAZANNYA", is_abhisheka))

    # 4. English `anointing` & Russian `помазание` hard-fail when source has `灌頂`/`灌顶`
    #    (non-abhiṣeka occurrences are already caught via ABRAHAMIC_STANDARD_PATTERNS)
    if lang == "en" and is_abhisheka and _EN_ANOINTING_RE.search(t_strip):
        found.append(("DOCTRINAL_EN_ANOINTING", True))
    if lang == "ru" and is_abhisheka and _RU_POMAZANIE_RE.search(t_strip):
        found.append(("DOCTRINAL_RU_POMAZANIE", True))

    # 5. Arabic Christian `التكريس` (consecration) for `灌頂` (abhiṣeka)
    if lang == "ar" and _AR_TAKRIS_RE.search(t_strip):
        found.append(("DOCTRINAL_AR_TAKRIS", is_abhisheka))

    return found


MAJOR_INDIC_TERM_SRC_RE = re.compile(
    r"(?:釋迦牟尼|觀世音|觀自在|陀羅尼|如來|三摩地|阿耨多羅|窣堵波|曼荼羅|波羅蜜|菩薩摩訶薩)"
)
IAST_DIACRITIC_RE = re.compile(r"[āīūṛṝḷṃṁḥṅñṭḍṇśṣĀĪŪṚṂḤŚṢ]")
SUBSTANTIAL_INLINE_NOTE_RE = re.compile(r"[(（]([^()（）]{12,})[)）]")


# ==============================================================================
# 8. Full `dharaniPhonetics` Semantic, Script, Length & `paraIndex` Validator
# ==============================================================================

ALLOWED_DHARANI_PHONETICS_SOURCES: frozenset[str] = frozenset(
    {
        # Contract 2 canonical names
        "curated",
        "shard-12db",
        "shard-tier4",
        "shard-gretil",
        "shard-tier5-sanskrit",
        "shard-tier5-eastasia",
        "shard-tier5-tibetan",
        "shard-tier5-silkroad-pali",
        "shard-cat5",
        "cross-sutra-bigram",
        "llm_reconstructed_provisional",
        "unmatched_chinese_only",
        # Existing `colab/dharani_phonetics.py` & frontend fixture names
        "corpus_curated_authoritative",
        "cbeta_embedded_iast",
        "corpus_cross_sutra_bigram",
    }
)
_ALLOWED_SHARD_SOURCE_RE = re.compile(r"^(?:corpus_)?shard-[a-z0-9][a-z0-9-]*$")
_DHARANI_IAST_PROSE_LEAK_RE = re.compile(
    r"\b(?:here\s+is|translation|sanskrit|reconstruction|note\s*:|explanation|transliteration|meaning|mantra\s*:|dharani\s*:)\b",
    re.I,
)
_IPA_PREAMBLE_RE = re.compile(r"\A\s*Here\s+is\s+the\s+IPA\s*:", re.I)
_IPA_LETTER_RE = re.compile(r"[A-Za-z\u00c0-\u02af\u0370-\u03ff\u1e00-\u1eff]")
# Unmapped Sanskrit IAST retroflexes, syllabic liquids, anusvāra, visarga, velar nasal
# (excludes Spanish ñ, Polish ś/ń/ż, Vietnamese đ/ạ-ỵ, Turkish ç/ş)
UNMAPPED_LATIN_IAST_RE = re.compile(r"[ḍṭṇṣṛṝḷḹṃṁḥṅḌṬṆṢṚṜḶḸṂṀḤṄ]")
_LATIN_PHONETIC_LANGS: frozenset[str] = frozenset(
    {"en", "vi", "fr", "de", "es", "pt", "it", "id", "ms", "nl", "pl", "tr"}
)


def _has_markup_or_escape_leak(text: str) -> bool:
    return bool(
        HTML_TAG_RE.search(text)
        or HTML_ENTITY_RE.search(text)
        or CODE_FENCE_RE.search(text)
        or LITERAL_JSON_ESCAPE_RE.search(text)
    )


def _extract_outermost_brackets(text: str) -> list[str]:
    """Extract all outermost `[...]` spans (including nested or unclosed brackets) in O(N) time."""
    groups: list[str] = []
    depth = 0
    start = -1
    for idx, ch in enumerate(text):
        if ch == "[":
            if depth == 0:
                start = idx + 1
            depth += 1
        elif ch == "]" and depth > 0:
            depth -= 1
            if depth == 0 and start >= 0:
                groups.append(text[start:idx])
                start = -1
    if depth > 0 and start >= 0:
        groups.append(text[start:])
    return groups


EXPECTED_LANG_PHONETIC_LABELS: dict[str, str] = {
    "zh-modern": "梵文 IAST + 现代汉语近似读音",
    "en": "Sanskrit IAST + English Pronunciation Guide",
    "ja": "日本語カタカナ音写",
    "ko": "한국어 한글 음역",
    "vi": "Phiên âm tiếng Việt (IAST)",
    "th": "คำอ่านอักษรไทย (Thai Brahmic)",
    "bo": "བོད་ཡིག་སྔགས་ཀློག (Tibetan Transliteration)",
    "my": "မြန်မာအက္ခရာ ဖတ်နည်း (Burmese)",
    "si": "සිංහල උච්චාරණය (Sinhala)",
    "km": "ការអានជាអក្សរខ្មែរ (Khmer)",
    "lo": "ການອ່ານພາສາລາວ (Lao)",
    "hi": "देवनागरी लिपि (Devanāgarī)",
    "ne": "देवनागरी लिपि (Devanāgarī)",
    "ta": "தமிழ் ஒலிபெயர்ப்பு (Tamil)",
    "mn": "Кирилл монгол дуудлага (Cyrillic Mongolian)",
    "ru": "Кириллическая транскрипция (Русский)",
    "uk": "Кирилична транскрипція (Українська)",
    "ar": "النطق الصوتي بالعربية (Arabic)",
    "fr": "Prononciation française (IAST)",
    "de": "Deutsche Aussprache (IAST)",
    "es": "Pronunciación española (IAST)",
    "pt": "Pronúncia portuguesa (IAST)",
    "it": "Pronuncia italiana (IAST)",
    "id": "Pelafalan Bahasa Indonesia (IAST)",
    "ms": "Sebutan Bahasa Melayu (IAST)",
    "nl": "Nederlandse uitspraak (IAST)",
    "pl": "Wymowa polska (IAST)",
    "tr": "Türkçe okunuşu (IAST)",
}


def _norm_phonetic_label(label: str) -> str:
    return re.sub(r"[\s·\-—:：()（）\[\]་།]+", "", label or "").lower()


_NORM_PHONETIC_LABEL_BY_LANG: dict[str, str] = {
    _lg: _norm_phonetic_label(_lbl) for _lg, _lbl in EXPECTED_LANG_PHONETIC_LABELS.items()
}


def validate_dharani_phonetics(
    dp_map: Any,
    src_paras: list[Any],
    expected_lang: str,
    hard_errors: list[str],
    warnings: list[str],
) -> float:
    """
    Full Contract 2 semantic, script, length, and `paraIndex` validator for `dharaniPhonetics`.
    Appends hard/soft diagnostics in-place and returns soft deduction amount.
    """
    if not isinstance(dp_map, dict):
        hard_errors.append("INVALID_DHARANI_PHONETICS_TYPE")
        return 0.0

    foreign_script_re = FOREIGN_SCRIPT_CONTAM_BY_LANG.get(expected_lang)
    en_foreign_re = FOREIGN_SCRIPT_CONTAM_BY_LANG["en"]
    target_script_re, _ = TARGET_SCRIPT_PATTERNS.get(expected_lang, (ANY_LETTER_RE, 0.60))
    soft_ded = 0.0

    for k_idx, entry in dp_map.items():
        # 1. Key format & range (canonical ASCII decimal integer within paragraph range)
        if not isinstance(k_idx, str) or not k_idx.isascii() or not k_idx.isdigit() or k_idx != str(int(k_idx)):
            hard_errors.append(f"INVALID_DHARANI_PHONETICS_KEY: {k_idx!r}")
            continue
        pidx = int(k_idx)
        if pidx < 0 or pidx >= len(src_paras):
            hard_errors.append(f"INVALID_DHARANI_PHONETICS_KEY: {k_idx!r}")
            continue
        if not isinstance(entry, dict):
            hard_errors.append(f"INVALID_DHARANI_PHONETICS_ENTRY_AT_{k_idx}")
            continue

        # 2. Exact non-bool int `paraIndex` & field types
        pidx_val = entry.get("paraIndex")
        if isinstance(pidx_val, bool) or not isinstance(pidx_val, int) or pidx_val != pidx:
            hard_errors.append(f"DHARANI_PHONETICS_PARA_INDEX_MISMATCH_AT_{k_idx}: got={pidx_val!r}")

        if "matchedEntryId" in entry and not isinstance(entry["matchedEntryId"], str):
            hard_errors.append(f"INVALID_DHARANI_PHONETICS_FIELD_matchedEntryId_AT_{k_idx}")

        missing_or_bad = False
        for req_f in ("source", "sanskritIast", "ipa", "localScript", "localLabel"):
            if req_f not in entry or not isinstance(entry[req_f], str):
                hard_errors.append(f"INVALID_DHARANI_PHONETICS_FIELD_{req_f}_AT_{k_idx}")
                missing_or_bad = True
        if missing_or_bad:
            continue

        # 3. Allowed `source`
        src_val = entry["source"].strip()
        if src_val not in ALLOWED_DHARANI_PHONETICS_SOURCES and not _ALLOWED_SHARD_SOURCE_RE.match(src_val):
            hard_errors.append(f"DHARANI_PHONETICS_DISALLOWED_SOURCE_AT_{k_idx}: {src_val!r}")

        # 4. Target paragraph MUST be `kind == 'd'` or unmarked/raw-Latin dhāraṇī passthrough
        sp = src_paras[pidx]
        if (
            not isinstance(sp, (list, tuple))
            or len(sp) != 2
            or not isinstance(sp[0], str)
            or not isinstance(sp[1], str)
        ):
            hard_errors.append(f"INVALID_SOURCE_PARAGRAPH_TUPLE_AT_{pidx}")
            continue
        skind, stext = sp[0], sp[1]
        is_dharani_target = skind == "d"
        if not is_dharani_target and skind == "t":
            _, pt_reason = is_verbatim_passthrough_paragraph(skind, stext)
            is_dharani_target = pt_reason in ("raw_latin_dharani", "unmarked_phonetic_dharani")
        if not is_dharani_target:
            hard_errors.append(f"DHARANI_PHONETICS_NON_DHARANI_TARGET_AT_{k_idx}: kind={skind!r}")

        # 5. `localLabel` validation (ALL entries, including `unmatched_chinese_only`)
        label = entry["localLabel"].strip()
        if not label or len(label) < 3 or len(label) > 120 or label.lower() == expected_lang.lower():
            hard_errors.append(f"DHARANI_PHONETICS_INVALID_LABEL_AT_{k_idx}: {label!r}")
        else:
            if (
                has_think_or_special_token(label)
                or STUB_OR_REFUSAL_RE.search(label)
                or PROMPT_META_LEAK_RE.search(label)
                or TRANSLATOR_PREAMBLE_RE.search(label)
                or TRANSLATOR_NOTE_LINE_RE.search(label)
                or _has_markup_or_escape_leak(label)
                or CBETA_GAIJI_RE.search(label)
                or REPLACEMENT_CHAR_RE.search(label)
                or PUA_CHAR_RE.search(label)
                or BIDI_OVERRIDE_RE.search(label)
                or (expected_lang not in CJK_ALLOWED_LANGS and count_cjk_chars(label) > 0)
                or (foreign_script_re is not None and foreign_script_re.search(label))
            ):
                hard_errors.append(f"DHARANI_PHONETICS_CORRUPT_LABEL_AT_{k_idx}")
            else:
                norm_lbl = _norm_phonetic_label(label)
                exp_norm = _NORM_PHONETIC_LABEL_BY_LANG.get(expected_lang, "")
                if norm_lbl != exp_norm:
                    wrong_lang = None
                    for other_lg, other_norm in _NORM_PHONETIC_LABEL_BY_LANG.items():
                        if other_lg == expected_lang:
                            continue
                        if {expected_lang, other_lg} == {"hi", "ne"}:
                            continue
                        if norm_lbl == other_norm:
                            wrong_lang = other_lg
                            break
                    if wrong_lang is not None:
                        hard_errors.append(
                            f"DHARANI_PHONETICS_WRONG_LANG_LABEL_AT_{k_idx}: matches {wrong_lang!r}"
                        )
                    elif not target_script_re.search(label):
                        hard_errors.append(f"DHARANI_PHONETICS_LABEL_SCRIPT_MISMATCH_AT_{k_idx}")

        # 6. Matched/reconstructed entries: require non-empty `sanskritIast`, `ipa`, `localScript`
        # (For `unmatched_chinese_only`, empty fields are expected, but any non-empty field still undergoes purity checks.)
        iast = entry["sanskritIast"].strip()
        ipa = entry["ipa"].strip()
        local_script = entry["localScript"].strip()

        if src_val != "unmatched_chinese_only":
            if not iast:
                hard_errors.append(f"DHARANI_PHONETICS_EMPTY_IAST_AT_{k_idx}")
            if not ipa:
                hard_errors.append(f"DHARANI_PHONETICS_EMPTY_IPA_AT_{k_idx}")
            if not local_script:
                hard_errors.append(f"DHARANI_PHONETICS_EMPTY_LOCAL_SCRIPT_AT_{k_idx}")

        # 6a. `sanskritIast` purity & syllable-length parity
        if iast:
            if count_cjk_chars(iast) > 0:
                hard_errors.append(f"DHARANI_PHONETICS_IAST_CJK_LEAK_AT_{k_idx}")
            if (
                has_think_or_special_token(iast)
                or STUB_OR_REFUSAL_RE.search(iast)
                or PROMPT_META_LEAK_RE.search(iast)
                or TRANSLATOR_PREAMBLE_RE.search(iast)
                or TRANSLATOR_NOTE_LINE_RE.search(iast)
                or _has_markup_or_escape_leak(iast)
                or CBETA_GAIJI_RE.search(iast)
                or REPLACEMENT_CHAR_RE.search(iast)
                or PUA_CHAR_RE.search(iast)
                or BIDI_OVERRIDE_RE.search(iast)
                or en_foreign_re.search(iast)
            ):
                hard_errors.append(f"DHARANI_PHONETICS_IAST_CORRUPT_AT_{k_idx}")
            if _DHARANI_IAST_PROSE_LEAK_RE.search(iast):
                hard_errors.append(f"DHARANI_PHONETICS_IAST_PROSE_LEAK_AT_{k_idx}")
            # Apply prose loop detection ONLY to LLM-reconstructed provisional entries; canonical
            # corpus/embedded Sanskrit dhāraṇīs legitimately repeat ritual syllables (hiri hiri, phaṭa phaṭa).
            if src_val == "llm_reconstructed_provisional" and detect_repetition_loop(iast):
                hard_errors.append(f"DHARANI_PHONETICS_IAST_LOOP_AT_{k_idx}")
            lat_iast = len(LATIN_LETTER_RE.findall(iast))
            if lat_iast < max(2, int(len(iast) * 0.55)):
                hard_errors.append(f"DHARANI_PHONETICS_IAST_LOW_LATIN_AT_{k_idx}")

            # Syllable/length parity vs source dhāraṇī block
            src_no_notes = re.sub(r"[(\（][^()（）]{0,16}[)\）]", "", stext)
            src_cjk_len = count_cjk_chars(src_no_notes)
            src_lat_len = count_latin_letters(stext)
            if src_cjk_len >= 8 and src_lat_len < src_cjk_len:
                est_sylls = max(1.0, len(iast) / 3.2)
                ratio = min(src_cjk_len, est_sylls) / max(src_cjk_len, est_sylls)
                if ratio < 0.22:
                    hard_errors.append(f"DHARANI_PHONETICS_LENGTH_MISMATCH_AT_{k_idx}: ratio={ratio:.2f}")
                elif ratio < 0.30 and soft_ded < 6.0:
                    delta = min(1.5, 6.0 - soft_ded)
                    soft_ded += delta
                    warnings.append(f"DHARANI_PHONETICS_LENGTH_SOFT_MISMATCH_AT_{k_idx}: ratio={ratio:.2f}")
            elif src_lat_len >= 12 and src_lat_len >= src_cjk_len:
                st_len = len(stext.strip())
                ratio = min(st_len, len(iast)) / max(1, max(st_len, len(iast)))
                if ratio < 0.30:
                    hard_errors.append(f"DHARANI_PHONETICS_LENGTH_MISMATCH_AT_{k_idx}: ratio={ratio:.2f}")

        # 6b. `ipa` purity (explicitly uses `_IPA_FOREIGN_SCRIPT_RE` so Greek IPA θ/χ/β are ALLOWED!)
        if ipa:
            if (
                count_cjk_chars(ipa) > 0
                or not _IPA_LETTER_RE.search(ipa)
                or has_think_or_special_token(ipa)
                or STUB_OR_REFUSAL_RE.search(ipa)
                or PROMPT_META_LEAK_RE.search(ipa)
                or TRANSLATOR_PREAMBLE_RE.search(ipa)
                or TRANSLATOR_NOTE_LINE_RE.search(ipa)
                or _IPA_PREAMBLE_RE.search(ipa)
                or _has_markup_or_escape_leak(ipa)
                or CBETA_GAIJI_RE.search(ipa)
                or REPLACEMENT_CHAR_RE.search(ipa)
                or PUA_CHAR_RE.search(ipa)
                or BIDI_OVERRIDE_RE.search(ipa)
                or _IPA_FOREIGN_SCRIPT_RE.search(ipa)
            ):
                hard_errors.append(f"DHARANI_PHONETICS_IPA_CORRUPT_AT_{k_idx}")
            if src_val == "llm_reconstructed_provisional" and detect_repetition_loop(ipa):
                hard_errors.append(f"DHARANI_PHONETICS_IPA_LOOP_AT_{k_idx}")

        # 6c. `localScript` purity & target-script verification
        if local_script:
            if (
                has_think_or_special_token(local_script)
                or STUB_OR_REFUSAL_RE.search(local_script)
                or PROMPT_META_LEAK_RE.search(local_script)
                or TRANSLATOR_PREAMBLE_RE.search(local_script)
                or TRANSLATOR_NOTE_LINE_RE.search(local_script)
                or _has_markup_or_escape_leak(local_script)
                or CBETA_GAIJI_RE.search(local_script)
                or REPLACEMENT_CHAR_RE.search(local_script)
                or PUA_CHAR_RE.search(local_script)
                or BIDI_OVERRIDE_RE.search(local_script)
            ):
                hard_errors.append(f"DHARANI_PHONETICS_LOCAL_SCRIPT_CORRUPT_AT_{k_idx}")
            if src_val == "llm_reconstructed_provisional" and detect_repetition_loop(local_script):
                hard_errors.append(f"DHARANI_PHONETICS_LOCAL_SCRIPT_LOOP_AT_{k_idx}")
            if foreign_script_re is not None and foreign_script_re.search(local_script):
                hard_errors.append(f"DHARANI_PHONETICS_FOREIGN_SCRIPT_AT_{k_idx}")
            if expected_lang not in CJK_ALLOWED_LANGS and count_cjk_chars(local_script) > 0:
                hard_errors.append(f"DHARANI_PHONETICS_CJK_LEAK_AT_{k_idx}")
            if expected_lang in PURE_NON_LATIN_LANGS and count_stray_latin_in_nonlatin(local_script) >= 4:
                hard_errors.append(f"DHARANI_PHONETICS_STRAY_LATIN_AT_{k_idx}")

            if expected_lang == "zh-modern":
                m_zh = re.search(r"[（(]([^()（）]*)[）)]\s*$", local_script)
                if m_zh:
                    check_zh = re.sub(r"^\s*近似音\s*[:：]\s*", "", m_zh.group(1)).strip()
                else:
                    check_zh = local_script
                zh_cjk = count_cjk_chars(check_zh)
                zh_all = len(ANY_LETTER_RE.findall(check_zh))
                if zh_cjk < 1 or (zh_all >= 2 and (zh_cjk / zh_all) < 0.70):
                    hard_errors.append(f"DHARANI_PHONETICS_LOCAL_SCRIPT_MISMATCH_AT_{k_idx}")
            elif expected_lang in _LATIN_PHONETIC_LANGS:
                all_l = len(ANY_LETTER_RE.findall(local_script))
                lat_l = count_latin_letters(local_script)
                if all_l == 0 or lat_l == 0 or (all_l >= 4 and (lat_l / all_l) < 0.75):
                    hard_errors.append(f"DHARANI_PHONETICS_LOCAL_SCRIPT_MISMATCH_AT_{k_idx}")
                bracket_groups = _extract_outermost_brackets(local_script)
                guides = bracket_groups if bracket_groups else [local_script]
                for guide in guides:
                    m_unm = UNMAPPED_LATIN_IAST_RE.search(guide)
                    if m_unm:
                        hard_errors.append(f"DHARANI_PHONETICS_UNMAPPED_IAST_AT_{k_idx}: {m_unm.group(0)!r}")
                        break
            else:
                all_l = len(ANY_LETTER_RE.findall(local_script))
                tgt_l = len(target_script_re.findall(local_script))
                if all_l == 0 or tgt_l == 0 or (all_l >= 4 and (tgt_l / all_l) < 0.80):
                    hard_errors.append(f"DHARANI_PHONETICS_LOCAL_SCRIPT_MISMATCH_AT_{k_idx}")
                if expected_lang == "ja":
                    if all_l >= 2 and (len(KANA_RE.findall(local_script)) / all_l) < 0.80:
                        hard_errors.append(f"DHARANI_PHONETICS_JA_NON_KANA_AT_{k_idx}")
                elif expected_lang == "bo":
                    if DEPRECATED_TIBETAN_NFC_RE.search(local_script):
                        hard_errors.append(f"DHARANI_PHONETICS_DEPRECATED_TIBETAN_NFC_AT_{k_idx}")

    return soft_ded


# ==============================================================================
# 9. Adjacent Duplicate & Two-Signal ±1 Shifted `paraIndex` Detectors
# ==============================================================================

_SRC_NORM_PUNCT_RE = re.compile(r"[\s，。、；：！？「」『』（）()《》【】\[\]]+")


def _norm_src_eq(s: str) -> str:
    return _SRC_NORM_PUNCT_RE.sub("", (s or "").strip())


def _norm_trans_eq(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "").strip()).casefold()


_SHIFT_ANCHOR_PAIRS: tuple[tuple[str, re.Pattern[str], re.Pattern[str]], ...] = (
    ("ANANDA", re.compile(r"阿難"), re.compile(r"(?:ānanda|ananda|阿难|アーナンダ|아난|ананд)", re.I)),
    ("SARIPUTRA", re.compile(r"舍利弗"), re.compile(r"(?:śāriputra|shariputra|舍利弗|舎利弗|사리불|шарипутр)", re.I)),
    ("MANJUSRI", re.compile(r"文殊"), re.compile(r"(?:mañjuśrī|manjushri|文殊|문수|манджушр)", re.I)),
    (
        "AVALOKITA",
        re.compile(r"觀世音|觀自在"),
        re.compile(r"(?:avalokiteśvara|avalokiteshvara|观世音|观自在|観世音|관세음|авалокитешвар)", re.I),
    ),
    ("VAJRAPANI", re.compile(r"金剛手"), re.compile(r"(?:vajrapāṇi|vajrapani|金刚手|ваджрапан)", re.I)),
    ("AMITABHA", re.compile(r"阿彌陀"), re.compile(r"(?:amitābha|amitabha|阿弥陀|아미타|амитабх)", re.I)),
    ("MAITREYA", re.compile(r"彌勒"), re.compile(r"(?:maitreya|弥勒|미륵|майтре)", re.I)),
    ("SUBHUTI", re.compile(r"須菩提"), re.compile(r"(?:subhūti|subhuti|须菩提|수보리|субхут)", re.I)),
    ("BHAISAJYA", re.compile(r"藥師"), re.compile(r"(?:bhaiṣajyaguru|bhaisajyaguru|药师|약사)", re.I)),
    (
        "NUM_84000",
        re.compile(r"八萬四千"),
        re.compile(r"(?:84[,. ]?000|eighty[- ]four\s+thousand|八万四千)", re.I),
    ),
)


def _pearson_corr(xs: list[float], ys: list[float]) -> float:
    n = len(xs)
    if n < 3:
        return 0.0
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    dy = math.sqrt(sum((y - my) ** 2 for y in ys))
    if dx <= 1e-9 or dy <= 1e-9:
        return 0.0
    return num / (dx * dy)


def _log_ratio_mad(xs: list[float], ys: list[float]) -> float:
    logs = sorted(math.log(max(1.0, y) / max(1.0, x)) for x, y in zip(xs, ys))
    if not logs:
        return 0.0
    med = logs[len(logs) // 2]
    return sum(abs(v - med) for v in logs) / len(logs)


def _detect_shifted_para_index(prose_seq: list[tuple[str, str, bool]]) -> str | None:
    """
    Two-signal ±1 shifted `paraIndex` detector on `>= 8` non-passthrough `kind == 't'` paragraphs.
    Combines scale-invariant length correlation / log-MAD (Signal 1) and distinctive structural
    + proper-noun/numeral cognate anchors (Signal 2, catches shifts even on uniform-length prose).
    """
    m = len(prose_seq)
    if m < 8:
        return None

    s_lens = [float(len(s)) for s, _, _ in prose_seq]
    t_lens = [float(len(t)) for _, t, _ in prose_seq]
    mean_s = sum(s_lens) / m
    mean_t = sum(t_lens) / m
    std_s = math.sqrt(sum((x - mean_s) ** 2 for x in s_lens) / m)
    std_t = math.sqrt(sum((y - mean_t) ** 2 for y in t_lens) / m)
    cv_s = std_s / max(1.0, mean_s)
    cv_t = std_t / max(1.0, mean_t)

    s_mid = s_lens[1:-1]
    r_0 = _pearson_corr(s_mid, t_lens[1:-1])
    d_0 = _log_ratio_mad(s_mid, t_lens[1:-1])
    r_p1 = _pearson_corr(s_mid, t_lens[2:])
    d_p1 = _log_ratio_mad(s_mid, t_lens[2:])
    r_m1 = _pearson_corr(s_mid, t_lens[:-2])
    d_m1 = _log_ratio_mad(s_mid, t_lens[:-2])

    if r_p1 >= r_m1:
        best_dir, r_sh, d_sh = +1, r_p1, d_p1
    else:
        best_dir, r_sh, d_sh = -1, r_m1, d_m1

    strong_len_shift = (
        cv_s >= 0.25
        and cv_t >= 0.25
        and std_s >= 15.0
        and r_sh >= 0.78
        and r_0 <= 0.35
        and (r_sh - r_0) >= 0.45
        and d_0 > d_sh * 1.8
        and d_sh <= 0.35
    )

    # Signal 2: Structural & proper-noun/numeral cognate anchor alignment
    src_anchors: list[set[str]] = []
    trans_anchors: list[set[str]] = []
    for s_txt, t_txt, is_g in prose_seq:
        sa: set[str] = set()
        ta: set[str] = set()
        if is_g:
            sa.add("__GATHA__")
        if "\n" in t_txt:
            ta.add("__GATHA__")
        if SUBSTANTIAL_INLINE_NOTE_RE.search(s_txt):
            sa.add("__NOTE__")
        if count_bracketed_notes(t_txt, 6) >= 1:
            ta.add("__NOTE__")
        for tag, s_re, t_re in _SHIFT_ANCHOR_PAIRS:
            if s_re.search(s_txt):
                sa.add(tag)
            if t_re.search(t_txt):
                ta.add(tag)
        src_anchors.append(sa)
        trans_anchors.append(ta)

    hits_0 = 0
    hits_p1 = 0
    hits_m1 = 0
    for k in range(1, m - 1):
        # Use only anchors distinctive to src[k] (absent in immediate neighbors src[k-1], src[k+1])
        distinctive = src_anchors[k] - src_anchors[k - 1] - src_anchors[k + 1]
        if not distinctive:
            continue
        if distinctive & trans_anchors[k]:
            hits_0 += 1
        if distinctive & trans_anchors[k + 1]:
            hits_p1 += 1
        if distinctive & trans_anchors[k - 1]:
            hits_m1 += 1

    if hits_p1 >= hits_m1:
        best_a_hits, best_a_dir = hits_p1, +1
    else:
        best_a_hits, best_a_dir = hits_m1, -1

    strong_anchor_shift = best_a_hits >= 5 and hits_0 <= 1 and best_a_hits >= hits_0 * 4
    corroborated_shift = (
        cv_s >= 0.20
        and r_sh >= 0.65
        and (r_sh - r_0) >= 0.35
        and best_a_hits >= 3
        and hits_0 == 0
        and best_a_dir == best_dir
    )

    if strong_len_shift or strong_anchor_shift or corroborated_shift:
        shift_dir = best_a_dir if strong_anchor_shift and not strong_len_shift else best_dir
        return f"shift={shift_dir:+d} r0={r_0:.2f} r_sh={r_sh:.2f} anchors={hits_0}->{best_a_hits}"
    return None


# ==============================================================================
# 10. Core File Hygiene & Validation Helpers
# ==============================================================================

def has_dangerous_keys(obj: Any, depth: int = 0) -> bool:
    """Iteratively check for prototype-pollution keys at arbitrary nesting depth (zero RecursionError)."""
    stack: list[Any] = [obj]
    seen: set[int] = set()
    while stack:
        cur = stack.pop()
        if isinstance(cur, dict):
            oid = id(cur)
            if oid in seen:
                continue
            seen.add(oid)
            for k, v in cur.items():
                if k in DANGEROUS_KEYS:
                    return True
                if isinstance(v, (dict, list, tuple)):
                    stack.append(v)
        elif isinstance(cur, (list, tuple)):
            oid = id(cur)
            if oid in seen:
                continue
            seen.add(oid)
            for item in cur:
                if isinstance(item, (dict, list, tuple)):
                    stack.append(item)
    return False


def _is_valid_finite_number(val: Any) -> bool:
    if isinstance(val, bool):
        return False
    if not isinstance(val, (int, float)):
        return False
    return math.isfinite(float(val))


class _DangerousJsonKeyError(ValueError):
    pass


class _DuplicateJsonKeyError(ValueError):
    pass


def _strict_object_pairs_hook(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    obj: dict[str, Any] = {}
    for k, v in pairs:
        if k in DANGEROUS_KEYS:
            raise _DangerousJsonKeyError(k)
        if k in obj:
            raise _DuplicateJsonKeyError(k)
        obj[k] = v
    return obj


_UNSET: Any = object()


def load_gzip_json_object(
    path: pathlib.Path,
    *,
    max_bytes: int | None = _UNSET,
    reject_duplicate_keys: bool = True,
) -> tuple[dict[str, Any] | None, str | None]:
    """
    Safely load a `.json.gz` file with compressed/decompressed size ceilings,
    duplicate JSON key rejection, and prototype-pollution key rejection.
    """
    eff_max_bytes: int | None
    if max_bytes is _UNSET:
        eff_max_bytes = min(MAX_FILE_SIZE_BYTES, MAX_GZIP_FILE_BYTES)
    else:
        eff_max_bytes = max_bytes

    try:
        st_size = path.stat().st_size
    except OSError as exc:
        return None, f"INVALID_GZIP_OR_JSON: {exc}"

    if eff_max_bytes is not None and st_size > eff_max_bytes:
        return None, f"FILE_SIZE_EXCEEDS_LIMIT: {st_size} > {eff_max_bytes}"

    try:
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            if eff_max_bytes is not None:
                raw = fh.read(MAX_DECOMPRESSED_CHARS + 1)
                if len(raw) > MAX_DECOMPRESSED_CHARS:
                    return None, f"DECOMPRESSED_SIZE_EXCEEDS_LIMIT: > {MAX_DECOMPRESSED_CHARS}"
            else:
                raw = fh.read()
        hook = _strict_object_pairs_hook if reject_duplicate_keys else None
        data = json.loads(raw, object_pairs_hook=hook)
    except _DangerousJsonKeyError:
        return None, "DANGEROUS_KEY_DETECTED"
    except _DuplicateJsonKeyError as exc:
        return None, f"DUPLICATE_JSON_KEY: {exc}"
    except Exception as exc:
        return None, f"INVALID_GZIP_OR_JSON: {exc}"

    if not isinstance(data, dict):
        return None, f"ROOT_NOT_OBJECT: got {type(data).__name__}"
    if has_dangerous_keys(data):
        return None, "DANGEROUS_KEY_DETECTED"
    return data, None


def _target_script_ratio_for_check(
    text: str, expected_lang: str, target_script_re: re.Pattern[str]
) -> tuple[int, float]:
    """
    Compute `(effective_letter_count, target_script_ratio)` for `TARGET_SCRIPT_MISMATCH`.
    For `PURE_NON_LATIN_LANGS`, strips benign CBETA IDs (`T19n1002`, `No. 1002`) and Roman numerals
    (`I..XXXIX`) first so headings like `"Свиток VIII — T19n1002, No. 1002"` never false-positive.
    """
    raw_letters = len(ANY_LETTER_RE.findall(text))
    if expected_lang in PURE_NON_LATIN_LANGS:
        eff_text = _BENIGN_LATIN_IN_NONLATIN_RE.sub(" ", text)
        eff_letters = len(ANY_LETTER_RE.findall(eff_text))
        tgt_hits = len(target_script_re.findall(eff_text))
        if eff_letters >= 4:
            return eff_letters, tgt_hits / eff_letters
        if raw_letters >= 4 and tgt_hits == 0:
            return raw_letters, 0.0
        return eff_letters, 1.0
    if raw_letters == 0:
        return 0, 1.0
    return raw_letters, len(target_script_re.findall(text)) / raw_letters


def _check_per_para_lang_switch(
    t_strip: str, expected_lang: str, trans_cjk: int, all_letters: int
) -> str | None:
    """Per-paragraph language-switch detector for `skind == 't'` non-passthrough paragraphs >= 80 chars."""
    if len(t_strip) < 80:
        return None

    if expected_lang in _NON_EN_LATIN_LANGS:
        lat_n = count_latin_letters(t_strip)
        if lat_n >= 60:
            en_matches = [m.group(0).lower() for m in EN_EXCLUSIVE_STOPWORDS_RE.finditer(t_strip)]
            en_hits = len(en_matches)
            en_distinct = len(set(en_matches))
            if expected_lang == "vi":
                tgt_hits = len(VI_STOPWORDS_RE.findall(t_strip))
                if len(VI_DIACRITIC_RE.findall(t_strip)) == 0 and tgt_hits == 0 and en_hits >= 2:
                    return f"vi_missing_diacritics_en={en_hits}"
            else:
                tgt_re = LATIN_LANG_FINGERPRINTS[expected_lang][0]
                tgt_hits = len(tgt_re.findall(t_strip))
            if en_hits >= 4 and en_distinct >= 3 and en_hits > tgt_hits * 2:
                return f"PARA_LANG_SWITCH_TO_EN: en={en_hits},tgt={tgt_hits}"

            if expected_lang == "es":
                es_sc = len(ES_EXCLUSIVE_WORDS_RE.findall(t_strip)) + 2 * len(ES_EXCLUSIVE_CHARS_RE.findall(t_strip))
                pt_sc = len(PT_EXCLUSIVE_WORDS_RE.findall(t_strip)) + 2 * len(PT_EXCLUSIVE_CHARS_RE.findall(t_strip))
                if pt_sc >= 3 and pt_sc > es_sc * 2:
                    return f"es_to_pt: pt={pt_sc},es={es_sc}"
            elif expected_lang == "pt":
                es_sc = len(ES_EXCLUSIVE_WORDS_RE.findall(t_strip)) + 2 * len(ES_EXCLUSIVE_CHARS_RE.findall(t_strip))
                pt_sc = len(PT_EXCLUSIVE_WORDS_RE.findall(t_strip)) + 2 * len(PT_EXCLUSIVE_CHARS_RE.findall(t_strip))
                if es_sc >= 3 and es_sc > pt_sc * 2:
                    return f"pt_to_es: es={es_sc},pt={pt_sc}"
            elif expected_lang == "id":
                id_h = len(ID_EXCLUSIVE_RE.findall(t_strip))
                ms_h = len(MS_EXCLUSIVE_RE.findall(t_strip))
                if ms_h >= 3 and id_h == 0:
                    return f"id_to_ms: ms={ms_h},id=0"
            elif expected_lang == "ms":
                id_h = len(ID_EXCLUSIVE_RE.findall(t_strip))
                ms_h = len(MS_EXCLUSIVE_RE.findall(t_strip))
                if id_h >= 3 and ms_h == 0:
                    return f"ms_to_id: id={id_h},ms=0"

            # Cross-Latin peer switch check across all non-confusable Latin pairs
            own_peer_re = _LATIN_SWITCH_PEER_RES[expected_lang]
            own_peer_hits = len(own_peer_re.findall(t_strip))
            for peer_lg, peer_re in _LATIN_SWITCH_PEER_RES.items():
                if peer_lg == expected_lang or {expected_lang, peer_lg} in ({"es", "pt"}, {"id", "ms"}):
                    continue
                peer_matches = [m.group(0).lower() for m in peer_re.finditer(t_strip)]
                if len(peer_matches) >= 4 and len(set(peer_matches)) >= 4 and len(peer_matches) > own_peer_hits * 2:
                    return f"{expected_lang}_to_{peer_lg}: peer={len(peer_matches)},own={own_peer_hits}"

    elif expected_lang == "en":
        lat_n = count_latin_letters(t_strip)
        if lat_n >= 60:
            en_hits = len(EN_EXCLUSIVE_STOPWORDS_RE.findall(t_strip))
            for peer_lg, peer_re in _EN_SWITCH_PEER_RES:
                peer_matches = [m.group(0).lower() for m in peer_re.finditer(t_strip)]
                if len(peer_matches) >= 4 and len(set(peer_matches)) >= 4 and len(peer_matches) > en_hits * 2:
                    return f"en_to_{peer_lg}: peer={len(peer_matches)},en={en_hits}"

    elif expected_lang == "uk":
        cyrl_n = len(CYRILLIC_RE.findall(t_strip))
        if cyrl_n >= 60:
            uk_n = len(UK_SPECIFIC_RE.findall(t_strip))
            ru_n = len(RU_NON_UK_LETTERS_RE.findall(t_strip))
            mn_n = len(MN_CYRL_SPECIAL_RE.findall(t_strip))
            if (uk_n == 0 and ru_n >= 2) or mn_n >= 1:
                return f"uk_switch: uk={uk_n},ru={ru_n},mn={mn_n}"

    elif expected_lang == "ru":
        cyrl_n = len(CYRILLIC_RE.findall(t_strip))
        if cyrl_n >= 60:
            uk_n = len(UK_SPECIFIC_RE.findall(t_strip))
            mn_n = len(MN_CYRL_SPECIAL_RE.findall(t_strip))
            if uk_n >= 2 or mn_n >= 1:
                return f"ru_switch: uk={uk_n},mn={mn_n}"

    elif expected_lang == "mn":
        cyrl_n = len(CYRILLIC_RE.findall(t_strip))
        if cyrl_n >= 60:
            uk_n = len(UK_SPECIFIC_RE.findall(t_strip))
            mn_l = len(MN_CYRL_SPECIAL_RE.findall(t_strip))
            mn_w = len(MN_WORD_RE.findall(t_strip))
            ru_w = len(RU_ONLY_WORDS_RE.findall(t_strip))
            if (
                uk_n >= 2
                or (mn_l == 0 and mn_w == 0 and ru_w >= 3)
                or (ru_w >= 4 and ru_w > (mn_l + mn_w) * 2)
            ):
                return f"mn_switch: uk={uk_n},ru_w={ru_w},mn={mn_l}+{mn_w}"

    elif expected_lang == "ne":
        dev_n = len(DEVANAGARI_RE.findall(t_strip))
        if dev_n >= 60:
            ne_h = len(NE_STOPWORDS_RE.findall(t_strip))
            hi_h = len(HI_ONLY_STOPWORDS_RE.findall(t_strip))
            skt_h = len(SKT_IN_DEV_RE.findall(t_strip))
            if hi_h >= 3 and (ne_h == 0 or hi_h >= ne_h * 3):
                return f"ne_to_hi: hi={hi_h},ne={ne_h}"
            if skt_h >= 3 and (ne_h == 0 or skt_h >= ne_h):
                return f"ne_to_sa: skt={skt_h},ne={ne_h}"

    elif expected_lang == "hi":
        dev_n = len(DEVANAGARI_RE.findall(t_strip))
        if dev_n >= 60:
            hi_h = len(HI_ONLY_STOPWORDS_RE.findall(t_strip))
            ne_h = len(NE_STOPWORDS_RE.findall(t_strip))
            skt_h = len(SKT_IN_DEV_RE.findall(t_strip))
            if ne_h >= 3 and (hi_h == 0 or ne_h >= hi_h * 3):
                return f"hi_to_ne: ne={ne_h},hi={hi_h}"
            if skt_h >= 3 and (hi_h == 0 or skt_h >= hi_h):
                return f"hi_to_sa: skt={skt_h},hi={hi_h}"

    elif expected_lang == "ja":
        kana_n = len(KANA_RE.findall(t_strip))
        if (kana_n + trans_cjk) >= 20 and (kana_n / max(1, kana_n + trans_cjk)) < 0.12:
            return f"JA_KANA_DEFICIT: kana={kana_n}/{kana_n + trans_cjk}"

    elif expected_lang == "ko":
        if all_letters >= 40:
            hangul_n = len(HANGUL_RE.findall(t_strip))
            if (hangul_n / all_letters) < 0.50 or (trans_cjk / all_letters) > 0.30:
                return f"ko_switch: hangul={hangul_n}/{all_letters},cjk={trans_cjk}"

    return None


def verify_single_translation(
    trans_data: dict[str, Any],
    src_data: dict[str, Any],
    expected_lang: str,
    expected_canon_id: str,
    expected_col: str | None = None,
    min_score: float = 75.0,
) -> dict[str, Any]:
    """
    Validate a single `ScriptureTranslationFile` dict against its CBETA source dict.
    Returns structured QA result `{id, lang, status, qaScore, hardErrors, warnings, stats}`.
    """
    hard_errors: list[str] = []
    warnings: list[str] = []
    score = 100.0

    # 1. Schema & identity validation
    if not isinstance(trans_data, dict):
        return {
            "id": expected_canon_id,
            "lang": expected_lang,
            "status": "FAIL",
            "qaScore": 0.0,
            "hardErrors": ["ROOT_NOT_OBJECT"],
            "warnings": [],
            "stats": {},
        }
    if has_dangerous_keys(trans_data):
        hard_errors.append("DANGEROUS_KEY_DETECTED")

    m_id = STRICT_CBETA_CANON_ID_RE.match(expected_canon_id)
    if not m_id:
        hard_errors.append(f"INVALID_CANON_ID: {expected_canon_id!r}")
    elif expected_col is not None and m_id.group(1) != expected_col:
        hard_errors.append(f"COLLECTION_PATH_MISMATCH: expected {m_id.group(1)!r}, path had {expected_col!r}")

    if expected_lang not in STATIC_DB_LANG_SET:
        hard_errors.append(f"INVALID_LANG_CODE: {expected_lang!r}")

    if trans_data.get("id") != expected_canon_id:
        hard_errors.append(f"ID_MISMATCH: data.id={trans_data.get('id')!r} != {expected_canon_id!r}")
    if trans_data.get("lang") != expected_lang:
        hard_errors.append(f"LANG_MISMATCH: data.lang={trans_data.get('lang')!r} != {expected_lang!r}")

    title = trans_data.get("title")
    if not isinstance(title, str) or not title.strip():
        hard_errors.append("INVALID_TITLE")

    if "byline" in trans_data:
        byline = trans_data["byline"]
        if byline is None or not isinstance(byline, str):
            hard_errors.append(f"INVALID_BYLINE_TYPE: must be string or omitted, got {type(byline).__name__}")
            byline = ""
    else:
        byline = ""

    src_title = str(src_data.get("title") or "").strip() if isinstance(src_data, dict) else ""
    src_byline = str(src_data.get("byline") or "").strip() if isinstance(src_data, dict) else ""
    if (count_cjk_chars(src_byline) >= 1 or count_latin_letters(src_byline) >= 2) and not byline.strip():
        hard_errors.append("MISSING_BYLINE: source has non-empty byline")

    model = trans_data.get("model")
    if not isinstance(model, str) or not model.strip():
        hard_errors.append("INVALID_MODEL")

    if trans_data.get("standard") != "academic-v1":
        hard_errors.append(f"INVALID_STANDARD: {trans_data.get('standard')!r}")

    gen_at = trans_data.get("generatedAt")
    if not isinstance(gen_at, str) or not ISO_UTC_RE.match(gen_at):
        hard_errors.append(f"INVALID_GENERATED_AT: {gen_at!r}")

    if "qaScore" in trans_data:
        qs = trans_data["qaScore"]
        if not _is_valid_finite_number(qs) or float(qs) < 0.0 or float(qs) > 100.0:
            hard_errors.append(f"INVALID_QASCORE_FIELD: {qs!r}")

    trans_paras = trans_data.get("paragraphs")
    src_paras = src_data.get("paragraphs") if isinstance(src_data, dict) else None
    if not isinstance(trans_paras, list) or not isinstance(src_paras, list):
        hard_errors.append("INVALID_PARAGRAPHS_ARRAY")
        return {
            "id": expected_canon_id,
            "lang": expected_lang,
            "status": "FAIL",
            "qaScore": 0.0,
            "hardErrors": hard_errors,
            "warnings": warnings,
            "stats": {},
        }

    foreign_script_re = FOREIGN_SCRIPT_CONTAM_BY_LANG.get(expected_lang)
    target_script_re, target_script_min_ratio = TARGET_SCRIPT_PATTERNS.get(
        expected_lang, (ANY_LETTER_RE, 0.60)
    )
    markdown_deduction = 0.0
    trad_deduction = 0.0
    abrahamic_deduction = 0.0
    abrahamic_total_hits = 0
    monotheistic_deity_hits = 0
    ar_persian_deduction = 0.0

    # Full title & byline audit (leakage, script purity, encoding hygiene, editorial notes, Abrahamic, Trad-only)
    for fld_name, fld_val, src_fld in (
        ("title", title if isinstance(title, str) else "", src_title),
        ("byline", byline if isinstance(byline, str) else "", src_byline),
    ):
        fld_tag = fld_name.upper()
        fld_strip = fld_val.strip()
        if not fld_strip:
            continue

        if has_think_or_special_token(fld_strip):
            hard_errors.append(f"THINK_LEAK_IN_{fld_tag}")
        if STUB_OR_REFUSAL_RE.search(fld_strip):
            hard_errors.append(f"STUB_LEAK_IN_{fld_tag}")
        if PROMPT_META_LEAK_RE.search(fld_strip):
            hard_errors.append(f"PROMPT_META_LEAK_IN_{fld_tag}")
        preamble_re = TRANSLATOR_PREAMBLE_RE if fld_name == "title" else _BYLINE_PREAMBLE_RE
        if preamble_re.search(fld_strip) or TRANSLATOR_NOTE_LINE_RE.search(fld_strip):
            hard_errors.append(f"PREAMBLE_LEAK_IN_{fld_tag}")
        if (
            "注" not in src_fld
            and "註" not in src_fld
            and (
                UNSOLICITED_EDITORIAL_NOTE_RE.search(fld_strip)
                or _UNBRACKETED_EDITORIAL_NOTE_RE.search(fld_strip)
            )
        ):
            hard_errors.append(f"UNSOLICITED_EDITORIAL_NOTE_IN_{fld_tag}")

        # Hard markup / HTML / escape leaks
        if MARKDOWN_HEADING_RE.search(fld_strip):
            hard_errors.append(f"MARKDOWN_HEADING_IN_{fld_tag}")
        if CODE_FENCE_RE.search(fld_strip):
            hard_errors.append(f"CODE_FENCE_LEAK_IN_{fld_tag}")
        if MARKDOWN_LINK_RE.search(fld_strip):
            hard_errors.append(f"MARKDOWN_LINK_IN_{fld_tag}")
        if HTML_TAG_RE.search(fld_strip):
            hard_errors.append(f"HTML_TAG_LEAK_IN_{fld_tag}")
        if HTML_ENTITY_RE.search(fld_strip):
            hard_errors.append(f"HTML_ENTITY_LEAK_IN_{fld_tag}")
        if "\\" not in src_fld and LITERAL_JSON_ESCAPE_RE.search(fld_strip):
            hard_errors.append(f"LITERAL_JSON_ESCAPE_IN_{fld_tag}")

        # Soft inline markdown / backticks
        if "`" not in src_fld and not CODE_FENCE_RE.search(fld_strip) and INLINE_BACKTICK_RE.search(fld_strip):
            if markdown_deduction < 12.0:
                markdown_deduction = min(12.0, markdown_deduction + 2.0)
                warnings.append(f"INLINE_BACKTICK_IN_{fld_tag}")
        if MARKDOWN_EMPHASIS_RE.search(fld_strip) and markdown_deduction < 12.0:
            markdown_deduction = min(12.0, markdown_deduction + 2.0)
            warnings.append(f"MARKDOWN_EMPHASIS_IN_{fld_tag}")

        # Encoding & script hygiene (ALL 28 langs)
        if REPLACEMENT_CHAR_RE.search(fld_strip):
            hard_errors.append(f"ENCODING_REPLACEMENT_CHAR_IN_{fld_tag}")
        if PUA_CHAR_RE.search(fld_strip):
            hard_errors.append(f"PUA_CHAR_IN_{fld_tag}")
        if CBETA_GAIJI_RE.search(fld_strip):
            hard_errors.append(f"CBETA_GAIJI_LEAK_IN_{fld_tag}")
        if BIDI_OVERRIDE_RE.search(fld_strip):
            hard_errors.append(f"BIDI_OVERRIDE_IN_{fld_tag}")
        if expected_lang not in CJK_ALLOWED_LANGS and CJK_PUNCT_LEAK_RE.search(fld_strip):
            hard_errors.append(f"CJK_PUNCT_LEAK_IN_{fld_tag}")
        if expected_lang == "bo" and DEPRECATED_TIBETAN_NFC_RE.search(fld_strip):
            hard_errors.append(f"DEPRECATED_TIBETAN_NFC_IN_{fld_tag}")
        bad_meta_cp = find_foreign_script_codepoint(fld_strip, expected_lang)
        if bad_meta_cp is not None:
            hard_errors.append(f"FOREIGN_SCRIPT_CONTAM_IN_{fld_tag}: {bad_meta_cp}")
        if expected_lang == "ar" and AR_PERSIAN_URDU_RE.search(fld_strip):
            hard_errors.append(f"AR_PERSIAN_URDU_CHAR_IN_{fld_tag}")
        bad_meta_brahmic = find_invalid_brahmic_sequence(fld_strip, expected_lang)
        if bad_meta_brahmic is not None:
            hard_errors.append(f"INVALID_BRAHMIC_SEQ_IN_{fld_tag}: {bad_meta_brahmic}")
        meta_dup = find_meta_duplicate_token(fld_strip, expected_lang)
        if meta_dup is not None:
            hard_errors.append(f"META_DUPLICATE_TOKEN_IN_{fld_tag}: {meta_dup!r}")
        meta_num_err = check_canonical_numeral_parity(src_fld, fld_strip, expected_lang)
        if meta_num_err is not None:
            hard_errors.append(f"NUMERAL_PARITY_ERROR_IN_{fld_tag}: {meta_num_err}")

        # Zero-CJK in non-CJK & stray Latin in pure non-Latin (>=1 stray Latin char after benign CBETA/Roman exemptions)
        fld_cjk = count_cjk_chars(fld_strip)
        if expected_lang not in CJK_ALLOWED_LANGS and fld_cjk >= 1:
            hard_errors.append(f"CJK_LEAK_IN_{fld_tag}: cjk={fld_cjk}")
        if expected_lang in PURE_NON_LATIN_LANGS:
            src_fld_lat = count_stray_latin_in_nonlatin(src_fld)
            stray_lat = count_stray_latin_in_nonlatin(fld_strip)
            if (src_fld_lat == 0 and stray_lat >= 1) or (
                src_fld_lat > 0 and stray_lat >= max(4, src_fld_lat * 2 + 2)
            ):
                hard_errors.append(f"STRAY_LATIN_IN_NONLATIN_IN_{fld_tag}: latin={stray_lat}")

        # Target script family check on title & translated byline (benign CBETA/Roman stripped for pure non-Latin)
        fld_eff_letters, fld_ratio = _target_script_ratio_for_check(fld_strip, expected_lang, target_script_re)
        if (fld_name == "title" or count_cjk_chars(src_fld) >= 2) and fld_eff_letters >= 4:
            if fld_ratio < target_script_min_ratio:
                hard_errors.append(
                    f"TARGET_SCRIPT_MISMATCH_IN_{fld_tag}: lang={expected_lang} ratio={fld_ratio:.2f} < {target_script_min_ratio}"
                )

        # Repetition loop in title/byline
        rep_meta = detect_repetition_loop(fld_strip)
        if rep_meta:
            hard_errors.append(f"REPETITION_LOOP_IN_{fld_tag}: {rep_meta}")

        # Abrahamic terms in title/byline -> immediate HARD FAIL
        meta_abr_hits: list[str] = []
        for pat in ABRAHAMIC_PATTERNS.get(expected_lang, ()):
            meta_abr_hits.extend(pat.findall(fld_strip))
        if meta_abr_hits:
            hard_errors.append(f"ABRAHAMIC_TERM_IN_{fld_tag}: {meta_abr_hits[:3]}")

        # Severe doctrinal errors in title/byline -> immediate HARD FAIL
        for doc_tag, _is_hard_doc in _check_severe_doctrinal_errors(src_fld, fld_strip, expected_lang):
            hard_errors.append(f"{doc_tag}_IN_{fld_tag}")

        # `zh-modern` Traditional-only residue in title/byline
        if expected_lang == "zh-modern" and fld_cjk >= 1:
            meta_trad = sum(1 for ch in fld_strip if ch in TRADITIONAL_ONLY_CHARS)
            if meta_trad >= 1:
                if meta_trad >= 2 or (meta_trad / fld_cjk) > 0.05:
                    hard_errors.append(f"EXCESSIVE_TRADITIONAL_RESIDUE_IN_{fld_tag}: {meta_trad}/{fld_cjk}")
                else:
                    trad_deduction = min(10.0, trad_deduction + 3.0)
                    warnings.append(f"TRADITIONAL_RESIDUE_IN_{fld_tag}: {meta_trad}/{fld_cjk}")

    # Validate optional `dharaniPhonetics` schema & semantics when present (explicit null is forbidden by Contract 2)
    phonetics_deduction = 0.0
    if "dharaniPhonetics" in trans_data:
        dp_val = trans_data["dharaniPhonetics"]
        if not isinstance(dp_val, dict):
            hard_errors.append("INVALID_DHARANI_PHONETICS_TYPE")
        else:
            phonetics_deduction = validate_dharani_phonetics(
                dp_val, src_paras, expected_lang, hard_errors, warnings
            )

    # 2. Strict 1:1 paragraph length & kind alignment
    if len(trans_paras) != len(src_paras):
        hard_errors.append(
            f"PARAGRAPH_LENGTH_MISMATCH: translated={len(trans_paras)} != source={len(src_paras)}"
        )

    pair_count = min(len(trans_paras), len(src_paras))
    _, _, agg_hard_min, agg_hard_max = _length_bounds_for_aggregate(expected_lang)

    # Accumulators for scripture-wide checks & soft deductions
    total_non_pt_src_chars = 0
    total_non_pt_trans_chars = 0
    long_prose_total = 0
    long_prose_verbatim_echo = 0
    zh_prose_ge45_count = 0
    zh_semiclassical_paras = 0
    zh_semiclassical_total_hits = 0
    zh_semiclassical_deduction = 0.0
    zh_single_quote_deduction = 0.0
    all_prose_trans_parts: list[str] = []
    all_prose_src_parts: list[str] = []
    prose_seq_for_shift: list[tuple[str, str, bool]] = []
    prose_para_ratios: list[tuple[int, int, int, float]] = []
    length_outlier_deduction = 0.0
    flattened_gatha_deduction = 0.0
    dropped_note_deduction = 0.0
    truncation_soft_deduction = 0.0
    seam_soft_deduction = 0.0
    adjacent_dup_count = 0
    adjacent_dup_deduction = 0.0
    prev_prose_idx = -999
    prev_prose_s = ""
    prev_prose_t = ""
    dharani_count = 0
    passthrough_count = 0
    translated_count = 0

    for i in range(pair_count):
        tp = trans_paras[i]
        sp = src_paras[i]
        if (
            not isinstance(sp, (list, tuple))
            or len(sp) != 2
            or not isinstance(sp[0], str)
            or not isinstance(sp[1], str)
        ):
            hard_errors.append(f"INVALID_SOURCE_PARAGRAPH_TUPLE_AT_{i}")
            continue
        if (
            not isinstance(tp, (list, tuple))
            or len(tp) != 2
            or tp[0] not in ("h", "t", "d")
            or not isinstance(tp[1], str)
        ):
            hard_errors.append(f"INVALID_PARAGRAPH_TUPLE_AT_{i}")
            continue
        skind, stext = sp[0], sp[1]
        tkind, ttext = tp[0], tp[1]

        if tkind != skind:
            hard_errors.append(f"KIND_MISMATCH_AT_{i}: translated={tkind!r} != source={skind!r}")
            continue

        # 3. Unconditional byte-for-byte verbatim check for kind == 'd'
        if skind == "d":
            dharani_count += 1
            if ttext != stext:
                hard_errors.append(f"DHARANI_MUTATED_AT_{i}")
            continue

        # Check shared deterministic passthrough classification
        is_pt, pt_reason = is_verbatim_passthrough_paragraph(skind, stext)
        if is_pt:
            passthrough_count += 1
            if stext.strip() and not ttext.strip():
                hard_errors.append(f"EMPTY_PASSTHROUGH_AT_{i}({pt_reason})")
            if has_think_or_special_token(ttext):
                hard_errors.append(f"THINK_LEAK_AT_{i}")
            if STUB_OR_REFUSAL_RE.search(ttext):
                hard_errors.append(f"STUB_OR_REFUSAL_AT_{i}")
            if PROMPT_META_LEAK_RE.search(ttext):
                hard_errors.append(f"PROMPT_META_LEAK_AT_{i}")
            if BIDI_OVERRIDE_RE.search(ttext) and not BIDI_OVERRIDE_RE.search(stext):
                hard_errors.append(f"BIDI_OVERRIDE_AT_{i}")
            if REPLACEMENT_CHAR_RE.search(ttext) and not REPLACEMENT_CHAR_RE.search(stext):
                hard_errors.append(f"ENCODING_REPLACEMENT_CHAR_AT_{i}")
            if PUA_CHAR_RE.search(ttext) and not PUA_CHAR_RE.search(stext):
                hard_errors.append(f"PUA_CHAR_AT_{i}")
            if pt_reason in ("raw_latin_dharani", "unmarked_phonetic_dharani"):
                if ttext.strip() != stext.strip():
                    hard_errors.append(f"PASSTHROUGH_DHARANI_MUTATED_AT_{i}({pt_reason})")
            else:
                if TRANSLATOR_PREAMBLE_RE.search(ttext) or TRANSLATOR_NOTE_LINE_RE.search(ttext):
                    hard_errors.append(f"PREAMBLE_LEAK_AT_{i}")
                if MARKDOWN_HEADING_RE.search(ttext):
                    hard_errors.append(f"MARKDOWN_HEADING_AT_{i}")
                if CODE_FENCE_RE.search(ttext):
                    hard_errors.append(f"CODE_FENCE_LEAK_AT_{i}")
                if MARKDOWN_LINK_RE.search(ttext):
                    hard_errors.append(f"MARKDOWN_LINK_AT_{i}")
                if HTML_TAG_RE.search(ttext):
                    hard_errors.append(f"HTML_TAG_LEAK_AT_{i}")
                if HTML_ENTITY_RE.search(ttext) and not HTML_ENTITY_RE.search(stext):
                    hard_errors.append(f"HTML_ENTITY_LEAK_AT_{i}")
                if "\\" not in stext and LITERAL_JSON_ESCAPE_RE.search(ttext):
                    hard_errors.append(f"LITERAL_JSON_ESCAPE_AT_{i}")
                if CBETA_GAIJI_RE.search(ttext) and not CBETA_GAIJI_RE.search(stext):
                    hard_errors.append(f"CBETA_GAIJI_LEAK_AT_{i}")
                if foreign_script_re is not None and foreign_script_re.search(ttext) and not foreign_script_re.search(stext):
                    hard_errors.append(f"FOREIGN_SCRIPT_CONTAM_AT_{i}")
                rep_pt = detect_repetition_loop(ttext)
                if rep_pt:
                    hard_errors.append(f"REPETITION_LOOP_AT_{i}: {rep_pt}")
                if expected_lang not in CJK_ALLOWED_LANGS and count_cjk_chars(ttext) > count_cjk_chars(stext):
                    hard_errors.append(f"CJK_LEAK_AT_{i}: cjk={count_cjk_chars(ttext)}")
                for pat in ABRAHAMIC_SEVERE_PATTERNS.get(expected_lang, ()):
                    sev_pt = pat.findall(ttext)
                    if sev_pt:
                        hard_errors.append(f"ABRAHAMIC_SEVERE_AT_{i}: {sev_pt[:3]}")
                max_pt_len = max(80, len(stext.strip()) * 3)
                if len(ttext.strip()) > max_pt_len:
                    hard_errors.append(f"PASSTHROUGH_RUNAWAY_AT_{i}: {len(ttext.strip())} > {max_pt_len}")
            continue

        translated_count += 1
        s_strip = stext.strip()
        t_strip = ttext.strip()

        # 4. Zero empty / special tokens / stub / meta / preamble / markup / encoding / repetition / foreign script
        if not t_strip:
            hard_errors.append(f"EMPTY_TRANSLATION_AT_{i}")
            continue
        if has_think_or_special_token(t_strip):
            hard_errors.append(f"THINK_LEAK_AT_{i}")
        if STUB_OR_REFUSAL_RE.search(t_strip):
            hard_errors.append(f"STUB_OR_REFUSAL_AT_{i}")
        if PROMPT_META_LEAK_RE.search(t_strip):
            hard_errors.append(f"PROMPT_META_LEAK_AT_{i}")
        # Short in-paragraph CBETA translator colophons ending in `譯`/`译` use `_BYLINE_PREAMBLE_RE`
        is_colophon_para = len(s_strip) <= 35 and bool(_IN_PARA_COLOPHON_SRC_RE.search(s_strip))
        para_preamble_re = _BYLINE_PREAMBLE_RE if is_colophon_para else TRANSLATOR_PREAMBLE_RE
        if para_preamble_re.search(t_strip) or TRANSLATOR_NOTE_LINE_RE.search(t_strip):
            hard_errors.append(f"PREAMBLE_LEAK_AT_{i}")

        # Unsolicited editorial notes: ALWAYS forbidden on headings unless source has `注`/`註`;
        # on `kind == 't'` prose, gated on absence of `(`/`（` in source so translated CBETA inline notes pass.
        if skind == "h":
            if (
                "注" not in s_strip
                and "註" not in s_strip
                and (
                    UNSOLICITED_EDITORIAL_NOTE_RE.search(t_strip)
                    or _UNBRACKETED_EDITORIAL_NOTE_RE.search(t_strip)
                )
            ):
                hard_errors.append(f"UNSOLICITED_EDITORIAL_NOTE_AT_{i}")
        elif not any(ch in s_strip for ch in "()（）") and UNSOLICITED_EDITORIAL_NOTE_RE.search(t_strip):
            hard_errors.append(f"UNSOLICITED_EDITORIAL_NOTE_AT_{i}")

        # Hard markup / HTML / escape leaks
        if MARKDOWN_HEADING_RE.search(t_strip):
            hard_errors.append(f"MARKDOWN_HEADING_AT_{i}")
        if CODE_FENCE_RE.search(t_strip):
            hard_errors.append(f"CODE_FENCE_LEAK_AT_{i}")
        if MARKDOWN_LINK_RE.search(t_strip):
            hard_errors.append(f"MARKDOWN_LINK_AT_{i}")
        if HTML_TAG_RE.search(t_strip):
            hard_errors.append(f"HTML_TAG_LEAK_AT_{i}")
        if HTML_ENTITY_RE.search(t_strip):
            hard_errors.append(f"HTML_ENTITY_LEAK_AT_{i}")
        if "\\" not in s_strip and LITERAL_JSON_ESCAPE_RE.search(t_strip):
            hard_errors.append(f"LITERAL_JSON_ESCAPE_AT_{i}")

        # Soft inline formatting artifacts (shared 12.0 cap)
        if "`" not in s_strip and not CODE_FENCE_RE.search(t_strip) and INLINE_BACKTICK_RE.search(t_strip):
            if markdown_deduction < 12.0:
                markdown_deduction = min(12.0, markdown_deduction + 2.0)
                warnings.append(f"INLINE_BACKTICK_AT_{i}")
        if MARKDOWN_EMPHASIS_RE.search(t_strip) and markdown_deduction < 12.0:
            markdown_deduction = min(12.0, markdown_deduction + 2.0)
            warnings.append(f"MARKDOWN_EMPHASIS_AT_{i}")

        rep_hit = detect_repetition_loop(t_strip)
        if rep_hit:
            hard_errors.append(f"REPETITION_LOOP_AT_{i}: {rep_hit}")

        # Global encoding & script hygiene (ALL 28 langs)
        if REPLACEMENT_CHAR_RE.search(t_strip):
            hard_errors.append(f"ENCODING_REPLACEMENT_CHAR_AT_{i}")
        if PUA_CHAR_RE.search(t_strip):
            hard_errors.append(f"PUA_CHAR_AT_{i}")
        if CBETA_GAIJI_RE.search(t_strip):
            hard_errors.append(f"CBETA_GAIJI_LEAK_AT_{i}")
        if BIDI_OVERRIDE_RE.search(t_strip):
            hard_errors.append(f"BIDI_OVERRIDE_AT_{i}")
        if expected_lang not in CJK_ALLOWED_LANGS and CJK_PUNCT_LEAK_RE.search(t_strip):
            hard_errors.append(f"CJK_PUNCT_LEAK_AT_{i}")
        if expected_lang == "bo" and DEPRECATED_TIBETAN_NFC_RE.search(t_strip):
            hard_errors.append(f"DEPRECATED_TIBETAN_NFC_AT_{i}")
        bad_cp = find_foreign_script_codepoint(t_strip, expected_lang)
        if bad_cp is not None:
            hard_errors.append(f"FOREIGN_SCRIPT_CONTAM_AT_{i}: {bad_cp}")
        if expected_lang == "ar" and AR_PERSIAN_URDU_RE.search(t_strip):
            hard_errors.append(f"AR_PERSIAN_URDU_CHAR_AT_{i}")
        bad_para_brahmic = find_invalid_brahmic_sequence(t_strip, expected_lang)
        if bad_para_brahmic is not None:
            hard_errors.append(f"INVALID_BRAHMIC_SEQ_AT_{i}: {bad_para_brahmic}")
        para_num_err = check_canonical_numeral_parity(s_strip, t_strip, expected_lang)
        if para_num_err is not None:
            hard_errors.append(f"NUMERAL_PARITY_ERROR_AT_{i}: {para_num_err}")

        src_cjk = count_cjk_chars(s_strip)
        trans_cjk = count_cjk_chars(t_strip)
        all_letters = len(ANY_LETTER_RE.findall(t_strip))
        s_len = len(s_strip)
        t_len = len(t_strip)

        # 5. Per-paragraph zero-CJK, stray-Latin, Kana, and `zh-modern` echo/semi-classical/Trad checks
        if expected_lang not in CJK_ALLOWED_LANGS:
            if trans_cjk >= 1:
                hard_errors.append(f"CJK_LEAK_AT_{i}: cjk={trans_cjk}")
            if expected_lang in PURE_NON_LATIN_LANGS:
                src_lat = count_stray_latin_in_nonlatin(s_strip)
                stray_lat = count_stray_latin_in_nonlatin(t_strip)
                if (src_lat == 0 and stray_lat >= 1) or (
                    src_lat > 0 and stray_lat >= max(4, src_lat * 2 + 2)
                ):
                    hard_errors.append(f"STRAY_LATIN_IN_NONLATIN_AT_{i}: latin={stray_lat}")
            elif expected_lang != "en" and re.search(
                r"\b(?:World[- ]Honou?red\s+One|Thus\s+have\s+I\s+heard)\b",
                t_strip,
                re.I,
            ):
                hard_errors.append(f"PARA_EN_PHRASE_BLEED_AT_{i}")
        elif expected_lang == "ja":
            if skind == "t" and (s_len >= 25 or t_len >= 30):
                kana_cnt = len(KANA_RE.findall(t_strip))
                if (t_len >= 30 and kana_cnt < 3) or (s_len >= 25 and kana_cnt < 2):
                    hard_errors.append(f"JA_KANA_DEFICIT_AT_{i}: raw Chinese suspected")
        elif expected_lang == "zh-modern":
            if skind == "t" and s_len >= 40:
                s_fold = fold_zh_t2s_for_echo(s_strip)
                t_fold = fold_zh_t2s_for_echo(t_strip)
                if not _is_pure_buddha_homage_litany(s_fold):
                    long_prose_total += 1
                    exact_echo = (t_strip == s_strip) or (len(s_fold) >= 25 and t_fold == s_fold)
                    near_echo = (
                        len(s_fold) >= 35
                        and 0.85 <= (len(t_fold) / max(1, len(s_fold))) <= 1.15
                        and _zh_bigram_jaccard(s_fold, t_fold) >= 0.85
                    )
                    if exact_echo or near_echo:
                        long_prose_verbatim_echo += 1
                        hard_errors.append(f"VERBATIM_CLASSICAL_ECHO_AT_{i}")

            if skind == "t" and (s_len >= 30 or t_len >= 45):
                is_ge45 = s_len >= 45 or t_len >= 45
                if is_ge45:
                    zh_prose_ge45_count += 1
                semi_hits = ZH_SEMICLASSICAL_MARKER_RE.findall(t_strip)
                if (is_ge45 and len(semi_hits) >= 2) or (s_len >= 30 and len(semi_hits) >= 3):
                    if is_ge45:
                        zh_semiclassical_paras += 1
                        zh_semiclassical_total_hits += len(semi_hits)
                    if zh_semiclassical_deduction < 15.0:
                        delta = min(2.5, 15.0 - zh_semiclassical_deduction)
                        zh_semiclassical_deduction += delta
                        warnings.append(f"ZH_SEMICLASSICAL_AT_{i}: {semi_hits[:3]}")

            if skind in ("h", "t") and trans_cjk >= 1:
                para_trad_cnt = sum(1 for ch in t_strip if ch in TRADITIONAL_ONLY_CHARS)
                if para_trad_cnt >= 1:
                    para_trad_ratio = para_trad_cnt / trans_cjk
                    if skind == "t" and trans_cjk >= 25:
                        if para_trad_ratio > 0.12:
                            hard_errors.append(f"EXCESSIVE_TRADITIONAL_RESIDUE_AT_{i}: {para_trad_ratio:.3f} > 0.12")
                        elif para_trad_ratio > 0.03 and trad_deduction < 10.0:
                            delta = min(2.0, 10.0 - trad_deduction)
                            trad_deduction += delta
                            warnings.append(f"TRADITIONAL_RESIDUE_AT_{i}: {para_trad_ratio:.3f}")
                    else:
                        if para_trad_cnt >= 2 or para_trad_ratio > 0.05:
                            hard_errors.append(f"EXCESSIVE_TRADITIONAL_RESIDUE_AT_{i}: {para_trad_cnt}/{trans_cjk}")
                        elif trad_deduction < 10.0:
                            delta = min(2.0, 10.0 - trad_deduction)
                            trad_deduction += delta
                            warnings.append(f"TRADITIONAL_RESIDUE_AT_{i}: {para_trad_cnt}/{trans_cjk}")

            if ZH_STRAIGHT_SINGLE_QUOTE_RE.search(t_strip) and zh_single_quote_deduction < 4.0:
                zh_single_quote_deduction = min(4.0, zh_single_quote_deduction + 1.0)
                warnings.append(f"ZH_STRAIGHT_SINGLE_QUOTE_AT_{i}")
            if ZH_STRAIGHT_DOUBLE_QUOTE_RE.search(t_strip) and zh_single_quote_deduction < 4.0:
                zh_single_quote_deduction = min(4.0, zh_single_quote_deduction + 1.0)
                warnings.append(f"ZH_STRAIGHT_DOUBLE_QUOTE_AT_{i}")

        # 6. Per-paragraph target script Unicode family check (benign CBETA/Roman stripped for pure non-Latin)
        para_eff_letters, script_ratio = _target_script_ratio_for_check(t_strip, expected_lang, target_script_re)
        if src_cjk >= 4 and para_eff_letters >= 4:
            if script_ratio < target_script_min_ratio:
                hard_errors.append(
                    f"TARGET_SCRIPT_MISMATCH_AT_{i}: lang={expected_lang} ratio={script_ratio:.2f} < {target_script_min_ratio}"
                )

        # 7. Calibrated multi-tier length-ratio bounds (`skind == 'h'` or `s_len < 20` exempted from prose minima)
        if skind == "h" or s_len < 20:
            max_short = max(220, s_len * 18)
            if t_len > max_short:
                hard_errors.append(f"SHORT_HEADING_RUNAWAY_AT_{i}: {t_len} > {max_short}")
            if skind == "h" and s_len >= 12 and t_len < 2:
                hard_errors.append(f"SHORT_HEADING_TRUNCATED_AT_{i}: t_len={t_len} < 2")
        else:
            total_non_pt_src_chars += s_len
            total_non_pt_trans_chars += t_len
            ratio = t_len / max(1, s_len)
            if skind == "t" and s_len >= 24:
                prose_para_ratios.append((i, s_len, t_len, ratio))
            t_soft_min, t_soft_max, t_hard_min, t_hard_max = _length_bounds_for_tier(expected_lang, s_len)
            if ratio < t_hard_min or ratio > t_hard_max:
                hard_errors.append(
                    f"HARD_LENGTH_OUTLIER_AT_{i}: ratio={ratio:.2f} outside [{t_hard_min}, {t_hard_max}] (s_len={s_len})"
                )
            elif ratio < t_soft_min or ratio > t_soft_max:
                if length_outlier_deduction < 20.0:
                    delta = min(1.5, 20.0 - length_outlier_deduction)
                    length_outlier_deduction += delta
                    warnings.append(f"SOFT_LENGTH_OUTLIER_AT_{i}: ratio={ratio:.2f}")

        if skind == "t":
            all_prose_trans_parts.append(t_strip)
            all_prose_src_parts.append(s_strip)

            prev_sp = src_paras[i - 1] if i > 0 else None
            prev_src = (
                prev_sp[1]
                if isinstance(prev_sp, (list, tuple)) and len(prev_sp) == 2 and isinstance(prev_sp[1], str)
                else ""
            )
            is_gatha = is_gatha_paragraph(skind, s_strip, prev_text=prev_src)
            prose_seq_for_shift.append((s_strip, t_strip, is_gatha))

            # Per-paragraph language-switch detector (`len >= 80`)
            sw_hit = _check_per_para_lang_switch(t_strip, expected_lang, trans_cjk, all_letters)
            if sw_hit:
                if sw_hit.startswith("PARA_LANG_SWITCH_TO_EN"):
                    hard_errors.append(f"PARA_LANG_SWITCH_TO_EN_AT_{i}: {sw_hit}")
                elif sw_hit.startswith("JA_KANA_DEFICIT"):
                    hard_errors.append(f"JA_KANA_DEFICIT_AT_{i}: {sw_hit}")
                else:
                    hard_errors.append(f"PARA_LANG_SWITCH_AT_{i}: {sw_hit}")

            # Adjacent duplicate prose paragraph check (1 pair -> heavy -15.0 soft warning; >=2 pairs -> HARD FAIL)
            if prev_prose_idx == i - 1:
                nt_cur = _norm_trans_eq(t_strip)
                nt_prev = _norm_trans_eq(prev_prose_t)
                if len(nt_cur) >= 20 and nt_cur == nt_prev and _norm_src_eq(s_strip) != _norm_src_eq(prev_prose_s):
                    adjacent_dup_count += 1
                    if adjacent_dup_deduction < 15.0:
                        adjacent_dup_deduction = 15.0
                    warnings.append(f"ADJACENT_DUPLICATE_PARAGRAPH_AT_{i}: duplicates p[{i - 1}]")
            prev_prose_idx = i
            prev_prose_s = s_strip
            prev_prose_t = t_strip

            # Abrupt mid-sentence truncation check (28-script safe, non-gāthā prose)
            if not is_gatha:
                trunc_reason, trunc_is_hard = _check_abrupt_truncation(s_strip, t_strip, expected_lang, s_len)
                if trunc_reason:
                    if trunc_is_hard:
                        hard_errors.append(f"ABRUPT_TRUNCATION_AT_{i}: {trunc_reason}")
                    elif truncation_soft_deduction < 12.0:
                        delta = min(3.0, 12.0 - truncation_soft_deduction)
                        truncation_soft_deduction += delta
                        warnings.append(f"POSSIBLE_TRUNCATION_AT_{i}: {trunc_reason}")

                # Sub-chunk seam duplication detector (`s_len > 750`)
                if s_len > 750:
                    spans = split_long_paragraph_spans(s_strip)
                    seam_hit, seam_is_hard = detect_seam_duplication(s_strip, t_strip, expected_lang, spans)
                    if seam_hit:
                        if seam_is_hard:
                            hard_errors.append(f"SEAM_DUPLICATION_AT_{i}: {seam_hit}")
                        elif seam_soft_deduction < 12.0:
                            delta = min(4.0, 12.0 - seam_soft_deduction)
                            seam_soft_deduction += delta
                            warnings.append(f"SEAM_DUPLICATION_AT_{i}: {seam_hit}")

            # Soft check: flattened gāthā & verse line-count ratio (`s_len >= 20`)
            if s_len >= 20 and is_gatha:
                trans_lines = len([ln for ln in t_strip.splitlines() if ln.strip()])
                src_lines = count_gatha_verse_lines(s_strip)
                min_expected_lines = max(2, src_lines // 4) if src_lines >= 6 else 2
                if trans_lines < min_expected_lines:
                    if flattened_gatha_deduction < 12.0:
                        delta = min(3.0, 12.0 - flattened_gatha_deduction)
                        flattened_gatha_deduction += delta
                        warnings.append(f"FLATTENED_GATHA_AT_{i}: lines={trans_lines}/{src_lines}")

            # Soft check: balanced top-level inline-note count parity
            src_note_cnt = len(SUBSTANTIAL_INLINE_NOTE_RE.findall(s_strip))
            if src_note_cnt >= 1:
                trans_note_cnt = count_bracketed_notes(t_strip, min_inner_len=6)
                is_adj_merge = (
                    src_note_cnt == 2
                    and trans_note_cnt == 1
                    and bool(re.search(r"[)）]\s*[(（]", s_strip))
                )
                if not is_adj_merge and trans_note_cnt < src_note_cnt:
                    missing_n = src_note_cnt - trans_note_cnt
                    if dropped_note_deduction < 10.0:
                        delta = min(2.0 * missing_n, 10.0 - dropped_note_deduction)
                        dropped_note_deduction += delta
                        warnings.append(f"DROPPED_INLINE_NOTE_AT_{i}: {trans_note_cnt}/{src_note_cnt}")

        # Two-tier Abrahamic terminology guard + severe doctrinal errors
        for pat in ABRAHAMIC_SEVERE_PATTERNS.get(expected_lang, ()):
            sev_hits = pat.findall(t_strip)
            if sev_hits:
                hard_errors.append(f"ABRAHAMIC_SEVERE_AT_{i}: {sev_hits[:3]}")

        para_std_hits: list[str] = []
        for pat in ABRAHAMIC_STANDARD_PATTERNS.get(expected_lang, ()):
            para_std_hits.extend(pat.findall(t_strip))
        if para_std_hits:
            abrahamic_total_hits += len(para_std_hits)
            if abrahamic_deduction < 18.0:
                delta = min(3.0 * len(para_std_hits), 18.0 - abrahamic_deduction)
                abrahamic_deduction += delta
            warnings.append(f"ABRAHAMIC_TERM_AT_{i}: {para_std_hits[:3]}")

        deity_re = _MONOTHEISTIC_DEITY_RE_BY_LANG.get(expected_lang)
        if deity_re is not None:
            monotheistic_deity_hits += len(deity_re.findall(t_strip))

        for doc_tag, is_hard_doc in _check_severe_doctrinal_errors(s_strip, t_strip, expected_lang):
            if is_hard_doc:
                hard_errors.append(f"{doc_tag}_AT_{i}")
            else:
                abrahamic_total_hits += 1
                if abrahamic_deduction < 18.0:
                    abrahamic_deduction = min(18.0, abrahamic_deduction + 4.0)
                warnings.append(f"{doc_tag}_AT_{i}")

    # 8. Scripture-wide structural, aggregate, and language-identity checks
    if adjacent_dup_count >= 2:
        hard_errors.append(f"REPEATED_ADJACENT_DUPLICATE_PARAGRAPHS: pairs={adjacent_dup_count}")

    shift_hit = _detect_shifted_para_index(prose_seq_for_shift)
    if shift_hit:
        hard_errors.append(f"SHIFTED_PARA_INDEX_DETECTED: {shift_hit}")

    if abrahamic_total_hits >= 3 or monotheistic_deity_hits >= 2:
        hard_errors.append(
            f"REPEATED_ABRAHAMIC_DISTORTION: hits={abrahamic_total_hits} deity={monotheistic_deity_hits}"
        )

    joined_prose_trans = "\n".join(all_prose_trans_parts)
    joined_prose_src = "\n".join(all_prose_src_parts)

    # Aggregate length ratio check on substantial scriptures
    if total_non_pt_src_chars >= 120:
        agg_ratio = total_non_pt_trans_chars / max(1, total_non_pt_src_chars)
        if agg_ratio < agg_hard_min or agg_ratio > agg_hard_max:
            hard_errors.append(
                f"AGGREGATE_LENGTH_OUTLIER: ratio={agg_ratio:.2f} outside [{agg_hard_min}, {agg_hard_max}]"
            )

    # Per-scripture median-relative over-length context-bleed gate (catches merged/re-translated
    # previous paragraphs like Heart Sutra p[11] in th/si, T20n1077 p[9,14], T12n0389 p[15])
    if len(prose_para_ratios) >= 4:
        sorted_ratios = sorted(r for _, _, _, r in prose_para_ratios)
        med_r = sorted_ratios[len(sorted_ratios) // 2]
        if med_r > 0:
            for pidx, p_slen, p_tlen, p_ratio in prose_para_ratios:
                if p_tlen >= 250 and p_ratio > med_r * 2.25:
                    hard_errors.append(
                        f"CONTEXT_BLEED_OVERLENGTH_AT_{pidx}: ratio={p_ratio:.2f} > 2.25*med({med_r:.2f}) (s_len={p_slen}, t_len={p_tlen})"
                    )

    # Scripture-wide language-identity verification
    if joined_prose_trans:
        if expected_lang == "zh-modern":
            if long_prose_total >= 1 and (long_prose_verbatim_echo / long_prose_total) >= 0.50:
                hard_errors.append(
                    f"VERBATIM_CLASSICAL_ECHO: {long_prose_verbatim_echo}/{long_prose_total} long paras echo source"
                )
            if (
                zh_semiclassical_paras >= 3
                and (zh_semiclassical_paras / max(1, zh_prose_ge45_count)) >= 0.40
            ) or (
                zh_prose_ge45_count >= 2
                and zh_semiclassical_paras == zh_prose_ge45_count
                and zh_semiclassical_total_hits >= 6
            ):
                hard_errors.append(
                    f"ZH_SEMICLASSICAL_DOMINANT: {zh_semiclassical_paras}/{zh_prose_ge45_count} paras semi-classical (hits={zh_semiclassical_total_hits})"
                )
            total_cjk_trans = count_cjk_chars(joined_prose_trans)
            if total_cjk_trans >= 120:
                vern_chars = sum(len(m.group(0)) for m in ZH_MODERN_VERNACULAR_RE.finditer(joined_prose_trans))
                vern_density = vern_chars / max(1, total_cjk_trans)
                if vern_density < 0.025:
                    hard_errors.append(
                        f"LOW_VERNACULAR_DENSITY: {vern_density:.4f} < 0.025 (likely unadapted Classical Chinese)"
                    )
            if total_cjk_trans >= 30:
                trad_cnt = sum(1 for ch in joined_prose_trans if ch in TRADITIONAL_ONLY_CHARS)
                trad_ratio = trad_cnt / max(1, total_cjk_trans)
                if trad_ratio > 0.05:
                    hard_errors.append(f"EXCESSIVE_TRADITIONAL_RESIDUE: {trad_ratio:.3f} > 0.05")
                elif trad_ratio > 0.01:
                    target_trad_ded = min(10.0, 10.0 * (trad_ratio / 0.05))
                    if target_trad_ded > trad_deduction:
                        trad_deduction = target_trad_ded
                    warnings.append(f"TRADITIONAL_RESIDUE: {trad_ratio:.3f}")

        elif expected_lang == "ja":
            kana_n = len(KANA_RE.findall(joined_prose_trans))
            cjk_n = count_cjk_chars(joined_prose_trans)
            if (kana_n + cjk_n) >= 20 and (kana_n / max(1, kana_n + cjk_n)) < 0.20:
                hard_errors.append(f"JA_SCRIPTURE_KANA_TOO_LOW: {kana_n}/{kana_n + cjk_n}")

        elif expected_lang == "ko":
            hangul_n = len(HANGUL_RE.findall(joined_prose_trans))
            cjk_n = count_cjk_chars(joined_prose_trans)
            all_l = len(ANY_LETTER_RE.findall(joined_prose_trans))
            if all_l >= 20:
                if hangul_n / all_l < 0.60:
                    hard_errors.append(f"KO_HANGUL_RATIO_LOW: {hangul_n}/{all_l}")
                if cjk_n / all_l > 0.25:
                    hard_errors.append(f"KO_CJK_RATIO_HIGH: {cjk_n}/{all_l}")

        elif expected_lang == "vi":
            lat_n = count_latin_letters(joined_prose_trans)
            if lat_n >= 20:
                vi_diac = len(VI_DIACRITIC_RE.findall(joined_prose_trans))
                if vi_diac / lat_n < 0.05:
                    hard_errors.append(f"VI_DIACRITICS_TOO_LOW: {vi_diac}/{lat_n} < 5%")
            if lat_n >= 120:
                vi_distinct = len(_VI_DISTINCT_CHARS_RE.findall(joined_prose_trans))
                vi_stops = len(VI_STOPWORDS_RE.findall(joined_prose_trans))
                if vi_distinct == 0 and vi_stops < 3:
                    hard_errors.append(
                        f"VI_IDENTITY_MISMATCH: distinct_chars=0, stopwords={vi_stops} < 3"
                    )

        elif expected_lang == "uk":
            cyrl_n = len(CYRILLIC_RE.findall(joined_prose_trans))
            if cyrl_n >= 80:
                uk_n = len(UK_SPECIFIC_RE.findall(joined_prose_trans))
                ru_n = len(RU_NON_UK_LETTERS_RE.findall(joined_prose_trans))
                mn_n = len(MN_CYRL_SPECIAL_RE.findall(joined_prose_trans))
                if uk_n / cyrl_n < 0.01 or (ru_n >= 4 and ru_n > uk_n):
                    hard_errors.append(
                        f"UK_IDENTITY_MISSING: Ukrainian letters [іїєґ]={uk_n}/{cyrl_n}, ru={ru_n} (Russian suspected)"
                    )
                if mn_n >= 2:
                    hard_errors.append(f"UK_CONTAINS_MONGOLIAN_LETTERS: {mn_n}")

        elif expected_lang == "ru":
            cyrl_n = len(CYRILLIC_RE.findall(joined_prose_trans))
            if cyrl_n >= 80:
                uk_n = len(UK_SPECIFIC_RE.findall(joined_prose_trans))
                mn_n = len(MN_CYRL_SPECIAL_RE.findall(joined_prose_trans))
                if uk_n / cyrl_n > 0.03 or uk_n >= 4:
                    hard_errors.append(f"RU_CONTAINS_UKRAINIAN_DOMINANCE: {uk_n}/{cyrl_n}")
                if mn_n >= 2:
                    hard_errors.append(f"RU_CONTAINS_MONGOLIAN_LETTERS: {mn_n}")

        elif expected_lang == "mn":
            cyrl_n = len(CYRILLIC_RE.findall(joined_prose_trans))
            if cyrl_n >= 80:
                mn_l = len(MN_CYRL_SPECIAL_RE.findall(joined_prose_trans))
                mn_w = len(MN_WORD_RE.findall(joined_prose_trans))
                ru_w = len(RU_ONLY_WORDS_RE.findall(joined_prose_trans))
                uk_n = len(UK_SPECIFIC_RE.findall(joined_prose_trans))
                if not (mn_l >= 1 or mn_w >= 2):
                    hard_errors.append("MN_CYRILLIC_IDENTITY_MISSING: no Mongolian indicators (ө/ү/core words)")
                elif ru_w >= 6 and ru_w >= (mn_l + mn_w) * 2:
                    hard_errors.append(
                        f"MN_CONTAINS_RUSSIAN_DOMINANCE: ru_words={ru_w}, mn={mn_l}+{mn_w}"
                    )
                if uk_n >= 2:
                    hard_errors.append(f"MN_CONTAINS_UKRAINIAN_LETTERS: {uk_n}")

        elif expected_lang == "ne":
            dev_n = len(DEVANAGARI_RE.findall(joined_prose_trans))
            if dev_n >= 80:
                ne_hits = len(NE_STOPWORDS_RE.findall(joined_prose_trans))
                hi_only_hits = len(HI_ONLY_STOPWORDS_RE.findall(joined_prose_trans))
                skt_hits = len(SKT_IN_DEV_RE.findall(joined_prose_trans))
                ne_density = ne_hits * 1000.0 / max(1, dev_n)
                if (ne_hits == 0 and hi_only_hits >= 3) or (hi_only_hits >= 5 and hi_only_hits >= ne_hits * 3):
                    hard_errors.append(
                        f"NE_IDENTITY_MISMATCH: Hindi markers={hi_only_hits}, Nepali={ne_hits}"
                    )
                if (
                    (skt_hits >= 4 and (ne_hits == 0 or skt_hits * 3 >= ne_hits))
                    or (dev_n >= 500 and ne_density < 10.0 and skt_hits >= 2)
                    or (dev_n >= 300 and ne_hits == 0 and hi_only_hits == 0)
                ):
                    hard_errors.append(
                        f"NE_SANSKRIT_DRIFT: skt={skt_hits}, ne={ne_hits} ({ne_density:.1f}/1k)"
                    )

        elif expected_lang == "hi":
            dev_n = len(DEVANAGARI_RE.findall(joined_prose_trans))
            if dev_n >= 80:
                hi_hits = len(HI_ONLY_STOPWORDS_RE.findall(joined_prose_trans))
                ne_only_hits = len(NE_STOPWORDS_RE.findall(joined_prose_trans))
                skt_hits = len(SKT_IN_DEV_RE.findall(joined_prose_trans))
                hi_density = hi_hits * 1000.0 / max(1, dev_n)
                if (hi_hits == 0 and ne_only_hits >= 3) or (ne_only_hits >= 5 and ne_only_hits >= hi_hits * 3):
                    hard_errors.append(
                        f"HI_IDENTITY_MISMATCH: Nepali markers={ne_only_hits}, Hindi={hi_hits}"
                    )
                if (
                    (skt_hits >= 4 and (hi_hits == 0 or skt_hits * 3 >= hi_hits))
                    or (dev_n >= 500 and hi_density < 15.0 and skt_hits >= 2)
                    or (dev_n >= 300 and hi_hits == 0 and ne_only_hits == 0)
                ):
                    hard_errors.append(
                        f"HI_SANSKRIT_DRIFT: skt={skt_hits}, hi={hi_hits} ({hi_density:.1f}/1k)"
                    )

        elif expected_lang in LATIN_LANG_FINGERPRINTS:
            lat_n = count_latin_letters(joined_prose_trans)
            if lat_n >= 120:
                word_re, diac_re = LATIN_LANG_FINGERPRINTS[expected_lang]
                distinct_words = {m.group(0).lower() for m in word_re.finditer(joined_prose_trans)}
                diac_hits = len(diac_re.findall(joined_prose_trans)) if diac_re else 0
                score_signals = len(distinct_words) + (2 if diac_hits >= 3 else (1 if diac_hits >= 1 else 0))
                if score_signals < 3:
                    hard_errors.append(
                        f"LATIN_LANG_IDENTITY_MISMATCH: lang={expected_lang} signals={score_signals} < 3"
                    )

        # Confusable Latin-pair differentiation, target-vs-English bleed, & whole-sutra cross-Latin peer check
        if expected_lang in _NON_EN_LATIN_LANGS:
            lat_n = count_latin_letters(joined_prose_trans)
            if lat_n >= 120:
                en_tokens = len(EN_EXCLUSIVE_STOPWORDS_RE.findall(joined_prose_trans))
                tgt_re = VI_STOPWORDS_RE if expected_lang == "vi" else LATIN_LANG_FINGERPRINTS[expected_lang][0]
                tgt_tokens = len(tgt_re.findall(joined_prose_trans))
                if (en_tokens >= 6 and en_tokens >= tgt_tokens) or (
                    en_tokens >= 8 and (en_tokens / max(1, en_tokens + tgt_tokens)) > 0.25
                ):
                    hard_errors.append(
                        f"ENGLISH_BLEED_IN_{expected_lang.upper()}: en={en_tokens}, tgt={tgt_tokens}"
                    )

                if expected_lang in ("es", "pt"):
                    es_score = len(ES_EXCLUSIVE_WORDS_RE.findall(joined_prose_trans)) + 2 * len(
                        ES_EXCLUSIVE_CHARS_RE.findall(joined_prose_trans)
                    )
                    pt_score = len(PT_EXCLUSIVE_WORDS_RE.findall(joined_prose_trans)) + 2 * len(
                        PT_EXCLUSIVE_CHARS_RE.findall(joined_prose_trans)
                    )
                    if expected_lang == "es" and pt_score >= 4 and pt_score > es_score * 1.5:
                        hard_errors.append(f"ES_PT_LANG_CONFUSION: expected=es pt={pt_score} > es={es_score}")
                    elif expected_lang == "pt" and es_score >= 4 and es_score > pt_score * 1.5:
                        hard_errors.append(f"ES_PT_LANG_CONFUSION: expected=pt es={es_score} > pt={pt_score}")

                if expected_lang in ("id", "ms"):
                    id_hits = len(ID_EXCLUSIVE_RE.findall(joined_prose_trans))
                    ms_hits = len(MS_EXCLUSIVE_RE.findall(joined_prose_trans))
                    if expected_lang == "id" and ms_hits >= 3 and ms_hits > id_hits * 2:
                        hard_errors.append(f"ID_MS_LANG_CONFUSION: expected=id ms={ms_hits} > id={id_hits}")
                    elif expected_lang == "ms" and id_hits >= 3 and id_hits > ms_hits * 2:
                        hard_errors.append(f"ID_MS_LANG_CONFUSION: expected=ms id={id_hits} > ms={ms_hits}")

                # Symmetric whole-sutra cross-Latin peer-dominance check (catches <80c-per-para swapped sutras)
                own_peer_hits = len(_LATIN_SWITCH_PEER_RES[expected_lang].findall(joined_prose_trans))
                for peer_lg, peer_re in _LATIN_SWITCH_PEER_RES.items():
                    if peer_lg == expected_lang or {expected_lang, peer_lg} in ({"es", "pt"}, {"id", "ms"}):
                        continue
                    peer_matches = [m.group(0).lower() for m in peer_re.finditer(joined_prose_trans)]
                    if len(peer_matches) >= 5 and len(set(peer_matches)) >= 4 and len(peer_matches) > own_peer_hits * 2:
                        hard_errors.append(
                            f"LATIN_LANG_PEER_MISMATCH: expected={expected_lang} matched={peer_lg} "
                            f"peer={len(peer_matches)} own={own_peer_hits}"
                        )
                        break
        elif expected_lang == "en":
            lat_n = count_latin_letters(joined_prose_trans)
            if lat_n >= 120:
                en_hits = len(EN_EXCLUSIVE_STOPWORDS_RE.findall(joined_prose_trans))
                for peer_lg, peer_re in _EN_SWITCH_PEER_RES:
                    peer_matches = [m.group(0).lower() for m in peer_re.finditer(joined_prose_trans)]
                    if len(peer_matches) >= 5 and len(set(peer_matches)) >= 4 and len(peer_matches) > en_hits * 2:
                        hard_errors.append(
                            f"LATIN_LANG_PEER_MISMATCH: expected=en matched={peer_lg} "
                            f"peer={len(peer_matches)} own={en_hits}"
                        )
                        break

        # Soft deduction: English missing IAST diacritics when source contains major Indic terms
        if expected_lang == "en" and MAJOR_INDIC_TERM_SRC_RE.search(joined_prose_src):
            if not IAST_DIACRITIC_RE.search(joined_prose_trans):
                score -= 5.0
                warnings.append("EN_MISSING_IAST_DIACRITICS")

    # Apply soft deductions
    score -= length_outlier_deduction
    score -= flattened_gatha_deduction
    score -= abrahamic_deduction
    score -= dropped_note_deduction
    score -= markdown_deduction
    score -= trad_deduction
    score -= zh_semiclassical_deduction
    score -= zh_single_quote_deduction
    score -= truncation_soft_deduction
    score -= seam_soft_deduction
    score -= adjacent_dup_deduction
    score -= phonetics_deduction
    score -= ar_persian_deduction

    qa_score = round(max(0.0, min(100.0, score)), 1)
    if hard_errors:
        qa_score = min(qa_score, 49.0)

    status = "PASS" if (not hard_errors and qa_score >= min_score) else "FAIL"
    return {
        "id": expected_canon_id,
        "lang": expected_lang,
        "status": status,
        "qaScore": qa_score,
        "hardErrors": hard_errors,
        "warnings": warnings,
        "stats": {
            "paragraphs": len(src_paras),
            "dharaniBlocks": dharani_count,
            "passthroughBlocks": passthrough_count,
            "translatedBlocks": translated_count,
        },
    }


def verify_manifest_and_layout(
    translations_dir: pathlib.Path,
    disk_pairs: set[tuple[str, str]],
) -> list[str]:
    """
    Audit Contract 2 `manifest.json.gz` schema + strict 1:1 bijection with on-disk
    `<lang>/<col>/<canonId>.json.gz` files, plus layout cleanliness checks.
    """
    errors: list[str] = []

    if (translations_dir / "translations").exists():
        errors.append("NESTED_TRANSLATIONS_DIR_FORBIDDEN")

    # Scan for symlinks, temp files, or stray non-.json.gz files
    for root_str, dirnames, filenames in os.walk(translations_dir, followlinks=False):
        root_p = pathlib.Path(root_str)
        for dname in dirnames:
            dp = root_p / dname
            if dp.is_symlink():
                errors.append(f"SYMLINK_DIR_FORBIDDEN: {dp.relative_to(translations_dir)}")
        for fname in filenames:
            fp = root_p / fname
            rel = fp.relative_to(translations_dir).as_posix()
            if fp.is_symlink():
                errors.append(f"SYMLINK_FILE_FORBIDDEN: {rel}")
                continue
            if rel == "manifest.json.gz":
                continue
            parts = rel.split("/")
            if len(parts) != 3 or not fname.endswith(".json.gz"):
                errors.append(f"STRAY_OR_MALFORMED_FILE: {rel}")
                continue
            lang, col, base = parts
            cid = base[: -len(".json.gz")]
            if lang not in STATIC_DB_LANG_SET:
                errors.append(f"INVALID_LANG_DIR: {rel}")
            m = STRICT_CBETA_CANON_ID_RE.match(cid)
            if not m or m.group(1) != col:
                errors.append(f"INVALID_CANON_PATH: {rel}")

    manifest_path = translations_dir / "manifest.json.gz"
    if not manifest_path.is_file():
        errors.append("MISSING_MANIFEST_JSON_GZ")
        return errors

    manifest, load_err = load_gzip_json_object(manifest_path)
    if load_err or manifest is None:
        errors.append(f"MANIFEST_LOAD_ERROR: {load_err}")
        return errors

    ver = manifest.get("version")
    if not isinstance(ver, str) or not ver.strip():
        errors.append("MANIFEST_INVALID_VERSION")

    gen_at = manifest.get("generatedAt")
    if not isinstance(gen_at, str) or not ISO_UTC_RE.match(gen_at):
        errors.append("MANIFEST_INVALID_GENERATED_AT")

    models = manifest.get("models")
    if not isinstance(models, dict) or not models:
        errors.append("MANIFEST_INVALID_MODELS")
    else:
        for mk, mv in models.items():
            if not isinstance(mk, str) or not isinstance(mv, str) or not mv.strip():
                errors.append(f"MANIFEST_INVALID_MODEL_ENTRY: {mk!r}={mv!r}")

    languages = manifest.get("languages")
    seen_manifest_langs: set[str] = set()
    manifest_langs_has_dup = False
    manifest_langs_has_non_str = False
    if not isinstance(languages, list):
        errors.append("MANIFEST_INVALID_LANGUAGES")
    else:
        for lc in languages:
            if not isinstance(lc, str):
                manifest_langs_has_non_str = True
                errors.append(f"MANIFEST_DISALLOWED_LANG: {lc!r}")
                continue
            if lc not in STATIC_DB_LANG_SET:
                errors.append(f"MANIFEST_DISALLOWED_LANG: {lc!r}")
            if lc in seen_manifest_langs:
                manifest_langs_has_dup = True
            else:
                seen_manifest_langs.add(lc)

    scriptures = manifest.get("scriptures")
    if not isinstance(scriptures, dict):
        errors.append("MANIFEST_INVALID_SCRIPTURES")
        scriptures = {}

    manifest_pairs: set[tuple[str, str]] = set()
    langs_from_scriptures: set[str] = set()
    expected_counts: dict[str, int] = {}

    for cid, langs in scriptures.items():
        if not isinstance(cid, str) or not STRICT_CBETA_CANON_ID_RE.match(cid):
            errors.append(f"MANIFEST_INVALID_SCRIPTURE_KEY: {cid!r} (must be bare CBETA canonId)")
            continue
        if not isinstance(langs, list) or not langs:
            errors.append(f"MANIFEST_EMPTY_LANGS_FOR_{cid}")
            continue
        seen_cid_langs: set[str] = set()
        has_dup_cid_lang = False
        for lc in langs:
            if not isinstance(lc, str) or lc not in STATIC_DB_LANG_SET:
                errors.append(f"MANIFEST_INVALID_LANG_FOR_{cid}: {lc!r}")
                continue
            if lc in seen_cid_langs:
                has_dup_cid_lang = True
                continue
            seen_cid_langs.add(lc)
            manifest_pairs.add((lc, cid))
            langs_from_scriptures.add(lc)
            expected_counts[lc] = expected_counts.get(lc, 0) + 1
        if has_dup_cid_lang:
            errors.append(f"MANIFEST_DUPLICATE_LANGS_FOR_{cid}")

    # Strict 1:1 bijection between disk files and manifest.scriptures
    missing_from_manifest = sorted(disk_pairs - manifest_pairs)
    dangling_in_manifest = sorted(manifest_pairs - disk_pairs)
    if missing_from_manifest:
        errors.append(f"ORPHAN_DISK_FILES_NOT_IN_MANIFEST: {missing_from_manifest[:10]}")
    if dangling_in_manifest:
        errors.append(f"DANGLING_MANIFEST_ENTRIES_MISSING_ON_DISK: {dangling_in_manifest[:10]}")

    if seen_manifest_langs != langs_from_scriptures or manifest_langs_has_dup or manifest_langs_has_non_str:
        errors.append(
            f"MANIFEST_LANGUAGES_MISMATCH: manifest={sorted(seen_manifest_langs)} != actual={sorted(langs_from_scriptures)}"
        )

    counts = manifest.get("counts")
    if not isinstance(counts, dict):
        errors.append("MANIFEST_INVALID_COUNTS")
    else:
        for lc, exp_n in expected_counts.items():
            got = counts.get(lc)
            if isinstance(got, bool) or not isinstance(got, int) or got != exp_n:
                errors.append(f"MANIFEST_COUNT_MISMATCH_FOR_{lc}: manifest={got!r} != actual={exp_n}")
        for lc in counts:
            if lc not in expected_counts:
                errors.append(f"MANIFEST_EXTRA_COUNT_KEY: {lc!r}")

    return errors


def verify_translations_directory(
    translations_dir: pathlib.Path,
    cbeta_dir: pathlib.Path,
    min_score: float = 75.0,
    strict_manifest: bool = True,
    write_scores: bool = False,
) -> dict[str, Any]:
    """
    Run full deterministic QA audit across all `<lang>/<col>/<canonId>.json.gz` files in
    `translations_dir` against CBETA sources in `cbeta_dir`.
    """
    if not translations_dir.is_dir():
        raise FileNotFoundError(f"Translations directory does not exist: {translations_dir}")
    if not cbeta_dir.is_dir():
        raise FileNotFoundError(f"CBETA directory does not exist: {cbeta_dir}")

    disk_files: list[tuple[str, str, str, pathlib.Path]] = []
    disk_pairs: set[tuple[str, str]] = set()

    for fp in sorted(translations_dir.rglob("*.json.gz")):
        if fp.is_symlink():
            continue
        rel = fp.relative_to(translations_dir).as_posix()
        if rel == "manifest.json.gz":
            continue
        parts = rel.split("/")
        if len(parts) != 3:
            continue
        lang, col, fname = parts
        cid = fname[: -len(".json.gz")]
        disk_files.append((lang, col, cid, fp))
        disk_pairs.add((lang, cid))

    manifest_errors: list[str] = []
    if strict_manifest:
        manifest_errors = verify_manifest_and_layout(translations_dir, disk_pairs)

    src_cache: dict[str, dict[str, Any] | None] = {}
    results: list[dict[str, Any]] = []
    passed = 0
    failed = 0
    scores: list[float] = []

    for lang, col, cid, fp in disk_files:
        tdata, load_err = load_gzip_json_object(fp)
        if load_err or tdata is None:
            failed += 1
            results.append(
                {
                    "id": cid,
                    "lang": lang,
                    "file": str(fp),
                    "status": "FAIL",
                    "qaScore": 0.0,
                    "hardErrors": [load_err or "LOAD_FAILED"],
                    "warnings": [],
                    "stats": {},
                }
            )
            continue

        if cid not in src_cache:
            m = STRICT_CBETA_CANON_ID_RE.match(cid)
            src_col = m.group(1) if m else col
            src_fp = cbeta_dir / src_col / f"{cid}.json.gz"
            if src_fp.is_file():
                sdata, serr = load_gzip_json_object(src_fp, max_bytes=None, reject_duplicate_keys=False)
                src_cache[cid] = sdata if serr is None else None
            else:
                src_cache[cid] = None

        sdata = src_cache[cid]
        if sdata is None:
            failed += 1
            results.append(
                {
                    "id": cid,
                    "lang": lang,
                    "file": str(fp),
                    "status": "FAIL",
                    "qaScore": 0.0,
                    "hardErrors": [f"MISSING_CBETA_SOURCE: {cid}"],
                    "warnings": [],
                    "stats": {},
                }
            )
            continue

        res = verify_single_translation(
            trans_data=tdata,
            src_data=sdata,
            expected_lang=lang,
            expected_canon_id=cid,
            expected_col=col,
            min_score=min_score,
        )
        res["file"] = str(fp)
        results.append(res)
        scores.append(res["qaScore"])
        if res["status"] == "PASS":
            passed += 1
            if write_scores and tdata.get("qaScore") != res["qaScore"]:
                tdata["qaScore"] = res["qaScore"]
                tmp_fp = fp.with_name(f".{fp.name}.tmp.{os.getpid()}")
                with gzip.open(tmp_fp, "wt", encoding="utf-8", compresslevel=6) as out_fh:
                    json.dump(tdata, out_fh, ensure_ascii=False, separators=(",", ":"))
                os.replace(tmp_fp, fp)
        else:
            failed += 1

    if not disk_files:
        manifest_errors.append("NO_TRANSLATION_FILES_FOUND")

    overall_pass = (failed == 0) and (len(manifest_errors) == 0) and (len(disk_files) > 0)
    avg_score = round(sum(scores) / len(scores), 2) if scores else 0.0

    return {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "translationsDir": str(translations_dir),
        "cbetaDir": str(cbeta_dir),
        "strictManifest": strict_manifest,
        "minScore": min_score,
        "overallStatus": "PASS" if overall_pass else "FAIL",
        "totalFiles": len(disk_files),
        "passedFiles": passed,
        "failedFiles": failed,
        "averageQaScore": avg_score,
        "manifestErrors": manifest_errors,
        "results": results,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Hardened Heirloom Academic QA & Contract 2/2B Verification for Scripture Translations."
    )
    parser.add_argument(
        "--translations-dir",
        type=pathlib.Path,
        required=True,
        help="Directory containing manifest.json.gz and <lang>/<col>/<canonId>.json.gz",
    )
    parser.add_argument(
        "--cbeta-dir",
        type=pathlib.Path,
        default=pathlib.Path("/home/antigravity/.cache/sarva-canon/canon/cbeta"),
        help="Local CBETA cbeta/ directory containing <col>/<canonId>.json.gz",
    )
    parser.add_argument(
        "--min-score",
        type=float,
        default=75.0,
        help="Minimum passing qaScore (0–100, default: 75.0)",
    )
    parser.add_argument(
        "--no-manifest",
        action="store_true",
        help="Skip manifest.json.gz bijection verification (default: strict manifest enabled)",
    )
    parser.add_argument(
        "--write-scores",
        action="store_true",
        help="Persist computed qaScore back into each passing .json.gz file atomically",
    )
    parser.add_argument(
        "--report-json",
        type=pathlib.Path,
        default=None,
        help="Optional path to write full JSON QA audit report",
    )
    args = parser.parse_args(argv)
    if not math.isfinite(args.min_score) or args.min_score < 0.0 or args.min_score > 100.0:
        parser.error(f"--min-score must be a finite number in [0, 100], got {args.min_score!r}")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    report = verify_translations_directory(
        translations_dir=args.translations_dir.expanduser().resolve(),
        cbeta_dir=args.cbeta_dir.expanduser().resolve(),
        min_score=args.min_score,
        strict_manifest=not args.no_manifest,
        write_scores=args.write_scores,
    )

    if args.report_json is not None:
        rp = args.report_json.expanduser().resolve()
        rp.parent.mkdir(parents=True, exist_ok=True)
        tmp_rp = rp.with_name(f".{rp.name}.tmp")
        tmp_rp.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp_rp, rp)

    print(
        f"[verify_translations_qa] status={report['overallStatus']} | "
        f"passed={report['passedFiles']}/{report['totalFiles']} | "
        f"failed={report['failedFiles']} | "
        f"avgQaScore={report['averageQaScore']} | "
        f"manifestErrors={len(report['manifestErrors'])}"
    )
    for err in report["manifestErrors"][:20]:
        print(f"  [MANIFEST FAIL] {err}", file=sys.stderr)
    for res in report["results"]:
        if res["status"] != "PASS":
            print(
                f"  [FILE FAIL] {res['lang']}/{res['id']} score={res['qaScore']} "
                f"errors={res['hardErrors'][:5]}",
                file=sys.stderr,
            )
    return 0 if report["overallStatus"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
