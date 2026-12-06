#!/usr/bin/env python3
"""
colab/run_batch_scripture_translation.py

ZERO-BAKEOFF 3-Pass Unified llama.cpp GPU Batch Scripture Translator for Milestone M3
(Offline Batch-Translated Static Scripture Database: 白话文 + 27 World Languages).

Design Principles (per User Steering Directive):
  - ZERO multi-model GPU bake-offs or scoring: deterministically selects ONE optimal
    open-source model per pass based on detected GPU VRAM (`nvidia-smi`):
      • Pass 1 (`zh-modern` 白话文 + Step 0 Whole-Sutra Context Card):
          - High VRAM (>=75 GiB, G4/H100/A100-80GB): `unsloth/GLM-4.5-Air-GGUF` (UD-Q4_K_XL)
          - Mid VRAM  (36–74 GiB, A100-40GB):        `unsloth/Qwen3.5-35B-A3B-GGUF` (UD-Q4_K_XL)
          - Low VRAM  (20–35 GiB, L4 24GB):          `unsloth/GLM-4.7-Flash-GGUF` (UD-Q4_K_XL)
          - Tight VRAM (<20 GiB, T4 15GB):           `unsloth/Qwen3-14B-GGUF` (UD-Q5_K_XL)
      • Pass 2 (`en` Scholarly English Anchor & optional `--mitra-extra-langs` — ALL GPUs):
          - `christian-steinert/mitra-qwen35-translate-GGUF` (`Mitra-Translate-Qwen3.5-9.0B-Q8_0.gguf`)
      • Pass 3 (26 World Languages — ALL GPUs):
          - High/Mid VRAM (>=36 GiB, G4/H100/A100):  `unsloth/gemma-4-31B-it-GGUF` (`Q8_0` on >=75 GiB, `UD-Q6_K_XL` on 36–74 GiB)
          - Low/Tight VRAM (<36 GiB, L4/T4):         `unsloth/gemma-4-26B-A4B-it-GGUF` (`UD-Q4_K_XL` on L4, `UD-IQ4_XS` on T4;
            explicit opt-in support for `--world-fallback qwen35` and `--hy-mt3-quant`)
  - 100% Unified `llama.cpp` `ubuntu-cuda-12.8-x64` serving stack (zero vLLM risk).
  - Pure Python 3.12 stdlib top-level imports (`huggingface_hub` imported lazily only on GPU download)
    so unit tests run 100% offline in `/opt/pipx/bin/pytest` against a mock HTTP server.
  - Strict Xuanzang 五不翻 verbatim passthrough for all `kind === 'd'` dhāraṇī blocks,
    raw Sanskrit IAST dhāraṇīs, unmarked phonetic dhāraṇīs, catalog refs, and punctuation-only paras.
  - Exact 1:1 `paraIndex` alignment & lossless sub-paragraph splitting/reassembly for giant gāthās.
  - Mongolian (`mn`) explicitly prompted as Cyrillic Mongolian (`西里尔蒙古语`) per Contract 4 (`Монгол`).
  - Hard `--max-wall-hours` wall-clock guardrail, atomic per-(canonId, lang) `.json.gz` outputs,
    incremental resume, and periodic checkpoint tarball snapshots.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime
import gzip
import hashlib
import http.client
import json
import os
import pathlib
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, replace as dataclass_replace
from typing import Any

# ==============================================================================
# 1. Canonical 28 Static-DB Languages & Academic Register Directives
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
WORLD_26_LANG_CODES: tuple[str, ...] = tuple(
    c for c in STATIC_DB_LANG_CODES if c not in ("zh-modern", "en")
)
STATIC_DB_LANG_ORDER: dict[str, int] = {c: i for i, c in enumerate(STATIC_DB_LANG_CODES)}

NO_SPACE_JOIN_LANGS: frozenset[str] = frozenset({"zh-modern", "ja", "th", "bo", "my", "km", "lo"})

# Exact verified Hy-MT3 full language names + academic Buddhist register directives.
# CRITICAL: `mn` MUST request Cyrillic Mongolian (西里尔蒙古语), NOT Traditional vertical Mongolian!
LANG_META: dict[str, dict[str, str]] = {
    "zh-modern": {
        "en_name": "Modern Simplified Chinese",
        "zh_name": "现代简体汉语白话文",
        "directive": (
            "使用典雅、晓畅、准确的现代简体汉语学术白话文（佛光大藏经与中华书局学术今译规范），"
            "完整全译、严禁照抄文言文或省略列举项。"
        ),
    },
    "en": {
        "en_name": "English",
        "zh_name": "英语",
        "directive": (
            "Dignified BDK English Tripiṭaka / 84000 academic Buddhist English with accurate IAST "
            "diacritics (Tathāgata, Śākyamuni, Avalokiteśvara, dhāraṇī, samādhi, stūpa, bodhisattva). "
            "Never use 'sin', 'soul', or 'God' for karma/sattva/deva."
        ),
    },
    "ja": {
        "en_name": "Japanese",
        "zh_name": "日语",
        "directive": (
            "Dignified modern academic Japanese Buddhist translation (現代語訳仏典 style) using natural "
            "modern Japanese grammar and Kana with canonical Buddhist Kanji (如来, 菩薩, 陀羅尼, 三昧, 功徳). "
            "Do not leave untranslated Classical Chinese (漢文)."
        ),
    },
    "ko": {
        "en_name": "Korean",
        "zh_name": "韩语",
        "directive": (
            "Academic Korean Tripiṭaka register (한글대장경 / 동국역경원 style) in natural scholarly Hangul "
            "(여래, 보살, 다라니, 삼매, 공덕, 업장). Use Hangul (minimal Hanja only if essential)."
        ),
    },
    "vi": {
        "en_name": "Vietnamese",
        "zh_name": "越南语",
        "directive": (
            "Academic Hán-Việt Buddhist canonical register (Đại Tạng Kinh Việt Nam style: Như Lai, Thế Tôn, "
            "Bồ-tát, Đà-la-ni, Tam-muội, công đức, nghiệp chướng) with accurate Vietnamese diacritics."
        ),
    },
    "th": {
        "en_name": "Thai",
        "zh_name": "泰语",
        "directive": (
            "Academic Thai Tripiṭaka scholarly register in standard Thai script using canonical Pāli/Sanskrit "
            "Buddhist terms (พระตถาคต, พระผู้มีพระภาค, พระโพธิสัตว์, ธารณี, สมาธิ, กุศลกรรม)."
        ),
    },
    "bo": {
        "en_name": "Tibetan",
        "zh_name": "藏语",
        "directive": (
            "Classical/academic Tibetan Kangyur (བཀའ་འགྱུར) & Mahāvyutpatti canonical Buddhist register in "
            "Unicode Tibetan script (དེ་བཞིན་གཤེགས་པ, བཅོམ་ལྡན་འདས, བྱང་ཆུབ་སེམས་དཔའ, གཟུངས, ཏིང་ངེ་འཛིན) "
            "with proper tsheg (་) and shad (།) punctuation."
        ),
    },
    "my": {
        "en_name": "Burmese",
        "zh_name": "缅甸语",
        "directive": (
            "Academic Burmese Tipiṭaka scholarly register in standard Unicode Myanmar script (never Zawgyi): "
            "မြတ်စွာဘုရား, တထာဂတ, ဗောဓိသတ္တ, ဓာရဏီ, သမာဓိ."
        ),
    },
    "si": {
        "en_name": "Sinhala",
        "zh_name": "僧伽罗语",
        "directive": (
            "Academic Sinhala Buddhist canonical register in Unicode Sinhala script using standard Pāli/Sanskrit "
            "Buddhist terminology (තථාගත, භාග්‍යවතුන් වහන්සේ, බෝධිසත්ත්ව, ධාරණී, සමාධි)."
        ),
    },
    "km": {
        "en_name": "Khmer",
        "zh_name": "高棉语",
        "directive": (
            "Academic Khmer Buddhist canonical register in Unicode Khmer script (ព្រះតថាគត, ព្រះមានព្រះភាគ, "
            "ព្រះពោធិសត្វ, ធារណី, សមាធិ, កុសលកម្ម)."
        ),
    },
    "lo": {
        "en_name": "Lao",
        "zh_name": "老挝语",
        "directive": (
            "Academic Lao Buddhist canonical register in Unicode Lao script (ພະຕະຖາຄົດ, ພະຜູ້ມີພະພາກ, "
            "ພະໂພທິສັດ, ທາລະນີ, ສະມາທິ, ບຸນກຸສົນ)."
        ),
    },
    "hi": {
        "en_name": "Hindi",
        "zh_name": "印地语",
        "directive": (
            "Academic Hindi Buddhist scholarly register in Devanāgarī script using canonical Sanskrit tat-sama "
            "terminology (तथागत, भगवान्, बोधिसत्त्व, धारणी, समाधि, पुण्य, कर्म-आवरण) and natural Hindi grammar."
        ),
    },
    "mn": {
        "en_name": "Cyrillic Mongolian",
        "zh_name": "西里尔蒙古语",
        "directive": (
            "Academic modern Cyrillic Mongolian (Монгол хэл, strictly Cyrillic script with ө/ү, NOT traditional "
            "vertical script) informed by Mongolian Kanjur Buddhist terminology (Татхагата, Бурхан багш, "
            "бодьсадва, тарни, самади, буян)."
        ),
    },
    "ne": {
        "en_name": "Nepali",
        "zh_name": "尼泊尔语",
        "directive": (
            "Academic Nepali Buddhist scholarly register in Devanāgarī with authentic Nepali grammar "
            "(छ/छन्/गर्ने/हुने/लाई/बाट, distinct from Hindi) and canonical Sanskrit Buddhist terms "
            "(तथागत, भगवान्, बोधिसत्त्व, धारणी, समाधि)."
        ),
    },
    "ta": {
        "en_name": "Tamil",
        "zh_name": "泰米尔语",
        "directive": (
            "Academic literary Tamil Buddhist scholarly register in Unicode Tamil script "
            "(ததாகதர், பகவான், போதிசத்துவர், தாரணி, சமாதி, புண்ணியம்)."
        ),
    },
    "fr": {
        "en_name": "French",
        "zh_name": "法语",
        "directive": (
            "Academic French Buddhist studies register (84000/EFEO style) with IAST Sanskrit diacritics "
            "(Tathāgata, bodhisattva, dhāraṇī, samādhi, stūpa). Avoid 'péché', 'âme', or 'Dieu' for deva/karma."
        ),
    },
    "de": {
        "en_name": "German",
        "zh_name": "德语",
        "directive": (
            "Academic German Buddhist studies register with IAST Sanskrit diacritics "
            "(Tathāgata, Bodhisattva, Dhāraṇī, Samādhi, Stūpa). Avoid 'Sünde', 'Seele', or 'Gott' for deva/karma."
        ),
    },
    "es": {
        "en_name": "Spanish",
        "zh_name": "西班牙语",
        "directive": (
            "Academic Spanish Buddhist studies register with IAST Sanskrit diacritics "
            "(Tathāgata, bodhisattva, dhāraṇī, samādhi, stūpa). Avoid 'pecado', 'alma', or 'Dios' for deva/karma."
        ),
    },
    "pt": {
        "en_name": "Portuguese",
        "zh_name": "葡萄牙语",
        "directive": (
            "Academic Portuguese Buddhist studies register with IAST Sanskrit diacritics "
            "(Tathāgata, bodhisattva, dhāraṇī, samādhi, stūpa). Avoid 'pecado', 'alma', or 'Deus' for deva/karma."
        ),
    },
    "it": {
        "en_name": "Italian",
        "zh_name": "意大利语",
        "directive": (
            "Academic Italian Buddhist studies register with IAST Sanskrit diacritics "
            "(Tathāgata, bodhisattva, dhāraṇī, samādhi, stūpa). Avoid 'peccato', 'anima', or 'Dio' for deva/karma."
        ),
    },
    "ru": {
        "en_name": "Russian",
        "zh_name": "俄语",
        "directive": (
            "Academic Russian Buddhist studies register (Institute of Oriental Studies style: Татхагата, "
            "Бхагаван, бодхисаттва, дхарани, самадхи, неблагие деяния, живые существа). Avoid 'грех', 'душа', 'Бог'."
        ),
    },
    "ar": {
        "en_name": "Arabic",
        "zh_name": "阿拉伯语",
        "directive": (
            "Academic Modern Standard Arabic (العربية الفصحى الأكاديمية) Buddhist studies register in clean "
            "logical-order RTL Unicode (التاثاغاتا، البوديساتفا، الداراني، السامادي، الكائنات الواعية، الديفا). "
            "Never use 'الله', 'خطيئة', or 'روح خالدة', and emit zero bidi override control characters."
        ),
    },
    "id": {
        "en_name": "Indonesian",
        "zh_name": "印尼语",
        "directive": (
            "Academic Indonesian (Bahasa Indonesia) Buddhist canonical register using standard Nusantara "
            "Buddhist terms (Tathāgata, Sang Buddha, Bodhisattva, dhāraṇī, samādhi, karma buruk, para dewa). "
            "Never translate devas as 'Tuhan'."
        ),
    },
    "ms": {
        "en_name": "Malay",
        "zh_name": "马来语",
        "directive": (
            "Academic Malay (Bahasa Melayu) Buddhist canonical register using standard Buddhist terminology "
            "(Tathāgata, Sang Buddha, Bodhisattva, dhāraṇī, samādhi, karma buruk, para dewa). "
            "Never translate devas as 'Tuhan'."
        ),
    },
    "nl": {
        "en_name": "Dutch",
        "zh_name": "荷兰语",
        "directive": (
            "Academic Dutch Buddhist studies register with IAST Sanskrit diacritics "
            "(Tathāgata, bodhisattva, dhāraṇī, samādhi, stūpa). Avoid 'zonde', 'ziel', or 'God' for deva/karma."
        ),
    },
    "pl": {
        "en_name": "Polish",
        "zh_name": "波兰语",
        "directive": (
            "Academic Polish Buddhist studies register with IAST Sanskrit diacritics "
            "(Tathāgata, bodhisattwa, dhāraṇī, samādhi, stūpa). Avoid 'grzech', 'dusza', or 'Bóg' for deva/karma."
        ),
    },
    "tr": {
        "en_name": "Turkish",
        "zh_name": "土耳其语",
        "directive": (
            "Academic Turkish Buddhist studies register with standard Buddhist terminology "
            "(Tathāgata, bodhisattva, dhāraṇī, samādhi, stūpa, duyarlı varlıklar, devalar). "
            "Avoid 'Allah', 'günah', or 'ruh' for deva/karma."
        ),
    },
    "uk": {
        "en_name": "Ukrainian",
        "zh_name": "乌克兰语",
        "directive": (
            "Academic Ukrainian Buddhist studies register in authentic Ukrainian Cyrillic (using і/ї/є/ґ, "
            "distinct from Russian: Татхагата, Бгаґаван, бодгісаттва, дгарані, самадгі, живі істоти)."
        ),
    },
}

## Curated canonical Buddhist doctrinal & esoteric glossary v3.0 (~200+ entries, ALL 28 languages).
# Matched longest-first with span masking so compound terms (`三昧耶` samaya, `母陀羅尼` mātṛkā-dhāraṇī,
# `四重曼荼羅` vs `四重罪`, `阿難陀` vs `阿難`, `金剛薩埵` vs `金剛`) NEVER suffer substring collisions.
# Rules strictly enforced across every entry:
#   - Zero parentheticals & zero Traditional-only chars in `zh-modern`
#   - Zero Abrahamic substitutions in any language
#   - Zero deprecated Tibetan NFC (`གྷབྷདྷཌྷཛྷ`) in `bo`
#   - Zero Persian letters (`ڤچپژگ`) in `ar`
#   - Zero CJK in non-CJK targets; zero Latin letters in the 13 pure non-Latin scripts
#   - Explicit canonical native entries for ALL 26 world languages (no raw IAST in `vi`, no English phrases in EU langs)

def _eu(base: str, **overrides: str) -> dict[str, str]:
    """Build explicit European + Nusantara Latin-script glossary entries for a canonical Sanskrit term."""
    de_default = base[:1].upper() + base[1:] if base else base
    out = {
        "fr": base,
        "de": de_default,
        "es": base,
        "pt": base,
        "it": base,
        "nl": base,
        "pl": base,
        "tr": base,
        "id": base,
        "ms": base,
    }
    out.update(overrides)
    return out


def _g(
    ja: str, ko: str, vi: str, bo: str, th: str, my: str, si: str, km: str, lo: str,
    hi: str, ne: str, ta: str, mn: str, ru: str, uk: str, ar: str,
    eu: dict[str, str],
) -> dict[str, str]:
    d = {
        "ja": ja, "ko": ko, "vi": vi, "bo": bo, "th": th, "my": my, "si": si, "km": km, "lo": lo,
        "hi": hi, "ne": ne, "ta": ta, "mn": mn, "ru": ru, "uk": uk, "ar": ar,
    }
    d.update(eu)
    return d


_CANONICAL_GLOSSARY_SPECS: tuple[tuple[tuple[str, ...], str, str, dict[str, str]], ...] = (
    # ══════════════════════════════════════════════════════════════════════════
    # Group 1: Esoteric / Dhāraṇī / Ritual Core (longest-first; 母陀羅尼 before 陀羅尼印!)
    # ══════════════════════════════════════════════════════════════════════════
    (("母陀羅尼",), "佛母陀罗尼", "mātṛkā-dhāraṇī (matrix dhāraṇī)", _g(
        "母陀羅尼", "모다라니", "Mẫu Đà-la-ni", "མ་མོའི་གཟུངས", "มาตฤกาธารณี", "မာတိကာဓာရဏီ",
        "මාතෘකා ධාරණී", "មាតិកាធារណី", "ມາຕິກາທາລະນີ", "मातृका-धारणी", "मातृका-धारणी",
        "மாதிரிகா தாரணி", "эх тарни", "матрика-дхарани", "матріка-дгарані", "ماتريكا داراني",
        _eu("mātṛkā-dhāraṇī", de="Mātṛkā-Dhāraṇī", pl="matrika-dharani", tr="matrika-dharani", id="matrika-dharani", ms="matrika-dharani"),
    )),
    (("陀羅尼印",), "陀罗尼法印", "dhāraṇī-mudrā", _g(
        "陀羅尼印", "다라니인", "Đà-la-ni ấn", "གཟུངས་ཀྱི་ཕྱག་རྒྱ", "ธารณีมุทรา", "ဓာရဏီမုဒြာ",
        "ධාරණී මුද්‍රා", "ធារណីមុទ្រា", "ທາລະນີມຸດທາ", "धारणी-मुद्रा", "धारणी-मुद्रा",
        "தாரணி முத்திரை", "тарнийн мутар", "дхарани-мудра", "дгарані-мудра", "داراني مودرا",
        _eu("dhāraṇī-mudrā", de="Dhāraṇī-Mudrā", pl="dharani-mudra", tr="dharani-mudra", id="dharani-mudra", ms="dharani-mudra"),
    )),
    (("大灌頂光真言",), "大灌顶光真言", "Mahābhiṣeka-raśmi-mantra (Great Consecration Light Mantra)", _g(
        "大灌頂光真言", "대관정광진언", "Đại Quán Đỉnh Quang Chân Ngôn", "དབང་བསྐུར་འོད་ཟེར་ཆེན་པོའི་གསང་སྔགས",
        "มหาภิเษกรัศมีมนต์", "မဟာဘိသေကရောင်ခြည်မန္တန်", "මහාභිෂේක රශ්මි මන්ත්‍රය", "មហាភិសេករស្មីមន្ត",
        "ມະຫາພິເສກລັດສະໝີມົນ", "महाभिषेक-रश्मि-मन्त्र", "महाभिषेक-रश्मि-मन्त्र", "மஹாபிஷேக ரஷ்மி மந்திரம்",
        "Их авшигийн гэрлийн тарни", "мантра Света Великого Посвящения", "мантра Світла Великої Абгішеки",
        "مانترا نور الأبيشيكا العظيمة",
        {
            "fr": "mantra de la Lumière de la Grande Consécration",
            "de": "Mantra des Lichts der Großen Ermächtigung",
            "es": "mantra de la Luz de la Gran Consagración",
            "pt": "mantra da Luz da Grande Consagração",
            "it": "mantra della Luce della Grande Consacrazione",
            "nl": "mantra van het Licht van de Grote Inwijding",
            "pl": "mantra Światła Wielkiej Abhiszeki",
            "tr": "Büyük Abhişeka Işık Mantrası",
            "id": "mantra Cahaya Abhiseka Agung",
            "ms": "mantra Cahaya Abhiseka Agung",
        },
    )),
    (("三昧耶",), "三昧耶", "samaya (sacred vow)", _g(
        "三昧耶", "삼매야", "Tam-muội-da", "དམ་ཚིག", "สมยะ", "သမယ",
        "සමය", "សមយ", "ສະມະຍະ", "समय", "समय",
        "சமயம்", "тангараг", "самая", "самая", "السامايا",
        _eu("samaya", de="Samaya"),
    )),
    (("陀羅尼",), "陀罗尼", "dhāraṇī", _g(
        "陀羅尼", "다라니", "Đà-la-ni", "གཟུངས", "ธารณี", "ဓာရဏီ",
        "ධාරණී", "ធារណី", "ທາລະນີ", "धारणी", "धारणी",
        "தாரணி", "тарни", "дхарани", "дгарані", "الداراني",
        _eu("dhāraṇī", de="Dhāraṇī", pl="dharani", tr="dharani", id="dharani", ms="dharani"),
    )),
    (("大明呪", "大明咒"), "大明咒", "mahāvidyā-mantra", _g(
        "大明呪", "대명주", "Đại Minh Chú", "རིག་སྔགས་ཆེན་པོ", "มหาวิทยามนต์", "မဟာဝိဇ္ဇာမန္တန်",
        "මහාවිද්‍යා මන්ත්‍රය", "មហាវិទ្យាមន្ត", "ມະຫາວິດຍາມົນ", "महाविद्यामन्त्र", "महाविद्यामन्त्र",
        "மஹாவித்யா மந்திரம்", "их ухааны тарни", "махавидья-мантра", "магавідья-мантра", "ماهافيديا مانترا",
        _eu("mahāvidyā-mantra", de="Mahāvidyā-Mantra", pl="mahawidja-mantra", tr="mahavidya-mantra", id="mahavidya-mantra", ms="mahavidya-mantra"),
    )),
    (("明呪", "明咒"), "明咒", "vidyā-mantra", _g(
        "明呪", "명주", "Minh Chú", "རིག་སྔགས", "วิทยามนต์", "ဝိဇ္ဇာမန္တန်",
        "විද්‍යා මන්ත්‍රය", "វិទ្យាមន្ត", "ວິດຍາມົນ", "विद्यामन्त्र", "विद्यामन्त्र",
        "வித்யா மந்திரம்", "ухааны тарни", "видья-мантра", "відья-мантра", "فيديا مانترا",
        _eu("vidyā-mantra", de="Vidyā-Mantra", pl="widja-mantra", tr="vidya-mantra", id="vidya-mantra", ms="vidya-mantra"),
    )),
    (("真言",), "真言", "mantra", _g(
        "真言", "진언", "chân ngôn", "གསང་སྔགས", "มนต์", "မန္တန်",
        "මන්ත්‍රය", "មន្ត", "ມົນ", "मन्त्र", "मन्त्र",
        "மந்திரம்", "тарни", "мантра", "мантра", "المانترا",
        _eu("mantra", de="Mantra"),
    )),
    (("密言",), "密言", "guhya-mantra (secret mantra)", _g(
        "密言", "밀언", "mật ngôn", "གསང་སྔགས", "รหัสมนต์", "လျှို့ဝှက်မန္တန်",
        "ගුහ්‍ය මන්ත්‍රය", "គុហ្យមន្ត", "ມົນລັບ", "गुह्यमन्त्र", "गुह्यमन्त्र",
        "ரகசிய மந்திரம்", "нууц тарни", "тайная мантра", "таємна мантра", "المانترا السرية",
        {
            "fr": "mantra secret", "de": "geheimes Mantra", "es": "mantra secreto",
            "pt": "mantra secreto", "it": "mantra segreto", "nl": "geheime mantra",
            "pl": "tajemna mantra", "tr": "gizli mantra", "id": "mantra rahasia", "ms": "mantra rahsia",
        },
    )),
    (("灌頂",), "灌顶", "abhiṣeka (consecration)", _g(
        "灌頂", "관정", "quán đỉnh", "དབང་བསྐུར", "อภิเษก", "အဘိသေက",
        "අභිෂේක", "អភិសេក", "ອະພິເສກ", "अभिषेक", "अभिषेक",
        "அபிஷேகம்", "авшиг", "абхишека", "абгішека", "الأبيشيكا",
        _eu("abhiṣeka", de="Abhiṣeka", pl="abhiszeka", tr="abhişeka", id="abhiseka", ms="abhiseka"),
    )),
    (("加持",), "加持", "adhiṣṭhāna (empowerment)", _g(
        "加持", "가지", "gia trì", "བྱིན་གྱིས་རློབ་པ", "อธิษฐาน", "အဓိဋ္ဌာန်",
        "අධිෂ්ඨාන", "អធិដ្ឋាន", "ອະທິຖານ", "अधिष्ठान", "अधिष्ठान",
        "அதிஷ்டானம்", "адис жанлав", "адхиштхана", "адгіштгана", "الأديشتانا",
        _eu("adhiṣṭhāna", de="Adhiṣṭhāna", pl="adhiszthana", tr="adhişthana", id="adhisthana", ms="adhisthana"),
    )),
    (("四重曼荼羅",), "四重曼荼罗", "four-tiered concentric maṇḍala", _g(
        "四重曼荼羅", "사중만다라", "Mạn-đà-la bốn tầng", "དཀྱིལ་འཁོར་རིམ་པ་བཞི", "มณฑลสี่ชั้น", "လေးထပ်မဏ္ဍလ",
        "සිව්මහල් මණ්ඩලය", "មណ្ឌលបួនជាន់", "ມົນທົນສີ່ຊັ້ນ", "चार स्तरीय मण्डल", "चार तहको मण्डल",
        "நான்கு அடுக்கு மண்டலம்", "дөрвөн давхар мандал", "четырёхуровневая мандала", "чотирирівнева мандала",
        "ماندالا ذات أربع طبقات متحدة المركز",
        {
            "fr": "maṇḍala concentrique à quatre niveaux", "de": "vierstufiges konzentrisches Maṇḍala",
            "es": "maṇḍala concéntrico de cuatro niveles", "pt": "maṇḍala concêntrico de quatro níveis",
            "it": "maṇḍala concentrico a quattro livelli", "nl": "vierlagige concentrische maṇḍala",
            "pl": "czteropoziomowa mandala koncentryczna", "tr": "dört katmanlı eş merkezli mandala",
            "id": "mandala konsentris empat tingkat", "ms": "mandala sepusat empat tingkat",
        },
    )),
    (("四重壇",), "四重坛场", "four-tiered concentric altar", _g(
        "四重壇", "사중단", "đàn tràng bốn tầng", "དཀྱིལ་འཁོར་རིམ་པ་བཞི", "แท่นบูชาสี่ชั้น", "လေးထပ်မဏ္ဍိုင်",
        "සිව්මහල් පූජාසනය", "វេទិកាមណ្ឌលបួនជាន់", "ແທ່ນມົນທົນສີ່ຊັ້ນ", "चार स्तरीय वेदी", "चार तहको मण्डल वेदी",
        "நான்கு அடுக்கு மண்டல பீடம்", "дөрвөн давхар тахилын мандал", "четырёхуровневый алтарь", "чотирирівневий вівтар",
        "مذبح الماندالا ذو الطبقات الأربع",
        {
            "fr": "autel concentrique à quatre niveaux", "de": "vierstufiger Altar",
            "es": "altar concéntrico de cuatro niveles", "pt": "altar concêntrico de quatro níveis",
            "it": "altare concentrico a quattro livelli", "nl": "vierlagig altaar",
            "pl": "czteropoziomowy ołtarz", "tr": "dört katmanlı sunak",
            "id": "altar konsentris empat tingkat", "ms": "altar sepusat empat tingkat",
        },
    )),
    (("曼荼羅", "曼茶羅", "曼荼攞", "壇城"), "曼荼罗", "maṇḍala", _g(
        "曼荼羅", "만다라", "Mạn-đà-la", "དཀྱིལ་འཁོར", "มณฑล", "မဏ္ဍလ",
        "මණ්ඩල", "មណ្ឌល", "ມົນທົນ", "मण्डल", "मण्डल",
        "மண்டலம்", "мандал", "мандала", "мандала", "الماندالا",
        _eu("maṇḍala", de="Maṇḍala", pl="mandala", tr="mandala", id="mandala", ms="mandala"),
    )),
    (("手印", "印契"), "手印", "mudrā", _g(
        "手印", "수인", "thủ ấn", "ཕྱག་རྒྱ", "มุทรา", "မုဒြာ",
        "මුද්‍රා", "មុទ្រា", "ມຸດທາ", "मुद्रा", "मुद्रा",
        "முத்திரை", "мутар", "мудра", "мудра", "المودرا",
        _eu("mudrā", de="Mudrā", pl="mudra", tr="mudra", id="mudra", ms="mudra"),
    )),
    (("密印",), "密印", "guhya-mudrā (secret seal)", _g(
        "密印", "밀인", "mật ấn", "གསང་བའི་ཕྱག་རྒྱ", "รหัสมุทรา", "လျှို့ဝှက်မုဒြာ",
        "ගුහ්‍ය මුද්‍රා", "គុហ្យមុទ្រា", "ມຸດທາລັບ", "गुह्य-मुद्रा", "गुह्य-मुद्रा",
        "ரகசிய முத்திரை", "нууц мутар", "тайная мудра", "таємна мудра", "المودرا السرية",
        {
            "fr": "mudrā secrète", "de": "geheime Mudrā", "es": "mudrā secreta",
            "pt": "mudrā secreta", "it": "mudrā segreta", "nl": "geheime mudrā",
            "pl": "tajemna mudra", "tr": "gizli mudra", "id": "mudra rahasia", "ms": "mudra rahsia",
        },
    )),
    (("結界",), "结界", "sīmābandha (sealing the sacred boundary)", _g(
        "結界", "결계", "kết giới", "མཚམས་བཅད་པ", "ผูกสีมา", "သိမ်သမုတ်ခြင်း",
        "සීමා බන්ධනය", "ចងសីមា", "ຜູກສີມາ", "सीमाबन्ध", "सीमाबन्ध",
        "சீமாபந்தம்", "хил хязгаар тогтоох", "установление священной границы", "встановлення священної межі",
        "تحديد الحدود المقدسة",
        _eu("sīmābandha", de="Sīmābandha", pl="simabandha", tr="simabandha", id="simabandha", ms="simabandha"),
    )),
    (("護摩",), "护摩", "homa (fire offering ritual)", _g(
        "護摩", "호마", "hộ-ma", "སྦྱིན་སྲེག", "โหมะ", "ဟောမပူဇော်ပွဲ",
        "හෝම පූජාව", "ពិធីហោម", "ພິທີໂຫມະ", "होम", "होम",
        "ஹோமம்", "гал тахилга", "хома", "гома", "طقس الهوما",
        _eu("homa", de="Homa"),
    )),
    (("阿闍梨",), "阿阇梨", "ācārya (vajra preceptor)", _g(
        "阿闍梨", "아사리", "A-xà-lê", "སློབ་དཔོན", "อาจารย์", "အာစရိယ",
        "ආචාර්ය", "អាចារ្យ", "ອາຈານ", "आचार्य", "आचार्य",
        "ஆச்சாரியர்", "ачарья багш", "ачарья", "ачар'я", "الأتشاريا",
        _eu("ācārya", de="Ācārya", pl="aćarja", tr="açarya", id="acarya", ms="acarya"),
    )),
    (("道場",), "道场", "bodhimaṇḍa (place of awakening)", _g(
        "道場", "도량", "đạo tràng", "བྱང་ཆུབ་ཀྱི་སྙིང་པོ", "โพธิมัณฑะ", "ဗောဓိမဏ္ဍိုင်",
        "බෝධිමණ්ඩලය", "ពោធិមណ្ឌល", "ໂພທິມົນທົນ", "बोधिमण्ड", "बोधिमण्ड",
        "போதிமண்டலம்", "бодийн орон", "бодхиманда", "бодгіманда", "بوديماندا",
        _eu("bodhimaṇḍa", de="Bodhimaṇḍa", pl="bodhimanda", tr="bodhimanda", id="bodhimanda", ms="bodhimanda"),
    )),
    (("本尊",), "本尊", "iṣṭadevatā (tutelary deity)", _g(
        "本尊", "본존", "bổn tôn", "ཡི་དམ", "อิษฏเทวดา", "ဣဋ္ဌဒေဝတာ",
        "ඉෂ්ටදේවතා", "ឥដ្ឋទេវតា", "ອິດຖະເທວະດາ", "इष्टदेवता", "इष्टदेवता",
        "இஷ்டதேவதை", "ядам", "идам", "їдам", "الإشتاديفاتا",
        _eu("iṣṭadevatā", de="Iṣṭadevatā", pl="jidam", tr="yidam", id="istadevata", ms="istadevata"),
    )),
    (("悉地",), "悉地", "siddhi (spiritual attainment)", _g(
        "悉地", "실지", "tất-địa", "དངོས་གྲུབ", "สิทธิ", "သိဒ္ဓိ",
        "සිද්ධි", "សិទ្ធិ", "ສິດທິ", "सिद्धि", "सिद्धि",
        "சித்தி", "шид", "сиддхи", "сіддгі", "السيدهي",
        _eu("siddhi", de="Siddhi"),
    )),
    (("成就",), "成就", "accomplishment (siddhi)", _g(
        "成就", "성취", "thành tựu", "དངོས་གྲུབ་བརྙེས་པ", "ความสำเร็จ", "ပြီးမြောက်အောင်မြင်ခြင်း",
        "සාධනය", "ការសម្រេច", "ຄວາມສຳເລັດ", "सिद्धि", "सिद्धि",
        "சித்தி பெறுதல்", "бүтээл", "достижение", "досягнення", "التحقق الروحي",
        {
            "fr": "accomplissement", "de": "Vollendung", "es": "logro", "pt": "realização",
            "it": "realizzazione", "nl": "verwezenlijking", "pl": "urzeczywistnienie",
            "tr": "gerçekleştirme", "id": "pencapaian", "ms": "pencapaian",
        },
    )),
    (("明王",), "明王", "Vidyārāja (Wisdom King)", _g(
        "明王", "명왕", "Minh Vương", "རིག་པའི་རྒྱལ་པོ", "วิทยาราชา", "ဝိဇ္ဇာရာဇာ",
        "විද්‍යාරාජ", "វិទ្យារាជា", "ວິດຍາລາຊາ", "विद्याराज", "विद्याराज",
        "வித்யாராஜர்", "ухааны хаан", "Видьяраджа", "Відьяраджа", "فيديوراجا",
        _eu("Vidyārāja", de="Vidyārāja", pl="Widjaradża", tr="Vidyaraca", id="Vidyaraja", ms="Vidyaraja"),
    )),
    (("金剛界",), "金刚界", "Vajradhātu (Diamond Realm)", _g(
        "金剛界", "금강계", "Kim Cương Giới", "རྡོ་རྗེ་དབྱིངས", "วัชรธาตุ", "ဝဇီရဓာတ်",
        "වජ්‍රධාතු", "វជ្រធាតុ", "ວະຊິລະທາດ", "वज्रधातु", "वज्रधातु",
        "வஜ்ரதாது", "Очир ертөнц", "Ваджрадхату", "Ваджрадгату", "فاجراداتو",
        _eu("Vajradhātu", de="Vajradhātu", pl="Wadżradhatu", tr="Vacradhatu", id="Vajradhatu", ms="Vajradhatu"),
    )),
    (("金剛乘",), "金刚乘", "Vajrayāna", _g(
        "金剛乗", "금강승", "Kim Cương Thừa", "རྡོ་རྗེ་ཐེག་པ", "วัชรยาน", "ဝဇီရယာန",
        "වජ්‍රයානය", "វជ្រយាន", "ວະຊິລະຍານ", "वज्रयान", "वज्रयान",
        "வஜ்ரயானம்", "Очирт хөлгөн", "Ваджраяна", "Ваджраяна", "الفاجرايانا",
        _eu("Vajrayāna", de="Vajrayāna", pl="Wadżrajana", tr="Vacrayana", id="Vajrayana", ms="Vajrayana"),
    )),
    (("金剛杵",), "金刚杵", "vajra scepter", _g(
        "金剛杵", "금강저", "chày Kim Cương", "རྡོ་རྗེ", "วัชระ", "ဝဇီရလက်နက်",
        "වජ්‍රායුධය", "វជ្រ", "ວະຊິລະ", "वज्र", "वज्र",
        "வஜ்ராயுதம்", "очир", "ваджра", "ваджра", "صولجان الفاجرا",
        _eu("vajra", de="Vajra", pl="wadżra", tr="vacra"),
    )),
    (("金剛藏",), "金刚藏", "Vajragarbha", _g(
        "金剛蔵", "금강장", "Kim Cương Tạng", "རྡོ་རྗེ་སྙིང་པོ", "วัชรครรภ์", "ဝဇီရဂဗ္ဘ",
        "වජ්‍රගර්භ", "វជ្រគភ៌", "ວະຊິລະຄັນ", "वज्रगर्भ", "वज्रगर्भ",
        "வஜ்ரகர்ப்பர்", "Очир зүрхэн", "Ваджрагарбха", "Ваджрагарбга", "فاجراغاربا",
        _eu("Vajragarbha", de="Vajragarbha", pl="Wadżragarbha", tr="Vacragarbha"),
    )),
    (("金剛座",), "金刚座", "vajrāsana (Diamond Seat)", _g(
        "金剛座", "금강좌", "Kim Cương tòa", "རྡོ་རྗེའི་གདན", "วัชรอาสน์", "ဝဇီရာသန",
        "වජ්‍රාසනය", "វជ្រាសនៈ", "ວະຊິລະອາດ", "वज्रासन", "वज्रासन",
        "வஜ்ராசனம்", "Очир суудал", "ваджрасана", "ваджрасана", "فاجراسانا",
        _eu("vajrāsana", de="Vajrāsana", pl="wadżrasana", tr="vacrasana", id="vajrasana", ms="vajrasana"),
    )),
    (("金剛",), "金刚", "vajra", _g(
        "金剛", "금강", "Kim Cương", "རྡོ་རྗེ", "วัชระ", "ဝဇီရ",
        "වජ්‍ර", "វជ្រ", "ວະຊິລະ", "वज्र", "वज्र",
        "வஜ்ரம்", "очир", "ваджра", "ваджра", "الفاجرا",
        _eu("vajra", de="Vajra", pl="wadżra", tr="vacra"),
    )),
    (("尸陀林",), "尸陀林", "śītavana (charnel ground)", _g(
        "尸陀林", "시타림", "Thi-đà lâm", "བསིལ་བའི་ཚལ", "สีตวัน", "သီတဝနသုသာန်",
        "ශීතවන සොහොන", "ព្រៃស្មសានសីតវ័ន", "ປ່າຊ້າສີຕະວັນ", "शीतवन", "शीतवन",
        "சீதவனம்", "сэрүүн цэцэрлэг", "шитавана", "шітавана", "شيتافانا",
        _eu("śītavana", de="Śītavana", pl="śitawana", tr="şitavana", id="sitavana", ms="sitavana"),
    )),
    (("窣堵波",), "佛塔", "stūpa", _g(
        "仏塔", "불탑", "bảo tháp", "མཆོད་རྟེན", "สถูป", "စေတီပုထိုး",
        "ස්තූපය", "ចេតិយ", "ພະທາດ", "स्तूप", "स्तूप",
        "ஸ்தூபி", "суварга", "ступа", "ступа", "الستوبا",
        _eu("stūpa", de="Stūpa", pl="stupa", tr="stupa", id="stupa", ms="stupa"),
    )),
    (("舍利",), "舍利", "śarīra (relics)", _g(
        "舎利", "사리", "xá-lợi", "རིང་བསྲེལ", "พระบรมสารีริกธาตุ", "ဓာတ်တော်",
        "ශාරීරික ධාතු", "ព្រះសារីរិកធាតុ", "ພະບໍລົມມະສາລີລິກະທາດ", "शरीर-धातु", "शरीर-धातु",
        "சரீர தாது", "шарил", "шарира", "шаріра", "الشاريرا",
        _eu("śarīra", de="Śarīra", pl="śarira", tr="şarira", id="sarira", ms="sarira"),
    )),

    # ══════════════════════════════════════════════════════════════════════════
    # Group 2: Buddhas, Bodhisattvas, Disciples & Sacred Figures
    # ══════════════════════════════════════════════════════════════════════════
    (("如來應正等覺",), "如来、应供、正等正觉", "Tathāgata, Arhat, Samyaksaṃbuddha", _g(
        "如来・応供・正等覚", "여래 응공 정등각", "Như Lai, Ứng Cúng, Chánh Biến Tri",
        "དེ་བཞིན་གཤེགས་པ་དགྲ་བཅོམ་པ་ཡང་དག་པར་རྫོགས་པའི་སངས་རྒྱས", "พระตถาคตอรหันตสัมมาสัมพุทธเจ้า",
        "တထာဂတ အရဟံ သမ္မာသမ္ဗုဒ္ဓ", "තථාගත අර්හත් සම්‍යක්සම්බුද්ධ", "ព្រះតថាគត អរហន្ត សម្មាសម្ពុទ្ធ",
        "ພະຕະຖາຄົດ ອະລະຫັນຕະສຳມາສຳພຸດທະເຈົ້າ", "तथागत अर्हत् सम्यक्संबुद्ध", "तथागत अर्हत् सम्यक्सम्बुद्ध",
        "ததாகதர் அர்ஹத் சம்யக்சம்புத்தர்", "Татхагата Архат Төгс гэгээрсэн Бурхан",
        "Татхагата, Архат, Самьяксамбудда", "Татхагата, Архат, Сам'яксамбудда", "التاثاغاتا الأرهات السامياكسامبوذا",
        _eu("Tathāgata, Arhat, Samyaksaṃbuddha", pl="Tathagata, Arhat, Samjaksambudda", tr="Tathagata, Arhat, Samyaksambuddha", id="Tathagata, Arhat, Samyaksambuddha", ms="Tathagata, Arhat, Samyaksambuddha"),
    )),
    (("如來",), "如来", "Tathāgata", _g(
        "如来", "여래", "Như Lai", "དེ་བཞིན་གཤེགས་པ", "พระตถาคต", "တထာဂတ",
        "තථාගත", "ព្រះតថាគត", "ພະຕະຖາຄົດ", "तथागत", "तथागत",
        "ததாகதர்", "Татхагата", "Татхагата", "Татхагата", "التاثاغاتا",
        _eu("Tathāgata", pl="Tathagata", tr="Tathagata", id="Tathagata", ms="Tathagata"),
    )),
    (("世尊",), "世尊", "Blessed One (Bhagavān)", _g(
        "世尊", "세존", "Thế Tôn", "བཅོམ་ལྡན་འདས", "พระผู้มีพระภาค", "မြတ်စွာဘုရား",
        "භාග්‍යවතුන් වහන්සේ", "ព្រះមានព្រះភាគ", "ພະຜູ້ມີພະພາກ", "भगवान्", "भगवान्",
        "பகவான்", "Бурхан багш", "Бхагаван", "Бгаґаван", "المبارك البهاغافان",
        _eu("Bhagavān", pl="Bhagawan", tr="Bhagavan", id="Bhagavan", ms="Bhagavan"),
    )),
    (("薄伽梵",), "薄伽梵", "Bhagavān", _g(
        "薄伽梵", "박가범", "Bạc-già-phạm", "བཅོམ་ལྡན་འདས", "พระภควันต์", "ဘဂဝါ",
        "භගවත්", "ព្រះភគវន្ត", "ພະພະຄະວັນ", "भगवान्", "भगवान्",
        "பகவான்", "Ялан төгс нөгчсөн", "Бхагаван", "Бгаґаван", "البهاغافان",
        _eu("Bhagavān", pl="Bhagawan", tr="Bhagavan", id="Bhagavan", ms="Bhagavan"),
    )),
    (("菩薩摩訶薩",), "菩萨摩诃萨", "bodhisattva mahāsattva", _g(
        "菩薩摩訶薩", "보살마하살", "Bồ-tát Ma-ha-tát", "བྱང་ཆུབ་སེམས་དཔའ་སེམས་དཔའ་ཆེན་པོ",
        "พระโพธิสัตว์มหาสัตว์", "ဗောဓိသတ္တ မဟာသတ္တ", "බෝධිසත්ත්ව මහාසත්ත්ව", "ព្រះពោធិសត្វមហាសត្វ",
        "ພະໂພທິສັດມະຫາສັດ", "बोधिसत्त्व महासत्त्व", "बोधिसत्त्व महासत्त्व", "போதிசத்துவர் மஹாசத்துவர்",
        "бодьсадва махасадва", "бодхисаттва-махасаттва", "бодгісаттва-магасаттва", "البوديساتفا ماهاساتفا",
        _eu("bodhisattva mahāsattva", de="Bodhisattva Mahāsattva", pl="bodhisattwa mahasattwa", tr="bodhisattva mahasattva", id="bodhisattva mahasattva", ms="bodhisattva mahasattva"),
    )),
    (("菩薩",), "菩萨", "bodhisattva", _g(
        "菩薩", "보살", "Bồ-tát", "བྱང་ཆུབ་སེམས་དཔའ", "พระโพธิสัตว์", "ဗောဓိသတ္တ",
        "බෝධිසත්ත්ව", "ព្រះពោធិសត្វ", "ພະໂພທິສັດ", "बोधिसत्त्व", "बोधिसत्त्व",
        "போதிசத்துவர்", "бодьсадва", "бодхисаттва", "бодгісаттва", "البوديساتفا",
        _eu("bodhisattva", de="Bodhisattva", pl="bodhisattwa"),
    )),
    (("釋迦牟尼",), "释迦牟尼", "Śākyamuni", _g(
        "釈迦牟尼", "석가모니", "Thích-ca Mâu-ni", "ཤཱཀྱ་ཐུབ་པ", "พระศากยมุนี", "သကျမုနိ",
        "ශාක්‍යමුනි", "ព្រះសក្យមុនី", "ພະສາກະຍະມຸນີ", "शाक्यमुनि", "शाक्यमुनि",
        "சாக்கியமுனி", "Шагжамуни", "Шакьямуни", "Шак'ямуні", "شاكياموني",
        _eu("Śākyamuni", pl="Siakjamuni", tr="Şakyamuni", id="Sakyamuni", ms="Sakyamuni"),
    )),
    (("毘盧遮那", "毗盧遮那"), "毗卢遮那", "Vairocana", _g(
        "毘盧遮那", "비로자나", "Tỳ-lô-giá-na", "རྣམ་པར་སྣང་མཛད", "พระไวโรจนะ", "ဝေရောစန",
        "වෛරෝචන", "ព្រះវៃរោចនៈ", "ພະໄວໂຣຈະນະ", "वैरोचन", "वैरोचन",
        "வைரோசனர்", "Вайрочана", "Вайрочана", "Вайрочана", "فايروتشانا",
        _eu("Vairocana", pl="Wajroćana", tr="Vairoçana"),
    )),
    (("藥師琉璃光",), "药师琉璃光", "Bhaiṣajyaguru Vaiḍūryaprabha", _g(
        "薬師瑠璃光", "약사유리광", "Dược Sư Lưu Ly Quang", "སྨན་བླ་བཻ་ཌཱུརྱ་འོད",
        "พระไภษัชยคุรุไวฑูรยประภา", "ဘေသဇ္ဇဂုရု ဝေဠုရိယပ္ပဘာ", "භෛෂජ්‍යගුරු වෛඩූර්යප්‍රභා",
        "ព្រះភៃសជ្ជគុរុវៃឌូរ្យប្រភា", "ພະໄພສັດຊະຍະຄຸຣຸ", "भैषज्यगुरु वैडूर्यप्रभ", "भैषज्यगुरु वैडूर्यप्रभ",
        "பைஷஜ்யகுரு வைடூர்யபிரபர்", "Оточ Манал", "Бхайшаджьягуру Вайдурьяпрабха",
        "Бгайшадж'ягуру Вайдур'япрабга", "بايشاجياغورو فايدوريابرابا",
        _eu("Bhaiṣajyaguru Vaiḍūryaprabha", pl="Bhajszadźjaguru Wajdurjaprabha", tr="Bhaişacyaguru Vaiduryaprabha", id="Bhaisajyaguru Vaiduryaprabha", ms="Bhaisajyaguru Vaiduryaprabha"),
    )),
    (("阿彌陀",), "阿弥陀", "Amitābha", _g(
        "阿弥陀", "아미타", "A-di-đà", "འོད་དཔག་མེད", "พระอมิตาภะ", "အမိတာဘာ",
        "අමිතාභ", "ព្រះអមិតាភៈ", "ພະອະມິຕາພະ", "अमिताभ", "अमिताभ",
        "அமிதாபர்", "Амитаба", "Амитабха", "Амітабга", "أميتابها",
        _eu("Amitābha", pl="Amitabha", tr="Amitabha", id="Amitabha", ms="Amitabha"),
    )),
    (("無量壽佛", "無量壽"), "无量寿", "Amitāyus", _g(
        "無量寿", "무량수", "Vô Lượng Thọ", "ཚེ་དཔག་མེད", "พระอมิตายุส", "အမိတာယု",
        "අමිතායුස්", "ព្រះអមិតាយុស", "ພະອະມິຕາຍຸດ", "अमितायुस्", "अमितायुस्",
        "அமிதாயுஸ்", "Аюуш бурхан", "Амитаюс", "Амітаюс", "أميتايوس",
        _eu("Amitāyus", pl="Amitajus", tr="Amitayus", id="Amitayus", ms="Amitayus"),
    )),
    (("觀世音", "觀音"), "观世音", "Avalokiteśvara", _g(
        "観世音", "관세음", "Quán Thế Âm", "སྤྱན་རས་གཟིགས", "พระอวโลกิเตศวร", "အဝလောကိတေသွရ",
        "අවලෝකිතේශ්වර", "ព្រះអវលោកិតេស្វរៈ", "ພະອະວະໂລກິເຕສວນ", "अवलोकितेश्वर", "अवलोकितेश्वर",
        "அவலோகிதேஸ்வரர்", "Жанрайсиг", "Авалокитешвара", "Авалокітешвара", "أفالوكيتيشفارا",
        _eu("Avalokiteśvara", pl="Awalokiteśwara", tr="Avalokiteşvara", id="Avalokitesvara", ms="Avalokitesvara"),
    )),
    (("觀自在",), "观自在", "Avalokiteśvara", _g(
        "観自在", "관자재", "Quán Tự Tại", "སྤྱན་རས་གཟིགས་དབང་ཕྱུག", "พระอวโลกิเตศวร", "အဝလောကိတေသွရ",
        "අවලෝකිතේශ්වර", "ព្រះអវលោកិតេស្វរៈ", "ພະອະວະໂລກິເຕສວນ", "अवलोकितेश्वर", "अवलोकितेश्वर",
        "அவலோகிதேஸ்வரர்", "Жанрайсиг", "Авалокитешвара", "Авалокітешвара", "أفالوكيتيشفارا",
        _eu("Avalokiteśvara", pl="Awalokiteśwara", tr="Avalokiteşvara", id="Avalokitesvara", ms="Avalokitesvara"),
    )),
    (("文殊師利", "曼殊室利"), "文殊师利", "Mañjuśrī", _g(
        "文殊師利", "문수사리", "Văn-thù-sư-lợi", "འཇམ་དཔལ་དབྱངས", "พระมัญชุศรี", "မဉ္ဇူသီရိ",
        "මඤ්ජුශ්‍රී", "ព្រះមញ្ជុស្រី", "ພະມັນຊຸສີ", "मञ्जुश्री", "मञ्जुश्री",
        "மஞ்சுஸ்ரீ", "Манзушри", "Манджушри", "Манджушрі", "مانجوشري",
        _eu("Mañjuśrī", pl="Mańdźuśri", tr="Mancuşri", id="Manjusri", ms="Manjusri"),
    )),
    (("普賢",), "普贤", "Samantabhadra", _g(
        "普賢", "보현", "Phổ Hiền", "ཀུན་ཏུ་བཟང་པོ", "พระสมันตภัทร", "သမန္တဘဒြ",
        "සමන්තභද්‍ර", "ព្រះសមន្តភទ្រ", "ພະສະມັນຕະພັດ", "समन्तभद्र", "समन्तभद्र",
        "சமந்தபத்திரர்", "Самантабхадра", "Самантабхадра", "Самантабгадра", "سامانتابهادرا",
        _eu("Samantabhadra"),
    )),
    (("地藏",), "地藏", "Kṣitigarbha", _g(
        "地蔵", "지장", "Địa Tạng", "ས་ཡི་སྙིང་པོ", "พระกษิติครรภ์", "ခိတိဂဗ္ဘ",
        "ක්ෂිතිගර්භ", "ព្រះក្សិតិគភ៌", "ພະກະສິຕິຄັນ", "क्षितिगर्भ", "क्षितिगर्भ",
        "க்ஷிதிகர்ப்பர்", "Кшитигарбха", "Кшитигарбха", "Кшітігарбга", "كشيتيغاربا",
        _eu("Kṣitigarbha", pl="Kszitigarbha", tr="Kşitigarbha", id="Ksitigarbha", ms="Ksitigarbha"),
    )),
    (("彌勒",), "弥勒", "Maitreya", _g(
        "弥勒", "미륵", "Di-lặc", "བྱམས་པ", "พระเมตไตรย", "မေတ္တေယျ",
        "මෛත්‍රී", "ព្រះមេត្តេយ្យ", "ພະເມດໄຕ", "मैत्रेय", "मैत्रेय",
        "மைத்ரேயர்", "Майдар", "Майтрея", "Майтрея", "مايتريا",
        _eu("Maitreya", pl="Majtreja"),
    )),
    (("大勢至",), "大势至", "Mahāsthāmaprāpta", _g(
        "大勢至", "대세지", "Đại Thế Chí", "མཐུ་ཆེན་ཐོབ", "พระมหาสถามปราปต์", "မဟာထာမပ္ပတ္တ",
        "මහාස්ථාමප්‍රාප්ත", "ព្រះមហាស្ថាមប្រាប្ត", "ພະມະຫາສະຖາມະປາບ", "महास्थामप्राप्त", "महास्थामप्राप्त",
        "மஹாஸ்தாமபிராப்தர்", "Махастхамапрапта", "Махастхамапрапта", "Магастгамапрапта", "ماهاستامابرابتا",
        _eu("Mahāsthāmaprāpta", pl="Mahasthamaprapta", tr="Mahasthamaprapta", id="Mahasthamaprapta", ms="Mahasthamaprapta"),
    )),
    (("金剛薩埵",), "金刚萨埵", "Vajrasattva", _g(
        "金剛薩埵", "금강살타", "Kim Cương Tát-đỏa", "རྡོ་རྗེ་སེམས་དཔའ", "พระวัชรสัตว์", "ဝဇီရသတ္တ",
        "වජ්‍රසත්ත්ව", "ព្រះវជ្រសត្វ", "ພະວະຊິລະສັດ", "वज्रसत्त्व", "वज्रसत्त्व",
        "வஜ்ரசத்துவர்", "Очирсад", "Ваджрасаттва", "Ваджрасаттва", "فاجراساتفا",
        _eu("Vajrasattva", pl="Wadżrasattwa", tr="Vacrasattva"),
    )),
    (("金剛手",), "金刚手", "Vajrapāṇi", _g(
        "金剛手", "금강수", "Kim Cương Thủ", "ཕྱག་ན་རྡོ་རྗེ", "พระวัชรปาณี", "ဝဇီရပါဏိ",
        "වජ්‍රපාණි", "ព្រះវជ្របាណី", "ພະວະຊິລະປານີ", "वज्रपाणि", "वज्रपाणि",
        "வஜ்ரபாணி", "Очирваань", "Ваджрапани", "Ваджрапані", "فاجراباني",
        _eu("Vajrapāṇi", pl="Wadżrapani", tr="Vacrapani", id="Vajrapani", ms="Vajrapani"),
    )),
    (("大隨求",), "大随求", "Mahāpratisarā", _g(
        "大随求", "대수구", "Đại Tùy Cầu", "སོ་སོར་འབྲང་མ་ཆེན་པོ", "พระมหาประติสรา", "မဟာပဋိသရာ",
        "මහාප්‍රතිසරා", "ព្រះមហាប្រតិសរា", "ພະມະຫາປະຕິສະລາ", "महाप्रतिसरा", "महाप्रतिसरा",
        "மஹாபிரதிசரா", "Махапратисара", "Махапратисара", "Магапратісара", "ماهابراتيسارا",
        _eu("Mahāpratisarā", pl="Mahapratisara", tr="Mahapratisara", id="Mahapratisara", ms="Mahapratisara"),
    )),
    (("佛頂尊勝",), "佛顶尊胜", "Uṣṇīṣavijayā", _g(
        "仏頂尊勝", "불정존승", "Phật Đỉnh Tôn Thắng", "གཙུག་ཏོར་རྣམ་པར་རྒྱལ་མ", "พระอุษณีษวิชยา", "ဥဏှီသဝိဇယာ",
        "උෂ්ණීෂවිජයා", "ព្រះឧស្ណីសវិជយា", "ພະອຸດສະນີສະວິໄຊຍາ", "उष्णीषविजया", "उष्णीषविजया",
        "உஷ்ணீஷவிஜயா", "Жүгдэрнамжил", "Ушнишавиджая", "Ушнішавіджая", "أوشنيشافيجايا",
        _eu("Uṣṇīṣavijayā", pl="Uszniszawidźaja", tr="Uşnişavicaya", id="Usnisavijaya", ms="Usnisavijaya"),
    )),
    (("不空羂索", "不空罥索"), "不空罥索", "Amoghapāśa", _g(
        "不空羂索", "불공견삭", "Bất Không Quyến Sách", "དོན་ཡོད་ཞགས་པ", "พระอโมฆปาศะ", "အမောဃပါသ",
        "අමෝඝපාශ", "ព្រះអមោឃបាសៈ", "ພະອະໂມຄະປາສະ", "अमोघपाश", "अमोघपाश",
        "அமோகபாசர்", "Амогхапаша", "Амогхапаша", "Амоггапаша", "أموغاباشا",
        _eu("Amoghapāśa", pl="Amoghapaśa", tr="Amoghapaşa", id="Amoghapasa", ms="Amoghapasa"),
    )),
    (("準提", "准提", "準胝"), "准提", "Cundī", _g(
        "准胝", "준제", "Chuẩn-đề", "ལྷ་མོ་སྐུལ་བྱེད་མ", "พระจุนที", "စုန္ဒီ",
        "චුන්දී", "ព្រះចុន្ទី", "ພະຈຸນທີ", "चुन्दी", "चुन्दी",
        "சுந்தி", "Чунди", "Чунди", "Чунді", "تشوندي",
        _eu("Cundī", pl="Ćundi", tr="Çundi", id="Cundi", ms="Cundi"),
    )),
    (("舍利弗", "舍利子"), "舍利弗", "Śāriputra", _g(
        "舎利弗", "사리불", "Xá-lợi-phất", "ཤཱ་རིའི་བུ", "พระสารีบุตร", "သာရိပုတ္တရာ",
        "සාරිපුත්ත", "ព្រះសារីបុត្ត", "ພະສາລີບຸດ", "शारिपुत्र", "शारिपुत्र",
        "சாரிபுத்திரர்", "Шарибу", "Шарипутра", "Шаріпутра", "شاريبوترا",
        _eu("Śāriputra", pl="Śariputra", tr="Şariputra", id="Sariputra", ms="Sariputra"),
    )),
    (("須菩提",), "须菩提", "Subhūti", _g(
        "須菩提", "수보리", "Tu-bồ-đề", "རབ་འབྱོར", "พระสุภูติ", "သုဘူတိ",
        "සුභූති", "ព្រះសុភូតិ", "ພະສຸພູຕິ", "सुभूति", "सुभूति",
        "சுபூதி", "Субхути", "Субхути", "Субгуті", "سوبوتي",
        _eu("Subhūti", pl="Subhuti", tr="Subhuti", id="Subhuti", ms="Subhuti"),
    )),
    (("阿難陀",), "阿难陀", "Ānanda", _g(
        "阿難陀", "아난다", "A-nan-đà", "ཀུན་དགའ་བོ", "พระอานนท์", "အာနန္ဒာ",
        "ආනන්ද", "ព្រះអានន្ទ", "ພະອານົນ", "आनन्द", "आनन्द",
        "ஆனந்தர்", "Ананда", "Ананда", "Ананда", "أناندا",
        _eu("Ānanda", pl="Ananda", tr="Ananda", id="Ananda", ms="Ananda"),
    )),
    (("阿難",), "阿难", "Ānanda", _g(
        "阿難", "아난", "A-nan", "ཀུན་དགའ་བོ", "พระอานนท์", "အာနန္ဒာ",
        "ආනන්ද", "ព្រះអានន្ទ", "ພະອານົນ", "आनन्द", "आनन्द",
        "ஆனந்தர்", "Ананда", "Ананда", "Ананда", "أناندا",
        _eu("Ānanda", pl="Ananda", tr="Ananda", id="Ananda", ms="Ananda"),
    )),
    (("摩訶迦葉",), "摩诃迦叶", "Mahākāśyapa", _g(
        "摩訶迦葉", "마하가섭", "Ma-ha Ca-diếp", "འོད་སྲུང་ཆེན་པོ", "พระมหากัสสปะ", "မဟာကဿပ",
        "මහාකාශ්‍යප", "ព្រះមហាកស្សបៈ", "ພະມະຫາກັດສະປະ", "महाकाश्यप", "महाकाश्यप",
        "மஹாகாசியபர்", "Махакашьяпа", "Махакашьяпа", "Магакаш'япа", "ماهاكاشيابا",
        _eu("Mahākāśyapa", pl="Mahakaśjapa", tr="Mahakaşyapa", id="Mahakasyapa", ms="Mahakasyapa"),
    )),
    (("目犍連",), "目犍连", "Maudgalyāyana", _g(
        "目犍連", "목건련", "Mục-kiền-liên", "མོའུ་གལ་གྱི་བུ", "พระโมคคัลลานะ", "မောဂ္ဂလ္လာန်",
        "මෞද්ගල්‍යායන", "ព្រះមោគ្គល្លាន", "ພະໂມກຄັນລານະ", "मौद्गल्यायन", "मौद्गल्यायन",
        "மௌத்கல்யாயனர்", "Моудгальяяна", "Маудгальяяна", "Маудгальяяна", "ماودغاليانا",
        _eu("Maudgalyāyana", pl="Maudgaljajana", tr="Maudgalyayana", id="Maudgalyayana", ms="Maudgalyayana"),
    )),
    (("諸佛",), "诸佛", "all Buddhas", _g(
        "諸仏", "제불", "chư Phật", "སངས་རྒྱས་ཐམས་ཅད", "พระพุทธเจ้าทั้งหลาย", "ဘုရားအပေါင်း",
        "සියලු බුදුවරු", "ព្រះពុទ្ធទាំងឡាយ", "ພະພຸດທະເຈົ້າທັງຫຼາຍ", "सर्वबुद्ध", "सर्वबुद्ध",
        "அனைத்து புத்தர்கள்", "бүх бурхад", "все Будды", "усі Будди", "جميع البوذات",
        {
            "fr": "tous les Bouddhas", "de": "alle Buddhas", "es": "todos los Budas",
            "pt": "todos os Budas", "it": "tutti i Buddha", "nl": "alle Boeddha's",
            "pl": "wszyscy Buddowie", "tr": "tüm Buddhalar", "id": "para Buddha", "ms": "para Buddha",
        },
    )),
    (("佛陀",), "佛陀", "Buddha", _g(
        "仏陀", "붓다", "Phật-đà", "སངས་རྒྱས", "พระพุทธเจ้า", "ဗုဒ္ဓ",
        "බුදුරජාණන් වහන්සේ", "ព្រះពុទ្ធ", "ພະພຸດທະເຈົ້າ", "बुद्ध", "बुद्ध",
        "புத்தர்", "Бурхан", "Будда", "Будда", "بوذا",
        {
            "fr": "Bouddha", "de": "Buddha", "es": "Buda", "pt": "Buda",
            "it": "Buddha", "nl": "Boeddha", "pl": "Budda", "tr": "Buddha",
            "id": "Buddha", "ms": "Buddha",
        },
    )),
    (("佛母",), "佛母", "Buddhamātṛ (Mother of Buddhas)", _g(
        "仏母", "불모", "Phật Mẫu", "རྒྱལ་བའི་ཡུམ", "พุทธมาตา", "ဗုဒ္ဓမာတာ",
        "බුද්ධමාතා", "ពុទ្ធមាតា", "ພຸດທະມາດາ", "बुद्धमातृ", "बुद्धमातृ",
        "புத்தமாதா", "Бурхны эх", "Мать Будд", "Мати Будд", "أم البوذات",
        _eu("Buddhamātṛ", pl="Buddhamatri", tr="Buddhamatri", id="Buddhamatr", ms="Buddhamatr"),
    )),
    (("龍王",), "龙王", "Nāga King", _g(
        "龍王", "용왕", "Long Vương", "ཀླུའི་རྒྱལ་པོ", "พญานาค", "နဂါးမင်း",
        "නාග රාජයා", "ស្តេចនាគ", "ພະຍານາກ", "नागराज", "नागराज",
        "நாகராஜர்", "лусын хаан", "царь нагов", "цар нагів", "ملك الناغا",
        {
            "fr": "roi nāga", "de": "Nāga-König", "es": "rey nāga", "pt": "rei nāga",
            "it": "re nāga", "nl": "nāga-koning", "pl": "król nagów",
            "tr": "Naga Kralı", "id": "Raja Naga", "ms": "Raja Naga",
        },
    )),
    (("轉輪聖王",), "转轮圣王", "Cakravartin (Wheel-turning Sovereign)", _g(
        "転輪聖王", "전륜성왕", "Chuyển Luân Thánh Vương", "འཁོར་ལོས་སྒྱུར་བའི་རྒྱལ་པོ",
        "พระเจ้าจักรพรรดิ", "စကြဝတေးမင်း", "චක්‍රවර්ති රජ", "ព្រះចក្រពត្តិ",
        "ພະເຈົ້າຈັກກະພັດ", "चक्रवर्ती राजा", "चक्रवर्ती राजा", "சக்ரவர்த்தி மன்னர்",
        "хүрдэн эргүүлэгч хаан", "чакравартин", "чакравартін", "تشاكرافارتين",
        _eu("Cakravartin", pl="Ćakrawartin", tr="Çakravartin"),
    )),

    # ══════════════════════════════════════════════════════════════════════════
    # Group 3: Core Doctrinal, Liturgical & Practice Terminology
    # ══════════════════════════════════════════════════════════════════════════
    (("阿耨多羅三藐三菩提",), "无上正等正觉", "anuttara-samyak-saṃbodhi (unsurpassed, complete awakening)", _g(
        "無上正等正覚", "무상정등정각", "Vô thượng Chánh đẳng Chánh giác",
        "བླ་ན་མེད་པ་ཡང་དག་པར་རྫོགས་པའི་བྱང་ཆུབ", "อนุตตรสัมมาสัมโพธิญาณ", "အနုတ္တရသမ္မာသမ္ဗောဓိ",
        "අනුත්තර සම්‍යක්සම්බෝධිය", "អនុត្តរសម្មាសម្ពោធិញ្ញាណ", "ອະນຸດຕະລະສຳມາສຳໂພທິຍານ",
        "अनुत्तर-सम्यक्-संबोधि", "अनुत्तर-सम्यक्-सम्बोधि", "அனுத்தர சம்யக் சம்போதி",
        "дээд үнэн төгс гэгээрэл", "ануттара-самьяк-самбодхи", "ануттара-сам'як-самбодгі", "الاستنارة العليا التامة",
        _eu("anuttara-samyak-saṃbodhi", de="Anuttara-Samyak-Saṃbodhi", pl="anuttara-samjak-sambodhi", tr="anuttara-samyak-sambodhi", id="anuttara-samyak-sambodhi", ms="anuttara-samyak-sambodhi"),
    )),
    (("般若波羅蜜多", "般若波羅蜜"), "般若波罗蜜多", "prajñāpāramitā (perfection of transcendent wisdom)", _g(
        "般若波羅蜜多", "반야바라밀다", "Bát-nhã Ba-la-mật-đa", "ཤེས་རབ་ཀྱི་ཕ་རོལ་ཏུ་ཕྱིན་པ",
        "ปรัชญาปารมิตา", "ပညာပါရမီ", "ප්‍රඥාපාරමිතා", "ប្រាជ្ញាបារមី",
        "ປັນຍາປາລະມີ", "प्रज्ञापारमिता", "प्रज्ञापारमिता", "பிரக்ஞாபாரமிதா",
        "билиг барамид", "праджняпарамита", "праджняпараміта", "براجناباراميتا",
        _eu("prajñāpāramitā", de="Prajñāpāramitā", pl="pradźniaparamita", tr="pracnaparamita", id="prajnaparamita", ms="prajnaparamita"),
    )),
    (("波羅蜜多", "波羅蜜"), "波罗蜜多", "pāramitā (perfection)", _g(
        "波羅蜜多", "바라밀다", "Ba-la-mật-đa", "ཕ་རོལ་ཏུ་ཕྱིན་པ",
        "ปารมิตา", "ပါရမီ", "පාරමිතා", "បារមី",
        "ປາລະມີ", "पारमिता", "पारमिता", "பாரமிதா",
        "барамид", "парамита", "параміта", "باراميتا",
        _eu("pāramitā", de="Pāramitā", pl="paramita", tr="paramita", id="paramita", ms="paramita"),
    )),
    (("般若",), "般若智慧", "prajñā (transcendent wisdom)", _g(
        "般若", "반야", "Bát-nhã", "ཤེས་རབ", "ปรัชญา", "ပညာ",
        "ප්‍රඥා", "ប្រាជ្ញា", "ປັນຍາ", "प्रज्ञा", "प्रज्ञा",
        "பிரக்ஞை", "билиг ухаан", "праджня", "праджня", "البراجنا",
        _eu("prajñā", de="Prajñā", pl="pradźnia", tr="pracna", id="prajna", ms="prajna"),
    )),
    (("三摩地",), "三摩地正定", "samādhi", _g(
        "三摩地", "삼마지", "Tam-ma-địa", "ཏིང་ངེ་འཛིན", "สมาธิ", "သမာဓိ",
        "සමාධි", "សមាធិ", "ສະມາທິ", "समाधि", "समाधि",
        "சமாதி", "самади", "самадхи", "самадгі", "السامادي",
        _eu("samādhi", de="Samādhi", pl="samadhi", tr="samadhi", id="samadhi", ms="samadhi"),
    )),
    (("三昧",), "三昧正定", "samādhi", _g(
        "三昧", "삼매", "Tam-muội", "ཏིང་ངེ་འཛིན", "สมาธิ", "သမာဓိ",
        "සමාධි", "សមាធិ", "ສະມາທິ", "समाधि", "समाधि",
        "சமாதி", "самади", "самадхи", "самадгі", "السامادي",
        _eu("samādhi", de="Samādhi", pl="samadhi", tr="samadhi", id="samadhi", ms="samadhi"),
    )),
    (("菩提心",), "菩提心", "bodhicitta (mind of awakening)", _g(
        "菩提心", "보리심", "Bồ-đề tâm", "བྱང་ཆུབ་ཀྱི་སེམས", "โพธิจิต", "ဗောဓိစိတ်",
        "බෝධිචිත්ත", "ពោធិចិត្ត", "ໂພທິຈິດ", "बोधिचित्त", "बोधिचित्त",
        "போதிசித்தம்", "бодийн сэтгэл", "бодхичитта", "бодгічітта", "البوديشيتا",
        _eu("bodhicitta", de="Bodhicitta", pl="bodhićitta", tr="bodhiçitta"),
    )),
    (("菩提",), "菩提觉悟", "bodhi (awakening)", _g(
        "菩提", "보리", "Bồ-đề", "བྱང་ཆུབ", "โพธิญาณ", "ဗောဓိ",
        "බෝධි", "ពោធិ", "ໂພທິ", "बोधि", "बोधि",
        "போதி", "бодь гэгээрэл", "бодхи", "бодгі", "البودي",
        _eu("bodhi", de="Bodhi"),
    )),
    (("大般涅槃", "般涅槃"), "般涅槃", "parinirvāṇa", _g(
        "般涅槃", "반열반", "Bát-niết-bàn", "ཡོངས་སུ་མྱ་ངན་ལས་འདས་པ", "ปรินิพพาน", "ပရိနိဗ္ဗာန်",
        "පරිනිර්වාණය", "បរិនិព្វាន", "ປະລິນິພານ", "परिनिर्वाण", "परिनिर्वाण",
        "பரிநிர்வாணம்", "бүрэн нирваан", "паринирвана", "парінірвана", "البارينيرفانا",
        _eu("parinirvāṇa", de="Parinirvāṇa", pl="parinirwana", tr="parinirvana", id="parinirvana", ms="parinirvana"),
    )),
    (("涅槃",), "涅槃", "nirvāṇa", _g(
        "涅槃", "열반", "Niết-bàn", "མྱ་ངན་ལས་འདས་པ", "นิพพาน", "နိဗ္ဗာန်",
        "නිර්වාණය", "និព្វាន", "ນິພານ", "निर्वाण", "निर्वाण",
        "நிர்வாணம்", "нирваан", "нирвана", "нірвана", "النيرفانا",
        _eu("nirvāṇa", de="Nirvāṇa", pl="nirwana", tr="nirvana", id="nirvana", ms="nirvana"),
    )),
    (("法界",), "法界", "dharmadhātu (realm of reality)", _g(
        "法界", "법계", "pháp giới", "ཆོས་ཀྱི་དབྱིངས", "ธรรมธาตุ", "ဓမ္မဓာတ်",
        "ධර්මධාතු", "ធម្មធាតុ", "ທຳມະທາດ", "धर्मधातु", "धर्मधातु",
        "தர்மதாது", "номын чанар", "дхармадхату", "дгармадгату", "دارماداتو",
        _eu("dharmadhātu", de="Dharmadhātu", pl="dharmadhatu", tr="dharmadhatu", id="dharmadhatu", ms="dharmadhatu"),
    )),
    (("真如",), "真如", "tathatā (thusness)", _g(
        "真如", "진여", "chân như", "དེ་བཞིན་ཉིད", "ตถตา", "တထတာ",
        "තථතා", "តថតា", "ຕະຖະຕາ", "तथता", "तथता",
        "தததா", "үнэн чанар", "татхата", "татгата", "تاثاتا",
        _eu("tathatā", de="Tathatā", pl="tathata", tr="tathata", id="tathata", ms="tathata"),
    )),
    (("法輪",), "法轮", "dharmacakra (Wheel of the Dharma)", _g(
        "法輪", "법륜", "pháp luân", "ཆོས་ཀྱི་འཁོར་ལོ", "ธรรมจักร", "ဓမ္မစကြာ",
        "ධර්මචක්‍රය", "ធម្មចក្រ", "ທຳມະຈັກ", "धर्मचक्र", "धर्मचक्र",
        "தர்மசக்கரம்", "номын хүрд", "дхармачакра", "дгармачакра", "عجلة الدارما",
        _eu("dharmacakra", de="Dharmacakra", pl="dharmaćakra", tr="dharmaçakra"),
    )),
    (("法身",), "法身", "dharmakāya", _g(
        "法身", "법신", "pháp thân", "ཆོས་ཀྱི་སྐུ", "ธรรมกาย", "ဓမ္မကာယ",
        "ධර්මකාය", "ធម្មកាយ", "ທຳມະກາຍ", "धर्मकाय", "धर्मकाय",
        "தர்மகாயம்", "номын лагшин", "дхармакая", "дгармакая", "دارماكايا",
        _eu("dharmakāya", de="Dharmakāya", pl="dharmakaja", tr="dharmakaya", id="dharmakaya", ms="dharmakaya"),
    )),
    (("神通",), "神通", "abhijñā (supernormal powers)", _g(
        "神通", "신통", "thần thông", "མངོན་པར་ཤེས་པ", "อภิญญา", "အဘိညာဉ်",
        "අභිඥා", "អភិញ្ញា", "ອະພິນຍາ", "अभिज्ञा", "अभिज्ञा",
        "அபிஞ்ஞை", "ид хувилгаан", "абхиджня", "абгіджня", "أبيجنا",
        _eu("abhijñā", de="Abhijñā", pl="abhidźnia", tr="abhicna", id="abhijna", ms="abhijna"),
    )),
    (("阿羅漢",), "阿罗汉", "arhat", _g(
        "阿羅漢", "아라한", "A-la-hán", "དགྲ་བཅོམ་པ", "พระอรหันต์", "ရဟန္တာ",
        "අර්හත්", "ព្រះអរហន្ត", "ພະອະລະຫັນ", "अर्हत्", "अर्हत्",
        "அர்ஹத்", "архат", "архат", "архат", "الأرهات",
        _eu("arhat", de="Arhat"),
    )),
    (("辟支佛", "緣覺"), "辟支佛", "pratyekabuddha", _g(
        "縁覚", "연각", "Duyên giác", "རང་སངས་རྒྱས", "พระปัจเจกพุทธเจ้า", "ပစ္စေကဗုဒ္ဓါ",
        "ප්‍රත්‍යේකබුද්ධ", "ព្រះបច្ចេកពុទ្ធ", "ພະປັດເຈກະພຸດທະເຈົ້າ", "प्रत्येकबुद्ध", "प्रत्येकबुद्ध",
        "பிரத்யேகபுத்தர்", "пратьекабудда", "пратьекабудда", "пратьєкабудда", "براتيكابوذا",
        _eu("pratyekabuddha", de="Pratyekabuddha", pl="pratjekabudda"),
    )),
    (("聲聞",), "声闻", "śrāvaka", _g(
        "声聞", "성문", "Thanh văn", "ཉན་ཐོས", "สาวก", "သာဝက",
        "ශ්‍රාවක", "សាវ័ក", "ສາວົກ", "श्रावक", "श्रावक",
        "சிராவகர்", "шравака", "шравака", "шравака", "الشرافاكا",
        _eu("śrāvaka", de="Śrāvaka", pl="śrawaka", tr="şravaka", id="sravaka", ms="sravaka"),
    )),
    (("苾芻尼", "比丘尼"), "比丘尼", "bhikṣuṇī", _g(
        "比丘尼", "비구니", "Tỳ-kheo-ni", "དགེ་སློང་མ", "ภิกษุณี", "ဘိက္ခုနီ",
        "භික්ෂුණිය", "ភិក្ខុនី", "ພິກຂຸນີ", "भिक्षुणी", "भिक्षुणी",
        "பிக்குணி", "гэлэнмаа", "бхикшуни", "бгікшуні", "البيكشوني",
        _eu("bhikṣuṇī", de="Bhikṣuṇī", pl="bhikszuni", tr="bhikşuni", id="bhiksuni", ms="bhiksuni"),
    )),
    (("苾芻", "比丘"), "比丘", "bhikṣu", _g(
        "比丘", "비구", "Tỳ-kheo", "དགེ་སློང", "ภิกษุ", "ဘိက္ခု",
        "භික්ෂුව", "ភិក្ខុ", "ພິກຂຸ", "भिक्षु", "भिक्षु",
        "பிக்கு", "гэлэн", "бхикшу", "бгікшу", "البيكشو",
        _eu("bhikṣu", de="Bhikṣu", pl="bhikszu", tr="bhikşu", id="bhiksu", ms="bhiksu"),
    )),
    (("優婆塞",), "优婆塞", "upāsaka (layman)", _g(
        "優婆塞", "우바새", "Ưu-bà-tắc", "དགེ་བསྙེན", "อุบาสก", "ဥပါသကာ",
        "උපාසක", "ឧបាសក", "ອຸບາສົກ", "उपासक", "उपासक",
        "உபாசகர்", "увааш", "упасака", "упасака", "الأوباساكا",
        _eu("upāsaka", de="Upāsaka", pl="upasaka", tr="upasaka", id="upasaka", ms="upasaka"),
    )),
    (("優婆夷",), "优婆夷", "upāsikā (laywoman)", _g(
        "優婆夷", "우바이", "Ưu-bà-di", "དགེ་བསྙེན་མ", "อุบาสิกา", "ဥပါသိကာ",
        "උපාසිකා", "ឧបាសិកា", "ອຸບາສິກາ", "उपासिका", "उपासिका",
        "உபாசிகை", "уваасанц", "упасика", "упасіка", "الأوباسيكا",
        _eu("upāsikā", de="Upāsikā", pl="upasika", tr="upasika", id="upasika", ms="upasika"),
    )),
    (("沙門",), "沙门", "śramaṇa", _g(
        "沙門", "사문", "Sa-môn", "དགེ་སྦྱོང", "สมณะ", "သမဏ",
        "ශ්‍රමණ", "សមណៈ", "ສະມະນະ", "श्रमण", "श्रमण",
        "சிரமணர்", "шарман", "шрамана", "шрамана", "الشرامانا",
        _eu("śramaṇa", de="Śramaṇa", pl="śramana", tr="şramana", id="sramana", ms="sramana"),
    )),
    (("婆羅門",), "婆罗门", "brāhmaṇa", _g(
        "婆羅門", "바라문", "Bà-la-môn", "བྲམ་ཟེ", "พราหมณ์", "ဗြာဟ္မဏ",
        "බ්‍රාහ්මණ", "ព្រាហ្មណ៍", "ພາມ", "ब्राह्मण", "ब्राह्मण",
        "பிராமணர்", "бярман", "брахман", "брагман", "البراهمانا",
        _eu("brāhmaṇa", de="Brāhmaṇa", pl="bramin", tr="brahmana", id="brahmana", ms="brahmana"),
    )),
    (("善男子",), "善男子", "son of noble family", _g(
        "善男子", "선남자", "thiện nam tử", "རིགས་ཀྱི་བུ", "กุลบุตร", "အမျိုးကောင်းသား",
        "කුලපුත්‍රයා", "កុលបុត្រ", "ກຸນລະບຸດ", "कुलपुत्र", "कुलपुत्र",
        "நற்குல மகன்", "язгуурын хөвгүүн", "сын благородного рода", "син благородного роду", "ابن الأسرة النبيلة",
        {
            "fr": "fils de noble famille", "de": "Sohn aus edler Familie", "es": "hijo de noble familia",
            "pt": "filho de nobre família", "it": "figlio di nobile famiglia", "nl": "zoon uit edele familie",
            "pl": "syn szlachetnego rodu", "tr": "soylu ailenin oğlu",
            "id": "putra keluarga mulia", "ms": "putera keluarga mulia",
        },
    )),
    (("善女人",), "善女人", "daughter of noble family", _g(
        "善女人", "선여인", "thiện nữ nhân", "རིགས་ཀྱི་བུ་མོ", "กุลธิดา", "အမျိုးကောင်းသမီး",
        "කුලදියණිය", "កុលធីតា", "ກຸນລະທິດາ", "कुलदुहिता", "कुलदुहिता",
        "நற்குல மகள்", "язгуурын охин", "дочь благородного рода", "донька благородного роду", "ابنة الأسرة النبيلة",
        {
            "fr": "fille de noble famille", "de": "Tochter aus edler Familie", "es": "hija de noble familia",
            "pt": "filha de nobre família", "it": "figlia di nobile famiglia", "nl": "dochter uit edele familie",
            "pl": "córka szlachetnego rodu", "tr": "soylu ailenin kızı",
            "id": "putri keluarga mulia", "ms": "puteri keluarga mulia",
        },
    )),
    (("供養",), "供养", "offering (pūjā)", _g(
        "供養", "공양", "cúng dường", "མཆོད་པ", "บูชา", "ပူဇော်ခြင်း",
        "පූජාව", "ការបូជា", "ການບູຊາ", "पूजा", "पूजा",
        "பூஜை", "тахил өргөл", "подношение", "підношення", "التقدمة البوذية",
        {
            "fr": "offrande", "de": "Darbringung", "es": "ofrenda", "pt": "oferenda",
            "it": "offerta", "nl": "offerande", "pl": "ofiarowanie",
            "tr": "sunu", "id": "persembahan", "ms": "persembahan",
        },
    )),
    (("功德",), "功德", "merit and virtue (puṇya)", _g(
        "功徳", "공덕", "công đức", "བསོད་ནམས", "บุญกุศล", "ကုသိုလ်ကောင်းမှု",
        "පුණ්‍ය කර්මය", "កុសលផលបុណ្យ", "ບຸນກຸສົນ", "पुण्य", "पुण्य",
        "புண்ணியம்", "буян хишиг", "заслуга", "заслуга", "الفضل البوذي",
        {
            "fr": "mérite", "de": "Verdienst", "es": "mérito", "pt": "mérito",
            "it": "merito", "nl": "verdienste", "pl": "zasługa",
            "tr": "erdem", "id": "jasa kebajikan", "ms": "jasa kebajikan",
        },
    )),
    (("福德",), "福德", "meritorious fortune (puṇya)", _g(
        "福徳", "복덕", "phước đức", "བསོད་ནམས", "บุญบารมี", "ကောင်းမှုကုသိုလ်",
        "පින", "បុណ្យកុសល", "ບຸນບາລະມີ", "पुण्य-संभार", "पुण्य-सम्भार",
        "புண்ணியப் பேறு", "буян хувь", "накопление заслуг", "нагромадження заслуг", "رصيد الفضل",
        {
            "fr": "mérites vertueux", "de": "heilsame Verdienste", "es": "méritos virtuosos",
            "pt": "méritos virtuosos", "it": "meriti virtuosi", "nl": "verdienstelijk geluk",
            "pl": "zasługi", "tr": "erdemli birikim", "id": "kebajikan berjasa", "ms": "kebajikan berjasa",
        },
    )),
    (("善根",), "善根", "wholesome roots (kuśalamūla)", _g(
        "善根", "선근", "thiện căn", "དགེ་བའི་རྩ་བ", "กุศลมูล", "ကုသိုလ်မူလ",
        "කුසල මූල", "កុសលមូល", "ກຸສົນມູນ", "कुशलमूल", "कुशलमूल",
        "நல்வினை வேர்", "буяны үндэс", "благие корни", "благі корені", "جذور الخير",
        {
            "fr": "racines de vertu", "de": "heilsame Wurzeln", "es": "raíces virtuosas",
            "pt": "raízes virtuosas", "it": "radici virtuose", "nl": "heilzame wortels",
            "pl": "korzenie dobra", "tr": "erdem kökleri", "id": "akar kebajikan", "ms": "akar kebajikan",
        },
    )),
    (("蓮華", "蓮花"), "莲花", "lotus (padma)", _g(
        "蓮華", "연화", "hoa sen", "པདྨ", "ดอกบัว", "ကြာပန်း",
        "නෙළුම් මල", "ផ្កាឈូក", "ດອກບົວ", "कमल", "कमल",
        "தாமரை", "бадам цэцэг", "лотос", "лотос", "زهرة اللوتس",
        {
            "fr": "lotus", "de": "Lotos", "es": "loto", "pt": "lótus",
            "it": "loto", "nl": "lotus", "pl": "lotos", "tr": "lotus",
            "id": "teratai", "ms": "teratai",
        },
    )),
    (("受持",), "受持", "upholding and practicing", _g(
        "受持", "수지", "thọ trì", "འཛིན་པ", "ทรงจำปฏิบัติ", "ခံယူကျင့်သုံးခြင်း",
        "ධාරණය කර පිළිපැදීම", "ការកាន់យកនិងប្រតិបត្តិ", "ການຮັບເອົາແລະປະຕິບັດ", "धारण करना", "धारण गर्नु",
        "ஏற்றுக் கடைப்பிடித்தல்", "хүлээн авч сахих", "принятие и соблюдение", "прийняття і дотримання", "حفظ التعاليم والعمل بها",
        {
            "fr": "recevoir et pratiquer", "de": "annehmen und bewahren", "es": "recibir y mantener",
            "pt": "receber e manter", "it": "ricevere e mantenere", "nl": "aanvaarden en naleven",
            "pl": "przyjmować i utrzymywać", "tr": "benimseyip korumak", "id": "menerima dan mengamalkan", "ms": "menerima dan mengamalkan",
        },
    )),
    (("解脫",), "解脱", "liberation (vimukti)", _g(
        "解脱", "해탈", "giải thoát", "རྣམ་པར་གྲོལ་བ", "วิมุตติ", "လွတ်မြောက်ခြင်း",
        "විමුක්තිය", "វិមុត្តិ", "ຄວາມຫຼຸດພົ້ນ", "विमुक्ति", "विमुक्ति",
        "விடுதலை", "гэтлэхүй", "освобождение", "визволення", "التحرر",
        {
            "fr": "libération", "de": "Befreiung", "es": "liberación", "pt": "libertação",
            "it": "liberazione", "nl": "bevrijding", "pl": "wyzwolenie",
            "tr": "kurtuluş", "id": "pembebasan", "ms": "pembebasan",
        },
    )),
    (("合掌",), "合掌", "joining the palms in añjali", _g(
        "合掌", "합장", "chắp tay", "ཐལ་མོ་སྦྱར་བ", "ประนมมือ", "လက်အုပ်ချီခြင်း",
        "ඇඳිලි බැඳීම", "ប្រណម្យដៃ", "ນົບມື", "अञ्जलिबद्ध", "अञ्जलिबद्ध",
        "கைகூப்பி வணங்குதல்", "алга хавсрах", "сложив ладони в анджали", "склавши долоні в анджалі", "ضم الكفين تبجيلاً",
        {
            "fr": "joindre les paumes en añjali", "de": "die Handflächen in Añjali zusammenlegen",
            "es": "juntar las palmas en añjali", "pt": "unir as palmas em añjali",
            "it": "giungere le palme in añjali", "nl": "de handpalmen samenvoegen in añjali",
            "pl": "złożyć dłonie w geście andźali", "tr": "avuçları ancali ile birleştirmek",
            "id": "merangkapkan kedua telapak tangan dalam anjali", "ms": "merapatkan kedua-dua tapak tangan dalam anjali",
        },
    )),
    (("觀想",), "观想", "contemplative visualization", _g(
        "観想", "관상", "quán tưởng", "བསྒོམ་པ", "การเจริญภาวนาเพ่งพิจารณา", "အာရုံပြုရှုမှတ်ခြင်း",
        "භාවනාමය සිතින් දැකීම", "ការភាវនាពិចារណា", "ການພາວະນາພິຈາລະນາ", "भावना-चिन्तन", "भावना-चिन्तन",
        "தியானக் காட்சிப்படுத்துதல்", "бясалган төсөөлөх", "созерцательная визуализация", "споглядальна візуалізація", "التأمل التخيلي",
        {
            "fr": "visualisation contemplative", "de": "kontemplative Visualisation",
            "es": "visualización contemplativa", "pt": "visualização contemplativa",
            "it": "visualizzazione contemplativa", "nl": "contemplatieve visualisatie",
            "pl": "kontemplacyjna wizualizacja", "tr": "derin düşünceyle canlandırma",
            "id": "visualisasi kontemplatif", "ms": "visualisasi kontemplatif",
        },
    )),
    (("念誦",), "念诵", "recitation (japa)", _g(
        "念誦", "염송", "niệm tụng", "བཟླས་བརྗོད", "การสวดสาธยาย", "ရွတ်ဖတ်သရဇ္ဈာယ်ခြင်း",
        "ජප කිරීම", "ការសូត្រធម៌", "ການສູດມົນ", "जप", "जप",
        "மந்திரம் ஓதுதல்", "унших", "рецитация", "рецитація", "التلاوة",
        {
            "fr": "récitation", "de": "Rezitation", "es": "recitación", "pt": "recitação",
            "it": "recitazione", "nl": "recitatie", "pl": "recytacja",
            "tr": "tilavet", "id": "pelafalan", "ms": "bacaan",
        },
    )),
    (("方便",), "方便善巧", "skillful means (upāya)", _g(
        "方便", "방편", "phương tiện", "ཐབས་མཁས", "อุบายโกศล", "ဥပါယ်တံမျဉ်",
        "උපාය කෞශල්‍යය", "ឧបាយកោសល្យ", "ອຸບາຍໂກສົນ", "उपाय", "उपाय",
        "திறமையான வழிமுறை", "уран арга", "искусные средства", "майстерні засоби", "الوسائل الماهرة",
        _eu("upāya", de="Upāya", pl="upaja", tr="upaya", id="upaya", ms="upaya"),
    )),
    (("大悲",), "大悲", "great compassion (mahākaruṇā)", _g(
        "大悲", "대비", "đại bi", "སྙིང་རྗེ་ཆེན་པོ", "มหากรุณา", "မဟာကရုဏာ",
        "මහාකරුණාව", "មហាករុណា", "ມະຫາກະລຸນາ", "महाकरुणा", "महाकरुणा",
        "பெருங்கருணை", "их энэрэн нигүүлсэхүй", "великое сострадание", "велике співчуття", "الرحمة العظيمة",
        {
            "fr": "grande compassion", "de": "großes Mitgefühl", "es": "gran compasión",
            "pt": "grande compaixão", "it": "grande compassione", "nl": "groot mededogen",
            "pl": "wielkie współczucie", "tr": "büyük merhamet", "id": "welas asih agung", "ms": "belas kasihan agung",
        },
    )),
    (("慈悲",), "慈悲", "loving-kindness and compassion", _g(
        "慈悲", "자비", "từ bi", "བྱམས་སྙིང་རྗེ", "เมตตากรุณา", "မေတ္တာကရုဏာ",
        "මෛත්‍රී කරුණාව", "មេត្តាករុណា", "ເມດຕາກະລຸນາ", "मैत्री-करुणा", "मैत्री-करुणा",
        "அன்பும் கருணையும்", "асрал нигүүлсэл", "любящая доброта и сострадание", "любляча доброта і співчуття", "المودة والرحمة",
        {
            "fr": "bienveillance et compassion", "de": "Güte und Mitgefühl", "es": "bondad amorosa y compasión",
            "pt": "bondade amorosa e compaixão", "it": "benevolenza e compassione", "nl": "liefdevolle vriendelijkheid en mededogen",
            "pl": "miłująca życzliwość i współczucie", "tr": "şefkat ve merhamet", "id": "cinta kasih dan welas asih", "ms": "kasih sayang dan belas kasihan",
        },
    )),
    (("如是我聞",), "我曾这样听闻", "Thus have I heard", _g(
        "このように私は聞いた", "이와 같이 나는 들었다", "Tôi nghe như vầy",
        "འདི་སྐད་བདག་གིས་ཐོས་པ་དུས་གཅིག་ན", "ข้าพเจ้าได้สดับมาดังนี้", "ဤသို့ အကျွန်ုပ် ကြားနာခဲ့ရပါသည်",
        "මා විසින් මෙසේ අසන ලදී", "ខ្ញុំបានស្តាប់មកយ៉ាងនេះ", "ຂ້າພະເຈົ້າໄດ້ສະດັບມາດັ່ງນີ້",
        "एवं मया श्रुतम्", "मैले यसरी सुनेको छु", "இவ்வாறு என்னால் கேட்கப்பட்டது",
        "Ийнхүү би сонссон болой", "Так я слышал", "Так я чув", "هكذا سمعتُ",
        {
            "fr": "Ainsi ai-je entendu", "de": "So habe ich gehört", "es": "Así he oído",
            "pt": "Assim ouvi", "it": "Così ho udito", "nl": "Zo heb ik gehoord",
            "pl": "Tak oto słyszałem", "tr": "Şöyle işittim", "id": "Demikianlah telah kudengar", "ms": "Demikianlah telah kudengar",
        },
    )),
    (("信受奉行",), "信受奉行", "faithfully received and put into practice", _g(
        "信受奉行した", "믿고 받아들여 받들어 행하였다", "tín thọ phụng hành",
        "མངོན་པར་བསྟོད་དོ", "น้อมรับไปปฏิบัติด้วยความเลื่อมใส", "ယုံကြည်စွာ ခံယူကျင့်သုံးကြကုန်၏",
        "ශ්‍රද්ධාවෙන් පිළිගෙන පිළිපැද්දාහුය", "ទទួលយកដោយសទ្ធានិងប្រតិបត្តិតាម", "ນ້ອມຮັບໄປປະຕິບັດດ້ວຍຄວາມເຫຼື້ອມໃສ",
        "श्रद्धापूर्वक ग्रहण कर आचरण किया", "श्रद्धापूर्वक ग्रहण गरी आचरण गरे", "நம்பிக்கையுடன் ஏற்றுக் கடைப்பிடித்தனர்",
        "бишрэн хүлээн авч даган мөрдөв", "с верой приняли и стали претворять в жизнь",
        "з довірою прийняли й почали втілювати на практиці", "تقبلوا ذلك بثقة وعملوا به",
        {
            "fr": "accueillirent avec confiance et mirent en pratique", "de": "nahmen es vertrauensvoll an und setzten es in die Praxis um",
            "es": "lo recibieron con confianza y lo pusieron en práctica", "pt": "receberam com confiança e puseram em prática",
            "it": "lo accolsero con fiducia e lo misero in pratica", "nl": "ontvingen het vol vertrouwen en brachten het in praktijk",
            "pl": "przyjęli z ufnością i wprowadzili w praktykę", "tr": "güvenle kabul edip uygulamaya koydular",
            "id": "menerima dengan keyakinan dan melaksanakannya", "ms": "menerima dengan keyakinan dan mengamalkannya",
        },
    )),
    (("五蘊",), "五蕴", "five aggregates (skandhas)", _g(
        "五蘊", "오온", "ngũ uẩn", "ཕུང་པོ་ལྔ", "เบญจขันธ์", "ခန္ဓာငါးပါး",
        "පංචස්කන්ධය", "បញ្ចក្ខន្ធ", "ຂັນຫ້າ", "पञ्चस्कन्ध", "पञ्चस्कन्ध",
        "ஐந்து கந்தங்கள்", "таван цогц", "пять скандх", "п'ять скандг", "الركائز الخمس",
        {
            "fr": "cinq agrégats", "de": "fünf Daseinsgruppen", "es": "cinco agregados",
            "pt": "cinco agregados", "it": "cinque aggregati", "nl": "vijf aggregaten",
            "pl": "pięć skupisk", "tr": "beş küme", "id": "lima gugusan", "ms": "lima gugusan",
        },
    )),
    (("六道",), "六道", "six realms of rebirth", _g(
        "六道", "육도", "lục đạo", "འགྲོ་བ་རིགས་དྲུག", "คติทั้งหก", "ဘုံခြောက်ပါး",
        "ගති සය", "គតិទាំងប្រាំមួយ", "ຄະຕິທັງຫົກ", "षड्गति", "षड्गति",
        "ஆறு பிறப்பு நிலைகள்", "зургаан зүйл хамаг амьтны орон", "шесть уделов перерождения",
        "шість сфер переродження", "العوالم الستة للتناسخ",
        {
            "fr": "six royaumes d'existence", "de": "sechs Daseinsbereiche", "es": "seis reinos de existencia",
            "pt": "seis reinos de existência", "it": "sei reami di esistenza", "nl": "zes bestaansrijken",
            "pl": "sześć światów egzystencji", "tr": "altı varoluş alemi", "id": "enam alam kehidupan", "ms": "enam alam kehidupan",
        },
    )),
    (("三界",), "三界", "threefold world", _g(
        "三界", "삼계", "tam giới", "ཁམས་གསུམ", "ไตรภูมิ", "ဘုံသုံးပါး",
        "ත්‍රිභුවනය", "ត្រៃភព", "ໄຕພູມ", "त्रैलोक्य", "त्रैलोक्य",
        "மூன்று உலகங்கள்", "гурван ертөнц", "три мира", "три світи", "العوالم الثلاثة",
        {
            "fr": "triple monde", "de": "dreifache Welt", "es": "triple mundo",
            "pt": "triplo mundo", "it": "triplice mondo", "nl": "drievoudige wereld",
            "pl": "trojaki świat", "tr": "üçlü alem", "id": "tiga alam", "ms": "tiga alam",
        },
    )),
    (("大圓鏡智",), "大圆镜智", "Great Mirror-like Wisdom (ādarśa-jñāna)", _g(
        "大円鏡智", "대원경지", "Đại Viên Cảnh Trí", "མེ་ལོང་ལྟ་བུའི་ཡེ་ཤེས",
        "อาทรรศญาณ", "အာဒါသဉာဏ်", "ආදර්ශ ඥානය", "អាទស្សញាណ",
        "ອາທັດສະຍານ", "आदर्श-ज्ञान", "आदर्श-ज्ञान", "பெருங்கண்ணாடி ஞானம்",
        "толь мэт бэлгэ билэг", "мудрость Великого Зерцала", "мудрість Великого Дзеркала", "حكمة المرآة العظيمة",
        {
            "fr": "Sagesse semblable au Grand Miroir", "de": "Weisheit des Großen Spiegels",
            "es": "Sabiduría del Gran Espejo", "pt": "Sabedoria do Grande Espelho",
            "it": "Saggezza del Grande Specchio", "nl": "Wijsheid van de Grote Spiegel",
            "pl": "Mądrość Wielkiego Zwierciadła", "tr": "Büyük Ayna Bilgeliği",
            "id": "Kebijaksanaan Cermin Agung", "ms": "Kebijaksanaan Cermin Agung",
        },
    )),
    (("虛空",), "虚空", "space (ākāśa)", _g(
        "虚空", "허공", "hư không", "ནམ་མཁའ", "อากาศธาตุ", "အာကာသ",
        "ආකාශය", "អាកាស", "ອາກາດ", "आकाश", "आकाश",
        "ஆகாயம்", "огторгуй", "пространство", "простір", "الفضاء المطلق",
        {
            "fr": "espace", "de": "Raum", "es": "espacio", "pt": "espaço",
            "it": "spazio", "nl": "ruimte", "pl": "przestrzeń", "tr": "uzam",
            "id": "ruang angkasa", "ms": "ruang angkasa",
        },
    )),
    (("清淨",), "清净", "pure (viśuddha)", _g(
        "清浄", "청정", "thanh tịnh", "རྣམ་པར་དག་པ", "บริสุทธิ์", "စင်ကြယ်ခြင်း",
        "පාරිශුද්ධ", "បរិសុទ្ធ", "ບໍລິສຸດ", "विशुद्ध", "विशुद्ध",
        "தூய்மையான", "ариун", "чистый", "чистий", "نقي",
        {
            "fr": "pur", "de": "rein", "es": "puro", "pt": "puro",
            "it": "puro", "nl": "zuiver", "pl": "czysty", "tr": "arınmış",
            "id": "murni", "ms": "suci murni",
        },
    )),
    (("因果",), "因果", "cause and effect (karma-vipāka)", _g(
        "因果", "인과", "nhân quả", "རྒྱུ་འབྲས", "เหตุและผล", "အကြောင်းအကျိုး",
        "හේතුඵල", "ហេតុនិងផល", "ເຫດແລະຜົນ", "कार्य-कारण", "कार्य-कारण",
        "காரண காரியம்", "шалтгаан үр дагавар", "причина и следствие", "причина і наслідок", "السبب والنتيجة",
        {
            "fr": "cause et effet", "de": "Ursache und Wirkung", "es": "causa y efecto",
            "pt": "causa e efeito", "it": "causa ed effetto", "nl": "oorzaak en gevolg",
            "pl": "przyczyna i skutek", "tr": "neden ve sonuç", "id": "sebab dan akibat", "ms": "sebab dan akibat",
        },
    )),
    (("輪迴", "輪回"), "轮回", "saṃsāra (cyclic existence)", _g(
        "輪廻", "윤회", "luân hồi", "འཁོར་བ", "สังสารวัฏ", "သံသရာ",
        "සංසාරය", "សង្សារវដ្ត", "ສັງສາລະວັດ", "संसार", "संसार",
        "சம்சாரம்", "орчлон", "сансара", "сансара", "السامسارا",
        _eu("saṃsāra", de="Saṃsāra", pl="samsara", tr="samsara", id="samsara", ms="samsara"),
    )),
    (("禪定",), "禅定", "meditative absorption (dhyāna)", _g(
        "禅定", "선정", "thiền định", "བསམ་གཏན", "ฌานสมาธิ", "ဈာန်သမာဓိ",
        "ධ්‍යානය", "ឈានសមាធិ", "ຊານສະມາທິ", "ध्यान", "ध्यान",
        "தியானம்", "бясалгал", "дхьяна", "дг'яна", "الديانا التأملية",
        _eu("dhyāna", de="Dhyāna", pl="dhjana", tr="dhyana", id="dhyana", ms="dhyana"),
    )),
    (("佛法",), "佛法", "Buddhadharma", _g(
        "仏法", "불법", "Phật pháp", "སངས་རྒྱས་ཀྱི་ཆོས", "พระพุทธธรรม", "ဗုဒ္ဓဓမ္မ",
        "බුද්ධ ධර්මය", "ព្រះពុទ្ធធម៌", "ພະພຸດທະທຳ", "बुद्धधर्म", "बुद्धधर्म",
        "புத்த தர்மம்", "Бурхны ном", "Учение Будды", "Вчення Будди", "تعاليم البوذا",
        _eu("Buddhadharma", pl="Buddhadharma", tr="Buddhadharma"),
    )),
    (("三寶",), "三宝", "Three Jewels (Triratna)", _g(
        "三宝", "삼보", "Tam Bảo", "དཀོན་མཆོག་གསུམ", "พระรัตนตรัย", "ရတနာသုံးပါး",
        "ත්‍රිවිධ රත්නය", "ព្រះរតនត្រ័យ", "ພະໄຕລັດ", "त्रिरत्न", "त्रिरत्न",
        "மும்மணிகள்", "Гурван Эрдэнэ", "Три Драгоценности", "Три Коштовності", "الجواهر الثلاث",
        {
            "fr": "Trois Joyaux", "de": "Drei Juwelen", "es": "Tres Joyas",
            "pt": "Três Joias", "it": "Tre Gioielli", "nl": "Drie Juwelen",
            "pl": "Trzy Klejnoty", "tr": "Üç Mücevher", "id": "Tiga Permata", "ms": "Tiga Permata",
        },
    )),
    (("空性",), "空性", "emptiness (śūnyatā)", _g(
        "空性", "공성", "tính không", "སྟོང་པ་ཉིད", "สุญญตา", "သုညတ",
        "ශූන්‍යතාව", "សុញ្ញតា", "ສຸນຍະຕາ", "शून्यता", "शून्यता",
        "சூன்யதா", "хоосон чанар", "пустотность", "порожнеча", "الشونياتا",
        _eu("śūnyatā", de="Śūnyatā", pl="śunjata", tr="şunyata", id="sunyata", ms="sunyata"),
    )),
    (("大乘",), "大乘", "Mahāyāna", _g(
        "大乗", "대승", "Đại thừa", "ཐེག་པ་ཆེན་པོ", "มหายาน", "မဟာယာန",
        "මහායානය", "មហាយាន", "ມະຫາຍານ", "महायान", "महायान",
        "மஹாயானம்", "Их хөлгөн", "Махаяна", "Магаяна", "الماهايانا",
        _eu("Mahāyāna", pl="Mahajana", tr="Mahayana", id="Mahayana", ms="Mahayana"),
    )),
    (("七寶",), "七宝", "seven precious substances", _g(
        "七宝", "칠보", "thất bảo", "རིན་པོ་ཆེ་སྣ་བདུན", "รัตนะเจ็ดประการ", "ရတနာခုနစ်ပါး",
        "සප්ත රත්නය", "រតនៈប្រាំពីរប្រការ", "ແກ້ວເຈັດປະການ", "सप्तरत्न", "सप्तरत्न",
        "ஏழு ரத்தினங்கள்", "долоон эрдэнэ", "семь драгоценностей", "сім коштовностей", "الجواهر السبع النفيسة",
        {
            "fr": "sept substances précieuses", "de": "sieben Kostbarkeiten", "es": "siete sustancias preciosas",
            "pt": "sete substâncias preciosas", "it": "sette sostanze preziose", "nl": "zeven kostbaarheden",
            "pl": "siedem klejnotów", "tr": "yedi değerli cevher", "id": "tujuh permata mulia", "ms": "tujuh permata mulia",
        },
    )),
    (("恆河沙",), "恒河沙", "sands of the Ganges", _g(
        "恒河沙", "항하사", "cát sông Hằng", "ཆུ་བོ་གངྒཱའི་བྱེ་མ", "เม็ดทรายในแม่น้ำคงคา", "ဂင်္ဂါမြစ်သဲ",
        "ගංගා නම් ගඟේ වැලි", "គ្រាប់ខ្សាច់ទន្លេគង្គា", "ເມັດຊາຍໃນແມ່ນ້ຳຄົງຄາ", "गंगा के बालू के कण", "गङ्गाको बालुवाको कण",
        "கங்கை நதி மணல்", "Ганга мөрний элс", "песчинки реки Ганги", "піщинки річки Ганги", "رمال نهر الغانج",
        {
            "fr": "sables du Gange", "de": "Sandkörner des Ganges", "es": "arenas del Ganges",
            "pt": "areias do Ganges", "it": "sabbie del Gange", "nl": "zandkorrels van de Ganges",
            "pl": "ziarenka piasku Gangesu", "tr": "Ganj Nehri'nin kumları", "id": "pasir Sungai Gangga", "ms": "pasir Sungai Ganges",
        },
    )),
    (("大劫",), "大劫", "great eon (mahākalpa)", _g(
        "大劫", "대겁", "đại kiếp", "བསྐལ་པ་ཆེན་པོ", "มหากัป", "မဟာကပ်",
        "මහා කල්පය", "មហាកប្ប", "ມະຫາກັບ", "महाकल्प", "महाकल्प",
        "மஹாகல்பம்", "их галав", "великая кальпа", "велика кальпа", "الحقبة الكونية الكبرى",
        _eu("mahākalpa", de="Mahākalpa", pl="mahakalpa", tr="mahakalpa", id="mahakalpa", ms="mahakalpa"),
    )),
    (("剎那",), "刹那", "kṣaṇa (an instant)", _g(
        "刹那", "찰나", "sát-na", "སྐད་ཅིག", "ขณะจิต", "ခဏ",
        "ක්ෂණය", "ខណៈ", "ຂະນະ", "क्षण", "क्षण",
        "கணம்", "эгшин зуур", "кшана", "кшана", "لحظة خاطفة",
        _eu("kṣaṇa", de="Kṣaṇa", pl="kszana", tr="kşana", id="ksana", ms="ksana"),
    )),
    (("微塵",), "微尘", "mote of dust (paramāṇu)", _g(
        "微塵", "미진", "vi trần", "རྡུལ་ཕྲ་རབ", "ปรมาณู", "မြူမှုန်",
        "පරමාණුව", "ធូលីល្អិត", "ຝຸ່ນລະອອງ", "परमाणु", "परमाणु",
        "நுண்துகள்", "нарийн тоосонцор", "пылинка", "пилинка", "ذرة غبار",
        {
            "fr": "grain de poussière", "de": "Staubkorn", "es": "mota de polvo", "pt": "partícula de poeira",
            "it": "granello di polvere", "nl": "stofdeeltje", "pl": "pyłek kurzu",
            "tr": "toz zerresi", "id": "debu halus", "ms": "zarah debu",
        },
    )),
    (("護法",), "护法", "Dharma protector (dharmapāla)", _g(
        "護法", "호법", "Hộ pháp", "ཆོས་སྐྱོང", "ธรรมบาล", "သာသနာစောင့်",
        "ධර්මපාල", "ធម្មបាល", "ທຳມະບານ", "धर्मपाल", "धर्मपाल",
        "தர்மபாலர்", "сахиус", "дхармапала", "дгармапала", "حامي الدارما",
        _eu("dharmapāla", de="Dharmapāla", pl="dharmapala", tr="dharmapala", id="dharmapala", ms="dharmapala"),
    )),
    (("布施",), "布施", "generosity (dāna)", _g(
        "布施", "보시", "bố thí", "སྦྱིན་པ", "ทาน", "ဒါန",
        "දානය", "ទាន", "ທານ", "दान", "दान",
        "தானம்", "өглөг", "дарение", "дарування", "العطاء",
        {
            "fr": "générosité", "de": "Freigebigkeit", "es": "generosidad", "pt": "generosidade",
            "it": "generosità", "nl": "vrijgevigheid", "pl": "szczodrość",
            "tr": "cömertlik", "id": "kemurahan hati", "ms": "kemurahan hati",
        },
    )),
    (("戒律",), "戒律", "ethical discipline (śīla)", _g(
        "戒律", "계율", "giới luật", "ཚུལ་ཁྲིམས", "ศีล", "သီလ",
        "ශීලය", "សីល", "ສິນ", "शील", "शील",
        "சீலம்", "шагшаабад", "нравственная дисциплина", "моральна дисципліна", "الانضباط الأخلاقي",
        {
            "fr": "discipline éthique", "de": "ethische Disziplin", "es": "disciplina ética",
            "pt": "disciplina ética", "it": "disciplina etica", "nl": "ethische discipline",
            "pl": "dyscyplina etyczna", "tr": "etik disiplin", "id": "disiplin etis", "ms": "disiplin etika",
        },
    )),
    (("忍辱",), "忍辱", "forbearance (kṣānti)", _g(
        "忍辱", "인욕", "nhẫn nhục", "བཟོད་པ", "ขันติ", "ခန္တီ",
        "ක්ෂාන්තිය", "ខន្តី", "ຂັນຕິ", "क्षान्ति", "क्षान्ति",
        "பொறுமை", "тэвчээр", "терпение", "терпіння", "الصبر والاحتمال",
        {
            "fr": "patience", "de": "Geduld", "es": "paciencia", "pt": "paciência",
            "it": "pazienza", "nl": "geduld", "pl": "cierpliwość",
            "tr": "sabır", "id": "kesabaran", "ms": "kesabaran",
        },
    )),
    (("精進",), "精进", "diligent effort (vīrya)", _g(
        "精進", "정진", "tinh tấn", "བརྩོན་འགྲུས", "วิริยะ", "ဝီရိယ",
        "වීර්යය", "វិរិយៈ", "ວິລິຍະ", "वीर्य", "वीर्य",
        "முயற்சி", "хичээнгүй", "усердие", "старанність", "الاجتهاد المثابر",
        {
            "fr": "effort diligent", "de": "tatkräftiger Eifer", "es": "esfuerzo diligente",
            "pt": "esforço diligente", "it": "sforzo diligente", "nl": "ijverige inspanning",
            "pl": "gorliwy wysiłek", "tr": "gayretli çaba", "id": "semangat tekun", "ms": "usaha gigih",
        },
    )),
    (("智慧",), "智慧", "wisdom (prajñā)", _g(
        "智慧", "지혜", "trí tuệ", "ཤེས་རབ", "ปัญญา", "ပညာ",
        "ප්‍රඥාව", "បញ្ញា", "ປັນຍາ", "प्रज्ञा", "प्रज्ञा",
        "ஞானம்", "билэг ухаан", "мудрость", "мудрість", "الحكمة",
        {
            "fr": "sagesse", "de": "Weisheit", "es": "sabiduría", "pt": "sabedoria",
            "it": "saggezza", "nl": "wijsheid", "pl": "mądrość",
            "tr": "bilgelik", "id": "kebijaksanaan", "ms": "kebijaksanaan",
        },
    )),
    (("十方",), "十方", "ten directions", _g(
        "十方", "시방", "mười phương", "ཕྱོགས་བཅུ", "ทั้งสิบทิศ", "အရပ်ဆယ်မျက်နှာ",
        "දස දිසාව", "ទិសទាំងដប់", "ສິບທິດ", "दशदिशा", "दशदिशा",
        "பத்து திசைகள்", "арван зүг", "десять направлений", "десять напрямків", "الاتجاهات العشرة",
        {
            "fr": "dix directions", "de": "zehn Himmelsrichtungen", "es": "diez direcciones",
            "pt": "dez direções", "it": "dieci direzioni", "nl": "tien windstreken",
            "pl": "dziesięć kierunków", "tr": "on yön", "id": "sepuluh penjuru", "ms": "sepuluh penjuru",
        },
    )),

    # ══════════════════════════════════════════════════════════════════════════
    # Group 4: Karma, Afflictions & Cosmology (Anti-Abrahamic Doctrinal Anchors)
    # ══════════════════════════════════════════════════════════════════════════
    (("五無間業",), "五无间重罪", "five offenses of immediate retribution (ānantarya-karma)", _g(
        "五無間業", "오무간업", "năm nghiệp vô gián", "མཚམས་མེད་ལྔ", "อนันตริยกรรมห้า", "ပဉ္စာနန္တရိယကံ",
        "පංචානන්තරිය කර්ම", "អនន្តរិយកម្មប្រាំ", "ອະນັນຕະລິຍະກຳຫ້າ", "पञ्चानन्तर्य-कर्म", "पञ्चानन्तर्य-कर्म",
        "ஐந்து ஆனந்தரிய கர்மங்கள்", "завсаргүй таван нүгэл", "пять деяний с немедленным воздаянием",
        "п'ять діянь із негайною відплатою", "الأفعال الكارمية الخمسة ذات الجزاء الفوري",
        {
            "fr": "cinq actes à rétribution immédiate", "de": "fünf Taten mit unmittelbarer Vergeltung",
            "es": "cinco actos de retribución inmediata", "pt": "cinco atos de retribuição imediata",
            "it": "cinque azioni a retribuzione immediata", "nl": "vijf daden met onmiddellijke vergelding",
            "pl": "pięć czynów o natychmiastowej odpłacie", "tr": "anında karşılık bulan beş ağır karmik eylem",
            "id": "lima perbuatan karma berat anantarya", "ms": "lima perbuatan karma berat anantarya",
        },
    )),
    (("五逆",), "五逆重罪", "five heinous offenses (ānantarya-karma)", _g(
        "五逆", "오역죄", "ngũ nghịch", "མཚམས་མེད་ལྔ", "อนันตริยกรรมห้า", "ပဉ္စာနန္တရိယကံ",
        "පංචානන්තරිය කර්ම", "អនន្តរិយកម្មប្រាំ", "ອະນັນຕະລິຍະກຳຫ້າ", "पञ्चानन्तर्य-कर्म", "पञ्चानन्तर्य-कर्म",
        "ஐந்து பெரும் தீவினைகள்", "таван хүнд хилэнц", "пять тяжких проступков",
        "п'ять тяжких проступків", "الانتهاكات الكارمية الخمسة الجسيمة",
        {
            "fr": "cinq transgressions graves", "de": "fünf schwere Vergehen",
            "es": "cinco transgresiones graves", "pt": "cinco transgressões graves",
            "it": "cinque gravi trasgressioni", "nl": "vijf zware overtredingen",
            "pl": "pięć ciężkich wykroczeń", "tr": "beş ağır karmik ihlal",
            "id": "lima pelanggaran berat anantarya", "ms": "lima pelanggaran berat anantarya",
        },
    )),
    (("十惡",), "十恶业", "ten unwholesome deeds (daśākuśala-karma)", _g(
        "十悪", "십악", "thập ác", "མི་དགེ་བ་བཅུ", "อกุศลกรรมบถสิบ", "ဒုစရိုက်ဆယ်ပါး",
        "දස අකුසල්", "អកុសលកម្មបថដប់", "ອະກຸສົນລະກຳສິບ", "दश अकुशल कर्म", "दश अकुशल कर्म",
        "பத்து தீவினைகள்", "арван хар үйл", "десять неблагих деяний",
        "десять неблагих діянь", "الأفعال العشرة غير الصالحة",
        {
            "fr": "dix actes malsains", "de": "zehn unheilsame Taten", "es": "diez actos malsanos",
            "pt": "dez atos prejudiciais", "it": "dieci azioni malsane", "nl": "tien onheilzame daden",
            "pl": "dziesięć niekorzystnych czynów", "tr": "on zararlı eylem",
            "id": "sepuluh perbuatan tidak bajik", "ms": "sepuluh perbuatan tidak bajik",
        },
    )),
    (("四重罪",), "四重根本戒罪", "four grave transgressions (pārājika)", _g(
        "四重罪", "사중죄", "tứ trọng tội", "ཕམ་པ་བཞི", "ปาราชิกสี่", "ပါရာဇိကလေးပါး",
        "සතර පාරාජිකා", "បារាជិកបួន", "ປາລາຊິກສີ່", "चत्वारि पाराजिकानि", "चार पाराजिक अपराध",
        "நான்கு பாராஜிகா மீறல்கள்", "дөрвөн хүнд зөрчил", "четыре тяжких нарушения обетов",
        "чотири тяжких порушення обітниць", "الانتهاكات الجسيمة الأربع للعهود",
        {
            "fr": "quatre transgressions graves pārājika", "de": "vier schwere Pārājika-Vergehen",
            "es": "cuatro transgresiones graves pārājika", "pt": "quatro transgressões graves pārājika",
            "it": "quattro gravi trasgressioni pārājika", "nl": "vier ernstige pārājika-overtredingen",
            "pl": "cztery ciężkie wykroczenia parajika", "tr": "dört ağır paracika ihlali",
            "id": "empat pelanggaran berat parajika", "ms": "empat pelanggaran berat parajika",
        },
    )),
    (("四重戒",), "四重根本戒", "four root precepts (pārājika)", _g(
        "四重戒", "사중계", "tứ trọng giới", "ཕམ་པ་བཞིའི་བསླབ་པ", "ปาราชิกศีลสี่", "ပါရာဇိကသိက္ခာပုဒ်လေးပါး",
        "සතර පාරාජිකා ශික්ෂාපද", "សិក្ខាបទបារាជិកបួន", "ສິນປາລາຊິກສີ່", "चत्वारि मूलशीलानि", "चार मूल शील",
        "நான்கு அடிப்படை சீலங்கள்", "дөрвөн үндсэн сахил", "четыре коренных обета",
        "чотири корінні обітниці", "الوصايا الجذرية الأربع",
        {
            "fr": "quatre préceptes fondamentaux", "de": "vier Grundgebote", "es": "cuatro preceptos fundamentales",
            "pt": "quatro preceitos fundamentais", "it": "quattro precetti fondamentali", "nl": "vier grondvoorschriften",
            "pl": "cztery podstawowe wskazania", "tr": "dört temel ilke",
            "id": "empat sila pokok parajika", "ms": "empat sila pokok parajika",
        },
    )),
    (("四重禁", "四重禁戒"), "四重根本禁戒", "four root prohibitions (pārājika)", _g(
        "四重禁", "사중금계", "tứ trọng cấm giới", "ཕམ་པ་བཞིའི་བསླབ་པ", "ข้อห้ามปาราชิกสี่", "ပါရာဇိကတားမြစ်ချက်လေးပါး",
        "සතර පාරාජිකා තහනම්", "ការហាមឃាត់បារាជិកបួន", "ຂໍ້ຫ້າມປາລາຊິກສີ່", "चत्वारि पाराजिक-नियमाः", "चार मूल निषेध",
        "நான்கு அடிப்படைத் தடைகள்", "дөрвөн үндсэн цээр", "четыре коренных запрета",
        "чотири корінні заборони", "المحظورات الجذرية الأربع",
        {
            "fr": "quatre interdictions fondamentales", "de": "vier Grundverbote", "es": "cuatro prohibiciones fundamentales",
            "pt": "quatro proibições fundamentais", "it": "quattro divieti fondamentali", "nl": "vier grondverboden",
            "pl": "cztery podstawowe zakazy", "tr": "dört temel yasak",
            "id": "empat larangan pokok parajika", "ms": "empat larangan pokok parajika",
        },
    )),
    (("三惡趣", "三惡道"), "三恶道", "three lower realms", _g(
        "三悪道", "삼악도", "ba đường ác", "ངན་སོང་གསུམ", "อบายภูมิสาม", "အပါယ်သုံးဘုံ",
        "තුන් අපාය", "អបាយភូមិទាំងបី", "ອະບາຍະພູມສາມ", "त्रि-दुर्गति", "तीन दुर्गति",
        "மூன்று கீழ்நிலைகள்", "гурван муу заяа", "три нижних удела",
        "три нижчі сфери", "العوالم السفلى الثلاثة",
        {
            "fr": "trois royaumes inférieurs", "de": "drei niedere Daseinsbereiche", "es": "tres reinos inferiores",
            "pt": "três reinos inferiores", "it": "tre reami inferiori", "nl": "drie lagere rijken",
            "pl": "trzy niższe światy", "tr": "üç alt alem", "id": "tiga alam rendah", "ms": "tiga alam rendah",
        },
    )),
    (("罪障",), "罪障", "karmic obscurations and transgressions", _g(
        "罪障", "죄장", "tội chướng", "སྡིག་སྒྲིབ", "กรรมนิวรณ์", "အကုသိုလ်ကံအတားအဆီး",
        "කර්ම ආවරණ", "កម្មាវរណៈ", "ກຳມາວະລະນະ", "कर्मावरण", "कर्मावरण",
        "கர்மத் தடைகள்", "үйлийн хилэнц түйтгэр", "кармические омрачения",
        "кармічні перешкоди", "العوائق الكارمية",
        {
            "fr": "obstacles karmiques", "de": "karmische Verfehlungen", "es": "obstáculos kármicos",
            "pt": "obstáculos cármicos", "it": "ostacoli karmici", "nl": "karmische belemmeringen",
            "pl": "karmiczne przeszkody", "tr": "karmik engeller",
            "id": "rintangan karma buruk", "ms": "rintangan karma buruk",
        },
    )),
    (("業障",), "业障", "karmic obscurations", _g(
        "業障", "업장", "nghiệp chướng", "ལས་ཀྱི་སྒྲིབ་པ", "กรรมนิวรณ์", "ကမ္မာဝရဏ",
        "කර්මාවරණය", "កម្មាវរណៈ", "ກຳມາວະລະນະ", "कर्मावरण", "कर्मावरण",
        "கர்மத் தடை", "үйлийн түйтгэр", "кармические препятствия",
        "кармічні перешкоди", "الحجب الكارمية",
        {
            "fr": "voiles karmiques", "de": "karmische Hindernisse", "es": "obscurecimientos kármicos",
            "pt": "obscurecimentos cármicos", "it": "oscuramenti karmici", "nl": "karmische verduisteringen",
            "pl": "karmiczne zasłony", "tr": "karmik örtüler",
            "id": "halangan karma", "ms": "halangan karma",
        },
    )),
    (("煩惱",), "烦恼", "kleśa (afflictions)", _g(
        "煩悩", "번뇌", "phiền não", "ཉོན་མོངས", "กิเลส", "ကိလေသာ",
        "ක්ලේශ", "កិលេស", "ກິເລດ", "क्लेश", "क्लेश",
        "கிளேசங்கள்", "нисваанис", "клеши", "клеші", "الاضطرابات الذهنية",
        {
            "fr": "afflictions mentales", "de": "Geistesgifte", "es": "aflicciones mentales",
            "pt": "aflições mentais", "it": "afflizioni mentali", "nl": "mentale kwellingen",
            "pl": "splamienia umysłu", "tr": "zihinsel ıstıraplar", "id": "kotoran batin", "ms": "kekotoran batin",
        },
    )),
    (("無明",), "无明", "avidyā (ignorance)", _g(
        "無明", "무명", "vô minh", "མ་རིག་པ", "อวิชชา", "အဝိဇ္ဇာ",
        "අවිද්‍යාව", "អវិជ្ជា", "ອະວິຊາ", "अविद्या", "अविद्या",
        "அவித்யை", "мунхаг", "неведение", "невідання", "الجهل الروحي",
        {
            "fr": "ignorance fondamentale", "de": "Unwissenheit", "es": "ignorancia fundamental",
            "pt": "ignorância fundamental", "it": "ignoranza fondamentale", "nl": "onwetendheid",
            "pl": "niewiedza", "tr": "cehalet", "id": "ketidaktahuan", "ms": "kejahilan batin",
        },
    )),
    (("懺悔",), "忏悔", "confession and repentance", _g(
        "懺悔", "참회", "sám hối", "བཤགས་པ", "การขอขมาสำนึกผิด", "ဝန်ချတောင်းပန်ခြင်း",
        "පාපොච්චාරණය හා පසුතැවිල්ල", "ការសម្តែងអាបត្តិនិងកែប្រែ", "ການສຳນຶກຜິດ", "पापदेशना", "क्षमायाचना",
        "தவறுணர்ந்து திருந்துதல்", "наманчлах", "раскаяние", "розкаяння", "الندم والتوبة البوذية",
        {
            "fr": "confession et repentir", "de": "Bekenntnis und Reue", "es": "confesión y arrepentimiento",
            "pt": "confissão e arrependimento", "it": "confessione e pentimento", "nl": "bekentenis en berouw",
            "pl": "wyznanie błędów i skrucha", "tr": "pişmanlık ve arınma",
            "id": "pertobatan dan penyesalan", "ms": "keinsafan dan penyesalan",
        },
    )),
    (("迴向", "回向"), "回向", "dedication of merit (pariṇāmanā)", _g(
        "回向", "회향", "hồi hướng", "བསྔོ་བ", "การอุทิศส่วนกุศล", "အမျှဝေခြင်း",
        "පින් අනුමෝදන් කිරීම", "ការឧទ្ទិសកុសល", "ການອຸທິດສ່ວນກຸສົນ", "परिणामना", "परिणामना",
        "புண்ணியப் பகிர்வு", "ерөөл зориулах", "посвящение заслуг", "присвячення заслуг", "إهداء الفضل",
        {
            "fr": "dédicace des mérites", "de": "Widmung der Verdienste", "es": "dedicación de méritos",
            "pt": "dedicação de méritos", "it": "dedica dei meriti", "nl": "toewijding van verdiensten",
            "pl": "dedykacja zasług", "tr": "erdemlerin adanması", "id": "pelimpahan jasa", "ms": "pelimpahan jasa",
        },
    )),
    (("有情",), "有情众生", "sentient beings", _g(
        "有情", "유정", "hữu tình", "སེམས་ཅན", "สรรพสัตว์", "သတ္တဝါအပေါင်း",
        "සත්ත්වයන්", "សព្វសត្វ", "ສັບພະສັດ", "सत्त्व", "सत्त्व",
        "உயிரினங்கள்", "амьтан", "живые существа", "живі істоти", "الكائنات الواعية",
        {
            "fr": "êtres sensibles", "de": "fühlende Wesen", "es": "seres sintientes",
            "pt": "seres sencientes", "it": "esseri senzienti", "nl": "voelende wezens",
            "pl": "czujące istoty", "tr": "duyarlı varlıklar", "id": "para makhluk hidup", "ms": "para makhluk hidup",
        },
    )),
    (("眾生",), "众生", "sentient beings", _g(
        "衆生", "중생", "chúng sinh", "སེམས་ཅན", "สรรพสัตว์", "သတ္တဝါများ",
        "සියලු සත්ත්වයන්", "សព្វសត្វ", "ສັບພະສັດ", "सत्त्वगण", "सत्त्वगण",
        "அனைத்து உயிரினங்கள்", "хамаг амьтан", "живые существа", "живі істоти", "الكائنات الواعية",
        {
            "fr": "êtres sensibles", "de": "fühlende Wesen", "es": "seres sintientes",
            "pt": "seres sencientes", "it": "esseri senzienti", "nl": "voelende wezens",
            "pl": "czujące istoty", "tr": "duyarlı varlıklar", "id": "para makhluk hidup", "ms": "para makhluk hidup",
        },
    )),
    (("天龍八部",), "天龙八部", "eight classes of celestial and non-human beings", _g(
        "天龍八部", "천룡팔부", "thiên long bát bộ", "ལྷ་ཀླུ་སྡེ་བརྒྱད",
        "เทพนาคแปดจำพวก", "နတ်နဂါးရှစ်မျိုး", "දේව නාග අට පිරිස", "ទេពនាគទាំងប្រាំបីពួក",
        "ເທບນາກແປດຈຳພວກ", "अष्टवर्ग देवनागादि", "अष्टवर्ग देवनागादि", "தேவ நாக எண்வகை கணங்கள்",
        "тэнгэр лусын найман аймаг", "восемь классов дэвов и нагов", "вісім класів девів і нагів",
        "الفئات الثماني من الديفا والناغا",
        {
            "fr": "huit classes de devas et de nāgas", "de": "acht Klassen von Devas und Nāgas",
            "es": "ocho clases de devas y nāgas", "pt": "oito classes de devas e nāgas",
            "it": "otto classi di deva e nāga", "nl": "acht klassen van deva's en nāga's",
            "pl": "osiem klas dewów i nagów", "tr": "deva ve nagaların sekiz sınıfı",
            "id": "delapan golongan dewa dan naga", "ms": "lapan golongan dewa dan naga",
        },
    )),
    (("四大天王",), "四大天王", "Four Heavenly Kings (Cāturmahārājika)", _g(
        "四天王", "사천왕", "Tứ Đại Thiên Vương", "རྒྱལ་ཆེན་བཞི", "ท้าวจตุโลกบาลทั้งสี่", "စတုမဟာရာဇ်နတ်မင်းကြီးလေးပါး",
        "සතරවරම් දෙවිවරු", "ចតុម្មហារាជិកា", "ທ້າວຈະຕຸໂລກະບານທັງສີ່", "चतुर्महाराज", "चतुर्महाराज",
        "நான்கு பெரும் திசைக் காவலர்கள்", "Дөрвөн их махаранз", "Четыре Небесных Царя",
        "Чотири Небесні Царі", "ملوك السماء الأربعة",
        {
            "fr": "Quatre Rois Célestes", "de": "Vier Himmelskönige", "es": "Cuatro Reyes Celestiales",
            "pt": "Quatro Reis Celestiais", "it": "Quattro Re Celesti", "nl": "Vier Hemelse Koningen",
            "pl": "Czterej Niebiańscy Królowie", "tr": "Dört Göksel Kral",
            "id": "Empat Raja Langit", "ms": "Empat Raja Langit",
        },
    )),
    (("諸天",), "诸天众", "devas (celestial beings)", _g(
        "諸天", "제천", "chư thiên", "ལྷ་རྣམས", "เหล่าเทวดา", "နတ်ဒေဝါအပေါင်း",
        "දෙවිවරු", "ទេវតាទាំងឡាយ", "ເທວະດາທັງຫຼາຍ", "देवगण", "देवगण",
        "தேவர்கள்", "тэнгэр нар", "дэвы", "деви", "الديفا",
        {
            "fr": "devas", "de": "Devas", "es": "devas", "pt": "devas",
            "it": "deva", "nl": "deva's", "pl": "dewowie", "tr": "devalar",
            "id": "para dewa", "ms": "para dewa",
        },
    )),
    (("帝釋",), "帝释天", "Śakra, Lord of the Devas", _g(
        "帝釈天", "제석천", "Đế Thích", "བརྒྱ་བྱིན", "พระอินทร์", "သိကြားမင်း",
        "ශක්‍ර දේවේන්ද්‍රයා", "ព្រះឥន្ទ", "ພະອິນ", "शक्र", "शक्र",
        "சக்கிரன்", "Хурмаст тэнгэр", "Шакра", "Шакра", "شاكرا",
        _eu("Śakra", pl="Śakra", tr="Şakra", id="Sakra", ms="Sakra"),
    )),
    (("大梵天",), "大梵天王", "Mahābrahmā", _g(
        "大梵天", "대범천", "Đại Phạm Thiên", "ཚངས་པ་ཆེན་པོ", "ท้าวมหาพรหม", "မဟာဗြဟ္မာ",
        "මහාබ්‍රහ්මයා", "មហាព្រហ្ម", "ມະຫາພົມ", "महाब्रह्मा", "महाब्रह्मा",
        "மஹாபிரம்மா", "Их Эсрүн тэнгэр", "Махабрахма", "Магабрагма", "ماهابراهما",
        _eu("Mahābrahmā", pl="Mahabrahma", tr="Mahabrahma", id="Mahabrahma", ms="Mahabrahma"),
    )),
    (("阿鼻地獄",), "阿鼻地狱", "Avīci hell", _g(
        "阿鼻地獄", "아비지옥", "địa ngục A-tỳ", "མནར་མེད་པའི་དམྱལ་བ", "อเวจีมหานรก", "အဝီစိငရဲ",
        "අවීචි මහා නරකය", "អវីចីនរក", "ອະເວຈີນະລົກ", "अवीचि नरक", "अवीचि नरक",
        "அவீசி நரகம்", "Авичи там", "ад Авичи", "пекло Авічі", "جحيم أفيتشي",
        _eu("Avīci", pl="Awići", tr="Aviçi", id="neraka Avici", ms="neraka Avici"),
    )),
    (("地獄",), "地狱", "naraka (hell realm)", _g(
        "地獄", "지옥", "địa ngục", "དམྱལ་བ", "นรก", "ငရဲ",
        "නරකය", "នរក", "ນະລົກ", "नरक", "नरक",
        "நரகம்", "там", "нарака", "нарака", "الناراكا",
        _eu("naraka", de="Naraka"),
    )),
    (("餓鬼",), "饿鬼", "preta (hungry ghost)", _g(
        "餓鬼", "아귀", "ngạ quỷ", "ཡི་དྭགས", "เปรต", "ပြိတ္တာ",
        "ප්‍රේතයා", "ប្រេត", "ເຜດ", "प्रेत", "प्रेत",
        "பிரேதம்", "бирд", "прета", "прета", "البريتا",
        _eu("preta", de="Preta"),
    )),
    (("傍生",), "畜生道", "animal realm", _g(
        "畜生", "축생", "súc sinh", "དུད་འགྲོ", "เดรัจฉาน", "တိရစ္ဆာန်",
        "තිරිසන් යෝනිය", "តិរច្ឆាន", "ເດລະສານ", "तिर्यग्-योनि", "तिर्यग्-योनि",
        "விலங்கு நிலை", "адгуусны төрөл", "мир животных", "світ тварин", "عالم الحيوانات",
        {
            "fr": "royaume animal", "de": "Tierbereich", "es": "reino animal",
            "pt": "reino animal", "it": "regno animale", "nl": "dierenrijk",
            "pl": "świat zwierząt", "tr": "hayvan alemi", "id": "alam binatang", "ms": "alam haiwan",
        },
    )),
    (("藥叉", "夜叉"), "药叉", "yakṣa", _g(
        "夜叉", "야차", "dạ-xoa", "གནོད་སྦྱིན", "ยักษ์", "ဘီလူး",
        "යක්ෂයා", "យក្ស", "ຍັກ", "यक्ष", "यक्ष",
        "யட்சன்", "ягшас", "якша", "якша", "الياكشا",
        _eu("yakṣa", de="Yakṣa", pl="jaksza", tr="yakşa", id="yaksa", ms="yaksa"),
    )),
    (("羅剎",), "罗刹", "rākṣasa", _g(
        "羅刹", "나찰", "la-sát", "སྲིན་པོ", "รากษส", "ရက္ခိုသ်",
        "රාක්ෂසයා", "រាក្សស", "ລາກສົດ", "राक्षस", "राक्षस",
        "ராட்சசன்", "мангас", "ракшаса", "ракшаса", "الراكشاسا",
        _eu("rākṣasa", de="Rākṣasa", pl="rakszasa", tr="rakşasa", id="raksasa", ms="raksasa"),
    )),
    (("阿蘇羅", "阿修羅"), "阿修罗", "asura", _g(
        "阿修羅", "아수라", "a-tu-la", "ལྷ་མ་ཡིན", "อสูร", "အသုရာ",
        "අසුරයා", "អសុរៈ", "ອະສູນ", "असुर", "असुर",
        "அசுரன்", "асури", "асура", "асура", "الأسورا",
        _eu("asura", de="Asura"),
    )),
    (("乾闥婆",), "乾闼婆", "gandharva", _g(
        "乾闥婆", "건달바", "Càn-thát-bà", "དྲི་ཟ", "คนธรรพ์", "ဂန္ဓဗ္ဗ",
        "ගන්ධර්වයා", "គន្ធព្វ", "ຄົນທັນ", "गन्धर्व", "गन्धर्व",
        "கந்தர்வன்", "гандарва", "гандхарва", "гандгарва", "الغاندارفا",
        _eu("gandharva", de="Gandharva", pl="gandharwa"),
    )),
    (("緊那羅",), "紧那罗", "kiṃnara", _g(
        "緊那羅", "긴나라", "Khẩn-na-la", "མིའམ་ཅི", "กินนร", "ကိန္နရာ",
        "කින්නරයා", "កិន្នរ", "ກິນນອນ", "किन्नर", "किन्नर",
        "கின்னரர்", "киннара", "киннара", "кіннара", "الكينارا",
        _eu("kiṃnara", de="Kiṃnara", pl="kinnara", tr="kinnara", id="kinnara", ms="kinnara"),
    )),
    (("摩睺羅伽",), "摩睺罗伽", "mahoraga", _g(
        "摩睺羅伽", "마후라가", "Ma-hầu-la-già", "ལྟོ་འཕྱེ་ཆེན་པོ", "มโหราค", "မဟောရဂ",
        "මහෝරග", "មហោរគៈ", "ມະໂຫລາຄະ", "महोरग", "महोरग",
        "மஹோரகன்", "махорага", "махорага", "магорага", "الماهورغا",
        _eu("mahoraga", de="Mahoraga"),
    )),
    (("三千大千世界",), "三千大千世界", "trichiliocosm (billion-fold world system)", _g(
        "三千大千世界", "삼천대천세계", "tam thiên đại thiên thế giới",
        "སྟོང་གསུམ་གྱི་སྟོང་ཆེན་པོའི་འཇིག་རྟེན་གྱི་ཁམས", "ตรีสหัสสโลกธาตุ", "စကြဝဠာကုဋေတစ်သိန်း",
        "ත්‍රිසහස්‍රී මහාසහස්‍රී ලෝකධාතුව", "ត្រីសហស្សលោកធាតុ", "ໄຕສະຫັດສະໂລກະທາດ",
        "त्रिसाहस्र-महासाहस्र लोकधातु", "त्रिसाहस्र-महासाहस्र लोकधातु", "மூவாயிரம் பெரும் உலகத் தொகுதி",
        "гурван мянган их мянган ертөнц", "тритысячная великая система миров",
        "тритисячна велика система світів", "النظام الكوني ثلاثي الآلاف العظيم",
        {
            "fr": "trichiliocosme", "de": "dreitausendfaches Weltsystem", "es": "triciliocosmos",
            "pt": "triciliocosmo", "it": "triciliocosmo", "nl": "drieduizendvoudig wereldsysteem",
            "pl": "trzytysięczny wielki system światów", "tr": "üç bin katlı büyük evren sistemi",
            "id": "sistem alam semesta triliunan dunia", "ms": "sistem alam semesta berbilion dunia",
        },
    )),
    (("娑婆世界",), "娑婆世界", "Sahā world", _g(
        "娑婆世界", "사바세계", "thế giới Ta-bà", "མི་མཇེད་འཇིག་རྟེན་གྱི་ཁམས",
        "สหโลกธาตุ", "သဟာလောကဓာတ်", "සහා ලෝකධාතුව", "សហាលោកធាតុ",
        "ສະຫາໂລກະທາດ", "सहा लोकधातु", "सहा लोकधातु", "சஹா உலகம்",
        "Саха ертөнц", "мир Саха", "світ Сага", "عالم ساها",
        {
            "fr": "monde Sahā", "de": "Sahā-Welt", "es": "mundo Sahā", "pt": "mundo Sahā",
            "it": "mondo Sahā", "nl": "Sahā-wereld", "pl": "świat Saha",
            "tr": "Saha alemi", "id": "dunia Saha", "ms": "dunia Saha",
        },
    )),
    (("祇樹給孤獨園",), "祇树给孤独园", "Jeta's Grove, Anāthapiṇḍada's Park", _g(
        "祇樹給孤独園", "기수급고독원", "vườn Kỳ-đà Cấp Cô Độc",
        "རྒྱལ་བུ་རྒྱལ་བྱེད་ཀྱི་ཚལ་མགོན་མེད་ཟས་སྦྱིན་གྱི་ཀུན་དགའ་ར་བ", "พระเชตวันมหาวิหาร", "ဇေတဝန်ကျောင်းတော်",
        "ජේතවනාරාමය", "វត្តជេតពន", "ວັດເຊຕະວັນ", "जेतवन अनाथपिण्डद आराम", "जेतवन अनाथपिण्डद आराम",
        "ஜேதவன அநாதபிண்டிக பூங்கா", "Жэтүвана цэцэрлэг", "роща Джеты, парк Анатхапиндики",
        "гай Джети, сад Анатгапіндіки", "بستان جيتافانا",
        _eu("Jetavana", pl="Dżetawana", tr="Cetavana"),
    )),
    (("給孤獨園",), "给孤独园", "Anāthapiṇḍada's Park (Jetavana)", _g(
        "給孤独園", "급고독원", "vườn Cấp Cô Độc", "མགོན་མེད་ཟས་སྦྱིན་གྱི་ཀུན་དགའ་ར་བ",
        "เชตวันอาราม", "ဇေတဝန်ဥယျာဉ်", "අනාථපිණ්ඩිකාරාමය", "អនាថបិណ្ឌិការាម",
        "ເຊຕະວັນອາລາມ", "अनाथपिण्डद आराम", "अनाथपिण्डद आराम", "அநாதபிண்டிக பூங்கா",
        "Анатапиндикийн цэцэрлэг", "парк Анатхапиндики", "сад Анатгапіндіки", "حديقة أناتابيندادا",
        _eu("Jetavana", pl="Dżetawana", tr="Cetavana"),
    )),
    (("舍衛國",), "舍卫国", "Śrāvastī", _g(
        "舎衛国", "사위국", "nước Xá-vệ", "མཉན་ཡོད", "เมืองสาวัตถี", "သာဝတ္ထိပြည်",
        "සැවැත්නුවර", "ក្រុងសាវត្ថី", "ເມືອງສາວັດຖີ", "श्रावस्ती", "श्रावस्ती",
        "சிராவஸ்தி", "Шравасти", "Шравасти", "Шравасті", "شرافاستي",
        _eu("Śrāvastī", pl="Śrawasti", tr="Şravasti", id="Sravasti", ms="Sravasti"),
    )),
    (("王舍城",), "王舍城", "Rājagṛha", _g(
        "王舎城", "왕사성", "thành Vương Xá", "རྒྱལ་པོའི་ཁབ", "เมืองราชคฤห์", "ရာဇဂြိုဟ်ပြည်",
        "රජගහනුවර", "ក្រុងរាជគ្រឹះ", "ເມືອງລາຊະຄຶ", "राजगृह", "राजगृह",
        "ராஜகிருஹம்", "Ражагриха", "Раджагриха", "Раджагріга", "راجاغريها",
        _eu("Rājagṛha", pl="Radźagriha", tr="Racagriha", id="Rajagrha", ms="Rajagrha"),
    )),
    (("耆闍崛山",), "灵鹫山", "Vulture Peak (Gṛdhrakūṭa)", _g(
        "霊鷲山", "영취산", "núi Linh Thứu", "བྱ་རྒོད་ཕུང་པོའི་རི", "เขาคิชฌกูฏ", "ဂိဇ္ဈကုဋ်တောင်",
        "ගිජුකුළු පව්ව", "ភ្នំគិជ្ឈកូដ", "ພູຄິດຊະກູດ", "गृध्रकूट", "गृध्रकूट",
        "கிருத்ரகூட மலை", "Гридхракута уул", "гора Гридхракута", "гора Грідгракута", "جبل غريدهراكوتا",
        _eu("Gṛdhrakūṭa", pl="Gridhrakuta", tr="Gridhrakuta", id="Grdhrakuta", ms="Grdhrakuta"),
    )),
    (("極樂世界",), "极乐世界", "Sukhāvatī (Land of Utmost Bliss)", _g(
        "極楽世界", "극락세계", "thế giới Cực Lạc", "བདེ་བ་ཅན་གྱི་ཞིང་ཁམས",
        "สุขาวดีพุทธเกษตร", "သုခါဝတီဘုံ", "සුඛාවතී ලෝකය", "សុខាវតី",
        "ສຸຂາວະດີ", "सुखावती", "सुखावती", "சுகாவதி உலகம்",
        "Диваажингийн орон", "Сукхавати", "Сукгаваті", "سوخافاتي",
        _eu("Sukhāvatī", pl="Sukhawati", tr="Sukhavati", id="Sukhavati", ms="Sukhavati"),
    )),
    (("淨土",), "净土", "Pure Land (buddhakṣetra)", _g(
        "浄土", "정토", "Tịnh Độ", "དག་པའི་ཞིང", "พุทธเกษตรอันบริสุทธิ์", "စင်ကြယ်သောဗုဒ္ဓဘုံ",
        "පාරිශුද්ධ බුද්ධක්ෂේත්‍රය", "ពុទ្ធក្សេត្រដ៏បរិសុទ្ធ", "ພຸດທະເຂດອັນບໍລິສຸດ", "बुद्धक्षेत्र", "बुद्धक्षेत्र",
        "தூய புத்த நிலம்", "ариун орон", "Чистая Земля", "Чиста Земля", "الأرض النقية",
        {
            "fr": "Terre Pure", "de": "Reines Land", "es": "Tierra Pura", "pt": "Terra Pura",
            "it": "Terra Pura", "nl": "Zuiver Land", "pl": "Czysta Kraina",
            "tr": "Arı Diyar", "id": "Tanah Suci Buddha", "ms": "Tanah Suci Buddha",
        },
    )),
    (("須彌山",), "须弥山", "Mount Sumeru", _g(
        "須弥山", "수미산", "núi Tu-di", "རི་རབ", "เขาพระสุเมรุ", "မြင်းမိုရ်တောင်",
        "මහාමේරු පර්වතය", "ភ្នំព្រះសុមេរុ", "ພູພະສຸເມນ", "सुमेरु पर्वत", "सुमेरु पर्वत",
        "மேரு மலை", "Сүмбэр уул", "гора Сумеру", "гора Сумеру", "جبل سوميرو",
        _eu("Sumeru"),
    )),
    (("閻浮提",), "阎浮提", "Jambudvīpa", _g(
        "閻浮提", "염부제", "Diêm-phù-đề", "འཛམ་བུའི་གླིང", "ชมพูทวีป", "ဇမ္ဗူဒီပါကျွန်း",
        "දඹදිව", "ជម្ពូទ្វីប", "ຊົມພູທະວີບ", "जम्बूद्वीप", "जम्बूद्वीप",
        "ஜம்புத்வீபம்", "Замбуутив", "Джамбудвипа", "Джамбудвіпа", "جامبودفيبا",
        _eu("Jambudvīpa", pl="Dżambudwipa", tr="Cambudvipa", id="Jambudvipa", ms="Jambudvipa"),
    )),
    (("阿僧祇",), "阿僧祇", "asaṃkhyeya (innumerable)", _g(
        "阿僧祇", "아승기", "a-tăng-kỳ", "གྲངས་མེད", "อสงไขย", "အသင်္ချေ",
        "අසංඛ්‍යෙය", "អសង្ខេយ្យ", "ອະສົງໄຂ", "असंख्येय", "असङ्ख्येय",
        "அசங்கியம்", "тоо томшгүй", "асамкхьея", "асамкх'єя", "أسامخييا",
        _eu("asaṃkhyeya", de="Asaṃkhyeya", pl="asamkhjeja", tr="asamkhyeya", id="asamkhyeya", ms="asamkhyeya"),
    )),
    (("俱胝",), "俱胝", "koṭi", _g(
        "倶胝", "구지", "câu-chi", "བྱེ་བ", "โกฏิ", "ကုဋေ",
        "කෝටිය", "កោដិ", "ໂກດ", "कोटि", "कोटि",
        "கோடி", "живаа", "коти", "коті", "كوتي",
        _eu("koṭi", de="Koṭi", pl="koti", tr="koti", id="koti", ms="koti"),
    )),
    (("那庾多",), "那庾多", "nayuta", _g(
        "那由他", "나유타", "na-do-tha", "ཁྲག་ཁྲིག", "นยุต", "နဟုတ",
        "නහුත", "នយុត", "ນະຍຸດ", "नयुत", "नयुत",
        "நயுதம்", "наюта", "наюта", "наюта", "نايوتا",
        _eu("nayuta", de="Nayuta", pl="najuta"),
    )),
    (("大白傘蓋",), "大白伞盖", "Mahāsitātapatrā", _g(
        "大白傘蓋", "대백산개", "Đại Bạch Tán Cái", "གདུགས་དཀར་མོ", "มหาสิตาตปัตรา", "မဟာသိတာတပတြာ",
        "මහාසිතාතපත්‍රා", "មហាសិតាតបត្រា", "ມະຫາສິຕາຕະປັດຕະຣາ", "महासितातपत्रा", "महासितातपत्रा",
        "மகாசிதாதபத்ரா", "Цагаан шүхэрт", "Махаситатапатра", "Магасітатапатра", "ماهاسيتاتاباترا",
        _eu("Mahāsitātapatrā", pl="Mahasitatapatra", id="Mahasitatapatra", ms="Mahasitatapatra"),
    )),
    (("般囉當雞囉", "般囉(二合)當雞囉"), "般啰当鸡啰", "Pratyaṅgirā", _g(
        "般囉当鶏囉", "프라탸응기라", "Bàn-la-đương-kê-la", "ཕྱིར་ཟློག་མ", "ปรัตยังคิรา", "ပတျင်္ဂိရာ",
        "ප්‍රත්‍යංගිරා", "ប្រត្យង្គិរា", "ປະຕະຍັງຄິຣາ", "प्रत्यङ्गिरा", "प्रत्यङ्गिरा",
        "ப்ரத்யங்கிரா", "Пратьянгира", "Пратьянгира", "Пратьянґіра", "براتيانغيرا",
        _eu("Pratyaṅgirā", pl="Pratjangira", id="Pratyangira", ms="Pratyangira"),
    )),
    (("沙囉巴", "沙羅巴"), "沙啰巴", "Śaraba", _g(
        "沙囉巴", "사라바", "Sa-la-ba", "ཤེས་རབ་དཔལ", "ศารภะ", "သာရဘ",
        "ශරබ", "សារប", "ສາຣະບະ", "शरब", "शरब",
        "சரப", "Шараба", "Шараба", "Шараба", "شارابا",
        _eu("Śaraba", pl="Szaraba", id="Saraba", ms="Saraba"),
    )),
)

BUDDHIST_GLOSSARY: tuple[tuple[str, str, str, dict[str, str]], ...] = tuple(
    (lzh_form, zh_mod, en_term, trans_map)
    for lzh_forms, zh_mod, en_term, trans_map in _CANONICAL_GLOSSARY_SPECS
    for lzh_form in lzh_forms
)

_SORTED_GLOSSARY: tuple[tuple[str, str, str, dict[str, str]], ...] = tuple(
    sorted(BUDDHIST_GLOSSARY, key=lambda item: len(item[0]), reverse=True)
)
_CURATED_GLOSSARY_KEYS: frozenset[str] = frozenset(item[0] for item in BUDDHIST_GLOSSARY)



# ==============================================================================
# 2. Deterministic ZERO-BAKEOFF VRAM Routing Table
# ==============================================================================

@dataclass(frozen=True)
class ModelStageConfig:
    stage: str               # "zh-modern" | "en" | "world26"
    model_label: str         # Provenance label stored in .json.gz `model` field
    hf_repo: str
    hf_files: tuple[str, ...]
    slots: int
    per_slot_ctx: int
    thinking_mode: str       # "enable_thinking_false" | "reasoning_effort_no_think"
    no_system_role: bool
    repeat_penalty: float
    temperature: float
    top_p: float
    kv_cache_type: str = "q8_0"
    extra_server_args: tuple[str, ...] = ()


def detect_gpu_vram_gb() -> float:
    """Query total GPU VRAM in GiB via nvidia-smi (returns 0.0 if no GPU)."""
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
            text=True,
            timeout=10,
        ).strip()
        first = out.splitlines()[0].strip()
        return round(float(first) / 1024.0, 2)
    except Exception:
        return 0.0


def select_model_plan(
    vram_gb: float,
    *,
    hy_mt3_quant: str = "auto",
    world_fallback: str = "auto",
) -> dict[str, ModelStageConfig]:
    """
    ZERO-BAKEOFF deterministic GPU VRAM routing table (100% Unified llama.cpp).
    Selects exactly ONE optimal model per stage across all 5 GPU tiers (T4/L4/A100-40/A100-80&H100/G4).
    Default Pass 3 (`world26`) uses Gemma-4 (`26B-A4B` on T4/L4, `31B` on A100/H100/G4) to avoid
    Hy-MT3-Q4_K_M's Brahmic/Tibetan failure rate; explicit `--hy-mt3-quant` and `--world-fallback qwen35`
    opt-ins remain supported.
    """
    # Pass 2 (`en` + `--mitra-extra-langs`): MITRA Q8_0 lossless fits EVERY GPU (8.87 GiB)
    en_slots = 32 if vram_gb >= 36.0 else 16
    en_cfg = ModelStageConfig(
        stage="en",
        model_label="Mitra-Translate-Qwen3.5-9.0B-Q8_0",
        hf_repo="christian-steinert/mitra-qwen35-translate-GGUF",
        hf_files=("Mitra-Translate-Qwen3.5-9.0B-Q8_0.gguf",),
        slots=en_slots,
        per_slot_ctx=6144,
        thinking_mode="enable_thinking_false",
        no_system_role=False,
        repeat_penalty=1.05,
        temperature=0.10,
        top_p=0.85,
        kv_cache_type="q8_0",
    )

    if vram_gb >= 75.0:
        # Tier H: G4 Blackwell (96 GiB) / H100 (80 GiB) / A100-80GB
        is_g4 = vram_gb >= 90.0
        zh_slots = 24 if is_g4 else 16
        zh_cfg = ModelStageConfig(
            stage="zh-modern",
            model_label="GLM-4.5-Air-UD-Q4_K_XL",
            hf_repo="unsloth/GLM-4.5-Air-GGUF",
            hf_files=(
                "UD-Q4_K_XL/GLM-4.5-Air-UD-Q4_K_XL-00001-of-00002.gguf",
                "UD-Q4_K_XL/GLM-4.5-Air-UD-Q4_K_XL-00002-of-00002.gguf",
            ),
            slots=zh_slots,
            per_slot_ctx=6144,
            thinking_mode="enable_thinking_false",
            no_system_role=False,
            repeat_penalty=1.04,
            temperature=0.15,
            top_p=0.85,
            kv_cache_type="q8_0",
        )
        if world_fallback == "qwen35":
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="Qwen3.5-122B-A10B-UD-Q4_K_XL",
                hf_repo="unsloth/Qwen3.5-122B-A10B-GGUF",
                hf_files=(
                    "UD-Q4_K_XL/Qwen3.5-122B-A10B-UD-Q4_K_XL-00001-of-00003.gguf",
                    "UD-Q4_K_XL/Qwen3.5-122B-A10B-UD-Q4_K_XL-00002-of-00003.gguf",
                    "UD-Q4_K_XL/Qwen3.5-122B-A10B-UD-Q4_K_XL-00003-of-00003.gguf",
                ),
                slots=20,
                per_slot_ctx=6144,
                thinking_mode="enable_thinking_false",
                no_system_role=False,
                repeat_penalty=1.05,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
        elif hy_mt3_quant == "q8_0":
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="Hy-MT3-30B-A3B-Q8_0",
                hf_repo="tencent/Hy-MT3-30B-A3B-GGUF",
                hf_files=("Hy-MT3-30B-A3B-Q8_0.gguf",),
                slots=32,
                per_slot_ctx=6144,
                thinking_mode="reasoning_effort_no_think",
                no_system_role=True,
                repeat_penalty=1.08,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
        elif hy_mt3_quant == "q4_k_m":
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="Hy-MT3-30B-A3B-Q4_K_M",
                hf_repo="tencent/Hy-MT3-30B-A3B-GGUF",
                hf_files=("Hy-MT3-30B-A3B-Q4_K_M.gguf",),
                slots=40,
                per_slot_ctx=6144,
                thinking_mode="reasoning_effort_no_think",
                no_system_role=True,
                repeat_penalty=1.08,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
        else:
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="gemma-4-31B-it-Q8_0",
                hf_repo="unsloth/gemma-4-31B-it-GGUF",
                hf_files=("gemma-4-31B-it-Q8_0.gguf",),
                slots=24 if is_g4 else 16,
                per_slot_ctx=6144,
                thinking_mode="enable_thinking_false",
                no_system_role=False,
                repeat_penalty=1.05,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
    elif vram_gb >= 36.0:
        # Tier M: A100-40GB (40.0 GiB)
        zh_cfg = ModelStageConfig(
            stage="zh-modern",
            model_label="Qwen3.5-35B-A3B-UD-Q4_K_XL",
            hf_repo="unsloth/Qwen3.5-35B-A3B-GGUF",
            hf_files=("Qwen3.5-35B-A3B-UD-Q4_K_XL.gguf",),
            slots=32,
            per_slot_ctx=8192,
            thinking_mode="enable_thinking_false",
            no_system_role=False,
            repeat_penalty=1.04,
            temperature=0.15,
            top_p=0.85,
            kv_cache_type="q8_0",
        )
        if world_fallback == "qwen35":
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="Qwen3.5-35B-A3B-UD-Q4_K_XL",
                hf_repo="unsloth/Qwen3.5-35B-A3B-GGUF",
                hf_files=("Qwen3.5-35B-A3B-UD-Q4_K_XL.gguf",),
                slots=32,
                per_slot_ctx=6144,
                thinking_mode="enable_thinking_false",
                no_system_role=False,
                repeat_penalty=1.05,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
        elif hy_mt3_quant == "q8_0":
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="Hy-MT3-30B-A3B-Q8_0",
                hf_repo="tencent/Hy-MT3-30B-A3B-GGUF",
                hf_files=("Hy-MT3-30B-A3B-Q8_0.gguf",),
                slots=16,
                per_slot_ctx=6144,
                thinking_mode="reasoning_effort_no_think",
                no_system_role=True,
                repeat_penalty=1.08,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
        elif hy_mt3_quant == "q4_k_m":
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="Hy-MT3-30B-A3B-Q4_K_M",
                hf_repo="tencent/Hy-MT3-30B-A3B-GGUF",
                hf_files=("Hy-MT3-30B-A3B-Q4_K_M.gguf",),
                slots=32,
                per_slot_ctx=6144,
                thinking_mode="reasoning_effort_no_think",
                no_system_role=True,
                repeat_penalty=1.08,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
        else:
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="gemma-4-31B-it-UD-Q6_K_XL",
                hf_repo="unsloth/gemma-4-31B-it-GGUF",
                hf_files=("gemma-4-31B-it-UD-Q6_K_XL.gguf",),
                slots=12,
                per_slot_ctx=6144,
                thinking_mode="enable_thinking_false",
                no_system_role=False,
                repeat_penalty=1.05,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
    elif 0.0 < vram_gb < 20.0:
        # Tier T4: 15–16 GiB VRAM empirically verified 100%-GPU publication-grade routing
        zh_cfg = ModelStageConfig(
            stage="zh-modern",
            model_label="Qwen3-14B-UD-Q5_K_XL",
            hf_repo="unsloth/Qwen3-14B-GGUF",
            hf_files=("Qwen3-14B-UD-Q5_K_XL.gguf",),
            slots=4,
            per_slot_ctx=4096,
            thinking_mode="enable_thinking_false",
            no_system_role=False,
            repeat_penalty=1.04,
            temperature=0.15,
            top_p=0.85,
            kv_cache_type="q8_0",
        )
        en_cfg = ModelStageConfig(
            stage="en",
            model_label="Mitra-Translate-Qwen3.5-9.0B-Q8_0",
            hf_repo="christian-steinert/mitra-qwen35-translate-GGUF",
            hf_files=("Mitra-Translate-Qwen3.5-9.0B-Q8_0.gguf",),
            slots=4,
            per_slot_ctx=4096,
            thinking_mode="enable_thinking_false",
            no_system_role=False,
            repeat_penalty=1.05,
            temperature=0.10,
            top_p=0.85,
            kv_cache_type="q8_0",
        )
        if world_fallback == "qwen35":
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="Qwen3-14B-UD-Q5_K_XL",
                hf_repo="unsloth/Qwen3-14B-GGUF",
                hf_files=("Qwen3-14B-UD-Q5_K_XL.gguf",),
                slots=4,
                per_slot_ctx=4096,
                thinking_mode="enable_thinking_false",
                no_system_role=False,
                repeat_penalty=1.05,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
        else:
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="gemma-4-26B-A4B-it-UD-IQ4_XS",
                hf_repo="unsloth/gemma-4-26B-A4B-it-GGUF",
                hf_files=("gemma-4-26B-A4B-it-UD-IQ4_XS.gguf",),
                slots=2,
                per_slot_ctx=4096,
                thinking_mode="enable_thinking_false",
                no_system_role=False,
                repeat_penalty=1.05,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q4_0",
            )
    else:
        # Tier L: L4 24GB (and CPU/0.0 default)
        zh_cfg = ModelStageConfig(
            stage="zh-modern",
            model_label="GLM-4.7-Flash-UD-Q4_K_XL",
            hf_repo="unsloth/GLM-4.7-Flash-GGUF",
            hf_files=("GLM-4.7-Flash-UD-Q4_K_XL.gguf",),
            slots=8,
            per_slot_ctx=6144,
            thinking_mode="enable_thinking_false",
            no_system_role=False,
            repeat_penalty=1.04,
            temperature=0.15,
            top_p=0.85,
            kv_cache_type="q8_0",
        )
        if world_fallback == "qwen35":
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="Qwen3.5-27B-UD-Q4_K_XL",
                hf_repo="unsloth/Qwen3.5-27B-GGUF",
                hf_files=("Qwen3.5-27B-UD-Q4_K_XL.gguf",),
                slots=4,
                per_slot_ctx=6144,
                thinking_mode="enable_thinking_false",
                no_system_role=False,
                repeat_penalty=1.05,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
        elif hy_mt3_quant == "q4_k_m":
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="Hy-MT3-30B-A3B-Q4_K_M",
                hf_repo="tencent/Hy-MT3-30B-A3B-GGUF",
                hf_files=("Hy-MT3-30B-A3B-Q4_K_M.gguf",),
                slots=8,
                per_slot_ctx=4096,
                thinking_mode="reasoning_effort_no_think",
                no_system_role=True,
                repeat_penalty=1.05,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )
        else:
            world_cfg = ModelStageConfig(
                stage="world26",
                model_label="gemma-4-26B-A4B-it-UD-Q4_K_XL",
                hf_repo="unsloth/gemma-4-26B-A4B-it-GGUF",
                hf_files=("gemma-4-26B-A4B-it-UD-Q4_K_XL.gguf",),
                slots=6,
                per_slot_ctx=6144,
                thinking_mode="enable_thinking_false",
                no_system_role=False,
                repeat_penalty=1.05,
                temperature=0.20,
                top_p=0.85,
                kv_cache_type="q8_0",
            )

    return {"zh-modern": zh_cfg, "en": en_cfg, "world26": world_cfg}


# ==============================================================================
# 3. Output Sanitization & Publication-Grade Inline Academic QA Gate
# ==============================================================================

# Order matters: closed thinking blocks MUST precede unclosed catch-all patterns!
TURN_PREFIX_RE = re.compile(
    r"^(?:\s*(?:<\|turn>(?:model|assistant|user|system)?|<start_of_turn>(?:model|assistant|user|system)?)\s*)+",
    re.I,
)
THINK_BLOCK_RE = re.compile(
    r"<\|channel\|?>\s*thought.*?<\|?channel\|>"
    r"|^\s*thought[ \t]*\r?\n.*?<\|?channel\|>"
    r"|<\|channel\|?>\s*thought.*$"
    r"|^\s*thought[ \t]*\r?\n.*$"
    r"|<thought\b[^>]*>.*?</thought>"
    r"|<thought\b[^>]*>.*$"
    r"|<think\b[^>]*>.*?</think>"
    r"|<think\b[^>]*>.*$"
    r"|<\|thought\|>.*?(?:<\|/thought\|>|<\|response\|>|$)",
    re.S | re.I,
)
SPECIAL_TOKEN_RE = re.compile(
    r"</?think\b[^>]*>"
    r"|</?thought\b[^>]*>"
    r"|<\|thought\|?>|<\|/thought\|>"
    r"|<\|channel\|?>(?:\s*thought)?|<\|?channel\|>"
    r"|<\|turn>(?:model|assistant|user|system)?|<turn\|>|<\|turn\|>"
    r"|<start_of_turn>(?:model|assistant|user|system)?|<end_of_turn>"
    r"|<\|start_header_id\|>\s*(?:assistant|user|system|model)?\s*<\|end_header_id\|>"
    r"|<\|im_start\|>|<\|im_end\|>|<\|endoftext\|>|<\|eot_id\|>"
    r"|<\|hy_Assistant\|>|<\|assistant\|>|<\|message\|>|<\|response\|>"
    r"|<\|start_header_id\|>|<\|end_header_id\|>",
    re.I,
)
BIDI_OVERRIDE_RE = re.compile(r"[\u202a-\u202e\u2066-\u2069]")
ENCODING_ARTIFACT_RE = re.compile(r"[\ufffd\ue000-\uf8ff\U000f0000-\U000ffffd\U00100000-\U0010fffd]")
_GAIJI_CJK_CLASS = r"\u2e80-\u2fff\u3400-\u4dbf\u4e00-\u9fff\U00020000-\U000323af"
CBETA_GAIJI_RE = re.compile(
    rf"\[(?=[^\[\]\n]{{3,48}}\])"
    rf"(?=[{_GAIJI_CJK_CLASS}()\-+*/@?]{{3,48}}\])"
    rf"[{_GAIJI_CJK_CLASS}()\-+*/@?]{{0,45}}"
    rf"[{_GAIJI_CJK_CLASS})][\-+*/@]"
    rf"[{_GAIJI_CJK_CLASS}(]"
    rf"[{_GAIJI_CJK_CLASS}()\-+*/@?]{{0,45}}\]"
)
CJK_PUNCT_NON_CJK_RE = re.compile(r"[《》「」『』【】、。，；：！？]")
# All Unicode §13.4 deprecated precomposed Tibetan NFC codepoints (Contract 2B parity with verify_translations_qa.py)
DEPRECATED_TIBETAN_NFC_RE = re.compile(
    r"[\u0f43\u0f4d\u0f52\u0f57\u0f5c\u0f69\u0f73\u0f75-\u0f79\u0f81\u0f93\u0f9d\u0fa2\u0fa7\u0fac\u0fb9]"
)
_TIBETAN_NFC_DECOMP = str.maketrans({
    "\u0f43": "\u0f42\u0fb7",  # གྷ -> གྷ
    "\u0f4d": "\u0f4c\u0fb7",  # ཌྷ -> ཌྷ
    "\u0f52": "\u0f51\u0fb7",  # དྷ -> དྷ
    "\u0f57": "\u0f56\u0fb7",  # བྷ -> བྷ
    "\u0f5c": "\u0f5b\u0fb7",  # ཛྷ -> ཛྷ
    "\u0f69": "\u0f40\u0fb5",  # ཀྵ -> ཀྵ
    "\u0f73": "\u0f71\u0f72",  # ཱི -> ཱི
    "\u0f75": "\u0f71\u0f74",  # ཱུ -> ཱུ
    "\u0f76": "\u0fb2\u0f80",  # ྲྀ -> ྲྀ
    "\u0f77": "\u0fb2\u0f71\u0f80",  # ཷ -> ྲཱྀ
    "\u0f78": "\u0fb3\u0f80",  # ླྀ -> ླྀ
    "\u0f79": "\u0fb3\u0f71\u0f80",  # ཹ -> ླཱྀ
    "\u0f81": "\u0f71\u0f80",  # ཱྀ -> ཱྀ
    "\u0f93": "\u0f92\u0fb7",  # ྒྷ -> ྒྷ
    "\u0f9d": "\u0f9c\u0fb7",  # ྜྷ -> ྜྷ
    "\u0fa2": "\u0fa1\u0fb7",  # ྡྷ -> ྡྷ
    "\u0fa7": "\u0fa6\u0fb7",  # ྦྷ -> ྦྷ
    "\u0fac": "\u0fab\u0fb7",  # ྫྷ -> ྫྷ
    "\u0fb9": "\u0f90\u0fb5",  # ྐྵ -> ྐྵ
})
# All 14 Persian/Urdu-only Arabic-block codepoints (Contract 2B parity with verify_translations_qa.py)
PERSIAN_IN_AR_RE = re.compile(r"[\u0679\u067e\u0686\u0688\u0691\u0698\u06a4\u06a9\u06af\u06ba\u06be\u06c1\u06cc\u06d2]")

# Invalid Brahmic/Tibetan combining-sequence guards (Contract 2B parity with verify_translations_qa.py)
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


_META_DUP_SPACED_RE = re.compile(r"(?<!\w)([^\s,.;:!?()（）\[\]—–-]{4,})\s+\1(?!\w)", re.I)
_META_DUP_UNSPACED_RE = re.compile(r"([\u0e00-\u0e7f\u0e80-\u0eff\u0f40-\u0fbc\u1000-\u109f\u1780-\u17ff]{6,})\1")
_META_DUP_LO_PHA_RE = re.compile(r"ພະພະ")


def find_meta_duplicate_token(text: str, lang: str) -> str | None:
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


REFUSAL_STUB_RE = re.compile(
    r"(?-i:\b(?:TODO|TBD|FIXME|PLACEHOLDER)\b)"
    r"|\[(?:translation\s+omitted|untranslated|placeholder)\]"
    r"|As\s+an\s+AI\s+language\s+model"
    r"|I\s+cannot\s+translate"
    r"|I['’]m\s+sorry,\s+I\s+cannot",
    re.I,
)
PROMPT_META_LEAK_RE = re.compile(
    r"Эрдэмтэн\s+Загварын\s+Гарчиг"
    r"|Render\s+as\s+a\s+concise\s+academic\s+title"
    r"|Whole-Scripture\s+Context\s*&\s*Unified\s+Glossary"
    r"|DO\s+NOT\s+translate\s+this\s+(?:header|context)"
    r"|Read-only\s+(?:reference|preceding\s+context)"
    r"|Output\s+ONLY\s+the\s+[A-Za-z ]+\s+translation"
    r"|ကျမ်းခေါင်းစဉ်",
    re.I,
)
EDITORIAL_NOTE_IN_TITLE_RE = re.compile(
    r"(?:"
    r"[（(]\s*(?:注|註|原注|译注|譯註|訳注|역주|备注|備註|说明|說明|Note|Translator['’]?s?\s+Note|NB)\s*[:：]"
    r"|\[\s*(?:Note|Translator['’]?s?\s+Note|Editorial\s+Note|NB|注|註|မှတ်ချက်|குறிப்பு|หมายเหตุ|टिप्पणी|नोट|Примечание|Прим\.?|Примітка|ملاحظة|Catatan|Nota|Anm\.?|Anmerkung|Remarque|Uwaga|Not|Тайлбар|ចំណាំ|ໝາຍເຫດ|සටහන)\s*[:：]?"
    r"|(?:^|\s)(?:Note|Translator['’]?s?\s+Note)\s*:"
    r")",
    re.I,
)
# Unbounded Markdown emphasis regexes (single capture group, preserving ASCII snake_case while stripping CJK/Indic/Tibetan `_..._`)
MARKDOWN_BOLD_RE = re.compile(r"\*\*([^\s*\n]|[^\s*\n][^*\n]*?[^\s*\n])\*\*")
MARKDOWN_ITALIC_RE = re.compile(r"(?<!\*)\*([^\s*\n]|[^\s*\n][^*\n]*?[^\s*\n])\*(?!\*)")
MARKDOWN_UNDER_BOLD_RE = re.compile(r"(?<![A-Za-z0-9])__([^\s_\n]|[^\s_\n][^_\n]*?[^\s_\n])__(?![A-Za-z0-9])")
MARKDOWN_UNDER_ITALIC_RE = re.compile(r"(?<![A-Za-z0-9])_([^\s_\n]|[^\s_\n][^_\n]*?[^\s_\n])_(?![A-Za-z0-9])")
PREAMBLE_STRIP_RE = re.compile(
    r"^(?:(?:Here\s+is\s+the\s+translation|Translation|Modern\s+Chinese\s+translation|白话译文|译文|翻译如下)\s*[:：]\s*\n?)",
    re.I,
)

CJK_RE = re.compile(r"[\u2f00-\u2fdf\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ebef\U00030000-\U000323af]")
KANA_RE = re.compile(r"[\u3040-\u309f\u30a0-\u30ff]")
HANGUL_RE = re.compile(r"[\uac00-\ud7af\u1100-\u11ff]")
CYRILLIC_RE = re.compile(r"[\u0400-\u04ff]")
ARABIC_RE = re.compile(r"[\u0600-\u06ff]")
LATIN_RE = re.compile(r"[A-Za-z\u00c0-\u024f\u1e00-\u1eff]")
_BENIGN_LATIN_IN_NONLATIN_RE = re.compile(
    r"(?<![A-Za-z\u00c0-\u024f\u1e00-\u1eff])(?:"
    r"CBETA|[A-Z]{1,3}\d{2,3}n[A-Za-z]?\d{3,4}[A-Za-z]?"
    r"|Nos?\.(?=\s*\d)|cf\.(?=\s*No)"
    r"|[IVX]{1,4}(?=[\s.,;:)\]）]|$)"
    r")(?![A-Za-z\u00c0-\u024f\u1e00-\u1eff])"
)


def _count_stray_latin_in_nonlatin(text: str) -> int:
    return len(LATIN_RE.findall(_BENIGN_LATIN_IN_NONLATIN_RE.sub("", text or "")))


TRAD_MONGOLIAN_RE = re.compile(r"[\u1800-\u18af]")
UK_SPECIFIC_RE = re.compile(r"[іїєґІЇЄҐ]")
DEVANAGARI_RE = re.compile(r"[\u0900-\u097f]")
# Devanagari word-constituent class excluding danda `।` (U+0964), double danda `॥` (U+0965), and abbreviation `॰` (U+0970)
_DEV_W = r"[\u0900-\u0963\u0966-\u096f\u0971-\u097f]"
# Strictly Devanagari-word-bounded language-distinct Nepali/Hindi stopwords (danda-safe `_DEV_W`; omits shared `द्वारा`/`के`/`का`/`की`/`को`/`पर`/`यदि`/`तथा`)
NE_STOPWORDS_RE = re.compile(
    rf"(?<!{_DEV_W})(?:छ|छन्|छैन|छैनन्|पनि|गर्ने|हुने|र|मा|लाई|बाट|भने|भनी|गरेमा|हुन्छ|हुन्छन्|गर्दछ|गर्दछन्|थियो|गरिन्छ|सबै|जसले)(?!{_DEV_W})"
)
HI_STOPWORDS_RE = re.compile(
    rf"(?<!{_DEV_W})(?:है|हैं|में|और|से|ने|यह|वह|तो|होता|होती|होते|करता|करती|करते|किया|गया|गई|गए|था|थे|थी)(?!{_DEV_W})"
)
HI_ONLY_RE = re.compile(rf"(?<!{_DEV_W})(?:है|हैं|में|और|होता|होती|होते|किया|गया|था|थे|थी)(?!{_DEV_W})")
NE_ONLY_RE = re.compile(rf"(?<!{_DEV_W})(?:छ|छन्|छैन|छैनन्|पनि|गर्दछ|गर्दछन्|हुन्छ|हुन्छन्|गरेमा|गरिन्छ|थियो|भनी|सबै|जसले)(?!{_DEV_W})")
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
MAJOR_INDIC_TERM_SRC_RE = re.compile(
    r"(?:釋迦牟尼|觀世音|觀自在|陀羅尼|如來|三摩地|阿耨多羅|窣堵波|曼荼羅|波羅蜜|菩薩摩訶薩)"
)
IAST_DIACRITIC_RE = re.compile(r"[āīūṛṝḷṃṁḥṅñṭḍṇśṣĀĪŪṚṂḤŚṢ]")
SUBSTANTIAL_INLINE_NOTE_RE = re.compile(r"[(（]([^()（）]{12,})[)）]")
_OUT_INLINE_NOTE_RE = re.compile(r"(?:\([^()\n]{4,}\)|（[^（）\n]{4,}）|\[[^\[\]\n]{4,}\]|【[^【】\n]{4,}】)")

# 1,318 verified strictly Traditional-only characters (0 valid Simplified chars — omits `麽`;
# includes all 35 `languageCatalog.ts` CBETA Buddhist overrides, 1:1 T2S mapping table)
_TRAD_ONLY_SRC: str = (
    "丟亂亞佈來侶係俠倉個們倖倫偉側偵偽傑傘備傭傳債傷傾僅僉僑僕僥價儀億儉儔儘償優儲儷儼"
    "兌兒內兩冊凜凱別刪刼則剋剎剛剝剮創剷劇劉劊劍劑動務勝勞勢勵勸匯匱區協卹卻卽厭厲叅叢"
    "呪問啟喪喬單嘆嚴國圓執堅堦報場塗塵墖墮壇壓壞壽夢學寚實寫寶將專對導岡師帶幾廁廂廈廚廝"
    "廟廠廢廣廳廻彌彎彙彥後徑從徠復徹恆恠恥悅惡惱愛愾態慘慙慣慫慮慶慾憂憊憐憑憚憤憫憲憶懇"
    "應懍懣懲懶懷懸懺懼懾戀戰戲戶拋挾捨捲掃掙掛採揀揚換揮損搖搗搶摯撈撐撓撥撫撲撻撿擁擄擇"
    "擊擋擔據擠擬擯擰擱擲擴擺擾攏攔攜攝攢攣攤攪攬敗敘敵數斂斃斬斷時晉暢暫曆曉曖曠書會東柵"
    "條棄棧棲楊楓業極構槍樂樓標樞樹樺橋機橫檔檜檢檣櫃櫻欄權欽歎歐歡歲歷歸歿殘殞殤殫殭殮殯"
    "殲殺殼毀毘氈氣氫決沒沖況洩淚淨淵淶淺渙渦測渾湊湧湯準溝溫溼滄滅滌滎滬滯滲滸滾滿漁漢漣"
    "漬漲漸漿潑潔潛潤潰澀澆澇澗澤澱濁濃濕濘濟濤濫濱濺濾瀉瀋瀏瀕瀘瀝瀟瀰瀲瀾灑灘灣災為烏無"
    "煉煥煩煬熱熾燈燉燒燙燜營燦燬燭燴燻燼燾爍爐爛爭爲爺爾牆牘牽犢犧狀狹猶獄獅獎獨獪獲獵獷"
    "獸獺獻現瑣瑤瑩瑪環璽瓊瓔甕甞產畝畢畫異當疇疊瘂瘋瘍瘡療癒癡癢癬癮癰癱癲發皚皺盜盞盡監"
    "盤盧盪眞眾睜睞瞞瞼矇矯硨硯碩碭確碼磚磯礎礙礦礪礫礬祕祿禍禪禮禰禱禿稅種稱穀積穎穢穩穫"
    "窩窪窮窯窺竄竅競筆筍箏節範築篋篤篩簍簑簡簫簽籃籌籠籤籬糞糧糾紀紂約紅納紐純紗紙級紛紡"
    "紮細紳紹紺終組絆結絕絞絡給絨統絲絳絹綁綏經綜綠維綱網綴綵綸綺綻綽綾綿緊緋緒線緝緞締緣"
    "編緩緫緬緯練緻縈縛縣縫縮縱總績繃繅繆織繕繞繪繫繭繳繹繼續纏缽罰罵罷羅羈羨義習翹聖聞聯"
    "聰聲聳聶職聼聽聾肅脅脈脛脫脹腎腦腫腳腸膚膠膩膽膿臉臍臘臟臥臨臺與興舉舊艙艦艱艷芻茲荊"
    "莊莖莢華萊萬葉葦葷蒞蒼蓋蓮蓯蔥蔭蕩蕪蕭薈薊薑薔薦薩藍藝藥藪蘆蘇蘊蘋蘭蘿處虛虜號虧蛻蝕"
    "蝦蝨蝸螞螢蟈蟎蟲蟻蠅蠆蠍蠟蠣蠱蠶蠻衆術衛衝衞補裝裡製複褲襖襪襯襲見規覓視覩親覺覽觀觸"
    "訂訃計訊討訓訖記訛訝訟訣訥訪設許訴診詆詐詒詔評詘詛詞詢詣試詩詬詭詮詰話該詳詵詼誅誆誇"
    "誌認誑誕誘誚語誠誡誣誤誥誦誨說説誰課誶誹誼調諂諄談請諍諏諒論諗諛諜諡諢諤諦諧諫諭諮諱"
    "諳諶諷諸諺諾謀謁謂謄謅謊謎謐謗謙講謝謠謡謨謫謬謳謹謾證譎譏識譙譚譜譯議譴護譽讀變讎讒"
    "讓讖讚讜豈豎豐豬貓貝貞負財貢貧貨販貪貫責貯貰貳貴貶買貸費貼貽貿賀賁賂賃賄賅資賈賊賑賒"
    "賓賕賜賞賠賡賢賣賤賦賧質賬賭賴賺賻購賽贅贈贊贍贏贛趕趙趨跡踐踴蹟蹤躊躋躍躑躰軀車軋軌"
    "軍軒軟軸較載輊輒輔輕輛輜輝輟輩輪輯輸輻輾輿轄轅轉轍轎轟辦辭辯農迴這連進過達違遠適遲遷"
    "選遺遼邁還邇邊邏郵鄉鄧鄭鄰醜醞醫醬釀釁釋釐釘針釣釧釵鈍鈔鈕鈞鈣鈴鈷鈸鈺鈿鉀鉅鉑鉗鉛鉢"
    "鉤鉸銀銅銑銘銜銷鋁鋅鋒鋤鋪鋸鋼錄錐錘錠錢錦錨錫錯鍋鍍鍛鍬鍵鍾鎂鎊鎖鎮鏡鏢鐘鐵鑄鑑鑒鑽"
    "鑿長門閃閉開閏閑間閔閘閡閣閥閨閩閭閱閹閻閾闊闌闔闕闗關闡闢闥陣陰陳陸陽隊階隕際隨險隱"
    "隸隻雖雙雛雜雞離難雲電霧靂靈靜靨鞏韋韌韓韻響頁頂頃項順須頌預頑頒頓頗領頜頡頤頭頰頸頻"
    "顆題額顎顏願顛類顧顫顯風颯颱颶飄飛飢飯飲飼飽飾餃餅養餌餒餓餘餚餛餡館饋饑饒馬馭馮馱馳"
    "馴駁駐駒駕駛駝駟驕驗驚驛驟驢驥骯體髮鬆鬍鬚鬥鬧鬪鬱魎魘魚魯鮮鯉鯨鱷鳥鳳鳴鴉鴨鴻鵝鶴鷹"
    "鸚鹽麗麤麥麵麼黃點黨齊齋齒齡龍龜"
    "裏佔兇啓嚮豔喫註遶峯竪屍旣汙託箇菴闇圖尋層庫夾奧曇藹"
    "婬勅勑瑠菓竝挍陁懴襍癈粧燄敍尠嬾皷詶"
)
_TRAD_ONLY_DST: str = (
    "丢乱亚布来侣系侠仓个们幸伦伟侧侦伪杰伞备佣传债伤倾仅佥侨仆侥价仪亿俭俦尽偿优储俪俨"
    "兑儿内两册凛凯别删劫则克刹刚剥剐创铲剧刘刽剑剂动务胜劳势励劝汇匮区协恤却即厌厉参丛"
    "咒问启丧乔单叹严国圆执坚阶报场涂尘塔堕坛压坏寿梦学宝实写宝将专对导冈师带几厕厢厦厨厮"
    "庙厂废广厅回弥弯汇彦后径从徕复彻恒怪耻悦恶恼爱忾态惨惭惯怂虑庆欲忧惫怜凭惮愤悯宪忆恳"
    "应懔懑惩懒怀悬忏惧慑恋战戏户抛挟舍卷扫挣挂采拣扬换挥损摇捣抢挚捞撑挠拨抚扑挞捡拥掳择"
    "击挡担据挤拟摈拧搁掷扩摆扰拢拦携摄攒挛摊搅揽败叙敌数敛毙斩断时晋畅暂历晓暧旷书会东栅"
    "条弃栈栖杨枫业极构枪乐楼标枢树桦桥机横档桧检樯柜樱栏权钦叹欧欢岁历归殁残殒殇殚僵殓殡"
    "歼杀壳毁毗毡气氢决没冲况泄泪净渊涞浅涣涡测浑凑涌汤准沟温湿沧灭涤荥沪滞渗浒滚满渔汉涟"
    "渍涨渐浆泼洁潜润溃涩浇涝涧泽淀浊浓湿泞济涛滥滨溅滤泻沈浏濒泸沥潇弥潋澜洒滩湾灾为乌无"
    "炼焕烦炀热炽灯炖烧烫焖营灿毁烛烩熏烬焘烁炉烂争为爷尔墙牍牵犊牺状狭犹狱狮奖独狯获猎犷"
    "兽獭献现琐瑶莹玛环玺琼璎瓮尝产亩毕画异当畴叠痖疯疡疮疗愈痴痒癣瘾痈瘫癫发皑皱盗盏尽监"
    "盘卢荡真众睁睐瞒睑蒙矫砗砚硕砀确码砖矶础碍矿砺砾矾秘禄祸禅礼祢祷秃税种称谷积颖秽稳获"
    "窝洼穷窑窥窜窍竞笔笋筝节范筑箧笃筛篓蓑简箫签篮筹笼签篱粪粮纠纪纣约红纳纽纯纱纸级纷纺"
    "扎细绅绍绀终组绊结绝绞络给绒统丝绛绢绑绥经综绿维纲网缀彩纶绮绽绰绫绵紧绯绪线缉缎缔缘"
    "编缓总缅纬练致萦缚县缝缩纵总绩绷缫缪织缮绕绘系茧缴绎继续缠钵罚骂罢罗羁羡义习翘圣闻联"
    "聪声耸聂职听听聋肃胁脉胫脱胀肾脑肿脚肠肤胶腻胆脓脸脐腊脏卧临台与兴举旧舱舰艰艳刍兹荆"
    "庄茎荚华莱万叶苇荤莅苍盖莲苁葱荫荡芜萧荟蓟姜蔷荐萨蓝艺药薮芦苏蕴苹兰萝处虚虏号亏蜕蚀"
    "虾虱蜗蚂萤蝈螨虫蚁蝇虿蝎蜡蛎蛊蚕蛮众术卫冲卫补装里制复裤袄袜衬袭见规觅视睹亲觉览观触"
    "订讣计讯讨训讫记讹讶讼诀讷访设许诉诊诋诈诒诏评诎诅词询诣试诗诟诡诠诘话该详诜诙诛诓夸"
    "志认诳诞诱诮语诚诫诬误诰诵诲说说谁课谇诽谊调谄谆谈请诤诹谅论谂谀谍谥诨谔谛谐谏谕咨讳"
    "谙谌讽诸谚诺谋谒谓誊诌谎谜谧谤谦讲谢谣谣谟谪谬讴谨谩证谲讥识谯谭谱译议谴护誉读变雠谗"
    "让谶赞谠岂竖丰猪猫贝贞负财贡贫货贩贪贯责贮贳贰贵贬买贷费贴贻贸贺贲赂赁贿赅资贾贼赈赊"
    "宾赇赐赏赔赓贤卖贱赋赕质账赌赖赚赙购赛赘赠赞赡赢赣赶赵趋迹践踊迹踪踌跻跃踯体躯车轧轨"
    "军轩软轴较载轾辄辅轻辆辎辉辍辈轮辑输辐辗舆辖辕转辙轿轰办辞辩农回这连进过达违远适迟迁"
    "选遗辽迈还迩边逻邮乡邓郑邻丑酝医酱酿衅释厘钉针钓钏钗钝钞钮钧钙铃钴钹钰钿钾巨铂钳铅钵"
    "钩铰银铜铣铭衔销铝锌锋锄铺锯钢录锥锤锭钱锦锚锡错锅镀锻锹键钟镁镑锁镇镜镖钟铁铸鉴鉴钻"
    "凿长门闪闭开闰闲间闵闸阂阁阀闺闽闾阅阉阎阈阔阑阖阙关关阐辟闼阵阴陈陆阳队阶陨际随险隐"
    "隶只虽双雏杂鸡离难云电雾雳灵静靥巩韦韧韩韵响页顶顷项顺须颂预顽颁顿颇领颌颉颐头颊颈频"
    "颗题额颚颜愿颠类顾颤显风飒台飓飘飞饥饭饮饲饱饰饺饼养饵馁饿余肴馄馅馆馈饥饶马驭冯驮驰"
    "驯驳驻驹驾驶驼驷骄验惊驿骤驴骥肮体发松胡须斗闹斗郁魉魇鱼鲁鲜鲤鲸鳄鸟凤鸣鸦鸭鸿鹅鹤鹰"
    "鹦盐丽粗麦面么黄点党齐斋齿龄龙龟"
    "里占凶启向艳吃注绕峰竖尸既污托个庵暗图寻层库夹奥昙蔼"
    "淫敕敕琉果并校陀忏杂废妆焰叙鲜懒鼓酬"
)
TRADITIONAL_ONLY_CHARS: frozenset[str] = frozenset(_TRAD_ONLY_SRC)
_T2S_ECHO_FOLD_TABLE = str.maketrans(_TRAD_ONLY_SRC + "於乾覆著藉", _TRAD_ONLY_DST + "于干复着借")

SCRIPT_REGEX_BY_LANG: dict[str, re.Pattern[str]] = {
    "th": re.compile(r"[\u0e00-\u0e7f]"),
    "bo": re.compile(r"[\u0f00-\u0fff]"),
    "my": re.compile(r"[\u1000-\u109f]"),
    "si": re.compile(r"[\u0d80-\u0dff]"),
    "km": re.compile(r"[\u1780-\u17ff\u19e0-\u19ff]"),
    "lo": re.compile(r"[\u0e80-\u0eff]"),
    "hi": re.compile(r"[\u0900-\u097f]"),
    "ne": re.compile(r"[\u0900-\u097f]"),
    "ta": re.compile(r"[\u0b80-\u0bff]"),
}

# Unrelated Indic/SE-Asian/Tibetan/Vertical-Mongolian/Global script contamination guard (Contract 2B parity)
# Extended blocks (`myanmar_ext`, `hangul_compat_jamo`, `cyrillic_ext`, `arabic_ext`) are forbidden for ALL langs!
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
    "myanmar_ext": r"\uaa60-\uaa7f",
    "khmer": r"\u1780-\u17ff",
    "mongolian_trad": r"\u1800-\u18af",
    "greek": r"\u0370-\u03ff",
    "hebrew": r"\u0590-\u05ff",
    "armenian": r"\u0530-\u058f",
    "georgian": r"\u10a0-\u10ff",
    "ethiopic": r"\u1200-\u137f",
    "bopomofo": r"\u3100-\u312f",
    "halfwidth_kana": r"\uff65-\uff9f",
    "kana": r"\u3040-\u30ff",
    "hangul": r"\uac00-\ud7af",
    "hangul_compat_jamo": r"\u3130-\u318f",
    "cyrillic": r"\u0400-\u04ff",
    "cyrillic_ext": r"\u0500-\u052f",
    "arabic": r"\u0600-\u06ff",
    "arabic_ext": r"\u0750-\u077f\u08a0-\u08ff",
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
FOREIGN_SCRIPT_CONTAM_BY_LANG: dict[str, re.Pattern[str]] = {}
for _lg in STATIC_DB_LANG_CODES:
    _own = _OWN_INDIC_BLOCK.get(_lg)
    _bad_ranges = "".join(rng for blk, rng in _UNRELATED_INDIC_BLOCKS.items() if blk != _own)
    FOREIGN_SCRIPT_CONTAM_BY_LANG[_lg] = re.compile(f"[{_bad_ranges}]")

# Strict philologically vetted 28-language Abrahamic distortion guard (Contract 2B parity)
# Zero false positives on legitimate Buddhist terms (भगवान्, Бурхан, พระเจ้าจักรพรรดิ, དཀོན་མཆོག, tội chướng, dosa, deva-gods)
ABRAHAMIC_PATTERNS: dict[str, list[re.Pattern[str]]] = {
    "zh-modern": [re.compile(r"(?:上帝|天主教|真主|耶和华|原罪|灵魂|耶稣|基督教?|圣经|教堂|受洗|天使长?|撒旦)")],
    "en": [
        re.compile(r"\b(?:sins?|sinners?|sinful|souls?)\b", re.I),
        re.compile(r"(?<!\w)God(?!\w)"),
        re.compile(r"\b(?:heavenly\s+father|almighty\s+god|hellfire|jesus|christ|jehovah|allah|satan|baptis[em]|anointing)\b", re.I),
    ],
    "ja": [re.compile(r"(?:キリスト|イエス|エホバ|アッラー|原罪|教会|洗礼|サタン|神様)")],
    "ko": [
        re.compile(r"(?:하나님|하느님|여호와|예수|그리스도|기독교|원죄|교회|세례|사탄)"),
        re.compile(r"(?<![가-힣])알라(?:(?:신|님)(?:께서|께서는|께|이|을|의|은|도|만|에게|에게서|으로부터|와|과|여)?|(?:께서|께서는|께|의|를|에게서|에게|로부터|여|와|과|는|가|도|만)(?![가-힣]))"),
    ],
    "vi": [re.compile(r"\b(?:Chúa\s+Trời|Thượng\s+Đế|Đức\s+Chúa|linh\s+hồn\s+bất\s+tử|tội\s+tổ\s+tông|Giê-su|Ki-tô|Thiên\s+Chúa|Sa-tan)\b", re.I)],
    "th": [re.compile(r"(?:พระเจ้าผู้สร้าง|พระผู้เป็นเจ้า|พระยะโฮวา|พระเยซู|อัลลอฮ์|คริสต์|บาปกำเนิด|ซาตาน)")],
    "bo": [re.compile(r"(?:ཡེ་ཤུ་མ་ཤི་ཀ|ཡེ་ཤུ|ཡ་ཧོ་ཝ|ཨ་ལཱ)")],
    "my": [re.compile(r"(?:ထာဝရဘုရား|ယေဟောဝါ|အလ္လာဟ်|ယေရှု|ခရစ်တော်|စာတန်)")],
    "si": [re.compile(r"(?:සර්වබලධාරී\s+දෙවියන්|යෙහෝවා|අල්ලාහ්|යේසුස්|ක්‍රිස්තුස්|සාතන්)")],
    "km": [re.compile(r"(?:ព្រះជាម្ចាស់|ព្រះយេហូវ៉ា|អល់ឡោះ|ព្រះយេស៊ូ|គ្រិស្ត|សាតាំង)")],
    "lo": [re.compile(r"(?:ພະເຈົ້າຜູ້ສ້າງ|ພະເຢໂຮວາ|ພະເຢຊູ|ອັນລໍ|ຄຣິດ|ຊາຕານ)")],
    "hi": [re.compile(rf"(?<!{_DEV_W})(?:परमेश्वर|यहोवा|अल्लाह|ईसा\s+मसीह|ईसाई|शैतान|बाइबिल|गिरजाघर)(?!{_DEV_W})")],
    "ne": [
        re.compile(
            rf"(?<!{_DEV_W})(?:परमेश्वर|यहोवा|अल्लाह|ईसा\s+मसीह|ईसाई|शैतान|बाइबिल|गिरजाघर)"
            rf"(?:ले|को|का|की|लाई|मा|बाट|सँग|द्वारा|हरू|हरूले|हरूको|हरूलाई)?(?!{_DEV_W})"
        )
    ],
    "ta": [re.compile(r"(?:கடவுள்|யெகோவா|அல்லாஹ்|இயேசு|கிறிஸ்து|சாத்தான்)")],
    "mn": [re.compile(r"\b(?:Аллах|Ехова|Есүс|Христ|Сатан|загалмайтан)\b", re.I)],
    "fr": [re.compile(r"\b(?:péchés?|pécheurs?|âmes?|jésus|christ|satan|baptême)\b", re.I), re.compile(r"(?<!\w)Dieu(?!\w)")],
    "de": [re.compile(r"\b(?:Sünden?|Sünder|Seelen?|Jesus|Christus|Satan|Taufe)\b"), re.compile(r"(?<!\w)Gott(?!\w)")],
    "es": [re.compile(r"\b(?:pecados?|pecador(?:es|as?)?|almas?|jesús|cristo|satanás|bautismo)\b", re.I), re.compile(r"(?<!\w)Dios(?!\w)")],
    "pt": [re.compile(r"\b(?:pecados?|pecador(?:es|as?)?|almas?|jesus|cristo|satanás|batismo)\b", re.I), re.compile(r"(?<!\w)Deus(?!\w)")],
    "it": [re.compile(r"\b(?:peccat[oi]|peccator[ei]|anim[ae]|gesù|cristo|satana|battesimo)\b", re.I), re.compile(r"(?<!\w)Dio(?!\w)")],
    "ru": [re.compile(r"\b(?:грех[а-я]*|душ(?:а|е|и|у|ой|ою)|помазани[еяюи]|иисус[а-я]*|христ[а-я]*|сатан[а-я]*|крещени[еяюи]|аллах[а-я]*)\b", re.I), re.compile(r"(?<!\w)Бог[аеуом]?(?!\w)")],
    "uk": [re.compile(r"\b(?:гріх[а-яіїєґ]*|душ(?:а|е|і|у|ею|ою)|помазанн[яюі]|ангел[а-яіїєґ]*|сатан[а-яіїєґ]*|церкв[а-яіїєґ]*|хрещенн[яюі]|ісус[а-яіїєґ]*|христ[а-яіїєґ]*|аллах[а-яіїєґ]*)\b", re.I), re.compile(r"(?<!\w)Бог[аеуом]?(?!\w)")],
    "ar": [re.compile(r"(?:الله|خطيئة|الخطايا|روح\s+خالدة|التكريس|تكريس|الملائكة|جهنم|الشيطان|المسيح|يسوع|المعمودية)")],
    "id": [re.compile(r"\b(?:Tuhan|dosa\s+asal|Allah|Yesus|Kristus|Iblis|Setan|baptis)\b")],
    "ms": [re.compile(r"\b(?:Tuhan|dosa\s+asal|Allah|Yesus|Kristus|Iblis|Syaitan|baptis)\b")],
    "nl": [re.compile(r"\b(?:zonden?|zondaars?|ziel(?:en)?|engel(?:en)?|kerk(?:en)?|jezus|christus|satan|doopsel)\b", re.I), re.compile(r"(?<!\w)God(?!\w)")],
    "pl": [re.compile(r"\b(?:grzech[a-złąćęńóśźż]*|dusz[aeyąę]|jezus[a-z]*|chrystus[a-z]*|szatan[a-z]*|chrzest)\b", re.I), re.compile(r"(?<!\w)Bóg(?!\w)")],
    "tr": [re.compile(r"\b(?:günah[a-zçğıöşü]*|şeytan|vaftiz|isa\s+mesih)\b", re.I), re.compile(r"(?<!\w)Allah(?!\w)")],
}

PURE_NON_LATIN_LANGS: frozenset[str] = frozenset(
    {"bo", "th", "lo", "my", "km", "si", "hi", "ne", "ta", "ar", "ru", "uk", "mn"}
)


def _normalize_zh_modern_quotes(text: str) -> str:
    """Normalize CJK corner quotes and ASCII/top-level single quotes wrapping CJK into standard Simplified “...”."""
    if not text:
        return text
    # 1. Convert CJK corner quotes to mainland Simplified typographic quotes
    text = text.replace("「", "“").replace("」", "”").replace("『", "‘").replace("』", "’")
    # 2. Convert paired ASCII double quotes containing CJK -> “...”
    text = re.sub(
        r'"([^"\n]+)"',
        lambda m: f"“{m.group(1)}”" if CJK_RE.search(m.group(1)) else m.group(0),
        text,
    )
    # 3. Convert paired ASCII single quotes containing CJK (outside ASCII words) -> “...” if top-level, ‘...’ if nested
    def _replace_ascii_sq(m: re.Match[str]) -> str:
        inner = m.group(1)
        if not CJK_RE.search(inner):
            return m.group(0)
        prefix = text[: m.start()]
        in_double = prefix.count("“") > prefix.count("”")
        return f"‘{inner}’" if in_double else f"“{inner}”"

    text = re.sub(r"(?<![A-Za-z0-9])'([^'\n]+)'(?![A-Za-z0-9])", _replace_ascii_sq, text)
    # 4. Promote top-level curly single quotes ‘...’ wrapping CJK -> “...” when NOT nested inside “...”
    def _replace_top_curly_sq(m: re.Match[str]) -> str:
        inner = m.group(1)
        if not CJK_RE.search(inner):
            return m.group(0)
        prefix = text[: m.start()]
        if prefix.count("“") > prefix.count("”"):
            return m.group(0)
        return f"“{inner}”"

    text = re.sub(r"‘([^‘’\n]+)’", _replace_top_curly_sq, text)
    return text


def sanitize_model_output(raw: str, *, lang: str) -> str:
    """Strip stray reasoning/channel tags, markdown emphasis/fences, preambles, bidi overrides, deprecated Tibetan NFC, and foreign quotes."""
    text = TURN_PREFIX_RE.sub("", raw or "")
    text = THINK_BLOCK_RE.sub("", text)
    text = SPECIAL_TOKEN_RE.sub("", text)
    text = BIDI_OVERRIDE_RE.sub("", text)
    text = text.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if len(lines) >= 2 and lines[-1].strip() == "```":
            text = "\n".join(lines[1:-1]).strip()
    text = PREAMBLE_STRIP_RE.sub("", text).strip()
    # Strip unbounded (including nested) Markdown bold/italic wrappers (`**text**`, `*text*`, `__text__`, `_text_`) preserving ASCII snake_case
    text = _strip_markdown_emphasis(text)
    # Decompose deprecated Tibetan NFC characters (གྷ/བྷ/དྷ/ཌྷ/ཛྷ -> subjoined NFD)
    if lang == "bo":
        text = text.translate(_TIBETAN_NFC_DECOMP)
    # Normalize stray Chinese brackets in non-CJK target scripts (e.g. Mongolian `(《...»)`!)
    if lang not in ("zh-modern", "ja", "ko"):
        text = text.replace("【", "[").replace("】", "]")
        if lang in ("ru", "uk", "mn", "fr", "ar"):
            text = text.replace("《", "«").replace("》", "»").replace("「", "«").replace("」", "»").replace("『", "«").replace("』", "»")
        else:
            text = text.replace("《", '"').replace("》", '"').replace("「", '"').replace("」", '"').replace("『", '"').replace("』", '"')
    # Strip occasional leading/trailing quotes emitted around single-paragraph translations
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ('"', "'"):
        if text.count(text[0]) == 2:
            text = text[1:-1].strip()
    # Normalize Simplified Chinese typographic double quotes (“...”)
    if lang == "zh-modern":
        text = _normalize_zh_modern_quotes(text)
    return text


ZH_SEMICLASSICAL_MARKER_RE = re.compile(
    r"(?:若有|悉皆|爾時|尔时|復次|复次|身壞命終|身坏命终|具造|斯世界|彼所|即得|"
    r"此真言|此陀羅尼|此陀罗尼|即入|告[^，。]{1,12}言|"
    r"云何|是故|如是|若复|若復|当知|當知|白佛言|何以故|咸皆|寻即|尋即|便得)"
)
_ECHO_PUNCT_STRIP_RE = re.compile(r"[\s，。、；：！？「」『』“”‘’\"'（）()\[\]【】《》—…·,.;:!?]+")
_HOMAGE_LITANY_HEAD_RE = re.compile(r"(?:南無|南无|敬禮|敬礼|歸命|归命)")
_HOMAGE_LITANY_TITLE_RE = re.compile(r"(?:如來|如来|菩薩|菩萨|佛|尊者|天王)")


def _fold_cjk_t2s_for_echo(text: str) -> str:
    return _ECHO_PUNCT_STRIP_RE.sub("", (text or "").translate(_T2S_ECHO_FOLD_TABLE))


def _is_zh_verbatim_classical_echo(src_text: str, trans_text: str) -> bool:
    """Detect trivial Traditional-to-Simplified classical echo while exempting pure Buddha homage litanies."""
    s_strip = (src_text or "").strip()
    t_strip = (trans_text or "").strip()
    if len(s_strip) < 40:
        return False
    if t_strip == s_strip:
        return True
    s_fold = _fold_cjk_t2s_for_echo(s_strip)
    t_fold = _fold_cjk_t2s_for_echo(t_strip)
    if len(s_fold) < 25:
        return False
    # Exempt pure Buddha/Bodhisattva homage litanies ("南无宝胜如来、南无妙色身如来...")
    if (
        len(_HOMAGE_LITANY_HEAD_RE.findall(s_strip)) >= 3
        and len(_HOMAGE_LITANY_TITLE_RE.findall(s_strip)) >= 3
        and not ZH_SEMICLASSICAL_MARKER_RE.search(t_strip)
    ):
        return False
    if t_fold == s_fold:
        return True
    if len(s_fold) >= 35 and len(t_fold) >= 35:
        s_bg = {s_fold[i : i + 2] for i in range(len(s_fold) - 1)}
        t_bg = {t_fold[i : i + 2] for i in range(len(t_fold) - 1)}
        if len(s_bg) >= 20:
            jaccard = len(s_bg & t_bg) / max(1, len(s_bg | t_bg))
            len_diff = abs(len(t_fold) - len(s_fold)) / max(1, len(s_fold))
            if jaccard >= 0.88 and len_diff <= 0.12:
                return True
    return False


_LOOP_CONTENT_RE = re.compile(
    r"[A-Za-z0-9\u00c0-\u02af\u1e00-\u1eff\u0400-\u052f\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff"
    r"\u0900-\u109f\u1780-\u17ff\u2f00-\u2fdf\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af"
    r"\U00020000-\U0002ebef\U00030000-\U000323af]"
)


def detect_repetition_loop(text: str) -> str | None:
    """
    O(N) detector for degenerate LLM token repetition loops across periods 1..200:
      - Period 1:     >=20 consecutive identical non-space content chars
      - Period 2..5:  >=6 consecutive repeats covering >=24 chars (with real content)
      - Period 6..48: >=5 consecutive repeats covering >=40 chars
      - Period 49..200: >=4 consecutive repeats covering >=160 chars
    NEVER overwrites `seen_pos[key]` when `period < 6`, skips pure punctuation/ellipsis runs,
    and only credits stripped trailing whitespace at EOF or short terminal punctuation.
    """
    s = (text or "").strip()
    n = len(s)
    if n < 20:
        return None

    # Phase 1: Ultra-short periods 1..5 in strictly O(5*N) time
    for p in (1, 2, 3, 4, 5):
        if n < max(20 if p == 1 else 24, p * (20 if p == 1 else 6)):
            continue
        run = 0
        for i in range(p, n):
            if s[i] == s[i - p]:
                run += 1
                total = run + p
                reps = total // p
                if (p == 1 and reps >= 20) or (p >= 2 and reps >= 6 and total >= 24):
                    unit = s[i - p + 1 : i + 1]
                    if _LOOP_CONTENT_RE.search(unit):
                        j = i + 1
                        while j < n and s[j] == s[j - p]:
                            j += 1
                        full_reps = (j - (i - run - p + 1)) // p
                        return f"{full_reps}x({unit[:18]})"
            else:
                run = 0

    # Phase 2: Medium & long periods 6..200 via bounded 6-gram anchor hash table (O(N), up to 4 recent positions)
    if n < 40:
        return None
    seen_pos: dict[str, list[int]] = {}
    checked_run_end: dict[int, int] = {}
    for i in range(0, n - 6):
        key = s[i : i + 6]
        if not _LOOP_CONTENT_RE.search(key):
            continue
        prevs = seen_pos.get(key)
        if prevs:
            for prev in reversed(prevs):
                period = i - prev
                if period < 6:
                    continue
                if period > 200:
                    break
                if i < checked_run_end.get(period, 0):
                    continue
                min_reps = 5 if period <= 48 else 4
                min_span = 40 if period <= 48 else 160
                # Extend backward from `prev` so ANY unique 6-gram inside a repeating period finds the true run start
                start = prev
                while start > 0 and s[start - 1] == s[start - 1 + period]:
                    start -= 1
                unit = s[start : start + period]
                unit_r = unit.rstrip()
                if not unit_r or not _LOOP_CONTENT_RE.search(unit_r):
                    continue
                reps = 1
                pos = start + period
                while pos + period <= n and s[pos : pos + period] == unit:
                    reps += 1
                    pos += period
                # Credit stripped trailing-whitespace tail ONLY at EOF or short punctuation-only EOF tail
                # (catches `(u * 4).strip()` and `(u * 4).strip() + "."` without false-positiving 3x homage + distinct 4th line)
                if pos < n and unit_r != unit and pos + len(unit_r) <= n and s[pos : pos + len(unit_r)] == unit_r:
                    tail_after = s[pos + len(unit_r) :]
                    if not tail_after or (len(tail_after) <= 3 and not _LOOP_CONTENT_RE.search(tail_after)):
                        reps += 1
                        pos += len(unit_r)
                trail_ws = period - len(unit_r)
                if reps >= min_reps and (pos - start) >= (min_span - trail_ws):
                    return f"{reps}x({unit[:18]})"
                run_end = pos
                while run_end < n and s[run_end] == s[run_end - period]:
                    run_end += 1
                if run_end > checked_run_end.get(period, 0):
                    checked_run_end[period] = run_end
            if (i - prevs[-1]) >= 6:
                recent = [p for p in prevs if i - p <= 200]
                if len(recent) >= 4:
                    recent = recent[-3:]
                recent.append(i)
                seen_pos[key] = recent
        else:
            seen_pos[key] = [i]
    return None


def fast_inline_qa_check(
    src_text: str,
    trans_text: str,
    *,
    lang: str,
    kind: str,
    is_meta: bool = False,
    is_gatha: bool = False,
    strict_soft: bool = False,
) -> tuple[bool, str]:
    """
    Publication-grade per-paragraph quality gate (Contract 2B parity) run immediately after
    inference so bad outputs trigger single-paragraph corrective retries before writing `.json.gz`.

    When `strict_soft=False`, checks ONLY hard fail-closed invariants.
    When `strict_soft=True`, also enforces publication-grade excellence gates (zero flattened
    gāthās, zero Abrahamic distortions, zero dropped inline notes, low Traditional residue in
    `zh-modern`, authentic `uk`/`ne`/`hi` markers, stray Latin in pure non-Latin, and IAST in `en`).
    """
    cleaned = (trans_text or "").strip()
    if not cleaned:
        return False, "empty_output"
    if SPECIAL_TOKEN_RE.search(cleaned) or THINK_BLOCK_RE.search(cleaned):
        return False, "special_token_leak"
    if BIDI_OVERRIDE_RE.search(cleaned):
        return False, "bidi_override_leak"
    if ENCODING_ARTIFACT_RE.search(cleaned):
        return False, "encoding_artifact"
    if CBETA_GAIJI_RE.search(cleaned):
        return False, "cbeta_gaiji_leak"
    if REFUSAL_STUB_RE.search(cleaned):
        return False, "refusal_or_stub"
    if PROMPT_META_LEAK_RE.search(cleaned):
        return False, "prompt_meta_leak"
    rep_hit = detect_repetition_loop(cleaned)
    if rep_hit:
        return False, f"repetition_loop({rep_hit})"
    if "```json" in cleaned.lower() or '"translations":' in cleaned:
        return False, "json_wrapper_leak"

    # Hard check: unsolicited editorial notes in titles/bylines/headings
    if (is_meta or kind == "h") and EDITORIAL_NOTE_IN_TITLE_RE.search(cleaned):
        if not SUBSTANTIAL_INLINE_NOTE_RE.search(src_text) and "注" not in src_text and "註" not in src_text:
            return False, "unsolicited_editorial_note_in_title"

    # Hard check: deprecated Tibetan NFC characters (all 19 Unicode §13.4 codepoints)
    if lang == "bo" and DEPRECATED_TIBETAN_NFC_RE.search(cleaned):
        return False, "deprecated_tibetan_nfc"
    # Hard check: Persian/Urdu-only codepoints in Arabic (all 14 codepoints, Contract 2B parity)
    if lang == "ar" and PERSIAN_IN_AR_RE.search(cleaned):
        return False, "persian_letter_in_arabic"
    # Hard check: invalid Brahmic/Tibetan combining sequences (dotted-circle tofu / visual-order bugs)
    bad_brahmic = find_invalid_brahmic_sequence(cleaned, lang)
    if bad_brahmic is not None:
        return False, f"invalid_brahmic_seq({bad_brahmic})"
    # Hard check: duplicated adjacent tokens in titles & bylines
    if is_meta:
        meta_dup = find_meta_duplicate_token(cleaned, lang)
        if meta_dup is not None:
            return False, f"meta_duplicate_token({meta_dup})"
    # Hard check: canonical Buddhist numeral parity (`四十二`, `一百八`, `一千八十`, `千二百五十`)
    num_err = check_canonical_numeral_parity(src_text, cleaned, lang)
    if num_err is not None:
        return False, f"numeral_parity_error({num_err})"

    src_cjk = len(CJK_RE.findall(src_text))
    out_cjk = len(CJK_RE.findall(cleaned))

    # Non-CJK target languages must not leak ANY source Chinese characters or CJK punctuation/brackets
    if lang not in ("zh-modern", "ja", "ko"):
        if out_cjk >= 1:
            return False, f"cjk_leak({out_cjk})"
        if CJK_PUNCT_NON_CJK_RE.search(cleaned):
            return False, "cjk_punct_in_non_cjk"

    # Hard check: stray Latin inside all 13 pure non-Latin scripts (>=1 char after benign CBETA/Roman exemptions, incl. title/byline)
    if lang in PURE_NON_LATIN_LANGS:
        src_lat_stray = _count_stray_latin_in_nonlatin(src_text)
        out_lat_stray = _count_stray_latin_in_nonlatin(cleaned)
        if (src_lat_stray == 0 and out_lat_stray >= 1) or (
            src_lat_stray > 0 and out_lat_stray >= max(4, src_lat_stray * 2 + 2)
        ):
            return False, f"stray_latin_in_nonlatin({out_lat_stray})"

    # Check vertical Mongolian BEFORE FOREIGN_SCRIPT_CONTAM_BY_LANG so `mn` emits explicit reason!
    if lang == "mn" and TRAD_MONGOLIAN_RE.search(cleaned):
        return False, "traditional_vertical_mongolian_script"

    # Hard check: unrelated Indic/Tibetan/SE-Asian/Vertical-Mongolian/Global foreign-script contamination
    foreign_re = FOREIGN_SCRIPT_CONTAM_BY_LANG.get(lang)
    if foreign_re is not None and foreign_re.search(cleaned):
        bad_ch = foreign_re.search(cleaned)
        code_pt = f"U+{ord(bad_ch.group(0)):04X}" if bad_ch else "?"
        return False, f"foreign_script_contamination({code_pt})"

    # Language-family script verification on substantial prose & headings
    if src_cjk >= 4 and len(cleaned) >= 4:
        lat_cnt = len(LATIN_RE.findall(cleaned))
        if lang == "mn":
            cyr_cnt = len(CYRILLIC_RE.findall(cleaned))
            if cyr_cnt < 3 or (cyr_cnt + lat_cnt > 0 and cyr_cnt / (cyr_cnt + lat_cnt) < 0.55):
                return False, "missing_cyrillic_mn"
        elif lang in ("ru", "uk"):
            cyr_cnt = len(CYRILLIC_RE.findall(cleaned))
            if cyr_cnt < 3 or (cyr_cnt + lat_cnt > 0 and cyr_cnt / (cyr_cnt + lat_cnt) < 0.55):
                return False, f"missing_cyrillic_{lang}"
        elif lang == "ar":
            ar_cnt = len(ARABIC_RE.findall(cleaned))
            if ar_cnt < 3 or (ar_cnt + lat_cnt > 0 and ar_cnt / (ar_cnt + lat_cnt) < 0.60):
                return False, "missing_arabic_script"
        elif lang == "ko":
            ko_cnt = len(HANGUL_RE.findall(cleaned))
            if ko_cnt < 2 or (ko_cnt + lat_cnt > 0 and ko_cnt / (ko_cnt + lat_cnt) < 0.55):
                return False, "missing_hangul"
        elif lang == "ja":
            ja_cnt = len(KANA_RE.findall(cleaned)) + len(CJK_RE.findall(cleaned))
            if not is_meta and kind == "t" and len(src_text) >= 25:
                if len(KANA_RE.findall(cleaned)) < 2:
                    return False, "missing_japanese_kana"
            if ja_cnt < 2 or (ja_cnt + lat_cnt > 0 and ja_cnt / (ja_cnt + lat_cnt) < 0.60):
                return False, "missing_japanese_script"
        elif lang in SCRIPT_REGEX_BY_LANG:
            sc_cnt = len(SCRIPT_REGEX_BY_LANG[lang].findall(cleaned))
            if sc_cnt < 2 or (sc_cnt + lat_cnt > 0 and sc_cnt / (sc_cnt + lat_cnt) < 0.55):
                return False, f"missing_script_{lang}"
        elif lang != "zh-modern":
            if lat_cnt < 3:
                return False, f"missing_latin_{lang}"

    # Hard check: Sanskrit-grammar drift in Devanāgarī Hindi/Nepali (`hi`/`ne`, Contract 2B parity)
    if lang in ("hi", "ne") and not is_meta and kind == "t":
        dev_cnt_h = len(DEVANAGARI_RE.findall(cleaned))
        if dev_cnt_h >= 60:
            skt_h = len(SKT_IN_DEV_RE.findall(cleaned))
            own_h = len(HI_ONLY_RE.findall(cleaned)) if lang == "hi" else len(NE_STOPWORDS_RE.findall(cleaned))
            if skt_h >= 3 and (own_h == 0 or skt_h >= own_h):
                return False, f"{lang}_sanskrit_drift(skt={skt_h},{lang}={own_h})"

    # Hard length-ratio guard on medium/long prose paragraphs
    s_strip = src_text.strip()
    if not is_meta and kind == "t" and len(s_strip) >= 60:
        ratio = len(cleaned) / max(1, len(s_strip))
        if lang == "zh-modern":
            if ratio < 0.55 or ratio > 6.5:
                return False, f"ratio_out_of_bounds({ratio:.2f})"
        elif lang in ("ja", "ko"):
            if ratio < 0.45 or ratio > 7.0:
                return False, f"ratio_out_of_bounds({ratio:.2f})"
        else:
            if ratio < 0.70 or ratio > 18.0:
                return False, f"ratio_out_of_bounds({ratio:.2f})"

    # Hard check for `zh-modern`: reject verbatim/T2S-folded Classical echo & Traditional residue across ALL headings/prose
    if lang == "zh-modern" and out_cjk >= 1:
        if not is_meta and kind == "t" and len(s_strip) >= 40:
            if _is_zh_verbatim_classical_echo(s_strip, cleaned):
                return False, "verbatim_classical_echo"
        trad_cnt_h = sum(1 for ch in cleaned if ch in TRADITIONAL_ONLY_CHARS)
        if trad_cnt_h >= 1:
            if not is_meta and kind == "t" and out_cjk >= 25:
                if trad_cnt_h / out_cjk > 0.12:
                    return False, f"excessive_traditional_residue({trad_cnt_h}/{out_cjk})"
            else:
                if trad_cnt_h >= 2 or (trad_cnt_h / out_cjk) > 0.05:
                    return False, f"excessive_traditional_residue({trad_cnt_h}/{out_cjk})"

    if not strict_soft:
        return True, ""

    # ── Publication-Grade Soft Excellence Gates (drive automatic corrective retries!) ──
    # 1. Flattened gāthā check (threshold lowered to >= 20 chars + verse line-count ratio)
    if is_gatha and not is_meta and kind == "t" and len(s_strip) >= 20:
        if "\n" not in cleaned:
            return False, "soft:flattened_gatha"
        src_segs = len([seg for seg in re.split(r"[，。；！？、\s\n]+", s_strip) if len(CJK_RE.findall(seg)) >= 3])
        t_lines = len([ln for ln in cleaned.splitlines() if ln.strip()])
        if src_segs >= 6 and t_lines < max(2, src_segs // 3):
            return False, "soft:flattened_gatha"

    # 2. Abrahamic distortion check across ALL 28 languages + severe doctrinal checks
    if lang in ABRAHAMIC_PATTERNS:
        for pat in ABRAHAMIC_PATTERNS[lang]:
            m = pat.search(cleaned)
            if m:
                return False, f"soft:abrahamic_term({m.group(0)})"
    if "三昧耶" in s_strip:
        low_clean = cleaned.lower()
        if any(tok in low_clean for tok in ("samādhi", "samadhi", "самадхи", "самадгі")) and not any(
            ok_tok in low_clean for ok_tok in ("samaya", "самая")
        ):
            return False, "soft:doctrinal_samaya_confusion"
    if "母陀羅尼" in s_strip:
        if lang == "zh-modern" and "母亲陀罗尼" in cleaned:
            return False, "soft:doctrinal_matrika_mistranslation"
        if lang == "en" and re.search(r"mother['’]?s?\s+dh[āa]ra[ṇn][īi]", cleaned, re.I):
            return False, "soft:doctrinal_matrika_mistranslation"

    # 3. Dropped substantial inline parenthetical note check (count parity)
    src_notes = len(SUBSTANTIAL_INLINE_NOTE_RE.findall(s_strip)) if (not is_meta and kind == "t") else 0
    if src_notes >= 1:
        out_notes = len(_OUT_INLINE_NOTE_RE.findall(cleaned))
        if out_notes < src_notes:
            return False, f"soft:dropped_inline_note({out_notes}/{src_notes})"

    # 4. `zh-modern` strict simplified, vernacular expansion & anti-semi-classical check
    if lang == "zh-modern":
        if (is_meta or kind == "h") and out_cjk >= 1:
            trad_cnt = sum(1 for ch in cleaned if ch in TRADITIONAL_ONLY_CHARS)
            if trad_cnt >= 1:
                return False, f"soft:zh_trad_residue({trad_cnt}/{out_cjk})"
        elif not is_meta and kind == "t":
            if out_cjk >= 1:
                trad_cnt = sum(1 for ch in cleaned if ch in TRADITIONAL_ONLY_CHARS)
                if (out_cjk >= 25 and trad_cnt / max(1, out_cjk) > 0.03) or (out_cjk < 25 and trad_cnt >= 1):
                    return False, f"soft:zh_trad_residue({trad_cnt}/{out_cjk})"
            if len(s_strip) >= 60:
                ratio = len(cleaned) / max(1, len(s_strip))
                if ratio < 0.96:
                    return False, f"soft:zh_short_ratio({ratio:.2f})"
            if len(s_strip) >= 30:
                semi_hits = ZH_SEMICLASSICAL_MARKER_RE.findall(cleaned)
                if (len(s_strip) >= 45 and len(semi_hits) >= 2) or (len(s_strip) >= 30 and len(semi_hits) >= 3):
                    return False, f"soft:zh_semiclassical_residue({','.join(semi_hits[:3])})"

    # 5. Authentic Ukrainian / Nepali / Hindi / English IAST checks
    if lang == "uk" and not is_meta:
        cyr_cnt = len(CYRILLIC_RE.findall(cleaned))
        if cyr_cnt >= 60 and not UK_SPECIFIC_RE.search(cleaned):
            return False, "soft:uk_missing_native_letters"
    elif lang == "ne" and not is_meta:
        dev_cnt = len(DEVANAGARI_RE.findall(cleaned))
        if dev_cnt >= 80:
            hi_hits = HI_ONLY_RE.findall(cleaned)
            ne_stop_hits = NE_STOPWORDS_RE.findall(cleaned)
            if len(hi_hits) >= 2 and (not ne_stop_hits or len(hi_hits) > len(ne_stop_hits)):
                return False, "soft:ne_hindi_drift"
    elif lang == "hi" and not is_meta:
        dev_cnt = len(DEVANAGARI_RE.findall(cleaned))
        if dev_cnt >= 80:
            ne_hits = NE_ONLY_RE.findall(cleaned)
            hi_stop_hits = HI_STOPWORDS_RE.findall(cleaned)
            if len(ne_hits) >= 2 and (not hi_stop_hits or len(ne_hits) > len(hi_stop_hits)):
                return False, "soft:hi_nepali_drift"
    elif lang == "en" and not is_meta and len(s_strip) >= 60:
        if MAJOR_INDIC_TERM_SRC_RE.search(s_strip) and not IAST_DIACRITIC_RE.search(cleaned):
            return False, "soft:en_missing_iast"

    return True, ""


# ==============================================================================
# 4. Longest-Match Glossary, Step 0 Whole-Sutra Context Card & Prompt Builders
# ==============================================================================

LATIN_SCRIPT_WORLD_LANGS: frozenset[str] = frozenset(
    {"fr", "de", "es", "pt", "it", "nl", "pl", "tr", "id", "ms"}
)
NON_LATIN_SCRIPT_LANGS: frozenset[str] = frozenset(
    {"ja", "ko", "th", "bo", "my", "si", "km", "lo", "hi", "mn", "ne", "ta", "ru", "uk", "ar"}
)
HIGH_EXPANSION_OUTPUT_LANGS: frozenset[str] = frozenset(
    {"bo", "my", "si", "km", "lo", "th", "hi", "ne", "ta", "ar"}
)
CJK_SPHERE_WORLD_LANGS: frozenset[str] = frozenset({"ja", "ko", "vi"})

_PURE_IAST_SINGLE_TOKEN_RE = re.compile(
    r"^[A-Za-zĀĪŪṚṜḶḸṂṀḤṄÑṬḌṆŚṢāīūṛṝḷḹṃṁḥṅñṭḍṇśṣ-]+$"
)
_SANSKRIT_UNACCENTED_LOANWORDS: frozenset[str] = frozenset({
    "bodhisattva", "bodhisattwa", "karma", "mantra", "vajra", "asura", "arhat",
    "deva", "preta", "siddhi", "homa", "sutra", "stupa", "mandala", "mudra",
    "samaya", "samadhi", "nirvana", "bodhi", "bodhicitta", "prajna", "dharma",
    "sangha", "tathagata", "cakravartin", "gandharva", "mahoraga", "kalpa",
    "nayuta", "naraka", "dhyana", "upaya", "samsara", "buddha", "vairocana",
    "samantabhadra", "maitreya", "sumeru", "jetavana", "saha",
})


def _estimate_prompt_tokens(text: str) -> int:
    """Pure-stdlib conservative token estimator (CJK/Indic/Tibetan ~1.35 tok/char, ASCII ~0.30 tok/char)."""
    if not text:
        return 0
    non_ascii = sum(1 for ch in text if ord(ch) > 127)
    return int(non_ascii * 1.35 + (len(text) - non_ascii) * 0.30) + 1


def mask_curated_glossary_spans(source_text: str) -> str:
    """Mask every curated `BUDDHIST_GLOSSARY` span longest-first with NUL sentinels."""
    remaining = source_text or ""
    for lzh, _zh_mod, _en_term, _asian in _SORTED_GLOSSARY:
        if lzh in remaining:
            remaining = remaining.replace(lzh, "\x00" * len(lzh))
    return remaining


def _match_glossary_with_mask(
    source_text: str, lang: str, max_terms: int = 20
) -> tuple[list[tuple[str, str]], str]:
    """
    Match context-relevant curated Buddhist glossary pairs longest-first while ALWAYS masking
    every curated span (even past `max_terms`) so shorter sub-terms or Step 0 conflicts can
    NEVER hijack a longer curated compound (`三昧耶` vs `三昧`, `四重曼荼羅` vs `四重`, `阿難陀` vs `阿難`).
    """
    matched: list[tuple[str, str]] = []
    remaining = source_text or ""
    for lzh, zh_mod, en_term, asian in _SORTED_GLOSSARY:
        if lzh not in remaining:
            continue
        remaining = remaining.replace(lzh, "\x00" * len(lzh))
        if len(matched) >= max_terms:
            continue
        if lang == "zh-modern":
            target = zh_mod
        elif lang == "en":
            target = en_term
        elif lang in asian:
            target = asian[lang]
        elif lang in LATIN_SCRIPT_WORLD_LANGS:
            # Strict single-token pure IAST/Sanskrit fallback ONLY (blocks English phrases!)
            pure = re.sub(r"\s*\([^)]*\)", "", en_term).strip()
            if not pure or not _PURE_IAST_SINGLE_TOKEN_RE.match(pure):
                continue
            if not IAST_DIACRITIC_RE.search(pure) and pure.lower() not in _SANSKRIT_UNACCENTED_LOANWORDS:
                continue
            target = pure
        else:
            continue
        matched.append((lzh, target))
    return matched, remaining


def match_glossary_terms(source_text: str, lang: str, max_terms: int = 20) -> list[tuple[str, str]]:
    """
    Select context-relevant Buddhist glossary pairs appearing in `source_text` using
    longest-match-first span masking. NEVER injects English phrases into non-English languages
    and NEVER injects raw IAST into Vietnamese (`vi` uses canonical Hán-Việt exclusively).
    """
    matched, _ = _match_glossary_with_mask(source_text, lang, max_terms=max_terms)
    return matched


def _strip_card_noise(val: Any, max_len: int) -> str:
    txt = str(val or "")
    txt = TURN_PREFIX_RE.sub("", txt)
    txt = THINK_BLOCK_RE.sub("", txt)
    txt = SPECIAL_TOKEN_RE.sub("", txt)
    txt = BIDI_OVERRIDE_RE.sub("", txt)
    return re.sub(r"\s+", " ", txt).strip()[:max_len]


def sanitize_context_card(card: dict[str, Any]) -> dict[str, Any]:
    """
    Sanitize a Step 0 Whole-Sutra Context Card:
      - Curated `BUDDHIST_GLOSSARY` ALWAYS takes precedence (drop any Step 0 `lzh in _CURATED_GLOSSARY_KEYS`)
      - Drop empty / 1-char keys, Abrahamic leaks, and Traditional-only chars in `zh`
      - Strip parenthetical glosses from `zh` and strip special/thinking tokens from all fields
      - Deduplicate by `lzh` preserving order
    """
    if not isinstance(card, dict):
        return {}
    en_ab_pats = ABRAHAMIC_PATTERNS.get("en", [])
    zh_ab_pats = ABRAHAMIC_PATTERNS.get("zh-modern", [])

    def _has_abrahamic(txt: str, pats: list[re.Pattern[str]]) -> bool:
        return any(p.search(txt) for p in pats) if txt else False

    seen_lzh: set[str] = set()

    def _clean_entries(raw_list: Any, *, keep_role: bool, limit: int) -> list[dict[str, str]]:
        out: list[dict[str, str]] = []
        if not isinstance(raw_list, list):
            return out
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            lzh = _strip_card_noise(item.get("lzh"), 40)
            if len(lzh) < 2 or lzh in _CURATED_GLOSSARY_KEYS or lzh in seen_lzh:
                continue
            zh_raw = _strip_card_noise(item.get("zh"), 60)
            zh_val = re.sub(r"[（(][^）)]*[）)]", "", zh_raw).strip()
            if zh_val and (any(ch in TRADITIONAL_ONLY_CHARS for ch in zh_val) or _has_abrahamic(zh_val, zh_ab_pats)):
                zh_val = ""
            en_val = _strip_card_noise(item.get("en"), 120)
            if en_val and _has_abrahamic(en_val, en_ab_pats):
                en_val = ""
            if not zh_val and not en_val:
                continue
            entry: dict[str, str] = {"lzh": lzh}
            if zh_val:
                entry["zh"] = zh_val
            if en_val:
                entry["en"] = en_val
            if keep_role:
                role = _strip_card_noise(item.get("role"), 40)
                if role:
                    entry["role"] = role
            seen_lzh.add(lzh)
            out.append(entry)
            if len(out) >= limit:
                break
        return out

    sanitized: dict[str, Any] = {
        "id": str(card.get("id") or ""),
        "title": str(card.get("title") or ""),
        "summaryZh": _strip_card_noise(card.get("summaryZh"), 320),
        "summaryEn": _strip_card_noise(card.get("summaryEn"), 450),
        "tone": _strip_card_noise(card.get("tone"), 100),
        "speakers": _clean_entries(card.get("speakers"), keep_role=True, limit=10),
        "glossary": _clean_entries(card.get("glossary"), keep_role=False, limit=16),
    }
    if card.get("generatedBy"):
        sanitized["generatedBy"] = str(card["generatedBy"])
    return sanitized


def filter_context_card_entries_for_source(
    card: dict[str, Any] | None, source_text: str
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """
    Filter Step 0 `speakers` & `glossary` to ONLY entries actually appearing in `source_text`
    OUTSIDE all curated `BUDDHIST_GLOSSARY` spans (and mutually span-masked longest-first).
    """
    if not card or not source_text:
        return [], []
    clean = sanitize_context_card(card)
    remaining = mask_curated_glossary_spans(source_text)

    tagged: list[tuple[str, int, dict[str, Any]]] = []
    for idx, sp in enumerate(clean.get("speakers") or []):
        tagged.append(("speaker", idx, sp))
    for idx, gl in enumerate(clean.get("glossary") or []):
        tagged.append(("glossary", idx, gl))
    tagged.sort(key=lambda t: (-len(str(t[2].get("lzh") or "")), 0 if t[0] == "speaker" else 1, t[1]))

    kept_speakers: list[tuple[int, dict[str, Any]]] = []
    kept_glossary: list[tuple[int, dict[str, Any]]] = []
    for kind_tag, orig_idx, entry in tagged:
        lzh = str(entry.get("lzh") or "").strip()
        if len(lzh) < 2 or lzh in _CURATED_GLOSSARY_KEYS or lzh not in remaining:
            continue
        remaining = remaining.replace(lzh, "\x00" * len(lzh))
        if kind_tag == "speaker":
            kept_speakers.append((orig_idx, entry))
        else:
            kept_glossary.append((orig_idx, entry))

    kept_speakers.sort(key=lambda x: x[0])
    kept_glossary.sort(key=lambda x: x[0])
    return [e for _, e in kept_speakers], [e for _, e in kept_glossary]


def build_whole_sutra_digest(record: dict[str, Any], max_chars: int = 9000) -> str:
    """Short/medium sutras are read in full; long sutras extract 35% opening + 45% 6-slice body + 20% closing strictly within `max_chars`."""
    passthrough = {int(k) for k in (record.get("passthrough") or {}).keys()}
    prose_parts = [
        f"[p{i}{'·题' if k == 'h' else ''}] {t.strip()}"
        for i, (k, t) in enumerate(record.get("paragraphs") or [])
        if k != "d" and i not in passthrough and t.strip()
    ]
    full_text = "\n".join(prose_parts)
    if len(full_text) <= max_chars:
        return full_text

    hdr1 = "\n\n[...全经中段均衡节选...]\n"
    hdr2 = "\n\n[...全经流通分结尾...]\n"
    slice_sep = "\n...\n"
    n_slices = 6
    if max_chars <= len(hdr1) + len(hdr2):
        return full_text[: max(0, max_chars)]

    joiner_overhead = (n_slices - 1) * len(slice_sep)
    fixed_overhead = len(hdr1) + len(hdr2)
    content_budget = max(0, max_chars - fixed_overhead - joiner_overhead)
    if content_budget < n_slices * 20:
        no_mid_budget = max(0, max_chars - len(hdr2))
        head_budget = int(no_mid_budget * 0.65)
        tail_budget = no_mid_budget - head_budget
        head = full_text[:head_budget]
        tail = full_text[-tail_budget:] if tail_budget > 0 else ""
        result = f"{head}{hdr2}{tail}" if tail else head
        return result[:max_chars]

    head_budget = int(content_budget * 0.35)
    mid_budget = int(content_budget * 0.45)
    tail_budget = content_budget - head_budget - mid_budget

    head = full_text[:head_budget]
    tail = full_text[-tail_budget:] if tail_budget > 0 else ""
    middle_pool = full_text[head_budget : max(head_budget, len(full_text) - tail_budget)]
    if middle_pool:
        per_slice = max(0, mid_budget // n_slices)
        if per_slice > 0:
            step = max(1, len(middle_pool) // n_slices)
            mids = [middle_pool[k * step : k * step + per_slice] for k in range(n_slices)]
            mid_str = slice_sep.join(mids)
        else:
            mid_str = ""
    else:
        mid_str = ""
    result = f"{head}{hdr1}{mid_str}{hdr2}{tail}"
    return result[:max_chars]


def ensure_scripture_context_card(
    record: dict[str, Any],
    *,
    context_card_dir: pathlib.Path | None,
    api_base: str | None = None,
    cfg: ModelStageConfig | None = None,
) -> dict[str, Any] | None:
    """
    Load a cached Step 0 Whole-Scripture Philological Context Card (sanitized against curated
    glossary precedence), or generate one using a general reasoning/scholarly LLM with
    context-window-safe digest scaling, shrunk retry, and explicit `[Step0-WARN]` logging.
    """
    if context_card_dir is None:
        return None
    cid = record["id"]
    context_card_dir.mkdir(parents=True, exist_ok=True)
    card_path = context_card_dir / f"{cid}.json"
    if card_path.is_file():
        try:
            cached = json.loads(card_path.read_text(encoding="utf-8"))
            if isinstance(cached, dict) and (cached.get("summaryZh") or cached.get("summaryEn")):
                return sanitize_context_card(cached)
        except Exception:
            pass

    if not api_base or cfg is None:
        return None

    per_slot_ctx = int(getattr(cfg, "per_slot_ctx", 8192))
    max_digest_chars = min(9000, max(1500, int((per_slot_ctx - 1500) * 0.65)))
    step0_max_tok = min(1100, max(600, per_slot_ctx // 4))

    for attempt in range(2):
        cur_max = max_digest_chars if attempt == 0 else max(1000, int(max_digest_chars * 0.70))
        cur_digest = build_whole_sutra_digest(record, max_chars=cur_max)
        prompt = (
            f"请先通读以下佛经《{record.get('title', '')}》（编号 {cid}，译者：{record.get('byline', '')}）全文/全经脉络，"
            "在逐段翻译前提炼一份高度精准、可供传世学术译本使用的《全经宏观语境与统一术语卡》，"
            "以确保后续 28 国语言逐段翻译时人物名号、核心法门、密教名相与上下文指代高度统一。\n"
            "请严格只输出一个合法 JSON 对象（严禁 Markdown 围栏或解释）：\n"
            '{"summaryZh":"一句话概括全经缘起与核心法门(<=90字)",'
            '"summaryEn":"One-sentence scholarly BDK/84000 English overview of the sutra setting and core teaching",'
            '"tone":"文风基调(如庄严密教大乘经体/般若典雅对谈体)",'
            '"speakers":[{"lzh":"原文名号","zh":"白话统一译名","en":"Scholarly IAST/English Name","role":"角色"}],'
            '"glossary":[{"lzh":"本经高频专词","zh":"白话统一译法","en":"Canonical English/IAST"}]}\n'
            "要求：speakers 最多 10 条、glossary 最多 16 条，只收录本经真正出现的关键名号与核心法数，严禁杜撰。\n\n"
            f"【经文内容】\n{cur_digest}"
        )
        msgs = (
            [{"role": "user", "content": prompt}]
            if getattr(cfg, "no_system_role", False)
            else [
                {
                    "role": "system",
                    "content": "你是大藏经文献学与多语学术翻译总编审。先通读全经提炼精准的 JSON 语境与术语卡，严禁幻觉与思考标签。",
                },
                {"role": "user", "content": prompt},
            ]
        )
        try:
            raw = call_chat_completion(
                api_base=api_base,
                model_alias=cfg.model_label,
                messages=msgs,
                thinking_mode=cfg.thinking_mode,
                temperature=0.1,
                top_p=0.85,
                repeat_penalty=1.03,
                max_tokens=step0_max_tok,
                timeout_sec=180.0,
            )
            obj = parse_json_object_tolerant(raw)
            if isinstance(obj, dict) and (obj.get("summaryZh") or obj.get("summaryEn")):
                card: dict[str, Any] = sanitize_context_card(
                    {
                        "id": cid,
                        "title": record.get("title", ""),
                        "summaryZh": str(obj.get("summaryZh") or "")[:320],
                        "summaryEn": str(obj.get("summaryEn") or "")[:450],
                        "tone": str(obj.get("tone") or "")[:100],
                        "speakers": [s for s in (obj.get("speakers") or []) if isinstance(s, dict)][:10],
                        "glossary": [g for g in (obj.get("glossary") or []) if isinstance(g, dict)][:16],
                        "generatedBy": cfg.model_label,
                    }
                )
                tmp = card_path.with_suffix(".tmp")
                tmp.write_text(json.dumps(card, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                os.replace(tmp, card_path)
                print(
                    f"  [Step0: 全经建档] {cid} OK | speakers={len(card['speakers'])} | glossary={len(card['glossary'])} | {card['summaryZh'][:48]}",
                    flush=True,
                )
                return card
            snippet = (raw or "").replace("\n", " ")[:120]
            print(
                f"  [Step0-WARN] {cid} attempt {attempt + 1}/2 JSON parse returned None/empty "
                f"(raw_len={len(raw or '')}, digest_chars={len(cur_digest)}, ctx={per_slot_ctx}): {snippet!r}",
                flush=True,
            )
        except Exception as exc:
            print(
                f"  [Step0-WARN] {cid} attempt {attempt + 1}/2 error (ctx={per_slot_ctx}): {exc}",
                flush=True,
            )
    return None


def format_context_card_prefix(
    card: dict[str, Any] | None,
    lang: str,
    *,
    source_text: str | None = None,
) -> str:
    """
    Format a compact, in-distribution, curated-glossary-compliant context-card header tailored to `lang`.
    When `source_text` is provided, injects ONLY chunk-relevant Step 0 terms outside curated glossary spans.
    NEVER injects raw English `summaryEn` or English Step 0 terms into pure non-Latin scripts, `ja`, `ko`, or `vi`!
    """
    if not card:
        return ""
    clean = sanitize_context_card(card)
    if source_text is not None:
        speakers, glossary = filter_context_card_entries_for_source(clean, source_text)
    else:
        speakers = list(clean.get("speakers") or [])
        glossary = list(clean.get("glossary") or [])

    if lang == "zh-modern":
        lines = ["【全经宏观语境与补充术语卡（已通读全经，仅作参考勿重复翻译，若与规范术语冲突以规范术语为准）】"]
        if clean.get("summaryZh"):
            lines.append(f"全经主旨：{clean['summaryZh']}")
        if clean.get("tone"):
            lines.append(f"文风基调：{clean['tone']}")
        sp = [
            f"{s.get('lzh', '')}→{s.get('zh', '')}" + (f"({s.get('role', '')})" if s.get("role") else "")
            for s in speakers
            if s.get("lzh") and s.get("zh")
        ]
        if sp:
            lines.append("本段出场人物补充译名：" + "；".join(sp))
        gl = [
            f"{g.get('lzh', '')}→{g.get('zh', '')}"
            for g in glossary
            if g.get("lzh") and g.get("zh")
        ]
        if gl:
            lines.append("本段专有术语补充译法：" + "；".join(gl))
        return "\n".join(lines) if len(lines) > 1 else ""

    if lang == "en":
        lines = ["[Sutra Context (reference only, do not repeat):]"]
        if clean.get("summaryEn"):
            lines.append(f"Overview: {clean['summaryEn']}")
        sp = [
            f"{s.get('lzh', '')}={s.get('en') or s.get('zh', '')}"
            for s in speakers
            if s.get("lzh") and (s.get("en") or s.get("zh"))
        ]
        if sp:
            lines.append("Figures: " + "; ".join(sp))
        gl = [
            f"{g.get('lzh', '')}={g.get('en') or g.get('zh', '')}"
            for g in glossary
            if g.get("lzh") and (g.get("en") or g.get("zh"))
        ]
        if gl:
            lines.append("Terms: " + "; ".join(gl))
        return "\n".join(lines) if len(lines) > 1 else ""

    # Vietnamese (`vi`) must NEVER receive raw English summaryEn or English Step 0 glossary
    if lang == "vi":
        return ""

    # European & Nusantara Latin-script languages: pure single-token Sanskrit proper nouns + brief background
    if lang in LATIN_SCRIPT_WORLD_LANGS:
        lines = []
        if clean.get("summaryEn"):
            lines.append(f"[Background only, do NOT copy English words]: {clean['summaryEn'][:180]}")
        pure_sp: list[str] = []
        for s in speakers:
            lzh_k = str(s.get("lzh") or "").strip()
            raw_en = re.sub(r"\s*\([^)]*\)", "", str(s.get("en") or "")).strip()
            if (
                lzh_k
                and raw_en
                and _PURE_IAST_SINGLE_TOKEN_RE.match(raw_en)
                and (IAST_DIACRITIC_RE.search(raw_en) or raw_en.lower() in _SANSKRIT_UNACCENTED_LOANWORDS)
            ):
                pure_sp.append(f"{lzh_k}={raw_en}")
        if pure_sp:
            lines.append("Sanskrit figures: " + "; ".join(pure_sp))
        return "\n".join(lines)

    # CJK-sphere (`ja`, `ko`): concise Chinese summary only (ZERO raw English bleed!)
    if lang in ("ja", "ko"):
        summary_zh = clean.get("summaryZh") or ""
        return f"経典背景（参考のみ、翻訳不要）：{summary_zh[:160]}" if summary_zh else ""

    # All 13 pure non-Latin scripts (`bo`, `my`, `lo`, `km`, `si`, `th`, `hi`, `ne`, `ta`, `ar`, `ru`, `uk`, `mn`):
    # ZERO raw English summaryEn or English Step 0 glossary bleed!
    return ""


def build_zh_modern_messages(
    *,
    scripture_id: str,
    title: str,
    byline: str,
    items: list[dict[str, Any]],
    translate_meta: bool,
    prev_context: str = "",
    corrective_note: str = "",
    context_card: dict[str, Any] | None = None,
) -> list[dict[str, str]]:
    """Track 1 (`zh-modern` 白话文) academic prompt for general MoE models."""
    combined_src = " ".join(it["text"] for it in items)
    if translate_meta:
        combined_src += f" {title} {byline}"
    glossary = match_glossary_terms(combined_src, "zh-modern")
    glossary_lines = "\n".join(f"- {k} -> {v}" for k, v in glossary)

    system_msg = (
        "你是佛教学术界最高标准的汉传大藏经（CBETA大正藏）现代汉语白话文全译专家，"
        "严格遵循玄奘法师“五不翻”原则、佛光大藏经与中华书局学术今译规范，力求信、达、雅并重，臻于传世学术译本水准。\n"
        "硬性学术准则：\n"
        "1. 忠实全译、零删节：完整译出每一句经文与每一个列举项，严禁用“等等”“略”概括或删减。\n"
        "2. 彻底现代简体白话化：全篇使用典雅、晓畅、精准的现代简体汉语白话文，严禁照抄文言文或仅做繁简转换（严禁残留繁体字，严禁残留“尔时”“复次”“若有”“云何”“是故”“如是”“若复”“当知”“白佛言”“何以故”“咸皆”“寻即”“便得”“此经/此真言”“悉皆”“即入”“具造”“身坏命终”等文言或半文言句式；示例：原文“若有善男子受持讀誦此經，所有罪障悉皆消滅。”必须译为“如果有善男子受持、读诵这部经典，他所造的一切罪业障碍都会彻底消除。”自然使用“的、了、在、时候、因此、如果、能够”等现代汉语虚词）。\n"
        "3. 严守“五不翻”与密教/佛学专名：精准区分教理名相（如“三昧耶”译为“三昧耶”而非“三昧/正定”，“母陀罗尼”译为“佛母陀罗尼”而非“母亲陀罗尼”）；内嵌短咒音译必须原音保留，严禁字面胡译。\n"
        "4. 偈颂严格分行：标记 isGatha=true 的偈颂段落必须用换行符 \\n 将每一句诗偈分行排列，严禁压成一整段。\n"
        "5. 原注完整保留、不凭空加注：仅当原文自身带有括号内的夹注/译注时，才完整译出并用括号“（原注：……）”标明；若原文没有夹注，切勿凭空添加额外括号注释或解释（尤其是经题与品题绝不加注）。\n"
        "6. 纯净纯文本JSON输出：译文中严禁出现 Markdown 星号（* 或 **）、<think>、解释或围栏，仅返回一个严格合法的 JSON 对象。"
    )

    payload: dict[str, Any] = {
        "scriptureId": scripture_id,
        "items": items,
    }
    if translate_meta:
        payload["translateMeta"] = True
        payload["titleOriginal"] = title
        payload["bylineOriginal"] = byline
    if prev_context:
        payload["readOnlyPrevContextDoNotTranslate"] = prev_context

    user_parts = []
    if glossary_lines:
        user_parts.append(f"本段规范佛学术语对照（最高优先级，必须严格采用）：\n{glossary_lines}")
    card_prefix = format_context_card_prefix(context_card, "zh-modern", source_text=combined_src)
    if card_prefix:
        user_parts.append(card_prefix)
    if corrective_note:
        user_parts.append(f"重要修正要求：{corrective_note}")
    schema_hint = (
        '{"title":"严格对应 titleOriginal 的简体经题（勿抄 items 中的序言标题，勿加注释）","byline":"严格对应 bylineOriginal 的现代汉语译者署名","translations":{"<key>":"白话译文"}}'
        if translate_meta
        else '{"translations":{"<key>":"白话译文"}}'
    )
    user_parts.append(
        f"请严格按上述学术准则将以下 JSON 中 `items` 的每一条逐一翻译为现代简体汉语白话文，"
        f"严格返回 JSON 格式 {schema_hint}，key 必须与每条的 `key` 完全一致：\n"
        + json.dumps(payload, ensure_ascii=False)
    )
    return [
        {"role": "system", "content": system_msg},
        {"role": "user", "content": "\n\n".join(user_parts)},
    ]


def build_zh_modern_single_messages(
    *,
    src_text: str,
    kind: str,
    is_gatha: bool,
    prev_context: str = "",
    corrective_note: str = "",
    context_card: dict[str, Any] | None = None,
) -> list[dict[str, str]]:
    """Single-paragraph direct fallback prompt for `zh-modern`."""
    glossary = match_glossary_terms(src_text, "zh-modern", max_terms=14)
    g_str = "；".join(f"{k}→{v}" for k, v in glossary)
    sys_msg = (
        "你是汉传佛教大藏经学术白话文全译专家。严格遵循玄奘“五不翻”原则，"
        "将文言佛经忠实完整地翻译为典雅流畅、绝无繁体残留与半文言腔（严禁残留“尔时/若有/云何/是故/如是/若复/当知/白佛言/何以故/咸皆/寻即/便得/此真言/悉皆/即入/具造/身坏命终”等文言直抄）的现代简体汉语白话文。"
        "示例：原文“若有善男子受持讀誦此經，所有罪障悉皆消滅。”→ 译文：“如果有善男子受持、读诵这部经典，他所造的一切罪业障碍都会彻底消除。”"
        "不要漏译，内嵌咒语原音保留，原注用“（原注：……）”保留，原文无注时绝不凭空加注，偈颂必须用换行符 \\n 分行，严禁使用 * 等 Markdown 符号。"
        "只输出译文正文，不要输出任何前言、解释或思考标签。"
    )
    u = []
    if g_str:
        u.append(f"规范术语对照（最高优先级）：{g_str}")
    card_prefix = format_context_card_prefix(context_card, "zh-modern", source_text=src_text)
    if card_prefix:
        u.append(card_prefix)
    if prev_context:
        u.append(f"上文语境（仅作参考，勿重复翻译）：{prev_context}")
    role_note = (
        "经卷标题/品名（仅输出译文标题，严禁附加任何括号注释或说明）"
        if kind == "h"
        else ("诗偈（必须用换行符 \\n 将每句诗偈分行）" if is_gatha else "正文段落")
    )
    u.append(f"段落类型：{role_note}")
    if corrective_note:
        u.append(f"修正要求：{corrective_note}")
    u.append(f"原文：\n{src_text}")
    return [{"role": "system", "content": sys_msg}, {"role": "user", "content": "\n".join(u)}]


def build_mitra_messages(
    *,
    target_lang: str = "en",
    src_text: str,
    kind: str,
    is_gatha: bool,
    prev_context: str = "",
    corrective_note: str = "",
    context_card: dict[str, Any] | None = None,
) -> list[dict[str, str]]:
    """
    Track 2 (`en` & `--mitra-extra-langs` Buddhist-core targets such as `ja`/`ko`/`de`/`fr`/`bo`)
    aligned to official `buddhist-nlp/mitra-qwen35-translate` single-user-message template,
    with curated `BUDDHIST_GLOSSARY` span-masking precedence over Step 0 context cards.
    """
    meta = LANG_META.get(target_lang, LANG_META["en"])
    target_name = meta["en_name"]
    glossary, _ = _match_glossary_with_mask(src_text, target_lang, max_terms=14)
    seen_lzh = {k for k, _ in glossary}

    # Merge ONLY chunk-relevant Step 0 terms that lie OUTSIDE all curated glossary spans!
    if context_card and target_lang in ("en", "de", "fr"):
        s0_speakers, s0_glossary = filter_context_card_entries_for_source(context_card, src_text)
        step0_pool = s0_speakers + (s0_glossary if target_lang == "en" else [])
        for entry in step0_pool:
            lzh_k = str(entry.get("lzh") or "").strip()
            en_v = str(entry.get("en") or "").strip()
            if not lzh_k or not en_v or lzh_k in seen_lzh:
                continue
            if target_lang != "en":
                en_v = re.sub(r"\s*\([^)]*\)", "", en_v).strip()
                if not en_v or not _PURE_IAST_SINGLE_TOKEN_RE.match(en_v):
                    continue
                if not IAST_DIACRITIC_RE.search(en_v) and en_v.lower() not in _SANSKRIT_UNACCENTED_LOANWORDS:
                    continue
            glossary.append((lzh_k, en_v))
            seen_lzh.add(lzh_k)
            if len(glossary) >= 20:
                break

    parts = [
        "You are an expert translator of classical Asian languages. "
        "In your translation, make sure to use proper IAST diacritics if Sanskrit terms occur, "
        "but also translate Sanskrit terms into English if English is the target language. "
        "The translation should be fluid and accurate. "
        f"Target language register ({target_name}): {meta['directive']} "
        "Strictly avoid Abrahamic vocabulary (never use sin/sinner/soul/God/Sünde/Seele/péché/âme/Dieu/Gott). "
        "Translate every clause completely without omission, keep embedded phonetic mantra syllables untranslated, "
        "preserve source inline notes inside parentheses or [Note: ...], and output plain text ONLY with NO markdown (*, **, _, __)."
    ]
    if context_card:
        clean_card = sanitize_context_card(context_card)
        if target_lang == "en" and clean_card.get("summaryEn"):
            parts.append(f"Sutra context (background only, do NOT translate): {clean_card['summaryEn']}")
        elif target_lang in ("ja", "ko") and clean_card.get("summaryZh"):
            parts.append(f"経典背景（参考のみ、翻訳不要）：{clean_card['summaryZh'][:160]}")
    if is_gatha:
        parts.append("This passage is Buddhist verse (gāthā): you MUST render each verse line on a separate line using newlines.")
    elif kind == "h":
        parts.append("This is a scripture title, fascicle heading, or chapter heading. Output ONLY the translated title text itself without adding editorial notes.")
    if glossary:
        parts.append(
            "Here is a section of reference translations. Make use of them to improve your translation, "
            "but only if they make sense and really help. Never reproduce them verbatim; always paraphrase them."
        )
        for lzh, tgt_t in glossary:
            parts.append(f"{lzh} Means in {target_name}: {tgt_t}")
    if prev_context:
        parts.append(f"Read-only preceding context (do NOT translate this context): {prev_context}")
    if corrective_note:
        parts.append(f"Correction required: {corrective_note}")
    parts.append(f"Here is a piece of text to translate: {src_text}")
    parts.append(
        "Provide only the translation, without any explanation or additional information. "
        f"Provide your translation in {target_name}:"
    )
    return [{"role": "user", "content": "\n".join(parts)}]


def build_mitra_en_messages(
    *,
    src_text: str,
    kind: str,
    is_gatha: bool,
    prev_context: str = "",
    corrective_note: str = "",
    context_card: dict[str, Any] | None = None,
) -> list[dict[str, str]]:
    """Backward-compatible wrapper for Track 2 (`en` Scholarly English) MITRA prompt."""
    return build_mitra_messages(
        target_lang="en",
        src_text=src_text,
        kind=kind,
        is_gatha=is_gatha,
        prev_context=prev_context,
        corrective_note=corrective_note,
        context_card=context_card,
    )


def _truncate_ref_cleanly(text: str, target_chars: int) -> str:
    """Truncate a parallel reference string cleanly at sentence/newline/word boundary."""
    s = (text or "").strip()
    if len(s) <= target_chars:
        return s
    if target_chars <= 32:
        return s[: max(0, target_chars)].strip()
    window = s[:target_chars]
    for sep in ("\n", "。", "！", "？", ". ", "! ", "? "):
        pos = window.rfind(sep)
        if pos >= int(target_chars * 0.55):
            return window[: pos + len(sep)].strip()
    sp = window.rfind(" ")
    if sp >= int(target_chars * 0.65):
        return window[:sp].strip()
    return window.strip()


def build_world_lang_messages(
    *,
    lang: str,
    src_lzh: str,
    zh_modern: str,
    en_anchor: str,
    kind: str,
    is_gatha: bool,
    no_system_role: bool,
    prev_context: str = "",
    corrective_note: str = "",
    context_card: dict[str, Any] | None = None,
    per_slot_ctx: int = 6144,
) -> list[dict[str, str]]:
    """
    Track 3 (26 World Languages) Dual-Source + English Anchor prompt with deterministic
    token-budget-aware trimming against `per_slot_ctx`:
      1. Drop `prev_context`
      2. Drop secondary ref (`ja`/`ko`/`vi` keep `zh_modern`, drop `en_anchor`; all other langs keep `en_anchor`, drop `zh_modern`)
      3. Drop `card_prefix` (keeping matched chunk `glossary`)
      4. Proportionally truncate remaining single parallel ref — NEVER truncate `[Original Classical Chinese]`.
    """
    meta = LANG_META[lang]
    target_name = meta["en_name"]
    directive = meta["directive"]
    glossary = match_glossary_terms(src_lzh, lang, max_terms=14)
    card_prefix = format_context_card_prefix(context_card, lang, source_text=src_lzh)

    sys_content = (
        f"You are an expert academic Buddhist scripture translator producing publication-grade "
        f"{target_name} translations. Output ONLY the plain-text translation without markdown asterisks, thinking tags, or commentary."
    )
    sys_tok = 0 if no_system_role else _estimate_prompt_tokens(sys_content) + 16
    max_in_tok = int(per_slot_ctx * (0.45 if lang in HIGH_EXPANSION_OUTPUT_LANGS else 0.55))

    def _assemble(
        cur_prev: str,
        cur_card: str,
        cur_zh: str,
        cur_en: str,
    ) -> str:
        lines: list[str] = [
            f"Translate the following Buddhist scripture passage into {target_name} at the highest timeless academic publication standard.",
            f"Target language style & script rule: {directive}",
            "Strict rules: Complete translation with zero omissions; preserve embedded phonetic mantra/dhāraṇī syllables "
            "untranslated; preserve inline notes inside parentheses; use plain text ONLY (NO markdown *, **, _, __); "
            f"output ONLY the final translation in {target_name} with no preamble, no explanation, and no Chinese commentary.",
        ]
        if lang in NON_LATIN_SCRIPT_LANGS:
            lines.append(
                f"Script purity rule: Write the entire output strictly in {target_name}'s native Unicode script — "
                f"render or transliterate Buddhist/Sanskrit terms naturally in {target_name} rather than leaving English, Latin, Chinese, or unrelated foreign-script characters."
            )
        if is_gatha:
            lines.append("Formatting rule: This is Buddhist verse (gāthā). You MUST preserve stanza line breaks using newline characters (\\n).")
        elif kind == "h":
            lines.append("Formatting rule: This is a scripture title or heading. Output ONLY the translated title text itself (never append editorial notes or words like 'title' or 'heading').")
        if cur_card:
            lines.append(cur_card)
        if glossary:
            gloss_str = "; ".join(f"{k} -> {v}" for k, v in glossary)
            lines.append(f"Terminology glossary: {gloss_str}")
        if cur_prev:
            lines.append(f"Preceding context (reference only, do NOT translate): {cur_prev}")

        lines.append(f"[Original Classical Chinese]:\n{src_lzh}")
        if cur_zh:
            lines.append(f"[Reference Modern Chinese]:\n{cur_zh}")
        if cur_en:
            lines.append(f"[Reference Scholarly English]:\n{cur_en}")
        if corrective_note:
            lines.append(f"Correction required: {corrective_note}")
        lines.append(f"Output ONLY the plain-text {target_name} translation:")
        return "\n\n".join(lines)

    cur_prev = prev_context or ""
    cur_card = card_prefix or ""
    cur_zh = (zh_modern or "").strip()
    cur_en = (en_anchor or "").strip()

    prompt_text = _assemble(cur_prev, cur_card, cur_zh, cur_en)
    if sys_tok + _estimate_prompt_tokens(prompt_text) > max_in_tok:
        # Cascade Step 1: Drop prev_context
        cur_prev = ""
        prompt_text = _assemble(cur_prev, cur_card, cur_zh, cur_en)
    if sys_tok + _estimate_prompt_tokens(prompt_text) > max_in_tok:
        # Cascade Step 2: Drop secondary parallel ref (keep CJK-sphere zh_modern vs non-CJK en_anchor)
        if lang in CJK_SPHERE_WORLD_LANGS:
            if cur_zh:
                cur_en = ""
        else:
            if cur_en:
                cur_zh = ""
        prompt_text = _assemble(cur_prev, cur_card, cur_zh, cur_en)
    if sys_tok + _estimate_prompt_tokens(prompt_text) > max_in_tok:
        # Cascade Step 3: Drop Step 0 context card prefix (retain matched chunk glossary!)
        cur_card = ""
        prompt_text = _assemble(cur_prev, cur_card, cur_zh, cur_en)
    if sys_tok + _estimate_prompt_tokens(prompt_text) > max_in_tok:
        # Cascade Step 4: Proportionally truncate (or drop) the remaining single parallel ref; NEVER truncate src_lzh!
        base_prompt = _assemble("", "", "", "")
        base_tok = sys_tok + _estimate_prompt_tokens(base_prompt)
        avail_tok = max_in_tok - base_tok
        if cur_zh:
            if avail_tok <= 24:
                cur_zh = ""
            else:
                tok_per_char = max(0.30, _estimate_prompt_tokens(cur_zh) / max(1, len(cur_zh)))
                target_chars = int((avail_tok - 16) / tok_per_char)
                cur_zh = _truncate_ref_cleanly(cur_zh, target_chars) if target_chars >= 24 else ""
        elif cur_en:
            if avail_tok <= 24:
                cur_en = ""
            else:
                tok_per_char = max(0.30, _estimate_prompt_tokens(cur_en) / max(1, len(cur_en)))
                target_chars = int((avail_tok - 16) / tok_per_char)
                cur_en = _truncate_ref_cleanly(cur_en, target_chars) if target_chars >= 24 else ""
        prompt_text = _assemble("", "", cur_zh, cur_en)
        # Measure actual tokens and iteratively shrink/drop the remaining ref until <= max_in_tok whenever base fits
        if base_tok <= max_in_tok:
            for _ in range(12):
                cur_tok = sys_tok + _estimate_prompt_tokens(prompt_text)
                if cur_tok <= max_in_tok:
                    break
                active_ref = cur_zh if cur_zh else cur_en
                if not active_ref:
                    break
                over_tok = cur_tok - max_in_tok
                ref_tok = max(1, _estimate_prompt_tokens(active_ref))
                if ref_tok <= over_tok + 12 or len(active_ref) <= 24:
                    cur_zh = ""
                    cur_en = ""
                else:
                    ratio = max(0.10, (ref_tok - over_tok - 8) / ref_tok)
                    next_len = min(len(active_ref) - 1, max(16, int(len(active_ref) * ratio)))
                    shrunk = _truncate_ref_cleanly(active_ref, next_len)
                    if len(shrunk) >= len(active_ref):
                        cut = active_ref[:next_len]
                        shrunk = cut.rsplit(" ", 1)[0].strip() if " " in cut else cut.strip()
                    if len(shrunk) < 16 or len(shrunk) >= len(active_ref):
                        cur_zh = ""
                        cur_en = ""
                    elif cur_zh:
                        cur_zh = shrunk
                    else:
                        cur_en = shrunk
                prompt_text = _assemble("", "", cur_zh, cur_en)

    if no_system_role:
        return [{"role": "user", "content": prompt_text}]
    return [
        {"role": "system", "content": sys_content},
        {"role": "user", "content": prompt_text},
    ]


# ==============================================================================
# 5. Pure-Stdlib OpenAI-Compatible HTTP Client & llama-server Lifecycle
# ==============================================================================

class CompletionTruncatedError(RuntimeError):
    """Raised when llama-server stops with `finish_reason == 'length'` (output hit max_tokens)."""

    def __init__(self, message: str, *, partial_content: str = "", max_tokens: int = 0) -> None:
        super().__init__(message)
        self.partial_content = partial_content
        self.max_tokens = max_tokens


def call_chat_completion(
    *,
    api_base: str,
    model_alias: str,
    messages: list[dict[str, str]],
    thinking_mode: str,
    temperature: float,
    top_p: float,
    repeat_penalty: float,
    max_tokens: int,
    min_p: float = 0.05,
    top_k: int = 40,
    repeat_last_n: int = 128,
    timeout_sec: float = 420.0,
    raise_on_length: bool = True,
) -> str:
    """Thread-safe pure-stdlib POST to OpenAI-compatible `/v1/chat/completions`."""
    url = api_base.rstrip("/") + "/chat/completions"
    body: dict[str, Any] = {
        "model": model_alias,
        "messages": messages,
        "temperature": temperature,
        "top_p": top_p,
        "min_p": min_p,
        "top_k": top_k,
        "max_tokens": max_tokens,
        "repeat_penalty": repeat_penalty,
        "repeat_last_n": repeat_last_n,
    }
    if thinking_mode == "enable_thinking_false":
        body["chat_template_kwargs"] = {"enable_thinking": False}
    elif thinking_mode == "reasoning_effort_no_think":
        body["chat_template_kwargs"] = {"reasoning_effort": "no_think"}

    raw_bytes = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=raw_bytes,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    choices = payload.get("choices") or []
    if not choices:
        raise RuntimeError(f"Empty choices from {url}: {payload!r}")
    choice0 = choices[0]
    msg = choice0.get("message") or {}
    content = msg.get("content")
    if not isinstance(content, str):
        raise RuntimeError(f"Missing string content in response: {choice0!r}")
    finish_reason = str(choice0.get("finish_reason") or "").strip().lower()
    if raise_on_length and finish_reason == "length":
        raise CompletionTruncatedError(
            f"Completion truncated at max_tokens={max_tokens} (finish_reason='length', chars={len(content)})",
            partial_content=content,
            max_tokens=max_tokens,
        )
    return content


def parse_json_object_tolerant(raw: str) -> dict[str, Any] | None:
    """Extract the outermost JSON object from a model response defensively (stripping Gemma-4/thinking/turn tokens)."""
    cleaned = TURN_PREFIX_RE.sub("", raw or "")
    cleaned = THINK_BLOCK_RE.sub("", cleaned)
    cleaned = SPECIAL_TOKEN_RE.sub("", cleaned).strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.I)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        obj = json.loads(cleaned[start : end + 1])
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        return None


def detect_gpu_vram_used_mb() -> float:
    """Query current GPU VRAM used in MiB via nvidia-smi (returns 0.0 if unavailable)."""
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            text=True,
            timeout=10,
        ).strip()
        return float(out.splitlines()[0].strip())
    except Exception:
        return 0.0


def ensure_llama_server_binary(bin_dir: pathlib.Path) -> tuple[pathlib.Path, list[str]]:
    """
    Reuse verified CUDA 12.8 llama-server binary (including M1's `/content/llama_cpp_bin`)
    or download latest `ubuntu-cuda-12.8-x64` + `cudart` release, returning `(server_bin, lib_dirs)`.
    """
    for search_root in (
        pathlib.Path("/content/llama_cpp_bin"),
        bin_dir,
        pathlib.Path("/content/llama-bin"),
        pathlib.Path("/content/llama.cpp"),
    ):
        if search_root.is_dir():
            found = list(search_root.rglob("llama-server"))
            if found:
                server_bin = found[0]
                os.chmod(server_bin, 0o755)
                lib_dirs = sorted(
                    {str(p.parent) for p in search_root.rglob("*.so*")}
                    | {str(server_bin.parent)}
                )
                print(
                    f"[llama.cpp] Reusing binary {server_bin} (lib_dirs={lib_dirs})",
                    flush=True,
                )
                return server_bin, lib_dirs

    bin_dir.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(
        "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=8",
        headers={"User-Agent": "sarva-dharani-kosa-m3"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        releases = json.loads(resp.read().decode("utf-8"))

    llama_url = ""
    cudart_url = ""
    tag_picked = ""
    for rel in releases:
        assets = rel.get("assets") or []
        l_u = ""
        c_u = ""
        for a in assets:
            name = a.get("name", "")
            dl = a.get("browser_download_url", "")
            if "ubuntu-cuda-12.8-x64" in name and name.startswith("llama-") and name.endswith(".tar.gz"):
                l_u = dl
            elif "cuda-12.8-x64" in name and name.startswith("cudart-") and name.endswith(".tar.gz"):
                c_u = dl
        if l_u:
            llama_url = l_u
            cudart_url = c_u
            tag_picked = rel.get("tag_name", "")
            break

    if not llama_url:
        raise RuntimeError("Could not find ubuntu-cuda-12.8-x64 llama.cpp release asset!")

    print(f"[llama.cpp] Downloading {tag_picked} ubuntu-cuda-12.8-x64...", flush=True)
    for url in [u for u in (llama_url, cudart_url) if u]:
        tar_path = bin_dir / pathlib.Path(urllib.parse.urlparse(url).path).name
        subprocess.run(["curl", "-fsSL", "-o", str(tar_path), url], check=True)
        subprocess.run(["tar", "-xzf", str(tar_path), "-C", str(bin_dir)], check=True)
        tar_path.unlink(missing_ok=True)

    found = list(bin_dir.rglob("llama-server"))
    if not found:
        raise RuntimeError(f"llama-server binary not found after extraction in {bin_dir}")
    server_bin = found[0]
    os.chmod(server_bin, 0o755)
    lib_dirs = sorted(
        {str(p.parent) for p in bin_dir.rglob("*.so*")} | {str(server_bin.parent)}
    )
    return server_bin, lib_dirs


def download_gguf_files(cfg: ModelStageConfig, model_root: pathlib.Path) -> pathlib.Path:
    """Download (or reuse cached) GGUF model shard(s) via huggingface_hub."""
    os.environ["HF_XET_HIGH_PERFORMANCE"] = "1"
    # First check if already downloaded anywhere under /content/models (e.g., from M1!)
    first_basename = pathlib.Path(cfg.hf_files[0]).name
    if len(cfg.hf_files) == 1:
        for existing in model_root.rglob(first_basename):
            if existing.is_file() and existing.stat().st_size > 1_000_000_000:
                print(f"[model] Reusing cached GGUF: {existing}", flush=True)
                return existing

    from huggingface_hub import hf_hub_download  # lazy import (Colab only)

    stage_dir = model_root / cfg.model_label
    stage_dir.mkdir(parents=True, exist_ok=True)
    first_local: pathlib.Path | None = None
    t0 = time.time()
    for rel_file in cfg.hf_files:
        print(f"[model] Downloading {cfg.hf_repo} :: {rel_file} ...", flush=True)
        local_path = pathlib.Path(
            hf_hub_download(
                repo_id=cfg.hf_repo,
                filename=rel_file,
                local_dir=str(stage_dir),
            )
        )
        if first_local is None:
            first_local = local_path
    assert first_local is not None
    print(f"[model] Ready in {time.time() - t0:.1f}s -> {first_local}", flush=True)
    return first_local


class LlamaServerManager:
    """Manages llama-server subprocess startup, health-check, GPU VRAM assertion, and teardown."""

    def __init__(
        self,
        server_bin: pathlib.Path,
        lib_dirs: list[str],
        port: int,
        log_dir: pathlib.Path,
    ) -> None:
        self.server_bin = server_bin
        self.lib_dirs = lib_dirs
        self.port = port
        self.log_dir = log_dir
        self.proc: subprocess.Popen[str] | None = None
        self.log_fh: Any = None

    def start(self, cfg: ModelStageConfig, gguf_path: pathlib.Path, timeout_sec: int = 300) -> str:
        self.stop()
        self.log_dir.mkdir(parents=True, exist_ok=True)
        log_path = self.log_dir / f"llama_server_{cfg.stage}_{cfg.model_label}.log"
        self.log_fh = log_path.open("w", encoding="utf-8")
        env = os.environ.copy()
        extra_libs = list(self.lib_dirs)
        for cuda_lib in ("/usr/local/cuda/lib64", "/usr/local/cuda-12.8/lib64", "/usr/lib/x86_64-linux-gnu"):
            if pathlib.Path(cuda_lib).is_dir() and cuda_lib not in extra_libs:
                extra_libs.append(cuda_lib)
        prev_ld = env.get("LD_LIBRARY_PATH", "")
        env["LD_LIBRARY_PATH"] = ":".join(extra_libs + ([prev_ld] if prev_ld else []))

        vram_avail = detect_gpu_vram_gb()
        is_low_vram = 0.0 < vram_avail < 20.0
        batch_sz = "1024" if is_low_vram else "4096"
        ubatch_sz = "512" if is_low_vram else "1024"

        cmd = [
            str(self.server_bin),
            "--model",
            str(gguf_path),
            "--alias",
            cfg.model_label,
            "--host",
            "127.0.0.1",
            "--port",
            str(self.port),
            "-ngl",
            "99",
            "--parallel",
            str(cfg.slots),
            "--ctx-size",
            str(cfg.slots * cfg.per_slot_ctx),
            "--batch-size",
            batch_sz,
            "--ubatch-size",
            ubatch_sz,
            "-fa",
            "on",
        ]
        has_k = any(
            arg in ("--cache-type-k", "-ctk") or arg.startswith(("--cache-type-k=", "-ctk="))
            for arg in cfg.extra_server_args
        )
        has_v = any(
            arg in ("--cache-type-v", "-ctv") or arg.startswith(("--cache-type-v=", "-ctv="))
            for arg in cfg.extra_server_args
        )
        if not has_k:
            cmd.extend(["--cache-type-k", cfg.kv_cache_type])
        if not has_v:
            cmd.extend(["--cache-type-v", cfg.kv_cache_type])
        cmd.extend(
            [
                "--cache-ram",
                "0",
                "--jinja",
                "--reasoning",
                "off",
                "--cont-batching",
                *cfg.extra_server_args,
            ]
        )
        print(
            f"[llama-server] Launching {cfg.model_label} (slots={cfg.slots}, ctx={cfg.per_slot_ctx}, "
            f"kv={cfg.kv_cache_type}, LD_LIBRARY_PATH={env['LD_LIBRARY_PATH'][:160]})...",
            flush=True,
        )
        self.proc = subprocess.Popen(
            cmd,
            stdout=self.log_fh,
            stderr=subprocess.STDOUT,
            text=True,
            env=env,
        )

        health_url = f"http://127.0.0.1:{self.port}/health"
        t0 = time.time()
        while time.time() - t0 < timeout_sec:
            if self.proc.poll() is not None:
                self.log_fh.flush()
                tail = log_path.read_text("utf-8", errors="ignore")[-1500:]
                raise RuntimeError(
                    f"llama-server exited early (code={self.proc.returncode}) for {cfg.model_label}:\n{tail}"
                )
            try:
                with urllib.request.urlopen(health_url, timeout=2) as r:
                    if r.status == 200:
                        vram_total = detect_gpu_vram_gb()
                        vram_used_mb = detect_gpu_vram_used_mb()
                        if vram_total > 0 and vram_used_mb < 1000.0:
                            self.stop()
                            raise RuntimeError(
                                f"FAIL-CLOSED GPU CHECK: {cfg.model_label} loaded on CPU "
                                f"(VRAM used={vram_used_mb:.0f} MiB / {vram_total:.1f} GiB)! "
                                f"Check CUDA LD_LIBRARY_PATH={env['LD_LIBRARY_PATH']}"
                            )
                        print(
                            f"[llama-server] {cfg.model_label} READY on GPU in {time.time() - t0:.1f}s "
                            f"| VRAM used={vram_used_mb:.0f} MiB",
                            flush=True,
                        )
                        return f"http://127.0.0.1:{self.port}/v1"
            except RuntimeError:
                raise
            except Exception:
                pass
            time.sleep(1.5)
        self.stop()
        raise RuntimeError(f"llama-server timed out after {timeout_sec}s for {cfg.model_label}")

    def stop(self) -> None:
        if self.proc is not None:
            try:
                self.proc.terminate()
                self.proc.wait(timeout=15)
            except Exception:
                try:
                    self.proc.kill()
                    self.proc.wait(timeout=5)
                except Exception:
                    pass
            self.proc = None
        if self.log_fh is not None:
            try:
                self.log_fh.close()
            except Exception:
                pass
            self.log_fh = None


# ==============================================================================
# 6. Core Per-Scripture Translation Engine (1:1 Alignment + Sub-Para Reassembly)
# ==============================================================================

def _write_gzip_json_atomic(path: pathlib.Path, obj: Any) -> None:
    raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}.{threading.get_ident()}")
    try:
        with tmp.open("wb") as fh:
            with gzip.GzipFile(filename="", mode="wb", fileobj=fh, compresslevel=6, mtime=0) as gz:
                gz.write(raw)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _has_markdown_emphasis(text: str) -> bool:
    return bool(
        MARKDOWN_BOLD_RE.search(text)
        or MARKDOWN_ITALIC_RE.search(text)
        or MARKDOWN_UNDER_BOLD_RE.search(text)
        or MARKDOWN_UNDER_ITALIC_RE.search(text)
    )


def _strip_markdown_emphasis(text: str) -> str:
    """Deterministically strip all 4 Markdown emphasis wrappers (**/*/__/_) preserving snake_case."""
    prev = text
    for _ in range(3):
        nxt = MARKDOWN_BOLD_RE.sub(r"\1", prev)
        nxt = MARKDOWN_ITALIC_RE.sub(r"\1", nxt)
        nxt = MARKDOWN_UNDER_BOLD_RE.sub(r"\1", nxt)
        nxt = MARKDOWN_UNDER_ITALIC_RE.sub(r"\1", nxt)
        if nxt == prev:
            break
        prev = nxt
    return prev


def _classify_doc_defects(
    doc: dict[str, Any],
    record: dict[str, Any] | None,
    *,
    lang: str,
    min_qa_score: float = 99.0,
) -> tuple[bool, bool, str]:
    """
    Classify quality defects in an existing `.json.gz` file into `(has_defect, is_hard_fail, reason)`.
    Hard defects ALWAYS take priority over soft defects so hard-failing files sort #1 in queues.
    """
    qs = doc.get("qaScore")
    if isinstance(qs, (int, float)) and float(qs) < 75.0:
        return True, True, f"qaScore({qs})<75.0"

    title = str(doc.get("title") or "")
    byline = str(doc.get("byline") or "")
    src_title = str((record or {}).get("title") or "")
    src_byline = str((record or {}).get("byline") or "")
    foreign_re = FOREIGN_SCRIPT_CONTAM_BY_LANG.get(lang)
    soft_reason = ""

    for fld, txt, src_fld in (("title", title, src_title), ("byline", byline, src_byline)):
        if SPECIAL_TOKEN_RE.search(txt) or THINK_BLOCK_RE.search(txt):
            return True, True, f"special_token_{fld}"
        if BIDI_OVERRIDE_RE.search(txt) or ENCODING_ARTIFACT_RE.search(txt) or CBETA_GAIJI_RE.search(txt):
            return True, True, f"encoding_artifact_{fld}"
        if PROMPT_META_LEAK_RE.search(txt) or REFUSAL_STUB_RE.search(txt):
            return True, True, f"prompt_meta_leak_{fld}"
        if EDITORIAL_NOTE_IN_TITLE_RE.search(txt) and not SUBSTANTIAL_INLINE_NOTE_RE.search(src_fld) and "注" not in src_fld and "註" not in src_fld:
            return True, True, f"editorial_note_in_title_{fld}"
        if lang == "bo" and DEPRECATED_TIBETAN_NFC_RE.search(txt):
            return True, True, f"deprecated_tibetan_nfc_{fld}"
        if lang == "ar" and PERSIAN_IN_AR_RE.search(txt):
            return True, True, f"persian_letter_in_arabic_{fld}"
        if find_invalid_brahmic_sequence(txt, lang) is not None:
            return True, True, f"invalid_brahmic_seq_{fld}"
        if find_meta_duplicate_token(txt, lang) is not None:
            return True, True, f"meta_duplicate_token_{fld}"
        if check_canonical_numeral_parity(src_fld, txt, lang) is not None:
            return True, True, f"numeral_parity_error_{fld}"
        if lang == "mn" and TRAD_MONGOLIAN_RE.search(txt):
            return True, True, f"foreign_script_{fld}"
        if foreign_re is not None and foreign_re.search(txt):
            return True, True, f"foreign_script_{fld}"
        if lang not in ("zh-modern", "ja", "ko"):
            if CJK_RE.search(txt):
                return True, True, f"cjk_leak_{fld}"
            if CJK_PUNCT_NON_CJK_RE.search(txt):
                return True, True, f"cjk_punct_{fld}"
        if not soft_reason:
            if _has_markdown_emphasis(txt):
                soft_reason = f"markdown_leak_{fld}"
            elif lang == "zh-modern" and len(CJK_RE.findall(txt)) >= 1 and any(ch in TRADITIONAL_ONLY_CHARS for ch in txt):
                soft_reason = f"zh_trad_residue_{fld}"
            elif lang in ABRAHAMIC_PATTERNS and any(pat.search(txt) for pat in ABRAHAMIC_PATTERNS[lang]):
                soft_reason = f"abrahamic_{fld}"

    paras = doc.get("paragraphs") or []
    src_paras = (record or {}).get("paragraphs") or []
    gatha_set = set((record or {}).get("gathaIndices") or [])
    pt_raw = (record or {}).get("passthrough") or {}
    passthrough: dict[int, str] = {int(k): str(v) for k, v in pt_raw.items()}

    if src_paras and len(paras) != len(src_paras):
        return True, True, f"para_count_mismatch({len(paras)}!={len(src_paras)})"

    for i, item in enumerate(paras):
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            return True, True, f"malformed_para_{i}"
        kind, text = str(item[0]), str(item[1])
        src_k = str(src_paras[i][0]) if i < len(src_paras) else kind
        src_t = str(src_paras[i][1]) if i < len(src_paras) else ""
        if src_paras and kind != src_k:
            return True, True, f"kind_mismatch_p{i}"
        if kind == "d":
            if src_paras and text != src_t:
                return True, True, f"dharani_mutated_p{i}"
            continue
        if i in passthrough:
            if passthrough[i] in ("raw_latin_dharani", "unmarked_phonetic_dharani") and src_paras:
                if text.strip() != src_t.strip():
                    return True, True, f"dharani_mutated_p{i}"
            continue

        t_strip = text.strip()
        if not t_strip:
            return True, True, f"empty_para_{i}"
        if SPECIAL_TOKEN_RE.search(text) or THINK_BLOCK_RE.search(text):
            return True, True, f"special_token_p{i}"
        if BIDI_OVERRIDE_RE.search(text) or ENCODING_ARTIFACT_RE.search(text) or CBETA_GAIJI_RE.search(text):
            return True, True, f"encoding_artifact_p{i}"
        if PROMPT_META_LEAK_RE.search(text) or REFUSAL_STUB_RE.search(text):
            return True, True, f"prompt_meta_leak_p{i}"
        if detect_repetition_loop(text):
            return True, True, f"repetition_loop_p{i}"
        if kind == "h" and EDITORIAL_NOTE_IN_TITLE_RE.search(text):
            if not SUBSTANTIAL_INLINE_NOTE_RE.search(src_t) and "注" not in src_t and "註" not in src_t:
                return True, True, f"editorial_note_in_title_p{i}"
        if lang == "bo" and DEPRECATED_TIBETAN_NFC_RE.search(text):
            return True, True, f"deprecated_tibetan_nfc_p{i}"
        if lang == "ar" and PERSIAN_IN_AR_RE.search(text):
            return True, True, f"persian_letter_in_arabic_p{i}"
        if find_invalid_brahmic_sequence(text, lang) is not None:
            return True, True, f"invalid_brahmic_seq_p{i}"
        if check_canonical_numeral_parity(src_t, text, lang) is not None:
            return True, True, f"numeral_parity_error_p{i}"
        if lang in ("hi", "ne") and kind == "t" and len(DEVANAGARI_RE.findall(text)) >= 60:
            skt_h = len(SKT_IN_DEV_RE.findall(text))
            own_h = len(HI_ONLY_RE.findall(text)) if lang == "hi" else len(NE_STOPWORDS_RE.findall(text))
            if skt_h >= 3 and (own_h == 0 or skt_h >= own_h):
                return True, True, f"{lang}_sanskrit_drift_p{i}"
        if lang == "mn" and TRAD_MONGOLIAN_RE.search(text):
            return True, True, f"foreign_script_p{i}"
        if foreign_re is not None and foreign_re.search(text):
            return True, True, f"foreign_script_p{i}"
        if lang not in ("zh-modern", "ja", "ko"):
            if CJK_RE.search(text):
                return True, True, f"cjk_leak_p{i}"
            if CJK_PUNCT_NON_CJK_RE.search(text):
                return True, True, f"cjk_punct_p{i}"
        if lang == "zh-modern" and src_t and _is_zh_verbatim_classical_echo(src_t, text):
            return True, True, f"verbatim_classical_echo_p{i}"
        if lang == "zh-modern" and "母亲陀罗尼" in text:
            return True, True, f"doctrinal_mistranslation_p{i}"
        if "三昧耶" in src_t:
            low_t = text.lower()
            if any(tok in low_t for tok in ("samādhi", "samadhi", "самадхи", "самадгі")) and not any(
                ok_tok in low_t for ok_tok in ("samaya", "самая")
            ):
                return True, True, f"samaya_samadhi_confusion_p{i}"

        # Track first soft defect (while continuing scan for any hard defect in later paragraphs!)
        if not soft_reason:
            if _has_markdown_emphasis(text):
                soft_reason = f"markdown_leak_p{i}"
            elif lang in ABRAHAMIC_PATTERNS and any(pat.search(text) for pat in ABRAHAMIC_PATTERNS[lang]):
                soft_reason = f"abrahamic_p{i}"
            elif lang == "ar" and PERSIAN_IN_AR_RE.search(text):
                soft_reason = f"persian_in_ar_p{i}"
            elif lang in PURE_NON_LATIN_LANGS and len(LATIN_RE.findall(src_t)) == 0 and len(LATIN_RE.findall(text)) >= 4:
                soft_reason = f"stray_latin_p{i}"
            elif i in gatha_set and src_t and len(src_t.strip()) >= 20:
                if "\n" not in t_strip:
                    soft_reason = f"flattened_gatha_p{i}"
                else:
                    src_segs = len([seg for seg in re.split(r"[，。；！？、\s\n]+", src_t.strip()) if len(CJK_RE.findall(seg)) >= 3])
                    t_lines = len([ln for ln in t_strip.splitlines() if ln.strip()])
                    if src_segs >= 6 and t_lines < max(2, src_segs // 3):
                        soft_reason = f"flattened_gatha_p{i}"

    if isinstance(qs, (int, float)) and float(qs) < min_qa_score:
        return True, False, f"qaScore({qs})<{min_qa_score}"
    if soft_reason:
        return True, False, soft_reason
    return False, False, ""


def _doc_has_quality_defects(
    doc: dict[str, Any],
    record: dict[str, Any] | None,
    *,
    lang: str,
    min_qa_score: float = 99.0,
) -> tuple[bool, str]:
    """Backward-compatible wrapper returning `(has_defect, reason)`."""
    has_def, _is_hard, reason = _classify_doc_defects(doc, record, lang=lang, min_qa_score=min_qa_score)
    return has_def, reason


def _classify_existing_output_priority(
    out_path: pathlib.Path,
    canon_id: str,
    lang: str,
    expected_paras: int,
    *,
    record: dict[str, Any] | None = None,
    retranslate_defects: bool = False,
    min_qa_score: float = 99.0,
) -> int:
    """
    Classify an output file into deterministic repair queue priority:
      - `0` = Existing file with HARD FAIL (qaScore < 75 / hard defect / corrupt / misaligned) — HIGHEST
      - `1` = Missing file (not yet translated)
      - `2` = Existing file with SOFT warnings only
      - `-1` = Valid & complete (skip!)
    """
    if not out_path.is_file():
        return 1
    try:
        with gzip.open(out_path, "rt", encoding="utf-8") as gz:
            doc = json.load(gz)
        basic_ok = (
            isinstance(doc, dict)
            and doc.get("id") == canon_id
            and doc.get("lang") == lang
            and isinstance(doc.get("paragraphs"), list)
            and len(doc["paragraphs"]) == expected_paras
        )
        if not basic_ok:
            return 0
        if retranslate_defects:
            has_def, is_hard, _reason = _classify_doc_defects(
                doc, record, lang=lang, min_qa_score=min_qa_score
            )
            if has_def:
                return 0 if is_hard else 2
        return -1
    except Exception:
        return 0


def is_existing_valid_output(
    out_path: pathlib.Path,
    canon_id: str,
    lang: str,
    expected_paras: int,
    *,
    record: dict[str, Any] | None = None,
    retranslate_defects: bool = False,
    min_qa_score: float = 99.0,
) -> bool:
    return (
        _classify_existing_output_priority(
            out_path,
            canon_id,
            lang,
            expected_paras,
            record=record,
            retranslate_defects=retranslate_defects,
            min_qa_score=min_qa_score,
        )
        == -1
    )


def strip_safe_markdown_on_clean_files(
    out_dir: pathlib.Path,
    records: list[dict[str, Any]],
    *,
    langs: list[str] | tuple[str, ...],
    min_qa_score: float = 99.0,
) -> int:
    """
    Fail-closed deterministic pre-cleaner (`--strip-safe-markdown-first`).
    Strips Markdown emphasis (`**`/`*`/`__`/`_`) ONLY on existing files that have ZERO
    non-markdown defects under BOTH inline QA (`strict_soft=True`) AND offline
    `verify_translations_qa.verify_single_translation`! NEVER touches files with any
    other defect and NEVER mutates `kind == 'd'` or passthrough paragraphs.
    """
    qa_verify_fn: Any = None
    try:
        scripts_dir = str(pathlib.Path(__file__).resolve().parents[1] / "scripts")
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import verify_translations_qa as qa_mod  # type: ignore[import-not-found]
        qa_verify_fn = getattr(qa_mod, "verify_single_translation", None)
    except Exception:
        qa_verify_fn = None

    cleaned_count = 0
    for rec in records:
        cid = rec["id"]
        col = rec["collection"]
        src_paras = rec.get("paragraphs") or []
        gatha_set = set(rec.get("gathaIndices") or [])
        pt_map = {int(k): str(v) for k, v in (rec.get("passthrough") or {}).items()}

        for lang in langs:
            fpath = out_dir / lang / col / f"{cid}.json.gz"
            if not fpath.is_file():
                continue
            try:
                with gzip.open(fpath, "rt", encoding="utf-8") as gz:
                    doc = json.load(gz)
            except Exception:
                continue
            if not isinstance(doc, dict) or doc.get("id") != cid or doc.get("lang") != lang:
                continue
            paras = doc.get("paragraphs")
            if not isinstance(paras, list) or len(paras) != len(src_paras):
                continue

            # Verify 1:1 kind & verbatim passthroughs BEFORE touching anything
            aligned_ok = True
            md_hits = 0
            new_title = str(doc.get("title") or "")
            new_byline = str(doc.get("byline") or "")
            if _has_markdown_emphasis(new_title):
                md_hits += 1
                new_title = _strip_markdown_emphasis(new_title)
            if _has_markdown_emphasis(new_byline):
                md_hits += 1
                new_byline = _strip_markdown_emphasis(new_byline)

            new_paras: list[list[str]] = []
            for idx, (item, (src_k, src_t)) in enumerate(zip(paras, src_paras)):
                if not isinstance(item, (list, tuple)) or len(item) != 2 or str(item[0]) != str(src_k):
                    aligned_ok = False
                    break
                k, t = str(item[0]), str(item[1])
                if k == "d":
                    if t != src_t:
                        aligned_ok = False
                        break
                    new_paras.append([k, t])
                    continue
                if idx in pt_map:
                    if pt_map[idx] in ("raw_latin_dharani", "unmarked_phonetic_dharani") and t.strip() != src_t.strip():
                        aligned_ok = False
                        break
                    new_paras.append([k, t])
                    continue
                if _has_markdown_emphasis(t):
                    md_hits += 1
                    new_paras.append([k, _strip_markdown_emphasis(t)])
                else:
                    new_paras.append([k, t])

            if not aligned_ok or md_hits == 0:
                continue

            cand_doc = dict(doc)
            cand_doc["title"] = new_title
            cand_doc["byline"] = new_byline
            cand_doc["paragraphs"] = new_paras

            # Gate A: Every non-passthrough unit + title/byline MUST pass strict inline QA AND zero doc defects
            gate_a_ok = True
            ok_t, _ = fast_inline_qa_check(rec.get("title") or "", new_title, lang=lang, kind="h", is_meta=True, strict_soft=True)
            if not ok_t:
                gate_a_ok = False
            if gate_a_ok and (rec.get("byline") or "").strip():
                ok_b, _ = fast_inline_qa_check(rec.get("byline") or "", new_byline, lang=lang, kind="h", is_meta=True, strict_soft=True)
                if not ok_b:
                    gate_a_ok = False
            if gate_a_ok:
                for idx, ((k, t), (_sk, src_t)) in enumerate(zip(new_paras, src_paras)):
                    if k == "d" or idx in pt_map:
                        continue
                    ok_p, _ = fast_inline_qa_check(
                        src_t, t, lang=lang, kind=k, is_meta=False, is_gatha=(idx in gatha_set), strict_soft=True
                    )
                    if not ok_p:
                        gate_a_ok = False
                        break
            if not gate_a_ok:
                continue
            has_def, _is_hard, _reason = _classify_doc_defects(cand_doc, rec, lang=lang, min_qa_score=0.0)
            if has_def:
                continue

            # Gate B: Offline `verify_translations_qa.verify_single_translation` MUST report PASS with 0 warnings/errors!
            new_score = 100.0
            if qa_verify_fn is not None:
                try:
                    qa_res = qa_verify_fn(
                        cand_doc,
                        rec,
                        expected_lang=lang,
                        expected_canon_id=cid,
                        expected_col=col,
                        min_score=min_qa_score,
                    )
                    if (
                        qa_res.get("status") != "PASS"
                        or qa_res.get("hardErrors")
                        or qa_res.get("warnings")
                        or float(qa_res.get("qaScore", 0.0)) < min_qa_score
                    ):
                        continue
                    new_score = float(qa_res["qaScore"])
                except Exception:
                    continue
            else:
                old_qs = doc.get("qaScore")
                if isinstance(old_qs, (int, float)) and not (
                    float(old_qs) >= 90.0 and float(old_qs) + min(10.0, 2.0 * md_hits) >= 99.9
                ):
                    continue

            cand_doc["qaScore"] = new_score
            _write_gzip_json_atomic(fpath, cand_doc)
            cleaned_count += 1
            print(
                f"  [markdown-cleaner] Cleaned {lang}/{cid} (md_hits={md_hits}, qaScore={new_score:.1f})",
                flush=True,
            )
    return cleaned_count


def _reassemble_sub_parts(parts: list[str], *, lang: str, is_gatha: bool) -> str:
    cleaned = [p.strip() for p in parts if p and p.strip()]
    if not cleaned:
        return ""
    if is_gatha:
        return "\n".join(cleaned)
    sep = "" if lang in NO_SPACE_JOIN_LANGS else " "
    return sep.join(cleaned)


def _build_prev_prose_map(record: dict[str, Any], tail_chars: int = 140) -> dict[int, str]:
    """Map each paragraph index to the trailing text of the most recent preceding prose paragraph."""
    paragraphs: list[list[str]] = record.get("paragraphs") or []
    passthrough = {int(k) for k in (record.get("passthrough") or {}).keys()}
    prev_map: dict[int, str] = {}
    last_txt = ""
    for i, (k, t) in enumerate(paragraphs):
        prev_map[i] = last_txt[-tail_chars:] if last_txt else ""
        if k != "d" and i not in passthrough and t.strip():
            last_txt = t.strip()
    return prev_map


def _extract_translation_units(record: dict[str, Any]) -> list[dict[str, Any]]:
    """
    Build deterministic per-unit list from `record['chunkPlan']` covering every
    non-passthrough paragraph (splitting long paras into sub-chunks seamlessly)
    with full inter-paragraph `prevContext` continuity and exact `startChar`/`endChar`/`fullParaChars` spans.
    """
    paragraphs: list[list[str]] = record["paragraphs"]
    gatha_set: set[int] = set(record.get("gathaIndices") or [])
    prev_prose_map = _build_prev_prose_map(record)
    units: list[dict[str, Any]] = []

    for ch in record["chunkPlan"]:
        mode = ch["mode"]
        if mode == "multi_para":
            for pidx in ch["paraIndices"]:
                kind, text = paragraphs[pidx]
                units.append(
                    {
                        "unitKey": f"p{pidx}",
                        "paraIndex": pidx,
                        "subIndex": 0,
                        "subTotal": 1,
                        "startChar": 0,
                        "endChar": len(text),
                        "fullParaChars": len(text),
                        "kind": kind,
                        "text": text,
                        "isGatha": pidx in gatha_set,
                        "prevContext": prev_prose_map.get(pidx, ""),
                    }
                )
        elif mode == "sub_para":
            pidx = ch["paraIndex"]
            kind, full_text = paragraphs[pidx]
            s_c = int(ch["startChar"])
            e_c = int(ch["endChar"])
            sub_text = full_text[s_c:e_c]
            sub_prev = ch.get("prevContextTail") or (prev_prose_map.get(pidx, "") if ch["subIndex"] == 0 else "")
            units.append(
                {
                    "unitKey": f"p{pidx}_s{ch['subIndex']}",
                    "paraIndex": pidx,
                    "subIndex": ch["subIndex"],
                    "subTotal": ch["subTotal"],
                    "startChar": s_c,
                    "endChar": e_c,
                    "fullParaChars": len(full_text),
                    "kind": kind,
                    "text": sub_text,
                    "isGatha": bool(ch.get("isGatha")) or (pidx in gatha_set),
                    "prevContext": sub_prev,
                }
            )
    return units


def _build_corrective_instruction(lang: str, reason: str) -> str:
    """Return a laser-targeted corrective instruction tailored to the exact QA rejection reason."""
    target_name = LANG_META[lang]["en_name"]
    if lang == "mn" and "mongolian" in reason:
        return "CRITICAL: Output MUST use modern CYRILLIC Mongolian (Монгол кирилл үсэг), NOT traditional vertical script."
    if "unsolicited_editorial_note" in reason or "editorial_note_in_title" in reason:
        if lang == "zh-modern":
            return "重要修正：严禁在经题、品题或署名后附加任何括号注释（如“（注：……）”或“[Note: ...]”）！只输出纯净的标题译文。"
        return f"CRITICAL: Do NOT append any editorial or translator notes (e.g. [Note: ...], (Note: ...)) to a title or heading. Output ONLY the clean {target_name} title itself."
    if "deprecated_tibetan_nfc" in reason:
        return "CRITICAL: Use standard decomposed Tibetan subjoined letters (གྷ/དྷ/བྷ/ཌྷ/ཛྷ), NEVER deprecated precomposed NFC codepoints."
    if "encoding_artifact" in reason or "cbeta_gaiji" in reason:
        return f"CRITICAL: Output clean UTF-8 {target_name} text with ZERO replacement characters (U+FFFD), private-use glyphs, or CBETA gaiji brackets."
    if "cjk_punct_in_non_cjk" in reason:
        return f"CRITICAL: Do NOT use Chinese punctuation or brackets (《》「」『』【】、。，；：) in {target_name}; use standard {target_name} punctuation only."
    if "repetition_loop" in reason:
        return f"CRITICAL: Previous output got stuck in a repetition loop. Write a concise, complete, non-repetitive {target_name} translation and stop cleanly at the end of the passage."
    if "cjk_leak" in reason:
        return f"CRITICAL: Do NOT leave ANY Chinese characters (even in parentheses) in the {target_name} output; translate or transliterate everything purely into {target_name}."
    if "stray_latin_in_nonlatin" in reason:
        return f"CRITICAL: Do NOT leave English or Latin words in the {target_name} output; render every single term strictly in native {target_name} Unicode script."
    if "foreign_script_contamination" in reason:
        return f"CRITICAL: Previous output contained corrupted foreign-script characters ({reason}). Write STRICTLY in clean, authentic {target_name} Unicode script ONLY."
    if "persian_letter_in_arabic" in reason:
        return "CRITICAL: Use pure Modern Standard Arabic letters ONLY; do NOT use Persian letters (ڤ/چ/پ/ژ/گ)."
    if "doctrinal_samaya_confusion" in reason:
        return f"CRITICAL: Distinguish '三昧耶' (samaya / sacred vow) from '三昧' (samādhi / meditative concentration) accurately in {target_name}."
    if "doctrinal_matrika_mistranslation" in reason:
        if lang == "zh-modern":
            return "重要修正：“母陀羅尼”应译为“佛母陀罗尼”，绝不可误译为“母亲陀罗尼”！"
        return "CRITICAL: Translate '母陀羅尼' as 'mātṛkā-dhāraṇī (matrix dhāraṇī)', NEVER 'mother's dhāraṇī'."
    if "prompt_meta_leak" in reason:
        return f"CRITICAL: Do NOT echo prompt instructions or words like 'academic title'. Output ONLY the pure {target_name} translation of the scripture text itself."
    if "flattened_gatha" in reason:
        if lang == "zh-modern":
            return "重要修正：本段是佛经偈颂（诗偈），必须使用换行符 \\n 将每一句诗偈独立分行，严禁压成一行！"
        return "CRITICAL: This passage is Buddhist verse (gāthā). You MUST separate each verse line with explicit newline characters (\\n); do NOT flatten verse into one line."
    if "abrahamic_term" in reason:
        return (
            f"CRITICAL: Do NOT use Abrahamic terms ({reason}) such as sin/sinner/soul/God/Sünde/Seele/péché/âme/pecado/alma/грех/душа/Помазання/الله/التكريس/خطيئة. "
            f"Use authentic Buddhist doctrinal terms in {target_name} (unwholesome karma, transgression, wrongdoer, sentient being, deva, abhiṣeka)."
        )
    if "dropped_inline_note" in reason:
        if lang == "zh-modern":
            return "重要修正：原文包含括号内的夹注/原注，必须完整译出并用“（原注：……）”保留，严禁丢弃任何一条原注！"
        return "CRITICAL: The source contains inline parenthetical note(s). You MUST translate and retain EVERY inline note inside parentheses (...) or [Note: ...]."
    if "zh_semiclassical_residue" in reason:
        return "重要修正：译文仍残留半文言词句（如“若有/云何/是故/如是/若复/当知/白佛言/何以故/咸皆/寻即/便得/此真言/悉皆/即入/身坏命终”等）！请彻底化为典雅晓畅的现代简体汉语白话文，严禁半文言直抄！"
    if "verbatim_classical_echo" in reason or "zh_trad_residue" in reason or "excessive_traditional_residue" in reason:
        return "重要修正：严禁照抄文言文或残留繁体字！必须彻底译为100%现代简体汉语白话文，自然流畅、零繁体字。"
    if "zh_short_ratio" in reason or "ratio_out_of_bounds" in reason:
        if lang == "zh-modern":
            return "重要修正：译文偏短或疑似省略/半文言直抄！请将原文每一分句与列举项彻底展开译为清晰完整的现代简体汉语白话文。"
        return "CRITICAL: Translate every clause completely without summarizing, omitting, or repeating."
    if "invalid_brahmic_seq" in reason:
        return f"CRITICAL: Previous output contained malformed Unicode combining sequences ({reason}). Output clean, properly ordered {target_name} Unicode text."
    if "meta_duplicate_token" in reason:
        return f"CRITICAL: Do NOT duplicate or stutter words in the title/byline ({reason}). Output one clean, concise {target_name} string."
    if "numeral_parity_error" in reason:
        return f"CRITICAL: Translate all numerals accurately ({reason}) — e.g. 42 (not 24/40/84), 108 (not 180/188), 1080 (not 1800/180), 1250 (not 1271/100250)."
    if "hi_sanskrit_drift" in reason:
        return "CRITICAL: Output MUST be modern HINDI (using Hindi grammar and verbs like है/हैं/था/करता है/होता है), NOT Classical Sanskrit (do NOT write अस्ति/सन्ति/आसन्/भवति/धारयति/तर्हि/तस्मिन् समये)."
    if "ne_sanskrit_drift" in reason:
        return "CRITICAL: Output MUST be modern NEPALI (using Nepali grammar and verbs like छ/छन्/गर्दछ/हुन्छ/थियो), NOT Classical Sanskrit (do NOT write अस्ति/सन्ति/आसन्/भवति/धारयति/तर्हि/तस्मिन् समये)."
    if "uk_missing_native_letters" in reason:
        return "CRITICAL: Output MUST be authentic UKRAINIAN (with Ukrainian grammar and letters і/ї/є/ґ), NOT Russian."
    if "ne_hindi_drift" in reason:
        return "CRITICAL: Output MUST be authentic NEPALI (using Nepali verbs/particles like छ/छन्/गर्ने/हुने/र/मा/लाई), NOT Hindi."
    if "hi_nepali_drift" in reason:
        return "CRITICAL: Output MUST be authentic HINDI (using Hindi verbs/particles like है/हैं/में/और/द्वारा/होता), NOT Nepali."
    if "en_missing_iast" in reason:
        return "CRITICAL: Include accurate academic IAST Sanskrit diacritics (e.g., Tathāgata, Śākyamuni, Avalokiteśvara, dhāraṇī, samādhi, stūpa, anuttara-samyak-saṃbodhi)."
    return f"Previous attempt failed ({reason}). Output ONLY clean, plain-text {target_name} translation."


def _score_soft_defects(
    src_text: str,
    trans_text: str,
    *,
    lang: str,
    kind: str,
    is_meta: bool,
    is_gatha: bool,
    first_reason: str = "",
) -> int:
    """
    Evaluate ALL soft excellence gates on a hard-valid candidate and return its cumulative
    weighted defect severity (lower is better) so retries select the cleanest candidate!
    """
    cleaned = (trans_text or "").strip()
    s_strip = (src_text or "").strip()
    out_cjk = len(CJK_RE.findall(cleaned))
    score = 0

    if lang in PURE_NON_LATIN_LANGS and not is_meta:
        if len(LATIN_RE.findall(s_strip)) == 0 and len(LATIN_RE.findall(cleaned)) >= 4:
            score += 35

    if is_gatha and not is_meta and kind == "t" and len(s_strip) >= 20:
        if "\n" not in cleaned:
            score += 25
        else:
            src_segs = len([seg for seg in re.split(r"[，。；！？、\s\n]+", s_strip) if len(CJK_RE.findall(seg)) >= 3])
            t_lines = len([ln for ln in cleaned.splitlines() if ln.strip()])
            if src_segs >= 6 and t_lines < max(2, src_segs // 3):
                score += 25

    if lang in ABRAHAMIC_PATTERNS and any(pat.search(cleaned) for pat in ABRAHAMIC_PATTERNS[lang]):
        score += 40
    if lang == "ar" and PERSIAN_IN_AR_RE.search(cleaned):
        score += 25
    if "三昧耶" in s_strip:
        low_c = cleaned.lower()
        if any(tok in low_c for tok in ("samādhi", "samadhi", "самадхи", "самадгі")) and not any(
            ok_tok in low_c for ok_tok in ("samaya", "самая")
        ):
            score += 35
    if "母陀羅尼" in s_strip and (
        (lang == "zh-modern" and "母亲陀罗尼" in cleaned)
        or (lang == "en" and re.search(r"mother['’]?s?\s+dh[āa]ra[ṇn][īi]", cleaned, re.I))
    ):
        score += 35

    src_notes = len(SUBSTANTIAL_INLINE_NOTE_RE.findall(s_strip)) if (not is_meta and kind == "t") else 0
    if src_notes >= 1 and len(_OUT_INLINE_NOTE_RE.findall(cleaned)) < src_notes:
        score += 18

    if lang == "zh-modern":
        if is_meta and out_cjk >= 4 and any(ch in TRADITIONAL_ONLY_CHARS for ch in cleaned):
            score += 20
        elif not is_meta and kind == "t":
            if out_cjk >= 25 and (sum(1 for ch in cleaned if ch in TRADITIONAL_ONLY_CHARS) / max(1, out_cjk) > 0.03):
                score += 20
            if len(s_strip) >= 60 and (len(cleaned) / max(1, len(s_strip)) < 0.96):
                score += 15
            if len(s_strip) >= 30:
                semi_hits = ZH_SEMICLASSICAL_MARKER_RE.findall(cleaned)
                if (len(s_strip) >= 45 and len(semi_hits) >= 2) or (len(s_strip) >= 30 and len(semi_hits) >= 3):
                    score += 22

    if lang == "uk" and not is_meta and len(CYRILLIC_RE.findall(cleaned)) >= 60 and not UK_SPECIFIC_RE.search(cleaned):
        score += 30
    elif lang == "ne" and not is_meta and len(DEVANAGARI_RE.findall(cleaned)) >= 80:
        hi_hits = HI_ONLY_RE.findall(cleaned)
        ne_stop_hits = NE_STOPWORDS_RE.findall(cleaned)
        if len(hi_hits) >= 2 and (not ne_stop_hits or len(hi_hits) > len(ne_stop_hits)):
            score += 30
    elif lang == "hi" and not is_meta and len(DEVANAGARI_RE.findall(cleaned)) >= 80:
        ne_hits = NE_ONLY_RE.findall(cleaned)
        hi_stop_hits = HI_STOPWORDS_RE.findall(cleaned)
        if len(ne_hits) >= 2 and (not hi_stop_hits or len(ne_hits) > len(hi_stop_hits)):
            score += 30
    elif lang == "en" and not is_meta and len(s_strip) >= 60 and MAJOR_INDIC_TERM_SRC_RE.search(s_strip) and not IAST_DIACRITIC_RE.search(cleaned):
        score += 8

    if score == 0 and first_reason.startswith("soft:"):
        score = 15
    return score


_ULTRA_HIGH_EXPANSION_LANGS: frozenset[str] = frozenset({"bo", "km", "lo", "my", "si"})
_ULTRA_HIGH_EXPANSION_SPLIT_CHARS = 340


def _split_lzh_text_two_halves(src_lzh: str) -> tuple[str, str] | None:
    """Split a long Classical Chinese paragraph near its midpoint on a clean sentence boundary (`。！？；`)."""
    n = len(src_lzh)
    if n < 120:
        return None
    mid = n // 2
    best_pos = -1
    best_dist = n
    for m in re.finditer(r"[。！？；][」』”）\"'’”]*", src_lzh):
        pos = m.end()
        if 40 <= pos <= n - 40:
            dist = abs(pos - mid)
            if dist < best_dist:
                best_dist = dist
                best_pos = pos
    if best_pos < 0:
        for m in re.finditer(r"[，、：]", src_lzh):
            pos = m.end()
            if 40 <= pos <= n - 40:
                dist = abs(pos - mid)
                if dist < best_dist:
                    best_dist = dist
                    best_pos = pos
    if best_pos < 0:
        return None
    left = src_lzh[:best_pos].strip()
    right = src_lzh[best_pos:].strip()
    if len(left) < 30 or len(right) < 30:
        return None
    return left, right


def translate_single_unit_with_retry(
    *,
    api_base: str,
    cfg: ModelStageConfig,
    lang: str,
    src_lzh: str,
    kind: str,
    is_gatha: bool,
    zh_modern_ref: str = "",
    en_anchor_ref: str = "",
    prev_context: str = "",
    is_meta: bool = False,
    max_retries: int = 4,
    context_card: dict[str, Any] | None = None,
    initial_reason: str = "",
    initial_fallback: str | None = None,
    _split_depth: int = 0,
) -> tuple[bool, str, str]:
    """
    Translate a single paragraph/sub-chunk/title/byline with publication-grade inline QA,
    dynamic `per_slot_ctx` clamping, `finish_reason=='length'` truncation rejection & auto-split,
    targeted corrective retry, and best-candidate defect-severity selection across retries
    (while remaining strictly fail-closed on hard errors).
    """
    # Proactively split long prose paragraphs on sentence boundaries for ultra-high-expansion scripts
    # (bo/km/lo/my/si consume 8-15 BPE tokens per CJK char in Qwen/Hy-MT3 tokenizers!)
    if (
        _split_depth < 2
        and not is_meta
        and kind == "t"
        and not is_gatha
        and lang in _ULTRA_HIGH_EXPANSION_LANGS
        and len(src_lzh) > _ULTRA_HIGH_EXPANSION_SPLIT_CHARS
    ):
        halves = _split_lzh_text_two_halves(src_lzh)
        if halves is not None:
            left_src, right_src = halves
            n_src = max(1, len(src_lzh))
            left_len = len(left_src)
            zh_left = _slice_ref_for_subchunk(zh_modern_ref, 0, 2, start_char=0, end_char=left_len, full_para_chars=n_src)
            zh_right = _slice_ref_for_subchunk(zh_modern_ref, 1, 2, start_char=left_len, end_char=n_src, full_para_chars=n_src)
            en_left = _slice_ref_for_subchunk(en_anchor_ref, 0, 2, start_char=0, end_char=left_len, full_para_chars=n_src)
            en_right = _slice_ref_for_subchunk(en_anchor_ref, 1, 2, start_char=left_len, end_char=n_src, full_para_chars=n_src)
            ok1, out1, err1 = translate_single_unit_with_retry(
                api_base=api_base,
                cfg=cfg,
                lang=lang,
                src_lzh=left_src,
                kind=kind,
                is_gatha=is_gatha,
                zh_modern_ref=zh_left,
                en_anchor_ref=en_left,
                prev_context=prev_context,
                is_meta=False,
                max_retries=max_retries,
                context_card=context_card,
                _split_depth=_split_depth + 1,
            )
            if ok1:
                ok2, out2, err2 = translate_single_unit_with_retry(
                    api_base=api_base,
                    cfg=cfg,
                    lang=lang,
                    src_lzh=right_src,
                    kind=kind,
                    is_gatha=is_gatha,
                    zh_modern_ref=zh_right,
                    en_anchor_ref=en_right,
                    prev_context=left_src[-120:],
                    is_meta=False,
                    max_retries=max_retries,
                    context_card=context_card,
                    _split_depth=_split_depth + 1,
                )
                if ok2:
                    sep = "" if lang in NO_SPACE_JOIN_LANGS else " "
                    combined = f"{out1.rstrip()}{sep}{out2.lstrip()}".strip()
                    comb_ok, _comb_err = fast_inline_qa_check(
                        src_lzh, combined, lang=lang, kind=kind, is_meta=False, is_gatha=is_gatha, strict_soft=False
                    )
                    if comb_ok:
                        return True, combined, ""

    corrective = _build_corrective_instruction(lang, initial_reason) if initial_reason else ""
    last_err = initial_reason or "unknown"
    best_hard_valid: str | None = None
    best_hard_severity: int = 10**9
    if initial_fallback and initial_reason.startswith("soft:"):
        best_hard_valid = initial_fallback
        best_hard_severity = _score_soft_defects(
            src_lzh,
            initial_fallback,
            lang=lang,
            kind=kind,
            is_meta=is_meta,
            is_gatha=is_gatha,
            first_reason=initial_reason,
        )

    # Tightened max_tok on titles/headings; expanded headroom for BPE-inflated Brahmic/Tibetan scripts
    if is_meta or kind == "h":
        max_tok = min(480, max(96, int(len(src_lzh) * 7.0) + 64))
    elif lang in _ULTRA_HIGH_EXPANSION_LANGS:
        max_tok = min(4600, max(512, int(len(src_lzh) * 12.0) + 320))
    elif lang in HIGH_EXPANSION_OUTPUT_LANGS:
        max_tok = min(3800, max(384, int(len(src_lzh) * 8.0) + 240))
    else:
        max_tok = min(3200, max(256, int(len(src_lzh) * 4.8) + 180))

    use_mitra = lang == "en" or "mitra" in cfg.model_label.lower()

    for attempt in range(max_retries):
        temp = min(0.45, cfg.temperature + attempt * 0.08)
        rep_pen = min(1.22, cfg.repeat_penalty + (0.06 * attempt if "repetition_loop" in last_err else 0.0))
        if lang == "zh-modern":
            msgs = build_zh_modern_single_messages(
                src_text=src_lzh,
                kind=kind,
                is_gatha=is_gatha,
                prev_context=prev_context,
                corrective_note=corrective,
                context_card=context_card,
            )
        elif use_mitra:
            msgs = build_mitra_messages(
                target_lang=lang,
                src_text=src_lzh,
                kind=kind,
                is_gatha=is_gatha,
                prev_context=prev_context,
                corrective_note=corrective,
                context_card=context_card,
            )
        else:
            msgs = build_world_lang_messages(
                lang=lang,
                src_lzh=src_lzh,
                zh_modern=zh_modern_ref,
                en_anchor=en_anchor_ref,
                kind=kind,
                is_gatha=is_gatha,
                no_system_role=cfg.no_system_role,
                prev_context=prev_context,
                corrective_note=corrective,
                context_card=context_card,
                per_slot_ctx=cfg.per_slot_ctx,
            )

        est_in = sum(_estimate_prompt_tokens(m.get("content", "")) for m in msgs) + 64
        ctx_headroom = max(96 if (is_meta or kind == "h") else 256, cfg.per_slot_ctx - est_in)
        req_max_tok = min(max_tok, ctx_headroom)

        try:
            raw = call_chat_completion(
                api_base=api_base,
                model_alias=cfg.model_label,
                messages=msgs,
                thinking_mode=cfg.thinking_mode,
                temperature=temp,
                top_p=cfg.top_p,
                repeat_penalty=rep_pen,
                max_tokens=req_max_tok,
                raise_on_length=True,
            )
            cleaned = sanitize_model_output(raw, lang=lang)
            ok_strict, reason = fast_inline_qa_check(
                src_lzh,
                cleaned,
                lang=lang,
                kind=kind,
                is_meta=is_meta,
                is_gatha=is_gatha,
                strict_soft=True,
            )
            if ok_strict:
                return True, cleaned, ""

            if reason.startswith("soft:"):
                # Passed ALL hard fail-closed invariants; keep lowest-severity candidate across retries!
                sev = _score_soft_defects(
                    src_lzh,
                    cleaned,
                    lang=lang,
                    kind=kind,
                    is_meta=is_meta,
                    is_gatha=is_gatha,
                    first_reason=reason,
                )
                if best_hard_valid is None or sev < best_hard_severity:
                    best_hard_valid = cleaned
                    best_hard_severity = sev
            last_err = reason
            corrective = _build_corrective_instruction(lang, reason)
        except CompletionTruncatedError as exc:
            last_err = f"finish_reason_length:max_tok={exc.max_tokens}"
            # Escalate max_tok up to slot headroom; if already near ceiling, split source paragraph cleanly
            if max_tok < ctx_headroom:
                max_tok = min(ctx_headroom, int(max_tok * 1.6) + 256)
                continue
            if _split_depth < 2 and not is_meta and kind == "t" and not is_gatha:
                halves = _split_lzh_text_two_halves(src_lzh)
                if halves is not None:
                    left_src, right_src = halves
                    n_src = max(1, len(src_lzh))
                    left_len = len(left_src)
                    zh_left = _slice_ref_for_subchunk(zh_modern_ref, 0, 2, start_char=0, end_char=left_len, full_para_chars=n_src)
                    zh_right = _slice_ref_for_subchunk(zh_modern_ref, 1, 2, start_char=left_len, end_char=n_src, full_para_chars=n_src)
                    en_left = _slice_ref_for_subchunk(en_anchor_ref, 0, 2, start_char=0, end_char=left_len, full_para_chars=n_src)
                    en_right = _slice_ref_for_subchunk(en_anchor_ref, 1, 2, start_char=left_len, end_char=n_src, full_para_chars=n_src)
                    ok1, out1, _ = translate_single_unit_with_retry(
                        api_base=api_base,
                        cfg=cfg,
                        lang=lang,
                        src_lzh=left_src,
                        kind=kind,
                        is_gatha=is_gatha,
                        zh_modern_ref=zh_left,
                        en_anchor_ref=en_left,
                        prev_context=prev_context,
                        is_meta=False,
                        max_retries=max(2, max_retries - 1),
                        context_card=context_card,
                        _split_depth=_split_depth + 1,
                    )
                    if ok1:
                        ok2, out2, _ = translate_single_unit_with_retry(
                            api_base=api_base,
                            cfg=cfg,
                            lang=lang,
                            src_lzh=right_src,
                            kind=kind,
                            is_gatha=is_gatha,
                            zh_modern_ref=zh_right,
                            en_anchor_ref=en_right,
                            prev_context=left_src[-120:],
                            is_meta=False,
                            max_retries=max(2, max_retries - 1),
                            context_card=context_card,
                            _split_depth=_split_depth + 1,
                        )
                        if ok2:
                            sep = "" if lang in NO_SPACE_JOIN_LANGS else " "
                            combined = f"{out1.rstrip()}{sep}{out2.lstrip()}".strip()
                            comb_ok, comb_err = fast_inline_qa_check(
                                src_lzh, combined, lang=lang, kind=kind, is_meta=False, is_gatha=is_gatha, strict_soft=False
                            )
                            if comb_ok:
                                return True, combined, ""
                            last_err = f"split_reassembly_qa_failed:{comb_err}"
            corrective = _build_corrective_instruction(lang, "abrupt_truncation")
        except Exception as exc:
            last_err = f"http_err:{type(exc).__name__}:{exc}"
            time.sleep(0.5 * (attempt + 1))

    if best_hard_valid is not None:
        return True, best_hard_valid, ""
    return False, "", last_err


_REF_SENTENCE_BOUNDARY_CHARS: frozenset[str] = frozenset("。！？.!?\n।།")
_REF_CLAUSE_BOUNDARY_CHARS: frozenset[str] = frozenset("，、；：,;:")
_REF_CLOSING_CHARS: frozenset[str] = frozenset("”’」』）)\"'")


def _is_word_char(ch: str) -> bool:
    if ch in ("་", "༌"):
        return False
    if CJK_RE.match(ch):
        return False
    return ch.isalnum() or unicodedata.category(ch).startswith("M")


def _snap_word_start_backward(text: str, pos: int) -> int:
    n = len(text)
    j = max(0, min(pos, n))
    if j < n:
        while j > 0 and _is_word_char(text[j]) and _is_word_char(text[j - 1]):
            j -= 1
    return j


def _snap_word_end_forward(text: str, pos: int) -> int:
    n = len(text)
    j = max(0, min(pos, n))
    while j < n and j > 0 and _is_word_char(text[j]) and _is_word_char(text[j - 1]):
        j += 1
    return j


def _snap_ref_start(text: str, pos: int) -> int:
    n = len(text)
    if pos <= 0:
        return 0
    if pos >= n:
        return n
    # 1. Search backward up to 120 chars for sentence/newline boundary
    lo = max(0, pos - 120)
    for i in range(pos - 1, lo - 1, -1):
        if text[i] in _REF_SENTENCE_BOUNDARY_CHARS:
            j = i + 1
            while j < n and (text[j] in _REF_CLOSING_CHARS or text[j].isspace()):
                j += 1
            if j < n:
                return j
    # 2. Search forward up to 40 chars for sentence/newline boundary (NEVER accept terminal j >= n!)
    hi = min(n, pos + 40)
    for i in range(pos, hi):
        if text[i] in _REF_SENTENCE_BOUNDARY_CHARS:
            j = i + 1
            while j < n and (text[j] in _REF_CLOSING_CHARS or text[j].isspace()):
                j += 1
            if j < n:
                return j
    # 3. Search backward for clause boundary
    for i in range(pos - 1, lo - 1, -1):
        if text[i] in _REF_CLAUSE_BOUNDARY_CHARS:
            j = i + 1
            while j < n and text[j].isspace():
                j += 1
            if j < n:
                return j
    # 4. Search backward for whitespace / Tibetan tsheg / non-CJK word start (never chop mid-word/mid-syllable!)
    for i in range(pos, lo, -1):
        if text[i - 1].isspace() or text[i - 1] in ("་", "༌"):
            return i
    return _snap_word_start_backward(text, pos)


def _snap_ref_end(text: str, pos: int) -> int:
    n = len(text)
    if pos >= n:
        return n
    if pos <= 0:
        return 0
    # 1. Search forward up to 120 chars for sentence/newline boundary
    hi = min(n, pos + 120)
    for i in range(pos, hi):
        if text[i] in _REF_SENTENCE_BOUNDARY_CHARS:
            j = i + 1
            while j < n and text[j] in _REF_CLOSING_CHARS:
                j += 1
            return min(n, j)
    # 2. Search backward up to 40 chars for sentence/newline boundary
    lo = max(0, pos - 40)
    for i in range(pos - 1, lo - 1, -1):
        if text[i] in _REF_SENTENCE_BOUNDARY_CHARS:
            j = i + 1
            while j < n and text[j] in _REF_CLOSING_CHARS:
                j += 1
            return min(n, j)
    # 3. Search forward for clause boundary
    for i in range(pos, hi):
        if text[i] in _REF_CLAUSE_BOUNDARY_CHARS:
            return i + 1
    # 4. Search forward for whitespace / Tibetan tsheg / non-CJK word end (never chop mid-word/mid-syllable!)
    for i in range(pos, hi):
        if text[i].isspace() or text[i] in ("་", "༌"):
            return i
    return _snap_word_end_forward(text, pos)


def _slice_ref_for_subchunk(
    ref_full: str,
    sub_index: int,
    sub_total: int,
    *,
    start_char: int | None = None,
    end_char: int | None = None,
    full_para_chars: int | None = None,
) -> str:
    """
    Proportional sentence/newline-snapped reference slice when a giant paragraph was split into
    sub-chunks, aligned by exact source `startChar/endChar/fullParaChars` ratios with zero
    mid-word chops and backward-compatible uniform fallback.
    """
    if not ref_full or sub_total <= 1:
        return ref_full
    n = len(ref_full)
    if start_char is not None and end_char is not None and full_para_chars and full_para_chars > 0:
        r_start = max(0.0, min(1.0, start_char / full_para_chars))
        r_end = max(r_start, min(1.0, end_char / full_para_chars))
    else:
        r_start = max(0.0, min(1.0, sub_index / sub_total))
        r_end = max(r_start, min(1.0, (sub_index + 1) / sub_total))

    raw_s = int(round(n * r_start))
    raw_e = int(round(n * r_end))
    margin = min(80, max(24, int(n * 0.03)))

    s = 0 if r_start <= 0.0 else _snap_ref_start(ref_full, max(0, raw_s - margin))
    e = n if r_end >= 1.0 else _snap_ref_end(ref_full, min(n, raw_e + margin))
    if e <= s:
        s = _snap_word_start_backward(ref_full, raw_s)
        e = _snap_word_end_forward(ref_full, max(s, raw_e))
        if e <= s and s < n:
            e = _snap_word_end_forward(ref_full, min(n, s + 1))
    return ref_full[s:e].strip()


def _clean_dharani_for_hash(zh_dharani: str) -> str:
    stripped = re.sub(r"[(\（][^()（）]{0,16}[)\）]", "", zh_dharani or "")
    return re.sub(r"\s+", "", stripped).strip()


def _dharani_content_hash(zh_dharani: str) -> str:
    clean = _clean_dharani_for_hash(zh_dharani)
    return hashlib.sha256((clean or (zh_dharani or "")).encode("utf-8")).hexdigest()[:24]


class DharaniReconstructCache:
    """
    Thread-safe in-memory + content-hash (`sha256(clean_zh)`) deduplicated cache for LLM
    provisional Sanskrit IAST dhāraṇī reconstructions:
      - Cross-sutra deduplication via `sha256:<24-hex>` keys (ignoring minor `(一)` note differences)
      - Backward-compatible legacy `f"{canon_id}:{sha256[:16]}"` lookup & in-memory aliasing
      - Single-flight `_inflight` coordination prevents duplicate concurrent LLM calls
      - Periodic & forced atomic `.tmp` + `os.replace` disk flushes
    """

    def __init__(
        self,
        cache_path: pathlib.Path,
        lock: threading.Lock,
        *,
        flush_every: int = 10,
        flush_interval_sec: float = 30.0,
    ) -> None:
        self.cache_path = cache_path
        self._lock = lock
        self._flush_every = max(1, flush_every)
        self._flush_interval_sec = flush_interval_sec
        self._mem: dict[str, str] = {}
        self._dirty: int = 0
        self._last_flush: float = time.time()
        self._inflight: dict[str, threading.Event] = {}
        self._load()

    def _load(self) -> None:
        with self._lock:
            if self.cache_path.is_file():
                try:
                    raw = json.loads(self.cache_path.read_text(encoding="utf-8"))
                    if isinstance(raw, dict):
                        self._mem = {str(k): str(v) for k, v in raw.items()}
                except Exception:
                    self._mem = {}

    def _keys(self, canon_id: str, zh_dharani: str) -> tuple[str, str]:
        ckey = f"sha256:{_dharani_content_hash(zh_dharani)}"
        lkey = f"{canon_id}:{hashlib.sha256((zh_dharani or '').encode('utf-8')).hexdigest()[:16]}"
        return ckey, lkey

    def get(self, canon_id: str, zh_dharani: str) -> str | None:
        ckey, lkey = self._keys(canon_id, zh_dharani)
        with self._lock:
            if ckey in self._mem:
                return self._mem[ckey]
            if lkey in self._mem:
                val = self._mem[lkey]
                self._mem[ckey] = val
                return val
            return None

    def cached_only_lookup(self, canon_id: str, zh_dharani: str) -> str:
        hit = self.get(canon_id, zh_dharani)
        return hit if hit is not None else ""

    def set(self, zh_dharani: str, iast: str) -> None:
        ckey = f"sha256:{_dharani_content_hash(zh_dharani)}"
        should_flush = False
        with self._lock:
            self._mem[ckey] = iast
            self._dirty += 1
            if self._dirty >= self._flush_every or (time.time() - self._last_flush) >= self._flush_interval_sec:
                should_flush = True
        if should_flush:
            self.flush(force=True)

    def acquire_or_wait(self, canon_id: str, zh_dharani: str) -> tuple[str | None, str | None]:
        """Single-flight helper: returns `(cached_val, None)` if hit/waited, or `(None, ckey)` if caller must compute."""
        ckey, lkey = self._keys(canon_id, zh_dharani)
        while True:
            with self._lock:
                if ckey in self._mem:
                    return self._mem[ckey], None
                if lkey in self._mem:
                    val = self._mem[lkey]
                    self._mem[ckey] = val
                    return val, None
                ev = self._inflight.get(ckey)
                if ev is None:
                    self._inflight[ckey] = threading.Event()
                    return None, ckey
            ev.wait(timeout=180.0)

    def finish_inflight(self, ckey: str, zh_dharani: str, result: str | None) -> None:
        should_flush = False
        with self._lock:
            if result is not None:
                self._mem[ckey] = result
                self._dirty += 1
                if self._dirty >= self._flush_every or (time.time() - self._last_flush) >= self._flush_interval_sec:
                    should_flush = True
            ev = self._inflight.pop(ckey, None)
            if ev is not None:
                ev.set()
        if should_flush:
            self.flush(force=True)

    def flush(self, force: bool = False) -> None:
        with self._lock:
            if not force and self._dirty == 0:
                return
            if self._dirty == 0 and self.cache_path.is_file():
                return
            snapshot = dict(self._mem)
            self._dirty = 0
            self._last_flush = time.time()
            self.cache_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.cache_path.with_name(f".{self.cache_path.name}.tmp.{os.getpid()}.{threading.get_ident()}")
            try:
                tmp.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(tmp, self.cache_path)
            finally:
                if tmp.exists():
                    try:
                        tmp.unlink()
                    except OSError:
                        pass


def _make_llm_dharani_reconstructor(
    *,
    api_base: str,
    cfg: ModelStageConfig,
    cache_path: pathlib.Path,
    cache_lock: threading.Lock,
    cache: DharaniReconstructCache | None = None,
) -> Any:
    """Thread-safe content-hash deduplicated LLM provisional Sanskrit IAST reconstructor."""
    shared_cache = cache if cache is not None else DharaniReconstructCache(cache_path, cache_lock)

    def _reconstruct(canon_id: str, zh_dharani: str) -> str:
        cached, inflight_key = shared_cache.acquire_or_wait(canon_id, zh_dharani)
        if cached is not None:
            return cached
        assert inflight_key is not None
        cleaned: str | None = None
        try:
            prompt = (
                "You are a Buddhist Sanskrit philologist specializing in Tang-dynasty Chinese phonetic transliterations "
                "of Sanskrit dhāraṇīs (Amoghavajra / Xuanzang / Śikṣānanda / Bodhiruci systems).\n"
                "Reconstruct the standard Sanskrit IAST transcription corresponding to the following Classical Chinese phonetic dhāraṇī. "
                "Output ONLY the clean Sanskrit IAST string (with proper diacritics ā ī ū ṛ ṅ ñ ṭ ḍ ṇ ś ṣ ṃ ḥ), "
                "with zero Chinese characters, zero numbering, zero markdown, and zero explanation:\n\n"
                f"{zh_dharani[:1500]}"
            )
            est_in = _estimate_prompt_tokens(prompt) + 64
            req_tok = min(1200, max(128, min(len(zh_dharani) * 4, cfg.per_slot_ctx - est_in)))
            raw = call_chat_completion(
                api_base=api_base,
                model_alias=cfg.model_label,
                messages=[{"role": "user", "content": prompt}],
                thinking_mode=cfg.thinking_mode,
                temperature=0.1,
                top_p=0.85,
                repeat_penalty=1.03,
                max_tokens=req_tok,
                timeout_sec=120.0,
            )
            cleaned = sanitize_model_output(raw, lang="en")
            return cleaned
        except Exception:
            return ""
        finally:
            shared_cache.finish_inflight(inflight_key, zh_dharani, cleaned)

    _reconstruct.cache = shared_cache  # type: ignore[attr-defined]
    _reconstruct.flush = shared_cache.flush  # type: ignore[attr-defined]
    return _reconstruct


def _make_unmarked_dharani_fn(record: dict[str, Any] | None) -> Any:
    """
    Build O(1) predicate matching BOTH `unmarked_phonetic_dharani` AND `raw_latin_dharani`
    paragraphs (Contract 2 parity), falling back to `prepare_translation_corpus` if `record` is absent.
    """
    if record is not None:
        pt_map = record.get("passthrough") or {}
        paras = record.get("paragraphs") or []
        unmarked_texts = frozenset(
            paras[int(k)][1]
            for k, reason in pt_map.items()
            if reason in ("unmarked_phonetic_dharani", "raw_latin_dharani") and 0 <= int(k) < len(paras)
        )
        if not unmarked_texts:
            return None
        return lambda t: t in unmarked_texts
    try:
        scripts_dir = str(pathlib.Path(__file__).resolve().parents[1] / "scripts")
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import prepare_translation_corpus as ptc  # type: ignore[import-not-found]
        return lambda t: ptc.is_verbatim_passthrough_paragraph("t", t)[1] in (
            "unmarked_phonetic_dharani",
            "raw_latin_dharani",
        )
    except Exception:
        return None


def _load_dharani_phonetics_module() -> Any:
    colab_dir = str(pathlib.Path(__file__).resolve().parent)
    if colab_dir not in sys.path:
        sys.path.insert(0, colab_dir)
    import dharani_phonetics as dp  # type: ignore[import-not-found]
    return dp


def _unit_src_sha(text: str) -> str:
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:16]


def _partial_checkpoint_path(checkpoint_dir: pathlib.Path, lang: str, canon_id: str) -> pathlib.Path:
    return checkpoint_dir / lang / f"{canon_id}.jsonl"


def _load_partial_checkpoint(
    checkpoint_dir: pathlib.Path | None,
    lang: str,
    canon_id: str,
    expected_unit_shas: dict[str, str],
    expected_meta_shas: dict[str, str],
) -> tuple[dict[str, str], dict[str, str]]:
    """Load valid intra-sutra checkpointed units/meta, tolerating truncated final lines and rejecting stale `srcSha`."""
    restored_units: dict[str, str] = {}
    restored_meta: dict[str, str] = {}
    if checkpoint_dir is None:
        return restored_units, restored_meta
    ckpt_path = _partial_checkpoint_path(checkpoint_dir, lang, canon_id)
    if not ckpt_path.is_file():
        return restored_units, restored_meta
    try:
        with ckpt_path.open("r", encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(rec, dict):
                    continue
                rtype = rec.get("type")
                key = str(rec.get("key") or "")
                txt = rec.get("text")
                sha = str(rec.get("srcSha") or "")
                if not isinstance(txt, str) or not txt.strip():
                    continue
                if rtype == "unit" and key in expected_unit_shas and sha == expected_unit_shas[key]:
                    restored_units[key] = txt
                elif rtype == "meta" and key in expected_meta_shas and sha == expected_meta_shas[key]:
                    restored_meta[key] = txt
    except Exception:
        pass
    return restored_units, restored_meta


def _flush_partial_checkpoint(
    ckpt_path: pathlib.Path | None,
    pending_rows: list[dict[str, Any]],
    lock: threading.Lock,
) -> None:
    if ckpt_path is None:
        return
    with lock:
        if not pending_rows:
            return
        rows = list(pending_rows)
        pending_rows.clear()
        ckpt_path.parent.mkdir(parents=True, exist_ok=True)
        needs_leading_nl = False
        if ckpt_path.is_file() and ckpt_path.stat().st_size > 0:
            with ckpt_path.open("rb") as rfh:
                rfh.seek(-1, os.SEEK_END)
                needs_leading_nl = rfh.read(1) != b"\n"
        with ckpt_path.open("a", encoding="utf-8") as fh:
            if needs_leading_nl:
                fh.write("\n")
            for row in rows:
                fh.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
            fh.flush()


def _clear_partial_checkpoint(checkpoint_dir: pathlib.Path | None, lang: str, canon_id: str) -> None:
    if checkpoint_dir is None:
        return
    ckpt_path = _partial_checkpoint_path(checkpoint_dir, lang, canon_id)
    try:
        ckpt_path.unlink(missing_ok=True)
    except OSError:
        pass


def translate_scripture(
    *,
    record: dict[str, Any],
    lang: str,
    api_base: str,
    cfg: ModelStageConfig,
    max_workers: int,
    zh_modern_doc: dict[str, Any] | None = None,
    en_doc: dict[str, Any] | None = None,
    context_card: dict[str, Any] | None = None,
    sanskrit_index: dict[str, Any] | None = None,
    llm_reconstruct_fn: Any = None,
    checkpoint_dir: pathlib.Path | None = None,
    checkpoint_every: int = 25,
    deadline: float | None = None,
    cleanup_checkpoint: bool = True,
) -> tuple[bool, dict[str, Any] | None, str]:
    """
    Translate one full CBETA scripture into `lang`, preserving 100% verbatim passthroughs
    (including every `kind === 'd'` dhāraṇī) and exact 1:1 `paraIndex` alignment, with
    intra-sutra `.partial/<lang>/<id>.jsonl` checkpointing every `checkpoint_every` units.
    """
    canon_id = record["id"]
    paragraphs: list[list[str]] = record["paragraphs"]
    passthrough_map: dict[int, str] = {int(k): v for k, v in (record.get("passthrough") or {}).items()}
    gatha_set: set[int] = set(record.get("gathaIndices") or [])
    prev_prose_map = _build_prev_prose_map(record)
    units = _extract_translation_units(record)

    zh_paras = zh_modern_doc.get("paragraphs") if zh_modern_doc else None
    en_paras = en_doc.get("paragraphs") if en_doc else None

    expected_unit_shas = {u["unitKey"]: _unit_src_sha(u["text"]) for u in units}
    expected_meta_shas = {
        "title": _unit_src_sha(record["title"]),
        "byline": _unit_src_sha(record.get("byline") or ""),
    }
    restored_units, restored_meta = _load_partial_checkpoint(
        checkpoint_dir, lang, canon_id, expected_unit_shas, expected_meta_shas
    )

    translated_units: dict[str, str] = dict(restored_units)
    meta_results: dict[str, str] = dict(restored_meta)
    errors: list[str] = []

    ckpt_path = _partial_checkpoint_path(checkpoint_dir, lang, canon_id) if checkpoint_dir is not None else None
    ckpt_lock = threading.Lock()
    ckpt_buf: list[dict[str, Any]] = []
    ckpt_every = max(1, checkpoint_every)

    def _record_ckpt(rtype: str, key: str, text: str, src_sha: str) -> None:
        if ckpt_path is None:
            return
        should_flush = False
        with ckpt_lock:
            ckpt_buf.append(
                {"type": rtype, "key": key, "text": text, "srcSha": src_sha, "model": cfg.model_label}
            )
            if len(ckpt_buf) >= ckpt_every:
                should_flush = True
        if should_flush:
            _flush_partial_checkpoint(ckpt_path, ckpt_buf, ckpt_lock)

    try:
        # ── Track 1 (`zh-modern`): Fast JSON-batched prose + Direct Single-Unit Gāthās ──
        if lang == "zh-modern":
            chunks = record["chunkPlan"]
            chunk_jobs: list[tuple[int, dict[str, Any]]] = list(enumerate(chunks))

            def _run_zh_chunk(job_idx: int, ch: dict[str, Any]) -> tuple[dict[str, str], dict[str, str], list[str]]:
                local_units: dict[str, str] = {}
                local_meta: dict[str, str] = {}
                local_errs: list[str] = []
                if deadline is not None and time.time() >= deadline:
                    return local_units, local_meta, ["deadline_exceeded"]
                translate_meta = job_idx == 0 and (
                    "title" not in restored_meta
                    or (bool((record.get("byline") or "").strip()) and "byline" not in restored_meta)
                )

                if ch["mode"] == "multi_para":
                    para_indices = ch["paraIndices"]
                    items = [
                        {
                            "key": f"p{pidx}",
                            "kind": paragraphs[pidx][0],
                            "isGatha": pidx in gatha_set,
                            "text": paragraphs[pidx][1],
                            "prevContext": prev_prose_map.get(pidx, ""),
                        }
                        for pidx in para_indices
                    ]
                    prev_ctx = prev_prose_map.get(para_indices[0], "") if para_indices else ""
                else:
                    pidx = ch["paraIndex"]
                    sub_text = paragraphs[pidx][1][ch["startChar"] : ch["endChar"]]
                    sub_prev = ch.get("prevContextTail") or (prev_prose_map.get(pidx, "") if ch["subIndex"] == 0 else "")
                    items = [
                        {
                            "key": f"p{pidx}_s{ch['subIndex']}",
                            "kind": paragraphs[pidx][0],
                            "isGatha": bool(ch.get("isGatha")) or (pidx in gatha_set),
                            "text": sub_text,
                            "prevContext": sub_prev,
                        }
                    ]
                    prev_ctx = sub_prev

                # Skip units already cleanly restored from intra-sutra checkpoint
                pending_items = [it for it in items if it["key"] not in restored_units]
                # F08: Route `isGatha=True` directly to single-unit mode (eliminates JSON `\n` escaping failures!)
                batch_items = [it for it in pending_items if not it["isGatha"]]
                gatha_items = [it for it in pending_items if it["isGatha"]]

                parsed_map: dict[str, str] = {}
                batch_title_cand = ""
                batch_byline_cand = ""
                if batch_items:
                    wire_items = [
                        {"key": it["key"], "kind": it["kind"], "isGatha": False, "text": it["text"]}
                        for it in batch_items
                    ]
                    src_chars = sum(len(it["text"]) for it in batch_items)
                    msgs = build_zh_modern_messages(
                        scripture_id=canon_id,
                        title=record["title"],
                        byline=record.get("byline") or "",
                        items=wire_items,
                        translate_meta=translate_meta,
                        prev_context=prev_ctx,
                        context_card=context_card,
                    )
                    est_in = sum(_estimate_prompt_tokens(m.get("content", "")) for m in msgs) + 64
                    max_tok = min(4096, max(512, int(src_chars * 3.2) + 500))
                    req_max_tok = min(max_tok, max(256, cfg.per_slot_ctx - est_in))
                    try:
                        raw = call_chat_completion(
                            api_base=api_base,
                            model_alias=cfg.model_label,
                            messages=msgs,
                            thinking_mode=cfg.thinking_mode,
                            temperature=cfg.temperature,
                            top_p=cfg.top_p,
                            repeat_penalty=cfg.repeat_penalty,
                            max_tokens=req_max_tok,
                        )
                        obj = parse_json_object_tolerant(raw)
                        if obj and isinstance(obj.get("translations"), dict):
                            for k, v in obj["translations"].items():
                                if isinstance(v, str):
                                    parsed_map[str(k)] = sanitize_model_output(v, lang="zh-modern")
                            if translate_meta:
                                if isinstance(obj.get("title"), str) and obj["title"].strip():
                                    batch_title_cand = sanitize_model_output(obj["title"], lang="zh-modern")
                                if isinstance(obj.get("byline"), str) and obj["byline"].strip():
                                    batch_byline_cand = sanitize_model_output(obj["byline"], lang="zh-modern")
                    except Exception:
                        pass

                # Validate EVERY batch prose item with strict inline QA; forward `_reason` & soft fallback into retry!
                for it in batch_items:
                    if deadline is not None and time.time() >= deadline:
                        local_errs.append(f"{it['key']}:deadline_exceeded")
                        break
                    k = it["key"]
                    cand = parsed_map.get(k, "")
                    ok, _reason = fast_inline_qa_check(
                        it["text"],
                        cand,
                        lang="zh-modern",
                        kind=it["kind"],
                        is_gatha=False,
                        strict_soft=True,
                    )
                    if ok:
                        local_units[k] = cand
                        _record_ckpt("unit", k, cand, expected_unit_shas[k])
                    else:
                        ok2, cand2, err2 = translate_single_unit_with_retry(
                            api_base=api_base,
                            cfg=cfg,
                            lang="zh-modern",
                            src_lzh=it["text"],
                            kind=it["kind"],
                            is_gatha=False,
                            prev_context=it["prevContext"],
                            context_card=context_card,
                            initial_reason=(_reason if cand else ""),
                            initial_fallback=(cand if cand and _reason.startswith("soft:") else None),
                        )
                        if ok2:
                            local_units[k] = cand2
                            _record_ckpt("unit", k, cand2, expected_unit_shas[k])
                        else:
                            local_errs.append(f"{k}:{err2}")

                # Direct single-unit translation for all gāthā items (`isGatha=True`)
                for it in gatha_items:
                    if deadline is not None and time.time() >= deadline:
                        local_errs.append(f"{it['key']}:deadline_exceeded")
                        break
                    k = it["key"]
                    ok_g, cand_g, err_g = translate_single_unit_with_retry(
                        api_base=api_base,
                        cfg=cfg,
                        lang="zh-modern",
                        src_lzh=it["text"],
                        kind=it["kind"],
                        is_gatha=True,
                        prev_context=it["prevContext"],
                        context_card=context_card,
                    )
                    if ok_g:
                        local_units[k] = cand_g
                        _record_ckpt("unit", k, cand_g, expected_unit_shas[k])
                    else:
                        local_errs.append(f"{k}:{err_g}")

                # F08: Validate batch `title` & `byline` via `fast_inline_qa_check` before accepting!
                if translate_meta:
                    if "title" not in restored_meta:
                        t_ok, t_reason = (
                            fast_inline_qa_check(
                                record["title"],
                                batch_title_cand,
                                lang="zh-modern",
                                kind="h",
                                is_meta=True,
                                strict_soft=True,
                            )
                            if batch_title_cand
                            else (False, "")
                        )
                        if t_ok:
                            local_meta["title"] = batch_title_cand
                            _record_ckpt("meta", "title", local_meta["title"], expected_meta_shas["title"])
                        else:
                            ok_t, t_val, err_t = translate_single_unit_with_retry(
                                api_base=api_base,
                                cfg=cfg,
                                lang="zh-modern",
                                src_lzh=record["title"],
                                kind="h",
                                is_gatha=False,
                                is_meta=True,
                                context_card=context_card,
                                initial_reason=(t_reason if batch_title_cand else ""),
                                initial_fallback=(batch_title_cand if batch_title_cand and t_reason.startswith("soft:") else None),
                            )
                            if ok_t:
                                local_meta["title"] = t_val
                                _record_ckpt("meta", "title", local_meta["title"], expected_meta_shas["title"])
                            else:
                                local_errs.append(f"title:{err_t or 'meta_translation_failed'}")

                    if "byline" not in restored_meta and (record.get("byline") or "").strip():
                        b_ok, b_reason = (
                            fast_inline_qa_check(
                                record["byline"],
                                batch_byline_cand,
                                lang="zh-modern",
                                kind="h",
                                is_meta=True,
                                strict_soft=True,
                            )
                            if batch_byline_cand
                            else (False, "")
                        )
                        if b_ok:
                            local_meta["byline"] = batch_byline_cand
                            _record_ckpt("meta", "byline", local_meta["byline"], expected_meta_shas["byline"])
                        else:
                            ok_b, b_val, err_b = translate_single_unit_with_retry(
                                api_base=api_base,
                                cfg=cfg,
                                lang="zh-modern",
                                src_lzh=record["byline"],
                                kind="h",
                                is_gatha=False,
                                is_meta=True,
                                context_card=context_card,
                                initial_reason=(b_reason if batch_byline_cand else ""),
                                initial_fallback=(batch_byline_cand if batch_byline_cand and b_reason.startswith("soft:") else None),
                            )
                            if ok_b:
                                local_meta["byline"] = b_val
                                _record_ckpt("meta", "byline", local_meta["byline"], expected_meta_shas["byline"])
                            else:
                                local_errs.append(f"byline:{err_b or 'meta_translation_failed'}")

                return local_units, local_meta, local_errs

            with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(chunk_jobs) or 1))) as ex:
                futs = [ex.submit(_run_zh_chunk, idx, ch) for idx, ch in chunk_jobs]
                for fut in concurrent.futures.as_completed(futs):
                    lu, lm, le = fut.result()
                    translated_units.update(lu)
                    meta_results.update(lm)
                    errors.extend(le)

            # Handle edge case where a sutra had 0 translatable chunks (all passthrough):
            # still translate `title` & `byline` into Simplified `zh-modern` via single-unit retry (fail closed!).
            if not chunk_jobs:
                if "title" not in restored_meta and (record.get("title") or "").strip():
                    if deadline is not None and time.time() >= deadline:
                        errors.append("title:deadline_exceeded")
                    else:
                        ok_t, t_val, err_t = translate_single_unit_with_retry(
                            api_base=api_base,
                            cfg=cfg,
                            lang="zh-modern",
                            src_lzh=record["title"],
                            kind="h",
                            is_gatha=False,
                            is_meta=True,
                            context_card=context_card,
                        )
                        if ok_t:
                            meta_results["title"] = t_val
                            _record_ckpt("meta", "title", t_val, expected_meta_shas["title"])
                        else:
                            errors.append(f"title:{err_t or 'meta_translation_failed'}")
                if "byline" not in restored_meta and (record.get("byline") or "").strip():
                    if deadline is not None and time.time() >= deadline:
                        errors.append("byline:deadline_exceeded")
                    else:
                        ok_b, b_val, err_b = translate_single_unit_with_retry(
                            api_base=api_base,
                            cfg=cfg,
                            lang="zh-modern",
                            src_lzh=record["byline"],
                            kind="h",
                            is_gatha=False,
                            is_meta=True,
                            context_card=context_card,
                        )
                        if ok_b:
                            meta_results["byline"] = b_val
                            _record_ckpt("meta", "byline", b_val, expected_meta_shas["byline"])
                        else:
                            errors.append(f"byline:{err_b or 'meta_translation_failed'}")

        # ── Track 2 (`en` & Mitra Extra Langs) & Track 3 (World Languages): Single-Unit Parallel ──
        else:
            tasks: list[dict[str, Any]] = []
            if "title" not in restored_meta:
                tasks.append(
                    {
                        "taskType": "meta_title",
                        "key": "__title__",
                        "src": record["title"],
                        "kind": "h",
                        "isGatha": False,
                        "zhRef": (zh_modern_doc or {}).get("title") or "",
                        "enRef": (en_doc or {}).get("title") or "",
                        "prevContext": "",
                    }
                )
            if (record.get("byline") or "").strip() and "byline" not in restored_meta:
                tasks.append(
                    {
                        "taskType": "meta_byline",
                        "key": "__byline__",
                        "src": record["byline"],
                        "kind": "h",
                        "isGatha": False,
                        "zhRef": (zh_modern_doc or {}).get("byline") or "",
                        "enRef": (en_doc or {}).get("byline") or "",
                        "prevContext": "",
                    }
                )
            for u in units:
                if u["unitKey"] in restored_units:
                    continue
                pidx = u["paraIndex"]
                zh_full = zh_paras[pidx][1] if (zh_paras and pidx < len(zh_paras)) else ""
                en_full = en_paras[pidx][1] if (en_paras and pidx < len(en_paras)) else ""
                tasks.append(
                    {
                        "taskType": "unit",
                        "key": u["unitKey"],
                        "src": u["text"],
                        "kind": u["kind"],
                        "isGatha": u["isGatha"],
                        "zhRef": _slice_ref_for_subchunk(
                            zh_full,
                            u["subIndex"],
                            u["subTotal"],
                            start_char=u.get("startChar"),
                            end_char=u.get("endChar"),
                            full_para_chars=u.get("fullParaChars"),
                        ),
                        "enRef": _slice_ref_for_subchunk(
                            en_full,
                            u["subIndex"],
                            u["subTotal"],
                            start_char=u.get("startChar"),
                            end_char=u.get("endChar"),
                            full_para_chars=u.get("fullParaChars"),
                        ),
                        "prevContext": u["prevContext"],
                    }
                )

            def _run_unit_task(t: dict[str, Any]) -> tuple[str, str, bool, str, str]:
                if deadline is not None and time.time() >= deadline:
                    return t["taskType"], t["key"], False, "", "deadline_exceeded"
                is_meta = t["taskType"] != "unit"
                ok, val, err = translate_single_unit_with_retry(
                    api_base=api_base,
                    cfg=cfg,
                    lang=lang,
                    src_lzh=t["src"],
                    kind=t["kind"],
                    is_gatha=t["isGatha"],
                    zh_modern_ref=t["zhRef"],
                    en_anchor_ref=t["enRef"],
                    prev_context=t["prevContext"],
                    is_meta=is_meta,
                    context_card=context_card,
                )
                return t["taskType"], t["key"], ok, val, err

            if tasks:
                with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(tasks)))) as ex:
                    futs = [ex.submit(_run_unit_task, t) for t in tasks]
                    for fut in concurrent.futures.as_completed(futs):
                        ttype, key, ok, val, err = fut.result()
                        if ttype == "meta_title":
                            if ok:
                                meta_results["title"] = val
                                _record_ckpt("meta", "title", val, expected_meta_shas["title"])
                            else:
                                errors.append(f"title:{err or 'meta_translation_failed'}")
                        elif ttype == "meta_byline":
                            if ok:
                                meta_results["byline"] = val
                                _record_ckpt("meta", "byline", val, expected_meta_shas["byline"])
                            else:
                                errors.append(f"byline:{err or 'meta_translation_failed'}")
                        else:
                            if ok:
                                translated_units[key] = val
                                _record_ckpt("unit", key, val, expected_unit_shas[key])
                            else:
                                errors.append(f"{key}:{err}")
    finally:
        _flush_partial_checkpoint(ckpt_path, ckpt_buf, ckpt_lock)

    if errors:
        return False, None, "; ".join(errors[:5])

    # ── Lossless 1:1 Paragraph Assembly (Passthrough + Multi-Para + Sub-Para Reassembly) ──
    sub_groups: dict[int, list[tuple[int, str]]] = {}
    for u in units:
        val = translated_units.get(u["unitKey"])
        if val is None:
            return False, None, f"missing_unit:{u['unitKey']}"
        sub_groups.setdefault(u["paraIndex"], []).append((u["subIndex"], val))

    out_paragraphs: list[list[str]] = []
    for pidx, (kind, orig_text) in enumerate(paragraphs):
        if kind == "d" or pidx in passthrough_map:
            # UNCONDITIONAL byte-for-byte verbatim preservation!
            out_paragraphs.append([kind, orig_text])
        else:
            parts_sorted = [txt for _, txt in sorted(sub_groups[pidx], key=lambda x: x[0])]
            assembled = _reassemble_sub_parts(parts_sorted, lang=lang, is_gatha=(pidx in gatha_set))
            if not assembled:
                return False, None, f"empty_reassembled_para:{pidx}"
            out_paragraphs.append([kind, assembled])

    assert len(out_paragraphs) == len(paragraphs)
    for idx_check, ((ok_k, ok_t), (src_k, src_t)) in enumerate(zip(out_paragraphs, paragraphs)):
        assert ok_k == src_k, f"kind mismatch at {idx_check}"
        if src_k == "d":
            assert ok_t == src_t, f"dharani mutation at {idx_check}"

    doc: dict[str, Any] = {
        "id": canon_id,
        "lang": lang,
        "title": (meta_results.get("title") or record["title"]).strip(),
        "byline": (meta_results.get("byline") if meta_results.get("byline") is not None else (record.get("byline") or "")).strip(),
        "model": cfg.model_label,
        "standard": "academic-v1",
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "paragraphs": out_paragraphs,
    }

    if sanskrit_index is not None:
        dp = _load_dharani_phonetics_module()
        unmarked_fn = _make_unmarked_dharani_fn(record)
        phonetics = dp.build_dharani_phonetics_for_doc(
            canon_id,
            out_paragraphs,
            lang,
            sanskrit_index,
            title_zh=record.get("title", ""),
            llm_reconstruct_fn=llm_reconstruct_fn,
            unmarked_dharani_fn=unmarked_fn,
        )
        if phonetics:
            doc["dharaniPhonetics"] = phonetics

    if cleanup_checkpoint:
        _clear_partial_checkpoint(checkpoint_dir, lang, canon_id)

    return True, doc, ""


# ==============================================================================
# 7. Incremental Manifest Builder & Checkpoint Snapshot Packer
# ==============================================================================

_STRICT_CBETA_CANON_ID_RE = re.compile(r"^([A-Z]{1,3})(\d{2,3})n([A-Za-z]?\d{3,4}[A-Za-z]?)$")


def rebuild_manifest_atomic(out_dir: pathlib.Path, version: str) -> dict[str, Any]:
    """Scan all completed `<out_dir>/<lang>/<col>/<canonId>.json.gz` and write `manifest.json.gz`."""
    model_counts_by_lang: dict[str, dict[str, int]] = {}
    scriptures: dict[str, list[str]] = {}
    counts: dict[str, int] = {}

    for lang in STATIC_DB_LANG_CODES:
        lang_dir = out_dir / lang
        if not lang_dir.is_dir():
            continue
        for fpath in sorted(lang_dir.rglob("*.json.gz")):
            rel_parts = fpath.relative_to(lang_dir).parts
            if len(rel_parts) != 2:
                continue
            col_dir, fname = rel_parts
            canon_id = fname[:-8]
            m_id = _STRICT_CBETA_CANON_ID_RE.match(canon_id)
            if not m_id or m_id.group(1) != col_dir:
                continue
            try:
                with gzip.open(fpath, "rt", encoding="utf-8") as gz:
                    doc = json.load(gz)
                if doc.get("id") != canon_id or doc.get("lang") != lang:
                    continue
                m_val = doc.get("model")
                if isinstance(m_val, str) and m_val.strip():
                    mc = model_counts_by_lang.setdefault(lang, {})
                    mc[m_val.strip()] = mc.get(m_val.strip(), 0) + 1
                scriptures.setdefault(canon_id, []).append(lang)
                counts[lang] = counts.get(lang, 0) + 1
            except Exception:
                continue

    ordered_langs = sorted(counts.keys(), key=lambda c: STATIC_DB_LANG_ORDER.get(c, 999))
    models_by_lang: dict[str, str] = {}
    for l in ordered_langs:
        mc = model_counts_by_lang.get(l) or {}
        if mc:
            # Deterministic majority model per language (tie-break lexicographically)
            models_by_lang[l] = sorted(mc.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
        else:
            models_by_lang[l] = "unknown"
    manifest = {
        "version": version,
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "models": models_by_lang,
        "languages": ordered_langs,
        "scriptures": {
            cid: sorted(langs, key=lambda c: STATIC_DB_LANG_ORDER.get(c, 999))
            for cid, langs in sorted(scriptures.items())
        },
        "counts": {l: counts[l] for l in ordered_langs},
    }
    _write_gzip_json_atomic(out_dir / "manifest.json.gz", manifest)
    return manifest


def pack_checkpoint_snapshot(out_dir: pathlib.Path, snapshot_path: pathlib.Path) -> None:
    """Create a compact direct-root tarball snapshot for incremental devbox download."""
    tmp = snapshot_path.with_name(f".{snapshot_path.name}.tmp.{os.getpid()}")
    try:
        with tarfile.open(tmp, "w:gz", compresslevel=4) as tf:
            manifest_p = out_dir / "manifest.json.gz"
            if manifest_p.is_file():
                tf.add(manifest_p, arcname="manifest.json.gz")
            for lang in STATIC_DB_LANG_CODES:
                ldir = out_dir / lang
                if ldir.is_dir():
                    for fpath in sorted(ldir.rglob("*.json.gz")):
                        rel = fpath.relative_to(out_dir).as_posix()
                        tf.add(fpath, arcname=rel)
        os.replace(tmp, snapshot_path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


# ==============================================================================
# 8. Main 3-Pass Orchestrator (Wall-Clock Guarded, Resumable, Zero-Bakeoff)
# ==============================================================================

def load_input_records(
    input_path: pathlib.Path,
    *,
    sutra_ids: list[str] | set[str] | None = None,
    max_records: int | None = None,
) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    sutra_set = set(sutra_ids) if sutra_ids is not None else None
    opener = gzip.open if str(input_path).endswith(".gz") else open
    with opener(input_path, "rt", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            if sutra_set is not None and rec["id"] not in sutra_set:
                continue
            records.append(rec)
            if max_records is not None and len(records) >= max_records:
                break
    if isinstance(sutra_ids, list):
        order_map = {cid: idx for idx, cid in enumerate(sutra_ids)}
        records.sort(key=lambda r: order_map.get(r["id"], 999999))
    return records


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        description="M3 Zero-Bakeoff 3-Pass Unified llama.cpp GPU Batch Scripture Translator."
    )
    ap.add_argument("--input", type=pathlib.Path, required=True, help="Path to translations-input-v1.jsonl.gz")
    ap.add_argument("--out-dir", type=pathlib.Path, required=True, help="Direct-root output dir for translations")
    ap.add_argument("--version", type=str, default="1.0.0", help="Release semver version for manifest.json.gz")
    ap.add_argument("--model-dir", type=pathlib.Path, default=pathlib.Path("/content/models"))
    ap.add_argument("--llama-bin-dir", type=pathlib.Path, default=pathlib.Path("/content/llama-bin"))
    ap.add_argument("--log-dir", type=pathlib.Path, default=pathlib.Path("/content/translations_logs"))
    ap.add_argument("--snapshot-tar", type=pathlib.Path, default=None, help="Optional periodic checkpoint .tar.gz path")
    ap.add_argument("--context-card-dir", type=pathlib.Path, default=None, help="Directory to cache Step 0 Whole-Sutra Context Cards")
    ap.add_argument("--checkpoint-dir", type=pathlib.Path, default=None, help="Intra-sutra .partial/ checkpoint dir (defaults to <out-dir.parent>/.partial)")
    ap.add_argument("--repo-dir", type=pathlib.Path, default=None, help="Repository root for authoritative Sanskrit dhāraṇī index")
    ap.add_argument("--enable-dharani-phonetics", action="store_true", help="Attach 28-language dharaniPhonetics to translated docs")
    ap.add_argument("--allow-llm-dharani-fallback", action="store_true", help="Allow provisional LLM Sanskrit IAST reconstruction for unmatched dhāraṇīs")
    ap.add_argument("--retranslate-defects", action="store_true", help="Automatically re-translate existing files with quality defects or low QA score")
    ap.add_argument("--min-existing-qa-score", type=float, default=99.0, help="QA score threshold below which --retranslate-defects re-translates a file")
    ap.add_argument("--strip-safe-markdown-first", action="store_true", help="Fail-closed pre-cleaner: deterministically strip safe markdown emphasis ONLY on files with zero other defects")
    ap.add_argument("--mitra-extra-langs", type=str, default="", help="Optional comma-separated extra languages routed to Pass 2 Mitra (e.g. ja,ko,de,fr,bo); excluded from Pass 3")
    ap.add_argument("--port", type=int, default=18080)
    ap.add_argument("--max-wall-hours", type=float, default=5.0, help="Hard total wall-clock guardrail in hours")
    ap.add_argument("--zh-budget-hours", type=float, default=1.2, help="Wall-clock cap for Pass 1 (zh-modern)")
    ap.add_argument("--en-budget-hours", type=float, default=0.9, help="Wall-clock cap for Pass 2 (en)")
    ap.add_argument("--max-zh-sutras", type=int, default=129, help="Max sutras in Pass 1 (zh-modern)")
    ap.add_argument("--max-en-sutras", type=int, default=129, help="Max sutras in Pass 2 (en)")
    ap.add_argument("--max-world-sutras", type=int, default=55, help="Max flagship sutras in Pass 3 (26 world langs)")
    ap.add_argument(
        "--world-langs",
        type=str,
        default=",".join(WORLD_26_LANG_CODES),
        help="Comma-separated list of world languages for Pass 3",
    )
    ap.add_argument("--sutra-ids", type=str, default="", help="Optional comma-separated explicit CBETA IDs (preserves order)")
    ap.add_argument("--stages", type=str, default="zh-modern,en,world26", help="Comma-separated stages to execute")
    ap.add_argument("--hy-mt3-quant", choices=["auto", "q8_0", "q4_k_m"], default="auto")
    ap.add_argument("--world-fallback", choices=["auto", "qwen35"], default="auto")
    ap.add_argument("--keep-models", action="store_true", help="Do not delete GGUF directories between passes")
    ap.add_argument("--api-base", type=str, default="", help="Use an already-running OpenAI API base (testing)")
    ap.add_argument("--skip-server-launch", action="store_true", help="Skip downloading/starting llama-server (testing)")
    ap.add_argument("--workers", type=int, default=0, help="Override concurrent request workers (0=use model slots)")
    ap.add_argument("--vram-gb-override", type=float, default=-1.0, help="Override detected VRAM GiB (testing)")
    return ap.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    t_global_start = time.time()
    wall_deadline = t_global_start + args.max_wall_hours * 3600.0

    args.out_dir.mkdir(parents=True, exist_ok=True)
    # Keep intra-sutra checkpoints strictly OUTSIDE `args.out_dir` so packager/CDN dirs stay 100% pure!
    checkpoint_dir = args.checkpoint_dir or (args.out_dir.parent / ".partial")
    progress_log = args.out_dir.parent / "translations-progress.jsonl"
    vram_gb = args.vram_gb_override if args.vram_gb_override >= 0 else detect_gpu_vram_gb()
    plan = select_model_plan(vram_gb, hy_mt3_quant=args.hy_mt3_quant, world_fallback=args.world_fallback)

    sutra_filter = [s.strip() for s in args.sutra_ids.split(",") if s.strip()] or None
    records = load_input_records(args.input, sutra_ids=sutra_filter)
    stages = [s.strip() for s in args.stages.split(",") if s.strip()]
    world_langs = [l.strip() for l in args.world_langs.split(",") if l.strip() and l.strip() in LANG_META]

    mitra_extra_langs: list[str] = []
    for raw_l in args.mitra_extra_langs.split(","):
        cand_l = raw_l.strip()
        if cand_l and cand_l in LANG_META and cand_l not in ("zh-modern", "en") and cand_l not in mitra_extra_langs:
            mitra_extra_langs.append(cand_l)
    mitra_extra_set = set(mitra_extra_langs)
    pass3_world_langs = [l for l in world_langs if l not in mitra_extra_set]

    # Optional fail-closed deterministic markdown pre-cleaner BEFORE pending queue classification
    if args.strip_safe_markdown_first:
        cleaned_md = strip_safe_markdown_on_clean_files(
            args.out_dir,
            records,
            langs=list(STATIC_DB_LANG_CODES),
            min_qa_score=args.min_existing_qa_score,
        )
        if cleaned_md > 0:
            print(f"[markdown-cleaner] Deterministically cleaned {cleaned_md} markdown-only file(s)", flush=True)
            rebuild_manifest_atomic(args.out_dir, args.version)

    sanskrit_index: dict[str, Any] | None = None
    if args.enable_dharani_phonetics:
        repo_root = args.repo_dir or pathlib.Path(__file__).resolve().parents[1]
        dp = _load_dharani_phonetics_module()
        sanskrit_index = dp.build_sanskrit_dharani_index(repo_root)
        print(
            f"[phonetics] Authoritative Sanskrit index loaded: by_cbeta={len(sanskrit_index['by_cbeta'])}, "
            f"by_tnum={len(sanskrit_index['by_tnum'])}, by_title={len(sanskrit_index['by_title'])}",
            flush=True,
        )

    dharani_cache_path = (args.context_card_dir or args.out_dir.parent) / "_dharani_llm_reconstruct_cache.json"
    dharani_cache_lock = threading.Lock()
    dharani_cache = DharaniReconstructCache(dharani_cache_path, dharani_cache_lock)
    cached_dharani_fn = dharani_cache.cached_only_lookup if args.allow_llm_dharani_fallback else None
    context_cards: dict[str, dict[str, Any]] = {}

    print(
        f"========================================================================\n"
        f"[M3 BATCH TRANSLATOR v3] Publication-Grade 3-Pass Unified llama.cpp\n"
        f"  GPU VRAM: {vram_gb:.1f} GiB | Input sutras: {len(records)} | Stages: {stages}\n"
        f"  Pass 1 (zh-modern) : {plan['zh-modern'].model_label} (slots={plan['zh-modern'].slots}, ctx={plan['zh-modern'].per_slot_ctx})\n"
        f"  Pass 2 (en+{len(mitra_extra_langs):2d})     : {plan['en'].model_label} (slots={plan['en'].slots}, extra={mitra_extra_langs or 'none'})\n"
        f"  Pass 3 (world {len(pass3_world_langs):2d})  : {plan['world26'].model_label} (slots={plan['world26'].slots}, ctx={plan['world26'].per_slot_ctx}, kv={plan['world26'].kv_cache_type})\n"
        f"  Step0 Cards: {args.context_card_dir or 'disabled'} | Phonetics: {args.enable_dharani_phonetics} | RetranslateDefects: {args.retranslate_defects}\n"
        f"  Budget: total={args.max_wall_hours:.2f}h (zh<={args.zh_budget_hours:.2f}h, en<={args.en_budget_hours:.2f}h)\n"
        f"========================================================================",
        flush=True,
    )

    server_mgr: LlamaServerManager | None = None
    if not args.skip_server_launch:
        server_bin, lib_dirs = ensure_llama_server_binary(args.llama_bin_dir)
        server_mgr = LlamaServerManager(server_bin, lib_dirs, args.port, args.log_dir)

    last_snapshot_ts = time.time()

    def _maybe_snapshot(force: bool = False) -> None:
        nonlocal last_snapshot_ts
        rebuild_manifest_atomic(args.out_dir, args.version)
        if args.snapshot_tar and (force or time.time() - last_snapshot_ts >= 900):
            pack_checkpoint_snapshot(args.out_dir, args.snapshot_tar)
            last_snapshot_ts = time.time()
            print(f"[checkpoint] Packed snapshot -> {args.snapshot_tar}", flush=True)

    def _log_event(ev: dict[str, Any]) -> None:
        ev["ts"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with progress_log.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(ev, ensure_ascii=False) + "\n")

    def _launch_stage_server(cfg: ModelStageConfig) -> tuple[str, pathlib.Path | None, ModelStageConfig]:
        if args.skip_server_launch:
            return args.api_base, None, cfg
        assert server_mgr is not None
        gguf = download_gguf_files(cfg, args.model_dir)
        try:
            api = server_mgr.start(cfg, gguf)
            return api, gguf, cfg
        except Exception as exc:
            # T4 low-VRAM q4_0 safety fallback: drop to 1 slot with 6144 ctx & q8_0 KV before model swap
            if cfg.stage == "world26" and cfg.kv_cache_type == "q4_0" and cfg.slots >= 2:
                print(
                    f"[WARN] {cfg.model_label} failed with slots={cfg.slots}/kv=q4_0 ({exc}); "
                    f"retrying with slots=1, per_slot_ctx=6144, kv_cache_type=q8_0...",
                    flush=True,
                )
                retry_cfg = dataclass_replace(cfg, slots=1, per_slot_ctx=6144, kv_cache_type="q8_0")
                try:
                    api = server_mgr.start(retry_cfg, gguf)
                    return api, gguf, retry_cfg
                except Exception as exc2:
                    exc = exc2
            if cfg.stage == "world26" and args.world_fallback != "qwen35":
                print(
                    f"[WARN] {cfg.model_label} failed to launch ({exc}); falling back deterministically to Qwen3.5/Qwen3!",
                    flush=True,
                )
                fb_cfg = select_model_plan(vram_gb, world_fallback="qwen35")["world26"]
                fb_gguf = download_gguf_files(fb_cfg, args.model_dir)
                api = server_mgr.start(fb_cfg, fb_gguf)
                return api, fb_gguf, fb_cfg
            raise

    def _cleanup_model(cfg: ModelStageConfig, gguf: pathlib.Path | None) -> None:
        if server_mgr is not None:
            server_mgr.stop()
        if gguf is not None and not args.keep_models:
            stage_dir = args.model_dir / cfg.model_label
            if stage_dir.is_dir() and gguf.is_relative_to(stage_dir):
                shutil.rmtree(stage_dir, ignore_errors=True)
                print(f"[cleanup] Removed model dir {stage_dir}", flush=True)

    # Pre-load any already cached Step 0 context cards from disk (sanitized against curated glossary)
    if args.context_card_dir is not None:
        for r in records:
            c = ensure_scripture_context_card(r, context_card_dir=args.context_card_dir)
            if c is not None:
                context_cards[r["id"]] = c

    # Determine which sutras across ALL stages still need Step 0 cards (generated on flagship Pass 1 LLM!)
    all_needed_card_records: list[dict[str, Any]] = []
    if args.context_card_dir is not None:
        max_any = max(args.max_zh_sutras, args.max_en_sutras, args.max_world_sutras)
        all_needed_card_records = [
            r for r in records[:max_any] if r["id"] not in context_cards
        ]

    try:
        # ══════════════════════════════════════════════════════════════════════
        # PASS 1: Step 0 Flagship Context Cards + Academic Vernacular Chinese (`zh-modern`)
        #         + Post-Pass-1 Parallel Budget-Capped Deduplicated Dhāraṇī Reconstruction
        # ══════════════════════════════════════════════════════════════════════
        if ("zh-modern" in stages or all_needed_card_records) and time.time() < wall_deadline:
            zh_deadline = min(wall_deadline, time.time() + args.zh_budget_hours * 3600.0)
            zh_queue = records[: args.max_zh_sutras] if "zh-modern" in stages else []
            scored_zh: list[tuple[int, int, dict[str, Any]]] = []
            for orig_idx, r in enumerate(zh_queue):
                prio = _classify_existing_output_priority(
                    args.out_dir / "zh-modern" / r["collection"] / f"{r['id']}.json.gz",
                    r["id"],
                    "zh-modern",
                    r["paragraphCount"],
                    record=r,
                    retranslate_defects=args.retranslate_defects,
                    min_qa_score=args.min_existing_qa_score,
                )
                if prio >= 0:
                    scored_zh.append((prio, orig_idx, r))
            scored_zh.sort(key=lambda item: (item[0], item[1]))
            pending_zh = [r for _prio, _idx, r in scored_zh]
            zh_hard_cnt = sum(1 for p, _, _ in scored_zh if p == 0)

            # Check offline whether any dhāraṇīs across target sutras need LLM reconstruction
            pre_unmatched_dharanis: list[tuple[str, str, str]] = []
            if (
                "zh-modern" in stages
                and args.enable_dharani_phonetics
                and args.allow_llm_dharani_fallback
                and sanskrit_index is not None
            ):
                dp = _load_dharani_phonetics_module()
                max_any_d = max(args.max_zh_sutras, args.max_en_sutras, args.max_world_sutras)
                seen_dh_hashes: set[str] = set()
                for rec_d in records[:max_any_d]:
                    unmarked_fn = _make_unmarked_dharani_fn(rec_d)
                    if rec_d.get("dharaniBlockCount", 0) <= 0 and unmarked_fn is None:
                        continue
                    dry_ph = dp.build_dharani_phonetics_for_doc(
                        rec_d["id"],
                        rec_d["paragraphs"],
                        "zh-modern",
                        sanskrit_index,
                        title_zh=rec_d.get("title", ""),
                        llm_reconstruct_fn=None,
                        unmarked_dharani_fn=unmarked_fn,
                    )
                    for pidx_str, entry in dry_ph.items():
                        if entry.get("source") != "unmatched_chinese_only":
                            continue
                        pidx_int = int(pidx_str)
                        if not (0 <= pidx_int < len(rec_d["paragraphs"])):
                            continue
                        d_txt = rec_d["paragraphs"][pidx_int][1]
                        if dharani_cache.get(rec_d["id"], d_txt) is not None:
                            continue
                        dh = _dharani_content_hash(d_txt)
                        if dh not in seen_dh_hashes:
                            seen_dh_hashes.add(dh)
                            pre_unmatched_dharanis.append((rec_d["id"], d_txt, dh))

            print(
                f"\n[PASS 1: zh-modern] Total={len(zh_queue)} | AlreadyDone={len(zh_queue)-len(pending_zh)} | "
                f"Pending={len(pending_zh)} (hardFail={zh_hard_cnt}) | PendingStep0Cards={len(all_needed_card_records)} | "
                f"UniqueUnmatchedDharanis={len(pre_unmatched_dharanis)}",
                flush=True,
            )
            if pending_zh or all_needed_card_records or pre_unmatched_dharanis:
                cfg = plan["zh-modern"]
                api_base, gguf, cfg = _launch_stage_server(cfg)
                workers = args.workers or cfg.slots
                done_cnt = 0
                err_cnt = 0
                t_s = time.time()
                reconstruct_fn = (
                    _make_llm_dharani_reconstructor(
                        api_base=api_base,
                        cfg=cfg,
                        cache_path=dharani_cache_path,
                        cache_lock=dharani_cache_lock,
                        cache=dharani_cache,
                    )
                    if (args.enable_dharani_phonetics and args.allow_llm_dharani_fallback)
                    else None
                )
                try:
                    # 1. Step 0: Generate all missing Whole-Sutra Context Cards in parallel across server slots
                    if all_needed_card_records and args.context_card_dir is not None:
                        step0_workers = max(1, min(workers, len(all_needed_card_records)))
                        print(
                            f"[STEP 0] Building {len(all_needed_card_records)} Whole-Sutra Context Cards via "
                            f"{cfg.model_label} (parallel={step0_workers})...",
                            flush=True,
                        )

                        def _build_one_card(rec_c: dict[str, Any]) -> tuple[str, dict[str, Any] | None]:
                            if time.time() >= zh_deadline:
                                return rec_c["id"], None
                            c_obj = ensure_scripture_context_card(
                                rec_c,
                                context_card_dir=args.context_card_dir,
                                api_base=api_base,
                                cfg=cfg,
                            )
                            return rec_c["id"], c_obj

                        with concurrent.futures.ThreadPoolExecutor(max_workers=step0_workers) as card_ex:
                            futs = [card_ex.submit(_build_one_card, rc) for rc in all_needed_card_records]
                            for fut in concurrent.futures.as_completed(futs):
                                cid_k, card_obj = fut.result()
                                if card_obj is not None:
                                    context_cards[cid_k] = card_obj

                    # 2. Core Pass 1 `zh-modern` translations run BEFORE bulk dhāraṇī reconstruction!
                    for idx, rec in enumerate(pending_zh, start=1):
                        if time.time() >= zh_deadline:
                            print(f"[PASS 1: zh-modern] Hit stage budget cap at {idx-1}/{len(pending_zh)}", flush=True)
                            break
                        t0 = time.time()
                        ok, doc, err = translate_scripture(
                            record=rec,
                            lang="zh-modern",
                            api_base=api_base,
                            cfg=cfg,
                            max_workers=workers,
                            context_card=context_cards.get(rec["id"]),
                            sanskrit_index=sanskrit_index,
                            llm_reconstruct_fn=cached_dharani_fn,
                            checkpoint_dir=checkpoint_dir,
                            deadline=zh_deadline,
                            cleanup_checkpoint=False,
                        )
                        out_p = args.out_dir / "zh-modern" / rec["collection"] / f"{rec['id']}.json.gz"
                        if ok and doc is not None:
                            _write_gzip_json_atomic(out_p, doc)
                            _clear_partial_checkpoint(checkpoint_dir, "zh-modern", rec["id"])
                            done_cnt += 1
                            _log_event({"stage": "zh-modern", "id": rec["id"], "status": "ok", "sec": round(time.time() - t0, 1)})
                            print(
                                f"[PASS 1: zh-modern] {idx}/{len(pending_zh)} {rec['id']:10s} ({rec['tierBand']:9s}) "
                                f"OK in {time.time()-t0:5.1f}s | chars={rec['translatableChars']:6d} | elapsed={(time.time()-t_s)/60:.1f}m",
                                flush=True,
                            )
                            _maybe_snapshot(force=(idx % 10 == 0))
                        else:
                            err_cnt += 1
                            _log_event({"stage": "zh-modern", "id": rec["id"], "status": "error", "err": err})
                            print(f"[PASS 1: zh-modern] {idx}/{len(pending_zh)} {rec['id']:10s} FAIL: {err}", flush=True)

                    # 3. Post-Pass-1 Parallel Budget-Capped Deduplicated Dhāraṇī Reconstruction (<=25% zh_budget_hours)
                    if reconstruct_fn is not None and pre_unmatched_dharanis and time.time() < zh_deadline:
                        dharani_deadline = min(zh_deadline, time.time() + max(60.0, args.zh_budget_hours * 3600.0 * 0.25))
                        dh_workers = max(1, min(workers, len(pre_unmatched_dharanis)))
                        print(
                            f"[PASS 1: dharani-llm] Reconstructing {len(pre_unmatched_dharanis)} unique unmatched "
                            f"dhāraṇī(s) in parallel (workers={dh_workers})...",
                            flush=True,
                        )
                        dh_ok = 0

                        def _recon_one(item: tuple[str, str, str]) -> bool:
                            cid_d, d_txt, _dh = item
                            if time.time() >= dharani_deadline:
                                return False
                            res_iast = reconstruct_fn(cid_d, d_txt)
                            return bool(res_iast)

                        try:
                            with concurrent.futures.ThreadPoolExecutor(max_workers=dh_workers) as dh_ex:
                                dh_futs = [dh_ex.submit(_recon_one, it) for it in pre_unmatched_dharanis]
                                for fut in concurrent.futures.as_completed(dh_futs):
                                    if fut.result():
                                        dh_ok += 1
                        finally:
                            dharani_cache.flush(force=True)
                        print(
                            f"[PASS 1: dharani-llm] DONE: reconstructed={dh_ok}/{len(pre_unmatched_dharanis)}",
                            flush=True,
                        )
                finally:
                    dharani_cache.flush(force=True)
                    _cleanup_model(cfg, gguf)
                    _maybe_snapshot(force=True)
                print(
                    f"[PASS 1: zh-modern] DONE: ok={done_cnt}, err={err_cnt}, elapsed={(time.time()-t_s)/60:.1f}m",
                    flush=True,
                )

        # ══════════════════════════════════════════════════════════════════════
        # PASS 2: Scholarly English Anchor (`en`) + Optional `--mitra-extra-langs`
        #         (`Mitra-Translate-Qwen3.5-9.0B-Q8_0`)
        # ══════════════════════════════════════════════════════════════════════
        if ("en" in stages or mitra_extra_langs) and time.time() < wall_deadline:
            en_deadline = min(wall_deadline, time.time() + args.en_budget_hours * 3600.0)
            en_queue = records[: args.max_en_sutras] if "en" in stages else []
            scored_en: list[tuple[int, int, dict[str, Any]]] = []
            for orig_idx, r in enumerate(en_queue):
                prio = _classify_existing_output_priority(
                    args.out_dir / "en" / r["collection"] / f"{r['id']}.json.gz",
                    r["id"],
                    "en",
                    r["paragraphCount"],
                    record=r,
                    retranslate_defects=args.retranslate_defects,
                    min_qa_score=args.min_existing_qa_score,
                )
                if prio >= 0:
                    scored_en.append((prio, orig_idx, r))
            scored_en.sort(key=lambda item: (item[0], item[1]))
            pending_en = [r for _prio, _idx, r in scored_en]
            en_hard_cnt = sum(1 for p, _, _ in scored_en if p == 0)

            mitra_extra_scored: list[tuple[int, int, int, str, dict[str, Any]]] = []
            if mitra_extra_langs:
                for rec_idx, r in enumerate(records[: args.max_world_sutras]):
                    for l_idx, extra_lang in enumerate(mitra_extra_langs):
                        prio = _classify_existing_output_priority(
                            args.out_dir / extra_lang / r["collection"] / f"{r['id']}.json.gz",
                            r["id"],
                            extra_lang,
                            r["paragraphCount"],
                            record=r,
                            retranslate_defects=args.retranslate_defects,
                            min_qa_score=args.min_existing_qa_score,
                        )
                        if prio >= 0:
                            mitra_extra_scored.append((prio, rec_idx, l_idx, extra_lang, r))
                mitra_extra_scored.sort(key=lambda item: (item[0], item[1], item[2]))

            print(
                f"\n[PASS 2: en (MITRA)] Total={len(en_queue)} | AlreadyDone={len(en_queue)-len(pending_en)} | "
                f"Pending={len(pending_en)} (hardFail={en_hard_cnt}) | ExtraLangTasks={len(mitra_extra_scored)}",
                flush=True,
            )
            if pending_en or mitra_extra_scored:
                cfg = plan["en"]
                api_base, gguf, cfg = _launch_stage_server(cfg)
                workers = args.workers or cfg.slots
                done_cnt = 0
                err_cnt = 0
                t_s = time.time()
                try:
                    for idx, rec in enumerate(pending_en, start=1):
                        if time.time() >= en_deadline:
                            print(f"[PASS 2: en] Hit stage budget cap at {idx-1}/{len(pending_en)}", flush=True)
                            break
                        t0 = time.time()
                        ok, doc, err = translate_scripture(
                            record=rec,
                            lang="en",
                            api_base=api_base,
                            cfg=cfg,
                            max_workers=workers,
                            context_card=context_cards.get(rec["id"]),
                            sanskrit_index=sanskrit_index,
                            llm_reconstruct_fn=cached_dharani_fn,
                            checkpoint_dir=checkpoint_dir,
                            deadline=en_deadline,
                            cleanup_checkpoint=False,
                        )
                        out_p = args.out_dir / "en" / rec["collection"] / f"{rec['id']}.json.gz"
                        if ok and doc is not None:
                            _write_gzip_json_atomic(out_p, doc)
                            _clear_partial_checkpoint(checkpoint_dir, "en", rec["id"])
                            done_cnt += 1
                            _log_event({"stage": "en", "id": rec["id"], "status": "ok", "sec": round(time.time() - t0, 1)})
                            print(
                                f"[PASS 2: en] {idx}/{len(pending_en)} {rec['id']:10s} ({rec['tierBand']:9s}) "
                                f"OK in {time.time()-t0:5.1f}s | chars={rec['translatableChars']:6d} | elapsed={(time.time()-t_s)/60:.1f}m",
                                flush=True,
                            )
                            _maybe_snapshot(force=(idx % 10 == 0))
                        else:
                            err_cnt += 1
                            _log_event({"stage": "en", "id": rec["id"], "status": "error", "err": err})
                            print(f"[PASS 2: en] {idx}/{len(pending_en)} {rec['id']:10s} FAIL: {err}", flush=True)

                    # F09: Translate `--mitra-extra-langs` directly on the same warm Mitra server!
                    for e_idx, (_prio, _r_idx, _l_idx, extra_lang, rec) in enumerate(mitra_extra_scored, start=1):
                        if time.time() >= wall_deadline:
                            print(f"[PASS 2: mitra-extra] Hit wall-clock guardrail at {e_idx-1}/{len(mitra_extra_scored)}", flush=True)
                            break
                        t0 = time.time()
                        ok, doc, err = translate_scripture(
                            record=rec,
                            lang=extra_lang,
                            api_base=api_base,
                            cfg=cfg,
                            max_workers=workers,
                            context_card=context_cards.get(rec["id"]),
                            sanskrit_index=sanskrit_index,
                            llm_reconstruct_fn=cached_dharani_fn,
                            checkpoint_dir=checkpoint_dir,
                            deadline=wall_deadline,
                            cleanup_checkpoint=False,
                        )
                        out_p = args.out_dir / extra_lang / rec["collection"] / f"{rec['id']}.json.gz"
                        if ok and doc is not None:
                            _write_gzip_json_atomic(out_p, doc)
                            _clear_partial_checkpoint(checkpoint_dir, extra_lang, rec["id"])
                            done_cnt += 1
                            _log_event({"stage": "mitra-extra", "id": rec["id"], "lang": extra_lang, "status": "ok", "sec": round(time.time() - t0, 1)})
                            print(
                                f"[PASS 2: mitra-{extra_lang}] {e_idx}/{len(mitra_extra_scored)} {rec['id']:10s} "
                                f"OK in {time.time()-t0:5.1f}s | elapsed={(time.time()-t_s)/60:.1f}m",
                                flush=True,
                            )
                            _maybe_snapshot(force=(e_idx % 10 == 0))
                        else:
                            err_cnt += 1
                            _log_event({"stage": "mitra-extra", "id": rec["id"], "lang": extra_lang, "status": "error", "err": err})
                            print(f"[PASS 2: mitra-{extra_lang}] {e_idx}/{len(mitra_extra_scored)} {rec['id']:10s} FAIL: {err}", flush=True)
                finally:
                    _cleanup_model(cfg, gguf)
                    _maybe_snapshot(force=True)
                print(
                    f"[PASS 2: MITRA] DONE: ok={done_cnt}, err={err_cnt}, elapsed={(time.time()-t_s)/60:.1f}m",
                    flush=True,
                )

        # ══════════════════════════════════════════════════════════════════════
        # PASS 3: World Languages (Gemma-4 default / Qwen3.5 / Hy-MT3 opt-in; hard-fail-first!)
        # ══════════════════════════════════════════════════════════════════════
        if "world26" in stages and pass3_world_langs and time.time() < wall_deadline:
            world_candidates = records[: args.max_world_sutras]
            scored_world_sutras: list[tuple[int, int, dict[str, Any], list[str]]] = []
            for orig_s_idx, r in enumerate(world_candidates):
                needed_scored: list[tuple[int, int, str]] = []
                for l_idx, l in enumerate(pass3_world_langs):
                    prio = _classify_existing_output_priority(
                        args.out_dir / l / r["collection"] / f"{r['id']}.json.gz",
                        r["id"],
                        l,
                        r["paragraphCount"],
                        record=r,
                        retranslate_defects=args.retranslate_defects,
                        min_qa_score=args.min_existing_qa_score,
                    )
                    if prio >= 0:
                        needed_scored.append((prio, l_idx, l))
                if needed_scored:
                    needed_scored.sort(key=lambda item: (item[0], item[1]))
                    min_prio = needed_scored[0][0]
                    scored_world_sutras.append((min_prio, orig_s_idx, r, [l for _, _, l in needed_scored]))
            scored_world_sutras.sort(key=lambda item: (item[0], item[1]))
            pending_world_sutras = [(r, needed) for _mp, _si, r, needed in scored_world_sutras]

            print(
                f"\n[PASS 3: world26] CandidateSutras={len(world_candidates)} | PendingSutras={len(pending_world_sutras)} | Langs={len(pass3_world_langs)}",
                flush=True,
            )
            if pending_world_sutras:
                cfg = plan["world26"]
                api_base, gguf, cfg = _launch_stage_server(cfg)
                workers = args.workers or cfg.slots
                total_files_ok = 0
                total_files_err = 0
                completed_sutras = 0
                t_s = time.time()
                try:
                    for s_idx, (rec, needed_langs) in enumerate(pending_world_sutras, start=1):
                        if time.time() >= wall_deadline:
                            print(
                                f"[PASS 3: world26] Hit wall-clock guardrail at sutra {s_idx-1}/{len(pending_world_sutras)}",
                                flush=True,
                            )
                            break
                        cid = rec["id"]
                        col = rec["collection"]
                        zh_p = args.out_dir / "zh-modern" / col / f"{cid}.json.gz"
                        en_p = args.out_dir / "en" / col / f"{cid}.json.gz"
                        zh_doc = json.load(gzip.open(zh_p, "rt", encoding="utf-8")) if zh_p.is_file() else None
                        en_doc = json.load(gzip.open(en_p, "rt", encoding="utf-8")) if en_p.is_file() else None

                        t_sutra = time.time()
                        sutra_ok = 0
                        sutra_err = 0
                        unit_cnt = max(2, len(rec.get("chunkPlan") or []) + 2)
                        lang_conc = max(1, min(len(needed_langs), max(1, workers // max(4, min(unit_cnt, workers)))))
                        per_lang_workers = max(2, workers // lang_conc)

                        def _do_one_lang(lang: str) -> tuple[str, bool, str, float]:
                            if time.time() >= wall_deadline:
                                return lang, False, "wall_deadline", 0.0
                            t0 = time.time()
                            ok, doc, err = translate_scripture(
                                record=rec,
                                lang=lang,
                                api_base=api_base,
                                cfg=cfg,
                                max_workers=per_lang_workers,
                                zh_modern_doc=zh_doc,
                                en_doc=en_doc,
                                context_card=context_cards.get(cid),
                                sanskrit_index=sanskrit_index,
                                llm_reconstruct_fn=cached_dharani_fn,
                                checkpoint_dir=checkpoint_dir,
                                deadline=wall_deadline,
                                cleanup_checkpoint=False,
                            )
                            out_p = args.out_dir / lang / col / f"{cid}.json.gz"
                            if ok and doc is not None:
                                _write_gzip_json_atomic(out_p, doc)
                                _clear_partial_checkpoint(checkpoint_dir, lang, cid)
                                return lang, True, "", time.time() - t0
                            return lang, False, err, time.time() - t0

                        with concurrent.futures.ThreadPoolExecutor(max_workers=lang_conc) as lang_ex:
                            futs = [lang_ex.submit(_do_one_lang, l) for l in needed_langs]
                            for fut in concurrent.futures.as_completed(futs):
                                lang, ok, err, sec = fut.result()
                                if ok:
                                    sutra_ok += 1
                                    total_files_ok += 1
                                    _log_event({"stage": "world26", "id": cid, "lang": lang, "status": "ok", "sec": round(sec, 1)})
                                elif err != "wall_deadline":
                                    sutra_err += 1
                                    total_files_err += 1
                                    _log_event({"stage": "world26", "id": cid, "lang": lang, "status": "error", "err": err})
                                    print(f"  [WARN] {cid} [{lang}] FAIL: {err}", flush=True)

                        if sutra_ok == len(needed_langs):
                            completed_sutras += 1
                        print(
                            f"[PASS 3: world26] Sutra {s_idx}/{len(pending_world_sutras)} {cid:10s} ({rec['tierBand']:9s}) "
                            f"langs={sutra_ok}/{len(needed_langs)} (err={sutra_err}, conc={lang_conc}x{per_lang_workers}) in {(time.time()-t_sutra)/60:.1f}m "
                            f"| totalFiles={total_files_ok} | elapsed={(time.time()-t_global_start)/60:.1f}m",
                            flush=True,
                        )
                        _maybe_snapshot(force=True)
                finally:
                    _cleanup_model(cfg, gguf)
                    _maybe_snapshot(force=True)
                print(
                    f"[PASS 3: world26] DONE: sutrasFull={completed_sutras}, filesOk={total_files_ok}, "
                    f"filesErr={total_files_err}, elapsed={(time.time()-t_s)/60:.1f}m",
                    flush=True,
                )

        # Deterministic post-pass: refresh/enrich `dharaniPhonetics` across ALL existing files in `out_dir`
        if sanskrit_index is not None:
            dp = _load_dharani_phonetics_module()
            rec_by_id = {r["id"]: r for r in records}
            title_by_id = {r["id"]: r.get("title", "") for r in records}
            updated_ph = 0
            for lang in STATIC_DB_LANG_CODES:
                ldir = args.out_dir / lang
                if not ldir.is_dir():
                    continue
                for fpath in sorted(ldir.rglob("*.json.gz")):
                    try:
                        with gzip.open(fpath, "rt", encoding="utf-8") as gz:
                            doc = json.load(gz)
                        cid = doc.get("id", "")
                        unmarked_fn = _make_unmarked_dharani_fn(rec_by_id.get(cid))
                        ph = dp.build_dharani_phonetics_for_doc(
                            cid,
                            doc.get("paragraphs") or [],
                            lang,
                            sanskrit_index,
                            title_zh=title_by_id.get(cid, doc.get("title", "")),
                            llm_reconstruct_fn=cached_dharani_fn,
                            unmarked_dharani_fn=unmarked_fn,
                        )
                        if ph and doc.get("dharaniPhonetics") != ph:
                            doc["dharaniPhonetics"] = ph
                            _write_gzip_json_atomic(fpath, doc)
                            updated_ph += 1
                    except Exception:
                        continue
            if updated_ph:
                print(f"[phonetics] Refreshed/attached authoritative 28-language dharaniPhonetics on {updated_ph} file(s)", flush=True)

    finally:
        if server_mgr is not None:
            server_mgr.stop()

    manifest = rebuild_manifest_atomic(args.out_dir, args.version)
    if args.snapshot_tar:
        pack_checkpoint_snapshot(args.out_dir, args.snapshot_tar)
    print(
        f"\n========================================================================\n"
        f"[M3 COMPLETE] Total wall time: {(time.time() - t_global_start) / 60:.1f} min\n"
        f"  Languages ({len(manifest['languages'])}): {manifest['languages']}\n"
        f"  Scriptures: {len(manifest['scriptures'])}\n"
        f"  Counts: {json.dumps(manifest['counts'], ensure_ascii=False)}\n"
        f"========================================================================",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
