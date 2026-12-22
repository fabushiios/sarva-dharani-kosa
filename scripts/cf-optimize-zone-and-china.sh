#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Plan 1 + 中国大陆三网协议层一键优化脚本 (Cloudflare Zone Settings + Cache Rules + Rate Limit)
#
# 功能：
#   1. 关闭国内三网易断连协议：ECH (off)、HTTP/3 QUIC (off)、0-RTT (off)；开启 Brotli、TLS 1.2+、HTTPS
#   2. 幂等部署 5 条 Cloudflare Free 计划 Cache Rules（在 Pages Functions 之前命中边缘缓存，节省 85–95% Worker 额度）：
#        - SSR HTML & Markdown (/dharani, /sutra, /topic, /glossary, /merits, /canon, /databases, /about, /ai, /faq, /phonetics)
#          启用 Free 计划 Vary: Accept (normalize: text/html, text/markdown)
#        - GEO 机器知识 API (/api/geo/*) 启用 Vary: Accept (normalize: application/json, text/markdown)
#        - /hf-cdn/* 与 /ort-cdn/* 遵循源站 CDN-Cache-Control（manifest 5 分钟，不可变分片/模型 30 天~1 年）
#        - 静态 SEO 入口 (/, /sitemap.xml, /sitemap-*, /feed.xml, /llms*.txt, /openapi.json, /robots.txt, /.well-known/*, /seo/*, *.md)
#        - /source-proxy/* 遵循源站 CDN-Cache-Control（7 天）
#   3. 幂等部署 3 条 SEO 301 Redirect Rules（www -> apex & 统一去尾斜杠）与 1 条 Free 计划 Rate Limiting 规则
#   4. 可选清理全站缓存 (--purge) 并校验 DNS HTTPS 记录中已无 ech= 参数
#
# 所需 Cloudflare API Token 权限（My Profile -> API Tokens -> Create Custom Token）：
#   - Zone -> Zone -> Read
#   - Zone -> Zone Settings -> Edit
#   - Zone -> Cache Rules -> Edit
#   - Zone -> Dynamic URL Redirects -> Edit（用于 www -> apex 与去尾斜杠 301）
#   - Zone -> Zone WAF -> Edit          （或 Firewall Services -> Edit，用于 Rate Limiting）
#   - Zone -> Cache Purge -> Purge      （仅使用 --purge 时需要）
#
# 用法：
#   export CLOUDFLARE_API_TOKEN="你的_Zone_Token"
#   bash scripts/cf-optimize-zone-and-china.sh [sarvakosa.com] [--dry-run] [--purge]
# ==============================================================================

ZONE_NAME="${CF_ZONE_NAME:-sarvakosa.com}"
ZONE_ID="${CLOUDFLARE_ZONE_ID:-}"
DRY_RUN=0
PURGE_CACHE=0

for arg in "$@"; do
  case "${arg}" in
    --dry-run)
      DRY_RUN=1
      ;;
    --purge)
      PURGE_CACHE=1
      ;;
    -*)
      echo "❌ 未知参数: ${arg}（支持: [zone_name] [--dry-run] [--purge]）" >&2
      exit 2
      ;;
    *)
      ZONE_NAME="${arg}"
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

echo "=== [1/5] 校验 Cloudflare 凭证与 Zone ID（域名: ${ZONE_NAME}, 模式: ${AUTH_MODE}, dry_run=${DRY_RUN}） ==="
if [ "${AUTH_MODE}" != "global_api_key" ]; then
  VERIFY_RESP="$(cf_api GET "/user/tokens/verify")"
  echo "${VERIFY_RESP}" | jq '{success, status: .result.status, errors}'
fi

if [ -z "${ZONE_ID}" ]; then
  ZONE_RESP="$(cf_api GET "/zones?name=${ZONE_NAME}")"
  ZONE_OK="$(echo "${ZONE_RESP}" | jq -r '.success // false')"
  ZONE_COUNT="$(echo "${ZONE_RESP}" | jq -r '(.result // []) | length')"
  if [ "${ZONE_OK}" != "true" ] || [ "${ZONE_COUNT}" = "0" ]; then
    echo "❌ 无法查询域名 ${ZONE_NAME} 的 Zone ID。请确认 API Token 已授予 'Zone:Zone:Read' 权限。" >&2
    echo "${ZONE_RESP}" | jq '{success, errors, messages}' >&2
    exit 1
  fi
  ZONE_ID="$(echo "${ZONE_RESP}" | jq -r '.result[0].id')"
  ZONE_PLAN="$(echo "${ZONE_RESP}" | jq -r '.result[0].plan.name // "unknown"')"
  echo "✅ Zone ID: ${ZONE_ID} (Plan: ${ZONE_PLAN})"
