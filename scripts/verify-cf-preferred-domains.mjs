#!/usr/bin/env node
/**
 * scripts/verify-cf-preferred-domains.mjs
 *
 * Automated preflight & post-cutover verifier for migrating `cn.sarvakosa.com`
 * off Tencent Cloud EdgeOne onto Cloudflare for SaaS + Worker Proxy + Preferred Domains.
 *
 * Modes:
 *   - preflight:
 *       Verifies Cloudflare root authority (`sarvakosa.com`), `cn.sarvakosa.com` DNSPod NS
 *       delegation, Cloudflare for SaaS fallback origin (`fallback.sarvakosa.com`) TLS +
 *       full route matrix with `Host: cn.sarvakosa.com`, and tests every preferred domain
 *       candidate against hijacks / TLS errors before switching DNSPod CNAME records.
 *   - post-cutover:
 *       Verifies public `cn.sarvakosa.com` is now served exclusively by Cloudflare
 *       (`cf-ray` + `x-sarva-edge-mode: cf-saas-preferred`, zero EdgeOne headers), and
 *       optionally runs a Mainland China three-carrier Globalping confirmation (`--check-china`).
 *
 * Usage:
 *   node scripts/verify-cf-preferred-domains.mjs --mode preflight [--preferred "cf.090227.xyz,saas.sin.fan"] [--json outputs/verify.json]
 *   node scripts/verify-cf-preferred-domains.mjs --mode post-cutover [--check-china] [--json outputs/verify.json]
 */

import dns from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { certMatchesHostname } from './sync-china-carrier-dns.mjs';
import {
  DEFAULT_CN_HOST,
  DEFAULT_FALLBACK_TARGET,
  DEFAULT_PAGES_ORIGIN,
  DEFAULT_ROOT_DOMAIN,
  FALLBACK_CANDIDATE_ID,
  buildPreferredCandidatePool,
} from './lib/cf-preferred-domains.mjs';

const dnsPromises = dns.promises;

export const EXPECTED_SITE_TITLE_RE = /梵音宝典|Sarva-Dhāraṇī-Kośa/;
export const EXPECTED_GSC_TXT_PREFIX = 'google-site-verification=';
export const MIN_CERT_DAYS_REMAINING = 14;

