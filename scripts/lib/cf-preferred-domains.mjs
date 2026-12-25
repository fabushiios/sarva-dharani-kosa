/**
 * scripts/lib/cf-preferred-domains.mjs
 *
 * Shared configuration & candidate-pool parser supporting both:
 *   1. `cn-subdomain` (legacy/current): `cn.sarvakosa.com` on DNSPod child zone with
 *      Cloudflare for SaaS preferred domains.
 *   2. `apex-hybrid` (unified apex): `sarvakosa.com` root zone on domestic DNSPod
 *      (`@` A records only — 100% compatible with root MX/TXT) combining:
 *        - Mainland China CT/CU/CMCC: AxisNow Edge EIPs (direct reverse proxy to
 *          `sarva-dharani-kosa.pages.dev`, 0 CF Worker quota, low latency) with
 *          automatic failover to verified Cloudflare Preferred IPs (via Parent Zone SaaS).
 *        - Overseas (`默认`): Cloudflare Parent-Zone SaaS fallback (`fallback.<parent-zone>`).
 *
 * Keeps a single source of truth across:
 *   - scripts/probe-china-carriers.mjs
 *   - scripts/sync-china-carrier-dns.mjs
 *   - scripts/verify-cf-preferred-domains.mjs
 *   - scripts/check-child-dns-access.mjs
 *   - scripts/check-edge-entries.mjs
 */

export const DEFAULT_ROOT_DOMAIN = 'sarvakosa.com';
export const DEFAULT_CN_HOST = 'cn.sarvakosa.com';
export const DEFAULT_FALLBACK_TARGET = 'fallback.sarvakosa.com';
export const DEFAULT_PAGES_ORIGIN = 'sarva-dharani-kosa.pages.dev';
export const FALLBACK_CANDIDATE_ID = 'cf_fallback';

export const ROUTING_MODES = Object.freeze({
  CN_SUBDOMAIN: 'cn-subdomain',
  APEX_HYBRID: 'apex-hybrid',
});

export function resolveRoutingMode(raw) {
  const norm = String(raw || '')
    .trim()
    .toLowerCase();
  if (norm === 'apex-hybrid' || norm === 'apex' || norm === 'hybrid') {
    return ROUTING_MODES.APEX_HYBRID;
  }
  return ROUTING_MODES.CN_SUBDOMAIN;
}

/**
 * Curated built-in community Cloudflare preferred CNAME candidate pool.
 * Note: `cdn.2020111.xyz` was removed after sustained ESERVFAIL / TLS timeout outages.
 * Can be completely overridden at runtime via GitHub Repository Variable
 * `CF_PREFERRED_DOMAINS` (comma-separated hostnames or `id=hostname` entries)
 * and/or per-carrier variables `CT_PREFERRED_DOMAIN`, `CU_PREFERRED_DOMAIN`,
 * `CM_PREFERRED_DOMAIN`.
 *
 * Every Cloudflare candidate is actively measured across China Telecom / Unicom / Mobile
 * using exact TLS SNI + HTTP Host, and verified against hijacks/redirects before any
 * DNSPod record update. If all preferred domains degrade, traffic automatically falls
 * back to `cf_fallback`.
 */
export const DEFAULT_PREFERRED_DOMAINS = Object.freeze([
  {
    id: 'cf_090227',
    target: 'cf.090227.xyz',
    labelZh: '优选域名 cf.090227.xyz',
    shortLabel: 'YX-090227',
  },
  {
    id: 'cf_sinfan',
    target: 'saas.sin.fan',
    labelZh: '优选域名 saas.sin.fan',
    shortLabel: 'YX-SINFAN',
  },
  {
    id: 'cf_182682',
    target: 'cloudflare.182682.xyz',
    labelZh: '优选域名 cloudflare.182682.xyz',
    shortLabel: 'YX-182682',
  },
]);

export function isIpv4Address(value) {
  const s = String(value || '').trim();
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return false;
  return s.split('.').every((octet) => {
    const n = Number(octet);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

export function normalizeTargetHost(raw) {
  if (!raw) return '';
  let s = String(raw).trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch {
      return '';
    }
  }
  s = s.replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/\.$/, '').trim().toLowerCase();
  if (!s) return '';
  if (isIpv4Address(s)) return s;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(s)) {
    throw new Error(`Invalid hostname or IPv4 target: "${raw}"`);
  }
  return s;
}

