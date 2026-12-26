#!/usr/bin/env node
// Domestic DNSPod carrier scheduler supporting both:
//   - `cn-subdomain`: CNAME/A records on `cn.sarvakosa.com` (Cloudflare SaaS preferred domains)
//   - `apex-hybrid`: Root `@` A-only records on `sarvakosa.com` (compatible with root MX/TXT on DNSPod Free)
//     combining AxisNow Edge mainland EIPs + automatic failover to verified Cloudflare Parent-Zone SaaS IPs,
//     with `默认` (Overseas) always pinned to Cloudflare Parent-Zone SaaS.
// Apply requires fresh healthy per-carrier evidence (>=3 samples, >=95% success), trusted TLS for exact
// hostname SNI, HTTP 200 HTML title verification, and `cf-ray` on Cloudflare candidates.
import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import https from 'node:https';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_CN_HOST,
  DEFAULT_FALLBACK_TARGET,
  DEFAULT_ROOT_DOMAIN,
  FALLBACK_CANDIDATE_ID,
  buildPreferredCandidatePool,
  isIpv4Address,
  normalizeTargetHost,
  resolveHybridConfigFromEnv,
} from './lib/cf-preferred-domains.mjs';

export const DNSPOD_CARRIER_LINE_MAP = {
  CT: 'China Telecom',
  CU: 'China Unicom',
  CMCC: 'China Mobile',
};

export const DNSPOD_DOMESTIC_LINE_MAP = {
  CT: '电信',
  CU: '联通',
  CMCC: '移动',
};

export function parseIpv4List(raw) {
  if (!raw || !String(raw).trim()) return [];
  const out = [];
  const seen = new Set();
  for (const part of String(raw).split(/[\s,;]+/)) {
    const ip = part.trim();
    if (ip && isIpv4Address(ip) && !seen.has(ip)) {
      seen.add(ip);
      out.push(ip);
    }
  }
  return out;
}

export function buildDefaultTargetMap(options = {}) {
  const pool = buildPreferredCandidatePool({
    preferredEnv: options.preferredEnv || '',
    fallbackTarget: options.fallbackTarget || DEFAULT_FALLBACK_TARGET,
    cnHost: options.cnHost || DEFAULT_CN_HOST,
    requestHost: options.requestHost || '',
    carrierOverrides: options.carrierOverrides || {},
    axisnowEnv: options.axisnowEnv || '',
    axisnowCarrierOverrides: options.axisnowCarrierOverrides || {},
    includeDefaultsWhenUnset: options.includeDefaultsWhenUnset !== false,
  });
  const map = {};
  for (const item of pool) {
    map[item.id] = {
      recordType: item.recordType,
      value: item.target,
      probeConnectHost: item.connectHost,
      role: item.role,
      provider: item.provider,
      requireCloudflareRay: item.requireCloudflareRay,
    };
  }
  return map;
}

export const DEFAULT_TARGET_MAP = buildDefaultTargetMap();

export function buildTargetMapFromManifestAndEnv(manifest, env = process.env) {
  const hybrid = resolveHybridConfigFromEnv(env);
  const fallbackTarget = normalizeTargetHost(env.CF_FALLBACK_TARGET || hybrid.fallbackTarget || DEFAULT_FALLBACK_TARGET);
  const targetMap = buildDefaultTargetMap({
    preferredEnv: env.CF_PREFERRED_DOMAINS || '',
    fallbackTarget,
    requestHost: env.REQUEST_HOST || env.CF_CN_HOST || manifest?.requestHost || hybrid.requestHost,
    axisnowEnv: hybrid.axisnowEnv,
    axisnowCarrierOverrides: hybrid.axisnowCarrierOverrides,
    carrierOverrides: hybrid.carrierOverrides,
    includeDefaultsWhenUnset: true,
  });

  if (Array.isArray(manifest?.origins)) {
    for (const o of manifest.origins) {
      if (!o?.id) continue;
      const rawVal = o.target || o.connectHost || o.host;
      if (!rawVal) continue;
      const val = normalizeTargetHost(rawVal);
      if (!val) continue;
      const provider =
        o.provider ||
        (o.role === 'edge'
          ? 'axisnow-edge'
          : o.id === FALLBACK_CANDIDATE_ID
            ? 'cloudflare-saas-fallback'
            : 'cloudflare-preferred');
      const requireCloudflareRay =
        typeof o.requireCloudflareRay === 'boolean'
          ? o.requireCloudflareRay
          : provider !== 'axisnow-edge';
      targetMap[o.id] = {
        recordType: o.recordType || (isIpv4Address(val) ? 'A' : 'CNAME'),
        value: val,
        probeConnectHost: val,
        role: o.role || (o.id === FALLBACK_CANDIDATE_ID ? 'fallback' : 'preferred'),
        provider,
        requireCloudflareRay,
      };
    }
  }

  // Always guarantee the fallback origin ID reflects CF_FALLBACK_TARGET if explicitly set.
  if (env.CF_FALLBACK_TARGET) {
    targetMap[FALLBACK_CANDIDATE_ID] = {
      recordType: isIpv4Address(fallbackTarget) ? 'A' : 'CNAME',
      value: fallbackTarget,
      probeConnectHost: fallbackTarget,
      role: 'fallback',
      provider: 'cloudflare-saas-fallback',
      requireCloudflareRay: true,
    };
  }

  return targetMap;
}

