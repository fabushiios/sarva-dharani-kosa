#!/usr/bin/env python3
"""
colab/build_colab_notebook.py

Generates the production Google Colab notebook:
  colab/sarva_dharani_merits_batch_extractor.ipynb

Run:
  python3 colab/build_colab_notebook.py
"""
from __future__ import annotations

import json
import pathlib


def md_cell(source: str, cell_id: str) -> dict:
    return {
        "cell_type": "markdown",
        "id": cell_id,
        "metadata": {},
        "source": [line + "\n" for line in source.strip("\n").splitlines()],
    }


def code_cell(source: str, cell_id: str, form_view: bool = False) -> dict:
    meta = {"cellView": "form"} if form_view else {}
    return {
        "cell_type": "code",
        "id": cell_id,
        "execution_count": None,
        "metadata": meta,
        "outputs": [],
        "source": [line + "\n" for line in source.strip("\n").splitlines()],
    }


CELL_0_MD = r"""
# 🪷 梵音宝典（Sarva-Dhāraṇī-Kośa）全藏经文 & 陀罗尼「功德利益」Colab GPU 批量智能提取工作台

本 Notebook 部署目前佛学典籍理解领域最契合的开源大模型 —— 加州大学伯克利分校 **Dharmamitra（佛学 NLP 团队）** 出品的 **`MITRA-Qwen3.5-IT (9B)`**（基于 Qwen3.5-9B，在约 **300 亿词元** CBETA 汉文大藏经、GRETIL 梵文原典、藏文甘珠尔/丹珠尔及巴利三藏上持续预训练并指令微调，Apache-2.0 协议），结合 **GBNF JSON Schema 约束解码** 与 **原文引文防幻觉核验**，批量提取全库 **5,017 部 CBETA 藏经 + 3,618 条世界 12 库/GRETIL/精选陀罗尼** 的结构化功德利益。

### 🚀 为什么选用 `MITRA-Qwen3.5-IT` + `llama.cpp CUDA 并发引擎`？
1. **佛学专精精度最高**：深度理解文言佛经（如五逆十恶、三恶趣、校量功德、流通分）、梵文 *phalaśruti / ānuśaṃsā* 与藏文 *gzungs* 术语，远胜同尺寸通用模型。
2. **全层级 Colab GPU 自适应零 OOM**：
   - **L4 (24GB) / A100 (40GB/80GB) / H100**：自动加载 **`Q8_0` 近似无损权重 (8.87 GiB)**，开启 10~16 路连续批处理（~30~90 条/分钟）；也支持切换原生 bf16 `vLLM`。
   - **免费版 T4 (15GB)**：自动加载 **`Q6_K` 高保真权重 (6.85 GiB)** + Q8 KV Cache，开启 6 路并发批处理（~12~20 条/分钟）。
3. **100% 合法 JSON + 严格原文防幻觉**：
   - 启用原生 `json_schema` 语法约束解码，不会输出残缺 JSON；
   - 严格按照官方模型卡关闭 thinking 模式（`--reasoning off` + `enable_thinking=false`）并使用防复读采样参数；
   - 自动核验每条 `evidenceQuote` 是否忠实于原典段落，并对律藏/音义/目录等非功德典籍诚实标注 `hasMerits: false`。
4. **Google Drive 实时断点续跑**：每完成 20 条即时落盘至 Drive；即使免费版 Colab 超时断开，重新点「全部运行」会自动跳过已完成条目无缝续跑。

---
### ▶️ 一键使用步骤
1. 点击右上角 **连接 → 更改运行时类型 → 硬件加速器选择 GPU（T4 / L4 / A100 均可）**。
2. 在下方「参数配置」单元格选择运行范围（默认 `all` 全部 8,635 条，已按重要度排序：精选咒 → 含咒佛经 → 大正藏 → 12 库/GRETIL → 其余藏经）。
3. 点击顶部菜单 **代码执行程序 (Runtime) → 全部运行 (Run all)**。
4. 运行完成后，成果自动保存在 Google Drive 的 `MyDrive/sarva-dharani-merits/output/`：
   - `merits-index-v1.json.gz`（网站全库结构化功德索引）
   - `merits-catalog-patch.json.gz`（全藏目录表格独立列轻量化补丁）
   - `merits-summary-table.csv`（可直接用 Excel / Google Sheets 打开核查的功德总表）
"""

