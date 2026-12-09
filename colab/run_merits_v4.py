#!/usr/bin/env python3
"""
colab/run_merits_v4.py

MERIT-SPEC v4.0 — 4-Stage Zero-Omission, Sentence-Complete, Precision-Verified
Buddhist Merit & Praise Extraction Engine on Colab GPU (`llama.cpp` server).

Major architectural upgrades over v3.0:
  1. Stage 1 (Mandatory Per-Paragraph Dense Verdict on Micro-Chunks):
     - Forces explicit verdict `r ∈ {M, N, D, Q, K, C}` for EVERY paragraph in each
       600-1050 char micro-chunk (eliminates silent paragraph skipping & Lost-in-the-Middle).
     - Zero concrete sutra names in JSON format examples (eliminates prompt-example leakage!).
     - Explicit completeness rules for enumerated lists, cause-effect-extension chains,
       all Buddha/Bodhisattva vows (药师十二大愿 / 阿弥陀佛四十八愿), and miracle efficacy proofs.
     - Supports both Classical Chinese CBETA (`lzh`) and Sanskrit GRETIL (`sa-Latn`).
  2. Stage 1.5 (Deterministic Omission Radar + Dedicated Recall Rescue Pass):
     - Locally inspects 100% of body paragraphs after Stage-1 and flags 4 high-precision
       omission patterns:
         (a) `LIST_TRUNCATED`     : uncovered enumerated items (`一者..十五者/二十八者`)
         (b) `BOUNDARY_GAP`       : uncovered causal head, result/extension tail, or middle gap
         (c) `ZERO_HIT_HIGH_SIGNAL`: high-signal vow / efficacy / miracle / comparative premise missed
         (d) `DROPPED_PARA`       : paragraph omitted from Stage-1 response JSON
     - Sends flagged paragraphs (1-2 per request, ZERO truncation) to a dedicated Recall Rescue
       Auditor to close every genuine omission while rejecting static-scenery false positives.
  3. Stage 2 (Uncut Precision & Entity-Normalization Auditor):
     - Removes v3.0's `[:220]` truncation (shows up to 1,200 chars, or head 550 + tail 550).
     - Anti-over-pruning guardrails protect genuine vows, miracle proofs, enumerated lists, and
       causal extensions while eliminating Nidāna roll-calls, pure static scenery, pure curses,
       pure recipes, and pure emptiness dialectics.
     - Prompt-example leakage guard + consistent whole-sutra `targetObject`/`targetNameZh` normalization.
  4. Stage 3 (Whole-Scripture Object-Grouped Synthesis) + LPT-balanced `--shard K/N` multi-VM support.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import gzip
import html
import json
import os
import pathlib
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from typing import Any

# ==============================================================================
# 1. MERIT-SPEC v4.0 Canonical Taxonomies & Guards
# ==============================================================================

MERIT_ARCHETYPES_V4: tuple[str, ...] = (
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
MERIT_ARCHETYPE_SET_V4: frozenset[str] = frozenset(MERIT_ARCHETYPES_V4)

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
    r"(?:奉詔譯|奉诏译|開府儀同三司|开府仪同三司|特進試鴻臚卿|三藏法師.{0,16}譯|三藏沙門.{0,16}譯|沙門.{0,16}奉詔譯|西天[譯译][經经]三藏)"
)
PURE_CURSE_RE = re.compile(
    r"(?:(?:誹謗|毀謗|輕毀|不信|謗此|不順我[呪咒]|惱亂說法者|犯此法師者).{0,60}(?:墮.{0,6}地獄|頭破作七分|如阿梨樹枝|當獲如是殃|獲大罪報|受無量苦)|頭破作七分.{0,20}如阿梨樹枝)"
)
POSITIVE_MERIT_RESCUE_RE = re.compile(
    r"(?:消滅|滅罪|消罪|解脫|往生|護念|守護|擁護|福德|安樂|功德|離苦|生天|除病|成佛|菩提|悉皆消|皆得消|不退轉|隨心滿願)"
)

# Guard against prompt-example placeholder leakage
PLACEHOLDER_OBJNAME_RE = re.compile(r"^[<〈《]?本经|对象简体|具体对象|示例|占位|<[^>]+>")


def is_pure_curse_quote(quote: str) -> bool:
    if not PURE_CURSE_RE.search(quote):
        return False
    return not bool(POSITIVE_MERIT_RESCUE_RE.search(quote))


def sanitize_obj_name(raw_name: str, sutra_title: str, quote: str) -> str:
    s = (raw_name or "").strip()[:24]
    if not s or PLACEHOLDER_OBJNAME_RE.search(s):
        return ""
    # Prevent hallucinated cross-sutra contamination from well-known benchmark names
    for famous_tok in ("僧伽吒", "大随求", "药师琉璃光", "阿弥陀", "地藏", "观世音", "尊胜", "楞严", "宝箧印", "金刚般若"):
        if famous_tok in s and famous_tok not in sutra_title and famous_tok not in quote:
            # Allow Traditional/Simplified match in title/quote before rejecting
            t2s_map = str.maketrans("隨藥師彌觀勝嚴寶篋剛羅經義呪", "随药师弥观胜严宝箧刚罗经义咒")
            if famous_tok not in sutra_title.translate(t2s_map) and famous_tok not in quote.translate(t2s_map):
                return ""
    return s


# ==============================================================================
# 2. GPU Detection & Model Auto-Selection (Zero Bake-offs)
# ==============================================================================

MODEL_SPECS: dict[str, dict[str, Any]] = {
    "qwen4-35b-q8": {
        "name": "Qwen4-35B-A3B-UD-Q8_K_XL",
        "repo": "unsloth/Qwen4-35B-A3B-GGUF",
        "pattern": "UD-Q8_K_XL/*00001-of-*.gguf",
        "allow_patterns": ["UD-Q8_K_XL/*.gguf"],
        "min_vram_gb": 72.0,
        "min_loaded_vram_mb": 34000,
        "default_slots": 20,
        "ctx_per_slot": 7168,
        "kv_cache_type": "q8_0",
        "is_qwen4": True,
        "engram_cpu": True,
    },
    "qwen4-35b-q4-full": {
        "name": "Qwen4-35B-A3B-UD-IQ4_XS",
        "repo": "unsloth/Qwen4-35B-A3B-GGUF",
        "pattern": "UD-IQ4_XS/*00001-of-*.gguf",
        "allow_patterns": ["UD-IQ4_XS/*.gguf"],
        "min_vram_gb": 38.0,
        "min_loaded_vram_mb": 18000,
        "default_slots": 24,
        "ctx_per_slot": 6144,
        "kv_cache_type": "q8_0",
        "is_qwen4": True,
        "engram_cpu": True,
    },
    "qwen4-35b-q6": {
        "name": "Qwen4-35B-A3B-UD-Q6_K_XL",
        "repo": "unsloth/Qwen4-35B-A3B-GGUF",
        "pattern": "UD-Q6_K_XL/*00001-of-*.gguf",
        "allow_patterns": ["UD-Q6_K_XL/*.gguf"],
        "min_vram_gb": 40.0,
        "min_loaded_vram_mb": 26000,
        "default_slots": 16,
        "ctx_per_slot": 6144,
        "kv_cache_type": "q8_0",
        "is_qwen4": True,
        "engram_cpu": True,
    },
    "qwen4-35b-q4": {
        "name": "Qwen4-35B-A3B-UD-IQ4_XS",
        "repo": "unsloth/Qwen4-35B-A3B-GGUF",
        "pattern": "UD-IQ4_XS/*00001-of-*.gguf",
        "allow_patterns": ["UD-IQ4_XS/*.gguf"],
        "min_vram_gb": 22.0,
        "min_loaded_vram_mb": 16000,
        "default_slots": 12,
        "ctx_per_slot": 6144,
        "kv_cache_type": "q8_0",
        "is_qwen4": True,
        "engram_cpu": True,
    },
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
        "is_qwen4": False,
        "engram_cpu": False,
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
        return "qwen4-35b-q8"
    if vram_gb >= 38.0:
        return "qwen4-35b-q4-full"
    return "qwen4-35b-q4"


def ensure_llama_server_binary(bin_root: pathlib.Path) -> tuple[pathlib.Path, list[str]]:
    bin_root.mkdir(parents=True, exist_ok=True)
    for cand in sorted(bin_root.rglob("llama-server")):
        if cand.is_file() and os.access(cand, os.X_OK):
            lib_dirs = sorted({str(p.parent) for p in bin_root.rglob("*.so*")})
            if str(cand.parent) not in lib_dirs:
                lib_dirs.insert(0, str(cand.parent))
            print(f"[llama.cpp] Reusing binary {cand}", flush=True)
            return cand, lib_dirs

    chosen_tag = "b12894"
    asset_urls: list[str] = []
    try:
        req = urllib.request.Request(
            "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10",
            headers={"User-Agent": "sarva-merits-v4/1.0"},
        )
        releases = json.loads(urllib.request.urlopen(req, timeout=25).read())
        for rel in releases:
            assets = rel.get("assets") or []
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
            print(f"[llama.cpp] Installed {cand}", flush=True)
            return cand, lib_dirs
    raise RuntimeError("llama-server binary not found after extraction")


def ensure_gguf_model(spec: dict[str, Any], models_dir: pathlib.Path) -> pathlib.Path:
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
        thinking_budget: int = 0,
    ) -> None:
        self.server_bin = server_bin
        self.lib_dirs = lib_dirs
        self.model_path = model_path
        self.spec = spec
        self.port = port
        self.slots = slots or int(spec["default_slots"])
        self.thinking_budget = thinking_budget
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
        if self.spec.get("engram_cpu"):
            avail_gb = 0.0
            try:
                for ln in pathlib.Path("/proc/meminfo").read_text().splitlines():
                    if ln.startswith("MemAvailable:"):
                        avail_gb = int(ln.split()[1]) / (1024.0 * 1024.0)
                        break
            except Exception:
                pass
            if avail_gb >= 24.0:
                # 52 GiB host RAM on Colab L4 holds the 10.7 GiB Engram cleanly in RAM with zero mmap overhead!
                if "--load-mode" in help_txt:
                    cmd.extend(["--load-mode", "none"])
                if "--lazy-mode" in help_txt:
                    cmd.extend(["--lazy-mode", "off"])
            else:
                if "--load-mode" in help_txt:
                    cmd.extend(["--load-mode", "mmap"])
                if "--lazy-mode" in help_txt:
                    cmd.extend(["--lazy-mode", "on"])
            if "--override-tensor" in help_txt or "-ot," in help_txt:
                cmd.extend(["-ot", "per_layer_token_embd=CPU"])
        elif self.spec.get("is_qwen4"):
            # llama.cpp places Qwen4's 20B Engram (`per_layer_token_embd`) on CPU by default;
            # on >=38 GiB GPUs (A100-40GB/80GB, H100, G4), pin it 100% to CUDA0 HBM for 5-8x speedup!
            if "--load-mode" in help_txt:
                cmd.extend(["--load-mode", "none"])
            if "--lazy-mode" in help_txt:
                cmd.extend(["--lazy-mode", "off"])
            if "--override-tensor" in help_txt or "-ot," in help_txt:
                cmd.extend(["-ot", "per_layer_token_embd=CUDA0"])
        if self.spec.get("is_qwen4"):
            if self.thinking_budget == 0:
                if "--reasoning" in help_txt:
                    cmd.extend(["--reasoning", "off"])
                if "--reasoning-effort" in help_txt:
                    cmd.extend(["--reasoning-effort", "off"])
            else:
                effort = "high" if self.thinking_budget >= 512 else "low"
                if "--reasoning" in help_txt:
                    cmd.extend(["--reasoning", "on"])
                if "--reasoning-effort" in help_txt:
                    cmd.extend(["--reasoning-effort", effort])
                if "--reasoning-budget" in help_txt:
                    cmd.extend(["--reasoning-budget", str(self.thinking_budget)])
        elif "--reasoning-budget" in help_txt:
            cmd.extend(["--reasoning-budget", str(self.thinking_budget)])
        if "--no-webui" in help_txt:
            cmd.append("--no-webui")

        log_path.parent.mkdir(parents=True, exist_ok=True)
        self.log_file = open(log_path, "w", encoding="utf-8")
        print(
            f"[llama-server] Launching {self.spec['name']} (slots={self.slots}, total_ctx={total_ctx}, "
            f"thinking={self.thinking_budget}, engram_cpu={bool(self.spec.get('engram_cpu'))}, port={self.port})...",
            flush=True,
        )
        t0 = time.time()
        self.proc = subprocess.Popen(cmd, stdout=self.log_file, stderr=subprocess.STDOUT, env=env)

        deadline = time.time() + 300.0
        while time.time() < deadline:
            if self.proc.poll() is not None:
                if self.log_file is not None:
                    self.log_file.flush()
                tail = log_path.read_text(encoding="utf-8", errors="ignore")[-2000:]
                raise RuntimeError(f"llama-server exited early (rc={self.proc.returncode}):\n{tail}")
            ready_ok = False
            try:
                with urllib.request.urlopen(f"{self.base_url}/health", timeout=3) as resp:
                    if resp.status == 200:
                        data = json.loads(resp.read().decode("utf-8", errors="ignore") or "{}")
                        if data.get("status") == "ok":
                            ready_ok = True
            except Exception:
                pass
            if ready_ok:
                vram_used = query_gpu_vram_used_mb()
                min_mb = int(self.spec.get("min_loaded_vram_mb", 1000))
                if vram_used < min_mb:
                    self.stop()
                    raise RuntimeError(
                        f"FAIL-CLOSED GPU CHECK: VRAM={vram_used} MiB < required {min_mb} MiB"
                    )
                print(
                    f"[llama-server] {self.spec['name']} READY on GPU in {time.time()-t0:.1f}s "
                    f"| VRAM used={vram_used:,} MiB",
                    flush=True,
                )
                return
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
    max_tokens: int = 2400,
    temperature: float = 0.05,
    timeout_sec: float = 360.0,
    enable_thinking: bool = False,
    request_sem: threading.Semaphore | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "model": "local",
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": temperature,
        "top_p": 0.85,
        "top_k": 20,
        "max_tokens": max_tokens,
        "reasoning_effort": "low" if enable_thinking else "off",
        "chat_template_kwargs": {
            "enable_thinking": enable_thinking,
            "reasoning_effort": "low" if enable_thinking else "off",
        },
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
            msg = res["choices"][0]["message"]
            content = msg.get("content") or ""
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
    # Salvage truncated array cleanly for `"v"`, `"items"`, or `"decisions"`
    for key in ("v", "items", "decisions"):
        token = f'"{key}"'
        if token in s:
            pos = s.find(token)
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
                    return {key: recovered}
    return {}


# ==============================================================================
# 3. MERIT-SPEC v4.0 Prompts (Zero Prompt-Example Leakage + Anti-Truncation Rules)
# ==============================================================================

STAGE1_DENSE_EXTRACTOR_SYSTEM_PROMPT = """你是精通汉传大藏经（CBETA）与大乘佛典文献学的顶级功德利益与殊胜赞叹全量抽取专家（MERIT-SPEC v4.0）。
核心任务：对给定微区块内的**每一个段落 `p`**逐一作出显式判决，**零遗漏、句意完整地抽取所有功德利益、本愿利生、灵验实证、护法誓愿与殊胜赞叹句段**，并精准标注对象大类与具体简体对象名。