export function certMatchesHostname(cert, expectedHostname) {
  if (!cert || !expectedHostname) return false;
  const target = expectedHostname.trim().toLowerCase().replace(/\.$/, '');
  const names = [];
  if (typeof cert.subjectaltname === 'string') {
    for (const part of cert.subjectaltname.split(',')) {
      const m = part.trim().match(/^DNS:(.+)$/i);
      if (m) names.push(m[1].trim().toLowerCase());
    }
  }
  if (cert.subject && typeof cert.subject.CN === 'string') {
    names.push(cert.subject.CN.trim().toLowerCase());
  }
  for (const pattern of names) {
    if (pattern === target) return true;
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(2);
      const idx = target.indexOf('.');
      if (idx > 0 && target.slice(idx + 1) === suffix) return true;
    }
  }
  return false;
}

export function verifyTlsCertForHostname(connectHost, expectedHostname, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
    };

    const socket = tls.connect(
      {
        host: connectHost,
        port: 443,
        servername: expectedHostname,
        rejectUnauthorized: true,
        timeout: timeoutMs,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate(false);
          const matched = socket.authorized && certMatchesHostname(cert, expectedHostname);
          const san = cert?.subjectaltname || cert?.subject?.CN || 'unknown';
          socket.end();
          finish({ ok: matched, san, reason: matched ? 'TLS SNI verified' : `Certificate SAN mismatch (${san})` });
        } catch (err) {
          socket.destroy();
          finish({ ok: false, san: '', reason: err instanceof Error ? err.message : 'TLS inspect failed' });
        }
      }
    );

    socket.on('timeout', () => {
      socket.destroy();
      finish({ ok: false, san: '', reason: 'TLS handshake timeout' });
    });

    socket.on('error', (err) => {
      socket.destroy();
      finish({ ok: false, san: '', reason: err.message || 'TLS connection error' });
    });
  });
}

export function verifyHttpsContent(
  connectHost,
  expectedHostname,
  timeoutMs = 10000,
  { requireCloudflareRay = true } = {}
) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    const req = https.request(
      {
        hostname: connectHost,
        servername: expectedHostname,
        port: 443,
        path: '/',
        method: 'GET',
        rejectUnauthorized: true,
        headers: {
          Host: expectedHostname,
          Accept: 'text/html',
          'User-Agent': 'sarvakosa-dns-verifier/2.1',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const cfRay = String(res.headers['cf-ray'] || '').trim();
        const edgeMode = String(res.headers['x-sarva-edge-mode'] || '').trim();
        const location = res.headers.location ? String(res.headers.location) : '';
        if (res.statusCode >= 300 && res.statusCode < 400) {
          res.resume();
          finish({
            ok: false,
            reason: `Unexpected HTTP ${res.statusCode} redirect${location ? ` -> ${location}` : ''} (possible hijack or misconfig)`,
          });
          return;
        }
        const validResponse =
          res.statusCode === 200 && String(res.headers['content-type'] || '').includes('text/html');
        if (!validResponse) {
          res.resume();
          finish({ ok: false, reason: `Unexpected content response: ${res.statusCode}` });
          return;
        }
        if (requireCloudflareRay && !cfRay) {
          res.resume();
          finish({ ok: false, reason: 'Missing cf-ray header (non-Cloudflare edge response)' });
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (/<title[^>]*>[^<]*(?:梵音宝典|Sarva-Dhāraṇī-Kośa)/i.test(body)) {
            const pop = cfRay.includes('-') ? cfRay.split('-').pop() : '';
            const label = cfRay ? `Cloudflare HTTPS content verified${pop ? ` (CF POP ${pop})` : ''}` : 'AxisNow Edge HTTPS content verified';
            finish({
              ok: true,
              cfRay,
              pop,
              edgeMode,
              reason: `Exact-host ${label}`,
            });
            req.destroy();
          } else if (body.length > 65536) {
            finish({ ok: false, reason: 'Expected site title missing' });
            req.destroy();
          }
        });
        res.on('end', () => finish({ ok: false, reason: 'Expected site title missing' }));
        res.on('error', (e) => finish({ ok: false, reason: e.message }));
      }
    );
    req.on('timeout', () => {
      finish({ ok: false, reason: 'HTTPS content verification timed out' });
      req.destroy();
    });
    req.on('error', (e) => finish({ ok: false, reason: e.message }));
    req.end();
  });
}

