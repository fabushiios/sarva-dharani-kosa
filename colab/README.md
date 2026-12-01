# 梵音宝典 · 全藏经文与陀罗尼「功德利益」Colab GPU 批量提取流水线

本目录提供一套**端到端两阶段流水线**，用于把全库 **5,017 部 CBETA 藏经 + 3,618 条世界 12 库/GRETIL/精选陀罗尼（共 8,635 条）** 的功德利益精准提取并结构化，供前端单独展示为「功德利益」独立列。

## 架构总览

1. **阶段一（本地规则精准召回）— [`scripts/prepare_merits_candidates.py`](../scripts/prepare_merits_candidates.py)**
   - 对全藏 5,017 部 CBETA 经文逐段打分：精准定位陀罗尼紧邻上下文、流通分/校量功德品、梵文 *phalaśruti* 与 84000 英文功德句，压缩为轻量级候选包 `merits-candidates-v1.jsonl.gz`（按优先级排序：精选咒 → 含咒佛经 → 大正藏 → 12 库/GRETIL → 其余藏经）。
2. **阶段二（Google Colab GPU 双模型批量提炼）— [`run_dual_model_merits.py`](./run_dual_model_merits.py) / [`sarva_dharani_merits_batch_extractor.ipynb`](./sarva_dharani_merits_batch_extractor.ipynb)**
   - **双模型路由架构（高显存 GPU 如 RTX PRO 6000 Blackwell 96 GB / A100 80 GB）**：
     - **Pass 1（纯梵文原典专精）**：UC Berkeley Dharmamitra **`MITRA-Qwen3.5-9B-IT-Q8_0`**（8.87 GiB，300 亿词元佛典持续预训练），专责 GRETIL & DB3 DSBC 原始梵文 *phalaśruti* 文本（32 路并发）。
     - **Pass 2（122B 开源旗舰主力）**：**`Qwen3.5-122B-A10B-UD-Q4_K_XL`**（71.74 GB，122B MoE / 10B 激活），专责全藏 5,017 部 CBETA 汉文经典、151 精选咒、DB1 房山石经、DB2 大正古译、DB4 84000 英文甘珠尔与 DB5–DB12（24 路并发 × 4608 ctx）。
   - **中低显存自动降级**：A100-40GB → `Qwen3.5-27B-Q8_0`；L4 24GB → `Qwen3.5-27B-UD-Q4_K_XL`；免费版 T4 15GB → `MITRA-Qwen3.5-9B-IT-Q6_K`。
   - **防幻觉与高吞吐机制**：快速路径紧凑单行 JSON + 失败自动回退严格 GBNF `json_schema` 约束解码 + `--cache-ram 0` + 逐字引文核验 + 律藏/目录/音义字书诚实标记 `hasMerits=false`。
   - **自动断点续跑**：每完成 25 条即时写入 `merits-extracted-checkpoint.jsonl`，断线重连自动续跑。
3. **阶段三（导回网站静态分片）— [`scripts/import_merits_from_colab.py`](../scripts/import_merits_from_colab.py)**
   - 将 Colab 产出的 `merits-index-v1.json.gz` 与 `merits-catalog-patch.json.gz` 校验并安装至 `public/corpus/`。

## 实测/预计耗时参考（Colab 并发批处理）

| Colab GPU | 模型 & 并发 | 精选 + 含咒佛经 (1,088 条) | 全库 8,635 条 |
| :--- | :--- | :---: | :---: |
| **RTX PRO 6000 Blackwell (96 GB, G4)** | **双模型：`MITRA-9B-Q8` (32 路) + `Qwen3.5-122B-A10B-UD-Q4_K_XL` (24 路)** | ~10 分钟 | ~65–85 分钟 |
| **Colab Pro L4 (24GB)** | `MITRA-9B-Q8_0` · 10 路并发 | ~6–10 分钟 | ~45–70 分钟 |
| **免费版 T4 (15GB)** | `MITRA-9B-Q6_K` · 6 路并发 | ~12–18 分钟 | ~1.5–2.5 小时（可断点续跑） |

## 回灌命令

Colab 跑完后，从 Google Drive `MyDrive/sarva-dharani-merits/output/` 下载产物并执行：

```bash
python3 scripts/import_merits_from_colab.py \
  --index /path/to/merits-index-v1.json.gz \
  --patch /path/to/merits-catalog-patch.json.gz
```
