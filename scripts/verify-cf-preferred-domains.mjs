#!/usr/bin/env node
/**
 * scripts/verify-cf-preferred-domains.mjs
 *
 * Automated preflight & post-cutover verifier supporting both architectures:
 *
 * 1. `cn-subdomain` (legacy/current):
 *   - preflight: verifies Cloudflare root authority (`sarvakosa.com`), `cn.sarvakosa.com`
 *     DNSPod NS delegation, `fallback.sarvakosa.com` TLS + route matrix for `Host: cn.sarvakosa.com`,
 *     and every Cloudflare preferred domain candidate.
 *   - post-cutover: verifies public `cn.sarvakosa.com` serves via Cloudflare (`cf-ray`, zero EdgeOne),
 *     plus optional Globalping mainland China check (`--check-china`).
 *
 * 2. `apex-hybrid` (unified `sarvakosa.com` — Option D Parent-Zone CF SaaS + AxisNow Edge):
 *   - preflight (before Squarespace NS switch):
 *     * verifies Parent Zone (`CF_SAAS_ZONE_NAME`, != `sarvakosa.com`) NS is on Cloudflare
 *     * verifies Parent-Zone SaaS fallback (`fallback.<parent-zone>`) TLS + Worker + route matrix
 *       for `sarvakosa.com` AND canonical 301 for `www.sarvakosa.com -> https://sarvakosa.com/`
 *     * verifies every configured AxisNow Edge EIP (strict TLS SNI=`sarvakosa.com`, HTTP 200 HTML,
 *       route spot-checks, zero hijack redirect)
 *     * verifies Cloudflare preferred domain failover candidates for `sarvakosa.com`
 *     * queries domestic DNSPod authoritative NS directly (`f1g1ns1.dnspod.net`) BEFORE NS cutover
 *       to confirm GSC `TXT`, root `@` `A` records, zero `@` `CNAME` conflicts, and MX status.
 *   - post-cutover (after Squarespace NS switch):
 *     * verifies public `sarvakosa.com` NS is now DNSPod, GSC TXT present, `@` has `A` records only
 *     * verifies live `https://sarvakosa.com/` (200 HTML), `https://www.sarvakosa.com/` (301 -> apex),
 *       route matrix, Parent-Zone fallback, AxisNow EIPs, and optional Globalping 3-carrier China probe.
 *
 * Usage:
 *   node scripts/verify-cf-preferred-domains.mjs --mode preflight [--architecture apex-hybrid] [--saas-zone relay.example] [--axisnow "1.2.3.4"] [--json outputs/verify.json]
 *   node scripts/verify-cf-preferred-domains.mjs --mode post-cutover [--architecture apex-hybrid] [--check-china] [--json outputs/verify.json]
 */

import dns from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { callDnspodApi, certMatchesHostname } from './sync-china-carrier-dns.mjs';
import {
  DEFAULT_CN_HOST,
  DEFAULT_FALLBACK_TARGET,
  DEFAULT_PAGES_ORIGIN,
  DEFAULT_ROOT_DOMAIN,
  FALLBACK_CANDIDATE_ID,
  ROUTING_MODES,
  buildPreferredCandidatePool,
  normalizeTargetHost,
  resolveHybridConfigFromEnv,
} from './lib/cf-preferred-domains.mjs';

const dnsPromises = dns.promises;

export const EXPECTED_SITE_TITLE_RE = /梵音宝典|Sarva-Dhāraṇī-Kośa/;
export const EXPECTED_GSC_TXT_PREFIX = 'google-site-verification=';
export const MIN_CERT_DAYS_REMAINING = 14;
export const DEFAULT_DNSPOD_AUTHORITATIVE_NS = 'f1g1ns1.dnspod.net';

export function parseVerifyArgs(argv, env = process.env) {
  const hybrid = resolveHybridConfigFromEnv(env);
  let explicitArch = '';
  let explicitFallback = '';
  let explicitTargetHost = '';

  const args = {
    architecture: hybrid.mode,
    mode: 'preflight',
    domain: DEFAULT_ROOT_DOMAIN,
    saasZone: hybrid.saasZoneName,
    cnHost: env.CF_CN_HOST || DEFAULT_CN_HOST,
    targetHost: '',
    fallbackTarget: env.CF_FALLBACK_TARGET ? normalizeTargetHost(env.CF_FALLBACK_TARGET) : '',
    pagesOrigin: DEFAULT_PAGES_ORIGIN,
    preferredRaw: hybrid.preferredEnv,
    axisnowRaw: hybrid.axisnowEnv,
    axisnowCarrierOverrides: hybrid.axisnowCarrierOverrides,
    dnspodNs: env.DNSPOD_AUTHORITATIVE_NS || DEFAULT_DNSPOD_AUTHORITATIVE_NS,
    expectWebAnalytics: Boolean(String(env.CF_WEB_ANALYTICS_TOKEN || '').trim()),
    checkChina: false,
    requirePreferredPass: false,
    jsonOut: '',
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) args.mode = argv[++i];
    else if (a === '--architecture' && argv[i + 1]) explicitArch = argv[++i].trim().toLowerCase();
    else if (a === '--domain' && argv[i + 1]) args.domain = argv[++i].trim().toLowerCase();
    else if (a === '--saas-zone' && argv[i + 1]) args.saasZone = argv[++i].trim().toLowerCase();
    else if (a === '--cn-host' && argv[i + 1]) args.cnHost = argv[++i].trim().toLowerCase();
    else if (a === '--target-host' && argv[i + 1]) explicitTargetHost = argv[++i].trim().toLowerCase();
    else if (a === '--fallback-target' && argv[i + 1]) explicitFallback = argv[++i].trim().toLowerCase();
    else if (a === '--pages-origin' && argv[i + 1]) args.pagesOrigin = argv[++i].trim().toLowerCase();
    else if (a === '--preferred' && argv[i + 1]) args.preferredRaw = argv[++i];
    else if (a === '--axisnow' && argv[i + 1]) args.axisnowRaw = argv[++i];
    else if (a === '--dnspod-ns' && argv[i + 1]) args.dnspodNs = argv[++i].trim().toLowerCase();
    else if (a === '--expect-web-analytics') args.expectWebAnalytics = true;
    else if (a === '--check-china') args.checkChina = true;
    else if (a === '--require-preferred') args.requirePreferredPass = true;
    else if (a === '--json' && argv[i + 1]) args.jsonOut = argv[++i];
  }

  if (explicitArch) {
    if (explicitArch !== ROUTING_MODES.CN_SUBDOMAIN && explicitArch !== ROUTING_MODES.APEX_HYBRID) {
      throw new Error(
        `Invalid --architecture "${explicitArch}" (expected "${ROUTING_MODES.CN_SUBDOMAIN}" or "${ROUTING_MODES.APEX_HYBRID}")`
      );
    }
    args.architecture = explicitArch;
  }

  if (args.mode !== 'preflight' && args.mode !== 'post-cutover') {
    throw new Error(`Invalid --mode "${args.mode}" (expected "preflight" or "post-cutover")`);
  }

  const isApexHybrid = args.architecture === ROUTING_MODES.APEX_HYBRID;
  args.targetHost = explicitTargetHost || (isApexHybrid ? args.domain : args.cnHost);

  if (explicitFallback) {
    args.fallbackTarget = explicitFallback;
  } else if (!args.fallbackTarget) {
    args.fallbackTarget =
      isApexHybrid && args.saasZone && args.saasZone !== args.domain
        ? `fallback.${args.saasZone}`
        : DEFAULT_FALLBACK_TARGET;
  }

  return args;
}

