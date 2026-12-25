import {
  buildGlobalpingHttpPayload,
  classifyEdgeResponseHeaders,
  computeCarrierMetrics,
  decideCarrierWinner,
  evaluateGlobalpingSample,
  evaluateProbeCoverage,
  shouldProbeOriginForCarrier,
} from '../scripts/probe-china-carriers.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('API denial fails the probe and cannot publish a routing manifest', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'carrier-coverage-'));
  try {
    const script = path.resolve('scripts/probe-china-carriers.mjs');
    const manifest = path.join(dir, 'routing.json');
    const report = path.join(dir, 'report.json');
    const code = `globalThis.fetch=async()=>({ok:false,status:403,text:async()=>'{"error":"access_forbidden"}'});process.argv=[process.execPath,${JSON.stringify(script)},'--origins','cf_fallback=fallback.sarvakosa.com@cn.sarvakosa.com','--paths','/','--write-manifest',${JSON.stringify(manifest)},'--json',${JSON.stringify(report)}];await import(${JSON.stringify('file://' + script)});`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(existsSync(manifest), false);
    const data = JSON.parse(readFileSync(report, 'utf8'));
    assert.equal(data.complete, false);
    assert.equal(data.measurementErrors.length, 4);
    assert.equal(data.missingCoverage.length, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildGlobalpingHttpPayload sets request.host override only for preferred/fallback connect hosts', () => {
  const preferredPayload = buildGlobalpingHttpPayload(
    { id: 'cf_090227', connectHost: 'cf.090227.xyz', requestHost: 'cn.sarvakosa.com' },
    '/',
    [{ country: 'CN', asn: 4134, limit: 2 }]
  );
  assert.equal(preferredPayload.target, 'cf.090227.xyz');
  assert.equal(preferredPayload.measurementOptions.protocol, 'HTTPS');
  assert.equal(preferredPayload.measurementOptions.request.host, 'cn.sarvakosa.com');
  assert.equal(preferredPayload.measurementOptions.request.path, '/');

  const directPayload = buildGlobalpingHttpPayload(
    { id: 'cn', connectHost: 'cn.sarvakosa.com', requestHost: 'cn.sarvakosa.com' },
    '/',
    [{ country: 'CN', asn: 4134, limit: 2 }]
  );
  assert.equal(directPayload.target, 'cn.sarvakosa.com');
  assert.equal('host' in directPayload.measurementOptions.request, false);
});

test('evaluateGlobalpingSample validates Cloudflare 200 HTML and rejects BYOIP 3xx hijacks or non-CF responses', () => {
  const candidate = { id: 'cf_090227', provider: 'cloudflare-preferred', requireCloudflareRay: true };

  const okSample = evaluateGlobalpingSample(candidate, '/', {
    status: 'finished',
    statusCode: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cf-ray': '91234abcd-HKG',
      'cf-cache-status': 'HIT',
      'x-sarva-edge-mode': 'cf-saas-preferred',
    },
  });
  assert.equal(okSample.ok, true);
  assert.equal(okSample.pop, 'HKG');
  assert.equal(okSample.cacheHit, true);

  const hijackRedirect = evaluateGlobalpingSample(candidate, '/', {
    status: 'finished',
    statusCode: 302,
    headers: {
      location: 'https://spam.example.invalid/',
      'cf-ray': '91234abcd-HKG',
    },
  });
  assert.equal(hijackRedirect.ok, false);
  assert.match(hijackRedirect.error, /redirect/i);

  const nonCloudflare = evaluateGlobalpingSample(candidate, '/', {
    status: 'finished',
    statusCode: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
    },
  });
  assert.equal(nonCloudflare.ok, false);
  assert.match(nonCloudflare.error, /cf-ray/i);
});

test('AxisNow Edge candidates skip OVERSEAS, respect carrierAffinity, allow cached edge HIT without cf-ray, and reject 3xx hijacks', () => {
  const genericEdge = { id: 'axisnow_1', role: 'edge', provider: 'axisnow-edge', requireCloudflareRay: false };
  const cmEdge = {
    id: 'axisnow_cmcc',
    role: 'edge',
    provider: 'axisnow-edge',
    carrierAffinity: 'CMCC',
    requireCloudflareRay: false,
  };

  assert.equal(shouldProbeOriginForCarrier(genericEdge, 'CT'), true);
  assert.equal(shouldProbeOriginForCarrier(genericEdge, 'OVERSEAS'), false);
  assert.equal(shouldProbeOriginForCarrier(cmEdge, 'CMCC'), true);
  assert.equal(shouldProbeOriginForCarrier(cmEdge, 'CT'), false);

  const edgeHit = evaluateGlobalpingSample(genericEdge, '/', {
    status: 'finished',
    statusCode: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'x-cache': 'HIT',
    },
  });
  assert.equal(edgeHit.ok, true);
  assert.equal(edgeHit.cacheHit, true);
  assert.equal(edgeHit.providerDetected, 'axisnow-edge');

  const edgeHijack = evaluateGlobalpingSample(genericEdge, '/', {
    status: 'finished',
    statusCode: 302,
    headers: { location: 'https://evil.example/' },
  });
  assert.equal(edgeHijack.ok, false);
  assert.match(edgeHijack.error, /redirect/i);
});