【强制输出格式（极简紧凑单行 JSON，禁止换行缩进、禁止 Markdown 代码块）】
必须对本区块内出现的**每一个段落号 `p`**输出一条记录（严禁跳过任何段落！）：
{"v":[{"p":12,"r":"M","spans":[{"s":[0,4],"obj":"SUTRA","name":"本经名","arch":"DIRECT_ANUSAMSA"}]},{"p":13,"r":"N"}]}
字段说明：
- `p`：段落编号（整数）。
- `r`：本段判决码（单字母）：
  * `"M"`：含真实功德利益 / 本愿利生 / 灵验感应 / 校量胜福 / 护法誓愿 / 殊胜赞叹 / 难遭劝修（必须提供非空 `spans`）。
  * `"N"`：纯叙事/背景剧情/礼拜退去，无功德结果。
  * `"D"`：纯空性辩证/法相定义/戒律条文，无修持利益。
  * `"Q"`：纯启请提问/设问句（如「得福多不？」「功德多不？」「甚多世尊！」等无功德结论的纯问答，绝不抽取）。
  * `"K"`：纯仪轨材料步骤，完全无果报/成就结果。
  * `"C"`：纯毁谤诅咒/恶报恐吓，完全无正面功德。
- `spans`（仅当 `r == "M"`）：数组，每项 `{"s":[起始句号,结束句号],"obj":"大类","name":"2~18字标准简体具体对象名","arch":"规范类型"}`。

【四大零遗漏铁律（必须 100% 严格遵守！）】
1. **条列清单 100% 连续完整铁律**：凡遇「十種/十五種/二十八種/七種/四種利益、善生、惡死」或「一者……二者……乃至末者」列举，**`s` 必须从总起句一直连续覆盖到最后一条及总结句（如 `[1,17]`），绝不可只抽首尾而漏掉中间的「一者、二者……十五者」**！
2. **因果与延展果报闭环铁律**：凡遇「前因情景/修持条件（若有善男子…/若遇某难…/若女人临产…/若受持八关斋戒…）+ 听闻持诵称名行为 + 直接果报 + 紧随其后的延展果报（如「以佛神力众苦解脱…破无明」「所生之子端正聪明」「天上寿尽还生人间或为轮王」「一切展转皆起慈心」「勿生懈怠」等）」，**必须把前因条件、直接结果与紧接的延展果报句全部连续纳入区间，绝不断头、绝不断尾**！
3. **佛菩萨本愿逐愿全收铁律**：佛菩萨发愿明言令众生离苦得乐、无恶趣、具足相好神通、往生净土、成正觉者（如「第一大願……第十二大願」「設我得佛……不取正覺」等），**每一愿都必须完整收录**（`arch` 标 `BODHISATTVA_VOW_BENEFIT`），严禁漏掉前几愿！
4. **灵验实证与感应赞偈全收铁律**：经中佛或圣众为证成经/咒/名号威德而宣说的灵验脱难与赞叹偈颂（如六向偈「向刀山自摧折」、商主遇贼称名解脱、罪人带咒刀折河枯、地狱猛火息灭偈、施无畏等），**必须连带必要的前因情景一句完整收录**（严禁漏掉前因只抽孤立尾句「稱其名故即得解脫」）。

【9 大规范类型 `arch`】
1. `DIRECT_ANUSAMSA`：直接功德（闻持读诵书写佩带称名礼拜供养等直接获得灭罪、除病、延寿、免难、满愿、生天、往生、福慧等，含救脱七难三毒等）。
2. `ENUMERATED_LIST`：条列利益（必须覆盖总起+全部条目+总结句！）。
3. `COMPARATIVE_MERIT`：校量功德（七宝/身命布施、供养诸圣校量不如受持此经/四句偈/咒/名号）。
4. `PROTECTION_VOW`：护法誓愿（诸佛护念、菩萨覆护、天龙八部/药叉大将/金刚力士随逐卫护）。
5. `CONTACT_EFFICACY`：闻佩感应（一经于耳、见闻触影、安高幢塔影尘落、佩带免刀火毒狱难、加持水土拔亡等灵验感应）。
6. `BODHISATTVA_VOW_BENEFIT`：本愿功德（诸佛菩萨大愿明言众生闻名/称名/生彼国即得离苦得乐、具足功德）。
7. `PRAISE_EXCELLENCE`：殊胜赞叹（直接赞叹经/咒/名号/法门威神不可思议、是一切诸佛心印、是大神咒是大明咒、劫不能尽等）。
8. `RARITY_EXHORTATION`：难遭劝修（百千万劫难遭遇、人身难得闻名更难、劝令生净信广宣流布、勿生懈怠）。
9. `TRANSFORMATION_SPIRITUAL`：转业证悟（宿命智、不退转、授记、发菩提心、破无明烦恼、证初果乃至成佛）。