export function classifyNameservers(nsList = []) {
  const normalized = (nsList || [])
    .map((n) => String(n).trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean);
  const isCloudflare = normalized.length > 0 && normalized.every((n) => n.endsWith('.ns.cloudflare.com'));
  const isDnspod =
    normalized.length > 0 &&
    normalized.some((n) => n.includes('dnspod') || n.includes('dnsv'));
  return {
    nameservers: normalized,
    provider: isCloudflare ? 'cloudflare' : isDnspod ? 'dnspod' : normalized.length ? 'other' : 'none',
    isCloudflare,
    isDnspod,
  };
}

export function evaluateTlsCertificate(
  cert,
  expectedHostname,
  nowMs = Date.now(),
  minDays = MIN_CERT_DAYS_REMAINING
) {
  if (!cert || !expectedHostname) {
    return { ok: false, reason: 'Missing peer certificate' };
  }
  const sanOk = certMatchesHostname(cert, expectedHostname);
  const validToMs = cert.valid_to ? Date.parse(cert.valid_to) : Number.NaN;
  const daysRemaining = Number.isFinite(validToMs) ? Math.floor((validToMs - nowMs) / 86_400_000) : null;
  const expiryOk = daysRemaining !== null && daysRemaining >= minDays;
  const ok = sanOk && expiryOk;
  return {
    ok,
    san: cert.subjectaltname || cert.subject?.CN || '',
    issuer: cert.issuer?.O || cert.issuer?.CN || '',
    validTo: cert.valid_to || null,
    daysRemaining,
    reason: !sanOk
      ? `Certificate SAN does not cover ${expectedHostname}`
      : !expiryOk
        ? `Certificate expires too soon (${daysRemaining ?? 'unknown'} days < ${minDays})`
        : `Trusted TLS valid for ${expectedHostname} (${daysRemaining} days left)`,
  };
}

export function inspectTls(connectHost, sniHostname, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      resolve(res);
    };
    const socket = tls.connect(
      { host: connectHost, port: 443, servername: sniHostname, rejectUnauthorized: true, timeout: timeoutMs },
      () => {
        try {
          const cert = socket.getPeerCertificate(false);
          const evalRes = evaluateTlsCertificate(cert, sniHostname);
          const ok = Boolean(socket.authorized && evalRes.ok);
          socket.end();
          finish({ ...evalRes, ok, authorized: socket.authorized, connectHost, sniHostname });
        } catch (err) {
          socket.destroy();
          finish({
            ok: false,
            connectHost,
            sniHostname,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }
    );
    socket.on('timeout', () => {
      socket.destroy();
      finish({ ok: false, connectHost, sniHostname, reason: 'TLS handshake timeout' });
    });
    socket.on('error', (err) => {
      socket.destroy();
      finish({ ok: false, connectHost, sniHostname, reason: err.message });
    });
  });
}

export function httpsProbe(
  connectHost,
  hostHeader,
  reqPath,
  { method = 'GET', accept = 'text/html,application/json', timeoutMs = 10000 } = {}
) {
  return new Promise((resolve) => {
    const start = Date.now();
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      resolve(res);
    };
    const req = https.request(
      {
        hostname: connectHost,
        servername: hostHeader,
        port: 443,
        path: reqPath,
        method,
        rejectUnauthorized: true,
        timeout: timeoutMs,
        headers: {
          Host: hostHeader,
          Accept: accept,
          'User-Agent': 'sarvakosa-preferred-domain-verifier/2.0',
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 131072) body += chunk;
        });
        res.on('end', () => {
          const title = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() || '';
          const canonical =
            body.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] || null;
          const cfRay = res.headers['cf-ray'] || null;
          const hasCfWebAnalytics = /cloudflareinsights\.com\/beacon\.min\.js/i.test(body);
          let jsonBody = null;
          if (/application\/json/i.test(String(res.headers['content-type'] || ''))) {
            try {
              jsonBody = JSON.parse(body);
            } catch {
              jsonBody = null;
            }
          }
          finish({
            ok: true,
            connectHost,
            hostHeader,
            path: reqPath,
            method,
            status: res.statusCode,
            elapsedMs: Date.now() - start,
            contentType: res.headers['content-type'] || '',
            location: res.headers.location || null,
            cacheControl: res.headers['cache-control'] || null,
            cdnCacheControl: res.headers['cdn-cache-control'] || null,
            cfCache: res.headers['cf-cache-status'] || res.headers['x-cache'] || null,
            cfRay,
            cfPop: cfRay && String(cfRay).includes('-') ? String(cfRay).split('-').pop() : null,
            edgeMode: res.headers['x-sarva-edge-mode'] || null,
            legacyEoCache: res.headers['eo-cache-status'] || null,
            age: res.headers.age || null,
            title,
            canonical,
            hasCfWebAnalytics,
            jsonBody,
            bodySnippet: body.slice(0, 200),
          });
        });
        res.on('error', (err) =>
          finish({ ok: false, connectHost, hostHeader, path: reqPath, error: err.message })
        );
      }
    );
    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, connectHost, hostHeader, path: reqPath, error: 'HTTPS request timeout' });
    });
    req.on('error', (err) => finish({ ok: false, connectHost, hostHeader, path: reqPath, error: err.message }));
    req.end();
  });
}

async function resolveSafe(resolver, name, rrtype) {
  try {
    return { ok: true, records: await resolver.resolve(name, rrtype) };
  } catch (err) {
    return {
      ok: false,
      code: err?.code || 'ERR',
      error: err instanceof Error ? err.message : String(err),
      records: [],
    };
  }
}

export function flattenTxtRecords(records = []) {
  return (records || []).map((chunks) => (Array.isArray(chunks) ? chunks.join('') : String(chunks)));
}

export function evaluateChinaProbeSamples(
  samples = [],
  { allowNonCloudflareEdge = false, rejectCnRedirect = allowNonCloudflareEdge } = {}
) {
  const cnSamples = samples.filter((s) => s.country === 'CN');
  const cnPassed = cnSamples.filter((s) => s.ok).length;
  const hasLegacyEo = samples.some((s) => s.isLegacyEo);
  const hasCnRedirect = samples.some(
    (s) => s.location && /cn\.sarvakosa\.com/i.test(String(s.location))
  );
  const cfCount = cnSamples.filter((s) => s.ok && Boolean(s.cfRay)).length;
  const edgeCount = cnSamples.filter((s) => s.ok && !s.cfRay).length;
  const ok =
    cnSamples.length >= 3 &&
    cnPassed / cnSamples.length >= 0.8 &&
    !hasLegacyEo &&
    (!rejectCnRedirect || !hasCnRedirect);

  return {
    ok,
    cnCount: cnSamples.length,
    cnPassed,
    cfCount,
    edgeCount,
    hasLegacyEo,
    hasCnRedirect,
    samples,
  };
}

