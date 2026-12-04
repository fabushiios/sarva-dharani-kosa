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
_CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
_LATIN_LETTER_RE = re.compile(r"[A-Za-z\u00c0-\u024f\u1e00-\u1eff]")


def normalize_iast(text: str) -> str:
    """Normalize IAST text to NFC, unify anusvāra (`ṁ`→`ṃ`), and strip stray `|` dandas."""
    s = unicodedata.normalize("NFC", text or "")
    s = s.replace("ṁ", "ṃ").replace("'", "").replace("’", "").replace("‘", "")
    # Replace pipe/danda verse separators cleanly with single spaces
    s = _PUNCT_CLEAN_RE.sub(" ", s)
    s = re.sub(r"[,;:.!?()\[\]{}]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _tokenize_iast_word(word: str) -> list[str]:
    w = normalize_iast(word).lower()
    toks: list[str] = []
    i = 0
    n = len(w)
    while i < n:
        matched = None
        for t in _ALL_IAST_TOKS:
            if w.startswith(t, i):
                matched = t
                break
        if matched:
            toks.append("ṃ" if matched == "ṁ" else matched)
            i += len(matched)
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
        "om": "ໂອມ", "virama": "", "anusvara": "ໍ", "visarga": "ະ", "pre_vowels": {"e", "ai", "o"},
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
        "om": "ஓம்", "virama": "்", "anusvara": "ம்", "visarga": "ஹ",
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


def _render_brahmic(iast: str, table_key: str) -> str:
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
        toks = _tokenize_iast_word(raw)
        i, n = 0, len(toks)
        while i < n:
            t = toks[i]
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
                    if vowel or not sylls:
                        base = _BO_CONS[cluster[0]] + (_BO_VOWEL[vowel] if vowel else "྄")
                        sylls.append(base)
                    else:
                        # Word-final bare consonant becomes coda of preceding syllable
                        sylls[-1] += _BO_CONS[cluster[0]]
                else:
                    # Stack consonants cleanly using Tibetan subjoined forms
                    # Special handling: if first consonant is a nasal/r/l/stop after an open syllable
                    # and pair is in _BO_STACKABLE_PAIRS, stack directly (e.g. padma -> པདྨ, pravartaya -> པྲ་ཝརྟ་ཡ)
                    if len(cluster) == 2 and (cluster[0], cluster[1]) in _BO_STACKABLE_PAIRS:
                        c0, c1 = cluster
                        if c0 in ("d", "r", "n", "m", "t", "k", "p", "b") and c1 not in _BO_ONSET_GLIDES and sylls and not vowel:
                            sylls[-1] += _BO_CONS[c0] + _BO_SUB[c1]
                        elif c0 in ("d", "r") and c1 in ("m", "t", "d", "dh", "v", "n", "ṇ", "k", "g", "b", "bh", "p") and sylls:
                            # e.g. pa + dma -> པདྨ (attach to previous syllable? In Tibetan `པདྨ` is one stack `པ་` + `དྨ` -> `པདྨ`)
                            if c0 == "d" and c1 == "m":
                                sylls[-1] = sylls[-1] + _BO_CONS[c0] + _BO_SUB[c1] + _BO_VOWEL.get(vowel, "")
                            elif c0 == "r" and c1 != "y" and c1 != "v":
                                sylls[-1] = sylls[-1] + _BO_CONS[c0] + _BO_SUB[c1] + _BO_VOWEL.get(vowel, "")
                            else:
                                sylls.append(_BO_CONS[c0] + _BO_SUB[c1] + _BO_VOWEL.get(vowel, ""))
                        else:
                            sylls.append(_BO_CONS[c0] + _BO_SUB[c1] + _BO_VOWEL.get(vowel, ""))
                    else:
                        # General multi-consonant cluster: stack all subjoined
                        stack = _BO_CONS[cluster[0]] + "".join(_BO_SUB[c] for c in cluster[1:])
                        if vowel:
                            sylls.append(stack + _BO_VOWEL[vowel])
                        elif sylls:
                            sylls[-1] += stack
                        else:
                            sylls.append(stack)
                while i < n and toks[i] in ("ṃ", "ḥ"):
                    if sylls:
                        sylls[-1] += "ཾ" if toks[i] == "ṃ" else "ཿ"
                    i += 1
            elif t in _VOWEL_SET:
                base = "ཨ" + _BO_VOWEL[t]
                i += 1
                while i < n and toks[i] in ("ṃ", "ḥ"):
                    base += "ཾ" if toks[i] == "ṃ" else "ཿ"
                    i += 1
                sylls.append(base)
            elif t == "ṃ":
                if sylls:
                    sylls[-1] += "ཾ"
                i += 1
            elif t == "ḥ":
                if sylls:
                    sylls[-1] += "ཿ"
                i += 1
            else:
                i += 1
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
    "k": {"a": "キャ", "ā": "キャー", "u": "キュ", "ū": "キュー", "o": "キョー"},
    "g": {"a": "ギャ", "ā": "ギャー", "u": "ギュ", "ū": "ギュー", "o": "ギョー"},
    "n": {"a": "ニャ", "ā": "ニャー", "u": "ニュ", "ū": "ニュー", "o": "ニョー"},
    "p": {"a": "ピャ", "ā": "ピャー", "u": "ピュ", "ū": "ピュー", "o": "ピョー"},
    "b": {"a": "ビャ", "ā": "ビャー", "u": "ビュ", "ū": "ビュー", "o": "ビョー"},
    "bh": {"a": "ビャ", "ā": "ビャー", "u": "ビュ", "ū": "ビュー", "o": "ビョー"},
    "m": {"a": "ミャ", "ā": "ミャー", "u": "ミュ", "ū": "ミュー", "o": "ミョー"},
    "r": {"a": "リャ", "ā": "リャー", "u": "リュ", "ū": "リュー", "o": "リョー"},
    "s": {"a": "シャ", "ā": "シャー", "u": "シュ", "ū": "シュー", "o": "ショー"},
    "ś": {"a": "シャ", "ā": "シャー", "u": "シュ", "ū": "シュー", "o": "ショー"},
    "ṣ": {"a": "シャ", "ā": "シャー", "u": "シュ", "ū": "シュー", "o": "ショー"},
    "h": {"a": "ヒャ", "ā": "ヒャー", "u": "ヒュ", "ū": "ヒュー", "o": "ヒョー"},
}

