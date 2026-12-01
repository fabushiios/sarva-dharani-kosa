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

# Curated core Buddhist doctrinal glossary (~45 canonical terms).
# Dynamically filtered per chunk so prompts stay tight while preserving terminology consistency.
BUDDHIST_GLOSSARY: tuple[tuple[str, str, str, dict[str, str]], ...] = (
    ("如來", "如来（佛陀）", "Tathāgata", {"ja": "如来", "ko": "여래", "vi": "Như Lai", "bo": "དེ་བཞིན་གཤེགས་པ", "th": "พระตถาคต", "hi": "तथागत", "ru": "Татхагата", "ar": "التاثاغاتا"}),
    ("世尊", "世尊", "Blessed One (Bhagavān)", {"ja": "世尊", "ko": "세존", "vi": "Thế Tôn", "bo": "བཅོམ་ལྡན་འདས", "th": "พระผู้มีพระภาค", "hi": "भगवान्", "ru": "Бхагаван"}),
    ("薄伽梵", "薄伽梵（世尊）", "Bhagavān", {"bo": "བཅོམ་ལྡན་འདས", "hi": "भगवान्", "ru": "Бхагаван"}),
    ("阿耨多羅三藐三菩提", "无上正等正觉（阿耨多罗三藐三菩提）", "anuttara-samyak-saṃbodhi (unsurpassed, complete awakening)", {"bo": "བླ་ན་མེད་པ་ཡང་དག་པར་རྫོགས་པའི་བྱང་ཆུབ"}),
    ("陀羅尼", "陀罗尼（总持）", "dhāraṇī", {"ja": "陀羅尼", "ko": "다라니", "vi": "Đà-la-ni", "bo": "གཟུངས", "th": "ธารณี", "hi": "धारणी", "ru": "дхарани", "ar": "الداراني"}),
    ("真言", "真言", "mantra", {"bo": "གསང་སྔགས", "hi": "मन्त्र", "ru": "мантра"}),
    ("密言", "密言（真言）", "secret mantra", {"bo": "གསང་སྔགས"}),
    ("明呪", "明咒", "vidyā-mantra", {"hi": "विद्यामन्त्र"}),
    ("三摩地", "三摩地（正定）", "samādhi", {"ja": "三摩地", "ko": "삼마지", "vi": "Tam-ma-địa", "bo": "ཏིང་ངེ་འཛིན", "th": "สมาธิ", "hi": "समाधि", "ru": "самадхи", "ar": "السامادي"}),
    ("三昧", "三昧（正定）", "samādhi", {"ja": "三昧", "ko": "삼매", "vi": "Tam-muội", "bo": "ཏིང་ངེ་འཛིན", "th": "สมาธิ", "hi": "समाधि"}),
    ("波羅蜜多", "波罗蜜多（度彼岸）", "pāramitā (perfection)", {"bo": "ཕ་རོལ་ཏུ་ཕྱིན་པ", "hi": "पारमिता"}),
    ("波羅蜜", "波罗蜜（度彼岸）", "pāramitā (perfection)", {"bo": "ཕ་རོལ་ཏུ་ཕྱིན་པ", "hi": "पारमिता"}),
    ("般若", "般若（究竟智慧）", "prajñā (transcendent wisdom)", {"bo": "ཤེས་རབ", "hi": "प्रज्ञा"}),
    ("菩薩摩訶薩", "菩萨摩诃萨", "bodhisattva mahāsattva", {"bo": "བྱང་ཆུབ་སེམས་དཔའ་སེམས་དཔའ་ཆེན་པོ", "hi": "बोधिसत्त्व महासत्त्व"}),
    ("菩薩", "菩萨", "bodhisattva", {"ja": "菩薩", "ko": "보살", "vi": "Bồ-tát", "bo": "བྱང་ཆུབ་སེམས་དཔའ", "th": "พระโพธิสัตว์", "hi": "बोधिसत्त्व", "ru": "бодхисаттва", "ar": "البوديساتفا"}),
    ("阿羅漢", "阿罗汉", "arhat", {"bo": "དགྲ་བཅོམ་པ", "hi": "अर्हत्"}),
    ("苾芻", "比丘", "bhikṣu", {"bo": "དགེ་སློང", "th": "ภิกษุ", "hi": "भिक्षु"}),
    ("比丘", "比丘", "bhikṣu", {"bo": "དགེ་སློང", "th": "ภิกษุ", "hi": "भिक्षु"}),
    ("善男子", "善男子", "son of noble family", {"bo": "རིགས་ཀྱི་བུ"}),
    ("善女人", "善女人", "daughter of noble family", {"bo": "རིགས་ཀྱི་བུ་མོ"}),
    ("窣堵波", "佛塔（窣堵波）", "stūpa", {"bo": "མཆོད་རྟེན", "hi": "स्तूप"}),
    ("曼荼羅", "曼荼罗（坛城）", "maṇḍala", {"bo": "དཀྱིལ་འཁོར", "hi": "मण्डल"}),
    ("五逆", "五逆重罪", "five heinous offenses (ānantarya-karma)", {"bo": "མཚམས་མེད་ལྔ"}),
    ("五無間業", "五无间重罪", "five offenses of immediate retribution (ānantarya-karma)", {"bo": "མཚམས་མེད་ལྔ"}),
    ("三惡趣", "三恶道（地狱、饿鬼、畜生）", "three lower realms", {"bo": "ངན་སོང་གསུམ"}),
    ("三惡道", "三恶道（地狱、饿鬼、畜生）", "three lower realms", {"bo": "ངན་སོང་གསུམ"}),
    ("罪障", "罪障", "karmic obscurations / transgressions", {"bo": "ལས་ཀྱི་སྒྲིབ་པ"}),
    ("業障", "业障", "karmic obscurations", {"bo": "ལས་ཀྱི་སྒྲིབ་པ"}),
    ("有情", "有情众生", "sentient beings", {"bo": "སེམས་ཅན"}),
    ("眾生", "众生", "sentient beings", {"bo": "སེམས་ཅན"}),
    ("諸天", "诸天众", "devas (celestial beings)", {"bo": "ལྷ་རྣམས"}),
    ("藥叉", "药叉", "yakṣa", {}),
    ("羅剎", "罗刹", "rākṣasa", {}),
    ("阿蘇羅", "阿修罗", "asura", {}),
    ("乾闥婆", "乾闼婆", "gandharva", {}),
    ("緊那羅", "紧那罗", "kiṃnara", {}),
    ("摩睺羅伽", "摩睺罗伽", "mahoraga", {}),
    ("阿僧祇", "阿僧祇（无数）", "asaṃkhyeya (innumerable)", {}),
    ("俱胝", "俱胝（千万）", "koṭi", {}),
    ("那庾多", "那庾多", "nayuta", {}),
    ("三千大千世界", "三千大千世界", "trichiliocosm (billion-fold world system)", {"bo": "སྟོང་གསུམ་གྱི་སྟོང་ཆེན་པོའི་འཇིག་རྟེན་གྱི་ཁམས"}),
    ("釋迦牟尼", "释迦牟尼", "Śākyamuni", {}),
    ("觀世音", "观世音", "Avalokiteśvara", {}),
    ("觀自在", "观自在", "Avalokiteśvara", {}),
    ("文殊師利", "文殊师利", "Mañjuśrī", {}),
    ("曼殊室利", "曼殊室利（文殊师利）", "Mañjuśrī", {}),
    ("普賢", "普贤", "Samantabhadra", {}),
    ("地藏", "地藏", "Kṣitigarbha", {}),
    ("藥師琉璃光", "药师琉璃光", "Bhaiṣajyaguru Vaiḍūryaprabha", {}),
    ("阿彌陀", "阿弥陀", "Amitābha", {}),
    ("毘盧遮那", "毗卢遮那", "Vairocana", {}),
    ("大隨求", "大随求", "Mahāpratisarā", {}),
    ("佛頂尊勝", "佛顶尊胜", "Uṣṇīṣavijayā", {}),
    ("不空羂索", "不空罥索", "Amoghapāśa", {}),
    ("準提", "准提", "Cundī", {}),
    ("金剛薩埵", "金刚萨埵", "Vajrasattva", {}),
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
# 3. Output Sanitization & Fast Inline Academic QA Gate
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
CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002ebef]")
KANA_RE = re.compile(r"[\u3040-\u309f\u30a0-\u30ff]")
HANGUL_RE = re.compile(r"[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]")
CYRILLIC_RE = re.compile(r"[\u0400-\u04ff]")
ARABIC_RE = re.compile(r"[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff]")
LATIN_RE = re.compile(r"[A-Za-z\u00c0-\u024f\u1e00-\u1eff]")
TRAD_MONGOLIAN_RE = re.compile(r"[\u1800-\u18af]")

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


