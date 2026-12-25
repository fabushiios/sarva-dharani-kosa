#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Cloudflare for SaaS 自动化初始化脚本（支持 `cn-subdomain` 与 `apex-hybrid` 父 Zone 双模式）
#
# 模式 1 (`--architecture cn-subdomain`, 默认):
#   在 sarvakosa.com Zone 中配置 fallback.sarvakosa.com + Custom Hostname = cn.sarvakosa.com
#
# 模式 2 (`--architecture apex-hybrid`, 纯方案 D 父 Zone 模式):
#   在独立中转/父 Zone（例如 371080.xyz，NS 托管在 Cloudflare Free）中：
#     1. 默认【完全保留】父 Zone 已有全区协议设置（不改动 HTTP/3、最低 TLS 版本、ECH、0-RTT），
#        保护复用父站点自身生产业务；仅在专用空父域显式传入 `--modify-zone-settings` 且未启用
#        `--exclude-parent-site` 时才批量调整全区设置。
#     2. 幂等创建 fallback.<parent-zone> -> AAAA 100:: (Proxied)
#     3. 可选部署 workers/cn-saas-proxy（wrangler.parent-zone.toml）并通过 Cloudflare API
#        在父 Zone 绑定 Worker Route（支持 `--exclude-parent-site` 放行父站点自身流量）
#     4. 配置 Cloudflare for SaaS Fallback Origin = fallback.<parent-zone>
#     5. 幂等创建 Custom Hostnames（默认 `sarvakosa.com,www.sarvakosa.com`，可选附加 `cn.sarvakosa.com`）
#        并导出所有 TXT 所有权验证与 Delegated DCV `_acme-challenge` 自动续期记录
#
# 干跑保护（--dry-run，默认开启）:
#   - `cf_api()` 层硬拦截任何非 GET/HEAD 请求（触发直接 exit 99，绝不向 Cloudflare 发起写操作）
#   - `run_wrangler_deploy()` 层硬拦截任何 dry-run 下的 Wrangler 部署（触发直接 exit 99）
#   - `upsert_worker_route()` 与各步骤均内置独立 `DRY_RUN=1` 保护，只读查询并输出变更计划
#
# 所需 Cloudflare API Token 权限：
#   - Zone -> Zone -> Read
#   - Zone -> Zone Settings -> Read          (可选，仅只读展示当前设置；仅显式 --modify-zone-settings 时需 Edit)
#   - Zone -> DNS -> Edit
#   - Zone -> SSL and Certificates -> Edit   (Custom Hostnames / Cloudflare for SaaS)
#   - Zone -> Workers Routes -> Edit         (与 --deploy-worker 配合)
#   - Account -> Workers Scripts -> Edit     (仅 --deploy-worker 时需要)
#
# 用法示例：
#   # 复用已有父站点安全干跑（含 Worker 路由规划，零写操作，默认放行父站点并保留父区全部设置）：
#   bash scripts/cf-setup-saas-preferred.sh \
#     --architecture apex-hybrid \
#     --zone-name 371080.xyz \
#     --dry-run --deploy-worker \
#     --json-out outputs/saas-setup.json
# ==============================================================================

ARCHITECTURE="${ROUTING_MODE:-cn-subdomain}"
ZONE_NAME="${CF_SAAS_ZONE_NAME:-${CF_ZONE_NAME:-sarvakosa.com}}"
ZONE_ID=""
EXPLICIT_ZONE_ID=0
FALLBACK_HOST="${CF_FALLBACK_TARGET:-}"
CN_HOST="${CF_CN_HOST:-cn.sarvakosa.com}"
CUSTOM_HOSTNAMES_RAW="${CF_CUSTOM_HOSTNAMES:-}"
WEB_ANALYTICS_TOKEN="${CF_WEB_ANALYTICS_TOKEN:-}"
EXCLUDE_PARENT_SITE="${CF_EXCLUDE_PARENT_SITE:-}"
MODIFY_ZONE_SETTINGS="${CF_MODIFY_ZONE_SETTINGS:-0}"
CLOUDFLARE_API_BASE="${CLOUDFLARE_API_BASE:-https://api.cloudflare.com/client/v4}"
DRY_RUN=1
DEPLOY_WORKER=0
JSON_OUT=""