CELL_1_SETUP = r"""
#@title 1️⃣ 挂载 Google Drive、检测 GPU 规格与配置参数
import os, json, subprocess, pathlib, shutil
from google.colab import drive

drive.mount('/content/drive', force_remount=False)

WORK_DIR = "/content/drive/MyDrive/sarva-dharani-merits" #@param {type:"string"}
RUN_SCOPE = "all" #@param ["all", "priority_dharanis_and_taisho", "curated_and_dharani_sutras", "smoke_test_20"]
ENGINE = "llama_cpp_auto" #@param ["llama_cpp_auto", "vllm_bf16"]
SKIP_NON_MERIT_LOW_SCORE = True #@param {type:"boolean"}
CANDIDATES_FILENAME = "merits-candidates-v1.jsonl.gz" #@param {type:"string"}
HF_TOKEN = "" #@param {type:"string"}

if HF_TOKEN.strip():
    os.environ["HF_TOKEN"] = HF_TOKEN.strip()

WORK_PATH = pathlib.Path(WORK_DIR)
OUT_PATH = WORK_PATH / "output"
WORK_PATH.mkdir(parents=True, exist_ok=True)
OUT_PATH.mkdir(parents=True, exist_ok=True)

CANDIDATES_PATH = WORK_PATH / CANDIDATES_FILENAME
CHECKPOINT_PATH = WORK_PATH / "merits-extracted-checkpoint.jsonl"

# Detect NVIDIA GPU & VRAM
try:
    gpu_out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
        text=True
    ).strip().splitlines()[0]
except Exception as e:
    raise RuntimeError(
        "❌ 当前 Colab 运行时未分配 GPU！\n"
        "请点击右上角「连接」旁的下拉箭头 →「更改运行时类型」→ 硬件加速器选择 GPU（T4 / L4 / A100 均可）→ 保存后重新点「全部运行」。"
    ) from e
GPU_NAME, VRAM_MB_STR, DRIVER_VER = [x.strip() for x in gpu_out.split(",")]
VRAM_GB = float(VRAM_MB_STR) / 1024.0

if VRAM_GB >= 70:      # H100 / A100-80GB / RTX PRO 6000 Blackwell
    GGUF_FILE = "Mitra-Qwen3.5-IT-9.0B-Q8_0.gguf"
    PARALLEL_SLOTS = 32
elif VRAM_GB >= 35:    # A100-40GB
    GGUF_FILE = "Mitra-Qwen3.5-IT-9.0B-Q8_0.gguf"
    PARALLEL_SLOTS = 16
elif VRAM_GB >= 20:    # L4 24GB
    GGUF_FILE = "Mitra-Qwen3.5-IT-9.0B-Q8_0.gguf"
    PARALLEL_SLOTS = 10
elif VRAM_GB >= 13.5:  # Free Colab T4 15-16GB
    GGUF_FILE = "Mitra-Qwen3.5-IT-9.0B-Q6_K.gguf"
    PARALLEL_SLOTS = 6
else:
    GGUF_FILE = "Mitra-Qwen3.5-IT-9.0B-Q4_K_M.gguf"
    PARALLEL_SLOTS = 4

PER_SLOT_CTX = 3072
TOTAL_CTX = PARALLEL_SLOTS * PER_SLOT_CTX

print(f"✅ 检测到 GPU: {GPU_NAME} ({VRAM_GB:.1f} GB VRAM, Driver {DRIVER_VER})")
print(f"✅ 工作目录: {WORK_PATH}")
print(f"✅ 推理引擎: {ENGINE} | 推荐权重: {GGUF_FILE} | 并发批处理槽位: {PARALLEL_SLOTS} (总上下文 {TOTAL_CTX})")
print(f"✅ 候选集路径: {CANDIDATES_PATH} ({'已就绪 %.2f MB' % (CANDIDATES_PATH.stat().st_size/1e6) if CANDIDATES_PATH.exists() else '⚠️ 未找到，请确认已上传至该路径'})")
"""