def sanitize_model_output(raw: str, *, lang: str) -> str:
    """Strip any stray reasoning tags, outer markdown code fences, and bidi override chars."""
    text = THINK_BLOCK_RE.sub("", raw or "")
    text = SPECIAL_TOKEN_RE.sub("", text)
    text = BIDI_OVERRIDE_RE.sub("", text)
    text = text.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if len(lines) >= 2 and lines[-1].strip() == "```":
            text = "\n".join(lines[1:-1]).strip()
    # Strip occasional leading/trailing quotes emitted around single-paragraph translations
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ('"', "'"):
        if text.count(text[0]) == 2:
            text = text[1:-1].strip()
    return text


def fast_inline_qa_check(
    src_text: str,
    trans_text: str,
    *,
    lang: str,
    kind: str,
    is_meta: bool = False,
) -> tuple[bool, str]:
    """
    Lightweight per-paragraph quality gate run immediately after inference so bad
    outputs trigger single-paragraph corrective retries before writing `.json.gz`.
    """
    cleaned = (trans_text or "").strip()
    if not cleaned:
        return False, "empty_output"
    if SPECIAL_TOKEN_RE.search(cleaned):
        return False, "special_token_leak"
    if REFUSAL_STUB_RE.search(cleaned):
        return False, "refusal_or_stub"
    if "```json" in cleaned.lower() or '"translations":' in cleaned:
        return False, "json_wrapper_leak"

    src_cjk = len(CJK_RE.findall(src_text))
    out_cjk = len(CJK_RE.findall(cleaned))

    # Non-CJK target languages must not leak source Chinese paragraphs
    if lang not in ("zh-modern", "ja", "ko"):
        if out_cjk >= 6 or (out_cjk >= 2 and out_cjk / max(1, len(cleaned)) > 0.15):
            return False, f"cjk_leak({out_cjk})"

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
    if not is_meta and kind == "t" and len(src_text.strip()) >= 60:
        ratio = len(cleaned) / max(1, len(src_text.strip()))
        if lang == "zh-modern":
            if ratio < 0.55 or ratio > 6.5:
                return False, f"ratio_out_of_bounds({ratio:.2f})"
        elif lang in ("ja", "ko"):
            if ratio < 0.45 or ratio > 7.0:
                return False, f"ratio_out_of_bounds({ratio:.2f})"
        else:
            if ratio < 0.70 or ratio > 18.0:
                return False, f"ratio_out_of_bounds({ratio:.2f})"

    return True, ""