export function buildCarrierDnsPlan(manifest, options = {}) {
  const domain = String(options.domain || DEFAULT_CN_HOST).trim().toLowerCase();
  const subdomain = String(options.subdomain || '@').trim();
  const ttl = Math.max(600, Math.min(3600, Number(options.ttl) || 600));
  const apexAOnly =
    typeof options.apexAOnly === 'boolean'
      ? options.apexAOnly
      : domain === DEFAULT_ROOT_DOMAIN && (subdomain === '@' || subdomain === '');
  const maxARecords = Math.max(1, Math.min(4, Number(options.maxARecords) || (apexAOnly ? 2 : 1)));
  const targetMap = {
    ...DEFAULT_TARGET_MAP,
    ...(options.targetMap || {}),
  };
  const fallbackOriginId =
    options.fallbackOriginId || manifest?.fallbackOriginId || FALLBACK_CANDIDATE_ID;
  const fallbackTarget = targetMap[fallbackOriginId] || targetMap[FALLBACK_CANDIDATE_ID] || {
    recordType: 'CNAME',
    value: DEFAULT_FALLBACK_TARGET,
    probeConnectHost: DEFAULT_FALLBACK_TARGET,
    provider: 'cloudflare-saas-fallback',
    requireCloudflareRay: true,
  };

  const fullHostname = subdomain === '@' || subdomain === '' ? domain : `${subdomain}.${domain}`;
  const carriers = manifest?.carriers || {};
  const lineMap = options.domestic ? DNSPOD_DOMESTIC_LINE_MAP : DNSPOD_CARRIER_LINE_MAP;
  const records = [];

  for (const [carrierId, recordLine] of Object.entries(lineMap)) {
    const decision = carriers[carrierId];
    const rawChain = [
      decision?.recommendedOriginId,
      ...(Array.isArray(decision?.rankedOriginIds) ? decision.rankedOriginIds : []),
      decision?.fallbackOriginId,
      fallbackOriginId,
    ].filter(Boolean);

    const seen = new Set();
    const candidateChain = [];
    for (const oid of rawChain) {
      if (seen.has(oid) || !targetMap[oid]) continue;
      seen.add(oid);
      const t = targetMap[oid];
      const recType = t.recordType || (isIpv4Address(t.value) ? 'A' : 'CNAME');
      const provider =
        t.provider ||
        (t.role === 'edge'
          ? 'axisnow-edge'
          : oid === fallbackOriginId
            ? 'cloudflare-saas-fallback'
            : 'cloudflare-preferred');
      candidateChain.push({
        originId: oid,
        recordType: recType,
        value: t.value,
        probeConnectHost: t.probeConnectHost || t.value,
        provider,
        requireCloudflareRay:
          typeof t.requireCloudflareRay === 'boolean'
            ? t.requireCloudflareRay
            : provider !== 'axisnow-edge',
      });
    }
    if (candidateChain.length === 0) {
      candidateChain.push({
        originId: fallbackOriginId,
        recordType: fallbackTarget.recordType || (isIpv4Address(fallbackTarget.value) ? 'A' : 'CNAME'),
        value: fallbackTarget.value,
        probeConnectHost: fallbackTarget.probeConnectHost || fallbackTarget.value,
        provider: fallbackTarget.provider || 'cloudflare-saas-fallback',
        requireCloudflareRay: fallbackTarget.requireCloudflareRay !== false,
      });
    }

    const chosen = candidateChain[0];
    const fallbackCandidate = candidateChain[1]?.originId || fallbackOriginId;

    records.push({
      carrierId,
      recordLine,
      subdomain: subdomain || '@',
      fullHostname,
      originId: chosen.originId,
      fallbackOriginId: fallbackCandidate,
      candidateChain,
      recordType: chosen.recordType,
      value: chosen.value,
      probeConnectHost: chosen.probeConnectHost,
      provider: chosen.provider,
      requireCloudflareRay: chosen.requireCloudflareRay,
      ttl,
      reason: decision?.reason || 'default Cloudflare SaaS fallback rule',
    });
  }

  // Always maintain a '默认' (Default) record pointing to the official Cloudflare SaaS fallback
  // origin so overseas and unlisted resolvers stay on Cloudflare global Anycast.
  const defaultRecType =
    fallbackTarget.recordType || (isIpv4Address(fallbackTarget.value) ? 'A' : 'CNAME');
  records.push({
    carrierId: 'DEFAULT',
    recordLine: options.domestic ? '默认' : 'Default',
    subdomain: subdomain || '@',
    fullHostname,
    originId: fallbackOriginId,
    fallbackOriginId: fallbackOriginId,
    candidateChain: [
      {
        originId: fallbackOriginId,
        recordType: defaultRecType,
        value: fallbackTarget.value,
        probeConnectHost: fallbackTarget.probeConnectHost || fallbackTarget.value,
        provider: fallbackTarget.provider || 'cloudflare-saas-fallback',
        requireCloudflareRay: fallbackTarget.requireCloudflareRay !== false,
      },
    ],
    recordType: defaultRecType,
    value: fallbackTarget.value,
    probeConnectHost: fallbackTarget.probeConnectHost || fallbackTarget.value,
    provider: fallbackTarget.provider || 'cloudflare-saas-fallback',
    requireCloudflareRay: fallbackTarget.requireCloudflareRay !== false,
    ttl,
    reason: 'Official Cloudflare SaaS fallback origin for overseas & unlisted resolvers',
  });

  return {
    domain,
    subdomain: subdomain || '@',
    fullHostname,
    ttl,
    apexAOnly,
    maxARecords,
    fallbackOriginId,
    generatedAt: manifest?.generatedAt || new Date().toISOString(),
    records,
  };
}