else
  echo "✅ 使用预设 Zone ID: ${ZONE_ID}"
fi

echo "=== [2/5] 应用中国大陆三网协议层优化（关 ECH / HTTP3 QUIC / 0-RTT，开 Brotli / TLS 1.2+ / HTTPS） ==="
SETTINGS_PAYLOAD='{
  "items": [
    {"id": "ech", "value": "off"},
    {"id": "http3", "value": "off"},
    {"id": "0rtt", "value": "off"},
    {"id": "brotli", "value": "on"},
    {"id": "min_tls_version", "value": "1.2"},
    {"id": "always_use_https", "value": "on"}
  ]
}'

if [ "${DRY_RUN}" = "1" ]; then
  echo "[dry-run] 将 PATCH /zones/${ZONE_ID}/settings:"
  echo "${SETTINGS_PAYLOAD}" | jq .
else
  SETTINGS_RESP="$(cf_api PATCH "/zones/${ZONE_ID}/settings" "${SETTINGS_PAYLOAD}")"
  SETTINGS_OK="$(echo "${SETTINGS_RESP}" | jq -r '.success // false')"
  if [ "${SETTINGS_OK}" != "true" ]; then
    echo "⚠️ 批量 PATCH Zone Settings 未完全成功，逐项应用并输出诊断信息："
    echo "${SETTINGS_RESP}" | jq '{success, errors, messages}'
    for pair in "ech:off" "http3:off" "0rtt:off" "brotli:on" "min_tls_version:1.2" "always_use_https:on"; do
      k="${pair%%:*}"
      v="${pair#*:}"
      R="$(cf_api PATCH "/zones/${ZONE_ID}/settings/${k}" "{\"value\":\"${v}\"}")"
      OK="$(echo "${R}" | jq -r '.success // false')"
      if [ "${OK}" = "true" ]; then
        echo "  ✅ ${k} = $(echo "${R}" | jq -r '.result.value')"
      else
        CODE="$(echo "${R}" | jq -r '.errors[0].code // "unknown"')"
        MSG="$(echo "${R}" | jq -r '.errors[0].message // "unknown"')"
        echo "  ❌ ${k} -> ${v} 失败 (code=${CODE}: ${MSG})" >&2
        if [ "${CODE}" = "9109" ] || [ "${CODE}" = "10000" ]; then
          echo "     提示：当前 API Token 缺少 'Zone -> Zone Settings -> Edit' 权限（此前 cf-disable-ech.yml 即因 9109 失败）。" >&2
        fi
        exit 1
      fi
    done
  else
    echo "✅ Zone Settings 已全部更新:"
    echo "${SETTINGS_RESP}" | jq '[.result[]? | {id, value}]'
  fi
fi

