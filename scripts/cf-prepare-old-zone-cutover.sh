#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Zero-Downtime Old Cloudflare Zone Cutover Release Script (Pure Option D)
#
# Why this script is needed:
#   While `sarvakosa.com` and `www.sarvakosa.com` remain bound as Custom Domains
#   on the Cloudflare Pages project (`sarva-dharani-kosa`) or orange-clouded
#   (`proxied: true`) on the old `sarvakosa.com` Cloudflare Full Zone, Cloudflare
#   Hostname Priority routes requests for `Host: sarvakosa.com` to the old Pages
#   zone instead of the Parent Zone (`371080.xyz`) Custom Hostname + SaaS Worker.
#
# Safety & Zero-Downtime Sequence:
#   1. Preflight-verifies that Parent Zone (`371080.xyz`) Custom Hostnames
#      `sarvakosa.com` & `www.sarvakosa.com` are `active` (`ssl.status == active`),
#      `https://fallback.<parent>/_cf-saas-health` returns HTTP 200 JSON `ok:true`,
#      and `https://sarva-dharani-kosa.pages.dev/` returns HTTP 200 HTML.
#   2. Resolves working credentials for Old Cloudflare Zone (`sarvakosa.com`) and
#      Pages Project (`sarva-dharani-kosa`), and in `--apply` mode runs a harmless
#      canary TXT create+delete test FIRST so Pages Custom Domains are NEVER unbound
#      unless `Zone:DNS:Edit` permission on `sarvakosa.com` is already proven.
#   3. Disables any Mainland China -> `cn.sarvakosa.com` Redirect Rule on the old
#      `sarvakosa.com` zone (preserving other rules untouched).
#   4. Unbinds `sarvakosa.com` and `www.sarvakosa.com` from Cloudflare Pages project
#      `sarva-dharani-kosa` (`sarva-dharani-kosa.pages.dev` remains 100% intact)
#      and immediately upserts DNS-only (`proxied: false`, grey-cloud, TTL 60)
#      CNAME records (`@` flattened + `www`) -> `fallback.<parent>` on the old zone,
#      leaving `MX`, `TXT`, `NS`, `_cf-custom-hostname`, `_acme-challenge`, and `cn`
#      records completely untouched.
#   5. Polls `https://fallback.<parent>/_cf-saas-health` (`Host: sarvakosa.com`)
#      until `x-sarva-edge-mode: cf-saas-preferred` is confirmed live.
# ==============================================================================

OLD_ZONE_NAME="sarvakosa.com"
PARENT_ZONE_NAME="${CF_SAAS_ZONE_NAME:-371080.xyz}"
FALLBACK_HOST=""
PAGES_PROJECT="${CF_PAGES_PROJECT:-sarva-dharani-kosa}"
PAGES_ORIGIN="sarva-dharani-kosa.pages.dev"
DRY_RUN=1
JSON_OUT=""
CF_API_BASE="${CF_API_BASE_URL:-https://api.cloudflare.com/client/v4}"

while [ $# -gt 0 ]; do
  case "$1" in
    --apply)
      DRY_RUN=0
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --old-zone)
      OLD_ZONE_NAME="$2"
      shift 2
      ;;
    --parent-zone)
      PARENT_ZONE_NAME="$2"
      shift 2
      ;;
    --fallback-host)
      FALLBACK_HOST="$2"
      shift 2
      ;;
    --pages-project)
      PAGES_PROJECT="$2"
      shift 2
      ;;
    --json-out)
      JSON_OUT="$2"
      shift 2
      ;;
    *)
      echo "❌ Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "${FALLBACK_HOST}" ]; then
  FALLBACK_HOST="fallback.${PARENT_ZONE_NAME}"
fi

if [ "${PARENT_ZONE_NAME}" = "${OLD_ZONE_NAME}" ]; then
  echo "❌ Parent zone (${PARENT_ZONE_NAME}) must be distinct from old zone (${OLD_ZONE_NAME})." >&2
  exit 2
fi

