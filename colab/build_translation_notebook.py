#!/usr/bin/env python3
"""
colab/build_translation_notebook.py

Generates the production Google Colab notebook for 28-language academic scripture
translation + Step 0 Whole-Sutra Context Cards + 28-language Dhāraṇī Phonetics:
  colab/sarva_dharani_translations_batch.ipynb

Usage:
  python3 colab/build_translation_notebook.py
"""
from __future__ import annotations

import json
import pathlib

REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT_NB = REPO_ROOT / "colab" / "sarva_dharani_translations_batch.ipynb"


def _md(src: str) -> dict:
    return {
        "cell_type": "markdown",
        "metadata": {},
        "source": [line + "\n" for line in src.strip("\n").splitlines()],
    }


def _code(src: str) -> dict:
    return {
        "cell_type": "code",
        "execution_count": None,
        "metadata": {"cellView": "form"} if "#@param" in src else {},
        "outputs": [],
        "source": [line + "\n" for line in src.strip("\n").splitlines()],
    }


CELLS = [
    _md(
        """
# 🪷 梵音宝典（Sarva-Dhāraṇī-Kośa）28 语种传世学术佛经批量翻译工作台（v2.0）

本笔记本直接调用仓库内经过全套单元测试校验的一等模块（[`colab/run_batch_scripture_translation.py`](./run_batch_scripture_translation.py) 与 [`colab/dharani_phonetics.py`](./dharani_phonetics.py)），实现：

1. **Step 0 全经通读语境卡**：由旗舰通用大模型（GLM-4.5-Air / Qwen3.5）先通读全经提炼统一人物名号与专属法数术语卡，供 28 语种共享（杜绝用纯翻译小模型生成 JSON 卡）。
2. **零碰撞最长匹配学术术语表（200+ 佛学/密教专名，覆盖全部 28 语种）**：彻底根除 `三昧耶` 被误匹配为 `samādhi`、`母陀罗尼` 被误译为 `母亲陀罗尼` 等教理偏差。
3. **传世级实时质检 + 4 次自动修正闭环**：自动拦截并重写亚伯拉罕宗教词（`sin/soul/God/Sünde/pecado/грех/الله`）、压扁偈颂、Markdown `*斜体*` 泄漏、异种文字污染（如藏文中混入奥里亚字符）、提示词回声、半文言/繁体残留与夹注遗漏。
4. **玄奘“五不翻”原咒 100% 保留 + 28 国本国读音转写**：严格相似度与长度比门槛匹配权威梵文 IAST，确定性渲染藏文传统梵音叠字（`པདྨ` / `མུ་དྲཱ` / `ཛྭཱ་ལ` / `ཧཱུྃ`）、天城体、日语片假名、韩文谚文、现代汉语完整双元音近似音与 IPA。
"""
    ),
    _code(
        """
#@title 1. 环境检测与任务参数配置
import os, pathlib, shutil, subprocess

RUN_MODE = "core36"  #@param ["pilot", "core36", "mikkyo", "all_cbeta", "custom"]
CUSTOM_SUTRA_IDS = ""  #@param {type:"string"}
USE_GOOGLE_DRIVE = True  #@param {type:"boolean"}
DRIVE_WORKDIR = "/content/drive/MyDrive/sarva-dharani-translations"  #@param {type:"string"}
SEED_FROM_RELEASE = True  #@param {type:"boolean"}
RETRANSLATE_DEFECTS = True  #@param {type:"boolean"}
MIN_EXISTING_QA_SCORE = 99.0  #@param {type:"number"}
STAGES = "zh-modern,en,world26"  #@param {type:"string"}
WORLD_LANGS = "ALL"  #@param {type:"string"}
MAX_WALL_HOURS = 5.0  #@param {type:"number"}
ZH_BUDGET_HOURS = 1.5  #@param {type:"number"}
EN_BUDGET_HOURS = 1.0  #@param {type:"number"}
RELEASE_VERSION = "1.1.2"  #@param {type:"string"}
ENABLE_WHOLE_SUTRA_CONTEXT = True  #@param {type:"boolean"}
ENABLE_DHARANI_PHONETICS = True  #@param {type:"boolean"}
ALLOW_LLM_DHARANI_FALLBACK = True  #@param {type:"boolean"}
MITRA_EXTRA_LANGS = ""  #@param {type:"string"}
STRIP_SAFE_MARKDOWN_FIRST = False  #@param {type:"boolean"}

PILOT_SUTRA_IDS = [
    "T20n1077",   # 佛說七俱胝佛母心大准提陀羅尼經
    "T12n0389",   # 佛垂般涅槃略說教誡經
    "T17n0784",   # 四十二章經
    "T19n1022A",  # 一切如來心祕密全身舍利寶篋印陀羅尼經
    "T19n0968",   # 佛頂尊勝陀羅尼經
    "T14n0450",   # 藥師琉璃光如來本願功德經
    "T08n0235",   # 金剛般若波羅蜜經
    "T19n0967",   # 佛頂尊勝陀羅尼經·佛陀波利譯本
]

def detect_gpu():
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
            text=True, timeout=10,
        ).strip()
        name, mem_mb = [x.strip() for x in out.splitlines()[0].split(",")]
        return True, name, round(float(mem_mb) / 1024.0, 2)
    except Exception:
        return False, "CPU-only (无 GPU)", 0.0

HAS_GPU, GPU_NAME, GPU_VRAM_GB = detect_gpu()
disk = shutil.disk_usage("/content")
print(f"GPU 检测结果 : {GPU_NAME} ({GPU_VRAM_GB:.1f} GiB VRAM)")
print(f"磁盘可用空间 : {disk.free / (1024**3):.1f} GiB / {disk.total / (1024**3):.1f} GiB")
print(f"当前任务模式 : RUN_MODE={RUN_MODE} | STAGES={STAGES} | RETRANSLATE_DEFECTS={RETRANSLATE_DEFECTS}")
"""
    ),
    _code(
        """
#@title 2. 挂载 Google Drive 与初始化持久化工作目录
import pathlib

DRIVE_MOUNTED = pathlib.Path("/content/drive/MyDrive").is_dir()
if USE_GOOGLE_DRIVE and (HAS_GPU or DRIVE_MOUNTED):
    if not DRIVE_MOUNTED:
        from google.colab import drive
        drive.mount("/content/drive")
    DRIVE_MOUNTED = pathlib.Path("/content/drive/MyDrive").is_dir()
    WORK_ROOT = pathlib.Path(DRIVE_WORKDIR)
else:
    WORK_ROOT = pathlib.Path("/content/sarva_translations_work")

REPO_DIR = pathlib.Path("/content/sarva-dharani-kosa")
CANON_DIR = pathlib.Path("/content/sarva_canon")
OUT_DIR = WORK_ROOT / "translations"
INPUT_DIR = WORK_ROOT / "input"
CONTEXT_CARD_DIR = WORK_ROOT / "context_cards"
SNAPSHOT_TAR = WORK_ROOT / "snapshots" / "translations-checkpoint.tar.gz"
LOG_DIR = WORK_ROOT / "logs"
RELEASE_DIR = WORK_ROOT / "releases"
MODEL_DIR = pathlib.Path("/content/models")
LLAMA_BIN_DIR = pathlib.Path("/content/llama-bin")

for d in (CANON_DIR, OUT_DIR, INPUT_DIR, CONTEXT_CARD_DIR, SNAPSHOT_TAR.parent, LOG_DIR, RELEASE_DIR, MODEL_DIR, LLAMA_BIN_DIR):
    d.mkdir(parents=True, exist_ok=True)
print(f"持久化根目录 : {WORK_ROOT} (Google Drive 已挂载={DRIVE_MOUNTED})")
"""
    ),
    _code(
        """
#@title 3. 拉取最新仓库代码、依赖与最新已发布翻译基线
import gzip, hashlib, json, pathlib, subprocess, sys, tarfile, urllib.request

REPO_URL = "https://github.com/fabushiios/sarva-dharani-kosa.git"
if not (REPO_DIR / ".git").is_dir():
    subprocess.run(["git", "clone", "--depth", "1", REPO_URL, str(REPO_DIR)], check=True)
else:
    subprocess.run(["git", "-C", str(REPO_DIR), "pull", "--ff-only"], check=True)

try:
    import huggingface_hub
except ImportError:
    subprocess.run([sys.executable, "-m", "pip", "install", "-q", "huggingface_hub"], check=True)
    import huggingface_hub
print(f"[deps] huggingface_hub {huggingface_hub.__version__} 已就绪")

manifest_path = OUT_DIR / "manifest.json.gz"
desc_path = REPO_DIR / "data" / "translations-release.json"
if desc_path.is_file():
    desc = json.loads(desc_path.read_text(encoding="utf-8"))
    desc_ver = str(desc.get("version") or "").strip()
    def _semver_key(v: str):
        return tuple(int(p) for p in v.split(".") if p.isdigit())
    if desc_ver and (not RELEASE_VERSION.strip() or _semver_key(RELEASE_VERSION) < _semver_key(desc_ver)):
        print(f"[version] 自动同步 RELEASE_VERSION: {RELEASE_VERSION!r} -> {desc_ver!r} (来自 translations-release.json)")
        RELEASE_VERSION = desc_ver
else:
    desc = {}

if SEED_FROM_RELEASE and not manifest_path.is_file() and desc:
    for b in desc.get("bundles") or []:
        tmp_tar = pathlib.Path("/content") / b["name"]
        print(f"[seed] 导入基线包 {b['name']} ({b['url']}) ...")
        urllib.request.urlretrieve(b["url"], tmp_tar)
        actual_size = tmp_tar.stat().st_size
        expected_size = b.get("sizeBytes")
        if expected_size is not None and actual_size != int(expected_size):
            tmp_tar.unlink(missing_ok=True)
            raise ValueError(f"Bundle size mismatch for {b['name']}: got {actual_size}, expected {expected_size}")
        expected_sha = str(b.get("sha256") or "").strip().lower()
        if expected_sha:
            h = hashlib.sha256()
            with tmp_tar.open("rb") as fh:
                for chunk in iter(lambda: fh.read(1 << 20), b""):
                    h.update(chunk)
            actual_sha = h.hexdigest().lower()
            if actual_sha != expected_sha:
                tmp_tar.unlink(missing_ok=True)
                raise ValueError(f"Bundle SHA-256 mismatch for {b['name']}: got {actual_sha}, expected {expected_sha}")
        with tarfile.open(tmp_tar, "r:gz") as tf:
            safe_members = []
            for m in tf.getmembers():
                if not (m.isreg() or m.isdir()):
                    raise ValueError(f"Unsafe non-regular tar member (symlink/hardlink/device): {m.name}")
                parts = pathlib.PurePosixPath(m.name).parts
                if m.name.startswith("/") or "\\" in m.name or ".." in parts or (parts and ":" in parts[0]):
                    raise ValueError(f"Unsafe tar member path: {m.name}")
                safe_members.append(m)
            tf.extractall(OUT_DIR, members=safe_members)
        tmp_tar.unlink(missing_ok=True)

if manifest_path.is_file():
    with gzip.open(manifest_path, "rt", encoding="utf-8") as fh:
        m = json.load(fh)
    full28 = sum(1 for langs in m.get("scriptures", {}).values() if len(langs) >= 28)
    print(f"[checkpoint] 已有进度: {len(m.get('scriptures', {}))} 部经文 ({full28} 部达 28 语种) | 共 {sum(m.get('counts', {}).values())} 文件")
"""
    ),
    _code(
        """
#@title 4. 拉取 CBETA 原文并构建结构化翻译输入队列
import concurrent.futures, gzip, json, os, pathlib, re, sys, time, urllib.request

sys.path.insert(0, str(REPO_DIR / "scripts"))
import prepare_translation_corpus as ptc

HF_CANON_BASE = "https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/canon"
CBETA_DIR = CANON_DIR / "cbeta"
CATALOG_PATH = CANON_DIR / "catalog.json.gz"

if not CATALOG_PATH.is_file():
    urllib.request.urlretrieve(f"{HF_CANON_BASE}/catalog.json.gz", CATALOG_PATH)

with gzip.open(CATALOG_PATH, "rt", encoding="utf-8") as fh:
    catalog = json.load(fh)
cat_by_id = {x["id"]: x for x in catalog}

def dedup_preserve(ids):
    seen, out = set(), []
    for cid in ids:
        if cid in cat_by_id and cid not in seen:
            seen.add(cid)
            out.append(cid)
    return out

existing_langs_by_id = {}
if (OUT_DIR / "manifest.json.gz").is_file():
    with gzip.open(OUT_DIR / "manifest.json.gz", "rt", encoding="utf-8") as fh:
        existing_langs_by_id = json.load(fh).get("scriptures", {})

priority_seed = list(PILOT_SUTRA_IDS) + list(ptc.GOLD7_IDS) + list(ptc.MARQUEE_IDS)
mikkyo_ids = sorted(
    [x["id"] for x in catalog if x.get("vol") in ptc.MIKKYO_VOLS],
    key=lambda cid: (cat_by_id[cid].get("chars", 0), cid),
)

if RUN_MODE == "pilot":
    target_ids = dedup_preserve(PILOT_SUTRA_IDS)
elif RUN_MODE == "core36":
    target_ids = dedup_preserve(PILOT_SUTRA_IDS + sorted(existing_langs_by_id.keys(), key=lambda c: (cat_by_id.get(c, {}).get("chars", 0), c)))
elif RUN_MODE == "mikkyo":
    target_ids = dedup_preserve(priority_seed + mikkyo_ids)
elif RUN_MODE == "all_cbeta":
    rest_ids = sorted([x["id"] for x in catalog], key=lambda cid: (cat_by_id[cid].get("chars", 0), cid))
    target_ids = dedup_preserve(priority_seed + mikkyo_ids + rest_ids)
elif RUN_MODE == "custom":
    target_ids = dedup_preserve([x.strip() for x in re.split(r"[,\\s]+", CUSTOM_SUTRA_IDS) if x.strip()])
else:
    raise ValueError(f"未知 RUN_MODE: {RUN_MODE}")

download_ids = dedup_preserve(target_ids + list(existing_langs_by_id.keys()))

def fetch_one_cbeta(cid):
    col = ptc.extract_cbeta_collection(cid)
    dst = CBETA_DIR / col / f"{cid}.json.gz"
    if dst.is_file() and dst.stat().st_size > 20:
        return cid, False
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".tmp")
    urllib.request.urlretrieve(f"{HF_CANON_BASE}/cbeta/{col}/{cid}.json.gz", tmp)
    os.replace(tmp, dst)
    return cid, True

with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
    list(ex.map(fetch_one_cbeta, download_ids))

INPUT_JSONL = INPUT_DIR / f"translations-input-{RUN_MODE}.jsonl.gz"
tmp_jsonl = INPUT_JSONL.with_suffix(".tmp")
with gzip.open(tmp_jsonl, "wt", encoding="utf-8", compresslevel=6) as out_fh:
    for rank, cid in enumerate(target_ids, start=1):
        col = ptc.extract_cbeta_collection(cid)
        with gzip.open(CBETA_DIR / col / f"{cid}.json.gz", "rt", encoding="utf-8") as fh:
            cdata = json.load(fh)
        tier = "P1a" if cid in priority_seed else ("P2b" if cat_by_id[cid].get("vol") in ptc.MIKKYO_VOLS else "P3")
        rec = ptc.build_scripture_input_record(
            canon_id=cid, tier=tier, tier_band=f"{tier}-{RUN_MODE}",
            priority_rank=rank, selection_reasons=[RUN_MODE], canon_data=cdata,
        )
        out_fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\\n")
os.replace(tmp_jsonl, INPUT_JSONL)
TARGET_SUTRA_COUNT = len(target_ids)
print(f"[queue] 已生成输入队列: {INPUT_JSONL} ({TARGET_SUTRA_COUNT} 部经文)")
"""
    ),
    _code(
        """
#@title 5. 启动传世级 3-Pass 批量翻译（Step 0 语境卡 + 质检自动重写 + 28 国陀罗尼读音）
import sys

if str(REPO_DIR / "colab") not in sys.path:
    sys.path.insert(0, str(REPO_DIR / "colab"))
import run_batch_scripture_translation as rbt

resolved_world_langs = (
    ",".join(rbt.WORLD_26_LANG_CODES)
    if WORLD_LANGS.strip().upper() == "ALL"
    else WORLD_LANGS.strip()
)

cli_argv = [
    "--input", str(INPUT_JSONL),
    "--out-dir", str(OUT_DIR),
    "--version", str(RELEASE_VERSION),
    "--model-dir", str(MODEL_DIR),
    "--llama-bin-dir", str(LLAMA_BIN_DIR),
    "--log-dir", str(LOG_DIR),
    "--snapshot-tar", str(SNAPSHOT_TAR),
    "--repo-dir", str(REPO_DIR),
    "--stages", str(STAGES),
    "--world-langs", resolved_world_langs,
    "--max-wall-hours", str(MAX_WALL_HOURS),
    "--zh-budget-hours", str(ZH_BUDGET_HOURS),
    "--en-budget-hours", str(EN_BUDGET_HOURS),
    "--max-zh-sutras", str(TARGET_SUTRA_COUNT),
    "--max-en-sutras", str(TARGET_SUTRA_COUNT),
    "--max-world-sutras", str(TARGET_SUTRA_COUNT),
]
if ENABLE_WHOLE_SUTRA_CONTEXT:
    cli_argv += ["--context-card-dir", str(CONTEXT_CARD_DIR)]
if ENABLE_DHARANI_PHONETICS:
    cli_argv += ["--enable-dharani-phonetics"]
if ALLOW_LLM_DHARANI_FALLBACK:
    cli_argv += ["--allow-llm-dharani-fallback"]
if RETRANSLATE_DEFECTS:
    cli_argv += ["--retranslate-defects", "--min-existing-qa-score", str(MIN_EXISTING_QA_SCORE)]
if MITRA_EXTRA_LANGS.strip():
    cli_argv += ["--mitra-extra-langs", MITRA_EXTRA_LANGS.strip()]
if STRIP_SAFE_MARKDOWN_FIRST:
    cli_argv += ["--strip-safe-markdown-first"]

if not HAS_GPU:
    print("⏸️ 当前运行时无 GPU，请切换为 G4/H100/A100/L4/T4 GPU 后点击【全部运行】。")
else:
    rc = rbt.main(cli_argv)
    if rc != 0:
        raise RuntimeError(f"翻译流水线异常退出 (exit={rc})")
"""
    ),
    _code(
        """
#@title 6. 自动化 QA 质量校验与多语种抽检
import subprocess, sys

qa_report_path = LOG_DIR / "qa-report.json"
res = subprocess.run([
    sys.executable, str(REPO_DIR / "scripts" / "verify_translations_qa.py"),
    "--translations-dir", str(OUT_DIR),
    "--cbeta-dir", str(CBETA_DIR),
    "--write-scores",
    "--report-json", str(qa_report_path),
], text=True, capture_output=True)
print(res.stdout.strip())
if res.stderr.strip():
    print(res.stderr.strip())
if res.returncode != 0:
    raise RuntimeError(f"QA 校验未通过 (exit={res.returncode})")
"""
    ),
    _code(
        """
#@title 7. 打包标准 Release 产物包与校验清单
import subprocess, sys

res = subprocess.run([
    sys.executable, str(REPO_DIR / "scripts" / "package_translations_release.py"),
    "--translations-dir", str(OUT_DIR),
    "--out-dir", str(RELEASE_DIR),
    "--version", str(RELEASE_VERSION),
    "--rebuild-manifest",
    "--descriptor-out", str(RELEASE_DIR / "translations-release.json"),
], text=True, capture_output=True)
print(res.stdout.strip())
if res.stderr.strip():
    print(res.stderr.strip())
if res.returncode != 0:
    raise RuntimeError(f"打包失败 (exit={res.returncode})")
"""
    ),
]


def main() -> int:
    nb = {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "colab": {"provenance": [], "gpuType": "A100"},
            "kernelspec": {"name": "python3", "display_name": "Python 3"},
            "language_info": {"name": "python"},
            "accelerator": "GPU",
        },
        "cells": CELLS,
    }
    OUT_NB.write_text(json.dumps(nb, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Generated {OUT_NB} ({len(CELLS)} cells)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