echo "=== [3/5] 幂等部署 Plan 1 Cloudflare Zone Cache Rules (http_request_cache_settings) ==="
MANAGED_CACHE_RULES_JSON="$(cat <<'JSON'
[
  {
    "ref": "sarva_cache_ssr_pages",
    "enabled": true,
    "description": "Sarva Plan1: Cache SSR HTML & Markdown pages before Pages Functions (Vary: Accept normalize)",
    "expression": "(http.request.method in {\"GET\" \"HEAD\"} and (starts_with(http.request.uri.path, \"/dharani\") or starts_with(http.request.uri.path, \"/sutra\") or starts_with(http.request.uri.path, \"/topic\") or starts_with(http.request.uri.path, \"/glossary\") or starts_with(http.request.uri.path, \"/merits\") or starts_with(http.request.uri.path, \"/canon\") or starts_with(http.request.uri.path, \"/databases\") or http.request.uri.path in {\"/about\" \"/about.md\" \"/ai\" \"/ai.md\" \"/faq\" \"/faq.md\" \"/phonetics\" \"/phonetics.md\"}))",
    "action": "set_cache_settings",
    "action_parameters": {
      "cache": true,
      "edge_ttl": {
        "mode": "respect_origin"
      },
      "browser_ttl": {
        "mode": "respect_origin"
      },
      "vary": {
        "default": { "action": "bypass" },
        "headers": {
          "accept": {
            "action": "normalize",
            "media_types": ["text/html", "text/markdown"]
          }
        }
      }
    }
  },
  {
    "ref": "sarva_cache_geo_api",
    "enabled": true,
    "description": "Sarva Plan1: Cache GEO machine API (/api/geo) 24h before Pages Functions (Vary: Accept normalize)",
    "expression": "(http.request.method in {\"GET\" \"HEAD\"} and starts_with(http.request.uri.path, \"/api/geo\"))",
    "action": "set_cache_settings",
    "action_parameters": {
      "cache": true,
      "edge_ttl": {
        "mode": "respect_origin"
      },
      "browser_ttl": {
        "mode": "respect_origin"
      },
      "vary": {
        "default": { "action": "bypass" },
        "headers": {
          "accept": {
            "action": "normalize",
            "media_types": ["application/json", "text/markdown"]
          }
        }
      }
    }
  },
  {
    "ref": "sarva_cache_hf_ort_cdn",
    "enabled": true,
    "description": "Sarva Plan1: Cache /hf-cdn/*, /ort-cdn/*, and /zh-tts-cdn/* respecting origin CDN-Cache-Control",
    "expression": "(http.request.method in {\"GET\" \"HEAD\"} and (starts_with(http.request.uri.path, \"/hf-cdn/\") or starts_with(http.request.uri.path, \"/ort-cdn/\") or starts_with(http.request.uri.path, \"/zh-tts-cdn/\")))",
    "action": "set_cache_settings",
    "action_parameters": {
      "cache": true,
      "edge_ttl": {
        "mode": "respect_origin"
      },
      "browser_ttl": {
        "mode": "respect_origin"
      }
    }
  },
  {
    "ref": "sarva_cache_seo_static",
    "enabled": true,
    "description": "Sarva SEO: Edge-cache root HTML, edge probes, XML sitemaps, Atom feed, llms.txt, openapi.json, .well-known, and .md files",
    "expression": "(http.request.method in {\"GET\" \"HEAD\"} and (http.request.uri.path eq \"/\" or http.request.uri.path eq \"/sitemap.xml\" or starts_with(http.request.uri.path, \"/sitemap-\") or http.request.uri.path in {\"/feed.xml\" \"/llms.txt\" \"/llms-full.txt\" \"/openapi.json\" \"/robots.txt\" \"/edge-probe.json\" \"/edge-routing.json\"} or starts_with(http.request.uri.path, \"/.well-known/\") or starts_with(http.request.uri.path, \"/seo/\") or ends_with(http.request.uri.path, \".md\")))",
    "action": "set_cache_settings",
    "action_parameters": {
      "cache": true,
      "edge_ttl": {
        "mode": "respect_origin"
      },
      "browser_ttl": {
        "mode": "respect_origin"
      }
    }
  },
  {
    "ref": "sarva_cache_source_proxy",
    "enabled": true,
    "description": "Sarva Plan1: Cache /source-proxy/* academic canonical responses 7d before Pages Functions",
    "expression": "(http.request.method in {\"GET\" \"HEAD\"} and starts_with(http.request.uri.path, \"/source-proxy/\"))",
    "action": "set_cache_settings",
    "action_parameters": {
      "cache": true,
      "edge_ttl": {
        "mode": "respect_origin"
      },
      "browser_ttl": {
        "mode": "respect_origin"
      }
    }
  }
]
JSON
)"

EXISTING_CACHE_RS="$(cf_api GET "/zones/${ZONE_ID}/rulesets/phases/http_request_cache_settings/entrypoint" || true)"
EXISTING_NON_SARVA_CACHE="$(echo "${EXISTING_CACHE_RS}" | jq '[.result.rules[]? | select((.ref // "") | startswith("sarva_") | not) | del(.id, .version, .last_updated)]' 2>/dev/null || echo '[]')"
MERGED_CACHE_PAYLOAD="$(jq -n --argjson keep "${EXISTING_NON_SARVA_CACHE}" --argjson managed "${MANAGED_CACHE_RULES_JSON}" '{name: "default", rules: ($keep + $managed)}')"

if [ "${DRY_RUN}" = "1" ]; then
  echo "[dry-run] 将 PUT /zones/${ZONE_ID}/rulesets/phases/http_request_cache_settings/entrypoint:"
  echo "${MERGED_CACHE_PAYLOAD}" | jq '{phase, rule_count: (.rules | length), refs: [.rules[].ref]}'
else
  CACHE_PUT_RESP="$(cf_api PUT "/zones/${ZONE_ID}/rulesets/phases/http_request_cache_settings/entrypoint" "${MERGED_CACHE_PAYLOAD}")"
  CACHE_PUT_OK="$(echo "${CACHE_PUT_RESP}" | jq -r '.success // false')"
  if [ "${CACHE_PUT_OK}" != "true" ]; then
    echo "❌ 部署 Cache Rules 失败（请确认 Token 包含 'Zone -> Cache Rules -> Edit' 权限）：" >&2
    echo "${CACHE_PUT_RESP}" | jq '{success, errors, messages}' >&2
    exit 1
  fi
  echo "✅ 已部署 $(echo "${CACHE_PUT_RESP}" | jq '.result.rules | length') 条 Cache Rules:"
  echo "${CACHE_PUT_RESP}" | jq '[.result.rules[] | {ref, enabled, description}]'
