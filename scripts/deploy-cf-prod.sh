#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 正式版 (Production) 部署脚本 — Cloudflare Pages + 父账号 Workers Static Assets
#
# 架构说明：
#   • 测试版 (Staging) 运行在 Hugging Face Static Space:
#     https://bhrum108-sarva-dharani-kosa.static.hf.space
#   • 正式版 (Production) 运行在 Cloudflare Pages (sarva-dharani-kosa.pages.dev)
#     并同步静态资产 (dist/) 至父账号 Cloudflare Worker Static Assets (sarvakosa.com)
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
BUILD_ONLY=0
SYNC_PARENT_WORKER_ASSETS="${SYNC_PARENT_WORKER_ASSETS:-auto}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --build-only)
      BUILD_ONLY=1
      shift
      ;;
    --skip-parent-assets)
      SYNC_PARENT_WORKER_ASSETS="false"
      shift
      ;;
    *)
      echo "❌ 未知参数: $1（支持: --build-only | --skip-parent-assets）" >&2
      exit 2
      ;;
  esac
done

HF_TTS_API_URL="https://$(echo "${HF_USER}-${TTS_API_SPACE_NAME}" | tr '[:upper:]' '[:lower:]' | tr '_' '-').hf.space"
HF_MODEL_CDN="https://huggingface.co/${HF_USER}/${MODEL_REPO_NAME}/resolve/main"
WEB_ANALYTICS_TOKEN="${VITE_CF_WEB_ANALYTICS_TOKEN:-${CF_WEB_ANALYTICS_TOKEN:-}}"

if [ "${BUILD_ONLY}" = "0" ] && [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  echo "❌ 未检测到 CLOUDFLARE_API_TOKEN 环境变量。"
  echo "请在 Cloudflare 控制台 (My Profile -> API Tokens) 创建具备 'Cloudflare Pages: Edit' 权限的 Token，然后执行："
  echo "  export CLOUDFLARE_API_TOKEN='你的_Token'"
  echo "  npm run deploy:prod"
  exit 1
fi

echo "=== [1/4] 生成云端语料分片、功德 64 路分桶与检索索引 ==="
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

echo "=== [2/4] 构建 Cloudflare Pages / Workers Static Assets 正式版前端包 (dist/, webAnalytics=$([ -n "${WEB_ANALYTICS_TOKEN}" ] && echo on || echo off)) ==="
VITE_HF_MODEL_BASE_URL="${HF_MODEL_CDN}" \
VITE_HF_TTS_API_URL="${HF_TTS_API_URL}" \
VITE_CF_WEB_ANALYTICS_TOKEN="${WEB_ANALYTICS_TOKEN}" \
npm run build
if [ -f "scripts/prerender_static_seo.mjs" ]; then
  node scripts/prerender_static_seo.mjs
fi

# Prune ONLY unreferenced build/test-only files in dist/data/ while strictly preserving
# the exact 20 runtime-fetched /data/tier*/*.json files AND bundled /data/baseline/gretil/*.htm files; fail loudly if any is missing!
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
required_gretil = {
    "data/baseline/gretil/mmayuvru.htm",
    "data/baseline/gretil/mahpratu.htm",
    "data/baseline/gretil/bsu019_u.htm",
    "data/baseline/gretil/bsu035_u.htm",
    "data/baseline/gretil/sarvttsu.htm",
}
dist = Path("dist")
data_dir = dist / "data"
removed = 0
kept_gretil = 0
if data_dir.is_dir():
    for p in sorted(data_dir.rglob("*")):
        if p.is_file():
            rel = p.relative_to(dist).as_posix()
            if rel in keep:
                continue
            if rel.startswith("data/baseline/gretil/") and rel.endswith(".htm"):
                kept_gretil += 1
                continue
            p.unlink()
            removed += 1
    for d in sorted(data_dir.rglob("*"), reverse=True):
        if d.is_dir() and not any(d.iterdir()):
            d.rmdir()
missing = sorted(rel for rel in (keep | required_gretil) if not (dist / rel).is_file())
if missing:
    raise SystemExit(f"❌ Missing runtime-required dist/data files: {missing}")
print(f"✅ dist/data/ pruned {removed} non-runtime files; preserved {len(keep)} tier JSONs + {kept_gretil} baseline GRETIL .htm files.")
EOF

# 校验 SEO & GEO 核心静态文件 (robots.txt, sitemap.xml, llms.txt, openapi.json, seo shards, _routes.json) 完好无损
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
  echo "❌ dist/assets/ 中存在超过 24 MiB 的 JS/CSS 资源，超过 Cloudflare Pages/Workers 25 MiB 单文件上限！"
  find dist/assets -type f -size +24M -ls
  exit 1
fi
if find dist -type f -size +24M | grep -q .; then
  echo "❌ dist/ 中存在超过 24 MiB 的文件，超过 Cloudflare Pages/Workers 25 MiB 单文件上限！"
  find dist -type f -size +24M -ls
  exit 1
fi

if [ "${BUILD_ONLY}" = "1" ]; then
  echo "✅ --build-only 完成：dist/ 已构建、裁剪并校验通过，未执行任何云端部署。"
  exit 0
fi

echo "=== [3/4] 推送正式版至 Cloudflare Pages (${CF_PROJECT_NAME}) ==="
npx --yes wrangler pages project create "${CF_PROJECT_NAME}" --production-branch=production 2>/dev/null || true
npx --yes wrangler pages deploy dist --project-name="${CF_PROJECT_NAME}" --branch=production --commit-dirty=true

echo "=== [4/4] 同步 dist/ 至父账号 Cloudflare Worker Static Assets（静态 0 Worker 额度消耗） ==="
SYNC_LOWER="$(printf '%s' "${SYNC_PARENT_WORKER_ASSETS}" | tr '[:upper:]' '[:lower:]')"
if [ "${SYNC_LOWER}" = "false" ] || [ "${SYNC_LOWER}" = "0" ] || [ "${SYNC_LOWER}" = "no" ]; then
  echo "⏭️ 已通过 SYNC_PARENT_WORKER_ASSETS=${SYNC_PARENT_WORKER_ASSETS} 跳过父账号静态资产同步。"
elif [ -n "${CF_SAAS_ACCOUNT_ID:-}" ] && [ -n "${CF_SAAS_API_TOKEN:-}" ] && [ -n "${CF_SAAS_ZONE_NAME:-}" ]; then
  bash scripts/sync-parent-worker-assets.sh \
    --apply \
    --assets-dir dist \
    --zone-name "${CF_SAAS_ZONE_NAME}" \
    --web-analytics-token "${WEB_ANALYTICS_TOKEN}"
else
  echo "ℹ️ 未同时提供 CF_SAAS_ACCOUNT_ID / CF_SAAS_API_TOKEN / CF_SAAS_ZONE_NAME，跳过父账号 Workers Static Assets 同步。"
fi

echo "🎉 正式版 (Production) 已成功发布至 Cloudflare Pages 与主域名边缘静态层！"
echo "  • 正式版主域名: https://sarvakosa.com"
echo "  • 正式版 WWW 域名: https://www.sarvakosa.com"
echo "  • Cloudflare 边缘默认域名: https://${CF_PROJECT_NAME}.pages.dev"