# ==============================================================================
# 4. Glossary Matching & Academic Prompt Construction (All 3 Tracks)
# ==============================================================================

LATIN_SCRIPT_WORLD_LANGS: frozenset[str] = frozenset(
    {"fr", "de", "es", "pt", "it", "nl", "pl", "tr", "id", "ms", "vi"}
)
NON_LATIN_SCRIPT_LANGS: frozenset[str] = frozenset(
    {"ja", "ko", "th", "bo", "my", "si", "km", "lo", "hi", "mn", "ne", "ta", "ru", "uk", "ar"}
)


def match_glossary_terms(source_text: str, lang: str, max_terms: int = 16) -> list[tuple[str, str]]:
    """
    Select context-relevant Buddhist glossary pairs appearing in `source_text`.
    NEVER injects English glossary strings into non-Latin script languages (`ja`, `ar`, `mn`, etc.)
    because dedicated MT models (`Hy-MT3`) obey glossary strings literally!
    """
    matched: list[tuple[str, str]] = []
    for lzh, zh_mod, en_term, asian in BUDDHIST_GLOSSARY:
        if lzh not in source_text:
            continue
        if lang == "zh-modern":
            target = zh_mod
        elif lang == "en":
            target = en_term
        elif lang in asian:
            target = asian[lang]
        elif lang in LATIN_SCRIPT_WORLD_LANGS:
            # Strip English parenthetical explanations so French/German/Spanish receive pure IAST/proper nouns only
            pure = re.sub(r"\s*\([^)]*\)", "", en_term).strip()
            # Keep only single-word / proper-noun IAST terms (skip multi-word English phrases)
            if not pure or " " in pure and not any(ch in pure for ch in "āīūṛṝḷṃṁḥṅñṭḍṇśṣĀĪŪŚ"):
                continue
            target = pure
        else:
            # Non-Latin target without an explicit native-script entry: skip to prevent English token bleed
            continue
        matched.append((lzh, target))
        if len(matched) >= max_terms:
            break
    return matched