fi

echo "=== [3b/5] 幂等部署 SEO 301 Redirect Rules (www -> apex & 统一去尾斜杠) ==="
MANAGED_REDIRECT_RULES_JSON="$(cat <<'JSON'
[
  {
    "ref": "sarva_redirect_www_trailing_slash",
    "enabled": true,
    "description": "Sarva SEO: Redirect www + trailing slash directly to https://sarvakosa.com without slash (301)",
    "expression": "(http.host eq \"www.sarvakosa.com\" and len(http.request.uri.path) > 1 and ends_with(http.request.uri.path, \"/\"))",
    "action": "redirect",
    "action_parameters": {
      "from_value": {
        "status_code": 301,
        "preserve_query_string": true,
        "target_url": {
          "expression": "concat(\"https://sarvakosa.com\", substring(http.request.uri.path, 0, -1))"
        }
      }
    }
  },
  {
    "ref": "sarva_redirect_www_to_apex",
    "enabled": true,
    "description": "Sarva SEO: Redirect www.sarvakosa.com directly to https://sarvakosa.com (301)",
    "expression": "(http.host eq \"www.sarvakosa.com\")",
    "action": "redirect",
    "action_parameters": {
      "from_value": {
        "status_code": 301,
        "preserve_query_string": true,
        "target_url": {
          "expression": "concat(\"https://sarvakosa.com\", http.request.uri.path)"
        }
      }
    }
  },
  {
    "ref": "sarva_redirect_strip_trailing_slash",
    "enabled": true,
    "description": "Sarva SEO: Strip trailing slash on sarvakosa.com pages (301)",
    "expression": "(http.host eq \"sarvakosa.com\" and len(http.request.uri.path) > 1 and ends_with(http.request.uri.path, \"/\") and not starts_with(http.request.uri.path, \"/api/\") and not starts_with(http.request.uri.path, \"/qa-api/\") and not starts_with(http.request.uri.path, \"/source-proxy/\") and not starts_with(http.request.uri.path, \"/hf-cdn/\") and not starts_with(http.request.uri.path, \"/ort-cdn/\") and not starts_with(http.request.uri.path, \"/zh-tts-cdn/\"))",
    "action": "redirect",
    "action_parameters": {
      "from_value": {
        "status_code": 301,
        "preserve_query_string": true,
        "target_url": {
          "expression": "concat(\"https://sarvakosa.com\", substring(http.request.uri.path, 0, -1))"
        }
      }
    }
  }
]
JSON
)"

EXISTING_REDIR_RS="$(cf_api GET "/zones/${ZONE_ID}/rulesets/phases/http_request_dynamic_redirect/entrypoint" || true)"
EXISTING_NON_SARVA_REDIR="$(echo "${EXISTING_REDIR_RS}" | jq '[.result.rules[]? | select((.ref // "") | startswith("sarva_") | not) | del(.id, .version, .last_updated)]' 2>/dev/null || echo '[]')"
MERGED_REDIR_PAYLOAD="$(jq -n --argjson keep "${EXISTING_NON_SARVA_REDIR}" --argjson managed "${MANAGED_REDIRECT_RULES_JSON}" '{name: "default", rules: ($managed + $keep)}')"

if [ "${DRY_RUN}" = "1" ]; then
  echo "[dry-run] 将 PUT /zones/${ZONE_ID}/rulesets/phases/http_request_dynamic_redirect/entrypoint:"
  echo "${MERGED_REDIR_PAYLOAD}" | jq '{rule_count: (.rules | length), refs: [.rules[].ref]}'
else
  REDIR_PUT_RESP="$(cf_api PUT "/zones/${ZONE_ID}/rulesets/phases/http_request_dynamic_redirect/entrypoint" "${MERGED_REDIR_PAYLOAD}")"
  REDIR_PUT_OK="$(echo "${REDIR_PUT_RESP}" | jq -r '.success // false')"
  if [ "${REDIR_PUT_OK}" != "true" ]; then
    echo "⚠️ 部署 Redirect Rules 未成功（请确认 Token 包含 'Zone -> Dynamic URL Redirects -> Edit' 权限；不影响已生效的 Cache Rules）：" >&2
    echo "${REDIR_PUT_RESP}" | jq '{success, errors, messages}' >&2
  else
    echo "✅ 已部署 $(echo "${REDIR_PUT_RESP}" | jq '.result.rules | length') 条 SEO 301 Redirect Rules"
  fi
