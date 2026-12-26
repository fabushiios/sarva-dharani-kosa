#!/usr/bin/env node
/**
 * scripts/probe-china-carriers.mjs
 *
 * Real-Time Mainland China Three-Carrier (Telecom / Unicom / Mobile) + Overseas Prober
 * for Cloudflare for SaaS Preferred Domains (优选域名), powered by Globalping API
 * (`https://api.globalping.io/v1`).
 *
 * Features:
 * - Probes the official Cloudflare for SaaS fallback origin (`fallback.sarvakosa.com`)
 *   and every candidate preferred domain (configured via `CF_PREFERRED_DOMAINS` /
 *   `CT_PREFERRED_DOMAIN` / `CU_PREFERRED_DOMAIN` / `CM_PREFERRED_DOMAIN` or built-in defaults)
 *   using Globalping's HTTP Host/SNI override (`target = <preferred-domain>`,
 *   `measurementOptions.request.host = cn.sarvakosa.com`).
 * - Targets authentic Mainland China carrier ASNs:
 *     * CT   (中国电信): AS4134, AS4809, AS23650, AS4812
 *     * CU   (中国联通): AS4837, AS9929, AS17621, AS17623
 *     * CMCC (中国移动): AS9808, AS56040, AS56041, AS56045, AS24445, AS24444
 *     * OVERSEAS (海外): HK, SG, US
 * - Enforces anti-hijack response checks on preferred domains: requires HTTP 200 (never 3xx
 *   BYOIP hijack redirects), valid `cf-ray` header, and HTML content-type on `/`.
 * - Resilience: if a single third-party preferred domain goes offline (NXDOMAIN/unreachable),
 *   it scores as unavailable without blocking failover to healthy candidates or `cf_fallback`.
 *   If Globalping or the baseline `cf_fallback` lacks carrier coverage, fails closed and
 *   refuses to write a routing manifest.
 *
 * Usage:
 *   node scripts/probe-china-carriers.mjs \
 *     --preferred-pool \
 *     --request-host cn.sarvakosa.com \
 *     --fallback-target fallback.sarvakosa.com \
 *     --paths / \
 *     --write-manifest outputs/routing.json \
 *     --markdown outputs/probes.md \
 *     --json outputs/probes.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_CN_HOST,
  DEFAULT_FALLBACK_TARGET,
  FALLBACK_CANDIDATE_ID,
  buildPreferredCandidatePool,
  isIpv4Address,
  normalizeTargetHost,
  resolveHybridConfigFromEnv,
} from './lib/cf-preferred-domains.mjs';

export const GLOBALPING_API_BASE = 'https://api.globalping.io/v1';

export const CARRIER_ASN_MAP = {
  CT: new Set([4134, 4809, 23650, 4812, 4816, 17638, 17799, 23724, 134774, 141739]),
  CU: new Set([4837, 9929, 17621, 17622, 17623, 17816, 4808, 10099, 134542, 134543]),
  CMCC: new Set([
    9808, 56040, 56041, 56042, 56044, 56045, 56046, 56047, 56048, 24400, 24444, 24445, 24547,
    38019, 58453, 134810,
  ]),
};

export const CARRIER_LABELS = {
  CT: '中国电信',
  CU: '中国联通',
  CMCC: '中国移动',
  CN_OTHER: '大陆其他网络',
  OVERSEAS: '海外默认',
};

export const DEFAULT_ORIGINS = buildPreferredCandidatePool();

export const CARRIER_PROBE_GROUPS = [
  {
    carrier: 'CT',
    locations: [
      { country: 'CN', asn: 4134, limit: 3 },
      { country: 'CN', asn: 23650, limit: 2 },
    ],
  },
  {
    carrier: 'CU',
    locations: [
      { country: 'CN', asn: 4837, limit: 4 },
      { country: 'CN', asn: 9929, limit: 1 },
      { country: 'CN', asn: 17621, limit: 2 },
      { country: 'CN', asn: 17623, limit: 2 },
      { country: 'CN', asn: 17816, limit: 1 },
    ],
  },
  {
    carrier: 'CMCC',
    locations: [
      { country: 'CN', asn: 9808, limit: 3 },
      { country: 'CN', asn: 56040, limit: 2 },
      { country: 'CN', asn: 56041, limit: 2 },
      { country: 'CN', asn: 56046, limit: 1 },
      { country: 'CN', asn: 56048, limit: 1 },
      { country: 'CN', asn: 24400, limit: 1 },
      { country: 'CN', asn: 24445, limit: 2 },
    ],
  },
  {
    carrier: 'OVERSEAS',
    locations: [
      { country: 'HK', limit: 1 },
      { country: 'SG', limit: 1 },
      { country: 'US', limit: 1 },
    ],
  },
];

export const DEFAULT_PROBE_LOCATIONS = CARRIER_PROBE_GROUPS.flatMap((g) => g.locations);

export function shouldProbeOriginForCarrier(originDesc, carrierId) {
  if (!originDesc) return false;
  if (originDesc.role === 'edge' && carrierId === 'OVERSEAS') {
    return false;
  }
  if (originDesc.carrierAffinity && originDesc.carrierAffinity !== carrierId) {
    return false;
  }
  return true;
}

export function classifyChinaCarrier(asn, networkName = '', country = 'CN') {
  const cc = String(country || '').trim().toUpperCase();
  if (cc && cc !== 'CN') {
    return 'OVERSEAS';
  }
  const numAsn = Number(asn);
  if (Number.isFinite(numAsn)) {
    if (CARRIER_ASN_MAP.CT.has(numAsn)) return 'CT';
    if (CARRIER_ASN_MAP.CU.has(numAsn)) return 'CU';
    if (CARRIER_ASN_MAP.CMCC.has(numAsn)) return 'CMCC';
  }
  const net = String(networkName || '');
  if (/china\s*telecom|chinanet|ctnet/i.test(net)) return 'CT';
  if (/china\s*unicom|cncgroup|china169/i.test(net)) return 'CU';
  if (/china\s*mobile|cmcc|cmnet|mobile\s*communications/i.test(net)) return 'CMCC';
  return 'CN_OTHER';
}

export function classifyEdgeResponseHeaders(headers = {}, providerHint = '') {
  const h = headers && typeof headers === 'object' ? headers : {};
  const cfCache = String(h['cf-cache-status'] || '').trim();
  const xCache = String(h['x-cache'] || h['x-edge-cache'] || '').trim();
  const cfRay = String(h['cf-ray'] || '').trim();
  const edgeMode = String(h['x-sarva-edge-mode'] || '').trim();
  const hasCf = Boolean(cfRay || cfCache);
  const cacheStatus = cfCache || xCache;
  const upperCache = cacheStatus.toUpperCase();
  const cacheHit = upperCache.includes('HIT') || upperCache === 'REVALIDATED';
  const pop = cfRay.includes('-') ? cfRay.split('-').pop() : '';

  let providerDetected = providerHint || 'unknown';
  if (providerHint === 'axisnow-edge') {
    providerDetected = 'axisnow-edge';
  } else if (hasCf) {
    providerDetected = edgeMode === 'cf-saas-preferred' ? 'cloudflare-saas' : 'cloudflare';
  }

  return {
    providerDetected,
    hasCfRay: Boolean(cfRay),
    cfRay,
    edgeMode,
    cacheStatus,
    cacheHit,
    pop: pop || (providerDetected === 'axisnow-edge' ? 'AXISNOW' : ''),
  };
}

export function evaluateGlobalpingSample(originDesc, reqPath, resultObj = {}) {
  const r = resultObj && typeof resultObj === 'object' ? resultObj : {};
  const h = r.headers && typeof r.headers === 'object' ? r.headers : {};
  const headerInfo = classifyEdgeResponseHeaders(h, originDesc?.provider || '');
  const statusCode = typeof r.statusCode === 'number' ? r.statusCode : null;
  const location = h.location ? String(h.location).trim() : '';
  const contentType = String(h['content-type'] || '').trim();
  const requireCfRay =
    typeof originDesc?.requireCloudflareRay === 'boolean'
      ? originDesc.requireCloudflareRay
      : originDesc?.provider !== 'axisnow-edge';

  let ok = false;
  let error = '';

  if (r.status !== 'finished') {
    error = String(r.rawOutput || r.status || 'failed')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
  } else if (statusCode >= 300 && statusCode < 400) {
    error = `Unexpected HTTP ${statusCode} redirect${location ? ` -> ${location}` : ''} (possible hijack or misconfig)`;
  } else if (statusCode !== 200) {
    error = `Unexpected HTTP ${statusCode ?? 'ERR'}`;
  } else if (requireCfRay && !headerInfo.hasCfRay) {
    error = 'Missing cf-ray header (non-Cloudflare edge response)';
  } else if (reqPath === '/' && contentType && !/text\/html/i.test(contentType)) {
    error = `Unexpected content-type: ${contentType}`;
  } else {
    ok = true;
  }

  return {
    ok,
    statusCode,
    location: location || null,
    contentType,
    ...headerInfo,
    error,
  };
}

export function buildGlobalpingHttpPayload(originDesc, reqPath, locations) {
  const connectHost = originDesc.connectHost || originDesc.target || originDesc.host;
  const requestHost = originDesc.requestHost || originDesc.host;
  const request = {
    method: 'HEAD',
    path: reqPath || '/',
  };
  if (requestHost && connectHost && requestHost.toLowerCase() !== connectHost.toLowerCase()) {
    request.host = requestHost;
  }
  return {
    type: 'http',
    target: connectHost,
    locations,
    measurementOptions: {
      protocol: 'HTTPS',
      request,
    },
  };
}

export function percentile(values, p) {
  const clean = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  if (clean.length === 1) return Math.round(clean[0]);
  const idx = Math.min(clean.length - 1, Math.max(0, Math.ceil((p / 100) * clean.length) - 1));
  return Math.round(clean[idx]);
}

export function computeCarrierMetrics(samples) {
  const list = Array.isArray(samples) ? samples : [];
  const sampleCount = list.length;
  let successCount = 0;
  let resetCount = 0;
  let timeoutCount = 0;
  let hijackOrRedirectCount = 0;
  let cacheHitCount = 0;
  const totals = [];
  const tcps = [];
  const tlss = [];
  const ttfbs = [];
  const ipStats = new Map();

  for (const s of list) {
    if (s.ok) {
      successCount += 1;
      if (typeof s.totalMs === 'number' && Number.isFinite(s.totalMs)) totals.push(s.totalMs);
      if (typeof s.tcpMs === 'number' && Number.isFinite(s.tcpMs)) tcps.push(s.tcpMs);
      if (typeof s.tlsMs === 'number' && Number.isFinite(s.tlsMs)) tlss.push(s.tlsMs);
      if (typeof s.ttfbMs === 'number' && Number.isFinite(s.ttfbMs)) ttfbs.push(s.ttfbMs);
      if (s.cacheHit) cacheHitCount += 1;
      if (s.resolvedIp && isIpv4Address(s.resolvedIp)) {
        const entry = ipStats.get(s.resolvedIp) || { count: 0, latencies: [] };
        entry.count += 1;
        if (typeof s.totalMs === 'number' && Number.isFinite(s.totalMs)) entry.latencies.push(s.totalMs);
        ipStats.set(s.resolvedIp, entry);
      }
    } else {
      const err = String(s.error || '').toLowerCase();
      if (err.includes('reset') || err.includes('econnreset')) resetCount += 1;
      if (err.includes('timeout') || err.includes('timed out')) timeoutCount += 1;
      if (err.includes('redirect') || err.includes('hijack') || err.includes('missing cf-ray')) {
        hijackOrRedirectCount += 1;
      }
    }
  }

  const failCount = sampleCount - successCount;
  const successRate = sampleCount > 0 ? Number((successCount / sampleCount).toFixed(4)) : 0;
  const p50TotalMs = percentile(totals, 50);
  const p90TotalMs = percentile(totals, 90);
  const p50TcpMs = percentile(tcps, 50);
  const p50TlsMs = percentile(tlss, 50);
  const p50TtfbMs = percentile(ttfbs, 50);
  const cacheHitRate = successCount > 0 ? Number((cacheHitCount / successCount).toFixed(4)) : 0;

  const healthyIps = Array.from(ipStats.entries())
    .sort((a, b) => {
      if (b[1].count !== a[1].count) return b[1].count - a[1].count;
      const latA = percentile(a[1].latencies, 50) ?? Number.POSITIVE_INFINITY;
      const latB = percentile(b[1].latencies, 50) ?? Number.POSITIVE_INFINITY;
      return latA - latB;
    })
    .map(([ip]) => ip);

  let compositeScore = Number.POSITIVE_INFINITY;
  if (successCount > 0 && p50TotalMs !== null) {
    const p90 = p90TotalMs ?? p50TotalMs;
    const latencyScore = 0.65 * p50TotalMs + 0.35 * p90;
    const availabilityPenalty = (1 - successRate) * 15000;
    compositeScore = Math.round(latencyScore + availabilityPenalty);
  }

  return {
    sampleCount,
    successCount,
    failCount,
    successRate,
    resetCount,
    timeoutCount,
    hijackOrRedirectCount,
    p50TotalMs,
    p90TotalMs,
    p50TcpMs,
    p50TlsMs,
    p50TtfbMs,
    cacheHitRate,
    compositeScore,
    healthyIps,
  };
}

export function decideCarrierWinner(carrierId, metricsByOrigin, opts = {}) {
  const minScoreGainMs = opts.minScoreGainMs ?? 120;
  const minScoreGainRatio = opts.minScoreGainRatio ?? 0.12;
  const previousWinnerId = opts.previousWinnerId || null;
  const defaultOriginId = opts.defaultOriginId || FALLBACK_CANDIDATE_ID;

  const entries = Object.entries(metricsByOrigin).filter(
    ([, m]) => m && typeof m.sampleCount === 'number' && m.sampleCount > 0
  );

  if (entries.length === 0) {
    return {
      recommendedOriginId: defaultOriginId,
      fallbackOriginId: null,
      rankedOriginIds: [],
      switched: false,
      reason: 'No probe samples available; retaining safe Cloudflare fallback origin',
    };
  }

  entries.sort((a, b) => {
    const sa = a[1].compositeScore;
    const sb = b[1].compositeScore;
    if (sa !== sb) return sa - sb;
    if (a[1].successRate !== b[1].successRate) return b[1].successRate - a[1].successRate;
    if (a[0] === defaultOriginId) return -1;
    if (b[0] === defaultOriginId) return 1;
    return a[0].localeCompare(b[0]);
  });

  const rankedOriginIds = entries.map(([id]) => id);
  let winnerId = entries[0][0];
  let winnerMetrics = entries[0][1];
  let fallbackId = entries[1]?.[0] || null;
  let reason = '';
  let switched = false;

  // Anti-flap hysteresis: keep previous healthy winner unless challenger beats it by >= 120ms & >= 12%
  if (previousWinnerId && metricsByOrigin[previousWinnerId] && previousWinnerId !== winnerId) {
    const prevM = metricsByOrigin[previousWinnerId];
    const prevHealthy = prevM.successRate >= 0.95 && Number.isFinite(prevM.compositeScore);
    if (prevHealthy && Number.isFinite(winnerMetrics.compositeScore)) {
      const gainMs = prevM.compositeScore - winnerMetrics.compositeScore;
      const gainRatio = prevM.compositeScore > 0 ? gainMs / prevM.compositeScore : 0;
      if (gainMs < minScoreGainMs || gainRatio < minScoreGainRatio) {
        fallbackId = winnerId;
        winnerId = previousWinnerId;
        winnerMetrics = prevM;
        reason = `Hysteresis kept ${previousWinnerId} (score ${prevM.compositeScore} vs challenger ${entries[0][0]} ${entries[0][1].compositeScore}; gain ${gainMs}ms < threshold)`;
      } else {
        switched = true;
      }
    } else {
      switched = true;
    }
  }

  if (!reason) {
    const runner = entries.find(([id]) => id !== winnerId);
    const runnerPart = runner
      ? `; runner-up ${runner[0]} ok=${Math.round(runner[1].successRate * 100)}% p50=${runner[1].p50TotalMs ?? 'N/A'}ms`
      : '';
    reason = `Winner ${winnerId}: ok=${Math.round(winnerMetrics.successRate * 100)}% p50=${winnerMetrics.p50TotalMs ?? 'N/A'}ms p90=${winnerMetrics.p90TotalMs ?? 'N/A'}ms score=${Number.isFinite(winnerMetrics.compositeScore) ? winnerMetrics.compositeScore : 'FAIL'}${runnerPart}`;
  }

  // Ensure rankedOriginIds puts the final (post-hysteresis) winner first.
  const orderedRanked = [winnerId, ...rankedOriginIds.filter((id) => id !== winnerId)];

  return {
    recommendedOriginId: winnerId,
    fallbackOriginId: fallbackId,
    rankedOriginIds: orderedRanked,
    switched,
    reason,
  };
}

/**
 * Evaluate Globalping measurement coverage with resilience against individual
 * dead third-party preferred domains or AxisNow Edge EIPs:
 * - Required origins (role !== 'preferred' && role !== 'edge', such as `cf_fallback` or live
 *   observation entries) MUST have >= 1 sample in every applicable carrier group; missing coverage fails closed.
 * - Optional preferred / AxisNow Edge candidates may have 0 samples (e.g. NXDOMAIN or dead EIP)
 *   without failing the entire run, provided every carrier still has baseline coverage — allowing
 *   the DNS scheduler to actively fail over to healthy AxisNow EIPs or Cloudflare preferred IPs.
 */