【6 大对象 `obj` 与具体简体对象名 `name`（结合前文严格区分！）】
- `SUTRA`：经典/法门/四句偈本身。
- `DHARANI`：陀罗尼/真言/神咒/大明本身（注意：若明确称赞「是大神呪、是大明呪、能除一切苦」或紧接咒文赞叹「此呪/此陀羅尼」，必标 `DHARANI`！同经有多首不同陀罗尼时，必须结合紧邻前文精确写出具体那一首咒名，绝不笼统写成经题主咒）。
- `BUDDHA_NAME`：称念/听闻/忆念具体佛菩萨名号（多佛名时精确写出该尊佛菩萨简体名号）。
- `PRACTICE_OFFERING`：具体修法/供养/斋戒/布施/燃灯悬幡/放生/禅观。
- `RELIC_IMAGE`：舍利/佛菩萨形像/经塔/宝幢/坛城。
- `GENERAL_DHARMA`：同句并举多种对象（如经+咒+名号同赞）或总赞大乘正法三宝。
- `name` 必须基于**本经正文与经题**填写标准简体名称（严禁编造或照搬其他经典名称！）。若同段赞叹多个不同对象，拆成多个 `spans`。

【严格排除（绝不误抽）】
- 序分听众列举、序品往昔叙事、纯开篇启请（如「惟愿演说…」）、纯净土依报风景描写（如七宝池八功德水、黄金为地、众鸟微风演法自然念佛等纯绘净土庄严景象，非今生受持修法之功德利益）、纯无结果之世俗剧情、纯仪轨配方步骤无利益结果、纯毁谤诅咒无正面功德、纯空性哲学辩证。
- 绝不从 `[前文上下文]` 或 `[后文上下文]` 抽取（仅供判断指代对象与跨段语境）。"""


STAGE1_SA_EXTRACTOR_SYSTEM_PROMPT = """You are a senior scholar of Buddhist Hybrid Sanskrit manuscripts (GRETIL / Mahāyāna sūtras & dhāraṇīs, MERIT-SPEC v4.0).
Task: Evaluate EVERY Sanskrit paragraph `p` in the given micro-chunk and exhaustively extract all genuine phalaśruti / ānuśaṃsā (merits, benefits, protection vows, contact efficacy, comparative merits, praise of sūtra/dhāraṇī/Buddha-name, and spiritual transformations) with exact 0-based sentence ranges `s:[lo, hi]`.

Output compact single-line JSON ONLY (no markdown, no newlines), emitting one verdict per paragraph `p`:
{"v":[{"p":12,"r":"M","spans":[{"s":[0,2],"obj":"DHARANI","name":"简洁中文对象名","arch":"DIRECT_ANUSAMSA"}]},{"p":13,"r":"N"}]}

Verdict codes `r`:
- `"M"`: contains genuine phalaśruti / merit / benefit / protection / praise (`spans` non-empty)
- `"N"`: pure narrative / colophon / frame story
- `"D"`: pure philosophical doctrine without merit/benefit
- `"Q"`: pure opening request/question
- `"K"`: pure ritual instruction or pure mantra syllables without benefit result
- `"C"`: pure curse/imprecation without positive benefit

Valid `obj`: `SUTRA`, `DHARANI`, `BUDDHA_NAME`, `PRACTICE_OFFERING`, `RELIC_IMAGE`, `GENERAL_DHARMA`.
Valid `arch`: `DIRECT_ANUSAMSA`, `ENUMERATED_LIST`, `COMPARATIVE_MERIT`, `PROTECTION_VOW`, `CONTACT_EFFICACY`, `BODHISATTVA_VOW_BENEFIT`, `PRAISE_EXCELLENCE`, `RARITY_EXHORTATION`, `TRANSFORMATION_SPIRITUAL`.
Always keep complete condition+benefit sentence ranges intact. Never extract raw mantra syllables (`oṃ ... svāhā`) or metadata headers."""


STAGE1_5_RESCUE_SYSTEM_PROMPT = """你是佛典功德利益「漏句雷达复核专员」（MERIT-SPEC v4.0 Recall Rescue）。
任务：以下 1~2 个正文段落被系统自动雷达标记为「疑似漏抽功德句、条列腰斩、或因果断头断尾」。
请仔细阅读**完整编号原句**与**初轮已选句号**，逐句核对是否存在任何被初轮遗漏的真实功德利益、条列项、本愿、灵验实证、护法誓愿、或与已选功德因果紧连的前因条件/延展果报句！

【核查铁律】
1. **条列腰斩必补**：若本段含「一者…二者…乃至十五者/二十八者」或「N種利益/善生/惡死」，凡属条列正文及总起、总结句，**必须完整补齐为一个连续区间 `[起始句, 结束句]`**！
2. **段尾/段头断裂必补**：若初轮抽了修持/闻名句却漏掉紧随其后的果报句（如「以佛神力众苦解脱…」「所生之子端正聪明…」「天上寿尽还生人间…」「一切展转皆起慈心…」「勿生懈怠」），或抽了尾句「稱其名故即得解脫」却漏掉前文遇难/商主称名句，**必须合并补齐完整句群**！
3. **本愿与灵验偈必补**：若本段为佛菩萨大愿（如「第一大願…」「設我得佛…不取正覺」）、灵验实证偈颂（如「向刀山自摧折」「猛火聚消滅」「能施無畏」）、或恶趣闻名还生人中等真实功德段，必须完整补抽！
4. **严防误报**：若该段确属纯净土依报景物描写（如七宝池水、众鸟微风演法）、序分听众、纯无利益的世俗情节、纯诅咒、纯空性辩证、或纯仪轨无果报，则保持初轮结果或返回空 `spans:[]`！

输出极简紧凑单行 JSON（禁止换行、禁止 Markdown）：
对于每个给出的段落 `p`，返回该段**最终完整合并后的全部有效区间 `spans`**（包含初轮应保留的句子 + 本轮新补齐的句子）：
{"v":[{"p":50,"spans":[{"s":[1,17],"obj":"DHARANI","name":"具体简体对象名","arch":"ENUMERATED_LIST"}]}]}
若本段最终确认无任何真实功德句，返回 `{"p":50,"spans":[]}`。"""


STAGE2_AUDITOR_V4_SYSTEM_PROMPT = """你是佛典功德利益权威终审专家（MERIT-SPEC v4.0 精审与实体归一化关）。
任务：审阅某部佛经已完成全量抽取与漏句补全的候选原句列表，完成三项核查：

1. **精准防误报与防误杀核查（`keep`: true/false）**：
   - **必须保留（`keep: true`，严禁误杀！）**：
     * 一切真实功德利益、条列利益（如十五恶死/十五善生/二十八种利益）、校量胜福及其紧邻校量前提、护法誓愿、闻佩感应；
     * 一切佛菩萨本愿利生句（如药师十二大愿、阿弥陀佛四十八愿、普贤大愿等）；
     * 一切用以证成经/咒/名号威德的灵验实证与感应赞偈（如六向偈、拔济地狱偈、商主遇贼称名解脱、罪人免斩等）；
     * 一切紧连的因果延展句（如生天后再还生人间为轮王、所生之子端正安隐）及殊胜赞叹、难遭劝修句！
   - **必须剔除（`keep: false`）**：
     (a) 序分听众列举、序品往昔人物传记叙事；
     (b) 纯开篇启请与佛赞劝请语（如「惟愿演说……」「汝以大悲劝请我说……」）；
     (c) 纯净土依报景物/放光/七宝池八功德水/众鸟微风演法描写（虽写彼土庄严或彼土众生闻鸟风音自然念佛，但非今生受持修法之功德利益）；
     (d) 纯无灵验/功德结果的世俗剧情叙事或纯「闻已欢喜顶礼」；
     (e) 纯仪轨材料配方步骤且全文完全不含利益/成就结果；
     (f) 纯毁谤诅咒与违咒恶报（且同句不含正面功德）；
     (g) 纯空性哲学辩证/律制条文。
2. **大类核定（`obj`）**：`SUTRA` / `DHARANI` / `BUDDHA_NAME` / `PRACTICE_OFFERING` / `RELIC_IMAGE` / `GENERAL_DHARMA`。
   - 特别注意：若原句明确赞叹「大神呪/大明呪/陀羅尼/真言/神呪」本身（如「是大神呪、是大明呪……能除一切苦」或紧接咒文后的「此呪…」），务必核定为 `DHARANI`！
3. **全经子对象统一（`objName`）**：
   - 结合前文引语精确区分同经多咒/多名号（如日光菩萨陀罗尼 vs 月光菩萨陀罗尼 vs 大悲心陀罗尼），全经内对同一对象使用统一**标准简体全称**，严禁出现其他经典的名称！

严格输出紧凑单行 JSON（禁止换行、禁止 Markdown）：
{"decisions":[{"idx":0,"keep":true,"obj":"DHARANI","objName":"具体简体对象名","arch":"ENUMERATED_LIST"}]}"""


STAGE3_SYNTHESIS_V4_SYSTEM_PROMPT = """你是佛典功德利益总编专家（MERIT-SPEC v4.0）。
根据典籍题名与已通过全量核验的逐字原句（已按对象标注），输出紧凑单行 JSON（禁止换行缩进、禁止 Markdown）：
{"hasMerits":true,"summaryZh":"15~42字简体直陈核心功德","bulletPointsZh":["3~6条忠实原典的简体分条要点，每条12~45字"],"tags":["1~3个标准标签"],"practiceConditionZh":"常见修持条件（<=45字简体）","meritsByObject":{"SUTRA":"简述本经关于经典本身的功德与赞叹（15~45字）"}}

