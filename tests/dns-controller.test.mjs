import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCarrierDnsPlan,
  buildTargetMapFromManifestAndEnv,
  certMatchesHostname,
  planDnspodLineMutations,
  resolveCandidateIpv4Pool,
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

test('buildTargetMapFromManifestAndEnv supports env preferred pool, AxisNow Edge EIPs, and IPv4 A records', () => {
  const targetMap = buildTargetMapFromManifestAndEnv(
    { origins: [] },
    {
      ROUTING_MODE: 'apex-hybrid',
      CF_SAAS_ZONE_NAME: 'sarva-edge.xyz',
      CF_FALLBACK_TARGET: 'fallback.sarva-edge.xyz',
      AXISNOW_CN_IPS: '203.0.113.10',
      CF_PREFERRED_DOMAINS: 'custom_a=cf.example.net,104.18.10.20',
      CT_PREFERRED_DOMAIN: '104.16.12.34',
    }
  );
  assert.equal(targetMap.cf_fallback.value, 'fallback.sarva-edge.xyz');
  assert.equal(targetMap.cf_fallback.recordType, 'CNAME');
  assert.equal(targetMap.cf_fallback.requireCloudflareRay, true);
  assert.equal(targetMap.axisnow_1.value, '203.0.113.10');
  assert.equal(targetMap.axisnow_1.recordType, 'A');
  assert.equal(targetMap.axisnow_1.provider, 'axisnow-edge');
  assert.equal(targetMap.axisnow_1.requireCloudflareRay, false);
  assert.equal(targetMap.custom_a.value, 'cf.example.net');
  assert.equal(targetMap.ct_pref.value, '104.16.12.34');
  assert.equal(targetMap.ct_pref.recordType, 'A');
});

test('resolveCandidateIpv4Pool honors direct IPv4 -> fallbackIps -> carrier healthyIps -> live resolve4 priority', async () => {
  let dnsCalled = false;
  const direct = await resolveCandidateIpv4Pool(
    { originId: 'axisnow_1', value: '203.0.113.10' },
    {
      resolve4Impl: async () => {
        dnsCalled = true;
        return ['1.1.1.1'];
      },
    }
  );
  assert.deepEqual(direct, ['203.0.113.10']);
  assert.equal(dnsCalled, false);

  const fallbackPool = await resolveCandidateIpv4Pool(
    { originId: 'cf_fallback', value: 'fallback.sarva-edge.xyz' },
    {
      fallbackIps: ['172.67.177.136'],
      carrierDecision: {
        metrics: {
          cf_fallback: { healthyIps: ['104.21.1.2', '172.67.177.136'] },
        },
      },
      resolve4Impl: async () => ['104.21.1.3', '104.21.1.2'],
    }
  );
  assert.deepEqual(fallbackPool, ['172.67.177.136', '104.21.1.2', '104.21.1.3']);
});

test('planDnspodLineMutations enforces apexAOnly, preserves MX/TXT, and computes zero-downtime modify/create/delete sets', () => {
  const existing = [
    { RecordId: 1, Name: '@', Line: '默认', Type: 'MX', Value: 'mx.mail.example.', TTL: 600 },
    { RecordId: 2, Name: '@', Line: '默认', Type: 'TXT', Value: 'google-site-verification=abc', TTL: 600 },
    { RecordId: 3, Name: '@', Line: '移动', Type: 'A', Value: '203.0.113.10', TTL: 600 },
    { RecordId: 4, Name: '@', Line: '移动', Type: 'A', Value: '203.0.113.99', TTL: 600 },
    { RecordId: 5, Name: '@', Line: '移动', Type: 'A', Value: '203.0.113.88', TTL: 600 },
  ];

  // Refuse CNAME in apexAOnly mode
  assert.throws(() =>
    planDnspodLineMutations(existing, [{ recordType: 'CNAME', value: 'fallback.sarva-edge.xyz' }], {
      subdomain: '@',
      recordLine: '默认',
      ttl: 600,
      apexAOnly: true,
    })
  );

  // Moving from 3 existing A records [10, 99, 88] -> desired [10, 20]: keep 10, modify 99->20, delete 88; never touch MX/TXT
  const diff = planDnspodLineMutations(
    existing,
    [
      { recordType: 'A', value: '203.0.113.10' },
      { recordType: 'A', value: '203.0.113.20' },
    ],
    { subdomain: '@', recordLine: '移动', ttl: 600, apexAOnly: true }
  );
  assert.equal(diff.unchanged.length, 1);
  assert.equal(diff.unchanged[0].existing.RecordId, 3);
  assert.equal(diff.toModify.length, 1);
  assert.equal(diff.toModify[0].existing.RecordId, 4);
  assert.equal(diff.toModify[0].desired.value, '203.0.113.20');
  assert.equal(diff.toCreate.length, 0);
  assert.equal(diff.toDelete.length, 1);
  assert.equal(diff.toDelete[0].existing.RecordId, 5);

  // Expanding 默认 line from 0 A records -> 2 A records creates 2 A records while ignoring existing MX & TXT
  const defaultDiff = planDnspodLineMutations(
    existing,
    [
      { recordType: 'A', value: '172.67.177.136' },
      { recordType: 'A', value: '104.21.1.2' },
    ],
    { subdomain: '@', recordLine: '默认', ttl: 600, apexAOnly: true }
  );
  assert.equal(defaultDiff.toModify.length, 0);
  assert.equal(defaultDiff.toCreate.length, 2);
  assert.equal(defaultDiff.toDelete.length, 0);
});

test('certMatchesHostname and verifyTlsCertForHostname enforce exact SAN and reject untrusted TLS', async () => {
  assert.equal(certMatchesHostname({ subjectaltname: 'DNS:cn.sarvakosa.com' }, 'cn.sarvakosa.com'), true);
  assert.equal(certMatchesHostname({ subjectaltname: 'DNS:*.sarvakosa.com' }, 'cn.sarvakosa.com'), true);
  assert.equal(certMatchesHostname({ subjectaltname: 'DNS:sarvakosa.com' }, 'cn.sarvakosa.com'), false);

  const result = await verifyTlsCertForHostname('127.0.0.1', 'cn.sarvakosa.com', 200);
  assert.equal(result.ok, false);
});
