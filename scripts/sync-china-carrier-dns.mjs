#!/usr/bin/env node
/**
 * scripts/sync-china-carrier-dns.mjs
 *
 * Layer-1 Automated Three-Carrier Split-DNS Controller (DNSPod Tencent Cloud API v3):
 *
 * Reads the live three-carrier routing decision produced by `scripts/probe-china-carriers.mjs`
 * (`public/edge-routing.json`) and synchronizes per-ISP DNS records on DNSPod (`电信`, `联通`,
 * `移动`, `境外`, `默认`) with:
 *   1. Strict TLS SNI verification (`verifyTlsCertForHostname`) BEFORE writing any record:
 *      NEVER points a hostname to an edge CNAME/IP whose TLS certificate does not cover that
 *      exact hostname (prevents HTTPS breakage when EdgeOne or a carrier node only covers a subdomain).
 *   2. Zero external npm dependencies: implements official Tencent Cloud TC3-HMAC-SHA256 signing
 *      using built-in `node:crypto`.
 *   3. Support for optional dedicated carrier nodes (`CT_PREMIUM_TARGET`, `CU_PREMIUM_TARGET`,
 *      `CM_PREMIUM_TARGET` — e.g. HK CN2 GIA / CU 9929 / CM CMI) with automatic failover to
 *      EdgeOne or Cloudflare whenever the live probe flags degradation.
 *   4. Safe `--dry-run` default (only mutates live DNS when `--apply` is explicitly passed AND
 *      `TENCENTCLOUD_SECRET_ID` + `TENCENTCLOUD_SECRET_KEY` are configured).
 *
 * Usage:
 *   # Dry-run plan (default — safe to run anytime without credentials)
 *   node scripts/sync-china-carrier-dns.mjs --input public/edge-routing.json --domain sarvakosa.com --subdomain @
 *
 *   # Apply live DNSPod three-carrier records (requires DNSPod NS + TLS cert on all targets)
 *   export TENCENTCLOUD_SECRET_ID="..."
 *   export TENCENTCLOUD_SECRET_KEY="..."
 *   node scripts/sync-china-carrier-dns.mjs --input public/edge-routing.json --domain sarvakosa.com --subdomain www --apply
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';

export const DNSPOD_CARRIER_LINE_MAP = {
  CT: '电信',
  CU: '联通',
  CMCC: '移动',
  OVERSEAS: '境外',
};

export const DEFAULT_TARGET_MAP = {
  cf: {
    recordType: 'CNAME',
    value: 'sarva-dharani-kosa.pages.dev',
    probeConnectHost: 'sarvakosa.com',
  },
  eo: {
    recordType: 'CNAME',
    value: 'cn.sarvakosa.com.eo.dnse4.com',
    probeConnectHost: 'cn.sarvakosa.com.eo.dnse4.com',
  },
};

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
        rejectUnauthorized: false,
        timeout: timeoutMs,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate(false);
          const matched = certMatchesHostname(cert, expectedHostname);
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

export function buildCarrierDnsPlan(manifest, options = {}) {
  const domain = String(options.domain || 'sarvakosa.com').trim().toLowerCase();
  const subdomain = String(options.subdomain || '@').trim();
  const ttl = Math.max(60, Math.min(3600, Number(options.ttl) || 120));
  const targetMap = {
    ...DEFAULT_TARGET_MAP,
    ...(options.targetMap || {}),
  };

  const fullHostname = subdomain === '@' || subdomain === '' ? domain : `${subdomain}.${domain}`;
  const carriers = manifest?.carriers || {};
  const records = [];

  for (const [carrierId, recordLine] of Object.entries(DNSPOD_CARRIER_LINE_MAP)) {
    const decision = carriers[carrierId];
    const chosenId = decision?.recommendedOriginId || (carrierId === 'CMCC' ? 'eo' : 'cf');
    const fallbackId = decision?.fallbackOriginId || (chosenId === 'cf' ? 'eo' : 'cf');
    const chosenTarget = targetMap[chosenId] || targetMap[fallbackId] || targetMap.cf;
    const isIpv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(chosenTarget.value);

    records.push({
      carrierId,
      recordLine,
      subdomain: subdomain || '@',
      fullHostname,
      originId: chosenId,
      fallbackOriginId: fallbackId,
      recordType: chosenTarget.recordType || (isIpv4 ? 'A' : 'CNAME'),
      value: chosenTarget.value,
      probeConnectHost: chosenTarget.probeConnectHost || chosenTarget.value,
      ttl,
      reason: decision?.reason || 'default carrier rule',
    });
  }

  // Always maintain a '默认' (Default) record pointing to Overseas/Cloudflare for unlisted resolvers
  const overseasRec = records.find((r) => r.carrierId === 'OVERSEAS') || records[0];
  if (overseasRec) {
    records.push({
      ...overseasRec,
      carrierId: 'DEFAULT',
      recordLine: '默认',
      reason: 'Fallback line for resolvers outside CN 3-carrier & Overseas groups',
    });
  }

  return {
    domain,
    subdomain: subdomain || '@',
    fullHostname,
    ttl,
    generatedAt: manifest?.generatedAt || new Date().toISOString(),
    records,
  };
}

/**
 * Official Tencent Cloud API v3 (TC3-HMAC-SHA256) signature builder for DNSPod (`dnspod.tencentcloudapi.com`).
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
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    hashedPayload,
  ].join('\n');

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

async function callDnspodApi(action, params, credentials) {
  const host = 'dnspod.tencentcloudapi.com';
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
    input: 'public/edge-routing.json',
    domain: process.env.DNS_DOMAIN || 'sarvakosa.com',
    subdomain: process.env.DNS_SUBDOMAIN || '@',
    ttl: Number(process.env.DNS_TTL || 120),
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
    else if (a === '--skip-tls-check') args.skipTlsCheck = true;
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!fs.existsSync(args.input)) {
    console.error(`❌ Routing manifest not found: ${args.input}`);
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(args.input, 'utf8'));

  const targetMap = { ...DEFAULT_TARGET_MAP };
  if (process.env.CF_DNS_TARGET) {
    targetMap.cf = {
      recordType: /^\d{1,3}(?:\.\d{1,3}){3}$/.test(process.env.CF_DNS_TARGET) ? 'A' : 'CNAME',
      value: process.env.CF_DNS_TARGET,
      probeConnectHost: process.env.CF_DNS_TARGET,
    };
  }
  if (process.env.EO_DNS_TARGET) {
    targetMap.eo = {
      recordType: /^\d{1,3}(?:\.\d{1,3}){3}$/.test(process.env.EO_DNS_TARGET) ? 'A' : 'CNAME',
      value: process.env.EO_DNS_TARGET,
      probeConnectHost: process.env.EO_DNS_TARGET,
    };
  }
  for (const [id, envKey] of [
    ['ct', 'CT_PREMIUM_TARGET'],
    ['cu', 'CU_PREMIUM_TARGET'],
    ['cm', 'CM_PREMIUM_TARGET'],
  ]) {
    if (process.env[envKey]) {
      const val = process.env[envKey].trim();
      targetMap[id] = {
        recordType: /^\d{1,3}(?:\.\d{1,3}){3}$/.test(val) ? 'A' : 'CNAME',
        value: val,
        probeConnectHost: val,
      };
    }
  }

  const plan = buildCarrierDnsPlan(manifest, {
    domain: args.domain,
    subdomain: args.subdomain,
    ttl: args.ttl,
    targetMap,
  });

  console.log(
    `=== 三网分线路 DNS 调度计划 (${plan.fullHostname}, TTL=${plan.ttl}s, mode=${args.apply ? 'APPLY' : 'DRY-RUN'}) ===`
  );

  let tlsBlockedCount = 0;
  for (const rec of plan.records) {
    let tlsStatus = { ok: true, san: 'skipped', reason: 'TLS check skipped' };
    if (!args.skipTlsCheck) {
      tlsStatus = await verifyTlsCertForHostname(rec.probeConnectHost, rec.fullHostname);
      if (!tlsStatus.ok) tlsBlockedCount += 1;
    }
    rec.tlsCheck = tlsStatus;
    const icon = tlsStatus.ok ? '✅' : '⛔';
    console.log(
      `  ${icon} [${rec.recordLine}] ${rec.subdomain}.${plan.domain} ${rec.recordType} -> ${rec.value} (${rec.originId}) | TLS: ${tlsStatus.reason}`
    );
  }

  if (tlsBlockedCount > 0) {
    console.warn(
      `\n⚠️ 检测到 ${tlsBlockedCount} 条目标线路尚未签发覆盖 ${plan.fullHostname} 的有效 HTTPS 证书！`
    );
    console.warn(
      `   说明：在 EdgeOne / 专线节点上绑定 ${plan.fullHostname} 并签发证书之前，不能直接将 ${plan.fullHostname} 的 DNS 切向该节点（否则浏览器会报 SSL 证书不匹配）。`
    );
    console.warn(
      `   当前 Layer-2 浏览器双入口实时竞速 (sarvakosa.com <-> cn.sarvakosa.com) 无需修改 DNS 即可立即生效。`
    );
    if (args.apply) {
      console.error('❌ Refusing to apply DNS records with unverified TLS SNI certificates.');
      process.exit(2);
    }
    return;
  }

  if (!args.apply) {
    console.log('\nℹ️ Dry-run complete. Pass `--apply` with TENCENTCLOUD_SECRET_ID & TENCENTCLOUD_SECRET_KEY to sync live DNSPod records.');
    return;
  }

  const secretId = process.env.TENCENTCLOUD_SECRET_ID || '';
  const secretKey = process.env.TENCENTCLOUD_SECRET_KEY || '';
  if (!secretId || !secretKey) {
    console.error('❌ Missing TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY for --apply mode.');
    process.exit(1);
  }

  const creds = { secretId, secretKey };
  const listResp = await callDnspodApi(
    'DescribeRecordList',
    { Domain: plan.domain, Subdomain: plan.subdomain, Limit: 100 },
    creds
  );
  const existing = Array.isArray(listResp.RecordList) ? listResp.RecordList : [];

  for (const rec of plan.records) {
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
          Value: rec.value,
          TTL: plan.ttl,
        },
        creds
      );
      console.log(`  ➕ [${rec.recordLine}] created -> ${rec.recordType} ${rec.value} (TTL ${plan.ttl}s)`);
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
