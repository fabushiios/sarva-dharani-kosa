/**
 * scripts/lib/cf-preferred-domains.mjs
 *
 * Shared configuration & candidate-pool parser for Cloudflare for SaaS
 * preferred-domain (优选域名) domestic acceleration on `cn.sarvakosa.com`.
 *
 * Keeps a single source of truth across:
 *   - scripts/probe-china-carriers.mjs
 *   - scripts/sync-china-carrier-dns.mjs
 *   - scripts/verify-cf-preferred-domains.mjs
 */

export const DEFAULT_ROOT_DOMAIN = 'sarvakosa.com';
export const DEFAULT_CN_HOST = 'cn.sarvakosa.com';
export const DEFAULT_FALLBACK_TARGET = 'fallback.sarvakosa.com';
export const DEFAULT_PAGES_ORIGIN = 'sarva-dharani-kosa.pages.dev';
export const FALLBACK_CANDIDATE_ID = 'cf_fallback';

/**
 * Curated built-in community Cloudflare preferred CNAME candidate pool.
 * Can be completely overridden at runtime via GitHub Repository Variable
 * `CF_PREFERRED_DOMAINS` (comma-separated hostnames or `id=hostname` entries)
 * and/or per-carrier variables `CT_PREFERRED_DOMAIN`, `CU_PREFERRED_DOMAIN`,
 * `CM_PREFERRED_DOMAIN`.
 *
 * Every candidate is actively measured across China Telecom / Unicom / Mobile
 * using exact TLS SNI + HTTP Host = `cn.sarvakosa.com`, and verified against
 * hijacks/redirects before any DNSPod record update. If all preferred domains
 * degrade, traffic automatically falls back to `fallback.sarvakosa.com`.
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
    id: 'cf_2020111',
    target: 'cdn.2020111.xyz',
    labelZh: '优选域名 cdn.2020111.xyz',
    shortLabel: 'YX-2020111',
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
 * Build the ordered candidate pool for probing and DNS synchronization.
 * Always places the official Cloudflare SaaS fallback origin (`cf_fallback`) first
 * as baseline + fail-safe fallback, followed by preferred domains and optional
 * per-carrier preferred overrides.
 */
export function buildPreferredCandidatePool({
  preferredEnv = '',
  fallbackTarget = DEFAULT_FALLBACK_TARGET,
  cnHost = DEFAULT_CN_HOST,
  carrierOverrides = {},
  includeDefaultsWhenUnset = true,
} = {}) {
  const normalizedCn = normalizeTargetHost(cnHost) || DEFAULT_CN_HOST;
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
    pool.push({
      id,
      origin: `https://${normalizedCn}`,
      host: normalizedCn,
      requestHost: normalizedCn,
      connectHost: item.target,
      target: item.target,
      recordType: isIpv4Address(item.target) ? 'A' : 'CNAME',
      provider: item.role === 'fallback' ? 'cloudflare-saas-fallback' : 'cloudflare-preferred',
      role: item.role,
      carrierAffinity: item.carrierAffinity || null,
      labelZh: item.labelZh,
      shortLabel: item.shortLabel,
      enabled: true,
      tlsVerified: true,
      requireCloudflareRay: true,
      priority: pool.length + 1,
    });
  };

  // 1. Official Cloudflare for SaaS fallback origin (baseline + default line + auto-failover)
  pushCandidate({
    id: FALLBACK_CANDIDATE_ID,
    target: normalizedFallback,
    role: 'fallback',
    labelZh: `Cloudflare 官方回退源 (${normalizedFallback})`,
    shortLabel: 'CF-FALLBACK',
  });

  // 2. User-specified preferred pool or built-in defaults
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
    });
  }

  // 3. Optional per-carrier preferred domain overrides (CT/CU/CMCC)
  const carrierOverrideEntries = [
    ['CT', 'ct_pref', carrierOverrides.CT || carrierOverrides.ct || ''],
    ['CU', 'cu_pref', carrierOverrides.CU || carrierOverrides.cu || ''],
    ['CMCC', 'cm_pref', carrierOverrides.CMCC || carrierOverrides.CM || carrierOverrides.cm || ''],
  ];

  for (const [carrierId, id, rawVal] of carrierOverrideEntries) {
    if (!rawVal || !String(rawVal).trim()) continue;
    const target = normalizeTargetHost(rawVal);
    if (!target) continue;
    // If target already in pool, tag its carrierAffinity without duplicating probes.
    const existing = pool.find((p) => p.target === target);
    if (existing) {
      if (!existing.carrierAffinity) existing.carrierAffinity = carrierId;
      continue;
    }
    pushCandidate({
      id,
      target,
      role: 'preferred',
      carrierAffinity: carrierId,
      labelZh: `${carrierId} 专用优选 (${target})`,
      shortLabel: `${carrierId}-PREF`,
    });
  }

  return pool;
}