normalize_bool() {
  case "$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|on) echo "1" ;;
    *) echo "0" ;;
  esac
}

json_or_empty() {
  if [ -n "${1:-}" ]; then
    printf '%s' "$1"
  else
    printf '{}'
  fi
}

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
    --architecture)
      ARCHITECTURE="$2"
      shift 2
      ;;
    --zone-name)
      ZONE_NAME="$2"
      shift 2
      ;;
    --zone-id)
      ZONE_ID="$2"
      EXPLICIT_ZONE_ID=1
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
    --custom-hostnames)
      CUSTOM_HOSTNAMES_RAW="$2"
      shift 2
      ;;
    --web-analytics-token)
      WEB_ANALYTICS_TOKEN="$2"
      shift 2
      ;;
    --exclude-parent-site)
      EXCLUDE_PARENT_SITE=1
      shift
      ;;
    --no-exclude-parent-site)
      EXCLUDE_PARENT_SITE=0
      shift
      ;;
    --modify-zone-settings)
      MODIFY_ZONE_SETTINGS=1
      shift
      ;;
    --preserve-zone-settings)
      MODIFY_ZONE_SETTINGS=0
      shift
      ;;
    --json-out)
      JSON_OUT="$2"
      shift 2
      ;;
    *)
      echo "❌ 未知参数: $1（支持: --dry-run | --apply | --deploy-worker | --architecture | --zone-name | --zone-id | --fallback-host | --cn-host | --custom-hostnames | --web-analytics-token | --exclude-parent-site | --no-exclude-parent-site | --modify-zone-settings | --preserve-zone-settings | --json-out）" >&2
      exit 2
      ;;
  esac
done

case "${ARCHITECTURE}" in
  apex-hybrid|apex|hybrid)
    ARCHITECTURE="apex-hybrid"
    ;;
  *)
    ARCHITECTURE="cn-subdomain"
    ;;
esac

if [ -z "${EXCLUDE_PARENT_SITE}" ]; then
  if [ "${ARCHITECTURE}" = "apex-hybrid" ]; then
    EXCLUDE_PARENT_SITE=1
  else
    EXCLUDE_PARENT_SITE=0
  fi
fi

EXCLUDE_PARENT_SITE="$(normalize_bool "${EXCLUDE_PARENT_SITE}")"
MODIFY_ZONE_SETTINGS="$(normalize_bool "${MODIFY_ZONE_SETTINGS}")"

if [ "${ARCHITECTURE}" = "apex-hybrid" ]; then
  if [ "${EXPLICIT_ZONE_ID}" = "0" ]; then
    ZONE_ID="${CLOUDFLARE_SAAS_ZONE_ID:-}"
  fi
  if [ "${ZONE_NAME}" = "sarvakosa.com" ]; then
    echo "❌ apex-hybrid 模式必须使用独立的 Cloudflare 父 Zone（中转域名，不能是 sarvakosa.com 自身），请传入 --zone-name <你的中转域名> 或配置仓库变量 CF_SAAS_ZONE_NAME。" >&2
    exit 2
  fi
  if [ "${EXCLUDE_PARENT_SITE}" = "1" ] && [ "${MODIFY_ZONE_SETTINGS}" = "1" ]; then
    echo "❌ 冲突参数：复用已有父站点（--exclude-parent-site，apex-hybrid 默认开启）时禁止启用 --modify-zone-settings 修改全区设置，以免改变父站点自身的 HTTP/3、TLS 最低版本等生产配置；仅专用空父域可显式传入 --no-exclude-parent-site --modify-zone-settings。" >&2
    exit 2
  fi
  if [ -z "${FALLBACK_HOST}" ] || [ "${FALLBACK_HOST}" = "fallback.sarvakosa.com" ]; then
    FALLBACK_HOST="fallback.${ZONE_NAME}"
  fi
  if [ -z "${CUSTOM_HOSTNAMES_RAW}" ]; then
    CUSTOM_HOSTNAMES_RAW="sarvakosa.com,www.sarvakosa.com"
  fi
else
  if [ "${EXPLICIT_ZONE_ID}" = "0" ]; then
    ZONE_ID="${CLOUDFLARE_ZONE_ID:-}"
  fi
  if [ -z "${FALLBACK_HOST}" ]; then
    FALLBACK_HOST="fallback.sarvakosa.com"
  fi
  if [ -z "${CUSTOM_HOSTNAMES_RAW}" ]; then
    CUSTOM_HOSTNAMES_RAW="${CN_HOST}"
  fi
