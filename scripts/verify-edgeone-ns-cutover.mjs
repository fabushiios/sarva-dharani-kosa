#!/usr/bin/env node
/**
 * scripts/verify-edgeone-ns-cutover.mjs
 *
 * Automated preflight & post-cutover verifier for Route A:
 * Migrating `sarvakosa.com` authoritative DNS to Tencent Cloud EdgeOne NS mode
 * (globally unified EdgeOne -> Cloudflare Pages origin, eliminating mainland `cn.` redirect
 * and Cloudflare first-hop ECONNRESET).
 *
 * Usage:
 *   node scripts/verify-edgeone-ns-cutover.mjs --mode preflight [--edgeone-ns ns1,ns2] [--json outputs/cutover.json]
 *   node scripts/verify-edgeone-ns-cutover.mjs --mode post-cutover [--check-china] [--json outputs/cutover.json]
 */

import dns from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { certMatchesHostname } from './sync-china-carrier-dns.mjs';

const dnsPromises = dns.promises;

export const EXPECTED_SITE_TITLE_RE = /梵音宝典|Sarva-Dhāraṇī-Kośa/;
export const EXPECTED_GSC_TXT_PREFIX = 'google-site-verification=';
export const DEFAULT_ROOT_DOMAIN = 'sarvakosa.com';
export const DEFAULT_EO_ROOT_TARGET = 'sarvakosa.com.eo.dnse4.com';
export const DEFAULT_EO_WWW_TARGET = 'www.sarvakosa.com.eo.dnse4.com';
export const DEFAULT_PAGES_ORIGIN = 'sarva-dharani-kosa.pages.dev';
export const MIN_CERT_DAYS_REMAINING = 14;

export function parseCutoverArgs(argv) {
  const args = {
    mode: 'preflight',
    domain: DEFAULT_ROOT_DOMAIN,
    eoRootTarget: DEFAULT_EO_ROOT_TARGET,
    eoWwwTarget: DEFAULT_EO_WWW_TARGET,
    pagesOrigin: DEFAULT_PAGES_ORIGIN,
    edgeoneNs: [],
    checkChina: false,
    strictWww: false,
    jsonOut: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) args.mode = argv[++i];
    else if (a === '--domain' && argv[i + 1]) args.domain = argv[++i].trim().toLowerCase();
    else if (a === '--eo-root' && argv[i + 1]) args.eoRootTarget = argv[++i].trim().toLowerCase();
    else if (a === '--eo-www' && argv[i + 1]) args.eoWwwTarget = argv[++i].trim().toLowerCase();
    else if (a === '--pages-origin' && argv[i + 1]) args.pagesOrigin = argv[++i].trim().toLowerCase();
    else if (a === '--edgeone-ns' && argv[i + 1]) {
      args.edgeoneNs = argv[++i]
        .split(',')
        .map((s) => s.trim().toLowerCase().replace(/\.$/, ''))
        .filter(Boolean);
    } else if (a === '--check-china') args.checkChina = true;
    else if (a === '--strict-www') args.strictWww = true;
    else if (a === '--json' && argv[i + 1]) args.jsonOut = argv[++i];
  }
  if (args.mode !== 'preflight' && args.mode !== 'post-cutover') {
    throw new Error(`Invalid --mode "${args.mode}" (expected "preflight" or "post-cutover")`);
  }
  return args;
}

export function classifyNameservers(nsList = []) {
  const normalized = (nsList || []).map((n) => String(n).trim().toLowerCase().replace(/\.$/, '')).filter(Boolean);
  const isCloudflare = normalized.length > 0 && normalized.every((n) => n.endsWith('.ns.cloudflare.com'));
  const isEdgeOneOrDnspod =
    normalized.length > 0 &&
    normalized.some(
      (n) =>
        n.includes('dnspod') ||
        n.includes('dnsv') ||
        n.includes('edgeone') ||
        n.includes('eo.') ||
        n.includes('tencent')
    );
  return {
    nameservers: normalized,
    provider: isCloudflare ? 'cloudflare' : isEdgeOneOrDnspod ? 'edgeone-or-dnspod' : normalized.length ? 'other' : 'none',
    isCloudflare,
    isEdgeOneOrDnspod,
  };
}

