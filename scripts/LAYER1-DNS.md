# Layer-1 DNS scheduling

DNSPod international zone: sarvakosa.com (7015787). Secrets: TENCENTCLOUD_SECRET_ID and TENCENTCLOUD_SECRET_KEY. Dedicated account permissions are limited to this domain: DescribeRecordList, DescribeRecordLineList, CreateRecord, ModifyRecord.

The workflow runs every six hours and supports manual dry runs. It measures China Telecom, Unicom, Mobile and overseas probes using Globalping. It preserves each carrier record when that carrier has no healthy measured candidate, and refuses all writes when evidence is over one hour old. TLS trust, validity and root hostname are checked before any writes. The free plan uses 600-second TTL. DNS cache propagation and the six-hour schedule mean this is periodic recovery, not instant failover.

Current deployment has one independent edge provider: EdgeOne. The former Cloudflare root entry is not an independent fallback after the NS migration. No carrier-specific records have been created on the international account; its default points to sarvakosa.com.eo.dnse4.com. Default stays on EdgeOne.

To add premium nodes, set repository variables EXTRA_EDGE_ORIGINS to ct=https://ct.example.com,cu=https://cu.example.com,cm=https://cm.example.com and set corresponding CT_PREMIUM_TARGET, CU_PREMIUM_TARGET, CM_PREMIUM_TARGET. Probe origin IDs must match the target IDs. Each target must serve a trusted certificate for sarvakosa.com and the correct site with SNI/Host sarvakosa.com. Run manual dry-run and inspect artifacts before applying. Missing or unhealthy targets cannot take over DNS.

Cloudflare Email Routing depended on Cloudflare DNS. Its MX records are preserved for reference, but mail delivery needs independent verification or migration. Do not assume retaining MX preserves that service after NS migration.

Rollback: disable this workflow, restore DNSPod carrier/default record values or restore the previous registrar NS armando.ns.cloudflare.com and may.ns.cloudflare.com. Keep the old Cloudflare zone and exported backup during propagation.

## Activation blocker verified 2026-12-19

The current international DNSPod Free account returns 265 lines from DescribeRecordLineList with DomainGrade DP_Free. Default and China are present, but China Telecom, China Unicom and China Mobile are absent. CreateRecord with carrier names returns InvalidParameter.RecordLineInvalid. The console dropdown alone is not evidence of entitlement. The workflow is disabled until a DNSPod account/plan actually advertises carrier lines; do not enable on the current plan. Controller preflights all requested lines before any mutation. Default EdgeOne DNS remains active.

## Implementation phase: baseline and independent entry assessment

Three-carrier edge observations is a separate read-only workflow running every six hours. It verifies public homepage content and trusted HTTPS, measures cn.sarvakosa.com (EdgeOne) against www.sarvakosa.com (Cloudflare Pages), publishes summaries, and retains reports for 30 days. It has no DNS credentials or DNS write step. The root DNS scheduler remains disabled until a supported domestic zone is verified.

The www Pages entry currently serves the correct site over HTTPS without EdgeOne, but is only an alternate URL and shares the Pages origin. It is not a root-hostname DNS failover target. A second root-capable provider or server needs separate SNI/Host/certificate/content verification before adding it to DNS scheduling. Do not redirect DNS merely because an alternate subdomain responds.

The domestic DNSPod console requires a separate China-site login. Before any NS migration: fetch supported carrier line IDs, copy and compare all records including MX/TXT/_dnsauth, verify domestic authority answers directly, create least-privilege credentials for that zone, and verify the root application on every selectable target. Keep existing authority serving during propagation.

## 2026-12-19: free subdomain design

The root nameservers have been restored at Squarespace to `armando.ns.cloudflare.com` and `may.ns.cloudflare.com`; 1.1.1.1 confirms this delegation. Root DNS and existing mail records stay with Cloudflare. The existing China redirect can send mainland visitors to `cn.sarvakosa.com`.

Domestic DNSPod has a separate `cn.sarvakosa.com` zone, with Default/Telecom/Unicom/Mobile CNAME records, each initially pointing to `cn.sarvakosa.com.eo.dnse4.com`, TTL 600. The assigned child NS are `f1g1ns1.dnspod.net` and `f1g1ns2.dnspod.net`. Parent delegation must be completed and verified before claiming this is live. These identical initial targets establish carrier controls; they do not provide independent carrier routes or automatic failover.

The domestic free root-zone approach was rejected: CNAME flattening needed to safely coexist with root MX/TXT is limited to paid DNSPod Enterprise/Premium plans. The unused domestic root zone has 13 copied business records but is not delegated.

The initial observations workflow run returned a green job despite Globalping rejecting every measurement with HTTP 403 (`access_forbidden`). Its zero-sample report is not a performance baseline. The prober now records measurement errors, fails on missing carrier/origin coverage, and writes no new routing manifest when coverage is incomplete. Resolve Globalping access through an authorized account/support before enabling DNS automation. The old root scheduler remains disabled; its international DNS credentials must not be used for the new domestic child zone.

Child delegation completed after user approval: Cloudflare has the two assigned child NS and no cn CNAME. DNSPod child zone 100468999 was initially paused; explicitly enabled on 2026-12-19 11:18 Asia/Shanghai. Its authority now answers the expected CNAME and public HTTPS returns 200. Four records are present (default and three carriers), all using the same EdgeOne target.

The dormant Layer 1 workflow is now manual-only and defaults to dry-run, using the domestic API endpoint and child-zone Chinese carrier line names. It references separate CN_DNS_TENCENTCLOUD_SECRET_ID / CN_DNS_TENCENTCLOUD_SECRET_KEY secrets, not the old international credentials. Keep it disabled until child-zone credentials and valid probe coverage are available.

## Automation commissioning update

User authorized the domestic child-zone account creation and storage. `sarvakosa-cn-dns-scheduler` (programmatic access only) is bound solely to `SarvakosaCnDnsScheduler` (policy 298535207). Both `CN_DNS_TENCENTCLOUD_SECRET_ID` and `CN_DNS_TENCENTCLOUD_SECRET_KEY` are saved in repository Actions Secrets. Live API checks confirmed the four domestic lines and enabled child records; access to the unused domestic root zone was explicitly denied.

Layer 1 scheduling runs every six hours at minute 15 UTC. It checks credential scope and public entry correctness before probing. Probe errors fail the job and skip DNS synchronization, preserving records. Each carrier needs at least three healthy samples (95% success), evidence must be less than one hour old, and targets must pass trusted TLS and an exact `cn.sarvakosa.com` Host/SNI HTML title check. Manual runs default to dry-run. The default and three carrier records still point to the same EdgeOne entry; no independent paid carrier nodes exist yet.

Globalping authentication remains externally blocked: the dashboard eventually loads, but Sign in with GitHub redirects to `dash-directus.globalping.io/auth/login/github`, where Chrome reports `ERR_CONNECTION_CLOSED`, including after retry. No token has been created, and no access restriction was bypassed. GitHub-hosted probes previously returned 403 `access_forbidden`. Until normal Globalping authorization works (or an authorized replacement measurement service is configured), scheduled runs report failure/hold and cannot perform measured route switching.
