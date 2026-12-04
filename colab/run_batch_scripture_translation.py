#!/usr/bin/env python3
"""
colab/run_batch_scripture_translation.py

ZERO-BAKEOFF 3-Pass Unified llama.cpp GPU Batch Scripture Translator for Milestone M3
(Offline Batch-Translated Static Scripture Database: 白话文 + 27 World Languages).

Design Principles (per User Steering Directive):
  - ZERO multi-model GPU bake-offs or scoring: deterministically selects ONE optimal
    open-source model per pass based on detected GPU VRAM (`nvidia-smi`):
      • Pass 1 (`zh-modern` 白话文):
          - High VRAM (>=75 GiB, G4/H100/A100-80GB): `unsloth/GLM-4.5-Air-GGUF` (UD-Q4_K_XL)
          - Mid VRAM  (36–74 GiB, A100-40GB):        `unsloth/Qwen3.5-35B-A3B-GGUF` (UD-Q4_K_XL)
          - Low VRAM  (<36 GiB, L4 24GB):            `unsloth/GLM-4.7-Flash-GGUF` (UD-Q4_K_XL)
      • Pass 2 (`en` Scholarly English Anchor — ALL GPUs):
          - `christian-steinert/mitra-qwen35-translate-GGUF` (`Mitra-Translate-Qwen3.5-9.0B-Q8_0.gguf`)
      • Pass 3 (26 World Languages — ALL GPUs):
          - `tencent/Hy-MT3-30B-A3B-GGUF` (`Q8_0` on >=75 GiB, `Q4_K_M` on <75 GiB;
            automatic escape hatch to Qwen3.5 MoE if llama-server rejects weights)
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
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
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

# Curated canonical Buddhist doctrinal & esoteric glossary (~115 canonical terms).
# Matched longest-first with span masking so compound terms (`三昧耶` samaya, `母陀羅尼` mātṛkā-dhāraṇī,
# `波羅蜜多`, `菩薩摩訶薩`) NEVER suffer substring collisions (`三昧` samādhi, etc.).
BUDDHIST_GLOSSARY: tuple[tuple[str, str, str, dict[str, str]], ...] = (
    # ── Esoteric / Dhāraṇī / Ritual Core (longest-first guards prevent doctrinal drift) ──
    ("母陀羅尼", "佛母陀罗尼", "mātṛkā-dhāraṇī (matrix dhāraṇī)", {"ja": "母陀羅尼", "ko": "모다라니", "vi": "Mẫu Đà-la-ni", "bo": "མ་མོའི་གཟུངས", "hi": "मातृका-धारणी", "ru": "матрика-дхарани"}),
    ("陀羅尼印", "陀罗尼法印", "dhāraṇī-mudrā", {"ja": "陀羅尼印", "ko": "다라니인", "vi": "Đà-la-ni ấn", "bo": "གཟུངས་ཀྱི་ཕྱག་རྒྱ", "hi": "धारणी-मुद्रा"}),
    ("大灌頂光真言", "大灌顶光真言", "Mahābhiṣeka-raśmi-mantra (Great Consecration Light Mantra)", {"ja": "大灌頂光真言", "ko": "대관정광진언", "vi": "Đại Quán Đỉnh Quang Chân Ngôn", "bo": "དབང་བསྐུར་འོད་ཟེར་ཆེན་པོའི་གསང་སྔགས", "hi": "महाभिषेक-रश्मि-मन्त्र"}),
    ("三昧耶", "三昧耶", "samaya (sacred vow / pledge)", {"ja": "三昧耶", "ko": "삼매야", "vi": "Tam-muội-da", "bo": "དམ་ཚིག", "hi": "समय", "ru": "самая", "mn": "тангараг (самая)"}),
    ("陀羅尼", "陀罗尼", "dhāraṇī", {"ja": "陀羅尼", "ko": "다라니", "vi": "Đà-la-ni", "bo": "གཟུངས", "th": "ธารณี", "hi": "धारणी", "ne": "धारणी", "my": "ဓာရဏီ", "si": "ධාරණී", "km": "ធារណី", "lo": "ທາລະນີ", "ta": "தாரணி", "mn": "тарни", "ru": "дхарани", "uk": "дгарані", "ar": "الداراني"}),
    ("大明呪", "大明咒", "mahāvidyā-mantra", {"bo": "རིག་སྔགས་ཆེན་པོ", "hi": "महाविद्यामन्त्र"}),
    ("明呪", "明咒", "vidyā-mantra", {"bo": "རིག་སྔགས", "hi": "विद्यामन्त्र"}),
    ("真言", "真言", "mantra", {"ja": "真言", "ko": "진언", "vi": "chân ngôn", "bo": "གསང་སྔགས", "hi": "मन्त्र", "ru": "мантра", "mn": "тарни"}),
    ("密言", "密言", "secret mantra", {"bo": "གསང་སྔགས", "hi": "गुह्यमन्त्र"}),
    ("灌頂", "灌顶", "abhiṣeka (consecration)", {"ja": "灌頂", "ko": "관정", "vi": "quán đỉnh", "bo": "དབང་བསྐུར", "hi": "अभिषेक", "ru": "абхишека"}),
    ("加持", "加持", "adhiṣṭhāna (empowerment / sustaining grace)", {"ja": "加持", "ko": "가지", "vi": "gia trì", "bo": "བྱིན་གྱིས་རློབ་པ", "hi": "अधिष्ठान", "ru": "адхиштхана"}),
    ("曼荼羅", "曼荼罗", "maṇḍala", {"ja": "曼荼羅", "ko": "만다라", "vi": "Mạn-đà-la", "bo": "དཀྱིལ་འཁོར", "hi": "मण्डल", "ru": "мандала", "mn": "мандал"}),
    ("手印", "手印", "mudrā", {"bo": "ཕྱག་རྒྱ", "hi": "मुद्रा", "ru": "мудра"}),
    ("印契", "印契", "mudrā", {"bo": "ཕྱག་རྒྱ", "hi": "मुद्रा"}),
    ("結界", "结界", "sīmābandha (sealing the sacred boundary)", {"bo": "མཚམས་བཅད་པ", "hi": "सीमाबन्ध"}),
    ("護摩", "护摩", "homa (fire offering ritual)", {"bo": "སྦྱིན་སྲེག", "hi": "होम"}),
    ("阿闍梨", "阿阇梨", "ācārya (vajra master / preceptor)", {"bo": "སློབ་དཔོན", "hi": "आचार्य", "ru": "ачарья"}),
    ("尸陀林", "尸陀林", "śītavana (charnel ground)", {"ja": "尸陀林", "ko": "시타림", "vi": "Thi-đà lâm", "bo": "བསིལ་བའི་ཚལ", "hi": "शीतवन"}),
    ("窣堵波", "佛塔", "stūpa", {"ja": "卒塔婆（仏塔）", "ko": "솔도파(불탑)", "vi": "bảo tháp (stūpa)", "bo": "མཆོད་རྟེན", "hi": "स्तूप", "ru": "ступа", "mn": "суварга"}),
    ("舍利", "舍利", "śarīra (relics)", {"ja": "舎利", "ko": "사리", "vi": "xá-lợi", "bo": "རིང་བསྲེལ", "hi": "शरीर-धातु", "ru": "шарира"}),
    # ── Buddhas, Bodhisattvas, Disciples & Sacred Figures ──
    ("如來應正等覺", "如来、应供、正等正觉", "Tathāgata, Arhat, Samyaksaṃbuddha", {"bo": "དེ་བཞིན་གཤེགས་པ་དགྲ་བཅོམ་པ་ཡང་དག་པར་རྫོགས་པའི་སངས་རྒྱས"}),
    ("如來", "如来", "Tathāgata", {"ja": "如来", "ko": "여래", "vi": "Như Lai", "bo": "དེ་བཞིན་གཤེགས་པ", "th": "พระตถาคต", "hi": "तथागत", "ne": "तथागत", "my": "တထာဂတ", "si": "තථාගත", "km": "ព្រះតថាគត", "lo": "ພະຕະຖາຄົດ", "ta": "ததாகதர்", "mn": "Татхагата", "ru": "Татхагата", "uk": "Татхагата", "ar": "التاثاغاتا"}),
    ("世尊", "世尊", "Blessed One (Bhagavān)", {"ja": "世尊", "ko": "세존", "vi": "Thế Tôn", "bo": "བཅོམ་ལྡན་འདས", "th": "พระผู้มีพระภาค", "hi": "भगवान्", "ne": "भगवान्", "my": "မြတ်စွာဘုရား", "si": "භාග්‍යවතුන් වහන්සේ", "km": "ព្រះមានព្រះភាគ", "lo": "ພະຜູ້ມີພະພາກ", "ta": "பகவான்", "mn": "Бурхан багш", "ru": "Бхагаван", "uk": "Бгаґаван"}),
    ("薄伽梵", "薄伽梵", "Bhagavān", {"bo": "བཅོམ་ལྡན་འདས", "hi": "भगवान्", "ru": "Бхагаван", "uk": "Бгаґаван"}),
    ("菩薩摩訶薩", "菩萨摩诃萨", "bodhisattva mahāsattva", {"ja": "菩薩摩訶薩", "ko": "보살마하살", "vi": "Bồ-tát Ma-ha-tát", "bo": "བྱང་ཆུབ་སེམས་དཔའ་སེམས་དཔའ་ཆེན་པོ", "hi": "बोधिसत्त्व महासत्त्व", "ru": "бодхисаттва-махасаттва"}),
    ("菩薩", "菩萨", "bodhisattva", {"ja": "菩薩", "ko": "보살", "vi": "Bồ-tát", "bo": "བྱང་ཆུབ་སེམས་དཔའ", "th": "พระโพธิสัตว์", "hi": "बोधिसत्त्व", "ne": "बोधिसत्त्व", "my": "ဗောဓိသတ္တ", "si": "බෝධිසත්ත්ව", "km": "ព្រះពោធិសត្វ", "lo": "ພະໂພທິສັດ", "ta": "போதிசத்துவர்", "mn": "бодьсадва", "ru": "бодхисаттва", "uk": "бодгісаттва", "ar": "البوديساتفا"}),
    ("釋迦牟尼", "释迦牟尼", "Śākyamuni", {"ja": "釈迦牟尼", "ko": "석가모니", "vi": "Thích-ca Mâu-ni", "bo": "ཤཱཀྱ་ཐུབ་པ", "hi": "शाक्यमुनि", "ru": "Шакьямуни", "mn": "Шагжамуни"}),
    ("毘盧遮那", "毗卢遮那", "Vairocana", {"ja": "毘盧遮那", "ko": "비로자나", "vi": "Tỳ-lô-giá-na", "bo": "རྣམ་པར་སྣང་མཛད", "hi": "वैरोचन", "ru": "Вайрочана", "mn": "Вайрочана"}),
    ("藥師琉璃光", "药师琉璃光", "Bhaiṣajyaguru Vaiḍūryaprabha", {"ja": "薬師瑠璃光", "ko": "약사유리광", "vi": "Dược Sư Lưu Ly Quang", "bo": "སྨན་བླ་བཻ་ཌཱུརྱ་འོད", "hi": "भैषज्यगुरु वैडूर्यप्रभ"}),
    ("阿彌陀", "阿弥陀", "Amitābha", {"ja": "阿弥陀", "ko": "아미타", "vi": "A-di-đà", "bo": "འོད་དཔག་མེད", "hi": "अमिताभ", "ru": "Амитабха"}),
    ("觀世音", "观世音", "Avalokiteśvara", {"ja": "観世音", "ko": "관세음", "vi": "Quán Thế Âm", "bo": "སྤྱན་རས་གཟིགས", "hi": "अवलोकितेश्वर", "ru": "Авалокитешвара", "mn": "Жанрайсиг (Авалокитешвара)"}),
    ("觀自在", "观自在", "Avalokiteśvara", {"ja": "観自在", "ko": "관자재", "vi": "Quán Tự Tại", "bo": "སྤྱན་རས་གཟིགས་དབང་ཕྱུག", "hi": "अवलोकितेश्वर", "ru": "Авалокитешвара"}),
    ("文殊師利", "文殊师利", "Mañjuśrī", {"ja": "文殊師利", "ko": "문수사리", "vi": "Văn-thù-sư-lợi", "bo": "འཇམ་དཔལ་དབྱངས", "hi": "मञ्जुश्री", "ru": "Манджушри"}),
    ("曼殊室利", "曼殊室利", "Mañjuśrī", {"bo": "འཇམ་དཔལ་དབྱངས", "hi": "मञ्जुश्री"}),
    ("普賢", "普贤", "Samantabhadra", {"bo": "ཀུན་ཏུ་བཟང་པོ", "hi": "समन्तभद्र", "ru": "Самантабхадра"}),
    ("地藏", "地藏", "Kṣitigarbha", {"bo": "ས་ཡི་སྙིང་པོ", "hi": "क्षितिगर्भ", "ru": "Кшитигарбха"}),
    ("彌勒", "弥勒", "Maitreya", {"bo": "བྱམས་པ", "hi": "मैत्रेय", "ru": "Майтрея"}),
    ("大勢至", "大势至", "Mahāsthāmaprāpta", {"bo": "མཐུ་ཆེན་ཐོབ", "hi": "महास्थामप्राप्त"}),
    ("金剛薩埵", "金刚萨埵", "Vajrasattva", {"bo": "རྡོ་རྗེ་སེམས་དཔའ", "hi": "वज्रसत्त्व", "ru": "Ваджрасаттва"}),
    ("金剛手", "金刚手", "Vajrapāṇi", {"bo": "ཕྱག་ན་རྡོ་རྗེ", "hi": "वज्रपाणि", "ru": "Ваджрапани"}),
    ("大隨求", "大随求", "Mahāpratisarā", {"bo": "སོ་སོར་འབྲང་མ་ཆེན་མོ", "hi": "महाप्रतिसरा"}),
    ("佛頂尊勝", "佛顶尊胜", "Uṣṇīṣavijayā", {"bo": "གཙུག་ཏོར་རྣམ་པར་རྒྱལ་མ", "hi": "उष्णीषविजया"}),
    ("不空羂索", "不空罥索", "Amoghapāśa", {"bo": "དོན་ཡོད་ཞགས་པ", "hi": "अमोघपाश"}),
    ("準提", "准提", "Cundī", {"bo": "ལྷ་མོ་སྐུལ་བྱེད་མ", "hi": "चुन्दी"}),
    ("准提", "准提", "Cundī", {"bo": "ལྷ་མོ་སྐུལ་བྱེད་མ", "hi": "चुन्दी"}),
    ("舍利弗", "舍利弗", "Śāriputra", {"bo": "ཤཱ་རིའི་བུ", "hi": "शारिपुत्र"}),
    ("舍利子", "舍利子", "Śāriputra", {"bo": "ཤཱ་རིའི་བུ", "hi": "शारिपुत्र"}),
    ("須菩提", "须菩提", "Subhūti", {"bo": "རབ་འབྱོར", "hi": "सुभूति"}),
    ("阿難", "阿难", "Ānanda", {"bo": "ཀུན་དགའ་བོ", "hi": "आनन्द"}),
    ("摩訶迦葉", "摩诃迦叶", "Mahākāśyapa", {"bo": "འོད་སྲུང་ཆེན་པོ", "hi": "महाकाश्यप"}),
    ("目犍連", "目犍连", "Maudgalyāyana", {"bo": "མོའུ་གལ་གྱི་བུ", "hi": "मौद्गल्यायन"}),
    # ── Core Doctrinal Terminology (Mahāvyutpatti / BDK / 84000 Standard) ──
    ("阿耨多羅三藐三菩提", "无上正等正觉", "anuttara-samyak-saṃbodhi (unsurpassed, complete awakening)", {"ja": "無上正等正覚（阿耨多羅三藐三菩提）", "ko": "무상정등정각", "vi": "Vô thượng Chánh đẳng Chánh giác", "bo": "བླ་ན་མེད་པ་ཡང་དག་པར་རྫོགས་པའི་བྱང་ཆུབ", "hi": "अनुत्तर-सम्यक्-संबोधि"}),
    ("般若波羅蜜多", "般若波罗蜜多", "prajñāpāramitā (perfection of transcendent wisdom)", {"bo": "ཤེས་རབ་ཀྱི་ཕ་རོལ་ཏུ་ཕྱིན་པ", "hi": "प्रज्ञापारमिता"}),
    ("般若波羅蜜", "般若波罗蜜", "prajñāpāramitā (perfection of transcendent wisdom)", {"bo": "ཤེས་རབ་ཀྱི་ཕ་རོལ་ཏུ་ཕྱིན་པ", "hi": "प्रज्ञापारमिता"}),
    ("波羅蜜多", "波罗蜜多", "pāramitā (perfection)", {"bo": "ཕ་རོལ་ཏུ་ཕྱིན་པ", "hi": "पारमिता"}),
    ("波羅蜜", "波罗蜜", "pāramitā (perfection)", {"bo": "ཕ་རོལ་ཏུ་ཕྱིན་པ", "hi": "पारमिता"}),
    ("般若", "般若智慧", "prajñā (transcendent wisdom)", {"bo": "ཤེས་རབ", "hi": "प्रज्ञा"}),
    ("三摩地", "三摩地正定", "samādhi", {"ja": "三摩地", "ko": "삼마지", "vi": "Tam-ma-địa", "bo": "ཏིང་ངེ་འཛིན", "th": "สมาธิ", "hi": "समाधि", "ne": "समाधि", "ru": "самадхи", "ar": "السامادي", "mn": "самади"}),
    ("三昧", "三昧正定", "samādhi", {"ja": "三昧", "ko": "삼매", "vi": "Tam-muội", "bo": "ཏིང་ངེ་འཛིན", "th": "สมาธิ", "hi": "समाधि"}),
    ("菩提心", "菩提心", "bodhicitta (mind of awakening)", {"bo": "བྱང་ཆུབ་ཀྱི་སེམས", "hi": "बोधिचित्त", "ru": "бодхичитта"}),
    ("菩提", "菩提觉悟", "bodhi (awakening)", {"bo": "བྱང་ཆུབ", "hi": "बोधि", "ru": "бодхи"}),
    ("般涅槃", "般涅槃", "parinirvāṇa", {"bo": "ཡོངས་སུ་མྱ་ངན་ལས་འདས་པ", "hi": "परिनिर्वाण"}),
    ("涅槃", "涅槃", "nirvāṇa", {"bo": "མྱ་ངན་ལས་འདས་པ", "hi": "निर्वाण", "ru": "нирвана"}),
    ("法界", "法界", "dharmadhātu (realm of reality)", {"bo": "ཆོས་ཀྱི་དབྱིངས", "hi": "धर्मधातु"}),
    ("真如", "真如", "tathatā (thusness)", {"bo": "དེ་བཞིན་ཉིད", "hi": "तथता"}),
    ("法輪", "法轮", "dharmacakra (Wheel of the Dharma)", {"bo": "ཆོས་ཀྱི་འཁོར་ལོ", "hi": "धर्मचक्र"}),
    ("法身", "法身", "dharmakāya", {"bo": "ཆོས་ཀྱི་སྐུ", "hi": "धर्मकाय"}),
    ("神通", "神通", "abhijñā (supernormal powers)", {"bo": "མངོན་པར་ཤེས་པ", "hi": "अभिज्ञा"}),
    ("阿羅漢", "阿罗汉", "arhat", {"bo": "དགྲ་བཅོམ་པ", "hi": "अर्हत्", "ru": "архат"}),
    ("辟支佛", "辟支佛", "pratyekabuddha", {"bo": "རང་སངས་རྒྱས", "hi": "प्रत्येकबुद्ध"}),
    ("緣覺", "缘觉", "pratyekabuddha", {"bo": "རང་སངས་རྒྱས", "hi": "प्रत्येकबुद्ध"}),
    ("聲聞", "声闻", "śrāvaka", {"bo": "ཉན་ཐོས", "hi": "श्रावक"}),
    ("苾芻尼", "比丘尼", "bhikṣuṇī", {"bo": "དགེ་སློང་མ", "hi": "भिक्षुणी"}),
    ("比丘尼", "比丘尼", "bhikṣuṇī", {"bo": "དགེ་སློང་མ", "hi": "भिक्षुणी"}),
    ("苾芻", "比丘", "bhikṣu", {"bo": "དགེ་སློང", "th": "ภิกษุ", "hi": "भिक्षु"}),
    ("比丘", "比丘", "bhikṣu", {"bo": "དགེ་སློང", "th": "ภิกษุ", "hi": "भिक्षु"}),
    ("優婆塞", "优婆塞", "upāsaka (layman)", {"bo": "དགེ་བསྙེན", "hi": "उपासक"}),
    ("優婆夷", "优婆夷", "upāsikā (laywoman)", {"bo": "དགེ་བསྙེན་མ", "hi": "उपासिका"}),
    ("沙門", "沙门", "śramaṇa", {"bo": "དགེ་སྦྱོང", "hi": "श्रमण"}),
    ("婆羅門", "婆罗门", "brāhmaṇa", {"bo": "བྲམ་ཟེ", "hi": "ब्राह्मण"}),
    ("善男子", "善男子", "son of noble family", {"bo": "རིགས་ཀྱི་བུ"}),
    ("善女人", "善女人", "daughter of noble family", {"bo": "རིགས་ཀྱི་བུ་མོ"}),
    # ── Karma, Afflictions & Cosmology (Anti-Abrahamic Guard Anchors) ──
    ("五無間業", "五无间重罪", "five offenses of immediate retribution (ānantarya-karma)", {"bo": "མཚམས་མེད་ལྔ"}),
    ("五逆", "五逆重罪", "five heinous offenses (ānantarya-karma)", {"bo": "མཚམས་མེད་ལྔ", "hi": "पञ्चानन्तर्य-कर्म"}),
    ("十惡", "十恶业", "ten unwholesome deeds (daśākuśala-karma)", {"bo": "མི་དགེ་བ་བཅུ", "hi": "दश अकुशल कर्म"}),
    ("四重", "四重根本戒罪", "four grave transgressions (pārājika)", {"bo": "ཕམ་པ་བཞི"}),
    ("三惡趣", "三恶道（地狱、饿鬼、畜生）", "three lower realms", {"bo": "ངན་སོང་གསུམ"}),
    ("三惡道", "三恶道（地狱、饿鬼、畜生）", "three lower realms", {"bo": "ངན་སོང་གསུམ"}),
    ("罪障", "罪障", "karmic obscurations and transgressions", {"bo": "སྡིག་སྒྲིབ", "ru": "кармические омрачения"}),
    ("業障", "业障", "karmic obscurations", {"bo": "ལས་ཀྱི་སྒྲིབ་པ", "ru": "кармические препятствия"}),
    ("煩惱", "烦恼", "kleśa (afflictions)", {"bo": "ཉོན་མོངས", "hi": "क्लेश"}),
    ("無明", "无明", "avidyā (ignorance)", {"bo": "མ་རིག་པ", "hi": "अविद्या"}),
    ("懺悔", "忏悔", "confession and repentance", {"bo": "བཤགས་པ"}),
    ("迴向", "回向", "pariṇāmanā (dedication of merit)", {"bo": "བསྔོ་བ", "hi": "परिणामना"}),
    ("有情", "有情众生", "sentient beings", {"bo": "སེམས་ཅན", "ru": "живые существа", "mn": "амьтан"}),
    ("眾生", "众生", "sentient beings", {"bo": "སེམས་ཅན", "ru": "живые существа", "mn": "хамаг амьтан"}),
    ("天龍八部", "天龙八部", "eight classes of celestial and non-human beings", {"bo": "ལྷ་ཀླུ་སྡེ་བརྒྱད"}),
    ("四大天王", "四大天王", "Four Heavenly Kings (Cāturmahārājika)", {"bo": "རྒྱལ་ཆེན་བཞི"}),
    ("諸天", "诸天众", "devas (celestial beings)", {"bo": "ལྷ་རྣམས", "ru": "дэвы (небожители)"}),
    ("帝釋", "帝释天", "Śakra, Lord of the Devas", {"bo": "བརྒྱ་བྱིན", "hi": "शक्र"}),
    ("大梵天", "大梵天王", "Mahābrahmā", {"bo": "ཚངས་པ་ཆེན་པོ", "hi": "महाब्रह्मा"}),
    ("阿鼻地獄", "阿鼻地狱（无间地狱）", "Avīci hell", {"bo": "མནར་མེད་པའི་དམྱལ་བ", "hi": "अवीचि नरक"}),
    ("地獄", "地狱", "naraka (hell realm)", {"bo": "དམྱལ་བ", "hi": "नरक"}),
    ("餓鬼", "饿鬼", "preta (hungry ghost)", {"bo": "ཡི་དྭགས", "hi": "प्रेत"}),
    ("傍生", "畜生道（旁生）", "animal realm", {"bo": "དུད་འགྲོ"}),
    ("藥叉", "药叉", "yakṣa", {"bo": "གནོད་སྦྱིན", "hi": "यक्ष"}),
    ("羅剎", "罗刹", "rākṣasa", {"bo": "སྲིན་པོ", "hi": "राक्षस"}),
    ("阿蘇羅", "阿修罗", "asura", {"bo": "ལྷ་མ་ཡིན", "hi": "असुर"}),
    ("阿修羅", "阿修罗", "asura", {"bo": "ལྷ་མ་ཡིན", "hi": "असुर"}),
    ("乾闥婆", "乾闼婆", "gandharva", {"bo": "དྲི་ཟ", "hi": "गन्धर्व"}),
    ("緊那羅", "紧那罗", "kiṃnara", {"bo": "མིའམ་ཅི", "hi": "किन्नर"}),
    ("摩睺羅伽", "摩睺罗伽", "mahoraga", {"bo": "ལྟོ་འཕྱེ་ཆེན་པོ", "hi": "महोरग"}),
    ("三千大千世界", "三千大千世界", "trichiliocosm (billion-fold world system)", {"bo": "སྟོང་གསུམ་གྱི་སྟོང་ཆེན་པོའི་འཇིག་རྟེན་གྱི་ཁམས"}),
    ("祇樹給孤獨園", "祇树给孤独园", "Jeta's Grove, Anāthapiṇḍada's Park", {"bo": "རྒྱལ་བུ་རྒྱལ་བྱེད་ཀྱི་ཚལ་མགོན་མེད་ཟས་སྦྱིན་གྱི་ཀུན་དགའ་ར་བ"}),
    ("給孤獨園", "给孤独园", "Anāthapiṇḍada's Park (Jetavana)", {"bo": "མགོན་མེད་ཟས་སྦྱིན་གྱི་ཀུན་དགའ་ར་བ"}),
    ("舍衛國", "舍卫国", "Śrāvastī", {"bo": "མཉན་ཡོད", "hi": "श्रावस्ती"}),
    ("王舍城", "王舍城", "Rājagṛha", {"bo": "རྒྱལ་པོའི་ཁབ", "hi": "राजगृह"}),
    ("耆闍崛山", "灵鹫山（耆阇崛山）", "Vulture Peak (Gṛdhrakūṭa)", {"bo": "བྱ་རྒོད་ཕུང་པོའི་རི", "hi": "गृध्रकूट"}),
    ("極樂世界", "极乐世界", "Sukhāvatī (Land of Utmost Bliss)", {"bo": "བདེ་བ་ཅན་གྱི་ཞིང་ཁམས", "hi": "सुखावती"}),
    ("須彌山", "须弥山", "Mount Sumeru", {"bo": "རི་རབ", "hi": "सुमेरु पर्वत"}),
    ("閻浮提", "阎浮提（南赡部洲）", "Jambudvīpa", {"bo": "འཛམ་བུའི་གླིང", "hi": "जम्बूद्वीप"}),
    ("阿僧祇", "阿僧祇（无数）", "asaṃkhyeya (innumerable)", {"bo": "གྲངས་མེད", "hi": "असंख्येय"}),
    ("俱胝", "俱胝（千万）", "koṭi", {"bo": "བྱེ་བ", "hi": "कोटि"}),
    ("那庾多", "那庾多", "nayuta", {"bo": "ཁྲག་ཁྲིག", "hi": "नयुत"}),
)

_SORTED_GLOSSARY: tuple[tuple[str, str, str, dict[str, str]], ...] = tuple(
    sorted(BUDDHIST_GLOSSARY, key=lambda item: len(item[0]), reverse=True)
)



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
    Selects exactly ONE optimal model per stage based on `vram_gb`.
    """
    # Pass 2 (`en`): MITRA Q8_0 lossless fits EVERY GPU (8.87 GiB)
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
    )

    if vram_gb >= 75.0:
        # Tier H: G4 (95.6 GiB) / H100 (80 GiB) / A100-80GB
        zh_slots = 24 if vram_gb >= 90.0 else 16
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
            )
        else:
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
            )
        else:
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
        )
        world_cfg = ModelStageConfig(
            stage="world26",
            model_label="gemma-4-26B-A4B-it-UD-IQ4_XS",
            hf_repo="unsloth/gemma-4-26B-A4B-it-GGUF",
            hf_files=("gemma-4-26B-A4B-it-UD-IQ4_XS.gguf",),
            slots=2,
            per_slot_ctx=3072,
            thinking_mode="none",
            no_system_role=False,
            repeat_penalty=1.05,
            temperature=0.20,
            top_p=0.85,
        )
    else:
        # Tier L: L4 24GB emergency fallback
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
        )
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
        )

    return {"zh-modern": zh_cfg, "en": en_cfg, "world26": world_cfg}


