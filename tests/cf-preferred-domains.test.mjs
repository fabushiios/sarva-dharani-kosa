import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FALLBACK_TARGET,
  DEFAULT_PREFERRED_DOMAINS,
  FALLBACK_CANDIDATE_ID,
  ROUTING_MODES,
  buildPreferredCandidatePool,
  parseAxisnowEdgeList,
  parsePreferredDomainList,
  resolveHybridConfigFromEnv,
  resolveRoutingMode,
} from '../scripts/lib/cf-preferred-domains.mjs';
import {
  classifyNameservers,
  evaluateChinaProbeSamples,
  evaluateTlsCertificate,
  parseVerifyArgs,
  summarizeVerificationChecks,
} from '../scripts/verify-cf-preferred-domains.mjs';
import {
  buildCanonicalRedirectUrl,
  buildWebAnalyticsSnippet,
  handleRequest,
  injectWebAnalyticsBeacon,
  isDcvPath,
  rewriteRedirectLocation,
  sanitizeWebAnalyticsToken,
  shouldEdgeCachePath,
} from '../workers/cn-saas-proxy/src/index.js';

test('buildPreferredCandidatePool places official fallback first and merges custom/carrier preferred domains', () => {
  const defaults = buildPreferredCandidatePool();
  assert.equal(defaults[0].id, FALLBACK_CANDIDATE_ID);
  assert.equal(defaults[0].target, DEFAULT_FALLBACK_TARGET);
  assert.equal(defaults[0].role, 'fallback');
  assert.equal(defaults.length, 1 + DEFAULT_PREFERRED_DOMAINS.length);

  const custom = buildPreferredCandidatePool({
    preferredEnv: 'yx_a=cf.090227.xyz, saas.sin.fan, https://cdn.example.org/',
    fallbackTarget: 'fb.sarvakosa.com',
    cnHost: 'cn.sarvakosa.com',
    carrierOverrides: { CT: '104.18.1.2', CU: 'saas.sin.fan' },
  });
  assert.equal(custom[0].target, 'fb.sarvakosa.com');
  assert.equal(custom[1].id, 'yx_a');
  assert.equal(custom[1].target, 'cf.090227.xyz');
  const cuTagged = custom.find((c) => c.target === 'saas.sin.fan');
  assert.equal(cuTagged.carrierAffinity, 'CU');
  const ctIp = custom.find((c) => c.id === 'ct_pref');
  assert.equal(ctIp.target, '104.18.1.2');
  assert.equal(ctIp.recordType, 'A');

  assert.throws(() => parsePreferredDomainList('not a valid domain!!'));
});