export function evaluateProbeCoverage(groups, origins, rawRows) {
  const requiredOrigins = origins.filter((o) => o.role !== 'preferred' && o.role !== 'edge');
  const optionalOrigins = origins.filter((o) => o.role === 'preferred' || o.role === 'edge');

  const missingRequiredCoverage = [];
  const degradedPreferredCandidates = [];

  for (const group of groups) {
    const carrierRows = rawRows.filter((r) => r.carrier === group.carrier);
    if (carrierRows.length === 0) {
      missingRequiredCoverage.push(`${group.carrier}/*`);
      continue;
    }
    for (const o of requiredOrigins) {
      if (!shouldProbeOriginForCarrier(o, group.carrier)) continue;
      if (!carrierRows.some((r) => r.originId === o.id)) {
        missingRequiredCoverage.push(`${group.carrier}/${o.id}`);
      }
    }
    for (const o of optionalOrigins) {
      if (!shouldProbeOriginForCarrier(o, group.carrier)) continue;
      if (!carrierRows.some((r) => r.originId === o.id)) {
        degradedPreferredCandidates.push(`${group.carrier}/${o.id}`);
      }
    }
  }

  return {
    complete: missingRequiredCoverage.length === 0,
    missingCoverage: missingRequiredCoverage,
    degradedPreferredCandidates,
  };
}