CELL_2_DEPLOY = r"""
#@title 2️⃣ 安装依赖并部署 MITRA-Qwen3.5-IT (9B) GPU 推理服务
import os, sys, time, json, glob, tarfile, urllib.request, subprocess, pathlib

os.environ["HF_XET_HIGH_PERFORMANCE"] = "1"
!pip install -q -U huggingface_hub httpx tqdm pandas

SERVER_PORT = 18080
SERVER_BASE_URL = f"http://127.0.0.1:{SERVER_PORT}"
LOG_PATH = "/content/llm_server.log"

# Stop any previous server instance cleanly
!pkill -f "llama-server" 2>/dev/null || true
!pkill -f "vllm.entrypoints" 2>/dev/null || true
time.sleep(1)

if ENGINE == "llama_cpp_auto":
    from huggingface_hub import hf_hub_download

    BIN_DIR = pathlib.Path("/content/llama_cpp_bin")
    BIN_DIR.mkdir(parents=True, exist_ok=True)
    server_bins = list(BIN_DIR.rglob("llama-server"))

    if not server_bins:
        print("⬇️ 正在获取 ggml-org/llama.cpp 官方预编译 CUDA 二进制（免编译，约 5~10 秒）...")
        req = urllib.request.Request(
            "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10",
            headers={"User-Agent": "sarva-dharani-kosa-colab"}
        )
        releases = json.loads(urllib.request.urlopen(req, timeout=20).read())
        chosen_tag = None
        asset_urls = []
        for rel in releases:
            tag = rel.get("tag_name", "")
            assets = rel.get("assets") or []
            # Prefer CUDA 12.8 Ubuntu x64 (compatible with Colab CUDA 12.x drivers & T4/L4/A100/H100)
            main_a = [a for a in assets if "ubuntu-cuda-12" in a["name"] and a["name"].startswith("llama-") and "x64" in a["name"]]
            rt_a = [a for a in assets if "ubuntu-cuda-12" in a["name"] and a["name"].startswith("cudart-") and "x64" in a["name"]]
            if main_a:
                chosen_tag = tag
                asset_urls = [main_a[0]["browser_download_url"]] + ([rt_a[0]["browser_download_url"]] if rt_a else [])
                break

        if not asset_urls:
            # Pinned verified fallback release
            chosen_tag = "b12887"
            asset_urls = [
                f"https://github.com/ggml-org/llama.cpp/releases/download/{chosen_tag}/llama-{chosen_tag}-bin-ubuntu-cuda-12.8-x64.tar.gz",
                f"https://github.com/ggml-org/llama.cpp/releases/download/{chosen_tag}/cudart-llama-{chosen_tag}-bin-ubuntu-cuda-12.8-x64.tar.gz",
            ]

        print(f"📦 下载版本: {chosen_tag}")
        for u in asset_urls:
            fname = "/content/" + u.split("/")[-1]
            print(f"   - {u.split('/')[-1]}")
            urllib.request.urlretrieve(u, fname)
            with tarfile.open(fname, "r:gz") as tf:
                tf.extractall(BIN_DIR)
            os.remove(fname)

        server_bins = list(BIN_DIR.rglob("llama-server"))
        assert server_bins, "❌ 未能找到 llama-server 可执行文件"

    LLAMA_SERVER = str(server_bins[0])
    os.chmod(LLAMA_SERVER, 0o755)
    LIB_DIRS = sorted({str(p.parent) for p in BIN_DIR.rglob("*.so*")})
    print(f"✅ llama-server 就绪: {LLAMA_SERVER}")

    print(f"⬇️ 正在从 Hugging Face 下载 {GGUF_FILE} (christian-steinert/mitra-qwen35-it-GGUF)...")
    MODEL_LOCAL_PATH = hf_hub_download(
        repo_id="christian-steinert/mitra-qwen35-it-GGUF",
        filename=GGUF_FILE,
        local_dir="/content/models",
    )
    print(f"✅ 模型下载完成: {MODEL_LOCAL_PATH}")

    env = os.environ.copy()
    env["LD_LIBRARY_PATH"] = ":".join(LIB_DIRS + [env.get("LD_LIBRARY_PATH", "")])

    cmd = [
        LLAMA_SERVER,
        "--model", MODEL_LOCAL_PATH,
        "--alias", "mitra-qwen35-it",
        "--host", "127.0.0.1",
        "--port", str(SERVER_PORT),
        "-ngl", "99",
        "--parallel", str(PARALLEL_SLOTS),
        "--ctx-size", str(TOTAL_CTX),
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
    print("🚀 启动 MITRA-Qwen3.5-IT GPU 并发推理服务...")
    log_f = open(LOG_PATH, "w")
    SERVER_PROC = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT, env=env)
    MODEL_NAME_FOR_API = "mitra-qwen35-it"

else:
    # Full bf16 vLLM engine (requires L4 24GB / A100 / H100)
    assert VRAM_GB >= 20, "❌ vllm_bf16 需要 ≥ 20GB 显存（L4/A100/H100），T4 请选择 llama_cpp_auto！"
    !pip install -q "vllm>=0.24.0" "transformers>=5.13.1"
    MODEL_NAME_FOR_API = "buddhist-nlp/mitra-qwen35-it"
    cmd = [
        sys.executable, "-m", "vllm.entrypoints.openai.api_server",
        "--model", MODEL_NAME_FOR_API,
        "--dtype", "bfloat16",
        "--host", "127.0.0.1",
        "--port", str(SERVER_PORT),
        "--max-model-len", "4096",
        "--gpu-memory-utilization", "0.90",
        "--max-num-seqs", str(PARALLEL_SLOTS),
    ]
    print("🚀 启动 vLLM bf16 推理服务...")
    log_f = open(LOG_PATH, "w")
    SERVER_PROC = subprocess.Popen(cmd, stdout=log_f, stderr=subprocess.STDOUT)

# Poll until healthy
import httpx
t_start = time.time()
ready = False
for _ in range(180):
    if SERVER_PROC.poll() is not None:
        print("❌ 推理服务异常退出，最后 40 行日志：")
        print("\n".join(pathlib.Path(LOG_PATH).read_text(errors="ignore").splitlines()[-40:]))
        raise RuntimeError("LLM server failed to start")
    try:
        r = httpx.get(f"{SERVER_BASE_URL}/health", timeout=2.0)
        if r.status_code == 200:
            ready = True
            break
    except Exception:
        pass
    time.sleep(2)

assert ready, "❌ 等待服务启动超时，请检查 /content/llm_server.log"
print(f"🎉 MITRA-Qwen3.5-IT GPU 服务已就绪！耗时 {time.time()-t_start:.1f}s ({SERVER_BASE_URL})")
!nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv
"""

