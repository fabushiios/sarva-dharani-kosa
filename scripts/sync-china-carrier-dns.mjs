#!/usr/bin/env node
// Domestic DNSPod carrier scheduler for Cloudflare for SaaS preferred domains on `cn.sarvakosa.com`.
// Defaults always fall back to `fallback.sarvakosa.com` (official Cloudflare SaaS fallback origin).
// Apply requires fresh healthy per-carrier evidence (>=3 samples, >=95% success), trusted TLS for
// exact `cn.sarvakosa.com` SNI, Cloudflare `cf-ray` presence, and HTTP 200 HTML title verification.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import https from 'node:https';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_CN_HOST,
  DEFAULT_FALLBACK_TARGET,
  FALLBACK_CANDIDATE_ID,
  buildPreferredCandidatePool,
  isIpv4Address,
  normalizeTargetHost,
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

export function buildDefaultTargetMap(options = {}) {
  const pool = buildPreferredCandidatePool({
    preferredEnv: options.preferredEnv || '',
    fallbackTarget: options.fallbackTarget || DEFAULT_FALLBACK_TARGET,
    cnHost: options.cnHost || DEFAULT_CN_HOST,
    carrierOverrides: options.carrierOverrides || {},
    includeDefaultsWhenUnset: options.includeDefaultsWhenUnset !== false,
  });
  const map = {};
  for (const item of pool) {
    map[item.id] = {
      recordType: item.recordType,
      value: item.target,
      probeConnectHost: item.connectHost,
      role: item.role,
    };
  }
  return map;
}

export const DEFAULT_TARGET_MAP = buildDefaultTargetMap();