export function slugifyCandidateId(target, prefix = 'yx') {
  const clean = String(target || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!clean) return prefix;
  return clean.startsWith(`${prefix}_`) ? clean : `${prefix}_${clean}`;
}

/**
 * Parse a comma/newline/semicolon-separated preferred domain list.
 * Supports:
 *   - bare hostnames / IPs: "cf.090227.xyz, saas.sin.fan"
 *   - explicit id=target pairs: "ct_yx=ct.example.com, cm_yx=cm.example.com"
 *   - URLs: "custom=https://cf.example.com"
 */
export function parsePreferredDomainList(raw) {
  if (!raw || !String(raw).trim()) return [];
  const entries = String(raw)
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const parsed = [];
  const seenIds = new Set();
  const seenTargets = new Set();

  for (const part of entries) {
    let explicitId = '';
    let rawTarget = part;
    const eq = part.indexOf('=');
    if (eq > 0) {
      explicitId = part.slice(0, eq).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
      rawTarget = part.slice(eq + 1).trim();
    }
    const target = normalizeTargetHost(rawTarget);
    if (!target || seenTargets.has(target)) continue;

    const known = DEFAULT_PREFERRED_DOMAINS.find((d) => d.target === target);
    let id = explicitId || known?.id || slugifyCandidateId(target, 'yx');
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${explicitId || slugifyCandidateId(target, 'yx')}_${suffix++}`;
    }

    seenIds.add(id);
    seenTargets.add(target);
    parsed.push({
      id,
      target,
      labelZh: known?.labelZh || `优选域名 ${target}`,
      shortLabel: known?.shortLabel || id.toUpperCase().slice(0, 14),
    });
  }
  return parsed;
}

/**
 * Parse AxisNow Edge EIP / node entries (comma/newline/semicolon separated).
 * Supports bare IPv4s, hostnames, or `id=target` pairs.
 */
export function parseAxisnowEdgeList(raw, { prefix = 'axisnow', carrierAffinity = null } = {}) {
  if (!raw || !String(raw).trim()) return [];
  const entries = String(raw)
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const parsed = [];
  const seenIds = new Set();
  const seenTargets = new Set();
  const basePrefix = carrierAffinity ? `${prefix}_${carrierAffinity.toLowerCase()}` : prefix;

  for (let idx = 0; idx < entries.length; idx++) {
    const part = entries[idx];
    let explicitId = '';
    let rawTarget = part;
    const eq = part.indexOf('=');
    if (eq > 0) {
      explicitId = part.slice(0, eq).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
      rawTarget = part.slice(eq + 1).trim();
    }
    const target = normalizeTargetHost(rawTarget);
    if (!target || seenTargets.has(target)) continue;

    let baseId = explicitId || (entries.length === 1 && carrierAffinity ? basePrefix : `${basePrefix}_${idx + 1}`);
    let id = baseId;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${baseId}_${suffix++}`;
    }

    seenIds.add(id);
    seenTargets.add(target);
    const carrierTag = carrierAffinity ? `${carrierAffinity} ` : '';
    parsed.push({
      id,
      target,
      provider: 'axisnow-edge',
      role: 'edge',
      carrierAffinity: carrierAffinity || null,
      requireCloudflareRay: false,
      labelZh: `AxisNow 边缘 ${carrierTag}(${target})`,
      shortLabel: carrierAffinity
        ? `AX-${carrierAffinity}${entries.length > 1 ? `-${idx + 1}` : ''}`
        : `AX-EDGE${entries.length > 1 ? `-${idx + 1}` : ''}`,
    });
  }
  return parsed;
}

/**
 * Resolve unified routing configuration from environment variables so all scripts
 * agree on mode (`cn-subdomain` vs `apex-hybrid`), target DNS zone, fallback origin,
 * and AxisNow Edge / Cloudflare preferred pools.
 */