/**
 * Filter a carrier's candidate chain to candidates that have fresh, healthy probe evidence
 * (sampleCount >= minSamples and successRate >= minSuccessRate).
 */
export function selectHealthyMeasuredCandidates(
  carrierDecision,
  candidateChain,
  { minSamples = 3, minSuccessRate = 0.95 } = {}
) {
  const metrics = carrierDecision?.metrics || {};
  return (candidateChain || []).filter((cand) => {
    const m = metrics[cand.originId];
    return (
      m &&
      typeof m.sampleCount === 'number' &&
      m.sampleCount >= minSamples &&
      typeof m.successRate === 'number' &&
      m.successRate >= minSuccessRate
    );
  });
}

/**
 * Materialize concrete IPv4 candidates for a candidate entry when writing root `@` A-only records
 * (required on DNSPod Free so `@` coexists with MX and TXT records).
 * Preference order:
 *   1. Direct IPv4 target (e.g., AxisNow Edge EIP)
 *   2. Explicit fallbackIps override (when originId === cf_fallback)
 *   3. Carrier-optimal healthy IPv4s measured by Globalping for this carrier & origin
 *   4. Live DNS A lookup of candidate hostname
 */
export async function resolveCandidateIpv4Pool(
  candidate,
  { carrierDecision = null, fallbackIps = [], resolve4Impl = (h) => dns.promises.resolve4(h) } = {}
) {
  const out = [];
  const pushIp = (ip) => {
    const clean = String(ip || '').trim();
    if (clean && isIpv4Address(clean) && !out.includes(clean)) {
      out.push(clean);
    }
  };

  if (isIpv4Address(candidate.value)) {
    pushIp(candidate.value);
    return out;
  }

  if (candidate.originId === FALLBACK_CANDIDATE_ID && Array.isArray(fallbackIps)) {
    for (const ip of fallbackIps) pushIp(ip);
  }

  const measuredIps = carrierDecision?.metrics?.[candidate.originId]?.healthyIps;
  if (Array.isArray(measuredIps)) {
    for (const ip of measuredIps) pushIp(ip);
  }

  try {
    const liveIps = await resolve4Impl(candidate.value);
    if (Array.isArray(liveIps)) {
      for (const ip of liveIps) pushIp(ip);
    }
  } catch {
    // Ignore live DNS lookup failure; caller will fall down candidate chain if out is empty.
  }

  return out;
}

/**
 * Compute safe, zero-downtime DNSPod record mutations for a single (subdomain, recordLine).
 * - Never touches MX, TXT, NS, CAA, or other lines.
 * - In `apexAOnly` mode, strictly refuses any non-A desired record to protect root MX/TXT.
 * - Caller executes: toModify -> toCreate -> toDelete (zero-downtime overlap).
 */