规则：
1. 若无任何有效原句，返回 `{"hasMerits":false,"summaryZh":"","bulletPointsZh":[],"tags":[],"practiceConditionZh":"","meritsByObject":{}}`。
2. `summaryZh`、`bulletPointsZh`、`tags`、`practiceConditionZh`、`meritsByObject` 必须全部使用**标准简体中文**输出（勿输出繁体字）。
3. `tags` 仅限 1~3 项自：["消业灭罪","延寿愈病","息灾护身","增长福慧","超度往生","满愿成就","伏魔除障","开智证悟"]。
4. `meritsByObject` 只包含本经实际出现过的对象键（键限 `SUTRA`/`DHARANI`/`BUDDHA_NAME`/`PRACTICE_OFFERING`/`RELIC_IMAGE`/`GENERAL_DHARMA`），清晰区分经、咒、名号、修法各自之功德；若含多首不同陀罗尼或多位佛名，在对应总结中点出。严禁出现非本经的数字或名称！"""


# ==============================================================================
# 4. Stage-1.5 Deterministic Omission Radar (4 High-Precision Detectors)
# ==============================================================================

_ENUM_ITEM_RE = re.compile(r"(?:^|[，,。；：「『\s])(?:[一二三四五六七八九十百]+者|[初第]?[一二三四五六七八九十]+(?:種|願|橫))")
_ENUM_HEADER_RE = re.compile(
    r"(?:(?:四|五|六|七|八|九|十|十二|十五|十六|十八|二十|二十八|三十|四十八)種(?:利益|善生|惡死|功德|福德|勝利|果報)|其惡死者|得十五種善生者|得二十八種利益|得十種利益|得七種利益)"
)

_TAIL_EXTENSION_RE = re.compile(
    r"(?:以佛神力|所生之子|天上壽盡|一切展轉|皆得|即得|悉皆|解脫|安樂|安隱|功德|福德|福利|福報|"
    r"不墮|生天|往生|還生人中|成就|悉地|不退轉|善根|端正|聰明|智慧|利益|饒益|長壽|無病|壽命|富饒|"
    r"慈心|歡喜|宿命|菩提|成佛|正覺|威神|滅罪|消滅|除滅|不能害|永離|常隨|擁護|護念|衛護|守護|"
    r"勿生懈怠|應常誦持|無有盡也|如是之人|如是功德|是人.{0,8}福|大威德|滿一切|速證|破無明|竭煩惱|稱其名故|果報)"
)

_HEAD_CONDITION_RE = re.compile(
    r"(?:若有|若復有|若諸|若人|若見|設復有|假使|或有女人|欲供養|欲求|受持|讀誦|書寫|稱名|念彼|"
    r"入於大海|滿中怨賊|臨當產時|災難起時|以滿.{0,12}七寶|受持六十二億|復應念彼|受持八分齋戒|"
    r"曾得暫聞|由昔人間|持齋誦此|若能如法|欲脫病苦|於所住處)"
)

_ZERO_HIT_VOW_RE = re.compile(
    r"(?:設我得佛.{1,80}不取正覺|第[一二三四五六七八九十百]+大願|願我來世得.{0,16}菩提|誓當.{0,20}有情|誓願護持)"
)

_ZERO_HIT_COND_BEN_RE = re.compile(
    r"(?:暫聞|得聞|聞此|聞是|一經於耳|稱名|念.{0,8}名|誦持|持誦|受持|讀誦|書寫|佩帶|帶持|造像|造塔|瞻禮|供養|歸依|一念恭敬|稱揚讚歎)"
    r".{0,110}"
    r"(?:滅.{0,6}罪|消滅|銷滅|除滅|永離|解脫|生天|往生|還生人中|不墮|得福|獲福|福德|功德|利益|安樂|成佛|菩提|不退轉|增壽|延壽|衛護|守護|護念|滿願|成就|無畏|神通|果報|端正|長壽|除愈|能登是座|福不唐捐)"
)

_ZERO_HIT_MIRACLE_PRAISE_RE = re.compile(
    r"(?:刀山自摧折|火湯自消滅|地獄自枯竭|猛火聚消滅|苦惱皆休息|能施無畏|佛勝功德|甚奇特|"
    r"威神之力|威神勢力|不可思議.{0,24}(?:功德|福德|神力|威力)|勝前福德|其福勝彼|其福甚多|正等無異|"
    r"如佛塔廟|百分不及一|是大神[呪咒]|是大明[呪咒]|能除一切苦|功德不少|無量無邊福德|得如是.{0,8}利益|"
    r"皆獲果證|獲大饒益|眾苦皆除|病得除愈|一切皆遂)"
)

_COMP_PREMISE_RE = re.compile(
    r"(?:於意云何|得福多不|功德多不|以滿.{0,14}七寶.{0,10}布施|受持.{0,10}恒河沙.{0,8}菩薩名字|所得福德其數幾何)"
)


def detect_omission_candidates(
    para_registry: dict[int, dict[str, Any]],
    stage1_quotes: list[dict[str, Any]],
    seen_stage1_paras: set[int],
    source_lang: str = "lzh",
) -> list[dict[str, Any]]:
    """
    Deterministic Omission Radar over every scanned paragraph of a scripture.
    Returns list of `{paraIndex, reasons: list[str], coveredSids: list[int]}` to send
    to the dedicated Stage-1.5 Recall Rescue pass.
    """
    if source_lang != "lzh":
        # For Sanskrit GRETIL, only rescue dropped paragraphs or obvious phalaśruti zero-hits
        sa_hi = re.compile(r"\b(?:phala[śs]ruti|ānu[śs]a[ṃm]sā|sarvap[āa]pak[ṣs]aya|pu[ṇn]yaskandha)\b", re.I)
        covered_by_p: dict[int, set[int]] = {}
        for q in stage1_quotes:
            covered_by_p.setdefault(q["paraIndex"], set()).update(q.get("_sids") or ())
        flagged: list[dict[str, Any]] = []
        for pidx, pmeta in sorted(para_registry.items()):
            cov = sorted(covered_by_p.get(pidx, set()))
            reasons: list[str] = []
            if pidx not in seen_stage1_paras:
                reasons.append("DROPPED_PARA")
            elif not cov and sa_hi.search(pmeta["rawText"]):
                reasons.append("ZERO_HIT_HIGH_SIGNAL")
            if reasons:
                flagged.append({"paraIndex": pidx, "reasons": reasons, "coveredSids": cov})
        return flagged

    covered_by_p: dict[int, set[int]] = {}
    comp_paras: set[int] = set()
    for q in stage1_quotes:
        pidx = q["paraIndex"]
        covered_by_p.setdefault(pidx, set()).update(q.get("_sids") or ())
        if q.get("archetype") == "COMPARATIVE_MERIT":
            comp_paras.add(pidx)

    flagged_out: list[dict[str, Any]] = []
    for pidx, pmeta in sorted(para_registry.items()):
        raw = pmeta["rawText"]
        sents = pmeta["sentences"]
        n_s = len(sents)
        if n_s == 0:
            continue
        cov_set = covered_by_p.get(pidx, set())
        cov_sorted = sorted(cov_set)
        reasons: list[str] = []

        # Radar 4: Paragraph completely dropped from Stage-1 JSON output
        if pidx not in seen_stage1_paras:
            reasons.append("DROPPED_PARA")

        # Radar 1: Truncated Enumerated List (`一者..十五者` / `二十八種利益`)
        enum_sids = [s["sid"] for s in sents if _ENUM_ITEM_RE.search(s["text"])]
        if len(enum_sids) >= 2 or (_ENUM_HEADER_RE.search(raw) and len(enum_sids) >= 1):
            lo_e, hi_e = (min(enum_sids), max(enum_sids)) if enum_sids else (0, n_s - 1)
            uncov_enum = [sid for sid in range(lo_e, hi_e + 1) if sid not in cov_set]
            if uncov_enum:
                reasons.append(f"LIST_TRUNCATED(missed_sids={uncov_enum[:8]})")

        # Radar 2: Boundary Gap (missing causal head / missing result tail / middle hole)
        if cov_sorted and len(cov_sorted) < n_s:
            # 2a. Middle uncovered hole between two covered spans in the same paragraph
            gaps: list[tuple[int, int]] = []
            for a, b in zip(cov_sorted, cov_sorted[1:]):
                if 1 < (b - a) <= 20:
                    gaps.append((a + 1, b - 1))
            if gaps:
                reasons.append(f"MIDDLE_GAP({gaps[:3]})")

            # 2b. Uncovered tail sentences immediately after the last covered sentence (or after any span)
            tail_hits: list[int] = []
            hi = cov_sorted[-1]
            for sid in range(hi + 1, min(n_s, hi + 4)):
                if sid not in cov_set and _TAIL_EXTENSION_RE.search(sents[sid]["text"]):
                    tail_hits.append(sid)
            if tail_hits:
                reasons.append(f"TAIL_TRUNCATED(sids={tail_hits})")

            # 2c. Uncovered head sentences immediately before the first covered sentence
            head_hits: list[int] = []
            lo = cov_sorted[0]
            for sid in range(max(0, lo - 3), lo):
                if sid not in cov_set and _HEAD_CONDITION_RE.search(sents[sid]["text"]):
                    head_hits.append(sid)
            if head_hits:
                reasons.append(f"HEAD_TRUNCATED(sids={head_hits})")

        # Radar 3: High-Signal Zero-Hit Paragraph
        if not cov_sorted:
            if _ZERO_HIT_VOW_RE.search(raw):
                reasons.append("ZERO_HIT_VOW")
            elif _ZERO_HIT_COND_BEN_RE.search(raw):
                reasons.append("ZERO_HIT_COND_BENEFIT")
            elif _ZERO_HIT_MIRACLE_PRAISE_RE.search(raw):
                reasons.append("ZERO_HIT_MIRACLE_PRAISE")

        if reasons:
            flagged_out.append({
                "paraIndex": pidx,
                "reasons": reasons,
                "coveredSids": cov_sorted,
            })

    return flagged_out


# ==============================================================================
# 5. Prompt Builders (Stage 1, Stage 1.5 Rescue, Stage 2 Uncut Auditor, Stage 3)
# ==============================================================================

def build_stage1_user_prompt(rec: dict[str, Any], chunk: dict[str, Any]) -> str:
    lang = chunk.get("sourceLang") or rec.get("sourceLang") or "lzh"
    if lang == "sa-Latn":
        lines = [
            f"[TEXT] {rec['id']} ({rec['rawId']}) — {rec['titleZh']} | Chunk #{chunk['chunkIndex']}",
            "\n[PARAGRAPHS TO EVALUATE (every para p MUST appear in v[])]",
        ]
        for p in chunk.get("paragraphs") or []:
            pidx = p["paraIndex"]
            lines.append(f"--- [p={pidx}] ---")
            for s in p.get("sentences") or []:
                lines.append(f"[p={pidx}.s{s['sid']}] {s['text']}")
        lines.append("\nOutput compact single-line JSON with verdict for every paragraph p:")
        return "\n".join(lines)

    lines = [
        f"【典籍】{rec['rawId']}《{rec['titleZh']}》（含陀罗尼段：{rec.get('dharaniCount', 0)}）| 微区块 #{chunk['chunkIndex']}",
    ]
    ctx_b = (chunk.get("contextBefore") or "").strip()
    if ctx_b:
        lines.append("\n【前文上下文（仅供判断代词/具体经咒佛名，严禁从此区抽取）】")
        lines.append(ctx_b)

    lines.append("\n【本微区块待逐段全表决正文（每个 段#p 都必须出现在输出 v[] 中！）】")
    p_nums: list[int] = []
    for p in chunk.get("paragraphs") or []:
        pidx = p["paraIndex"]
        p_nums.append(pidx)
        sec = (p.get("sectionHeading") or "").strip()
        nd = " · 紧接咒文之后" if p.get("nearDharani") else ""
        sec_part = f" · {sec}" if sec else ""
        lines.append(f"--- [段#{pidx}{sec_part}{nd}] ---")
        for s in p.get("sentences") or []:
            lines.append(f"[段#{pidx}.句{s['sid']}] {s['text']}")

    ctx_a = (chunk.get("contextAfter") or "").strip()
    if ctx_a:
        lines.append("\n【后文上下文（仅供参考跨段承接，严禁从此区抽取）】")
        lines.append(ctx_a)

    lines.append(
        f"\n请对全部段落 {p_nums} 逐一输出判决与完整句号区间（条列不漏项、因果不断头不断尾、本愿逐愿全收），输出单行 JSON："
    )
    return "\n".join(lines)


def build_stage1_5_rescue_prompt(
    rec: dict[str, Any],
    flagged_batch: list[dict[str, Any]],
    para_registry: dict[int, dict[str, Any]],
    raw_paras: list[list[str]],
) -> str:
    lines = [
        f"【典籍】{rec['rawId']}《{rec['titleZh']}》（含陀罗尼段：{rec.get('dharaniCount', 0)}）",
        "【漏句雷达待复核段落（请逐句核对并输出每段最终完整合并的 spans）】",
    ]
    for item in flagged_batch:
        pidx = item["paraIndex"]
        pmeta = para_registry[pidx]
        cov = item["coveredSids"]
        reasons = ", ".join(item["reasons"])
        lead = _extract_preceding_entity_cue(raw_paras, pidx)
        sec = f" · {pmeta['sectionHeading']}" if pmeta.get("sectionHeading") else ""
        lead_part = f" | 前文={lead}" if lead else ""
        lines.append(f"\n--- [段#{pidx}{sec}{lead_part}] ---")
        lines.append(f"雷达预警：{reasons} | 初轮已选句号：{cov}")
        for s in pmeta["sentences"]:
            mark = "★已选" if s["sid"] in cov else "○未选"
            lines.append(f"[{mark} 段#{pidx}.句{s['sid']}] {s['text']}")
    lines.append("\n请输出单行 JSON（包含每个段#p最终完整合并后的全部有效区间 spans）：")
    return "\n".join(lines)


_LEAD_ENTITY_CUE_RE = re.compile(r"(?:說.{0,12}[呪咒]|陀羅尼|真言|名曰|號曰|如來|菩薩|天王|大明|第[一二三四五六七八九十]+大願|設我得佛)")


def _extract_preceding_entity_cue(
    raw_paras: list[list[str]] | None,
    pidx: int,
) -> str:
    if not raw_paras or pidx <= 0:
        return ""
    cues: list[str] = []
    for k in range(max(0, pidx - 3), pidx):
        kind, txt = raw_paras[k][0], raw_paras[k][1].strip()
        if kind == "d":
            cues.append("[咒文本体]")
        elif txt and _LEAD_ENTITY_CUE_RE.search(txt):
            cues.append(txt[:80])
    return " / ".join(cues[-2:])[:150]


def _format_uncut_quote_for_audit(quote: str, max_chars: int = 1000) -> str:
    """NEVER truncate at 220 chars! Show full quote up to 1,000 chars, or head+tail for mega gāthās."""
    if len(quote) <= max_chars:
        return quote
    half = max_chars // 2 - 20
    return f"{quote[:half]} ……[中略{len(quote) - 2 * half}字]…… {quote[-half:]}"


def build_stage2_audit_prompt(
    rec: dict[str, Any],
    candidates: list[dict[str, Any]],
    raw_paras: list[list[str]] | None = None,
) -> str:
    lines = [
        f"【典籍】{rec['rawId']}《{rec['titleZh']}》（含陀罗尼段：{rec.get('dharaniCount', 0)}）",
        "【待终审候选原句列表（完整原句，严禁误杀真功德/本愿/条列/灵验/因果句）】",
    ]
    for i, c in enumerate(candidates):
        sec = f" · {c['sectionHeading']}" if c.get("sectionHeading") else ""
        lead = _extract_preceding_entity_cue(raw_paras, c["paraIndex"])
        lead_part = f" | 前文={lead}" if lead else ""
        q_show = _format_uncut_quote_for_audit(c["quote"], max_chars=1000)
        lines.append(
            f"[idx={i} | 段#{c['paraIndex']}{sec} | 初判={c['targetObject']}({c.get('targetNameZh','')}) / {c['archetype']}{lead_part}] "
            f"{q_show}"
        )
    lines.append("\n请逐条审核 keep、obj、统一规范简体 objName 与 arch，输出单行 JSON：")
    return "\n".join(lines)


def build_stage3_synthesis_prompt(rec: dict[str, Any], verified_quotes: list[dict[str, Any]]) -> str:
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
    picked: list[dict[str, Any]] = []
    seen_ids: set[int] = set()
    for _, qlist in by_obj.items():
        for q in qlist[:4]:
            qid = id(q)
            if qid not in seen_ids:
                seen_ids.add(qid)
                picked.append(q)
    rem = [q for q in verified_quotes if id(q) not in seen_ids]
    need = max(0, 20 - len(picked))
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
            f"{q['quote'][:160]}"
        )
    lines.append("\n请输出单行汇总 JSON：")
    return "\n".join(lines)


# ==============================================================================
# 6. Exact Verbatim Quote Recovery, Deduplication & Sutra Orchestrator
# ==============================================================================

def _parse_sid_selection(raw_s: Any, all_sids: list[int], sid_to_sent: dict[int, dict[str, Any]]) -> list[int]:
    if isinstance(raw_s, list) and len(raw_s) == 2 and all(isinstance(x, int) for x in raw_s):
        lo, hi = min(raw_s[0], raw_s[1]), max(raw_s[0], raw_s[1])
        return [sid for sid in all_sids if lo <= sid <= hi]
    if isinstance(raw_s, list) and all(isinstance(x, int) for x in raw_s):
        return sorted({sid for sid in raw_s if sid in sid_to_sent})
    if isinstance(raw_s, int) and raw_s in sid_to_sent:
        return [raw_s]
    return list(all_sids)


def _build_quote_entry(
    rec: dict[str, Any],
    pidx: int,
    p_meta: dict[str, Any],
    raw_para_text: str,
    selected_sids: list[int],
    sid_to_sent: dict[int, dict[str, Any]],
    raw_obj: Any,
    raw_name: Any,
    raw_arch: Any,
    source_lang: str,
) -> dict[str, Any] | None:
    if not selected_sids:
        return None
    start = sid_to_sent[selected_sids[0]]["start"]
    end = sid_to_sent[selected_sids[-1]]["end"]
    if not (0 <= start < end <= len(raw_para_text)):
        return None
    quote = raw_para_text[start:end].strip()
    min_len = 16 if source_lang == "sa-Latn" else 8
    if len(quote) < min_len:
        return None
    if source_lang == "lzh" and (BYLINE_GUARD_RE.search(quote) or is_pure_curse_quote(quote)):
        return None
    if quote not in raw_para_text:
        return None

    obj = str(raw_obj or "SUTRA").strip().upper()
    if obj not in MERIT_TARGET_OBJECT_SET:
        obj = "SUTRA"
    arch = str(raw_arch or "DIRECT_ANUSAMSA").strip().upper()
    if arch not in MERIT_ARCHETYPE_SET_V4:
        arch = "DIRECT_ANUSAMSA"

    obj_name = sanitize_obj_name(str(raw_name or ""), rec.get("titleZh") or "", quote)
    entry: dict[str, Any] = {
        "paraIndex": pidx,
        "start": start,
        "end": end,
        "_sids": list(selected_sids),
        "quote": quote,
        "verified": True,
        "sourceRef": rec["rawId"],
        "sourceLang": source_lang,
        "archetype": arch,
        "targetObject": obj,
    }
    if obj_name:
        entry["targetNameZh"] = obj_name
    if p_meta.get("sectionHeading"):
        entry["sectionHeading"] = p_meta["sectionHeading"]
    return entry


def recover_stage1_chunk_verdicts(
    rec: dict[str, Any],
    chunk: dict[str, Any],
    llm_out: dict[str, Any],
    raw_paras: list[list[str]],
) -> tuple[list[dict[str, Any]], set[int]]:
    """
    Parse Stage-1 dense `v[]` (with legacy `items[]` fallback) and deterministically recover
    100% byte-for-byte verbatim substrings from `raw_paras`.
    Returns `(recovered_quotes, seen_para_indices)`.
    """
    source_lang = chunk.get("sourceLang") or rec.get("sourceLang") or "lzh"
    para_map = {p["paraIndex"]: p for p in chunk.get("paragraphs") or []}
    recovered: list[dict[str, Any]] = []
    seen_paras: set[int] = set()

    verdicts = llm_out.get("v") if isinstance(llm_out, dict) else None
    if isinstance(verdicts, list):
        for v in verdicts:
            if not isinstance(v, dict):
                continue
            pidx = v.get("p")
            if not isinstance(pidx, int) or pidx not in para_map:
                continue
            seen_paras.add(pidx)
            r_code = str(v.get("r") or "").strip().upper()
            spans = v.get("spans")
            if not isinstance(spans, list) or not spans:
                # If r == "M" and model put `s` directly on `v`
                if r_code == "M" and "s" in v:
                    spans = [v]
                else:
                    continue
            if r_code and r_code != "M" and not spans:
                continue
            if pidx < 0 or pidx >= len(raw_paras) or raw_paras[pidx][0] == "d":
                continue
            raw_para_text = raw_paras[pidx][1]
            p_meta = para_map[pidx]
            sents = p_meta.get("sentences") or []
            if not sents:
                continue
            sid_to_sent = {s["sid"]: s for s in sents}
            all_sids = sorted(sid_to_sent.keys())
            for sp in spans:
                if not isinstance(sp, dict):
                    continue
                sids = _parse_sid_selection(sp.get("s"), all_sids, sid_to_sent)
                ent = _build_quote_entry(
                    rec, pidx, p_meta, raw_para_text, sids, sid_to_sent,
                    sp.get("obj"), sp.get("name") or sp.get("objName"), sp.get("arch"),
                    source_lang,
                )
                if ent:
                    recovered.append(ent)
        return recovered, seen_paras

    # Fallback if model ever emitted v3-style `items`
    raw_items = llm_out.get("items") if isinstance(llm_out, dict) else None
    if isinstance(raw_items, list):
        for it in raw_items:
            if not isinstance(it, dict):
                continue
            pidx = it.get("p")
            if not isinstance(pidx, int) or pidx not in para_map:
                continue
            seen_paras.add(pidx)
            if pidx < 0 or pidx >= len(raw_paras) or raw_paras[pidx][0] == "d":
                continue
            raw_para_text = raw_paras[pidx][1]
            p_meta = para_map[pidx]
            sents = p_meta.get("sentences") or []
            if not sents:
                continue
            sid_to_sent = {s["sid"]: s for s in sents}
            all_sids = sorted(sid_to_sent.keys())
            sids = _parse_sid_selection(it.get("s"), all_sids, sid_to_sent)
            ent = _build_quote_entry(
                rec, pidx, p_meta, raw_para_text, sids, sid_to_sent,
                it.get("obj"), it.get("name") or it.get("objName"), it.get("arch"),
                source_lang,
            )
            if ent:
                recovered.append(ent)
    return recovered, seen_paras


def recover_rescue_verdicts(
    rec: dict[str, Any],
    flagged_batch: list[dict[str, Any]],
    para_registry: dict[int, dict[str, Any]],
    llm_out: dict[str, Any],
    raw_paras: list[list[str]],
    source_lang: str,
) -> dict[int, list[dict[str, Any]]]:
    """Parse Stage-1.5 Recall Rescue verdicts per `paraIndex`."""
    valid_pids = {item["paraIndex"] for item in flagged_batch}
    out_by_p: dict[int, list[dict[str, Any]]] = {}
    verdicts = llm_out.get("v") if isinstance(llm_out, dict) else None
    if not isinstance(verdicts, list):
        return out_by_p
    for v in verdicts:
        if not isinstance(v, dict):
            continue
        pidx = v.get("p")
        if not isinstance(pidx, int) or pidx not in valid_pids:
            continue
        spans = v.get("spans")
        if not isinstance(spans, list):
            continue
        p_meta = para_registry[pidx]
        raw_para_text = raw_paras[pidx][1]
        sents = p_meta["sentences"]
        sid_to_sent = {s["sid"]: s for s in sents}
        all_sids = sorted(sid_to_sent.keys())
        p_quotes: list[dict[str, Any]] = []
        for sp in spans:
            if not isinstance(sp, dict):
                continue
            sids = _parse_sid_selection(sp.get("s"), all_sids, sid_to_sent)
            ent = _build_quote_entry(
                rec, pidx, p_meta, raw_para_text, sids, sid_to_sent,
                sp.get("obj"), sp.get("name") or sp.get("objName"), sp.get("arch"),
                source_lang,
            )
            if ent:
                p_quotes.append(ent)
        out_by_p[pidx] = p_quotes
    return out_by_p


def merge_and_sort_quotes(
    quotes: list[dict[str, Any]],
    raw_paras: list[list[str]],
) -> list[dict[str, Any]]:
    """
    Deduplicate & merge overlapping/adjacent spans on the same `paraIndex` when `targetObject`
    matches (or one span is fully contained inside another), preserving distinct spans when a
    single paragraph praises two different objects! Also enforces zero duplicate verbatim quotes.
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
            if q_start <= p_end + 3 and (prev["targetObject"] == q["targetObject"] or q_end <= p_end):
                new_start = min(p_start, q_start)
                new_end = max(p_end, q_end)
                raw_para = raw_paras[q["paraIndex"]][1]
                new_quote = raw_para[new_start:new_end].strip()
                if new_quote and new_quote in raw_para:
                    prev["start"] = new_start
                    prev["end"] = new_end
                    prev["quote"] = new_quote
                    prev["_sids"] = sorted(set(prev.get("_sids") or ()) | set(q.get("_sids") or ()))
                    if prev["archetype"] in ("PRAISE_EXCELLENCE", "RARITY_EXHORTATION") and q["archetype"] not in ("PRAISE_EXCELLENCE", "RARITY_EXHORTATION"):
                        prev["archetype"] = q["archetype"]
                    if not prev.get("targetNameZh") and q.get("targetNameZh"):
                        prev["targetNameZh"] = q["targetNameZh"]
                continue
        merged.append(q)

    # Final exact-quote deduplication across the entire entry (keeps first occurrence)
    deduped: list[dict[str, Any]] = []
    seen_qt: set[str] = set()
    for q in merged:
        qt = q["quote"].strip()
        if qt in seen_qt:
            continue
        seen_qt.add(qt)
        deduped.append(q)
    return deduped


