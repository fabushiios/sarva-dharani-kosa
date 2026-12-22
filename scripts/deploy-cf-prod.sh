#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 正式版 (Production) 部署脚本 — Cloudflare Pages 全球边缘网络
#
# 架构说明：
#   • 测试版 (Staging) 运行在 Hugging Face Static Space:
#     https://bhrum108-sarva-dharani-kosa.static.hf.space
#   • 正式版 (Production) 运行在 Cloudflare Pages (绑定 Cloudflare 自定义域名)
#   • 48kHz 古典梵文神经 VITS 实时语音 API 与全量云端语料分片自动调用 Hugging Face ZeroGPU & Hub CDN
#
# 用法：
#   export CLOUDFLARE_API_TOKEN="你的_Cloudflare_API_Token"
#   export CLOUDFLARE_ACCOUNT_ID="你的_Account_ID"   # 可选（多账户时建议设置）
#   npm run deploy:prod
# ==============================================================================

CF_PROJECT_NAME="${CF_PAGES_PROJECT:-sarva-dharani-kosa}"
HF_USER="${HF_USER:-bhrum108}"
TTS_API_SPACE_NAME="${HF_TTS_API_SPACE_NAME:-sarva-dharani-kosa-tts-api}"
MODEL_REPO_NAME="${HF_MODEL_REPO_NAME:-sarva-dharani-kosa-tts}"

HF_TTS_API_URL="https://$(echo "${HF_USER}-${TTS_API_SPACE_NAME}" | tr '[:upper:]' '[:lower:]' | tr '_' '-').hf.space"
HF_MODEL_CDN="https://huggingface.co/${HF_USER}/${MODEL_REPO_NAME}/resolve/main"

if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  echo "❌ 未检测到 CLOUDFLARE_API_TOKEN 环境变量。"
  echo "请在 Cloudflare 控制台 (My Profile -> API Tokens) 创建具备 'Cloudflare Pages: Edit' 权限的 Token，然后执行："
  echo "  export CLOUDFLARE_API_TOKEN='你的_Token'"
  echo "  npm run deploy:prod"
  exit 1
fi

echo "=== [1/3] 生成云端语料分片、功德 64 路分桶与检索索引 ==="
if [ ! -d "node_modules" ]; then
  npm ci
fi
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=6144}"
npx tsx scripts/build_cloud_corpus_shards.ts
if [ -f "scripts/build_merits_shards.ts" ]; then
  npx tsx scripts/build_merits_shards.ts
fi
if [ -f "scripts/build_seo_geo_assets.ts" ]; then
  npx tsx scripts/build_seo_geo_assets.ts
fi

echo "=== [2/3] 构建 Cloudflare Pages 正式版前端包 (dist/) ==="
VITE_HF_MODEL_BASE_URL="${HF_MODEL_CDN}" \
VITE_HF_TTS_API_URL="${HF_TTS_API_URL}" \
npm run build
if [ -f "scripts/prerender_static_seo.mjs" ]; then
  node scripts/prerender_static_seo.mjs
fi

# Prune ONLY unreferenced build/test-only files in dist/data/ while strictly preserving
# the exact 20 runtime-fetched /data/tier*/*.json files; fail loudly if any is missing!
python3 - <<'EOF'
from pathlib import Path