echo "=== [1/5] Preflight: Verifying Parent Zone (${PARENT_ZONE_NAME}), Fallback (${FALLBACK_HOST}) & Pages Origin (${PAGES_ORIGIN}) ==="

PARENT_TOKEN="${PARENT_CF_API_TOKEN:-${CF_SAAS_API_TOKEN:-}}"
if [ -z "${PARENT_TOKEN}" ]; then
  echo "❌ Missing PARENT_CF_API_TOKEN / CF_SAAS_API_TOKEN to verify Parent Zone Custom Hostnames." >&2
  exit 1
fi

cf_call_with_mode() {
  local mode="$1"
  local method="$2"
  local endpoint="$3"
  local payload="${4:-}"
  if [ "${DRY_RUN}" = "1" ] && [ "${method}" != "GET" ]; then
    echo "❌ [dry-run guard] Refusing ${method} ${endpoint} while DRY_RUN=1" >&2
    exit 99
  fi
  local auth_headers=()
  case "${mode}" in
    global_key)
      auth_headers=(-H "X-Auth-Email: ${CLOUDFLARE_EMAIL}" -H "X-Auth-Key: ${CLOUDFLARE_GLOBAL_API_KEY}")
      ;;
    zone_token)
      auth_headers=(-H "Authorization: Bearer ${CLOUDFLARE_ZONE_API_TOKEN}")
      ;;
    api_token)
      auth_headers=(-H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}")
      ;;
    parent_token)
      auth_headers=(-H "Authorization: Bearer ${PARENT_TOKEN}")
      ;;
    *)
      echo "❌ Unknown auth mode: ${mode}" >&2
      exit 1
      ;;
  esac

  if [ -n "${payload}" ]; then
    curl -sS -X "${method}" "${CF_API_BASE}${endpoint}" \
      "${auth_headers[@]}" \
      -H "Content-Type: application/json" \
      --data "${payload}"
  else
    curl -sS -X "${method}" "${CF_API_BASE}${endpoint}" \
      "${auth_headers[@]}"
  fi
}

PARENT_ZONE_ID="${CLOUDFLARE_SAAS_ZONE_ID:-}"
if [ -z "${PARENT_ZONE_ID}" ]; then
  PZ_RESP="$(cf_call_with_mode parent_token GET "/zones?name=${PARENT_ZONE_NAME}")"
  PARENT_ZONE_ID="$(echo "${PZ_RESP}" | jq -r '.result[0].id // empty')"
fi
if [ -z "${PARENT_ZONE_ID}" ]; then
  echo "❌ Could not resolve Parent Zone ID for ${PARENT_ZONE_NAME}." >&2
  exit 1
fi

for HOST_CHECK in "${OLD_ZONE_NAME}" "www.${OLD_ZONE_NAME}"; do
  CH_RESP="$(cf_call_with_mode parent_token GET "/zones/${PARENT_ZONE_ID}/custom_hostnames?hostname=${HOST_CHECK}")"
  CH_STATUS="$(echo "${CH_RESP}" | jq -r '.result[0].status // "missing"')"
  SSL_STATUS="$(echo "${CH_RESP}" | jq -r '.result[0].ssl.status // "missing"')"
  echo "  • Parent Zone Custom Hostname ${HOST_CHECK}: status=${CH_STATUS}, ssl=${SSL_STATUS}"
  if [ "${SSL_STATUS}" != "active" ]; then
    echo "❌ Refusing cutover: Parent Zone Custom Hostname ${HOST_CHECK} SSL is '${SSL_STATUS}' (must be 'active')." >&2
    exit 1
  fi
done

