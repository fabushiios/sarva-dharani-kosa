#!/usr/bin/env python3
"""
colab/run_merits_v3.py

MERIT-SPEC v3.0 — 3-Stage Exhaustive, Object-Distinguished Buddhist Merit & Praise
Extraction Pipeline on Colab GPU (`llama.cpp` server, ZERO GPU bake-offs).

Architecture:
  - Auto-routes to the strongest open-source model fitting 100% in GPU VRAM:
      * >= 72 GiB (H100 / A100-80GB): `unsloth/Qwen3.5-122B-A10B-GGUF` (`UD-IQ4_XS`, 60.2 GB, 16 slots)
      * >= 36 GiB (A100-40GB)       : `unsloth/Qwen3.5-35B-A3B-GGUF`  (`UD-Q4_K_XL`, 20.6 GB, 24 slots)
      *  < 36 GiB (L4 / G4 24GB)    : `unsloth/Qwen3.5-35B-A3B-GGUF`  (`UD-Q4_K_XL`, 20.6 GB,  8 slots)
    Includes fail-closed GPU VRAM check (`nvidia-smi`) so silent CPU fallback is impossible.
  - Stage 1 (Exhaustive Sentence-Indexed Extraction — ZERO per-window quote cap):
      Reads 100% of body chunks with preceding read-only context (`contextBefore`),
      extracting EVERY genuine merit, benefit, comparative virtue, protection vow,
      praise of scripture/dhāraṇī/Buddha-name (`PRAISE_EXCELLENCE`), rarity exhortation
      (`RARITY_EXHORTATION`), and spiritual transformation (`TRANSFORMATION_SPIRITUAL`)
      that inspires faith and practice ("以欲勾之，渐入佛道").
      Outputs compact sentence-index ranges `[s_start, s_end]` -> 100% exact byte-for-byte
      verbatim substring recovery directly from CBETA `rawText` (zero Ext-B typos, zero truncation!).
      Strictly classifies every quote's `targetObject` (`SUTRA | DHARANI | BUDDHA_NAME |
      PRACTICE_OFFERING | RELIC_IMAGE | GENERAL_DHARMA`) + `targetNameZh`.
  - Stage 2 (Dedicated Precision & Object Consistency Auditor):
      Reviews every extracted quote per sutra to eliminate any `EXC-01..09` false positive
      and verify/correct `targetObject` disambiguation across the whole sutra.
  - Stage 3 (Object-Grouped Whole-Scripture Synthesis):
      Synthesizes concise `summaryZh`, `bulletPointsZh`, `tags`, `practiceConditionZh`,
      and `meritsByObject` breakdown per distinct object (`经典 / 陀罗尼 / 名号 / 修法 / 圣像`).
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime
import gzip
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from typing import Any

# ==============================================================================
# 1. MERIT-SPEC v3.0 Canonical Taxonomies
# ==============================================================================

MERIT_ARCHETYPES_V3: tuple[str, ...] = (
    "DIRECT_ANUSAMSA",
    "ENUMERATED_LIST",
    "COMPARATIVE_MERIT",
    "PROTECTION_VOW",
    "CONTACT_EFFICACY",
    "BODHISATTVA_VOW_BENEFIT",
    "PRAISE_EXCELLENCE",
    "RARITY_EXHORTATION",
    "TRANSFORMATION_SPIRITUAL",
)
MERIT_ARCHETYPE_SET_V3: frozenset[str] = frozenset(MERIT_ARCHETYPES_V3)

MERIT_TARGET_OBJECTS: tuple[str, ...] = (
    "SUTRA",
    "DHARANI",
    "BUDDHA_NAME",
    "PRACTICE_OFFERING",
    "RELIC_IMAGE",
    "GENERAL_DHARMA",
)
MERIT_TARGET_OBJECT_SET: frozenset[str] = frozenset(MERIT_TARGET_OBJECTS)

MERIT_TARGET_OBJECT_LABELS: dict[str, str] = {
    "SUTRA": "赞叹经典",
    "DHARANI": "赞叹陀罗尼",
    "BUDDHA_NAME": "称念名号",
    "PRACTICE_OFFERING": "修法供养",
    "RELIC_IMAGE": "舍利圣像",
    "GENERAL_DHARMA": "综合法门",
}

MERIT_TAG_SET: frozenset[str] = frozenset({
    "消业灭罪",
    "延寿愈病",
    "息灾护身",
    "增长福慧",
    "超度往生",
    "满愿成就",
    "伏魔除障",
    "开智证悟",
})

BYLINE_GUARD_RE = re.compile(
    r"(?:奉詔譯|奉诏译|開府儀同三司|开府仪同三司|特進試鴻臚卿|三藏法師.{0,16}譯|三藏沙門.{0,16}譯|沙門.{0,16}奉詔譯)"
)
PURE_CURSE_RE = re.compile(
    r"(?:(?:誹謗|毀謗|輕毀|不信|謗此|不順我[呪咒]|惱亂說法者|犯此法師者).{0,60}(?:墮.{0,6}地獄|頭破作七分|如阿梨樹枝|當獲如是殃|獲大罪報|受無量苦)|頭破作七分.{0,20}如阿梨樹枝)"
)
POSITIVE_MERIT_RESCUE_RE = re.compile(
    r"(?:消滅|滅罪|消罪|解脫|往生|護念|守護|擁護|福德|安樂|功德|離苦|生天|除病|成佛|菩提|悉皆消|皆得消|不退轉|隨心滿願)"
)


def is_pure_curse_quote(quote: str) -> bool:
    if not PURE_CURSE_RE.search(quote):
        return False
    # Only discard when there is no substantive positive merit/benefit clause in the same quote
    return not bool(POSITIVE_MERIT_RESCUE_RE.search(quote))


# ==============================================================================
# 2. GPU Detection & Auto-Best Frontier Model Selection (Zero Bake-offs)
# ==============================================================================

MODEL_SPECS: dict[str, dict[str, Any]] = {
    "qwen3.5-122b": {
        "name": "Qwen3.5-122B-A10B-UD-IQ4_XS",
        "repo": "unsloth/Qwen3.5-122B-A10B-GGUF",
        "pattern": "UD-IQ4_XS/*00001-of-*.gguf",
        "allow_patterns": ["UD-IQ4_XS/*.gguf"],
        "min_vram_gb": 72.0,
        "min_loaded_vram_mb": 42000,
        "default_slots": 20,
        "ctx_per_slot": 7168,
        "kv_cache_type": "q8_0",
    },
    "qwen3.5-35b-q8": {
        "name": "Qwen3.5-35B-A3B-UD-Q8_K_XL",
        "repo": "unsloth/Qwen3.5-35B-A3B-GGUF",
        "pattern": "*UD-Q8_K_XL*.gguf",
        "allow_patterns": ["*UD-Q8_K_XL*.gguf"],
        "min_vram_gb": 48.0,
        "min_loaded_vram_mb": 25000,
        "default_slots": 16,
        "ctx_per_slot": 6144,
        "kv_cache_type": "q8_0",
    },
    "qwen3.5-35b-q4": {
        "name": "Qwen3.5-35B-A3B-UD-Q4_K_XL",
        "repo": "unsloth/Qwen3.5-35B-A3B-GGUF",
        "pattern": "*UD-Q4_K_XL*.gguf",
        "allow_patterns": ["*UD-Q4_K_XL*.gguf"],
        "min_vram_gb": 22.0,
        "min_loaded_vram_mb": 14000,
        "default_slots": 12,
        "ctx_per_slot": 6144,
        "kv_cache_type": "q8_0",
    },
}


def detect_gpu_vram_gb() -> tuple[str, float]:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
            text=True,
            timeout=10,
        ).strip()
        if out:
            first = out.splitlines()[0]
            name, mb_str = [p.strip() for p in first.split(",", 1)]
            return name, round(float(mb_str) / 1024.0, 1)
    except Exception:
        pass
    return "UNKNOWN", 0.0


def query_gpu_vram_used_mb() -> int:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            text=True,
            timeout=10,
        ).strip()
        if out:
            return int(float(out.splitlines()[0].strip()))
    except Exception:
        pass
    return 0


def select_best_model_key(vram_gb: float, override: str = "auto") -> str:
    if override and override != "auto":
        if override not in MODEL_SPECS:
            raise ValueError(f"Unknown --model {override!r}; expected auto or {list(MODEL_SPECS)}")
        return override
    if vram_gb >= 72.0:
        return "qwen3.5-122b"
    if vram_gb >= 48.0:
        return "qwen3.5-35b-q8"
    return "qwen3.5-35b-q4"


def ensure_llama_server_binary(bin_root: pathlib.Path) -> tuple[pathlib.Path, list[str]]:
    """Reuse or download prebuilt ggml-org/llama.cpp CUDA 12.8 binary (compatible with Colab G4/A100/H100)."""
    bin_root.mkdir(parents=True, exist_ok=True)
    for cand in sorted(bin_root.rglob("llama-server")):
        if cand.is_file() and os.access(cand, os.X_OK):
            lib_dirs = sorted({str(p.parent) for p in bin_root.rglob("*.so*")})
            if str(cand.parent) not in lib_dirs:
                lib_dirs.insert(0, str(cand.parent))
            print(f"[llama.cpp] Reusing binary {cand} (lib_dirs={lib_dirs})", flush=True)
            return cand, lib_dirs

    chosen_tag = "b12894"
    asset_urls: list[str] = []
    try:
        req = urllib.request.Request(
            "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10",
            headers={"User-Agent": "sarva-merits-v3/1.0"},
        )
        releases = json.loads(urllib.request.urlopen(req, timeout=25).read())
        for rel in releases:
            assets = rel.get("assets") or []
            # Prefer CUDA 12.8 explicitly (compatible with Colab G4 driver CUDA 13.0, unlike CUDA 13.5!)
            main_a = [
                a for a in assets
                if "ubuntu-cuda-12.8" in a["name"] and a["name"].startswith("llama-") and "x64" in a["name"]
            ] or [
                a for a in assets
                if "ubuntu-cuda-12" in a["name"] and a["name"].startswith("llama-") and "x64" in a["name"]
            ]
            rt_a = [
                a for a in assets
                if "ubuntu-cuda-12.8" in a["name"] and a["name"].startswith("cudart-") and "x64" in a["name"]
            ] or [
                a for a in assets
                if "ubuntu-cuda-12" in a["name"] and a["name"].startswith("cudart-") and "x64" in a["name"]
            ]
            if main_a:
                chosen_tag = rel.get("tag_name", chosen_tag)
                asset_urls = [main_a[0]["browser_download_url"]] + (
                    [rt_a[0]["browser_download_url"]] if rt_a else []
                )
                break
    except Exception as exc:
        print(f"[llama.cpp] GitHub release query fallback ({exc}), using {chosen_tag}", flush=True)

    if not asset_urls:
        asset_urls = [
            f"https://github.com/ggml-org/llama.cpp/releases/download/{chosen_tag}/llama-{chosen_tag}-bin-ubuntu-cuda-12.8-x64.tar.gz",
            f"https://github.com/ggml-org/llama.cpp/releases/download/{chosen_tag}/cudart-llama-{chosen_tag}-bin-ubuntu-cuda-12.8-x64.tar.gz",
        ]

    for url in asset_urls:
        fname = url.split("/")[-1]
        dst = bin_root / fname
        print(f"[llama.cpp] Downloading {fname} ({chosen_tag})...", flush=True)
        subprocess.run(["curl", "-fsSL", "-o", str(dst), url], check=True)
        if dst.name.endswith(".tar.gz"):
            subprocess.run(["tar", "-xzf", str(dst), "-C", str(bin_root)], check=True)
        elif dst.name.endswith(".zip"):
            subprocess.run(["unzip", "-q", "-o", str(dst), "-d", str(bin_root)], check=True)
        dst.unlink(missing_ok=True)

    for cand in sorted(bin_root.rglob("llama-server")):
        if cand.is_file():
            os.chmod(cand, 0o755)
            lib_dirs = sorted({str(p.parent) for p in bin_root.rglob("*.so*")})
            if str(cand.parent) not in lib_dirs:
                lib_dirs.insert(0, str(cand.parent))
            print(f"[llama.cpp] Installed {cand} (lib_dirs={lib_dirs})", flush=True)
            return cand, lib_dirs
    raise RuntimeError("llama-server binary not found after extraction")


def ensure_gguf_model(spec: dict[str, Any], models_dir: pathlib.Path) -> pathlib.Path:
    """Download (with HF Xet high-perf cache) or reuse single/sharded GGUF model."""
    os.environ["HF_XET_HIGH_PERFORMANCE"] = "1"
    from huggingface_hub import snapshot_download

    target_dir = models_dir / spec["name"]
    target_dir.mkdir(parents=True, exist_ok=True)

    existing = sorted(target_dir.rglob("*.gguf"))
    if existing:
        first_shard = next((p for p in existing if "-00001-of-" in p.name), existing[0])
        print(f"[model] Reusing cached GGUF: {first_shard} ({len(existing)} file(s))", flush=True)
        return first_shard

    print(f"[model] Downloading {spec['repo']} ({spec['allow_patterns']}) -> {target_dir}...", flush=True)
    snapshot_download(
        repo_id=spec["repo"],
        allow_patterns=spec["allow_patterns"],
        local_dir=str(target_dir),
    )
    downloaded = sorted(target_dir.rglob("*.gguf"))
    if not downloaded:
        raise RuntimeError(f"No GGUF files found after downloading {spec['repo']} {spec['allow_patterns']}")
    first_shard = next((p for p in downloaded if "-00001-of-" in p.name), downloaded[0])
    print(f"[model] Ready: {first_shard} ({len(downloaded)} file(s))", flush=True)
    return first_shard


class LlamaServerManager:
    def __init__(
        self,
        server_bin: pathlib.Path,
        lib_dirs: list[str],
        model_path: pathlib.Path,
        spec: dict[str, Any],
        port: int = 18090,
        slots: int | None = None,
    ) -> None:
        self.server_bin = server_bin
        self.lib_dirs = lib_dirs
        self.model_path = model_path
        self.spec = spec
        self.port = port
        self.slots = slots or int(spec["default_slots"])
        self.proc: subprocess.Popen[Any] | None = None
        self.log_file: Any = None
        self.base_url = f"http://127.0.0.1:{port}"

    def start(self, log_path: pathlib.Path) -> None:
        total_ctx = self.slots * int(self.spec["ctx_per_slot"])
        env = os.environ.copy()
        ld_parts = list(self.lib_dirs) + [
            "/usr/local/cuda/lib64",
            "/usr/lib/x86_64-linux-gnu",
            "/usr/lib",
        ]
        if env.get("LD_LIBRARY_PATH"):
            ld_parts.append(env["LD_LIBRARY_PATH"])
        env["LD_LIBRARY_PATH"] = ":".join(dict.fromkeys(ld_parts))

        help_txt = ""
        try:
            help_res = subprocess.run(
                [str(self.server_bin), "--help"],
                capture_output=True,
                text=True,
                env=env,
                timeout=15,
            )
            help_txt = (help_res.stdout or "") + "\n" + (help_res.stderr or "")
        except Exception:
            pass

        cmd = [
            str(self.server_bin),
            "-m", str(self.model_path),
            "--host", "127.0.0.1",
            "--port", str(self.port),
            "-ngl", "999",
            "-np", str(self.slots),
            "-c", str(total_ctx),
            "-b", "2048",
            "-ub", "512",
            "--cache-type-k", str(self.spec.get("kv_cache_type", "q8_0")),
            "--cache-type-v", str(self.spec.get("kv_cache_type", "q8_0")),
        ]
        if "--flash-attn" in help_txt:
            cmd.extend(["--flash-attn", "on"])
        elif "-fa" in help_txt:
            cmd.append("-fa")
        if "--reasoning-budget" in help_txt:
            cmd.extend(["--reasoning-budget", "0"])
        if "--no-webui" in help_txt:
            cmd.append("--no-webui")
        log_path.parent.mkdir(parents=True, exist_ok=True)
        self.log_file = open(log_path, "w", encoding="utf-8")
        print(
            f"[llama-server] Launching {self.spec['name']} (slots={self.slots}, total_ctx={total_ctx}, port={self.port})...",
            flush=True,
        )
        t0 = time.time()
        self.proc = subprocess.Popen(cmd, stdout=self.log_file, stderr=subprocess.STDOUT, env=env)

        deadline = time.time() + 300.0
        while time.time() < deadline:
            if self.proc.poll() is not None:
                self.log_file.flush()
                tail = log_path.read_text(encoding="utf-8", errors="ignore")[-2000:]
                raise RuntimeError(f"llama-server exited early (rc={self.proc.returncode}):\n{tail}")
            try:
                with urllib.request.urlopen(f"{self.base_url}/health", timeout=3) as resp:
                    if resp.status == 200:
                        data = json.loads(resp.read().decode("utf-8", errors="ignore") or "{}")
                        if data.get("status") == "ok":
                            vram_used = query_gpu_vram_used_mb()
                            min_mb = int(self.spec.get("min_loaded_vram_mb", 1000))
                            if vram_used < min_mb:
                                self.stop()
                                raise RuntimeError(
                                    f"FAIL-CLOSED GPU CHECK: llama-server reported VRAM={vram_used} MiB "
                                    f"< required {min_mb} MiB (refusing silent CPU fallback!)"
                                )
                            print(
                                f"[llama-server] {self.spec['name']} READY on GPU in {time.time()-t0:.1f}s "
                                f"| VRAM used={vram_used:,} MiB",
                                flush=True,
                            )
                            return
            except Exception:
                pass
            time.sleep(1.5)
        self.stop()
        raise TimeoutError("llama-server failed to become ready within 300s")

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        if self.log_file is not None:
            try:
                self.log_file.close()
            except Exception:
                pass
            self.log_file = None


def call_llm_json(
    base_url: str,
    system_prompt: str,
    user_prompt: str,
    *,
    max_tokens: int = 1600,
    temperature: float = 0.05,
    timeout_sec: float = 360.0,
    request_sem: threading.Semaphore | None = None,
) -> dict[str, Any]:
    payload = {
        "model": "local",
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": temperature,
        "top_p": 0.9,
        "max_tokens": max_tokens,
        "chat_template_kwargs": {"enable_thinking": False},
    }
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        f"{base_url}/v1/chat/completions",
        data=body,
        headers={"Content-Type": "application/json"},
    )
    for attempt in range(3):
        try:
            if request_sem is not None:
                with request_sem:
                    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                        res = json.loads(resp.read().decode("utf-8"))
            else:
                with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                    res = json.loads(resp.read().decode("utf-8"))
            content = res["choices"][0]["message"]["content"]
            return parse_json_resilient(content)
        except Exception as exc:
            if attempt == 2:
                raise RuntimeError(f"LLM request failed after 3 attempts: {exc}") from exc
            time.sleep(1.5 * (attempt + 1))
    return {}


def parse_json_resilient(raw: str) -> dict[str, Any]:
    s = (raw or "").strip()
    s = re.sub(r"<think>[\s\S]*?</think>", "", s, flags=re.I).strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s)
        s = re.sub(r"\s*```$", "", s)
    try:
        obj = json.loads(s)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    m = re.search(r"\{[\s\S]*\}", s)
    if m:
        try:
            obj = json.loads(m.group(0))
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    # Salvage truncated `items` array cleanly if max_tokens ever cut off mid-JSON
    if '"items"' in s:
        pos = s.find('"items"')
        arr_pos = s.find("[", pos)
        if arr_pos != -1:
            dec = json.JSONDecoder()
            idx = arr_pos + 1
            recovered: list[dict[str, Any]] = []
            while idx < len(s):
                while idx < len(s) and s[idx] in " \t\r\n,":
                    idx += 1
                if idx >= len(s) or s[idx] != "{":
                    break
                try:
                    item, end_idx = dec.raw_decode(s, idx)
                    if isinstance(item, dict):
                        recovered.append(item)
                    idx = end_idx
                except Exception:
                    break
            if recovered:
                return {"items": recovered}
    return {}


# ==============================================================================
# 3. MERIT-SPEC v3.0 Prompts (Stage 1 Extractor, Stage 2 Auditor, Stage 3 Synthesizer)
# ==============================================================================

STAGE1_EXTRACTOR_SYSTEM_PROMPT = """你是精通汉传大藏经（CBETA）与大乘佛典文献学的顶级功德利益与赞叹抽取专家（MERIT-SPEC v3.0）。
任务：逐段、全面审查给定的经文正文块（每段已按句子编号 `[段#p.句s]`），**全面无遗漏地抽取所有能令众生生起修行信心、欢喜希有之心（「以欲勾之，渐入佛道」）的功德利益与殊胜赞叹句段**，并**严格区分所赞叹/产生功德的对象**。

