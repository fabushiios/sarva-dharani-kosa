# Route A: Migrating `sarvakosa.com` to Tencent Cloud EdgeOne NS Mode

## Objective

Eliminate the mainland China `sarvakosa.com -> 302 -> cn.sarvakosa.com` HTTP redirect and the first-hop Cloudflare `ECONNRESET` failure on China Mobile/Unicom, while keeping `https://sarvakosa.com` as the single canonical root URL at zero additional DNS/CDN cost.

- **Before**: Squarespace NS -> Cloudflare (`armando.ns.cloudflare.com`, `may.ns.cloudflare.com`) -> China HTML visits must first complete TCP+TLS to Cloudflare to receive a `302` redirect to `cn.sarvakosa.com` (EdgeOne). China Mobile fails ~80% of first-hop Cloudflare handshakes (`ECONNRESET`), preventing the redirect from ever arriving.
- **After (Route A)**: Squarespace NS -> Tencent Cloud EdgeOne NS -> `sarvakosa.com` resolves directly to EdgeOne globally (China mainland ~450–900ms with 100% CMCC availability; overseas ~150–380ms), proxying to `sarva-dharani-kosa.pages.dev` origin. Zero `cn.` redirect, unified canonical domain, unified Service Worker / IndexedDB / audio model cache.

---

## Automated Verification Tooling

- Script: `scripts/verify-edgeone-ns-cutover.mjs`
- Unit tests: `node --test tests/edgeone-cutover.test.mjs tests/edge-entries.test.mjs tests/probe-coverage.test.mjs tests/dns-controller.test.mjs`
- GitHub Actions workflow: `.github/workflows/edgeone-ns-cutover-verify.yml` (manual `workflow_dispatch` supporting `preflight` and `post-cutover` modes)

```bash
# 1. Pre-cutover check (current baseline + optional check against EdgeOne assigned NS before Squarespace switch)
node scripts/verify-edgeone-ns-cutover.mjs --mode preflight --strict-www --edgeone-ns <eo-ns1>,<eo-ns2>

# 2. Post-cutover verification (after Squarespace NS propagation)
node scripts/verify-edgeone-ns-cutover.mjs --mode post-cutover --check-china
```

---

## Critical Safeguard: Origin Host Header (`sarva-dharani-kosa.pages.dev`)

Cloudflare Pages requires apex custom domains (`sarvakosa.com`) to belong to an active Cloudflare zone. After root NS moves away from Cloudflare, Cloudflare marks the zone as moved and eventually removes it (typically 7–28 days later), detaching `sarvakosa.com` from Pages custom domains.

**Mandatory EdgeOne origin setting**:
- **Origin Address (源站地址)**: `sarva-dharani-kosa.pages.dev` (HTTPS 443)
- **Origin Host Header (回源 HOST)**: `sarva-dharani-kosa.pages.dev` (NOT `sarvakosa.com`)

Verified by `pages-origin-host-independence`: `https://sarva-dharani-kosa.pages.dev/` with `Host: sarva-dharani-kosa.pages.dev` serves HTTP 200 HTML with `<link rel="canonical" href="https://sarvakosa.com/">`, all SSR routes, static assets, and API functions, making EdgeOne completely immune to Cloudflare removing the inactive `sarvakosa.com` zone later.

---

## Step-by-Step Cutover Checklist (Console Operations)

### Step 1: Switch `sarvakosa.com` Site in Tencent Cloud EdgeOne to NS Mode & Configure Records

In Tencent Cloud EdgeOne Console (`sarvakosa.com`):

1. **Access Mode**: Convert/create site `sarvakosa.com` in **NS 接入** mode and note the two assigned EdgeOne NS servers (for example `ns1.dnsv5.com` / `ns2.dnsv5.com`, exact values shown in console).
2. **DNS Records in EdgeOne** (must be created BEFORE switching Squarespace NS):

| Host | Type | Value / Target | Proxy (加速) | Notes |
| --- | --- | --- | --- | --- |
| `@` | CNAME / Origin | `sarva-dharani-kosa.pages.dev` (Origin Host: `sarva-dharani-kosa.pages.dev`) | **ON** | Root apex serves site globally via EdgeOne |
| `www` | CNAME / Origin | `sarva-dharani-kosa.pages.dev` (Origin Host: `sarva-dharani-kosa.pages.dev`) | **ON** | Used with EdgeOne 301 rule below |
| `cn` | CNAME / Origin | `sarva-dharani-kosa.pages.dev` (Origin Host: `sarva-dharani-kosa.pages.dev`) | **ON** | Keep serving 200 during 7-day transition (or 301 -> `https://sarvakosa.com` afterward) |
| `@` | TXT | `google-site-verification=AyjR8cOh1S2XHLXmWKq-rLQ7nxgsMpPVVaC7Xlz0Ow0` | DNS-only | Preserves Google Search Console ownership |
| `@` | MX / TXT (SPF) | *(Only if `@sarvakosa.com` mail is still needed)* External mail provider MX & SPF | DNS-only | Do NOT copy `route*.mx.cloudflare.net` (Cloudflare Email Routing stops once NS leaves Cloudflare) |