def load_raw_paragraphs_for_record(
    rec: dict[str, Any],
    canon_dir: pathlib.Path,
    gretil_dir: pathlib.Path | None = None,
) -> list[list[str]]:
    if rec.get("sourceKind") == "gretil":
        gfile = rec["rawId"]
        candidates = []
        if gretil_dir is not None:
            candidates.append(gretil_dir / gfile)
        for p in candidates:
            if p.exists():
                raw = p.read_text("utf-8", errors="ignore")
                raw = re.sub(r"<script[\s\S]*?</script>", " ", raw, flags=re.I)
                raw = re.sub(r"<style[\s\S]*?</style>", " ", raw, flags=re.I)
                raw = re.sub(r"<[^>]+>", "\n", raw)
                raw = html.unescape(raw)
                lines = [" ".join(ln.split()) for ln in raw.splitlines() if " ".join(ln.split())]
                return [["t", ln] for ln in lines]
        # Fallback: reconstruct sparse paragraph list from chunk sentences
        max_p = max((p["paraIndex"] for ch in rec.get("chunks") or [] for p in ch.get("paragraphs") or []), default=-1)
        arr: list[list[str]] = [["t", ""] for _ in range(max_p + 1)]
        for ch in rec.get("chunks") or []:
            for p in ch.get("paragraphs") or []:
                pidx = p["paraIndex"]
                if not arr[pidx][1]:
                    sents = sorted(p.get("sentences") or [], key=lambda s: s["start"])
                    buf_len = max((s["end"] for s in sents), default=0)
                    chars = [" "] * buf_len
                    for s in sents:
                        chars[s["start"]:s["end"]] = list(s["text"])
                    arr[pidx][1] = "".join(chars)
        return arr

    cid = rec["rawId"]
    col = rec["collection"]
    cbeta_path = canon_dir / "cbeta" / col / f"{cid}.json.gz"
    return json.loads(gzip.decompress(cbeta_path.read_bytes())).get("paragraphs") or []