输出极致紧凑的单行 JSON（禁止换行缩进、禁止 Markdown 代码块、禁止多余字段）：
{"items":[{"p":53,"s":[0,9],"obj":"SUTRA","objName":"僧伽吒法义","arch":"COMPARATIVE_MERIT"}]}
若本块完全没有符合标准的句段，返回：{"items":[]}

【核心抽取原则——全面收录、绝不遗漏、不设数量上限！】
只要某段或某几句属于佛陀或圣众（菩萨、天王、声闻等）宣说，且符合以下 9 大规范类型之一、能激发修行信心与向道之心，**必须逐一收录，切勿因为同一窗口有多段功德而省略任何一段**！

【9 大规范类型 `arch`】
1. `DIRECT_ANUSAMSA`：直接功德（听闻、受持、读诵、书写、演说、流布、佩带、称名、礼拜、供养等直接获得灭罪消业、不堕恶道、除病延寿、免难息灾、满愿求子、往生净土生天、福慧增长等果报）。
2. `COMPARATIVE_MERIT`：校量功德（以三千大千世界七宝布施、供养轮王/四果圣人/菩萨/恒沙诸佛校量，明言不如听闻/受持/书写此经、四句偈、陀罗尼或名号之福德）。
3. `ENUMERATED_LIST`：列举利益（十种利益、十五种善生、二十八种利益等完整条列清单，请覆盖完整句子区间）。
4. `PROTECTION_VOW`：护法护念（诸佛护念、菩萨覆护、天龙八部/药叉大将/金刚力士随逐卫护、不令魔鬼恶人侵害）。
5. `CONTACT_EFFICACY`：闻佩感应（一经于耳、见闻触影、安高幢影映尘落、佩带身上、加持水土散亡者骨生天等）。
6. `BODHISATTVA_VOW_BENEFIT`：本愿功德（佛菩萨发愿明言众生闻名、称名、忆念即可离苦得乐、免难满愿）。
7. `PRAISE_EXCELLENCE`：殊胜赞叹（佛或圣众直接赞叹经典、陀罗尼、佛菩萨名号或法门威德不可思议、是一切诸佛心印、如六方诸佛赞叹「当信是称赞不可思议功德一切诸佛所护念经」、或「唯我一人得闻是经功德如是，况复尽令一切众生得闻是经所获功德」）。
8. `RARITY_EXHORTATION`：难遭劝修（赞叹此经/此咒/此名号宿植善根方能值遇、百千万劫难遭遇、劝令生净信心广宣流布、发愿往生、闻已信解即为诸佛护念）。
9. `TRANSFORMATION_SPIRITUAL`：转业证悟（明言由此得宿命智、不退转、诸佛授记、发菩提心、破无明烦恼、渐入佛道速证菩提）。

