import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyNameservers,
  evaluateTlsCertificate,
  parseCutoverArgs,
  summarizeCutoverChecks,
} from '../scripts/verify-edgeone-ns-cutover.mjs';

test('classifyNameservers distinguishes Cloudflare vs EdgeOne/DNSPod NS', () => {
  const cf = classifyNameservers(['armando.ns.cloudflare.com', 'may.ns.cloudflare.com']);
  assert.equal(cf.isCloudflare, true);
  assert.equal(cf.isEdgeOneOrDnspod, false);
  assert.equal(cf.provider, 'cloudflare');

  const eo = classifyNameservers(['ns1.dnsv5.com.', 'ns2.dnsv5.com.']);
  assert.equal(eo.isCloudflare, false);
  assert.equal(eo.isEdgeOneOrDnspod, true);
  assert.equal(eo.provider, 'edgeone-or-dnspod');
});

test('evaluateTlsCertificate enforces hostname SAN match and minimum remaining validity', () => {
  const now = Date.parse('2026-12-22T00:00:00Z');
  const validCert = {
    subjectaltname: 'DNS:sarvakosa.com',
    issuer: { O: 'TrustAsia Technologies, Inc.' },
    valid_to: 'Mar 18 23:59:59 2027 GMT',
  };
  const ok = evaluateTlsCertificate(validCert, 'sarvakosa.com', now, 14);
  assert.equal(ok.ok, true);
  assert.ok(ok.daysRemaining > 80);

  const wrongHost = evaluateTlsCertificate(validCert, 'www.sarvakosa.com', now, 14);
  assert.equal(wrongHost.ok, false);

  const expiringSoon = evaluateTlsCertificate(
    { ...validCert, valid_to: 'Dec 28 00:00:00 2026 GMT' },
    'sarvakosa.com',
    now,
    14
  );
  assert.equal(expiringSoon.ok, false);
});

test('parseCutoverArgs and summarizeCutoverChecks enforce fail-closed blocker accounting', () => {
  const parsed = parseCutoverArgs([
    '--mode',
    'post-cutover',
    '--edgeone-ns',
    'ns1.dnsv5.com.,ns2.dnsv5.com',
    '--check-china',
    '--strict-www',
  ]);
  assert.equal(parsed.mode, 'post-cutover');
  assert.deepEqual(parsed.edgeoneNs, ['ns1.dnsv5.com', 'ns2.dnsv5.com']);
  assert.equal(parsed.checkChina, true);
  assert.equal(parsed.strictWww, true);

  assert.throws(() => parseCutoverArgs(['--mode', 'invalid']));

  const readyWithWarning = summarizeCutoverChecks(
    [
      { id: 'a', severity: 'blocker', ok: true, reason: 'ok' },
      { id: 'b', severity: 'warning', ok: false, reason: 'warn' },
    ],
    'preflight'
  );
  assert.equal(readyWithWarning.ready, true);
  assert.equal(readyWithWarning.warningCount, 1);

  const blocked = summarizeCutoverChecks(
    [
      { id: 'a', severity: 'blocker', ok: true, reason: 'ok' },
      { id: 'b', severity: 'blocker', ok: false, reason: 'fail' },
    ],
    'post-cutover'
  );
  assert.equal(blocked.ready, false);
  assert.equal(blocked.blockerCount, 1);
});