async function probeChinaPreferredLive(
  targetHost,
  { allowNonCloudflareEdge = false, rejectCnRedirect = allowNonCloudflareEdge } = {}
) {
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'sarvakosa-preferred-domain-verifier/2.0',
  };
  if (process.env.GLOBALPING_API_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GLOBALPING_API_TOKEN}`;
  }
  const createResp = await fetch('https://api.globalping.io/v1/measurements', {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({
      type: 'http',
      target: targetHost,
      locations: [
        { country: 'CN', asn: 4134, limit: 2 },
        { country: 'CN', asn: 4837, limit: 2 },
        { country: 'CN', asn: 56040, limit: 1 },
        { country: 'CN', asn: 56041, limit: 2 },
        { country: 'HK', limit: 1 },
        { country: 'US', limit: 1 },
      ],
      measurementOptions: {
        protocol: 'HTTPS',
        request: {
          method: 'HEAD',
          path: '/',
        },
      },
    }),
  });
  if (!createResp.ok) {
    const txt = await createResp.text().catch(() => '');
    throw new Error(`Globalping HTTP ${createResp.status}: ${txt.slice(0, 160)}`);
  }
  const { id } = await createResp.json();
  let data = null;
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const poll = await fetch(`https://api.globalping.io/v1/measurements/${id}`, {
      headers,
      signal: AbortSignal.timeout(15000),
    });
    if (!poll.ok) continue;
    data = await poll.json();
    if (data.status !== 'in-progress') break;
  }
  const samples = (data?.results || []).map((item) => {
    const p = item.probe || {};
    const r = item.result || {};
    const h = r.headers || {};
    const cfRay = h['cf-ray'] || null;
    const isLegacyEo = Boolean(h['eo-cache-status'] || h['eo-log-uuid']);
    const contentType = String(h['content-type'] || '');
    const htmlOk = !contentType || /text\/html/i.test(contentType);
    const pop = cfRay && String(cfRay).includes('-') ? String(cfRay).split('-').pop() : null;
    const cfRequirementMet = allowNonCloudflareEdge ? true : Boolean(cfRay);
    return {
      country: p.country,
      city: p.city,
      asn: p.asn,
      status: r.statusCode ?? null,
      location: h.location || null,
      contentType: contentType || null,
      resolvedIp: r.resolvedAddress || null,
      cfRay,
      cfPop: pop,
      edgeMode: h['x-sarva-edge-mode'] || (cfRay ? 'cloudflare' : 'external-edge'),
      isLegacyEo,
      totalMs: typeof r.timings?.total === 'number' ? Math.round(r.timings.total) : null,
      ok:
        r.status === 'finished' &&
        r.statusCode === 200 &&
        htmlOk &&
        cfRequirementMet &&
        !isLegacyEo &&
        !h.location,
      error: r.status !== 'finished' ? String(r.rawOutput || r.status).slice(0, 120) : null,
    };
  });
  return evaluateChinaProbeSamples(samples, { allowNonCloudflareEdge, rejectCnRedirect });
}

export function summarizeVerificationChecks(checks, mode) {
  const blockers = checks.filter((c) => c.severity === 'blocker' && !c.ok);
  const warnings = checks.filter((c) => c.severity === 'warning' && !c.ok);
  const passed = checks.filter((c) => c.ok);
  return {
    mode,
    ready: blockers.length === 0,
    passedCount: passed.length,
    blockerCount: blockers.length,
    warningCount: warnings.length,
    blockers: blockers.map((b) => ({ id: b.id, reason: b.reason })),
    warnings: warnings.map((w) => ({ id: w.id, reason: w.reason })),
  };
}

const ROUTE_MATRIX = [
  { id: 'ssr-dharani', path: '/dharani', expectStatus: 200, expectCt: /text\/html/i },
  { id: 'static-font', path: '/fonts/GentiumPlus-Regular.woff2', method: 'HEAD', expectStatus: 200 },
  { id: 'sitemap', path: '/sitemap.xml', expectStatus: 200, expectCt: /xml/i },
  { id: 'llms', path: '/llms.txt', expectStatus: 200, expectCt: /text\/plain/i },
  { id: 'sw', path: '/sw.js', expectStatus: 200, expectCt: /javascript/i },
];