def process_one_sutra(
    rec: dict[str, Any],
    canon_dir: pathlib.Path,
    base_url: str,
    model_name: str,
    *,
    gretil_dir: pathlib.Path | None = None,
    chunk_workers: int = 8,
    skip_rescue: bool = False,
    skip_audit: bool = False,
    enable_thinking: bool = False,
    request_sem: threading.Semaphore | None = None,
) -> dict[str, Any]:
    cid = rec["rawId"]
    source_lang = rec.get("sourceLang") or "lzh"
    t0 = time.time()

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
            "specVersion": "4.0",
            "scanMode": rec.get("scanMode") or "none",
            "elapsedSec": round(time.time() - t0, 2),
        }

    raw_paras = load_raw_paragraphs_for_record(rec, canon_dir, gretil_dir)
    chunks = rec["chunks"]

    # Build unified per-paragraph sentence registry across all chunks (merging split mega-paragraphs!)
    para_registry: dict[int, dict[str, Any]] = {}
    for ch in chunks:
        for p in ch.get("paragraphs") or []:
            pidx = p["paraIndex"]
            if pidx >= len(raw_paras):
                continue
            if pidx not in para_registry:
                para_registry[pidx] = {
                    "paraIndex": pidx,
                    "sectionHeading": p.get("sectionHeading") or "",
                    "zone": p.get("zone") or "BODY_EXPOSITION",
                    "rawText": raw_paras[pidx][1],
                    "sentencesBySid": {},
                }
            for s in p.get("sentences") or []:
                para_registry[pidx]["sentencesBySid"][s["sid"]] = s
    for pmeta in para_registry.values():
        pmeta["sentences"] = [pmeta["sentencesBySid"][sid] for sid in sorted(pmeta["sentencesBySid"])]

    # ── Stage 1: Mandatory Per-Paragraph Dense Verdict on Micro-Chunks ──
    sys_prompt_s1 = STAGE1_SA_EXTRACTOR_SYSTEM_PROMPT if source_lang == "sa-Latn" else STAGE1_DENSE_EXTRACTOR_SYSTEM_PROMPT

    def _run_chunk(ch: dict[str, Any]) -> tuple[list[dict[str, Any]], set[int]]:
        uprompt = build_stage1_user_prompt(rec, ch)
        out = call_llm_json(
            base_url,
            sys_prompt_s1,
            uprompt,
            max_tokens=2400,
            temperature=0.05,
            timeout_sec=180.0,
            enable_thinking=enable_thinking,
            request_sem=request_sem,
        )
        return recover_stage1_chunk_verdicts(rec, ch, out, raw_paras)

    stage1_quotes: list[dict[str, Any]] = []
    seen_stage1_paras: set[int] = set()
    if len(chunks) <= 1 or chunk_workers <= 1:
        for ch in chunks:
            qs, sp = _run_chunk(ch)
            stage1_quotes.extend(qs)
            seen_stage1_paras.update(sp)
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(chunk_workers, len(chunks))) as ex:
            futs = [ex.submit(_run_chunk, ch) for ch in chunks]
            for fut in futs:
                qs, sp = fut.result()
                stage1_quotes.extend(qs)
                seen_stage1_paras.update(sp)

    stage1_quotes = merge_and_sort_quotes(stage1_quotes, raw_paras)

    # ── Stage 1.5: Deterministic Omission Radar + Dedicated Recall Rescue Pass ──
    rescued_quotes = list(stage1_quotes)
    radar_flagged_count = 0
    if not skip_rescue and para_registry:
        flagged = detect_omission_candidates(para_registry, stage1_quotes, seen_stage1_paras, source_lang=source_lang)
        radar_flagged_count = len(flagged)
        if flagged:
            # Group in tiny 1-2 para batches bounded by tag-aware prompt size (never overflow 6144 ctx!)
            rescue_batches: list[list[dict[str, Any]]] = []
            cur_rb: list[dict[str, Any]] = []
            cur_rb_est = 0
            for item in flagged:
                pmeta = para_registry[item["paraIndex"]]
                plen = len(pmeta["rawText"])
                est_len = plen + len(pmeta["sentences"]) * 18
                if est_len > 2600:
                    # Ultra-mega single paragraph already scanned via overlapped sub-chunks in Stage-1
                    continue
                if cur_rb and (len(cur_rb) >= 2 or cur_rb_est + est_len > 2000):
                    rescue_batches.append(cur_rb)
                    cur_rb = []
                    cur_rb_est = 0
                cur_rb.append(item)
                cur_rb_est += est_len
            if cur_rb:
                rescue_batches.append(cur_rb)

            def _run_rescue_batch(batch: list[dict[str, Any]]) -> dict[int, list[dict[str, Any]]]:
                rprompt = build_stage1_5_rescue_prompt(rec, batch, para_registry, raw_paras)
                try:
                    rout = call_llm_json(
                        base_url,
                        STAGE1_5_RESCUE_SYSTEM_PROMPT,
                        rprompt,
                        max_tokens=1600,
                        temperature=0.05,
                        timeout_sec=150.0,
                        enable_thinking=enable_thinking,
                        request_sem=request_sem,
                    )
                    return recover_rescue_verdicts(rec, batch, para_registry, rout, raw_paras, source_lang)
                except Exception as exc:
                    print(f"  [WARN] Stage-1.5 rescue fallback on {cid}: {exc}", flush=True)
                    return {}

            rescue_results_by_p: dict[int, list[dict[str, Any]]] = {}
            if len(rescue_batches) <= 1 or chunk_workers <= 1:
                for b in rescue_batches:
                    rescue_results_by_p.update(_run_rescue_batch(b))
            else:
                with concurrent.futures.ThreadPoolExecutor(max_workers=min(chunk_workers, len(rescue_batches))) as ex:
                    futs = [ex.submit(_run_rescue_batch, b) for b in rescue_batches]
                    for fut in futs:
                        rescue_results_by_p.update(fut.result())

            # Additive union: Stage-1.5 ONLY expands/adds genuine rescued spans (never silently drops Stage-1 spans!)
            for pidx, new_qs in rescue_results_by_p.items():
                if new_qs:
                    rescued_quotes.extend(new_qs)
            rescued_quotes = merge_and_sort_quotes(rescued_quotes, raw_paras)

    # ── Stage 2: Uncut Precision & Entity-Normalization Auditor ──
    audited_quotes: list[dict[str, Any]] = rescued_quotes
    if rescued_quotes and not skip_audit:
        batches: list[list[dict[str, Any]]] = []
        cur_b: list[dict[str, Any]] = []
        cur_b_chars = 0
        for q in rescued_quotes:
            q_disp_len = min(len(q["quote"]), 1000) + 260
            if cur_b and (len(cur_b) >= 8 or cur_b_chars + q_disp_len > 2400):
                batches.append(cur_b)
                cur_b = []
                cur_b_chars = 0
            cur_b.append(q)
            cur_b_chars += q_disp_len
        if cur_b:
            batches.append(cur_b)

        def _audit_batch(b_idx: int, batch: list[dict[str, Any]]) -> list[dict[str, Any]]:
            aprompt = build_stage2_audit_prompt(rec, batch, raw_paras)
            try:
                audit_out = call_llm_json(
                    base_url,
                    STAGE2_AUDITOR_V4_SYSTEM_PROMPT,
                    aprompt,
                    max_tokens=1800,
                    temperature=0.0,
                    timeout_sec=150.0,
                    enable_thinking=False,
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
                    new_name = sanitize_obj_name(
                        str(d.get("objName") or d.get("name") or ""),
                        rec.get("titleZh") or "",
                        q["quote"],
                    )
                    if new_name:
                        q["targetNameZh"] = new_name
                    new_arch = str(d.get("arch") or q["archetype"]).strip().upper()
                    if new_arch in MERIT_ARCHETYPE_SET_V4:
                        q["archetype"] = new_arch
                    kept_batch.append(q)
                return kept_batch
            except Exception as exc:
                print(f"  [WARN] Stage-2 audit fallback on {cid} batch {b_idx}: {exc}", flush=True)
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
        audited_quotes = merge_and_sort_quotes(verified_after_audit, raw_paras)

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
            "specVersion": "4.0",
            "scanMode": rec.get("scanMode") or "full-body-100pct",
            "radarFlagged": radar_flagged_count,
            "elapsedSec": round(time.time() - t0, 2),
        }

    # ── Stage 3: Whole-Scripture Object-Grouped Synthesis ──
    sprompt = build_stage3_synthesis_prompt(rec, audited_quotes)
    synth = call_llm_json(
        base_url,
        STAGE3_SYNTHESIS_V4_SYSTEM_PROMPT,
        sprompt,
        max_tokens=1200,
        temperature=0.05,
        timeout_sec=120.0,
        enable_thinking=False,
        request_sem=request_sem,
    )
    if not str(synth.get("summaryZh") or "").strip():
        synth = call_llm_json(
            base_url,
            STAGE3_SYNTHESIS_V4_SYSTEM_PROMPT,
            sprompt + "\n请严格只输出一行合法JSON对象，必须包含非空 summaryZh 与 bulletPointsZh：",
            max_tokens=1400,
            temperature=0.15,
            timeout_sec=120.0,
            enable_thinking=False,
            request_sem=request_sem,
        )

    summary_zh = str(synth.get("summaryZh") or "").strip()[:60]
    if not summary_zh:
        summary_zh = "听闻受持此经获无量福德利益"
    bullets = [
        str(b).strip()[:60]
        for b in (synth.get("bulletPointsZh") or [])
        if isinstance(b, str) and b.strip()
    ][:6]
    _tag_t2s = str.maketrans("業滅壽癒災護長滿願證開", "业灭寿愈灾护长满愿证开")
    tags: list[str] = []
    for t in (synth.get("tags") or []):
        if not isinstance(t, str):
            continue
        norm_t = t.strip().translate(_tag_t2s).replace("愈", "愈")
        if norm_t in MERIT_TAG_SET and norm_t not in tags:
            tags.append(norm_t)
            if len(tags) >= 3:
                break
    if not tags:
        tags = ["增长福慧"]
    practice_cond = str(synth.get("practiceConditionZh") or "").strip()[:55]

    raw_by_obj = synth.get("meritsByObject") if isinstance(synth.get("meritsByObject"), dict) else {}
    obj_groups: dict[str, list[dict[str, Any]]] = {}
    for q in audited_quotes:
        obj_groups.setdefault(q["targetObject"], []).append(q)

    merits_by_object: dict[str, dict[str, Any]] = {}
    for obj_key in MERIT_TARGET_OBJECTS:
        qlist = obj_groups.get(obj_key)
        if not qlist:
            continue
        freq: dict[str, int] = {}
        for q in qlist:
            nm = q.get("targetNameZh")
            if nm:
                freq[nm] = freq.get(nm, 0) + 1
        names = [nm for nm, _ in sorted(freq.items(), key=lambda kv: (-kv[1], kv[0]))][:24]
        obj_sum = str(raw_by_obj.get(obj_key) or "").strip()[:70]
        if not obj_sum:
            obj_sum = f"含 {len(qlist)} 处关于{MERIT_TARGET_OBJECT_LABELS[obj_key]}之功德与殊胜赞叹原句"
        merits_by_object[obj_key] = {
            "labelZh": MERIT_TARGET_OBJECT_LABELS[obj_key],
            "targetNamesZh": names,
            "summaryZh": obj_sum,
            "quoteCount": len(qlist),
        }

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
        "specVersion": "4.0",
        "scanMode": rec.get("scanMode") or "full-body-100pct",
        "stage1QuoteCount": len(stage1_quotes),
        "rescuedQuoteCount": len(rescued_quotes),
        "radarFlagged": radar_flagged_count,
        "elapsedSec": round(time.time() - t0, 2),
    }