# ==============================================================================
# 3. Output Sanitization & Publication-Grade Inline Academic QA Gate
# ==============================================================================

THINK_BLOCK_RE = re.compile(
    r"<think>.*?</think>|<\|thought\|>.*?(?:<\|/thought\|>|<\|response\|>|$)|<think>.*$",
    re.S | re.I,
)
SPECIAL_TOKEN_RE = re.compile(
    r"</?think\b|<\|thought\|>|<\|/thought\|>|<\|im_start\|>|<\|im_end\|>|<\|endoftext\|>|<\|hy_Assistant\|>",
    re.I,
)
BIDI_OVERRIDE_RE = re.compile(r"[\u202a-\u202e\u2066-\u2069]")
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
    r"|Output\s+ONLY\s+the\s+[A-Za-z ]+\s+translation",
    re.I,
)
MARKDOWN_BOLD_RE = re.compile(r"\*\*([^*\n]{1,180})\*\*")
MARKDOWN_ITALIC_RE = re.compile(r"(?<!\*)\*([^*\n]{1,180})\*(?!\*)")
PREAMBLE_STRIP_RE = re.compile(
    r"^(?:(?:Here\s+is\s+the\s+translation|Translation|Modern\s+Chinese\s+translation|白话译文|译文|翻译如下)\s*[:：]\s*\n?)",
    re.I,
)

CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ebef]")
KANA_RE = re.compile(r"[\u3040-\u309f\u30a0-\u30ff]")
HANGUL_RE = re.compile(r"[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]")
CYRILLIC_RE = re.compile(r"[\u0400-\u04ff]")
ARABIC_RE = re.compile(r"[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]")
LATIN_RE = re.compile(r"[A-Za-z\u00c0-\u024f\u1e00-\u1eff]")
TRAD_MONGOLIAN_RE = re.compile(r"[\u1800-\u18af]")
UK_SPECIFIC_RE = re.compile(r"[іїєґІЇЄҐ]")
DEVANAGARI_RE = re.compile(r"[\u0900-\u097f]")
NE_STOPWORDS_RE = re.compile(r"(?:छ|छन्|पनि|गर्ने|हुने|र|मा|लाई|बाट|को|का|की|तथा|यदि|भने|गरेमा|हुन्छ|गर्दछ)")
HI_ONLY_RE = re.compile(r"(?:है|हैं|में|और|द्वारा|होता)")
MAJOR_INDIC_TERM_SRC_RE = re.compile(
    r"(?:釋迦牟尼|觀世音|觀自在|陀羅尼|如來|三摩地|阿耨多羅|窣堵波|曼荼羅|波羅蜜|菩薩摩訶薩)"
)
IAST_DIACRITIC_RE = re.compile(r"[āīūṛṝḷṃṁḥṅñṭḍṇśṣĀĪŪṚṂḤŚṢ]")
SUBSTANTIAL_INLINE_NOTE_RE = re.compile(r"[(（]([^()（）]{12,})[)）]")

# Strictly Traditional-only characters (zero valid Simplified Chinese characters)
TRADITIONAL_ONLY_CHARS: frozenset[str] = frozenset(
    "說經無為與來從當應眾薩羅華嚴廣圓滿礙隨觀護願證轉極樂淨國聽聞讚歎養禮歸靈驗災難獄總攝衛稱號憶帶開離處種諸這們時過還進對點問學發義體實譯會書讀寫講論語詞達遠邊雜雲電風飛馬魚鳥龍龜齊齒齡寶莊蓮頂勝億萬滅壽盡煩惱業報懺恆彌藥師釋誦爾復見現親愛惡聖賢聲緣覺諦門間長頭顏類顯餘饒髮鬥鬧鬱魎黨呪廻衞覩甞慙堦墖麤闗鬪聼躰叅恠刼寚"
)

SCRIPT_REGEX_BY_LANG: dict[str, re.Pattern[str]] = {
    "th": re.compile(r"[\u0e00-\u0e7f]"),
    "bo": re.compile(r"[\u0f00-\u0fff]"),
    "my": re.compile(r"[\u1000-\u109f\uaa60-\uaa7f]"),
    "si": re.compile(r"[\u0d80-\u0dff]"),
    "km": re.compile(r"[\u1780-\u17ff\u19e0-\u19ff]"),
    "lo": re.compile(r"[\u0e80-\u0eff]"),
    "hi": re.compile(r"[\u0900-\u097f]"),
    "ne": re.compile(r"[\u0900-\u097f]"),
    "ta": re.compile(r"[\u0b80-\u0bff]"),
}

# Unrelated Indic/SE-Asian/Tibetan script contamination guard (e.g. Oriya U+0B3E inside Tibetan `bo`!)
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
FOREIGN_SCRIPT_CONTAM_BY_LANG: dict[str, re.Pattern[str]] = {}
for _lg in STATIC_DB_LANG_CODES:
    _own = _OWN_INDIC_BLOCK.get(_lg)
    _bad_ranges = "".join(rng for blk, rng in _UNRELATED_INDIC_BLOCKS.items() if blk != _own)
    FOREIGN_SCRIPT_CONTAM_BY_LANG[_lg] = re.compile(f"[{_bad_ranges}]")

