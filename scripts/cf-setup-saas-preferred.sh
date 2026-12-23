#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Cloudflare for SaaS + 优选域名单域名自动化初始化脚本
#
# 功能：
#   1. 在 sarvakosa.com Zone 中幂等创建/校验回退源占位记录：
#      fallback.sarvakosa.com -> AAAA 100:: (Proxied / 小黄云)
#   2. 可选部署 workers/cn-saas-proxy 代理 Worker（绑定 cn.sarvakosa.com/* 与 fallback.sarvakosa.com/*）
#   3. 配置 Cloudflare for SaaS Fallback Origin = fallback.sarvakosa.com
#   4. 创建/检查 Custom Hostname = cn.sarvakosa.com（TXT 验证 + TLS 1.2+），并输出：
#      - _cf-custom-hostname.cn.sarvakosa.com (TXT 所有权验证记录)
#      - _acme-challenge.cn.sarvakosa.com (TXT 或 Delegated DCV CNAME 自动续期记录)
#
# 所需 Cloudflare API Token 权限：
#   - Zone -> Zone -> Read
#   - Zone -> DNS -> Edit
#   - Zone -> SSL and Certificates -> Edit  (Custom Hostnames / Cloudflare for SaaS)
#   - Zone -> Workers Routes -> Edit        (与 --deploy-worker 配合)
#   - Account -> Workers Scripts -> Edit    (仅 --deploy-worker 时需要)
#
# 用法：
#   export CLOUDFLARE_ZONE_API_TOKEN="你的_Zone_Token"
#   bash scripts/cf-setup-saas-preferred.sh --dry-run
#   bash scripts/cf-setup-saas-preferred.sh --apply [--deploy-worker]
# ==============================================================================

ZONE_NAME="${CF_ZONE_NAME:-sarvakosa.com}"
ZONE_ID="${CLOUDFLARE_ZONE_ID:-}"
FALLBACK_HOST="${CF_FALLBACK_TARGET:-fallback.sarvakosa.com}"
CN_HOST="${CF_CN_HOST:-cn.sarvakosa.com}"
DRY_RUN=1
DEPLOY_WORKER=0
JSON_OUT=""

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
    --deploy-worker)
      DEPLOY_WORKER=1
      shift
      ;;
    --zone-name)
      ZONE_NAME="$2"
      shift 2
      ;;
    --zone-id)
      ZONE_ID="$2"
      shift 2
      ;;
    --fallback-host)
      FALLBACK_HOST="$2"
      shift 2
      ;;
    --cn-host)
      CN_HOST="$2"
      shift 2
      ;;
    --json-out)
      JSON_OUT="$2"
      shift 2
      ;;
    *)
      echo "❌ 未知参数: $1（支持: --dry-run | --apply | --deploy-worker | --zone-name | --zone-id | --fallback-host | --cn-host | --json-out）" >&2
      exit 2
      ;;
  esac
done

AUTH_ARGS=()
if [ -n "${CLOUDFLARE_EMAIL:-}" ] && [ -n "${CLOUDFLARE_GLOBAL_API_KEY:-}" ]; then
  AUTH_ARGS=(-H "X-Auth-Email: ${CLOUDFLARE_EMAIL}" -H "X-Auth-Key: ${CLOUDFLARE_GLOBAL_API_KEY}")
  AUTH_MODE="global_api_key"
elif [ -n "${CLOUDFLARE_ZONE_API_TOKEN:-}" ]; then
  AUTH_ARGS=(-H "Authorization: Bearer ${CLOUDFLARE_ZONE_API_TOKEN}")
  AUTH_MODE="zone_api_token"