if [ -z "${SKIP_LIVE_HTTP_PREFLIGHT:-}" ]; then
  HEALTH_JSON="$(curl -fsS --max-time 10 "https://${FALLBACK_HOST}/_cf-saas-health")"
  HEALTH_OK="$(echo "${HEALTH_JSON}" | jq -r '.ok // false')"
  HEALTH_MODE="$(echo "${HEALTH_JSON}" | jq -r '.mode // empty')"
  if [ "${HEALTH_OK}" != "true" ] || [ "${HEALTH_MODE}" != "cf-saas-preferred" ]; then
    echo "❌ Refusing cutover: https://${FALLBACK_HOST}/_cf-saas-health unhealthy: ${HEALTH_JSON}" >&2
    exit 1
  fi
  echo "  ✅ Fallback Worker health OK: https://${FALLBACK_HOST}/_cf-saas-health (mode=${HEALTH_MODE})"

  PAGES_CODE="$(curl -fsS -o /dev/null -w '%{http_code}' --max-time 10 "https://${PAGES_ORIGIN}/")"
  if [ "${PAGES_CODE}" != "200" ]; then
    echo "❌ Refusing cutover: https://${PAGES_ORIGIN}/ returned HTTP ${PAGES_CODE} (expected 200)." >&2
    exit 1
  fi
  echo "  ✅ Upstream Pages origin OK: https://${PAGES_ORIGIN}/ (HTTP 200)"
fi

echo "=== [2/5] Resolving Old Cloudflare Zone (${OLD_ZONE_NAME}) & Pages (${PAGES_PROJECT}) Credentials ==="

CANDIDATE_MODES=()
if [ -n "${CLOUDFLARE_EMAIL:-}" ] && [ -n "${CLOUDFLARE_GLOBAL_API_KEY:-}" ]; then
  CANDIDATE_MODES+=(global_key)
fi
if [ -n "${CLOUDFLARE_ZONE_API_TOKEN:-}" ]; then
  CANDIDATE_MODES+=(zone_token)