# Strict word-boundary Abrahamic distortion guard (mirrors scripts/verify_translations_qa.py)
ABRAHAMIC_PATTERNS: dict[str, list[re.Pattern[str]]] = {
    "en": [
        re.compile(r"\b(?:sins?|sinners?|sinful|souls?)\b", re.I),
        re.compile(r"(?<!\w)God(?!\w)"),
        re.compile(r"\b(?:heavenly\s+father|almighty\s+god|hellfire)\b", re.I),
    ],
    "fr": [re.compile(r"\b(?:péchés?|pécheurs?|âmes?)\b", re.I), re.compile(r"(?<!\w)Dieu(?!\w)")],
    "de": [re.compile(r"\b(?:Sünden?|Sünder|Seelen?)\b"), re.compile(r"(?<!\w)Gott(?!\w)")],
    "es": [re.compile(r"\b(?:pecados?|pecadores?|almas?)\b", re.I), re.compile(r"(?<!\w)Dios(?!\w)")],
    "pt": [re.compile(r"\b(?:pecados?|pecadores?|almas?)\b", re.I), re.compile(r"(?<!\w)Deus(?!\w)")],
    "it": [re.compile(r"\b(?:peccat[oi]|peccator[ei]|anim[ae])\b", re.I), re.compile(r"(?<!\w)Dio(?!\w)")],
    "ru": [re.compile(r"\b(?:грех[а-я]*|душ[аеиуой])\b", re.I), re.compile(r"(?<!\w)Бог[аеуом]?(?!\w)")],
    "uk": [re.compile(r"\b(?:гріх[а-яіїєґ]*|душ[аеіуою])\b", re.I), re.compile(r"(?<!\w)Бог[аеуом]?(?!\w)")],
    "ar": [re.compile(r"(?:الله|خطيئة|الخطايا|روح\s+خالدة)")],
    "id": [re.compile(r"\b(?:Tuhan|dosa\s+asal)\b")],
    "ms": [re.compile(r"\b(?:Tuhan|dosa\s+asal)\b")],
    "nl": [re.compile(r"\b(?:zonden?|zondaars?|zielen?)\b", re.I), re.compile(r"(?<!\w)God(?!\w)")],
    "pl": [re.compile(r"\b(?:grzech[a-złąćęńóśźż]*|dusz[aeyąę])\b", re.I), re.compile(r"(?<!\w)Bóg(?!\w)")],
    "tr": [re.compile(r"\b(?:günah[a-zçğıöşü]*)\b", re.I), re.compile(r"(?<!\w)Allah(?!\w)")],
}


def sanitize_model_output(raw: str, *, lang: str) -> str:
    """Strip stray reasoning tags, markdown emphasis/fences, preambles, bidi overrides, and foreign quotes."""
    text = THINK_BLOCK_RE.sub("", raw or "")
    text = SPECIAL_TOKEN_RE.sub("", text)
    text = BIDI_OVERRIDE_RE.sub("", text)
    text = text.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if len(lines) >= 2 and lines[-1].strip() == "```":
            text = "\n".join(lines[1:-1]).strip()
    text = PREAMBLE_STRIP_RE.sub("", text).strip()
    # Strip stray Markdown bold/italic wrappers (`**text**` / `*text*`) from plain-text outputs
    text = MARKDOWN_BOLD_RE.sub(r"\1", text)
    text = MARKDOWN_ITALIC_RE.sub(r"\1", text)
    # Normalize stray Chinese title brackets in non-CJK target scripts (e.g. Mongolian `(《...»)`!)
    if lang not in ("zh-modern", "ja", "ko"):
        if lang in ("ru", "uk", "mn", "fr", "ar"):
            text = text.replace("《", "«").replace("》", "»").replace("「", "«").replace("」", "»").replace("『", "«").replace("』", "»")
        else:
            text = text.replace("《", '"').replace("》", '"').replace("「", '"').replace("」", '"').replace("『", '"').replace("』", '"')
    # Strip occasional leading/trailing quotes emitted around single-paragraph translations
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ('"', "'"):
        if text.count(text[0]) == 2:
            text = text[1:-1].strip()
    return text