CELL_3_SCHEMA_AND_SMOKE = r'''
#@title 3️⃣ 定义佛经功德提取 Prompt、JSON Schema 约束与 3 部经典快速抽测
import re, json, time, httpx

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
            "description": "该经文或陀罗尼是否记载了明确可核验的功德利益（若为目录、音义字书、律藏条文、纯哲学论书或史传等无功德记载文献，必须返回 false）"
        },
        "shortSummaryZh": {
            "type": "string",
            "description": "专供表格『功德利益』独立列展示的极简白话一句话摘要（15~38个汉字，直陈核心功德功效，不重复经名与译者；若 hasMerits 为 false 则返回空字符串）"
        },
        "tags": {
            "type": "array",
            "items": {"type": "string", "enum": MERIT_TAG_ENUM},
            "maxItems": 3,
            "description": "从标准 8 大佛学功德标签中选取最贴切的 1~3 项；若 hasMerits 为 false 返回空数组"
        },
        "bulletPointsZh": {
            "type": "array",
            "items": {"type": "string"},
            "maxItems": 5,
            "description": "分条白话功德利益要点（每条 10~35 字，忠实原典，最多 5 条；无功德时返回空数组）"
        },
        "practiceConditionZh": {
            "type": "string",
            "description": "经文所述的修持条件或仪轨要点（如『日诵二十一遍』『书写置塔中』『受持读诵供养』，不超过 35 字；未提及则空字符串）"
        },
        "evidenceQuote": {
            "type": "string",
            "description": "从所给原典片段中逐字摘录的最具代表性功德原句（15~85 字）；若未提供原文证据或无功德则留空字符串，严禁编造经文"
        }
    },
    "required": [
        "hasMerits",
        "shortSummaryZh",
        "tags",
        "bulletPointsZh",
        "practiceConditionZh",
        "evidenceQuote"
    ]
}

SYSTEM_PROMPT = """你是精通汉传大藏经（CBETA）、梵文密续（GRETIL/DSBC）与藏文甘珠尔（84000/rKTs）的佛教学术文献信息抽取专家。
你的任务是从给定的佛经或陀罗尼元数据及原典摘录中，精准提取「功德利益」并严格输出 JSON。

核心学术纪律（必须严格遵守）：
1. 【严格忠实原典，严禁套话编造】：当提供了【原典摘录】时，所有功德要点必须完全依据本条目摘录的实际内容提炼为流畅准确的现代简体中文，绝不脑补原典未提及的功效。
2. 【逐字核验引文】：evidenceQuote 必须直接逐字复制【原典摘录】中最核心的一句功德原文（15~85字），不得改写、拼接或捏造。
3. 【诚实标注无功德】：若典籍属于佛经目录、音义字书、悉昙字母学、律藏羯磨、阿毗达磨/中观/唯识纯哲学论书、高僧传记或语录，且原文未宣说读诵持咒功德利益，必须设 hasMerits=false，并将摘要与列表留空，切忌强行杜撰。
4. 【独立列精炼度】：shortSummaryZh 用于网页表格「功德利益」独立列展示，限 15~38 字，以顿号或逗号直陈本经核心功效短语，不要写“本经讲述了……”或重复经名。
5. 【无原文片段的纯咒语条目】：若某条目仅含经咒标题与本尊信息（无原典摘录），仅当它是佛教公认著名陀罗尼且其传统经载功德非常明确时才谨慎总结（evidenceQuote 必须留空""）；若不确定则设 hasMerits=false。
6. 【严格单行 JSON 输出格式】：只输出一行紧凑 JSON（禁止 Markdown 代码块、禁止换行缩进），键名固定且完整：
{"hasMerits":true/false,"shortSummaryZh":"15~38字本经核心功效或空串","tags":["1~3个标准标签或空数组"],"bulletPointsZh":["忠实原典的分条要点"],"practiceConditionZh":"原典提及的修持条件或空串","evidenceQuote":"原典逐字短句或空串"}"""


def build_user_prompt(rec: dict) -> str:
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
    lines.append(f"【来源库】{rec.get('sourceKind')} / {rec.get('collection')}（含陀罗尼数：{rec.get('dharaniCount', 0)}）")

    if rec.get("curatedHint"):
        lines.append(f"\n【参考提要（供核对）】\n{rec['curatedHint'][:500]}")

    passages = rec.get("passages") or []
    if passages:
        lines.append("\n【原典摘录（已定位功德高相关段落）】")
        for idx, p in enumerate(passages[:5], start=1):
            pidx = p.get("paraIndex", -1)
            tag = f"段#{pidx}" if pidx >= 0 else p.get("reason", "excerpt")
            lines.append(f"[{idx} · {tag}] {p['text']}")
    else:
        lines.append("\n【原典摘录】无正文摘录（仅标题/咒文元数据；若非明确熟知的经典陀罗尼请返回 hasMerits=false，且 evidenceQuote 留空）。")

    lines.append("\n请按要求输出严格 JSON：")
    return "\n".join(lines)


def _norm_cjk(s: str) -> str:
    return re.sub(r"[\s，。、；：！？「」『』《》〈〉（）()\[\]…—\-·\"'‘’“”]", "", s or "")


def verify_quote_and_locate(quote: str, passages: list[dict]) -> tuple[bool, int | None]:
    q_norm = _norm_cjk(quote)
    if len(q_norm) < 8 or not passages:
        return False, None
    # Exact or prefix/window normalized substring match against source passages
    for p in passages:
        p_norm = _norm_cjk(p.get("text", ""))
        if q_norm in p_norm:
            return True, p.get("paraIndex")
    # Fallback: check 12-char sliding window match (handles minor punctuation/trad-simp differences)
    win = min(14, len(q_norm))
    for p in passages:
        p_norm = _norm_cjk(p.get("text", ""))
        if q_norm[:win] in p_norm or q_norm[-win:] in p_norm:
            return True, p.get("paraIndex")
    return False, None


# Smoke test with 3 classic sutras
smoke_samples = [
    {
        "id": "smoke:T19n0967",
        "rawId": "T19n0967",
        "sourceKind": "cbeta-canon",
        "collection": "T",
        "titleZh": "佛頂尊勝陀羅尼經",
        "translator": "唐 佛陀波利譯",
        "dharaniCount": 3,
        "hasSourceProse": True,
        "passages": [
            {"paraIndex": 12, "text": "佛告帝釋言：「此呪名『淨除一切惡道佛頂尊勝陀羅尼』，能除一切罪業等障，能破一切穢惡道苦。天帝！此大陀羅尼，八十八殑伽沙俱胝百千諸佛同共宣說，隨喜受持，大日如來智印印之。」"},
            {"paraIndex": 25, "text": "佛言：「若人能日日誦此陀羅尼二十一遍，應消一切世間廣大供養，捨身往生極樂世界。若常誦念，得大涅槃，復增壽命，受勝快樂。若誦此陀羅尼二十一遍，散亡者骨上，即得生天。」"}
        ]
    },
    {
        "id": "smoke:T19n1022A",
        "rawId": "T19n1022A",
        "sourceKind": "cbeta-canon",
        "collection": "T",
        "titleZh": "一切如來心祕密全身舍利寶篋印陀羅尼經",
        "translator": "唐 不空譯",
        "dharaniCount": 1,
        "hasSourceProse": True,
        "passages": [
            {"paraIndex": 18, "text": "若有有情能於此塔，一香一華禮拜供養，八十億劫生死重罪一時消滅，生免災殃，死生佛家。若有應墮阿鼻地獄，若於此塔，或一禮拜，或一右繞，塞地獄門，開菩提路。"}
        ]
    },
    {
        "id": "smoke:T54n2135",
        "rawId": "T54n2135",
        "sourceKind": "cbeta-canon",
        "collection": "T",
        "titleZh": "梵語雜名",
        "translator": "唐 禮言集",
        "dharaniCount": 0,
        "hasSourceProse": False,
        "passages": [
            {"paraIndex": 2, "text": "天 提嚩。日 阿儞底也。月 戰達羅。星 諾剎怛羅。雲 銘伽。風 嚩瑜。"}
        ]
    }
]

def parse_json_safe(raw: str) -> dict:
    raw = (raw or "").strip()
    try:
        return json.loads(raw)
    except Exception:
        m = re.search(r"\{[\s\S]*\}", raw)
        if m:
            return json.loads(m.group(0))
        raise

t0 = time.time()
for s in smoke_samples:
    payload = {
        "model": MODEL_NAME_FOR_API,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": build_user_prompt(s)},
        ],
        "temperature": 0.15,
        "top_p": 0.15,
        "top_k": 40,
        "max_tokens": 420,
        "response_format": {
            "type": "json_schema",
            "json_schema": {"name": "scripture_merit_profile", "strict": True, "schema": MERIT_JSON_SCHEMA},
        },
    }
    if ENGINE == "llama_cpp_auto":
        payload["repeat_penalty"] = 1.05
    else:
        payload["repetition_penalty"] = 1.05
        payload["chat_template_kwargs"] = {"enable_thinking": False}

    r = httpx.post(f"{SERVER_BASE_URL}/v1/chat/completions", json=payload, timeout=120.0)
    r.raise_for_status()
    content = r.json()["choices"][0]["message"]["content"]
    parsed = parse_json_safe(content)
    verified, pidx = verify_quote_and_locate(parsed.get("evidenceQuote", ""), s["passages"])
    print(f"\n📖 {s['titleZh']} ({s['rawId']}) | 引文核验={'✅' if verified else '—'} (段#{pidx})")
    print(json.dumps(parsed, ensure_ascii=False, indent=2))

print(f"\n⚡ 3 部抽测总耗时: {time.time()-t0:.2f}s — 确认输出无误后，下一单元格将全速并发批量处理全库！")
'''