export function buildRoutingManifest(
  existingManifest,
  carrierResults,
  origins = DEFAULT_ORIGINS,
  generatedAt = new Date().toISOString()
) {
  const base = existingManifest && typeof existingManifest === 'object' ? existingManifest : {};
  const fallbackOrigin = origins.find((o) => o.role === 'fallback') || origins[0];
  const hasAxisnowEdge = origins.some((o) => o.provider === 'axisnow-edge' || o.role === 'edge');
  const carriersOut = {};

  for (const carrierId of ['CT', 'CU', 'CMCC', 'OVERSEAS']) {
    const entry = carrierResults[carrierId];
    if (!entry) continue;
    const compactMetrics = {};
    for (const [oid, m] of Object.entries(entry.metricsByOrigin || {})) {
      compactMetrics[oid] = {
        successRate: m.successRate,
        p50Ms: m.p50TotalMs,
        p90Ms: m.p90TotalMs,
        sampleCount: m.sampleCount,
        compositeScore: Number.isFinite(m.compositeScore) ? m.compositeScore : null,
        healthyIps: Array.isArray(m.healthyIps) ? m.healthyIps : [],
      };
    }
    carriersOut[carrierId] = {
      nameZh: CARRIER_LABELS[carrierId] || carrierId,
      recommendedOriginId: entry.decision.recommendedOriginId,
      fallbackOriginId: entry.decision.fallbackOriginId,
      rankedOriginIds: entry.decision.rankedOriginIds || [entry.decision.recommendedOriginId],
      reason: entry.decision.reason,
      metrics: compactMetrics,
    };
  }

  const requestHost = fallbackOrigin?.requestHost || DEFAULT_CN_HOST;
  const strategy =
    hasAxisnowEdge || requestHost === 'sarvakosa.com'
      ? 'apex-hybrid-axisnow-cf'
      : 'cloudflare-saas-preferred-domains';

  return {
    version: 2,
    strategy,
    generatedAt,
    source: 'globalping-three-carrier-live-probe',
    requestHost,
    fallbackOriginId: fallbackOrigin?.id || FALLBACK_CANDIDATE_ID,
    cacheTtlMs: base.cacheTtlMs || 600000,
    origins: origins.map((o) => ({
      id: o.id,
      origin: o.origin,
      host: o.host,
      requestHost: o.requestHost || o.host,
      connectHost: o.connectHost || o.target || o.host,
      target: o.target || o.connectHost || o.host,
      recordType: o.recordType || (isIpv4Address(o.target || o.connectHost || o.host) ? 'A' : 'CNAME'),
      provider: o.provider,
      role: o.role || 'live',
      carrierAffinity: o.carrierAffinity || null,
      requireCloudflareRay:
        typeof o.requireCloudflareRay === 'boolean'
          ? o.requireCloudflareRay
          : o.provider !== 'axisnow-edge',
      labelZh: o.labelZh,
      shortLabel: o.shortLabel,
      enabled: o.enabled !== false,
      tlsVerified: o.tlsVerified !== false,
      priority: o.priority ?? 10,
    })),
    carriers: carriersOut,
  };
}