ZH_SEMICLASSICAL_MARKER_RE = re.compile(
    r"(?:若有|悉皆|爾時|尔时|復次|复次|身壞命終|身坏命终|具造|斯世界|彼所|即得|此真言|此陀羅尼|此陀罗尼|即入|告[^，。]{1,12}言)"
)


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
    Publication-grade per-paragraph quality gate run immediately after inference so bad
    outputs trigger single-paragraph corrective retries before writing `.json.gz`.

    When `strict_soft=False`, checks ONLY hard fail-closed invariants.
    When `strict_soft=True`, also enforces publication-grade excellence gates (zero flattened
    gāthās, zero Abrahamic distortions, zero dropped inline notes, low Traditional residue in
    `zh-modern`, authentic `uk`/`ne` markers, and IAST diacritics in `en`).
    """
    cleaned = (trans_text or "").strip()
    if not cleaned:
        return False, "empty_output"
    if SPECIAL_TOKEN_RE.search(cleaned):
        return False, "special_token_leak"
    if REFUSAL_STUB_RE.search(cleaned):
        return False, "refusal_or_stub"
    if PROMPT_META_LEAK_RE.search(cleaned):
        return False, "prompt_meta_leak"
    rep_hit = detect_repetition_loop(cleaned)
    if rep_hit:
        return False, f"repetition_loop({rep_hit})"
    if "```json" in cleaned.lower() or '"translations":' in cleaned:
        return False, "json_wrapper_leak"

    src_cjk = len(CJK_RE.findall(src_text))
    out_cjk = len(CJK_RE.findall(cleaned))

    # Non-CJK target languages must not leak ANY source Chinese characters (even 1-2 like `重罪` or `(加持)`)
    if lang not in ("zh-modern", "ja", "ko"):
        if out_cjk >= 1:
            return False, f"cjk_leak({out_cjk})"

    # Hard check: unrelated Indic/Tibetan/SE-Asian foreign-script contamination (e.g. Oriya in Tibetan!)
    foreign_re = FOREIGN_SCRIPT_CONTAM_BY_LANG.get(lang)
    if foreign_re is not None and foreign_re.search(cleaned):
        bad_ch = foreign_re.search(cleaned)
        code_pt = f"U+{ord(bad_ch.group(0)):04X}" if bad_ch else "?"
        return False, f"foreign_script_contamination({code_pt})"

    # Language-family script verification on substantial prose & headings
    if src_cjk >= 4 and len(cleaned) >= 4:
        lat_cnt = len(LATIN_RE.findall(cleaned))
        if lang == "mn":
            if len(TRAD_MONGOLIAN_RE.findall(cleaned)) > 0:
                return False, "traditional_vertical_mongolian_script"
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

    # Hard check for `zh-modern`: reject verbatim Classical echo & heavy Traditional residue
    if lang == "zh-modern" and not is_meta and kind == "t" and len(s_strip) >= 40:
        if cleaned == s_strip:
            return False, "verbatim_classical_echo"
        if out_cjk >= 30:
            trad_cnt = sum(1 for ch in cleaned if ch in TRADITIONAL_ONLY_CHARS)
            if trad_cnt / max(1, out_cjk) > 0.12:
                return False, f"excessive_traditional_residue({trad_cnt}/{out_cjk})"

    if not strict_soft:
        return True, ""

    # ── Publication-Grade Soft Excellence Gates (drive automatic corrective retries!) ──
    # 0. Stray English/Latin word bleed inside pure non-Latin Buddhist scripts (e.g. `deva` in Khmer)
    if lang in ("bo", "th", "lo", "my", "km", "si", "hi", "ne", "ta", "ar") and not is_meta:
        if len(LATIN_RE.findall(s_strip)) == 0 and len(LATIN_RE.findall(cleaned)) >= 4:
            return False, "soft:stray_latin_in_nonlatin"
    # 1. Flattened gāthā check
    if is_gatha and not is_meta and kind == "t" and len(s_strip) >= 80 and "\n" not in cleaned:
        return False, "soft:flattened_gatha"

    # 2. Abrahamic distortion check across all European / Russian / Arabic / SE-Asian languages
    if lang in ABRAHAMIC_PATTERNS:
        for pat in ABRAHAMIC_PATTERNS[lang]:
            m = pat.search(cleaned)
            if m:
                return False, f"soft:abrahamic_term({m.group(0)})"

    # 3. Dropped substantial inline parenthetical note check
    if not is_meta and kind == "t" and SUBSTANTIAL_INLINE_NOTE_RE.search(s_strip):
        if not any(ch in cleaned for ch in "()（）[]【】"):
            return False, "soft:dropped_inline_note"

    # 4. `zh-modern` strict simplified, vernacular expansion & anti-semi-classical check
    if lang == "zh-modern" and not is_meta and kind == "t":
        if out_cjk >= 25:
            trad_cnt = sum(1 for ch in cleaned if ch in TRADITIONAL_ONLY_CHARS)
            if trad_cnt / max(1, out_cjk) > 0.03:
                return False, f"soft:zh_trad_residue({trad_cnt}/{out_cjk})"
        if len(s_strip) >= 60:
            ratio = len(cleaned) / max(1, len(s_strip))
            if ratio < 0.96:
                return False, f"soft:zh_short_ratio({ratio:.2f})"
        if len(s_strip) >= 30:
            semi_hits = ZH_SEMICLASSICAL_MARKER_RE.findall(cleaned)
            if len(semi_hits) >= 3:
                return False, f"soft:zh_semiclassical_residue({','.join(semi_hits[:3])})"

    # 5. Authentic Ukrainian / Nepali / English IAST checks
    if lang == "uk" and not is_meta:
        cyr_cnt = len(CYRILLIC_RE.findall(cleaned))
        if cyr_cnt >= 60 and not UK_SPECIFIC_RE.search(cleaned):
            return False, "soft:uk_missing_native_letters"
    elif lang == "ne" and not is_meta:
        dev_cnt = len(DEVANAGARI_RE.findall(cleaned))
        if dev_cnt >= 80 and not NE_STOPWORDS_RE.search(cleaned) and len(HI_ONLY_RE.findall(cleaned)) >= 2:
            return False, "soft:ne_hindi_drift"
    elif lang == "en" and not is_meta and len(s_strip) >= 60:
        if MAJOR_INDIC_TERM_SRC_RE.search(s_strip) and not IAST_DIACRITIC_RE.search(cleaned):
            return False, "soft:en_missing_iast"

    return True, ""


# ==============================================================================
# 4. Longest-Match Glossary, Step 0 Whole-Sutra Context Card & Prompt Builders
# ==============================================================================

LATIN_SCRIPT_WORLD_LANGS: frozenset[str] = frozenset(
    {"fr", "de", "es", "pt", "it", "nl", "pl", "tr", "id", "ms", "vi"}
)
NON_LATIN_SCRIPT_LANGS: frozenset[str] = frozenset(
    {"ja", "ko", "th", "bo", "my", "si", "km", "lo", "hi", "mn", "ne", "ta", "ru", "uk", "ar"}
)


def match_glossary_terms(source_text: str, lang: str, max_terms: int = 20) -> list[tuple[str, str]]:
    """
    Select context-relevant Buddhist glossary pairs appearing in `source_text` using
    longest-match-first span masking so compound terms (`三昧耶` samaya, `母陀羅尼`
    mātṛkā-dhāraṇī, `波羅蜜多`, `菩薩摩訶薩`) NEVER suffer false substring matches (`三昧` samādhi).
    NEVER injects English glossary strings into non-Latin script languages (`ja`, `ar`, `mn`, `bo`, etc.).
    """
    matched: list[tuple[str, str]] = []
    remaining = source_text or ""
    for lzh, zh_mod, en_term, asian in _SORTED_GLOSSARY:
        if lzh not in remaining:
            continue
        # Mask matched span FIRST so even if a compound has no native entry for `lang`,
        # a misleading shorter sub-term (like `三昧` inside `三昧耶`) can NEVER hijack it!
        remaining = remaining.replace(lzh, "\x00" * len(lzh))
        if lang == "zh-modern":
            target = zh_mod
        elif lang == "en":
            target = en_term
        elif lang in asian:
            target = asian[lang]
        elif lang in LATIN_SCRIPT_WORLD_LANGS:
            # Strip English parenthetical explanations so European langs receive pure IAST/proper nouns only
            pure = re.sub(r"\s*\([^)]*\)", "", en_term).strip()
            if not pure or (" " in pure and not any(ch in pure for ch in "āīūṛṝḷṃṁḥṅñṭḍṇśṣĀĪŪŚ")):
                continue
            target = pure
        else:
            # Non-Latin target without an explicit native-script entry: skip to prevent English token bleed
            continue
        matched.append((lzh, target))
        if len(matched) >= max_terms:
            break
    return matched


def build_whole_sutra_digest(record: dict[str, Any], max_chars: int = 9000) -> str:
    """Short/medium sutras are read in full; long sutras extract 35% opening + 45% 6-slice body + 20% closing."""
    passthrough = {int(k) for k in (record.get("passthrough") or {}).keys()}
    prose_parts = [
        f"[p{i}{'·题' if k == 'h' else ''}] {t.strip()}"
        for i, (k, t) in enumerate(record.get("paragraphs") or [])
        if k != "d" and i not in passthrough and t.strip()
    ]
    full_text = "\n".join(prose_parts)
    if len(full_text) <= max_chars:
        return full_text

    head_budget = int(max_chars * 0.35)
    mid_budget = int(max_chars * 0.45)
    tail_budget = max_chars - head_budget - mid_budget

    head = full_text[:head_budget]
    tail = full_text[-tail_budget:]
    middle_pool = full_text[head_budget : max(head_budget, len(full_text) - tail_budget)]
    if middle_pool:
        n_slices = 6
        per_slice = max(200, mid_budget // n_slices)
        step = max(1, len(middle_pool) // n_slices)
        mids = [middle_pool[k * step : k * step + per_slice] for k in range(n_slices)]
        mid_str = "\n...\n".join(mids)
    else:
        mid_str = ""
    return f"{head}\n\n[...全经中段均衡节选...]\n{mid_str}\n\n[...全经流通分结尾...]\n{tail}"


def ensure_scripture_context_card(
    record: dict[str, Any],
    *,
    context_card_dir: pathlib.Path | None,
    api_base: str | None = None,
    cfg: ModelStageConfig | None = None,
) -> dict[str, Any] | None:
    """
    Load a cached Step 0 Whole-Scripture Philological Context Card, or generate one using
    a general reasoning/scholarly LLM (Pass 1 flagship model — NEVER an MT-only model).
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
                return cached
        except Exception:
            pass

    if not api_base or cfg is None:
        return None

    max_digest_chars = min(9000, max(2400, int(getattr(cfg, "per_slot_ctx", 8192) * 0.72)))
    digest = build_whole_sutra_digest(record, max_chars=max_digest_chars)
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
        f"【经文内容】\n{digest}"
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

    for attempt in range(2):
        try:
            raw = call_chat_completion(
                api_base=api_base,
                model_alias=cfg.model_label,
                messages=msgs,
                thinking_mode=cfg.thinking_mode,
                temperature=0.1,
                top_p=0.85,
                repeat_penalty=1.03,
                max_tokens=1100,
                timeout_sec=180.0,
            )
            obj = parse_json_object_tolerant(raw)
            if isinstance(obj, dict) and (obj.get("summaryZh") or obj.get("summaryEn")):
                card: dict[str, Any] = {
                    "id": cid,
                    "title": record.get("title", ""),
                    "summaryZh": str(obj.get("summaryZh") or "")[:320],
                    "summaryEn": str(obj.get("summaryEn") or "")[:450],
                    "tone": str(obj.get("tone") or "")[:100],
                    "speakers": [s for s in (obj.get("speakers") or []) if isinstance(s, dict)][:10],
                    "glossary": [g for g in (obj.get("glossary") or []) if isinstance(g, dict)][:16],
                    "generatedBy": cfg.model_label,
                }
                tmp = card_path.with_suffix(".tmp")
                tmp.write_text(json.dumps(card, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                os.replace(tmp, card_path)
                print(
                    f"  [Step0: 全经建档] {cid} OK | speakers={len(card['speakers'])} | glossary={len(card['glossary'])} | {card['summaryZh'][:48]}",
                    flush=True,
                )
                return card
        except Exception as exc:
            if attempt == 1:
                print(f"  [Step0-WARN] {cid} context card skipped ({exc})", flush=True)
    return None


def format_context_card_prefix(card: dict[str, Any] | None, lang: str) -> str:
    """Format a compact, in-distribution context-card header tailored to `lang`."""
    if not card:
        return ""
    if lang == "zh-modern":
        lines = ["【全经宏观语境与统一术语卡（已通读全经，仅作参考勿重复翻译）】"]
        if card.get("summaryZh"):
            lines.append(f"全经主旨：{card['summaryZh']}")
        if card.get("tone"):
            lines.append(f"文风基调：{card['tone']}")
        sp = [
            f"{s.get('lzh', '')}→{s.get('zh', '')}({s.get('role', '')})"
            for s in card.get("speakers", [])
            if s.get("lzh") and s.get("zh")
        ]
        if sp:
            lines.append("出场人物统一译名：" + "；".join(sp))
        gl = [
            f"{g.get('lzh', '')}→{g.get('zh', '')}"
            for g in card.get("glossary", [])
            if g.get("lzh") and g.get("zh")
        ]
        if gl:
            lines.append("本经专有术语统一译法：" + "；".join(gl))
        return "\n".join(lines)
    if lang in LATIN_SCRIPT_WORLD_LANGS or lang == "en":
        lines = ["[Sutra Context (reference only, do not repeat):]"]
        if card.get("summaryEn"):
            lines.append(f"Overview: {card['summaryEn']}")
        sp = [
            f"{s.get('lzh', '')}={s.get('en') or s.get('zh', '')}"
            for s in card.get("speakers", [])
            if s.get("lzh") and (s.get("en") or s.get("zh"))
        ]
        if sp:
            lines.append("Figures: " + "; ".join(sp))
        gl = [
            f"{g.get('lzh', '')}={g.get('en') or g.get('zh', '')}"
            for g in card.get("glossary", [])
            if g.get("lzh") and (g.get("en") or g.get("zh"))
        ]
        if gl:
            lines.append("Terms: " + "; ".join(gl))
        return "\n".join(lines)
    # Non-Latin world scripts (`bo`, `ja`, `ko`, `th`, `hi`, `mn`, `ru`, `uk`, `ar`, etc.):
    # Keep ONLY concise high-level overview (NO raw English glossary dumps that cause English bleed!)
    overview = card.get("summaryEn") or card.get("summaryZh") or ""
    return f"Sutra background (context only): {overview}" if overview else ""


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
        "2. 彻底现代简体白话化：全篇使用典雅、晓畅、精准的现代简体汉语白话文，严禁照抄文言文或仅做繁简转换（严禁残留繁体字，严禁残留“尔时”“复次”“若有”“此经/此真言”“悉皆”“即入”“具造”“身坏命终”“皆散之”等文言或半文言句式；示例：原文“若有善男子受持讀誦此經，所有罪障悉皆消滅。”必须译为“如果有善男子受持、读诵这部经典，他所造的一切罪业障碍都会彻底消除。”自然使用“的、了、在、时候、因此、如果、能够”等现代汉语虚词）。\n"
        "3. 严守“五不翻”与密教/佛学专名：精准区分教理名相（如“三昧耶”译为“三昧耶”而非“三昧/正定”，“母陀罗尼”译为“佛母陀罗尼”而非“母亲陀罗尼”）；内嵌短咒音译必须原音保留，严禁字面胡译。\n"
        "4. 偈颂严格分行：标记 isGatha=true 的偈颂段落必须用换行符 \\n 将每一句诗偈分行排列，严禁压成一整段。\n"
        "5. 原注完整保留、不凭空加注：仅当原文自身带有括号内的夹注/译注时，才完整译出并用括号“（原注：……）”标明；若原文没有夹注，切勿凭空添加额外括号注释或解释。\n"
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
    card_prefix = format_context_card_prefix(context_card, "zh-modern")
    if card_prefix:
        user_parts.append(card_prefix)
    if glossary_lines:
        user_parts.append(f"本段规范佛学术语对照：\n{glossary_lines}")
    if corrective_note:
        user_parts.append(f"重要修正要求：{corrective_note}")
    schema_hint = (
        '{"title":"严格对应 titleOriginal 的简体经题（勿抄 items 中的序言标题）","byline":"严格对应 bylineOriginal 的现代汉语译者署名","translations":{"<key>":"白话译文"}}'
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
        "将文言佛经忠实完整地翻译为典雅流畅、绝无繁体残留与半文言腔（严禁残留“尔时/若有/此真言/悉皆/即入/具造/身坏命终”等文言直抄）的现代简体汉语白话文。"
        "示例：原文“若有善男子受持讀誦此經，所有罪障悉皆消滅。”→ 译文：“如果有善男子受持、读诵这部经典，他所造的一切罪业障碍都会彻底消除。”"
        "不要漏译，内嵌咒语原音保留，原注用“（原注：……）”保留，偈颂必须用换行符 \\n 分行，严禁使用 * 等 Markdown 符号。"
        "只输出译文正文，不要输出任何前言、解释或思考标签。"
    )
    u = []
    card_prefix = format_context_card_prefix(context_card, "zh-modern")
    if card_prefix:
        u.append(card_prefix)
    if g_str:
        u.append(f"术语参考：{g_str}")
    if prev_context:
        u.append(f"上文语境（仅作参考，勿重复翻译）：{prev_context}")
    role_note = "经卷标题/品名" if kind == "h" else ("诗偈（必须用换行符 \\n 将每句诗偈分行）" if is_gatha else "正文段落")
    u.append(f"段落类型：{role_note}")
    if corrective_note:
        u.append(f"修正要求：{corrective_note}")
    u.append(f"原文：\n{src_text}")
    return [{"role": "system", "content": sys_msg}, {"role": "user", "content": "\n".join(u)}]


def build_mitra_en_messages(
    *,
    src_text: str,
    kind: str,
    is_gatha: bool,
    prev_context: str = "",
    corrective_note: str = "",
    context_card: dict[str, Any] | None = None,
) -> list[dict[str, str]]:
    """
    Track 2 (`en` Scholarly English) using MITRA-Translate-Qwen3.5's exact official
    single-user-message translation template + in-distribution Step 0 glossary integration.
    """
    glossary = match_glossary_terms(src_text, "en", max_terms=14)
    # Merge relevant Step 0 sutra-specific speakers/terms directly into MITRA's native glossary format!
    seen_lzh = {k for k, _ in glossary}
    if context_card:
        for entry in list(context_card.get("speakers") or []) + list(context_card.get("glossary") or []):
            lzh_k = str(entry.get("lzh") or "").strip()
            en_v = str(entry.get("en") or "").strip()
            if lzh_k and en_v and lzh_k in src_text and lzh_k not in seen_lzh:
                glossary.append((lzh_k, en_v))
                seen_lzh.add(lzh_k)
                if len(glossary) >= 20:
                    break

    parts = [
        "You are an expert translator of classical Asian languages for the BDK English Tripiṭaka and 84000. "
        "In your translation, use accurate IAST Sanskrit diacritics for proper names and canonical Buddhist terms "
        "(Śākyamuni, Avalokiteśvara, Tathāgata, dhāraṇī, samādhi, samaya, stūpa, bodhisattva, anuttara-samyak-saṃbodhi), "
        "while translating Sanskrit concepts into fluid, dignified, timeless scholarly English. "
        "Strictly avoid Abrahamic vocabulary: NEVER use 'sin', 'sinner', 'sinful', 'soul', 'God', or 'hellfire' "
        "(use 'unwholesome karma', 'transgression', 'wrongdoer', 'sentient being', 'deva'). "
        "Translate every clause completely without omission, keep embedded phonetic mantra syllables untranslated, "
        "keep inline translator notes inside [Note: ...], and output plain text only with NO markdown asterisks (* or **)."
    ]
    if context_card and context_card.get("summaryEn"):
        parts.append(f"Sutra context (background only, do NOT translate): {context_card['summaryEn']}")
    if is_gatha:
        parts.append("This passage is Buddhist verse (gāthā): you MUST render each verse line on a separate line using newlines.")
    elif kind == "h":
        parts.append("This is a scripture title, fascicle heading, or chapter heading.")
    if glossary:
        parts.append("Here is a section of canonical Buddhist glossary references:")
        for lzh, en_t in glossary:
            parts.append(f"{lzh} Means in English: {en_t}")
    if prev_context:
        parts.append(f"Read-only preceding context (do NOT translate this context): {prev_context}")
    if corrective_note:
        parts.append(f"Correction required: {corrective_note}")
    parts.append(f"Here is a piece of text to translate: {src_text}")
    parts.append(
        "Provide only the plain-text translation, without any explanation, markdown formatting, or additional information. "
        "Provide your translation in English:"
    )
    return [{"role": "user", "content": "\n".join(parts)}]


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
) -> list[dict[str, str]]:
    """
    Track 3 (26 World Languages) Dual-Source + English Anchor prompt.
    Follows Tencent Hy-MT3-30B-A3B's official user-only prompt format (NO system role,
    full target language name including explicit `Cyrillic Mongolian` for `mn`).
    """
    meta = LANG_META[lang]
    target_name = meta["en_name"]
    directive = meta["directive"]
    glossary = match_glossary_terms(src_lzh, lang, max_terms=14)

    lines: list[str] = [
        f"Translate the following Buddhist scripture passage into {target_name} at the highest timeless academic publication standard.",
        f"Target language style & script rule: {directive}",
        "Strict rules: Complete translation with zero omissions; preserve embedded phonetic mantra/dhāraṇī syllables "
        "untranslated; preserve inline notes inside parentheses; use plain text ONLY (NO markdown asterisks * or **); "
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
        lines.append("Formatting rule: This is a scripture title or heading. Output ONLY the translated title text itself (never append words like 'title' or 'heading').")
    card_prefix = format_context_card_prefix(context_card, lang)
    if card_prefix:
        lines.append(card_prefix)
    if glossary:
        gloss_str = "; ".join(f"{k} -> {v}" for k, v in glossary)
        lines.append(f"Terminology glossary: {gloss_str}")
    if prev_context:
        lines.append(f"Preceding context (reference only, do NOT translate): {prev_context}")

    lines.append(f"[Original Classical Chinese]:\n{src_lzh}")
    if zh_modern and zh_modern.strip():
        lines.append(f"[Reference Modern Chinese]:\n{zh_modern.strip()}")
    if en_anchor and en_anchor.strip():
        lines.append(f"[Reference Scholarly English]:\n{en_anchor.strip()}")
    if corrective_note:
        lines.append(f"Correction required: {corrective_note}")
    lines.append(f"Output ONLY the plain-text {target_name} translation:")

    prompt_text = "\n\n".join(lines)
    if no_system_role:
        return [{"role": "user", "content": prompt_text}]
    return [
        {
            "role": "system",
            "content": (
                f"You are an expert academic Buddhist scripture translator producing publication-grade "
                f"{target_name} translations. Output ONLY the plain-text translation without markdown asterisks, thinking tags, or commentary."
            ),
        },
        {"role": "user", "content": prompt_text},
    ]


# ==============================================================================
# 5. Pure-Stdlib OpenAI-Compatible HTTP Client & llama-server Lifecycle
# ==============================================================================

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
    timeout_sec: float = 420.0,
) -> str:
    """Thread-safe pure-stdlib POST to OpenAI-compatible `/v1/chat/completions`."""
    url = api_base.rstrip("/") + "/chat/completions"
    body: dict[str, Any] = {
        "model": model_alias,
        "messages": messages,
        "temperature": temperature,
        "top_p": top_p,
        "max_tokens": max_tokens,
        "repeat_penalty": repeat_penalty,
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
    msg = choices[0].get("message") or {}
    content = msg.get("content")
    if not isinstance(content, str):
        raise RuntimeError(f"Missing string content in response: {choices[0]!r}")
    return content


def parse_json_object_tolerant(raw: str) -> dict[str, Any] | None:
    """Extract the outermost JSON object from a model response defensively."""
    cleaned = THINK_BLOCK_RE.sub("", raw or "").strip()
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
            "--cache-type-k",
            "q8_0",
            "--cache-type-v",
            "q8_0",
            "--cache-ram",
            "0",
            "--jinja",
            "--reasoning",
            "off",
            "--cont-batching",
            *cfg.extra_server_args,
        ]
        print(
            f"[llama-server] Launching {cfg.model_label} (slots={cfg.slots}, ctx={cfg.per_slot_ctx}, "
            f"LD_LIBRARY_PATH={env['LD_LIBRARY_PATH'][:160]})...",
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


def _doc_has_quality_defects(
    doc: dict[str, Any],
    record: dict[str, Any] | None,
    *,
    lang: str,
    min_qa_score: float = 99.0,
) -> tuple[bool, str]:
    """
    Detect subtle quality defects in an existing `.json.gz` file so `--retranslate-defects`
    automatically repairs imperfect baseline files (Markdown `*italic*` leaks, Oriya-in-Tibetan,
    Mongolian prompt-echo titles, Abrahamic terms, flattened gāthās, `qaScore < min_qa_score`).
    """
    qs = doc.get("qaScore")
    if isinstance(qs, (int, float)) and float(qs) < min_qa_score:
        return True, f"qaScore({qs})<{min_qa_score}"

    title = str(doc.get("title") or "")
    byline = str(doc.get("byline") or "")
    foreign_re = FOREIGN_SCRIPT_CONTAM_BY_LANG.get(lang)
    for fld, txt in (("title", title), ("byline", byline)):
        if MARKDOWN_ITALIC_RE.search(txt) or MARKDOWN_BOLD_RE.search(txt):
            return True, f"markdown_leak_{fld}"
        if PROMPT_META_LEAK_RE.search(txt):
            return True, f"prompt_meta_leak_{fld}"
        if foreign_re is not None and foreign_re.search(txt):
            return True, f"foreign_script_{fld}"
        if lang not in ("zh-modern", "ja") and ("《" in txt or "》" in txt):
            return True, f"cjk_book_brackets_{fld}"

    paras = doc.get("paragraphs") or []
    src_paras = (record or {}).get("paragraphs") or []
    gatha_set = set((record or {}).get("gathaIndices") or [])
    passthrough = {int(k) for k in ((record or {}).get("passthrough") or {}).keys()}

    for i, item in enumerate(paras):
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            return True, f"malformed_para_{i}"
        kind, text = str(item[0]), str(item[1])
        if kind == "d" or i in passthrough:
            continue
        if MARKDOWN_ITALIC_RE.search(text) or MARKDOWN_BOLD_RE.search(text):
            return True, f"markdown_leak_p{i}"
        if PROMPT_META_LEAK_RE.search(text):
            return True, f"prompt_meta_leak_p{i}"
        if detect_repetition_loop(text):
            return True, f"repetition_loop_p{i}"
        if foreign_re is not None and foreign_re.search(text):
            return True, f"foreign_script_p{i}"
        if lang not in ("zh-modern", "ja") and ("《" in text or "》" in text):
            return True, f"cjk_book_brackets_p{i}"
        if lang in ABRAHAMIC_PATTERNS:
            for pat in ABRAHAMIC_PATTERNS[lang]:
                if pat.search(text):
                    return True, f"abrahamic_p{i}"
        if i in gatha_set and i < len(src_paras) and len(str(src_paras[i][1]).strip()) >= 100:
            if "\n" not in text.strip():
                return True, f"flattened_gatha_p{i}"
        if lang == "zh-modern" and "母亲陀罗尼" in text:
            return True, f"doctrinal_mistranslation_p{i}"
        if lang in ("de", "fr", "es", "pt", "it", "nl", "pl", "mn") and i < len(src_paras):
            if "三昧耶" in str(src_paras[i][1]) and "samādhi" in text.lower() and "samaya" not in text.lower():
                return True, f"samaya_samadhi_confusion_p{i}"

    return False, ""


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
    if not out_path.is_file():
        return False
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
            return False
        if retranslate_defects:
            has_def, _reason = _doc_has_quality_defects(doc, record, lang=lang, min_qa_score=min_qa_score)
            if has_def:
                return False
        return True
    except Exception:
        return False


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
    with full inter-paragraph `prevContext` continuity.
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
                        "kind": kind,
                        "text": text,
                        "isGatha": pidx in gatha_set,
                        "prevContext": prev_prose_map.get(pidx, ""),
                    }
                )
        elif mode == "sub_para":
            pidx = ch["paraIndex"]
            kind, full_text = paragraphs[pidx]
            sub_text = full_text[ch["startChar"] : ch["endChar"]]
            sub_prev = ch.get("prevContextTail") or (prev_prose_map.get(pidx, "") if ch["subIndex"] == 0 else "")
            units.append(
                {
                    "unitKey": f"p{pidx}_s{ch['subIndex']}",
                    "paraIndex": pidx,
                    "subIndex": ch["subIndex"],
                    "subTotal": ch["subTotal"],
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
    if "repetition_loop" in reason:
        return f"CRITICAL: Previous output got stuck in a repetition loop. Write a concise, complete, non-repetitive {target_name} translation and stop cleanly at the end of the passage."
    if "cjk_leak" in reason:
        return f"CRITICAL: Do NOT leave ANY Chinese characters (even in parentheses) in the {target_name} output; translate or transliterate everything purely into {target_name}."
    if "stray_latin_in_nonlatin" in reason:
        return f"CRITICAL: Do NOT leave English or Latin words in the {target_name} output; render every single term strictly in native {target_name} Unicode script."
    if "foreign_script_contamination" in reason:
        return f"CRITICAL: Previous output contained corrupted foreign-script characters ({reason}). Write STRICTLY in clean, authentic {target_name} Unicode script ONLY."
    if "prompt_meta_leak" in reason:
        return f"CRITICAL: Do NOT echo prompt instructions or words like 'academic title'. Output ONLY the pure {target_name} translation of the scripture text itself."
    if "flattened_gatha" in reason:
        if lang == "zh-modern":
            return "重要修正：本段是佛经偈颂（诗偈），必须使用换行符 \\n 将每一句诗偈独立分行，严禁压成一行！"
        return "CRITICAL: This passage is Buddhist verse (gāthā). You MUST separate each verse line with explicit newline characters (\\n); do NOT flatten verse into one line."
    if "abrahamic_term" in reason:
        return (
            f"CRITICAL: Do NOT use Abrahamic terms ({reason}) such as sin/sinner/soul/God/Sünde/Seele/péché/âme/pecado/alma/грех/душа/الله/خطيئة. "
            f"Use authentic Buddhist doctrinal terms in {target_name} (unwholesome karma, transgression, wrongdoer, sentient being, deva)."
        )
    if "dropped_inline_note" in reason:
        if lang == "zh-modern":
            return "重要修正：原文包含括号内的夹注/原注，必须完整译出并用“（原注：……）”保留，严禁丢弃原注！"
        return "CRITICAL: The source contains an inline parenthetical note. You MUST translate and retain it inside parentheses (...) or [Note: ...]."
    if "zh_semiclassical_residue" in reason:
        return "重要修正：译文仍残留半文言词句（如“若有/此真言/悉皆/即入/身坏命终”等）！请彻底化为典雅晓畅的现代简体汉语白话文（如“如果有…这部真言…都会彻底消除”），严禁半文言直抄！"
    if "verbatim_classical_echo" in reason or "zh_trad_residue" in reason or "excessive_traditional_residue" in reason:
        return "重要修正：严禁照抄文言文或残留繁体字！必须彻底译为100%现代简体汉语白话文，自然流畅、零繁体字。"
    if "zh_short_ratio" in reason or "ratio_out_of_bounds" in reason:
        if lang == "zh-modern":
            return "重要修正：译文偏短或疑似省略/半文言直抄！请将原文每一分句与列举项彻底展开译为清晰完整的现代简体汉语白话文。"
        return "CRITICAL: Translate every clause completely without summarizing, omitting, or repeating."
    if "uk_missing_native_letters" in reason:
        return "CRITICAL: Output MUST be authentic UKRAINIAN (with Ukrainian grammar and letters і/ї/є/ґ), NOT Russian."
    if "ne_hindi_drift" in reason:
        return "CRITICAL: Output MUST be authentic NEPALI (using Nepali verbs/particles like छ/छन्/गर्ने/हुने/र/मा/लाई), NOT Hindi."
    if "en_missing_iast" in reason:
        return "CRITICAL: Include accurate academic IAST Sanskrit diacritics (e.g., Tathāgata, Śākyamuni, Avalokiteśvara, dhāraṇī, samādhi, stūpa, anuttara-samyak-saṃbodhi)."
    return f"Previous attempt failed ({reason}). Output ONLY clean, plain-text {target_name} translation."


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
) -> tuple[bool, str, str]:
    """
    Translate a single paragraph/sub-chunk/title/byline with publication-grade inline QA &
    targeted corrective retry. Retains the cleanest hard-valid candidate if a soft excellence
    gate cannot be cleared after all attempts, while remaining strictly fail-closed on hard errors.
    """
    corrective = ""
    last_err = "unknown"
    best_hard_valid: str | None = None
    # Generous output headroom (up to ~4.5x chars, capped at 3200 tokens)
    max_tok = min(3200, max(256, int(len(src_lzh) * 4.5) + 180))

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
        elif lang == "en":
            msgs = build_mitra_en_messages(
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
            )

        try:
            raw = call_chat_completion(
                api_base=api_base,
                model_alias=cfg.model_label,
                messages=msgs,
                thinking_mode=cfg.thinking_mode,
                temperature=temp,
                top_p=cfg.top_p,
                repeat_penalty=rep_pen,
                max_tokens=max_tok,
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
                # Passed ALL hard fail-closed invariants; keep as fallback while trying to perfect soft rule
                if best_hard_valid is None:
                    best_hard_valid = cleaned
            last_err = reason
            corrective = _build_corrective_instruction(lang, reason)
        except Exception as exc:
            last_err = f"http_err:{type(exc).__name__}:{exc}"
            time.sleep(0.5 * (attempt + 1))

    if best_hard_valid is not None:
        return True, best_hard_valid, ""
    return False, "", last_err


def _slice_ref_for_subchunk(ref_full: str, sub_index: int, sub_total: int) -> str:
    """Proportional reference slice when a giant paragraph was split into sub-chunks."""
    if not ref_full or sub_total <= 1:
        return ref_full
    n = len(ref_full)
    s = max(0, int(n * (sub_index / sub_total)) - 80)
    e = min(n, int(n * ((sub_index + 1) / sub_total)) + 80)
    return ref_full[s:e]


def _make_llm_dharani_reconstructor(
    *,
    api_base: str,
    cfg: ModelStageConfig,
    cache_path: pathlib.Path,
    cache_lock: threading.Lock,
) -> Any:
    """Thread-safe cached LLM provisional Sanskrit IAST reconstructor for unmatched long-tail dhāraṇīs."""
    def _reconstruct(canon_id: str, zh_dharani: str) -> str:
        key = f"{canon_id}:{hashlib.sha256(zh_dharani.encode('utf-8')).hexdigest()[:16]}"
        with cache_lock:
            cache = json.loads(cache_path.read_text("utf-8")) if cache_path.is_file() else {}
            if key in cache:
                return str(cache[key])
        prompt = (
            "You are a Buddhist Sanskrit philologist specializing in Tang-dynasty Chinese phonetic transliterations "
            "of Sanskrit dhāraṇīs (Amoghavajra / Xuanzang / Śikṣānanda / Bodhiruci systems).\n"
            "Reconstruct the standard Sanskrit IAST transcription corresponding to the following Classical Chinese phonetic dhāraṇī. "
            "Output ONLY the clean Sanskrit IAST string (with proper diacritics ā ī ū ṛ ṅ ñ ṭ ḍ ṇ ś ṣ ṃ ḥ), "
            "with zero Chinese characters, zero numbering, zero markdown, and zero explanation:\n\n"
            f"{zh_dharani[:1500]}"
        )
        try:
            raw = call_chat_completion(
                api_base=api_base,
                model_alias=cfg.model_label,
                messages=[{"role": "user", "content": prompt}],
                thinking_mode=cfg.thinking_mode,
                temperature=0.1,
                top_p=0.85,
                repeat_penalty=1.03,
                max_tokens=min(1200, max(128, len(zh_dharani) * 4)),
                timeout_sec=120.0,
            )
            cleaned = sanitize_model_output(raw, lang="en")
            with cache_lock:
                cache = json.loads(cache_path.read_text("utf-8")) if cache_path.is_file() else {}
                cache[key] = cleaned
                cache_path.parent.mkdir(parents=True, exist_ok=True)
                tmp = cache_path.with_suffix(".tmp")
                tmp.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(tmp, cache_path)
            return cleaned
        except Exception:
            return ""

    return _reconstruct


def _load_dharani_phonetics_module() -> Any:
    colab_dir = str(pathlib.Path(__file__).resolve().parent)
    if colab_dir not in sys.path:
        sys.path.insert(0, colab_dir)
    import dharani_phonetics as dp  # type: ignore[import-not-found]
    return dp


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
) -> tuple[bool, dict[str, Any] | None, str]:
    """
    Translate one full CBETA scripture into `lang`, preserving 100% verbatim passthroughs
    (including every `kind === 'd'` dhāraṇī) and exact 1:1 `paraIndex` alignment.
    """
    canon_id = record["id"]
    paragraphs: list[list[str]] = record["paragraphs"]
    passthrough_map: dict[int, str] = {int(k): v for k, v in (record.get("passthrough") or {}).items()}
    gatha_set: set[int] = set(record.get("gathaIndices") or [])
    prev_prose_map = _build_prev_prose_map(record)
    units = _extract_translation_units(record)

    zh_paras = zh_modern_doc.get("paragraphs") if zh_modern_doc else None
    en_paras = en_doc.get("paragraphs") if en_doc else None

    translated_units: dict[str, str] = {}
    meta_results: dict[str, str] = {}
    errors: list[str] = []

    # ── Track 1 (`zh-modern`): Fast JSON-batched chunks with strict single-para repair ──
    if lang == "zh-modern":
        chunks = record["chunkPlan"]
        chunk_jobs: list[tuple[int, dict[str, Any]]] = list(enumerate(chunks))

        def _run_zh_chunk(job_idx: int, ch: dict[str, Any]) -> tuple[dict[str, str], dict[str, str], list[str]]:
            local_units: dict[str, str] = {}
            local_meta: dict[str, str] = {}
            local_errs: list[str] = []
            translate_meta = job_idx == 0

            if ch["mode"] == "multi_para":
                para_indices = ch["paraIndices"]
                items = [
                    {
                        "key": f"p{pidx}",
                        "kind": paragraphs[pidx][0],
                        "isGatha": pidx in gatha_set,
                        "text": paragraphs[pidx][1],
                    }
                    for pidx in para_indices
                ]
                prev_ctx = prev_prose_map.get(para_indices[0], "") if para_indices else ""
            else:
                pidx = ch["paraIndex"]
                sub_text = paragraphs[pidx][1][ch["startChar"] : ch["endChar"]]
                items = [
                    {
                        "key": f"p{pidx}_s{ch['subIndex']}",
                        "kind": paragraphs[pidx][0],
                        "isGatha": bool(ch.get("isGatha")) or (pidx in gatha_set),
                        "text": sub_text,
                    }
                ]
                prev_ctx = ch.get("prevContextTail") or (prev_prose_map.get(pidx, "") if ch["subIndex"] == 0 else "")

            src_chars = sum(len(it["text"]) for it in items)
            max_tok = min(4096, max(512, int(src_chars * 3.2) + 500))
            msgs = build_zh_modern_messages(
                scripture_id=canon_id,
                title=record["title"],
                byline=record.get("byline") or "",
                items=items,
                translate_meta=translate_meta,
                prev_context=prev_ctx,
                context_card=context_card,
            )

            parsed_map: dict[str, str] = {}
            try:
                raw = call_chat_completion(
                    api_base=api_base,
                    model_alias=cfg.model_label,
                    messages=msgs,
                    thinking_mode=cfg.thinking_mode,
                    temperature=cfg.temperature,
                    top_p=cfg.top_p,
                    repeat_penalty=cfg.repeat_penalty,
                    max_tokens=max_tok,
                )
                obj = parse_json_object_tolerant(raw)
                if obj and isinstance(obj.get("translations"), dict):
                    for k, v in obj["translations"].items():
                        if isinstance(v, str):
                            parsed_map[str(k)] = sanitize_model_output(v, lang="zh-modern")
                    if translate_meta:
                        if isinstance(obj.get("title"), str) and obj["title"].strip():
                            local_meta["title"] = sanitize_model_output(obj["title"], lang="zh-modern")
                        if isinstance(obj.get("byline"), str) and obj["byline"].strip():
                            local_meta["byline"] = sanitize_model_output(obj["byline"], lang="zh-modern")
            except Exception:
                pass

            # Validate EVERY item with strict publication-grade checks; repair any defective item individually!
            for it in items:
                k = it["key"]
                cand = parsed_map.get(k, "")
                ok, _reason = fast_inline_qa_check(
                    it["text"],
                    cand,
                    lang="zh-modern",
                    kind=it["kind"],
                    is_gatha=it["isGatha"],
                    strict_soft=True,
                )
                if ok:
                    local_units[k] = cand
                else:
                    ok2, cand2, err2 = translate_single_unit_with_retry(
                        api_base=api_base,
                        cfg=cfg,
                        lang="zh-modern",
                        src_lzh=it["text"],
                        kind=it["kind"],
                        is_gatha=it["isGatha"],
                        prev_context=prev_ctx,
                        context_card=context_card,
                    )
                    if ok2:
                        local_units[k] = cand2
                    else:
                        local_errs.append(f"{k}:{err2}")

            if translate_meta:
                if not local_meta.get("title"):
                    ok_t, t_val, _ = translate_single_unit_with_retry(
                        api_base=api_base,
                        cfg=cfg,
                        lang="zh-modern",
                        src_lzh=record["title"],
                        kind="h",
                        is_gatha=False,
                        is_meta=True,
                        context_card=context_card,
                    )
                    local_meta["title"] = t_val if ok_t else record["title"]
                if not local_meta.get("byline") and (record.get("byline") or "").strip():
                    ok_b, b_val, _ = translate_single_unit_with_retry(
                        api_base=api_base,
                        cfg=cfg,
                        lang="zh-modern",
                        src_lzh=record["byline"],
                        kind="h",
                        is_gatha=False,
                        is_meta=True,
                        context_card=context_card,
                    )
                    local_meta["byline"] = b_val if ok_b else (record.get("byline") or "")

            return local_units, local_meta, local_errs

        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(chunk_jobs) or 1))) as ex:
            futs = [ex.submit(_run_zh_chunk, idx, ch) for idx, ch in chunk_jobs]
            for fut in concurrent.futures.as_completed(futs):
                lu, lm, le = fut.result()
                translated_units.update(lu)
                meta_results.update(lm)
                errors.extend(le)

        # Handle edge case where a sutra had 0 translatable chunks (all passthrough)
        if not chunk_jobs:
            meta_results["title"] = record["title"]
            meta_results["byline"] = record.get("byline") or ""

    # ── Track 2 (`en` MITRA) & Track 3 (26 World Languages Hy-MT3): Single-Unit Parallel ──
    else:
        tasks: list[dict[str, Any]] = []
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
        if (record.get("byline") or "").strip():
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
                    "zhRef": _slice_ref_for_subchunk(zh_full, u["subIndex"], u["subTotal"]),
                    "enRef": _slice_ref_for_subchunk(en_full, u["subIndex"], u["subTotal"]),
                    "prevContext": u["prevContext"],
                }
            )

        def _run_unit_task(t: dict[str, Any]) -> tuple[str, str, bool, str, str]:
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

        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(tasks)))) as ex:
            futs = [ex.submit(_run_unit_task, t) for t in tasks]
            for fut in concurrent.futures.as_completed(futs):
                ttype, key, ok, val, err = fut.result()
                if ttype == "meta_title":
                    meta_results["title"] = val if ok else ((en_doc or {}).get("title") or record["title"])
                elif ttype == "meta_byline":
                    meta_results["byline"] = val if ok else ((en_doc or {}).get("byline") or (record.get("byline") or ""))
                else:
                    if ok:
                        translated_units[key] = val
                    else:
                        errors.append(f"{key}:{err}")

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
        unmarked_fn = lambda t: any(
            passthrough_map.get(i) == "unmarked_phonetic_dharani" and paragraphs[i][1] == t
            for i in passthrough_map
        )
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

    return True, doc, ""