fi

IFS=',' read -r -a CUSTOM_HOSTNAMES <<< "${CUSTOM_HOSTNAMES_RAW}"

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
  local upper_method
  upper_method="$(printf '%s' "${method}" | tr '[:lower:]' '[:upper:]')"
  if [ "${DRY_RUN}" = "1" ] && [ "${upper_method}" != "GET" ] && [ "${upper_method}" != "HEAD" ]; then
    echo "❌ [dry-run guard] Refusing mutating Cloudflare API request: ${upper_method} ${endpoint}" >&2
    exit 99
  fi
  if [ -n "${payload}" ]; then
    curl -sS -X "${upper_method}" "${CLOUDFLARE_API_BASE%/}${endpoint}" \
      "${AUTH_ARGS[@]}" \
      -H "Content-Type: application/json" \
      --data "${payload}"
  else
    curl -sS -X "${upper_method}" "${CLOUDFLARE_API_BASE%/}${endpoint}" \
      "${AUTH_ARGS[@]}"
  fi
}

run_wrangler_deploy() {
  if [ "${DRY_RUN}" = "1" ]; then
    echo "❌ [dry-run guard] Refusing wrangler deploy while DRY_RUN=1: $*" >&2
    exit 99
  fi
  CLOUDFLARE_API_TOKEN="${CLOUDFLARE_WORKERS_API_TOKEN:-${CLOUDFLARE_ZONE_API_TOKEN:-${CLOUDFLARE_API_TOKEN:-}}}" \
    npx --yes wrangler deploy "$@"
}

echo "=== [1/6] 校验 Cloudflare 凭证与 Zone ID (arch=${ARCHITECTURE}, zone=${ZONE_NAME}, fallback=${FALLBACK_HOST}, hostnames=${CUSTOM_HOSTNAMES_RAW}, dry_run=${DRY_RUN}, deploy_worker=${DEPLOY_WORKER}, exclude_parent_site=${EXCLUDE_PARENT_SITE}, modify_zone_settings=${MODIFY_ZONE_SETTINGS}) ==="
if [ -z "${ZONE_ID}" ]; then
  ZONE_RESP="$(cf_api GET "/zones?name=${ZONE_NAME}")"
  ZONE_OK="$(echo "${ZONE_RESP}" | jq -r '.success // false')"
  ZONE_COUNT="$(echo "${ZONE_RESP}" | jq -r '(.result // []) | length')"
  if [ "${ZONE_OK}" != "true" ] || [ "${ZONE_COUNT}" = "0" ]; then
    echo "❌ 无法查询 ${ZONE_NAME} 的 Zone ID，请确认域名已接入 Cloudflare 且 Token 具备 'Zone:Zone:Read' 权限。" >&2
    echo "${ZONE_RESP}" | jq '{success, errors, messages}' >&2
    exit 1
  fi
  ZONE_ID="$(echo "${ZONE_RESP}" | jq -r '.result[0].id')"
  ZONE_PLAN="$(echo "${ZONE_RESP}" | jq -r '.result[0].plan.name // "unknown"')"
  echo "✅ Zone ID: ${ZONE_ID} (Plan: ${ZONE_PLAN})"
else
  echo "✅ 使用指定 Zone ID: ${ZONE_ID}"
fi

