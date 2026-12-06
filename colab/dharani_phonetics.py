#!/usr/bin/env python3
"""
colab/dharani_phonetics.py

Authoritative Sanskrit Dhāraṇī Indexer & 28-Language Deterministic Phonetic
Transliteration Engine for Sarva-Dhāraṇī-Kośa (梵音宝典).

Design & Scholarly Standards:
  1. Preserves Xuanzang's "Five Untranslatables" (五不翻): never mutates `paragraphs[i]`
     for `kind == 'd'` dhāraṇī blocks; instead emits a structured `dharaniPhonetics`
     companion map keyed by `str(paraIndex)`.
  2. Multi-source authoritative Sanskrit IAST index:
       - Priority 100: `src/data/corpus/*.ts` (curated canonical dhāraṇīs & mantras,
         indexed both as full dhāraṇīs and as sub-mantra blocks)
       - Priority 90–60: `public/corpus/shard-*.json` (GRETIL / 12DB / Tier4 / Tier5)
     Protected by strict CJK character overlap AND syllable-to-character length-ratio
     gates so an unrelated short mantra inside a multi-mantra sutra NEVER inherits
     the main sutra's long dhāraṇī by mistake.
  3. Authentic 28-language phonetic rendering from Sanskrit IAST:
       - IPA (standard Indological phonetic realization)
       - Brahmic scripts: Devanāgarī (`hi`/`ne`), Thai (`th`), Lao (`lo`), Burmese (`my`),
         Sinhala (`si`), Khmer (`km`), Tamil (`ta`)
       - Tibetan `sngags klog` (`bo`) with authentic Unicode subjoined Sanskrit conjuncts
         (e.g., `padma` → `པདྨ`, `mudrā` → `མུ་དྲཱ`, `jvāla` → `ཛྭཱ་ལ`, `svāhā` → `སྭཱ་ཧཱ`)
       - Japanese Katakana (`ja`) with y-glide clusters & canonical mantra endings
       - Korean Hangul (`ko`) with canonical mantra syllables (`oṃ`→`옴`, `hūṃ`→`훔`)
       - Cyrillic (`ru`, `uk`, `mn`) & Arabic (`ar`)
       - Modern Simplified Chinese (`zh-modern`) with complete diphthongs (`ai`/`au`) and
         consonant-cluster codas (`vairocana`→`外罗查那`, `mudrā`→`姆德拉`, `padma`→`巴德玛`)
       - 12 Latin-script languages with context-sensitive rules (e.g., Italian `c`/`j`/`ś`)

Pure Python 3.12 stdlib ONLY (runs 100% offline in `/opt/pipx/bin/pytest`).
"""
from __future__ import annotations

import gzip
import json
import pathlib
import re
import unicodedata
from typing import Any, Callable

# ==============================================================================
# 1. Core IAST Phoneme Inventory & Normalization
# ==============================================================================

_VOWELS: tuple[str, ...] = (
    "ai", "au", "ṝ", "ḹ", "ā", "ī", "ū", "ṛ", "ḷ", "e", "o", "a", "i", "u"
)
_CONSONANTS: tuple[str, ...] = (
    "kh", "gh", "ch", "jh", "ṭh", "ḍh", "th", "dh", "ph", "bh",
    "k", "g", "ṅ", "c", "j", "ñ", "ṭ", "ḍ", "ṇ", "t", "d", "n",
    "p", "b", "m", "y", "r", "l", "v", "ś", "ṣ", "s", "h",
)
_ALL_IAST_TOKS: list[str] = sorted(
    list(_CONSONANTS) + list(_VOWELS) + ["ṃ", "ṁ", "ḥ"],
    key=len,
    reverse=True,
)
_VOWEL_SET: frozenset[str] = frozenset(_VOWELS)
_CONS_SET: frozenset[str] = frozenset(_CONSONANTS)

LANG_PHONETIC_LABELS: dict[str, str] = {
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

_PUNCT_CLEAN_RE = re.compile(r"[|।॥]+")
_NOISE_STRIP_RE = re.compile(r"[*`\"“”#]+")
_CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ebef]")
_LATIN_LETTER_RE = re.compile(r"[A-Za-z\u00c0-\u024f\u1e00-\u1eff]")
_SANSKRIT_SYLL_RE = re.compile(r"ai|au|[aāiīuūṛṝḷḹeo]")
_TAISHO_NO_RE = re.compile(
    r"(?<![A-Za-z0-9_])(?:No\.\s*|T(?:\d{2}n|\s*))0*(\d+[A-Za-z]?)(?![A-Za-z0-9])",
    re.I,
)
_IAST_SPECIAL_TOKEN_RE = re.compile(
    r"</?think\b[^>]*>"
    r"|</?thought\b[^>]*>"
    r"|<\|thought\|?>|<\|/thought\|>"
    r"|<\|channel\|?>(?:\s*thought)?|<\|?channel\|>"
    r"|^\s*thought[ \t]*\r?\n"
    r"|<\|turn>(?:model|assistant|user|system)?|<turn\|>|<\|turn\|>"
    r"|<start_of_turn>(?:model|assistant|user|system)?|<end_of_turn>"
    r"|<\|start_header_id\|>\s*(?:assistant|user|system|model)?\s*<\|end_header_id\|>"
    r"|<\|im_start\|>|<\|im_end\|>|<\|endoftext\|>|<\|eot_id\|>"
    r"|<\|hy_Assistant\|>|<\|assistant\|>|<\|message\|>|<\|response\|>"
    r"|<\|start_header_id\|>|<\|end_header_id\|>",
    re.S | re.I,
)
_CJK_FULLWIDTH_PUNCT_RE = re.compile(r"[\u3000-\u303f\uff00-\uffef]")
_IAST_FOREIGN_SCRIPT_RE = re.compile(
    r"[\u0370-\u03ff\u0400-\u052f\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff"
    r"\u0900-\u0eff\u0f00-\u10ff\u1100-\u137f\u1780-\u18af\u202a-\u202e\u2066-\u2069"
    r"\u3000-\u318f\uac00-\ud7af\ue000-\uf8ff\uff00-\uffef\ufffd]"
)
_IAST_PREAMBLE_COLON_RE = re.compile(
    r"\b(?:mantra|dh[āa]ra[ṇn][īi]|output|result|answer|note|iast|sanskrit|reconstruction|transliteration|translation)\s*:",
    re.I,
)
_IAST_ENGLISH_PROSE_RE = re.compile(
    r"^\s*sure(?![\w-])"
    r"|(?<![\w-])(?:"
    r"here\s+is|translation|sanskrit|reconstruct\w*|note|explanation|"
    r"cannot|sorry|unable|output|result|answer|"
    r"please|following|transliterat\w*|the|this|that|here|is"
    r")(?![\w-])",
    re.I,
)
_NON_SANSKRIT_LATIN_RE = re.compile(r"[fqwxz]", re.I)
_IAST_FOLD_TRANS = str.maketrans({
    "ṁ": "ṃ",
    "Ṁ": "Ṃ",
    "ē": "e",
    "Ē": "E",
    "ō": "o",
    "Ō": "O",
    "–": "-",
    "—": "-",
    "'": "",
    "’": "",
    "‘": "",
})


_MANUSCRIPT_REPEAT2_RE = re.compile(
    r"(?<![A-Za-z0-9\u00c0-\u024f\u1e00-\u1eff-])"
    r"([A-Za-z\u00c0-\u024f\u1e00-\u1eff][A-Za-z\u00c0-\u024f\u1e00-\u1eff-]*)\s*2"
    r"(?![A-Za-z0-9\u00c0-\u024f\u1e00-\u1eff-])"
)
_MANUSCRIPT_REPEAT2_JOINED_RE = re.compile(
    r"(?<![A-Za-z0-9\u00c0-\u024f\u1e00-\u1eff-])"
    r"([A-Za-z\u00c0-\u024f\u1e00-\u1eff]{2,})\s+2(?=[A-Za-z\u00c0-\u024f\u1e00-\u1eff])"
)


def normalize_iast(text: str) -> str:
    """Normalize IAST text to NFC, fold non-standard macrons/candrabindu/dashes, unify anusvāra (`ṁ`→`ṃ`), expand manuscript `2` repeats, and strip noise."""
    s = unicodedata.normalize("NFC", text or "")
    if "\u0310" in s:
        s = re.sub(r"[mMnN]\u0310", "ṃ", s)
        s = s.replace("\u0310", "ṃ")
    s = s.translate(_IAST_FOLD_TRANS)
    s = _NOISE_STRIP_RE.sub("", s)
    # Replace pipe/danda verse separators cleanly with single spaces
    s = _PUNCT_CLEAN_RE.sub(" ", s)
    s = re.sub(r"[,;:.!?()\[\]{}]+", " ", s)
    if "-" in s:
        s = re.sub(r"(?:^|\s)-+|-+(?=\s|$)", " ", s)
    # Expand Nepalese/Sanskrit manuscript repetition shorthand (`muni 2`, `ciṭi2`, `muci 2s`)
    if "2" in s:
        s = _MANUSCRIPT_REPEAT2_RE.sub(r"\1 \1", s)
        s = _MANUSCRIPT_REPEAT2_JOINED_RE.sub(r"\1 \1 ", s)
    return re.sub(r"\s+", " ", s).strip()


def _tokenize_iast_word(word: str) -> list[str]:
    w = normalize_iast(word).lower()
    toks: list[str] = []
    i = 0
    n = len(w)
    while i < n:
        if w.startswith("dz", i):
            toks.append("j")
            i += 2
            continue
        matched = None
        for t in _ALL_IAST_TOKS:
            if w.startswith(t, i):
                matched = t
                break
        if matched:
            toks.append("ṃ" if matched == "ṁ" else matched)
            i += len(matched)
        elif w[i] == "w":
            toks.append("v")
            i += 1
        elif w[i] == "f":
            toks.append("ph")
            i += 1
        elif w[i] == "x":
            toks.extend(("k", "ṣ"))
            i += 1
        elif w[i] == "z":
            toks.append("j")
            i += 1
        elif w[i] == "q":
            toks.append("k")
            i += 1
        else:
            toks.append(w[i])
            i += 1
    return toks


# ==============================================================================
# 2. IPA Transliteration
# ==============================================================================

_IPA_MAP: dict[str, str] = {
    "a": "ɐ", "ā": "ɑː", "i": "ɪ", "ī": "iː", "u": "ʊ", "ū": "uː",
    "ṛ": "r̩", "ṝ": "r̩ː", "ḷ": "l̩", "ḹ": "l̩ː",
    "e": "eː", "ai": "ɐi", "o": "oː", "au": "ɐu",
    "k": "k", "kh": "kʰ", "g": "ɡ", "gh": "ɡʱ", "ṅ": "ŋ",
    "c": "tɕ", "ch": "tɕʰ", "j": "dʑ", "jh": "dʑʱ", "ñ": "ɲ",
    "ṭ": "ʈ", "ṭh": "ʈʰ", "ḍ": "ɖ", "ḍh": "ɖʱ", "ṇ": "ɳ",
    "t": "t̪", "th": "t̪ʰ", "d": "d̪", "dh": "d̪ʱ", "n": "n̪",
    "p": "p", "ph": "pʰ", "b": "b", "bh": "bʱ", "m": "m",
    "y": "j", "r": "ɾ", "l": "l", "v": "ʋ",
    "ś": "ɕ", "ṣ": "ʂ", "s": "s", "h": "ɦ",
    "ṃ": "ŋ", "ḥ": "h",
}


def iast_to_ipa(iast: str) -> str:
    out_words: list[str] = []
    for raw in normalize_iast(iast).split():
        low = raw.lower()
        if low in ("oṃ", "om"):
            out_words.append("oːm")
            continue
        if low in ("hūṃ", "hum"):
            out_words.append("ɦuːm")
            continue
        out_words.append("".join(_IPA_MAP.get(t, t) for t in _tokenize_iast_word(raw)))
    return " ".join(out_words)


# ==============================================================================
# 3. Brahmic Scripts Engine (Devanāgarī / Thai / Lao / Burmese / Sinhala / Khmer / Tamil)
# ==============================================================================