/**
 * Parse `--origins` entries supporting both:
 *   - `id=https://host` (direct live hostname)
 *   - `id=connectHost@requestHost` (Cloudflare SaaS / AxisNow Edge / preferred domain with Host/SNI override)
 */
export function parseOriginsFlag(raw, defaultRequestHost = '') {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, idx) => {
      const eq = part.indexOf('=');
      if (eq <= 0) {
        throw new Error(
          `Invalid origin entry (expected id=https://host or id=connectHost@requestHost): ${part}`
        );
      }
      const id = part.slice(0, eq).trim();
      const spec = part.slice(eq + 1).trim();
      let connectHost = '';
      let requestHost = '';

      if (spec.includes('@') && !/^https?:\/\//i.test(spec)) {
        const [conn, reqHost] = spec.split('@');
        connectHost = normalizeTargetHost(conn);
        requestHost = normalizeTargetHost(reqHost || defaultRequestHost);
      } else if (/^https?:\/\//i.test(spec)) {
        const u = new URL(spec);
        connectHost = u.hostname.toLowerCase();
        requestHost = defaultRequestHost ? normalizeTargetHost(defaultRequestHost) : connectHost;
      } else {
        connectHost = normalizeTargetHost(spec);
        requestHost = defaultRequestHost ? normalizeTargetHost(defaultRequestHost) : connectHost;
      }

      if (!connectHost || !requestHost) {
        throw new Error(`Invalid origin host specification: ${part}`);
      }

      const isAxisnow = /^(?:axisnow|ax_)/i.test(id);
      const role =
        id === FALLBACK_CANDIDATE_ID
          ? 'fallback'
          : isAxisnow
            ? 'edge'
            : connectHost !== requestHost
              ? 'preferred'
              : 'live';

      const provider =
        role === 'fallback'
          ? 'cloudflare-saas-fallback'
          : role === 'edge'
            ? 'axisnow-edge'
            : role === 'preferred'
              ? 'cloudflare-preferred'
              : 'cloudflare';

      return {
        id,
        origin: `https://${requestHost}`,
        host: requestHost,
        requestHost,
        connectHost,
        target: connectHost,
        recordType: isIpv4Address(connectHost) ? 'A' : 'CNAME',
        provider,
        role,
        carrierAffinity: null,
        labelZh:
          role === 'fallback'
            ? `Cloudflare 官方回退源 (${connectHost})`
            : role === 'edge'
              ? `AxisNow 边缘 (${connectHost})`
              : role === 'preferred'
                ? `优选域名 ${connectHost}`
                : `入口 (${connectHost})`,
        shortLabel: id.toUpperCase(),
        enabled: true,
        tlsVerified: true,
        requireCloudflareRay: !isAxisnow && !(role === 'live' && requestHost === 'sarvakosa.com'),
        priority: idx + 1,
      };
    });
}