export function resolveHybridConfigFromEnv(env = process.env) {
  const mode = resolveRoutingMode(env.ROUTING_MODE);
  const isApexHybrid = mode === ROUTING_MODES.APEX_HYBRID;
  const saasZoneName = normalizeTargetHost(env.CF_SAAS_ZONE_NAME || '') || DEFAULT_ROOT_DOMAIN;

  const defaultDomain = isApexHybrid ? DEFAULT_ROOT_DOMAIN : DEFAULT_CN_HOST;
  const domain =
    normalizeTargetHost(
      env.DNS_DOMAIN || (isApexHybrid ? env.PRIMARY_HOST : env.CF_CN_HOST) || defaultDomain
    ) || defaultDomain;

  const requestHost =
    normalizeTargetHost(
      env.REQUEST_HOST || (isApexHybrid ? env.PRIMARY_HOST || domain : env.CF_CN_HOST || domain)
    ) || domain;

  const defaultFallback =
    saasZoneName && saasZoneName !== DEFAULT_ROOT_DOMAIN
      ? `fallback.${saasZoneName}`
      : DEFAULT_FALLBACK_TARGET;
  const fallbackTarget = normalizeTargetHost(env.CF_FALLBACK_TARGET || defaultFallback) || defaultFallback;

  const apexAOnlyRaw = String(env.APEX_A_ONLY ?? '').trim().toLowerCase();
  const apexAOnly =
    apexAOnlyRaw === 'true' || apexAOnlyRaw === '1'
      ? true
      : apexAOnlyRaw === 'false' || apexAOnlyRaw === '0'
        ? false
        : isApexHybrid && domain === DEFAULT_ROOT_DOMAIN;

  const maxARecords = Math.max(1, Math.min(4, Number(env.MAX_A_RECORDS_PER_LINE || (isApexHybrid ? 2 : 1))));

  return {
    mode,
    isApexHybrid,
    domain,
    requestHost,
    saasZoneName,
    fallbackTarget,
    fallbackIpsEnv: String(env.CF_FALLBACK_IPS || '').trim(),
    apexAOnly,
    maxARecords,
    axisnowEnv: String(env.AXISNOW_CN_IPS || env.AXISNOW_EDGE_IPS || '').trim(),
    axisnowCarrierOverrides: {
      CT: String(env.AXISNOW_CT_IP || env.AXISNOW_CT_IPS || '').trim(),
      CU: String(env.AXISNOW_CU_IP || env.AXISNOW_CU_IPS || '').trim(),
      CMCC: String(env.AXISNOW_CM_IP || env.AXISNOW_CM_IPS || env.AXISNOW_CMCC_IP || '').trim(),
    },
    preferredEnv: String(env.CF_PREFERRED_DOMAINS || '').trim(),
    carrierOverrides: {
      CT: String(env.CT_PREFERRED_DOMAIN || '').trim(),
      CU: String(env.CU_PREFERRED_DOMAIN || '').trim(),
      CMCC: String(env.CM_PREFERRED_DOMAIN || '').trim(),
    },
    retireCnRedirect:
      String(env.RETIRE_CN_REDIRECT || '')
        .trim()
        .toLowerCase() === 'true',
  };
}

/**
 * Build the ordered candidate pool for probing and DNS synchronization.
 * Always places the official Cloudflare SaaS fallback origin (`cf_fallback`) first
 * as baseline + overseas default + fail-safe fallback, followed by any configured
 * AxisNow Edge EIPs (mainland primary), then Cloudflare preferred domains (failover).
 */