fi

echo "=== [4/5] 幂等部署 Plan 1 Free Rate Limiting 规则 (http_ratelimit) ==="
MANAGED_RL_RULES_JSON="$(cat <<'JSON'
[
  {
    "ref": "sarva_ratelimit_compute_api",
    "enabled": true,
    "description": "Sarva Plan1: Protect expensive compute Worker routes (/api/tts, /qa-api/, /api/geo/search) from bursts",
    "expression": "(starts_with(http.request.uri.path, \"/api/tts\") or starts_with(http.request.uri.path, \"/qa-api/\") or starts_with(http.request.uri.path, \"/api/geo/search\"))",
    "action": "block",
    "ratelimit": {
      "characteristics": ["cf.colo.id", "ip.src"],
      "period": 10,
      "requests_per_period": 30,
      "mitigation_timeout": 10
    }
  }
]
JSON
)"

EXISTING_RL_RS="$(cf_api GET "/zones/${ZONE_ID}/rulesets/phases/http_ratelimit/entrypoint" || true)"
EXISTING_NON_SARVA_RL="$(echo "${EXISTING_RL_RS}" | jq '[.result.rules[]? | select((.ref // "") | startswith("sarva_") | not) | del(.id, .version, .last_updated)]' 2>/dev/null || echo '[]')"
# Free plan allows 1 rate limiting rule total; if another non-sarva rule already exists, warn instead of failing hard
NON_SARVA_RL_COUNT="$(echo "${EXISTING_NON_SARVA_RL}" | jq 'length')"
if [ "${NON_SARVA_RL_COUNT}" -gt 0 ]; then
  echo "ℹ️ 检测到已有 ${NON_SARVA_RL_COUNT} 条非 sarva_* Rate Limiting 规则（Free 套餐限 1 条），跳过自动覆盖以免影响现有规则。"
else
  MERGED_RL_PAYLOAD="$(jq -n --argjson managed "${MANAGED_RL_RULES_JSON}" '{name: "default", rules: $managed}')"
  if [ "${DRY_RUN}" = "1" ]; then
    echo "[dry-run] 将 PUT /zones/${ZONE_ID}/rulesets/phases/http_ratelimit/entrypoint:"
    echo "${MERGED_RL_PAYLOAD}" | jq '{phase, rule_count: (.rules | length), refs: [.rules[].ref]}'
  else
    RL_PUT_RESP="$(cf_api PUT "/zones/${ZONE_ID}/rulesets/phases/http_ratelimit/entrypoint" "${MERGED_RL_PAYLOAD}")"
    RL_PUT_OK="$(echo "${RL_PUT_RESP}" | jq -r '.success // false')"
    if [ "${RL_PUT_OK}" != "true" ]; then
      echo "⚠️ 部署 Rate Limiting 规则未成功（请确认 Token 包含 'Zone -> Zone WAF -> Edit' 权限；不影响已生效的 Cache Rules 与协议设置）：" >&2
      echo "${RL_PUT_RESP}" | jq '{success, errors, messages}' >&2
    else
      echo "✅ 已部署 Free Rate Limiting 保护规则 (30 req / 10s on /api/tts, /qa-api/, /api/geo/search)"
    fi
  fi
fi

echo "=== [5/5] 缓存清理（可选）与 DNS HTTPS (ECH) 验证 ==="
if [ "${PURGE_CACHE}" = "1" ] && [ "${DRY_RUN}" != "1" ]; then
  PURGE_RESP="$(cf_api POST "/zones/${ZONE_ID}/purge_cache" '{"purge_everything":true}')"
  echo "Cache Purge 结果:"
  echo "${PURGE_RESP}" | jq '{success, errors}'
fi

DNS_HTTPS="$(curl -sS "https://dns.google/resolve?name=${ZONE_NAME}&type=HTTPS" || true)"
echo "DNS HTTPS (Type 65) 记录:"
echo "${DNS_HTTPS}" | jq '{Status, Answer}' 2>/dev/null || echo "${DNS_HTTPS}"
if echo "${DNS_HTTPS}" | grep -qi "ech="; then
  echo "⚠️ DNS HTTPS 记录中仍检测到 ech= 参数（刚关闭 ECH 时 DNS 缓存可能需要 1–5 分钟刷新）。"
else
  echo "✅ DNS HTTPS 记录未包含 ech= 参数，国内安卓/微信/Chrome 不再因 cloudflare-ech.com 触发连接重置！"
fi

echo "🎉 Cloudflare Plan 1 + 中国大陆三网协议层优化执行完毕！"