3. **EdgeOne SSL/TLS Certificates**:
   - Confirm valid EdgeOne free certificates are **Active** for `sarvakosa.com`, `www.sarvakosa.com`, and `cn.sarvakosa.com`.
   - Enable **Force HTTPS** (HTTP -> HTTPS 301), **TLS 1.2+**, **Brotli**, and keep **HTTP/3 QUIC OFF** if mainland mobile/unicom UDP resets recur.

4. **EdgeOne Rule Engine — Canonical 301 Redirects**:
   - Rule 1 (`www` -> apex):
     - Condition: `Host == "www.sarvakosa.com"`
     - Action: Redirect `301` -> `https://sarvakosa.com${uri}` (preserve query string)
   - Rule 2 (strip trailing slash on pages):
     - Condition: `Host == "sarvakosa.com"` AND path matches `^/(.+)/$` AND path does NOT start with `/api/`, `/qa-api/`, `/source-proxy/`, `/hf-cdn/`, `/ort-cdn/`, `/zh-tts-cdn/`
     - Action: Redirect `301` -> `https://sarvakosa.com/${1}` (preserve query string)
   - *(Optional, 7 days after cutover)* Rule 3 (`cn` retirement):
     - Condition: `Host == "cn.sarvakosa.com"`
     - Action: Redirect `301` -> `https://sarvakosa.com${uri}` (preserve query string)

5. **EdgeOne Cache Rules (maximize Mainland China HIT rate)**:
   - Default policy: **Follow Origin (`Cache-Control` / `s-maxage`)** — matches the upgraded `production` `_headers` (`/` `s-maxage=1800`, manifests `s-maxage=1800`, SSR pages `s-maxage=604800`, immutable assets/fonts/corpus `max-age=31536000`).
   - API bypass rule: `/api/*`, `/qa-api/*` -> **Do Not Cache (`no-store`)**.
   - Optional HTML `Vary: Accept` cache-key normalization: for browser HTML requests (when `Accept` does not contain `text/markdown` or `application/json`), ignore `Accept` header differences in EdgeOne cache key so Chrome, Safari, Firefox, and WeChat share the exact same cached HTML object on every EdgeOne POP.

### Step 2: Run Strict Preflight Against EdgeOne Assigned NS

Before touching Squarespace, run the workflow `.github/workflows/edgeone-ns-cutover-verify.yml` (or local CLI):

```bash
node scripts/verify-edgeone-ns-cutover.mjs \
  --mode preflight \
  --strict-www \
  --edgeone-ns <eo-ns1>,<eo-ns2>
```

Proceed to Step 3 ONLY when `ready=true` and `blockers=0`.

### Step 3: Switch Nameservers at Squarespace

1. Log in to **Squarespace Domains** -> `sarvakosa.com` -> DNS -> Domain Nameservers.
2. Replace `armando.ns.cloudflare.com` and `may.ns.cloudflare.com` with the two EdgeOne NS servers verified in Step 2.
3. Keep Cloudflare's existing zone untouched for at least 48 hours during global DNS TTL drain so in-flight resolvers continue receiving valid responses.

### Step 4: Verify Post-Cutover Globally & Across China Three Carriers

Wait 10–30 minutes for NS propagation, then run `.github/workflows/edgeone-ns-cutover-verify.yml` with `mode=post-cutover` and `check_china=true` (or locally):

```bash
node scripts/verify-edgeone-ns-cutover.mjs --mode post-cutover --check-china
```

Confirm:
- `public-ns-migrated`: NS is now EdgeOne (no longer `*.ns.cloudflare.com`)
- `public-gsc-txt-preserved`: GSC TXT still present
- `edgeone-root-home`: `https://sarvakosa.com/` returns HTTP `200` with `eo-cache-status`
- `edgeone-www-canonical-redirect`: `https://www.sarvakosa.com/` returns HTTP `301 -> https://sarvakosa.com/` via EdgeOne
- `china-direct-apex-no-redirect`: China Telecom/Unicom/Mobile hit `https://sarvakosa.com/` directly via EdgeOne with HTTP `200` and **zero `302 -> cn.sarvakosa.com` redirects**

After verifying stability:
- Disable the legacy `layer1-dns.yml` schedule (or keep `edge-observations.yml` running as read-only China three-carrier telemetry).
- In Cloudflare Dashboard (optional cleanup), disable the old mainland `sarvakosa.com -> cn.sarvakosa.com` Redirect Rule so a future rollback won't unexpectedly redirect unless desired.

---

## Instant Rollback

If any unexpected issue appears after switching Squarespace NS:

1. In Squarespace Domains, restore `sarvakosa.com` nameservers to:
   - `armando.ns.cloudflare.com`
   - `may.ns.cloudflare.com`
2. Existing Cloudflare DNS records, Pages bindings, and `cn.sarvakosa.com` child delegation immediately resume serving.
