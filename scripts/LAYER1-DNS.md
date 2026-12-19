# Layer-1 DNS scheduling

DNSPod international zone: sarvakosa.com (7015787). Secrets: TENCENTCLOUD_SECRET_ID and TENCENTCLOUD_SECRET_KEY. Dedicated account permissions are limited to this domain: DescribeRecordList, DescribeRecordLineList, CreateRecord, ModifyRecord.

The workflow runs every six hours and supports manual dry runs. It measures China Telecom, Unicom, Mobile and overseas probes using Globalping. It preserves each carrier record when that carrier has no healthy measured candidate, and refuses all writes when evidence is over one hour old. TLS trust, validity and root hostname are checked before any writes. The free plan uses 600-second TTL. DNS cache propagation and the six-hour schedule mean this is periodic recovery, not instant failover.

Current deployment has one independent edge provider: EdgeOne. The former Cloudflare root entry is not an independent fallback after the NS migration. All three carrier records initially point to sarvakosa.com.eo.dnse4.com; this provides per-carrier records but not three dedicated physical routes. Default stays on EdgeOne.

To add premium nodes, set repository variables EXTRA_EDGE_ORIGINS to ct=https://ct.example.com,cu=https://cu.example.com,cm=https://cm.example.com and set corresponding CT_PREMIUM_TARGET, CU_PREMIUM_TARGET, CM_PREMIUM_TARGET. Probe origin IDs must match the target IDs. Each target must serve a trusted certificate for sarvakosa.com and the correct site with SNI/Host sarvakosa.com. Run manual dry-run and inspect artifacts before applying. Missing or unhealthy targets cannot take over DNS.

Cloudflare Email Routing depended on Cloudflare DNS. Its MX records are preserved for reference, but mail delivery needs independent verification or migration. Do not assume retaining MX preserves that service after NS migration.

Rollback: disable this workflow, restore DNSPod carrier/default record values or restore the previous registrar NS armando.ns.cloudflare.com and may.ns.cloudflare.com. Keep the old Cloudflare zone and exported backup during propagation.

## Activation blocker verified 2026-12-19

The current international DNSPod Free account returns 265 lines from DescribeRecordLineList with DomainGrade DP_Free. Default and China are present, but China Telecom, China Unicom and China Mobile are absent. CreateRecord with carrier names returns InvalidParameter.RecordLineInvalid. The console dropdown alone is not evidence of entitlement. The workflow is disabled until a DNSPod account/plan actually advertises carrier lines; do not enable on the current plan. Controller preflights all requested lines before any mutation. Default EdgeOne DNS remains active.
