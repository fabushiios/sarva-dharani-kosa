#!/usr/bin/env node
/**
 * scripts/sync-saas-dcv-dnspod.mjs
 *
 * Idempotently syncs Cloudflare for SaaS ownership verification (`_cf-custom-hostname` TXT),
 * Delegated DCV (`_acme-challenge` CNAME, or TXT fallback), and (in `apex-hybrid` mode on
 * `sarvakosa.com`) the canonical `www` -> `fallback.<parent-zone>` CNAME record into
 * domestic Tencent Cloud DNSPod.
 *
 * Also queries DNSPod for the exact assigned `EffectiveDNS` nameserver pair and confirms
 * root `@` CNAME records remain disabled to protect MX/TXT.
 *
 * Never modifies `@` routing records.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { callDnspodApi } from './sync-china-carrier-dns.mjs';

export function toChildSubdomain(fullName, zoneDomain) {
  const name = String(fullName || '').trim().toLowerCase().replace(/\.$/, '');
  const zone = String(zoneDomain || '').trim().toLowerCase().replace(/\.$/, '');
  if (!name || !zone) throw new Error(`Missing record name or zone domain (${fullName}, ${zoneDomain})`);
  if (name === zone) return '@';
  const suffix = `.${zone}`;
  if (!name.endsWith(suffix)) {
    throw new Error(`Record "${name}" is outside child zone "${zone}"`);
  }
  return name.slice(0, -suffix.length);
}

export function buildSaasVerificationRecords(setupJson, zoneDomain = 'cn.sarvakosa.com') {
  const records = [];
  const seenKeys = new Set();
  const pushRec = (rec) => {
    const key = `${rec.subDomain}|${rec.recordType}|${rec.value}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    records.push(rec);
  };

  const hostList =
    Array.isArray(setupJson?.custom_hostnames) && setupJson.custom_hostnames.length > 0
      ? setupJson.custom_hostnames
      : setupJson?.custom_hostname
        ? [setupJson.custom_hostname]
        : [];
  const dcvTargetsMap = setupJson?.dcv_delegation_targets || {};
  const dcvUuid = String(setupJson?.dcv_delegation_uuid || '').trim();

  for (const ch of hostList) {
    if (!ch || typeof ch !== 'object') continue;
    const ownership = ch?.ownership_verification;
    if (ownership?.name && ownership?.value) {
      const sub = toChildSubdomain(ownership.name, zoneDomain);
      if (sub === '@') {
        throw new Error('Refusing to write verification record on @ apex');
      }
      pushRec({
        subDomain: sub,
        recordType: String(ownership.type || 'TXT').toUpperCase(),
        value: String(ownership.value).trim(),
        purpose: `Cloudflare for SaaS ownership pre-validation (${ch.hostname || sub})`,
      });
    }

    const hostName = String(ch.hostname || '').trim().toLowerCase();
    const mappedDcvTarget =
      String(
        (hostName && dcvTargetsMap[hostName]) ||
          (hostName && dcvUuid ? `${hostName}.${dcvUuid}.dcv.cloudflare.com` : '') ||
          (hostList.length === 1 ? setupJson?.dcv_delegation_target || '' : '')
      )
        .trim()
        .replace(/\.$/, '');

    if (mappedDcvTarget) {
      const acmeFullName = hostName ? `_acme-challenge.${hostName}` : `_acme-challenge.${zoneDomain}`;
      const acmeSub = toChildSubdomain(acmeFullName, zoneDomain);
      if (acmeSub === '@') {
        throw new Error('Refusing to write DCV record on @ apex');
      }
      pushRec({
        subDomain: acmeSub,
        recordType: 'CNAME',
        value: mappedDcvTarget,
        purpose: `Cloudflare Delegated DCV (${hostName || zoneDomain})`,
      });
    } else if (Array.isArray(ch?.ssl_validation_records)) {
      for (const rec of ch.ssl_validation_records) {
        if (!rec?.txt_name || !rec?.txt_value) continue;
        const sub = toChildSubdomain(rec.txt_name, zoneDomain);
        if (sub === '@') continue;
        pushRec({
          subDomain: sub,
          recordType: 'TXT',
          value: String(rec.txt_value).trim(),
          purpose: `Cloudflare SaaS TXT DCV validation (${hostName || sub})`,
        });
      }
    }
  }

  const cleanFallback = String(setupJson?.fallback_host || '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  const cleanZone = String(zoneDomain || '').trim().toLowerCase().replace(/\.$/, '');
  if (
    setupJson?.architecture === 'apex-hybrid' &&
    cleanFallback &&
    cleanFallback !== `fallback.${cleanZone}` &&
    hostList.some((ch) => String(ch?.hostname || '').trim().toLowerCase() === `www.${cleanZone}`)
  ) {
    pushRec({
      subDomain: 'www',
      recordType: 'CNAME',
      value: cleanFallback,
      purpose: `Canonical www -> Parent-Zone SaaS fallback (${cleanFallback})`,
    });
  }

  return records;
}

function parseArgs(argv) {
  const args = {
    input: 'outputs/saas-setup.json',
    domain: process.env.DNS_DOMAIN || 'cn.sarvakosa.com',
    ttl: 600,
    domainInfoOut: 'outputs/dnspod-domain-info.json',
    apply: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) args.input = argv[++i];
    else if (a === '--domain' && argv[i + 1]) args.domain = argv[++i].trim().toLowerCase();
    else if (a === '--ttl' && argv[i + 1]) args.ttl = Number(argv[++i]);
    else if (a === '--domain-info-out' && argv[i + 1]) args.domainInfoOut = argv[++i];
    else if (a === '--apply') args.apply = true;
    else if (a === '--dry-run') args.apply = false;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.input)) {
    throw new Error(`Setup JSON not found: ${args.input}`);
  }
  const setupJson = JSON.parse(fs.readFileSync(args.input, 'utf8'));
  const desired = buildSaasVerificationRecords(setupJson, args.domain);
  if (desired.length === 0) {
    console.log('ℹ️ No ownership/DCV records found in setup JSON; nothing to sync.');
    return;
  }

  console.log(`=== Syncing Cloudflare SaaS verification & www CNAME records to DNSPod (${args.domain}, mode=${args.apply ? 'APPLY' : 'DRY-RUN'}) ===`);
  for (const r of desired) {
    console.log(`  • ${r.subDomain}.${args.domain} ${r.recordType} -> ${r.value} (${r.purpose})`);
  }

  if (!args.apply) {
    console.log('ℹ️ Dry-run complete. Pass --apply with CN_DNS credentials to write records.');
    return;
  }

  const secretId = process.env.TENCENTCLOUD_SECRET_ID || '';
  const secretKey = process.env.TENCENTCLOUD_SECRET_KEY || '';
  if (!secretId || !secretKey) {
    throw new Error('Missing TENCENTCLOUD_SECRET_ID / TENCENTCLOUD_SECRET_KEY');
  }
  const creds = { secretId, secretKey };
  const ttl = Math.max(600, Math.min(3600, Number(args.ttl) || 600));

  let domainInfo = null;
  try {
    const domResp = await callDnspodApi('DescribeDomain', { Domain: args.domain }, creds);
    domainInfo = domResp?.DomainInfo || null;
  } catch (err) {
    console.warn(`  ℹ️ DescribeDomain skipped (${err instanceof Error ? err.message : String(err)})`);
  }

  const listResp = await callDnspodApi('DescribeRecordList', { Domain: args.domain, Limit: 3000 }, creds);
  const existing = Array.isArray(listResp.RecordList) ? listResp.RecordList : [];

  const nsFromRecords = existing
    .filter((r) => r.Name === '@' && r.Type === 'NS' && r.Status === 'ENABLE')
    .map((r) => String(r.Value || '').trim().replace(/\.$/, ''))
    .filter(Boolean);
  const effectiveDns =
    Array.isArray(domainInfo?.EffectiveDNS) && domainInfo.EffectiveDNS.length > 0
      ? domainInfo.EffectiveDNS.map((s) => String(s).trim().replace(/\.$/, ''))
      : nsFromRecords;

  if (effectiveDns.length > 0) {
    console.log(`  📌 DNSPod Assigned Nameservers (${args.domain}): ${effectiveDns.join(', ')} (DNSStatus=${domainInfo?.DNSStatus || 'unknown'})`);
  }
  const enabledApexCnames = existing.filter((r) => r.Name === '@' && r.Type === 'CNAME' && r.Status === 'ENABLE');
  if (enabledApexCnames.length > 0) {
    console.warn(
      `  ⚠️ WARNING: Found enabled @ CNAME on ${args.domain}: ${enabledApexCnames.map((r) => r.Value).join(', ')} (should be disabled in apex-hybrid mode)`
    );
  }

  if (args.domainInfoOut) {
    fs.mkdirSync(path.dirname(args.domainInfoOut), { recursive: true });
    fs.writeFileSync(
      args.domainInfoOut,
      JSON.stringify(
        {
          domain: args.domain,
          effectiveDns,
          dnsStatus: domainInfo?.DNSStatus || null,
          grade: domainInfo?.Grade || null,
          status: domainInfo?.Status || null,
          enabledApexCnames: enabledApexCnames.map((r) => ({ id: r.RecordId, line: r.Line, value: r.Value })),
        },
        null,
        2
      )
    );
  }

  for (const rec of desired) {
    const normWanted = rec.recordType === 'CNAME' && !rec.value.endsWith('.') ? `${rec.value}.` : rec.value;
    const match = existing.find((e) => e.Name === rec.subDomain && e.Line === '默认' && e.Type === rec.recordType);
    const enabledConflicts = existing.filter(
      (e) => e.Name === rec.subDomain && e.Line === '默认' && e.Type !== rec.recordType && e.Status === 'ENABLE'
    );
    if (enabledConflicts.length > 0 && !(rec.subDomain === 'www' && !match && enabledConflicts.length === 1)) {
      throw new Error(
        `Conflicting enabled ${enabledConflicts[0].Type} record exists on ${rec.subDomain}.${args.domain}; please disable/remove it before writing ${rec.recordType}.`
      );
    }

    const slotToUpdate = match || (rec.subDomain === 'www' && enabledConflicts.length === 1 ? enabledConflicts[0] : null);
    if (slotToUpdate) {
      const existingNorm =
        slotToUpdate.Type === 'CNAME' && !String(slotToUpdate.Value).endsWith('.')
          ? `${slotToUpdate.Value}.`
          : String(slotToUpdate.Value);
      if (slotToUpdate.Type === rec.recordType && existingNorm === normWanted && slotToUpdate.Status === 'ENABLE') {
        console.log(`  ⏭️ ${rec.subDomain}.${args.domain} ${rec.recordType} unchanged`);
        continue;
      }
      await callDnspodApi(
        'ModifyRecord',
        {
          Domain: args.domain,
          RecordId: slotToUpdate.RecordId,
          SubDomain: rec.subDomain,
          RecordType: rec.recordType,
          RecordLine: '默认',
          Value: rec.value,
          TTL: ttl,
          Status: 'ENABLE',
        },
        creds
      );
      if (slotToUpdate.Status === 'DISABLE') {
        try {
          await callDnspodApi(
            'ModifyRecordStatus',
            { Domain: args.domain, RecordId: slotToUpdate.RecordId, Status: 'ENABLE' },
            creds
          );
        } catch {
          // ModifyRecord with Status='ENABLE' already handles activation on modern API versions.
        }
      }
      console.log(`  🔄 Updated ${rec.subDomain}.${args.domain} ${rec.recordType} -> ${rec.value}`);
    } else {
      await callDnspodApi(
        'CreateRecord',
        {
          Domain: args.domain,
          SubDomain: rec.subDomain,
          RecordType: rec.recordType,
          RecordLine: '默认',
          Value: rec.value,
          TTL: ttl,
          Status: 'ENABLE',
        },
        creds
      );
      console.log(`  ➕ Created ${rec.subDomain}.${args.domain} ${rec.recordType} -> ${rec.value}`);
    }
  }
  console.log('🎉 Cloudflare SaaS ownership, Delegated DCV & www records synced to domestic DNSPod!');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('❌ [sync-saas-dcv-dnspod] Failed:', err);
    process.exit(1);
  });
}
