# Carrier DNS scheduling (Dual-Mode: `cn-subdomain` & `apex-hybrid`)

> **Architecture switch (`ROUTING_MODE`)**:
> - Default (`ROUTING_MODE` unset or `cn-subdomain`): manages the current live `cn.sarvakosa.com` child zone on domestic DNSPod with Cloudflare SaaS preferred domains.
> - Unified apex (`ROUTING_MODE=apex-hybrid`, **Pure Option D**): manages the root `sarvakosa.com` zone on domestic DNSPod (`@` **`A` records only**, preserving `MX`/`TXT`), routing Mainland China (`电信` / `联通` / `移动`) to verified carrier-optimal **Cloudflare Preferred IPv4s** (via a dedicated Cloudflare Parent Zone SaaS + proxy Worker with **Cloudflare Web Analytics** injection), while keeping Overseas (`默认`) pinned to Parent-Zone Cloudflare SaaS. Optionally supports plugging in external edge EIPs (`AXISNOW_CN_IPS`) later with zero code changes.
>
> For complete zero-downtime cutover steps, Parent-Zone setup, Cloudflare Web Analytics setup, and emergency rollback, see [scripts/APEX-HYBRID-GUIDE.md](APEX-HYBRID-GUIDE.md).

## Mode 1: `cn-subdomain` (Default until cutover)

- **Root authority**: Cloudflare (`armando.ns.cloudflare.com`, `may.ns.cloudflare.com`). Existing root website (`sarvakosa.com` -> Cloudflare Pages), `www` canonical 301, GSC TXT, and mail DNS records remain untouched on Cloudflare.
- **Mainland entry**: Cloudflare redirects mainland HTML GET/HEAD visits on root/www to `https://cn.sarvakosa.com`, preserving path and query (API paths excluded).
- **Domestic child authority**: domestic DNSPod (`f1g1ns1.dnspod.net`, `f1g1ns2.dnspod.net`), zone `100468999`.
- **Cloudflare for SaaS + Proxy Worker**:
  - `fallback.sarvakosa.com` (`AAAA 100::`, Proxied) acts as the Cloudflare for SaaS Fallback Origin inside the `sarvakosa.com` zone.
  - `cn.sarvakosa.com` is configured as a Cloudflare for SaaS Custom Hostname (TXT ownership + Delegated DCV CNAME `_acme-challenge` in DNSPod for automatic renewal).
  - `workers/cn-saas-proxy` handles `cn.sarvakosa.com/*` and `fallback.sarvakosa.com/*`, rewriting `url.hostname` and `Host` to `sarva-dharani-kosa.pages.dev`, passing through `/.well-known/*` DCV paths, preserving redirects, and setting `x-sarva-edge-mode: cf-saas-preferred`.
- **Preferred-domain carrier CNAME lines** (DNSPod TTL 600):
  - `默认`: always pinned to `fallback.sarvakosa.com`.
  - `电信`, `联通`, `移动`: automatically scheduled to the fastest healthy verified preferred domain (`cf.090227.xyz`, `saas.sin.fan`, `cloudflare.182682.xyz`, or custom `CF_PREFERRED_DOMAINS`), failing back to `fallback.sarvakosa.com` if preferred domains degrade.

## Mode 2: `apex-hybrid` (Unified `sarvakosa.com` — Pure Option D + Cloudflare Web Analytics)

- **Root authority**: domestic DNSPod (`sarvakosa.com` root zone). `@` uses **`A` records only** (`--apex-a-only`, up to `MAX_A_RECORDS_PER_LINE=2` verified IPs per line) so root `MX` and `TXT` (GSC verification, SPF) remain 100% intact.
- **Cloudflare Parent-Zone SaaS (`CF_SAAS_ZONE_NAME`)**: dedicated Cloudflare Free zone (distinct from `sarvakosa.com`, ECH/HTTP3/0-RTT disabled) running Cloudflare for SaaS (`fallback.<parent-zone>`) + `workers/cn-saas-proxy/wrangler.parent-zone.toml` (handles canonical 301 for `www.sarvakosa.com` and optional `cn.sarvakosa.com` -> `https://sarvakosa.com`, plus streaming **Cloudflare Web Analytics** injection across both SPA and Edge SSR HTML pages).
- **Mainland (`电信`, `联通`, `移动`) & Overseas (`默认`)**: Mainland lines resolve to the fastest carrier-verified Cloudflare Preferred IPv4s (avoiding broken Free IPs like `104.21.72.79`); Overseas stays pinned to `fallback.<parent-zone>`. Optional external edge EIPs (`AXISNOW_CN_IPS` / `AXISNOW_{CT,CU,CM}_IP`) can be plugged in anytime with automatic failover back to Cloudflare.

## Credentials and schedule

- Domestic DNSPod credentials:
  - `cn-subdomain`: `CN_DNS_TENCENTCLOUD_SECRET_ID` / `CN_DNS_TENCENTCLOUD_SECRET_KEY` (scoped to child zone `100468999`, root-zone access verified denied).
  - `apex-hybrid`: prefers `ROOT_DNS_TENCENTCLOUD_SECRET_ID` / `ROOT_DNS_TENCENTCLOUD_SECRET_KEY` (falls back to `CN_DNS_*` if policy is expanded to include `sarvakosa.com`).