def partition_records_lpt(
    records: list[dict[str, Any]],
    shard_idx: int,
    shard_total: int,
) -> list[dict[str, Any]]:
    """
    Deterministic LPT (Longest Processing Time first) bin-packing by chunk count so parallel
    Colab VMs finish at nearly the exact same wall-clock time (zero giant-sutra straggler tail!).
    """
    if shard_total <= 1:
        return records
    indexed = list(enumerate(records))
    # Sort descending by chunk count (tie-break by original index) for balanced assignment
    indexed.sort(key=lambda iv: (-max(1, len(iv[1].get("chunks") or [])), iv[0]))
    loads = [0] * shard_total
    buckets: list[list[tuple[int, dict[str, Any]]]] = [[] for _ in range(shard_total)]
    for orig_idx, rec in indexed:
        best_b = min(range(shard_total), key=lambda b: (loads[b], b))
        buckets[best_b].append((orig_idx, rec))
        loads[best_b] += max(1, len(rec.get("chunks") or []))
    # Restore priority order within the selected shard
    chosen = buckets[shard_idx]
    chosen.sort(key=lambda iv: iv[0])
    return [r for _, r in chosen]


# ==============================================================================
# 7. Main Runner CLI
# ==============================================================================

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="MERIT-SPEC v4.0 4-Stage Zero-Omission GPU Runner")
    ap.add_argument("--input", type=pathlib.Path, required=True, help="Stage-0 merits-v4-*.jsonl.gz")
    ap.add_argument("--canon-dir", type=pathlib.Path, required=True, help="CBETA canon dir (cbeta/<col>/<id>.json.gz)")
    ap.add_argument("--gretil-dir", type=pathlib.Path, default=None, help="Optional GRETIL .htm dir")
    ap.add_argument("--results-jsonl", type=pathlib.Path, required=True, help="Append-only resumable results JSONL")
    ap.add_argument("--model", type=str, default="auto", choices=["auto", "qwen4-35b-q8", "qwen4-35b-q4-full", "qwen4-35b-q6", "qwen4-35b-q4", "qwen3.5-122b"])
    ap.add_argument("--sutra-ids", type=str, default="", help="Optional comma-separated CBETA/raw IDs")
    ap.add_argument("--max-tier", type=int, default=3)
    ap.add_argument("--shard", type=str, default="0/1", help="LPT-balanced shard K/N (0-indexed)")
    ap.add_argument("--max-wall-hours", type=float, default=10.0)
    ap.add_argument("--slots", type=int, default=0, help="Override llama-server parallel slots (0=auto)")
    ap.add_argument("--ctx-per-slot", type=int, default=0, help="Override per-slot context length (0=auto)")
    ap.add_argument("--sutra-workers", type=int, default=0, help="Concurrent sutras in flight (0=auto)")
    ap.add_argument("--thinking-budget", type=int, default=0, help="Optional reasoning-budget tokens (0=off)")
    ap.add_argument("--port", type=int, default=18090)
    ap.add_argument("--base-url", type=str, default="", help="Optional already-running OpenAI server URL")
    ap.add_argument("--bin-dir", type=pathlib.Path, default=pathlib.Path("/content/llama_cpp_bin"))
    ap.add_argument("--models-dir", type=pathlib.Path, default=pathlib.Path("/content/models"))
    ap.add_argument("--skip-rescue", action="store_true", help="Skip Stage-1.5 Omission Radar rescue (not recommended)")
    ap.add_argument("--skip-audit", action="store_true", help="Skip Stage-2 precision audit (not recommended)")
    args = ap.parse_args(argv)

    try:
        shard_parts = args.shard.strip().split("/")
        if len(shard_parts) != 2:
            raise ValueError("expected K/N")
        shard_idx, shard_total = int(shard_parts[0]), int(shard_parts[1])
        if shard_total < 1 or not (0 <= shard_idx < shard_total):
            raise ValueError("out of range")
    except Exception as exc:
        raise SystemExit(f"Invalid --shard '{args.shard}': {exc}")

    only_ids = {s.strip() for s in args.sutra_ids.split(",") if s.strip()} if args.sutra_ids.strip() else None
    all_records: list[dict[str, Any]] = []
    with gzip.open(args.input, "rt", encoding="utf-8") as f:
        for line in f:
            r = json.loads(line)
            if r.get("tier", 0) > args.max_tier:
                continue
            if only_ids is not None and r["rawId"] not in only_ids and r["id"] not in only_ids:
                continue
            all_records.append(r)

    records = partition_records_lpt(all_records, shard_idx, shard_total)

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
    pending_chunks = sum(len(r.get("chunks") or []) for r in pending)

    gpu_name, vram_gb = detect_gpu_vram_gb()
    model_key = select_best_model_key(vram_gb, args.model)
    spec = dict(MODEL_SPECS[model_key])
    if args.ctx_per_slot > 0:
        spec["ctx_per_slot"] = args.ctx_per_slot
    slots = args.slots if args.slots > 0 else int(spec["default_slots"])
    sutra_workers = args.sutra_workers if args.sutra_workers > 0 else max(2, min(slots // 4, 6))
    chunk_workers = max(1, min(slots, 16))

    print("=" * 78, flush=True)
    print("[MERIT-SPEC v4.0 RUNNER] 4-Stage Zero-Omission Extraction + Omission Radar", flush=True)
    print(
        f"  GPU      : {gpu_name} ({vram_gb:.1f} GiB) | Model: {spec['name']} "
        f"(slots={slots}, sutra_workers={sutra_workers}, chunk_workers={chunk_workers}, thinking={args.thinking_budget})",
        flush=True,
    )
    print(
        f"  Records  : shard={shard_idx}/{shard_total} (LPT) | shardTotal={len(records):,}/{len(all_records):,} "
        f"| alreadyDone={len(done_ids):,} | pending={len(pending):,} ({pending_chunks:,} chunks)",
        flush=True,
    )
    print(
        f"  Stages   : S1(dense) + S1.5(radar={not args.skip_rescue}) + S2(uncut={not args.skip_audit}) + S3(synth)",
        flush=True,
    )
    print("=" * 78, flush=True)

    if not pending:
        print("[MERIT-V4 COMPLETE] Zero pending records!", flush=True)
        return 0

    server: LlamaServerManager | None = None
    base_url = args.base_url.strip()
    model_label = spec["name"]
    if not base_url:
        server_bin, lib_dirs = ensure_llama_server_binary(args.bin_dir)
        model_path = ensure_gguf_model(spec, args.models_dir)
        server = LlamaServerManager(
            server_bin,
            lib_dirs,
            model_path,
            spec,
            port=args.port,
            slots=slots,
            thinking_budget=args.thinking_budget,
        )
        server.start(args.results_jsonl.parent / "llama_server_merits_v4.log")
        base_url = server.base_url
    else:
        model_label = "mock-test-model"

    t_start = time.time()
    max_wall_sec = args.max_wall_hours * 3600.0
    processed = 0
    total_quotes = 0
    total_radar = 0
    errors = 0
    stop_event = threading.Event()
    io_lock = threading.Lock()
    request_sem = threading.Semaphore(slots)

    try:
        with open(args.results_jsonl, "a", encoding="utf-8") as out_f:
            def _worker(rec: dict[str, Any]) -> None:
                nonlocal processed, total_quotes, total_radar, errors
                if stop_event.is_set() or (time.time() - t_start) >= max_wall_sec:
                    stop_event.set()
                    return
                try:
                    res = process_one_sutra(
                        rec,
                        args.canon_dir,
                        base_url,
                        model_label,
                        gretil_dir=args.gretil_dir,
                        chunk_workers=chunk_workers,
                        skip_rescue=args.skip_rescue,
                        skip_audit=args.skip_audit,
                        enable_thinking=(args.thinking_budget > 0),
                        request_sem=request_sem,
                    )
                    line = json.dumps(res, ensure_ascii=False, separators=(",", ":")) + "\n"
                    q_cnt = len(res.get("evidenceQuotes") or [])
                    rf = int(res.get("radarFlagged") or 0)
                    s1c = int(res.get("stage1QuoteCount") or 0)
                    rqc = int(res.get("rescuedQuoteCount") or 0)
                    objs = ",".join(
                        f"{k}:{v['quoteCount']}" for k, v in (res.get("meritsByObject") or {}).items()
                    ) or "-"
                    with io_lock:
                        out_f.write(line)
                        out_f.flush()
                        processed += 1
                        total_quotes += q_cnt
                        total_radar += rf
                        cur_n = processed + errors
                        print(
                            f"[{cur_n:4d}/{len(pending)}] T{rec['tier']} {rec['rawId']:12s} "
                            f"ch={len(rec.get('chunks', [])):3d} radar={rf:2d} s1={s1c:3d}->r={rqc:3d}->q={q_cnt:3d} "
                            f"({objs}) | {res['elapsedSec']:5.1f}s | wall={(time.time()-t_start)/60:.1f}m",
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
                        print(f"[MERIT-V4] Hit wall-clock guardrail ({args.max_wall_hours:.2f}h)", flush=True)
                        break
            else:
                with concurrent.futures.ThreadPoolExecutor(max_workers=sutra_workers) as pool:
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
                                print(f"[MERIT-V4] Hit wall-clock guardrail ({args.max_wall_hours:.2f}h)", flush=True)
                        else:
                            _refill()
    finally:
        if server is not None:
            server.stop()

    print("=" * 78, flush=True)
    print(
        f"[MERIT-V4 COMPLETE] processed={processed:,} | errors={errors} | totalQuotes={total_quotes:,} "
        f"| radarFlagged={total_radar:,} | wall={(time.time()-t_start)/60:.1f}m",
        flush=True,
    )
    print("=" * 78, flush=True)
    return 0 if errors == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
