import { callDnspodApi } from './sync-china-carrier-dns.mjs';
import { DEFAULT_ROOT_DOMAIN, resolveHybridConfigFromEnv } from './lib/cf-preferred-domains.mjs';

const credentials = {
  secretId: process.env.TENCENTCLOUD_SECRET_ID,
  secretKey: process.env.TENCENTCLOUD_SECRET_KEY,
};
if (!credentials.secretId || !credentials.secretKey) {
  throw new Error('Missing DNSPod API credentials');
}
if (process.env.DNSPOD_API_REGION !== 'domestic') {
  throw new Error('Expected domestic DNSPod endpoint');
}

const hybrid = resolveHybridConfigFromEnv(process.env);
const domain = hybrid.domain;
const lines = await callDnspodApi(
  'DescribeRecordLineList',
  { Domain: domain, DomainGrade: process.env.DNSPOD_DOMAIN_GRADE || 'DP_Free' },
  credentials
);
for (const name of ['默认', '电信', '联通', '移动']) {
  if (!lines.LineList?.some((x) => x.Name === name)) {
    throw new Error(`Missing DNS line: ${name}`);
  }
}

const records = await callDnspodApi('DescribeRecordList', { Domain: domain, Subdomain: '@', Limit: 200 }, credentials);
const allApex = Array.isArray(records.RecordList) ? records.RecordList.filter((r) => r.Name === '@') : [];

if (hybrid.isApexHybrid && domain === DEFAULT_ROOT_DOMAIN) {
  const cnameOnApex = allApex.filter((r) => r.Type === 'CNAME' && r.Status === 'ENABLE');
  if (cnameOnApex.length > 0) {
    throw new Error(
      `Apex ${domain} has enabled CNAME records (${cnameOnApex.map((r) => `${r.Line}:${r.Value}`).join(', ')}); apex-hybrid requires A records only to coexist with MX/TXT`
    );
  }
  const aRecords = allApex.filter((r) => r.Type === 'A' && r.Status === 'ENABLE');
  const txtRecords = allApex.filter((r) => r.Type === 'TXT' && r.Status === 'ENABLE');
  const mxRecords = allApex.filter((r) => r.Type === 'MX' && r.Status === 'ENABLE');
  const hasGscTxt = txtRecords.some((r) => String(r.Value || '').includes('google-site-verification='));
  if (!hasGscTxt && process.env.ALLOW_MISSING_GSC_TXT !== 'true') {
    throw new Error(`Missing google-site-verification TXT record on DNSPod root zone ${domain}`);
  }
  console.log(
    JSON.stringify(
      {
        mode: 'apex-hybrid',
        domain,
        carrierLinesVerified: true,
        apexAOnlyVerified: true,
        hasGscTxt,
        mxRecordCount: mxRecords.length,
        records: aRecords.map((r) => ({ line: r.Line, type: r.Type, value: r.Value, ttl: r.TTL })),
      },
      null,
      2
    )
  );
} else {
  const business = allApex.filter((r) => ['CNAME', 'A'].includes(r.Type));
  for (const name of ['默认', '电信', '联通', '移动']) {
    if (!business.some((r) => r.Line === name && r.Status === 'ENABLE')) {
      throw new Error(`Missing enabled DNS record: ${name}`);
    }
  }
  let rootDenied = false;
  try {
    await callDnspodApi('DescribeRecordList', { Domain: DEFAULT_ROOT_DOMAIN, Limit: 1 }, credentials);
  } catch (e) {
    if (/AuthFailure.UnauthorizedOperation/.test(e.message)) rootDenied = true;
    else throw e;
  }
  if (!rootDenied) {
    console.error(
      `⚠️ Warning: DNSPod credential scope includes root zone ${DEFAULT_ROOT_DOMAIN} (expected during/after apex-hybrid migration).`
    );
  }
  console.log(
    JSON.stringify(
      {
        mode: 'cn-subdomain',
        domain,
        carrierLinesVerified: true,
        rootZoneAccessDenied: rootDenied,
        records: business.map((r) => ({ line: r.Line, type: r.Type, value: r.Value, ttl: r.TTL })),
      },
      null,
      2
    )
  );
}
