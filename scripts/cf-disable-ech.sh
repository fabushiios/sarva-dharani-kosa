#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# 关闭 Cloudflare ECH (Encrypted Client Hello) 配置脚本
#
# 背景：
#   Cloudflare 免费套餐默认开启 ECH 并在 DNS HTTPS (Type 65) 记录中下发
#   outer SNI = cloudflare-ech.com，导致国内安卓微信 / Chrome（开启安全 DNS 时）
#   触发中间网络设备 TCP RST (net::ERR_CONNECTION_RESET)。
#
# 用法：
#   export CLOUDFLARE_API_TOKEN="你的_API_Token"   # 需具备 Zone:Read + Zone Settings:Edit
#   bash scripts/cf-disable-ech.sh [sarvakosa.com]
#
# 或使用 Global API Key：
#   export CLOUDFLARE_EMAIL="你的邮箱"
#   export CLOUDFLARE_GLOBAL_API_KEY="你的_Global_API_Key"
#   bash scripts/cf-disable-ech.sh [sarvakosa.com]
# ==============================================================================

ZONE_NAME="${1:-${CF_ZONE_NAME:-sarvakosa.com}}"
ZONE_ID="${CLOUDFLARE_ZONE_ID:-}"

AUTH_ARGS=()
if [ -n "${CLOUDFLARE_EMAIL:-}" ] && [ -n "${CLOUDFLARE_GLOBAL_API_KEY:-}" ]; then
  AUTH_ARGS=(-H "X-Auth-Email: ${CLOUDFLARE_EMAIL}" -H "X-Auth-Key: ${CLOUDFLARE_GLOBAL_API_KEY}")
  AUTH_MODE="global_api_key"
elif [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
  AUTH_ARGS=(-H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}")
  AUTH_MODE="api_token"
else
  echo "❌ 未检测到 CLOUDFLARE_API_TOKEN（或 CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY）。"
  exit 1
fi

echo "=== [1/4] 校验 Cloudflare 凭证（模式: ${AUTH_MODE}） ==="
if [ "${AUTH_MODE}" = "api_token" ]; then
  VERIFY_RESP=$(curl -sS "https://api.cloudflare.com/client/v4/user/tokens/verify" "${AUTH_ARGS[@]}")
  echo "${VERIFY_RESP}" | jq '{success, status: .result.status, errors}'
fi

echo "=== [2/4] 查询域名 ${ZONE_NAME} 对应的 Zone ID ==="
if [ -z "${ZONE_ID}" ]; then
  ZONE_RESP=$(curl -sS "https://api.cloudflare.com/client/v4/zones?name=${ZONE_NAME}" "${AUTH_ARGS[@]}")
  ZONE_OK=$(echo "${ZONE_RESP}" | jq -r '.success // false')
  ZONE_COUNT=$(echo "${ZONE_RESP}" | jq -r '(.result // []) | length')
  if [ "${ZONE_OK}" != "true" ] || [ "${ZONE_COUNT}" = "0" ]; then
    echo "❌ 无法查询到 ${ZONE_NAME} 的 Zone ID（常见原因：当前 Token 仅含 Pages 权限，缺少 Zone:Read 权限）。"
    echo "${ZONE_RESP}" | jq '{success, errors, messages, result_count: ((.result // []) | length)}'
    exit 1
  fi
  ZONE_ID=$(echo "${ZONE_RESP}" | jq -r '.result[0].id')
  ZONE_PLAN=$(echo "${ZONE_RESP}" | jq -r '.result[0].plan.name // "unknown"')
  echo "✅ Zone ID: ${ZONE_ID} (Plan: ${ZONE_PLAN})"
else
  echo "✅ 使用预设 Zone ID: ${ZONE_ID}"
fi

echo "=== [3/4] 读取当前 ECH 状态并执行关闭 (PATCH settings/ech -> off) ==="
CUR_ECH=$(curl -sS "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/settings/ech" "${AUTH_ARGS[@]}")
echo "当前 ECH 配置:"
echo "${CUR_ECH}" | jq '{success, id: .result.id, value: .result.value, editable: .result.editable, errors}'

PATCH_RESP=$(curl -sS -X PATCH "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/settings/ech" \
  "${AUTH_ARGS[@]}" \
  -H "Content-Type: application/json" \
  --data '{"value":"off"}')

echo "单条 PATCH settings/ech 返回结果:"
echo "${PATCH_RESP}" | jq '{success, id: .result.id, value: .result.value, errors, messages}'

PATCH_OK=$(echo "${PATCH_RESP}" | jq -r '.success // false')
NEW_VAL=$(echo "${PATCH_RESP}" | jq -r '.result.value // ""')

if [ "${PATCH_OK}" != "true" ] || [ "${NEW_VAL}" != "off" ]; then
  echo "尝试批量 PATCH /zones/${ZONE_ID}/settings ..."
  BATCH_RESP=$(curl -sS -X PATCH "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/settings" \
    "${AUTH_ARGS[@]}" \
    -H "Content-Type: application/json" \
    --data '{"items":[{"id":"ech","value":"off"}]}')
  echo "${BATCH_RESP}" | jq '{success, errors, messages, ech: ([.result[]? | select(.id=="ech")][0] // null)}'
  PATCH_OK=$(echo "${BATCH_RESP}" | jq -r '.success // false')
  NEW_VAL=$(echo "${BATCH_RESP}" | jq -r '([.result[]? | select(.id=="ech")][0].value) // ""')
fi

if [ "${PATCH_OK}" != "true" ] || [ "${NEW_VAL}" != "off" ]; then
  echo "=== 权限诊断：用当前值做无副作用 PATCH settings/tls_1_3 测试 ==="
  CUR_TLS=$(curl -sS "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/settings/tls_1_3" "${AUTH_ARGS[@]}")
  CUR_TLS_VAL=$(echo "${CUR_TLS}" | jq -r '.result.value // "on"')
  echo "当前 tls_1_3: ${CUR_TLS_VAL}"
  NOOP_RESP=$(curl -sS -X PATCH "https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/settings/tls_1_3" \
    "${AUTH_ARGS[@]}" \
    -H "Content-Type: application/json" \
    --data "{\"value\":\"${CUR_TLS_VAL}\"}")
  echo "无副作用 PATCH tls_1_3 结果:"
  echo "${NOOP_RESP}" | jq '{success, id: .result.id, value: .result.value, errors}'
  echo "❌ 关闭 ECH 失败。"
  exit 1
fi

echo "=== [4/4] 验证 DNS HTTPS 记录 ==="
sleep 5
curl -sS "https://dns.google/resolve?name=${ZONE_NAME}&type=HTTPS" | jq '{Status, Answer}'
echo "🎉 已成功关闭 ${ZONE_NAME} 的 Cloudflare ECH！"