def build_zh_modern_messages(
    *,
    scripture_id: str,
    title: str,
    byline: str,
    items: list[dict[str, Any]],
    translate_meta: bool,
    prev_context: str = "",
    corrective_note: str = "",
) -> list[dict[str, str]]:
    """Track 1 (`zh-modern` 白话文) academic prompt for general MoE models."""
    combined_src = " ".join(it["text"] for it in items)
    if translate_meta:
        combined_src += f" {title} {byline}"
    glossary = match_glossary_terms(combined_src, "zh-modern")
    glossary_lines = "\n".join(f"- {k} -> {v}" for k, v in glossary)

    system_msg = (
        "你是佛教学术界最高标准的汉传大藏经（CBETA大正藏）现代汉语白话文全译专家，"
        "严格遵循玄奘法师“五不翻”原则、佛光大藏经与中华书局学术今译规范。\n"
        "硬性学术准则：\n"
        "1. 忠实全译、零删节：完整译出每一句经文与每一个列举项，严禁用“等等”“略”概括或删减。\n"
        "2. 彻底白话化：全篇使用典雅、晓畅、准确的现代简体汉语白话文，严禁照抄文言文或仅做繁简转换（即便是《心经》《金刚经》等脍炙人口的名句，也必须彻底展开译为现代汉语散文，自然使用“的、了、在、时候、因此、如果、能够”等现代虚词与句式）。\n"
        "3. 严守“五不翻”与佛学术语：成熟佛学专名保留规范译名；如遇内嵌短咒音译（如唵……娑嚩贺），必须原音保留，严禁字面胡译。\n"
        "4. 偈颂分行：标记 isGatha=true 的偈颂段落必须用换行符 \\n 保留诗偈分行格式。\n"
        "5. 原注保留：原文括号内的夹注/译注必须完整译出并用括号“（原注：……）”标明。\n"
        "6. 纯净JSON输出：严禁输出 <think>、解释或 Markdown 围栏，仅返回一个严格合法的 JSON 对象。"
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
) -> list[dict[str, str]]:
    """Single-paragraph direct fallback prompt for `zh-modern`."""
    glossary = match_glossary_terms(src_text, "zh-modern", max_terms=10)
    g_str = "；".join(f"{k}→{v}" for k, v in glossary)
    sys_msg = (
        "你是汉传佛教大藏经学术白话文全译专家。严格遵循玄奘“五不翻”原则，"
        "将文言佛经忠实完整地翻译为典雅流畅的现代简体汉语白话文（不要照抄文言文，不要漏译，"
        "内嵌咒语原音保留，原注用“（原注：……）”保留，偈颂用换行符分行）。"
        "只输出译文正文，不要输出任何前言、解释或思考标签。"
    )
    u = []
    if g_str:
        u.append(f"术语参考：{g_str}")
    if prev_context:
        u.append(f"上文语境（仅作参考，勿重复翻译）：{prev_context}")
    role_note = "经卷标题/品名" if kind == "h" else ("诗偈（请用换行符分行）" if is_gatha else "正文段落")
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
) -> list[dict[str, str]]:
    """
    Track 2 (`en` Scholarly English) using MITRA-Translate-Qwen3.5's exact official
    single-user-message translation template + Buddhist glossary references.
    """
    glossary = match_glossary_terms(src_text, "en", max_terms=10)
    parts = [
        "You are an expert translator of classical Asian languages for the BDK English Tripiṭaka and 84000. "
        "In your translation, use accurate IAST Sanskrit diacritics for proper names and canonical Buddhist terms "
        "(Śākyamuni, Avalokiteśvara, Tathāgata, dhāraṇī, samādhi, stūpa, bodhisattva, anuttara-samyak-saṃbodhi), "
        "while translating Sanskrit concepts into fluid, dignified scholarly English. "
        "Never translate karma/transgressions as 'sin', sentient beings as 'souls', or devas as 'God'. "
        "Translate every clause completely without omission, keep any embedded phonetic mantra syllables untranslated, "
        "and keep inline translator notes inside [Note: ...]."
    ]
    if is_gatha:
        parts.append("This passage is Buddhist verse (gāthā): render it as clean verse lines separated by newlines.")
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
        "Provide only the translation, without any explanation or additional information. "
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
) -> list[dict[str, str]]:
    """
    Track 3 (26 World Languages) Dual-Source + English Anchor prompt.
    Follows Tencent Hy-MT3-30B-A3B's official user-only prompt format (NO system role,
    full target language name including explicit `Cyrillic Mongolian` for `mn`).
    """
    meta = LANG_META[lang]
    target_name = meta["en_name"]
    directive = meta["directive"]
    glossary = match_glossary_terms(src_lzh, lang, max_terms=10)

    lines: list[str] = [
        f"Translate the following Buddhist scripture passage into {target_name} at the highest academic standard.",
        f"Target language style & script rule: {directive}",
        "Strict rules: Complete translation with zero omissions; preserve embedded phonetic mantra/dhāraṇī syllables "
        "untranslated; preserve inline notes inside parentheses; output ONLY the final translation in "
        f"{target_name} with no preamble, no explanation, and no Chinese commentary.",
    ]
    if lang in NON_LATIN_SCRIPT_LANGS:
        lines.append(
            f"Script purity rule: Write the entire output strictly in {target_name}'s native script — "
            f"render or transliterate Buddhist/Sanskrit terms naturally in {target_name} rather than leaving English or Latin words."
        )
    if is_gatha:
        lines.append("Formatting rule: This is Buddhist verse (gāthā). Preserve stanza line breaks using newlines.")
    elif kind == "h":
        lines.append("Formatting rule: This is a scripture title or heading. Render as a concise academic title.")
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
    lines.append(f"Output ONLY the {target_name} translation:")

    prompt_text = "\n\n".join(lines)
    if no_system_role:
        return [{"role": "user", "content": prompt_text}]
    return [
        {
            "role": "system",
            "content": (
                f"You are an expert academic Buddhist scripture translator producing publication-grade "
                f"{target_name} translations. Output ONLY the translation without thinking tags or commentary."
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
            "4096",
            "--ubatch-size",
            "1024",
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


def is_existing_valid_output(out_path: pathlib.Path, canon_id: str, lang: str, expected_paras: int) -> bool:
    if not out_path.is_file():
        return False
    try:
        with gzip.open(out_path, "rt", encoding="utf-8") as gz:
            doc = json.load(gz)
        return (
            isinstance(doc, dict)
            and doc.get("id") == canon_id
            and doc.get("lang") == lang
            and isinstance(doc.get("paragraphs"), list)
            and len(doc["paragraphs"]) == expected_paras
        )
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


def _extract_translation_units(record: dict[str, Any]) -> list[dict[str, Any]]:
    """
    Build deterministic per-unit list from `record['chunkPlan']` covering every
    non-passthrough paragraph (splitting long paras into sub-chunks seamlessly).
    """
    paragraphs: list[list[str]] = record["paragraphs"]
    gatha_set: set[int] = set(record.get("gathaIndices") or [])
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
                        "prevContext": "",
                    }
                )
        elif mode == "sub_para":
            pidx = ch["paraIndex"]
            kind, full_text = paragraphs[pidx]
            sub_text = full_text[ch["startChar"] : ch["endChar"]]
            units.append(
                {
                    "unitKey": f"p{pidx}_s{ch['subIndex']}",
                    "paraIndex": pidx,
                    "subIndex": ch["subIndex"],
                    "subTotal": ch["subTotal"],
                    "kind": kind,
                    "text": sub_text,
                    "isGatha": bool(ch.get("isGatha")) or (pidx in gatha_set),
                    "prevContext": ch.get("prevContextTail") or "",
                }
            )
    return units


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
    max_retries: int = 3,
) -> tuple[bool, str, str]:
    """Translate a single paragraph/sub-chunk/title/byline with inline QA & corrective retry."""
    corrective = ""
    last_err = "unknown"
    # Generous output headroom (up to ~4.5x chars, capped at 3200 tokens)
    max_tok = min(3200, max(256, int(len(src_lzh) * 4.5) + 180))

    for attempt in range(max_retries):
        temp = min(0.45, cfg.temperature + attempt * 0.10)
        if lang == "zh-modern":
            msgs = build_zh_modern_single_messages(
                src_text=src_lzh,
                kind=kind,
                is_gatha=is_gatha,
                prev_context=prev_context,
                corrective_note=corrective,
            )
        elif lang == "en":
            msgs = build_mitra_en_messages(
                src_text=src_lzh,
                kind=kind,
                is_gatha=is_gatha,
                prev_context=prev_context,
                corrective_note=corrective,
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
            )

        try:
            raw = call_chat_completion(
                api_base=api_base,
                model_alias=cfg.model_label,
                messages=msgs,
                thinking_mode=cfg.thinking_mode,
                temperature=temp,
                top_p=cfg.top_p,
                repeat_penalty=cfg.repeat_penalty,
                max_tokens=max_tok,
            )
            cleaned = sanitize_model_output(raw, lang=lang)
            ok, reason = fast_inline_qa_check(
                src_lzh, cleaned, lang=lang, kind=kind, is_meta=is_meta
            )
            if ok:
                return True, cleaned, ""
            last_err = reason
            if lang == "mn" and "mongolian" in reason:
                corrective = "CRITICAL: Output MUST use modern CYRILLIC Mongolian (Монгол кирилл үсэг), NOT traditional vertical script."
            elif "cjk_leak" in reason:
                corrective = f"CRITICAL: Do NOT leave Chinese characters in the {LANG_META[lang]['en_name']} output; translate everything into {LANG_META[lang]['en_name']}."
            elif "ratio_out_of_bounds" in reason:
                corrective = "CRITICAL: Translate every clause completely without summarizing, omitting, or repeating."
            else:
                corrective = f"Previous attempt failed ({reason}). Output ONLY clean {LANG_META[lang]['en_name']} translation."
        except Exception as exc:
            last_err = f"http_err:{type(exc).__name__}:{exc}"
            time.sleep(0.5 * (attempt + 1))

    return False, "", last_err