echo "=== [2/6] 父 Zone 全区协议设置检查（默认保留已有设置，不修改复用父站点配置） ==="
ZONE_SETTINGS_ACTION="skipped"
if [ "${ARCHITECTURE}" = "apex-hybrid" ]; then
  if [ "${MODIFY_ZONE_SETTINGS}" = "0" ]; then
    ZONE_SETTINGS_ACTION="preserved"
    CUR_SETTINGS_RESP="$(cf_api GET "/zones/${ZONE_ID}/settings" || true)"
    if [ "$(echo "${CUR_SETTINGS_RESP}" | jq -r '.success // false' 2>/dev/null || echo false)" = "true" ]; then
      CUR_SETTINGS_SUMMARY="$(echo "${CUR_SETTINGS_RESP}" | jq -r '[.result[]? | select(.id == "ech" or .id == "http3" or .id == "0rtt" or .id == "min_tls_version" or .id == "always_use_https") | "\(.id)=\(.value)"] | join(", ")')"
      if [ -n "${CUR_SETTINGS_SUMMARY}" ]; then
        echo "ℹ️ 当前父 Zone (${ZONE_NAME}) 全区设置（只读）: ${CUR_SETTINGS_SUMMARY}"
      fi
    fi
    echo "⏭️ 保留父 Zone (${ZONE_NAME}) 已有全区设置（不发送 PATCH /settings；不修改 HTTP/3、最低 TLS 版本、ECH、0-RTT 等全区参数）。"
  else
    SETTINGS_PAYLOAD='{"items":[{"id":"ech","value":"off"},{"id":"http3","value":"off"},{"id":"0rtt","value":"off"},{"id":"brotli","value":"on"},{"id":"min_tls_version","value":"1.2"},{"id":"always_use_https","value":"on"}]}'
    if [ "${DRY_RUN}" = "1" ]; then
      ZONE_SETTINGS_ACTION="dry-run-patch"
      echo "[dry-run] 将 PATCH /zones/${ZONE_ID}/settings 关闭 ECH / HTTP3 / 0-RTT 并开启 Brotli / TLS 1.2+（仅因显式启用 --modify-zone-settings）"
    else
      SETTINGS_RC=0
      SETTINGS_RESP="$(cf_api PATCH "/zones/${ZONE_ID}/settings" "${SETTINGS_PAYLOAD}")" || SETTINGS_RC=$?
      if [ "${SETTINGS_RC}" -eq 99 ]; then
        exit 99
      fi
      if [ "${SETTINGS_RC}" -eq 0 ] && [ "$(json_or_empty "${SETTINGS_RESP}" | jq -r '.success // false' 2>/dev/null || echo false)" = "true" ]; then
        ZONE_SETTINGS_ACTION="patched"
        echo "✅ 已对专用父 Zone (${ZONE_NAME}) 关闭 ECH / HTTP3 / 0-RTT"
      else
        ZONE_SETTINGS_ACTION="patch-failed"
        echo "⚠️ 批量设置父 Zone 协议参数未完全成功（请确认 Token 具备 Zone:Zone Settings:Edit，可稍后单独关闭 ECH）：" >&2
        json_or_empty "${SETTINGS_RESP}" | jq '{success, errors}' >&2 || true
      fi
    fi
  fi
else
  echo "ℹ️ cn-subdomain 模式下由 cf-optimize-zone.yml 管理协议设置，跳过。"
fi

echo "=== [3/6] 检查/创建回退源占位 DNS 记录 (${FALLBACK_HOST} -> AAAA 100:: Proxied) ==="
EXISTING_FB_DNS="$(cf_api GET "/zones/${ZONE_ID}/dns_records?name=${FALLBACK_HOST}")"
EXISTING_FB_ID="$(echo "${EXISTING_FB_DNS}" | jq -r '.result[0].id // ""')"
EXISTING_FB_TYPE="$(echo "${EXISTING_FB_DNS}" | jq -r '.result[0].type // ""')"
EXISTING_FB_CONTENT="$(echo "${EXISTING_FB_DNS}" | jq -r '.result[0].content // ""')"
EXISTING_FB_PROXIED="$(echo "${EXISTING_FB_DNS}" | jq -r '.result[0].proxied // false')"

if [ -n "${EXISTING_FB_ID}" ] && [ "${EXISTING_FB_PROXIED}" = "true" ] && { [ "${EXISTING_FB_TYPE}" = "AAAA" ] || [ "${EXISTING_FB_TYPE}" = "A" ]; }; then
  echo "✅ 回退源 DNS 记录已存在且开启小黄云: ${FALLBACK_HOST} ${EXISTING_FB_TYPE} ${EXISTING_FB_CONTENT} (proxied=true)"
else
  FB_DNS_PAYLOAD="$(jq -n --arg name "${FALLBACK_HOST}" --arg comment "Cloudflare for SaaS Worker fallback origin (${ARCHITECTURE})" '{type: "AAAA", name: $name, content: "100::", ttl: 1, proxied: true, comment: $comment}')"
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

echo "=== [4/6] 部署/检查 Cloudflare SaaS 代理 Worker (workers/cn-saas-proxy) ==="
PLANNED_ROUTES_JSON='[]'

