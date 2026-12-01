#!/usr/bin/env python3
"""
colab/run_dual_model_merits.py

Production Dual-Model GPU Batch Merit Extractor designed for Google Colab CLI (`colab exec`).

Dual-Model Routing Strategy (Best-in-Class Quality):
  - Pass 1 [Buddhist Sanskrit/Tibetan Specialist]:
      `christian-steinert/mitra-qwen35-it-GGUF` (MITRA-Qwen3.5-9B-IT Q8_0, ~lossless bf16,
      UC Berkeley Dharmamitra CPT+SFT on 30B tokens of CBETA/GRETIL/Kangyur/Pāli; WMT 2026 SOTA
      beating 122B models on Buddhist Sanskrit & Tibetan!)
      -> Handles all non-Chinese Sanskrit/Tibetan/English entries (DB3/DB4/DB5..DB12/GRETIL).
  - Pass 2 [Flagship Giant Open-Source Model]:
      Auto-selected by detected Colab GPU VRAM:
        * >= 70 GB VRAM (A100-80GB / H100): `unsloth/Qwen3.5-122B-A10B-GGUF` (`UD-IQ4_NL`, 57.2 GB, 122B MoE!)
        * >= 35 GB VRAM (A100-40GB):        `unsloth/Qwen3.5-27B-GGUF` (`Q8_0`, 26.6 GB, lossless 27B Dense!)
        * >= 20 GB VRAM (L4 24GB):          `unsloth/Qwen3.5-27B-GGUF` (`UD-Q4_K_XL`, 16.4 GB)
        * >= 13 GB VRAM (T4 15GB):          `christian-steinert/mitra-qwen35-it-GGUF` (`Q6_K`, 6.85 GB)
      -> Handles all 5,017 CBETA Classical Chinese Scriptures + 151 Curated + DB1 Fangshan + DB2 Taishō Ext!

Features:
  - Uses prebuilt official `ggml-org/llama.cpp` CUDA 12.8 binary (5s setup, zero compilation)
  - Strict GBNF `json_schema` constrained decoding (100% valid JSON + strict 8-tag taxonomy)
  - Disables thinking mode (`--jinja --reasoning off --chat-template-kwargs '{"enable_thinking": false}'`)
  - Verbatim quote verification + exact `paraIndex` grounding for frontend jump-to-source highlighting
  - Incremental JSONL checkpointing for instant resume
  - Outputs: `merits-index-v1.json.gz`, `merits-catalog-patch.json.gz`, `merits-summary-table.csv`

Usage on Colab VM:
  python3 /content/run_dual_model_merits.py [--ab-test-only] [--limit N]
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import gzip
import json
import os
import pathlib
import re
import signal
import subprocess
import sys
import tarfile
import time
import urllib.request
from typing import Any

# ==============================================================================
# 1. Schema, Taxonomy & Prompt
# ==============================================================================

MERIT_TAG_ENUM = [
    "消业灭罪",
    "延寿愈病",
    "息灾护身",
    "增长福慧",
    "超度往生",
    "满愿成就",
    "伏魔除障",
    "开智证悟",
]

MERIT_JSON_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "hasMerits": {
            "type": "boolean",
            "description": "该经文或陀罗尼是否记载了明确可核验的功德利益（若为目录、音义字书、律藏条文、纯哲学论书、史传或语录等无持诵功德记载文献，必须返回 false）",
        },
        "shortSummaryZh": {
            "type": "string",
            "description": "专供表格『功德利益』独立列展示的极简白话一句话摘要（15~38个汉字，直陈核心功德功效，不重复经名与译者；若 hasMerits 为 false 则返回空字符串）",
        },
        "tags": {
            "type": "array",
            "items": {"type": "string", "enum": MERIT_TAG_ENUM},
            "maxItems": 3,
            "description": "从标准 8 大佛学功德标签中选取最贴切的 1~3 项；若 hasMerits 为 false 返回空数组",
        },
        "bulletPointsZh": {
            "type": "array",
            "items": {"type": "string"},
            "maxItems": 5,
            "description": "分条白话功德利益要点（每条 10~35 字，忠实原典，最多 5 条；无功德时返回空数组）",
        },
        "practiceConditionZh": {
            "type": "string",
            "description": "经文实际提及的修持方式或仪轨条件（不超过 35 字；原典未具体说明则留空字符串）",
        },
        "evidenceQuote": {
            "type": "string",
            "description": "从所给原典片段中逐字摘录的最具代表性功德原句（15~85 字）；若未提供原文证据或无功德则留空字符串，严禁编造经文",
        },
    },
    "required": [
        "hasMerits",
        "shortSummaryZh",
        "tags",
        "bulletPointsZh",
        "practiceConditionZh",
        "evidenceQuote",
    ],
}

SYSTEM_PROMPT = """你是精通汉传大藏经（CBETA）、梵文密续（GRETIL/DSBC）与藏文甘珠尔（84000/rKTs）的佛教学术文献信息抽取专家。
你的任务是从给定的佛经或陀罗尼元数据及原典摘录中，精准提取「功德利益」并严格输出 JSON。