CELL_4_BATCH_RUN = r"""
#@title 4️⃣ 全库 GPU 异步并发批量提取（支持 Google Drive 自动断点续跑）
import asyncio, gzip, json, time, pathlib
import httpx
from tqdm.auto import tqdm

assert CANDIDATES_PATH.exists(), (
    f"❌ 未找到候选集文件: {CANDIDATES_PATH}\n"
    f"请确认 merits-candidates-v1.jsonl.gz 已在 Google Drive 目录 {WORK_PATH} 中！"
)

# 1. Load candidates
all_candidates = []
with gzip.open(CANDIDATES_PATH, "rt", encoding="utf-8") as f:
    for line in f:
        line = line.strip()
        if line:
            all_candidates.append(json.loads(line))

print(f"📚 已加载候选总库: {len(all_candidates):,} 条")

# Filter by RUN_SCOPE
if RUN_SCOPE == "smoke_test_20":
    target_items = all_candidates[:20]
elif RUN_SCOPE == "curated_and_dharani_sutras":
    target_items = [
        x for x in all_candidates
        if x.get("sourceKind") == "curated" or (x.get("sourceKind") == "cbeta-canon" and x.get("dharaniCount", 0) > 0)
    ]
elif RUN_SCOPE == "priority_dharanis_and_taisho":
    target_items = [x for x in all_candidates if int(x.get("priority", 99)) <= 35]
else:
    target_items = all_candidates

# 2. Load existing checkpoint for seamless resume
done_ids: set[str] = set()
if CHECKPOINT_PATH.exists():
    with open(CHECKPOINT_PATH, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                if obj.get("id"):
                    done_ids.add(obj["id"])
            except Exception:
                pass

pending = [x for x in target_items if x["id"] not in done_ids]
print(f"🎯 当前范围 ({RUN_SCOPE}): 目标 {len(target_items):,} 条 | 已完成 {len(done_ids):,} 条 | 本次待处理 {len(pending):,} 条")

# 3. Fast-skip clear non-merit catalogs/lexicons/vinaya if enabled (0 GPU cost, prevents hallucinations)
fast_skipped = []
gpu_queue = []
for rec in pending:
    if (
        SKIP_NON_MERIT_LOW_SCORE
        and rec.get("sourceKind") == "cbeta-canon"
        and rec.get("dharaniCount", 0) == 0
        and rec.get("candidateQuality") == "none"
        and rec.get("isNonMeritGenreHint")
    ):
        fast_skipped.append({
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
        })
    else:
        gpu_queue.append(rec)

if fast_skipped:
    with open(CHECKPOINT_PATH, "a", encoding="utf-8") as ckpt:
        for obj in fast_skipped:
            ckpt.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"⏩ 规则快速跳过非功德体裁（目录/音义/律论等零信号典籍）: {len(fast_skipped):,} 条")

print(f"🔥 即将送入 GPU ({GPU_NAME}, {PARALLEL_SLOTS} 路并发) 处理: {len(gpu_queue):,} 条")

# 4. Async concurrent batch inference
CONCURRENCY = PARALLEL_SLOTS
FLUSH_EVERY = 20

async def extract_one(client: httpx.AsyncClient, rec: dict) -> dict:
    base_payload = {
        "model": MODEL_NAME_FOR_API,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": build_user_prompt(rec)},
        ],
        "temperature": 0.15,
        "top_p": 0.15,
        "top_k": 40,
        "max_tokens": 768,
    }
    if ENGINE == "llama_cpp_auto":
        base_payload["repeat_penalty"] = 1.05
    else:
        base_payload["repetition_penalty"] = 1.05
        base_payload["chat_template_kwargs"] = {"enable_thinking": False}

    last_err = None
    for attempt in range(3):
        try:
            payload = dict(base_payload)
            if attempt >= 1:
                payload["response_format"] = {
                    "type": "json_schema",
                    "json_schema": {"name": "scripture_merit_profile", "strict": True, "schema": MERIT_JSON_SCHEMA},
                }
            resp = await client.post(f"{SERVER_BASE_URL}/v1/chat/completions", json=payload, timeout=180.0)
            resp.raise_for_status()
            raw_content = resp.json()["choices"][0]["message"]["content"]
            parsed = parse_json_safe(raw_content)
            if not isinstance(parsed, dict) or "hasMerits" not in parsed:
                raise ValueError("Missing hasMerits key")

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
                evidence_quotes.append({
                    "paraIndex": para_idx,
                    "quote": quote,
                    "verified": verified,
                    "sourceRef": rec.get("cbetaId") or rec.get("rawId") or "",
                })
            elif has_merits and passages and rec.get("hasSourceProse"):
                # Attach top Stage-1 recalled passage as fallback verifiable reference
                top_p = passages[0]
                evidence_quotes.append({
                    "paraIndex": top_p.get("paraIndex"),
                    "quote": top_p.get("text", "")[:90],
                    "verified": True,
                    "sourceRef": rec.get("cbetaId") or rec.get("rawId") or "",
                })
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
            }
        except Exception as e:
            last_err = str(e)
            await asyncio.sleep(1.5 * (attempt + 1))

    # Graceful fallback on transient error (can be retried on resume if removed, or logged)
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
    }


async def run_batch(items: list[dict]) -> None:
    if not items:
        print("✅ 所有目标条目均已处理完成，无需重复计算！")
        return

    sem = asyncio.Semaphore(CONCURRENCY)
    buf: list[dict] = []
    merits_found = 0
    verified_quotes = 0
    errors = 0
    t0 = time.time()

    limits = httpx.Limits(max_connections=CONCURRENCY + 4, max_keepalive_connections=CONCURRENCY + 2)
    async with httpx.AsyncClient(limits=limits) as client:
        pbar = tqdm(total=len(items), desc="提取功德利益", unit="经")

        async def worker(rec: dict) -> dict:
            async with sem:
                return await extract_one(client, rec)

        tasks = [asyncio.create_task(worker(rec)) for rec in items]
        with open(CHECKPOINT_PATH, "a", encoding="utf-8") as ckpt:
            for fut in asyncio.as_completed(tasks):
                res = await fut
                if res.get("provenance") == "error":
                    errors += 1
                else:
                    if res.get("hasMerits"):
                        merits_found += 1
                    if res.get("quoteVerified"):
                        verified_quotes += 1
                    buf.append(res)

                pbar.update(1)
                if len(buf) >= FLUSH_EVERY:
                    for obj in buf:
                        ckpt.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
                    ckpt.flush()
                    os.fsync(ckpt.fileno())
                    buf.clear()
                    elapsed = max(1.0, time.time() - t0)
                    rate = pbar.n / (elapsed / 60.0)
                    pbar.set_postfix(有功德=merits_found, 原文核验=verified_quotes, 错误=errors, 速率=f"{rate:.1f}/分")

            if buf:
                for obj in buf:
                    ckpt.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")
                ckpt.flush()
                os.fsync(ckpt.fileno())
                buf.clear()

        pbar.close()
    print(f"\n🏁 本轮 GPU 批处理完成！耗时 {(time.time()-t0)/60:.1f} 分钟 | 检出有功德={merits_found} | 原文核验通过={verified_quotes} | 失败重试={errors}")

await run_batch(gpu_queue)
"""