export function planDnspodLineMutations(
  existingRecords,
  desiredRecords,
  { subdomain = '@', recordLine, ttl = 600, apexAOnly = false } = {}
) {
  const normalizedDesired = (desiredRecords || []).map((rec) => {
    const type = String(rec.recordType || (isIpv4Address(rec.value) ? 'A' : 'CNAME')).toUpperCase();
    if (apexAOnly && type !== 'A') {
      throw new Error(
        `Refusing non-A record (${type} ${rec.value}) on ${subdomain} [${recordLine}] in apex-a-only mode (protects root MX/TXT)`
      );
    }
    const rawVal = String(rec.value || '').trim();
    const normVal = type === 'CNAME' && !rawVal.endsWith('.') ? `${rawVal}.` : rawVal;
    return { recordType: type, value: rawVal, normVal };
  });

  const existingLine = (existingRecords || []).filter(
    (r) =>
      r.Name === subdomain &&
      r.Line === recordLine &&
      (apexAOnly ? r.Type === 'A' : r.Type === 'A' || r.Type === 'CNAME')
  );

  const unchanged = [];
  const unmatchedExisting = [];
  const remainingDesired = [...normalizedDesired];

  for (const ex of existingLine) {
    const exNorm =
      ex.Type === 'CNAME' && !String(ex.Value).endsWith('.') ? `${ex.Value}.` : String(ex.Value);
    const idx = remainingDesired.findIndex(
      (d) => d.recordType === ex.Type && d.normVal === exNorm && Number(ex.TTL) === ttl
    );
    if (idx >= 0) {
      unchanged.push({ existing: ex, desired: remainingDesired[idx] });
      remainingDesired.splice(idx, 1);
    } else {
      unmatchedExisting.push(ex);
    }
  }

  const toModify = [];
  const toCreate = [];
  const toDelete = [];

  for (const desired of remainingDesired) {
    if (unmatchedExisting.length > 0) {
      const slot = unmatchedExisting.shift();
      toModify.push({ existing: slot, desired });
    } else {
      toCreate.push({ desired });
    }
  }

  for (const stale of unmatchedExisting) {
    toDelete.push({ existing: stale });
  }

  return { unchanged, toModify, toCreate, toDelete };
}

/**
 * Official Tencent Cloud API v3 (TC3-HMAC-SHA256) signature builder for DNSPod.
 */
export function buildTc3AuthorizationHeader({
  secretId,
  secretKey,
  service = 'dnspod',
  host = 'dnspod.tencentcloudapi.com',
  action,
  payload,
  timestampSec,
}) {
  const ts = Number.isFinite(timestampSec) ? Math.floor(timestampSec) : Math.floor(Date.now() / 1000);
  const date = new Date(ts * 1000).toISOString().slice(0, 10);
  const hashedPayload = crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`;
  const signedHeaders = 'content-type;host;x-tc-action';
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, hashedPayload].join('\n');

  const credentialScope = `${date}/${service}/tc3_request`;
  const hashedCanonical = crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex');
  const stringToSign = ['TC3-HMAC-SHA256', String(ts), credentialScope, hashedCanonical].join('\n');

  const kDate = crypto.createHmac('sha256', `TC3${secretKey}`).update(date).digest();
  const kService = crypto.createHmac('sha256', kDate).update(service).digest();
  const kSigning = crypto.createHmac('sha256', kService).update('tc3_request').digest();
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    timestamp: String(ts),
    date,
  };
}

export async function callDnspodApi(action, params, credentials) {
  const host =
    process.env.DNSPOD_API_REGION === 'domestic'
      ? 'dnspod.tencentcloudapi.com'
      : 'dnspod.intl.tencentcloudapi.com';
  const payload = JSON.stringify(params);
  const { authorization, timestamp } = buildTc3AuthorizationHeader({
    secretId: credentials.secretId,
    secretKey: credentials.secretKey,
    service: 'dnspod',
    host,
    action,
    payload,
  });

  const resp = await fetch(`https://${host}/`, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json; charset=utf-8',
      Host: host,
      'X-TC-Action': action,
      'X-TC-Version': '2021-03-23',
      'X-TC-Timestamp': timestamp,
    },
    body: payload,
  });
  const data = await resp.json();
  if (!resp.ok || data?.Response?.Error) {
    const err = data?.Response?.Error;
    throw new Error(`DNSPod ${action} failed: ${err ? `${err.Code}: ${err.Message}` : `HTTP ${resp.status}`}`);
  }
  return data.Response;
}