elif [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
  AUTH_ARGS=(-H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}")
  AUTH_MODE="api_token"
else
  echo "❌ 未检测到 CLOUDFLARE_ZONE_API_TOKEN / CLOUDFLARE_API_TOKEN（或 CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY）。" >&2
  exit 1
fi

cf_api() {
  local method="$1"
  local endpoint="$2"
  local payload="${3:-}"
  if [ -n "${payload}" ]; then
    curl -sS -X "${method}" "https://api.cloudflare.com/client/v4${endpoint}" \
      "${AUTH_ARGS[@]}" \
      -H "Content-Type: application/json" \
      --data "${payload}"
  else
    curl -sS -X "${method}" "https://api.cloudflare.com/client/v4${endpoint}" \
      "${AUTH_ARGS[@]}"
  fi
}

echo "=== [1/5] 校验 Cloudflare 凭证与 Zone ID (zone=${ZONE_NAME}, fallback=${FALLBACK_HOST}, cn=${CN_HOST}, dry_run=${DRY_RUN}) ==="
if [ -z "${ZONE_ID}" ]; then
  ZONE_RESP="$(cf_api GET "/zones?name=${ZONE_NAME}")"
  ZONE_OK="$(echo "${ZONE_RESP}" | jq -r '.success // false')"
  ZONE_COUNT="$(echo "${ZONE_RESP}" | jq -r '(.result // []) | length')"
  if [ "${ZONE_OK}" != "true" ] || [ "${ZONE_COUNT}" = "0" ]; then
    echo "❌ 无法查询 ${ZONE_NAME} 的 Zone ID，请确认 Token 具备 'Zone:Zone:Read' 权限。" >&2
    echo "${ZONE_RESP}" | jq '{success, errors, messages}' >&2
    exit 1
  fi
  ZONE_ID="$(echo "${ZONE_RESP}" | jq -r '.result[0].id')"
  ZONE_PLAN="$(echo "${ZONE_RESP}" | jq -r '.result[0].plan.name // "unknown"')"
  echo "✅ Zone ID: ${ZONE_ID} (Plan: ${ZONE_PLAN})"
else
  echo "✅ 使用指定 Zone ID: ${ZONE_ID}"
fi

echo "=== [2/5] 检查/创建回退源占位 DNS 记录 (${FALLBACK_HOST} -> AAAA 100:: Proxied) ==="
EXISTING_FB_DNS="$(cf_api GET "/zones/${ZONE_ID}/dns_records?name=${FALLBACK_HOST}")"
EXISTING_FB_ID="$(echo "${EXISTING_FB_DNS}" | jq -r '.result[0].id // ""')"
EXISTING_FB_TYPE="$(echo "${EXISTING_FB_DNS}" | jq -r '.result[0].type // ""')"
EXISTING_FB_CONTENT="$(echo "${EXISTING_FB_DNS}" | jq -r '.result[0].content // ""')"
EXISTING_FB_PROXIED="$(echo "${EXISTING_FB_DNS}" | jq -r '.result[0].proxied // false')"

if [ -n "${EXISTING_FB_ID}" ] && [ "${EXISTING_FB_PROXIED}" = "true" ] && { [ "${EXISTING_FB_TYPE}" = "AAAA" ] || [ "${EXISTING_FB_TYPE}" = "A" ]; }; then
  echo "✅ 回退源 DNS 记录已存在且开启小黄云: ${FALLBACK_HOST} ${EXISTING_FB_TYPE} ${EXISTING_FB_CONTENT} (proxied=true)"
else
  FB_DNS_PAYLOAD="$(jq -n --arg name "${FALLBACK_HOST}" '{type: "AAAA", name: $name, content: "100::", ttl: 1, proxied: true, comment: "Cloudflare for SaaS Worker fallback origin for cn.sarvakosa.com"}')"
  if [ "${DRY_RUN}" = "1" ]; then
    echo "[dry-run] 将创建/更新 DNS 记录: ${FALLBACK_HOST} AAAA 100:: (proxied=true)"
  else
    if [ -n "${EXISTING_FB_ID}" ]; then
      FB_DNS_RESP="$(cf_api PUT "/zones/${ZONE_ID}/dns_records/${EXISTING_FB_ID}" "${FB_DNS_PAYLOAD}")"
    else
      FB_DNS_RESP="$(cf_api POST "/zones/${ZONE_ID}/dns_records" "${FB_DNS_PAYLOAD}")"
    fi
    if [ "$(echo "${FB_DNS_RESP}" | jq -r '.success // false')" != "true" ]; then
      echo "❌ 配置回退源 DNS 记录失败（请确认 Token 具备 'Zone:DNS:Edit' 权限）：" >&2
      echo "${FB_DNS_RESP}" | jq '{success, errors, messages}' >&2
      exit 1
    fi
    echo "✅ 已配置回退源占位 DNS: ${FALLBACK_HOST} AAAA 100:: (proxied=true)"
  fi
fi

echo "=== [3/5] 部署/检查 Cloudflare SaaS 代理 Worker (workers/cn-saas-proxy) ==="
if [ "${DEPLOY_WORKER}" = "1" ]; then
  if [ "${DRY_RUN}" = "1" ]; then
    echo "[dry-run] 将执行: npx --yes wrangler deploy --config workers/cn-saas-proxy/wrangler.toml"
  else
    CLOUDFLARE_API_TOKEN="${CLOUDFLARE_WORKERS_API_TOKEN:-${CLOUDFLARE_ZONE_API_TOKEN:-${CLOUDFLARE_API_TOKEN:-}}}" \
      npx --yes wrangler deploy --config workers/cn-saas-proxy/wrangler.toml
    echo "✅ 已部署 Worker: sarvakosa-cn-saas-proxy"
  fi
else
  ROUTES_RESP="$(cf_api GET "/zones/${ZONE_ID}/workers/routes" || true)"
  if [ "$(echo "${ROUTES_RESP}" | jq -r '.success // false')" = "true" ]; then
    echo "当前 Zone Workers Routes:"
    echo "${ROUTES_RESP}" | jq '[.result[]? | {pattern, script}]'
  else
    echo "ℹ️ 跳过部署 Worker（传入 --deploy-worker 可自动部署 workers/cn-saas-proxy）。"
  fi
fi

echo "=== [4/5] 配置 Cloudflare for SaaS Fallback Origin (${FALLBACK_HOST}) ==="
CUR_FALLBACK="$(cf_api GET "/zones/${ZONE_ID}/custom_hostnames/fallback_origin" || true)"
CUR_FB_ORIGIN="$(echo "${CUR_FALLBACK}" | jq -r '.result.origin // ""')"
CUR_FB_STATUS="$(echo "${CUR_FALLBACK}" | jq -r '.result.status // ""')"

if [ "${CUR_FB_ORIGIN}" = "${FALLBACK_HOST}" ] && [ -n "${CUR_FB_STATUS}" ]; then
  echo "✅ Fallback Origin 已配置: ${CUR_FB_ORIGIN} (status=${CUR_FB_STATUS})"
else
  FB_ORIGIN_PAYLOAD="$(jq -n --arg origin "${FALLBACK_HOST}" '{origin: $origin}')"
  if [ "${DRY_RUN}" = "1" ]; then
    echo "[dry-run] 将 PUT /zones/${ZONE_ID}/custom_hostnames/fallback_origin -> ${FALLBACK_HOST}"
  else
    SET_FB_RESP="$(cf_api PUT "/zones/${ZONE_ID}/custom_hostnames/fallback_origin" "${FB_ORIGIN_PAYLOAD}")"
    if [ "$(echo "${SET_FB_RESP}" | jq -r '.success // false')" != "true" ]; then
      echo "❌ 设置 Fallback Origin 失败（请确认已在 Cloudflare Dashboard -> SSL/TLS -> Custom Hostnames 开通免费的 Cloudflare for SaaS，且 Token 具备 'Zone:SSL and Certificates:Edit' 权限）：" >&2
      echo "${SET_FB_RESP}" | jq '{success, errors, messages}' >&2
      exit 1
    fi
    echo "✅ 已设置 Fallback Origin: $(echo "${SET_FB_RESP}" | jq -r '.result.origin') (status=$(echo "${SET_FB_RESP}" | jq -r '.result.status'))"
  fi
fi

echo "=== [5/5] 检查/创建 Custom Hostname (${CN_HOST}) 与 DNSPod 验证记录 ==="
EXISTING_CH="$(cf_api GET "/zones/${ZONE_ID}/custom_hostnames?hostname=${CN_HOST}" || true)"
EXISTING_CH_COUNT="$(echo "${EXISTING_CH}" | jq -r '(.result // []) | length')"

if [ "${EXISTING_CH_COUNT}" != "0" ]; then
  CH_OBJ="$(echo "${EXISTING_CH}" | jq '.result[0]')"
  echo "✅ 已找到 Custom Hostname: ${CN_HOST}"
else
  CH_PAYLOAD="$(jq -n --arg hostname "${CN_HOST}" '{
    hostname: $hostname,
    ssl: {
      method: "txt",
      type: "dv",
      settings: {
        http2: "on",
        min_tls_version: "1.2",
        tls_1_3: "on"
      }
    }
  }')"
  if [ "${DRY_RUN}" = "1" ]; then
    echo "[dry-run] 将 POST /zones/${ZONE_ID}/custom_hostnames 创建 ${CN_HOST} (TXT 验证, TLS 1.2+)"
    CH_OBJ='null'
  else
    CREATE_CH_RESP="$(cf_api POST "/zones/${ZONE_ID}/custom_hostnames" "${CH_PAYLOAD}")"
    if [ "$(echo "${CREATE_CH_RESP}" | jq -r '.success // false')" != "true" ]; then
      echo "❌ 创建 Custom Hostname (${CN_HOST}) 失败：" >&2
      echo "${CREATE_CH_RESP}" | jq '{success, errors, messages}' >&2
      exit 1
    fi
    CH_OBJ="$(echo "${CREATE_CH_RESP}" | jq '.result')"
    echo "✅ 已创建 Custom Hostname: ${CN_HOST}"
  fi
