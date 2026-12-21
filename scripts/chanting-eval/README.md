# 念诵音素识别离线评测与模型部署指南

本目录用于对端侧音素跟诵引擎（`src/core/chanting/phonetic/`）进行可复现的流式评测、参数调优和真人口播验收。

## 1. 评测脚本说明

- [`eval-lines.json`](./eval-lines.json)：9 条代表性咒句（涵盖房山石经、心经、大悲咒、六字大明咒及含 `₍下标₎` 复辅音的音节），每条均给出 `IAST / 拼读 / 古汉` 三栏 1 对 1 对齐数据，另附 2 条离题中文句子。
- [`generate_eval_audio.py`](./generate_eval_audio.py)：基于 Edge TTS + 梵音合成生成合成基准集（含常速、快速、10 dB 噪声、替换音节、漏读音节、离题语流，输出 16 kHz 单声道 `.f32` 与 `cases.json`）。
- [`run-eval.ts`](./run-eval.ts)：以 40 ms 实时分块流式驱动 `ZipaStreamingFrontend` + `PhoneticChantSession`，除正样本与离题样本外，还会自动将每条干净录音配对到**其他目标咒句**构成跨句负样本（cross-line negatives），统计：
  - 完句率（干净 / 含错样本）
  - 音节判定延迟（p50 / p90 / p99）
  - 误抢跑次数 / 跨行误跳（overshoot）
  - 负样本误推进（推进 ≥ 2 音节占比）
  - 错读 / 漏读检出率与干净音节误报率（false alarm）
  - 单窗推理耗时与实时率（RTF）
- [`debug-path.ts`](./debug-path.ts)：打印单条音频在目标咒句上的离线 Viterbi 最优路径与逐段发射分，用于定位误推进或卡顿原因。

## 2. 本地运行评测

`onnxruntime-node` 刻意不写入仓库依赖，请将其安装到外部目录并通过环境变量指向：

```bash
# 1) 准备评测模型（ZIPA small CR-CTC int8，~70.7 MB，CC-BY-4.0）
mkdir -p ~/models/zipa
curl -L -o ~/models/zipa/model.int8.onnx \
  https://huggingface.co/anyspeech/zipa-small-crctc-500k/resolve/main/model.int8.onnx

# 2) 安装独立的 onnxruntime-node（不污染仓库 package.json）
mkdir -p ~/chant-lab/node && npm --prefix ~/chant-lab/node install onnxruntime-node

# 3) 生成合成测试集（需要 Python 环境含 edge-tts / soundfile / numpy）
python3 scripts/chanting-eval/generate_eval_audio.py ~/chant-lab/eval

# 4) 运行全量流式评测
ORT_NODE_DIR=~/chant-lab/node/node_modules/onnxruntime-node \
ZIPA_MODEL=~/models/zipa/model.int8.onnx \
npx tsx scripts/chanting-eval/run-eval.ts ~/chant-lab/eval

# 可选参数：
#   --filter <substr>        只跑匹配的用例
#   --window 2.4             指定滑窗时长（秒）
#   --params '{"acceptThreshold":2.5}'  覆盖解码/跟踪参数
#   --grid                   网格搜索关键阈值
#   --debug <jobId>          打印贪心音素解码、逐音节评分与逐帧进度
```

## 3. 录制真实修行人验收集（推荐 P0 → P1 验收前完成）

合成语音无法替代真实麦克风声学（混响、近讲喷麦、木鱼/法器伴音、连诵气口、各地方言口音）。建议按与 `cases.json` 相同的格式录制 **30–50 条真实念诵样本**：

1. 音频格式：16 kHz、单声道、32-bit IEEE float little-endian 原始 PCM（`.f32`），可用 `ffmpeg` 转换：
   ```bash
   ffmpeg -i raw.m4a -ar 16000 -ac 1 -f f32le real_mani_speaker1.f32
   ```
2. 在同一目录创建 `cases.json`：
   ```json
   {
     "cases": [
       {
         "id": "mani__real-speaker1-clean",
         "audio": "real_mani_speaker1.f32",
         "durationMs": 3200,
         "lineId": "mani",
         "column": "phonetic",
         "sylEndMs": null,
         "expect": {}
       },
       {
         "id": "mani__real-speaker1-sub2",
         "audio": "real_mani_sub2.f32",
         "durationMs": 3100,
         "lineId": "mani",
         "column": "iast",
         "sylEndMs": null,
         "expect": { "mispronounced": [2] }
       },
       {
         "id": "mani__real-offscript-chat",
         "audio": "real_chat.f32",
         "durationMs": 4500,
         "lineId": "mani",
         "column": "offscript",
         "sylEndMs": null,
         "expect": { "offScript": true }
       }
     ]
   }
   ```
   - `sylEndMs` 若未标注可填 `null`（不影响完句率、负样本拒识与纠错检出统计）。
   - `expect.mispronounced` / `expect.missed` 为 0-based 音节索引。
3. 直接用同一命令跑分：
   ```bash
   npx tsx scripts/chanting-eval/run-eval.ts /path/to/real-eval
   ```

## 4. 生产 / Beta 模型的托管与国内加速（重要）

浏览器端 [`phoneticChantingEngine.ts`](../../src/services/chanting/phoneticChantingEngine.ts) 会按顺序尝试以下地址下载模型，并持久化缓存到浏览器 Cache Storage（`sarva-dharani-asr-v1`）：

1. `/hf-cdn/asr/zipa-small-crctc-500k.int8.onnx`（经由 `functions/hf-cdn/[[path]].js` 代理到 `bhrum108/sarva-dharani-kosa-tts`，**中国大陆可稳定直连**）
2. `https://hf-mirror.com/anyspeech/zipa-small-crctc-500k/resolve/main/model.int8.onnx`（兜底镜像）
3. `https://huggingface.co/anyspeech/zipa-small-crctc-500k/resolve/main/model.int8.onnx`（上游源）

> **部署前动作**：由于 Cloudflare Pages 单文件上限为 25 MB，而 P0 模型为 70.7 MB，请将 `model.int8.onnx` 上传至 Hugging Face 仓库 `bhrum108/sarva-dharani-kosa-tts` 的路径 `asr/zipa-small-crctc-500k.int8.onnx`，以启用本站 `/hf-cdn` 同源加速。

### 模型许可与署名

- 模型来源：`anyspeech/zipa-small-crctc-500k`（ZIPA: Zero-shot IPA Phone Recognizer, CR-CTC small, int8 ONNX）
- 许可证：**CC-BY-4.0**（对外分发或页面说明中需保留原作者与 ZIPA 项目署名）。