export function buildTargetMapFromManifestAndEnv(manifest, env = process.env) {
  const fallbackTarget = normalizeTargetHost(env.CF_FALLBACK_TARGET || DEFAULT_FALLBACK_TARGET);
  const targetMap = buildDefaultTargetMap({
    preferredEnv: env.CF_PREFERRED_DOMAINS || '',
    fallbackTarget,
    cnHost: env.CF_CN_HOST || manifest?.requestHost || DEFAULT_CN_HOST,
    carrierOverrides: {
      CT: env.CT_PREFERRED_DOMAIN || '',
      CU: env.CU_PREFERRED_DOMAIN || '',
      CMCC: env.CM_PREFERRED_DOMAIN || '',
    },
    includeDefaultsWhenUnset: true,
  });

  if (Array.isArray(manifest?.origins)) {
    for (const o of manifest.origins) {
      if (!o?.id) continue;
      const rawVal = o.target || o.connectHost || o.host;
      if (!rawVal) continue;
      const val = normalizeTargetHost(rawVal);
      if (!val) continue;
      targetMap[o.id] = {
        recordType: o.recordType || (isIpv4Address(val) ? 'A' : 'CNAME'),
        value: val,
        probeConnectHost: val,
        role: o.role || (o.id === FALLBACK_CANDIDATE_ID ? 'fallback' : 'preferred'),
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
          'User-Agent': 'sarvakosa-dns-verifier/2.0',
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
            finish({
              ok: true,
              cfRay,
              pop,
              edgeMode,
              reason: `Exact-host Cloudflare HTTPS content verified${pop ? ` (CF POP ${pop})` : ''}`,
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
      candidateChain.push({
        originId: oid,
        recordType: recType,
        value: t.value,
        probeConnectHost: t.probeConnectHost || t.value,
      });
    }
    if (candidateChain.length === 0) {
      candidateChain.push({
        originId: fallbackOriginId,
        recordType: fallbackTarget.recordType || (isIpv4Address(fallbackTarget.value) ? 'A' : 'CNAME'),
        value: fallbackTarget.value,
        probeConnectHost: fallbackTarget.probeConnectHost || fallbackTarget.value,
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
      ttl,
      reason: decision?.reason || 'default Cloudflare SaaS fallback rule',
    });
  }

  // Always maintain a '默认' (Default) record pointing to the official Cloudflare SaaS fallback
  // origin so overseas and unlisted resolvers never depend on community preferred domains.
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
      },
    ],
    recordType: defaultRecType,
    value: fallbackTarget.value,
    probeConnectHost: fallbackTarget.probeConnectHost || fallbackTarget.value,
    ttl,
    reason: 'Official Cloudflare SaaS fallback origin for overseas & unlisted resolvers',
  });

  return {
    domain,
    subdomain: subdomain || '@',
    fullHostname,
    ttl,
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

function parseCliArgs(argv) {
  const args = {
    input: 'outputs/routing.json',
    domain: process.env.DNS_DOMAIN || DEFAULT_CN_HOST,
    subdomain: process.env.DNS_SUBDOMAIN || '@',
    ttl: Number(process.env.DNS_TTL || 600),
    apply: false,
    skipTlsCheck: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) args.input = argv[++i];
    else if (a === '--domain' && argv[i + 1]) args.domain = argv[++i];
    else if (a === '--subdomain' && argv[i + 1]) args.subdomain = argv[++i];
    else if (a === '--ttl' && argv[i + 1]) args.ttl = Number(argv[++i]);
    else if (a === '--apply') args.apply = true;
    else if (a === '--dry-run') args.apply = false;
    else if (a === '--skip-tls-check') throw new Error('TLS verification cannot be bypassed');
  }
  return args;
}

async function verifyCandidate(candidate, fullHostname, cache) {
  const key = `${candidate.probeConnectHost}|${fullHostname}`;
  if (cache.has(key)) return cache.get(key);
  let status = await verifyTlsCertForHostname(candidate.probeConnectHost, fullHostname);
  if (status.ok) {
    status = await verifyHttpsContent(candidate.probeConnectHost, fullHostname, 10000, {
      requireCloudflareRay: true,
    });
  }
  cache.set(key, status);
  return status;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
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
    `=== 三网分线路 Cloudflare 优选域名 DNS 调度计划 (${plan.fullHostname}, TTL=${plan.ttl}s, mode=${args.apply ? 'APPLY' : 'DRY-RUN'}) ===`
  );

  const verificationCache = new Map();
  const activeRecords = [];
  let blockedCount = 0;

  for (const rec of plan.records) {
    let candidatesToCheck = rec.candidateChain;
    if (args.apply && rec.carrierId !== 'DEFAULT') {
      const decision = manifest.carriers?.[rec.carrierId];
      candidatesToCheck = selectHealthyMeasuredCandidates(decision, rec.candidateChain, {
        minSamples: 3,
        minSuccessRate: 0.95,
      });
      if (candidatesToCheck.length === 0) {
        console.log(
          `  ⏸️ HOLD [${rec.recordLine}] (${rec.carrierId}): no measured candidate with >=3 samples & >=95% success; preserving existing DNS`
        );
        continue;
      }
    }

    let verifiedCandidate = null;
    let lastStatus = { ok: false, reason: 'No candidate verified' };
    for (const cand of candidatesToCheck) {
      const status = await verifyCandidate(cand, rec.fullHostname, verificationCache);
      lastStatus = status;
      if (status.ok) {
        verifiedCandidate = cand;
        break;
      }
      console.warn(
        `  ⚠️ [${rec.recordLine}] candidate ${cand.originId} (${cand.value}) failed direct verification: ${status.reason}`
      );
    }

    if (verifiedCandidate) {
      const finalRec = {
        ...rec,
        originId: verifiedCandidate.originId,
        recordType: verifiedCandidate.recordType,
        value: verifiedCandidate.value,
        probeConnectHost: verifiedCandidate.probeConnectHost,
        tlsCheck: lastStatus,
      };
      activeRecords.push(finalRec);
      console.log(
        `  ✅ [${finalRec.recordLine}] ${finalRec.subdomain}.${plan.domain} ${finalRec.recordType} -> ${finalRec.value} (${finalRec.originId}) | ${lastStatus.reason}`
      );
    } else {
      blockedCount += 1;
      console.log(
        `  ⛔ [${rec.recordLine}] ${rec.subdomain}.${plan.domain} ${rec.recordType} -> ${rec.value} (${rec.originId}) | FAILED: ${lastStatus.reason}`
      );
    }
  }

  if (blockedCount > 0) {
    console.warn(
      `\n⚠️ 检测到 ${blockedCount} 条线路的全部候选目标均未通过 ${plan.fullHostname} 的直连 TLS + Cloudflare 边缘内容校验！`
    );
    console.warn(
      `   说明：请确认已在 Cloudflare for SaaS (Custom Hostnames) 激活 ${plan.fullHostname} 证书并绑定 workers/cn-saas-proxy 路由。`
    );
    console.warn(`   保留现有 DNS，待目标证书与 Cloudflare 代理校验通过后再切换。`);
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

  const listResp = await callDnspodApi(
    'DescribeRecordList',
    { Domain: plan.domain, Subdomain: plan.subdomain, Limit: 3000 },
    creds
  );
  const existing = Array.isArray(listResp.RecordList) ? listResp.RecordList : [];

  for (const rec of activeRecords) {
    const match = existing.find(
      (r) =>
        r.Name === plan.subdomain &&
        r.Line === rec.recordLine &&
        (r.Type === 'A' || r.Type === 'CNAME')
    );
    const normValue = rec.recordType === 'CNAME' && !rec.value.endsWith('.') ? `${rec.value}.` : rec.value;
    if (match) {
      const existingNorm =
        match.Type === 'CNAME' && !String(match.Value).endsWith('.') ? `${match.Value}.` : match.Value;
      if (match.Type === rec.recordType && existingNorm === normValue && Number(match.TTL) === plan.ttl) {
        console.log(`  ⏭️ [${rec.recordLine}] unchanged (${rec.recordType} ${normValue})`);
        continue;
      }
      await callDnspodApi(
        'ModifyRecord',
        {
          Domain: plan.domain,
          RecordId: match.RecordId,
          SubDomain: plan.subdomain,
          RecordType: rec.recordType,
          RecordLine: rec.recordLine,
          RecordLineId: availableLines.get(rec.recordLine),
          Value: rec.value,
          TTL: plan.ttl,
        },
        creds
      );
      console.log(`  🔄 [${rec.recordLine}] updated -> ${rec.recordType} ${rec.value} (TTL ${plan.ttl}s)`);
    } else {
      await callDnspodApi(
        'CreateRecord',
        {
          Domain: plan.domain,
          SubDomain: plan.subdomain,
          RecordType: rec.recordType,
          RecordLine: rec.recordLine,
          RecordLineId: availableLines.get(rec.recordLine),
          Value: rec.value,
          TTL: plan.ttl,
        },
        creds
      );
      console.log(`  ➕ [${rec.recordLine}] created -> ${rec.recordType} ${rec.value} (TTL ${plan.ttl}s)`);
    }
  }

  console.log('🎉 DNSPod 三网优选域名分线路动态调度同步完成！');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('❌ [sync-china-carrier-dns] Failed:', err);
    process.exit(1);
  });
}