export function buildPreferredCandidatePool({
  preferredEnv = '',
  fallbackTarget = DEFAULT_FALLBACK_TARGET,
  cnHost = DEFAULT_CN_HOST,
  requestHost = '',
  carrierOverrides = {},
  axisnowEnv = '',
  axisnowCarrierOverrides = {},
  includeDefaultsWhenUnset = true,
} = {}) {
  const normalizedHost = normalizeTargetHost(requestHost || cnHost) || DEFAULT_CN_HOST;
  const normalizedFallback = normalizeTargetHost(fallbackTarget) || DEFAULT_FALLBACK_TARGET;

  const pool = [];
  const seenIds = new Set();
  const seenTargets = new Set();

  const pushCandidate = (item) => {
    if (!item.target || seenTargets.has(item.target)) return;
    let id = item.id;
    let suffix = 2;
    while (seenIds.has(id)) {
      id = `${item.id}_${suffix++}`;
    }
    seenIds.add(id);
    seenTargets.add(item.target);
    const provider =
      item.provider ||
      (item.role === 'fallback'
        ? 'cloudflare-saas-fallback'
        : item.role === 'edge'
          ? 'axisnow-edge'
          : 'cloudflare-preferred');
    const requireCloudflareRay =
      typeof item.requireCloudflareRay === 'boolean'
        ? item.requireCloudflareRay
        : provider !== 'axisnow-edge';
    pool.push({
      id,
      origin: `https://${normalizedHost}`,
      host: normalizedHost,
      requestHost: normalizedHost,
      connectHost: item.target,
      target: item.target,
      recordType: isIpv4Address(item.target) ? 'A' : 'CNAME',
      provider,
      role: item.role,
      carrierAffinity: item.carrierAffinity || null,
      labelZh: item.labelZh,
      shortLabel: item.shortLabel,
      enabled: true,
      tlsVerified: true,
      requireCloudflareRay,
      priority: pool.length + 1,
    });
  };

  // 1. Official Cloudflare for SaaS fallback origin (baseline + overseas default + auto-failover)
  pushCandidate({
    id: FALLBACK_CANDIDATE_ID,
    target: normalizedFallback,
    role: 'fallback',
    provider: 'cloudflare-saas-fallback',
    requireCloudflareRay: true,
    labelZh: `Cloudflare 官方回退源 (${normalizedFallback})`,
    shortLabel: 'CF-FALLBACK',
  });

  // 2. AxisNow Edge EIPs (Mainland China primary reverse-proxy nodes, 0 CF Worker quota)
  for (const item of parseAxisnowEdgeList(axisnowEnv)) {
    pushCandidate(item);
  }
  const axisnowCarrierEntries = [
    ['CT', axisnowCarrierOverrides.CT || axisnowCarrierOverrides.ct || ''],
    ['CU', axisnowCarrierOverrides.CU || axisnowCarrierOverrides.cu || ''],
    ['CMCC', axisnowCarrierOverrides.CMCC || axisnowCarrierOverrides.CM || axisnowCarrierOverrides.cm || ''],
  ];
  for (const [carrierId, rawVal] of axisnowCarrierEntries) {
    if (!rawVal || !String(rawVal).trim()) continue;
    for (const item of parseAxisnowEdgeList(rawVal, { carrierAffinity: carrierId })) {
      const existing = pool.find((p) => p.target === item.target);
      if (existing) {
        if (!existing.carrierAffinity) existing.carrierAffinity = carrierId;
        continue;
      }
      pushCandidate(item);
    }
  }

  // 3. User-specified Cloudflare preferred pool or built-in defaults (auto-failover / carrier acceleration)
  const configured = parsePreferredDomainList(preferredEnv);
  const preferredList =
    configured.length > 0
      ? configured
      : includeDefaultsWhenUnset
        ? DEFAULT_PREFERRED_DOMAINS
        : [];

  for (const item of preferredList) {
    pushCandidate({
      ...item,
      role: 'preferred',
      provider: 'cloudflare-preferred',
      requireCloudflareRay: true,
    });
  }

  // 4. Optional per-carrier Cloudflare preferred domain / IPv4 overrides (CT/CU/CMCC)
  const carrierOverrideEntries = [
    ['CT', 'ct_pref', carrierOverrides.CT || carrierOverrides.ct || ''],
    ['CU', 'cu_pref', carrierOverrides.CU || carrierOverrides.cu || ''],
    ['CMCC', 'cm_pref', carrierOverrides.CMCC || carrierOverrides.CM || carrierOverrides.cm || ''],
  ];

  for (const [carrierId, id, rawVal] of carrierOverrideEntries) {
    if (!rawVal || !String(rawVal).trim()) continue;
    for (const parsedItem of parsePreferredDomainList(rawVal)) {
      const target = parsedItem.target;
      if (!target) continue;
      const existing = pool.find((p) => p.target === target);
      if (existing) {
        if (!existing.carrierAffinity) existing.carrierAffinity = carrierId;
        continue;
      }
      pushCandidate({
        id,
        target,
        role: 'preferred',
        provider: 'cloudflare-preferred',
        requireCloudflareRay: true,
        carrierAffinity: carrierId,
        labelZh: `${carrierId} 专用优选 (${target})`,
        shortLabel: `${carrierId}-PREF`,
      });
    }
  }

  return pool;
}