_BRAHMIC_TABLES: dict[str, dict[str, Any]] = {
    "devanagari": {
        "om": "ॐ", "virama": "्", "anusvara": "ं", "visarga": "ः",
        "indep": {"a": "अ", "ā": "आ", "i": "इ", "ī": "ई", "u": "उ", "ū": "ऊ", "ṛ": "ऋ", "ṝ": "ॠ", "ḷ": "ऌ", "ḹ": "ॡ", "e": "ए", "ai": "ऐ", "o": "ओ", "au": "औ"},
        "matra": {"a": "", "ā": "ा", "i": "ि", "ī": "ी", "u": "ु", "ū": "ू", "ṛ": "ृ", "ṝ": "ॄ", "ḷ": "ॢ", "ḹ": "ॣ", "e": "े", "ai": "ै", "o": "ो", "au": "ौ"},
        "cons": {
            "k": "क", "kh": "ख", "g": "ग", "gh": "घ", "ṅ": "ङ",
            "c": "च", "ch": "छ", "j": "ज", "jh": "झ", "ñ": "ञ",
            "ṭ": "ट", "ṭh": "ठ", "ḍ": "ड", "ḍh": "ढ", "ṇ": "ण",
            "t": "त", "th": "थ", "d": "द", "dh": "ध", "n": "न",
            "p": "प", "ph": "फ", "b": "ब", "bh": "भ", "m": "म",
            "y": "य", "r": "र", "l": "ल", "v": "व", "ś": "श", "ṣ": "ष", "s": "स", "h": "ह",
        },
    },
    "th": {
        "om": "โอม", "virama": "ฺ", "anusvara": "ํ", "visarga": "ะ", "pre_vowels": {"e", "ai", "o"},
        "indep": {"a": "อ", "ā": "อา", "i": "อิ", "ī": "อี", "u": "อุ", "ū": "อู", "ṛ": "ฤ", "ṝ": "ฤๅ", "ḷ": "ฦ", "ḹ": "ฦๅ", "e": "เอ", "ai": "ไอ", "o": "โอ", "au": "เอา"},
        "matra": {"a": "", "ā": "า", "i": "ิ", "ī": "ี", "u": "ุ", "ū": "ู", "ṛ": "ฤ", "ṝ": "ฤๅ", "ḷ": "ฦ", "ḹ": "ฦๅ", "e": "เ", "ai": "ไ", "o": "โ", "au": "เ{}า"},
        "cons": {
            "k": "ก", "kh": "ข", "g": "ค", "gh": "ฆ", "ṅ": "ง",
            "c": "จ", "ch": "ฉ", "j": "ช", "jh": "ฌ", "ñ": "ญ",
            "ṭ": "ฏ", "ṭh": "ฐ", "ḍ": "ฑ", "ḍh": "ฒ", "ṇ": "ณ",
            "t": "ต", "th": "ถ", "d": "ท", "dh": "ธ", "n": "น",
            "p": "ป", "ph": "ผ", "b": "พ", "bh": "ภ", "m": "ม",
            "y": "ย", "r": "ร", "l": "ล", "v": "ว", "ś": "ศ", "ṣ": "ษ", "s": "ส", "h": "ห",
        },
    },
    "lo": {
        "om": "ໂອມ", "virama": "\u0eba", "anusvara": "ໍ", "visarga": "ະ", "pre_vowels": {"e", "ai", "o"},
        "indep": {"a": "ອ", "ā": "ອາ", "i": "ອິ", "ī": "ອີ", "u": "ອຸ", "ū": "ອູ", "ṛ": "ຣິ", "ṝ": "ຣີ", "ḷ": "ລິ", "ḹ": "ລີ", "e": "ເອ", "ai": "ໄອ", "o": "ໂອ", "au": "ເອົາ"},
        "matra": {"a": "", "ā": "າ", "i": "ິ", "ī": "ີ", "u": "ຸ", "ū": "ູ", "ṛ": "ຣິ", "ṝ": "ຣີ", "ḷ": "ລິ", "ḹ": "ລີ", "e": "ເ", "ai": "ໄ", "o": "ໂ", "au": "ເ{}ົາ"},
        "cons": {
            "k": "ກ", "kh": "ຂ", "g": "ຄ", "gh": "ຄ", "ṅ": "ງ",
            "c": "ຈ", "ch": "ສ", "j": "ຊ", "jh": "ຊ", "ñ": "ຍ",
            "ṭ": "ຕ", "ṭh": "ຖ", "ḍ": "ທ", "ḍh": "ທ", "ṇ": "ນ",
            "t": "ຕ", "th": "ຖ", "d": "ທ", "dh": "ທ", "n": "ນ",
            "p": "ປ", "ph": "ຜ", "b": "ພ", "bh": "ພ", "m": "ມ",
            "y": "ຍ", "r": "ຣ", "l": "ລ", "v": "ວ", "ś": "ສ", "ṣ": "ສ", "s": "ສ", "h": "ຫ",
        },
    },
    "my": {
        "om": "ဥုံ", "virama": "်", "anusvara": "ံ", "visarga": "း",
        "indep": {"a": "အ", "ā": "အာ", "i": "ဣ", "ī": "ဤ", "u": "ဥ", "ū": "ဦ", "ṛ": "ရိ", "ṝ": "ရီ", "ḷ": "လိ", "ḹ": "လီ", "e": "ဧ", "ai": "အဲ", "o": "ဩ", "au": "ဪ"},
        "matra": {"a": "", "ā": "ာ", "i": "ိ", "ī": "ီ", "u": "ု", "ū": "ူ", "ṛ": "ြိ", "ṝ": "ြီ", "ḷ": "္လိ", "ḹ": "္လီ", "e": "ေ", "ai": "ဲ", "o": "ော", "au": "ော်"},
        "cons": {
            "k": "က", "kh": "ခ", "g": "ဂ", "gh": "ဃ", "ṅ": "င",
            "c": "စ", "ch": "ဆ", "j": "ဇ", "jh": "ဈ", "ñ": "ည",
            "ṭ": "ဋ", "ṭh": "ဌ", "ḍ": "ဍ", "ḍh": "ဎ", "ṇ": "ဏ",
            "t": "တ", "th": "ထ", "d": "ဒ", "dh": "ဓ", "n": "န",
            "p": "ပ", "ph": "ဖ", "b": "ဗ", "bh": "ဘ", "m": "မ",
            "y": "ယ", "r": "ရ", "l": "လ", "v": "ဝ", "ś": "သ", "ṣ": "သ", "s": "သ", "h": "ဟ",
        },
    },
    "si": {
        "om": "ඕම්", "virama": "්", "anusvara": "ං", "visarga": "ඃ",
        "indep": {"a": "අ", "ā": "ආ", "i": "ඉ", "ī": "ඊ", "u": "උ", "ū": "ඌ", "ṛ": "ඍ", "ṝ": "ඎ", "ḷ": "ඏ", "ḹ": "ඐ", "e": "එ", "ai": "ඓ", "o": "ඔ", "au": "ඖ"},
        "matra": {"a": "", "ā": "ා", "i": "ි", "ī": "ී", "u": "ු", "ū": "ූ", "ṛ": "ෘ", "ṝ": "ෲ", "ḷ": "ෟ", "ḹ": "ෳ", "e": "ෙ", "ai": "ෛ", "o": "ො", "au": "ෞ"},
        "cons": {
            "k": "ක", "kh": "ඛ", "g": "ග", "gh": "ඝ", "ṅ": "ඞ",
            "c": "ච", "ch": "ඡ", "j": "ජ", "jh": "ඣ", "ñ": "ඤ",
            "ṭ": "ට", "ṭh": "ඨ", "ḍ": "ඩ", "ḍh": "ඪ", "ṇ": "ණ",
            "t": "ත", "th": "ථ", "d": "ද", "dh": "ධ", "n": "න",
            "p": "ප", "ph": "ඵ", "b": "බ", "bh": "භ", "m": "ම",
            "y": "ය", "r": "ර", "l": "ල", "v": "ව", "ś": "ශ", "ṣ": "ෂ", "s": "ස", "h": "හ",
        },
    },
    "km": {
        "om": "ឱំ", "virama": "្", "anusvara": "ំ", "visarga": "ះ",
        "indep": {"a": "អ", "ā": "អា", "i": "ឥ", "ī": "ឦ", "u": "ឧ", "ū": "ឩ", "ṛ": "ឫ", "ṝ": "ឬ", "ḷ": "ឭ", "ḹ": "ឮ", "e": "ឯ", "ai": "ឰ", "o": "ឱ", "au": "ឳ"},
        "matra": {"a": "", "ā": "ា", "i": "ិ", "ī": "ី", "u": "ុ", "ū": "ូ", "ṛ": "្រឹ", "ṝ": "្រឺ", "ḷ": "្លឹ", "ḹ": "្លឺ", "e": "េ", "ai": "ៃ", "o": "ោ", "au": "ៅ"},
        "cons": {
            "k": "ក", "kh": "ខ", "g": "គ", "gh": "ឃ", "ṅ": "ង",
            "c": "ច", "ch": "ឆ", "j": "ជ", "jh": "ឈ", "ñ": "ញ",
            "ṭ": "ដ", "ṭh": "ឋ", "ḍ": "ឌ", "ḍh": "ឍ", "ṇ": "ណ",
            "t": "ត", "th": "ថ", "d": "ទ", "dh": "ធ", "n": "ន",
            "p": "ប", "ph": "ផ", "b": "ព", "bh": "ភ", "m": "ម",
            "y": "យ", "r": "រ", "l": "ល", "v": "វ", "ś": "ឝ", "ṣ": "ឞ", "s": "ស", "h": "ហ",
        },
    },
    "ta": {
        "om": "ஓம்", "virama": "்", "anusvara": "ம்", "visarga": "ஃ",
        "indep": {"a": "அ", "ā": "ஆ", "i": "இ", "ī": "ஈ", "u": "உ", "ū": "ஊ", "ṛ": "ரு", "ṝ": "ரூ", "ḷ": "லு", "ḹ": "லூ", "e": "ஏ", "ai": "ஐ", "o": "ஓ", "au": "ஔ"},
        "matra": {"a": "", "ā": "ா", "i": "ி", "ī": "ீ", "u": "ு", "ū": "ூ", "ṛ": "்ரு", "ṝ": "்ரூ", "ḷ": "்லு", "ḹ": "்லூ", "e": "ே", "ai": "ை", "o": "ோ", "au": "ௌ"},
        "cons": {
            "k": "க", "kh": "க", "g": "க", "gh": "க", "ṅ": "ங",
            "c": "ச", "ch": "ச", "j": "ஜ", "jh": "ஜ", "ñ": "ஞ",
            "ṭ": "ட", "ṭh": "ட", "ḍ": "ட", "ḍh": "ட", "ṇ": "ண",
            "t": "த", "th": "த", "d": "த", "dh": "த", "n": "ந",
            "p": "ப", "ph": "ப", "b": "ப", "bh": "ப", "m": "ம",
            "y": "ய", "r": "ர", "l": "ல", "v": "வ", "ś": "ஶ", "ṣ": "ஷ", "s": "ஸ", "h": "ஹ",
        },
    },
}


_MY_TALL_AA_CONS: frozenset[str] = frozenset({"kh", "g", "ṅ", "d", "p", "v"})
_MY_MEDIAL: dict[str, str] = {"y": "\u103b", "r": "\u103c", "v": "\u103d"}  # ျ ြ ွ


def _render_burmese(iast: str) -> str:
    """Render IAST into authentic Unicode Myanmar script with medials (ြ/ျ/ွ), virama (္), final asat (်), and tall ါ."""
    tb = _BRAHMIC_TABLES["my"]
    out_words: list[str] = []
    for raw in normalize_iast(iast).split():
        if raw.lower() in ("oṃ", "om"):
            out_words.append(tb["om"])
            continue
        toks = _tokenize_iast_word(raw)
        buf: list[str] = []
        i, n = 0, len(toks)
        while i < n:
            t = toks[i]
            if t in _CONS_SET:
                c = tb["cons"][t]
                medials: list[str] = []
                j = i + 1
                while j < n and toks[j] in _MY_MEDIAL:
                    md = toks[j]
                    if md == t or md in medials:
                        break
                    if t in ("r", "y", "v") and md in ("r", "v"):
                        break
                    medials.append(md)
                    j += 1
                if j < n and toks[j] in _VOWEL_SET:
                    v = toks[j]
                    m = tb["matra"][v]
                    if t in _MY_TALL_AA_CONS and "r" not in medials and "y" not in medials:
                        if v == "ā":
                            m = "\u102b"
                        elif v == "o":
                            m = "\u1031\u102b"
                        elif v == "au":
                            m = "\u1031\u102b\u103a"
                    buf.append(c + "".join(_MY_MEDIAL[md] for md in medials) + m)
                    i = j + 1
                else:
                    if i + 1 < n and toks[i + 1] in _CONS_SET:
                        buf.append(c + "\u1039")  # subjoined virama ္
                    else:
                        buf.append(c + "\u103a")  # word-final asat ်
                    i += 1
            elif t in _VOWEL_SET:
                buf.append(tb["indep"][t])
                i += 1
            elif t == "ṃ":
                buf.append(tb["anusvara"])
                i += 1
            elif t == "ḥ":
                buf.append(tb["visarga"])
                i += 1
            else:
                buf.append(t)
                i += 1
        out_words.append("".join(buf))
    return " ".join(out_words)


def _render_brahmic(iast: str, table_key: str) -> str:
    if table_key == "my":
        return _render_burmese(iast)
    tb = _BRAHMIC_TABLES[table_key]
    pre_v = tb.get("pre_vowels", set())
    out_words: list[str] = []
    for raw in normalize_iast(iast).split():
        if raw.lower() in ("oṃ", "om"):
            out_words.append(tb["om"])
            continue
        toks = _tokenize_iast_word(raw)
        buf: list[str] = []
        i = 0
        n = len(toks)
        while i < n:
            t = toks[i]
            if t in _CONS_SET:
                c = tb["cons"][t]
                if i + 1 < n and toks[i + 1] in _VOWEL_SET:
                    v = toks[i + 1]
                    m = tb["matra"][v]
                    if "{}" in m:
                        buf.append(m.format(c))
                    elif v in pre_v:
                        buf.append(m + c)
                    else:
                        buf.append(c + m)
                    i += 2
                else:
                    # Word-final consonant in Khmer uses bantoc/viriam (៑) or bare coda, never dangling coeng (្)
                    if table_key == "km" and (i + 1 == n or toks[i + 1] not in _CONS_SET):
                        buf.append(c + "៑")
                    elif table_key == "si" and i + 1 < n and toks[i + 1] in ("r", "y") and t != toks[i + 1]:
                        buf.append(c + tb["virama"] + "\u200d")  # rakaransaya ්‍ර / yansaya ්‍ය
                    else:
                        buf.append(c + tb["virama"])
                    i += 1
            elif t in _VOWEL_SET:
                buf.append(tb["indep"][t])
                i += 1
            elif t == "ṃ":
                buf.append(tb["anusvara"])
                i += 1
            elif t == "ḥ":
                if table_key in ("th", "lo") and i > 0 and toks[i - 1] in _VOWEL_SET and toks[i - 1] != "a":
                    buf.append("ห์" if table_key == "th" else "ຫ໌")
                else:
                    buf.append(tb["visarga"])
                i += 1
            else:
                buf.append(t)
                i += 1
        out_words.append("".join(buf))
    return " ".join(out_words)


# ==============================================================================
# 4. Authentic Tibetan `sngags klog` Mantra Transliteration (Stacked Sanskrit Conjuncts)
# ==============================================================================

_BO_CONS: dict[str, str] = {
    "k": "ཀ", "kh": "ཁ", "g": "ག", "gh": "གྷ", "ṅ": "ང",
    "c": "ཙ", "ch": "ཚ", "j": "ཛ", "jh": "ཛྷ", "ñ": "ཉ",
    "ṭ": "ཊ", "ṭh": "ཋ", "ḍ": "ཌ", "ḍh": "ཌྷ", "ṇ": "ཎ",
    "t": "ཏ", "th": "ཐ", "d": "ད", "dh": "དྷ", "n": "ན",
    "p": "པ", "ph": "ཕ", "b": "བ", "bh": "བྷ", "m": "མ",
    "y": "ཡ", "r": "ར", "l": "ལ", "v": "ཝ", "ś": "ཤ", "ṣ": "ཥ", "s": "ས", "h": "ཧ",
}
# Subjoined Tibetan letters (U+0F90–U+0FBC) for authentic Sanskrit conjunct stacking
_BO_SUB: dict[str, str] = {
    "k": "ྐ", "kh": "ྑ", "g": "ྒ", "gh": "ྒྷ", "ṅ": "ྔ",
    "c": "ྩ", "ch": "ྪ", "j": "ྫ", "jh": "ྫྷ", "ñ": "ྙ",
    "ṭ": "ྚ", "ṭh": "ྛ", "ḍ": "ྜ", "ḍh": "ྜྷ", "ṇ": "ྞ",
    "t": "ྟ", "th": "ྠ", "d": "ྡ", "dh": "ྡྷ", "n": "ྣ",
    "p": "ྤ", "ph": "ྥ", "b": "ྦ", "bh": "ྦྷ", "m": "ྨ",
    "y": "ྱ", "r": "ྲ", "l": "ླ", "v": "ྭ", "ś": "ྴ", "ṣ": "ྵ", "s": "ྶ", "h": "ྷ",
}
_BO_VOWEL: dict[str, str] = {
    "a": "", "ā": "ཱ", "i": "ི", "ī": "ཱི", "u": "ུ", "ū": "ཱུ",
    "ṛ": "ྲྀ", "ṝ": "ྲཱྀ", "ḷ": "ླྀ", "ḹ": "ླཱྀ",
    "e": "ེ", "ai": "ཻ", "o": "ོ", "au": "ཽ",
}
# Natural Sanskrit onset glides / subjoined stacks that belong inside the SAME syllable
_BO_ONSET_GLIDES: frozenset[str] = frozenset({"r", "y", "v", "l"})
# Standard Sanskrit medial conjuncts traditionally stacked in Tibetan Kangyur mantras
_BO_STACKABLE_PAIRS: frozenset[tuple[str, str]] = frozenset({
    ("d", "m"), ("d", "v"), ("d", "y"), ("d", "r"), ("d", "bh"), ("d", "g"), ("d", "dh"),
    ("p", "r"), ("p", "l"), ("p", "t"), ("p", "y"),
    ("t", "r"), ("t", "v"), ("t", "y"), ("t", "s"), ("t", "t"), ("t", "k"), ("t", "p"), ("t", "m"),
    ("k", "r"), ("k", "l"), ("k", "y"), ("k", "v"), ("k", "ṣ"), ("k", "t"),
    ("g", "r"), ("g", "y"), ("g", "dh"),
    ("j", "ñ"), ("j", "v"), ("j", "y"), ("j", "r"),
    ("s", "v"), ("s", "t"), ("s", "th"), ("s", "p"), ("s", "m"), ("s", "y"), ("s", "r"), ("s", "k"), ("s", "n"),
    ("ṣ", "ṭ"), ("ṣ", "ṭh"), ("ṣ", "ṇ"), ("ṣ", "y"), ("ṣ", "p"), ("ṣ", "k"),
    ("ś", "r"), ("ś", "v"), ("ś", "c"), ("ś", "y"),
    ("r", "t"), ("r", "d"), ("r", "dh"), ("r", "v"), ("r", "m"), ("r", "n"), ("r", "ṇ"),
    ("r", "k"), ("r", "g"), ("r", "c"), ("r", "j"), ("r", "b"), ("r", "bh"), ("r", "p"), ("r", "y"), ("r", "ś"), ("r", "ṣ"), ("r", "s"),
    ("n", "t"), ("n", "d"), ("n", "dh"), ("n", "y"), ("n", "v"),
    ("ṇ", "ḍ"), ("ṇ", "ṭ"), ("ṇ", "y"),
    ("m", "b"), ("m", "bh"), ("m", "p"), ("m", "y"), ("m", "r"),
    ("b", "r"), ("b", "y"), ("b", "dh"), ("bh", "r"), ("bh", "y"),
    ("h", "r"), ("h", "y"), ("h", "v"), ("h", "m"),
    ("v", "r"), ("v", "y"),
    ("c", "c"), ("c", "y"),
    ("ñ", "c"), ("ñ", "j"),
    ("ṅ", "k"), ("ṅ", "g"),
})