def _slice_ref_for_subchunk(ref_full: str, sub_index: int, sub_total: int) -> str:
    """Proportional reference slice when a giant paragraph was split into sub-chunks."""
    if not ref_full or sub_total <= 1:
        return ref_full
    n = len(ref_full)
    s = max(0, int(n * (sub_index / sub_total)) - 80)
    e = min(n, int(n * ((sub_index + 1) / sub_total)) + 80)
    return ref_full[s:e]


def translate_scripture(
    *,
    record: dict[str, Any],
    lang: str,
    api_base: str,
    cfg: ModelStageConfig,
    max_workers: int,
    zh_modern_doc: dict[str, Any] | None = None,
    en_doc: dict[str, Any] | None = None,
) -> tuple[bool, dict[str, Any] | None, str]:
    """
    Translate one full CBETA scripture into `lang`, preserving 100% verbatim passthroughs
    (including every `kind === 'd'` dhāraṇī) and exact 1:1 `paraIndex` alignment.
    """
    canon_id = record["id"]
    paragraphs: list[list[str]] = record["paragraphs"]
    passthrough_map: dict[int, str] = {int(k): v for k, v in (record.get("passthrough") or {}).items()}
    gatha_set: set[int] = set(record.get("gathaIndices") or [])
    units = _extract_translation_units(record)

    zh_paras = zh_modern_doc.get("paragraphs") if zh_modern_doc else None
    en_paras = en_doc.get("paragraphs") if en_doc else None

    translated_units: dict[str, str] = {}
    meta_results: dict[str, str] = {}
    errors: list[str] = []

    # ── Track 1 (`zh-modern`): Fast JSON-batched chunks with single-para fallback ──
    if lang == "zh-modern":
        chunks = record["chunkPlan"]
        chunk_jobs: list[tuple[int, dict[str, Any]]] = list(enumerate(chunks))

        def _run_zh_chunk(job_idx: int, ch: dict[str, Any]) -> tuple[dict[str, str], dict[str, str], list[str]]:
            local_units: dict[str, str] = {}
            local_meta: dict[str, str] = {}
            local_errs: list[str] = []
            translate_meta = job_idx == 0

            if ch["mode"] == "multi_para":
                items = [
                    {
                        "key": f"p{pidx}",
                        "kind": paragraphs[pidx][0],
                        "isGatha": pidx in gatha_set,
                        "text": paragraphs[pidx][1],
                    }
                    for pidx in ch["paraIndices"]
                ]
                prev_ctx = ""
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
                prev_ctx = ch.get("prevContextTail") or ""

            src_chars = sum(len(it["text"]) for it in items)
            max_tok = min(4096, max(512, int(src_chars * 3.0) + 450))
            msgs = build_zh_modern_messages(
                scripture_id=canon_id,
                title=record["title"],
                byline=record.get("byline") or "",
                items=items,
                translate_meta=translate_meta,
                prev_context=prev_ctx,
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

            # Validate every item; fall back to single-paragraph retry for any missing/bad item
            for it in items:
                k = it["key"]
                cand = parsed_map.get(k, "")
                ok, _ = fast_inline_qa_check(it["text"], cand, lang="zh-modern", kind=it["kind"])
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
        # Title & byline metadata translation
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

    print(
        f"========================================================================\n"
        f"[M3 BATCH TRANSLATOR] Zero-Bakeoff 3-Pass Unified llama.cpp\n"
        f"  GPU VRAM: {vram_gb:.1f} GiB | Input sutras: {len(records)} | Stages: {stages}\n"
        f"  Pass 1 (zh-modern): {plan['zh-modern'].model_label} (slots={plan['zh-modern'].slots})\n"
        f"  Pass 2 (en)       : {plan['en'].model_label} (slots={plan['en'].slots})\n"
        f"  Pass 3 (world {len(world_langs):2d}) : {plan['world26'].model_label} (slots={plan['world26'].slots})\n"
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

    try:
        # ══════════════════════════════════════════════════════════════════════
        # PASS 1: Academic Vernacular Chinese (`zh-modern` · 白话文)
        # ══════════════════════════════════════════════════════════════════════
        if "zh-modern" in stages and time.time() < wall_deadline:
            zh_deadline = min(wall_deadline, time.time() + args.zh_budget_hours * 3600.0)
            zh_queue = records[: args.max_zh_sutras]
            pending_zh = [
                r
                for r in zh_queue
                if not is_existing_valid_output(
                    args.out_dir / "zh-modern" / r["collection"] / f"{r['id']}.json.gz",
                    r["id"],
                    "zh-modern",
                    r["paragraphCount"],
                )
            ]
            print(
                f"\n[PASS 1: zh-modern] Total={len(zh_queue)} | AlreadyDone={len(zh_queue)-len(pending_zh)} | Pending={len(pending_zh)}",
                flush=True,
            )
            if pending_zh:
                cfg = plan["zh-modern"]
                api_base, gguf, cfg = _launch_stage_server(cfg)
                workers = args.workers or cfg.slots
                done_cnt = 0
                err_cnt = 0
                t_s = time.time()
                try:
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
            # Order sutra-by-sutra (shortest flagship first within P1a-1 -> P1a-2 -> P1b-short -> P1a-3)
            # so every finished sutra attains 100% complete 28-language coverage!
            world_candidates = records[: args.max_world_sutras]
            # Filter to sutras that need at least 1 world language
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
                        # Saturate all `workers` (32) GPU slots even on short sutras (e.g. Heart Sutra, Ten Small Mantras)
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