export function evaluateTlsCertificate(cert, expectedHostname, nowMs = Date.now(), minDays = MIN_CERT_DAYS_REMAINING) {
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
          finish({ ok: false, connectHost, sniHostname, reason: err instanceof Error ? err.message : String(err) });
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

export function httpsProbe(connectHost, hostHeader, reqPath, { method = 'GET', accept = 'text/html,application/json', timeoutMs = 10000 } = {}) {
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
          'User-Agent': 'sarvakosa-cutover-verifier/1.0',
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
          const canonical = body.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] || null;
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
            eoCache: res.headers['eo-cache-status'] || null,
            eoLogUuid: res.headers['eo-log-uuid'] || null,
            cfCache: res.headers['cf-cache-status'] || null,
            age: res.headers.age || null,
            title,
            canonical,
            bodySnippet: body.slice(0, 200),
          });
        });
        res.on('error', (err) => finish({ ok: false, connectHost, hostHeader, path: reqPath, error: err.message }));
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
    return { ok: false, code: err?.code || 'ERR', error: err instanceof Error ? err.message : String(err), records: [] };
  }
}

async function verifyAuthoritativeNs(nsHosts, domain) {
  const results = [];
  for (const nsHost of nsHosts) {
    let ips = [];
    try {
      ips = await dnsPromises.resolve4(nsHost);
    } catch (err) {
      results.push({ nsHost, ok: false, reason: `Cannot resolve NS IPv4: ${err.message}` });
      continue;
    }
    const resolver = new dnsPromises.Resolver();
    resolver.setServers([ips[0]]);
    const [apexA, wwwA, wwwCname, txt, mx] = await Promise.all([
      resolveSafe(resolver, domain, 'A'),
      resolveSafe(resolver, `www.${domain}`, 'A'),
      resolveSafe(resolver, `www.${domain}`, 'CNAME'),
      resolveSafe(resolver, domain, 'TXT'),
      resolveSafe(resolver, domain, 'MX'),
    ]);
    const flatTxt = (txt.records || []).map((chunks) => (Array.isArray(chunks) ? chunks.join('') : String(chunks)));
    const hasGscTxt = flatTxt.some((v) => v.startsWith(EXPECTED_GSC_TXT_PREFIX));
    const hasApex = apexA.ok && apexA.records.length > 0;
    const hasWww = (wwwA.ok && wwwA.records.length > 0) || (wwwCname.ok && wwwCname.records.length > 0);
    results.push({
      nsHost,
      nsIp: ips[0],
      ok: hasApex && hasWww && hasGscTxt,
      apexA: apexA.records,
      wwwResolved: hasWww,
      hasGscTxt,
      mxCount: (mx.records || []).length,
      reason:
        hasApex && hasWww && hasGscTxt
          ? 'Authoritative NS answers apex, www, and GSC TXT'
          : `Missing records on ${nsHost}: ${[!hasApex && 'apex A', !hasWww && 'www A/CNAME', !hasGscTxt && 'GSC TXT'].filter(Boolean).join(', ')}`,
    });
  }
  return results;
}