test('apex-hybrid config resolver and AxisNow Edge candidate pool enforce unified apex invariants', () => {
  assert.equal(resolveRoutingMode(''), ROUTING_MODES.CN_SUBDOMAIN);
  assert.equal(resolveRoutingMode('apex-hybrid'), ROUTING_MODES.APEX_HYBRID);

  const defaultCfg = resolveHybridConfigFromEnv({});
  assert.equal(defaultCfg.mode, ROUTING_MODES.CN_SUBDOMAIN);
  assert.equal(defaultCfg.domain, 'cn.sarvakosa.com');
  assert.equal(defaultCfg.apexAOnly, false);

  const hybridCfg = resolveHybridConfigFromEnv({
    ROUTING_MODE: 'apex-hybrid',
    CF_SAAS_ZONE_NAME: 'sarva-edge.xyz',
    AXISNOW_CN_IPS: '203.0.113.10, 203.0.113.11',
    AXISNOW_CM_IP: '203.0.113.12',
    RETIRE_CN_REDIRECT: 'true',
  });
  assert.equal(hybridCfg.isApexHybrid, true);
  assert.equal(hybridCfg.domain, 'sarvakosa.com');
  assert.equal(hybridCfg.requestHost, 'sarvakosa.com');
  assert.equal(hybridCfg.fallbackTarget, 'fallback.sarva-edge.xyz');
  assert.equal(hybridCfg.apexAOnly, true);
  assert.equal(hybridCfg.maxARecords, 2);
  assert.equal(hybridCfg.retireCnRedirect, true);

  const parsedEdges = parseAxisnowEdgeList('hk1=203.0.113.10, 203.0.113.11');
  assert.equal(parsedEdges.length, 2);
  assert.equal(parsedEdges[0].id, 'hk1');
  assert.equal(parsedEdges[0].provider, 'axisnow-edge');
  assert.equal(parsedEdges[0].requireCloudflareRay, false);

  const pool = buildPreferredCandidatePool({
    requestHost: hybridCfg.requestHost,
    fallbackTarget: hybridCfg.fallbackTarget,
    axisnowEnv: hybridCfg.axisnowEnv,
    axisnowCarrierOverrides: hybridCfg.axisnowCarrierOverrides,
  });
  assert.equal(pool[0].id, FALLBACK_CANDIDATE_ID);
  assert.equal(pool[0].target, 'fallback.sarva-edge.xyz');
  assert.equal(pool[0].requireCloudflareRay, true);
  const edgeNodes = pool.filter((c) => c.role === 'edge');
  assert.equal(edgeNodes.length, 3);
  assert.ok(edgeNodes.every((e) => e.provider === 'axisnow-edge' && e.recordType === 'A' && e.requireCloudflareRay === false));
  const cmNode = edgeNodes.find((e) => e.target === '203.0.113.12');
  assert.equal(cmNode.carrierAffinity, 'CMCC');
});

test('verify-cf-preferred-domains classifies NS, TLS validity, CLI args, apex-hybrid options, and China probes cleanly', () => {
  const cf = classifyNameservers(['armando.ns.cloudflare.com', 'may.ns.cloudflare.com']);
  assert.equal(cf.isCloudflare, true);
  assert.equal(cf.provider, 'cloudflare');

  const dp = classifyNameservers(['f1g1ns1.dnspod.net.', 'f1g1ns2.dnspod.net.']);
  assert.equal(dp.isDnspod, true);
  assert.equal(dp.provider, 'dnspod');

  const now = Date.parse('2026-12-22T00:00:00Z');
  const validCert = {
    subjectaltname: 'DNS:cn.sarvakosa.com',
    issuer: { O: 'Google Trust Services' },
    valid_to: 'Mar 20 23:59:59 2027 GMT',
  };
  assert.equal(evaluateTlsCertificate(validCert, 'cn.sarvakosa.com', now, 14).ok, true);
  assert.equal(evaluateTlsCertificate(validCert, 'sarvakosa.com', now, 14).ok, false);
  assert.equal(
    evaluateTlsCertificate({ ...validCert, valid_to: 'Dec 26 00:00:00 2026 GMT' }, 'cn.sarvakosa.com', now, 14).ok,
    false
  );

  const parsed = parseVerifyArgs([
    '--mode',
    'post-cutover',
    '--preferred',
    'cf.090227.xyz,saas.sin.fan',
    '--check-china',
    '--require-preferred',
  ]);
  assert.equal(parsed.mode, 'post-cutover');
  assert.equal(parsed.architecture, ROUTING_MODES.CN_SUBDOMAIN);
  assert.equal(parsed.targetHost, 'cn.sarvakosa.com');
  assert.equal(parsed.checkChina, true);
  assert.equal(parsed.requirePreferredPass, true);
  assert.throws(() => parseVerifyArgs(['--mode', 'bad']));
  assert.throws(() => parseVerifyArgs(['--architecture', 'unknown']));

  const parsedHybrid = parseVerifyArgs([
    '--architecture',
    'apex-hybrid',
    '--saas-zone',
    'sarva-edge.xyz',
    '--axisnow',
    '203.0.113.10',
    '--mode',
    'preflight',
  ]);
  assert.equal(parsedHybrid.architecture, ROUTING_MODES.APEX_HYBRID);
  assert.equal(parsedHybrid.targetHost, 'sarvakosa.com');
  assert.equal(parsedHybrid.saasZone, 'sarva-edge.xyz');
  assert.equal(parsedHybrid.fallbackTarget, 'fallback.sarva-edge.xyz');
  assert.equal(parsedHybrid.axisnowRaw, '203.0.113.10');

  const chinaHybridOk = evaluateChinaProbeSamples(
    [
      { country: 'CN', ok: true, cfRay: null, isLegacyEo: false, location: null },
      { country: 'CN', ok: true, cfRay: null, isLegacyEo: false, location: null },
      { country: 'CN', ok: true, cfRay: '123-HKG', isLegacyEo: false, location: null },
      { country: 'US', ok: true, cfRay: '456-SJC', isLegacyEo: false, location: null },
    ],
    { allowNonCloudflareEdge: true }
  );
  assert.equal(chinaHybridOk.ok, true);
  assert.equal(chinaHybridOk.edgeCount, 2);
  assert.equal(chinaHybridOk.cfCount, 1);

  const chinaCnRedirectFail = evaluateChinaProbeSamples(
    [
      { country: 'CN', ok: true, cfRay: null, isLegacyEo: false, location: null },
      { country: 'CN', ok: true, cfRay: null, isLegacyEo: false, location: null },
      { country: 'CN', ok: true, cfRay: null, isLegacyEo: false, location: null },
      { country: 'CN', ok: false, cfRay: '123-HKG', isLegacyEo: false, location: 'https://cn.sarvakosa.com/' },
    ],
    { allowNonCloudflareEdge: true }
  );
  assert.equal(chinaCnRedirectFail.ok, false);
  assert.equal(chinaCnRedirectFail.hasCnRedirect, true);

  const sumOk = summarizeVerificationChecks(
    [
      { id: 'a', severity: 'blocker', ok: true, reason: 'ok' },
      { id: 'b', severity: 'warning', ok: false, reason: 'warn' },
    ],
    'preflight'
  );
  assert.equal(sumOk.ready, true);
  assert.equal(sumOk.warningCount, 1);

  const sumFail = summarizeVerificationChecks(
    [{ id: 'a', severity: 'blocker', ok: false, reason: 'broken' }],
    'post-cutover'
  );
  assert.equal(sumFail.ready, false);
});

