# Carrier DNS scheduling for cn.sarvakosa.com (Cloudflare SaaS + Preferred Domains)

## Live routing

- **Root authority**: Cloudflare (`armando.ns.cloudflare.com`, `may.ns.cloudflare.com`). Existing root website (`sarvakosa.com` -> Cloudflare Pages), `www` canonical 301, GSC TXT, and mail DNS records remain untouched on Cloudflare.
- **Mainland entry**: Cloudflare redirects mainland HTML GET/HEAD visits on root/www to `https://cn.sarvakosa.com`, preserving path and query (API paths excluded).
- **Domestic child authority**: domestic DNSPod (`f1g1ns1.dnspod.net`, `f1g1ns2.dnspod.net`), zone `100468999`.
- **Cloudflare for SaaS + Proxy Worker**:
  - `fallback.sarvakosa.com` (`AAAA 100::`, Proxied) acts as the Cloudflare for SaaS Fallback Origin inside the `sarvakosa.com` zone.
  - `cn.sarvakosa.com` is configured as a Cloudflare for SaaS Custom Hostname (TXT ownership + Delegated DCV CNAME `_acme-challenge` in DNSPod for automatic renewal).
  - `workers/cn-saas-proxy` handles `cn.sarvakosa.com/*` and `fallback.sarvakosa.com/*`, rewriting `url.hostname` and `Host` to `sarva-dharani-kosa.pages.dev`, passing through `/.well-known/*` DCV paths, preserving redirects, and setting `x-sarva-edge-mode: cf-saas-preferred`.
- **Preferred-domain carrier CNAME lines** (DNSPod TTL 600):
  - `默认`: always pinned to `fallback.sarvakosa.com` (official Cloudflare Anycast — zero third-party dependency for overseas/unlisted resolvers).
  - `电信`, `联通`, `移动`: automatically scheduled to the fastest healthy verified preferred domain from the candidate pool (`CF_PREFERRED_DOMAINS` + optional `CT_PREFERRED_DOMAIN` / `CU_PREFERRED_DOMAIN` / `CM_PREFERRED_DOMAIN`, defaulting to the built-in curated pool in `scripts/lib/cf-preferred-domains.mjs`), automatically failing back to `fallback.sarvakosa.com` whenever preferred domains degrade.
- **EdgeOne retired**: Tencent Cloud EdgeOne is no longer used. See `scripts/CF-PREFERRED-DOMAIN-GUIDE.md` for the complete setup, verification, and rollback checklist.

## Credentials and schedule

- Domestic DNSPod scoped programmatic user `sarvakosa-cn-dns-scheduler` (policy `SarvakosaCnDnsScheduler`, zone `100468999` only; root-zone access verified denied).
  - Actions Secrets: `CN_DNS_TENCENTCLOUD_SECRET_ID`, `CN_DNS_TENCENTCLOUD_SECRET_KEY`.
- Cloudflare SaaS / Worker provisioning (manual workflow `cf-preferred-domain-setup.yml` only):
  - Actions Secrets: `CLOUDFLARE_ZONE_API_TOKEN` / `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
- Optional Repository Variables for customizing the preferred domain pool:
  - `CF_FALLBACK_TARGET` (default `fallback.sarvakosa.com`)
  - `CF_PREFERRED_DOMAINS` (comma-separated hostnames or `id=hostname` entries; overrides built-in default pool)
  - `CT_PREFERRED_DOMAIN`, `CU_PREFERRED_DOMAIN`, `CM_PREFERRED_DOMAIN` (optional carrier-specific preferred targets)

`layer1-dns.yml` runs every six hours at 00:15, 06:15, 12:15 and 18:15 UTC (08:15, 14:15, 20:15, 02:15 Asia/Shanghai). Manual runs default to `--dry-run`. Its order is:

1. Controller, preferred-domain pool, Worker, prober, and entry unit tests.
2. Restricted domestic DNSPod child-zone credential check (`check-child-dns-access.mjs`) and public website entry checks (`check-edge-entries.mjs`).
3. Real Globalping HTTPS measurements across China Telecom, Unicom, Mobile, and Overseas using `target = <preferred-domain>` and `measurementOptions.request.host = cn.sarvakosa.com`.
4. Direct TLS SNI + HTTP 200 + `cf-ray` + HTML title verification followed by conditional idempotent DNSPod synchronization.

## Safety & fail-closed invariants

- **Baseline coverage gate**: If Globalping fails or the official `cf_fallback` baseline lacks coverage in any carrier group, the job fails closed, writes diagnostics, publishes no routing manifest, and leaves existing DNS records intact.
- **Individual preferred-domain fault tolerance**: If a single community preferred domain goes offline/NXDOMAIN, it is recorded as degraded without blocking failover to other healthy preferred domains or `fallback.sarvakosa.com`.
- **Anti-hijack & TLS enforcement**: Any candidate returning a 3xx redirect (BYOIP hijack), missing `cf-ray`, failing strict `cn.sarvakosa.com` TLS SNI validation, or missing the expected site title (`梵音宝典`) is rejected and skipped down the ranked candidate chain to `fallback.sarvakosa.com`. No certificate bypass is supported.
- **Carrier stability threshold**: Applying a change to a carrier line requires fresh evidence (< 1 hour old) and at least 3 samples with >= 95% success rate; otherwise that carrier holds its existing DNS record (`HOLD`). Anti-flap hysteresis requires >= 120ms and >= 12% composite score improvement before switching away from a healthy current winner.

## Observations & Oracle minute observer

- `edge-observations.yml` runs read-only every six hours (no DNS credentials) comparing live `cn.sarvakosa.com` (preferred domain), `fallback.sarvakosa.com` (Cloudflare SaaS official baseline for `cn.sarvakosa.com`), and `sarvakosa.com` (root Pages).
- `oracle-route-observer.mjs` and `sarvakosa-route-observer.service` on the Oracle Phoenix VPS check `sarvakosa.com`, `fallback.sarvakosa.com` (Host `cn.sarvakosa.com`), `sarva-dharani-kosa.pages.dev`, `cn.sarvakosa.com`, and an optional `CF_OBSERVER_PREFERRED_TARGET` every 60 seconds, retaining the last 60 rounds in `/var/lib/sarvakosa-route-observer/status.json` with no listening port and no DNS credentials.

## Rollback

Disable `layer1-dns.yml` and point all four `cn.sarvakosa.com` DNSPod lines (`默认`, `电信`, `联通`, `移动`) to `fallback.sarvakosa.com` (official Cloudflare SaaS fallback origin). To remove child delegation entirely, replace Cloudflare's two `cn` NS records with a standard proxied record; do not touch root registrar NS or mail DNS.