record_worker_route_plan() {
  local pattern="$1"
  local script_name="$2"
  local action="$3"
  PLANNED_ROUTES_JSON="$(jq -n \
    --argjson arr "${PLANNED_ROUTES_JSON}" \
    --arg pattern "${pattern}" \
    --arg script "${script_name}" \
    --arg action "${action}" \
    '$arr + [{pattern: $pattern, script: (if $script == "" then null else $script end), action: $action}]')"
}

upsert_worker_route() {
  local pattern="$1"
  local script_name="$2"
  local routes_resp="$3"
  local existing_id existing_script payload resp
  existing_id="$(json_or_empty "${routes_resp}" | jq -r --arg pat "${pattern}" '([.result[]? | select(.pattern == $pat)][0].id) // ""')"
  existing_script="$(json_or_empty "${routes_resp}" | jq -r --arg pat "${pattern}" '([.result[]? | select(.pattern == $pat)][0].script) // ""')"
  if [ -n "${script_name}" ]; then
    payload="$(jq -n --arg pat "${pattern}" --arg script "${script_name}" '{pattern: $pat, script: $script}')"
  else
    payload="$(jq -n --arg pat "${pattern}" '{pattern: $pat}')"
  fi
  if [ -n "${existing_id}" ]; then
    if [ "${existing_script}" = "${script_name}" ]; then
      echo "✅ 父 Zone Worker 路由 ${pattern} 已绑定 -> ${script_name:-None(放行原站)}"
      record_worker_route_plan "${pattern}" "${script_name}" "unchanged"
      return 0
    fi
    if [ "${DRY_RUN}" = "1" ]; then
      echo "[dry-run] 将 PUT /zones/${ZONE_ID}/workers/routes/${existing_id}: ${pattern} -> ${script_name:-None(放行原站)} (当前: ${existing_script:-None})"
      record_worker_route_plan "${pattern}" "${script_name}" "dry-run-update"
      return 0
    fi
    resp="$(cf_api PUT "/zones/${ZONE_ID}/workers/routes/${existing_id}" "${payload}")"
    if [ "$(echo "${resp}" | jq -r '.success // false')" != "true" ]; then
      echo "❌ 更新父 Zone Worker 路由 ${pattern} 失败：" >&2
      echo "${resp}" | jq '{success, errors, messages}' >&2
      exit 1
    fi
    echo "✅ 已更新父 Zone Worker 路由 ${pattern} -> ${script_name:-None(放行原站)}"
    record_worker_route_plan "${pattern}" "${script_name}" "updated"
  else
    if [ "${DRY_RUN}" = "1" ]; then
      echo "[dry-run] 将 POST /zones/${ZONE_ID}/workers/routes: ${pattern} -> ${script_name:-None(放行原站)}"
      record_worker_route_plan "${pattern}" "${script_name}" "dry-run-create"
      return 0
    fi
    resp="$(cf_api POST "/zones/${ZONE_ID}/workers/routes" "${payload}")"
    if [ "$(echo "${resp}" | jq -r '.success // false')" != "true" ]; then
      echo "❌ 创建父 Zone Worker 路由 ${pattern} 失败（请确认 Token 具备 'Zone:Workers Routes:Edit' 权限）：" >&2
      echo "${resp}" | jq '{success, errors, messages}' >&2
      exit 1
    fi
    echo "✅ 已创建父 Zone Worker 路由 ${pattern} -> ${script_name:-None(放行原站)}"
    record_worker_route_plan "${pattern}" "${script_name}" "created"
  fi
}