_JA_CODA: dict[str, str] = {
    "k": "ク", "kh": "ク", "g": "グ", "gh": "グ", "ṅ": "ン", "c": "チ", "ch": "チ", "j": "ジ", "jh": "ジ", "ñ": "ン",
    "ṭ": "ト", "ṭh": "ト", "ḍ": "ド", "ḍh": "ド", "ṇ": "ン", "t": "ト", "th": "ト", "d": "ド", "dh": "ド", "n": "ン",
    "p": "プ", "ph": "プ", "b": "ブ", "bh": "ブ", "m": "ム", "y": "イ", "r": "ル", "l": "ル", "v": "ヴ", "ś": "シュ", "ṣ": "シュ", "s": "ス", "h": "ハ",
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
        i, n = 0, len(toks)
        while i < n:
            t = toks[i]
            if t in _CONS_SET:
                # Handle C + y + V palatal glide clusters cleanly (e.g. śākya -> シャーキャ)
                if i + 2 < n and toks[i + 1] == "y" and toks[i + 2] in _VOWEL_SET and t in _JA_Y_GLIDE:
                    yv = _JA_Y_GLIDE[t].get(toks[i + 2])
                    if yv:
                        buf.append(yv)
                        i += 3
                        continue
                if i + 1 < n and toks[i + 1] in _VOWEL_SET:
                    v = toks[i + 1]
                    v_key = "ṛ" if v in ("ṛ", "ṝ", "ḷ", "ḹ") else v
                    buf.append(_JA_CV[t].get(v_key, _JA_CODA[t] + _JA_VOWEL[v]))
                    i += 2
                else:
                    buf.append(_JA_CODA[t])
                    i += 1
            elif t in _VOWEL_SET:
                buf.append(_JA_VOWEL[t])
                i += 1
            elif t == "ṃ":
                buf.append("ン")
                i += 1
            elif t == "ḥ":
                buf.append("ハ")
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
                    v_idx = _KO_V_Y.get(v, 20) if t == "y" else _KO_V.get(v, 0)
                    i += 2
                    t_idx = 0
                    if i < n and toks[i] == "ṃ":
                        t_idx = 21
                        i += 1
                    elif i < n and toks[i] in ("m", "n", "ṇ", "ṅ", "r", "l") and (i + 1 == n or toks[i + 1] not in _VOWEL_SET):
                        t_idx = _KO_T.get(toks[i], 0)
                        i += 1
                    buf.append(_hangul(l_idx, v_idx, t_idx))
                else:
                    buf.append(_hangul(_KO_L.get(t, 11), 18, 0))
                    i += 1
            elif t in _VOWEL_SET:
                v_idx = _KO_V.get(t, 0)
                i += 1
                t_idx = 0
                if i < n and toks[i] == "ṃ":
                    t_idx = 21
                    i += 1
                buf.append(_hangul(11, v_idx, t_idx))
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
    "p": "ب", "ph": "به", "b": "ب", "bh": "به", "m": "م", "y": "ي", "r": "ر", "l": "ل", "v": "ف",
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
        out.append("".join(mp.get(t, t) for t in _tokenize_iast_word(raw)))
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
                    "e": "إي", "o": "أو", "ai": "أي", "au": "أو",
                }.get(t, "أ"))
            elif t == "a":
                continue
            else:
                buf.append(_AR_BASE.get(t, t))
        out.append("".join(buf))
    return " ".join(out)