async function verifyApexHybrid(args, addCheck) {
  const wwwHost = `www.${args.domain}`;
  const canonicalHome = `https://${args.domain}/`;

  // 1. Parent Zone must be distinct from sarvakosa.com and hosted on Cloudflare
  const distinctParentZone = Boolean(args.saasZone) && args.saasZone !== args.domain;
  let parentNsInfo = classifyNameservers([]);
  if (distinctParentZone) {
    const parentNsRes = await resolveSafe(dnsPromises, args.saasZone, 'NS');
    parentNsInfo = classifyNameservers(parentNsRes.records);
  }
  addCheck(
    'parent-zone-cloudflare-ns',
    'blocker',
    distinctParentZone && parentNsInfo.isCloudflare,
    !distinctParentZone
      ? `apex-hybrid requires a dedicated Cloudflare Parent Zone distinct from ${args.domain} (got "${args.saasZone}")`
      : parentNsInfo.isCloudflare
        ? `Parent Zone ${args.saasZone} NS is on Cloudflare (${parentNsInfo.nameservers.join(', ')})`
        : `Parent Zone ${args.saasZone} NS is NOT on Cloudflare (${parentNsInfo.nameservers.join(', ') || 'none'})`,
    { saasZone: args.saasZone, parentNsInfo }
  );

  // 2. DNS readiness: pre-cutover queries DNSPod API (when credentials provided) or UDP NS; post-cutover checks live public DNS
  if (args.mode === 'preflight') {
    const dpSecretId = String(process.env.TENCENTCLOUD_SECRET_ID || '').trim();
    const dpSecretKey = String(process.env.TENCENTCLOUD_SECRET_KEY || '').trim();
    if (dpSecretId && dpSecretKey) {
      try {
        const creds = { secretId: dpSecretId, secretKey: dpSecretKey };
        let assignedNs = [];
        try {
          const domInfo = await callDnspodApi('DescribeDomain', { Domain: args.domain }, creds);
          if (Array.isArray(domInfo?.DomainInfo?.EffectiveDNS)) {
            assignedNs = domInfo.DomainInfo.EffectiveDNS.map((s) => String(s).trim().replace(/\.$/, ''));
          }
        } catch {
          // Optional DescribeDomain call; fall back to @ NS records below.
        }
        const listResp = await callDnspodApi('DescribeRecordList', { Domain: args.domain, Limit: 3000 }, creds);
        const recList = Array.isArray(listResp?.RecordList) ? listResp.RecordList : [];
        if (assignedNs.length === 0) {
          assignedNs = recList
            .filter((r) => r.Name === '@' && r.Type === 'NS' && r.Status === 'ENABLE')
            .map((r) => String(r.Value || '').trim().replace(/\.$/, ''))
            .filter(Boolean);
        }
        const enabledApexA = recList.filter((r) => r.Name === '@' && r.Type === 'A' && r.Status === 'ENABLE');
        const enabledApexCname = recList.filter((r) => r.Name === '@' && r.Type === 'CNAME' && r.Status === 'ENABLE');
        const enabledApexTxt = recList.filter((r) => r.Name === '@' && r.Type === 'TXT' && r.Status === 'ENABLE');
        const enabledApexMx = recList.filter((r) => r.Name === '@' && r.Type === 'MX' && r.Status === 'ENABLE');
        const enabledWww = recList.filter(
          (r) => r.Name === 'www' && (r.Type === 'CNAME' || r.Type === 'A') && r.Status === 'ENABLE'
        );
        const hasGscTxt = enabledApexTxt.some((r) => String(r.Value || '').includes(EXPECTED_GSC_TXT_PREFIX));
        const aLines = [...new Set(enabledApexA.map((r) => r.Line))];
        const dpOk =
          hasGscTxt &&
          enabledApexA.length > 0 &&
          enabledApexCname.length === 0 &&
          enabledWww.length > 0;
        addCheck(
          'dnspod-precutover-records',
          'blocker',
          dpOk,
          dpOk
            ? `DNSPod API pre-cutover check passed for ${args.domain}: ${enabledApexA.length} @ A record(s) across [${aLines.join(', ')}], www=${enabledWww.map((r) => `${r.Type}:${r.Value}`).join(', ')}, 0 @ CNAME conflicts, GSC TXT present, assigned NS=[${assignedNs.join(', ') || 'check console'}]`
            : `DNSPod API pre-cutover incomplete for ${args.domain}: @A=${enabledApexA.length} (lines: ${aLines.join(',') || 'none'}), www=${enabledWww.length}, @CNAME=${enabledApexCname.length}, GSC TXT=${hasGscTxt ? 'present' : 'MISSING'}`,
          {
            source: 'dnspod-api',
            assignedNs,
            aRecords: enabledApexA.map((r) => ({ line: r.Line, value: r.Value, ttl: r.TTL })),
            wwwRecords: enabledWww.map((r) => ({ type: r.Type, line: r.Line, value: r.Value })),
            cnameConflicts: enabledApexCname.map((r) => ({ line: r.Line, value: r.Value })),
            hasGscTxt,
          }
        );
        addCheck(
          'dnspod-precutover-mx',
          'warning',
          enabledApexMx.length > 0,
          enabledApexMx.length > 0
            ? `DNSPod has ${enabledApexMx.length} enabled MX record(s) configured for ${args.domain} (${enabledApexMx.map((r) => r.Value).join(', ')})`
            : `DNSPod has 0 enabled MX records for ${args.domain}`,
          { mxRecords: enabledApexMx.map((r) => ({ value: r.Value, mx: r.MX })) }
        );
      } catch (err) {
        addCheck(
          'dnspod-precutover-records',
          'blocker',
          false,
          `DNSPod API pre-cutover query failed for ${args.domain}: ${err instanceof Error ? err.message : String(err)}`,
          { source: 'dnspod-api' }
        );
      }
    } else {
      const nsIpsRes = await resolveSafe(dnsPromises, args.dnspodNs, 'A');
      const dnspodIp = nsIpsRes.records?.[0] || '';
      if (!dnspodIp) {
        addCheck(
          'dnspod-precutover-records',
          'blocker',
          false,
          `Could not resolve DNSPod authoritative NS ${args.dnspodNs} to inspect pre-cutover records`,
          { dnspodNs: args.dnspodNs, nsIpsRes }
        );
      } else {
        const dpResolver = new dnsPromises.Resolver();
        dpResolver.setServers([dnspodIp]);
        const [dpTxtRes, dpARes, dpCnameRes, dpMxRes] = await Promise.all([
          resolveSafe(dpResolver, args.domain, 'TXT'),
          resolveSafe(dpResolver, args.domain, 'A'),
          resolveSafe(dpResolver, args.domain, 'CNAME'),
          resolveSafe(dpResolver, args.domain, 'MX'),
        ]);
        const flatTxt = flattenTxtRecords(dpTxtRes.records);
        const hasGscTxt = flatTxt.some((v) => v.includes(EXPECTED_GSC_TXT_PREFIX));
        const aRecords = dpARes.records || [];
        const cnameRecords = dpCnameRes.records || [];
        const mxRecords = dpMxRes.records || [];
        const dpOk = hasGscTxt && aRecords.length > 0 && cnameRecords.length === 0;
        addCheck(
          'dnspod-precutover-records',
          'blocker',
          dpOk,
          dpOk
            ? `DNSPod (${args.dnspodNs}) pre-cutover check passed for ${args.domain}: ${aRecords.length} A record(s) [${aRecords.join(', ')}], 0 CNAME conflicts, GSC TXT present`
            : `DNSPod (${args.dnspodNs}) pre-cutover incomplete for ${args.domain}: A=${aRecords.length}, CNAME=${cnameRecords.length}, GSC TXT=${hasGscTxt ? 'present' : 'MISSING'}`,
          { dnspodNs: args.dnspodNs, dnspodIp, aRecords, cnameRecords, hasGscTxt }
        );
        addCheck(
          'dnspod-precutover-mx',
          'warning',
          mxRecords.length > 0,
          mxRecords.length > 0
            ? `DNSPod has ${mxRecords.length} MX record(s) configured for ${args.domain}`
            : `DNSPod has 0 MX records for ${args.domain} (confirm whether @${args.domain} email / Cloudflare Email Routing needs migration before switching registrar NS)`,
          { mxRecords }
        );
      }
    }
  } else {
    const [rootNsRes, rootTxtRes, rootARes, rootCnameRes, wwwARes] = await Promise.all([
      resolveSafe(dnsPromises, args.domain, 'NS'),
      resolveSafe(dnsPromises, args.domain, 'TXT'),
      resolveSafe(dnsPromises, args.domain, 'A'),
      resolveSafe(dnsPromises, args.domain, 'CNAME'),
      resolveSafe(dnsPromises, wwwHost, 'A'),
    ]);
    const rootNsInfo = classifyNameservers(rootNsRes.records);
    const hasGscTxt = flattenTxtRecords(rootTxtRes.records).some((v) => v.includes(EXPECTED_GSC_TXT_PREFIX));
    const aRecords = rootARes.records || [];
    const cnameRecords = rootCnameRes.records || [];
    const rootOk = rootNsInfo.isDnspod && rootNsInfo.nameservers.length >= 2 && hasGscTxt && aRecords.length > 0 && cnameRecords.length === 0;
    addCheck(
      'root-dnspod-ns',
      'blocker',
      rootOk,
      rootOk
        ? `Public ${args.domain} NS is on DNSPod (${rootNsInfo.nameservers.join(', ')}), ${aRecords.length} A record(s) [${aRecords.join(', ')}], GSC TXT present`
        : `Public ${args.domain} post-cutover DNS invalid: provider=${rootNsInfo.provider} (${rootNsInfo.nameservers.join(', ') || 'none'}), A=${aRecords.length}, CNAME=${cnameRecords.length}, GSC TXT=${hasGscTxt ? 'present' : 'MISSING'}`,
      { rootNsInfo, aRecords, cnameRecords, hasGscTxt }
    );
    addCheck(
      'www-dns-resolves',
      'blocker',
      (wwwARes.records || []).length > 0,
      (wwwARes.records || []).length > 0
        ? `${wwwHost} resolves cleanly (${wwwARes.records.join(', ')})`
        : `${wwwHost} did not resolve to any A record (${wwwARes.error || 'empty'})`,
      { wwwHost, aRecords: wwwARes.records || [] }
    );
  }

  // 3. Parent-Zone Cloudflare for SaaS fallback TLS + Worker + apex route matrix + www canonical 301
  const fallbackTls = await inspectTls(args.fallbackTarget, args.domain);
  addCheck('cf-saas-apex-tls', 'blocker', fallbackTls.ok, fallbackTls.reason, fallbackTls);

  const fallbackHome = await httpsProbe(args.fallbackTarget, args.domain, '/', { method: 'GET' });
  const fallbackHomeOk =
    fallbackHome.ok &&
    fallbackHome.status === 200 &&
    /text\/html/i.test(fallbackHome.contentType) &&
    EXPECTED_SITE_TITLE_RE.test(fallbackHome.title) &&
    Boolean(fallbackHome.cfRay) &&
    !fallbackHome.location &&
    !fallbackHome.legacyEoCache;
  addCheck(
    'cf-saas-apex-home',
    'blocker',
    fallbackHomeOk,
    fallbackHomeOk
      ? `${args.fallbackTarget} serves https://${args.domain}/ HTTP 200 via Cloudflare (POP=${fallbackHome.cfPop}, mode=${fallbackHome.edgeMode || 'cf'}, ${fallbackHome.elapsedMs}ms)`
      : `${args.fallbackTarget} -> https://${args.domain}/ failed: status=${fallbackHome.status ?? 'ERR'} loc=${fallbackHome.location} cfRay=${fallbackHome.cfRay} err=${fallbackHome.error || 'mismatch'}`,
    fallbackHome
  );

  if (args.expectWebAnalytics || fallbackHome.hasCfWebAnalytics) {
    addCheck(
      'cf-saas-web-analytics',
      args.expectWebAnalytics ? 'blocker' : 'warning',
      Boolean(fallbackHome.hasCfWebAnalytics),
      fallbackHome.hasCfWebAnalytics
        ? `Cloudflare Web Analytics beacon detected in https://${args.domain}/ HTML`
        : `Cloudflare Web Analytics beacon missing from https://${args.domain}/ HTML (check CF_WEB_ANALYTICS_TOKEN and re-deploy Worker)`,
      { hasCfWebAnalytics: Boolean(fallbackHome.hasCfWebAnalytics) }
    );
  }

  const workerHealth = await httpsProbe(args.fallbackTarget, args.domain, '/_cf-saas-health', {
    accept: 'application/json',
  });
  const workerHealthOk =
    workerHealth.ok &&
    workerHealth.status === 200 &&
    workerHealth.edgeMode === 'cf-saas-preferred' &&
    Boolean(workerHealth.cfRay);
  const staticAssetsFlag = workerHealth.jsonBody?.staticAssetsEnabled ? 'staticAssets=on' : 'staticAssets=off';
  addCheck(
    'cf-saas-worker-health',
    'blocker',
    workerHealthOk,
    workerHealthOk
      ? `Parent-Zone Proxy Worker /_cf-saas-health HTTP 200 (POP=${workerHealth.cfPop}, ${staticAssetsFlag}, ${workerHealth.elapsedMs}ms)`
      : `Parent-Zone Proxy Worker /_cf-saas-health failed on ${args.fallbackTarget}: status=${workerHealth.status ?? 'ERR'} edgeMode=${workerHealth.edgeMode} err=${workerHealth.error || ''}`,
    workerHealth
  );

  const wwwFallbackTls = await inspectTls(args.fallbackTarget, wwwHost);
  const wwwFallbackRes = wwwFallbackTls.ok
    ? await httpsProbe(args.fallbackTarget, wwwHost, '/', { method: 'GET' })
    : null;
  const wwwFallbackOk =
    wwwFallbackTls.ok &&
    Boolean(wwwFallbackRes?.ok) &&
    (wwwFallbackRes.status === 301 || wwwFallbackRes.status === 308) &&
    String(wwwFallbackRes.location || '').replace(/\/?$/, '/') === canonicalHome;
  addCheck(
    'cf-saas-www-canonical-redirect',
    'blocker',
    wwwFallbackOk,
    wwwFallbackOk
      ? `${args.fallbackTarget} redirects https://${wwwHost}/ (${wwwFallbackRes.status}) -> ${canonicalHome}`
      : `${args.fallbackTarget} -> https://${wwwHost}/ failed: ${!wwwFallbackTls.ok ? wwwFallbackTls.reason : `HTTP ${wwwFallbackRes?.status ?? 'ERR'} loc=${wwwFallbackRes?.location} err=${wwwFallbackRes?.error || ''}`}`,
    { tls: wwwFallbackTls, http: wwwFallbackRes }
  );

  const fallbackMatrixResults = await Promise.all(
    ROUTE_MATRIX.map(async (item) => {
      const res = await httpsProbe(args.fallbackTarget, args.domain, item.path, { method: item.method || 'GET' });
      const ok =
        res.ok &&
        res.status === item.expectStatus &&
        (!item.expectCt || item.expectCt.test(res.contentType)) &&
        Boolean(res.cfRay) &&
        !res.legacyEoCache;
      return { item, res, ok };
    })
  );
  for (const { item, res, ok } of fallbackMatrixResults) {
    addCheck(
      `cf-saas-${item.id}`,
      'blocker',
      ok,
      ok
        ? `${item.path} HTTP ${res.status} via ${args.fallbackTarget} (cache=${res.cfCache}, POP=${res.cfPop}, ${res.elapsedMs}ms)`
        : `${item.path} failed via ${args.fallbackTarget}: status=${res.status ?? 'ERR'} cfRay=${res.cfRay} err=${res.error || ''}`,
      res
    );
  }

  const directFallback = await httpsProbe(args.fallbackTarget, args.fallbackTarget, '/', { method: 'GET' });
  const directFallbackOk =
    directFallback.ok &&
    directFallback.status === 301 &&
    String(directFallback.location || '').replace(/\/?$/, '/') === canonicalHome;
  addCheck(
    'fallback-direct-noindex-redirect',
    'warning',
    directFallbackOk,
    directFallbackOk
      ? `Direct https://${args.fallbackTarget}/ redirects 301 -> ${canonicalHome} (prevents duplicate indexing)`
      : `Direct https://${args.fallbackTarget}/ returned HTTP ${directFallback.status ?? 'ERR'} loc=${directFallback.location}`,
    directFallback
  );

  // 4. Candidate pool: optional external Edge EIPs + Cloudflare preferred domains
  const pool = buildPreferredCandidatePool({
    preferredEnv: args.preferredRaw,
    fallbackTarget: args.fallbackTarget,
    requestHost: args.domain,
    axisnowEnv: args.axisnowRaw,
    axisnowCarrierOverrides: args.axisnowCarrierOverrides,
    includeDefaultsWhenUnset: true,
  });

  const axisnowCandidates = pool.filter((c) => c.role === 'edge');
  const hasExternalEdge = axisnowCandidates.length > 0;
  if (!hasExternalEdge) {
    addCheck(
      'axisnow-edge-pool-availability',
      'warning',
      true,
      'Pure Option D mode (no external edge EIPs configured); mainland carriers use verified Cloudflare Preferred IPv4s',
      { configured: 0, mode: 'pure-cloudflare-option-d' }
    );
  } else {
    const axisnowResults = await Promise.all(
      axisnowCandidates.map(async (cand) => {
        const tlsRes = await inspectTls(cand.connectHost, args.domain);
        const homeRes = tlsRes.ok ? await httpsProbe(cand.connectHost, args.domain, '/', { method: 'GET' }) : null;
        const homeOk =
          tlsRes.ok &&
          Boolean(homeRes?.ok) &&
          homeRes.status === 200 &&
          /text\/html/i.test(homeRes.contentType) &&
          EXPECTED_SITE_TITLE_RE.test(homeRes.title) &&
          !homeRes.location &&
          !homeRes.legacyEoCache;
        let spotChecks = [];
        if (homeOk) {
          spotChecks = await Promise.all(
            [
              { path: '/dharani', method: 'GET', expectCt: /text\/html/i },
              { path: '/fonts/GentiumPlus-Regular.woff2', method: 'HEAD', expectCt: null },
              { path: '/sw.js', method: 'GET', expectCt: /javascript/i },
            ].map(async (s) => {
              const r = await httpsProbe(cand.connectHost, args.domain, s.path, { method: s.method });
              const ok = r.ok && r.status === 200 && (!s.expectCt || s.expectCt.test(r.contentType)) && !r.location;
              return { path: s.path, ok, status: r.status ?? 'ERR', cache: r.cfCache, elapsedMs: r.elapsedMs };
            })
          );
        }
        const ok = homeOk && spotChecks.every((s) => s.ok);
        return { cand, tlsRes, homeRes, spotChecks, ok };
      })
    );

    const healthyAxisnow = axisnowResults.filter((r) => r.ok);
    for (const { cand, tlsRes, homeRes, spotChecks, ok } of axisnowResults) {
      const failedSpot = spotChecks.find((s) => !s.ok);
      addCheck(
        `axisnow-edge-${cand.id}`,
        'warning',
        ok,
        ok
          ? `Edge EIP ${cand.target} verified for https://${args.domain}/ (HTTP 200, cache=${homeRes.cfCache || '-'}, ${homeRes.elapsedMs}ms, spot routes OK)`
          : `Edge EIP ${cand.target} failed verification: ${!tlsRes.ok ? tlsRes.reason : failedSpot ? `${failedSpot.path} HTTP ${failedSpot.status}` : `HTTP ${homeRes?.status ?? 'ERR'} loc=${homeRes?.location} err=${homeRes?.error || 'mismatch'}`}`,
        { target: cand.target, tlsRes, homeRes, spotChecks }
      );
    }

    addCheck(
      'axisnow-edge-pool-availability',
      'blocker',
      healthyAxisnow.length > 0,
      healthyAxisnow.length > 0
        ? `${healthyAxisnow.length}/${axisnowResults.length} configured Edge EIPs passed strict TLS + HTML + asset proxy checks (${healthyAxisnow.map((r) => r.cand.target).join(', ')})`
        : `0/${axisnowResults.length} configured Edge EIPs passed verification`,
      { healthyTargets: healthyAxisnow.map((r) => r.cand.target) }
    );
  }

  const preferredCandidates = pool.filter((c) => c.role === 'preferred');
  const preferredResults = await Promise.all(
    preferredCandidates.map(async (cand) => {
      const tlsRes = await inspectTls(cand.connectHost, args.domain);
      const httpRes = tlsRes.ok ? await httpsProbe(cand.connectHost, args.domain, '/', { method: 'GET' }) : null;
      const ok =
        tlsRes.ok &&
        Boolean(httpRes?.ok) &&
        httpRes.status === 200 &&
        /text\/html/i.test(httpRes.contentType) &&
        EXPECTED_SITE_TITLE_RE.test(httpRes.title) &&
        Boolean(httpRes.cfRay) &&
        !httpRes.location &&
        !httpRes.legacyEoCache;
      return { cand, tlsRes, httpRes, ok };
    })
  );

  const healthyPreferred = preferredResults.filter((r) => r.ok);
  for (const { cand, tlsRes, httpRes, ok } of preferredResults) {
    addCheck(
      `preferred-candidate-${cand.id}`,
      'warning',
      ok,
      ok
        ? `${cand.target} verified for ${args.domain} (HTTP 200, POP=${httpRes.cfPop}, ${httpRes.elapsedMs}ms)`
        : `${cand.target} failed verification: ${!tlsRes.ok ? tlsRes.reason : `HTTP ${httpRes?.status ?? 'ERR'} loc=${httpRes?.location} cfRay=${httpRes?.cfRay} err=${httpRes?.error || 'mismatch'}`}`,
      { target: cand.target, tlsRes, httpRes }
    );
  }

  addCheck(
    'preferred-pool-availability',
    args.requirePreferredPass ? 'blocker' : 'warning',
    healthyPreferred.length > 0,
    healthyPreferred.length > 0
      ? `${healthyPreferred.length}/${preferredResults.length} Cloudflare preferred domains passed strict TLS + content checks (${healthyPreferred.map((r) => r.cand.target).join(', ')})`
      : `0/${preferredResults.length} Cloudflare preferred domains passed verification (fallback ${args.fallbackTarget} remains active)`,
    { healthyTargets: healthyPreferred.map((r) => r.cand.target) }
  );

  // 5. Post-cutover live unified-apex checks + optional Mainland China 3-carrier Globalping check
  if (args.mode === 'post-cutover') {
    const liveTls = await inspectTls(args.domain, args.domain);
    addCheck('live-apex-tls', 'blocker', liveTls.ok, liveTls.reason, liveTls);

    const liveHome = await httpsProbe(args.domain, args.domain, '/', { method: 'GET' });
    const liveHomeOk =
      liveHome.ok &&
      liveHome.status === 200 &&
      /text\/html/i.test(liveHome.contentType) &&
      EXPECTED_SITE_TITLE_RE.test(liveHome.title) &&
      (hasExternalEdge || Boolean(liveHome.cfRay)) &&
      !liveHome.location &&
      !liveHome.legacyEoCache;
    addCheck(
      'live-apex-home',
      'blocker',
      liveHomeOk,
      liveHomeOk
        ? `Live https://${args.domain}/ HTTP 200 HTML verified (edge=${liveHome.cfPop || liveHome.edgeMode || 'edge'}, ${liveHome.elapsedMs}ms)`
        : `Live https://${args.domain}/ failed: status=${liveHome.status ?? 'ERR'} cfRay=${liveHome.cfRay} loc=${liveHome.location} err=${liveHome.error || 'mismatch'}`,
      liveHome
    );

    const liveWww = await httpsProbe(wwwHost, wwwHost, '/', { method: 'GET' });
    const liveWwwOk =
      liveWww.ok &&
      (liveWww.status === 301 || liveWww.status === 308) &&
      String(liveWww.location || '').replace(/\/?$/, '/') === canonicalHome;
    addCheck(
      'live-www-canonical-redirect',
      'blocker',
      liveWwwOk,
      liveWwwOk
        ? `Live https://${wwwHost}/ redirects ${liveWww.status} -> ${canonicalHome}`
        : `Live https://${wwwHost}/ failed: status=${liveWww.status ?? 'ERR'} loc=${liveWww.location} err=${liveWww.error || ''}`,
      liveWww
    );

    const liveMatrix = await Promise.all(
      ROUTE_MATRIX.map(async (item) => {
        const res = await httpsProbe(args.domain, args.domain, item.path, { method: item.method || 'GET' });
        const ok =
          res.ok &&
          res.status === item.expectStatus &&
          (!item.expectCt || item.expectCt.test(res.contentType)) &&
          (hasExternalEdge || Boolean(res.cfRay)) &&
          !res.location &&
          !res.legacyEoCache;
        return { item, res, ok };
      })
    );
    for (const { item, res, ok } of liveMatrix) {
      addCheck(
        `live-apex-${item.id}`,
        'blocker',
        ok,
        ok
          ? `Live ${item.path} HTTP ${res.status} (cache=${res.cfCache || '-'}, POP=${res.cfPop || 'edge'}, ${res.elapsedMs}ms)`
          : `Live ${item.path} failed: status=${res.status ?? 'ERR'} cfRay=${res.cfRay} loc=${res.location} err=${res.error || ''}`,
        res
      );
    }

    if (args.checkChina) {
      try {
        const cnProbe = await probeChinaPreferredLive(args.domain, {
          allowNonCloudflareEdge: hasExternalEdge,
          rejectCnRedirect: true,
        });
        addCheck(
          'china-apex-live-probe',
          'blocker',
          cnProbe.ok,
          cnProbe.ok
            ? hasExternalEdge
              ? `Mainland China 3-carrier probes hit https://${args.domain}/ directly (${cnProbe.cnPassed}/${cnProbe.cnCount} HTTP 200 HTML; Edge=${cnProbe.edgeCount}, CF=${cnProbe.cfCount}, zero cn redirect)`
              : `Mainland China 3-carrier probes hit https://${args.domain}/ via Cloudflare SaaS (${cnProbe.cnPassed}/${cnProbe.cnCount} HTTP 200 HTML with cf-ray, zero cn redirect)`
            : `Mainland China probe failed (${cnProbe.cnPassed}/${cnProbe.cnCount} passed, cnRedirect=${cnProbe.hasCnRedirect}, legacyEo=${cnProbe.hasLegacyEo})`,
          cnProbe
        );
      } catch (err) {
        addCheck('china-apex-live-probe', 'warning', false, `Globalping probe error: ${err.message}`);
      }
    }
  }
}