function parseCliArgs(argv, env = process.env) {
  const hybrid = resolveHybridConfigFromEnv(env);
  const args = {
    input: 'outputs/routing.json',
    domain: hybrid.domain,
    subdomain: env.DNS_SUBDOMAIN || '@',
    ttl: Number(env.DNS_TTL || 600),
    apexAOnly: hybrid.apexAOnly,
    maxARecords: hybrid.maxARecords,
    fallbackIps: parseIpv4List(hybrid.fallbackIpsEnv),
    apply: false,
    skipTlsCheck: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) args.input = argv[++i];
    else if (a === '--domain' && argv[i + 1]) args.domain = argv[++i].trim().toLowerCase();
    else if (a === '--subdomain' && argv[i + 1]) args.subdomain = argv[++i].trim();
    else if (a === '--ttl' && argv[i + 1]) args.ttl = Number(argv[++i]);
    else if (a === '--apex-a-only') args.apexAOnly = true;
    else if (a === '--no-apex-a-only') args.apexAOnly = false;
    else if (a === '--max-a-records' && argv[i + 1]) args.maxARecords = Math.max(1, Math.min(4, Number(argv[++i])));
    else if (a === '--apply') args.apply = true;
    else if (a === '--dry-run') args.apply = false;
    else if (a === '--skip-tls-check') throw new Error('TLS verification cannot be bypassed');
  }
  if (args.domain === DEFAULT_ROOT_DOMAIN && (args.subdomain === '@' || args.subdomain === '')) {
    args.apexAOnly = true;
  }
  return args;
}