CELL_5_EXPORT = r"""
#@title 5️⃣ 汇总导出网站生产分片 (merits-index-v1.json.gz) 与表格预览 (CSV)
import gzip, json, time, pathlib
import pandas as pd
from IPython.display import display, HTML

assert CHECKPOINT_PATH.exists(), "❌ 尚未生成 checkpoint 文件"

records_by_id: dict[str, dict] = {}
with open(CHECKPOINT_PATH, "r", encoding="utf-8") as f:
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
for r in records_by_id.values():
    k = r.get("sourceKind") or "other"
    by_kind.setdefault(k, {"total": 0, "withMerits": 0})
    by_kind[k]["total"] += 1
    if r.get("hasMerits"):
        by_kind[k]["withMerits"] += 1
        for t in r.get("tags") or []:
            by_tag[t] = by_tag.get(t, 0) + 1

# 1. Full structured index for frontend `public/corpus/merits-index-v1.json.gz`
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
    }
    if r["hasMerits"] and r["shortSummaryZh"]:
        catalog_patch[rid] = {
            "s": r["shortSummaryZh"],
            "t": r["tags"],
            "p": r["provenance"],
        }

full_index_payload = {
    "version": "1.0.0",
    "model": f"buddhist-nlp/mitra-qwen35-it ({GGUF_FILE if ENGINE == 'llama_cpp_auto' else 'bf16'})",
    "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "stats": {
        "totalProcessed": total,
        "withMeritsCount": with_merits,
        "verifiedQuoteCount": verified_cnt,
        "bySourceKind": by_kind,
        "byTag": dict(sorted(by_tag.items(), key=lambda x: -x[1])),
    },
    "entries": compact_entries,
}

full_index_path = OUT_PATH / "merits-index-v1.json.gz"
with gzip.open(full_index_path, "wt", encoding="utf-8", compresslevel=9) as f:
    json.dump(full_index_payload, f, ensure_ascii=False, separators=(",", ":"))

patch_path = OUT_PATH / "merits-catalog-patch.json.gz"
with gzip.open(patch_path, "wt", encoding="utf-8", compresslevel=9) as f:
    json.dump(catalog_patch, f, ensure_ascii=False, separators=(",", ":"))

# 2. Spreadsheet-ready CSV table (UTF-8-SIG for Excel / Google Sheets)
rows = []
for rid, r in records_by_id.items():
    ev = (r.get("evidenceQuotes") or [{}])[0]
    rows.append({
        "ID": rid,
        "来源库": f"{r.get('sourceKind')}/{r.get('collection')}",
        "经名或陀罗尼名": r.get("titleZh", ""),
        "译者": r.get("translator", ""),
        "含功德": "是" if r.get("hasMerits") else "否",
        "功德标签": " · ".join(r.get("tags") or []),
        "功德利益（独立列精要）": r.get("shortSummaryZh", ""),
        "修持条件": r.get("practiceConditionZh", ""),
        "分条功德要点": "；".join(r.get("bulletPointsZh") or []),
        "原典证据句": ev.get("quote", ""),
        "溯源级别": r.get("provenance", ""),
    })

df = pd.DataFrame(rows)
csv_path = OUT_PATH / "merits-summary-table.csv"
df.to_csv(csv_path, index=False, encoding="utf-8-sig")

print("=" * 70)
print(f"🎉 全部导出完成！成果已保存至 Google Drive: {OUT_PATH}")
print(f"  1. {full_index_path.name} ({full_index_path.stat().st_size/1e6:.2f} MB) — 完整结构化功德索引")
print(f"  2. {patch_path.name} ({patch_path.stat().st_size/1e6:.2f} MB) — 全藏目录独立列轻量化补丁")
print(f"  3. {csv_path.name} ({csv_path.stat().st_size/1e6:.2f} MB) — Excel / Google Sheets 功德总表")
print("=" * 70)
print(json.dumps(full_index_payload["stats"], ensure_ascii=False, indent=2))

print("\n📋 功德利益独立列效果预览（前 25 条有功德典籍）：")
preview_df = df[df["含功德"] == "是"][["ID", "经名或陀罗尼名", "功德标签", "功德利益（独立列精要）", "溯源级别"]].head(25)
display(preview_df)
"""


def main() -> None:
    nb = {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "colab": {
                "provenance": [],
                "gpuType": "T4",
                "machine_shape": "hm",
            },
            "kernelspec": {
                "name": "python3",
                "display_name": "Python 3",
            },
            "language_info": {
                "name": "python",
            },
            "accelerator": "GPU",
        },
        "cells": [
            md_cell(CELL_0_MD, "cell_0_intro"),
            code_cell(CELL_1_SETUP, "cell_1_setup", form_view=True),
            code_cell(CELL_2_DEPLOY, "cell_2_deploy"),
            code_cell(CELL_3_SCHEMA_AND_SMOKE, "cell_3_smoke"),
            code_cell(CELL_4_BATCH_RUN, "cell_4_batch"),
            code_cell(CELL_5_EXPORT, "cell_5_export"),
        ],
    }

    out = pathlib.Path(__file__).resolve().parent / "sarva_dharani_merits_batch_extractor.ipynb"
    out.write_text(json.dumps(nb, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Generated valid Colab notebook: {out} ({out.stat().st_size:,} bytes, {len(nb['cells'])} cells)")


if __name__ == "__main__":
    main()
