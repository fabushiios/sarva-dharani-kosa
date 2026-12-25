#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 同步前端静态资源 (dist/) 到父账号 Cloudflare Worker Static Assets
# (workers/cn-saas-proxy/wrangler.parent-zone-assets.toml -> sarvakosa-apex-saas-proxy)
#
# 目的：
#   • 静态资源由 Cloudflare Workers Static Assets 边缘层直接返回（0 Worker 额度消耗、无限量免费）
#   • 仅动态 SSR / API 路由落入 Worker 脚本回源 sarva-dharani-kosa.pages.dev
#   • 绝不修改父 Zone 的 DNS、Routes、Redirect Rules 或全区协议设置
#
# 干跑保护（默认 --dry-run）:
#   • run_wrangler_deploy() 内置 Layer-1 硬拦截（DRY_RUN=1 时直接 exit 99）
#   • 仅在显式传入 --apply 时才调用 Wrangler 部署
# ==============================================================================

ASSETS_DIR="${CF_WORKER_ASSETS_DIR:-dist}"
ZONE_NAME="${CF_SAAS_ZONE_NAME:-}"
FALLBACK_HOST="${CF_FALLBACK_TARGET:-}"
WEB_ANALYTICS_TOKEN="${CF_WEB_ANALYTICS_TOKEN:-${VITE_CF_WEB_ANALYTICS_TOKEN:-}}"
RETIRE_CN_REDIRECT="${RETIRE_CN_REDIRECT:-true}"
WRANGLER_CFG="${CF_PARENT_ASSETS_WRANGLER_CFG:-workers/cn-saas-proxy/wrangler.parent-zone-assets.toml}"
DRY_RUN=1
JSON_OUT=""
MAX_FILES=20000
MAX_FILE_SIZE_MB=24

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --apply)
      DRY_RUN=0
      shift
      ;;
    --assets-dir)
      ASSETS_DIR="$2"
      shift 2
      ;;
    --zone-name)
      ZONE_NAME="$2"
      shift 2
      ;;
    --fallback-host)
      FALLBACK_HOST="$2"
      shift 2
      ;;
    --web-analytics-token)
      WEB_ANALYTICS_TOKEN="$2"
      shift 2
      ;;
    --wrangler-config)
      WRANGLER_CFG="$2"
      shift 2
      ;;
    --json-out)
      JSON_OUT="$2"
      shift 2
      ;;
    *)
      echo "❌ 未知参数: $1（支持: --dry-run | --apply | --assets-dir | --zone-name | --fallback-host | --web-analytics-token | --wrangler-config | --json-out）" >&2
      exit 2
      ;;
  esac
done

if [ -z "${FALLBACK_HOST}" ]; then
  if [ -n "${ZONE_NAME}" ] && [ "${ZONE_NAME}" != "sarvakosa.com" ]; then
    FALLBACK_HOST="fallback.${ZONE_NAME}"
  else
    echo "❌ 必须通过 --zone-name <父域名>（不能为 sarvakosa.com）或 --fallback-host <fallback.父域名> 指定父 Zone 回退域名。" >&2
    exit 2
  fi
fi

if [ "${ZONE_NAME}" = "sarvakosa.com" ] || [ "${FALLBACK_HOST}" = "fallback.sarvakosa.com" ]; then
  echo "❌ 父账号 Workers Static Assets 同步仅适用于独立父 Zone（apex-hybrid），禁止指向 sarvakosa.com 自身。" >&2
  exit 2
fi

if [ ! -f "${WRANGLER_CFG}" ]; then
  echo "❌ 找不到 Wrangler 配置文件: ${WRANGLER_CFG}" >&2
  exit 2
fi

if [ ! -d "${ASSETS_DIR}" ]; then
  echo "❌ 找不到构建产物目录: ${ASSETS_DIR}（请先执行 npm run build 或 bash scripts/deploy-cf-prod.sh --build-only）" >&2
  exit 2
fi

for required_file in index.html _headers robots.txt sitemap.xml; do
  if [ ! -s "${ASSETS_DIR}/${required_file}" ]; then
    echo "❌ 静态产物目录 ${ASSETS_DIR} 缺少必需文件: ${required_file}" >&2
    exit 2
  fi
done

ASSET_FILE_COUNT="$(find "${ASSETS_DIR}" -type f | wc -l | tr -d '[:space:]')"
if [ "${ASSET_FILE_COUNT}" -gt "${MAX_FILES}" ]; then
  echo "❌ ${ASSETS_DIR} 文件总数 (${ASSET_FILE_COUNT}) 超过 Workers Free Static Assets 上限 (${MAX_FILES})。" >&2
  exit 2
fi

OVERSIZED_FILES="$(find "${ASSETS_DIR}" -type f -size "+${MAX_FILE_SIZE_MB}M")"
if [ -n "${OVERSIZED_FILES}" ]; then
  echo "❌ ${ASSETS_DIR} 存在超过 ${MAX_FILE_SIZE_MB} MiB 的单文件（Cloudflare 上限 25 MiB）：" >&2
  echo "${OVERSIZED_FILES}" >&2
  exit 2
