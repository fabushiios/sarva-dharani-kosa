# Carrier DNS scheduling for cn.sarvakosa.com

## Live routing

- Root authority: Cloudflare (`armando.ns.cloudflare.com`, `may.ns.cloudflare.com`). Existing root website and mail DNS records stay there.
- Cloudflare redirects mainland HTML GET/HEAD visits on root/www to `https://cn.sarvakosa.com`, preserving the path and query. API paths are excluded.
- Child authority: domestic DNSPod (`f1g1ns1.dnspod.net`, `f1g1ns2.dnspod.net`), zone 100468999. The child zone is enabled.
- Default, 电信, 联通 and 移动 CNAME records initially use `cn.sarvakosa.com.eo.dnse4.com`, TTL 600. These are independent DNS controls with one shared EdgeOne target. There are no independent paid carrier nodes yet.
- `www.sarvakosa.com` and the Pages deployment are alternate URLs sharing the same origin. They are not verified DNS takeover targets for the `cn` hostname.

This free child-zone design avoids root CNAME/MX/TXT conflicts. DNSPod root CNAME flattening requires a paid plan. The old international/root DNSPod zones are not part of live authority.

## Credentials and schedule

Programmatic-only user `sarvakosa-cn-dns-scheduler` has policy `SarvakosaCnDnsScheduler` (298535207), limited to child zone 100468999 under domestic account 100011220375. Permissions: DescribeRecordList, DescribeRecordLineList, CreateRecord, ModifyRecord. Live verification confirmed root-zone access is denied.

Actions Secrets: `CN_DNS_TENCENTCLOUD_SECRET_ID`, `CN_DNS_TENCENTCLOUD_SECRET_KEY`. Old international `TENCENTCLOUD_*` secrets are not used by this workflow. No credential values are committed.

`layer1-dns.yml` runs every six hours at 00:15, 06:15, 12:15 and 18:15 UTC (08:15, 14:15, 20:15, 02:15 Asia/Shanghai). Manual runs default to dry-run. Its order is:

1. Controller tests, restricted credential check and public website correctness.
2. Real Globalping measurements for China Telecom/Unicom/Mobile and overseas.
3. Conditional DNS synchronization, followed by a summary and downloadable reports.

Incomplete probe coverage fails the job, writes diagnostics, does not publish a routing manifest and skips synchronization. API requests have a 20-second timeout. Any carrier without a measured candidate with at least 3 samples and 95% success retains its existing record. Evidence older than one hour is rejected. Every target must have trusted TLS for the exact `cn.sarvakosa.com` SNI and return HTTP 200 HTML with the expected site title using that Host header. No certificate bypass is supported.

This is periodic scheduling, not instantaneous failover. DNS caches and TTL add delay. If no healthy alternative exists, retaining a record does not make an unavailable provider recover.

## Measurements

Dry-run 50439392287 passed credential, content and probe checks with 15 real samples: CT 4/4, CU 4/4, CMCC 3/4, overseas 3/3. This is a small snapshot, not an SLA. CMCC had one TLS timeout; CU had one roughly 13-second sample.

Globalping access is intermittent: earlier GitHub measurements returned 403 access_forbidden, while the above run was accepted without a token. Dashboard GitHub login also encountered ERR_CONNECTION_CLOSED at its authentication server. No token was created. A valid `GLOBALPING_API_TOKEN` may be configured through normal service authorization, but cannot guarantee service availability. Failed measurements must continue to hold DNS.

`edge-observations.yml` separately compares the EdgeOne URL and www Pages URL without DNS credentials; its findings do not independently authorize changing the cn DNS target.

## Oracle minute observer

`oracle-route-observer.mjs` and `sarvakosa-route-observer.service` are deployed on the existing Oracle Phoenix VPS. The service checks the public root, direct EdgeOne root, direct Pages root and public cn every 60 seconds, with trusted TLS, exact Host/SNI, HTTP 200 and the expected site title. Each request has a ten-second deadline. It retains only the last 60 rounds in `/var/lib/sarvakosa-route-observer/status.json`, starts at boot, opens no listening port and has no DNS credentials. Its single US vantage point cannot determine Chinese carrier health or authorize DNS failover.

Installation paths: `/opt/sarvakosa-route-observer/oracle-route-observer.mjs` and `/etc/systemd/system/sarvakosa-route-observer.service`. Inspect with `systemctl status sarvakosa-route-observer` and read the state JSON as root. Stop or roll back this observer with `sudo systemctl disable --now sarvakosa-route-observer`; existing web services and routing do not depend on it.

The root hostname migration to direct EdgeOne NS mode (Route A) is prepared and verified via `scripts/verify-edgeone-ns-cutover.mjs` and `.github/workflows/edgeone-ns-cutover-verify.yml`; see `scripts/EDGEONE-NS-CUTOVER.md` for the exact Squarespace/EdgeOne cutover checklist, mandatory `Host: sarva-dharani-kosa.pages.dev` origin safeguard, and instant rollback steps. Until Squarespace NS is switched, Cloudflare remains authoritative and `check-edge-entries.mjs` verifies `sarvakosa.com`, `cn.sarvakosa.com`, `sarva-dharani-kosa.pages.dev` (HTTP 200 HTML) plus `www.sarvakosa.com` (canonical 301/308 -> `https://sarvakosa.com/`).

## Adding carrier nodes

Set repository variables `EXTRA_EDGE_ORIGINS`, for example `ct=https://ct.example.com,cu=https://cu.example.com,cm=https://cm.example.com`, plus matching `CT_PREMIUM_TARGET`, `CU_PREMIUM_TARGET`, `CM_PREMIUM_TARGET` (IPv4 or DNS names). Each probe URL must represent the same server/service as its corresponding DNS target; IDs must match. Each server must serve the correct site and trusted certificate for `cn.sarvakosa.com`. The DNS controller independently verifies this Host/SNI before writes. Run manual dry-run, inspect the measurements and then request apply. Buying a node or filling a target without a matching probe origin does not activate it.

## Rollback

Disable `layer1-dns.yml` and restore the four child records to the EdgeOne CNAME above. To remove child delegation, replace Cloudflare's two `cn` NS records with the former DNS-only `cn` CNAME. Do not change the root registrar NS for child rollback. Existing mail DNS has been retained; actual email send/receive was not tested.