keep = {
    "data/tier1/db1_fangshan.json",
    "data/tier1/db3_dsbc_gretil.json",
    "data/tier23/db7_cudl_hidas.json",
    "data/tier23/db8_polyglotta.json",
    "data/tier23/db10_all_nibs.json",
    "data/tier23/db11_idp_dunhuang.json",
    "data/tier23/db12_muktabodha_ochs.json",
    "data/tier4/db13_jp_mikkyo_siddham.json",
    "data/tier4/db14_utokyo_skt.json",
    "data/tier4/db15_shingon_visiblemantra.json",
    "data/tier4/db16_sanskrit_tantra_ext.json",
    "data/tier5/cat5_db14_utokyo_ext.json",
    "data/tier5/db18_ngmcp.json",
    "data/tier5/db23_hobogirin.json",
    "data/tier5/db23_sat_zuzo_p1.json",
    "data/tier5/db23_sat_zuzo_p2.json",
    "data/tier5/db23_sat_zuzo_p3.json",
    "data/tier5/db23_sat_zuzo_p4.json",
    "data/tier5/db25_koryo_tripitaka.json",
    "data/tier5/db27_otdo_dunhuang.json",
}
dist = Path("dist")
data_dir = dist / "data"
removed = 0
if data_dir.is_dir():
    for p in sorted(data_dir.rglob("*")):
        if p.is_file():
            rel = p.relative_to(dist).as_posix()
            if rel not in keep:
                p.unlink()
                removed += 1
    for d in sorted(data_dir.rglob("*"), reverse=True):
        if d.is_dir() and not any(d.iterdir()):
            d.rmdir()
missing = sorted(rel for rel in keep if not (dist / rel).is_file())
if missing:
    raise SystemExit(f"❌ Missing runtime-required dist/data files: {missing}")
print(f"✅ dist/data/ pruned {removed} non-runtime files; preserved all {len(keep)} runtime files.")
EOF

# 校验 SEO & GEO 核心静态文件 (robots.txt, sitemap.xml, llms.txt, openapi.json, seo shards) 完好无损
for seo_file in dist/robots.txt dist/sitemap.xml dist/llms.txt dist/llms-full.txt dist/openapi.json dist/seo/canon-catalog.json.gz dist/seo/dharani-index.json.gz dist/seo/geo-search-index.json.gz dist/_routes.json; do
  if [ ! -s "${seo_file}" ]; then
    echo "❌ 缺少正式版 SEO/GEO 必需文件: ${seo_file}"
    exit 1
  fi
done

# 移除 dist/corpus/ 中已有 .json.gz 孪生文件的冗余未压缩 .json 分片（保留 manifest.json）；绝不静默删除 dist/assets/ JS 分片！
for f in dist/corpus/*.json; do
  if [ -f "${f}" ] && [ -f "${f}.gz" ] && [ "$(basename "${f}")" != "manifest.json" ]; then
    rm -f "${f}"
  fi
done
if [ -f "dist/corpus/merits-index-v2.json.gz" ] && [ -f "dist/corpus/merits-buckets/manifest.json.gz" ]; then
  rm -f "dist/corpus/merits-index-v2.json.gz"
  echo "✅ 已移除 Cloudflare Pages 冗余单体 dist/corpus/merits-index-v2.json.gz (-22.8 MiB; 64-way buckets active)."
fi
if [ -f "scripts/check-china-readiness.mjs" ]; then
  node scripts/check-china-readiness.mjs
fi
if find dist/assets -type f -size +24M | grep -q .; then
  echo "❌ dist/assets/ 中存在超过 24 MiB 的 JS/CSS 资源，超过 Cloudflare Pages 25 MiB 单文件上限！"
  find dist/assets -type f -size +24M -ls
  exit 1
fi
if find dist -type f -size +24M | grep -q .; then
  echo "❌ dist/ 中存在超过 24 MiB 的文件，超过 Cloudflare Pages 25 MiB 单文件上限！"
  find dist -type f -size +24M -ls
  exit 1
fi

echo "=== [3/3] 推送正式版至 Cloudflare Pages (${CF_PROJECT_NAME}) ==="
npx --yes wrangler pages project create "${CF_PROJECT_NAME}" --production-branch=production 2>/dev/null || true
npx --yes wrangler pages deploy dist --project-name="${CF_PROJECT_NAME}" --branch=production --commit-dirty=true

echo "🎉 正式版 (Production) 已成功发布至 Cloudflare Pages！"
echo "  • 正式版主域名: https://sarvakosa.com"
echo "  • 正式版 WWW 域名: https://www.sarvakosa.com"
echo "  • Cloudflare 边缘默认域名: https://${CF_PROJECT_NAME}.pages.dev"