async function verifyCnSubdomain(args, addCheck) {
  // 1. Root Cloudflare NS + GSC TXT + cn.sarvakosa.com DNSPod delegation
  const [rootNsRes, rootTxtRes, cnNsRes] = await Promise.all([
    resolveSafe(dnsPromises, args.domain, 'NS'),
    resolveSafe(dnsPromises, args.domain, 'TXT'),
    resolveSafe(dnsPromises, args.cnHost, 'NS'),
  ]);
  const rootNsInfo = classifyNameservers(rootNsRes.records);
  const cnNsInfo = classifyNameservers(cnNsRes.records);
  const flatTxt = flattenTxtRecords(rootTxtRes.records);
  const hasGscTxt = flatTxt.some((v) => v.startsWith(EXPECTED_GSC_TXT_PREFIX));

  addCheck(
    'root-cloudflare-ns',
    'blocker',
    rootNsInfo.isCloudflare && hasGscTxt,
    `Root ${args.domain} NS=${rootNsInfo.nameservers.join(', ')} (${rootNsInfo.provider}); GSC TXT=${hasGscTxt ? 'present' : 'MISSING'}`,
    { rootNsInfo, hasGscTxt }
  );

  addCheck(
    'cn-dnspod-delegation',
    'blocker',
    cnNsInfo.isDnspod && cnNsInfo.nameservers.length >= 2,
    cnNsInfo.isDnspod
      ? `${args.cnHost} NS delegated to DNSPod (${cnNsInfo.nameservers.join(', ')})`
      : `${args.cnHost} NS not delegated to DNSPod (${cnNsInfo.nameservers.join(', ') || 'none'})`,
    { cnNsInfo }
  );

  // 2. Fallback origin TLS + functional route matrix (Host/SNI = cn.sarvakosa.com)
  const primaryConnect = args.mode === 'post-cutover' ? args.cnHost : args.fallbackTarget;
  const fallbackTls = await inspectTls(primaryConnect, args.cnHost);
  addCheck('cf-saas-cn-tls', 'blocker', fallbackTls.ok, fallbackTls.reason, fallbackTls);

  const cnHome = await httpsProbe(primaryConnect, args.cnHost, '/', { method: 'GET' });
  const cnHomeOk =
    cnHome.ok &&
    cnHome.status === 200 &&
    /text\/html/i.test(cnHome.contentType) &&
    EXPECTED_SITE_TITLE_RE.test(cnHome.title) &&
    Boolean(cnHome.cfRay) &&
    !cnHome.legacyEoCache;
  addCheck(
    'cf-saas-cn-home',
    'blocker',
    cnHomeOk,
    cnHomeOk
      ? `${primaryConnect} serves https://${args.cnHost}/ HTTP 200 via Cloudflare (POP=${cnHome.cfPop}, mode=${cnHome.edgeMode || 'cf'}, ${cnHome.elapsedMs}ms)`
      : `${primaryConnect} -> https://${args.cnHost}/ failed: status=${cnHome.status ?? 'ERR'} cfRay=${cnHome.cfRay} eo=${cnHome.legacyEoCache} err=${cnHome.error || 'mismatch'}`,
    cnHome
  );

  const workerHealth = await httpsProbe(primaryConnect, args.cnHost, '/_cf-saas-health', {
    accept: 'application/json',
  });
  const workerHealthOk =
    workerHealth.ok &&
    workerHealth.status === 200 &&
    workerHealth.edgeMode === 'cf-saas-preferred' &&
    Boolean(workerHealth.cfRay);
  addCheck(
    'cf-saas-worker-health',
    'blocker',
    workerHealthOk,
    workerHealthOk
      ? `Proxy Worker /_cf-saas-health HTTP 200 (POP=${workerHealth.cfPop}, ${workerHealth.elapsedMs}ms)`
      : `Proxy Worker /_cf-saas-health failed on ${primaryConnect}: status=${workerHealth.status ?? 'ERR'} edgeMode=${workerHealth.edgeMode} err=${workerHealth.error || ''}`,
    workerHealth
  );

  const matrixResults = await Promise.all(
    ROUTE_MATRIX.map(async (item) => {
      const res = await httpsProbe(primaryConnect, args.cnHost, item.path, { method: item.method || 'GET' });
      const ok =
        res.ok &&
        res.status === item.expectStatus &&
        (!item.expectCt || item.expectCt.test(res.contentType)) &&
        Boolean(res.cfRay) &&
        !res.legacyEoCache;
      return { item, res, ok };
    })
  );
  for (const { item, res, ok } of matrixResults) {
    addCheck(
      `cf-saas-${item.id}`,
      'blocker',
      ok,
      ok
        ? `${item.path} HTTP ${res.status} via Cloudflare (cache=${res.cfCache}, POP=${res.cfPop}, ${res.elapsedMs}ms)`
        : `${item.path} failed via ${primaryConnect}: status=${res.status ?? 'ERR'} cfRay=${res.cfRay} err=${res.error || ''}`,
      res
    );
  }

  // Fallback direct visit safeguard: direct https://fallback.sarvakosa.com/ should 301 -> https://sarvakosa.com/
  const directFallback = await httpsProbe(args.fallbackTarget, args.fallbackTarget, '/', { method: 'GET' });
  const directFallbackOk =
    directFallback.ok &&
    directFallback.status === 301 &&
    String(directFallback.location || '').replace(/\/?$/, '/') === `https://${args.domain}/`;
  addCheck(
    'fallback-direct-noindex-redirect',
    'warning',
    directFallbackOk,
    directFallbackOk
      ? `Direct https://${args.fallbackTarget}/ redirects 301 -> https://${args.domain}/ (prevents duplicate indexing)`
      : `Direct https://${args.fallbackTarget}/ returned HTTP ${directFallback.status ?? 'ERR'} loc=${directFallback.location}`,
    directFallback
  );

  // 3. Test every preferred domain candidate against TLS + HTTP 200 + CF-Ray + no hijack redirect
  const pool = buildPreferredCandidatePool({
    preferredEnv: args.preferredRaw,
    fallbackTarget: args.fallbackTarget,
    cnHost: args.cnHost,
    includeDefaultsWhenUnset: true,
  });
  const preferredCandidates = pool.filter((c) => c.id !== FALLBACK_CANDIDATE_ID);
  const candidateResults = await Promise.all(
    preferredCandidates.map(async (cand) => {
      const tlsRes = await inspectTls(cand.connectHost, args.cnHost);
      const httpRes = tlsRes.ok ? await httpsProbe(cand.connectHost, args.cnHost, '/', { method: 'GET' }) : null;
      const ok =
        tlsRes.ok &&
        Boolean(httpRes?.ok) &&
        httpRes.status === 200 &&
        /text\/html/i.test(httpRes.contentType) &&
        EXPECTED_SITE_TITLE_RE.test(httpRes.title) &&
        Boolean(httpRes.cfRay) &&
        !httpRes.location &&
        !httpRes.legacyEoCache;
      return { cand, tlsRes, httpRes, ok };
    })
  );

  const healthyPreferred = candidateResults.filter((r) => r.ok);
  for (const { cand, tlsRes, httpRes, ok } of candidateResults) {
    addCheck(
      `preferred-candidate-${cand.id}`,
      'warning',
      ok,
      ok
        ? `${cand.target} verified for ${args.cnHost} (HTTP 200, POP=${httpRes.cfPop}, ${httpRes.elapsedMs}ms)`
        : `${cand.target} failed verification: ${!tlsRes.ok ? tlsRes.reason : `HTTP ${httpRes?.status ?? 'ERR'} loc=${httpRes?.location} cfRay=${httpRes?.cfRay} err=${httpRes?.error || 'mismatch'}`}`,
      { target: cand.target, tlsRes, httpRes }
    );
  }

  addCheck(
    'preferred-pool-availability',
    args.requirePreferredPass ? 'blocker' : 'warning',
    healthyPreferred.length > 0,
    healthyPreferred.length > 0
      ? `${healthyPreferred.length}/${candidateResults.length} preferred domains passed strict TLS + Cloudflare content checks (${healthyPreferred.map((r) => r.cand.target).join(', ')})`
      : `0/${candidateResults.length} preferred domains passed verification (fallback ${args.fallbackTarget} will remain active)`,
    { healthyTargets: healthyPreferred.map((r) => r.cand.target) }
  );

  // 4. Post-cutover checks: zero EdgeOne on public cn.sarvakosa.com + optional China Globalping check
  if (args.mode === 'post-cutover') {
    const cnCnameRes = await resolveSafe(dnsPromises, args.cnHost, 'CNAME');
    const cnames = (cnCnameRes.records || []).map((v) => String(v).toLowerCase());
    const hasLegacyEdgeOne = cnames.some((c) => c.includes('.eo.dnse') || c.includes('edgeone'));
    addCheck(
      'cn-no-legacy-edgeone-dns',
      'blocker',
      !hasLegacyEdgeOne,
      !hasLegacyEdgeOne
        ? `${args.cnHost} DNS has no legacy EdgeOne target (CNAME=${cnames.join(', ') || 'flattened/A'})`
        : `${args.cnHost} still points to legacy EdgeOne CNAME (${cnames.join(', ')})`,
      { cnames }
    );

    if (args.checkChina) {
      try {
        const cnProbe = await probeChinaPreferredLive(args.cnHost, { allowNonCloudflareEdge: false });
        addCheck(
          'china-preferred-live-probe',
          'blocker',
          cnProbe.ok,
          cnProbe.ok
            ? `Mainland China probes hit https://${args.cnHost}/ via Cloudflare (${cnProbe.cnPassed}/${cnProbe.cnCount} HTTP 200 with cf-ray, zero EdgeOne)`
            : `Mainland China probe failed (${cnProbe.cnPassed}/${cnProbe.cnCount} passed)`,
          cnProbe
        );
      } catch (err) {
        addCheck('china-preferred-live-probe', 'warning', false, `Globalping probe error: ${err.message}`);
      }
    }
  }
}

