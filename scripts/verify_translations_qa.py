#!/usr/bin/env python3
"""
scripts/verify_translations_qa.py

Deterministic Academic Quality Assurance & Contract 2/4 Verification Engine for Milestone M3
(Offline Batch-Translated Static Scripture Database: 白话文 + 27 World Languages).

Verifies:
  1. Contract 2 schema & filename integrity (`id`, `lang`, `col`, `title`, non-null `byline`,
     `model`, `standard == "academic-v1"`, ISO-8601 `generatedAt`, finite `qaScore` in `[0, 100]`,
     zero dangerous keys `__proto__` / `constructor` / `prototype`).
  2. Strict 1:1 `paraIndex` length & `kind` alignment against local CBETA source `.json.gz`.
  3. 100% byte-for-byte verbatim equality for every `kind === 'd'` dhāraṇī paragraph, plus
     passthrough exemption for `catalog_ref`, `punctuation_only`, `raw_latin_dharani`, and
     `unmarked_phonetic_dharani`.
  4. Zero `<think>` / `<|thought|>` / stub / refusal / JSON-wrapper leakage & zero empty paragraphs.
  5. Echo & source-language leakage guard (non-CJK langs, `ja` Kana density, `ko` Hangul ratio,
     `zh-modern` verbatim echo / vernacular density / Traditional residue).
  6. Target script Unicode family & language-identity checks across ALL 28 static-DB languages
     (`mn` Cyrillic, `uk` vs `ru`, `ne` vs `hi`, `ar` RTL + zero bidi overrides, `vi` diacritics,
     Western/SE-Asian language-specific stopword sanity).
  7. Short-heading-safe length-ratio bounds (`kind == 'h'` or `< 25` chars exempted from prose minima).
  8. Soft academic deductions & `qaScore` (0–100): length outliers, flattened gāthā, word-boundary
     Abrahamic distortion linter (case-sensitive `God`), Traditional residue, dropped inline notes,
     missing English IAST diacritics.
  9. Strict `manifest.json.gz` bijection audit (`--strict-manifest` default True).

Pure Python 3.12 stdlib ONLY (runs offline in `/opt/pipx/bin/pytest`).
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import pathlib
import re
import sys
import time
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

STRICT_CBETA_CANON_ID_RE = re.compile(r"^([A-Z]{1,3})(\d{2,3})n([A-Za-z]?\d{3,4}[A-Za-z]?)$")
ISO_UTC_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$")
DANGEROUS_KEYS: frozenset[str] = frozenset({"__proto__", "constructor", "prototype"})

# ==============================================================================
# 2. Shared Deterministic Passthrough & Gāthā Classifiers (Parity w/ Corpus Prep)
# ==============================================================================

CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ebef]")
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


# ==============================================================================
# 3. QA Detection Regexes, Unicode Script Families & Language Identity Tables
# ==============================================================================

THINK_OR_SPECIAL_TOKEN_RE = re.compile(
    r"</?think\b|<\|thought\|>|<\|/thought\|>|<\|im_start\|>|<\|im_end\|>|<\|endoftext\|>|<\|hy_Assistant\|>",
    re.I,
)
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
BIDI_OVERRIDE_RE = re.compile(r"[\u202a-\u202e\u2066-\u2069]")
PROMPT_META_LEAK_RE = re.compile(
    r"Эрдэмтэн\s+Загварын\s+Гарчиг"
    r"|Render\s+as\s+a\s+concise\s+academic\s+title"
    r"|Whole-Scripture\s+Context\s*&\s*Unified\s+Glossary"
    r"|DO\s+NOT\s+translate\s+this\s+(?:header|context)",
    re.I,
)
MARKDOWN_EMPHASIS_RE = re.compile(r"(?:\*\*[^*\n]{1,180}\*\*|(?<!\*)\*[^*\n]{1,180}\*(?!\*))")


def detect_repetition_loop(text: str) -> str | None:
    """O(N) detector for degenerate LLM token repetition loops (5+ consecutive repeats of a 6-48 char span)."""
    s = (text or "").strip()
    n = len(s)
    if n < 40:
        return None
    seen_pos: dict[str, int] = {}
    for i in range(0, n - 24):
        key = s[i : i + 6]
        if not key.strip():
            continue
        prev = seen_pos.get(key)
        seen_pos[key] = i
        if prev is not None:
            period = i - prev
            if 6 <= period <= 48:
                unit = s[prev:i]
                if not unit.strip():
                    continue
                reps = 1
                pos = i
                while pos + period <= n and s[pos : pos + period] == unit:
                    reps += 1
                    pos += period
                if reps >= 5 and reps * period >= 40:
                    return f"{reps}x({unit[:18]})"
    return None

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
    _lg: re.compile("[" + "".join(rng for blk, rng in _UNRELATED_INDIC_BLOCKS.items() if blk != _OWN_INDIC_BLOCK.get(_lg)) + "]")
    for _lg in STATIC_DB_LANG_CODES
}

# Letter-counting regex across all target scripts (excludes digits & punctuation)
ANY_LETTER_RE = re.compile(
    r"[A-Za-z\u00c0-\u024f\u1e00-\u1eff"
    r"\u0400-\u04ff"
    r"\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff"
    r"\u0900-\u097f"
    r"\u0b80-\u0bff"
    r"\u0d80-\u0dff"
    r"\u0e00-\u0e7f"
    r"\u0e80-\u0eff"
    r"\u0f00-\u0fff"
    r"\u1000-\u109f\uaa60-\uaa7f"
    r"\u1780-\u17ff\u19e0-\u19ff"
    r"\u3040-\u309f\u30a0-\u30ff"
    r"\uac00-\ud7af\u1100-\u11ff\u3130-\u318f"
    r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ebef]"
)

KANA_RE = re.compile(r"[\u3040-\u309f\u30a0-\u30ff]")
HANGUL_RE = re.compile(r"[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]")
CYRILLIC_RE = re.compile(r"[\u0400-\u04ff]")
UK_SPECIFIC_RE = re.compile(r"[іїєґІЇЄҐ]")
MN_CYRL_SPECIAL_RE = re.compile(r"[өүӨҮ]")
MN_WORD_RE = re.compile(
    r"(?<!\w)(?:нь|ба|бол|бүх|энэ|тэр|бурхан|бодьсадва|тарни|буян|хэмээн|тул|мөн|гэгээрэл|амьтан|бөгөөд|хэрэв|тиймээс|түүний)(?!\w)",
    re.I,
)
VI_DIACRITIC_RE = re.compile(
    r"[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]"
)
DEVANAGARI_RE = re.compile(r"[\u0900-\u097f]")
NE_STOPWORDS_RE = re.compile(r"(?:छ|छन्|पनि|गर्ने|हुने|र|मा|लाई|बाट|को|का|की|तथा|यदि|भने|गरेमा|हुन्छ|गर्दछ)")
HI_STOPWORDS_RE = re.compile(r"(?:है|हैं|में|और|का|के|की|को|से|पर|ने|यह|वह|यदि|तो|द्वारा|होता|करते)")

TARGET_SCRIPT_PATTERNS: dict[str, tuple[re.Pattern[str], float]] = {
    "zh-modern": (CJK_CHAR_RE, 0.70),
    "ja": (re.compile(r"[\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff]"), 0.65),
    "ko": (HANGUL_RE, 0.60),
    "vi": (LATIN_LETTER_RE, 0.75),
    "th": (re.compile(r"[\u0e00-\u0e7f]"), 0.60),
    "bo": (re.compile(r"[\u0f00-\u0fff]"), 0.60),
    "my": (re.compile(r"[\u1000-\u109f\uaa60-\uaa7f]"), 0.60),
    "si": (re.compile(r"[\u0d80-\u0dff]"), 0.60),
    "km": (re.compile(r"[\u1780-\u17ff\u19e0-\u19ff]"), 0.60),
    "lo": (re.compile(r"[\u0e80-\u0eff]"), 0.60),
    "hi": (DEVANAGARI_RE, 0.60),
    "ne": (DEVANAGARI_RE, 0.60),
    "ta": (re.compile(r"[\u0b80-\u0bff]"), 0.60),
    "mn": (CYRILLIC_RE, 0.65),
    "ru": (CYRILLIC_RE, 0.65),
    "uk": (CYRILLIC_RE, 0.65),
    "ar": (re.compile(r"[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]"), 0.60),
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
# (prevents English accidentally stored under fr/de/es/pt/it/id/ms/nl/pl/tr!).
LATIN_LANG_FINGERPRINTS: dict[str, tuple[re.Pattern[str], re.Pattern[str] | None]] = {
    "en": (
        re.compile(r"\b(?:the|and|of|that|with|from|this|shall|will|all|who|have|their|upon|beings|thus|heard|blessed)\b", re.I),
        None,
    ),
    "fr": (
        re.compile(r"\b(?:les|des|une|dans|pour|avec|qui|que|sur|par|est|sont|tous|toutes|être|êtres|ainsi|cette|ceux|lorsque)\b", re.I),
        re.compile(r"[éèêëàâùûçœîïô]"),
    ),
    "de": (
        re.compile(r"\b(?:der|die|das|und|den|dem|des|ein|eine|einer|nicht|mit|von|für|auf|ist|sind|alle|wesen|wenn|durch|wird|werden)\b", re.I),
        re.compile(r"[äöüßÄÖÜ]"),
    ),
    "es": (
        re.compile(r"\b(?:los|las|una|del|por|para|con|que|como|todos|todas|seres|cuando|este|esta|estos|también|quien|así|entonces)\b", re.I),
        re.compile(r"[ñáéíóúü¿¡]"),
    ),
    "pt": (
        re.compile(r"\b(?:os|as|uma|dos|das|por|para|com|que|como|todos|todas|seres|quando|este|esta|também|quem|assim|então|não)\b", re.I),
        re.compile(r"[ãõçáéíóúâêô]"),
    ),
    "it": (
        re.compile(r"\b(?:gli|delle|degli|della|dello|una|per|con|che|come|tutti|tutte|esseri|quando|questo|questa|anche|così|allora|sono)\b", re.I),
        re.compile(r"[àèéìòù]"),
    ),
    "id": (
        re.compile(r"\b(?:yang|dan|dengan|untuk|dari|pada|dalam|tidak|semua|para|makhluk|apabila|jika|demikian|telah|akan|oleh|tersebut|atau)\b", re.I),
        None,
    ),
    "ms": (
        re.compile(r"\b(?:yang|dan|dengan|untuk|daripada|pada|dalam|tidak|semua|sekalian|makhluk|apabila|jika|demikian|telah|akan|oleh|tersebut|atau|bahawa)\b", re.I),
        None,
    ),
    "nl": (
        re.compile(r"\b(?:het|een|van|en|met|voor|dat|die|zijn|worden|alle|wezens|wanneer|deze|door|niet|ook|aldus|indien|hebben)\b", re.I),
        re.compile(r"\b(?:ij|oe|eu|ui)\w*"),
    ),
    "pl": (
        re.compile(r"\b(?:jest|oraz|przez|dla|który|która|które|wszystkie|wszystkich|istoty|istot|jeśli|gdy|ten|tego|tak|wtedy|nie|się)\b", re.I),
        re.compile(r"[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]"),
    ),
    "tr": (
        re.compile(r"\b(?:ve|bir|bu|ile|için|olan|olarak|tüm|bütün|varlıklar|eğer|zaman|böylece|tarafından|gibi|daha|çok|değil)\b", re.I),
        re.compile(r"[çğıöşüÇĞİÖŞÜ]"),
    ),
}

# Vernacular Chinese function words (absent/rare in raw Classical Chinese)
ZH_MODERN_VERNACULAR_RE = re.compile(
    r"(?:的|了|这个|那个|如果|这些|那些|他们|人们|所有|因为|所以|能够|已经|并且|就是|"
    r"应该|可以|自己|时候|于是|这时|此时|非常|而且|或者|以及|这样|那样|没有|不是|"
    r"为了|通过|当中|之中|不仅|只要|就能|都会|一切的|大家|各种|完全|彻底)"
)

# Strictly Traditional-only characters (ZERO valid Simplified Chinese chars!)
TRADITIONAL_ONLY_CHARS: frozenset[str] = frozenset(
    "說經無為與來從當應眾薩羅華嚴廣圓滿礙隨觀護願證轉極樂淨國聽聞讚歎養禮歸靈驗災難獄總攝衛稱號憶帶開離處種諸這們時過還進對點問學發義體實譯會書讀寫講論語詞達遠邊雜雲電風飛馬魚鳥龍龜齊齒齡寶莊蓮頂勝億萬滅壽盡煩惱業報懺恆彌藥師釋誦爾復見現親愛惡聖賢聲緣覺諦門間長頭顏類顯餘饒髮鬥鬧鬱魎黨呪廻衞覩甞慙堦墖麤闗鬪聼躰叅恠刼寚"
)

# Length-ratio bounds: (soft_min, soft_max, hard_min, hard_max)
def _length_bounds_for_lang(lang: str) -> tuple[float, float, float, float]:
    if lang == "zh-modern":
        return (0.95, 4.2, 0.55, 6.5)
    if lang in ("ja", "ko"):
        return (0.75, 4.5, 0.45, 7.0)
    if lang in ("ru", "uk", "mn"):
        return (1.6, 12.0, 0.9, 18.0)
    if lang == "ar":
        return (1.4, 11.0, 0.8, 17.0)
    if lang in ("th", "bo", "my", "si", "km", "lo", "hi", "ne", "ta"):
        return (1.2, 12.0, 0.7, 18.0)
    # Latin-script + vi
    return (1.8, 12.0, 1.0, 18.0)


# Abrahamic distortion patterns (strict word-boundary + case-sensitive `God`)
ABRAHAMIC_PATTERNS: dict[str, list[re.Pattern[str]]] = {
    "en": [
        re.compile(r"\b(?:sins?|sinners?|sinful|souls?)\b", re.I),
        re.compile(r"(?<!\w)God(?!\w)"),  # Case-SENSITIVE: allows "gods", "goddess", "celestial gods"
        re.compile(r"\b(?:heavenly\s+father|almighty\s+god|hellfire)\b", re.I),
    ],
    "fr": [re.compile(r"\b(?:péchés?|pécheurs?|âmes?)\b", re.I), re.compile(r"(?<!\w)Dieu(?!\w)")],
    "de": [re.compile(r"\b(?:Sünden?|Sünder|Seelen?)\b"), re.compile(r"(?<!\w)Gott(?!\w)")],
    "es": [re.compile(r"\b(?:pecados?|pecadores?|almas?)\b", re.I), re.compile(r"(?<!\w)Dios(?!\w)")],
    "pt": [re.compile(r"\b(?:pecados?|pecadores?|almas?)\b", re.I), re.compile(r"(?<!\w)Deus(?!\w)")],
    "it": [re.compile(r"\b(?:peccat[oi]|peccator[ei]|anim[ae])\b", re.I), re.compile(r"(?<!\w)Dio(?!\w)")],
    "ru": [re.compile(r"\b(?:грех[а-я]*|душ[аеиуой])\b", re.I), re.compile(r"(?<!\w)Бог[аеуом]?(?!\w)")],
    "ar": [re.compile(r"(?:الله|خطيئة|الخطايا|روح\s+خالدة)")],
    "id": [re.compile(r"\b(?:Tuhan|dosa\s+asal)\b")],
    "ms": [re.compile(r"\b(?:Tuhan|dosa\s+asal)\b")],
}

MAJOR_INDIC_TERM_SRC_RE = re.compile(
    r"(?:釋迦牟尼|觀世音|觀自在|陀羅尼|如來|三摩地|阿耨多羅|窣堵波|曼荼羅|波羅蜜|菩薩摩訶薩)"
)
IAST_DIACRITIC_RE = re.compile(r"[āīūṛṝḷṃṁḥṅñṭḍṇśṣĀĪŪṚṂḤŚṢ]")
SUBSTANTIAL_INLINE_NOTE_RE = re.compile(r"[(（]([^()（）]{12,})[)）]")


# ==============================================================================
# 4. Core Validation Helpers
# ==============================================================================

def has_dangerous_keys(obj: Any, depth: int = 0) -> bool:
    if depth > 16:
        return False
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in DANGEROUS_KEYS:
                return True
            if has_dangerous_keys(v, depth + 1):
                return True
    elif isinstance(obj, list):
        for item in obj:
            if has_dangerous_keys(item, depth + 1):
                return True
    return False


def _is_valid_finite_number(val: Any) -> bool:
    if isinstance(val, bool):
        return False
    if not isinstance(val, (int, float)):
        return False
    return math.isfinite(float(val))


def load_gzip_json_object(path: pathlib.Path) -> tuple[dict[str, Any] | None, str | None]:
    try:
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception as exc:
        return None, f"INVALID_GZIP_OR_JSON: {exc}"
    if not isinstance(data, dict):
        return None, f"ROOT_NOT_OBJECT: got {type(data).__name__}"
    if has_dangerous_keys(data):
        return None, "DANGEROUS_KEY_DETECTED"
    return data, None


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
    else:
        byline = ""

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
    markdown_deduction = 0.0

    # Validate title & byline for leakage
    for fld_name, fld_val in (("title", title or ""), ("byline", byline or "")):
        if isinstance(fld_val, str) and fld_val:
            if THINK_OR_SPECIAL_TOKEN_RE.search(fld_val):
                hard_errors.append(f"THINK_LEAK_IN_{fld_name.upper()}")
            if STUB_OR_REFUSAL_RE.search(fld_val):
                hard_errors.append(f"STUB_LEAK_IN_{fld_name.upper()}")
            if PROMPT_META_LEAK_RE.search(fld_val):
                hard_errors.append(f"PROMPT_META_LEAK_IN_{fld_name.upper()}")
            if foreign_script_re is not None and foreign_script_re.search(fld_val):
                hard_errors.append(f"FOREIGN_SCRIPT_CONTAM_IN_{fld_name.upper()}")
            if MARKDOWN_EMPHASIS_RE.search(fld_val) and markdown_deduction < 10.0:
                markdown_deduction = min(10.0, markdown_deduction + 2.0)
                warnings.append(f"MARKDOWN_EMPHASIS_IN_{fld_name.upper()}")
            if expected_lang == "ar" and BIDI_OVERRIDE_RE.search(fld_val):
                hard_errors.append(f"BIDI_OVERRIDE_IN_{fld_name.upper()}")

    # Validate optional `dharaniPhonetics` schema when present
    if "dharaniPhonetics" in trans_data and trans_data["dharaniPhonetics"] is not None:
        dp_map = trans_data["dharaniPhonetics"]
        if not isinstance(dp_map, dict):
            hard_errors.append("INVALID_DHARANI_PHONETICS_TYPE")
        else:
            for k_idx, entry in dp_map.items():
                if not isinstance(k_idx, str) or not k_idx.isdigit() or int(k_idx) >= len(src_paras):
                    hard_errors.append(f"INVALID_DHARANI_PHONETICS_KEY: {k_idx!r}")
                elif not isinstance(entry, dict):
                    hard_errors.append(f"INVALID_DHARANI_PHONETICS_ENTRY_AT_{k_idx}")
                else:
                    for req_f in ("source", "sanskritIast", "ipa", "localScript", "localLabel"):
                        if req_f not in entry or not isinstance(entry[req_f], str):
                            hard_errors.append(f"INVALID_DHARANI_PHONETICS_FIELD_{req_f}_AT_{k_idx}")

    # 2. Strict 1:1 paragraph length & kind alignment
    if len(trans_paras) != len(src_paras):
        hard_errors.append(
            f"PARAGRAPH_LENGTH_MISMATCH: translated={len(trans_paras)} != source={len(src_paras)}"
        )

    pair_count = min(len(trans_paras), len(src_paras))
    soft_min, soft_max, hard_min, hard_max = _length_bounds_for_lang(expected_lang)
    target_script_re, target_script_min_ratio = TARGET_SCRIPT_PATTERNS.get(
        expected_lang, (ANY_LETTER_RE, 0.60)
    )

    # Accumulators for scripture-wide checks & soft deductions
    total_non_pt_src_chars = 0
    total_non_pt_trans_chars = 0
    long_prose_total = 0
    long_prose_verbatim_echo = 0
    all_prose_trans_parts: list[str] = []
    all_prose_src_parts: list[str] = []
    length_outlier_deduction = 0.0
    flattened_gatha_deduction = 0.0
    abrahamic_deduction = 0.0
    dropped_note_deduction = 0.0
    dharani_count = 0
    passthrough_count = 0
    translated_count = 0

    for i in range(pair_count):
        tp = trans_paras[i]
        sp = src_paras[i]
        if (
            not isinstance(tp, (list, tuple))
            or len(tp) != 2
            or tp[0] not in ("h", "t", "d")
            or not isinstance(tp[1], str)
        ):
            hard_errors.append(f"INVALID_PARAGRAPH_TUPLE_AT_{i}")
            continue
        skind, stext = str(sp[0]), str(sp[1])
        tkind, ttext = str(tp[0]), str(tp[1])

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
            if THINK_OR_SPECIAL_TOKEN_RE.search(ttext):
                hard_errors.append(f"THINK_LEAK_AT_{i}")
            continue

        translated_count += 1
        s_strip = stext.strip()
        t_strip = ttext.strip()

        # 4. Zero empty / <think> / stub / prompt meta-leak / foreign-script contamination / bidi override
        if not t_strip:
            hard_errors.append(f"EMPTY_TRANSLATION_AT_{i}")
            continue
        if THINK_OR_SPECIAL_TOKEN_RE.search(t_strip):
            hard_errors.append(f"THINK_LEAK_AT_{i}")
        if STUB_OR_REFUSAL_RE.search(t_strip):
            hard_errors.append(f"STUB_OR_REFUSAL_AT_{i}")
        if PROMPT_META_LEAK_RE.search(t_strip):
            hard_errors.append(f"PROMPT_META_LEAK_AT_{i}")
        rep_hit = detect_repetition_loop(t_strip)
        if rep_hit:
            hard_errors.append(f"REPETITION_LOOP_AT_{i}: {rep_hit}")
        if foreign_script_re is not None and foreign_script_re.search(t_strip):
            bad_m = foreign_script_re.search(t_strip)
            cp = f"U+{ord(bad_m.group(0)):04X}" if bad_m else "?"
            hard_errors.append(f"FOREIGN_SCRIPT_CONTAM_AT_{i}: {cp}")
        if expected_lang == "ar" and BIDI_OVERRIDE_RE.search(t_strip):
            hard_errors.append(f"BIDI_OVERRIDE_AT_{i}")
        if MARKDOWN_EMPHASIS_RE.search(t_strip) and markdown_deduction < 10.0:
            markdown_deduction = min(10.0, markdown_deduction + 2.0)
            warnings.append(f"MARKDOWN_EMPHASIS_AT_{i}")

        src_cjk = count_cjk_chars(s_strip)
        trans_cjk = count_cjk_chars(t_strip)
        all_letters = len(ANY_LETTER_RE.findall(t_strip))

        # 5. Per-paragraph CJK / echo leakage guard
        if expected_lang not in ("zh-modern", "ja", "ko"):
            if trans_cjk >= 6 or (trans_cjk >= 2 and (trans_cjk / max(1, len(t_strip))) > 0.15):
                hard_errors.append(f"CJK_LEAK_AT_{i}: cjk={trans_cjk}")
        elif expected_lang == "ja":
            if skind == "t" and len(t_strip) >= 30:
                if len(KANA_RE.findall(t_strip)) < 3:
                    hard_errors.append(f"JA_KANA_DEFICIT_AT_{i}: raw Chinese suspected")
        elif expected_lang == "zh-modern":
            if skind == "t" and len(s_strip) >= 40:
                long_prose_total += 1
                if t_strip == s_strip:
                    long_prose_verbatim_echo += 1

        # 6. Per-paragraph target script Unicode family check (tolerating up to 35% IAST Latin in non-Latin scripts)
        if src_cjk >= 4 and all_letters >= 4:
            target_hits = len(target_script_re.findall(t_strip))
            script_ratio = target_hits / all_letters
            if script_ratio < target_script_min_ratio:
                hard_errors.append(
                    f"TARGET_SCRIPT_MISMATCH_AT_{i}: lang={expected_lang} ratio={script_ratio:.2f} < {target_script_min_ratio}"
                )

        # 7. Length-ratio bounds (short headings `kind == 'h'` or `< 25` chars exempted from prose minima!)
        s_len = len(s_strip)
        t_len = len(t_strip)
        if skind == "h" or s_len < 25:
            max_short = max(220, s_len * 18)
            if t_len > max_short:
                hard_errors.append(f"SHORT_HEADING_RUNAWAY_AT_{i}: {t_len} > {max_short}")
        else:
            total_non_pt_src_chars += s_len
            total_non_pt_trans_chars += t_len
            ratio = t_len / max(1, s_len)
            if s_len >= 80 and (ratio < hard_min or ratio > hard_max):
                hard_errors.append(
                    f"HARD_LENGTH_OUTLIER_AT_{i}: ratio={ratio:.2f} outside [{hard_min}, {hard_max}]"
                )
            elif s_len >= 40 and (ratio < soft_min or ratio > soft_max):
                if length_outlier_deduction < 20.0:
                    delta = min(1.5, 20.0 - length_outlier_deduction)
                    length_outlier_deduction += delta
                    warnings.append(f"SOFT_LENGTH_OUTLIER_AT_{i}: ratio={ratio:.2f}")

        if skind == "t":
            all_prose_trans_parts.append(t_strip)
            all_prose_src_parts.append(s_strip)

            # Soft check: flattened gāthā
            prev_src = str(src_paras[i - 1][1]) if i > 0 else ""
            if s_len >= 100 and is_gatha_paragraph(skind, s_strip, prev_text=prev_src):
                if "\n" not in t_strip:
                    if flattened_gatha_deduction < 12.0:
                        delta = min(3.0, 12.0 - flattened_gatha_deduction)
                        flattened_gatha_deduction += delta
                        warnings.append(f"FLATTENED_GATHA_AT_{i}")

            # Soft check: dropped substantial inline parenthetical note
            if SUBSTANTIAL_INLINE_NOTE_RE.search(s_strip):
                if not any(ch in t_strip for ch in "()（）[]【】"):
                    if dropped_note_deduction < 8.0:
                        delta = min(2.0, 8.0 - dropped_note_deduction)
                        dropped_note_deduction += delta
                        warnings.append(f"DROPPED_INLINE_NOTE_AT_{i}")

        # Soft check: Abrahamic distortion linter
        if expected_lang in ABRAHAMIC_PATTERNS and abrahamic_deduction < 15.0:
            for pat in ABRAHAMIC_PATTERNS[expected_lang]:
                hits = pat.findall(t_strip)
                if hits:
                    delta = min(2.0 * len(hits), 15.0 - abrahamic_deduction)
                    abrahamic_deduction += delta
                    warnings.append(f"ABRAHAMIC_TERM_AT_{i}: {hits[:3]}")
                    if abrahamic_deduction >= 15.0:
                        break

    # 8. Scripture-wide aggregate checks
    joined_prose_trans = "\n".join(all_prose_trans_parts)
    joined_prose_src = "\n".join(all_prose_src_parts)

    # Aggregate length ratio check on substantial scriptures
    if total_non_pt_src_chars >= 120:
        agg_ratio = total_non_pt_trans_chars / max(1, total_non_pt_src_chars)
        if agg_ratio < hard_min or agg_ratio > hard_max:
            hard_errors.append(
                f"AGGREGATE_LENGTH_OUTLIER: ratio={agg_ratio:.2f} outside [{hard_min}, {hard_max}]"
            )

    # Scripture-wide language-identity verification
    if joined_prose_trans:
        if expected_lang == "zh-modern":
            if long_prose_total >= 1 and (long_prose_verbatim_echo / long_prose_total) >= 0.60:
                hard_errors.append(
                    f"VERBATIM_CLASSICAL_ECHO: {long_prose_verbatim_echo}/{long_prose_total} long paras identical to source"
                )
            total_cjk_trans = count_cjk_chars(joined_prose_trans)
            if total_cjk_trans >= 120:
                vern_chars = sum(len(m.group(0)) for m in ZH_MODERN_VERNACULAR_RE.finditer(joined_prose_trans))
                vern_density = vern_chars / max(1, total_cjk_trans)
                if vern_density < 0.015:
                    hard_errors.append(
                        f"LOW_VERNACULAR_DENSITY: {vern_density:.4f} < 0.015 (likely unadapted Classical Chinese)"
                    )
            if total_cjk_trans >= 30:
                trad_cnt = sum(1 for ch in joined_prose_trans if ch in TRADITIONAL_ONLY_CHARS)
                trad_ratio = trad_cnt / max(1, total_cjk_trans)
                if trad_ratio > 0.20:
                    hard_errors.append(f"EXCESSIVE_TRADITIONAL_RESIDUE: {trad_ratio:.3f} > 0.20")
                elif trad_ratio > 0.05:
                    trad_ded = min(10.0, 10.0 * (trad_ratio / 0.20))
                    score -= trad_ded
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

        elif expected_lang == "uk":
            cyrl_n = len(CYRILLIC_RE.findall(joined_prose_trans))
            if cyrl_n >= 80:
                uk_n = len(UK_SPECIFIC_RE.findall(joined_prose_trans))
                if uk_n / cyrl_n < 0.01:
                    hard_errors.append(
                        f"UK_IDENTITY_MISSING: Ukrainian letters [іїєґ]={uk_n}/{cyrl_n} < 1% (Russian suspected)"
                    )

        elif expected_lang == "ru":
            cyrl_n = len(CYRILLIC_RE.findall(joined_prose_trans))
            if cyrl_n >= 80:
                uk_n = len(UK_SPECIFIC_RE.findall(joined_prose_trans))
                if uk_n / cyrl_n > 0.03:
                    hard_errors.append(f"RU_CONTAINS_UKRAINIAN_DOMINANCE: {uk_n}/{cyrl_n}")

        elif expected_lang == "mn":
            cyrl_n = len(CYRILLIC_RE.findall(joined_prose_trans))
            if cyrl_n >= 80:
                has_mn_letter = bool(MN_CYRL_SPECIAL_RE.search(joined_prose_trans))
                has_mn_word = len(MN_WORD_RE.findall(joined_prose_trans)) >= 2
                if not (has_mn_letter or has_mn_word):
                    hard_errors.append("MN_CYRILLIC_IDENTITY_MISSING: no Mongolian indicators (ө/ү/core words)")

        elif expected_lang == "ne":
            dev_n = len(DEVANAGARI_RE.findall(joined_prose_trans))
            if dev_n >= 120:
                ne_hits = len(NE_STOPWORDS_RE.findall(joined_prose_trans))
                hi_only_hits = len(re.findall(r"(?:है|हैं|में|और|द्वारा|होता)", joined_prose_trans))
                if ne_hits == 0 and hi_only_hits >= 3:
                    hard_errors.append(f"NE_IDENTITY_MISMATCH: Hindi markers={hi_only_hits}, Nepali=0")

        elif expected_lang == "hi":
            dev_n = len(DEVANAGARI_RE.findall(joined_prose_trans))
            if dev_n >= 120:
                hi_hits = len(HI_STOPWORDS_RE.findall(joined_prose_trans))
                ne_only_hits = len(re.findall(r"(?:छ|छन्|गर्दछ|हुन्छ|गरेमा)", joined_prose_trans))
                if hi_hits == 0 and ne_only_hits >= 3:
                    hard_errors.append(f"HI_IDENTITY_MISMATCH: Nepali markers={ne_only_hits}, Hindi=0")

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
            cid = base[:-len(".json.gz")]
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
    if not isinstance(languages, list):
        errors.append("MANIFEST_INVALID_LANGUAGES")
        languages = []
    else:
        for lc in languages:
            if not isinstance(lc, str) or lc not in STATIC_DB_LANG_SET:
                errors.append(f"MANIFEST_DISALLOWED_LANG: {lc!r}")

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
        if len(langs) != len(set(langs)):
            errors.append(f"MANIFEST_DUPLICATE_LANGS_FOR_{cid}")
        for lc in langs:
            if not isinstance(lc, str) or lc not in STATIC_DB_LANG_SET:
                errors.append(f"MANIFEST_INVALID_LANG_FOR_{cid}: {lc!r}")
                continue
            manifest_pairs.add((lc, cid))
            langs_from_scriptures.add(lc)
            expected_counts[lc] = expected_counts.get(lc, 0) + 1

    # Strict 1:1 bijection between disk files and manifest.scriptures
    missing_from_manifest = sorted(disk_pairs - manifest_pairs)
    dangling_in_manifest = sorted(manifest_pairs - disk_pairs)
    if missing_from_manifest:
        errors.append(f"ORPHAN_DISK_FILES_NOT_IN_MANIFEST: {missing_from_manifest[:10]}")
    if dangling_in_manifest:
        errors.append(f"DANGLING_MANIFEST_ENTRIES_MISSING_ON_DISK: {dangling_in_manifest[:10]}")

    if set(languages) != langs_from_scriptures or len(languages) != len(set(languages)):
        errors.append(
            f"MANIFEST_LANGUAGES_MISMATCH: manifest={sorted(set(languages))} != actual={sorted(langs_from_scriptures)}"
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
        cid = fname[:-len(".json.gz")]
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
                sdata, serr = load_gzip_json_object(src_fp)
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
        description="Deterministic Academic QA & Contract 2/4 Verification for M3 Scripture Translations."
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
    return parser.parse_args(argv)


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