if [ "${DEPLOY_WORKER}" = "1" ]; then
  WRANGLER_EXTRA_VARS=()
  if [ -n "${WEB_ANALYTICS_TOKEN}" ]; then
    WRANGLER_EXTRA_VARS+=(--var "CF_WEB_ANALYTICS_TOKEN:${WEB_ANALYTICS_TOKEN}")
  fi

  if [ "${ARCHITECTURE}" = "apex-hybrid" ]; then
    WORKER_SCRIPT_NAME="sarvakosa-apex-saas-proxy"
    WRANGLER_CFG="workers/cn-saas-proxy/wrangler.parent-zone.toml"
    if [ "${DRY_RUN}" = "1" ]; then
      echo "[dry-run] 将部署 ${WORKER_SCRIPT_NAME} (${WRANGLER_CFG}, FALLBACK_HOST=${FALLBACK_HOST}, webAnalytics=$([ -n "${WEB_ANALYTICS_TOKEN}" ] && echo on || echo off), excludeParentSite=${EXCLUDE_PARENT_SITE})"
      ROUTES_RESP="$(cf_api GET "/zones/${ZONE_ID}/workers/routes" || echo '{"success":false,"result":[]}')"
      if [ "$(json_or_empty "${ROUTES_RESP}" | jq -r '.success // false' 2>/dev/null || echo false)" != "true" ]; then
        echo "⚠️ 无法只读查询当前 Workers Routes（可能缺少 Zone:Workers Routes:Read 权限），将按空路由表输出干跑计划。" >&2
      fi
      if [ "${EXCLUDE_PARENT_SITE}" = "1" ]; then
        upsert_worker_route "${ZONE_NAME}/*" "" "${ROUTES_RESP}"
        upsert_worker_route "*.${ZONE_NAME}/*" "" "${ROUTES_RESP}"
        upsert_worker_route "${FALLBACK_HOST}/*" "${WORKER_SCRIPT_NAME}" "${ROUTES_RESP}"
      fi
      upsert_worker_route "*/*" "${WORKER_SCRIPT_NAME}" "${ROUTES_RESP}"
    else
      run_wrangler_deploy --config "${WRANGLER_CFG}" \
        --var "FALLBACK_HOST:${FALLBACK_HOST}" \
        --var "CANONICAL_HOST:sarvakosa.com" \
        --var "REDIRECT_WWW_TO_CANONICAL:true" \
        --var "REDIRECT_CN_TO_CANONICAL:${RETIRE_CN_REDIRECT:-true}" \
        ${WRANGLER_EXTRA_VARS[@]+"${WRANGLER_EXTRA_VARS[@]}"}
      echo "✅ 已部署父 Zone 代理 Worker: ${WORKER_SCRIPT_NAME} (Web Analytics=$([ -n "${WEB_ANALYTICS_TOKEN}" ] && echo enabled || echo disabled))"

      # Idempotently bind Parent Zone routes.
      # When reusing an active parent site, bind parent bypass routes FIRST so */* never hijacks the parent site even briefly.
      ROUTES_RESP="$(cf_api GET "/zones/${ZONE_ID}/workers/routes")"
      if [ "${EXCLUDE_PARENT_SITE}" = "1" ]; then
        upsert_worker_route "${ZONE_NAME}/*" "" "${ROUTES_RESP}"
        upsert_worker_route "*.${ZONE_NAME}/*" "" "${ROUTES_RESP}"
        upsert_worker_route "${FALLBACK_HOST}/*" "${WORKER_SCRIPT_NAME}" "${ROUTES_RESP}"
        ROUTES_RESP="$(cf_api GET "/zones/${ZONE_ID}/workers/routes")"
      fi
      upsert_worker_route "*/*" "${WORKER_SCRIPT_NAME}" "${ROUTES_RESP}"
    fi
  else
    if [ "${DRY_RUN}" = "1" ]; then
      echo "[dry-run] 将执行: npx --yes wrangler deploy --config workers/cn-saas-proxy/wrangler.toml (webAnalytics=$([ -n "${WEB_ANALYTICS_TOKEN}" ] && echo on || echo off))"
    else
      run_wrangler_deploy --config workers/cn-saas-proxy/wrangler.toml \
        ${WRANGLER_EXTRA_VARS[@]+"${WRANGLER_EXTRA_VARS[@]}"}
      echo "✅ 已部署 Worker: sarvakosa-cn-saas-proxy"
    fi
  fi
else
  ROUTES_RESP="$(cf_api GET "/zones/${ZONE_ID}/workers/routes" || true)"
  if [ "$(json_or_empty "${ROUTES_RESP}" | jq -r '.success // false' 2>/dev/null || echo false)" = "true" ]; then
    echo "当前 Zone Workers Routes:"
    echo "${ROUTES_RESP}" | jq '[.result[]? | {pattern, script}]'
  else
    echo "ℹ️ 跳过部署 Worker（传入 --deploy-worker 可自动部署 workers/cn-saas-proxy）。"
  fi