export function parseVerifyArgs(argv, env = process.env) {
  const args = {
    mode: 'preflight',
    domain: DEFAULT_ROOT_DOMAIN,
    cnHost: env.CF_CN_HOST || DEFAULT_CN_HOST,
    fallbackTarget: env.CF_FALLBACK_TARGET || DEFAULT_FALLBACK_TARGET,
    pagesOrigin: DEFAULT_PAGES_ORIGIN,
    preferredRaw: env.CF_PREFERRED_DOMAINS || '',
    checkChina: false,
    requirePreferredPass: false,
    jsonOut: '',
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) args.mode = argv[++i];
    else if (a === '--domain' && argv[i + 1]) args.domain = argv[++i].trim().toLowerCase();
    else if (a === '--cn-host' && argv[i + 1]) args.cnHost = argv[++i].trim().toLowerCase();
    else if (a === '--fallback-target' && argv[i + 1]) args.fallbackTarget = argv[++i].trim().toLowerCase();
    else if (a === '--pages-origin' && argv[i + 1]) args.pagesOrigin = argv[++i].trim().toLowerCase();
    else if (a === '--preferred' && argv[i + 1]) args.preferredRaw = argv[++i];
    else if (a === '--check-china') args.checkChina = true;
    else if (a === '--require-preferred') args.requirePreferredPass = true;
    else if (a === '--json' && argv[i + 1]) args.jsonOut = argv[++i];
  }

  if (args.mode !== 'preflight' && args.mode !== 'post-cutover') {
    throw new Error(`Invalid --mode "${args.mode}" (expected "preflight" or "post-cutover")`);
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
          'User-Agent': 'sarvakosa-preferred-domain-verifier/1.0',
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 65536) body += chunk;
        });
        res.on('end', () => {
          const title = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() || '';
          const canonical =
            body.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] || null;
          const cfRay = res.headers['cf-ray'] || null;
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
            cfCache: res.headers['cf-cache-status'] || null,
            cfRay,
            cfPop: cfRay && String(cfRay).includes('-') ? String(cfRay).split('-').pop() : null,
            edgeMode: res.headers['x-sarva-edge-mode'] || null,
            legacyEoCache: res.headers['eo-cache-status'] || null,
            age: res.headers.age || null,
            title,
            canonical,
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

async function probeChinaPreferredLive(cnHost) {
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'sarvakosa-preferred-domain-verifier/1.0',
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
      target: cnHost,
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
    const pop = cfRay && String(cfRay).includes('-') ? String(cfRay).split('-').pop() : null;
    return {
      country: p.country,
      city: p.city,
      asn: p.asn,
      status: r.statusCode ?? null,
      location: h.location || null,
      resolvedIp: r.resolvedAddress || null,
      cfRay,
      cfPop: pop,
      edgeMode: h['x-sarva-edge-mode'] || null,
      isLegacyEo,
      totalMs: typeof r.timings?.total === 'number' ? Math.round(r.timings.total) : null,
      ok: r.status === 'finished' && r.statusCode === 200 && Boolean(cfRay) && !isLegacyEo && !h.location,
      error: r.status !== 'finished' ? String(r.rawOutput || r.status).slice(0, 120) : null,
    };
  });
  const cnSamples = samples.filter((s) => s.country === 'CN');
  const cnPassed = cnSamples.filter((s) => s.ok).length;
  return {
    ok: cnSamples.length >= 3 && cnPassed / cnSamples.length >= 0.8 && !samples.some((s) => s.isLegacyEo),
    cnCount: cnSamples.length,
    cnPassed,
    samples,
  };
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

async function runVerification(args) {
  const checks = [];
  const addCheck = (id, severity, ok, reason, details = {}) => {
    checks.push({ id, severity, ok, reason, details });
  };

  // 1. Root Cloudflare NS + GSC TXT + cn.sarvakosa.com DNSPod delegation
  const [rootNsRes, rootTxtRes, cnNsRes] = await Promise.all([
    resolveSafe(dnsPromises, args.domain, 'NS'),
    resolveSafe(dnsPromises, args.domain, 'TXT'),
    resolveSafe(dnsPromises, args.cnHost, 'NS'),
  ]);
  const rootNsInfo = classifyNameservers(rootNsRes.records);
  const cnNsInfo = classifyNameservers(cnNsRes.records);
  const flatTxt = (rootTxtRes.records || []).map((chunks) =>
    Array.isArray(chunks) ? chunks.join('') : String(chunks)
  );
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

  const routeMatrix = [
    { id: 'cf-saas-ssr-dharani', path: '/dharani', expectStatus: 200, expectCt: /text\/html/i },
    { id: 'cf-saas-static-font', path: '/fonts/GentiumPlus-Regular.woff2', method: 'HEAD', expectStatus: 200 },
    { id: 'cf-saas-sitemap', path: '/sitemap.xml', expectStatus: 200, expectCt: /xml/i },
    { id: 'cf-saas-llms', path: '/llms.txt', expectStatus: 200, expectCt: /text\/plain/i },
    { id: 'cf-saas-sw', path: '/sw.js', expectStatus: 200, expectCt: /javascript/i },
  ];
  const matrixResults = await Promise.all(
    routeMatrix.map(async (item) => {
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
      item.id,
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
        const cnProbe = await probeChinaPreferredLive(args.cnHost);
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

  const summary = summarizeVerificationChecks(checks, args.mode);
  return {
    checkedAt: new Date().toISOString(),
    domain: args.domain,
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
    `=== Cloudflare SaaS + Preferred Domain Verification (${report.cnHost}, mode=${report.mode}) ===`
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