def iast_to_tibetan(iast: str) -> str:
    """Render IAST Sanskrit mantra into authentic Tibetan `sngags klog` script."""
    sylls: list[str] = []
    for raw in normalize_iast(iast).split():
        low = raw.lower()
        if low in ("oṃ", "om"):
            sylls.append("ཨོཾ")
            continue
        if low in ("hūṃ", "hum"):
            sylls.append("ཧཱུྃ")
            continue
        if low == "phaṭ":
            sylls.append("ཕཊ")
            continue
        if low == "svāhā":
            sylls.extend(["སྭཱ", "ཧཱ"])
            continue
        word_sylls: list[str] = []
        toks = _tokenize_iast_word(raw)
        i, n = 0, len(toks)
        while i < n:
            t = toks[i]
            if t == "-":
                if word_sylls:
                    sylls.extend(word_sylls)
                    word_sylls = []
                i += 1
                continue
            if t in _CONS_SET:
                # Gather consonant cluster until vowel or end
                cluster = [t]
                i += 1
                while i < n and toks[i] in _CONS_SET:
                    cluster.append(toks[i])
                    i += 1
                vowel = ""
                if i < n and toks[i] in _VOWEL_SET:
                    vowel = toks[i]
                    i += 1
                # Determine coda vs stacked onset when cluster has >=2 consonants
                if len(cluster) == 1:
                    if vowel or not word_sylls:
                        base = _BO_CONS[cluster[0]] + (_BO_VOWEL[vowel] if vowel else "྄")
                        word_sylls.append(base)
                    else:
                        # Word-final bare consonant becomes coda of preceding syllable
                        word_sylls[-1] += _BO_CONS[cluster[0]]
                else:
                    # Stack consonants cleanly using Tibetan subjoined forms (strictly within word_sylls!)
                    if len(cluster) == 2 and (cluster[0], cluster[1]) in _BO_STACKABLE_PAIRS:
                        c0, c1 = cluster
                        if c0 in ("d", "r", "n", "m", "t", "k", "p", "b") and c1 not in _BO_ONSET_GLIDES and word_sylls and not vowel:
                            word_sylls[-1] += _BO_CONS[c0] + _BO_SUB[c1]
                        elif c0 in ("d", "r") and c1 in ("m", "t", "d", "dh", "v", "n", "ṇ", "k", "g", "b", "bh", "p") and word_sylls:
                            if c0 == "d" and c1 == "m":
                                word_sylls[-1] = word_sylls[-1] + _BO_CONS[c0] + _BO_SUB[c1] + _BO_VOWEL.get(vowel, "")
                            elif c0 == "r" and c1 != "y":
                                word_sylls[-1] = word_sylls[-1] + _BO_CONS[c0] + _BO_SUB[c1] + _BO_VOWEL.get(vowel, "")
                            else:
                                word_sylls.append(_BO_CONS[c0] + _BO_SUB[c1] + _BO_VOWEL.get(vowel, ""))
                        else:
                            word_sylls.append(_BO_CONS[c0] + _BO_SUB[c1] + _BO_VOWEL.get(vowel, ""))
                    else:
                        # General multi-consonant cluster: stack all subjoined
                        stack = _BO_CONS[cluster[0]] + "".join(_BO_SUB[c] for c in cluster[1:])
                        if vowel:
                            word_sylls.append(stack + _BO_VOWEL[vowel])
                        elif word_sylls:
                            word_sylls[-1] += stack
                        else:
                            word_sylls.append(stack)
                while i < n and toks[i] in ("ṃ", "ḥ"):
                    if word_sylls:
                        word_sylls[-1] += "ཾ" if toks[i] == "ṃ" else "ཿ"
                    i += 1
            elif t in _VOWEL_SET:
                base = "ཨ" + _BO_VOWEL[t]
                i += 1
                while i < n and toks[i] in ("ṃ", "ḥ"):
                    base += "ཾ" if toks[i] == "ṃ" else "ཿ"
                    i += 1
                word_sylls.append(base)
            elif t == "ṃ":
                if word_sylls:
                    word_sylls[-1] += "ཾ"
                i += 1
            elif t == "ḥ":
                if word_sylls:
                    word_sylls[-1] += "ཿ"
                i += 1
            else:
                i += 1
        sylls.extend(word_sylls)
    return "་".join(sylls) + ("།" if sylls else "")


# ==============================================================================
# 5. Japanese Katakana (`ja`) with Authentic y-Glide & Mantra Conventions
# ==============================================================================

_JA_VOWEL: dict[str, str] = {
    "a": "ア", "ā": "アー", "i": "イ", "ī": "イー", "u": "ウ", "ū": "ウー",
    "ṛ": "リ", "ṝ": "リー", "ḷ": "リ", "ḹ": "リー",
    "e": "エー", "ai": "アイ", "o": "オー", "au": "アウ",
}
_JA_CV: dict[str, dict[str, str]] = {
    "k":  {"a": "カ", "ā": "カー", "i": "キ", "ī": "キー", "u": "ク", "ū": "クー", "e": "ケー", "ai": "カイ", "o": "コー", "au": "カウ", "ṛ": "クリ"},
    "kh": {"a": "カ", "ā": "カー", "i": "キ", "ī": "キー", "u": "ク", "ū": "クー", "e": "ケー", "ai": "カイ", "o": "コー", "au": "カウ", "ṛ": "クリ"},
    "g":  {"a": "ガ", "ā": "ガー", "i": "ギ", "ī": "ギー", "u": "グ", "ū": "グー", "e": "ゲー", "ai": "ガイ", "o": "ゴー", "au": "ガウ", "ṛ": "グリ"},
    "gh": {"a": "ガ", "ā": "ガー", "i": "ギ", "ī": "ギー", "u": "グ", "ū": "グー", "e": "ゲー", "ai": "ガイ", "o": "ゴー", "au": "ガウ", "ṛ": "グリ"},
    "ṅ":  {"a": "ンガ", "ā": "ンガー", "i": "ンギ", "ī": "ンギー", "u": "ング", "ū": "ングー", "e": "ンゲー", "ai": "ンガイ", "o": "ンゴー", "au": "ンガウ", "ṛ": "ングリ"},
    "c":  {"a": "チャ", "ā": "チャー", "i": "チ", "ī": "チー", "u": "チュ", "ū": "チュー", "e": "チェー", "ai": "チャイ", "o": "チョー", "au": "チャウ", "ṛ": "チリ"},
    "ch": {"a": "チャ", "ā": "チャー", "i": "チ", "ī": "チー", "u": "チュ", "ū": "チュー", "e": "チェー", "ai": "チャイ", "o": "チョー", "au": "チャウ", "ṛ": "チリ"},
    "j":  {"a": "ジャ", "ā": "ジャー", "i": "ジ", "ī": "ジー", "u": "ジュ", "ū": "ジュー", "e": "ジェー", "ai": "ジャイ", "o": "ジョー", "au": "ジャウ", "ṛ": "ジリ"},
    "jh": {"a": "ジャ", "ā": "ジャー", "i": "ジ", "ī": "ジー", "u": "ジュ", "ū": "ジュー", "e": "ジェー", "ai": "ジャイ", "o": "ジョー", "au": "ジャウ", "ṛ": "ジリ"},
    "ñ":  {"a": "ニャ", "ā": "ニャー", "i": "ニ", "ī": "ニー", "u": "ニュ", "ū": "ニュー", "e": "ニェー", "ai": "ニャイ", "o": "ニョー", "au": "ニャウ", "ṛ": "ニリ"},
    "t":  {"a": "タ", "ā": "ター", "i": "ティ", "ī": "ティー", "u": "トゥ", "ū": "トゥー", "e": "テー", "ai": "タイ", "o": "トー", "au": "タウ", "ṛ": "トリ"},
    "th": {"a": "タ", "ā": "ター", "i": "ティ", "ī": "ティー", "u": "トゥ", "ū": "トゥー", "e": "テー", "ai": "タイ", "o": "トー", "au": "タウ", "ṛ": "トリ"},
    "d":  {"a": "ダ", "ā": "ダー", "i": "ディ", "ī": "ディー", "u": "ドゥ", "ū": "ドゥー", "e": "デー", "ai": "ダイ", "o": "ドー", "au": "ダウ", "ṛ": "ドリ"},
    "dh": {"a": "ダ", "ā": "ダー", "i": "ディ", "ī": "ディー", "u": "ドゥ", "ū": "ドゥー", "e": "デー", "ai": "ダイ", "o": "ドー", "au": "ダウ", "ṛ": "ドリ"},
    "n":  {"a": "ナ", "ā": "ナー", "i": "ニ", "ī": "ニー", "u": "ヌ", "ū": "ヌー", "e": "ネー", "ai": "ナイ", "o": "ノー", "au": "ナウ", "ṛ": "ヌリ"},
    "p":  {"a": "パ", "ā": "パー", "i": "ピ", "ī": "ピー", "u": "プ", "ū": "プー", "e": "ペー", "ai": "パイ", "o": "ポー", "au": "パウ", "ṛ": "プリ"},
    "ph": {"a": "パ", "ā": "パー", "i": "ピ", "ī": "ピー", "u": "プ", "ū": "プー", "e": "ペー", "ai": "パイ", "o": "ポー", "au": "パウ", "ṛ": "プリ"},
    "b":  {"a": "バ", "ā": "バー", "i": "ビ", "ī": "ビー", "u": "ブ", "ū": "ブー", "e": "ベー", "ai": "バイ", "o": "ボー", "au": "バウ", "ṛ": "ブリ"},
    "bh": {"a": "バ", "ā": "バー", "i": "ビ", "ī": "ビー", "u": "ブ", "ū": "ブー", "e": "ベー", "ai": "バイ", "o": "ボー", "au": "バウ", "ṛ": "ブリ"},
    "m":  {"a": "マ", "ā": "マー", "i": "ミ", "ī": "ミー", "u": "ム", "ū": "ムー", "e": "メー", "ai": "マイ", "o": "モー", "au": "マウ", "ṛ": "ムリ"},
    "y":  {"a": "ヤ", "ā": "ヤー", "i": "イ", "ī": "イー", "u": "ユ", "ū": "ユー", "e": "イェー", "ai": "ヤイ", "o": "ヨー", "au": "ヤウ", "ṛ": "イリ"},
    "r":  {"a": "ラ", "ā": "ラー", "i": "リ", "ī": "リー", "u": "ル", "ū": "ルー", "e": "レー", "ai": "ライ", "o": "ロー", "au": "ラウ", "ṛ": "リ"},
    "l":  {"a": "ラ", "ā": "ラー", "i": "リ", "ī": "リー", "u": "ル", "ū": "ルー", "e": "レー", "ai": "ライ", "o": "ロー", "au": "ラウ", "ṛ": "リ"},
    "v":  {"a": "ヴァ", "ā": "ヴァー", "i": "ヴィ", "ī": "ヴィー", "u": "ヴ", "ū": "ヴー", "e": "ヴェー", "ai": "ヴァイ", "o": "ヴォー", "au": "ヴァウ", "ṛ": "ヴリ"},
    "ś":  {"a": "シャ", "ā": "シャー", "i": "シ", "ī": "シー", "u": "シュ", "ū": "シュー", "e": "シェー", "ai": "シャイ", "o": "ショー", "au": "シャウ", "ṛ": "シリ"},
    "ṣ":  {"a": "シャ", "ā": "シャー", "i": "シ", "ī": "シー", "u": "シュ", "ū": "シュー", "e": "シェー", "ai": "シャイ", "o": "ショー", "au": "シャウ", "ṛ": "シリ"},
    "s":  {"a": "サ", "ā": "サー", "i": "シ", "ī": "シー", "u": "ス", "ū": "スー", "e": "セー", "ai": "サイ", "o": "ソー", "au": "サウ", "ṛ": "スリ"},
    "h":  {"a": "ハ", "ā": "ハー", "i": "ヒ", "ī": "ヒー", "u": "フ", "ū": "フー", "e": "ヘー", "ai": "ハイ", "o": "ホー", "au": "ハウ", "ṛ": "フリ"},
}
for _ret, _den in (("ṭ", "t"), ("ṭh", "th"), ("ḍ", "d"), ("ḍh", "dh"), ("ṇ", "n")):
    _JA_CV[_ret] = _JA_CV[_den]