fi

BEACON_IN_HTML=0
if grep -q 'cloudflareinsights\.com/beacon\.min\.js' "${ASSETS_DIR}/index.html" 2>/dev/null; then
  BEACON_IN_HTML=1
fi
if [ -n "${WEB_ANALYTICS_TOKEN}" ] && [ "${BEACON_IN_HTML}" = "0" ]; then
  echo "⚠️ 警告：已配置 CF_WEB_ANALYTICS_TOKEN，但 ${ASSETS_DIR}/index.html 中未检测到 beacon.min.js（静态首页由 Static Assets 零消耗直出，不会经过 Worker HTMLRewriter，请确保构建时传入 VITE_CF_WEB_ANALYTICS_TOKEN）。" >&2
fi

PARENT_ACCOUNT_ID="${CF_SAAS_ACCOUNT_ID:-${CLOUDFLARE_ACCOUNT_ID:-}}"
PARENT_API_TOKEN="${CF_SAAS_API_TOKEN:-${CLOUDFLARE_WORKERS_API_TOKEN:-${CLOUDFLARE_ZONE_API_TOKEN:-${CLOUDFLARE_API_TOKEN:-}}}}"
if [ "${DRY_RUN}" = "0" ]; then
  if [ -z "${PARENT_ACCOUNT_ID}" ] || [ -z "${PARENT_API_TOKEN}" ]; then
    echo "❌ --apply 需要父账号凭证：CF_SAAS_ACCOUNT_ID 与 CF_SAAS_API_TOKEN（或 CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN）。" >&2
    exit 1
  fi
fi

run_wrangler_deploy() {
  if [ "${DRY_RUN}" = "1" ]; then
    echo "❌ [dry-run guard] Refusing wrangler deploy while DRY_RUN=1: $*" >&2
    exit 99
  fi
  CLOUDFLARE_ACCOUNT_ID="${PARENT_ACCOUNT_ID}" \
  CLOUDFLARE_API_TOKEN="${PARENT_API_TOKEN}" \
    npx --yes wrangler deploy "$@"
}

WRANGLER_ARGS=(
  --config "${WRANGLER_CFG}"
  --assets "${ASSETS_DIR}"
  --var "FALLBACK_HOST:${FALLBACK_HOST}"
  --var "CANONICAL_HOST:sarvakosa.com"
  --var "REDIRECT_WWW_TO_CANONICAL:true"
  --var "REDIRECT_CN_TO_CANONICAL:${RETIRE_CN_REDIRECT}"
  --var "STATIC_ASSETS_MODE:true"
)
if [ -n "${WEB_ANALYTICS_TOKEN}" ]; then
  WRANGLER_ARGS+=(--var "CF_WEB_ANALYTICS_TOKEN:${WEB_ANALYTICS_TOKEN}")
fi

DEPLOYED=false
if [ "${DRY_RUN}" = "1" ]; then
  echo "[dry-run] 静态产物校验通过: dir=${ASSETS_DIR}, files=${ASSET_FILE_COUNT}/${MAX_FILES}, maxSize<=${MAX_FILE_SIZE_MB}MiB, beaconInIndexHtml=${BEACON_IN_HTML}"
  echo "[dry-run] 将部署 sarvakosa-apex-saas-proxy (${WRANGLER_CFG}, assets=${ASSETS_DIR}, FALLBACK_HOST=${FALLBACK_HOST})"
else
  run_wrangler_deploy "${WRANGLER_ARGS[@]}"
  DEPLOYED=true
  echo "✅ 已同步 ${ASSET_FILE_COUNT} 个静态文件到父账号 Worker Static Assets (sarvakosa-apex-saas-proxy, 静态访问 0 Worker 额度消耗)"
fi

if [ -n "${JSON_OUT}" ]; then
  mkdir -p "$(dirname "${JSON_OUT}")"
  jq -n \
    --arg wrangler_config "${WRANGLER_CFG}" \
    --arg assets_dir "${ASSETS_DIR}" \
    --arg fallback_host "${FALLBACK_HOST}" \
    --argjson dry_run "$([ "${DRY_RUN}" = "1" ] && echo true || echo false)" \
    --argjson deployed "${DEPLOYED}" \
    --argjson asset_file_count "${ASSET_FILE_COUNT}" \
    --argjson beacon_in_index_html "$([ "${BEACON_IN_HTML}" = "1" ] && echo true || echo false)" \
    '{
      wrangler_config: $wrangler_config,
      assets_dir: $assets_dir,
      fallback_host: $fallback_host,
      dry_run: $dry_run,
      deployed: $deployed,
      asset_file_count: $asset_file_count,
      beacon_in_index_html: $beacon_in_index_html
    }' > "${JSON_OUT}"
  echo "📄 Parent assets sync JSON written: ${JSON_OUT}"
fi