async function runVerification(args) {
  const checks = [];
  const addCheck = (id, severity, ok, reason, details = {}) => {
    checks.push({ id, severity, ok, reason, details });
  };

  if (args.architecture === ROUTING_MODES.APEX_HYBRID) {
    await verifyApexHybrid(args, addCheck);
  } else {
    await verifyCnSubdomain(args, addCheck);
  }

  const summary = summarizeVerificationChecks(checks, args.mode);
  return {
    checkedAt: new Date().toISOString(),
    architecture: args.architecture,
    domain: args.domain,
    saasZone: args.saasZone,
    targetHost: args.targetHost,
    cnHost: args.cnHost,
    fallbackTarget: args.fallbackTarget,
    mode: args.mode,
    summary,
    checks,
  };
}

async function main() {
  const args = parseVerifyArgs(process.argv.slice(2), process.env);
  const report = await runVerification(args);

  console.log(
    `=== Verification (${report.targetHost}, architecture=${report.architecture}, mode=${report.mode}) ===`
  );
  for (const c of report.checks) {
    const icon = c.ok ? '✅' : c.severity === 'blocker' ? '⛔' : '⚠️';
    console.log(`  ${icon} [${c.id}] (${c.severity}) ${c.reason}`);
  }
  console.log(
    `\nSummary: ready=${report.summary.ready} | passed=${report.summary.passedCount} | blockers=${report.summary.blockerCount} | warnings=${report.summary.warningCount}`
  );

  if (args.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(args.jsonOut)), { recursive: true });
    fs.writeFileSync(args.jsonOut, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`📄 Report written: ${args.jsonOut}`);
  }

  if (!report.summary.ready) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('❌ [verify-cf-preferred-domains] Failed:', err);
    process.exit(1);
  });
}