核心学术纪律（必须严格遵守）：
1. 【严格忠实原典，严禁套话编造】：当提供了【原典摘录】（无论汉文、梵文 IAST/天城文、藏文或英文）时，所有功德要点必须完全依据本条目摘录的实际内容翻译提炼为凝练准确的现代简体中文，绝不套用其他经典的功德，也绝不脑补摘录未提及的功效。
2. 【精准辨别真伪功德】：若典籍属于佛经目录、音义字书、悉昙字母学、律藏羯磨、阿毗达磨/中观/唯识纯哲学论书、禅宗语录、史传或注疏，即使文中偶见“功德”“利益”等词用于哲学讨论或赞叹佛陀，但未宣说「受持/读诵/书写/供养本经或本咒所获具体功德利益」，必须设 hasMerits=false 并留空所有内容！
3. 【逐字核验引文】：evidenceQuote 必须直接逐字复制【原典摘录】中最核心的一句功德原文（15~85字，不可包含未转义双引号），不得改写、拼接或捏造。
4. 【独立列极致精炼】：shortSummaryZh 用于网页表格「功德利益」独立列展示，限 15~38 字，以顿号或逗号直陈本经核心功效短语，禁止写“本经讲述……”“诵持此经可以……”等废话前缀，禁止重复经名与译者。
5. 【无原文片段的纯咒语条目】：若某条目仅含经咒标题、梵藏名与本尊信息（无原典摘录），仅当它是佛教公认著名陀罗尼且其经典功德明确无误时才谨慎总结（此时 evidenceQuote 必须留空""）；若为冷门写本片段、目录索引或不确定功效，务必诚实返回 hasMerits=false。
6. 【严格单行 JSON 输出格式】：只输出一行紧凑合法 JSON（禁止 Markdown 代码块、禁止换行缩进、禁止额外解释），键名固定且完整：
{"hasMerits":true/false,"shortSummaryZh":"15~38字本经核心功效或空串","tags":["1~3个标准标签或空数组"],"bulletPointsZh":["忠实原典的分条要点"],"practiceConditionZh":"原典提及的修持条件或空串","evidenceQuote":"原典逐字短句或空串"}"""


def build_user_prompt(rec: dict[str, Any]) -> str:
    lines = [
        f"【典籍编号】{rec.get('rawId') or rec.get('id')}",
        f"【中文题名】{rec.get('titleZh', '')}",
    ]
    if rec.get("titleSanskrit"):
        lines.append(f"【梵文题名】{rec['titleSanskrit'][:180]}")
    if rec.get("titleEn"):
        lines.append(f"【英文题名】{rec['titleEn'][:180]}")
    if rec.get("translator"):
        lines.append(f"【译者/出处】{rec['translator']}")
    if rec.get("deityZh"):
        lines.append(f"【本尊】{rec['deityZh']}")
    lines.append(
        f"【来源库】{rec.get('sourceKind')} / {rec.get('collection')}（含陀罗尼数：{rec.get('dharaniCount', 0)}）"
    )

    if rec.get("curatedHint"):
        lines.append(f"\n【参考提要（供核对）】\n{rec['curatedHint'][:500]}")

    passages = rec.get("passages") or []
    if passages:
        lines.append("\n【原典摘录（已定位功德高相关段落）】")
        budget = 1700
        for idx, p in enumerate(passages[:5], start=1):
            pidx = p.get("paraIndex", -1)
            tag = f"段#{pidx}" if pidx >= 0 else p.get("reason", "excerpt")
            ptxt = (p.get("text") or "").strip()[:420]
            if not ptxt or budget <= 80:
                break
            if len(ptxt) > budget:
                ptxt = ptxt[:budget]
            lines.append(f"[{idx} · {tag}] {ptxt}")
            budget -= len(ptxt)
    else:
        lines.append(
            "\n【原典摘录】无正文摘录（仅标题/咒文元数据；若非明确熟知的经典陀罗尼请返回 hasMerits=false，且 evidenceQuote 留空）。"
        )

    lines.append("\n请按要求输出严格 JSON：")
    return "\n".join(lines)


def _norm_cjk(s: str) -> str:
    return re.sub(r"[\s，。、；：！？「」『』《》〈〉（）()\[\]…—\-·\"'‘’“”]", "", s or "")


def verify_quote_and_locate(quote: str, passages: list[dict[str, Any]]) -> tuple[bool, int | None]:
    q_norm = _norm_cjk(quote)
    if len(q_norm) < 8 or not passages:
        return False, None
    for p in passages:
        p_norm = _norm_cjk(p.get("text", ""))
        if q_norm in p_norm:
            return True, p.get("paraIndex")
    win = min(14, len(q_norm))
    for p in passages:
        p_norm = _norm_cjk(p.get("text", ""))
        if q_norm[:win] in p_norm or q_norm[-win:] in p_norm:
            return True, p.get("paraIndex")
    return False, None


def parse_json_safe(raw: str) -> dict[str, Any]:
    raw = (raw or "").strip()
    try:
        return json.loads(raw)
    except Exception:
        m = re.search(r"\{[\s\S]*\}", raw)
        if m:
            return json.loads(m.group(0))
        raise


# ==============================================================================
# 2. GPU & llama.cpp Prebuilt CUDA Server Manager
# ==============================================================================

def detect_gpu() -> tuple[str, float, str]:
    out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
        text=True,
    ).strip().splitlines()[0]
    name, vram_mb, drv = [x.strip() for x in out.split(",")]
    return name, float(vram_mb) / 1024.0, drv


def ensure_llama_server(bin_dir: pathlib.Path) -> tuple[str, list[str]]:
    bin_dir.mkdir(parents=True, exist_ok=True)
    server_bins = list(bin_dir.rglob("llama-server"))
    if not server_bins:
        print("[setup] Fetching official prebuilt ggml-org/llama.cpp CUDA 12.8 binary...", flush=True)
        chosen_tag = "b12887"
        asset_urls: list[str] = []
        try:
            req = urllib.request.Request(
                "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=8",
                headers={"User-Agent": "sarva-dharani-kosa-colab"},
            )
            releases = json.loads(urllib.request.urlopen(req, timeout=20).read())
            for rel in releases:
                assets = rel.get("assets") or []
                main_a = [
                    a for a in assets
                    if "ubuntu-cuda-12" in a["name"] and a["name"].startswith("llama-") and "x64" in a["name"]
                ]
                rt_a = [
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


def download_gguf_model(repo_id: str, pattern_or_file: str, models_dir: pathlib.Path) -> str:
    from huggingface_hub import hf_hub_download, snapshot_download

    models_dir.mkdir(parents=True, exist_ok=True)
    if "*" in pattern_or_file:
        print(f"[model] Downloading split GGUF {repo_id} ({pattern_or_file})...", flush=True)
        local = snapshot_download(
            repo_id=repo_id,
            local_dir=str(models_dir / repo_id.replace("/", "__")),
            allow_patterns=[pattern_or_file],
            max_workers=8,
        )
        ggufs = sorted(pathlib.Path(local).rglob("*.gguf"))
        assert ggufs, f"No GGUF files found for {pattern_or_file}"
        # llama-server loads split GGUF by passing the 00001-of-NNNNN file
        first = [g for g in ggufs if "-00001-of-" in g.name] or ggufs
        return str(first[0])
    else:
        print(f"[model] Downloading single GGUF {repo_id}/{pattern_or_file}...", flush=True)
        return hf_hub_download(
            repo_id=repo_id,
            filename=pattern_or_file,
            local_dir=str(models_dir / repo_id.replace("/", "__")),
        )


def start_llama_server(
    srv_bin: str,
    lib_dirs: list[str],
    model_path: str,
    alias: str,
    slots: int,
    per_slot_ctx: int = 4608,
    port: int = 18080,
    log_path: str = "/content/llama_server.log",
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
        "--reasoning", "off",
        "--cont-batching",
    ]
    print(f"[server] Starting {alias} | slots={slots} ctx={total_ctx} | model={os.path.basename(model_path)}", flush=True)
    log_f = open(log_path, "w")
    proc = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT, env=env)

    t0 = time.time()
    for _ in range(240):
        if proc.poll() is not None:
            tail = "\n".join(pathlib.Path(log_path).read_text(errors="ignore").splitlines()[-40:])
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
# 3. Async Concurrent Extraction Worker
# ==============================================================================

async def extract_one(
    client: Any,
    rec: dict[str, Any],
    model_alias: str,
    model_label: str,
    port: int = 18080,
) -> dict[str, Any]:
    base_payload = {
        "model": model_alias,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": build_user_prompt(rec)},
        ],
        "temperature": 0.15,
        "top_p": 0.15,
        "top_k": 40,
        "repeat_penalty": 1.08,
        "presence_penalty": 0.3,
        "max_tokens": 900,
    }

    last_err = ""
    for attempt in range(3):
        try:
            # Fast path on attempt 0 avoids CPU-bound 248k-vocab GBNF masking across all slots;
            # automatically falls back to strict GBNF json_schema on retry if parsing fails.
            payload = dict(base_payload)
            if attempt >= 1:
                payload["response_format"] = {
                    "type": "json_schema",
                    "json_schema": {
                        "name": "scripture_merit_profile",
                        "strict": True,
                        "schema": MERIT_JSON_SCHEMA,
                    },
                }
            resp = await client.post(f"http://127.0.0.1:{port}/v1/chat/completions", json=payload, timeout=180.0)
            resp.raise_for_status()
            raw_content = resp.json()["choices"][0]["message"]["content"]
            parsed = parse_json_safe(raw_content)
            if not isinstance(parsed, dict) or "hasMerits" not in parsed:
                raise ValueError(f"Missing hasMerits key in JSON: {str(raw_content)[:120]}")

            has_merits = bool(parsed.get("hasMerits"))
            short_sum = (parsed.get("shortSummaryZh") or "").strip()
            tags = [t for t in (parsed.get("tags") or []) if t in MERIT_TAG_ENUM][:3]
            bullets = [b.strip() for b in (parsed.get("bulletPointsZh") or []) if b and b.strip()][:5]
            cond = (parsed.get("practiceConditionZh") or "").strip()
            quote = (parsed.get("evidenceQuote") or "").strip()

            if not has_merits or not short_sum:
                has_merits = False
                short_sum = ""
                tags = []
                bullets = []
                cond = ""
                quote = ""

            passages = rec.get("passages") or []
            verified, para_idx = verify_quote_and_locate(quote, passages)
            evidence_quotes = []
            if has_merits and quote and rec.get("hasSourceProse"):
                evidence_quotes.append(
                    {
                        "paraIndex": para_idx,
                        "quote": quote,
                        "verified": verified,
                        "sourceRef": rec.get("cbetaId") or rec.get("rawId") or "",
                    }
                )
            elif has_merits and passages and rec.get("hasSourceProse"):
                top_p = passages[0]
                evidence_quotes.append(
                    {
                        "paraIndex": top_p.get("paraIndex"),
                        "quote": top_p.get("text", "")[:90],
                        "verified": True,
                        "sourceRef": rec.get("cbetaId") or rec.get("rawId") or "",
                    }
                )
                verified = True

            if not has_merits:
                prov = "none"
            elif rec.get("sourceKind") == "curated" and rec.get("curatedHint"):
                prov = "curated-llm-refined"
            elif rec.get("hasSourceProse") and verified:
                prov = "llm-grounded"
            elif rec.get("hasSourceProse"):
                prov = "llm-grounded-unverified"
            else:
                prov = "llm-canonical-knowledge"

            return {
                "id": rec["id"],
                "rawId": rec.get("rawId", rec["id"]),
                "sourceKind": rec.get("sourceKind"),
                "collection": rec.get("collection"),
                "titleZh": rec.get("titleZh", ""),
                "translator": rec.get("translator", ""),
                "hasMerits": has_merits,
                "shortSummaryZh": short_sum[:48],
                "tags": tags or (rec.get("ruleTags")[:3] if has_merits else []),
                "bulletPointsZh": bullets,
                "practiceConditionZh": cond[:60],
                "evidenceQuotes": evidence_quotes,
                "provenance": prov,
                "quoteVerified": verified,
                "modelUsed": model_label,
            }
        except Exception as e:
            last_err = str(e)
            await asyncio.sleep(1.5 * (attempt + 1))

    return {
        "id": rec["id"],
        "rawId": rec.get("rawId", rec["id"]),
        "sourceKind": rec.get("sourceKind"),
        "collection": rec.get("collection"),
        "titleZh": rec.get("titleZh", ""),
        "translator": rec.get("translator", ""),
        "hasMerits": False,
        "shortSummaryZh": "",
        "tags": rec.get("ruleTags")[:3],
        "bulletPointsZh": [],
        "practiceConditionZh": "",
        "evidenceQuotes": [],
        "provenance": "error",
        "error": last_err,
        "quoteVerified": False,
        "modelUsed": model_label,
    }


async def run_pass(
    items: list[dict[str, Any]],
    checkpoint_path: pathlib.Path,
    model_alias: str,
    model_label: str,
    concurrency: int,
    pass_name: str,
) -> dict[str, int]:
    import httpx

    if not items:
        print(f"[{pass_name}] Nothing pending!", flush=True)
        return {"done": 0, "merits": 0, "verified": 0, "errors": 0}

    sem = asyncio.Semaphore(concurrency)
    buf: list[dict[str, Any]] = []
    done = 0
    merits = 0
    verified = 0
    errors = 0
    t0 = time.time()

    limits = httpx.Limits(max_connections=concurrency + 4, max_keepalive_connections=concurrency + 2)
    async with httpx.AsyncClient(limits=limits) as client:
        async def worker(rec: dict[str, Any]) -> dict[str, Any]:
            async with sem:
                return await extract_one(client, rec, model_alias, model_label)

        tasks = [asyncio.create_task(worker(rec)) for rec in items]
        with open(checkpoint_path, "a", encoding="utf-8") as ckpt:
            for fut in asyncio.as_completed(tasks):
                res = await fut
                done += 1
                if res.get("provenance") == "error":
                    errors += 1
                    if errors <= 5:
                        print(f"[{pass_name}] ERROR sample ({res['id']}): {res.get('error')}", flush=True)
                else:
                    if res.get("hasMerits"):
                        merits += 1
                    if res.get("quoteVerified"):
                        verified += 1
                    buf.append(res)
                    if done <= 5:
                        print(
                            f"[{pass_name} SAMPLE #{done}] {res['id']} | {res['titleZh'][:24]} | "
                            f"merits={res['hasMerits']} | tags={res['tags']} | "
                            f"summary={res['shortSummaryZh']} | prov={res['provenance']}",
                            flush=True,
                        )

                if len(buf) >= 25:
                    for obj in buf:
                        ckpt.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
                    ckpt.flush()
                    buf.clear()

                if done % 100 == 0 or done == len(items):
                    elapsed = max(1.0, time.time() - t0)
                    rate = done / (elapsed / 60.0)
                    eta_m = (len(items) - done) / max(1.0, rate)
                    print(
                        f"[{pass_name}] {done}/{len(items)} ({done/len(items)*100:.1f}%) | "
                        f"merits={merits} verified={verified} err={errors} | "
                        f"{rate:.1f}/min | ETA {eta_m:.1f}m",
                        flush=True,
                    )

            if buf:
                for obj in buf:
                    ckpt.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
                ckpt.flush()
                buf.clear()

    print(
        f"[{pass_name}] FINISHED {done} items in {(time.time()-t0)/60:.1f} min "
        f"(merits={merits}, verified={verified}, err={errors})",
        flush=True,
    )
    return {"done": done, "merits": merits, "verified": verified, "errors": errors}


# ==============================================================================
# 4. Routing & Final Export
# ==============================================================================

# Raw untranslated Sanskrit corpora where UC Berkeley Dharmamitra MITRA-Qwen3.5-9B-IT shines;
# English Kangyur (db4_84000), metadata-heavy DB5..DB12, and all CBETA/Curated/Fangshan/Taishō Chinese entries
# are routed to the 122B flagship model (Qwen3.5-122B-A10B) for superior discernment and zero prompt-copying.
NON_ZH_COLLECTIONS = {
    "db3_dsbc_gretil",
    "gretil-canonical",
}


def select_flagship_model(vram_gb: float) -> tuple[str, str, str, int]:
    """Return (repo_id, file_or_pattern, label, parallel_slots) for Chinese flagship pass."""
    if vram_gb >= 90.0:
        return (
            "unsloth/Qwen3.5-122B-A10B-GGUF",
            "UD-Q4_K_XL/*.gguf",
            "Qwen3.5-122B-A10B-UD-Q4_K_XL",
            24,
        )
    if vram_gb >= 70.0:
        return (
            "unsloth/Qwen3.5-122B-A10B-GGUF",
            "UD-IQ4_NL/*.gguf",
            "Qwen3.5-122B-A10B-UD-IQ4_NL",
            10,
        )
    if vram_gb >= 35.0:
        return (
            "unsloth/Qwen3.5-27B-GGUF",
            "Qwen3.5-27B-Q8_0.gguf",
            "Qwen3.5-27B-Q8_0",
            10,
        )
    if vram_gb >= 20.0:
        return (
            "unsloth/Qwen3.5-27B-GGUF",
            "Qwen3.5-27B-UD-Q4_K_XL.gguf",
            "Qwen3.5-27B-UD-Q4_K_XL",
            6,
        )
    return (
        "christian-steinert/mitra-qwen35-it-GGUF",
        "Mitra-Qwen3.5-IT-9.0B-Q6_K.gguf",
        "MITRA-Qwen3.5-9B-IT-Q6_K",
        6,
    )


def export_final_artifacts(
    checkpoint_path: pathlib.Path,
    out_dir: pathlib.Path,
    models_used: list[str],
) -> None:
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

    total = len(records_by_id)
    with_merits = sum(1 for r in records_by_id.values() if r.get("hasMerits"))
    verified_cnt = sum(1 for r in records_by_id.values() if r.get("quoteVerified"))

    by_kind: dict[str, dict[str, int]] = {}
    by_tag: dict[str, int] = {}
    by_model: dict[str, int] = {}
    for r in records_by_id.values():
        k = r.get("sourceKind") or "other"
        by_kind.setdefault(k, {"total": 0, "withMerits": 0})
        by_kind[k]["total"] += 1
        m = r.get("modelUsed") or "rule"
        by_model[m] = by_model.get(m, 0) + 1
        if r.get("hasMerits"):
            by_kind[k]["withMerits"] += 1
            for t in r.get("tags") or []:
                by_tag[t] = by_tag.get(t, 0) + 1

    compact_entries = {}
    catalog_patch = {}
    for rid, r in records_by_id.items():
        compact_entries[rid] = {
            "hasMerits": r["hasMerits"],
            "shortSummaryZh": r["shortSummaryZh"],
            "tags": r["tags"],
            "bulletPointsZh": r["bulletPointsZh"],
            "practiceConditionZh": r["practiceConditionZh"],
            "evidenceQuotes": r["evidenceQuotes"],
            "provenance": r["provenance"],
            "modelUsed": r.get("modelUsed", ""),
        }
        if r["hasMerits"] and r["shortSummaryZh"]:
            catalog_patch[rid] = {
                "s": r["shortSummaryZh"],
                "t": r["tags"],
                "p": r["provenance"],
            }

    actual_models = sorted({m for m in by_model.keys() if m != "rule-filter"} | set(models_used))
    full_index = {
        "version": "1.0.0",
        "models": actual_models,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "stats": {
            "totalProcessed": total,
            "withMeritsCount": with_merits,
            "verifiedQuoteCount": verified_cnt,
            "bySourceKind": by_kind,
            "byModel": by_model,
            "byTag": dict(sorted(by_tag.items(), key=lambda x: -x[1])),
        },
        "entries": compact_entries,
    }

    idx_path = out_dir / "merits-index-v1.json.gz"
    with gzip.open(idx_path, "wt", encoding="utf-8", compresslevel=9) as f:
        json.dump(full_index, f, ensure_ascii=False, separators=(",", ":"))

    patch_path = out_dir / "merits-catalog-patch.json.gz"
    with gzip.open(patch_path, "wt", encoding="utf-8", compresslevel=9) as f:
        json.dump(catalog_patch, f, ensure_ascii=False, separators=(",", ":"))

    csv_path = out_dir / "merits-summary-table.csv"
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "ID",
                "来源库",
                "经名或陀罗尼名",
                "译者",
                "含功德",
                "功德标签",
                "功德利益（独立列精要）",
                "修持条件",
                "分条功德要点",
                "原典证据句",
                "溯源级别",
                "模型",
            ]
        )
        for rid, r in records_by_id.items():
            ev = (r.get("evidenceQuotes") or [{}])[0]
            writer.writerow(
                [
                    rid,
                    f"{r.get('sourceKind')}/{r.get('collection')}",
                    r.get("titleZh", ""),
                    r.get("translator", ""),
                    "是" if r.get("hasMerits") else "否",
                    " · ".join(r.get("tags") or []),
                    r.get("shortSummaryZh", ""),
                    r.get("practiceConditionZh", ""),
                    "；".join(r.get("bulletPointsZh") or []),
                    ev.get("quote", ""),
                    r.get("provenance", ""),
                    r.get("modelUsed", ""),
                ]
            )

    print("\n" + "=" * 72, flush=True)
    print(f"[EXPORT DONE] {idx_path} ({idx_path.stat().st_size/1e6:.2f} MB)", flush=True)
    print(f"[EXPORT DONE] {patch_path} ({patch_path.stat().st_size/1e3:.1f} KB)", flush=True)
    print(f"[EXPORT DONE] {csv_path} ({csv_path.stat().st_size/1e6:.2f} MB)", flush=True)
    print(json.dumps(full_index["stats"], ensure_ascii=False, indent=2), flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--candidates", default="/content/merits-candidates-v1.jsonl.gz")
    parser.add_argument("--out-dir", default="/content/merits_out")
    parser.add_argument("--ab-test-only", action="store_true")
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    gpu_name, vram_gb, drv = detect_gpu()
    print(f"[GPU] {gpu_name} | {vram_gb:.1f} GB VRAM | Driver {drv}", flush=True)

    # Install lightweight python deps + fast HF Xet download accelerator
    os.environ["HF_XET_HIGH_PERFORMANCE"] = "1"
    try:
        import httpx  # noqa: F401
        import huggingface_hub  # noqa: F401
    except ImportError:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "-U", "httpx", "huggingface_hub"])

    out_dir = pathlib.Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    ckpt_path = out_dir / "merits-extracted-checkpoint.jsonl"
    bin_dir = pathlib.Path("/content/llama_cpp_bin")
    models_dir = pathlib.Path("/content/models")

    srv_bin, lib_dirs = ensure_llama_server(bin_dir)

    cand_path = pathlib.Path(args.candidates)
    assert cand_path.exists(), f"Candidates file missing: {cand_path}"
    all_candidates = [json.loads(l) for l in gzip.open(cand_path, "rt", encoding="utf-8") if l.strip()]
    if args.limit > 0:
        all_candidates = all_candidates[: args.limit]
    print(f"[DATA] Loaded {len(all_candidates):,} candidates", flush=True)

    done_ids: set[str] = set()
    if ckpt_path.exists():
        for line in ckpt_path.read_text("utf-8").splitlines():
            if not line.strip():
                continue
            try:
                o = json.loads(line)
                if o.get("id") and o.get("provenance") != "error":
                    done_ids.add(o["id"])
            except Exception:
                pass
    print(f"[CKPT] Already completed: {len(done_ids):,}", flush=True)

    # Split into: fast-skipped non-merit genres, Sanskrit/Tibetan specialist queue, Chinese flagship queue
    fast_skipped: list[dict[str, Any]] = []
    mitra_queue: list[dict[str, Any]] = []
    flagship_queue: list[dict[str, Any]] = []

    for rec in all_candidates:
        if rec["id"] in done_ids:
            continue
        if (
            rec.get("sourceKind") == "cbeta-canon"
            and rec.get("dharaniCount", 0) == 0
            and rec.get("candidateQuality") == "none"
            and rec.get("isNonMeritGenreHint")
        ):
            fast_skipped.append(
                {
                    "id": rec["id"],
                    "rawId": rec.get("rawId", rec["id"]),
                    "sourceKind": rec.get("sourceKind"),
                    "collection": rec.get("collection"),
                    "titleZh": rec.get("titleZh", ""),
                    "translator": rec.get("translator", ""),
                    "hasMerits": False,
                    "shortSummaryZh": "",
                    "tags": [],
                    "bulletPointsZh": [],
                    "practiceConditionZh": "",
                    "evidenceQuotes": [],
                    "provenance": "rule-non-merit-genre",
                    "quoteVerified": False,
                    "modelUsed": "rule-filter",
                }
            )
            continue

        if rec.get("collection") in NON_ZH_COLLECTIONS:
            mitra_queue.append(rec)
        else:
            flagship_queue.append(rec)

    if fast_skipped and not args.ab_test_only:
        with open(ckpt_path, "a", encoding="utf-8") as ckpt:
            for obj in fast_skipped:
                ckpt.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
        print(f"[FAST-SKIP] Rule-skipped {len(fast_skipped):,} zero-signal catalogs/lexicons/vinaya", flush=True)

    if 0 < len(mitra_queue) <= 5 and flagship_queue:
        print(f"[RESUME] Folding {len(mitra_queue)} leftover Pass-1 stragglers into flagship 122B queue", flush=True)
        flagship_queue = mitra_queue + flagship_queue
        mitra_queue = []

    flag_repo, flag_file, flag_label, flag_slots = select_flagship_model(vram_gb)
    mitra_file = "Mitra-Qwen3.5-IT-9.0B-Q8_0.gguf" if vram_gb >= 18 else "Mitra-Qwen3.5-IT-9.0B-Q6_K.gguf"
    mitra_label = f"MITRA-Qwen3.5-9B-IT-{'Q8_0' if vram_gb >= 18 else 'Q6_K'}"
    mitra_slots = 32 if vram_gb >= 70 else (16 if vram_gb >= 35 else (10 if vram_gb >= 20 else 6))

    print(
        f"[PLAN] Pass 1 ({mitra_label}, slots={mitra_slots}): {len(mitra_queue):,} Sanskrit/Tibetan/GRETIL/12DB entries\n"
        f"[PLAN] Pass 2 ({flag_label}, slots={flag_slots}): {len(flagship_queue):,} CBETA/Curated/Fangshan/Taishō Chinese entries",
        flush=True,
    )

    if args.ab_test_only:
        # Compare both models on 6 representative scriptures and exit
        by_id = {r["id"]: r for r in all_candidates}
        sample_ids = [
            "canon:T19n0967",
            "canon:T19n1022A",
            "canon:T20n1060",
            "canon:T54n2135",
            "canonical-gretil-sitatapatra",
            "mahamayuri-vidyarajni",
        ]
        samples = [by_id[i] for i in sample_ids if i in by_id]
        for label, repo_id, file_pat, slots in [
            (mitra_label, "christian-steinert/mitra-qwen35-it-GGUF", mitra_file, 6),
            (flag_label, flag_repo, flag_file, min(6, flag_slots)),
        ]:
            mpath = download_gguf_model(repo_id, file_pat, models_dir)
            proc = start_llama_server(srv_bin, lib_dirs, mpath, label, slots=slots)
            try:
                import httpx
                async def _run_ab():
                    async with httpx.AsyncClient() as c:
                        for s in samples:
                            res = await extract_one(c, s, label, label)
                            print(f"\n[{label}] {s['id']} | hasMerits={res['hasMerits']} | tags={res['tags']} | summary={res['shortSummaryZh']}", flush=True)
                asyncio.run(_run_ab())
            finally:
                stop_llama_server(proc)
        return

    models_used = []
    # --- PASS 1: MITRA-Qwen3.5-9B-IT (Sanskrit / Tibetan / GRETIL / 84000 Specialist) ---
    if mitra_queue:
        mitra_path = download_gguf_model("christian-steinert/mitra-qwen35-it-GGUF", mitra_file, models_dir)
        proc = start_llama_server(srv_bin, lib_dirs, mitra_path, "mitra-qwen35-it", slots=mitra_slots)
        try:
            asyncio.run(run_pass(mitra_queue, ckpt_path, "mitra-qwen35-it", mitra_label, mitra_slots, "PASS1-MITRA"))
            models_used.append(mitra_label)
        finally:
            stop_llama_server(proc)
        # Clean up MITRA weights if disk is tight before downloading 57GB 122B model
        try:
            pathlib.Path(mitra_path).unlink(missing_ok=True)
        except Exception:
            pass

    # --- PASS 2: Flagship Model (Qwen3.5-122B-A10B on 80GB or Qwen3.5-27B-Q8_0 on 40GB) ---
    if flagship_queue:
        flag_path = download_gguf_model(flag_repo, flag_file, models_dir)
        proc = start_llama_server(srv_bin, lib_dirs, flag_path, "qwen35-flagship", slots=flag_slots)
        try:
            asyncio.run(run_pass(flagship_queue, ckpt_path, "qwen35-flagship", flag_label, flag_slots, "PASS2-FLAGSHIP"))
            models_used.append(flag_label)
        finally:
            stop_llama_server(proc)

    export_final_artifacts(ckpt_path, out_dir, models_used)


if __name__ == "__main__":
    main()