fi

echo "=== [5/6] 配置 Cloudflare for SaaS Fallback Origin (${FALLBACK_HOST}) ==="
CUR_FALLBACK="$(cf_api GET "/zones/${ZONE_ID}/custom_hostnames/fallback_origin" || true)"
CUR_FB_ORIGIN="$(json_or_empty "${CUR_FALLBACK}" | jq -r '.result.origin // ""' 2>/dev/null || true)"
CUR_FB_STATUS="$(json_or_empty "${CUR_FALLBACK}" | jq -r '.result.status // ""' 2>/dev/null || true)"

if [ "${CUR_FB_ORIGIN}" = "${FALLBACK_HOST}" ] && [ -n "${CUR_FB_STATUS}" ]; then
  echo "✅ Fallback Origin 已配置: ${CUR_FB_ORIGIN} (status=${CUR_FB_STATUS})"
else
  FB_ORIGIN_PAYLOAD="$(jq -n --arg origin "${FALLBACK_HOST}" '{origin: $origin}')"
  if [ "${DRY_RUN}" = "1" ]; then
    echo "[dry-run] 将 PUT /zones/${ZONE_ID}/custom_hostnames/fallback_origin -> ${FALLBACK_HOST}"
  else
    SET_FB_RESP="$(cf_api PUT "/zones/${ZONE_ID}/custom_hostnames/fallback_origin" "${FB_ORIGIN_PAYLOAD}")"
    if [ "$(echo "${SET_FB_RESP}" | jq -r '.success // false')" != "true" ]; then
      echo "❌ 设置 Fallback Origin 失败（请确认已在 Cloudflare Dashboard -> ${ZONE_NAME} -> SSL/TLS -> Custom Hostnames 开通免费的 Cloudflare for SaaS，且 Token 具备 'Zone:SSL and Certificates:Edit' 权限）：" >&2
      echo "${SET_FB_RESP}" | jq '{success, errors, messages}' >&2
      exit 1
    fi
    echo "✅ 已设置 Fallback Origin: $(echo "${SET_FB_RESP}" | jq -r '.result.origin') (status=$(echo "${SET_FB_RESP}" | jq -r '.result.status'))"
  fi
fi

echo "=== [6/6] 检查/创建 Custom Hostnames (${CUSTOM_HOSTNAMES_RAW}) 与 DNSPod 验证记录 ==="
DCV_UUID_RESP="$(cf_api GET "/zones/${ZONE_ID}/dcv_delegation/uuid" || true)"
DCV_UUID="$(json_or_empty "${DCV_UUID_RESP}" | jq -r '.result.uuid // ""' 2>/dev/null || true)"

CH_ARRAY_JSON='[]'
DCV_MAP_JSON='{}'
FIRST_CH_JSON='null'
FIRST_DCV_TARGET=''

for raw_host in "${CUSTOM_HOSTNAMES[@]}"; do
  H="$(echo "${raw_host}" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  [ -z "${H}" ] && continue

  EXISTING_CH="$(cf_api GET "/zones/${ZONE_ID}/custom_hostnames?hostname=${H}" || true)"
  EXISTING_CH_COUNT="$(json_or_empty "${EXISTING_CH}" | jq -r '(.result // []) | length' 2>/dev/null || echo 0)"
  CH_OBJ='null'

  if [ "${EXISTING_CH_COUNT:-0}" != "0" ]; then
    CH_OBJ="$(echo "${EXISTING_CH}" | jq '.result[0]')"
    echo "✅ 已找到 Custom Hostname: ${H}"
  else
    CH_PAYLOAD="$(jq -n --arg hostname "${H}" '{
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
      echo "[dry-run] 将 POST /zones/${ZONE_ID}/custom_hostnames 创建 ${H} (TXT 验证, TLS 1.2+)"
    else
      CREATE_CH_RESP="$(cf_api POST "/zones/${ZONE_ID}/custom_hostnames" "${CH_PAYLOAD}")"
      if [ "$(echo "${CREATE_CH_RESP}" | jq -r '.success // false')" != "true" ]; then
        echo "❌ 创建 Custom Hostname (${H}) 失败：" >&2
        echo "${CREATE_CH_RESP}" | jq '{success, errors, messages}' >&2
        exit 1
      fi
      CH_OBJ="$(echo "${CREATE_CH_RESP}" | jq '.result')"
      echo "✅ 已创建 Custom Hostname: ${H}"
    fi
  fi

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
    echo "${CH_SUMMARY}" | jq .
    CH_ARRAY_JSON="$(jq -n --argjson arr "${CH_ARRAY_JSON}" --argjson item "${CH_SUMMARY}" '$arr + [$item]')"
    if [ "${FIRST_CH_JSON}" = "null" ]; then
      FIRST_CH_JSON="${CH_SUMMARY}"
    fi
  fi

  if [ -n "${DCV_UUID}" ]; then
    H_DCV_TARGET="${H}.${DCV_UUID}.dcv.cloudflare.com"
    DCV_MAP_JSON="$(jq -n --argjson m "${DCV_MAP_JSON}" --arg k "${H}" --arg v "${H_DCV_TARGET}" '$m + {($k): $v}')"
    if [ -z "${FIRST_DCV_TARGET}" ]; then
      FIRST_DCV_TARGET="${H_DCV_TARGET}"
    fi
    echo "📌 Delegated DCV 自动续期记录 (${H}):"
    echo "   _acme-challenge.${H}  CNAME  ${H_DCV_TARGET}"
  fi