_JA_Y_GLIDE: dict[str, dict[str, str]] = {
    "k":  {"a": "キャ", "ā": "キャー", "u": "キュ", "ū": "キュー", "e": "キェー", "o": "キョー", "ai": "キャイ", "au": "キャウ"},
    "kh": {"a": "キャ", "ā": "キャー", "u": "キュ", "ū": "キュー", "e": "キェー", "o": "キョー", "ai": "キャイ", "au": "キャウ"},
    "g":  {"a": "ギャ", "ā": "ギャー", "u": "ギュ", "ū": "ギュー", "e": "ギェー", "o": "ギョー", "ai": "ギャイ", "au": "ギャウ"},
    "gh": {"a": "ギャ", "ā": "ギャー", "u": "ギュ", "ū": "ギュー", "e": "ギェー", "o": "ギョー", "ai": "ギャイ", "au": "ギャウ"},
    "c":  {"a": "チャ", "ā": "チャー", "u": "チュ", "ū": "チュー", "e": "チェー", "o": "チョー", "ai": "チャイ", "au": "チャウ"},
    "ch": {"a": "チャ", "ā": "チャー", "u": "チュ", "ū": "チュー", "e": "チェー", "o": "チョー", "ai": "チャイ", "au": "チャウ"},
    "j":  {"a": "ジャ", "ā": "ジャー", "u": "ジュ", "ū": "ジュー", "e": "ジェー", "o": "ジョー", "ai": "ジャイ", "au": "ジャウ"},
    "jh": {"a": "ジャ", "ā": "ジャー", "u": "ジュ", "ū": "ジュー", "e": "ジェー", "o": "ジョー", "ai": "ジャイ", "au": "ジャウ"},
    "t":  {"a": "テャ", "ā": "テャー", "u": "テュ", "ū": "テュー", "e": "テェー", "o": "テョー", "ai": "テャイ", "au": "テャウ"},
    "th": {"a": "テャ", "ā": "テャー", "u": "テュ", "ū": "テュー", "e": "テェー", "o": "テョー", "ai": "テャイ", "au": "テャウ"},
    "ṭ":  {"a": "テャ", "ā": "テャー", "u": "テュ", "ū": "テュー", "e": "テェー", "o": "テョー", "ai": "テャイ", "au": "テャウ"},
    "ṭh": {"a": "テャ", "ā": "テャー", "u": "テュ", "ū": "テュー", "e": "テェー", "o": "テョー", "ai": "テャイ", "au": "テャウ"},
    "d":  {"a": "デャ", "ā": "デャー", "u": "デュ", "ū": "デュー", "e": "デェー", "o": "デョー", "ai": "デャイ", "au": "デャウ"},
    "dh": {"a": "デャ", "ā": "デャー", "u": "デュ", "ū": "デュー", "e": "デェー", "o": "デョー", "ai": "デャイ", "au": "デャウ"},
    "ḍ":  {"a": "デャ", "ā": "デャー", "u": "デュ", "ū": "デュー", "e": "デェー", "o": "デョー", "ai": "デャイ", "au": "デャウ"},
    "ḍh": {"a": "デャ", "ā": "デャー", "u": "デュ", "ū": "デュー", "e": "デェー", "o": "デョー", "ai": "デャイ", "au": "デャウ"},
    "n":  {"a": "ニャ", "ā": "ニャー", "u": "ニュ", "ū": "ニュー", "e": "ニェー", "o": "ニョー", "ai": "ニャイ", "au": "ニャウ"},
    "ṇ":  {"a": "ニャ", "ā": "ニャー", "u": "ニュ", "ū": "ニュー", "e": "ニェー", "o": "ニョー", "ai": "ニャイ", "au": "ニャウ"},
    "p":  {"a": "ピャ", "ā": "ピャー", "u": "ピュ", "ū": "ピュー", "e": "ピェー", "o": "ピョー", "ai": "ピャイ", "au": "ピャウ"},
    "ph": {"a": "ピャ", "ā": "ピャー", "u": "ピュ", "ū": "ピュー", "e": "ピェー", "o": "ピョー", "ai": "ピャイ", "au": "ピャウ"},
    "b":  {"a": "ビャ", "ā": "ビャー", "u": "ビュ", "ū": "ビュー", "e": "ビェー", "o": "ビョー", "ai": "ビャイ", "au": "ビャウ"},
    "bh": {"a": "ビャ", "ā": "ビャー", "u": "ビュ", "ū": "ビュー", "e": "ビェー", "o": "ビョー", "ai": "ビャイ", "au": "ビャウ"},
    "m":  {"a": "ミャ", "ā": "ミャー", "u": "ミュ", "ū": "ミュー", "e": "ミェー", "o": "ミョー", "ai": "ミャイ", "au": "ミャウ"},
    "r":  {"a": "リャ", "ā": "リャー", "u": "リュ", "ū": "リュー", "e": "リェー", "o": "リョー", "ai": "リャイ", "au": "リャウ"},
    "l":  {"a": "リャ", "ā": "リャー", "u": "リュ", "ū": "リュー", "e": "リェー", "o": "リョー", "ai": "リャイ", "au": "リャウ"},
    "v":  {"a": "ヴャ", "ā": "ヴャー", "u": "ヴュ", "ū": "ヴュー", "e": "ヴェー", "o": "ヴョー", "ai": "ヴャイ", "au": "ヴャウ"},
    "s":  {"a": "シャ", "ā": "シャー", "u": "シュ", "ū": "シュー", "e": "シェー", "o": "ショー", "ai": "シャイ", "au": "シャウ"},
    "ś":  {"a": "シャ", "ā": "シャー", "u": "シュ", "ū": "シュー", "e": "シェー", "o": "ショー", "ai": "シャイ", "au": "シャウ"},
    "ṣ":  {"a": "シャ", "ā": "シャー", "u": "シュ", "ū": "シュー", "e": "シェー", "o": "ショー", "ai": "シャイ", "au": "シャウ"},
    "h":  {"a": "ヒャ", "ā": "ヒャー", "u": "ヒュ", "ū": "ヒュー", "e": "ヒェー", "o": "ヒョー", "ai": "ヒャイ", "au": "ヒャウ"},
}

_JA_CODA: dict[str, str] = {
    "k": "ク", "kh": "ク", "g": "グ", "gh": "グ", "ṅ": "ン", "c": "チ", "ch": "チ", "j": "ジ", "jh": "ジ", "ñ": "ン",
    "ṭ": "ト", "ṭh": "ト", "ḍ": "ド", "ḍh": "ド", "ṇ": "ン", "t": "ト", "th": "ト", "d": "ド", "dh": "ド", "n": "ン",
    "p": "プ", "ph": "プ", "b": "ブ", "bh": "ブ", "m": "ム", "y": "イ", "r": "ル", "l": "ル", "v": "ヴ", "ś": "シュ", "ṣ": "シュ", "s": "ス", "h": "フ",
}

_JA_GEMINATE_PAIRS: frozenset[tuple[str, str]] = frozenset({
    ("k", "k"), ("k", "kh"), ("g", "g"), ("g", "gh"),
    ("c", "c"), ("c", "ch"), ("j", "j"), ("j", "jh"),
    ("ṭ", "ṭ"), ("ṭ", "ṭh"), ("ḍ", "ḍ"), ("ḍ", "ḍh"),
    ("t", "t"), ("t", "th"), ("d", "d"), ("d", "dh"),
    ("p", "p"), ("p", "ph"), ("b", "b"), ("b", "bh"),
})

_JA_VISARGA_ECHO: dict[str, str] = {
    "a": "ハ", "ā": "ハ", "i": "ヒ", "ī": "ヒ",
    "u": "フ", "ū": "フ", "e": "ヘ", "ai": "ヘ",
    "o": "ホ", "au": "ホ", "ṛ": "ヒ", "ṝ": "ヒ", "ḷ": "ヒ", "ḹ": "ヒ",
}


def iast_to_katakana(iast: str) -> str:
    out: list[str] = []
    for raw in normalize_iast(iast).split():
        low = raw.lower()
        if low in ("oṃ", "om"):
            out.append("オーム")
            continue
        if low in ("hūṃ", "hum"):
            out.append("フーン")
            continue
        toks = _tokenize_iast_word(raw)
        buf: list[str] = []
        last_vowel = ""
        i, n = 0, len(toks)
        while i < n:
            t = toks[i]
            if t in _CONS_SET:
                # Handle C + y + V palatal glide clusters cleanly (e.g. bheṣajye -> ベーシャジェー)
                if i + 2 < n and toks[i + 1] == "y" and toks[i + 2] in _VOWEL_SET and t in _JA_Y_GLIDE:
                    yv = _JA_Y_GLIDE[t].get(toks[i + 2])
                    if yv:
                        buf.append(yv)
                        last_vowel = toks[i + 2]
                        i += 3
                        continue
                if i + 1 < n and toks[i + 1] in _VOWEL_SET:
                    v = toks[i + 1]
                    v_key = "ṛ" if v in ("ṛ", "ṝ", "ḷ", "ḹ") else v
                    buf.append(_JA_CV[t].get(v_key, _JA_CODA[t] + _JA_VOWEL[v]))
                    last_vowel = v
                    i += 2
                else:
                    if buf and i + 1 < n and (t, toks[i + 1]) in _JA_GEMINATE_PAIRS:
                        buf.append("ッ")
                    else:
                        buf.append(_JA_CODA[t])
                    i += 1
            elif t in _VOWEL_SET:
                buf.append(_JA_VOWEL[t])
                last_vowel = t
                i += 1
            elif t == "ṃ":
                buf.append("ン")
                i += 1
            elif t == "ḥ":
                buf.append(_JA_VISARGA_ECHO.get(last_vowel, "ハ"))
                i += 1
            else:
                buf.append(t)
                i += 1
        out.append("".join(buf))
    return " ".join(out)


# ==============================================================================
# 6. Korean Hangul (`ko`)
# ==============================================================================

_KO_L: dict[str, int] = {
    "g": 0, "gh": 0, "k": 15, "kh": 15, "ṅ": 11, "d": 3, "dh": 3, "ḍ": 3, "ḍh": 3,
    "t": 16, "th": 16, "ṭ": 16, "ṭh": 16, "n": 2, "ṇ": 2, "ñ": 2, "r": 5, "l": 5,
    "m": 6, "b": 7, "bh": 7, "v": 7, "p": 17, "ph": 17, "s": 9, "ś": 9, "ṣ": 9,
    "j": 12, "jh": 12, "c": 14, "ch": 14, "h": 18, "y": 11,
}
_KO_V: dict[str, int] = {
    "a": 0, "ā": 0, "ai": 1, "e": 5, "o": 8, "au": 8, "u": 13, "ū": 13,
    "i": 20, "ī": 20, "ṛ": 18, "ṝ": 18, "ḷ": 18, "ḹ": 18,
}
_KO_V_Y: dict[str, int] = {
    "a": 2, "ā": 2, "e": 7, "o": 12, "u": 17, "ū": 17, "i": 20, "ī": 20, "ai": 3, "au": 12, "ṛ": 20,
}
_KO_T: dict[str, int] = {
    "k": 1, "g": 1, "n": 4, "ṇ": 4, "ñ": 4, "t": 7, "d": 7, "ṭ": 7, "ḍ": 7,
    "r": 8, "l": 8, "m": 16, "p": 17, "b": 17, "s": 19, "ś": 19, "ṣ": 19, "ṅ": 21, "ṃ": 21,
}


def _hangul(l_idx: int, v_idx: int, t_idx: int = 0) -> str:
    return chr(0xAC00 + (l_idx * 21 + v_idx) * 28 + t_idx)


def _ko_anusvara_t(next_tok: str) -> int:
    """Pāṇinian anusvāra coda assimilation: labials/final -> ㅁ(16), velars/sibilants -> ㅇ(21), dentals/palatals -> ㄴ(4)."""
    if not next_tok or next_tok in ("p", "ph", "b", "bh", "m", "v"):
        return 16
    if next_tok in ("k", "kh", "g", "gh", "ṅ", "s", "ś", "ṣ", "h"):
        return 21
    return 4


def iast_to_hangul(iast: str) -> str:
    out: list[str] = []
    for raw in normalize_iast(iast).split():
        low = raw.lower()
        if low in ("oṃ", "om"):
            out.append("옴")
            continue
        if low in ("hūṃ", "hum"):
            out.append("훔")
            continue
        if low == "svāhā":
            out.append("스바하")
            continue
        toks = _tokenize_iast_word(raw)
        buf: list[str] = []
        i, n = 0, len(toks)
        while i < n:
            t = toks[i]
            if t in _CONS_SET:
                if i + 1 < n and toks[i + 1] in _VOWEL_SET:
                    v = toks[i + 1]
                    l_idx = _KO_L.get(t, 11)
                    i += 2
                    t_idx = 0
                    if i < n and toks[i] == "ṃ":
                        nxt_c = toks[i + 1] if i + 1 < n else ""
                        t_idx = _ko_anusvara_t(nxt_c)
                        i += 1
                    elif i < n and toks[i] in ("m", "n", "ṇ", "ṅ", "r", "l") and (i + 1 == n or toks[i + 1] not in _VOWEL_SET):
                        t_idx = _KO_T.get(toks[i], 0)
                        i += 1
                    if v in ("ṛ", "ṝ", "ḷ", "ḹ"):
                        if t in ("r", "l"):
                            buf.append(_hangul(5, 20, t_idx))
                        else:
                            buf.append(_hangul(l_idx, 18, 0) + _hangul(5, 20, t_idx))
                    else:
                        v_idx = _KO_V_Y.get(v, 20) if t in ("y", "ñ") else _KO_V.get(v, 0)
                        buf.append(_hangul(l_idx, v_idx, t_idx))
                else:
                    buf.append(_hangul(_KO_L.get(t, 11), 18, 0))
                    i += 1
            elif t in _VOWEL_SET:
                i += 1
                t_idx = 0
                if i < n and toks[i] == "ṃ":
                    nxt_c = toks[i + 1] if i + 1 < n else ""
                    t_idx = _ko_anusvara_t(nxt_c)
                    i += 1
                elif i < n and toks[i] in ("m", "n", "ṇ", "ṅ", "r", "l") and (i + 1 == n or toks[i + 1] not in _VOWEL_SET):
                    t_idx = _KO_T.get(toks[i], 0)
                    i += 1
                if t in ("ṛ", "ṝ", "ḷ", "ḹ"):
                    buf.append(_hangul(5, 20, t_idx))
                else:
                    buf.append(_hangul(11, _KO_V.get(t, 0), t_idx))
            elif t == "ṃ":
                buf.append("음")
                i += 1
            elif t == "ḥ":
                buf.append("하")
                i += 1
            else:
                buf.append(t)
                i += 1
        out.append("".join(buf))
    return " ".join(out)


# ==============================================================================
# 7. Cyrillic (`ru`, `uk`, `mn`) & Arabic (`ar`)
# ==============================================================================

_CYR_BASE: dict[str, str] = {
    "a": "а", "ā": "а", "i": "и", "ī": "и", "u": "у", "ū": "у", "ṛ": "ри", "ṝ": "ри", "ḷ": "ли", "ḹ": "ли",
    "e": "е", "ai": "ай", "o": "о", "au": "ау",
    "k": "к", "kh": "кх", "g": "г", "gh": "гх", "ṅ": "нг", "c": "ч", "ch": "чх", "j": "дж", "jh": "джх", "ñ": "нь",
    "ṭ": "т", "ṭh": "тх", "ḍ": "д", "ḍh": "дх", "ṇ": "н", "t": "т", "th": "тх", "d": "д", "dh": "дх", "n": "н",
    "p": "п", "ph": "пх", "b": "б", "bh": "бх", "m": "м", "y": "й", "r": "р", "l": "л", "v": "в",
    "ś": "ш", "ṣ": "ш", "s": "с", "h": "х", "ṃ": "м", "ḥ": "х",
}
_AR_BASE: dict[str, str] = {
    "a": "َ", "ā": "ا", "i": "ِ", "ī": "ي", "u": "ُ", "ū": "و", "ṛ": "ري", "ṝ": "ري", "ḷ": "لي", "ḹ": "لي",
    "e": "ي", "ai": "اي", "o": "و", "au": "او",
    "k": "ك", "kh": "كه", "g": "غ", "gh": "غه", "ṅ": "نغ", "c": "تش", "ch": "تشه", "j": "ج", "jh": "جه", "ñ": "ني",
    "ṭ": "ط", "ṭh": "طه", "ḍ": "ض", "ḍh": "ضه", "ṇ": "ن", "t": "ت", "th": "ته", "d": "د", "dh": "ده", "n": "ن",
    "p": "ب", "ph": "به", "b": "ب", "bh": "به", "m": "م", "y": "ي", "r": "ر", "l": "ل", "v": "و",
    "ś": "ش", "ṣ": "ش", "s": "س", "h": "ه", "ṃ": "م", "ḥ": "ه",
}