async function verifyTargetEndpoint(connectHost, fullHostname, { requireCloudflareRay = true } = {}, cache) {
  const key = `${connectHost}|${fullHostname}|${requireCloudflareRay ? 'cf' : 'edge'}`;
  if (cache.has(key)) return cache.get(key);
  let status = await verifyTlsCertForHostname(connectHost, fullHostname);
  if (status.ok) {
    status = await verifyHttpsContent(connectHost, fullHostname, 10000, {
      requireCloudflareRay,
    });
  }
  cache.set(key, status);
  return status;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2), process.env);
  if (!fs.existsSync(args.input)) {
    console.error(`❌ Routing manifest not found: ${args.input}`);
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(args.input, 'utf8'));
  const targetMap = buildTargetMapFromManifestAndEnv(manifest, process.env);

  const plan = buildCarrierDnsPlan(manifest, {
    domain: args.domain,
    subdomain: args.subdomain,
    ttl: args.ttl,
    apexAOnly: args.apexAOnly,
    maxARecords: args.maxARecords,
    targetMap,
    domestic: process.env.DNSPOD_API_REGION === 'domestic',
  });

  if (args.apply) {
    const age = Date.now() - Date.parse(manifest.generatedAt);
    if (!Number.isFinite(age) || age < -60000 || age > 3600000) {
      throw new Error('Refusing stale routing evidence');
    }
  }

  console.log(
    `=== 三网分线路动态 DNS 调度计划 (${plan.fullHostname}, TTL=${plan.ttl}s, apexAOnly=${plan.apexAOnly}, maxA=${plan.maxARecords}, mode=${args.apply ? 'APPLY' : 'DRY-RUN'}) ===`
  );

  let preloadedExisting = null;
  if (args.apply) {
    const secretId = process.env.TENCENTCLOUD_SECRET_ID || '';
    const secretKey = process.env.TENCENTCLOUD_SECRET_KEY || '';
    if (!secretId || !secretKey) {
      console.error('❌ Missing TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY for --apply mode.');
      process.exit(1);
    }
    const listResp = await callDnspodApi(
      'DescribeRecordList',
      { Domain: plan.domain, Subdomain: plan.subdomain, Limit: 3000 },
      { secretId, secretKey }
    );
    preloadedExisting = Array.isArray(listResp.RecordList) ? listResp.RecordList : [];
  }

  const verificationCache = new Map();
  const activeRecords = [];
  let blockedCount = 0;

  for (const rec of plan.records) {
    const carrierDecision = rec.carrierId === 'DEFAULT' ? manifest.carriers?.OVERSEAS : manifest.carriers?.[rec.carrierId];
    let candidatesToCheck = rec.candidateChain;
    if (args.apply && rec.carrierId !== 'DEFAULT') {
      candidatesToCheck = selectHealthyMeasuredCandidates(carrierDecision, rec.candidateChain, {
        minSamples: 3,
        minSuccessRate: 0.95,
      });
      if (candidatesToCheck.length === 0 && Array.isArray(preloadedExisting)) {
        const lineHasEnabled = preloadedExisting.some(
          (e) =>
            e.Name === plan.subdomain &&
            e.Line === rec.recordLine &&
            e.Status === 'ENABLE' &&
            (plan.apexAOnly ? e.Type === 'A' : e.Type === 'A' || e.Type === 'CNAME')
        );
        if (!lineHasEnabled) {
          candidatesToCheck = selectHealthyMeasuredCandidates(carrierDecision, rec.candidateChain, {
            minSamples: 1,
            minSuccessRate: 0.95,
          });
          if (candidatesToCheck.length > 0) {
            console.log(
              `  🚀 BOOTSTRAP [${rec.recordLine}] (${rec.carrierId}): line has 0 existing records; bootstrapping with >=1 healthy sample + direct TLS/HTML verification`
            );
          }
        }
      }
      if (candidatesToCheck.length === 0) {
        console.log(
          `  ⏸️ HOLD [${rec.recordLine}] (${rec.carrierId}): no measured candidate with >=3 samples & >=95% success; preserving existing DNS`
        );
        continue;
      }
    }

    const desiredRecords = [];
    let winningOriginId = null;
    let winningProvider = null;
    let lastStatus = { ok: false, reason: 'No candidate verified' };

    if (!plan.apexAOnly) {
      for (const cand of candidatesToCheck) {
        const status = await verifyTargetEndpoint(
          cand.probeConnectHost,
          rec.fullHostname,
          { requireCloudflareRay: cand.requireCloudflareRay },
          verificationCache
        );
        lastStatus = status;
        if (status.ok) {
          winningOriginId = cand.originId;
          winningProvider = cand.provider;
          desiredRecords.push({
            originId: cand.originId,
            recordType: cand.recordType,
            value: cand.value,
            tlsCheck: status,
          });
          break;
        }
        console.warn(
          `  ⚠️ [${rec.recordLine}] candidate ${cand.originId} (${cand.value}) failed direct verification: ${status.reason}`
        );
      }
    } else {
      // Apex A-only mode: materialize concrete IPv4(s) and verify every single IP directly.
      // Allows up to `plan.maxARecords` healthy IPs from the winning provider for instant client failover.
      for (const cand of candidatesToCheck) {
        if (winningProvider && cand.provider !== winningProvider) {
          break;
        }
        const ipPool = await resolveCandidateIpv4Pool(cand, {
          carrierDecision,
          fallbackIps: args.fallbackIps,
        });
        if (ipPool.length === 0) {
          lastStatus = { ok: false, reason: `No IPv4 resolved for ${cand.value}` };
          console.warn(`  ⚠️ [${rec.recordLine}] candidate ${cand.originId} (${cand.value}) resolved 0 IPv4s`);
          continue;
        }
        for (const ip of ipPool) {
          if (desiredRecords.some((d) => d.value === ip)) continue;
          const status = await verifyTargetEndpoint(
            ip,
            rec.fullHostname,
            { requireCloudflareRay: cand.requireCloudflareRay },
            verificationCache
          );
          lastStatus = status;
          if (status.ok) {
            if (!winningOriginId) winningOriginId = cand.originId;
            if (!winningProvider) winningProvider = cand.provider;
            desiredRecords.push({
              originId: cand.originId,
              recordType: 'A',
              value: ip,
              tlsCheck: status,
            });
            if (desiredRecords.length >= plan.maxARecords) break;
          } else {
            console.warn(
              `  ⚠️ [${rec.recordLine}] IP ${ip} (${cand.originId}) failed direct verification: ${status.reason}`
            );
          }
        }
        if (desiredRecords.length >= plan.maxARecords) break;
        // For non-edge hostname candidates (single preferred domain/fallback), stop once we got verified IPs.
        if (desiredRecords.length > 0 && cand.provider !== 'axisnow-edge') break;
      }
    }

    if (desiredRecords.length > 0) {
      const finalRec = {
        ...rec,
        originId: winningOriginId,
        provider: winningProvider,
        recordType: desiredRecords[0].recordType,
        value: desiredRecords[0].value,
        desiredRecords,
      };
      activeRecords.push(finalRec);
      const summaryValues = desiredRecords.map((d) => `${d.recordType} ${d.value}`).join(', ');
      console.log(
        `  ✅ [${finalRec.recordLine}] ${finalRec.subdomain}.${plan.domain} -> ${summaryValues} (${winningOriginId} / ${winningProvider}) | ${desiredRecords[0].tlsCheck.reason}`
      );
    } else {
      blockedCount += 1;
      console.log(
        `  ⛔ [${rec.recordLine}] ${rec.subdomain}.${plan.domain} (${rec.originId}) | FAILED: ${lastStatus.reason}`
      );
    }
  }

  if (blockedCount > 0) {
    console.warn(
      `\n⚠️ 检测到 ${blockedCount} 条线路的全部候选目标均未通过 ${plan.fullHostname} 的直连 TLS + 内容校验！`
    );
    console.warn(
      `   说明：请确认 AxisNow 边缘节点证书及 Cloudflare 父 Zone SaaS Custom Hostname (${plan.fullHostname}) 已激活并配置回源。`
    );
    console.warn(`   保留现有 DNS，待目标证书与内容校验通过后再切换。`);
    console.error('❌ Target HTTPS verification failed; DNS records were not changed.');
    process.exit(2);
  }

  if (!args.apply) {
    console.log(
      '\nℹ️ Dry-run complete. Pass `--apply` with TENCENTCLOUD_SECRET_ID & TENCENTCLOUD_SECRET_KEY to sync live DNSPod records.'
    );
    return;
  }

  const secretId = process.env.TENCENTCLOUD_SECRET_ID || '';
  const secretKey = process.env.TENCENTCLOUD_SECRET_KEY || '';
  if (!secretId || !secretKey) {
    console.error('❌ Missing TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY for --apply mode.');
    process.exit(1);
  }

  const creds = { secretId, secretKey };
  const lines = await callDnspodApi(
    'DescribeRecordLineList',
    {
      Domain: plan.domain,
      DomainGrade: process.env.DNSPOD_DOMAIN_GRADE || 'DP_Free',
    },
    creds
  );
  const availableLines = new Map((lines.LineList || []).map((line) => [line.Name, line.LineId]));
  const missingLines = activeRecords.filter((rec) => !availableLines.has(rec.recordLine));
  if (missingLines.length) {
    throw new Error(
      `Account/plan does not support carrier DNS lines: ${missingLines.map((rec) => rec.recordLine).join(', ')}. No DNS records changed.`
    );
  }

  const existing =
    preloadedExisting ||
    (
      await callDnspodApi(
        'DescribeRecordList',
        { Domain: plan.domain, Subdomain: plan.subdomain, Limit: 3000 },
        creds
      )
    ).RecordList ||
    [];

  for (const rec of activeRecords) {
    const mutations = planDnspodLineMutations(existing, rec.desiredRecords, {
      subdomain: plan.subdomain,
      recordLine: rec.recordLine,
      ttl: plan.ttl,
      apexAOnly: plan.apexAOnly,
    });

    for (const u of mutations.unchanged) {
      console.log(`  ⏭️ [${rec.recordLine}] unchanged (${u.desired.recordType} ${u.desired.normVal})`);
    }
    for (const m of mutations.toModify) {
      await callDnspodApi(
        'ModifyRecord',
        {
          Domain: plan.domain,
          RecordId: m.existing.RecordId,
          SubDomain: plan.subdomain,
          RecordType: m.desired.recordType,
          RecordLine: rec.recordLine,
          RecordLineId: availableLines.get(rec.recordLine),
          Value: m.desired.value,
          TTL: plan.ttl,
        },
        creds
      );
      console.log(`  🔄 [${rec.recordLine}] updated -> ${m.desired.recordType} ${m.desired.value} (TTL ${plan.ttl}s)`);
    }
    for (const c of mutations.toCreate) {
      await callDnspodApi(
        'CreateRecord',
        {
          Domain: plan.domain,
          SubDomain: plan.subdomain,
          RecordType: c.desired.recordType,
          RecordLine: rec.recordLine,
          RecordLineId: availableLines.get(rec.recordLine),
          Value: c.desired.value,
          TTL: plan.ttl,
        },
        creds
      );
      console.log(`  ➕ [${rec.recordLine}] created -> ${c.desired.recordType} ${c.desired.value} (TTL ${plan.ttl}s)`);
    }
    for (const d of mutations.toDelete) {
      await callDnspodApi(
        'DeleteRecord',
        {
          Domain: plan.domain,
          RecordId: d.existing.RecordId,
        },
        creds
      );
      console.log(`  🗑️ [${rec.recordLine}] removed stale ${d.existing.Type} ${d.existing.Value}`);
    }
  }

  console.log('🎉 DNSPod 三网分线路动态调度同步完成！');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('❌ [sync-china-carrier-dns] Failed:', err);
    process.exit(1);
  });
}