# ==============================================================================
# 8. Latin-Script Pronunciation Guides & Modern Simplified Chinese Approximation
# ==============================================================================

_LATIN_RULES: dict[str, dict[str, str]] = {
    "en": {"ā": "aa", "ī": "ee", "ū": "oo", "au": "ow", "c": "ch", "ch": "chh", "ph": "p-h", "th": "t-h", "ś": "sh", "ṣ": "sh", "ñ": "ny", "ṅ": "ng", "ṭ": "t", "ṭh": "t-h", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṝ": "ree", "ṃ": "m", "ḥ": "h"},
    "fr": {"ā": "â", "ī": "î", "ū": "ou", "u": "ou", "c": "tch", "ch": "tch", "j": "dj", "ś": "ch", "ṣ": "ch", "ñ": "gn", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "de": {"ā": "aa", "ī": "ie", "ū": "uh", "c": "tsch", "ch": "tsch", "j": "dsch", "ś": "sch", "ṣ": "sch", "y": "j", "v": "w", "ñ": "nj", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "es": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "ch", "ch": "ch", "j": "y", "ś": "sh", "ṣ": "sh", "ñ": "ñ", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "pt": {"ā": "á", "ī": "í", "ū": "ú", "c": "tch", "ch": "tch", "ś": "x", "ṣ": "x", "ñ": "nh", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "it": {"ā": "aa", "ī": "ii", "ū": "uu", "ñ": "gn", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "pl": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "cz", "ch": "cz", "j": "dż", "ś": "sz", "ṣ": "sz", "y": "j", "v": "w", "ñ": "ń", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "tr": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "ç", "ch": "ç", "j": "c", "ś": "ş", "ṣ": "ş", "ñ": "ny", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "nl": {"ā": "aa", "ī": "ie", "ū": "oe", "u": "oe", "c": "tsj", "ch": "tsj", "j": "dzj", "ś": "sj", "ṣ": "sj", "y": "j", "ñ": "nj", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "id": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "c", "j": "j", "ś": "sy", "ṣ": "sy", "ñ": "ny", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "ms": {"ā": "aa", "ī": "ii", "ū": "uu", "c": "c", "j": "j", "ś": "sy", "ṣ": "sy", "ñ": "ny", "ṅ": "ng", "ṭ": "t", "ḍ": "d", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
    "vi": {"ā": "a", "ī": "i", "ū": "u", "c": "ch", "j": "gi", "ś": "x", "ṣ": "s", "ñ": "nh", "ṅ": "ng", "ṭ": "t", "ḍ": "đ", "ṇ": "n", "ṛ": "ri", "ṃ": "m", "ḥ": "h"},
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
                # Context-sensitive Italian soft c/g/sc: only insert `i` before a/ā/o/u/ū, NEVER before i/ī/e!
                front = nxt in ("i", "ī", "e")
                if t in ("c", "ch"):
                    buf.append("c" if front else "ci")
                elif t in ("j", "jh"):
                    buf.append("g" if front else "gi")
                elif t in ("ś", "ṣ"):
                    buf.append("sc" if front else "sci")
                else:
                    buf.append(mp.get(t, t))
            else:
                buf.append(mp.get(t, t))
        words.append("".join(buf))
    return " ".join(words)


# Complete Simplified Chinese phonetic syllable map (includes ALL diphthongs `ai`/`au` & clusters!)
_ZH_SYLL: dict[str, str] = {
    "a": "阿", "ā": "啊", "i": "伊", "ī": "依", "u": "乌", "ū": "呜", "e": "诶", "o": "欧", "ai": "艾", "au": "奥", "ṛ": "日",
    "ka": "嘎", "kā": "嘎", "ki": "给", "ku": "古", "ke": "给", "ko": "高", "kai": "凯", "kau": "考", "kṛ": "克里",
    "kha": "卡", "khā": "卡", "khi": "奇", "khu": "库", "khe": "凯", "kho": "考", "khai": "凯", "khau": "考",
    "ga": "嘎", "gā": "嘎", "gi": "给", "gu": "古", "ge": "给", "go": "高", "gai": "盖", "gau": "高", "gṛ": "格里",
    "gha": "嘎", "ghā": "嘎", "ghi": "给", "ghu": "古", "ghe": "给", "gho": "高", "ghai": "盖", "ghau": "高",
    "ca": "查", "cā": "查", "ci": "奇", "cu": "出", "ce": "切", "co": "乔", "cai": "才", "cau": "超", "cṛ": "奇里",
    "ja": "佳", "jā": "佳", "ji": "吉", "ju": "朱", "je": "杰", "jo": "乔", "jai": "杰", "jau": "焦", "jṛ": "吉里",
    "ña": "尼亚", "ñā": "尼亚", "ñi": "尼", "ñu": "纽", "ñe": "涅", "ño": "纽", "ñai": "乃", "ñau": "闹",
    "ta": "达", "tā": "达", "ti": "迪", "tī": "迪", "tu": "度", "te": "爹", "to": "多", "tai": "泰", "tau": "陶", "tṛ": "特里",
    "tha": "他", "thā": "他", "thi": "提", "thu": "图", "the": "太", "tho": "托", "thai": "泰", "thau": "陶",
    "da": "达", "dā": "达", "di": "迪", "du": "度", "de": "爹", "do": "多", "dai": "代", "dau": "道", "dṛ": "德里",
    "dha": "达", "dhā": "达", "dhi": "迪", "dhu": "度", "dhe": "爹", "dho": "多", "dhai": "代", "dhau": "道",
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
                ch = _ZH_SYLL.get(t + v_raw) or _ZH_SYLL.get(c_norm + v_norm) or _ZH_SYLL.get(c_norm + "a", "")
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

def _extract_taisho_num(cid: str) -> str:
    m = re.search(r"n0*(\d+[A-Za-z]?)$", cid or "")
    return m.group(1).upper() if m else ""


def _cjk_char_set(text: str) -> set[str]:
    return set(_CJK_CHAR_RE.findall(text or ""))


def _cjk_clean(text: str) -> str:
    # Strip parenthetical phonetic notes like (一), (引), (二合) before comparing length/overlap
    stripped = re.sub(r"[(\（][^()（）]{0,16}[)\）]", "", text or "")
    return "".join(_CJK_CHAR_RE.findall(stripped))


def _norm_title_key(title: str) -> str:
    t = re.sub(r"【[^】]*】|\([^)]*\)|（[^）]*）", "", title or "")
    t = re.sub(r"^佛[說说]", "", t.strip())
    t = re.sub(r"[經经咒呪序]$", "", t.strip())
    return re.sub(r"\s+", "", t)


def build_sanskrit_dharani_index(repo_dir: pathlib.Path) -> dict[str, Any]:
    """Index authoritative Sanskrit IAST dhāraṇīs from `src/data/corpus/*.ts` and `public/corpus/shard-*.json`."""
    by_cbeta: dict[str, list[dict[str, Any]]] = {}
    by_tnum: dict[str, list[dict[str, Any]]] = {}
    by_title: dict[str, list[dict[str, Any]]] = {}

    def add_entry(cids: Any, tnums: Any, title_zh: str, entry: dict[str, Any]) -> None:
        for cid in cids:
            if cid:
                by_cbeta.setdefault(cid, []).append(entry)
        for tn in tnums:
            if tn:
                by_tnum.setdefault(tn.upper(), []).append(entry)
        tk = _norm_title_key(title_zh)
        if len(tk) >= 4:
            by_title.setdefault(tk, []).append(entry)

    # 1. Priority 100: Curated core dhāraṇīs (`src/data/corpus/*.ts`)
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
                t_m = re.search(r"titleZh:\s*'([^']+)'", blk)
                title_zh = t_m.group(1) if t_m else ""
                cids = set(re.findall(r"T\d{2}n\d{4}[A-Za-z]?", blk))
                verses_m = re.findall(r"makeVerse\(\s*\d+,\s*'[^']*',\s*'([^']+)',\s*'([^']*)'", blk)
                if not verses_m:
                    continue
                full_iast = normalize_iast(" ".join(v[0] for v in verses_m))
                full_zh = "".join(v[1] for v in verses_m)
                if not full_iast:
                    continue
                entry = {
                    "id": f"curated:{eid}",
                    "priority": 100,
                    "iast": full_iast,
                    "zh": full_zh,
                    "source": "corpus_curated_authoritative",
                }
                add_entry(cids, [_extract_taisho_num(c) for c in cids], title_zh, entry)

    # 2. Priority 90..60: Pre-built corpus shards (`public/corpus/shard-*.json`)
    shard_dir = repo_dir / "public" / "corpus"
    shard_prios = {
        "shard-gretil.json": 90,
        "shard-12db.json": 85,
        "shard-tier4.json": 80,
        "shard-tier5-sanskrit.json": 75,
        "shard-tier5-eastasia.json": 70,
        "shard-tier5-tibetan-a.json": 65,
        "shard-tier5-tibetan-b.json": 65,
        "shard-cat5-expansion-a.json": 60,
        "shard-cat5-expansion-b.json": 60,
    }
    for fname, prio in shard_prios.items():
        fp = shard_dir / fname
        if not fp.is_file():
            continue
        try:
            items = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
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
            cid = str((x.get("provenance") or {}).get("cbetaId") or "").strip()
            tno = str(x.get("taishoNo") or "")
            cids = set(re.findall(r"T\d{2}n\d{4}[A-Za-z]?", f"{cid} {tno}"))
            tnums = {_extract_taisho_num(c) for c in cids if c}
            for m in re.findall(r"(?:No\.\s*|T\s*)(\d+[A-Za-z]?)", tno, re.I):
                tnums.add(m.upper())
            title_zh = str(x.get("titleZh") or "")
            if not cids and not tnums and not title_zh:
                continue
            entry = {
                "id": str(x.get("id") or fname),
                "priority": prio,
                "iast": full_iast,
                "zh": "".join(zh_parts),
                "source": f"corpus_{fname.replace('.json', '')}",
            }
            add_entry(cids, tnums, title_zh, entry)

    return {"by_cbeta": by_cbeta, "by_tnum": by_tnum, "by_title": by_title}


def match_dharani_sanskrit_iast(
    canon_id: str,
    para_text: str,
    index: dict[str, Any],
    *,
    title_zh: str = "",
    total_dharani_blocks: int = 1,
) -> dict[str, str] | None:
    """
    Match a Chinese dhāraṇī paragraph to its authoritative Sanskrit IAST.
    Enforces strict length-ratio and character-overlap thresholds so an unrelated
    short mantra inside a multi-mantra sutra NEVER falsely inherits the main dhāraṇī!
    """
    latin_cnt = len(_LATIN_LETTER_RE.findall(para_text or ""))
    cjk_clean = _cjk_clean(para_text)
    cjk_cnt = len(cjk_clean)
    if latin_cnt >= 12 and latin_cnt >= cjk_cnt:
        return {
            "source": "cbeta_embedded_iast",
            "matchedEntryId": f"embedded:{canon_id}",
            "sanskritIast": normalize_iast(para_text),
        }

    cands: list[dict[str, Any]] = list(index.get("by_cbeta", {}).get(canon_id, []))
    seen_ids = {c["id"] for c in cands}
    tnum = _extract_taisho_num(canon_id)
    if tnum:
        for c in index.get("by_tnum", {}).get(tnum, []):
            if c["id"] not in seen_ids:
                cands.append(c)
                seen_ids.add(c["id"])
    if not cands and title_zh:
        tk = _norm_title_key(title_zh)
        for c in index.get("by_title", {}).get(tk, []):
            if c["id"] not in seen_ids:
                cands.append(c)
                seen_ids.add(c["id"])
    if not cands:
        return None

    p_cjk_set = set(cjk_clean)
    p_len = max(1, cjk_cnt)

    best: dict[str, Any] | None = None
    best_score = -1.0
    for c in cands:
        c_iast = c["iast"]
        est_sylls = max(1.0, len(c_iast) / 3.2)
        ratio = min(p_len, est_sylls) / max(p_len, est_sylls)

        c_zh_clean = _cjk_clean(c.get("zh", ""))
        c_zh_set = set(c_zh_clean)

        if len(c_zh_clean) >= 6 and p_cjk_set:
            overlap = len(p_cjk_set & c_zh_set) / max(1, min(len(p_cjk_set), len(c_zh_set)))
            # Strict gate: reject unrelated mantras (length mismatch or low transliteration overlap)
            if ratio < 0.42:
                continue
            if overlap < 0.28 and not (ratio >= 0.72 and overlap >= 0.18):
                continue
            score = float(c["priority"]) + overlap * 45.0 + ratio * 30.0
        else:
            # Pure Sanskrit candidate without Chinese transliteration:
            # Require high length parity AND avoid broadcasting one entry onto many distinct mantras
            if ratio < 0.55:
                continue
            if total_dharani_blocks > 3 and ratio < 0.70:
                continue
            score = float(c["priority"]) + ratio * 30.0

        if score > best_score:
            best_score = score
            best = c

    if best is None:
        return None
    return {
        "source": best["source"],
        "matchedEntryId": best["id"],
        "sanskritIast": best["iast"],
    }


def validate_reconstructed_iast(zh_dharani: str, cand_iast: str) -> str:
    """Validate an LLM-reconstructed Sanskrit IAST string to block prose/Chinese hallucinations."""
    cleaned = normalize_iast(cand_iast)
    if len(cleaned) < 4:
        return ""
    # Reject any Chinese characters or common prose commentary leaks
    if len(_CJK_CHAR_RE.findall(cleaned)) > 0:
        return ""
    if re.search(r"\b(?:here\s+is|translation|sanskrit|reconstruction|note|explanation)\b", cleaned, re.I):
        return ""
    lat_n = len(_LATIN_LETTER_RE.findall(cleaned))
    if lat_n < max(4, int(len(cleaned) * 0.65)):
        return ""
    p_len = max(1, len(_cjk_clean(zh_dharani)))
    est_sylls = max(1.0, len(cleaned) / 3.2)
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
    """
    d_indices = [
        pidx
        for pidx, (kind, text) in enumerate(paragraphs)
        if kind == "d" or (unmarked_dharani_fn is not None and unmarked_dharani_fn(text))
    ]
    total_d = len(d_indices)
    if total_d == 0:
        return {}

    phonetics: dict[str, dict[str, Any]] = {}
    for pidx in d_indices:
        text = paragraphs[pidx][1]
        matched = match_dharani_sanskrit_iast(
            canon_id,
            text,
            index,
            title_zh=title_zh,
            total_dharani_blocks=total_d,
        )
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
            phonetics[str(pidx)] = {
                "paraIndex": pidx,
                "source": matched["source"],
                "matchedEntryId": matched["matchedEntryId"],
                "sanskritIast": iast,
                "ipa": iast_to_ipa(iast),
                "localScript": transliterate_iast_for_lang(iast, lang),
                "localLabel": LANG_PHONETIC_LABELS.get(lang, lang),
            }
        else:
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