def iast_to_cyrillic(iast: str, lang: str) -> str:
    mp = dict(_CYR_BASE)
    if lang == "uk":
        mp.update({"i": "і", "ī": "і", "e": "е", "y": "й"})
    elif lang == "mn":
        mp.update({"j": "ж", "jh": "жх", "v": "в", "h": "х"})
    out: list[str] = []
    for raw in normalize_iast(iast).split():
        low = raw.lower()
        if low in ("oṃ", "om"):
            out.append("ом")
            continue
        if low in ("hūṃ", "hum"):
            out.append("хум")
            continue
        toks = _tokenize_iast_word(raw)
        buf: list[str] = []
        i, n = 0, len(toks)
        while i < n:
            t = toks[i]
            nxt = toks[i + 1] if i + 1 < n else ""
            after_cons = i > 0 and toks[i - 1] in _CONS_SET
            if t == "y" and nxt in _VOWEL_SET:
                if nxt in ("a", "ā"):
                    buf.append("ья" if (after_cons and lang in ("ru", "mn")) else "я")
                elif nxt in ("u", "ū"):
                    buf.append("ью" if (after_cons and lang in ("ru", "mn")) else "ю")
                elif nxt == "e":
                    if lang == "uk":
                        buf.append("є")
                    else:
                        buf.append("ье" if after_cons else "е")
                elif nxt == "o":
                    buf.append("ьо" if after_cons else "йо")
                elif nxt in ("i", "ī"):
                    if lang == "uk":
                        buf.append("і" if after_cons else "ї")
                    else:
                        buf.append("и")
                elif nxt == "ai":
                    buf.append("яй")
                elif nxt == "au":
                    buf.append("яу")
                elif nxt in ("ṛ", "ṝ"):
                    buf.append("ри")
                else:
                    buf.append("ли")
                i += 2
                continue
            if t == "ñ" and nxt in _VOWEL_SET:
                if nxt in ("a", "ā"):
                    buf.append("ня")
                elif nxt in ("u", "ū"):
                    buf.append("ню")
                elif nxt == "e":
                    buf.append("нє" if lang == "uk" else "не")
                elif nxt in ("i", "ī"):
                    buf.append("ні" if lang == "uk" else "ни")
                elif nxt == "o":
                    buf.append("ньо")
                elif nxt == "ai":
                    buf.append("няй")
                elif nxt == "au":
                    buf.append("няу")
                elif nxt in ("ṛ", "ṝ"):
                    buf.append("нри")
                else:
                    buf.append("нли")
                i += 2
                continue
            buf.append(mp.get(t, t))
            i += 1
        out.append("".join(buf))
    return " ".join(out)


def iast_to_arabic(iast: str) -> str:
    out: list[str] = []
    for raw in normalize_iast(iast).split():
        low = raw.lower()
        if low in ("oṃ", "om"):
            out.append("أوم")
            continue
        if low in ("hūṃ", "hum"):
            out.append("هوم")
            continue
        toks = _tokenize_iast_word(raw)
        buf: list[str] = []
        for idx, t in enumerate(toks):
            if idx == 0 and t in _VOWEL_SET:
                buf.append({
                    "a": "أ", "ā": "آ", "i": "إي", "ī": "إي", "u": "أو", "ū": "أو",
                    "ṛ": "ري", "ṝ": "ري", "ḷ": "لي", "ḹ": "لي",
                    "e": "إي", "o": "أو", "ai": "أي", "au": "أو",
                }.get(t, "أ"))
            elif t == "a":
                if idx > 0 and toks[idx - 1] in _CONS_SET:
                    buf.append(_AR_BASE["a"])  # retain short Fatha (\u064e)
                else:
                    buf.append("أَ")
            else:
                buf.append(_AR_BASE.get(t, t))
        out.append("".join(buf))
    return " ".join(out)


# ==============================================================================
# 8. Latin-Script Pronunciation Guides & Modern Simplified Chinese Approximation
# ==============================================================================