- Cloudflare SaaS / Worker provisioning (manual workflow `cf-preferred-domain-setup.yml` only):
  - Actions Secrets: `CLOUDFLARE_ZONE_API_TOKEN` / `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, optional `CLOUDFLARE_SAAS_ZONE_ID`.
- Repository Variables:
  - `ROUTING_MODE` (`cn-subdomain` default | `apex-hybrid`)
  - `CF_SAAS_ZONE_NAME` (required for `apex-hybrid`, e.g. `2026088.xyz`)
  - `CF_WEB_ANALYTICS_TOKEN` (Cloudflare Web Analytics manual JS token — injected via Worker + Vite build with automatic deduplication)
  - `CF_FALLBACK_TARGET` (auto-derived as `fallback.<CF_SAAS_ZONE_NAME>` in `apex-hybrid`)
  - `CF_FALLBACK_IPS` (optional static IPv4 overrides for `默认` fallback A records)
  - `CF_PREFERRED_DOMAINS`, `CT_PREFERRED_DOMAIN`, `CU_PREFERRED_DOMAIN`, `CM_PREFERRED_DOMAIN`
  - `AXISNOW_CN_IPS`, `AXISNOW_CT_IP`, `AXISNOW_CU_IP`, `AXISNOW_CM_IP` (optional external edge EIPs; leave unset for Pure Option D)
  - `MAX_A_RECORDS_PER_LINE` (default `2` in `apex-hybrid`), `RETIRE_CN_REDIRECT` (`true` when `cn.sarvakosa.com` 301s to apex)

`layer1-dns.yml` runs every three hours (`15 */3 * * *`). Manual runs default to `--dry-run` and accept `routing_mode_override` (`auto` | `cn-subdomain` | `apex-hybrid`) for safe pre-cutover testing. Its order is:

1. Controller, preferred-domain pool, Worker, prober, and entry unit tests.
2. Domestic DNSPod guardrail check (`check-child-dns-access.mjs`) and public website entry checks (`check-edge-entries.mjs`).
3. Real Globalping HTTPS measurements across China Telecom, Unicom, Mobile, and Overseas.
4. Direct TLS SNI + HTTP 200 HTML title + `cf-ray` verification followed by zero-downtime idempotent DNSPod synchronization (`Modify` -> `Create` -> `Delete`).

## Safety & fail-closed invariants

- **Baseline coverage gate**: If Globalping fails or the official `cf_fallback` baseline lacks coverage in any carrier group, the job fails closed, writes diagnostics, publishes no routing manifest, and leaves existing DNS records intact.
- **Individual candidate fault tolerance**: If an AxisNow Edge EIP or third-party Cloudflare preferred domain goes offline, it is skipped cleanly down the ranked failover chain without blocking failover to other healthy candidates or `cf_fallback`.
- **Anti-hijack & TLS enforcement**: Any candidate returning a 3xx redirect (hijack/misconfig), failing strict exact-hostname TLS SNI validation, missing the expected site title (`梵音宝典`), or missing `cf-ray` on a Cloudflare candidate is rejected. No certificate bypass is supported.
- **Root apex `MX`/`TXT` invariant**: In `apex-hybrid` mode, `sync-china-carrier-dns.mjs` refuses to write any non-`A` record on `@` and filters DNSPod mutations exclusively to `Type === 'A'`, guaranteeing `MX` and `TXT` records are never modified or deleted.
- **Carrier stability threshold**: Applying a change to a carrier line requires fresh evidence (< 1 hour old) and at least 3 samples with >= 95% success rate; otherwise that carrier holds its existing DNS record (`HOLD`). Anti-flap hysteresis requires >= 120ms and >= 12% composite score improvement before switching away from a healthy current winner.

## Observations & Oracle minute observer

- `edge-observations.yml` runs read-only every six hours (no DNS credentials), automatically adapting to `ROUTING_MODE` to compare live unified `sarvakosa.com`, Parent-Zone `cf_fallback`, and configured AxisNow Edge EIPs (or `cn.sarvakosa.com` vs `fallback.sarvakosa.com` vs `sarvakosa.com` in `cn-subdomain` mode).
- `oracle-route-observer.mjs` on the Oracle Phoenix VPS adapts automatically via `resolveHybridConfigFromEnv` and retains the last 60 rounds in `/var/lib/sarvakosa-route-observer/status.json` with no listening port and no DNS credentials.

## Rollback

- **AxisNow failover only**: Clear `AXISNOW_CN_IPS` (and `AXISNOW_*_IP`) and run `layer1-dns.yml` with `apply_dns: true` to switch mainland lines immediately to verified Cloudflare preferred IPv4s.
- **Full rollback to Cloudflare root authority**: Set `ROUTING_MODE=cn-subdomain` (or remove it) and switch `sarvakosa.com` registrar NS back to Cloudflare (`armando.ns.cloudflare.com`, `may.ns.cloudflare.com`). See [scripts/APEX-HYBRID-GUIDE.md](APEX-HYBRID-GUIDE.md) for details.
