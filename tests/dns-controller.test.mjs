import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCarrierDnsPlan,
  buildTargetMapFromManifestAndEnv,
  certMatchesHostname,
  selectHealthyMeasuredCandidates,
  verifyTlsCertForHostname,
} from '../scripts/sync-china-carrier-dns.mjs';

test('default plan uses Cloudflare SaaS fallback origin and supported TTL >= 600', () => {
  const p = buildCarrierDnsPlan({ carriers: {} });
  assert.deepEqual(
    p.records.map((r) => r.recordLine),
    ['China Telecom', 'China Unicom', 'China Mobile', 'Default']
  );
  assert.ok(p.records.every((r) => r.value === 'fallback.sarvakosa.com' && r.ttl >= 600));
  assert.equal(p.fullHostname, 'cn.sarvakosa.com');
});

test('domestic child zone schedules measured preferred domains per carrier and pins Default to fallback.sarvakosa.com', () => {
  const manifest = {
    version: 2,
    requestHost: 'cn.sarvakosa.com',
    fallbackOriginId: 'cf_fallback',
    origins: [
      { id: 'cf_fallback', target: 'fallback.sarvakosa.com', recordType: 'CNAME', role: 'fallback' },
      { id: 'cf_090227', target: 'cf.090227.xyz', recordType: 'CNAME', role: 'preferred' },
      { id: 'cf_sinfan', target: 'saas.sin.fan', recordType: 'CNAME', role: 'preferred' },
    ],
    carriers: {
      CT: {
        recommendedOriginId: 'cf_sinfan',
        fallbackOriginId: 'cf_090227',
        rankedOriginIds: ['cf_sinfan', 'cf_090227', 'cf_fallback'],
      },
      CU: {
        recommendedOriginId: 'cf_090227',
        fallbackOriginId: 'cf_fallback',
        rankedOriginIds: ['cf_090227', 'cf_fallback'],
      },
      CMCC: {
        recommendedOriginId: 'cf_fallback',
        fallbackOriginId: 'cf_090227',
        rankedOriginIds: ['cf_fallback', 'cf_090227'],
      },
    },
  };

  const targetMap = buildTargetMapFromManifestAndEnv(manifest, {});
  const plan = buildCarrierDnsPlan(manifest, {
    domain: 'cn.sarvakosa.com',
    domestic: true,
    targetMap,
  });

  assert.deepEqual(
    plan.records.map((r) => r.recordLine),
    ['电信', '联通', '移动', '默认']
  );
  const byLine = Object.fromEntries(plan.records.map((r) => [r.recordLine, r]));
  assert.equal(byLine['电信'].value, 'saas.sin.fan');
  assert.deepEqual(
    byLine['电信'].candidateChain.map((c) => c.value),
    ['saas.sin.fan', 'cf.090227.xyz', 'fallback.sarvakosa.com']
  );
  assert.equal(byLine['联通'].value, 'cf.090227.xyz');
  assert.equal(byLine['移动'].value, 'fallback.sarvakosa.com');
  assert.equal(byLine['默认'].value, 'fallback.sarvakosa.com');
  assert.ok(plan.records.every((r) => r.fullHostname === 'cn.sarvakosa.com'));
});

test('selectHealthyMeasuredCandidates requires >=3 samples and >=95% success rate', () => {
  const decision = {
    metrics: {
      cf_090227: { sampleCount: 5, successRate: 0.6 },
      cf_sinfan: { sampleCount: 2, successRate: 1.0 },
      cf_fallback: { sampleCount: 4, successRate: 1.0 },
    },
  };
  const chain = [
    { originId: 'cf_090227', value: 'cf.090227.xyz' },
    { originId: 'cf_sinfan', value: 'saas.sin.fan' },
    { originId: 'cf_fallback', value: 'fallback.sarvakosa.com' },
  ];
  const healthy = selectHealthyMeasuredCandidates(decision, chain);
  assert.deepEqual(
    healthy.map((c) => c.originId),
    ['cf_fallback']
  );
});

test('buildTargetMapFromManifestAndEnv supports env preferred pool and IPv4 A records', () => {
  const targetMap = buildTargetMapFromManifestAndEnv(
    { origins: [] },
    {
      CF_FALLBACK_TARGET: 'origin-fb.sarvakosa.com',
      CF_PREFERRED_DOMAINS: 'custom_a=cf.example.net,104.18.10.20',
      CT_PREFERRED_DOMAIN: '104.16.12.34',
    }
  );
  assert.equal(targetMap.cf_fallback.value, 'origin-fb.sarvakosa.com');
  assert.equal(targetMap.cf_fallback.recordType, 'CNAME');
  assert.equal(targetMap.custom_a.value, 'cf.example.net');
  assert.equal(targetMap.ct_pref.value, '104.16.12.34');
  assert.equal(targetMap.ct_pref.recordType, 'A');
});

test('certMatchesHostname and verifyTlsCertForHostname enforce exact SAN and reject untrusted TLS', async () => {
  assert.equal(certMatchesHostname({ subjectaltname: 'DNS:cn.sarvakosa.com' }, 'cn.sarvakosa.com'), true);
  assert.equal(certMatchesHostname({ subjectaltname: 'DNS:*.sarvakosa.com' }, 'cn.sarvakosa.com'), true);
  assert.equal(certMatchesHostname({ subjectaltname: 'DNS:sarvakosa.com' }, 'cn.sarvakosa.com'), false);

  const result = await verifyTlsCertForHostname('127.0.0.1', 'cn.sarvakosa.com', 200);
  assert.equal(result.ok, false);
});