test('cn-saas-proxy Worker handles DCV passthrough, fallback/www/cn 301, HTTP->HTTPS 301, Pages proxy, and Location rewrite', async () => {
  assert.equal(isDcvPath('/.well-known/acme-challenge/token123'), true);
  assert.equal(isDcvPath('/.well-known/pki-validation/file.txt'), true);
  assert.equal(isDcvPath('/dharani'), false);

  assert.equal(shouldEdgeCachePath('/', 'GET'), true);
  assert.equal(shouldEdgeCachePath('/dharani', 'GET'), true);
  assert.equal(shouldEdgeCachePath('/api/tts', 'GET'), false);
  assert.equal(shouldEdgeCachePath('/qa-api/ask', 'POST'), false);

  assert.equal(
    buildCanonicalRedirectUrl(new URL('https://www.sarvakosa.com/dharani/?q=om'), 'sarvakosa.com'),
    'https://sarvakosa.com/dharani?q=om'
  );
  assert.equal(
    buildCanonicalRedirectUrl(new URL('https://www.sarvakosa.com/'), 'https://sarvakosa.com'),
    'https://sarvakosa.com/'
  );

  assert.equal(
    rewriteRedirectLocation('https://sarva-dharani-kosa.pages.dev/canon?tab=1', 'sarva-dharani-kosa.pages.dev', 'cn.sarvakosa.com'),
    'https://cn.sarvakosa.com/canon?tab=1'
  );
  assert.equal(
    rewriteRedirectLocation('https://sarvakosa.com/about', 'sarva-dharani-kosa.pages.dev', 'cn.sarvakosa.com'),
    'https://sarvakosa.com/about'
  );

  // 1. DCV passthrough untouched
  let seenDcvUrl = '';
  const dcvRes = await handleRequest(
    new Request('http://cn.sarvakosa.com/.well-known/acme-challenge/abc'),
    {},
    async (req) => {
      seenDcvUrl = req.url;
      return new Response('dcv-token', { status: 200 });
    }
  );
  assert.equal(dcvRes.status, 200);
  assert.equal(seenDcvUrl, 'http://cn.sarvakosa.com/.well-known/acme-challenge/abc');

  // 2. /_cf-saas-health diagnostic endpoint
  const healthRes = await handleRequest(new Request('https://cn.sarvakosa.com/_cf-saas-health'));
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('x-sarva-edge-mode'), 'cf-saas-preferred');
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.origin, 'sarva-dharani-kosa.pages.dev');

  // 3. Direct fallback.* redirects 301 -> https://sarvakosa.com/...
  const fbRes = await handleRequest(new Request('https://fallback.sarvakosa.com/dharani?q=om'));
  assert.equal(fbRes.status, 301);
  assert.equal(fbRes.headers.get('location'), 'https://sarvakosa.com/dharani?q=om');

  // 3b. www.sarvakosa.com redirects 301 -> https://sarvakosa.com (stripping non-root trailing slash)
  const wwwRes = await handleRequest(new Request('https://www.sarvakosa.com/dharani/?lang=zh'));
  assert.equal(wwwRes.status, 301);
  assert.equal(wwwRes.headers.get('location'), 'https://sarvakosa.com/dharani?lang=zh');

  // 3c. Optional cn.sarvakosa.com retirement 301 when RETIRE/REDIRECT_CN_TO_CANONICAL=true
  const cnRetireRes = await handleRequest(
    new Request('https://cn.sarvakosa.com/sutra/?p=2'),
    { REDIRECT_CN_TO_CANONICAL: 'true' }
  );
  assert.equal(cnRetireRes.status, 301);
  assert.equal(cnRetireRes.headers.get('location'), 'https://sarvakosa.com/sutra?p=2');

  // 4. Plain HTTP on cn.sarvakosa.com redirects 301 -> HTTPS
  const httpRes = await handleRequest(new Request('http://cn.sarvakosa.com/sutra'));
  assert.equal(httpRes.status, 301);
  assert.equal(httpRes.headers.get('location'), 'https://cn.sarvakosa.com/sutra');

  // 5. HTTPS proxying rewrites URL + Host header to pages.dev and enables edge caching on HTML
  let capturedReq = null;
  let capturedOpts = null;
  const htmlRes = await handleRequest(
    new Request('https://cn.sarvakosa.com/dharani', {
      headers: { 'CF-Connecting-IP': '203.0.113.9', Accept: 'text/html' },
    }),
    {},
    async (req, opts) => {
      capturedReq = req;
      capturedOpts = opts;
      return new Response('<title>梵音宝典</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, s-maxage=3600' },
      });
    }
  );
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('x-sarva-edge-mode'), 'cf-saas-preferred');
  assert.equal(capturedReq.url, 'https://sarva-dharani-kosa.pages.dev/dharani');
  assert.equal(capturedReq.headers.get('host'), 'sarva-dharani-kosa.pages.dev');
  assert.equal(capturedReq.headers.get('x-forwarded-host'), 'cn.sarvakosa.com');
  assert.equal(capturedReq.headers.get('x-real-ip'), '203.0.113.9');
  assert.equal(capturedOpts.redirect, 'manual');
  assert.equal(capturedOpts.cf.cacheEverything, true);

  // 6. API path bypasses cacheEverything & preserves upstream Location rewrite
  let apiOpts = null;
  const redirectRes = await handleRequest(
    new Request('https://cn.sarvakosa.com/api/health'),
    {},
    async (_req, opts) => {
      apiOpts = opts;
      return new Response(null, {
        status: 302,
        headers: { location: 'https://sarva-dharani-kosa.pages.dev/api/v2/health' },
      });
    }
  );
  assert.equal(apiOpts.cf, undefined);
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.get('location'), 'https://cn.sarvakosa.com/api/v2/health');
});