fi
if [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
  CANDIDATE_MODES+=(api_token)
fi
if [ "${#CANDIDATE_MODES[@]}" -eq 0 ]; then
  echo "❌ Missing Cloudflare credentials for old zone ${OLD_ZONE_NAME}." >&2
  exit 1
fi

ZONE_AUTH_MODE=""
OLD_ZONE_ID="${OLD_CLOUDFLARE_ZONE_ID:-}"
OLD_ACCOUNT_ID="${OLD_CLOUDFLARE_ACCOUNT_ID:-${CLOUDFLARE_ACCOUNT_ID:-}}"

for m in "${CANDIDATE_MODES[@]}"; do
  Z_RESP="$(cf_call_with_mode "${m}" GET "/zones?name=${OLD_ZONE_NAME}")"
  if [ "$(echo "${Z_RESP}" | jq -r '.success // false')" = "true" ] && [ "$(echo "${Z_RESP}" | jq -r '(.result // []) | length')" -gt 0 ]; then
    OLD_ZONE_ID="$(echo "${Z_RESP}" | jq -r '.result[0].id')"
    if [ -z "${OLD_ACCOUNT_ID}" ]; then
      OLD_ACCOUNT_ID="$(echo "${Z_RESP}" | jq -r '.result[0].account.id // empty')"
    fi
    DNS_TEST="$(cf_call_with_mode "${m}" GET "/zones/${OLD_ZONE_ID}/dns_records?per_page=5")"
    if [ "$(echo "${DNS_TEST}" | jq -r '.success // false')" = "true" ]; then
      ZONE_AUTH_MODE="${m}"
      break
    fi
  fi
done

if [ -z "${ZONE_AUTH_MODE}" ] || [ -z "${OLD_ZONE_ID}" ]; then
  echo "❌ Could not authenticate DNS read access to old Cloudflare zone ${OLD_ZONE_NAME}." >&2
  exit 1
fi
echo "  ✅ Old Zone ${OLD_ZONE_NAME}: zone_id=${OLD_ZONE_ID}, account_id=${OLD_ACCOUNT_ID}, dns_auth=${ZONE_AUTH_MODE}"

PAGES_AUTH_MODE=""
PAGES_DOMAINS_JSON='{"result":[]}'
if [ -n "${OLD_ACCOUNT_ID}" ]; then
  for m in "${CANDIDATE_MODES[@]}"; do
    P_RESP="$(cf_call_with_mode "${m}" GET "/accounts/${OLD_ACCOUNT_ID}/pages/projects/${PAGES_PROJECT}/domains")"
    if [ "$(echo "${P_RESP}" | jq -r '.success // false')" = "true" ]; then
      PAGES_AUTH_MODE="${m}"
      PAGES_DOMAINS_JSON="${P_RESP}"
      break
    fi
  done
fi

BOUND_DOMAINS="$(echo "${PAGES_DOMAINS_JSON}" | jq -r '.result[]?.name // empty' | tr '\n' ' ' | sed 's/ *$//')"
echo "  • Pages project '${PAGES_PROJECT}' auth=${PAGES_AUTH_MODE:-unavailable}, currently bound custom domains: [${BOUND_DOMAINS:-none}]"

if [ "${DRY_RUN}" = "0" ]; then
  CANARY_NAME="_cutover-canary.${OLD_ZONE_NAME}"
  EXISTING_CANARY="$(cf_call_with_mode "${ZONE_AUTH_MODE}" GET "/zones/${OLD_ZONE_ID}/dns_records?type=TXT&name=${CANARY_NAME}")"
  EXISTING_CANARY_ID="$(echo "${EXISTING_CANARY}" | jq -r '.result[0].id // empty')"
  if [ -n "${EXISTING_CANARY_ID}" ]; then
    DEL_C="$(cf_call_with_mode "${ZONE_AUTH_MODE}" DELETE "/zones/${OLD_ZONE_ID}/dns_records/${EXISTING_CANARY_ID}")"
    if [ "$(echo "${DEL_C}" | jq -r '.success // false')" != "true" ]; then
      echo "❌ Canary DNS delete failed on ${OLD_ZONE_NAME}; aborting before any Pages unbind." >&2
      echo "${DEL_C}" | jq '{success, errors}' >&2
      exit 1
    fi
  else
    CANARY_PAYLOAD="$(jq -nc --arg name "${CANARY_NAME}" '{type:"TXT", name:$name, content:"\"preflight-ok\"", ttl:60}')"
    CREATE_C="$(cf_call_with_mode "${ZONE_AUTH_MODE}" POST "/zones/${OLD_ZONE_ID}/dns_records" "${CANARY_PAYLOAD}")"
    if [ "$(echo "${CREATE_C}" | jq -r '.success // false')" != "true" ]; then
      echo "❌ Canary DNS write failed on ${OLD_ZONE_NAME} (Zone:DNS:Edit missing on ${ZONE_AUTH_MODE}); aborting with ZERO changes!" >&2
      echo "${CREATE_C}" | jq '{success, errors}' >&2
      exit 1
    fi
    NEW_CANARY_ID="$(echo "${CREATE_C}" | jq -r '.result.id')"
    cf_call_with_mode "${ZONE_AUTH_MODE}" DELETE "/zones/${OLD_ZONE_ID}/dns_records/${NEW_CANARY_ID}" >/dev/null
  fi
  echo "  ✅ Canary DNS write/delete check passed on ${OLD_ZONE_NAME} (Zone:DNS:Edit verified)"
fi