_LATIN_RULES: dict[str, dict[str, str]] = {
    "en": {"ā": "aa", "ī": "ee", "ū": "oo", "au": "ow", "c": "ch", "ch": "chh", "jh": "jh", "ph": "p-h", "th": "t-h", "ś": "sh", "ṣ": "sh", "ñ": "ny", "ṅ": "ng", "ṭ": "t", "ṭh": "t-h", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "ree", "ḷ": "li", "ḹ": "lee", "ṃ": "m", "ḥ": "h"},
    "fr": {"ā": "â", "ī": "î", "ū": "ou", "u": "ou", "c": "tch", "ch": "tch", "j": "dj", "jh": "djh", "ś": "ch", "ṣ": "ch", "ñ": "gn", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rî", "ḷ": "li", "ḹ": "lî", "ṃ": "m", "ḥ": "h"},
    "de": {"ā": "aa", "ī": "ie", "ū": "uh", "c": "tsch", "ch": "tsch", "j": "dsch", "jh": "dschh", "ś": "sch", "ṣ": "sch", "y": "j", "v": "w", "ñ": "nj", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rie", "ḷ": "li", "ḹ": "lie", "ṃ": "m", "ḥ": "h"},
    "es": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "ch", "ch": "ch", "j": "y", "jh": "yh", "ś": "sh", "ṣ": "sh", "ñ": "ñ", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rii", "ḷ": "li", "ḹ": "lii", "ṃ": "m", "ḥ": "h"},
    "pt": {"ā": "á", "ī": "í", "ū": "ú", "c": "tch", "ch": "tch", "jh": "jh", "ś": "x", "ṣ": "x", "ñ": "nh", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rí", "ḷ": "li", "ḹ": "lí", "ṃ": "m", "ḥ": "h"},
    "it": {"ā": "aa", "ī": "ii", "ū": "uu", "jh": "jh", "ñ": "gn", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rii", "ḷ": "li", "ḹ": "lii", "ṃ": "m", "ḥ": "h"},
    "pl": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "cz", "ch": "cz", "j": "dż", "jh": "dżh", "ś": "sz", "ṣ": "sz", "y": "j", "v": "w", "ñ": "ń", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rii", "ḷ": "li", "ḹ": "lii", "ṃ": "m", "ḥ": "h"},
    "tr": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "ç", "ch": "ç", "j": "c", "jh": "ch", "ś": "ş", "ṣ": "ş", "ñ": "ny", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rii", "ḷ": "li", "ḹ": "lii", "ṃ": "m", "ḥ": "h"},
    "nl": {"ā": "aa", "ī": "ie", "ū": "oe", "u": "oe", "c": "tsj", "ch": "tsj", "j": "dzj", "jh": "dzjh", "ś": "sj", "ṣ": "sj", "y": "j", "ñ": "nj", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rie", "ḷ": "li", "ḹ": "lie", "ṃ": "m", "ḥ": "h"},
    "id": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "c", "j": "j", "jh": "jh", "ś": "sy", "ṣ": "sy", "ñ": "ny", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rii", "ḷ": "li", "ḹ": "lii", "ṃ": "m", "ḥ": "h"},
    "ms": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "c", "j": "j", "jh": "jh", "ś": "sy", "ṣ": "sy", "ñ": "ny", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṛ": "ri", "ṝ": "rii", "ḷ": "li", "ḹ": "lii", "ṃ": "m", "ḥ": "h"},
    "vi": {"ā": "a", "ī": "i", "ū": "u", "c": "ch", "j": "gi", "jh": "gih", "ś": "x", "ṣ": "s", "ñ": "nh", "ṅ": "ng", "ṭ": "t", "ṭh": "th", "ḍ": "đ", "ḍh": "đh", "ṇ": "n", "ṛ": "ri", "ṝ": "ri", "ḷ": "li", "ḹ": "li", "ṃ": "m", "ḥ": "h"},
}


def _render_latin_approx(norm_iast: str, lang: str) -> str:
    mp = _LATIN_RULES[lang]
    words: list[str] = []
    for w in norm_iast.split():
        low = w.lower()
        if low in ("oṃ", "om"):
            words.append("om")
            continue
        if lang == "en" and low in ("hūṃ", "hum"):
            words.append("hoom")
            continue
        toks = _tokenize_iast_word(w)
        buf: list[str] = []
        n = len(toks)
        for idx, t in enumerate(toks):
            nxt = toks[idx + 1] if idx + 1 < n else ""
            if lang == "it":
                # Context-sensitive Italian soft c/g/sc: insert `i` ONLY before back vowels, NEVER before consonants/front vowels!
                back_v = nxt in ("a", "ā", "o", "u", "ū", "ai", "au")
                front_v = nxt in ("i", "ī", "e")
                if t in ("c", "ch"):
                    buf.append("ci" if back_v else "c")
                elif t in ("j", "jh"):
                    buf.append("gi" if back_v else ("g" if front_v else "j"))
                elif t in ("ś", "ṣ"):
                    buf.append("sci" if back_v else ("sc" if front_v else "sh"))
                else:
                    buf.append(mp.get(t, t))
            elif lang == "vi" and t in ("j", "jh"):
                # Context-sensitive Vietnamese j/jh: avoid spurious extra `i` in `vajra` -> `vadra`, `jvāla` -> `dvala`, `jina` -> `gina`
                asp = "h" if t == "jh" else ""
                if nxt in ("i", "ī"):
                    buf.append("g" + asp)
                elif nxt in _VOWEL_SET:
                    buf.append("gi" + asp)
                else:
                    buf.append("d" + asp)
            else:
                buf.append(mp.get(t, t))
        words.append("".join(buf))
    return " ".join(words)


# Complete Simplified Chinese phonetic syllable map (includes ALL diphthongs `ai`/`au` & clusters!)
_ZH_SYLL: dict[str, str] = {
    "a": "阿", "ā": "啊", "i": "伊", "ī": "依", "u": "乌", "ū": "呜", "e": "诶", "o": "欧", "ai": "艾", "au": "奥", "ṛ": "日", "ṝ": "日", "ḷ": "里", "ḹ": "里",
    "ka": "嘎", "kā": "嘎", "ki": "基", "ku": "古", "ke": "给", "ko": "高", "kai": "凯", "kau": "考", "kṛ": "克里",
    "kha": "卡", "khā": "卡", "khi": "奇", "khu": "库", "khe": "凯", "kho": "考", "khai": "凯", "khau": "考",
    "ga": "嘎", "gā": "嘎", "gi": "吉", "gu": "古", "ge": "给", "go": "高", "gai": "盖", "gau": "高", "gṛ": "格里",
    "gha": "嘎", "ghā": "嘎", "ghi": "吉", "ghu": "古", "ghe": "给", "gho": "高", "ghai": "盖", "ghau": "高",
    "ca": "查", "cā": "查", "ci": "奇", "cu": "出", "ce": "切", "co": "乔", "cai": "才", "cau": "超", "cṛ": "奇里",
    "ja": "佳", "jā": "佳", "ji": "吉", "ju": "朱", "je": "杰", "jo": "乔", "jai": "杰", "jau": "焦", "jṛ": "吉里",
    "ña": "尼亚", "ñā": "尼亚", "ñi": "尼", "ñu": "纽", "ñe": "涅", "ño": "纽", "ñai": "乃", "ñau": "闹",
    "ta": "达", "tā": "达", "ti": "迪", "tī": "迪", "tu": "度", "te": "迭", "to": "多", "tai": "泰", "tau": "陶", "tṛ": "特里",
    "tha": "他", "thā": "他", "thi": "提", "thu": "图", "the": "太", "tho": "托", "thai": "泰", "thau": "陶",
    "da": "达", "dā": "达", "di": "迪", "du": "度", "de": "德", "do": "多", "dai": "代", "dau": "道", "dṛ": "德里",
    "dha": "达", "dhā": "达", "dhi": "迪", "dhu": "度", "dhe": "德", "dho": "多", "dhai": "代", "dhau": "道",
    "na": "那", "nā": "那", "ni": "尼", "nī": "尼", "nu": "努", "ne": "内", "no": "诺", "nai": "乃", "nau": "脑", "nṛ": "尼里",
    "pa": "巴", "pā": "巴", "pi": "比", "pu": "布", "pe": "贝", "po": "波", "pai": "派", "pau": "保", "pṛ": "普里",
    "pha": "帕", "phā": "帕", "phi": "皮", "phu": "普", "phe": "佩", "pho": "颇", "phai": "派", "phau": "泡",
    "ba": "巴", "bā": "巴", "bi": "比", "bu": "布", "be": "贝", "bo": "博", "bai": "拜", "bau": "宝", "bṛ": "布里",
    "bha": "巴", "bhā": "巴", "bhi": "比", "bhu": "布", "bhe": "贝", "bho": "博", "bhai": "拜", "bhau": "宝", "bhṛ": "布里",
    "ma": "玛", "mā": "玛", "mi": "米", "mu": "姆", "me": "梅", "mo": "摩", "mai": "迈", "mau": "茂", "mṛ": "姆里",
    "ya": "雅", "yā": "雅", "yi": "伊", "yu": "优", "ye": "耶", "yo": "约", "yai": "耶", "yau": "耀",
    "ra": "拉", "rā": "拉", "ri": "里", "rī": "里", "ru": "鲁", "re": "雷", "ro": "罗", "rai": "赖", "rau": "饶",
    "la": "拉", "lā": "拉", "li": "利", "lu": "卢", "le": "雷", "lo": "罗", "lai": "莱", "lau": "劳",
    "va": "瓦", "vā": "瓦", "vi": "维", "vī": "维", "vu": "乌", "ve": "韦", "vo": "沃", "vai": "外", "vau": "沃", "vṛ": "维里",
    "śa": "沙", "śā": "沙", "śi": "希", "śu": "舒", "śe": "谢", "śo": "肖", "śai": "晒", "śau": "少", "śṛ": "希里",
    "ṣa": "沙", "ṣā": "沙", "ṣi": "希", "ṣu": "舒", "ṣe": "谢", "ṣo": "肖", "ṣai": "晒", "ṣau": "少", "ṣṛ": "希里",
    "sa": "萨", "sā": "萨", "si": "西", "su": "苏", "se": "塞", "so": "索", "sai": "赛", "sau": "扫", "sṛ": "斯里",
    "ha": "哈", "hā": "哈", "hi": "希", "hu": "呼", "hū": "呼", "he": "黑", "ho": "霍", "hai": "海", "hau": "豪", "hṛ": "赫里",
}
_ZH_CODA: dict[str, str] = {
    "k": "克", "kh": "卡", "g": "格", "gh": "格", "ṅ": "恩",
    "c": "奇", "ch": "奇", "j": "吉", "jh": "吉", "ñ": "尼",
    "t": "特", "th": "特", "d": "德", "dh": "德", "n": "恩",
    "p": "普", "ph": "帕", "b": "布", "bh": "巴", "m": "姆",
    "y": "伊", "r": "尔", "l": "尔", "v": "瓦", "ś": "希", "ṣ": "希", "s": "斯", "h": "赫",
}
_ZH_SPECIAL_WORDS: dict[str, str] = {
    "oṃ": "嗡", "om": "嗡",
    "hūṃ": "吽", "hum": "吽",
    "hrīḥ": "赫利", "hrih": "赫利",
    "āḥ": "阿", "ah": "阿",
    "phaṭ": "帕特", "phat": "帕特",
    "svāhā": "娑哈", "svaha": "娑哈",
    "trāṃ": "特蓝",
}


_ZH_NASAL_SYLL: dict[str, str] = {
    # -an
    "kan": "甘", "khan": "坎", "gan": "甘", "can": "展", "jan": "占",
    "tan": "丹", "than": "坦", "dan": "丹", "dhan": "丹", "nan": "难",
    "pan": "班", "phan": "潘", "ban": "班", "bhan": "班", "man": "曼",
    "yan": "延", "ran": "兰", "lan": "兰", "van": "万",
    "śan": "善", "ṣan": "善", "san": "桑", "han": "汉",
    # -in
    "kin": "金", "khin": "钦", "gin": "金", "cin": "亲", "jin": "金",
    "tin": "丁", "thin": "廷", "din": "丁", "dhin": "丁", "nin": "宁",
    "pin": "宾", "phin": "品", "bin": "宾", "bhin": "宾", "min": "敏",
    "yin": "因", "rin": "林", "lin": "林", "vin": "文",
    "śin": "欣", "ṣin": "欣", "sin": "辛", "hin": "欣",
    # -un
    "kun": "昆", "khun": "昆", "gun": "滚", "cun": "准", "jun": "军",
    "tun": "敦", "thun": "吞", "dun": "敦", "dhun": "敦", "nun": "嫩",
    "pun": "奔", "phun": "喷", "bun": "奔", "bhun": "奔", "mun": "门",
    "yun": "云", "run": "伦", "lun": "伦", "vun": "文",
    "śun": "顺", "ṣun": "顺", "sun": "孙", "hun": "浑",
}
_ZH_NG_SYLL: dict[str, str] = {
    "saṃ": "桑", "maṃ": "芒", "taṃ": "当", "thaṃ": "汤", "daṃ": "当", "dhaṃ": "当",
    "kaṃ": "冈", "khaṃ": "康", "gaṃ": "冈", "paṃ": "邦", "phaṃ": "庞", "baṃ": "邦", "bhaṃ": "邦",
    "vaṃ": "旺", "raṃ": "朗", "laṃ": "朗", "haṃ": "杭",
    "śaṃ": "商", "ṣaṃ": "商", "caṃ": "昌", "jaṃ": "章", "naṃ": "囊", "yaṃ": "扬",
}


def iast_to_zh_approx(iast: str) -> str:
    out: list[str] = []
    for raw in normalize_iast(iast).split():
        low = raw.lower()
        if low in _ZH_SPECIAL_WORDS:
            out.append(_ZH_SPECIAL_WORDS[low])
            continue
        toks = _tokenize_iast_word(raw)
        buf: list[str] = []
        i, n = 0, len(toks)
        while i < n:
            t = toks[i]
            if t in _CONS_SET and i + 1 < n and toks[i + 1] in _VOWEL_SET:
                c_norm = {"ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṅ": "n", "ch": "c", "jh": "j", "gh": "g"}.get(t, t)
                v_raw = toks[i + 1]
                v_norm = {"ā": "a", "ī": "i", "ū": "u", "ṝ": "ṛ", "ḷ": "l", "ḹ": "l"}.get(v_raw, v_raw)
                # Special canonical syllable `hūṃ` inside compound words
                if t == "h" and v_raw in ("ū", "u") and i + 2 < n and toks[i + 2] == "ṃ":
                    buf.append("吽")
                    i += 3
                    continue
                if v_raw in ("ḷ", "ḹ"):
                    buf.append(_ZH_CODA.get(c_norm, "") + "里")
                    i += 2
                    continue
                # Fuse C + (a/ā/i/ī/u/ū) + nasal coda cleanly (e.g. cunde -> 准爹, maṇḍala -> 曼达拉)
                if (
                    v_norm in ("a", "i", "u")
                    and i + 2 < n
                    and toks[i + 2] in ("n", "ṇ", "ñ", "ṅ")
                    and (i + 3 == n or toks[i + 3] not in _VOWEL_SET)
                ):
                    nasal_ch = _ZH_NASAL_SYLL.get(c_norm + v_norm + "n")
                    if nasal_ch:
                        buf.append(nasal_ch)
                        i += 3
                        continue
                # Fuse C + (a/ā) + ṃ before velars/sibilants (e.g. pārasaṃgate -> 巴拉桑嘎爹)
                if (
                    v_norm == "a"
                    and i + 2 < n
                    and toks[i + 2] == "ṃ"
                    and i + 3 < n
                    and toks[i + 3] in ("k", "kh", "g", "gh", "ṅ", "s", "ś", "ṣ", "h")
                ):
                    ng_ch = _ZH_NG_SYLL.get(c_norm + "aṃ")
                    if ng_ch:
                        buf.append(ng_ch)
                        i += 3
                        continue
                ch = _ZH_SYLL.get(t + v_raw) or _ZH_SYLL.get(c_norm + v_norm)
                if not ch and v_raw in ("ṛ", "ṝ"):
                    ch = _ZH_CODA.get(c_norm, "") + "里"
                if not ch:
                    ch = _ZH_SYLL.get(c_norm + "a", "")
                buf.append(ch)
                i += 2
            elif t in _VOWEL_SET:
                buf.append(_ZH_SYLL.get(t, ""))
                i += 1
            elif t == "ṃ":
                buf.append("姆")
                i += 1
            elif t == "ḥ":
                buf.append("哈")
                i += 1
            elif t in _CONS_SET:
                c_norm = {"ṭ": "t", "ṭh": "th", "ḍ": "d", "ḍh": "dh", "ṇ": "n", "ṅ": "n"}.get(t, t)
                buf.append(_ZH_CODA.get(c_norm, ""))
                i += 1
            else:
                i += 1
        word_out = "".join(buf)
        if word_out:
            out.append(word_out)
    return " ".join(out)


def transliterate_iast_for_lang(iast: str, lang: str) -> str:
    norm = normalize_iast(iast)
    if not norm:
        return ""
    if lang in ("hi", "ne"):
        return _render_brahmic(norm, "devanagari")
    if lang in ("th", "lo", "my", "si", "km", "ta"):
        return _render_brahmic(norm, lang)
    if lang == "bo":
        return iast_to_tibetan(norm)
    if lang == "ja":
        return iast_to_katakana(norm)
    if lang == "ko":
        return iast_to_hangul(norm)
    if lang in ("ru", "uk", "mn"):
        return iast_to_cyrillic(norm, lang)
    if lang == "ar":
        return iast_to_arabic(norm)
    if lang == "zh-modern":
        return f"{norm}（近似音：{iast_to_zh_approx(norm)}）"
    if lang in _LATIN_RULES:
        return f"{norm} [{_render_latin_approx(norm, lang)}]"
    return norm


# ==============================================================================
# 9. Authoritative Multi-Source Sanskrit Dhāraṇī Index & Strict Matcher
# ==============================================================================

# Conservative Tang phonetic transliteration variant folding (SCORING ONLY — never mutates output!)
_TANG_VARIANT_FOLD = str.maketrans({
    "櫱": "孽", "蘗": "孽", "蘖": "孽",
    "麼": "摩", "麽": "摩",
    "縛": "嚩",
    "賀": "訶", "诃": "訶",
    "囉": "羅", "攞": "羅", "罗": "羅",
    "莎": "娑",
    "唎": "利", "哩": "利", "理": "利",
    "謨": "無", "莫": "無", "无": "無", "谟": "無",
    "跢": "多", "哆": "多",
    "菴": "唵", "庵": "唵",
    "䭾": "陀", "馱": "陀", "驮": "陀",
    "𩕳": "尼", "儞": "尼", "禰": "尼", "抳": "尼", "膩": "尼", "你": "尼",
    "路": "盧", "嚧": "盧", "嚕": "盧", "卢": "盧",
    "也": "耶", "夜": "耶", "野": "耶",
    "耻": "恥", "補": "捕", "甯": "寧", "抧": "枳", "踏": "蹋",
    "帝": "諦", "般": "波", "喃": "南", "准": "準", "勃": "菩",
})

_SHARD_SPECS: tuple[tuple[str, int, str], ...] = (
    ("shard-gretil.json", 90, "shard-gretil"),
    ("shard-12db.json", 85, "shard-12db"),
    ("shard-tier4.json", 80, "shard-tier4"),
    ("shard-tier5-sanskrit.json", 75, "shard-tier5-sanskrit"),
    ("shard-tier5-eastasia.json", 70, "shard-tier5-eastasia"),
    ("shard-tier5-silkroad-pali.json", 68, "shard-tier5-silkroad-pali"),
    ("shard-tier5-tibetan-a.json", 65, "shard-tier5-tibetan"),
    ("shard-tier5-tibetan-b.json", 65, "shard-tier5-tibetan"),
    ("shard-cat5-expansion-a.json", 60, "shard-cat5"),
    ("shard-cat5-expansion-b.json", 60, "shard-cat5"),
)

_MANTRA_END_IAST_RE = re.compile(r"\b(?:svāhā|hūṃ|phaṭ|bhrūṃ|dhīḥ|aḥ)\s*$", re.I)
_MANTRA_SPLIT_ZH_RE = re.compile(
    r"((?:娑[嚩婆]訶|莎訶|娑喝|吽|部林|諦)[。.]?)(?=\s*(?:唵|菴|南[無謨]|曩[謨莫]|怛))"
)
_INLINE_NOTE_STRIP_RE = re.compile(r"[(\（\[][^()（）\[\]]{0,16}[)\）\]]|(?:二合|三合)(?:引)?")


def _extract_taisho_num(cid: str) -> str:
    m = re.match(r"^T\d{2}n0*(\d+[A-Za-z]?)$", (cid or "").strip())
    return m.group(1).upper() if m else ""


def _extract_taisho_base(tnum: str) -> str:
    m = re.match(r"^0*(\d+)", (tnum or "").strip())
    return m.group(1) if m else ""


def _cjk_char_set(text: str) -> set[str]:
    return set(_CJK_CHAR_RE.findall(text or ""))


def _cjk_clean(text: str, *, fold: bool = False) -> str:
    # Normalize NFKC (collapses CJK Compatibility Ideographs like 你) and strip phonetic gloss notes
    normed = unicodedata.normalize("NFKC", text or "")
    stripped = _INLINE_NOTE_STRIP_RE.sub("", normed)
    cleaned = "".join(_CJK_CHAR_RE.findall(stripped))
    return cleaned.translate(_TANG_VARIANT_FOLD) if fold else cleaned


def _cjk_bigrams(cleaned: str) -> frozenset[str]:
    if len(cleaned) >= 2:
        return frozenset(cleaned[i : i + 2] for i in range(len(cleaned) - 1))
    return frozenset((cleaned,)) if cleaned else frozenset()


def _bigram_jaccard(bg_a: frozenset[str], bg_b: frozenset[str]) -> float:
    if not bg_a or not bg_b:
        return 0.0
    inter = len(bg_a & bg_b)
    if inter == 0:
        return 0.0
    return inter / (len(bg_a) + len(bg_b) - inter)


def _estimate_iast_syllables(iast: str) -> float:
    return float(max(1, len(_SANSKRIT_SYLL_RE.findall((iast or "").lower()))))


def _norm_title_key(title: str) -> str:
    t = re.sub(r"【[^】]*】|\([^)]*\)|（[^）]*）", "", title or "")
    t = re.sub(r"^佛[說说]", "", t.strip())
    t = re.sub(r"[經经咒呪序]$", "", t.strip())
    return re.sub(r"\s+", "", t)


def _split_curated_sub_mantras(iast: str, zh: str) -> list[tuple[str, str]]:
    """Split pipe-delimited multi-mantra curated verses ONLY when paired syllable-to-CJK parity holds."""
    if "|" not in (iast or "") or not (zh or "").strip():
        return []
    raw_segs = [s.strip() for s in iast.split("|") if s.strip()]
    if len(raw_segs) < 2:
        return []
    iast_groups: list[str] = []
    cur: list[str] = []
    for seg in raw_segs:
        cur.append(seg)
        if _MANTRA_END_IAST_RE.search(seg):
            iast_groups.append(" ".join(cur))
            cur = []
    if cur:
        if iast_groups:
            iast_groups[-1] = iast_groups[-1] + " " + " ".join(cur)
        else:
            iast_groups.append(" ".join(cur))
    if len(iast_groups) < 2:
        return []

    parts = _MANTRA_SPLIT_ZH_RE.split(zh.strip())
    zh_groups: list[str] = []
    idx = 0
    while idx < len(parts):
        chunk = parts[idx]
        if idx + 1 < len(parts):
            chunk = chunk + parts[idx + 1]
            idx += 2
        else:
            idx += 1
        chunk = chunk.strip()
        if chunk:
            zh_groups.append(chunk)

    if len(zh_groups) != len(iast_groups):
        return []

    paired: list[tuple[str, str]] = []
    for si, sz in zip(iast_groups, zh_groups):
        si_norm = normalize_iast(si)
        zh_len = len(_cjk_clean(sz))
        sylls = _estimate_iast_syllables(si_norm)
        if not si_norm or zh_len < 3:
            return []
        ratio = min(zh_len, sylls) / max(zh_len, sylls)
        if ratio < 0.45:
            return []
        paired.append((si_norm, sz))
    return paired


_BOILERPLATE_PREFIX_ZH_RE = re.compile(
    r"^(?:"
    r"(?:南無|曩無|那無|南莫|曩莫)?(?:三滿多|三曼多|三漫多|薩嚩|薩婆)?(?:沒陀|佛陀|勃陀|菩陀|怛他孽多|嚩日羅|金剛)(?:(?:冒|冐)地薩怛嚩|菩提薩埵)?(?:南|喃|赧|拿|拏|𧹞|藥)?(?:阿鉢羅底訶多舍娑那南)?"
    r"|(?:南無|曩無|那無)(?:喝羅怛那哆羅夜耶|羅怛曩怛羅耶耶|羅怛曩怛羅夜耶|佛陀耶南無達摩耶南無僧伽耶|阿利耶嚩盧枳帝爍波羅耶)"
    r"|(?:怛姪他|怛尼耶他|怛你也他|怛地耶他|但姪他|唵)"
    r")+"
)
_TADYATHA_SPLIT_ZH_RE = re.compile(r"(?:怛姪他|怛尼耶他|怛你也他|怛地耶他|但姪他)")
_BOILERPLATE_SUFFIX_ZH_RE = re.compile(
    r"(?:娑嚩訶|娑婆訶|莎嚩訶|莎訶|娑訶|吽泮吒|吽|泮吒)+$"
)
_ZH_STARTS_NAMO_RE = re.compile(r"^(?:南無|曩無|那無)")
_ZH_STARTS_SAMANTA_RE = re.compile(r"^(?:南無|曩無|那無)?(?:三滿多|三曼多|三漫多)")
_ZH_ENDS_SVAHA_RE = re.compile(r"(?:娑嚩訶|娑婆訶|莎嚩訶|莎訶|娑訶)$")
_IAST_HAS_NAMO_HEAD_RE = re.compile(r"^(?:namo|namaḥ|namas|nama\b)", re.I)
_IAST_HAS_SAMANTA_RE = re.compile(r"samanta", re.I)
_IAST_HAS_SVAHA_RE = re.compile(r"sv[āa]\s*h[āa]", re.I)


def _has_dharani_formula_mismatch(zh_fold: str, cand_iast: str) -> bool:
    """Reject candidate Sanskrit IAST that contradicts explicit opening/closing formulas in the Chinese source."""
    if not zh_fold or not cand_iast:
        return False
    iast_s = cand_iast.strip()
    if _ZH_STARTS_SAMANTA_RE.search(zh_fold) and not _IAST_HAS_SAMANTA_RE.search(iast_s[:48]):
        return True
    if _ZH_STARTS_NAMO_RE.search(zh_fold) and not _IAST_HAS_NAMO_HEAD_RE.search(iast_s[:16]):
        return True
    if _ZH_ENDS_SVAHA_RE.search(zh_fold) and not _IAST_HAS_SVAHA_RE.search(iast_s[-24:]):
        return True
    return False


def _strip_boilerplate_mantra_zh(zh_fold: str) -> str:
    """Strip common opening salutations and closing svāhā/hūṃ/phaṭ formulas without erasing bīja-only cores."""
    s = _BOILERPLATE_PREFIX_ZH_RE.sub("", zh_fold or "")
    m_tad = _TADYATHA_SPLIT_ZH_RE.search(s)
    if m_tad and m_tad.end() <= int(len(s) * 0.85) and (len(s) - m_tad.end()) >= 4:
        s = s[m_tad.end() :]
    if not s:
        return ""
    s_nosuf = _BOILERPLATE_SUFFIX_ZH_RE.sub("", s)
    # Never erase the entire remaining mantra core (e.g. seed-syllable `吽吽` in `namaḥ samantabuddhānāṃ hūṃ hūṃ`)!
    return s_nosuf if s_nosuf else s


def _is_boilerplate_salutation_only(zh_fold: str) -> bool:
    """Return True if a single-verse entry consists solely of a generic opening salutation."""
    if not zh_fold:
        return True
    s = _BOILERPLATE_PREFIX_ZH_RE.sub("", zh_fold)
    s = _BOILERPLATE_SUFFIX_ZH_RE.sub("", s)
    return len(s) < 3


def _unescape_ts_single_quoted(raw: str) -> str:
    return (raw or "").replace("\\'", "'").replace("\\\\", "\\")


def build_sanskrit_dharani_index(repo_dir: pathlib.Path) -> dict[str, Any]:
    """Index authoritative Sanskrit IAST dhāraṇīs from `src/data/corpus/*.ts` and `public/corpus/shard-*.json`."""
    by_cbeta: dict[str, list[dict[str, Any]]] = {}
    by_tnum: dict[str, list[dict[str, Any]]] = {}
    by_tnum_base: dict[str, list[dict[str, Any]]] = {}
    by_title: dict[str, list[dict[str, Any]]] = {}
    zh_entries: list[dict[str, Any]] = []
    bigram_inv: dict[str, list[int]] = {}

    def _make_entry(
        *,
        entry_id: str,
        priority: int,
        iast: str,
        zh: str,
        source: str,
        primary_cbeta: str = "",
    ) -> dict[str, Any]:
        zh_fold = _cjk_clean(zh, fold=True)
        zh_core = _strip_boilerplate_mantra_zh(zh_fold)
        return {
            "id": entry_id,
            "priority": priority,
            "iast": iast,
            "sylls": _estimate_iast_syllables(iast),
            "zh": zh,
            "zh_fold": zh_fold,
            "zh_core": zh_core,
            "zh_core_bg": _cjk_bigrams(zh_core),
            "zh_bg": _cjk_bigrams(zh_fold),
            "source": source,
            "primary_cbeta": primary_cbeta,
        }

    def add_entry(
        cids: Any,
        tnums: Any,
        title_zh: str,
        entry: dict[str, Any],
        *,
        allow_global_bigram: bool = True,
    ) -> None:
        for cid in cids:
            if cid:
                by_cbeta.setdefault(cid, []).append(entry)
        for tn in tnums:
            if not tn:
                continue
            tn_exact = re.sub(r"^0+(?=\d)", "", str(tn).strip().upper())
            if tn_exact:
                by_tnum.setdefault(tn_exact, []).append(entry)
                tn_base = _extract_taisho_base(tn_exact)
                if tn_base:
                    by_tnum_base.setdefault(tn_base, []).append(entry)
        tk = _norm_title_key(title_zh)
        if len(tk) >= 4:
            by_title.setdefault(tk, []).append(entry)
        if allow_global_bigram and len(entry["zh_fold"]) >= 6 and entry["zh_bg"]:
            eidx = len(zh_entries)
            zh_entries.append(entry)
            for bg in entry["zh_bg"]:
                bigram_inv.setdefault(bg, []).append(eidx)

    # 1. Priority 100..97: Curated core dhāraṇīs (`src/data/corpus/*.ts`)
    corpus_ts_dir = repo_dir / "src" / "data" / "corpus"
    if corpus_ts_dir.is_dir():
        for ts_file in sorted(corpus_ts_dir.glob("*.ts")):
            txt = ts_file.read_text(encoding="utf-8", errors="ignore")
            blocks = re.split(r"(?=\bid:\s*'[a-z0-9-]+',)", txt)
            for blk in blocks[1:]:
                id_m = re.search(r"id:\s*'([^']+)'", blk)
                if not id_m:
                    continue
                eid = id_m.group(1)
                t_m = re.search(r"titleZh:\s*'((?:[^'\\]|\\.)+)'", blk)
                title_zh = _unescape_ts_single_quoted(t_m.group(1)) if t_m else ""
                prim_m = re.search(r"taishoId:\s*'([^']+)'", blk) or re.search(r"cbetaXmlId:\s*'([^']+)'", blk)
                primary_cbeta = prim_m.group(1) if prim_m else ""
                cids = set(re.findall(r"\b[TFXJ]\d{2}n\d{4}[A-Za-z]?\b", blk))
                tnums = {_extract_taisho_num(c) for c in cids if _extract_taisho_num(c)}
                verses_m = re.findall(
                    r"makeVerse\(\s*(\d+),\s*'(?:[^'\\]|\\.)*',\s*'((?:[^'\\]|\\.)+)',\s*'((?:[^'\\]|\\.)*)'",
                    blk,
                )
                if not verses_m:
                    continue
                unescaped_verses = [
                    (v[0], _unescape_ts_single_quoted(v[1]), _unescape_ts_single_quoted(v[2]))
                    for v in verses_m
                ]
                full_iast = normalize_iast(" ".join(v[1] for v in unescaped_verses))
                full_zh = "".join(v[2] for v in unescaped_verses)
                if not full_iast:
                    continue
                entry = _make_entry(
                    entry_id=f"curated:{eid}",
                    priority=100,
                    iast=full_iast,
                    zh=full_zh,
                    source="curated",
                    primary_cbeta=primary_cbeta,
                )
                add_entry(cids, tnums, title_zh, entry)

                # Index individual verses for multi-verse curated entries (skip boilerplate-only salutations in global index)
                if len(unescaped_verses) > 1:
                    for v_num, v_iast_raw, v_zh in unescaped_verses:
                        v_iast = normalize_iast(v_iast_raw)
                        if len(v_iast) >= 6:
                            v_entry = _make_entry(
                                entry_id=f"curated:{eid}:v{v_num}",
                                priority=98,
                                iast=v_iast,
                                zh=v_zh,
                                source="curated",
                                primary_cbeta=primary_cbeta,
                            )
                            is_sal_only = _is_boilerplate_salutation_only(v_entry["zh_fold"])
                            add_entry(
                                cids,
                                tnums,
                                title_zh,
                                v_entry,
                                allow_global_bigram=not is_sal_only,
                            )

                # Index validated pipe-delimited sub-mantras (e.g. Cintāmaṇicakra Fundamental / Heart / Upahṛdaya)
                for v_num, v_iast_raw, v_zh in unescaped_verses:
                    sub_mantras = _split_curated_sub_mantras(v_iast_raw, v_zh)
                    for m_idx, (m_iast, m_zh) in enumerate(sub_mantras, start=1):
                        m_entry = _make_entry(
                            entry_id=f"curated:{eid}:v{v_num}:m{m_idx}",
                            priority=97,
                            iast=m_iast,
                            zh=m_zh,
                            source="curated",
                            primary_cbeta=primary_cbeta,
                        )
                        add_entry(cids, tnums, title_zh, m_entry)

    # 2. Priority 90..60: Pre-built corpus shards (`public/corpus/shard-*.json[.gz]`)
    shard_dir = repo_dir / "public" / "corpus"
    for fname, prio, src_label in _SHARD_SPECS:
        fp = shard_dir / fname
        gz_fp = fp.with_suffix(".json.gz")
        items: Any = None
        if fp.is_file():
            try:
                items = json.loads(fp.read_text(encoding="utf-8"))
            except Exception:
                continue
        elif gz_fp.is_file():
            try:
                with gzip.open(gz_fp, "rt", encoding="utf-8") as fh:
                    items = json.load(fh)
            except Exception:
                continue
        else:
            continue
        if not isinstance(items, list):
            continue
        for x in items:
            if not isinstance(x, dict):
                continue
            verses = x.get("verses") or []
            iast_parts = [str(v.get("iast") or "").strip() for v in verses if isinstance(v, dict) and v.get("iast")]
            if not iast_parts:
                continue
            full_iast = normalize_iast(" ".join(iast_parts))
            if len(full_iast) < 6:
                continue
            zh_parts = [
                str(v.get("classicalTranslitZh") or v.get("tangChinese") or "")
                for v in verses if isinstance(v, dict)
            ]
            full_zh = "".join(zh_parts)
            cid = str((x.get("provenance") or {}).get("cbetaId") or "").strip()
            tno = str(x.get("taishoNo") or "")
            cids = set(re.findall(r"\b[TFXJ]\d{2}n\d{4}[A-Za-z]?\b", f"{cid} {tno}"))
            tnums = {_extract_taisho_num(c) for c in cids if _extract_taisho_num(c)}
            for m_tn in _TAISHO_NO_RE.findall(tno):
                tnums.add(m_tn.upper())
            title_zh = str(x.get("titleZh") or "")
            if not cids and not tnums and not title_zh and len(_cjk_clean(full_zh)) < 6:
                continue
            base_id = str(x.get("id") or fname)
            entry = _make_entry(
                entry_id=base_id,
                priority=prio,
                iast=full_iast,
                zh=full_zh,
                source=src_label,
                primary_cbeta=cid if cid in cids else "",
            )
            add_entry(cids, tnums, title_zh, entry)

            # Index individual paired (iast, zh) verses in multi-verse shard entries,
            # NEVER indexing boilerplate-salutation-only `:vN` slices (e.g. `namaḥ samantabuddhānāṃ`)
            # into the global cross-sutra bigram index (prevents truncating full mantras to salutations!).
            if len(verses) > 1:
                for v_idx, v in enumerate(verses, start=1):
                    if not isinstance(v, dict):
                        continue
                    v_iast = normalize_iast(str(v.get("iast") or ""))
                    v_zh = str(v.get("classicalTranslitZh") or v.get("tangChinese") or "")
                    v_zh_fold = _cjk_clean(v_zh, fold=True)
                    if len(v_iast) >= 10 and len(v_zh_fold) >= 6 and not _is_boilerplate_salutation_only(v_zh_fold):
                        v_entry = _make_entry(
                            entry_id=f"{base_id}:v{v_idx}",
                            priority=max(1, prio - 1),
                            iast=v_iast,
                            zh=v_zh,
                            source=src_label,
                            primary_cbeta=cid if cid in cids else "",
                        )
                        add_entry(cids, tnums, title_zh, v_entry)

    return {
        "by_cbeta": by_cbeta,
        "by_tnum": by_tnum,
        "by_tnum_base": by_tnum_base,
        "by_title": by_title,
        "zh_entries": zh_entries,
        "bigram_inv": bigram_inv,
    }


def _match_dharani_scored(
    canon_id: str,
    para_text: str,
    index: dict[str, Any],
    *,
    title_zh: str = "",
    total_dharani_blocks: int = 1,
    unique_dharani_blocks: int | None = None,
    excluded_entry_ids: set[str] | None = None,
) -> tuple[dict[str, str] | None, float]:
    """
    Internal scored matcher returning `(match_dict, score)`.
    Uses CJK character-bigram Jaccard + boilerplate-stripped core verification +
    exact Sanskrit vowel-nucleus syllable parity + cross-sutra bigram fallback (`>= 0.45`)
    with optional per-sutra 1-to-1 exclusion set.
    """
    latin_cnt = len(_LATIN_LETTER_RE.findall(para_text or ""))
    cjk_clean = _cjk_clean(para_text, fold=False)
    cjk_cnt = len(cjk_clean)
    if latin_cnt >= 12 and latin_cnt >= cjk_cnt:
        if not _IAST_SPECIAL_TOKEN_RE.search(para_text or ""):
            stripped_emb = _INLINE_NOTE_STRIP_RE.sub(" ", para_text or "")
            stripped_emb = _CJK_CHAR_RE.sub(" ", stripped_emb)
            stripped_emb = _CJK_FULLWIDTH_PUNCT_RE.sub(" ", stripped_emb)
            norm_emb = normalize_iast(stripped_emb)
            if (
                len(_LATIN_LETTER_RE.findall(norm_emb)) >= 12
                and not _IAST_SPECIAL_TOKEN_RE.search(norm_emb)
                and not _IAST_FOREIGN_SCRIPT_RE.search(norm_emb)
            ):
                return (
                    {
                        "source": "shard-cbeta-embedded",
                        "matchedEntryId": f"embedded:{canon_id}",
                        "sanskritIast": norm_emb,
                    },
                    1000.0,
                )

    excluded = excluded_entry_ids or set()
    unique_d = total_dharani_blocks if unique_dharani_blocks is None else unique_dharani_blocks

    # Gather same-sutra candidates with priority tiers
    cands_map: dict[str, tuple[dict[str, Any], float]] = {}

    def _add_pool(pool: list[dict[str, Any]], bonus: float) -> None:
        for entry in pool:
            eid = entry["id"]
            if eid in excluded:
                continue
            prev = cands_map.get(eid)
            if prev is None or bonus > prev[1]:
                cands_map[eid] = (entry, bonus)

    _add_pool(index.get("by_cbeta", {}).get(canon_id, []), 14.0)
    tnum = _extract_taisho_num(canon_id)
    if tnum:
        _add_pool(index.get("by_tnum", {}).get(tnum, []), 9.0)
        tnum_base = _extract_taisho_base(tnum)
        if tnum_base:
            _add_pool(index.get("by_tnum_base", {}).get(tnum_base, []), 4.0)
    if title_zh:
        tk = _norm_title_key(title_zh)
        if tk:
            _add_pool(index.get("by_title", {}).get(tk, []), 0.0)

    p_fold = _cjk_clean(para_text, fold=True)
    p_core = _strip_boilerplate_mantra_zh(p_fold)
    p_core_bg = _cjk_bigrams(p_core)
    p_bg = _cjk_bigrams(p_fold)
    p_len = max(1, len(p_fold))

    best: dict[str, Any] | None = None
    best_source = ""
    best_score = -1e9
    best_zh_verified = False

    for c, tier_bonus in cands_map.values():
        est_sylls = float(c.get("sylls") or _estimate_iast_syllables(c["iast"]))
        ratio = min(p_len, est_sylls) / max(p_len, est_sylls)
        c_zh_fold = c.get("zh_fold")
        if c_zh_fold is None:
            c_zh_fold = _cjk_clean(c.get("zh", ""), fold=True)
        c_zh_bg = c.get("zh_bg")
        if c_zh_bg is None:
            c_zh_bg = _cjk_bigrams(c_zh_fold)

        if len(c_zh_fold) >= 6 and p_bg:
            bi_j = _bigram_jaccard(p_bg, c_zh_bg)
            if ratio < 0.45:
                continue
            if _has_dharani_formula_mismatch(p_fold, c.get("iast", "")):
                continue
            accepted = (
                bi_j >= 0.18
                or (p_len <= 18 and bi_j >= 0.14 and ratio >= 0.75)
                or (unique_d == 1 and c.get("primary_cbeta") == canon_id and ratio >= 0.72)
            )
            if not accepted:
                continue
            # On multi-mantra sutras (e.g. T18n0850 Twelve Devas, T19n0953, T20n1069), when a long boilerplate
            # salutation/suffix (>=6 chars) was stripped, strictly verify the actual mantra core too!
            if unique_d > 1 and (len(p_fold) - len(p_core)) >= 6:
                c_core = c.get("zh_core")
                if c_core is None:
                    c_core = _strip_boilerplate_mantra_zh(c_zh_fold)
                c_core_bg = c.get("zh_core_bg")
                if c_core_bg is None:
                    c_core_bg = _cjk_bigrams(c_core)
                if len(p_core) == 0:
                    if p_fold != c_zh_fold:
                        continue
                else:
                    if len(c_core) < 1:
                        continue
                    core_j = _bigram_jaccard(p_core_bg, c_core_bg)
                    core_len_rat = min(len(p_core), len(c_core)) / max(len(p_core), len(c_core))
                    if len(p_core) <= 6:
                        if core_len_rat < 0.60 or core_j < 0.65:
                            continue
                    elif core_len_rat < 0.45 or core_j < 0.25:
                        continue
            score = float(c["priority"]) + tier_bonus + bi_j * 80.0 + ratio * 25.0
            zh_ver = bi_j >= 0.18 or (p_len <= 18 and bi_j >= 0.14 and ratio >= 0.75)
        else:
            # Pure-Sanskrit candidate without Chinese transliteration:
            # ONLY allow on single-mantra sutras with exact primary_cbeta match (never blind ratio guess on multi-mantra sutras!)
            if unique_d > 1 or c.get("primary_cbeta") != canon_id:
                continue
            if ratio < 0.65:
                continue
            if _has_dharani_formula_mismatch(p_fold, c.get("iast", "")):
                continue
            score = float(c["priority"]) + tier_bonus + ratio * 20.0 - 25.0
            zh_ver = False

        if score > best_score:
            best_score = score
            best = c
            best_source = c["source"]
            best_zh_verified = zh_ver

    # Cross-sutra CJK character-bigram Jaccard fallback (>= 0.45) WITH boilerplate-stripped core check
    zh_entries = index.get("zh_entries") or []
    bigram_inv = index.get("bigram_inv") or {}
    if len(p_fold) >= 6 and p_bg and zh_entries and (best is None or not best_zh_verified):
        counts: dict[int, int] = {}
        for bg in p_bg:
            posting = bigram_inv.get(bg)
            if posting:
                for eidx in posting:
                    counts[eidx] = counts.get(eidx, 0) + 1
        len_p_bg = len(p_bg)
        for eidx, inter in counts.items():
            e = zh_entries[eidx]
            eid = e["id"]
            if eid in excluded:
                continue
            e_bg = e["zh_bg"]
            bi_j = inter / (len_p_bg + len(e_bg) - inter)
            if bi_j < 0.45:
                continue
            ratio = min(p_len, float(e["sylls"])) / max(p_len, float(e["sylls"]))
            if ratio < 0.45:
                continue
            if p_len < 12 and (bi_j < 0.55 or ratio < 0.65):
                continue
            if p_len <= 30 and ratio < 0.60:
                continue
            if _has_dharani_formula_mismatch(p_fold, e.get("iast", "")):
                continue
            # Core-body verification: when >=6 chars of boilerplate prefix/suffix were stripped
            # (e.g. `namaḥ samantabuddhānāṃ ... svāhā` or `namo ratnatrayāya ... tadyathā`), require the
            # actual mantra core to match so distinct deity mantras never collide!
            e_core = e.get("zh_core")
            if e_core is None:
                e_core = _strip_boilerplate_mantra_zh(e.get("zh_fold", ""))
            e_core_bg = e.get("zh_core_bg")
            if e_core_bg is None:
                e_core_bg = _cjk_bigrams(e_core)
            if (len(p_fold) - len(p_core)) >= 6:
                if len(p_core) == 0:
                    if p_fold != e.get("zh_fold", ""):
                        continue
                else:
                    if len(e_core) < 1:
                        continue
                    core_j = _bigram_jaccard(p_core_bg, e_core_bg)
                    core_len_rat = min(len(p_core), len(e_core)) / max(len(p_core), len(e_core))
                    if len(p_core) <= 6:
                        if core_len_rat < 0.60 or core_j < 0.65:
                            continue
                    else:
                        if core_len_rat < 0.45 or core_j < 0.30:
                            continue
            score = float(e["priority"]) + bi_j * 95.0 + ratio * 25.0
            if score > best_score:
                best_score = score
                best = e
                # Preserve native source if this entry was already in the same-sutra pool
                best_source = e["source"] if eid in cands_map else "cross-sutra-bigram"
                best_zh_verified = True

    if best is None:
        return None, -1e9
    return (
        {
            "source": best_source,
            "matchedEntryId": best["id"],
            "sanskritIast": best["iast"],
        },
        best_score,
    )


def match_dharani_sanskrit_iast(
    canon_id: str,
    para_text: str,
    index: dict[str, Any],
    *,
    title_zh: str = "",
    total_dharani_blocks: int = 1,
    unique_dharani_blocks: int | None = None,
    excluded_entry_ids: set[str] | None = None,
) -> dict[str, str] | None:
    """
    Match a Chinese dhāraṇī paragraph to its authoritative Sanskrit IAST.
    Enforces strict CJK bigram-Jaccard and syllable-parity thresholds so an unrelated
    short mantra inside a multi-mantra sutra NEVER falsely inherits the main dhāraṇī!
    """
    matched, _score = _match_dharani_scored(
        canon_id,
        para_text,
        index,
        title_zh=title_zh,
        total_dharani_blocks=total_dharani_blocks,
        unique_dharani_blocks=unique_dharani_blocks,
        excluded_entry_ids=excluded_entry_ids,
    )
    return matched


def validate_reconstructed_iast(zh_dharani: str, cand_iast: str) -> str:
    """Validate an LLM-reconstructed Sanskrit IAST string to block special tokens, foreign scripts, and prose hallucinations."""
    raw = cand_iast or ""
    if _IAST_SPECIAL_TOKEN_RE.search(raw):
        return ""
    if _IAST_FOREIGN_SCRIPT_RE.search(raw):
        return ""
    if _IAST_PREAMBLE_COLON_RE.search(raw):
        return ""
    cleaned = normalize_iast(raw)
    if len(cleaned) < 4:
        return ""
    # Reject any Chinese characters, foreign scripts, CJK/fullwidth punct, English prose/refusals, or non-Sanskrit [fqwxz]
    if _CJK_CHAR_RE.search(cleaned) or _IAST_FOREIGN_SCRIPT_RE.search(cleaned):
        return ""
    if _IAST_ENGLISH_PROSE_RE.search(cleaned):
        return ""
    if _NON_SANSKRIT_LATIN_RE.search(cleaned):
        return ""
    lat_n = len(_LATIN_LETTER_RE.findall(cleaned))
    if lat_n < max(4, int(len(cleaned) * 0.65)):
        return ""
    p_len = max(1, len(_cjk_clean(zh_dharani)))
    est_sylls = _estimate_iast_syllables(cleaned)
    ratio = min(p_len, est_sylls) / max(p_len, est_sylls)
    if p_len >= 8 and ratio < 0.28:
        return ""
    return cleaned


def build_dharani_phonetics_for_doc(
    canon_id: str,
    paragraphs: list[list[str]],
    lang: str,
    index: dict[str, Any],
    *,
    title_zh: str = "",
    llm_reconstruct_fn: Callable[[str, str], str] | None = None,
    unmarked_dharani_fn: Callable[[str], bool] | None = None,
) -> dict[str, dict[str, Any]]:
    """
    Build `{str(paraIndex): {paraIndex, source, matchedEntryId, sanskritIast, ipa, localScript, localLabel}}`
    for all dhāraṇī paragraphs in a scripture without touching `paragraphs`.
    Enforces 1-to-1 per-sutra entry uniqueness across distinct mantra clusters while allowing
    identical or orthographically variant repeated copies of the same dhāraṇī (e.g. `T19n0936`,
    `T19n0967 p[21]/p[38]/p[39]`, `T19n1005A p[2]/p[41]`) to share their authoritative match.
    """
    d_indices = [
        pidx
        for pidx, (kind, text) in enumerate(paragraphs)
        if kind == "d" or (unmarked_dharani_fn is not None and unmarked_dharani_fn(text))
    ]
    total_d = len(d_indices)
    if total_d == 0:
        return {}

    # Step 1: Cluster near-identical repeated mantra copies within the same sutra
    clusters: list[dict[str, Any]] = []
    for pidx in d_indices:
        text = paragraphs[pidx][1]
        fold = _cjk_clean(text, fold=True)
        core = _strip_boilerplate_mantra_zh(fold)
        core_bg = _cjk_bigrams(core)
        bg = _cjk_bigrams(fold)
        latin_cnt = len(_LATIN_LETTER_RE.findall(text or ""))
        is_embedded = latin_cnt >= 12 and latin_cnt >= len(_cjk_clean(text, fold=False))
        assigned = False
        if not is_embedded:
            for cl in clusters:
                if cl["is_embedded"]:
                    continue
                c_fold = cl["fold"]
                c_bg = cl["bg"]
                if fold == c_fold:
                    cl["indices"].append(pidx)
                    assigned = True
                    break
                min_len = min(len(fold), len(c_fold))
                if min_len >= 12:
                    len_rat = min_len / max(len(fold), len(c_fold))
                    bj = _bigram_jaccard(bg, c_bg)
                    if (len_rat >= 0.75 and bj >= 0.65) or (min_len >= 40 and len_rat >= 0.70 and bj >= 0.42):
                        # Guard against clustering two distinct mantras that only share >=6-char boilerplate prefix/suffix
                        # (applies to ALL core lengths, e.g. T20n1069 p[9] vs p[60] sharing a 38-char Avalokiteśvara homage!)
                        if (len(fold) - len(core)) >= 6:
                            c_core = cl["core"]
                            if len(core) == 0:
                                if fold != c_fold:
                                    continue
                            else:
                                if len(c_core) < 1:
                                    continue
                                c_len_rat = min(len(core), len(c_core)) / max(len(core), len(c_core))
                                core_j = _bigram_jaccard(core_bg, cl["core_bg"])
                                if len(core) <= 8:
                                    if c_len_rat < 0.65 or core_j < 0.65:
                                        continue
                                else:
                                    if c_len_rat < 0.55 or core_j < 0.35:
                                        continue
                        cl["indices"].append(pidx)
                        assigned = True
                        break
        if not assigned:
            clusters.append(
                {
                    "rep_idx": pidx,
                    "rep_text": text,
                    "fold": fold,
                    "core": core,
                    "core_bg": core_bg,
                    "bg": bg,
                    "is_embedded": is_embedded,
                    "indices": [pidx],
                }
            )

    unique_d = len(clusters)

    # Step 2: Initial scoring of each distinct cluster representative
    scored_clusters: list[tuple[float, int, dict[str, str] | None]] = []
    for cl_idx, cl in enumerate(clusters):
        matched, score = _match_dharani_scored(
            canon_id,
            cl["rep_text"],
            index,
            title_zh=title_zh,
            total_dharani_blocks=total_d,
            unique_dharani_blocks=unique_d,
        )
        scored_clusters.append((score, cl_idx, matched))

    # Step 3: Greedy descending-score 1-to-1 assignment across distinct clusters
    scored_clusters.sort(key=lambda item: (-item[0], item[1]))
    claimed_ids: set[str] = set()
    cluster_match: dict[int, dict[str, str] | None] = {}
    for _score, cl_idx, matched in scored_clusters:
        cl = clusters[cl_idx]
        if matched is not None and matched["source"] != "shard-cbeta-embedded":
            mid = matched["matchedEntryId"]
            if mid in claimed_ids:
                # Re-score excluding already-claimed entry IDs
                matched, _new_score = _match_dharani_scored(
                    canon_id,
                    cl["rep_text"],
                    index,
                    title_zh=title_zh,
                    total_dharani_blocks=total_d,
                    unique_dharani_blocks=unique_d,
                    excluded_entry_ids=claimed_ids,
                )
            if matched is not None and matched["source"] != "shard-cbeta-embedded":
                claimed_ids.add(matched["matchedEntryId"])
        cluster_match[cl_idx] = matched

    # Step 4: Emit Contract 2 phonetic entries for every paragraph in every cluster
    phonetics: dict[str, dict[str, Any]] = {}
    for cl_idx, cl in enumerate(clusters):
        base_matched = cluster_match.get(cl_idx)
        for pidx in cl["indices"]:
            text = paragraphs[pidx][1]
            matched = dict(base_matched) if base_matched is not None else None
            if matched is None and llm_reconstruct_fn is not None:
                raw_rec = llm_reconstruct_fn(canon_id, text)
                valid_rec = validate_reconstructed_iast(text, raw_rec)
                if valid_rec:
                    matched = {
                        "source": "llm_reconstructed_provisional",
                        "matchedEntryId": f"llm:{canon_id}:p{pidx}",
                        "sanskritIast": valid_rec,
                    }
            if matched and matched.get("sanskritIast"):
                iast = matched["sanskritIast"]
                ipa = iast_to_ipa(iast)
                local_script = transliterate_iast_for_lang(iast, lang)
                if ipa and local_script:
                    phonetics[str(pidx)] = {
                        "paraIndex": pidx,
                        "source": matched["source"],
                        "matchedEntryId": matched["matchedEntryId"],
                        "sanskritIast": iast,
                        "ipa": ipa,
                        "localScript": local_script,
                        "localLabel": LANG_PHONETIC_LABELS.get(lang, lang),
                    }
                    continue
            phonetics[str(pidx)] = {
                "paraIndex": pidx,
                "source": "unmatched_chinese_only",
                "matchedEntryId": "",
                "sanskritIast": "",
                "ipa": "",
                "localScript": "",
                "localLabel": LANG_PHONETIC_LABELS.get(lang, lang),
            }
    return phonetics