# ==============================================================================
# 7. Incremental Manifest Builder & Checkpoint Snapshot Packer
# ==============================================================================

def rebuild_manifest_atomic(out_dir: pathlib.Path, version: str) -> dict[str, Any]:
    """Scan all completed `<out_dir>/<lang>/<col>/<canonId>.json.gz` and write `manifest.json.gz`."""
    models_by_lang: dict[str, str] = {}
    scriptures: dict[str, list[str]] = {}
    counts: dict[str, int] = {}

    for lang in STATIC_DB_LANG_CODES:
        lang_dir = out_dir / lang
        if not lang_dir.is_dir():
            continue
        for fpath in sorted(lang_dir.rglob("*.json.gz")):
            canon_id = fpath.name[:-8]
            try:
                with gzip.open(fpath, "rt", encoding="utf-8") as gz:
                    doc = json.load(gz)
                if doc.get("id") != canon_id or doc.get("lang") != lang:
                    continue
                if lang not in models_by_lang and isinstance(doc.get("model"), str):
                    models_by_lang[lang] = doc["model"]
                scriptures.setdefault(canon_id, []).append(lang)
                counts[lang] = counts.get(lang, 0) + 1
            except Exception:
                continue

    ordered_langs = sorted(counts.keys(), key=lambda c: STATIC_DB_LANG_ORDER.get(c, 999))
    manifest = {
        "version": version,
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "models": {l: models_by_lang.get(l, "unknown") for l in ordered_langs},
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
    ap.add_argument("--repo-dir", type=pathlib.Path, default=None, help="Repository root for authoritative Sanskrit dhāraṇī index")
    ap.add_argument("--enable-dharani-phonetics", action="store_true", help="Attach 28-language dharaniPhonetics to translated docs")
    ap.add_argument("--allow-llm-dharani-fallback", action="store_true", help="Allow provisional LLM Sanskrit IAST reconstruction for unmatched dhāraṇīs")
    ap.add_argument("--retranslate-defects", action="store_true", help="Automatically re-translate existing files with quality defects or low QA score")
    ap.add_argument("--min-existing-qa-score", type=float, default=99.0, help="QA score threshold below which --retranslate-defects re-translates a file")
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
    progress_log = args.out_dir.parent / "translations-progress.jsonl"
    vram_gb = args.vram_gb_override if args.vram_gb_override >= 0 else detect_gpu_vram_gb()
    plan = select_model_plan(vram_gb, hy_mt3_quant=args.hy_mt3_quant, world_fallback=args.world_fallback)

    sutra_filter = [s.strip() for s in args.sutra_ids.split(",") if s.strip()] or None
    records = load_input_records(args.input, sutra_ids=sutra_filter)
    stages = [s.strip() for s in args.stages.split(",") if s.strip()]
    world_langs = [l.strip() for l in args.world_langs.split(",") if l.strip() and l.strip() in LANG_META]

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
    context_cards: dict[str, dict[str, Any]] = {}

    print(
        f"========================================================================\n"
        f"[M3 BATCH TRANSLATOR v2] Publication-Grade 3-Pass Unified llama.cpp\n"
        f"  GPU VRAM: {vram_gb:.1f} GiB | Input sutras: {len(records)} | Stages: {stages}\n"
        f"  Pass 1 (zh-modern): {plan['zh-modern'].model_label} (slots={plan['zh-modern'].slots})\n"
        f"  Pass 2 (en)       : {plan['en'].model_label} (slots={plan['en'].slots})\n"
        f"  Pass 3 (world {len(world_langs):2d}) : {plan['world26'].model_label} (slots={plan['world26'].slots})\n"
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
            if cfg.stage == "world26" and "Hy-MT3" in cfg.model_label:
                print(
                    f"[WARN] Hy-MT3 failed to launch ({exc}); falling back deterministically to Qwen3.5 MoE!",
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

    # Pre-load any already cached Step 0 context cards from disk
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
        # ══════════════════════════════════════════════════════════════════════
        if ("zh-modern" in stages or all_needed_card_records) and time.time() < wall_deadline:
            zh_deadline = min(wall_deadline, time.time() + args.zh_budget_hours * 3600.0)
            zh_queue = records[: args.max_zh_sutras] if "zh-modern" in stages else []
            pending_zh = [
                r
                for r in zh_queue
                if not is_existing_valid_output(
                    args.out_dir / "zh-modern" / r["collection"] / f"{r['id']}.json.gz",
                    r["id"],
                    "zh-modern",
                    r["paragraphCount"],
                    record=r,
                    retranslate_defects=args.retranslate_defects,
                    min_qa_score=args.min_existing_qa_score,
                )
            ]
            print(
                f"\n[PASS 1: zh-modern] Total={len(zh_queue)} | AlreadyDone={len(zh_queue)-len(pending_zh)} | "
                f"Pending={len(pending_zh)} | PendingStep0Cards={len(all_needed_card_records)}",
                flush=True,
            )
            if pending_zh or all_needed_card_records:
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
                    )
                    if (args.enable_dharani_phonetics and args.allow_llm_dharani_fallback)
                    else None
                )
                try:
                    # Step 0: Generate all missing Whole-Sutra Context Cards in parallel across server slots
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

                    # Pre-reconstruct any unmatched dhāraṇīs across all target sutras using flagship LLM!
                    if reconstruct_fn is not None and sanskrit_index is not None:
                        dp = _load_dharani_phonetics_module()
                        for rec_d in records[: max(args.max_zh_sutras, args.max_en_sutras, args.max_world_sutras)]:
                            if time.time() >= zh_deadline:
                                break
                            if rec_d.get("dharaniBlockCount", 0) > 0:
                                dp.build_dharani_phonetics_for_doc(
                                    rec_d["id"],
                                    rec_d["paragraphs"],
                                    "zh-modern",
                                    sanskrit_index,
                                    title_zh=rec_d.get("title", ""),
                                    llm_reconstruct_fn=reconstruct_fn,
                                )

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
                            llm_reconstruct_fn=reconstruct_fn,
                        )
                        out_p = args.out_dir / "zh-modern" / rec["collection"] / f"{rec['id']}.json.gz"
                        if ok and doc is not None:
                            _write_gzip_json_atomic(out_p, doc)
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
                finally:
                    _cleanup_model(cfg, gguf)
                    _maybe_snapshot(force=True)
                print(
                    f"[PASS 1: zh-modern] DONE: ok={done_cnt}, err={err_cnt}, elapsed={(time.time()-t_s)/60:.1f}m",
                    flush=True,
                )

        # Helper to read already-cached LLM dhāraṇī reconstructions offline during Pass 2 & Pass 3
        def _cached_only_dharani_lookup(canon_id: str, zh_dharani: str) -> str:
            if not dharani_cache_path.is_file():
                return ""
            key = f"{canon_id}:{hashlib.sha256(zh_dharani.encode('utf-8')).hexdigest()[:16]}"
            with dharani_cache_lock:
                cache = json.loads(dharani_cache_path.read_text("utf-8"))
                return str(cache.get(key, ""))

        cached_dharani_fn = _cached_only_dharani_lookup if args.allow_llm_dharani_fallback else None

        # ══════════════════════════════════════════════════════════════════════
        # PASS 2: Scholarly English Anchor (`en` · MITRA-Translate-Qwen3.5-9B-Q8_0)
        # ══════════════════════════════════════════════════════════════════════
        if "en" in stages and time.time() < wall_deadline:
            en_deadline = min(wall_deadline, time.time() + args.en_budget_hours * 3600.0)
            en_queue = records[: args.max_en_sutras]
            pending_en = [
                r
                for r in en_queue
                if not is_existing_valid_output(
                    args.out_dir / "en" / r["collection"] / f"{r['id']}.json.gz",
                    r["id"],
                    "en",
                    r["paragraphCount"],
                    record=r,
                    retranslate_defects=args.retranslate_defects,
                    min_qa_score=args.min_existing_qa_score,
                )
            ]
            print(
                f"\n[PASS 2: en (MITRA)] Total={len(en_queue)} | AlreadyDone={len(en_queue)-len(pending_en)} | Pending={len(pending_en)}",
                flush=True,
            )
            if pending_en:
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
                        )
                        out_p = args.out_dir / "en" / rec["collection"] / f"{rec['id']}.json.gz"
                        if ok and doc is not None:
                            _write_gzip_json_atomic(out_p, doc)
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
                finally:
                    _cleanup_model(cfg, gguf)
                    _maybe_snapshot(force=True)
                print(
                    f"[PASS 2: en] DONE: ok={done_cnt}, err={err_cnt}, elapsed={(time.time()-t_s)/60:.1f}m",
                    flush=True,
                )

        # ══════════════════════════════════════════════════════════════════════
        # PASS 3: 26 World Languages (`Hy-MT3-30B-A3B` Dual-Source Sutra-by-Sutra!)
        # ══════════════════════════════════════════════════════════════════════
        if "world26" in stages and world_langs and time.time() < wall_deadline:
            world_candidates = records[: args.max_world_sutras]
            pending_world_sutras = []
            for r in world_candidates:
                needed = [
                    l
                    for l in world_langs
                    if not is_existing_valid_output(
                        args.out_dir / l / r["collection"] / f"{r['id']}.json.gz",
                        r["id"],
                        l,
                        r["paragraphCount"],
                        record=r,
                        retranslate_defects=args.retranslate_defects,
                        min_qa_score=args.min_existing_qa_score,
                    )
                ]
                if needed:
                    pending_world_sutras.append((r, needed))

            print(
                f"\n[PASS 3: world26] CandidateSutras={len(world_candidates)} | PendingSutras={len(pending_world_sutras)} | Langs={len(world_langs)}",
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
                            )
                            out_p = args.out_dir / lang / col / f"{cid}.json.gz"
                            if ok and doc is not None:
                                _write_gzip_json_atomic(out_p, doc)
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
                        ph = dp.build_dharani_phonetics_for_doc(
                            cid,
                            doc.get("paragraphs") or [],
                            lang,
                            sanskrit_index,
                            title_zh=title_by_id.get(cid, doc.get("title", "")),
                            llm_reconstruct_fn=cached_dharani_fn,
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