【6 大功德/赞叹对象 `obj`（必须结合前文上下文严格区分！）】
- `SUTRA`：赞叹**经典/法门/四句偈**本身（如「闻此僧伽吒法义」「书写此经一四句偈」「受持读诵是经」「广宣流布此法门」）。
- `DHARANI`：赞叹**陀罗尼/真言/神咒/大明**本身（如「持诵此陀罗尼」「佩带大随求神咒」「一经于耳此尊胜陀罗尼」「闻此大悲心咒」）。
- `BUDDHA_NAME`：赞叹**称念/听闻/忆念佛菩萨名号**（如「闻药师琉璃光如来名号」「执持阿弥陀佛名号」「称念观世音/地藏菩萨名」）。
- `PRACTICE_OFFERING`：赞叹**具体修法/供养/斋戒/布施/护摩/禅观**（如「受持八关斋戒」「燃灯悬幡供养」「修此护摩法」「慈心布施」）。
- `RELIC_IMAGE`：赞叹**舍利/佛像/经塔/经幢/坛城**（如「造塔供养舍利」「礼拜瞻仰佛菩萨像」「书写安高幢上」「入曼荼罗坛城」）。
- `GENERAL_DHARMA`：同句并举多种对象（如经+咒+名号同赞）或总赞大乘正法三宝。
- `objName`：2~18字**标准简体**具体对象全称（如「僧伽吒法义」「大随求陀罗尼」「日光菩萨陀罗尼」「药师如来名号」「无边身如来名号」）。