fi

if [ "${CH_OBJ}" != "null" ] && [ -n "${CH_OBJ}" ]; then
  echo "${CH_OBJ}" | jq '{
    id,
    hostname,
    status,
    ssl_status: .ssl.status,
    ssl_method: .ssl.method,
    ownership_verification,
    ssl_validation_records: (.ssl.validation_records // []),
    verification_errors: (.verification_errors // []),
    ssl_validation_errors: (.ssl.validation_errors // [])
  }'
fi

DCV_UUID_RESP="$(cf_api GET "/zones/${ZONE_ID}/dcv_delegation/uuid" || true)"
DCV_UUID="$(echo "${DCV_UUID_RESP}" | jq -r '.result.uuid // ""')"
DCV_TARGET=""
if [ -n "${DCV_UUID}" ]; then
  DCV_TARGET="${CN_HOST}.${DCV_UUID}.dcv.cloudflare.com"
  echo ""
  echo "📌 推荐在 DNSPod (cn.sarvakosa.com 子域 Zone) 配置 Delegated DCV 自动续期记录："
  echo "   主机记录: _acme-challenge"
  echo "   记录类型: CNAME"
  echo "   记录值:   ${DCV_TARGET}"
fi

if [ -n "${JSON_OUT}" ]; then
  mkdir -p "$(dirname "${JSON_OUT}")"
  CH_SUMMARY='null'
  if [ "${CH_OBJ}" != "null" ] && [ -n "${CH_OBJ}" ]; then
    CH_SUMMARY="$(echo "${CH_OBJ}" | jq '{
      id,
      hostname,
      status,
      ssl_status: .ssl.status,
      ssl_method: .ssl.method,
      ownership_verification,
      ssl_validation_records: (.ssl.validation_records // []),
      verification_errors: (.verification_errors // []),
      ssl_validation_errors: (.ssl.validation_errors // [])
    }')"
  fi
  jq -n \
    --arg zone_id "${ZONE_ID}" \
    --arg zone_name "${ZONE_NAME}" \
    --arg fallback_host "${FALLBACK_HOST}" \
    --arg cn_host "${CN_HOST}" \
    --arg dcv_uuid "${DCV_UUID}" \
    --arg dcv_target "${DCV_TARGET}" \
    --argjson custom_hostname "${CH_SUMMARY}" \
    '{
      zone_id: $zone_id,
      zone_name: $zone_name,
      fallback_host: $fallback_host,
      cn_host: $cn_host,
      dcv_delegation_uuid: (if $dcv_uuid == "" then null else $dcv_uuid end),
      dcv_delegation_target: (if $dcv_target == "" then null else $dcv_target end),
      custom_hostname: $custom_hostname
    }' > "${JSON_OUT}"
  echo "📄 Setup JSON written: ${JSON_OUT}"
fi

echo ""
echo "🎉 下一步：在 DNSPod (cn.sarvakosa.com) 添加上述 TXT 所有权验证记录与 _acme-challenge DCV 记录，待 status 和 ssl_status 均为 active 后，运行 scripts/verify-cf-preferred-domains.mjs --mode preflight！"