async function gpFetch(endpoint, options = {}) {
  const headers = {
    'User-Agent': 'sarva-dharani-kosa-carrier-probe/2.0',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
  };
  const token = process.env.GLOBALPING_API_TOKEN || '';
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const resp = await fetch(`${GLOBALPING_API_BASE}${endpoint}`, {
    signal: AbortSignal.timeout(20000),
    ...options,
    headers,
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`Globalping API ${endpoint} HTTP ${resp.status}: ${txt.slice(0, 200)}`);
  }
  return resp.json();
}

async function runGlobalpingHttpMeasurement(originDesc, reqPath, locations) {
  const payload = buildGlobalpingHttpPayload(originDesc, reqPath, locations);
  const created = await gpFetch('/measurements', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  const id = created.id;
  for (let attempt = 0; attempt < 35; attempt++) {
    await new Promise((r) => setTimeout(r, 1500));
    const data = await gpFetch(`/measurements/${id}`);
    if (data.status !== 'in-progress') {
      return data;
    }
  }
  return gpFetch(`/measurements/${id}`);
}

function escapeCsvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function formatMarkdownReport(generatedAt, origins, paths, carrierResults, rawRows, coverage) {
  if (rawRows.length === 0) {
    return `# 三网优选域名测速未完成\n\n时间：${generatedAt}\n\n有效样本为 0；没有测速结论，没有写入路由清单，也不能据此切换 DNS。具体 API 错误见 JSON 的 measurementErrors。\n`;
  }

  const lines = [
    `# 中国大陆三网与海外 Cloudflare 优选域名实时 HTTPS 测速报告`,
    ``,
    `- **测试时间 (UTC)**: ${generatedAt}`,
    `- **探测路径**: ${paths.map((p) => `\`${p}\``).join(', ')}`,
    `- **候选入口**: ${origins
      .map((o) =>
        o.connectHost !== o.requestHost
          ? `\`${o.id}\` (${o.connectHost} → Host: ${o.requestHost})`
          : `\`${o.id}\` (${o.connectHost})`
      )
      .join(' | ')}`,
    `- **总样本数**: ${rawRows.length}`,
  ];

  if (coverage?.degradedPreferredCandidates?.length) {
    lines.push(
      `- **失联/异常优选候选（已自动降级跳过）**: ${coverage.degradedPreferredCandidates.map((x) => `\`${x}\``).join(', ')}`
    );
  }

  lines.push(
    ``,
    `## 三网优选域名推荐调度汇总`,
    ``,
    `| 运营商 | 推荐候选（同步前另需直连 TLS+内容复核） | 备用候选 | 各候选实测 (成功率 / P50 / P90 / 综合分) | 决策说明 |`,
    `| --- | --- | --- | --- | --- |`
  );

  for (const cid of ['CT', 'CU', 'CMCC', 'OVERSEAS']) {
    const entry = carrierResults[cid];
    if (!entry) continue;
    const summaryParts = origins.map((o) => {
      const m = entry.metricsByOrigin[o.id];
      if (!m || m.sampleCount === 0) return `${o.shortLabel}: N/A`;
      const pct = Math.round(m.successRate * 100);
      const p50 = m.p50TotalMs !== null ? `${m.p50TotalMs}ms` : 'FAIL';
      const p90 = m.p90TotalMs !== null ? `${m.p90TotalMs}ms` : 'FAIL';
      const sc = Number.isFinite(m.compositeScore) ? m.compositeScore : '∞';
      return `${o.shortLabel}: ${pct}% (${m.successCount}/${m.sampleCount}) P50=${p50} P90=${p90} score=${sc}`;
    });
    lines.push(
      `| ${CARRIER_LABELS[cid]} (${cid}) | \`${entry.decision.recommendedOriginId}\` | ${entry.decision.fallbackOriginId ? `\`${entry.decision.fallbackOriginId}\`` : '无'} | ${summaryParts.join('<br>')} | ${entry.decision.reason} |`
    );
  }

  lines.push(
    ``,
    `## 原始节点探测明细`,
    ``,
    `| 运营商 | 城市 | ASN | 网络 | 候选 | 连接目标 | Host/SNI | 路径 | 结果 | 状态码 | 解析 IP | 总耗时 | TCP | TLS | TTFB | CF缓存 | POP/错误 |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`
  );

  for (const row of rawRows) {
    lines.push(
      `| ${row.carrier} | ${row.city} | AS${row.asn} | ${row.network} | ${row.originId} | \`${row.connectHost}\` | \`${row.requestHost}\` | \`${row.path}\` | ${row.ok ? 'OK' : 'FAIL'} | ${row.statusCode ?? '-'} | ${row.resolvedIp || '-'} | ${row.totalMs ?? '-'}ms | ${row.tcpMs ?? '-'}ms | ${row.tlsMs ?? '-'}ms | ${row.ttfbMs ?? '-'}ms | ${row.cacheStatus || '-'} | ${row.ok ? row.pop || '-' : row.error || 'failed'} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

export function parseCliArgs(argv, env = process.env) {
  const hybrid = resolveHybridConfigFromEnv(env);
  const args = {
    paths: ['/'],
    usePreferredPool: false,
    preferredRaw: hybrid.preferredEnv,
    axisnowRaw: hybrid.axisnowEnv,
    fallbackTarget: hybrid.fallbackTarget,
    requestHost: hybrid.requestHost,
    originsFlag: '',
    writeManifest: '',
    csvOut: '',
    mdOut: '',
    jsonOut: '',
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--paths' && argv[i + 1]) {
      args.paths = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--origins' && argv[i + 1]) {
      args.originsFlag = argv[++i];
    } else if (a === '--preferred-pool') {
      args.usePreferredPool = true;
    } else if (a === '--preferred' && argv[i + 1]) {
      args.usePreferredPool = true;
      args.preferredRaw = argv[++i];
    } else if (a === '--axisnow' && argv[i + 1]) {
      args.usePreferredPool = true;
      args.axisnowRaw = argv[++i];
    } else if (a === '--fallback-target' && argv[i + 1]) {
      args.fallbackTarget = argv[++i];
    } else if (a === '--request-host' && argv[i + 1]) {
      args.requestHost = argv[++i];
    } else if (a === '--write-manifest' && argv[i + 1]) {
      args.writeManifest = argv[++i];
    } else if (a === '--csv' && argv[i + 1]) {
      args.csvOut = argv[++i];
    } else if (a === '--markdown' && argv[i + 1]) {
      args.mdOut = argv[++i];
    } else if (a === '--json' && argv[i + 1]) {
      args.jsonOut = argv[++i];
    }
  }

  let origins;
  if (args.originsFlag && !args.usePreferredPool) {
    origins = parseOriginsFlag(args.originsFlag);
  } else {
    origins = buildPreferredCandidatePool({
      preferredEnv: args.preferredRaw,
      fallbackTarget: args.fallbackTarget,
      requestHost: args.requestHost,
      axisnowEnv: args.axisnowRaw,
      axisnowCarrierOverrides: hybrid.axisnowCarrierOverrides,
      carrierOverrides: hybrid.carrierOverrides,
      includeDefaultsWhenUnset: true,
    });
    if (args.originsFlag) {
      for (const item of parseOriginsFlag(args.originsFlag, args.requestHost)) {
        if (!origins.some((o) => o.id === item.id || o.connectHost === item.connectHost)) {
          origins.push(item);
        }
      }
    }
  }

  return {
    ...args,
    origins,
  };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2), process.env);
  const generatedAt = new Date().toISOString();

  let existingManifest = null;
  if (args.writeManifest && fs.existsSync(args.writeManifest)) {
    try {
      existingManifest = JSON.parse(fs.readFileSync(args.writeManifest, 'utf8'));
    } catch {
      existingManifest = null;
    }
  }

  const rawRows = [];
  const measurementErrors = [];
  for (const reqPath of args.paths) {
    for (const originDesc of args.origins) {
      for (const group of CARRIER_PROBE_GROUPS) {
        if (!shouldProbeOriginForCarrier(originDesc, group.carrier)) {
          continue;
        }
        const targetLabel =
          originDesc.connectHost !== originDesc.requestHost
            ? `${originDesc.connectHost} (Host: ${originDesc.requestHost}${reqPath})`
            : `${originDesc.connectHost}${reqPath}`;
        console.log(`🔎 Probing ${originDesc.id} -> ${targetLabel} [${group.carrier}] via Globalping...`);
        let res;
        try {
          res = await runGlobalpingHttpMeasurement(originDesc, reqPath, group.locations);
        } catch (err) {
          measurementErrors.push({
            originId: originDesc.id,
            connectHost: originDesc.connectHost,
            requestHost: originDesc.requestHost,
            path: reqPath,
            carrier: group.carrier,
            error: err instanceof Error ? err.message : String(err),
          });
          console.warn(
            `⚠️ Skipping ${originDesc.id} (${originDesc.connectHost}) [${group.carrier}]: ${err instanceof Error ? err.message : String(err)}`
          );
          continue;
        }
        for (const item of res.results || []) {
          const probe = item.probe || {};
          const r = item.result || {};
          const t = r.timings || {};
          const carrier = classifyChinaCarrier(probe.asn, probe.network, probe.country);
          const evaluated = evaluateGlobalpingSample(originDesc, reqPath, r);

          rawRows.push({
            timestamp: generatedAt,
            carrier,
            country: probe.country || '',
            city: probe.city || '',
            asn: probe.asn || 0,
            network: probe.network || '',
            originId: originDesc.id,
            host: originDesc.requestHost,
            connectHost: originDesc.connectHost,
            requestHost: originDesc.requestHost,
            path: reqPath,
            ok: evaluated.ok,
            statusCode: evaluated.statusCode,
            resolvedIp: r.resolvedAddress || '',
            totalMs: typeof t.total === 'number' ? Math.round(t.total) : null,
            dnsMs: typeof t.dns === 'number' ? Math.round(t.dns) : null,
            tcpMs: typeof t.tcp === 'number' ? Math.round(t.tcp) : null,
            tlsMs: typeof t.tls === 'number' ? Math.round(t.tls) : null,
            ttfbMs: typeof t.firstByte === 'number' ? Math.round(t.firstByte) : null,
            cacheStatus: evaluated.cacheStatus,
            cacheHit: evaluated.cacheHit,
            pop: evaluated.pop,
            edgeMode: evaluated.edgeMode,
            error: evaluated.error,
          });
        }
      }
    }
  }

  const defaultOriginId = args.origins.find((o) => o.role === 'fallback')?.id || args.origins[0]?.id || FALLBACK_CANDIDATE_ID;
  const carrierResults = {};
  for (const carrierId of ['CT', 'CU', 'CMCC', 'OVERSEAS']) {
    const metricsByOrigin = {};
    for (const o of args.origins) {
      const samples = rawRows.filter((r) => r.carrier === carrierId && r.originId === o.id);
      metricsByOrigin[o.id] = computeCarrierMetrics(samples);
    }
    const previousWinnerId = existingManifest?.carriers?.[carrierId]?.recommendedOriginId || null;
    const decision = decideCarrierWinner(carrierId, metricsByOrigin, {
      previousWinnerId,
      defaultOriginId,
    });
    carrierResults[carrierId] = { metricsByOrigin, decision };
  }

  const manifest = buildRoutingManifest(existingManifest, carrierResults, args.origins, generatedAt);
  const coverage = evaluateProbeCoverage(CARRIER_PROBE_GROUPS, args.origins, rawRows);

  console.log('\n=== 三网优选域名实时探测与调度结论 ===');
  for (const cid of ['CT', 'CU', 'CMCC', 'OVERSEAS']) {
    const c = manifest.carriers[cid];
    if (!c) continue;
    console.log(
      `  • ${c.nameZh} (${cid}): 推荐=${c.recommendedOriginId}, 备用=${c.fallbackOriginId ?? '无'} | ${c.reason}`
    );
  }

  if (args.writeManifest && coverage.complete) {
    fs.mkdirSync(path.dirname(path.resolve(args.writeManifest)), { recursive: true });
    fs.writeFileSync(args.writeManifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`✅ Updated routing manifest: ${args.writeManifest}`);
  }

  if (args.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(args.jsonOut)), { recursive: true });
    fs.writeFileSync(
      args.jsonOut,
      `${JSON.stringify(
        {
          generatedAt,
          complete: coverage.complete,
          missingCoverage: coverage.missingCoverage,
          degradedPreferredCandidates: coverage.degradedPreferredCandidates,
          measurementErrors,
          manifest: coverage.complete ? manifest : null,
          carrierResults,
          rawRows,
        },
        null,
        2
      )}\n`,
      'utf8'
    );
    console.log(`✅ Wrote JSON report: ${args.jsonOut}`);
  }

  if (args.csvOut) {
    const cols = [
      'timestamp',
      'carrier',
      'country',
      'city',
      'asn',
      'network',
      'originId',
      'connectHost',
      'requestHost',
      'path',
      'ok',
      'statusCode',
      'resolvedIp',
      'totalMs',
      'dnsMs',
      'tcpMs',
      'tlsMs',
      'ttfbMs',
      'cacheStatus',
      'pop',
      'edgeMode',
      'error',
    ];
    const csvLines = [
      cols.join(','),
      ...rawRows.map((row) => cols.map((c) => escapeCsvCell(row[c])).join(',')),
    ];
    fs.mkdirSync(path.dirname(path.resolve(args.csvOut)), { recursive: true });
    fs.writeFileSync(args.csvOut, `${csvLines.join('\n')}\n`, 'utf8');
    console.log(`✅ Wrote CSV report: ${args.csvOut}`);
  }

  if (args.mdOut) {
    const md = formatMarkdownReport(generatedAt, args.origins, args.paths, carrierResults, rawRows, coverage);
    fs.mkdirSync(path.dirname(path.resolve(args.mdOut)), { recursive: true });
    fs.writeFileSync(args.mdOut, md, 'utf8');
    console.log(`✅ Wrote Markdown report: ${args.mdOut}`);
  }

  if (!coverage.complete) {
    throw new Error(
      `Incomplete baseline probe coverage (${coverage.missingCoverage.join(', ')}). No routing manifest written. Check measurementErrors in the JSON report.`
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('❌ [probe-china-carriers] Failed:', err);
    process.exit(1);
  });
}