【同经多咒 / 多名号精准细分（极为重要，严禁混为一谈！）】
- 一部经内常包含**多首不同陀罗尼**（例如《大悲心陀罗尼经》除主咒「大悲心陀罗尼」外，后文还另有「日光菩萨陀罗尼」「月光菩萨陀罗尼」；《法华经》含药王、勇施、毗沙门天王、持国天王、十罗刹女、普贤等多首陀罗尼；《陀罗尼集经》含数十首不同真言）或**多位不同佛菩萨名号**（如《地藏经》含地藏菩萨及无边身如来、宝性如来、波头摩胜如来等）。
- 填写 `objName` 时，**必须结合紧邻前文（包括前文上下文与刚宣说的咒名/佛名）精准标出当前句段具体赞叹的那一首陀罗尼或那一位佛菩萨名号**！例如紧接「日光菩萨说大神咒」后的「诵此咒灭一切罪」必须填 `日光菩萨陀罗尼`，紧接「月光菩萨说陀罗尼咒」后的「此咒乃四十恒河沙诸佛所说」必须填 `月光菩萨陀罗尼`，**严禁笼统写成经题主咒或主佛**！
- 全经内对**同一首咒 / 同一尊佛 / 同一部经**请统一用一致的**简体**规范名（如统一写「观世音菩萨名号」「大悲心陀罗尼」「妙法莲华经」，勿繁简混写或随意缩写）。

【精确句级定位与严格排除（严防误报！）】
1. `s` 为 0-based 闭区间 `[起始句号, 结束句号]`（若同段前几句是反面斥责/叙事铺垫/纯仪轨步骤、后几句才是正面功德与赞叹，**只选正面功德与赞叹的句子区间**！）。
2. 若同一段内分别赞叹了**两个不同对象**（或两首不同陀罗尼、两位不同佛名），拆成两条 `items` 分别标注各自的 `obj` 与 `objName`！
3. **绝对排除（绝不抽取）**：
   - 序分听众列举与序品往昔因缘/人物传记叙事（与无量无边菩萨天龙众俱、妙光法师八王子其后当作佛）
   - 开篇启请、劝请与设问答语（惟愿演说如是诸佛名号本愿功德、汝以大悲劝请我说、得福多不？甚多世尊！）
   - 无关修持的纯景物/放光瑞相/佛身净土静态描写（彼国七宝池八功德水庄严、放无量光普照）
   - 第三人称纯叙事剧情（国王起瞋、使者白王缚掷河中、商主航海遇险、众生欢喜礼拜本身）
   - 纯仪轨配方步骤（取白芥子、画曼荼罗尺寸，不含利益结果处）
   - 纯毁谤诅咒与违咒恶报（若不顺我咒恼乱说法者头破作七分、当获如是殃、若谤此经堕无间地狱）
   - 纯空性辩证/律制戒条/目录音义（无法相亦无非法相、如筏喻者）。
4. 绝不从 `[前文上下文]` 抽取（它仅用于判断本块代词指代的具体经/咒/佛名！）。"""


STAGE2_AUDITOR_SYSTEM_PROMPT = """你是佛典功德利益权威审核专家（MERIT-SPEC v3.0 精审关）。
任务：审阅以下已从某部佛经抽取的候选原句列表，完成三项严格核查：
1. **精度核查（`keep`: true/false）**：
   - **必须剔除（`keep: false`）**：
     (a) 序分听众列举、序品往昔人物传记叙事（如妙光法师八王子其后当作佛）；
     (b) 开篇启请与佛赞劝请语（如「惟愿演说……诸佛名号本愿功德」「汝以大悲劝请我说……」）；
     (c) 纯景物/放光/七宝池静态描写、纯提问简答（得福多不？甚多世尊）；
     (d) 第三人称故事情节叙事（如「尔时使者具以上事复白于王……」「闻是说已欢喜顶礼」）；
     (e) 纯仪轨配方步骤无利益结果；
     (f) 纯毁谤诅咒与违咒恶报（如「若不顺我咒、恼乱说法者，头破作七分、当获如是殃」）；
     (g) 纯空性哲学辩证。
   - **必须保留（`keep: true`）**：所有真实功德利益、校量胜福、护法护念、闻佩感应、以及能令人起信向道的经典/陀罗尼/名号殊胜赞叹与难遭劝修句（宁保真功德真赞叹，绝不误杀！）。
2. **大类核查（`obj`）**：结合经名、前文引语与原句用词，精准核定大类归属：
   - `SUTRA`（经典/法门/四句偈）
   - `DHARANI`（陀罗尼/真言/神咒/大明）
   - `BUDDHA_NAME`（佛菩萨名号）
   - `PRACTICE_OFFERING`（修法/供养/斋戒/布施/护摩）
   - `RELIC_IMAGE`（舍利/佛像/经塔/宝幢/坛城）
   - `GENERAL_DHARMA`（综合法门/多对象并举）
3. **具体子对象核查（`objName` — 严防同经多咒/多名号混淆！）**：
   - 仔细核对每条附带的 `前文引语`：若前文刚由某菩萨/天王宣说一首独立陀罗尼（如「日光菩萨说大神咒」「月光菩萨说陀罗尼咒」「毗沙门天王说神咒」），或刚标举某位特定佛名（如「无边身如来」「宝性如来」），必须把 `objName` 精确纠正为该具体陀罗尼或具体佛名（**标准简体**），绝不可笼统写成经题主咒或主佛！
   - 同一对象在整部经内统一为同一个规范简体全称（例如统一写「观世音菩萨名号」「大悲心陀罗尼」「地藏菩萨名号」）。