test('sync-saas-dcv-dnspod builds ownership TXT and Delegated DCV CNAME for both child zone and multi-hostname apex-hybrid root zone', async () => {
  const { toChildSubdomain, buildSaasVerificationRecords } = await import(
    '../scripts/sync-saas-dcv-dnspod.mjs'
  );
  assert.equal(toChildSubdomain('_cf-custom-hostname.cn.sarvakosa.com', 'cn.sarvakosa.com'), '_cf-custom-hostname');
  assert.throws(() => toChildSubdomain('_cf-custom-hostname.sarvakosa.com', 'cn.sarvakosa.com'));

  const records = buildSaasVerificationRecords(
    {
      dcv_delegation_target: 'cn.sarvakosa.com.abc123.dcv.cloudflare.com',
      custom_hostname: {
        ownership_verification: {
          type: 'txt',
          name: '_cf-custom-hostname.cn.sarvakosa.com',
          value: 'tok-xyz',
        },
        ssl_validation_records: [
          { txt_name: '_acme-challenge.cn.sarvakosa.com', txt_value: 'unused-when-delegated' },
        ],
      },
    },
    'cn.sarvakosa.com'
  );
  assert.deepEqual(
    records.map((r) => [r.subDomain, r.recordType, r.value]),
    [
      ['_cf-custom-hostname', 'TXT', 'tok-xyz'],
      ['_acme-challenge', 'CNAME', 'cn.sarvakosa.com.abc123.dcv.cloudflare.com'],
    ]
  );

  const apexRecords = buildSaasVerificationRecords(
    {
      dcv_delegation_uuid: 'u999',
      dcv_delegation_targets: {
        'sarvakosa.com': 'sarvakosa.com.u999.dcv.cloudflare.com',
        'www.sarvakosa.com': 'www.sarvakosa.com.u999.dcv.cloudflare.com',
      },
      custom_hostnames: [
        {
          hostname: 'sarvakosa.com',
          ownership_verification: {
            type: 'txt',
            name: '_cf-custom-hostname.sarvakosa.com',
            value: 'tok-apex',
          },
        },
        {
          hostname: 'www.sarvakosa.com',
          ownership_verification: {
            type: 'txt',
            name: '_cf-custom-hostname.www.sarvakosa.com',
            value: 'tok-www',
          },
        },
      ],
    },
    'sarvakosa.com'
  );
  assert.deepEqual(
    apexRecords.map((r) => [r.subDomain, r.recordType, r.value]),
    [
      ['_cf-custom-hostname', 'TXT', 'tok-apex'],
      ['_acme-challenge', 'CNAME', 'sarvakosa.com.u999.dcv.cloudflare.com'],
      ['_cf-custom-hostname.www', 'TXT', 'tok-www'],
      ['_acme-challenge.www', 'CNAME', 'www.sarvakosa.com.u999.dcv.cloudflare.com'],
    ]
  );

  const apexWithWwwCname = buildSaasVerificationRecords(
    {
      architecture: 'apex-hybrid',
      fallback_host: 'fallback.371080.xyz',
      dcv_delegation_uuid: 'u999',
      custom_hostnames: [
        {
          hostname: 'sarvakosa.com',
          ownership_verification: {
            type: 'txt',
            name: '_cf-custom-hostname.sarvakosa.com',
            value: 'tok-apex',
          },
        },
        {
          hostname: 'www.sarvakosa.com',
          ownership_verification: {
            type: 'txt',
            name: '_cf-custom-hostname.www.sarvakosa.com',
            value: 'tok-www',
          },
        },
      ],
    },
    'sarvakosa.com'
  );
  assert.deepEqual(
    apexWithWwwCname.map((r) => [r.subDomain, r.recordType, r.value]),
    [
      ['_cf-custom-hostname', 'TXT', 'tok-apex'],
      ['_acme-challenge', 'CNAME', 'sarvakosa.com.u999.dcv.cloudflare.com'],
      ['_cf-custom-hostname.www', 'TXT', 'tok-www'],
      ['_acme-challenge.www', 'CNAME', 'www.sarvakosa.com.u999.dcv.cloudflare.com'],
      ['www', 'CNAME', 'fallback.371080.xyz'],
    ]
  );
});