echo "=== [3/5] Checking Old Zone Mainland -> cn.sarvakosa.com Redirect Rule ==="
REDIRECT_ACTION="unchanged"
RULESET_RESP="$(cf_call_with_mode "${ZONE_AUTH_MODE}" GET "/zones/${OLD_ZONE_ID}/rulesets/phases/http_request_dynamic_redirect/entrypoint")"
if [ "$(echo "${RULESET_RESP}" | jq -r '.success // false')" = "true" ]; then
  CN_RULE_COUNT="$(echo "${RULESET_RESP}" | jq '[.result.rules[]? | select((.enabled // true) == true and (((.action_parameters.from_value.target_url.value // "") | test("cn\\.sarvakosa\\.com")) or ((.action_parameters.from_value.target_url.expression // "") | test("cn\\.sarvakosa\\.com"))))] | length')"
  if [ "${CN_RULE_COUNT}" -gt 0 ]; then
    if [ "${DRY_RUN}" = "1" ]; then
      echo "  [dry-run] Would disable ${CN_RULE_COUNT} active cn.sarvakosa.com redirect rule(s) on old zone ${OLD_ZONE_NAME}"
      REDIRECT_ACTION="dry-run-disable-cn-redirect"
    else
      UPDATED_RULES_PAYLOAD="$(echo "${RULESET_RESP}" | jq -c '{
        rules: [
          .result.rules[] |
          del(.version, .last_updated) |
          if (((.action_parameters.from_value.target_url.value // "") | test("cn\\.sarvakosa\\.com")) or ((.action_parameters.from_value.target_url.expression // "") | test("cn\\.sarvakosa\\.com")))
          then .enabled = false
          else .
          end
        ]
      }')"
      PUT_RS="$(cf_call_with_mode "${ZONE_AUTH_MODE}" PUT "/zones/${OLD_ZONE_ID}/rulesets/phases/http_request_dynamic_redirect/entrypoint" "${UPDATED_RULES_PAYLOAD}")"
      if [ "$(echo "${PUT_RS}" | jq -r '.success // false')" = "true" ]; then
        echo "  ✅ Disabled ${CN_RULE_COUNT} legacy cn.sarvakosa.com redirect rule(s) on old zone"
        REDIRECT_ACTION="disabled-cn-redirect"
      else
        echo "  ⚠️ Could not update redirect ruleset on old zone (continuing; grey-cloud DNS bypasses old zone rules anyway)"
        REDIRECT_ACTION="skipped-permission"
      fi
    fi
  else
    echo "  ✅ No active cn.sarvakosa.com redirect rule on old zone"
  fi
else
  echo "  ℹ️ Old zone redirect ruleset not readable with ${ZONE_AUTH_MODE} (grey-cloud DNS bypasses old zone HTTP rules anyway)"
  REDIRECT_ACTION="not-applicable"
fi

echo "=== [4/5] Releasing Pages Custom Domains & Transitioning Old Zone @ / www to Grey-Cloud (${FALLBACK_HOST}) ==="
UNBOUND_PAGES=()
for DOM in "www.${OLD_ZONE_NAME}" "${OLD_ZONE_NAME}"; do
  IS_BOUND="$(echo "${PAGES_DOMAINS_JSON}" | jq -r --arg d "${DOM}" '[.result[]? | select(.name == $d)] | length')"
  if [ "${IS_BOUND}" -gt 0 ]; then
    if [ -z "${PAGES_AUTH_MODE}" ]; then
      echo "❌ Domain ${DOM} is bound to Pages project ${PAGES_PROJECT}, but no token has Pages read/write permission!" >&2
      exit 1
    fi
    if [ "${DRY_RUN}" = "1" ]; then
      echo "  [dry-run] Would unbind Custom Domain ${DOM} from Pages project ${PAGES_PROJECT} (keeping ${PAGES_ORIGIN} intact)"
      UNBOUND_PAGES+=("dry-run:${DOM}")
    else
      DEL_DOM="$(cf_call_with_mode "${PAGES_AUTH_MODE}" DELETE "/accounts/${OLD_ACCOUNT_ID}/pages/projects/${PAGES_PROJECT}/domains/${DOM}")"
      if [ "$(echo "${DEL_DOM}" | jq -r '.success // false')" != "true" ]; then
        echo "❌ Failed to unbind ${DOM} from Pages project ${PAGES_PROJECT}:" >&2
        echo "${DEL_DOM}" | jq '{success, errors}' >&2
        exit 1
      fi
      echo "  ✅ Unbound Custom Domain ${DOM} from Pages project ${PAGES_PROJECT}"
      UNBOUND_PAGES+=("${DOM}")
    fi
  else
    echo "  ⏭️ ${DOM} is already unbound from Pages project ${PAGES_PROJECT}"
  fi
done

upsert_grey_cloud_target() {
  local fqdn="$1"
  local existing_json
  existing_json="$(cf_call_with_mode "${ZONE_AUTH_MODE}" GET "/zones/${OLD_ZONE_ID}/dns_records?name=${fqdn}&per_page=100")"
  local routing_recs
  routing_recs="$(echo "${existing_json}" | jq -c '[.result[]? | select(.type == "A" or .type == "AAAA" or .type == "CNAME")]')"
  local already_grey_cname
  already_grey_cname="$(echo "${routing_recs}" | jq -r --arg fb "${FALLBACK_HOST}" '[.[] | select(.type == "CNAME" and (.content | ascii_downcase) == ($fb | ascii_downcase) and (.proxied == false))] | length')"
  local other_count
  other_count="$(echo "${routing_recs}" | jq -r --arg fb "${FALLBACK_HOST}" '[.[] | select((.type == "CNAME" and (.content | ascii_downcase) == ($fb | ascii_downcase) and (.proxied == false)) | not)] | length')"

  if [ "${already_grey_cname}" -eq 1 ] && [ "${other_count}" -eq 0 ]; then
    echo "  ⏭️ ${fqdn} already has DNS-only CNAME -> ${FALLBACK_HOST} (proxied=false)"
    return 0
  fi

  if [ "${DRY_RUN}" = "1" ]; then
    echo "  [dry-run] Would set ${fqdn} -> DNS-only CNAME ${FALLBACK_HOST} (proxied=false, ttl=60) and remove ${other_count} old A/AAAA/CNAME record(s) (MX/TXT/NS untouched)"
    return 0
  fi

  local first_cname_id
  first_cname_id="$(echo "${routing_recs}" | jq -r '[.[] | select(.type == "CNAME")][0].id // empty')"
  local kept_id=""
  local payload
  payload="$(jq -nc --arg name "${fqdn}" --arg content "${FALLBACK_HOST}" '{type:"CNAME", name:$name, content:$content, proxied:false, ttl:60}')"

  if [ -n "${first_cname_id}" ]; then
    local upd
    upd="$(cf_call_with_mode "${ZONE_AUTH_MODE}" PUT "/zones/${OLD_ZONE_ID}/dns_records/${first_cname_id}" "${payload}")"
    if [ "$(echo "${upd}" | jq -r '.success // false')" = "true" ]; then
      kept_id="${first_cname_id}"
      echo "  🔄 Updated ${fqdn} CNAME -> ${FALLBACK_HOST} (proxied=false, ttl=60)"
    fi
  fi

  if [ -z "${kept_id}" ]; then
    local crt
    crt="$(cf_call_with_mode "${ZONE_AUTH_MODE}" POST "/zones/${OLD_ZONE_ID}/dns_records" "${payload}")"
    if [ "$(echo "${crt}" | jq -r '.success // false')" = "true" ]; then
      kept_id="$(echo "${crt}" | jq -r '.result.id')"
      echo "  ➕ Created ${fqdn} CNAME -> ${FALLBACK_HOST} (proxied=false, ttl=60)"
    elif [ "${fqdn}" = "${OLD_ZONE_NAME}" ]; then
      echo "  ℹ️ Direct CNAME post returned conflict before cleanup; replacing old A/AAAA/CNAME records atomically..."
      for old_id in $(echo "${routing_recs}" | jq -r '.[].id'); do
        cf_call_with_mode "${ZONE_AUTH_MODE}" DELETE "/zones/${OLD_ZONE_ID}/dns_records/${old_id}" >/dev/null
      done
      routing_recs='[]'
      crt="$(cf_call_with_mode "${ZONE_AUTH_MODE}" POST "/zones/${OLD_ZONE_ID}/dns_records" "${payload}")"
      if [ "$(echo "${crt}" | jq -r '.success // false')" = "true" ]; then
        kept_id="$(echo "${crt}" | jq -r '.result.id')"
        echo "  ➕ Created ${fqdn} flattened CNAME -> ${FALLBACK_HOST} (proxied=false, ttl=60)"
      else
        echo "  ℹ️ Falling back to resolved IPv4 A records of ${FALLBACK_HOST} on ${fqdn}..."
        for ip in $(getent ahostsv4 "${FALLBACK_HOST}" | awk '{print $1}' | sort -u); do
          a_payload="$(jq -nc --arg name "${fqdn}" --arg content "${ip}" '{type:"A", name:$name, content:$content, proxied:false, ttl:60}')"
          a_crt="$(cf_call_with_mode "${ZONE_AUTH_MODE}" POST "/zones/${OLD_ZONE_ID}/dns_records" "${a_payload}")"
          if [ "$(echo "${a_crt}" | jq -r '.success // false')" = "true" ]; then
            kept_id="a-fallback"
            echo "  ➕ Created ${fqdn} A -> ${ip} (proxied=false, ttl=60)"
          fi
        done
      fi
    fi
  fi

  if [ -z "${kept_id}" ]; then
    echo "❌ Failed to write grey-cloud record for ${fqdn}!" >&2
    exit 1
  fi

  for old_id in $(echo "${routing_recs}" | jq -r --arg keep "${kept_id}" '.[] | select(.id != $keep) | .id'); do
    cf_call_with_mode "${ZONE_AUTH_MODE}" DELETE "/zones/${OLD_ZONE_ID}/dns_records/${old_id}" >/dev/null
    echo "  🗑️ Removed stale A/AAAA/CNAME record ${old_id} on ${fqdn}"
  done
}

upsert_grey_cloud_target "www.${OLD_ZONE_NAME}"
upsert_grey_cloud_target "${OLD_ZONE_NAME}"

echo "=== [5/5] Verifying Parent Zone SaaS Worker Takeover for Host: ${OLD_ZONE_NAME} ==="
EDGE_TAKEOVER_OK=false
if [ "${DRY_RUN}" = "1" ]; then
  echo "  [dry-run] Skipping live post-release takeover poll in dry-run mode."
else
  FALLBACK_IP="$(getent ahostsv4 "${FALLBACK_HOST}" | awk '{print $1; exit}')"
  for attempt in $(seq 1 15); do
    if [ -n "${FALLBACK_IP}" ]; then
      TAKEOVER_HEADERS="$(curl -sSI --max-time 8 --resolve "${OLD_ZONE_NAME}:443:${FALLBACK_IP}" "https://${OLD_ZONE_NAME}/_cf-saas-health" || true)"
    else
      TAKEOVER_HEADERS="$(curl -sSI --max-time 8 "https://${OLD_ZONE_NAME}/_cf-saas-health" || true)"
    fi
    if echo "${TAKEOVER_HEADERS}" | grep -qi "x-sarva-edge-mode: cf-saas-preferred"; then
      EDGE_TAKEOVER_OK=true
      echo "  ✅ Parent-Zone SaaS Worker is now actively serving https://${OLD_ZONE_NAME}/ (x-sarva-edge-mode: cf-saas-preferred, attempt=${attempt})!"
      break
    fi
    echo "  ⏳ Waiting for Cloudflare edge hostname priority release (attempt ${attempt}/15)..."
    sleep 3
  done
  if [ "${EDGE_TAKEOVER_OK}" != "true" ]; then
    echo "⚠️ Hostname priority release still propagating across Cloudflare POPs; re-run verify-preflight in ~30s." >&2
  fi
fi

if [ -n "${JSON_OUT}" ]; then
  mkdir -p "$(dirname "${JSON_OUT}")"
  jq -n \
    --arg old_zone "${OLD_ZONE_NAME}" \
    --arg old_zone_id "${OLD_ZONE_ID}" \
    --arg parent_zone "${PARENT_ZONE_NAME}" \
    --arg fallback_host "${FALLBACK_HOST}" \
    --arg pages_project "${PAGES_PROJECT}" \
    --arg redirect_action "${REDIRECT_ACTION}" \
    --argjson dry_run "$( [ "${DRY_RUN}" = "1" ] && echo true || echo false )" \
    --argjson edge_takeover_ok "${EDGE_TAKEOVER_OK}" \
    '{
      old_zone: $old_zone,
      old_zone_id: $old_zone_id,
      parent_zone: $parent_zone,
      fallback_host: $fallback_host,
      pages_project: $pages_project,
      dry_run: $dry_run,
      redirect_action: $redirect_action,
      edge_takeover_ok: $edge_takeover_ok
    }' > "${JSON_OUT}"
fi