test('evaluateProbeCoverage tolerates dead preferred or AxisNow Edge candidates while failing closed on missing fallback coverage', () => {
  const groups = [{ carrier: 'CT' }, { carrier: 'CU' }, { carrier: 'OVERSEAS' }];
  const origins = [
    { id: 'cf_fallback', role: 'fallback' },
    { id: 'axisnow_1', role: 'edge' },
    { id: 'cf_090227', role: 'preferred' },
    { id: 'cf_dead', role: 'preferred' },
  ];

  const partialDeadRows = [
    { carrier: 'CT', originId: 'cf_fallback' },
    { carrier: 'CT', originId: 'cf_090227' },
    { carrier: 'CU', originId: 'cf_fallback' },
    { carrier: 'OVERSEAS', originId: 'cf_fallback' },
  ];
  const covOk = evaluateProbeCoverage(groups, origins, partialDeadRows);
  assert.equal(covOk.complete, true);
  assert.ok(covOk.degradedPreferredCandidates.includes('CT/axisnow_1'));
  assert.ok(!covOk.degradedPreferredCandidates.includes('OVERSEAS/axisnow_1'));
  assert.ok(covOk.degradedPreferredCandidates.includes('CT/cf_dead'));
  assert.ok(covOk.degradedPreferredCandidates.includes('CU/cf_dead'));

  const missingFallbackRows = [
    { carrier: 'CT', originId: 'cf_fallback' },
    { carrier: 'CU', originId: 'cf_090227' },
    { carrier: 'OVERSEAS', originId: 'cf_fallback' },
  ];
  const covFail = evaluateProbeCoverage(groups, origins, missingFallbackRows);
  assert.equal(covFail.complete, false);
  assert.deepEqual(covFail.missingCoverage, ['CU/cf_fallback']);
});

test('computeCarrierMetrics ranks healthyIps by success count then P50 latency and hysteresis prevents flapping', () => {
  const m = computeCarrierMetrics([
    { ok: true, totalMs: 280, resolvedIp: '172.67.177.136' },
    { ok: true, totalMs: 220, resolvedIp: '172.67.177.136' },
    { ok: true, totalMs: 140, resolvedIp: '104.21.1.2' },
    { ok: false, totalMs: null, resolvedIp: '104.21.72.79', error: 'read ECONNRESET' },
  ]);
  assert.deepEqual(m.healthyIps, ['172.67.177.136', '104.21.1.2']);
  assert.equal(m.resetCount, 1);

  const single = decideCarrierWinner('CT', { cf_fallback: m });
  assert.equal(single.recommendedOriginId, 'cf_fallback');
  assert.equal(single.fallbackOriginId, null);

  const fastA = computeCarrierMetrics([{ ok: true, totalMs: 420 }]);
  const slightlyFasterB = computeCarrierMetrics([{ ok: true, totalMs: 360 }]);
  const kept = decideCarrierWinner(
    'CT',
    { cf_090227: fastA, cf_sinfan: slightlyFasterB },
    { previousWinnerId: 'cf_090227' }
  );
  assert.equal(kept.recommendedOriginId, 'cf_090227');
  assert.equal(kept.switched, false);
});

test('Cloudflare header classifier detects POP, cache HIT/REVALIDATED, and SaaS edge mode', () => {
  const saas = classifyEdgeResponseHeaders(
    {
      'cf-cache-status': 'REVALIDATED',
      'cf-ray': 'xyz-SIN',
      'x-sarva-edge-mode': 'cf-saas-preferred',
    },
    'cloudflare-preferred'
  );
  assert.equal(saas.providerDetected, 'cloudflare-saas');
  assert.equal(saas.cacheHit, true);
  assert.equal(saas.pop, 'SIN');

  const cf = classifyEdgeResponseHeaders({ 'cf-cache-status': 'HIT', 'cf-ray': 'xyz-HKG' }, 'cloudflare');
  assert.equal(cf.providerDetected, 'cloudflare');
  assert.equal(cf.cacheHit, true);
  assert.equal(cf.pop, 'HKG');
});