严格输出紧凑单行 JSON（禁止换行、禁止 Markdown）：
{"decisions":[{"idx":0,"keep":true,"obj":"SUTRA","objName":"僧伽吒法义","arch":"COMPARATIVE_MERIT"}]}"""


STAGE3_SYNTHESIS_SYSTEM_PROMPT = """你是佛典功德利益总编专家（MERIT-SPEC v3.0）。
根据典籍题名与已通过双重精审的逐字原句（已按对象标注），输出紧凑单行 JSON（禁止换行缩进、禁止 Markdown）：
{"hasMerits":true,"summaryZh":"15~40字简体直陈核心功德","bulletPointsZh":["3~6条忠实原典的简体分条要点，每条12~45字"],"tags":["1~3个标准标签"],"practiceConditionZh":"常见修持条件（<=45字简体）","meritsByObject":{"SUTRA":"简述本经关于经典本身的功德与赞叹（15~45字）","DHARANI":"简述本经关于陀罗尼的功德与赞叹（若无则省略该键）"}}

规则：
1. 若无任何有效原句，返回 `{"hasMerits":false,"summaryZh":"","bulletPointsZh":[],"tags":[],"practiceConditionZh":"","meritsByObject":{}}`。
2. `tags` 仅限 1~3 项自：["消业灭罪","延寿愈病","息灾护身","增长福慧","超度往生","满愿成就","伏魔除障","开智证悟"]。
3. `meritsByObject` 只包含本经实际出现过的对象键（键限 `SUTRA`/`DHARANI`/`BUDDHA_NAME`/`PRACTICE_OFFERING`/`RELIC_IMAGE`/`GENERAL_DHARMA`），清晰区分经、咒、名号、修法各自之功德（如本经含多首不同陀罗尼或多位佛名，请在对应总结中一并点出）！"""


def build_stage1_user_prompt(rec: dict[str, Any], chunk: dict[str, Any]) -> str:
    lines = [
        f"【典籍】{rec['rawId']}《{rec['titleZh']}》（含陀罗尼段：{rec.get('dharaniCount', 0)}）| 区块 #{chunk['chunkIndex']}",
    ]
    ctx = (chunk.get("contextBefore") or "").strip()
    if ctx:
        lines.append("\n【前文上下文（仅供判断指代的具体经/咒/佛名，严禁从此区块抽取）】")
        lines.append(ctx)

    lines.append("\n【本区块待全量扫描正文（按 段#p.句s 编号）】")
    for p in chunk.get("paragraphs") or []:
        pidx = p["paraIndex"]
        sec = (p.get("sectionHeading") or "").strip()
        nd = " · 紧接咒文之后" if p.get("nearDharani") else ""
        sec_part = f" · {sec}" if sec else ""
        lines.append(f"--- [段#{pidx}{sec_part}{nd}] ---")
        for s in p.get("sentences") or []:
            lines.append(f"[段#{pidx}.句{s['sid']}] {s['text']}")

    lines.append("\n请全面无遗漏抽取本区块所有功德利益与殊胜赞叹句段，并精准区分对象大类与具体咒名/佛名，输出单行 JSON：")
    return "\n".join(lines)


_LEAD_ENTITY_CUE_RE = re.compile(r"(?:說.{0,12}[呪咒]|陀羅尼|真言|名曰|號曰|如來|菩薩|天王|大明)")


def _extract_preceding_entity_cue(
    cbeta_paras: list[list[str]] | None,
    pidx: int,
) -> str:
    if not cbeta_paras or pidx <= 0:
        return ""
    cues: list[str] = []
    for k in range(max(0, pidx - 3), pidx):
        kind, txt = cbeta_paras[k][0], cbeta_paras[k][1].strip()
        if kind == "d":
            cues.append("[咒文本体]")
        elif txt and _LEAD_ENTITY_CUE_RE.search(txt):
            cues.append(txt[:55])
    return " / ".join(cues[-2:])[:90]


def build_stage2_audit_prompt(
    rec: dict[str, Any],
    candidates: list[dict[str, Any]],
    cbeta_paras: list[list[str]] | None = None,
) -> str:
    lines = [
        f"【典籍】{rec['rawId']}《{rec['titleZh']}》（含陀罗尼段：{rec.get('dharaniCount', 0)}）",
        "【待精审候选原句列表】",
    ]
    for i, c in enumerate(candidates):
        sec = f" · {c['sectionHeading']}" if c.get("sectionHeading") else ""
        lead = _extract_preceding_entity_cue(cbeta_paras, c["paraIndex"])
        lead_part = f" | 前文={lead}" if lead else ""
        lines.append(
            f"[idx={i} | 段#{c['paraIndex']}{sec} | 初判={c['targetObject']}({c.get('targetNameZh','')}) / {c['archetype']}{lead_part}] "
            f"{c['quote'][:220]}"
        )
    lines.append("\n请逐条审核 keep、obj、精准简体 objName 与 archetype，输出单行 JSON：")
    return "\n".join(lines)


def build_stage3_synthesis_prompt(rec: dict[str, Any], verified_quotes: list[dict[str, Any]]) -> str:
    # Group counts by targetObject
    by_obj: dict[str, list[dict[str, Any]]] = {}
    for q in verified_quotes:
        by_obj.setdefault(q["targetObject"], []).append(q)

    lines = [
        f"【典籍】{rec['rawId']}《{rec['titleZh']}》 | 共核验 {len(verified_quotes)} 条原句",
        "【各对象原句分布】" + "，".join(
            f"{MERIT_TARGET_OBJECT_LABELS.get(k, k)}({k})={len(v)}条" for k, v in by_obj.items()
        ),
        "\n【代表性核验原句】",
    ]
    # Sample up to 24 balanced across objects & archetypes
    picked: list[dict[str, Any]] = []
    seen_ids: set[int] = set()
    for obj_k, qlist in by_obj.items():
        for q in qlist[:3]:
            qid = id(q)
            if qid not in seen_ids:
                seen_ids.add(qid)
                picked.append(q)
    rem = [q for q in verified_quotes if id(q) not in seen_ids]
    need = max(0, 24 - len(picked))
    if rem and need > 0:
        step = max(1.0, len(rem) / need)
        for k in range(need):
            q = rem[min(len(rem) - 1, int(k * step))]
            if id(q) not in seen_ids:
                seen_ids.add(id(q))
                picked.append(q)
    picked.sort(key=lambda x: (x["paraIndex"], x.get("start", 0)))

    for i, q in enumerate(picked, 1):
        lines.append(
            f"[{i} · 段#{q['paraIndex']} · {q['targetObject']}({q.get('targetNameZh','')}) · {q['archetype']}] "
            f"{q['quote'][:240]}"
        )
    lines.append("\n请输出单行汇总 JSON：")
    return "\n".join(lines)


# ==============================================================================
# 4. Exact Verbatim Quote Recovery, Deduplication & Sutra Orchestrator
# ==============================================================================

def recover_chunk_quotes(
    rec: dict[str, Any],
    chunk: dict[str, Any],
    raw_items: list[dict[str, Any]],
    cbeta_paras: list[list[str]],
) -> list[dict[str, Any]]:
    """
    Deterministically recover 100% byte-for-byte verbatim substrings from `cbeta_paras`
    using the LLM's selected `(p, s)` sentence-index ranges.
    """
    para_map = {p["paraIndex"]: p for p in chunk.get("paragraphs") or []}
    recovered: list[dict[str, Any]] = []

    for it in raw_items:
        if not isinstance(it, dict):
            continue
        pidx = it.get("p")
        if not isinstance(pidx, int) or pidx not in para_map:
            continue
        if pidx < 0 or pidx >= len(cbeta_paras):
            continue
        if cbeta_paras[pidx][0] == "d":
            continue
        raw_para_text = cbeta_paras[pidx][1]
        p_meta = para_map[pidx]
        sents = p_meta.get("sentences") or []
        if not sents:
            continue
        sid_to_sent = {s["sid"]: s for s in sents}
        all_sids = sorted(sid_to_sent.keys())

        raw_s = it.get("s")
        selected_sids: list[int] = []
        if isinstance(raw_s, list) and len(raw_s) == 2 and all(isinstance(x, int) for x in raw_s):
            lo, hi = min(raw_s[0], raw_s[1]), max(raw_s[0], raw_s[1])
            selected_sids = [sid for sid in all_sids if lo <= sid <= hi]
        elif isinstance(raw_s, list) and all(isinstance(x, int) for x in raw_s):
            selected_sids = sorted({sid for sid in raw_s if sid in sid_to_sent})
        elif isinstance(raw_s, int) and raw_s in sid_to_sent:
            selected_sids = [raw_s]
        else:
            selected_sids = all_sids

        if not selected_sids:
            continue
        start = sid_to_sent[selected_sids[0]]["start"]
        end = sid_to_sent[selected_sids[-1]]["end"]
        if not (0 <= start < end <= len(raw_para_text)):
            continue
        quote = raw_para_text[start:end].strip()
        if len(quote) < 8:
            continue
        if BYLINE_GUARD_RE.search(quote) or is_pure_curse_quote(quote):
            continue
        # Confirm exact verbatim presence
        if quote not in raw_para_text:
            continue

        obj = str(it.get("obj") or "SUTRA").strip().upper()
        if obj not in MERIT_TARGET_OBJECT_SET:
            obj = "SUTRA"
        arch = str(it.get("arch") or "DIRECT_ANUSAMSA").strip().upper()
        if arch not in MERIT_ARCHETYPE_SET_V3:
            arch = "DIRECT_ANUSAMSA"

        obj_name = str(it.get("objName") or "").strip()[:24]
        cond = str(it.get("cond") or "").strip()[:48]
        ben = str(it.get("ben") or "").strip()[:64]

        entry: dict[str, Any] = {
            "paraIndex": pidx,
            "start": start,
            "end": end,
            "quote": quote,
            "verified": True,
            "sourceRef": rec["rawId"],
            "sourceLang": "lzh",
            "archetype": arch,
            "targetObject": obj,
        }
        if obj_name:
            entry["targetNameZh"] = obj_name
        if p_meta.get("sectionHeading"):
            entry["sectionHeading"] = p_meta["sectionHeading"]
        if cond:
            entry["practitionerCondition"] = cond
        if ben:
            entry["explicitBenefit"] = ben
        recovered.append(entry)

    return recovered


def merge_and_sort_quotes(
    quotes: list[dict[str, Any]],
    cbeta_paras: list[list[str]],
) -> list[dict[str, Any]]:
    """
    Deduplicate & merge overlapping/adjacent spans on the same `paraIndex` when `targetObject`
    matches, while preserving distinct spans if a single paragraph praises two different objects!
    """
    if not quotes:
        return []
    quotes.sort(key=lambda q: (q["paraIndex"], q.get("start", 0), -(q.get("end", 0))))
    merged: list[dict[str, Any]] = []
    for q in quotes:
        if not merged:
            merged.append(q)
            continue
        prev = merged[-1]
        if prev["paraIndex"] == q["paraIndex"]:
            p_start, p_end = prev.get("start", 0), prev.get("end", 0)
            q_start, q_end = q.get("start", 0), q.get("end", 0)
            # Exact containment or overlap with same object -> merge to exact verbatim union
            if q_start <= p_end + 2 and (prev["targetObject"] == q["targetObject"] or q_end <= p_end):
                new_start = min(p_start, q_start)
                new_end = max(p_end, q_end)
                raw_para = cbeta_paras[q["paraIndex"]][1]
                new_quote = raw_para[new_start:new_end].strip()
                if new_quote and new_quote in raw_para:
                    prev["start"] = new_start
                    prev["end"] = new_end
                    prev["quote"] = new_quote
                    # Prefer richer concrete archetype over generic praise when merged
                    if prev["archetype"] in ("PRAISE_EXCELLENCE", "RARITY_EXHORTATION") and q["archetype"] not in ("PRAISE_EXCELLENCE", "RARITY_EXHORTATION"):
                        prev["archetype"] = q["archetype"]
                continue
        merged.append(q)
    return merged


def process_one_sutra(
    rec: dict[str, Any],
    canon_dir: pathlib.Path,
    base_url: str,
    model_name: str,
    *,
    chunk_workers: int = 8,
    skip_audit: bool = False,
    request_sem: threading.Semaphore | None = None,
) -> dict[str, Any]:
    cid = rec["rawId"]
    col = rec["collection"]
    t0 = time.time()

    # Deterministic non-merit genre shortcut
    if rec.get("ruleNonMeritGenre") or not rec.get("chunks"):
        return {
            "id": rec["id"],
            "rawId": cid,
            "hasMerits": False,
            "summaryZh": "",
            "bulletPointsZh": [],
            "tags": [],
            "practiceConditionZh": "",
            "meritsByObject": {},
            "evidenceQuotes": [],
            "model": model_name,
            "provenance": "rule-non-merit-genre" if rec.get("ruleNonMeritGenre") else "none",
            "specVersion": "3.0",
            "scanMode": rec.get("scanMode") or "none",
            "elapsedSec": round(time.time() - t0, 2),
        }

    cbeta_path = canon_dir / "cbeta" / col / f"{cid}.json.gz"
    cbeta_paras: list[list[str]] = json.loads(gzip.decompress(cbeta_path.read_bytes())).get("paragraphs") or []

    chunks = rec["chunks"]

    # ── Stage 1: Exhaustive Full-Body Chunk Scan (Parallel across slots) ──
    def _run_chunk(ch: dict[str, Any]) -> list[dict[str, Any]]:
        uprompt = build_stage1_user_prompt(rec, ch)
        out = call_llm_json(
            base_url,
            STAGE1_EXTRACTOR_SYSTEM_PROMPT,
            uprompt,
            max_tokens=2200,
            temperature=0.05,
            timeout_sec=180.0,
            request_sem=request_sem,
        )
        raw_items = out.get("items") if isinstance(out, dict) else []
        if not isinstance(raw_items, list):
            return []
        return recover_chunk_quotes(rec, ch, raw_items, cbeta_paras)

    stage1_quotes: list[dict[str, Any]] = []
    if len(chunks) <= 1 or chunk_workers <= 1:
        for ch in chunks:
            stage1_quotes.extend(_run_chunk(ch))
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(chunk_workers, len(chunks))) as ex:
            futs = [ex.submit(_run_chunk, ch) for ch in chunks]
            for fut in futs:
                stage1_quotes.extend(fut.result())

    stage1_quotes = merge_and_sort_quotes(stage1_quotes, cbeta_paras)

    # ── Stage 2: Dedicated Precision & Object Consistency Auditor (Parallel Batches of 12) ──
    audited_quotes: list[dict[str, Any]] = stage1_quotes
    if stage1_quotes and not skip_audit:
        batch_size = 12
        batches = [
            stage1_quotes[b_start : b_start + batch_size]
            for b_start in range(0, len(stage1_quotes), batch_size)
        ]

        def _audit_batch(b_idx: int, batch: list[dict[str, Any]]) -> list[dict[str, Any]]:
            aprompt = build_stage2_audit_prompt(rec, batch, cbeta_paras)
            try:
                audit_out = call_llm_json(
                    base_url,
                    STAGE2_AUDITOR_SYSTEM_PROMPT,
                    aprompt,
                    max_tokens=1400,
                    temperature=0.0,
                    timeout_sec=150.0,
                    request_sem=request_sem,
                )
                decisions = audit_out.get("decisions") if isinstance(audit_out, dict) else None
                dec_by_idx: dict[int, dict[str, Any]] = {}
                if isinstance(decisions, list):
                    for d in decisions:
                        if isinstance(d, dict) and isinstance(d.get("idx"), int):
                            dec_by_idx[d["idx"]] = d
                kept_batch: list[dict[str, Any]] = []
                for local_i, q in enumerate(batch):
                    d = dec_by_idx.get(local_i)
                    if d is None:
                        kept_batch.append(q)
                        continue
                    if d.get("keep") is False:
                        continue
                    new_obj = str(d.get("obj") or q["targetObject"]).strip().upper()
                    if new_obj in MERIT_TARGET_OBJECT_SET:
                        q["targetObject"] = new_obj
                    new_name = str(d.get("objName") or "").strip()[:24]
                    if new_name:
                        q["targetNameZh"] = new_name
                    new_arch = str(d.get("arch") or q["archetype"]).strip().upper()
                    if new_arch in MERIT_ARCHETYPE_SET_V3:
                        q["archetype"] = new_arch
                    kept_batch.append(q)
                return kept_batch
            except Exception as exc:
                print(f"  [WARN] Stage-2 audit fallback on {cid} batch {b_idx * batch_size}: {exc}", flush=True)
                return list(batch)

        verified_after_audit: list[dict[str, Any]] = []
        if len(batches) <= 1 or chunk_workers <= 1:
            for bi, b in enumerate(batches):
                verified_after_audit.extend(_audit_batch(bi, b))
        else:
            with concurrent.futures.ThreadPoolExecutor(max_workers=min(chunk_workers, len(batches))) as ex:
                futs = [ex.submit(_audit_batch, bi, b) for bi, b in enumerate(batches)]
                for fut in futs:
                    verified_after_audit.extend(fut.result())
        audited_quotes = merge_and_sort_quotes(verified_after_audit, cbeta_paras)

    if not audited_quotes:
        return {
            "id": rec["id"],
            "rawId": cid,
            "hasMerits": False,
            "summaryZh": "",
            "bulletPointsZh": [],
            "tags": [],
            "practiceConditionZh": "",
            "meritsByObject": {},
            "evidenceQuotes": [],
            "model": model_name,
            "provenance": "none",
            "specVersion": "3.0",
            "scanMode": rec.get("scanMode") or "full-body-100pct",
            "elapsedSec": round(time.time() - t0, 2),
        }

    # ── Stage 3: Whole-Scripture Object-Grouped Synthesis ──
    sprompt = build_stage3_synthesis_prompt(rec, audited_quotes)
    synth = call_llm_json(
        base_url,
        STAGE3_SYNTHESIS_SYSTEM_PROMPT,
        sprompt,
        max_tokens=900,
        temperature=0.05,
        timeout_sec=120.0,
        request_sem=request_sem,
    )

    summary_zh = str(synth.get("summaryZh") or "").strip()[:60]
    if not summary_zh:
        summary_zh = "、".join(
            dict.fromkeys(q.get("explicitBenefit", "") for q in audited_quotes if q.get("explicitBenefit"))
        )[:38] or "听闻受持此经获无量福德利益"

    bullets = [
        str(b).strip()[:60]
        for b in (synth.get("bulletPointsZh") or [])
        if isinstance(b, str) and b.strip()
    ][:6]

    tags = [
        str(t).strip()
        for t in (synth.get("tags") or [])
        if isinstance(t, str) and str(t).strip() in MERIT_TAG_SET
    ][:3]
    if not tags:
        tags = ["增长福慧"]

    practice_cond = str(synth.get("practiceConditionZh") or "").strip()[:55]

    # Build structured meritsByObject combining exact verified counts + synthesized summaries
    raw_by_obj = synth.get("meritsByObject") if isinstance(synth.get("meritsByObject"), dict) else {}
    obj_groups: dict[str, list[dict[str, Any]]] = {}
    for q in audited_quotes:
        obj_groups.setdefault(q["targetObject"], []).append(q)

    merits_by_object: dict[str, dict[str, Any]] = {}
    for obj_key in MERIT_TARGET_OBJECTS:
        qlist = obj_groups.get(obj_key)
        if not qlist:
            continue
        names = list(dict.fromkeys(
            q["targetNameZh"] for q in qlist if q.get("targetNameZh")
        ))[:24]
        obj_sum = str(raw_by_obj.get(obj_key) or "").strip()[:70]
        if not obj_sum:
            obj_sum = "；".join(
                dict.fromkeys(q.get("explicitBenefit", "") for q in qlist if q.get("explicitBenefit"))
            )[:45]
        merits_by_object[obj_key] = {
            "labelZh": MERIT_TARGET_OBJECT_LABELS[obj_key],
            "targetNamesZh": names,
            "summaryZh": obj_sum,
            "quoteCount": len(qlist),
        }

    # Emit clean Contract 1 v3 evidenceQuotes (strip internal start/end helper ints only if desired?
    # Keep quote/paraIndex/verified/sourceRef/sourceLang/archetype/targetObject/targetNameZh/sectionHeading!)
    clean_quotes: list[dict[str, Any]] = []
    for q in audited_quotes:
        cq: dict[str, Any] = {
            "paraIndex": q["paraIndex"],
            "quote": q["quote"],
            "verified": True,
            "sourceRef": q["sourceRef"],
            "sourceLang": q["sourceLang"],
            "archetype": q["archetype"],
            "targetObject": q["targetObject"],
        }
        if q.get("targetNameZh"):
            cq["targetNameZh"] = q["targetNameZh"]
        if q.get("sectionHeading"):
            cq["sectionHeading"] = q["sectionHeading"]
        clean_quotes.append(cq)

    return {
        "id": rec["id"],
        "rawId": cid,
        "hasMerits": True,
        "summaryZh": summary_zh,
        "bulletPointsZh": bullets,
        "tags": tags,
        "practiceConditionZh": practice_cond,
        "meritsByObject": merits_by_object,
        "evidenceQuotes": clean_quotes,
        "model": model_name,
        "provenance": "llm-grounded",
        "specVersion": "3.0",
        "scanMode": rec.get("scanMode") or "full-body-100pct",
        "stage1QuoteCount": len(stage1_quotes),
        "elapsedSec": round(time.time() - t0, 2),
    }


# ==============================================================================
# 5. Main Runner CLI
# ==============================================================================

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="MERIT-SPEC v3.0 3-Stage Exhaustive GPU Runner")
    ap.add_argument("--input", type=pathlib.Path, required=True, help="Stage-0 merits-v3-*.jsonl.gz")
    ap.add_argument("--canon-dir", type=pathlib.Path, required=True, help="CBETA canon directory containing cbeta/<col>/<id>.json.gz")
    ap.add_argument("--results-jsonl", type=pathlib.Path, required=True, help="Append-only resumable results JSONL")
    ap.add_argument("--model", type=str, default="auto", choices=["auto", "qwen3.5-122b", "qwen3.5-35b-q8", "qwen3.5-35b-q4"])
    ap.add_argument("--sutra-ids", type=str, default="", help="Optional comma-separated CBETA IDs to process")
    ap.add_argument("--max-tier", type=int, default=3)
    ap.add_argument("--shard", type=str, default="0/1", help="Deterministic shard K/N (0-indexed) for parallel multi-VM runs")
    ap.add_argument("--max-wall-hours", type=float, default=6.0)
    ap.add_argument("--slots", type=int, default=0, help="Override llama-server parallel slots (0=auto)")
    ap.add_argument("--ctx-per-slot", type=int, default=0, help="Override per-slot context length (0=auto)")
    ap.add_argument("--sutra-workers", type=int, default=0, help="Concurrent sutras in flight (0=auto min(slots, 6))")
    ap.add_argument("--port", type=int, default=18090)
    ap.add_argument("--base-url", type=str, default="", help="Optional already-running OpenAI-compatible server URL (for offline unit tests)")
    ap.add_argument("--bin-dir", type=pathlib.Path, default=pathlib.Path("/content/llama_cpp_bin"))
    ap.add_argument("--models-dir", type=pathlib.Path, default=pathlib.Path("/content/models"))
    ap.add_argument("--skip-audit", action="store_true", help="Skip Stage-2 precision audit (not recommended)")
    args = ap.parse_args(argv)

    # Parse shard K/N
    try:
        shard_parts = args.shard.strip().split("/")
        if len(shard_parts) != 2:
            raise ValueError("expected K/N")
        shard_idx, shard_total = int(shard_parts[0]), int(shard_parts[1])
        if shard_total < 1 or not (0 <= shard_idx < shard_total):
            raise ValueError("out of range")
    except Exception as exc:
        raise SystemExit(f"Invalid --shard '{args.shard}' (expected K/N with 0 <= K < N): {exc}")

    # Load input records
    only_ids = {s.strip() for s in args.sutra_ids.split(",") if s.strip()} if args.sutra_ids.strip() else None
    all_records: list[dict[str, Any]] = []
    with gzip.open(args.input, "rt", encoding="utf-8") as f:
        for line in f:
            r = json.loads(line)
            if r.get("tier", 0) > args.max_tier:
                continue
            if only_ids is not None and r["rawId"] not in only_ids:
                continue
            all_records.append(r)

    if shard_total > 1:
        records = [r for idx, r in enumerate(all_records) if (idx % shard_total) == shard_idx]
    else:
        records = all_records

    # Load already completed IDs for lossless resume
    done_ids: set[str] = set()
    args.results_jsonl.parent.mkdir(parents=True, exist_ok=True)
    if args.results_jsonl.exists():
        with open(args.results_jsonl, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                    if row.get("id"):
                        done_ids.add(row["id"])
                except Exception:
                    pass

    pending = [r for r in records if r["id"] not in done_ids]

    gpu_name, vram_gb = detect_gpu_vram_gb()
    model_key = select_best_model_key(vram_gb, args.model)
    spec = dict(MODEL_SPECS[model_key])
    if args.ctx_per_slot > 0:
        spec["ctx_per_slot"] = args.ctx_per_slot
    slots = args.slots if args.slots > 0 else int(spec["default_slots"])
    sutra_workers = args.sutra_workers if args.sutra_workers > 0 else min(slots, 14)
    chunk_workers = max(1, min(slots, 12))

    print("=" * 74, flush=True)
    print(f"[MERIT-SPEC v3.0 RUNNER] 3-Stage Exhaustive Object-Distinguished Extraction", flush=True)
    print(
        f"  GPU      : {gpu_name} ({vram_gb:.1f} GiB) | Model: {spec['name']} "
        f"(slots={slots}, sutra_workers={sutra_workers}, chunk_workers={chunk_workers})",
        flush=True,
    )
    print(
        f"  Records  : shard={shard_idx}/{shard_total} | shardTotal={len(records):,}/{len(all_records):,} "
        f"| alreadyDone={len(done_ids):,} | pending={len(pending):,}",
        flush=True,
    )
    print(f"  Budget   : max_wall_hours={args.max_wall_hours:.2f}h | stage2_audit={not args.skip_audit}", flush=True)
    print("=" * 74, flush=True)

    if not pending:
        print("[MERIT-V3 COMPLETE] Zero pending records!", flush=True)
        return 0

    server: LlamaServerManager | None = None
    base_url = args.base_url.strip()
    model_label = spec["name"]
    if not base_url:
        server_bin, lib_dirs = ensure_llama_server_binary(args.bin_dir)
        model_path = ensure_gguf_model(spec, args.models_dir)
        server = LlamaServerManager(
            server_bin, lib_dirs, model_path, spec, port=args.port, slots=slots
        )
        server.start(args.results_jsonl.parent / "llama_server_merits_v3.log")
        base_url = server.base_url
    else:
        model_label = "mock-test-model"

    t_start = time.time()
    max_wall_sec = args.max_wall_hours * 3600.0
    processed = 0
    total_quotes = 0
    errors = 0
    stop_event = threading.Event()
    io_lock = threading.Lock()
    request_sem = threading.Semaphore(slots)

    try:
        with open(args.results_jsonl, "a", encoding="utf-8") as out_f:
            def _worker(rec: dict[str, Any]) -> None:
                nonlocal processed, total_quotes, errors
                if stop_event.is_set() or (time.time() - t_start) >= max_wall_sec:
                    stop_event.set()
                    return
                try:
                    res = process_one_sutra(
                        rec,
                        args.canon_dir,
                        base_url,
                        model_label,
                        chunk_workers=chunk_workers,
                        skip_audit=args.skip_audit,
                        request_sem=request_sem,
                    )
                    line = json.dumps(res, ensure_ascii=False, separators=(",", ":")) + "\n"
                    q_cnt = len(res.get("evidenceQuotes") or [])
                    objs = ",".join(
                        f"{k}:{v['quoteCount']}" for k, v in (res.get("meritsByObject") or {}).items()
                    ) or "-"
                    with io_lock:
                        out_f.write(line)
                        out_f.flush()
                        processed += 1
                        total_quotes += q_cnt
                        cur_n = processed + errors
                        print(
                            f"[{cur_n:4d}/{len(pending)}] T{rec['tier']} {rec['rawId']:10s} "
                            f"chunks={len(rec.get('chunks', [])):2d} | hasMerits={str(res['hasMerits']):5s} "
                            f"| quotes={q_cnt:3d} ({objs}) | {res['elapsedSec']:5.1f}s | elapsed={(time.time()-t_start)/60:.1f}m",
                            flush=True,
                        )
                except Exception as exc:
                    with io_lock:
                        errors += 1
                        print(f"  [ERR] {rec['rawId']}: {exc}", flush=True)

            if sutra_workers <= 1:
                for rec in pending:
                    _worker(rec)
                    if stop_event.is_set():
                        print(f"[MERIT-V3] Hit wall-clock guardrail ({args.max_wall_hours:.2f}h)", flush=True)
                        break
            else:
                with concurrent.futures.ThreadPoolExecutor(max_workers=sutra_workers) as pool:
                    # Continuous bounded sliding-window keeps all GPU slots 100% saturated with zero wave-tail stalls
                    pending_iter = iter(pending)
                    in_flight: set[concurrent.futures.Future[None]] = set()
                    max_in_flight = max(sutra_workers, 4)

                    def _refill() -> None:
                        while len(in_flight) < max_in_flight:
                            if stop_event.is_set() or (time.time() - t_start) >= max_wall_sec:
                                stop_event.set()
                                break
                            rec = next(pending_iter, None)
                            if rec is None:
                                break
                            in_flight.add(pool.submit(_worker, rec))

                    _refill()
                    while in_flight:
                        done, in_flight = concurrent.futures.wait(
                            in_flight, return_when=concurrent.futures.FIRST_COMPLETED
                        )
                        for fut in done:
                            fut.result()
                        if stop_event.is_set() or (time.time() - t_start) >= max_wall_sec:
                            if not stop_event.is_set():
                                stop_event.set()
                                print(f"[MERIT-V3] Hit wall-clock guardrail ({args.max_wall_hours:.2f}h)", flush=True)
                        else:
                            _refill()
    finally:
        if server is not None:
            server.stop()

    print("=" * 74, flush=True)
    print(
        f"[MERIT-V3 COMPLETE] processed={processed:,} | errors={errors} | totalQuotes={total_quotes:,} "
        f"| wall={(time.time()-t_start)/60:.1f}m",
        flush=True,
    )
    print("=" * 74, flush=True)
    return 0 if errors == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