async function probeChinaDirectApex(domain) {
  const headers = { 'Content-Type': 'application/json', 'User-Agent': 'sarvakosa-cutover-verifier/1.0' };
  if (process.env.GLOBALPING_API_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GLOBALPING_API_TOKEN}`;
  }
  const createResp = await fetch('https://api.globalping.io/v1/measurements', {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({
      type: 'http',
      target: domain,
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
          method: 'GET',
          path: '/',
          headers: { Accept: 'text/html,application/xhtml+xml' },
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
    const isEo = Boolean(h['eo-cache-status'] || h['eo-log-uuid']);
    return {
      country: p.country,
      city: p.city,
      asn: p.asn,
      status: r.statusCode ?? null,
      location: h.location || null,
      resolvedIp: r.resolvedAddress || null,
      edgeOneDetected: isEo,
      eoCache: h['eo-cache-status'] || null,
      totalMs: typeof r.timings?.total === 'number' ? Math.round(r.timings.total) : null,
      ok: r.status === 'finished' && r.statusCode === 200 && isEo && !h.location,
      error: r.status !== 'finished' ? String(r.rawOutput || r.status).slice(0, 120) : null,
    };
  });
  const cnSamples = samples.filter((s) => s.country === 'CN');
  const cnDirectOk = cnSamples.length > 0 && cnSamples.every((s) => s.ok);
  return {
    ok: cnDirectOk && samples.length >= 4,
    cnCount: cnSamples.length,
    cnPassed: cnSamples.filter((s) => s.ok).length,
    samples,
  };
}

export function summarizeCutoverChecks(checks, mode) {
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

  // 1. Current public DNS snapshot
  const [nsRes, txtRes, mxRes] = await Promise.all([
    resolveSafe(dnsPromises, args.domain, 'NS'),
    resolveSafe(dnsPromises, args.domain, 'TXT'),
    resolveSafe(dnsPromises, args.domain, 'MX'),
  ]);
  const nsInfo = classifyNameservers(nsRes.records);
  const flatTxt = (txtRes.records || []).map((chunks) => (Array.isArray(chunks) ? chunks.join('') : String(chunks)));
  const hasGscTxt = flatTxt.some((v) => v.startsWith(EXPECTED_GSC_TXT_PREFIX));
  const usesCfEmail = (mxRes.records || []).some((m) => String(m.exchange || '').toLowerCase().includes('mx.cloudflare.net'));

  if (args.mode === 'preflight') {
    addCheck(
      'public-dns-snapshot',
      'blocker',
      nsInfo.nameservers.length >= 2 && hasGscTxt,
      `Public NS=${nsInfo.nameservers.join(', ')} (${nsInfo.provider}); GSC TXT=${hasGscTxt ? 'present' : 'MISSING'}`,
      { nsInfo, mxRecords: mxRes.records, hasGscTxt, usesCfEmail }
    );
    addCheck(
      'email-routing-migration-notice',
      'warning',
      !usesCfEmail,
      usesCfEmail
        ? 'Cloudflare Email Routing MX records detected: migrate or retire @sarvakosa.com mail before flipping root NS off Cloudflare'
        : 'No Cloudflare Email Routing MX dependency detected',
      { mxRecords: mxRes.records }
    );
  } else {
    addCheck(
      'public-ns-migrated',
      'blocker',
      !nsInfo.isCloudflare && nsInfo.nameservers.length >= 2,
      !nsInfo.isCloudflare
        ? `Public NS migrated to ${nsInfo.nameservers.join(', ')} (${nsInfo.provider})`
        : `Public NS still points to Cloudflare (${nsInfo.nameservers.join(', ')})`,
      { nsInfo }
    );
    addCheck(
      'public-gsc-txt-preserved',
      'blocker',
      hasGscTxt,
      hasGscTxt ? 'Google Search Console TXT verification preserved' : 'Missing google-site-verification TXT after NS switch',
      { txtRecords: flatTxt }
    );
  }

  // 2. EdgeOne root TLS & full functional route matrix
  const rootConnect = args.mode === 'post-cutover' ? args.domain : args.eoRootTarget;
  const rootTls = await inspectTls(rootConnect, args.domain);
  addCheck('edgeone-root-tls', 'blocker', rootTls.ok, rootTls.reason, rootTls);

  const rootHome = await httpsProbe(rootConnect, args.domain, '/', { method: 'GET' });
  const rootHomeOk =
    rootHome.ok &&
    rootHome.status === 200 &&
    /text\/html/i.test(rootHome.contentType) &&
    EXPECTED_SITE_TITLE_RE.test(rootHome.title) &&
    Boolean(rootHome.eoCache || rootHome.eoLogUuid);
  addCheck(
    'edgeone-root-home',
    'blocker',
    rootHomeOk,
    rootHomeOk
      ? `EdgeOne ${rootConnect} serves https://${args.domain}/ HTTP 200 (eo-cache=${rootHome.eoCache}, ${rootHome.elapsedMs}ms)`
      : `EdgeOne root check failed: status=${rootHome.status ?? 'ERR'}, eoCache=${rootHome.eoCache}, error=${rootHome.error || 'mismatch'}`,
    rootHome
  );

  const routeMatrix = [
    { id: 'edgeone-root-probe-json', path: '/edge-probe.json', expectStatus: 200, expectCt: /json/i },
    { id: 'edgeone-root-ssr-dharani', path: '/dharani', expectStatus: 200, expectCt: /text\/html/i },
    { id: 'edgeone-root-static-font', path: '/fonts/GentiumPlus-Regular.woff2', method: 'HEAD', expectStatus: 200 },
    { id: 'edgeone-root-sitemap', path: '/sitemap.xml', expectStatus: 200, expectCt: /xml/i },
    { id: 'edgeone-root-llms', path: '/llms.txt', expectStatus: 200, expectCt: /text\/plain/i },
    { id: 'edgeone-root-sw', path: '/sw.js', expectStatus: 200, expectCt: /javascript/i },
  ];
  const matrixResults = await Promise.all(
    routeMatrix.map(async (item) => {
      const res = await httpsProbe(rootConnect, args.domain, item.path, { method: item.method || 'GET' });
      const ok =
        res.ok &&
        res.status === item.expectStatus &&
        (!item.expectCt || item.expectCt.test(res.contentType)) &&
        Boolean(res.eoCache || res.eoLogUuid);
      return { item, res, ok };
    })
  );
  for (const { item, res, ok } of matrixResults) {
    addCheck(
      item.id,
      'blocker',
      ok,
      ok
        ? `${item.path} HTTP ${res.status} via EdgeOne (eo-cache=${res.eoCache}, ${res.elapsedMs}ms)`
        : `${item.path} failed via ${rootConnect}: status=${res.status ?? 'ERR'} eoCache=${res.eoCache} err=${res.error || ''}`,
      res
    );
  }

  // API proxy check (HF Space may cold-start briefly, so 503 is warning while 404/TLS/EO error is blocker)
  const apiRes = await httpsProbe(rootConnect, args.domain, '/api/health', { accept: 'application/json' });
  const apiEo = Boolean(apiRes.eoCache || apiRes.eoLogUuid);
  addCheck(
    'edgeone-root-api-proxy',
    apiRes.status === 503 && apiEo ? 'warning' : 'blocker',
    apiRes.ok && apiRes.status === 200 && apiEo,
    apiRes.ok && apiRes.status === 200 && apiEo
      ? `/api/health HTTP 200 via EdgeOne (${apiRes.elapsedMs}ms)`
      : `/api/health returned HTTP ${apiRes.status ?? 'ERR'} via ${rootConnect} (eo=${apiEo}; 503 indicates HF Space waking up)`,
    apiRes
  );

  // 3. Origin-Host independence check: `sarva-dharani-kosa.pages.dev` works with its own Host header
  //    so EdgeOne will NOT break after Cloudflare purges the moved apex zone 7-28 days post-cutover.
  const pagesOriginRes = await httpsProbe(args.pagesOrigin, args.pagesOrigin, '/', { method: 'GET' });
  const pagesOriginOk =
    pagesOriginRes.ok &&
    pagesOriginRes.status === 200 &&
    EXPECTED_SITE_TITLE_RE.test(pagesOriginRes.title) &&
    pagesOriginRes.canonical === `https://${args.domain}/`;
  addCheck(
    'pages-origin-host-independence',
    'blocker',
    pagesOriginOk,
    pagesOriginOk
      ? `${args.pagesOrigin} serves 200 HTML with canonical https://${args.domain}/ using Host: ${args.pagesOrigin} (safe Origin Host for EdgeOne)`
      : `Pages origin independence check failed on ${args.pagesOrigin}: status=${pagesOriginRes.status ?? 'ERR'} canonical=${pagesOriginRes.canonical}`,
    pagesOriginRes
  );

  // 4. www.sarvakosa.com readiness on EdgeOne (prevents NXDOMAIN/TLS breakage for www visitors after NS cutover!)
  const wwwConnect = args.mode === 'post-cutover' ? `www.${args.domain}` : args.eoWwwTarget;
  const wwwTls = await inspectTls(wwwConnect, `www.${args.domain}`);
  const wwwRes = wwwTls.ok ? await httpsProbe(wwwConnect, `www.${args.domain}`, '/', { method: 'GET' }) : null;
  const wwwRedirectOk =
    wwwTls.ok &&
    Boolean(wwwRes?.ok) &&
    (wwwRes.status === 301 || wwwRes.status === 308) &&
    String(wwwRes.location || '').replace(/\/?$/, '/') === `https://${args.domain}/` &&
    Boolean(wwwRes.eoCache || wwwRes.eoLogUuid);
  const wwwSeverity = args.mode === 'post-cutover' || args.strictWww ? 'blocker' : 'warning';
  addCheck(
    'edgeone-www-canonical-redirect',
    wwwSeverity,
    wwwRedirectOk,
    wwwRedirectOk
      ? `EdgeOne ${wwwConnect} serves trusted TLS + ${wwwRes.status} -> ${wwwRes.location}`
      : `www.${args.domain} is NOT yet configured on EdgeOne (${wwwConnect}: ${wwwTls.ok ? `HTTP ${wwwRes?.status} loc=${wwwRes?.location}` : wwwTls.reason}). Add www.${args.domain} + 301->https://${args.domain}/ in EdgeOne before flipping NS!`,
    { wwwTls, wwwRes }
  );

  // 5. Optional direct authoritative NS preflight against EdgeOne assigned NS servers
  if (args.edgeoneNs.length > 0) {
    const nsChecks = await verifyAuthoritativeNs(args.edgeoneNs, args.domain);
    const allOk = nsChecks.length > 0 && nsChecks.every((n) => n.ok);
    addCheck(
      'edgeone-assigned-ns-records',
      'blocker',
      allOk,
      allOk
        ? `All ${nsChecks.length} EdgeOne assigned NS answer apex, www, and GSC TXT`
        : nsChecks.map((n) => `${n.nsHost}: ${n.reason}`).join('; '),
      { nsChecks }
    );
  }

  // 6. Post-cutover cn.sarvakosa.com continuity + optional Mainland China direct Globalping check
  if (args.mode === 'post-cutover') {
    const cnRes = await httpsProbe(`cn.${args.domain}`, `cn.${args.domain}`, '/', { method: 'GET' });
    const cnOk =
      cnRes.ok &&
      ((cnRes.status === 200 && EXPECTED_SITE_TITLE_RE.test(cnRes.title)) ||
        ((cnRes.status === 301 || cnRes.status === 308) &&
          String(cnRes.location || '').startsWith(`https://${args.domain}`)));
    addCheck(
      'cn-subdomain-continuity',
      'blocker',
      cnOk,
      cnOk
        ? `cn.${args.domain} responds cleanly (HTTP ${cnRes.status}${cnRes.location ? ` -> ${cnRes.location}` : ''})`
        : `cn.${args.domain} broken: status=${cnRes.status ?? 'ERR'} err=${cnRes.error || ''}`,
      cnRes
    );

    if (args.checkChina) {
      try {
        const cnProbe = await probeChinaDirectApex(args.domain);
        addCheck(
          'china-direct-apex-no-redirect',
          'blocker',
          cnProbe.ok,
          cnProbe.ok
            ? `Mainland China probes hit https://${args.domain}/ directly via EdgeOne (${cnProbe.cnPassed}/${cnProbe.cnCount} HTTP 200, zero 302 redirect)`
            : `Mainland China apex probe incomplete/failed (${cnProbe.cnPassed}/${cnProbe.cnCount} direct EdgeOne 200)`,
          cnProbe
        );
      } catch (err) {
        addCheck('china-direct-apex-no-redirect', 'warning', false, `Globalping probe error: ${err.message}`);
      }
    }
  }

  const summary = summarizeCutoverChecks(checks, args.mode);
  return {
    checkedAt: new Date().toISOString(),
    domain: args.domain,
    mode: args.mode,
    summary,
    checks,
  };
}

async function main() {
  const args = parseCutoverArgs(process.argv.slice(2));
  const report = await runVerification(args);

  console.log(`=== EdgeOne NS Cutover Verification (${report.domain}, mode=${report.mode}) ===`);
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
    console.error('❌ [verify-edgeone-ns-cutover] Failed:', err);
    process.exit(1);
  });
}