done

if [ -n "${JSON_OUT}" ]; then
  mkdir -p "$(dirname "${JSON_OUT}")"
  jq -n \
    --arg architecture "${ARCHITECTURE}" \
    --arg zone_id "${ZONE_ID}" \
    --arg zone_name "${ZONE_NAME}" \
    --arg fallback_host "${FALLBACK_HOST}" \
    --arg cn_host "${CN_HOST}" \
    --arg dcv_uuid "${DCV_UUID}" \
    --arg dcv_target "${FIRST_DCV_TARGET}" \
    --arg zone_settings_action "${ZONE_SETTINGS_ACTION}" \
    --argjson dry_run "$([ "${DRY_RUN}" = "1" ] && echo true || echo false)" \
    --argjson deploy_worker "$([ "${DEPLOY_WORKER}" = "1" ] && echo true || echo false)" \
    --argjson exclude_parent_site "$([ "${EXCLUDE_PARENT_SITE}" = "1" ] && echo true || echo false)" \
    --argjson modify_zone_settings "$([ "${MODIFY_ZONE_SETTINGS}" = "1" ] && echo true || echo false)" \
    --argjson planned_worker_routes "${PLANNED_ROUTES_JSON}" \
    --argjson dcv_targets "${DCV_MAP_JSON}" \
    --argjson custom_hostname "${FIRST_CH_JSON}" \
    --argjson custom_hostnames "${CH_ARRAY_JSON}" \
    '{
      architecture: $architecture,
      dry_run: $dry_run,
      deploy_worker: $deploy_worker,
      exclude_parent_site: $exclude_parent_site,
      modify_zone_settings: $modify_zone_settings,
      zone_settings_action: $zone_settings_action,
      planned_worker_routes: $planned_worker_routes,
      zone_id: $zone_id,
      zone_name: $zone_name,
      fallback_host: $fallback_host,
      cn_host: $cn_host,
      dcv_delegation_uuid: (if $dcv_uuid == "" then null else $dcv_uuid end),
      dcv_delegation_target: (if $dcv_target == "" then null else $dcv_target end),
      dcv_delegation_targets: $dcv_targets,
      custom_hostname: $custom_hostname,
      custom_hostnames: $custom_hostnames
    }' > "${JSON_OUT}"
  echo "📄 Setup JSON written: ${JSON_OUT}"
fi

echo ""
if [ "${ARCHITECTURE}" = "apex-hybrid" ]; then
  echo "🎉 下一步：在 DNSPod (sarvakosa.com 根域) 同步上述 TXT 所有权验证与 _acme-challenge DCV 记录，待证书 Active 且邮件替代方案实测保存后，运行 verify-cf-preferred-domains.mjs --architecture apex-hybrid --mode preflight！"
else
  echo "🎉 下一步：在 DNSPod (cn.sarvakosa.com) 添加上述 TXT 所有权验证记录与 _acme-challenge DCV 记录，待 status 和 ssl_status 均为 active 后，运行 scripts/verify-cf-preferred-domains.mjs --mode preflight！"
fi