test('Cloudflare Web Analytics injection sanitizes tokens, deduplicates HTML, skips non-HTML, and integrates with Pure Option D verifier', async () => {
  const validToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  assert.equal(sanitizeWebAnalyticsToken(`  ${validToken}  `), validToken);
  assert.equal(sanitizeWebAnalyticsToken('short'), '');
  assert.equal(sanitizeWebAnalyticsToken('"><script>alert(1)</script>'), '');

  const snippet = buildWebAnalyticsSnippet(validToken);
  assert.match(snippet, /https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js/);
  assert.match(snippet, /type="module"/);
  assert.ok(snippet.includes(validToken));

  // Health endpoint exposes boolean only, never leaks token value
  const healthWithAnalytics = await handleRequest(
    new Request('https://sarvakosa.com/_cf-saas-health'),
    { CF_WEB_ANALYTICS_TOKEN: validToken }
  );
  const healthText = await healthWithAnalytics.text();
  assert.equal(healthText.includes(validToken), false);
  assert.equal(JSON.parse(healthText).webAnalyticsEnabled, true);

  // Proxied GET 200 HTML injects beacon once before </body> and strips stale content-length
  const injectedRes = await handleRequest(
    new Request('https://sarvakosa.com/dharani'),
    { CF_WEB_ANALYTICS_TOKEN: validToken },
    async () =>
      new Response('<html><body><h1>梵音宝典</h1></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': '44' },
      })
  );
  assert.equal(injectedRes.headers.get('content-length'), null);
  const injectedHtml = await injectedRes.text();
  assert.equal((injectedHtml.match(/cloudflareinsights\.com\/beacon\.min\.js/g) || []).length, 1);
  assert.ok(injectedHtml.endsWith(`${snippet}</body></html>`));

  // Deduplication: if Vite already embedded the beacon, Worker must not inject a second copy
  const alreadyEmbeddedRes = await injectWebAnalyticsBeacon(
    new Response(`<html><body><main>ok</main>${snippet}</body></html>`, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
    validToken
  );
  const dedupHtml = await alreadyEmbeddedRes.text();
  assert.equal((dedupHtml.match(/cloudflareinsights\.com\/beacon\.min\.js/g) || []).length, 1);

  // Non-HTML responses are untouched
  const jsonRes = await handleRequest(
    new Request('https://sarvakosa.com/api/geo/stats'),
    { CF_WEB_ANALYTICS_TOKEN: validToken },
    async () =>
      new Response('{"ok":true}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
  );
  assert.equal(await jsonRes.text(), '{"ok":true}');

  // Pure Option D verifier detects CF_WEB_ANALYTICS_TOKEN and enforces zero cn redirects even when cf-ray is required
  const parsedWithToken = parseVerifyArgs(
    ['--architecture', 'apex-hybrid', '--saas-zone', '2026088.xyz'],
    { CF_WEB_ANALYTICS_TOKEN: validToken }
  );
  assert.equal(parsedWithToken.expectWebAnalytics, true);
  assert.equal(parsedWithToken.fallbackTarget, 'fallback.2026088.xyz');

  const pureOptionDCnRedirectFail = evaluateChinaProbeSamples(
    [
      { country: 'CN', ok: true, cfRay: '111-HKG', isLegacyEo: false, location: null },
      { country: 'CN', ok: true, cfRay: '222-SIN', isLegacyEo: false, location: null },
      { country: 'CN', ok: true, cfRay: '333-NRT', isLegacyEo: false, location: null },
      { country: 'CN', ok: false, cfRay: '444-HKG', isLegacyEo: false, location: 'https://cn.sarvakosa.com/' },
    ],
    { allowNonCloudflareEdge: false, rejectCnRedirect: true }
  );
  assert.equal(pureOptionDCnRedirectFail.ok, false);
  assert.equal(pureOptionDCnRedirectFail.hasCnRedirect, true);
});
